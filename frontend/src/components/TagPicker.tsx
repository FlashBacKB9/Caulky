import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { getTags, tagColor, type Tag } from '../api/tags'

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
