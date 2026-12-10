import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { syncPref } from '../utils/prefSync'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { getMovements, getMovement, updateMovement, deleteMovement, createMovement, type Movement } from '../api/movements'
import { getMovementTypes, type MovementType } from '../api/movementTypes'
import { getGroups } from '../api/groups'
import { getAccountsSummary, getCreditCycles, createCreditCharge, type CreditCycle } from '../api/accounts'
import MovementForm from '../components/MovementForm'
import MovementDetailModal, { type DraftRow, toDraft, draftPayload, duplicatePayload } from '../components/MovementDetailModal'
import { runAutoRecurring, computeDates, applyFormula, shiftWeekend, type MovementTemplate } from '../utils/recurringTemplates'
import { getTemplates, updateTemplate } from '../api/templates'
import FilterPanel, { applyAdvancedFilter, EMPTY_FILTER, type AdvancedFilter } from '../components/FilterPanel'
import { TagChips } from '../components/TagPicker'
import TagsView from '../components/TagsView'
import { applyTags, createTag, getTags } from '../api/tags'
import { buildPerspective, balanceDelta, amountForAccount, displayAmount, isNeutralSettlement } from '../utils/accountView'
import { ArrowLeftRight, MessageSquare, Paperclip, Inbox, X, Check, Plus, SlidersHorizontal, ChevronUp, ChevronDown, Filter, Bookmark, Trash2, Table2, CalendarDays, ChevronLeft, ChevronRight, LayoutGrid, Copy, GripVertical, Download, Users, Search, ArrowUpDown, Clock, EyeOff, Smartphone, Tag as TagIcon, MessageCircleQuestion } from 'lucide-react'
import { useCurrency } from '../hooks/useCurrency'
import { ackDetected } from '../offline/detect'
import NoticesModal from '../components/NoticesModal'
import { getNotices } from '../api/detected'
import { useDateFormat } from '../hooks/useDateFormat'
import { t, getDayNames, getMonthNames } from '../utils/i18n'

interface FilterFavorite { id: string; name: string; filter: AdvancedFilter }

function loadFavorites(): FilterFavorite[] {
  try { const s = localStorage.getItem('movements-filter-favorites'); if (s) return JSON.parse(s) } catch { /**/ }
  return []
}
function saveFavorites(favs: FilterFavorite[]) {
  syncPref('movements-filter-favorites', JSON.stringify(favs))
}

// ── Column definitions ───────────────────────────────────────────────────────

const COLS = [
  { key: 'date',      label: t('movements.colDate'),     defaultWidth: 106, align: 'left'   },
  { key: 'name',      label: t('movements.colName'),     defaultWidth: 220, align: 'left'   },
  { key: 'type',      label: t('movements.colType'),     defaultWidth: 150, align: 'left'   },
  { key: 'amount',    label: t('movements.colAmount'),   defaultWidth: 110, align: 'right'  },
  { key: 'paid',      label: t('movements.colPaid'),     defaultWidth: 72,  align: 'center' },
  { key: 'bank_date', label: t('movements.colBankDate'), defaultWidth: 106, align: 'left'   },
  { key: 'notes',     label: t('movements.colNotes'),    defaultWidth: 180, align: 'left'   },
  { key: 'no_count',  label: t('movements.colNoCount'),  defaultWidth: 84,  align: 'center' },
] as const

type ColKey = typeof COLS[number]['key']

const DEFAULT_VISIBLE = new Set<ColKey>(['date', 'name', 'type', 'amount', 'paid'])

const EXPORT_FIELDS = [
  { key: 'date',      label: t('movements.colDate') },
  { key: 'bank_date', label: t('movements.colBankDate') },
  { key: 'name',      label: t('movements.colName') },
  { key: 'type',      label: t('movements.colType') },
  { key: 'group',     label: t('movements.exportGroup') },
  { key: 'money',     label: t('movements.colAmount') },
  { key: 'paid',      label: t('movements.colPaid') },
  { key: 'no_count',  label: t('movements.colNoCount') },
  { key: 'notes',     label: t('movements.colNotes') },
  { key: 'account',   label: t('movements.exportAccount') },
] as const

function loadSet<T extends string>(key: string, fallback: Set<T>): Set<T> {
  try { const s = localStorage.getItem(key); if (s) return new Set(JSON.parse(s) as T[]) } catch { /**/ }
  return new Set(fallback)
}
function saveSet<T extends string>(key: string, set: Set<T>) {
  syncPref(key, JSON.stringify([...set]))
}
function loadWidths(): Record<ColKey, number> {
  const defaults = Object.fromEntries(COLS.map(c => [c.key, c.defaultWidth])) as Record<ColKey, number>
  try { const s = localStorage.getItem('movements-widths'); if (s) return { ...defaults, ...JSON.parse(s) } } catch { /**/ }
  return defaults
}
function loadColOrder(): ColKey[] {
  const all = COLS.map(c => c.key)
  try {
    const s = localStorage.getItem('movements-col-order')
    if (s) {
      const parsed = JSON.parse(s) as ColKey[]
      const known = parsed.filter(k => all.includes(k))
      const missing = all.filter(k => !known.includes(k))
      return [...known, ...missing]
    }
  } catch { /**/ }
  return all
}

// ── Sort types ───────────────────────────────────────────────────────────────

type SortEntry = { key: ColKey; dir: 'asc' | 'desc' }

function compareBySort(
  a: Movement, b: Movement,
  s: SortEntry,
  typeMap: Record<number, { name: string; color: string }>,
  dayOrder: Record<string, number[]>,
): number {
  const d = s.dir === 'asc' ? 1 : -1
  switch (s.key) {
    case 'date': {
      const dc = a.date.localeCompare(b.date)
      if (dc !== 0) return d * dc
      const order = dayOrder[a.date]
      if (order) { const pa = order.indexOf(a.id), pb = order.indexOf(b.id); if (pa !== -1 && pb !== -1) return pa - pb }
      return a.id - b.id
    }
    case 'bank_date': return d * ((a.bank_date ?? '').localeCompare(b.bank_date ?? ''))
    case 'name':      return d * a.name.localeCompare(b.name, 'es')
    case 'amount':    return d * (a.dinero - b.dinero)
    case 'type': {
      const na = typeMap[a.movement_type_id ?? 0]?.name ?? ''
      const nb = typeMap[b.movement_type_id ?? 0]?.name ?? ''
      return d * na.localeCompare(nb, 'es')
    }
    case 'paid':     return d * (Number(a.paid) - Number(b.paid))
    case 'no_count': return d * (Number(a.no_count) - Number(b.no_count))
    case 'notes':    return d * ((a.notes ?? '').localeCompare(b.notes ?? '', 'es'))
    default: return 0
  }
}

function sortDirLabel(key: ColKey, dir: 'asc' | 'desc'): string {
  if (key === 'amount') return dir === 'asc' ? t('movements.sortAscNum') : t('movements.sortDescNum')
  if (key === 'date' || key === 'bank_date') return dir === 'asc' ? t('movements.sortAscDate') : t('movements.sortDescDate')
  if (key === 'paid' || key === 'no_count') return dir === 'asc' ? t('movements.sortAscBool') : t('movements.sortDescBool')
  return dir === 'asc' ? t('movements.sortAsc') : t('movements.sortDesc')
}

// ── Shared input className ───────────────────────────────────────────────────

const INPUT = 'w-full bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-1.5 py-0.5 text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-gray-400'

// ── Shared constants ──────────────────────────────────────────────────────────

const DAYS_SHORT = getDayNames('narrow')
const MONTHS_ES = getMonthNames('long')
const MONTHS_SHORT_CAL = getMonthNames('short')

// ── Context menu ──────────────────────────────────────────────────────────────

interface CtxMenu { x: number; y: number; mv: Movement }

function MovementContextMenu({ menu, onDuplicate, onDelete, onClose }: {
  menu: CtxMenu
  onDuplicate: (mv: Movement) => void
  onDelete: (mv: Movement) => void
  onClose: () => void
}) {
  useEffect(() => {
    const close = () => onClose()
    window.addEventListener('click', close)
    window.addEventListener('contextmenu', close)
    window.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape') close() })
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('contextmenu', close)
    }
  }, [onClose])

  // clientX/Y are in physical CSS pixels but `zoom` on <html> scales the CSS
  // coordinate space, so we must divide by the zoom factor before positioning.
  const zf = parseFloat(document.body.style.zoom) / 100 || 1
  const x = Math.min(menu.x / zf, window.innerWidth / zf - 180)
  const y = Math.min(menu.y / zf, window.innerHeight / zf - 100)

  return (
    <div
      className="fixed z-[100] bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-xl shadow-2xl py-1 min-w-[160px]"
      style={{ left: x, top: y }}
      onClick={e => e.stopPropagation()}
      onContextMenu={e => e.preventDefault()}
    >
      <button
        onClick={() => { onDuplicate(menu.mv); onClose() }}
        className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
      >
        <Copy className="w-3.5 h-3.5 text-gray-400" />
        {t('movements.duplicate')}
      </button>
      <div className="my-1 h-px bg-gray-100 dark:bg-gray-800" />
      <button
        onClick={() => { onDelete(menu.mv); onClose() }}
        className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
      >
        <Trash2 className="w-3.5 h-3.5" />
        {t('common.delete')}
      </button>
    </div>
  )
}

// El importe visto desde la cuenta activa vive en utils/accountView, compartido con
// el cálculo del saldo para que columna y saldo no puedan discrepar.

// ── Importe marcado: sin pagar / no cuenta ────────────────────────────────────
// Envuelve el importe en una cápsula: ámbar con reloj si no está pagado, gris y entre
// paréntesis si no cuenta (las dos cosas a la vez: borde ámbar discontinuo y gris).

type QuickStatus = { unpaid: boolean; noCount: boolean; draft: boolean }
const NO_QUICK: QuickStatus = { unpaid: false, noCount: false, draft: false }
const passesQuick = (mv: Movement, q: QuickStatus) =>
  (!q.unpaid && !q.noCount && !q.draft)
  || (q.unpaid && !mv.paid)
  // Los borradores también van con «no cuenta», pero tienen su propio filtro
  || (q.noCount && !!mv.no_count && !mv.draft)
  || (q.draft && !!mv.draft)

// ── Borradores: gastos detectados en el móvil ─────────────────────────────────
// Se ven semitransparentes y en violeta; al pulsarlos se confirman (pasan a contar) y se
// abre el movimiento para editarlo.

/** Suma de lo que se ve, sin los borradores (aún no cuentan) */
const sumNoDrafts = (mvs: Movement[]) => mvs.reduce((s, mv) => s + (mv.draft ? 0 : mv.dinero), 0)

const DRAFT_ROW = 'opacity-75 hover:opacity-100 bg-violet-50/60 dark:bg-violet-950/25'

function useConfirmDraft(open: (mv: Movement) => void) {
  const qc = useQueryClient()
  const mut = useMutation({
    mutationFn: (mv: Movement) => updateMovement(mv.id, { draft: false }),
    onSuccess: updated => {
      for (const key of ['movements', 'dashboard', 'annual', 'accounts-summary']) qc.invalidateQueries({ queryKey: [key] })
      open(updated)
    },
  })
  return (mv: Movement) => { if (!mut.isPending) mut.mutate(mv) }
}

function MarkedAmount({ mv, text, size = 'sm' }: { mv: Movement; text: string; size?: 'xs' | 'sm' }) {
  if (mv.draft) {
    return (
      <span title="Borrador: detectado en el móvil, aún no cuenta. Púlsalo para confirmarlo"
        className={`inline-flex items-center gap-0.5 rounded-full border border-dashed border-violet-400 dark:border-violet-500/70 bg-violet-50 dark:bg-violet-950/40 whitespace-nowrap ${size === 'xs' ? 'px-1 leading-4' : 'px-1.5 leading-5'}`}>
        <Smartphone className={`${size === 'xs' ? 'w-2.5 h-2.5' : 'w-3 h-3'} shrink-0 text-violet-500 dark:text-violet-400`} strokeWidth={2.5} />
        {text}
      </span>
    )
  }
  const unpaid = !mv.paid
  const noCount = !!mv.no_count
  if (!unpaid && !noCount) return <>{text}</>
  const tip = [unpaid && t('movements.markUnpaid'), noCount && t('movements.markNoCount')].filter(Boolean).join(' · ')
  const cls = unpaid && noCount
    ? 'border-dashed border-amber-400 dark:border-amber-500/70 bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
    : unpaid
      ? 'border-amber-400 dark:border-amber-500/70 bg-amber-50 dark:bg-amber-950/40'
      : 'border-gray-200 dark:border-gray-700 bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
  return (
    <span title={tip} className={`inline-flex items-center gap-0.5 rounded-full border whitespace-nowrap ${size === 'xs' ? 'px-1 leading-4' : 'px-1.5 leading-5'} ${cls}`}>
      {unpaid && <Clock className={`${size === 'xs' ? 'w-2.5 h-2.5' : 'w-3 h-3'} shrink-0 text-amber-500 dark:text-amber-400`} strokeWidth={2.5} />}
      {noCount ? `(${text})` : text}
    </span>
  )
}

// ── Calendar preview tracking ─────────────────────────────────────────────────

const PREVIEW_MAP_KEY = 'caulky-preview-movements'
type PreviewEntry = { id: number; templateId: number; date: string }
function loadPreviewMap(): PreviewEntry[] {
  try { const s = localStorage.getItem(PREVIEW_MAP_KEY); if (s) return JSON.parse(s) } catch { /**/ }
  return []
}
function savePreviewMap(map: PreviewEntry[]) { localStorage.setItem(PREVIEW_MAP_KEY, JSON.stringify(map)) }

// ── Calendar view ────────────────────────────────────────────────────────────

