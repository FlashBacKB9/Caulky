import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Plus, Tag as TagIcon } from 'lucide-react'
import { byNearest, createTag, getTags, tagColor, type Tag } from '../api/tags'
import type { MovementSplit, TagShare } from '../api/movements'
import type { MovementType } from '../api/movementTypes'
import { computeTagShares } from '../utils/tagShares'
import { TagChip } from './TagPicker'

const pctText = (f: number) => String(Math.round(f * 1000) / 10).replace('.', ',')

/** Porcentaje o cantidad a mano: se guarda al salir del campo o con Intro; vacío = repartir solo. */
function NumberInput({ value, placeholder, onCommit, max, suffix, width = 'w-16' }: {
  value: number | null; placeholder: string; onCommit: (v: number | null) => void
  max: number; suffix: string; width?: string
}) {
  const show = (v: number | null) => v == null ? '' : (suffix === '€' ? v.toFixed(2) : String(v)).replace('.', ',')
  const [text, setText] = useState(show(value))
  // Si el valor cambia desde fuera (guardado, «Repartir solo»), el campo lo sigue
  const [last, setLast] = useState(value)
  if (value !== last) { setLast(value); setText(show(value)) }
  const commit = () => {
    const t = text.trim().replace(',', '.')
    const n = t === '' ? null : Math.round(Math.min(max, Math.max(0, parseFloat(t))) * 100) / 100
    if (n !== null && Number.isNaN(n)) { setText(show(value)); return }
    if (n !== value) onCommit(n)
  }
  return (
    <span className="relative shrink-0">
      <input value={text} inputMode="decimal" placeholder={placeholder}
        onChange={e => setText(e.target.value)} onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit() } }}
        className={`${width} bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-md pl-1.5 pr-5 py-0.5 text-xs text-right tabular-nums text-gray-800 dark:text-gray-100 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-gray-300 dark:focus:ring-gray-600`} />
      <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px] text-gray-400 pointer-events-none">{suffix}</span>
    </span>
  )
}

/**
 * Con varias etiquetas, cuánto del movimiento cuenta en cada una. Por defecto se reparte solo
 * (un tipo de la categoría múltiple por etiqueta o a partes iguales); se puede elegir el tipo
 * de cada etiqueta con un toque o escribir el porcentaje.
 */
export function TagSharesEditor({ tagIds, tags, shares, onChange, splits, amount, types }: {
  tagIds: number[]
  tags: Tag[]
  shares: TagShare[]
  onChange: (s: TagShare[]) => void
  splits?: MovementSplit[]
  amount?: number
  types?: MovementType[]
}) {
  const rows = computeTagShares(tagIds, shares, splits, amount)
  const byId = new Map(tags.map(t => [t.id, t]))
  const typeName = new Map((types ?? []).map(t => [t.id, t.name]))
  const splitTypes = splits && splits.length > 1 ? [...new Set(splits.map(s => s.movement_type_id))] : []
  const manual = new Map(shares.map(s => [s.tag_id, s]))
  const set = (tagId: number, s: Omit<TagShare, 'tag_id'>) =>
    onChange(tagIds.map(id => id === tagId ? { tag_id: id, ...s } : (manual.get(id) ?? { tag_id: id })))
  const anyManual = rows.some(r => !r.auto)
  const sum = rows.reduce((a, r) => a + r.fraction, 0)

  return (
    <div className="border-t border-gray-100 dark:border-gray-800 p-2 space-y-2">
      <div className="flex items-center justify-between px-0.5">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Reparto entre etiquetas</span>
        {anyManual && (
          <button type="button" onClick={() => onChange(tagIds.map(id => ({ tag_id: id })))}
            className="text-[11px] text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 underline">Repartir solo</button>
        )}
      </div>
      {rows.map(r => {
        const tag = byId.get(r.tag_id)
        if (!tag) return null
        return (
          <div key={r.tag_id} className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: tagColor(tag) }} />
              <span className="flex-1 min-w-0 truncate text-sm text-gray-700 dark:text-gray-200">{tag.name}</span>
              <NumberInput value={r.percent} placeholder={pctText(r.fraction)} max={100} suffix="%"
                onCommit={v => set(r.tag_id, v == null ? {} : { percent: v })} />
              {amount != null && (
                <NumberInput value={r.amount} max={Math.abs(amount)} suffix="€" width="w-20"
                  placeholder={(Math.round(Math.abs(amount) * r.fraction * 100) / 100).toFixed(2).replace('.', ',')}
                  onCommit={v => set(r.tag_id, v == null ? {} : { amount: v })} />
              )}
            </div>
            {splitTypes.length > 1 && (
              <div className="flex flex-wrap gap-1 pl-[1.125rem]">
                {splitTypes.map(tid => {
                  const on = r.percent == null && r.movement_type_id === tid
                  return (
                    <button key={tid} type="button" title={on && r.auto ? 'Asignado solo' : 'Esta etiqueta es este tipo'}
                      onClick={() => set(r.tag_id, on && !r.auto ? {} : { movement_type_id: tid })}
                      className={`px-2 py-0.5 rounded-full text-[11px] border transition-colors ${on
                        ? r.auto
                          ? 'border-gray-300 dark:border-gray-600 bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200'
                          : 'border-gray-700 dark:border-gray-300 bg-gray-800 dark:bg-gray-200 text-white dark:text-gray-900'
                        : 'border-gray-200 dark:border-gray-700 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200'}`}>
                      {typeName.get(tid) ?? 'Tipo'}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
      {Math.abs(sum - 1) > 0.001 && (
        <p className="text-[11px] text-amber-600 dark:text-amber-400 px-0.5">
          Suman {pctText(sum)} %: {sum < 1 ? 'una parte del movimiento no cuenta en ninguna etiqueta' : 'una parte cuenta en más de una'}.
        </p>
      )}
    </div>
  )
}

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
export default function TagMenuButton({ value, onChange, onOpenTag, busy, shares, onSharesChange, splits, amount, types }: {
  value: number[]
  onChange: (ids: number[]) => void
  onOpenTag?: (tag: Tag) => void
  busy?: boolean
  /** Reparto entre etiquetas (lo elegido a mano); con `onSharesChange` se edita en el menú. */
  shares?: TagShare[]
  onSharesChange?: (s: TagShare[]) => void
  splits?: MovementSplit[]
  amount?: number
  types?: MovementType[]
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
        <div className={`absolute right-0 top-full mt-1 z-50 ${onSharesChange && value.length > 1 ? 'w-[22rem]' : 'w-72'} rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-xl`}>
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
          {onSharesChange && value.length > 1 && (
            <TagSharesEditor tagIds={value} tags={tags} shares={shares ?? []} onChange={onSharesChange}
              splits={splits} amount={amount} types={types} />
          )}
        </div>
      )}
    </div>
  )
}
