import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Clock, MoreHorizontal, Pencil, Table2, Tag as TagIcon, Trash2, X } from 'lucide-react'
import { getMovements, type Movement } from '../api/movements'
import { deleteTag, getTags, tagColor, TAG_COLORS, updateTag, type Tag } from '../api/tags'
import type { MovementType } from '../api/movementTypes'
import MovementDetailModal from './MovementDetailModal'
import { useCurrency } from '../hooks/useCurrency'
import { useDateFormat } from '../hooks/useDateFormat'
import { tagFraction } from '../utils/tagShares'

/** Un movimiento aún no cerrado: sin pagar o sin contar (p. ej. un Bizum que no ha llegado). */
const isPending = (mv: Movement) => mv.no_count || !mv.paid

/** Copia de un movimiento con solo la parte que le toca a una etiqueta → el movimiento entero. */
const original = new WeakMap<Movement, Movement>()

/** El movimiento con solo la parte de la etiqueta (si lleva varias); `dinero_total`, el entero. */
function forTag(mv: Movement, tagId: number): Movement {
  const f = tagFraction(mv, tagId)
  if (Math.abs(f - 1) < 1e-9) return mv
  const part = { ...mv, dinero: Math.round(mv.dinero * f * 100) / 100, dinero_total: mv.dinero }
  original.set(part, mv)
  return part
}

interface TagGroup {
  tag: Tag
  spent: Movement[]
  income: Movement[]
  totals: {
    spent: number        // gastado (negativo), sin pendientes
    received: number     // recaudado / ingresado, sin pendientes
    balance: number
    pendingIn: number    // lo que falta por llegar
    pendingOut: number   // lo que falta por pagar (negativo)
    forecast: number     // balance si se cierra todo lo pendiente
  }
  pendingInMvs: Movement[]
  pendingOutMvs: Movement[]
  last: string
  first: string
}

function buildGroups(tags: Tag[], movements: Movement[]): TagGroup[] {
  const byTag = new Map<number, Movement[]>()
  for (const mv of movements) {
    if (mv.draft) continue
    for (const id of mv.tag_ids ?? []) {
      const list = byTag.get(id)
      if (list) list.push(mv)
      else byTag.set(id, [mv])
    }
  }
  const byDateDesc = (a: Movement, b: Movement) => b.date.localeCompare(a.date) || b.id - a.id
  return tags.map(tag => {
    const mvs = (byTag.get(tag.id) ?? []).filter(mv => !mv.credit_cycle_end).map(mv => forTag(mv, tag.id))
    const spent = mvs.filter(mv => mv.dinero < 0).sort(byDateDesc)
    const income = mvs.filter(mv => mv.dinero > 0).sort(byDateDesc)
    const sum = (l: Movement[]) => Math.round(l.reduce((s, mv) => s + mv.dinero, 0) * 100) / 100
    const pendingInMvs = income.filter(isPending)
    const pendingOutMvs = spent.filter(isPending)
    const t = {
      spent: sum(spent.filter(mv => !isPending(mv))),
      received: sum(income.filter(mv => !isPending(mv))),
      pendingIn: sum(pendingInMvs),
      pendingOut: sum(pendingOutMvs),
      balance: 0, forecast: 0,
    }
    t.balance = Math.round((t.spent + t.received) * 100) / 100
    t.forecast = Math.round((t.balance + t.pendingIn + t.pendingOut) * 100) / 100
    const dates = mvs.map(mv => mv.date).sort()
    return {
      tag, spent, income, totals: t, pendingInMvs, pendingOutMvs,
      first: dates[0] ?? '', last: dates[dates.length - 1] ?? '',
    }
  })
    // De más reciente a más antigua; las etiquetas sin movimientos, al final
    .sort((a, b) => b.last.localeCompare(a.last) || a.tag.name.localeCompare(b.tag.name))
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'red' | 'green' | 'amber' | 'neutral' }) {
  const cls = {
    red: 'text-red-500 dark:text-red-400',
    green: 'text-green-600 dark:text-green-400',
    amber: 'text-amber-600 dark:text-amber-400',
    neutral: 'text-gray-800 dark:text-gray-100',
  }[tone ?? 'neutral']
  return (
    <div className="min-w-0">
      <p className="text-[11px] uppercase tracking-wide text-gray-400 dark:text-gray-500 font-medium">{label}</p>
      <p className={`text-base font-semibold font-mono tabular-nums ${cls}`}>{value}</p>
      {sub && <p className="text-[11px] text-gray-400 dark:text-gray-500 leading-snug">{sub}</p>}
    </div>
  )
}

