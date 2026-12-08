import { useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Tag as TagIcon, X } from 'lucide-react'
import { createTag, getTags, tagColor, type Tag } from '../api/tags'

/** Pastilla de una etiqueta. */
export function TagChip({ tag, onRemove, onClick, small }: {
  tag: Pick<Tag, 'id' | 'name' | 'color'>
  onRemove?: () => void
  onClick?: () => void
  small?: boolean
}) {
  const color = tagColor(tag)
  return (
    <span
      onClick={onClick}
      title={tag.name}
      className={`inline-flex items-center gap-1 max-w-full rounded-full border font-medium whitespace-nowrap
        ${small ? 'px-1.5 py-px text-[10px] leading-4' : 'px-2 py-0.5 text-xs'}
        ${onClick ? 'cursor-pointer hover:brightness-95' : ''}`}
      style={{ color, borderColor: color + '55', backgroundColor: color + '14' }}
    >
      <span className="truncate">{tag.name}</span>
      {onRemove && (
        <button type="button" onClick={e => { e.stopPropagation(); onRemove() }}
          className="-mr-0.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10" aria-label={`Quitar ${tag.name}`}>
          <X className="w-3 h-3" />
        </button>
      )}
    </span>
  )
}

/** Las etiquetas de un movimiento, en pequeño (para listas y tablas). */
export function TagChips({ ids, small = true, onTagClick, nowrap }: {
  ids?: number[]
  small?: boolean
  onTagClick?: (tag: Tag) => void
  /** En una sola línea (las que no caben se cortan) */
  nowrap?: boolean
}) {
  const { data: tags = [] } = useQuery({ queryKey: ['tags'], queryFn: getTags, staleTime: 60_000 })
  if (!ids?.length) return null
  const byId = new Map(tags.map(t => [t.id, t]))
  const list = ids.map(id => byId.get(id)).filter((t): t is Tag => !!t)
  if (!list.length) return null
  return (
    <span className={`inline-flex gap-1 min-w-0 ${nowrap ? 'flex-nowrap overflow-hidden' : 'flex-wrap'}`}>
      {list.map(t => (
        <TagChip key={t.id} tag={t} small={small} onClick={onTagClick ? () => onTagClick(t) : undefined} />
      ))}
    </span>
  )
}

/**
 * Elegir etiquetas: las puestas salen como pastillas; escribiendo se buscan las que hay y,
 * si no existe, Intro (o «Crear …») la crea al momento.
 */
export default function TagPicker({ value, onChange, inputClassName = '' }: {
  value: number[]
  onChange: (ids: number[]) => void
  inputClassName?: string
}) {
  const qc = useQueryClient()
  const { data: tags = [] } = useQuery({ queryKey: ['tags'], queryFn: getTags, staleTime: 60_000 })
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const byId = useMemo(() => new Map(tags.map(t => [t.id, t])), [tags])
  const selected = value.map(id => byId.get(id)).filter((t): t is Tag => !!t)
  const q = text.trim().toLowerCase()
  const matches = tags
    .filter(t => !value.includes(t.id) && (!q || t.name.toLowerCase().includes(q)))
    // Primero las que empiezan por lo escrito y las más usadas
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)) || b.count - a.count)
    .slice(0, 8)
  const exact = tags.find(t => t.name.toLowerCase() === q)
  const canCreate = !!q && !exact
  const options: ({ kind: 'tag'; tag: Tag } | { kind: 'new' })[] = [
    ...matches.map(tag => ({ kind: 'tag' as const, tag })),
    ...(canCreate ? [{ kind: 'new' as const }] : []),
  ]

  const createMut = useMutation({
    mutationFn: (name: string) => createTag({ name }),
    onSuccess: tag => {
      qc.setQueryData<Tag[]>(['tags'], old => [...(old ?? []), tag])
      qc.invalidateQueries({ queryKey: ['tags'] })
      // Si mientras se creaba ya se ha escrito otra cosa, no se borra
      setText(prev => prev.trim().toLowerCase() === tag.name.toLowerCase() ? '' : prev)
      add(tag.id, false)
    },
    onError: (e: { response?: { data?: { detail?: string } } }) =>
      setError(typeof e.response?.data?.detail === 'string' ? e.response.data.detail : 'No se pudo crear la etiqueta'),
  })

  const add = (id: number, clear = true) => {
    if (!value.includes(id)) onChange([...value, id])
    if (clear) setText('')
    setActive(0)
    setError('')
    inputRef.current?.focus()
  }

  const choose = (i: number) => {
    const opt = options[i]
    if (!opt) {
      if (exact && !value.includes(exact.id)) add(exact.id)
      return
    }
    if (opt.kind === 'tag') add(opt.tag.id)
    else createMut.mutate(text.trim())
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      if (!q) return
      e.preventDefault()
      // Con el nombre exacto escrito, esa; si no, la resaltada (o crearla)
      if (exact && !value.includes(exact.id)) add(exact.id)
      else choose(active)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault(); setOpen(true); setActive(a => Math.min(a + 1, options.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault(); setActive(a => Math.max(a - 1, 0))
    } else if (e.key === 'Backspace' && !text && value.length) {
      onChange(value.slice(0, -1))
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div className="relative">
      <div className={`flex flex-wrap items-center gap-1.5 cursor-text ${inputClassName}`} onClick={() => inputRef.current?.focus()}>
        {!selected.length && <TagIcon className="w-3.5 h-3.5 text-gray-400 shrink-0" />}
        {selected.map(t => (
          <TagChip key={t.id} tag={t} onRemove={() => onChange(value.filter(id => id !== t.id))} />
        ))}
        <input
          ref={inputRef}
          value={text}
          onChange={e => { setText(e.target.value); setOpen(true); setActive(0); setError('') }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={onKeyDown}
          placeholder={selected.length ? '' : 'Añadir etiqueta… (p. ej. «Seguro coche»)'}
          className="flex-1 min-w-[8rem] bg-transparent outline-none text-sm text-gray-800 dark:text-gray-100 placeholder:text-gray-400"
        />
      </div>
      {open && options.length > 0 && (
        <div className="absolute z-30 left-0 right-0 mt-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-lg py-1 max-h-56 overflow-y-auto">
          {options.map((opt, i) => (
            <button key={opt.kind === 'tag' ? opt.tag.id : 'new'} type="button"
              onMouseDown={e => { e.preventDefault(); choose(i) }}
              onMouseEnter={() => setActive(i)}
              className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-sm ${i === active ? 'bg-gray-100 dark:bg-gray-800' : ''}`}>
              {opt.kind === 'tag'
                ? <>
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: tagColor(opt.tag) }} />
                    <span className="flex-1 truncate text-gray-700 dark:text-gray-200">{opt.tag.name}</span>
                    <span className="text-xs text-gray-400 tabular-nums">{opt.tag.count}</span>
                  </>
                : <>
                    <Plus className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                    <span className="flex-1 truncate text-gray-700 dark:text-gray-200">
                      Crear «<strong>{text.trim()}</strong>»
                    </span>
                  </>}
            </button>
          ))}
        </div>
      )}
      {error && <p className="mt-1 text-xs text-red-500">{error}</p>}
    </div>
  )
}