function CalendarView({ movements, types, selectedYear, perspective }: {
  movements: Movement[]
  types: MovementType[]
  selectedYear?: number | null
  perspective: ReturnType<typeof buildPerspective>
}) {
  const { fmt } = useCurrency()
  const fmtCal = (v: number) => (v >= 0 ? '+' : '') + fmt(v)
  const today = new Date()
  const curYear = today.getFullYear()
  const curMonth = today.getMonth()
  const [calYear, setCalYear] = useState(selectedYear ?? curYear)
  const [calMonth, setCalMonth] = useState(
    selectedYear != null && selectedYear !== curYear ? 0 : curMonth
  )
  const [formDate, setFormDate] = useState<string | null>(null)

  useEffect(() => {
    if (selectedYear != null) {
      setCalYear(selectedYear)
      setCalMonth(selectedYear !== curYear ? 0 : curMonth)
    }
  }, [selectedYear, curYear, curMonth])
  const [dateField, setDateField] = useState<'date' | 'bank_date'>('date')
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set())

  const byDate = useMemo(() => {
    const map: Record<string, Movement[]> = {}
    for (const mv of movements) {
      const d = dateField === 'date' ? mv.date : (mv.bank_date ?? null)
      if (!d) continue
      if (!map[d]) map[d] = []
      map[d].push(mv)
    }
    return map
  }, [movements, dateField])

  const { data: templates = [] } = useQuery({ queryKey: ['templates'], queryFn: getTemplates })
  const { data: groups = [] } = useQuery({ queryKey: ['groups'], queryFn: getGroups })
  const ingresoGroupId = useMemo(() => groups.find(g => g.name === 'Ingreso')?.id, [groups])

  type PreviewItem = { name: string; money: number; movement_type_id?: number; templateId: number; date: string }
  const previewByDate = useMemo(() => {
    if (dateField !== 'date') return {} as Record<string, PreviewItem[]>
    const map: Record<string, PreviewItem[]> = {}
    const now = new Date(); now.setHours(0, 0, 0, 0)
    const previewEnd = new Date(now); previewEnd.setMonth(previewEnd.getMonth() + 6)
    for (const tpl of templates) {
      if (!tpl.recurrence?.rule) continue
      const allDates = computeDates(tpl.recurrence.rule, new Date(tpl.recurrence.startDate), 300)
      for (const d of allDates) {
        let dd = new Date(d); dd.setHours(0, 0, 0, 0)
        if (tpl.recurrence.weekendFallback) { dd = shiftWeekend(dd, tpl.recurrence.weekendFallback); dd.setHours(0, 0, 0, 0) }
        if (dd <= now || dd > previewEnd) continue
        const dateStr = `${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, '0')}-${String(dd.getDate()).padStart(2, '0')}`
        if (tpl.recurrence.preDone?.includes(dateStr)) continue
        if (!map[dateStr]) map[dateStr] = []
        const typeId = tpl.movement_type_id ? parseInt(tpl.movement_type_id) : undefined
        const type = typeId != null ? types.find(t => t.id === typeId) : undefined
        const isIngreso = type?.income_expense_group_id === ingresoGroupId
        const rawMoney = parseFloat(tpl.money) || 0
        const money = rawMoney < 0 ? Math.abs(rawMoney) : (isIngreso ? Math.abs(rawMoney) : -Math.abs(rawMoney))
        map[dateStr].push({
          name: applyFormula(tpl.name || tpl.label, dd),
          money,
          movement_type_id: typeId,
          templateId: tpl.id,
          date: dateStr,
        })
      }
    }
    return map
  }, [templates, dateField, types, ingresoGroupId])

  const firstDow = (new Date(calYear, calMonth, 1).getDay() + 6) % 7
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate()

  const cells: { dateStr: string; day: number; current: boolean }[] = []
  const localDateStr = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

  for (let i = 0; i < firstDow; i++) {
    const d = new Date(calYear, calMonth, 1 - (firstDow - i))
    cells.push({ dateStr: localDateStr(d), day: d.getDate(), current: false })
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ dateStr: `${calYear}-${String(calMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`, day: d, current: true })
  }
  const remaining = cells.length % 7 === 0 ? 0 : 7 - (cells.length % 7)
  for (let d = 1; d <= remaining; d++) {
    const nd = new Date(calYear, calMonth + 1, d)
    cells.push({ dateStr: localDateStr(nd), day: d, current: false })
  }

  const typeMap = useMemo(() => Object.fromEntries(types.map(t => [t.id, t])), [types])
  const [selectedMv, setSelectedMv] = useState<Movement | null>(null)
  const confirmDraft = useConfirmDraft(setSelectedMv)
  const [ctxMenu, setCtxMenu] = useState<CtxMenu | null>(null)
  const [draggingId, setDraggingId] = useState<number | null>(null)
  const [dragOverDate, setDragOverDate] = useState<string | null>(null)
  const qc = useQueryClient()
  const moveDateMut = useMutation({
    mutationFn: ({ id, date }: { id: number; date: string }) =>
      updateMovement(id, { [dateField]: date }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['movements'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      qc.invalidateQueries({ queryKey: ['annual'] })
    },
  })
  const calDupMut = useMutation({
    mutationFn: (mv: Movement) => createMovement(duplicatePayload(mv)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['movements'] }),
  })
  const calDelMut = useMutation({
    mutationFn: (mv: Movement) => deleteMovement(mv.id),
    onSuccess: async (_, mv) => {
      const pm = loadPreviewMap()
      const entry = pm.find(e => e.id === mv.id)
      if (entry) {
        const allTpls = qc.getQueryData<MovementTemplate[]>(['templates']) ?? []
        const tpl = allTpls.find(t => t.id === entry.templateId)
        if (tpl?.recurrence?.preDone?.includes(entry.date)) {
          const newPreDone = tpl.recurrence.preDone.filter(d => d !== entry.date)
          await updateTemplate(entry.templateId, { ...tpl, recurrence: { ...tpl.recurrence, preDone: newPreDone } })
          qc.invalidateQueries({ queryKey: ['templates'] })
        }
        savePreviewMap(pm.filter(e => e.id !== mv.id))
      }
      qc.invalidateQueries({ queryKey: ['movements'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      qc.invalidateQueries({ queryKey: ['annual'] })
    },
  })
  const previewClickMut = useMutation({
    mutationFn: async (pv: PreviewItem) => {
      const allTpls = qc.getQueryData<MovementTemplate[]>(['templates']) ?? []
      const tpl = allTpls.find(t => t.id === pv.templateId)
      if (!tpl?.recurrence) return
      const d = new Date(pv.date + 'T12:00:00')
      const bankDateStr = (tpl.bankDateMode ?? 'manual') === 'today' ? pv.date : undefined
      const bankD = bankDateStr ? new Date(bankDateStr + 'T12:00:00') : undefined
      const mv = await createMovement({
        name: applyFormula(tpl.name || tpl.label, d, bankD) || tpl.label,
        money: parseFloat(tpl.money) || 0,
        date: pv.date,
        bank_date: bankDateStr,
        movement_type_id: tpl.movement_type_id ? parseInt(tpl.movement_type_id) : undefined,
        paid: tpl.paid,
        no_count: tpl.no_count,
        notes: tpl.notes || undefined,
      })
      const newPreDone = [...(tpl.recurrence.preDone ?? []), pv.date]
      await updateTemplate(tpl.id, { ...tpl, recurrence: { ...tpl.recurrence, preDone: newPreDone } })
      const pm = loadPreviewMap(); pm.push({ id: mv.id, templateId: pv.templateId, date: pv.date }); savePreviewMap(pm)
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['movements'] })
      qc.invalidateQueries({ queryKey: ['templates'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      qc.invalidateQueries({ queryKey: ['annual'] })
      qc.invalidateQueries({ queryKey: ['accounts-summary'] })
    },
  })
  // Cargos de tarjeta pendientes: transparentes como las plantillas. Los automáticos se crean
  // solos al llegar el día; los manuales siguen aquí (aunque estén vencidos) hasta confirmarlos.
  const { data: creditCycles = [] } = useQuery({ queryKey: ['credit-cycles'], queryFn: getCreditCycles })
  const { data: accSummary } = useQuery({ queryKey: ['accounts-summary'], queryFn: getAccountsSummary })
  const creditByDate = useMemo(() => {
    const map: Record<string, CreditCycle[]> = {}
    for (const c of creditCycles) {
      if (c.amount <= 0) continue
      if (perspective && perspective.accountId !== c.account_id && perspective.accountId !== c.pay_account_id) continue
      ;(map[c.charge_date] ??= []).push(c)
    }
    return map
  }, [creditCycles, perspective])
  const accName = (id: number) => accSummary?.accounts.find(a => a.id === id)?.name ?? ''
  const creditClickMut = useMutation({
    mutationFn: (c: CreditCycle) => createCreditCharge(c.account_id, c.cycle_end),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['movements'] })
      qc.invalidateQueries({ queryKey: ['credit-cycles'] })
      qc.invalidateQueries({ queryKey: ['accounts-summary'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
    onError: (err: unknown) => {
      const e = err as { response?: { data?: { detail?: string } } }
      alert(e?.response?.data?.detail ?? String(err))
    },
  })
  const todayStr = today.toISOString().split('T')[0]
  const prevMonth = () => calMonth === 0 ? (setCalYear(y => y - 1), setCalMonth(11)) : setCalMonth(m => m - 1)
  const nextMonth = () => calMonth === 11 ? (setCalYear(y => y + 1), setCalMonth(0)) : setCalMonth(m => m + 1)
  const MAX = typeof window !== 'undefined' && window.innerWidth < 640 ? 2 : 4
  const btnCls = (active: boolean) => `px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${active ? 'bg-white dark:bg-gray-700 shadow-sm text-gray-800 dark:text-gray-100' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`

  return (
    <>
      {selectedMv && <MovementDetailModal movement={selectedMv} types={types} onClose={() => setSelectedMv(null)} />}
      {formDate && <MovementForm key={formDate} initialDate={formDate} onClose={() => setFormDate(null)} />}
      {ctxMenu && (
        <MovementContextMenu
          menu={ctxMenu}
          onDuplicate={mv => calDupMut.mutate(mv)}
          onDelete={mv => { if (confirm(t('movements.deleteConfirm').replace('{name}', mv.name))) calDelMut.mutate(mv) }}
          onClose={() => setCtxMenu(null)}
        />
      )}
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-100 dark:border-gray-800 shadow-sm overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 dark:border-gray-800">
          <button onClick={prevMonth} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors">
            <ChevronLeft className="w-4 h-4 text-gray-500" />
          </button>
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold text-gray-800 dark:text-white">{MONTHS_ES[calMonth].replace(/^\w/, c => c.toUpperCase())} {calYear}</span>
            <div className="flex items-center gap-1 bg-gray-100 dark:bg-gray-800 rounded-lg p-1">
              <button className={btnCls(dateField === 'date')} onClick={() => setDateField('date')}>{t('movements.dateField')}</button>
              <button className={btnCls(dateField === 'bank_date')} onClick={() => setDateField('bank_date')}>{t('movements.bankDateField')}</button>
            </div>
          </div>
          <button onClick={nextMonth} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors">
            <ChevronRight className="w-4 h-4 text-gray-500" />
          </button>
        </div>

        <div className="grid grid-cols-7 border-b border-gray-100 dark:border-gray-800">
          {DAYS_SHORT.map(d => (
            <div key={d} className="py-2 text-center text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500">{d}</div>
          ))}
        </div>

        <div className="grid grid-cols-7">
          {cells.map((cell, i) => {
            const mvs = byDate[cell.dateStr] ?? []
            const previews = cell.current && cell.dateStr > todayStr ? (previewByDate[cell.dateStr] ?? []) : []
            const isToday = cell.dateStr === todayStr
            const extra = mvs.length > MAX ? mvs.length - MAX : 0
            const isDropTarget = dragOverDate === cell.dateStr
            return (
              <div key={i}
                onDragOver={e => { e.preventDefault(); setDragOverDate(cell.dateStr) }}
                onDragLeave={() => setDragOverDate(null)}
                onDrop={e => {
                  e.preventDefault()
                  if (draggingId !== null) moveDateMut.mutate({ id: draggingId, date: cell.dateStr })
                  setDraggingId(null); setDragOverDate(null)
                }}
                onDoubleClick={() => cell.current && setFormDate(cell.dateStr)}
                className={`group min-h-[80px] sm:min-h-[110px] overflow-hidden border-r border-b border-gray-100 dark:border-gray-800 p-1 sm:p-1.5 transition-colors ${
                  isDropTarget ? 'bg-blue-50 dark:bg-blue-950/40 ring-1 ring-inset ring-blue-300 dark:ring-blue-700' :
                  isToday ? 'bg-blue-50/60 dark:bg-blue-950/20' :
                  !cell.current ? 'bg-gray-50/50 dark:bg-gray-800/30' : 'cursor-pointer'
                }`}>
                <div className="flex items-center justify-between mb-1">
                  {/* El total del día no incluye liquidaciones de tarjeta: no son gasto ni ingreso */}
                  {mvs.some(mv => !mv.draft && !mv.credit_cycle_end && !(mv.is_transfer && mv.movement_type_id == null)) ? (
                    <span className={`text-[10px] font-mono font-semibold leading-tight ${
                      sumNoDrafts(mvs) >= 0
                        ? 'text-green-600 dark:text-green-400'
                        : 'text-red-500 dark:text-red-400'
                    }`}>{fmtCal(sumNoDrafts(mvs))}</span>
                  ) : <span />}
                  <div className="flex items-center gap-0.5">
                    {cell.current && (
                      <button type="button"
                        onClick={e => { e.stopPropagation(); setFormDate(cell.dateStr) }}
                        title="Añadir movimiento"
                        className="opacity-0 group-hover:opacity-100 transition-opacity p-0.5 rounded text-gray-300 dark:text-gray-600 hover:text-blue-500 dark:hover:text-blue-400">
                        <Plus className="w-3 h-3" />
                      </button>
                    )}
                    <span className={`text-xs font-medium ${
                      isToday ? 'text-blue-600 dark:text-blue-400 font-bold'
                        : cell.current ? 'text-gray-500 dark:text-gray-400' : 'text-gray-300 dark:text-gray-600'
                    }`}>{cell.day}</span>
                  </div>
                </div>
                {(expandedDays.has(cell.dateStr) ? mvs : mvs.slice(0, MAX)).map(mv => {
                  const typ = typeMap[mv.movement_type_id ?? 0]
                  return (
                    <div key={mv.id}
                      draggable
                      onDragStart={e => { e.stopPropagation(); setDraggingId(mv.id) }}
                      onDragEnd={() => { setDraggingId(null); setDragOverDate(null) }}
                      onClick={() => mv.draft ? confirmDraft(mv) : setSelectedMv(mv)}
                      title={mv.draft ? 'Borrador detectado en el móvil: clic para confirmarlo' : undefined}
                      onContextMenu={e => { e.preventDefault(); e.stopPropagation(); setCtxMenu({ x: e.clientX, y: e.clientY, mv }) }}
                      className={`mb-1 rounded-md px-1.5 py-1 cursor-grab active:cursor-grabbing transition-all ${
                        mv.draft
                          ? 'border border-dashed border-violet-400 dark:border-violet-500/70 bg-violet-50 dark:bg-violet-950/30 opacity-70 hover:opacity-100'
                          : 'bg-white dark:bg-gray-800 border border-gray-100 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-500'
                      } ${draggingId === mv.id ? 'opacity-40' : ''}`}>
                      <span className="truncate text-[11px] text-gray-700 dark:text-gray-300 leading-tight block">{mv.name}</span>
                      {isNeutralSettlement(mv, perspective) ? (
                        <span className="text-[11px] font-mono text-gray-400 dark:text-gray-500 inline-flex items-center gap-0.5">
                          <ArrowLeftRight className="w-3 h-3 shrink-0" />{fmt(Math.abs(mv.money))}
                        </span>
                      ) : (
                        <span className={`text-[11px] font-mono ${amountForAccount(mv, perspective) >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-500 dark:text-red-400'}`}>
                          <MarkedAmount mv={mv} size="xs" text={fmtCal(amountForAccount(mv, perspective))} />
                        </span>
                      )}
                      {typ && (
                        <span className="hidden sm:block text-[10px] px-1 rounded mt-0.5 w-full" style={{ backgroundColor: typ.color + '22', color: typ.color }}>
                          {typ.name}
                        </span>
                      )}
                    </div>
                  )
                })}
                {previews.map((pv, pi) => {
                  const typ = pv.movement_type_id ? typeMap[pv.movement_type_id] : undefined
                  return (
                    <div key={`preview-${pi}`}
                      onClick={e => { e.stopPropagation(); previewClickMut.mutate(pv) }}
                      title="Clic para crear ahora"
                      className="mb-1 rounded-md border border-dashed border-gray-300 dark:border-gray-600 px-1.5 py-1 opacity-45 hover:opacity-80 cursor-pointer transition-opacity">
                      <span className="truncate text-[11px] text-gray-500 dark:text-gray-400 leading-tight block">{pv.name}</span>
                      <span className={`text-[11px] font-mono ${pv.money >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-500 dark:text-red-400'}`}>
                        {fmtCal(pv.money)}
                      </span>
                      {typ && (
                        <span className="hidden sm:block text-[10px] px-1 rounded mt-0.5 w-full" style={{ backgroundColor: typ.color + '22', color: typ.color }}>
                          {typ.name}
                        </span>
                      )}
                    </div>
                  )
                })}
                {cell.current && (creditByDate[cell.dateStr] ?? []).map(c => {
                  // Desde la tarjeta el cargo entra; desde cualquier otra vista sale de la cuenta pagadora
                  const signed = perspective?.accountId === c.account_id ? c.amount : -c.amount
                  const hint = !c.closed ? t('movements.creditPreviewOpen')
                    : c.auto && !c.due ? t('movements.creditPreviewAuto')
                    : t('movements.creditPreviewManual')
                  return (
                    <div key={`credit-${c.account_id}-${c.cycle_end}`}
                      onClick={e => { e.stopPropagation(); if (c.closed && !creditClickMut.isPending) creditClickMut.mutate(c) }}
                      title={hint}
                      className={`mb-1 rounded-md border border-dashed border-gray-300 dark:border-gray-600 px-1.5 py-1 opacity-45 hover:opacity-80 transition-opacity ${c.closed ? 'cursor-pointer' : 'cursor-default'}`}>
                      <span className="truncate text-[11px] text-gray-500 dark:text-gray-400 leading-tight block">{t('account.creditChargeName')} {accName(c.account_id)}</span>
                      <span className={`text-[11px] font-mono ${signed >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-500 dark:text-red-400'}`}>
                        {fmtCal(signed)}
                      </span>
                    </div>
                  )
                })}
                {extra > 0 && !expandedDays.has(cell.dateStr) && (
                  <button
                    onClick={e => { e.stopPropagation(); setExpandedDays(prev => { const n = new Set(prev); n.add(cell.dateStr); return n }) }}
                    className="text-[10px] text-blue-500 dark:text-blue-400 pl-0.5 hover:underline leading-tight block"
                  >+{extra} {t('movements.more')}</button>
                )}
                {expandedDays.has(cell.dateStr) && (
                  <button
                    onClick={e => { e.stopPropagation(); setExpandedDays(prev => { const n = new Set(prev); n.delete(cell.dateStr); return n }) }}
                    className="text-[10px] text-blue-500 dark:text-blue-400 pl-0.5 hover:underline leading-tight block"
                  >− {t('movements.collapse')}</button>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
}

// ── Kanban view ───────────────────────────────────────────────────────────────

function KanbanView({ allTypes, quick = NO_QUICK }: { allTypes: MovementType[]; quick?: QuickStatus }) {
  const { fmt } = useCurrency()
  const fmtCal = (v: number) => (v >= 0 ? '+' : '') + fmt(v)
  const today = new Date()
  const [kanbanYear, setKanbanYear] = useState(today.getFullYear())
  const [kanbanMonth, setKanbanMonth] = useState<number | null>(today.getMonth())
  const [selectedMv, setSelectedMv] = useState<Movement | null>(null)
  const [ctxMenu, setCtxMenu] = useState<CtxMenu | null>(null)
  const [expandedGroups, setExpandedGroups] = useState<Set<number>>(new Set())
  const [expandedTypes, setExpandedTypes] = useState<Set<number>>(new Set())
  const [groupOrder, setGroupOrder] = useState<number[]>(() => {
    try { const s = localStorage.getItem('kanban-group-order'); if (s) return JSON.parse(s) } catch { /**/ }
    return []
  })
  const [draggingId, setDraggingId] = useState<number | null>(null)
  const [dragOverId, setDragOverId] = useState<number | null>(null)

  const qc = useQueryClient()
  const kanbanDupMut = useMutation({
    mutationFn: (mv: Movement) => createMovement(duplicatePayload(mv)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['movements'] }),
  })
  const kanbanDelMut = useMutation({
    mutationFn: (mv: Movement) => deleteMovement(mv.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['movements'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      qc.invalidateQueries({ queryKey: ['annual'] })
    },
  })

  const { data: allMovements = [] } = useQuery({
    queryKey: ['movements-all'],
    queryFn: () => getMovements(),
  })
  const { data: rawMovements = [] } = useQuery({
    queryKey: ['movements', kanbanYear],
    queryFn: () => getMovements({ year: kanbanYear }),
  })
  const { data: groups = [] } = useQuery({ queryKey: ['groups'], queryFn: getGroups })

  const availableYears = useMemo(() =>
    [...new Set(allMovements.map(mv => new Date(mv.date + 'T00:00:00').getFullYear()))].sort((a, b) => a - b)
  , [allMovements])

  const availableMonths = useMemo(() =>
    new Set(rawMovements.map(mv => new Date(mv.date + 'T00:00:00').getMonth()))
  , [rawMovements])

  const movements = useMemo(() => {
    const byStatus = rawMovements.filter(mv => passesQuick(mv, quick))
    if (kanbanMonth === null) return byStatus
    return byStatus.filter(mv => new Date(mv.date + 'T00:00:00').getMonth() === kanbanMonth)
  }, [rawMovements, kanbanMonth, quick])

  const typeMap = useMemo(() => Object.fromEntries(allTypes.map(t => [t.id, t])), [allTypes])

  // For monthly view: flat columns per type
  const columns = useMemo(() => {
    const cols: Record<string, { typeId: number | null; name: string; color: string; movements: Movement[] }> = {}
    for (const mv of movements) {
      const key = mv.movement_type_id != null ? String(mv.movement_type_id) : '__none__'
      if (!cols[key]) {
        const typ = mv.movement_type_id != null ? typeMap[mv.movement_type_id] : null
        cols[key] = { typeId: mv.movement_type_id ?? null, name: typ?.name ?? t('movements.noType'), color: typ?.color ?? '#6b7280', movements: [] }
      }
      cols[key].movements.push(mv)
    }
    return Object.values(cols).sort((a, b) => a.name.localeCompare(b.name, 'es'))
  }, [movements, typeMap])

  // For annual view: 3-level hierarchy group > type > movements
  const tree = useMemo(() => {
    const mvsByType: Record<number | string, Movement[]> = {}
    for (const mv of rawMovements) {
      if (!passesQuick(mv, quick)) continue
      const key = mv.movement_type_id ?? '__none__'
      if (!mvsByType[key]) mvsByType[key] = []
      mvsByType[key].push(mv)
    }
    return groups
      .filter(g => allTypes.some(t => t.income_expense_group_id === g.id))
      .map(g => {
        const types = allTypes
          .filter(t => t.income_expense_group_id === g.id)
          .map(t => ({ ...t, movements: mvsByType[t.id] ?? [] }))
          .filter(t => t.movements.length > 0)
          .sort((a, b) => a.name.localeCompare(b.name, 'es'))
        const total = types.reduce((s, t) => s + sumNoDrafts(t.movements), 0)
        return { ...g, types, total }
      })
      .filter(g => g.types.length > 0)
  }, [rawMovements, groups, allTypes, quick])

  const sortedTree = useMemo(() => {
    if (groupOrder.length === 0) return tree
    const orderMap = Object.fromEntries(groupOrder.map((id, i) => [id, i]))
    return [...tree].sort((a, b) => (orderMap[a.id] ?? 999) - (orderMap[b.id] ?? 999))
  }, [tree, groupOrder])

  const dropGroup = (targetId: number) => {
    if (draggingId === null || draggingId === targetId) return
    const ids = sortedTree.map(g => g.id)
    const from = ids.indexOf(draggingId)
    const to = ids.indexOf(targetId)
    const next = [...ids]
    next.splice(from, 1)
    next.splice(to, 0, draggingId)
    setGroupOrder(next)
    syncPref('kanban-group-order', JSON.stringify(next))
    setDraggingId(null)
    setDragOverId(null)
  }

  const fmtDate = (s: string) => { const d = new Date(s + 'T00:00:00'); return `${d.getDate()} ${MONTHS_SHORT_CAL[d.getMonth()]}` }
  const pillCls = (active: boolean) =>
    `px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${active
      ? 'bg-gray-900 dark:bg-white text-white dark:text-gray-900'
      : 'bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700'}`

  const toggleGroup = (id: number) =>
    setExpandedGroups(prev => { const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s })
  const toggleType = (id: number) =>
    setExpandedTypes(prev => { const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s })

  const amtCls = (v: number) => v >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-500 dark:text-red-400'

  return (
    <div className="space-y-3">
      {selectedMv && <MovementDetailModal movement={selectedMv} types={allTypes} onClose={() => setSelectedMv(null)} />}
      {ctxMenu && (
        <MovementContextMenu
          menu={ctxMenu}
          onDuplicate={mv => kanbanDupMut.mutate(mv)}
          onDelete={mv => { if (confirm(t('movements.deleteConfirm').replace('{name}', mv.name))) kanbanDelMut.mutate(mv) }}
          onClose={() => setCtxMenu(null)}
        />
      )}

      <div className="flex items-center gap-2 flex-wrap">
        <select
          value={kanbanYear}
          onChange={e => setKanbanYear(Number(e.target.value))}
          className="border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-100 rounded-lg px-3 py-1.5 text-sm focus:outline-none"
        >
          {availableYears.map(y => <option key={y} value={y}>{y}</option>)}
        </select>
        <div className="flex items-center gap-1 flex-wrap">
          <button className={pillCls(kanbanMonth === null)} onClick={() => setKanbanMonth(null)}>{t('movements.fullYear')}</button>
          {MONTHS_SHORT_CAL.map((m, i) => availableMonths.has(i) && (
            <button key={i} className={pillCls(kanbanMonth === i)} onClick={() => setKanbanMonth(i)}>{m}</button>
          ))}
        </div>
      </div>

      {/* ── Año completo: acordeón 3 niveles ── */}
      {kanbanMonth === null && (
        tree.length === 0
          ? <div className="text-center text-gray-400 py-16">{t('movements.noMovements')}</div>
          : (
            <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(22rem, 100%), 1fr))' }}>
              {sortedTree.map(group => {
                const groupOpen = expandedGroups.has(group.id)
                const isDragging = draggingId === group.id
                const isOver = dragOverId === group.id && draggingId !== group.id
                return (
                  <div
                    key={group.id}
                    draggable
                    onDragStart={() => setDraggingId(group.id)}
                    onDragOver={e => { e.preventDefault(); setDragOverId(group.id) }}
                    onDrop={() => dropGroup(group.id)}
                    onDragEnd={() => { setDraggingId(null); setDragOverId(null) }}
                    className={`bg-white dark:bg-gray-900 rounded-xl border shadow-sm overflow-hidden transition-opacity ${
                      isDragging ? 'opacity-40' : 'opacity-100'
                    } ${isOver ? 'border-blue-400 dark:border-blue-500 ring-2 ring-blue-300 dark:ring-blue-600' : 'border-gray-100 dark:border-gray-800'}`}
                  >
                    {/* Group header */}
                    <button
                      onClick={() => toggleGroup(group.id)}
                      className="w-full flex items-center justify-between px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors cursor-grab active:cursor-grabbing"
                      style={{ borderLeft: `4px solid ${group.color}` }}
                    >
                      <div className="flex items-center gap-2">
                        <ChevronRight className={`w-4 h-4 text-gray-400 transition-transform ${groupOpen ? 'rotate-90' : ''}`} />
                        <span className="font-semibold text-gray-800 dark:text-gray-100">{group.name}</span>
                        <span className="text-xs text-gray-400">{group.types.length} {t('movements.nTypes')}</span>
                      </div>
                      <span className={`text-sm font-mono font-semibold ${amtCls(group.total)}`}>{fmtCal(group.total)}</span>
                    </button>

                    {groupOpen && (
                      <div className="border-t border-gray-100 dark:border-gray-800 divide-y divide-gray-50 dark:divide-gray-800/60">
                        {group.types.map(type => {
                          const typeOpen = expandedTypes.has(type.id)
                          const typeTotal = sumNoDrafts(type.movements)
                          return (
                            <div key={type.id}>
                              {/* Type header */}
                              <button
                                onClick={() => toggleType(type.id)}
                                className="w-full flex items-center justify-between pl-10 pr-4 py-2.5 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors"
                              >
                                <div className="flex items-center gap-2">
                                  <ChevronRight className={`w-3.5 h-3.5 text-gray-400 transition-transform ${typeOpen ? 'rotate-90' : ''}`} />
                                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: type.color }} />
                                  <span className="text-sm font-medium text-gray-700 dark:text-gray-300">{type.name}</span>
                                  <span className="text-xs text-gray-400">{type.movements.length} {t('movements.nMov')}</span>
                                </div>
                                <span className={`text-sm font-mono font-semibold ${amtCls(typeTotal)}`}>{fmtCal(typeTotal)}</span>
                              </button>

                              {typeOpen && (
                                <div className="divide-y divide-gray-50 dark:divide-gray-800/40">
                                  {type.movements.map(mv => (
                                    <div key={mv.id} onClick={() => setSelectedMv(mv)}
                                      onContextMenu={e => { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY, mv }) }}
                                      className="flex items-center gap-3 pl-16 pr-4 py-2 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors">
                                      <span className="text-xs text-gray-400 shrink-0 w-16">{fmtDate(mv.date)}</span>
                                      <span className="text-sm text-gray-700 dark:text-gray-300 flex-1 min-w-0 truncate">{mv.name}</span>
                                      {!!mv.tag_ids?.length && <span className="max-w-[45%] min-w-0 flex overflow-hidden"><TagChips ids={mv.tag_ids} nowrap /></span>}
                                      {(mv.credit_cycle_end || (mv.is_transfer && mv.movement_type_id == null))
                                        ? <span className="text-sm font-mono shrink-0 text-gray-400 dark:text-gray-500 inline-flex items-center gap-1"><ArrowLeftRight className="w-3.5 h-3.5" />{fmt(Math.abs(mv.money))}</span>
                                        : <span className={`text-sm font-mono shrink-0 ${amtCls(displayAmount(mv))}`}><MarkedAmount mv={mv} text={fmtCal(displayAmount(mv))} /></span>}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )
      )}

      {/* ── Mes concreto: grid plano por tipo ── */}
      {kanbanMonth !== null && (
        columns.length === 0
          ? <div className="text-center text-gray-400 py-16">{t('movements.noMovements')}</div>
          : (
            <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(22rem, 100%), 1fr))' }}>
              {columns.map(col => {
                const total = sumNoDrafts(col.movements)
                return (
                  <div key={col.typeId ?? '__none__'} className="bg-white dark:bg-gray-900 rounded-xl border border-gray-100 dark:border-gray-800 shadow-sm overflow-hidden">
                    <div className="flex items-center justify-between px-4 py-2.5" style={{ borderLeft: `4px solid ${col.color}` }}>
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm font-semibold text-gray-800 dark:text-gray-100 truncate">{col.name}</span>
                        <span className="text-xs text-gray-400 shrink-0">{col.movements.length} {t('movements.nMov')}</span>
                      </div>
                      <span className={`text-sm font-mono font-semibold shrink-0 ml-3 ${amtCls(total)}`}>{fmtCal(total)}</span>
                    </div>
                    <div className="divide-y divide-gray-50 dark:divide-gray-800">
                      {col.movements.map(mv => (
                        <div key={mv.id} onClick={() => setSelectedMv(mv)}
                          onContextMenu={e => { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY, mv }) }}
                          className="flex items-center gap-3 px-4 py-2 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors">
                          <span className="text-xs text-gray-400 shrink-0 w-12">{fmtDate(mv.date)}</span>
                          <span className="text-sm text-gray-700 dark:text-gray-300 flex-1 min-w-0 truncate">{mv.name}</span>
                          {!!mv.tag_ids?.length && <span className="max-w-[45%] min-w-0 flex overflow-hidden"><TagChips ids={mv.tag_ids} nowrap /></span>}
                          {(mv.credit_cycle_end || (mv.is_transfer && mv.movement_type_id == null))
                                        ? <span className="text-sm font-mono shrink-0 text-gray-400 dark:text-gray-500 inline-flex items-center gap-1"><ArrowLeftRight className="w-3.5 h-3.5" />{fmt(Math.abs(mv.money))}</span>
                                        : <span className={`text-sm font-mono shrink-0 ${amtCls(displayAmount(mv))}`}><MarkedAmount mv={mv} text={fmtCal(displayAmount(mv))} /></span>}
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          )
      )}
    </div>
  )
}

// ── Main component ───────────────────────────────────────────────────────────

/** Filtro avanzado «Etiqueta es una de: …» con una sola etiqueta. */
const tagFilter = (id: string): AdvancedFilter => ({
  combinator: 'and',
  conditions: [{ id: 'tag-' + id, field: 'tag', op: 'in', value: '', values: [id] }],
})

export default function Movements() {
  const { fmt } = useCurrency()
  const { fmtDate } = useDateFormat()
  const currentYear = new Date().getFullYear()
  const qcOuter = useQueryClient()
  const [searchParams] = useSearchParams()
  const [accountFilter, setAccountFilter] = useState<number | null>(() => {
    const v = searchParams.get('account')
    return v ? (parseInt(v) || null) : null
  })
  // multi-account filter from real accounts (comma-separated)
  const accountsFilter = useMemo<number[]>(() => {
    const v = searchParams.get('accounts')
    if (!v) return []
    return v.split(',').map(s => parseInt(s)).filter(n => !isNaN(n))
  }, [searchParams])

  useEffect(() => {
    let cancelled = false
    getTemplates().then(templates => {
      if (cancelled) return
      return runAutoRecurring(
        templates,
        data => createMovement(data as Parameters<typeof createMovement>[0]),
        async (id, updatedRecurrence) => {
          const tpl = templates.find(t => t.id === id)
          if (tpl) await updateTemplate(id, { ...tpl, recurrence: updatedRecurrence })
        }
      )
    }).then(n => {
      if (cancelled || !n) return
      qcOuter.invalidateQueries({ queryKey: ['movements'] })
      qcOuter.invalidateQueries({ queryKey: ['dashboard'] })
      qcOuter.invalidateQueries({ queryKey: ['annual'] })
      qcOuter.invalidateQueries({ queryKey: ['accounts-summary'] })
    })
    return () => { cancelled = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const [year, setYear] = useState<number | null>(() => {
    const v = searchParams.get('account') || searchParams.get('accounts') || searchParams.get('tag')
    return v ? null : currentYear
  })
  const [showForm, setShowForm] = useState(false)
  const [selectedMv, setSelectedMv] = useState<Movement | null>(null)
  const confirmDraft = useConfirmDraft(setSelectedMv)
  const [ctxMenu, setCtxMenu] = useState<CtxMenu | null>(null)
  const [draft, setDraft] = useState<DraftRow | null>(null)
  const [visibleCols, setVisibleCols] = useState<Set<ColKey>>(() => loadSet('movements-cols', DEFAULT_VISIBLE))
  const [colWidths, setColWidths] = useState<Record<ColKey, number>>(loadWidths)
  const [colOrder, setColOrder] = useState<ColKey[]>(loadColOrder)
  const [showColPicker, setShowColPicker] = useState(false)
  const [dragCol, setDragCol] = useState<ColKey | null>(null)
  const [dragOver, setDragOver] = useState<{ col: ColKey; side: 'left' | 'right' } | null>(null)
  const [sorts, setSorts] = useState<SortEntry[]>([])
  const [showSortPanel, setShowSortPanel] = useState(false)
  // Desde Etiquetas (/movements?tag=ID): filtro por esa etiqueta, en todos los años
  const tagParam = searchParams.get('tag')
  const [showFilters, setShowFilters] = useState(() => !!tagParam)
  const [advFilter, setAdvFilter] = useState<AdvancedFilter>(() => tagParam ? tagFilter(tagParam) : EMPTY_FILTER)
  const [favorites, setFavorites] = useState<FilterFavorite[]>(loadFavorites)
  const [activeFavId, setActiveFavId] = useState<string | null>(null)
  const [savingName, setSavingName] = useState('')
  const [showSaveInput, setShowSaveInput] = useState(false)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [bulkField, setBulkField] = useState('')
  const [bulkValue, setBulkValue] = useState('')
  const [isBulkPending, setIsBulkPending] = useState(false)
  const [viewMode, setViewMode] = useState<'table' | 'calendar' | 'kanban' | 'tags'>(
    () => (searchParams.get('account') || searchParams.get('accounts') || searchParams.get('tag')) ? 'table' : 'calendar'
  )
  const [lastTagParam, setLastTagParam] = useState(tagParam)
  if (tagParam !== lastTagParam) {
    setLastTagParam(tagParam)
    if (tagParam) { setAdvFilter(tagFilter(tagParam)); setShowFilters(true); setYear(null); setViewMode('table') }
  }
  const filterByTag = (id: number) => {
    setAdvFilter(tagFilter(String(id))); setActiveFavId(null); setShowFilters(true); setYear(null); setViewMode('table')
  }
  const [showYearPicker, setShowYearPicker] = useState(false)
  const [showSearch, setShowSearch] = useState(false)
  const [quickSearch, setQuickSearch] = useState('')
  const [quickStatus, setQuickStatus] = useState<QuickStatus>(
    () => searchParams.get('borradores') ? { ...NO_QUICK, draft: true } : NO_QUICK,
  )
  // Desde el aviso del móvil (caulky://open/movements?borradores=1), también con la página ya abierta
  const draftsParam = searchParams.get('borradores')
  const [lastDraftsParam, setLastDraftsParam] = useState(draftsParam)
  if (draftsParam !== lastDraftsParam) {
    setLastDraftsParam(draftsParam)
    if (draftsParam) setQuickStatus({ ...NO_QUICK, draft: true })
  }
  // Ya se ven los borradores: fuera el aviso del móvil
  useEffect(() => { ackDetected() }, [])
  // Avisos del móvil sin reconocer (?avisos=1 desde la notificación del móvil)
  const { data: notices = [] } = useQuery({ queryKey: ['detected-notices'], queryFn: getNotices })
  const noticesParam = searchParams.get('avisos')
  const [showNotices, setShowNotices] = useState(() => !!noticesParam)
  const [lastNoticesParam, setLastNoticesParam] = useState(noticesParam)
  if (noticesParam !== lastNoticesParam) {
    setLastNoticesParam(noticesParam)
    if (noticesParam) setShowNotices(true)
  }
  const openCreatedDraft = (id: number) => {
    setShowNotices(false)
    getMovement(id).then(mv => confirmDraft(mv)).catch(() => {})
  }
  const colPickerRef = useRef<HTMLDivElement>(null)
  const yearPickerRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const selectAllRef = useRef<HTMLInputElement>(null)
  const exportPickerRef = useRef<HTMLDivElement>(null)
  const [showExportPicker, setShowExportPicker] = useState(false)
  const [exportFields, setExportFields] = useState<Set<string>>(() => new Set(EXPORT_FIELDS.map(f => f.key)))
  const qc = useQueryClient()
  const [dayOrder, setDayOrder] = useState<Record<string, number[]>>(() => {
    try { return JSON.parse(localStorage.getItem('movements-day-order') ?? '{}') } catch { return {} }
  })
  const rowDragRef = useRef<{ id: number; date: string } | null>(null)
  const [rowDragOver, setRowDragOver] = useState<number | null>(null)

  const activeFilterCount = advFilter.conditions.length

  const applyFilter = (f: AdvancedFilter, favId: string | null = null) => {
    setAdvFilter(f); setActiveFavId(favId); setShowFilters(f.conditions.length > 0)
  }

  const commitSave = () => {
    const name = savingName.trim(); if (!name) return
    const fav: FilterFavorite = { id: Date.now().toString(), name, filter: advFilter }
    const next = [...favorites, fav]; setFavorites(next); saveFavorites(next)
    setActiveFavId(fav.id); setSavingName(''); setShowSaveInput(false)
  }

  const deleteFavorite = (id: string) => {
    const next = favorites.filter(f => f.id !== id); setFavorites(next); saveFavorites(next)
    if (activeFavId === id) setActiveFavId(null)
  }

  const toggleSelect = (id: number, e: React.MouseEvent) => {
    e.stopPropagation()
    setSelected(prev => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next })
  }
  const toggleAll = () => {
    const allSelected = filteredMovements.length > 0 && filteredMovements.every(m => selected.has(m.id))
    setSelected(allSelected ? new Set() : new Set(filteredMovements.map(m => m.id)))
  }

  const clearBulk = () => { setSelected(new Set()); setBulkField(''); setBulkValue('') }

  function exportCSV() {
    const selectedMvs = filteredMovements.filter(mv => selected.has(mv.id))
    const flds = EXPORT_FIELDS.filter(f => exportFields.has(f.key))
    const headers = flds.map(f => f.label)
    const rows = selectedMvs.map(mv => flds.map(f => {
      switch (f.key) {
        case 'date':      return mv.date
        case 'bank_date': return mv.bank_date ?? ''
        case 'name':      return mv.name
        case 'type':      return typeMap[mv.movement_type_id ?? 0]?.name ?? ''
        case 'group':     return mv.label ?? ''
        case 'money':     return String(mv.dinero)
        case 'paid':      return mv.paid ? t('common.yes') : t('common.no')
        case 'no_count':  return mv.no_count ? t('common.yes') : t('common.no')
        case 'notes':     return mv.notes ?? ''
        case 'account':   return mv.account_id ? (accountMap[mv.account_id] ?? '') : ''
        default:          return ''
      }
    }))
    const csv = [headers, ...rows].map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href = url; a.download = 'movimientos.csv'; a.click()
    URL.revokeObjectURL(url)
    setShowExportPicker(false)
  }

  const bulkDelete = async () => {
    if (!confirm(t('movements.bulkDeleteConfirm').replace('{n}', String(selected.size)))) return
    setIsBulkPending(true)
    try {
      await Promise.all([...selected].map(id => deleteMovement(id)))
      qc.invalidateQueries({ queryKey: ['movements'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      qc.invalidateQueries({ queryKey: ['annual'] })
      qc.invalidateQueries({ queryKey: ['accounts-summary'] })
      clearBulk()
    } finally { setIsBulkPending(false) }
  }

  const bulkDuplicate = async () => {
    setIsBulkPending(true)
    try {
      const mvs = filteredMovements.filter(m => selected.has(m.id))
      await Promise.all(mvs.map(mv => createMovement(duplicatePayload(mv))))
      qc.invalidateQueries({ queryKey: ['movements'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      qc.invalidateQueries({ queryKey: ['annual'] })
      clearBulk()
    } finally { setIsBulkPending(false) }
  }

  const bulkApply = async () => {
    if (!bulkField) return
    if (bulkField === 'tag_add' || bulkField === 'tag_remove') {
      setIsBulkPending(true)
      try {
        let tagId = parseInt(bulkValue)
        if (bulkValue === 'new') {
          const name = window.prompt('Nombre de la etiqueta nueva (p. ej. «Seguro coche»)')?.trim()
          if (!name) return
          const existing = allTags.find(tg => tg.name.toLowerCase() === name.toLowerCase())
          tagId = existing ? existing.id : (await createTag({ name })).id
        }
        if (!tagId) return
        const ids = [...selected]
        await (bulkField === 'tag_add' ? applyTags(ids, [tagId]) : applyTags(ids, [], [tagId]))
        qc.invalidateQueries({ queryKey: ['movements'] })
        qc.invalidateQueries({ queryKey: ['tags'] })
        clearBulk()
      } catch (e) {
        alert((e as { response?: { data?: { detail?: string } } }).response?.data?.detail ?? 'No se pudieron cambiar las etiquetas')
      } finally { setIsBulkPending(false) }
      return
    }
    let payload: Record<string, unknown> = {}
    switch (bulkField) {
      case 'account_id':
        payload = { account_id: bulkValue ? (parseInt(bulkValue) || null) : null }; break
      case 'movement_type_id':
        payload = { movement_type_id: bulkValue ? (parseInt(bulkValue) || null) : null }; break
      case 'paid': case 'no_count':
        payload = { [bulkField]: bulkValue === 'true' }; break
      case 'money':
        payload = { money: parseFloat(bulkValue) }; break
      case 'name':
        if (!bulkValue.trim()) return
        payload = { name: bulkValue.trim() }; break
      default:
        payload = { [bulkField]: bulkValue || null }
    }
    setIsBulkPending(true)
    try {
      await Promise.all([...selected].map(id => updateMovement(id, payload)))
      qc.invalidateQueries({ queryKey: ['movements'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      qc.invalidateQueries({ queryKey: ['annual'] })
      qc.invalidateQueries({ queryKey: ['accounts-summary'] })
      clearBulk()
    } finally { setIsBulkPending(false) }
  }

  const BSEL = 'border border-blue-200 dark:border-blue-700 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 rounded-lg px-2.5 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400'

  const bulkValueInput = () => {
    switch (bulkField) {
      case 'tag_add': case 'tag_remove': {
        // Para quitar, solo las que lleva alguno de los seleccionados
        const inSel = new Set(filteredMovements.filter(mv => selected.has(mv.id)).flatMap(mv => mv.tag_ids ?? []))
        const list = bulkField === 'tag_add' ? allTags : allTags.filter(tg => inSel.has(tg.id))
        return (
          <select value={bulkValue} onChange={e => setBulkValue(e.target.value)} className={BSEL}>
            <option value="">{t('movements.choose')}</option>
            {list.map(tg => <option key={tg.id} value={tg.id}>{tg.name}</option>)}
            {bulkField === 'tag_add' && <option value="new">＋ Nueva etiqueta…</option>}
          </select>
        )
      }
      case 'account_id':
        return (
          <select value={bulkValue} onChange={e => setBulkValue(e.target.value)} className={BSEL}>
            <option value="">{t('movements.choose')}</option>
            <option value="0">{t('movements.bulkNoAccount')}</option>
            {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        )
      case 'movement_type_id':
        return (
          <select value={bulkValue} onChange={e => setBulkValue(e.target.value)} className={BSEL}>
            <option value="">{t('movements.choose')}</option>
            <option value="0">{t('movements.bulkNoCategory')}</option>
            {types.map(tp => <option key={tp.id} value={tp.id}>{tp.name}</option>)}
          </select>
        )
      case 'paid': case 'no_count':
        return (
          <select value={bulkValue} onChange={e => setBulkValue(e.target.value)} className={BSEL}>
            <option value="">{t('movements.choose')}</option>
            <option value="true">{t('common.yes')}</option>
            <option value="false">{t('common.no')}</option>
          </select>
        )
      case 'date': case 'bank_date':
        return <input type="date" value={bulkValue} onChange={e => setBulkValue(e.target.value)} className={BSEL} />
      case 'name':
        return <input type="text" value={bulkValue} onChange={e => setBulkValue(e.target.value)} placeholder={t('movements.bulkNewName')} className={BSEL + ' min-w-[160px]'} />
      case 'notes':
        return <input type="text" value={bulkValue} onChange={e => setBulkValue(e.target.value)} placeholder={t('movements.bulkNewValue')} className={BSEL + ' min-w-[160px]'} />
      case 'money':
        return <input type="number" step="0.01" value={bulkValue} onChange={e => setBulkValue(e.target.value)} placeholder={t('movements.bulkAmountPh')} className={BSEL + ' w-28'} />
      default: return null
    }
  }
  const toggleSort = (key: ColKey) =>
    setSorts(prev => {
      const idx = prev.findIndex(s => s.key === key)
      if (idx === -1) return [...prev, { key, dir: 'desc' }]
      if (prev[idx].dir === 'desc') return prev.map((s, i) => i === idx ? { ...s, dir: 'asc' } : s)
      return prev.filter((_, i) => i !== idx)
    })

  const moveSortUp = (i: number) =>
    setSorts(prev => { const next = [...prev]; [next[i - 1], next[i]] = [next[i], next[i - 1]]; return next })

  const moveSortDown = (i: number) =>
    setSorts(prev => { const next = [...prev]; [next[i], next[i + 1]] = [next[i + 1], next[i]]; return next })

  const toggleSortDir = (i: number) =>
    setSorts(prev => prev.map((s, idx) => idx === i ? { ...s, dir: s.dir === 'asc' ? 'desc' : 'asc' } : s))

  const removeSort = (i: number) => setSorts(prev => prev.filter((_, idx) => idx !== i))

  const addSortCriterion = (key: ColKey) => setSorts(prev => [...prev, { key, dir: 'desc' }])

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (colPickerRef.current && !colPickerRef.current.contains(e.target as Node))
        setShowColPicker(false)
      if (yearPickerRef.current && !yearPickerRef.current.contains(e.target as Node))
        setShowYearPicker(false)
      if (exportPickerRef.current && !exportPickerRef.current.contains(e.target as Node))
        setShowExportPicker(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  useEffect(() => {
    if (!selectAllRef.current) return
    const total = filteredMovements.length
    const n = filteredMovements.filter(m => selected.has(m.id)).length
    selectAllRef.current.checked = total > 0 && n === total
    selectAllRef.current.indeterminate = n > 0 && n < total
  })

  const toggleCol = (key: ColKey) => {
    const next = new Set(visibleCols)
    if (next.has(key)) { if (next.size > 1) next.delete(key) } else next.add(key)
    setVisibleCols(next); saveSet('movements-cols', next)
  }

  const startResize = (key: ColKey, e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation()
    const startX = e.clientX, startW = colWidths[key]
    const onMove = (ev: MouseEvent) => {
      const w = Math.max(50, startW + ev.clientX - startX)
      setColWidths(prev => { const next = { ...prev, [key]: w }; syncPref('movements-widths', JSON.stringify(next)); return next })
    }
    const onUp = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }
    document.addEventListener('mousemove', onMove); document.addEventListener('mouseup', onUp)
  }

  const reorderCol = (from: ColKey, to: ColKey, side: 'left' | 'right') => {
    if (from === to) return
    const order = [...colOrder]
    order.splice(order.indexOf(from), 1)
    const toIdx = order.indexOf(to)
    order.splice(side === 'right' ? toIdx + 1 : toIdx, 0, from)
    setColOrder(order)
    syncPref('movements-col-order', JSON.stringify(order))
  }

  const { data: allMovementsForYears = [] } = useQuery({
    queryKey: ['movements-all'],
    queryFn: () => getMovements(),
  })
  const availableYears = useMemo(() =>
    [...new Set(allMovementsForYears.map(mv => new Date(mv.date + 'T00:00:00').getFullYear()))].sort((a, b) => b - a)
  , [allMovementsForYears])

  const { data: movements = [], isLoading } = useQuery({
    queryKey: ['movements', year],
    queryFn: () => getMovements(year !== null ? { year } : undefined),
  })
  const { data: types = [] } = useQuery({ queryKey: ['movement-types'], queryFn: getMovementTypes })
  const { data: allTags = [] } = useQuery({ queryKey: ['tags'], queryFn: getTags, staleTime: 60_000 })
  const { data: groups = [] } = useQuery({ queryKey: ['groups'], queryFn: getGroups })
  const typeMap = Object.fromEntries(types.map(t => [t.id, { name: t.name, color: t.color }]))
  const typeToGroupMap = useMemo(() => Object.fromEntries(types.map(t => [t.id, t.income_expense_group_id])), [types])
  const { data: accountsSummary } = useQuery({ queryKey: ['accounts-summary'], queryFn: () => import('../api/accounts').then(m => m.getAccountsSummary()) })
  const accounts = accountsSummary?.accounts ?? []
  const accountMap = useMemo(() => Object.fromEntries(accounts.map(a => [a.id, a.name])), [accounts])

  // Cómo se ve el libro desde la cuenta activa: importes y saldo salen de aquí
  const perspective = useMemo(
    () => buildPerspective(accountFilter, accounts, types),
    [accountFilter, accounts, types]
  )
  const activeAccount = useMemo(
    () => accountFilter !== null ? accounts.find(a => a.id === accountFilter) ?? null : null,
    [accountFilter, accounts]
  )

  // Daily balance: shown only when a specific account is filtered.
  const dailyBalance = useMemo(() => {
    if (!perspective || !activeAccount) return new Map<string, number>()

    const byDate = new Map<string, number>()
    for (const mv of allMovementsForYears) {
      const delta = balanceDelta(mv, perspective)
      if (delta === null) continue
      byDate.set(mv.date, (byDate.get(mv.date) ?? 0) + delta)
    }

    const dates = [...byDate.keys()].sort((a, b) => b.localeCompare(a))
    const map = new Map<string, number>()
    let bal = activeAccount.balance
    for (const date of dates) {
      map.set(date, bal)
      bal -= byDate.get(date)!
    }
    return map
  }, [allMovementsForYears, perspective, activeAccount])

  const sortedMovements = useMemo(() => {
    if (sorts.length === 0) {
      if (Object.keys(dayOrder).length === 0) return movements
      const apiPos = new Map(movements.map((mv, i) => [mv.id, i]))
      return [...movements].sort((a, b) => {
        if (a.date !== b.date) return apiPos.get(a.id)! - apiPos.get(b.id)!
        const order = dayOrder[a.date]
        if (!order) return apiPos.get(a.id)! - apiPos.get(b.id)!
        const pa = order.indexOf(a.id), pb = order.indexOf(b.id)
        if (pa !== -1 && pb !== -1) return pa - pb
        return apiPos.get(a.id)! - apiPos.get(b.id)!
      })
    }
    return [...movements].sort((a, b) => {
      for (const s of sorts) {
        const cmp = compareBySort(a, b, s, typeMap, dayOrder)
        if (cmp !== 0) return cmp
      }
      return 0
    })
  }, [movements, sorts, typeMap, dayOrder])

  const baseFilteredMovements = useMemo(() => {
    const base = applyAdvancedFilter(sortedMovements, advFilter, typeToGroupMap)
    const searched = !quickSearch.trim() ? base : base.filter(mv => mv.name.toLowerCase().includes(quickSearch.toLowerCase()))
    // multi-account filter (from real accounts)
    if (accountsFilter.length > 0) {
      const idSet = new Set(accountsFilter)
      const linkedTypeIds = new Set(
        types.filter(tp => tp.linked_account_id != null && idSet.has(tp.linked_account_id)).map(tp => tp.id)
      )
      return searched.filter(mv => {
        if (mv.is_transfer) return (mv.account_id != null && idSet.has(mv.account_id)) || (mv.from_account_id != null && idSet.has(mv.from_account_id))
        if (mv.account_id != null && idSet.has(mv.account_id)) return true
        if (mv.movement_type_id != null && linkedTypeIds.has(mv.movement_type_id)) return true
        if (mv.huchas?.some(h => idSet.has(h.account_id))) return true
        return false
      })
    }
    if (accountFilter === null) return searched
    const acc = accounts.find(a => a.id === accountFilter)
    const linkedTypeIds = acc?.is_main
      ? null
      : new Set(types.filter(tp => tp.linked_account_id === accountFilter).map(tp => tp.id))
    return searched.filter(mv => {
      if (mv.is_transfer) return mv.account_id === accountFilter || mv.from_account_id === accountFilter
      if (mv.account_id === accountFilter) return true
      if (acc?.is_main && !mv.account_id) return true
      if (linkedTypeIds && mv.movement_type_id != null && linkedTypeIds.has(mv.movement_type_id)) return true
      if (mv.huchas?.some(h => h.account_id === accountFilter)) return true
      return false
    })
  }, [sortedMovements, advFilter, typeToGroupMap, quickSearch, accountFilter, accountsFilter, accounts, types])

  // Filtro rápido (sin pagar / no cuenta): se aplica encima del resto de filtros
  const filteredMovements = useMemo(
    () => baseFilteredMovements.filter(mv => passesQuick(mv, quickStatus)),
    [baseFilteredMovements, quickStatus],
  )
  const quickCounts = useMemo(() => ({
    unpaid: baseFilteredMovements.filter(mv => !mv.paid).length,
    noCount: baseFilteredMovements.filter(mv => mv.no_count && !mv.draft).length,
    draft: baseFilteredMovements.filter(mv => mv.draft).length,
  }), [baseFilteredMovements])

  // Dates that have more than one movement in the current view (eligible for drag reorder)
  const sameDayDates = useMemo(() => {
    const counts = new Map<string, number>()
    for (const mv of filteredMovements) counts.set(mv.date, (counts.get(mv.date) ?? 0) + 1)
    return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([d]) => d))
  }, [filteredMovements])

  // For date-grouped view: maps the first movement's id in each day → rowspan count.
  // Movements that are NOT first in their day are absent from this map (their balance cell is skipped).
  const daySpans = useMemo(() => {
    const grouped = sorts.length === 0 || sorts[0]?.key === 'date'
    if (!grouped) return new Map<number, number>()
    const firstId = new Map<string, number>()
    const count = new Map<string, number>()
    for (const mv of filteredMovements) {
      if (!firstId.has(mv.date)) firstId.set(mv.date, mv.id)
      count.set(mv.date, (count.get(mv.date) ?? 0) + 1)
    }
    const result = new Map<number, number>()
    for (const [date, id] of firstId.entries()) result.set(id, count.get(date)!)
    return result
  }, [filteredMovements, sorts])

  function reorderDay(date: string, fromId: number, toId: number) {
    const dayMvIds = filteredMovements.filter(mv => mv.date === date).map(mv => mv.id)
    const existing = dayOrder[date]
    let order = existing
      ? [...existing.filter(id => dayMvIds.includes(id)), ...dayMvIds.filter(id => !existing.includes(id))]
      : [...dayMvIds]
    const withoutFrom = order.filter(id => id !== fromId)
    const toIdx = withoutFrom.indexOf(toId)
    if (toIdx === -1) return
    withoutFrom.splice(toIdx, 0, fromId)
    const next = { ...dayOrder, [date]: withoutFrom }
    setDayOrder(next)
    syncPref('movements-day-order', JSON.stringify(next))
  }

  const updateMut = useMutation({
    mutationFn: ({ id, data }: { id: number; data: object }) => updateMovement(id, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['movements'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      qc.invalidateQueries({ queryKey: ['annual'] })
      qc.invalidateQueries({ queryKey: ['accounts-summary'] })
      setDraft(null)
    },
  })

  const deleteMut = useMutation({
    mutationFn: deleteMovement,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['movements'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      qc.invalidateQueries({ queryKey: ['annual'] })
      qc.invalidateQueries({ queryKey: ['accounts-summary'] })
    },
  })

  const enterEdit = (e: React.MouseEvent, mv: Movement) => {
    e.stopPropagation()
    if (draft?.id === mv.id) return
    setDraft(toDraft(mv))
  }

  const setField = <K extends keyof DraftRow>(k: K, v: DraftRow[K]) =>
    setDraft(d => d ? { ...d, [k]: v } : d)

  const saveRow = (mv: Movement) => {
    if (!draft || draft.id !== mv.id) return
    updateMut.mutate({ id: mv.id, data: draftPayload(draft, mv) })
  }

  const visibleList = colOrder.filter(k => visibleCols.has(k)).map(k => COLS.find(c => c.key === k)!)

  const thCls = (align: string) =>
    `py-3 text-${align} text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 relative select-none overflow-hidden`

  // Balance column only makes sense when rows are in date order
  const showBalance = (sorts.length === 0 || sorts[0]?.key === 'date') && accountFilter !== null

  return (
    <div className="p-3 md:p-6 space-y-4">
      {showForm && <MovementForm onClose={() => setShowForm(false)} />}
      {showNotices && <NoticesModal onClose={() => setShowNotices(false)} onCreated={openCreatedDraft} />}
      {selectedMv && (
        <MovementDetailModal
          movement={selectedMv}
          types={types}
          onClose={() => setSelectedMv(null)}
        />
      )}
      {ctxMenu && (
        <MovementContextMenu
          menu={ctxMenu}
          onDuplicate={mv => { createMovement(duplicatePayload(mv)).then(() => { qc.invalidateQueries({ queryKey: ['movements'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }) }) }}
          onDelete={mv => { if (confirm(t('movements.deleteConfirm').replace('{name}', mv.name))) deleteMut.mutate(mv.id) }}
          onClose={() => setCtxMenu(null)}
        />
      )}

      <div className="flex flex-wrap items-center gap-2 justify-between">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex items-center gap-1 bg-gray-100 dark:bg-gray-800 rounded-lg p-1">
            <button onClick={() => setViewMode('calendar')} className={`p-1.5 rounded-md transition-colors ${viewMode === 'calendar' ? 'bg-white dark:bg-gray-700 shadow-sm text-gray-800 dark:text-gray-100' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`} title={t('movements.calendarTitle')}>
              <CalendarDays className="w-4 h-4" />
            </button>
            <button onClick={() => setViewMode('table')} className={`p-1.5 rounded-md transition-colors ${viewMode === 'table' ? 'bg-white dark:bg-gray-700 shadow-sm text-gray-800 dark:text-gray-100' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`} title={t('movements.tableTitle')}>
              <Table2 className="w-4 h-4" />
            </button>
            <button onClick={() => setViewMode('kanban')} className={`p-1.5 rounded-md transition-colors ${viewMode === 'kanban' ? 'bg-white dark:bg-gray-700 shadow-sm text-gray-800 dark:text-gray-100' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`} title={t('movements.kanbanTitle')}>
              <LayoutGrid className="w-4 h-4" />
            </button>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-gray-800 dark:text-white flex items-center gap-2">
            {t('movements.title')}
            <div ref={yearPickerRef} className="relative">
              <button
                onClick={() => setShowYearPicker(v => !v)}
                className="flex items-center gap-1 text-2xl font-bold text-gray-800 dark:text-white hover:text-gray-500 dark:hover:text-gray-400 transition-colors"
              >
                {year ?? t('movements.all')}
                <ChevronDown className="w-5 h-5 mt-0.5 text-gray-400" />
              </button>
              {showYearPicker && (
                <div className="absolute left-0 top-full mt-1 z-30 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-xl shadow-lg py-1 min-w-[100px]">
                  {[null, ...availableYears].map(y => (
                    <button
                      key={y ?? 'all'}
                      onClick={() => { setYear(y); setShowYearPicker(false) }}
                      className={`w-full text-left px-4 py-1.5 text-sm transition-colors ${
                        year === y
                          ? 'font-semibold text-gray-900 dark:text-white bg-gray-50 dark:bg-gray-800'
                          : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'
                      }`}
                    >
                      {y ?? t('movements.all')}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </h1>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          {/* Favoritos guardados */}
          {favorites.map(fav => (
            <button key={fav.id} onClick={() => applyFilter(fav.filter, fav.id)}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
                activeFavId === fav.id
                  ? 'bg-gray-800 dark:bg-gray-100 text-white dark:text-gray-900 border-transparent'
                  : 'bg-white dark:bg-gray-900 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'
              }`}>
              {fav.name}
            </button>
          ))}

          {/* Búsqueda rápida */}
          {showSearch && (
            <input
              ref={searchInputRef}
              autoFocus
              type="text"
              value={quickSearch}
              onChange={e => setQuickSearch(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape') { setShowSearch(false); setQuickSearch('') } }}
              placeholder={t('movements.searchPh')}
              className="border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-100 placeholder-gray-400 rounded-lg px-3 py-1.5 text-sm w-44 focus:outline-none focus:ring-2 focus:ring-gray-300 dark:focus:ring-gray-600"
            />
          )}
          <button
            onClick={() => { const next = !showSearch; setShowSearch(next); if (!next) setQuickSearch('') }}
            title={t('movements.searchTitle')}
            className={`p-1.5 rounded-lg border transition-colors ${
              showSearch || quickSearch
                ? 'bg-gray-800 dark:bg-gray-100 text-white dark:text-gray-900 border-transparent'
                : 'bg-white dark:bg-gray-900 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
          </button>

          {/* Orden */}
          <button onClick={() => setShowSortPanel(v => !v)} title={t('movements.sortBtn')}
            className={`relative p-1.5 border rounded-lg transition-colors ${
              showSortPanel || sorts.length > 0
                ? 'bg-gray-800 dark:bg-gray-100 text-white dark:text-gray-900 border-transparent'
                : 'bg-white dark:bg-gray-900 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'
            }`}>
            <ArrowUpDown className="w-3.5 h-3.5" strokeWidth={1.5} />
            {sorts.length > 0 && (
              <span className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-violet-500 text-white text-[10px] flex items-center justify-center font-bold">{sorts.length}</span>
            )}
          </button>

          {/* Vista agrupada por etiquetas */}
          <button onClick={() => setViewMode(v => v === 'tags' ? 'table' : 'tags')} title="Agrupar por etiquetas"
            className={`p-1.5 border rounded-lg transition-colors ${
              viewMode === 'tags'
                ? 'bg-gray-800 dark:bg-gray-100 text-white dark:text-gray-900 border-transparent'
                : 'bg-white dark:bg-gray-900 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'
            }`}>
            <TagIcon className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>

          {/* Filtro rápido: sin pagar / no cuenta */}
          <div className="flex rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 overflow-hidden">
            <button onClick={() => setQuickStatus(q => ({ ...q, unpaid: !q.unpaid }))} title={t('movements.quickUnpaid')}
              className={`flex items-center gap-1 px-2 py-1.5 text-xs font-semibold transition-colors ${
                quickStatus.unpaid
                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400'
                  : 'text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'
              }`}>
              <Clock className="w-3.5 h-3.5" strokeWidth={2} />
              <span className="tabular-nums">{quickCounts.unpaid}</span>
            </button>
            <button onClick={() => setQuickStatus(q => ({ ...q, noCount: !q.noCount }))} title={t('movements.quickNoCount')}
              className={`flex items-center gap-1 px-2 py-1.5 text-xs font-semibold border-l border-gray-200 dark:border-gray-700 transition-colors ${
                quickStatus.noCount
                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                  : 'text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'
              }`}>
              <EyeOff className="w-3.5 h-3.5" strokeWidth={2} />
              <span className="tabular-nums">{quickCounts.noCount}</span>
            </button>
            {/* Borradores (gastos detectados en el móvil): solo si hay alguno o el filtro está puesto */}
            {(quickCounts.draft > 0 || quickStatus.draft) && (
              <button onClick={() => setQuickStatus(q => ({ ...q, draft: !q.draft }))} title="Borradores detectados en el móvil"
                className={`flex items-center gap-1 px-2 py-1.5 text-xs font-semibold border-l border-gray-200 dark:border-gray-700 transition-colors ${
                  quickStatus.draft
                    ? 'bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300'
                    : 'text-violet-600 dark:text-violet-400 hover:bg-violet-50 dark:hover:bg-violet-950/40'
                }`}>
                <Smartphone className="w-3.5 h-3.5" strokeWidth={2} />
                <span className="tabular-nums">{quickCounts.draft}</span>
              </button>
            )}
          </div>

          {/* Avisos del móvil que no se supieron leer */}
          {notices.length > 0 && (
            <button onClick={() => setShowNotices(true)} title="Avisos del móvil sin reconocer: dime qué son"
              className="flex items-center gap-1 px-2 py-1.5 text-xs font-semibold border rounded-lg border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40">
              <MessageCircleQuestion className="w-3.5 h-3.5" strokeWidth={2} />
              <span className="tabular-nums">{notices.length}</span>
            </button>
          )}

          {/* Filtros */}
          <button onClick={() => setShowFilters(v => !v)} title={t('movements.filtersBtn')}
            className={`relative p-1.5 border rounded-lg transition-colors ${
              showFilters || activeFilterCount > 0
                ? 'bg-gray-800 dark:bg-gray-100 text-white dark:text-gray-900 border-transparent'
                : 'bg-white dark:bg-gray-900 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'
            }`}>
            <Filter className="w-3.5 h-3.5" strokeWidth={1.5} />
            {activeFilterCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-blue-500 text-white text-[10px] flex items-center justify-center font-bold">{activeFilterCount}</span>
            )}
          </button>
          <button onClick={() => setShowForm(true)} title={t('movements.newBtn')}
            className="p-1.5 border border-transparent bg-gray-900 dark:bg-white text-white dark:text-gray-900 rounded-lg hover:bg-gray-700 dark:hover:bg-gray-100 transition-colors">
            <Plus className="w-3.5 h-3.5" strokeWidth={2.5} />
          </button>
        </div>
      </div>

      {showSortPanel && (
        <div className="rounded-xl border border-gray-100 dark:border-gray-800 bg-white dark:bg-gray-900 p-3 space-y-2">
          {sorts.length === 0 && (
            <p className="text-xs text-gray-400 dark:text-gray-500 px-1">{t('movements.sortPanelEmpty')}</p>
          )}
          {sorts.map((s, i) => (
            <div key={s.key} className="flex items-center gap-2">
              <div className="flex flex-col gap-0.5">
                <button disabled={i === 0} onClick={() => moveSortUp(i)} className="p-0.5 text-gray-300 dark:text-gray-600 hover:text-gray-500 dark:hover:text-gray-400 disabled:opacity-20 disabled:cursor-not-allowed">
                  <ChevronUp className="w-3 h-3" />
                </button>
                <button disabled={i === sorts.length - 1} onClick={() => moveSortDown(i)} className="p-0.5 text-gray-300 dark:text-gray-600 hover:text-gray-500 dark:hover:text-gray-400 disabled:opacity-20 disabled:cursor-not-allowed">
                  <ChevronDown className="w-3 h-3" />
                </button>
              </div>
              <span className="w-5 h-5 rounded-full bg-violet-100 dark:bg-violet-900/40 text-violet-600 dark:text-violet-400 text-[10px] font-bold flex items-center justify-center shrink-0">{i + 1}</span>
              <span className="flex-1 text-sm text-gray-700 dark:text-gray-200">{COLS.find(c => c.key === s.key)?.label}</span>
              <button onClick={() => toggleSortDir(i)} className="flex items-center gap-1 px-2 py-1 rounded-md border border-gray-200 dark:border-gray-700 text-xs text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors">
                {s.dir === 'desc' ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
                {sortDirLabel(s.key, s.dir)}
              </button>
              <button onClick={() => removeSort(i)} className="p-1 text-gray-300 dark:text-gray-600 hover:text-red-400 transition-colors">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
          {sorts.length < COLS.length && (
            <div className="pt-1 border-t border-gray-100 dark:border-gray-800">
              <select
                value=""
                onChange={e => { if (e.target.value) addSortCriterion(e.target.value as ColKey) }}
                className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 text-sm rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-violet-400"
              >
                <option value="">{t('movements.sortAdd')}</option>
                {COLS.filter(c => !sorts.find(s => s.key === c.key)).map(c => (
                  <option key={c.key} value={c.key}>{c.label}</option>
                ))}
              </select>
              {sorts.length > 0 && (
                <button onClick={() => setSorts([])} className="ml-2 text-xs text-gray-400 dark:text-gray-600 hover:text-gray-600 dark:hover:text-gray-400 transition-colors">
                  {t('movements.clearSort')}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {showFilters && (
        <div className="space-y-2">
          {favorites.length > 0 && (
            <div className="flex flex-wrap gap-2 px-1">
              {favorites.map(fav => (
                <span key={fav.id} className={`flex items-center gap-1 rounded-lg text-sm border transition-colors ${
                  activeFavId === fav.id
                    ? 'bg-gray-800 dark:bg-gray-100 text-white dark:text-gray-900 border-transparent'
                    : 'bg-white dark:bg-gray-900 border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400'
                }`}>
                  <button onClick={() => applyFilter(fav.filter, fav.id)} className="pl-3 pr-1 py-1">{fav.name}</button>
                  <button onClick={() => deleteFavorite(fav.id)} className={`pr-2 py-1 transition-colors ${activeFavId === fav.id ? 'text-gray-400 hover:text-white' : 'text-gray-300 dark:text-gray-600 hover:text-red-400'}`}>
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <FilterPanel filter={advFilter} onChange={f => { setAdvFilter(f); setActiveFavId(null) }} types={types} groups={groups} />
        </div>
      )}

      {accountFilter !== null && (
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-2 px-3 py-1.5 bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 rounded-lg text-sm text-blue-700 dark:text-blue-300">
            <span className="font-medium">{accounts.find(a => a.id === accountFilter)?.name ?? `#${accountFilter}`}</span>
            <button onClick={() => setAccountFilter(null)} className="text-blue-400 hover:text-blue-600 dark:hover:text-blue-200 ml-0.5">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {showFilters && activeFilterCount > 0 && (
        <div className="flex items-center gap-2">
          {showSaveInput ? (
            <>
              <input
                autoFocus
                type="text"
                value={savingName}
                onChange={e => setSavingName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') commitSave(); if (e.key === 'Escape') { setShowSaveInput(false); setSavingName('') } }}
                placeholder={t('movements.filterNamePh')}
                className="border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-100 placeholder-gray-400 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-300 dark:focus:ring-gray-600"
              />
              <button onClick={commitSave} disabled={!savingName.trim()} className="px-3 py-1.5 bg-gray-900 dark:bg-white text-white dark:text-gray-900 text-sm font-medium rounded-lg hover:bg-gray-700 disabled:opacity-40 transition-colors">
                {t('common.save')}
              </button>
              <button onClick={() => { setShowSaveInput(false); setSavingName('') }} className="px-3 py-1.5 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700">
                {t('common.cancel')}
              </button>
            </>
          ) : (
            <button onClick={() => setShowSaveInput(true)} className="flex items-center gap-1.5 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200 transition-colors">
              <Bookmark className="w-3.5 h-3.5" strokeWidth={1.5} />
              {t('movements.saveFilter')}
            </button>
          )}
        </div>
      )}

      {selected.size > 0 && (
        <div className="flex items-center gap-2.5 flex-wrap px-4 py-2.5 bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 rounded-xl text-sm">
          <span className="font-semibold text-blue-700 dark:text-blue-300 shrink-0">
            {selected.size} {t('movements.nSelected')}
          </span>

          <div className="w-px h-4 bg-blue-200 dark:bg-blue-700 shrink-0" />

          <button onClick={bulkDelete} disabled={isBulkPending}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/40 border border-red-200 dark:border-red-800 transition-colors disabled:opacity-50">
            <Trash2 className="w-3.5 h-3.5" />
            {t('common.delete')}
          </button>
          <button onClick={bulkDuplicate} disabled={isBulkPending}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700 border border-blue-200 dark:border-blue-800 transition-colors disabled:opacity-50">
            <Copy className="w-3.5 h-3.5" />
            {t('movements.duplicate')}
          </button>

          <div className="relative" ref={exportPickerRef}>
            <button onClick={() => setShowExportPicker(v => !v)}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border transition-colors ${showExportPicker ? 'bg-gray-100 dark:bg-gray-700 border-blue-300 dark:border-blue-700 text-gray-700 dark:text-gray-200' : 'bg-white dark:bg-gray-800 border-blue-200 dark:border-blue-800 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700'}`}>
              <Download className="w-3.5 h-3.5" />
              {t('movements.exportBtn')}
            </button>
            {showExportPicker && (
              <div className="absolute left-0 top-full mt-1 z-30 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl shadow-xl p-3 min-w-[190px]">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide">{t('movements.exportFields')}</span>
                  <div className="flex gap-2 text-xs">
                    <button onClick={() => setExportFields(new Set(EXPORT_FIELDS.map(f => f.key)))} className="text-blue-500 hover:text-blue-700 dark:hover:text-blue-300">{t('movements.exportAll')}</button>
                    <button onClick={() => setExportFields(new Set())} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">{t('movements.exportNone')}</button>
                  </div>
                </div>
                {EXPORT_FIELDS.map(f => (
                  <label key={f.key} className="flex items-center gap-2 px-1 py-1 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer">
                    <input type="checkbox" checked={exportFields.has(f.key)}
                      onChange={() => setExportFields(prev => { const n = new Set(prev); n.has(f.key) ? n.delete(f.key) : n.add(f.key); return n })}
                      className="rounded border-gray-300 dark:border-gray-600" />
                    <span className="text-sm text-gray-700 dark:text-gray-300">{f.label}</span>
                  </label>
                ))}
                <div className="mt-2 pt-2 border-t border-gray-100 dark:border-gray-800">
                  <button onClick={exportCSV} disabled={exportFields.size === 0}
                    className="w-full px-3 py-1.5 bg-gray-900 dark:bg-white text-white dark:text-gray-900 text-sm font-medium rounded-lg hover:bg-gray-700 dark:hover:bg-gray-100 transition-colors disabled:opacity-40">
                    {t('movements.downloadCSV')}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="w-px h-4 bg-blue-200 dark:bg-blue-700 shrink-0" />

          <select value={bulkField} onChange={e => { const f = e.target.value; setBulkField(f); setBulkValue(f === 'paid' || f === 'no_count' ? 'true' : '') }} className={BSEL}>
            <option value="">{t('movements.bulkModifyField')}</option>
            <option value="name">{t('movements.colName')}</option>
            <option value="money">{t('movements.colAmount')}</option>
            <option value="account_id">{t('common.account')}</option>
            <option value="movement_type_id">{t('common.type')}</option>
            <option value="paid">{t('movements.colPaid')}</option>
            <option value="no_count">{t('movements.colNoCount')}</option>
            <option value="date">{t('movements.dateField')}</option>
            <option value="bank_date">{t('movements.bankDateField')}</option>
            <option value="notes">{t('movements.colNotes')}</option>
            <option value="tag_add">Poner etiqueta</option>
            <option value="tag_remove">Quitar etiqueta</option>
          </select>

          {bulkField && bulkValueInput()}

          {bulkField && bulkValue !== '' && (
            <button onClick={bulkApply} disabled={isBulkPending}
              className="px-3 py-1 rounded-lg bg-blue-600 text-white font-medium hover:bg-blue-700 transition-colors disabled:opacity-50">
              {isBulkPending ? t('movements.bulkApplying') : t('movements.bulkApply')}
            </button>
          )}

          <div className="flex-1" />

          <button onClick={clearBulk} className="text-blue-500 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-200 transition-colors">
            {t('movements.bulkClear')}
          </button>
        </div>
      )}

      {viewMode === 'calendar' && (
        <CalendarView movements={filteredMovements} types={types} selectedYear={year} perspective={perspective} />
      )}

      {viewMode === 'kanban' && (
        <KanbanView allTypes={types} quick={quickStatus} />
      )}

      {viewMode === 'tags' && (
        <TagsView types={types} search={quickSearch} onShowInTable={filterByTag} />
      )}

      {viewMode === 'table' && (isLoading ? <p className="text-gray-400">{t('common.loading')}</p> : (
        <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-100 dark:border-gray-800 shadow-sm overflow-x-auto">
          <table className="text-sm" style={{ tableLayout: 'fixed', width: '100%', minWidth: visibleList.reduce((s, c) => s + colWidths[c.key], 0) + 4 + 20 + 36 + 64 + (showBalance ? 110 : 0) }}>
            <colgroup>
              <col style={{ width: 4 }} />
              <col style={{ width: 20 }} />
              <col style={{ width: 36 }} />
              {visibleList.map(c => <col key={c.key} style={{ width: colWidths[c.key] }} />)}
              <col style={{ width: 64 }} />
              {showBalance && <col style={{ width: 110 }} />}
            </colgroup>

            <thead className="bg-gray-50 dark:bg-gray-800">
              <tr>
                <th className="w-1 px-0" />
                <th className="w-5 px-0" />
                <th className="py-3 text-center">
                  <input ref={selectAllRef} type="checkbox" onChange={toggleAll}
                    className="rounded border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 cursor-pointer" />
                </th>
                {visibleList.map(col => (
                  <th
                    key={col.key}
                    draggable
                    onDragStart={e => {
                      const ghost = new Image(); ghost.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
                      e.dataTransfer.setDragImage(ghost, 0, 0)
                      setDragCol(col.key)
                    }}
                    onDragOver={e => {
                      e.preventDefault()
                      const rect = e.currentTarget.getBoundingClientRect()
                      setDragOver({ col: col.key, side: e.clientX < rect.left + rect.width / 2 ? 'left' : 'right' })
                    }}
                    onDragLeave={() => setDragOver(null)}
                    onDrop={e => {
                      e.preventDefault()
                      if (dragCol && dragOver) reorderCol(dragCol, dragOver.col, dragOver.side)
                      setDragCol(null); setDragOver(null)
                    }}
                    onDragEnd={() => { setDragCol(null); setDragOver(null) }}
                    onClick={() => toggleSort(col.key)}
                    className={`${thCls(col.align)} cursor-grab ${dragCol === col.key ? 'opacity-40' : ''}`}
                    style={{
                      paddingLeft: 16,
                      paddingRight: 24,
                      boxShadow: dragOver?.col === col.key
                        ? dragOver.side === 'left' ? '-2px 0 0 #3b82f6' : '2px 0 0 #3b82f6'
                        : undefined,
                    }}
                  >
                    <span className="inline-flex items-center gap-1">
                      {col.label}
                      {(() => {
                        const idx = sorts.findIndex(s => s.key === col.key)
                        if (idx === -1) return null
                        return (
                          <span className="inline-flex items-center gap-0.5 text-violet-500 dark:text-violet-400">
                            {sorts.length > 1 && <span className="text-[10px] font-bold leading-none">{idx + 1}</span>}
                            {sorts[idx].dir === 'asc' ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                          </span>
                        )
                      })()}
                    </span>
                    <div
                      draggable={false}
                      onClick={e => e.stopPropagation()}
                      className="absolute right-0 top-0 h-full w-2 cursor-col-resize flex items-center justify-center group/r"
                      onMouseDown={e => startResize(col.key, e)}
                    >
                      <div className="w-px h-4 bg-gray-200 dark:bg-gray-700 group-hover/r:bg-gray-400 transition-colors" />
                    </div>
                  </th>
                ))}
                <th className="px-2 py-3 text-right w-16">
                  <div className="relative inline-block" ref={colPickerRef}>
                    <button onClick={() => setShowColPicker(v => !v)}
                      className={`p-1 rounded-lg transition-colors ${showColPicker ? 'bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700'}`}>
                      <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.5} />
                    </button>
                    {showColPicker && (
                      <div className="absolute right-0 top-full mt-1 z-20 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl shadow-lg p-2 min-w-[150px]">
                        {COLS.map(col => (
                          <label key={col.key} className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer">
                            <input type="checkbox" checked={visibleCols.has(col.key)} onChange={() => toggleCol(col.key)} className="rounded" />
                            <span className="text-sm text-gray-700 dark:text-gray-300">{col.label}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                </th>
                {showBalance && (
                  <th className="py-3 px-4 text-right text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                    {activeAccount
                      ? t('movements.colBalanceOf').replace('{name}', activeAccount.name)
                      : t('movements.colBalance')}
                  </th>
                )}
              </tr>
            </thead>

            <tbody>
              {filteredMovements.map((mv: Movement) => {
                const typeInfo = mv.movement_type_id ? typeMap[mv.movement_type_id] : null
                const color = mv.color ?? '#e5e7eb'
                const isEditing = draft?.id === mv.id
                const d = isEditing ? draft! : null

                const p = (align: string) => ({ paddingLeft: 16, paddingRight: align === 'center' ? 16 : 24 })

                const cellCls = `py-2.5 overflow-hidden text-ellipsis whitespace-nowrap cursor-pointer`

                const isSameDay = sameDayDates.has(mv.date)
                const balRowSpan = daySpans.get(mv.id)
                return (
                  <>
                    <tr key={mv.id}
                      className={`transition-colors group border-t border-gray-50 dark:border-gray-800 ${mv.draft ? DRAFT_ROW + ' cursor-pointer' : isEditing ? 'bg-blue-50/40 dark:bg-blue-950/20' : 'hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer'} ${rowDragOver === mv.id ? 'outline outline-2 -outline-offset-2 outline-blue-400' : ''}`}
                      title={mv.draft ? 'Borrador detectado en el móvil: clic para confirmarlo y editarlo' : undefined}
                      onClickCapture={e => {
                        // Borrador: cualquier clic lo confirma y lo abre (salvo «Descartar»)
                        if (!mv.draft || (e.target as HTMLElement).closest('[data-draft-discard]')) return
                        e.stopPropagation()
                        confirmDraft(mv)
                      }}
                      onClick={() => { if (!isEditing) setDraft(toDraft(mv)) }}
                      onContextMenu={e => { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY, mv }) }}
                      onDragOver={e => {
                        const drag = rowDragRef.current
                        if (drag && drag.date === mv.date && drag.id !== mv.id) { e.preventDefault(); setRowDragOver(mv.id) }
                      }}
                      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setRowDragOver(null) }}
                      onDrop={e => {
                        e.preventDefault()
                        const drag = rowDragRef.current
                        if (drag && drag.date === mv.date && drag.id !== mv.id) reorderDay(mv.date, drag.id, mv.id)
                        rowDragRef.current = null; setRowDragOver(null)
                      }}
                    >

                      <td className="w-1 p-0">
                        <div className="w-1 min-h-[44px]" style={{ backgroundColor: color }} />
                      </td>

                      <td className="w-5 p-0" onClick={e => e.stopPropagation()}>
                        {isSameDay && (
                          <div
                            draggable
                            className="w-5 min-h-[44px] flex items-center justify-center cursor-grab text-gray-300 dark:text-gray-600 hover:text-gray-500 dark:hover:text-gray-400 transition-colors"
                            onDragStart={e => {
                              e.stopPropagation()
                              e.dataTransfer.effectAllowed = 'move'
                              e.dataTransfer.setData('text/plain', String(mv.id))
                              rowDragRef.current = { id: mv.id, date: mv.date }
                            }}
                            onDragEnd={() => { rowDragRef.current = null; setRowDragOver(null) }}
                          >
                            <GripVertical className="w-3 h-3" />
                          </div>
                        )}
                      </td>

                      <td className="text-center" onClick={e => toggleSelect(mv.id, e)}>
                        <input type="checkbox" readOnly checked={selected.has(mv.id)}
                          className={`rounded border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 cursor-pointer pointer-events-none transition-opacity ${selected.size > 0 ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`} />
                      </td>

                      {visibleList.map(col => {
                        const st = p(col.align)
                        switch (col.key) {
                          case 'date': return (
                            <td key="date" className={cellCls + ' text-gray-500 dark:text-gray-400 tabular-nums'} style={st} onClick={e => enterEdit(e, mv)}>
                              {isEditing ? <input type="date" value={d!.date} className={INPUT} onChange={e => setField('date', e.target.value)} onClick={e => e.stopPropagation()} /> : fmtDate(mv.date)}
                            </td>
                          )
                          case 'name': return (
                            <td key="name" className={cellCls + ' font-medium text-gray-800 dark:text-gray-100'} style={st}
                              onClick={e => { e.stopPropagation(); setSelectedMv(mv) }}>
                              <span className="flex items-center gap-1.5 min-w-0">
                                <span className="truncate shrink-0 max-w-full">{mv.name}</span>
                                {!!mv.tag_ids?.length && (
                                  <span className="min-w-0 flex overflow-hidden" onClick={e => e.stopPropagation()}>
                                    <TagChips ids={mv.tag_ids} nowrap onTagClick={tg => filterByTag(tg.id)} />
                                  </span>
                                )}
                                {mv.draft && (
                                  <span className="inline-flex items-center gap-0.5 shrink-0 px-1.5 rounded-full text-[10px] font-semibold uppercase tracking-wide bg-violet-100 dark:bg-violet-900/50 text-violet-700 dark:text-violet-300">
                                    <Smartphone className="w-3 h-3" /> Borrador
                                  </span>
                                )}
                                {mv.draft && (
                                  <button data-draft-discard title="Descartar el borrador"
                                    onClick={e => { e.stopPropagation(); deleteMut.mutate(mv.id) }}
                                    className="shrink-0 p-0.5 rounded text-violet-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40">
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {mv.is_shared && (() => {
                                  const label = mv.my_share != null
                                    ? `${mv.my_share.toFixed(2)}€ tuyo`
                                    : mv.shared_between ? `1/${mv.shared_between}` : 'compartido'
                                  return <span title={`Compartido: ${label}`} className="flex items-center gap-0.5 text-blue-400 shrink-0"><Users className="w-3 h-3" /><span className="text-xs">{label}</span></span>
                                })()}
                                {mv.notes && <span title={mv.notes}><MessageSquare className="w-3 h-3 text-gray-400 shrink-0" /></span>}
                                {mv.files.length > 0 && <span className="flex items-center gap-0.5 text-gray-400 shrink-0"><Paperclip className="w-3 h-3" /><span className="text-xs">{mv.files.length}</span></span>}
                              </span>
                            </td>
                          )
                          case 'type': return (
                            <td key="type" className={cellCls} style={st} onClick={e => enterEdit(e, mv)}>
                              {isEditing
                                ? <select value={d!.movement_type_id} className={INPUT + ' text-xs'} onChange={e => setField('movement_type_id', e.target.value)} onClick={e => e.stopPropagation()}>
                                    <option value="">{t('movements.bulkNoCategory')}</option>
                                    {types.map(tp => <option key={tp.id} value={tp.id}>{tp.category} / {tp.name}</option>)}
                                  </select>
                                : mv.splits?.length
                                  ? <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300"
                                      title={mv.splits.map(sp => `${typeMap[sp.movement_type_id]?.name ?? '?'}: ${fmt(Math.abs(sp.money))}`).join('\n')}>
                                      {mv.splits.map(sp => <span key={sp.movement_type_id} className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: typeMap[sp.movement_type_id]?.color ?? '#6b7280' }} />)}
                                      {t('split.option')}
                                    </span>
                                : typeInfo
                                  ? <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium" style={{ backgroundColor: color + '22', color }}>{typeInfo.name}</span>
                                  : <span className="text-gray-300 dark:text-gray-600 text-xs">—</span>}
                            </td>
                          )
                          case 'amount': return (
                            <td key="amount" className={cellCls + ` font-mono font-semibold text-right ${isNeutralSettlement(mv, perspective) ? 'text-gray-400 dark:text-gray-500' : amountForAccount(mv, perspective) >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-500 dark:text-red-400'}`} style={st} onClick={e => enterEdit(e, mv)}>
                              {isEditing ? <input type="number" step="0.01" value={d!.money} className={INPUT + ' text-right'} onChange={e => setField('money', e.target.value)} onClick={e => e.stopPropagation()} />
                                : isNeutralSettlement(mv, perspective)
                                  ? <span className="inline-flex items-center gap-1"><ArrowLeftRight className="w-3.5 h-3.5" />{fmt(Math.abs(mv.money))}</span>
                                  : <MarkedAmount mv={mv} text={fmt(amountForAccount(mv, perspective))} />}
                            </td>
                          )
                          case 'paid': return (
                            <td key="paid" className={cellCls + ' text-center'} style={st} onClick={e => { if (isEditing) { e.stopPropagation(); setField('paid', !d!.paid) } else enterEdit(e, mv) }}>
                              {(isEditing ? d!.paid : mv.paid) ? <Check className="w-3.5 h-3.5 mx-auto text-gray-400" strokeWidth={2.5} /> : <span className="text-gray-200 dark:text-gray-700">—</span>}
                            </td>
                          )
                          case 'bank_date': return (
                            <td key="bank_date" className={cellCls + ' text-gray-500 dark:text-gray-400 tabular-nums'} style={st} onClick={e => enterEdit(e, mv)}>
                              {isEditing ? <input type="date" value={d!.bank_date} className={INPUT} onChange={e => setField('bank_date', e.target.value)} onClick={e => e.stopPropagation()} /> : mv.bank_date ? fmtDate(mv.bank_date) : <span className="text-gray-300 dark:text-gray-600">—</span>}
                            </td>
                          )
                          case 'notes': return (
                            <td key="notes" className={cellCls + ' text-gray-500 dark:text-gray-400'} style={st} onClick={e => enterEdit(e, mv)}>
                              {isEditing ? <input type="text" value={d!.notes} className={INPUT} onChange={e => setField('notes', e.target.value)} onClick={e => e.stopPropagation()} /> : mv.notes ? <span className="truncate block">{mv.notes}</span> : <span className="text-gray-300 dark:text-gray-600">—</span>}
                            </td>
                          )
                          case 'no_count': return (
                            <td key="no_count" className={cellCls + ' text-center'} style={st} onClick={e => { if (isEditing) { e.stopPropagation(); setField('no_count', !d!.no_count) } else enterEdit(e, mv) }}>
                              {(isEditing ? d!.no_count : mv.no_count) ? <Check className="w-3.5 h-3.5 mx-auto text-gray-400" strokeWidth={2.5} /> : <span className="text-gray-200 dark:text-gray-700">—</span>}
                            </td>
                          )
                        }
                      })}

                      {/* Acciones */}
                      <td className="py-2.5 px-2 text-right" onClick={e => e.stopPropagation()}>
                        {isEditing ? (
                          <span className="flex items-center justify-end gap-1">
                            <button onClick={() => saveRow(mv)} disabled={updateMut.isPending}
                              className="p-1 rounded text-green-600 hover:bg-green-50 dark:hover:bg-green-950 transition-colors" title={t('common.save')}>
                              <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                            </button>
                            <button onClick={() => setDraft(null)}
                              className="p-1 rounded text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors" title={t('common.cancel')}>
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </span>
                        ) : (
                          <button onClick={() => { if (confirm(t('movements.deleteConfirm').replace('{name}', mv.name))) deleteMut.mutate(mv.id) }}
                            className="opacity-0 group-hover:opacity-100 text-gray-300 hover:text-red-500 transition-all p-1">
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                      {(() => {
                        if (!showBalance || balRowSpan === undefined) return null
                        const bal = dailyBalance.get(mv.date)
                        return (
                          <td rowSpan={balRowSpan} onClick={e => e.stopPropagation()}
                            className="py-2.5 px-4 font-mono tabular-nums text-sm text-right text-gray-600 dark:text-gray-300"
                            style={balRowSpan > 1 ? { verticalAlign: 'middle' } : undefined}>
                            {bal !== undefined
                              ? <span className={bal >= 0 ? 'text-gray-600 dark:text-gray-300' : 'text-red-500 dark:text-red-400'}>{fmt(bal)}</span>
                              : <span className="text-gray-300 dark:text-gray-600">—</span>}
                          </td>
                        )
                      })()}
                    </tr>
                  </>
                )
              })}
            </tbody>
          </table>

          {filteredMovements.length === 0 && (
            <div className="text-center py-16 text-gray-400">
              <Inbox className="w-12 h-12 mx-auto mb-3 text-gray-300 dark:text-gray-600" strokeWidth={1} />
              <p>{t('movements.noMovementsMsg')}</p>
              <button onClick={() => setShowForm(true)} className="mt-3 text-sm text-gray-500 underline hover:text-gray-700">
                {t('movements.addFirst')}
              </button>
            </div>
          )}
        </div>
      ))}

    </div>
  )
}