function MovementLine({ mv, onOpen }: { mv: Movement; onOpen: (mv: Movement) => void }) {
  const { fmt } = useCurrency()
  const { fmtDate } = useDateFormat()
  const pending = isPending(mv)
  return (
    <button type="button" onClick={() => onOpen(original.get(mv) ?? mv)}
      className={`w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-gray-50 dark:hover:bg-gray-800/60 transition-colors ${pending ? 'opacity-60' : ''}`}>
      <span className="text-xs text-gray-400 dark:text-gray-500 tabular-nums shrink-0 w-[4.5rem]">{fmtDate(mv.date)}</span>
      <span className="flex-1 min-w-0 truncate text-sm text-gray-700 dark:text-gray-200">{mv.name}</span>
      {pending && (
        <span className="shrink-0 inline-flex items-center gap-0.5 px-1.5 rounded-full text-[10px] font-semibold bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300">
          <Clock className="w-3 h-3" /><span className="hidden sm:inline">Pendiente</span>
        </span>
      )}
      {mv.dinero_total != null && (
        <span className="text-[11px] text-gray-400 dark:text-gray-500 tabular-nums shrink-0" title="Parte de esta etiqueta: el movimiento lleva varias">
          de {fmt(Math.abs(mv.dinero_total))}
        </span>
      )}
      <span className={`text-sm font-mono tabular-nums shrink-0 ${mv.dinero >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-500 dark:text-red-400'}`}>
        {mv.dinero >= 0 ? '+' : ''}{fmt(mv.dinero)}
      </span>
    </button>
  )
}

function Column({ title, mvs, total, tone, onOpen }: {
  title: string; mvs: Movement[]; total: number; tone: 'red' | 'green'; onOpen: (mv: Movement) => void
}) {
  const { fmt } = useCurrency()
  return (
    <div className="min-w-0 rounded-lg border border-gray-100 dark:border-gray-800 overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 bg-gray-50 dark:bg-gray-800/50 border-b border-gray-100 dark:border-gray-800">
        <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">{title} · {mvs.length}</span>
        <span className={`text-xs font-mono font-semibold tabular-nums ${tone === 'red' ? 'text-red-500 dark:text-red-400' : 'text-green-600 dark:text-green-400'}`}>
          {total > 0 ? '+' : ''}{fmt(total)}
        </span>
      </div>
      {mvs.length === 0
        ? <p className="px-3 py-3 text-xs text-gray-400 dark:text-gray-500 italic">Nada todavía</p>
        : <div className="divide-y divide-gray-50 dark:divide-gray-800/60">{mvs.map(mv => <MovementLine key={mv.id} mv={mv} onOpen={onOpen} />)}</div>}
    </div>
  )
}

