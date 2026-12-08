import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Plus, Tag as TagIcon } from 'lucide-react'
import { byNearest, createTag, getTags, tagColor, type Tag } from '../api/tags'
import { TagChip } from './TagPicker'

/** «hoy», «hace 3 días», «en 2 meses»… para la fecha más cercana de una etiqueta. */
function fmtNear(t: Tag): string {
  if (t.nearest_days == null || !t.nearest_date) return ''
  const n = t.nearest_days
  if (n === 0) return 'hoy'
  const future = t.nearest_date > new Date().toLocaleDateString('en-CA')
  const months = Math.round(n / 30), years = Math.round(n / 365)
  const amount = n < 31 ? `${n} día${n === 1 ? '' : 's'}`
    : n < 365 ? `${months} mes${months === 1 ? '' : 'es'}`
    : `${years} año${years === 1 ? '' : 's'}`
  return future ? `en ${amount}` : `hace ${amount}`
}

/**
 * Etiquetas de un movimiento para la cabecera de su ventana: las que lleva (pulsar una abre su
 * información con `onOpenTag`) y un botón con el icono que despliega la lista para poner o
 * quitar, ordenada por la fecha más cercana a hoy (pasada o futura), o escribir una nueva.
 */
export default function TagMenuButton({ value, onChange, onOpenTag, busy }: {
  value: number[]
  onChange: (ids: number[]) => void
  onOpenTag?: (tag: Tag) => void
  busy?: boolean
}) {
  const qc = useQueryClient()
  const { data: tags = [] } = useQuery({ queryKey: ['tags'], queryFn: getTags, staleTime: 30_000 })
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [active, setActive] = useState(0)
  const [error, setError] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [open])

  const byId = useMemo(() => new Map(tags.map(t => [t.id, t])), [tags])
  const selected = value.map(id => byId.get(id)).filter((t): t is Tag => !!t)
  const q = text.trim().toLowerCase()
  const list = tags.filter(t => !q || t.name.toLowerCase().includes(q)).sort(byNearest)
  const exact = tags.find(t => t.name.toLowerCase() === q)
  const canCreate = !!q && !exact
  const rows = list.length + (canCreate ? 1 : 0)

  const toggle = (id: number) => {
    onChange(value.includes(id) ? value.filter(v => v !== id) : [...value, id])
    setText('')
    setActive(0)
    setError('')
  }

  const createMut = useMutation({
    mutationFn: (name: string) => createTag({ name }),
    onSuccess: tag => {
      qc.setQueryData<Tag[]>(['tags'], old => [...(old ?? []), tag])
      qc.invalidateQueries({ queryKey: ['tags'] })
      // Si mientras se creaba ya se ha escrito otra cosa, no se borra
      setText(prev => prev.trim().toLowerCase() === tag.name.toLowerCase() ? '' : prev)
      onChange([...value, tag.id])
    },
    onError: (e: { response?: { data?: { detail?: string } } }) =>
      setError(typeof e.response?.data?.detail === 'string' ? e.response.data.detail : 'No se pudo crear la etiqueta'),
  })

  const choose = (i: number) => {
    if (i < list.length) toggle(list[i].id)
    else if (canCreate) createMut.mutate(text.trim())
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (exact) toggle(exact.id)
      else if (q) choose(active)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault(); setActive(a => Math.min(a + 1, rows - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault(); setActive(a => Math.max(a - 1, 0))
    } else if (e.key === 'Escape') {
      e.stopPropagation(); setOpen(false)
    }
  }

  return (
    <div className="relative flex items-center gap-1.5 min-w-0" ref={ref}>
      {selected.length > 0 && (
        <span className="flex items-center gap-1 min-w-0 overflow-hidden">
          {selected.map(t => (
            <TagChip key={t.id} tag={t} onClick={onOpenTag ? () => onOpenTag(t) : undefined} />
          ))}
        </span>
      )}
      <button type="button" onClick={() => setOpen(o => !o)} disabled={busy}
        title={selected.length ? 'Cambiar etiquetas' : 'Poner etiqueta'}
        className={`p-1.5 rounded-lg transition-colors shrink-0 disabled:opacity-50 ${open
          ? 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200'
          : 'text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-gray-800'}`}>
        <TagIcon className="w-4 h-4" />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 z-50 w-72 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-xl">
          <div className="p-2 border-b border-gray-100 dark:border-gray-800">
            <input ref={inputRef} autoFocus value={text} onKeyDown={onKeyDown}
              onChange={e => { setText(e.target.value); setActive(0); setError('') }}
              placeholder="Buscar o crear etiqueta…"
              className="w-full bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg px-2.5 py-1.5 text-sm text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-gray-300 dark:focus:ring-gray-600" />
            {error && <p className="mt-1 text-xs text-red-500">{error}</p>}
          </div>
          <div className="max-h-72 overflow-y-auto p-1">
            {list.length === 0 && !canCreate && (
              <p className="px-2.5 py-2 text-xs text-gray-400">Aún no hay etiquetas: escribe el nombre de una y pulsa Intro.</p>
            )}
            {list.map((t, i) => {
              const on = value.includes(t.id)
              return (
                <button key={t.id} type="button" onMouseDown={e => { e.preventDefault(); toggle(t.id) }}
                  onMouseEnter={() => setActive(i)}
                  className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-sm ${i === active ? 'bg-gray-100 dark:bg-gray-800' : ''}`}>
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: tagColor(t) }} />
                  <span className={`flex-1 truncate ${on ? 'font-medium text-gray-900 dark:text-white' : 'text-gray-700 dark:text-gray-200'}`}>{t.name}</span>
                  <span className="text-[11px] text-gray-400 shrink-0">{fmtNear(t)}</span>
                  <Check className={`w-3.5 h-3.5 shrink-0 ${on ? 'text-gray-700 dark:text-gray-200' : 'invisible'}`} />
                </button>
              )
            })}
            {canCreate && (
              <button type="button" onMouseDown={e => { e.preventDefault(); choose(list.length) }}
                onMouseEnter={() => setActive(list.length)}
                className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-sm ${active === list.length ? 'bg-gray-100 dark:bg-gray-800' : ''}`}>
                <Plus className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                <span className="flex-1 truncate text-gray-700 dark:text-gray-200">Crear «<strong>{text.trim()}</strong>»</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