function TagCard({ group, onOpen, onShowInTable, inPanel, onDeleted }: {
  group: TagGroup
  onOpen: (mv: Movement) => void
  onShowInTable: (tagId: number) => void
  /** Dentro del panel lateral: sin plegar y con las dos columnas desde pantallas pequeñas */
  inPanel?: boolean
  onDeleted?: () => void
}) {
  const qc = useQueryClient()
  const { fmt } = useCurrency()
  const { fmtDate } = useDateFormat()
  const { tag, totals: tt } = group
  const color = tagColor(tag)
  const [open, setOpen] = useState(true)
  const [menu, setMenu] = useState(false)
  const count = group.spent.length + group.income.length

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['tags'] })
    qc.invalidateQueries({ queryKey: ['movements'] })
  }
  const updMut = useMutation({
    mutationFn: (data: { name?: string; color?: string }) => updateTag(tag.id, data),
    onSuccess: invalidate,
    onError: (e: { response?: { data?: { detail?: string } } }) => alert(e.response?.data?.detail ?? 'No se pudo guardar'),
  })
  const delMut = useMutation({ mutationFn: () => deleteTag(tag.id), onSuccess: () => { invalidate(); onDeleted?.() } })

  const rename = () => {
    setMenu(false)
    const name = window.prompt('Nuevo nombre de la etiqueta', tag.name)?.trim()
    if (name && name !== tag.name) updMut.mutate({ name })
  }
  const remove = () => {
    setMenu(false)
    if (confirm(`¿Eliminar la etiqueta «${tag.name}»? Los ${count} movimientos se quedan, solo pierden la etiqueta.`)) delMut.mutate()
  }

  const pendingNames = (l: Movement[]) => l.map(mv => ({ id: mv.id, name: mv.name, amount: mv.dinero, mv }))

  return (
    <div className={inPanel ? '' : 'bg-white dark:bg-gray-900 rounded-xl border border-gray-100 dark:border-gray-800 shadow-sm'}
      style={inPanel ? undefined : { borderLeft: `4px solid ${color}` }}>
      {/* Cabecera */}
      <div className="flex items-center gap-2 px-4 pt-3">
        <button type="button" onClick={() => { if (!inPanel) setOpen(o => !o) }} className="flex items-center gap-2 min-w-0 flex-1 text-left">
          <TagIcon className="w-4 h-4 shrink-0" style={{ color }} />
          <span className="font-semibold text-gray-800 dark:text-gray-100 truncate">{tag.name}</span>
          <span className="text-xs text-gray-400 dark:text-gray-500 shrink-0">
            {count} mov.{group.last && ` · ${group.first === group.last ? fmtDate(group.last) : `${fmtDate(group.first)} – ${fmtDate(group.last)}`}`}
          </span>
          {!inPanel && <ChevronDown className={`w-4 h-4 text-gray-400 shrink-0 transition-transform ${open ? '' : '-rotate-90'}`} />}
        </button>
        <div className="relative shrink-0">
          <button type="button" onClick={() => setMenu(m => !m)} title="Opciones de la etiqueta"
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-gray-800">
            <MoreHorizontal className="w-4 h-4" />
          </button>
          {menu && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setMenu(false)} />
              <div className="absolute right-0 top-full mt-1 z-40 w-52 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-xl p-1.5 text-sm">
                <button type="button" onClick={() => { setMenu(false); onShowInTable(tag.id) }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200">
                  <Table2 className="w-3.5 h-3.5" /> Ver en la tabla
                </button>
                <button type="button" onClick={rename}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200">
                  <Pencil className="w-3.5 h-3.5" /> Cambiar nombre
                </button>
                <div className="flex flex-wrap gap-1.5 px-2.5 py-2">
                  {TAG_COLORS.map(c => (
                    <button key={c} type="button" title="Color" onClick={() => { setMenu(false); updMut.mutate({ color: c }) }}
                      className={`w-5 h-5 rounded-full ${c === color ? 'ring-2 ring-offset-1 ring-gray-400 dark:ring-offset-gray-900' : ''}`}
                      style={{ backgroundColor: c }} />
                  ))}
                </div>
                <button type="button" onClick={remove}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/30 text-red-500">
                  <Trash2 className="w-3.5 h-3.5" /> Eliminar etiqueta
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Resumen */}
      <div className={`grid grid-cols-2 gap-3 px-4 py-3 ${inPanel ? '' : 'sm:grid-cols-4'}`}>
        <Stat label="Gastado" value={fmt(Math.abs(tt.spent))} tone="red"
          sub={`${group.spent.filter(mv => !isPending(mv)).length} gasto${group.spent.filter(mv => !isPending(mv)).length === 1 ? '' : 's'}`} />
        <Stat label="Recaudado" value={fmt(tt.received)} tone="green"
          sub={`${group.income.filter(mv => !isPending(mv)).length} cobrado${group.income.filter(mv => !isPending(mv)).length === 1 ? '' : 's'}`} />
        <Stat label="Pendiente de cobrar" value={fmt(tt.pendingIn)} tone="amber"
          sub={group.pendingInMvs.length ? `${group.pendingInMvs.length} pendiente${group.pendingInMvs.length === 1 ? '' : 's'}` : 'Nada pendiente'} />
        <Stat label={tt.balance < 0 ? 'Te cuesta ahora' : 'Te queda ahora'} value={fmt(Math.abs(tt.balance))}
          tone={tt.balance < 0 ? 'red' : 'green'}
          sub={group.pendingInMvs.length || group.pendingOutMvs.length
            ? `Si se cierra todo: ${tt.forecast < 0 ? 'te cuesta' : 'te queda'} ${fmt(Math.abs(tt.forecast))}`
            : undefined} />
      </div>

      {/* Quién falta */}
      {(group.pendingInMvs.length > 0 || group.pendingOutMvs.length > 0) && (
        <div className="px-4 pb-3 space-y-1.5">
          {group.pendingInMvs.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-medium text-amber-600 dark:text-amber-400 mr-1">Falta por llegar:</span>
              {pendingNames(group.pendingInMvs).map(p => (
                <button key={p.id} type="button" onClick={() => onOpen(original.get(p.mv) ?? p.mv)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 hover:bg-amber-100">
                  {p.name} <span className="font-mono">{fmt(p.amount)}</span>
                </button>
              ))}
            </div>
          )}
          {group.pendingOutMvs.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-medium text-red-500 mr-1">Falta por pagar:</span>
              {pendingNames(group.pendingOutMvs).map(p => (
                <button key={p.id} type="button" onClick={() => onOpen(original.get(p.mv) ?? p.mv)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-red-600 dark:text-red-300 hover:bg-red-100">
                  {p.name} <span className="font-mono">{fmt(Math.abs(p.amount))}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Gastos | Ingresos */}
      {(open || inPanel) && (
        <div className={`grid grid-cols-1 gap-3 px-4 pb-4 ${inPanel ? 'sm:grid-cols-2' : 'lg:grid-cols-2'}`}>
          <Column title="Gastos" mvs={group.spent} total={Math.round((tt.spent + tt.pendingOut) * 100) / 100} tone="red" onOpen={onOpen} />
          <Column title="Ingresos y devoluciones" mvs={group.income} total={Math.round((tt.received + tt.pendingIn) * 100) / 100} tone="green" onOpen={onOpen} />
        </div>
      )}
    </div>
  )
}

/** Vista de Movimientos agrupados por etiqueta: cada etiqueta con su balance y sus gastos e ingresos. */
export default function TagsView({ types, search = '', onShowInTable }: {
  types: MovementType[]
  search?: string
  onShowInTable: (tagId: number) => void
}) {
  const { data: tags = [], isLoading: loadingTags } = useQuery({ queryKey: ['tags'], queryFn: getTags })
  // Todas las fechas: una etiqueta puede abarcar varios años
  const { data: movements = [], isLoading } = useQuery({
    queryKey: ['movements', 'all-for-tags'],
    queryFn: () => getMovements(),
  })
  const [selectedMv, setSelectedMv] = useState<Movement | null>(null)

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = q ? tags.filter(t => t.name.toLowerCase().includes(q)) : tags
    return buildGroups(list, movements)
  }, [tags, movements, search])

  if (isLoading || loadingTags) return <p className="text-gray-400">Cargando…</p>

  if (!tags.length) {
    return (
      <div className="bg-white dark:bg-gray-900 rounded-xl border border-dashed border-gray-200 dark:border-gray-700 p-8 text-center">
        <TagIcon className="w-8 h-8 mx-auto text-gray-300 dark:text-gray-600 mb-2" />
        <p className="text-sm font-medium text-gray-700 dark:text-gray-200">Aún no hay etiquetas</p>
        <p className="text-sm text-gray-400 dark:text-gray-500 mt-1 max-w-md mx-auto">
          Ponlas al crear o editar un movimiento (campo «Etiquetas»), o selecciona varios en la tabla y elige «Poner etiqueta».
          Sirven para seguir cosas como «Seguro coche» o «Cumple David 2026».
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {groups.length === 0 && <p className="text-sm text-gray-400">Ninguna etiqueta coincide con la búsqueda.</p>}
      {groups.map(g => (
        <TagCard key={g.tag.id} group={g} onOpen={setSelectedMv} onShowInTable={onShowInTable} />
      ))}
      {selectedMv && <MovementDetailModal movement={selectedMv} types={types} onClose={() => setSelectedMv(null)} />}
    </div>
  )
}

/**
 * Panel a la derecha con la información de una etiqueta (lo mismo que su tarjeta en la vista
 * por etiquetas). Pulsar un movimiento llama a `onOpen`.
 */
export function TagPanel({ tagId, onClose, onOpen }: {
  tagId: number
  onClose: () => void
  onOpen: (mv: Movement) => void
}) {
  const navigate = useNavigate()
  const { data: tags = [] } = useQuery({ queryKey: ['tags'], queryFn: getTags })
  const { data: movements = [], isLoading } = useQuery({
    queryKey: ['movements', 'all-for-tags'],
    queryFn: () => getMovements(),
  })
  const tag = tags.find(t => t.id === tagId)
  const group = useMemo(() => tag ? buildGroups([tag], movements)[0] : null, [tag, movements])

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-[60] flex justify-end bg-black/30" onMouseDown={e => { e.stopPropagation(); onClose() }}>
      <div className="h-full w-full max-w-2xl bg-white dark:bg-gray-900 shadow-2xl flex flex-col"
        style={{ borderLeft: `4px solid ${tag ? tagColor(tag) : '#9ca3af'}` }}
        onMouseDown={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 pt-3 shrink-0">
          <span className="text-xs font-medium uppercase tracking-wide text-gray-400">Etiqueta</span>
          <button type="button" onClick={onClose} title="Cerrar"
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-gray-800">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto">
          {isLoading || !tags.length
            ? <p className="px-4 py-3 text-sm text-gray-400">Cargando…</p>
            : group
              ? <TagCard group={group} inPanel onOpen={onOpen} onDeleted={onClose}
                  onShowInTable={id => { onClose(); navigate(`/movements?tag=${id}`) }} />
              : <p className="px-4 py-3 text-sm text-gray-400">Esta etiqueta ya no existe.</p>}
        </div>
      </div>
    </div>
  )
}
