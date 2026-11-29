import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  PiggyBank, Target, CalendarDays, TrendingUp, ChevronDown, ChevronRight, Pencil, Check, X,
  SlidersHorizontal, ArrowLeftRight, Plus, Percent, Undo2,
} from 'lucide-react'
import {
  activateHuchaSplit, createAccount, createHuchaMoves, deleteHuchaMove, getAccountsSummary, getHuchaMoves,
  type Account, type HuchaMove,
} from '../api/accounts'
import { getMovements, type Movement } from '../api/movements'
import { getMovementTypes, type MovementType } from '../api/movementTypes'
import { useCurrency } from '../hooks/useCurrency'
import { useDateFormat } from '../hooks/useDateFormat'
import { t } from '../utils/i18n'
import AppIcon from '../components/AppIcon'
import { HuchaSplitModal } from '../components/HuchaSplit'
import {
  huchaStates, loadHuchaConfig, saveHuchaConfig, splittableHuchas, type HuchaConfig,
} from '../utils/huchas'

// ── Utilidades ────────────────────────────────────────────────────────────────

const round2 = (n: number) => Math.round(n * 100) / 100
const num = (v: string) => parseFloat(v.replace(',', '.')) || 0
function todayStr() { return new Date().toLocaleDateString('en-CA') }
function addMonths(d: Date, n: number) {
  const r = new Date(d)
  r.setMonth(r.getMonth() + n)
  return r
}
function monthsBetween(from: Date, to: Date): number {
  return Math.max(0, (to.getFullYear() - from.getFullYear()) * 12 + (to.getMonth() - from.getMonth()))
}
function fmtRelativeDate(dateStr: string): string {
  const months = monthsBetween(new Date(), new Date(dateStr + 'T00:00:00'))
  if (months < 1)   return 'este mes'
  if (months < 12)  return `en ${months} mes${months > 1 ? 'es' : ''}`
  const yrs = Math.floor(months / 12)
  const rem = months % 12
  return rem === 0 ? `en ${yrs} año${yrs > 1 ? 's' : ''}` : `en ${yrs}a ${rem}m`
}

const INP = 'border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-100 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-300 dark:focus:ring-gray-600 w-full'
const LBL = 'text-xs text-gray-500 dark:text-gray-400 flex items-center gap-1 mb-1'
const BTN = 'px-3 py-1.5 text-xs text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
const BTN_PRIMARY = 'px-3 py-1.5 text-xs font-medium rounded-lg bg-gray-900 dark:bg-white text-white dark:text-gray-900 hover:bg-gray-700 dark:hover:bg-gray-100 transition-colors disabled:opacity-40'
const TOOL = 'inline-flex items-center gap-1.5 h-8 px-2.5 text-xs rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors'

interface HuchaEntry {
  key: string
  date: string
  label: string
  amount: number
  /** Paso de dinero entre huchas (se puede deshacer desde el historial) */
  moveId?: number
}

/** Historial de una hucha: aportaciones y gastos (movimientos) y el dinero movido entre huchas. */
function huchaEntries(acc: Account, movements: Movement[], moves: HuchaMove[], names: Map<number, string>,
  linkedTypeIds: Set<number>, pools: Set<number>): HuchaEntry[] {
  const out: HuchaEntry[] = []
  const fromMv = (mv: Movement, amount: number) =>
    out.push({ key: `m${mv.id}`, date: mv.bank_date ?? mv.date, label: mv.name, amount })
  for (const mv of movements) {
    if (mv.no_count) continue
    if (mv.is_transfer) {
      // Traspasos antiguos (antes de que mover entre huchas dejara de ser un movimiento)
      if (mv.account_id === acc.id) fromMv(mv, Math.abs(mv.money))
      else if (mv.from_account_id === acc.id) fromMv(mv, -Math.abs(mv.money))
      continue
    }
    const part = mv.huchas?.find(h => h.account_id === acc.id)
    if (part) { fromMv(mv, part.money); continue }
    // Hucha con su propio tipo vinculado (forma antigua), salvo las cuentas «sin repartir»
    if (!pools.has(acc.id) && mv.movement_type_id != null && linkedTypeIds.has(mv.movement_type_id)) fromMv(mv, mv.money)
  }
  for (const m of moves) {
    if (m.to_account_id === acc.id) {
      out.push({ key: `h${m.id}`, date: m.date, amount: m.money, moveId: m.id,
        label: pools.has(m.from_account_id) ? 'Repartido desde «sin repartir»' : `Movido desde ${names.get(m.from_account_id) ?? '—'}` })
    } else if (m.from_account_id === acc.id) {
      out.push({ key: `h${m.id}`, date: m.date, amount: -m.money, moveId: m.id,
        label: `Movido a ${pools.has(m.to_account_id) ? '«sin repartir»' : names.get(m.to_account_id) ?? '—'}` })
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || b.key.localeCompare(a.key))
}

// ── Modal genérico ────────────────────────────────────────────────────────────

function Modal({ title, subtitle, onClose, children, footer }: {
  title: string; subtitle?: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm" onMouseDown={onClose}>
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-2xl w-full max-w-md max-h-full flex flex-col" onMouseDown={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2 px-5 pt-5 pb-3 border-b border-gray-100 dark:border-gray-800">
          <div>
            <h2 className="text-base font-semibold text-gray-800 dark:text-white">{title}</h2>
            {subtitle && <p className="text-xs text-gray-400 dark:text-gray-500">{subtitle}</p>}
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-400"><X className="w-4 h-4" /></button>
        </div>
        <div className="px-5 py-4 overflow-y-auto flex-1 min-h-0 space-y-3">{children}</div>
        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-gray-100 dark:border-gray-800">{footer}</div>
      </div>
    </div>
  )
}

// ── Tarjeta de hucha ──────────────────────────────────────────────────────────

function HuchaCard({ account, entries, config, onSaveConfig, onUndoMove }: {
  account: Account
  entries: HuchaEntry[]
  config: HuchaConfig | undefined
  onSaveConfig: (c: HuchaConfig) => void
  onUndoMove: (id: number) => void
}) {
  const { fmt } = useCurrency()
  const { fmtDate } = useDateFormat()
  const [editing, setEditing] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [draftGoal, setDraftGoal] = useState(String(config?.goal ?? ''))
  const [draftDate, setDraftDate] = useState(config?.targetDate ?? '')
  const [draftMonth, setDraftMonth] = useState(String(config?.monthly ?? ''))
  const [draftPct, setDraftPct] = useState(String(config?.pct ?? ''))

  const balance = account.balance
  const goal = config?.goal ?? 0
  const pct = goal > 0 ? Math.min(100, Math.max(0, balance / goal * 100)) : 0
  const remaining = Math.max(0, goal - balance)
  const monthly = config?.monthly
  const targetDate = config?.targetDate

  const projectedDate = useMemo(() => {
    if (!monthly || monthly <= 0 || remaining <= 0) return null
    return addMonths(new Date(), Math.ceil(remaining / monthly)).toLocaleDateString('en-CA')
  }, [monthly, remaining])
  const monthlyNeeded = useMemo(() => {
    if (!targetDate || balance >= goal) return null
    const months = monthsBetween(new Date(), new Date(targetDate + 'T00:00:00'))
    return months <= 0 ? null : Math.ceil(remaining / months)
  }, [targetDate, remaining, goal, balance])

  const saveEdit = () => {
    const g = num(draftGoal)
    onSaveConfig({
      goal: g > 0 ? g : 0,
      targetDate: draftDate || undefined,
      monthly: draftMonth ? num(draftMonth) : undefined,
      pct: draftPct ? Math.max(0, Math.round(num(draftPct))) : undefined,
    })
    setEditing(false)
  }
  const cancelEdit = () => {
    setDraftGoal(String(config?.goal ?? ''))
    setDraftDate(config?.targetDate ?? '')
    setDraftMonth(String(config?.monthly ?? ''))
    setDraftPct(String(config?.pct ?? ''))
    setEditing(false)
  }

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-100 dark:border-gray-800 shadow-sm overflow-hidden"
      style={{ borderLeftColor: account.color, borderLeftWidth: 4 }}>
      <div className="flex items-center gap-3 px-4 py-4">
        <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0" style={{ backgroundColor: account.color + '20' }}>
          <AppIcon name={account.icon} className="w-5 h-5" style={{ color: account.color }} strokeWidth={1.5} />
        </div>
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold text-gray-800 dark:text-white truncate">{account.name}</h3>
          <p className="text-xs text-gray-400 dark:text-gray-500 tabular-nums mt-0.5">
            {fmt(balance)} {goal > 0 && <span>/ {fmt(goal)}</span>}
          </p>
        </div>
        <button onClick={() => setEditing(e => !e)}
          className="p-1.5 text-gray-300 dark:text-gray-600 hover:text-gray-500 dark:hover:text-gray-300 rounded-lg transition-colors">
          <Pencil className="w-3.5 h-3.5" />
        </button>
      </div>

      {goal > 0 && (
        <div className="px-4 pb-3">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs text-gray-400">{pct.toFixed(0)}%</span>
            <span className="text-xs text-gray-400 tabular-nums">{fmt(remaining)} restante</span>
          </div>
          <div className="h-2.5 rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden">
            <div className="h-full rounded-full transition-all duration-500" style={{ width: `${pct}%`, backgroundColor: account.color }} />
          </div>
        </div>
      )}

      {!editing && (config?.pct ?? 0) > 0 && (
        <p className="px-4 pb-3 -mt-1 text-[11px] text-gray-400 dark:text-gray-500 flex items-center gap-1">
          <Percent className="w-3 h-3" /> Reparto por defecto: <span className="text-gray-600 dark:text-gray-300 font-medium">{config!.pct} %</span>
        </p>
      )}

      {editing && (
        <div className="px-4 pb-4 pt-1 border-t border-gray-50 dark:border-gray-800 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={LBL}><Target className="w-3 h-3" /> Objetivo (€)</label>
              <input type="number" step="0.01" value={draftGoal} onChange={e => setDraftGoal(e.target.value)} placeholder="ej. 3000" className={INP} />
            </div>
            <div>
              <label className={LBL}><Percent className="w-3 h-3" /> Reparto por defecto</label>
              <input type="number" step="1" min="0" value={draftPct} onChange={e => setDraftPct(e.target.value)} placeholder="0" className={INP} />
            </div>
            <div>
              <label className={LBL}><CalendarDays className="w-3 h-3" /> Fecha objetivo</label>
              <input type="date" value={draftDate} onChange={e => setDraftDate(e.target.value)} min={todayStr()} className={INP} />
            </div>
            <div>
              <label className={LBL}><TrendingUp className="w-3 h-3" /> Aportación/mes (€)</label>
              <input type="number" step="0.01" value={draftMonth} onChange={e => setDraftMonth(e.target.value)} placeholder="ej. 200" className={INP} />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button onClick={cancelEdit} className={BTN}>{t('common.cancel')}</button>
            <button onClick={saveEdit} className={BTN_PRIMARY}>{t('common.save')}</button>
          </div>
        </div>
      )}

      {goal > 0 && balance < goal && !editing && (targetDate || monthly) && (
        <div className="px-4 pb-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          {targetDate && monthlyNeeded !== null && (
            <div className="bg-blue-50 dark:bg-blue-900/20 rounded-xl p-3">
              <p className="text-[11px] font-medium text-blue-600 dark:text-blue-400 uppercase tracking-wide mb-1">Para llegar el {fmtDate(targetDate)}</p>
              <p className="text-lg font-bold tabular-nums text-blue-700 dark:text-blue-300">{fmt(monthlyNeeded)}<span className="text-sm font-normal">/mes</span></p>
            </div>
          )}
          {monthly != null && projectedDate && (
            <div className="bg-emerald-50 dark:bg-emerald-900/20 rounded-xl p-3">
              <p className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400 uppercase tracking-wide mb-1">Aportando {fmt(monthly)}/mes</p>
              <p className="text-lg font-bold text-emerald-700 dark:text-emerald-300">{fmtRelativeDate(projectedDate)}</p>
              <p className="text-[11px] text-emerald-500 dark:text-emerald-400/70 tabular-nums">{fmtDate(projectedDate)}</p>
            </div>
          )}
        </div>
      )}

      {goal > 0 && balance >= goal && !editing && (
        <div className="px-4 pb-4">
          <div className="flex items-center gap-2 bg-emerald-50 dark:bg-emerald-900/20 rounded-xl px-3 py-2.5">
            <Check className="w-4 h-4 text-emerald-500 shrink-0" strokeWidth={2.5} />
            <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">¡Objetivo alcanzado!</p>
          </div>
        </div>
      )}

      {entries.length > 0 && !editing && (
        <div className="border-t border-gray-50 dark:border-gray-800">
          <button onClick={() => setExpanded(e => !e)}
            className="w-full flex items-center gap-2 px-4 py-2.5 text-xs text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors">
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            Historial ({entries.length})
          </button>
          {expanded && (
            <div className="divide-y divide-gray-50 dark:divide-gray-800 max-h-72 overflow-y-auto">
              {entries.map(e => (
                <div key={e.key} className="group flex items-center gap-3 px-4 py-2">
                  <span className="text-xs text-gray-400 dark:text-gray-500 tabular-nums w-20 shrink-0">{fmtDate(e.date)}</span>
                  <span title={e.label} className={`flex-1 text-xs truncate ${e.moveId ? 'text-gray-500 dark:text-gray-400' : 'text-gray-700 dark:text-gray-300'}`}>
                    {e.moveId && <ArrowLeftRight className="inline w-3 h-3 mr-1 -mt-0.5" />}{e.label}
                  </span>
                  <span className={`text-xs font-mono font-semibold tabular-nums shrink-0 ${e.moveId ? 'text-gray-500 dark:text-gray-400' : e.amount >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}`}>
                    {e.amount >= 0 ? '+' : '−'}{fmt(Math.abs(e.amount))}
                  </span>
                  {e.moveId != null && (
                    <button title="Deshacer este paso" onClick={() => { if (confirm('¿Deshacer este paso? El dinero vuelve a la hucha de la que salió.')) onUndoMove(e.moveId!) }}
                      className="p-1 -mr-1 rounded text-gray-300 dark:text-gray-600 hover:text-gray-600 dark:hover:text-gray-300 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                      <Undo2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Página ────────────────────────────────────────────────────────────────────

type Dialog = null | 'rule' | 'move' | 'new' | 'split'
const NEW_COLORS = ['#a855f7', '#3b82f6', '#f59e0b', '#10b981', '#ef4444', '#ec4899', '#14b8a6', '#64748b']

export default function Huchas() {
  const qc = useQueryClient()
  const { fmt } = useCurrency()
  const { data: summary } = useQuery({ queryKey: ['accounts-summary'], queryFn: getAccountsSummary })
  const { data: movements = [] } = useQuery({ queryKey: ['movements'], queryFn: () => getMovements() })
  const { data: types = [] } = useQuery({ queryKey: ['movement-types'], queryFn: getMovementTypes })
  const { data: moves = [] } = useQuery({ queryKey: ['hucha-moves'], queryFn: getHuchaMoves })
  const [configs, setConfigs] = useState<Record<number, HuchaConfig>>(loadHuchaConfig)
  const [dialog, setDialog] = useState<Dialog>(null)

  const accounts = useMemo(() => summary?.accounts ?? [], [summary])
  const huchas = useMemo(() => splittableHuchas(accounts), [accounts])
  const pools = useMemo(() => accounts.filter(a => a.hucha_pool), [accounts])
  const pool = pools[0] ?? null
  const poolType = pool ? types.find(tp => tp.linked_account_id === pool.id) : undefined
  const poolIds = useMemo(() => new Set(pools.map(p => p.id)), [pools])
  // Sin reparto activado: tipos vinculados a una hucha que podrían repartir entre todas
  const candidates: MovementType[] = pool ? [] : types.filter(tp =>
    tp.linked_account_id != null && huchas.some(h => h.id === tp.linked_account_id))

  const updateConfig = (next: Record<number, HuchaConfig>) => { setConfigs(next); saveHuchaConfig(next) }

  const invalidate = () => {
    for (const k of ['movements', 'accounts-summary', 'dashboard', 'annual', 'movement-types', 'hucha-moves']) {
      qc.invalidateQueries({ queryKey: [k], refetchType: 'all' })
    }
  }

  const activateMut = useMutation({
    mutationFn: (typeId: number) => activateHuchaSplit(typeId),
    onSuccess: invalidate,
  })

  /** Pasar dinero entre huchas (o desde «sin repartir»): no es un movimiento, solo queda en el historial. */
  const transferMut = useMutation({
    mutationFn: (items: { from: number; to: number; amount: number }[]) =>
      createHuchaMoves(items.map(it => ({ from_account_id: it.from, to_account_id: it.to, money: round2(it.amount) })), todayStr()),
    onSuccess: () => { invalidate(); setDialog(null) },
    onError: (e: unknown) => alert((e as { response?: { data?: { detail?: string } } }).response?.data?.detail ?? 'No se ha podido mover el dinero'),
  })
  const undoMut = useMutation({ mutationFn: deleteHuchaMove, onSuccess: invalidate })
  const names = useMemo(() => new Map(accounts.map(a => [a.id, a.name])), [accounts])

  const totalHuchas = huchas.reduce((s, a) => s + a.balance, 0)
  const poolBalance = round2(pools.reduce((s, p) => s + p.balance, 0))
  const totalGoal = huchas.reduce((s, a) => s + (configs[a.id]?.goal ?? 0), 0)
  const totalPct = totalGoal > 0 ? Math.min(100, (totalHuchas / totalGoal) * 100) : 0
  const states = huchaStates(accounts, configs)

  const linkedTypeIdsFor = (acc: Account) => new Set(types.filter(tp => tp.linked_account_id === acc.id).map(tp => tp.id))

  return (
    <div className="p-3 md:p-6 space-y-5">
      {/* Cabecera */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <PiggyBank className="w-6 h-6 text-pink-500" strokeWidth={1.5} />
          <h1 className="text-2xl font-bold text-gray-800 dark:text-white">Huchas</h1>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          {pool && <button className={TOOL} onClick={() => setDialog('rule')}><SlidersHorizontal className="w-3.5 h-3.5" />Reparto por defecto</button>}
          {huchas.length + pools.length > 1 && <button className={TOOL} onClick={() => setDialog('move')}><ArrowLeftRight className="w-3.5 h-3.5" />Mover entre huchas</button>}
          <button className={TOOL + ' !bg-gray-900 dark:!bg-white !text-white dark:!text-gray-900 !border-transparent'} onClick={() => setDialog('new')}>
            <Plus className="w-3.5 h-3.5" />Nueva hucha
          </button>
        </div>
      </div>

      {/* Activar el reparto */}
      {candidates.map(tp => {
        const acc = huchas.find(h => h.id === tp.linked_account_id)!
        return (
          <div key={tp.id} className="rounded-2xl border border-pink-200 dark:border-pink-900 bg-pink-50 dark:bg-pink-950/20 px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
            <p className="text-sm text-gray-700 dark:text-gray-300 max-w-2xl">
              <b>{tp.name}</b> ahora solo llena «{acc.name}». Actívalo para repartir cada ahorro entre todas tus huchas;
              lo que ya tienes se queda donde está.
            </p>
            <button className={BTN_PRIMARY} disabled={activateMut.isPending}
              onClick={() => { if (confirm(`«${tp.name}» pasará a repartir entre todas las huchas. Se crea una cuenta «${tp.name} · sin repartir» y ningún saldo cambia. ¿Seguir?`)) activateMut.mutate(tp.id) }}>
              Repartir entre huchas
            </button>
          </div>
        )
      })}

      {/* Sin repartir */}
      {pools.filter(p => p.balance > 0.004).map(p => (
        <div key={p.id} className="rounded-2xl border border-dashed border-amber-400 bg-amber-50 dark:bg-amber-950/20 px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
          <div>
            <p className="text-[11px] uppercase tracking-wide text-amber-600 dark:text-amber-400 font-medium">Sin repartir</p>
            <p className="text-sm text-gray-600 dark:text-gray-300">
              <span className="text-lg font-bold text-amber-600 dark:text-amber-400 tabular-nums mr-1.5">{fmt(p.balance)}</span>
              de {poolType?.name ?? 'ahorro'} aún no está en ninguna hucha
            </p>
          </div>
          {huchas.length > 0 && <button className={BTN_PRIMARY} onClick={() => setDialog('split')}>Repartir</button>}
        </div>
      ))}

      {huchas.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 gap-4 text-center">
          <div className="w-16 h-16 rounded-2xl bg-pink-50 dark:bg-pink-900/20 flex items-center justify-center">
            <PiggyBank className="w-8 h-8 text-pink-400" strokeWidth={1.5} />
          </div>
          <div>
            <p className="text-base font-semibold text-gray-700 dark:text-gray-200">No tienes ninguna hucha</p>
            <p className="text-sm text-gray-400 dark:text-gray-500 mt-1 max-w-xs">Pulsa «Nueva hucha» para crear la primera.</p>
          </div>
        </div>
      ) : (
        <>
          {totalGoal > 0 && (
            <div className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-100 dark:border-gray-800 shadow-sm px-5 py-4">
              <div className="flex items-end justify-between mb-2">
                <div>
                  <p className="text-xs font-medium text-gray-400 uppercase tracking-wide">Total ahorrado</p>
                  <p className="text-2xl font-bold tabular-nums text-gray-900 dark:text-white mt-0.5">{fmt(totalHuchas + poolBalance)}</p>
                  {poolBalance > 0.004 && <p className="text-[11px] text-gray-400 tabular-nums">en huchas {fmt(totalHuchas)} · sin repartir {fmt(poolBalance)}</p>}
                </div>
                <div className="text-right">
                  <p className="text-xs text-gray-400">de {fmt(totalGoal)}</p>
                  <p className="text-lg font-bold text-pink-500 tabular-nums">{totalPct.toFixed(0)}%</p>
                </div>
              </div>
              <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden">
                <div className="h-full rounded-full bg-pink-500 transition-all duration-500" style={{ width: `${totalPct}%` }} />
              </div>
              <p className="text-xs text-gray-400 mt-2">{fmt(Math.max(0, totalGoal - totalHuchas))} restante entre todas las huchas</p>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {huchas.map(account => (
              <HuchaCard key={account.id} account={account}
                entries={huchaEntries(account, movements, moves, names, linkedTypeIdsFor(account), poolIds)}
                config={configs[account.id]}
                onUndoMove={id => undoMut.mutate(id)}
                onSaveConfig={c => updateConfig({ ...configs, [account.id]: c })} />
            ))}
          </div>
        </>
      )}

      {dialog === 'split' && pool && (
        <HuchaSplitModal huchas={states} total={pool.balance} out={false} initial={{}} poolBalance={0}
          title="Repartir entre huchas" subtitle={`Lo que está sin repartir de ${poolType?.name ?? 'tu ahorro'}`}
          saveLabel={transferMut.isPending ? 'Repartiendo…' : 'Repartir'}
          onCancel={() => setDialog(null)}
          onSave={alloc => {
            const items = Object.entries(alloc).filter(([, v]) => v > 0).map(([id, v]) => ({
              from: pool.id, to: Number(id), amount: v,
            }))
            if (items.length) transferMut.mutate(items); else setDialog(null)
          }} />
      )}
      {dialog === 'rule' && (
        <RuleDialog huchas={huchas} configs={configs} onClose={() => setDialog(null)}
          onSave={next => { updateConfig(next); setDialog(null) }} />
      )}
      {dialog === 'move' && (
        <MoveDialog places={[...huchas, ...pools]} pending={transferMut.isPending} onClose={() => setDialog(null)}
          onMove={(from, to, amount) => transferMut.mutate([{ from, to, amount }])} />
      )}
      {dialog === 'new' && (
        <NewHuchaDialog onClose={() => setDialog(null)} hasPool={!!pool}
          onCreate={async ({ name, color, goal, pct }) => {
            const acc = await createAccount({ name, color, icon: 'piggy-bank', initial_balance: 0, category: 'hucha' })
            updateConfig({ ...configs, [acc.id]: { goal, pct: pct || undefined } })
            invalidate()
            setDialog(null)
          }} />
      )}
    </div>
  )
}

// ── Diálogos ──────────────────────────────────────────────────────────────────

function RuleDialog({ huchas, configs, onClose, onSave }: {
  huchas: Account[]; configs: Record<number, HuchaConfig>; onClose: () => void
  onSave: (next: Record<number, HuchaConfig>) => void
}) {
  const [pcts, setPcts] = useState<Record<number, string>>(() =>
    Object.fromEntries(huchas.map(h => [h.id, configs[h.id]?.pct ? String(configs[h.id]!.pct) : ''])))
  const sum = huchas.reduce((s, h) => s + Math.round(num(pcts[h.id] ?? '')), 0)
  return (
    <Modal title="Reparto por defecto" subtitle="Cómo se reparte un ahorro si no dices otra cosa" onClose={onClose}
      footer={<>
        <button onClick={onClose} className={BTN}>{t('common.cancel')}</button>
        <button className={BTN_PRIMARY} onClick={() => {
          const next = { ...configs }
          for (const h of huchas) next[h.id] = { ...(next[h.id] ?? { goal: 0 }), pct: Math.max(0, Math.round(num(pcts[h.id] ?? ''))) || undefined }
          onSave(next)
        }}>{t('common.save')}</button>
      </>}>
      {huchas.map(h => (
        <div key={h.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 bg-gray-50 dark:bg-gray-800/60">
          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: h.color }} />
          <span className="flex-1 text-sm text-gray-700 dark:text-gray-300 truncate">{h.name}</span>
          <span className="relative">
            <input type="number" min="0" step="1" value={pcts[h.id] ?? ''} placeholder="0"
              onChange={e => setPcts(p => ({ ...p, [h.id]: e.target.value }))}
              className="border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 rounded-lg w-20 pl-2 pr-6 py-1 text-sm text-right focus:outline-none focus:ring-2 focus:ring-gray-300" />
            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs pointer-events-none">%</span>
          </span>
        </div>
      ))}
      <p className={`text-xs font-medium ${sum === 100 ? 'text-emerald-600' : 'text-amber-600'}`}>Suma: {sum} %{sum !== 100 && ' (se reparte en proporción)'}</p>
      <p className="text-xs text-gray-400">Si una hucha ya llegó a su objetivo, su parte va a las demás. Si todas están llenas, el ahorro queda sin repartir.</p>
    </Modal>
  )
}

function MoveDialog({ places, pending, onClose, onMove }: {
  places: Account[]; pending: boolean; onClose: () => void; onMove: (from: number, to: number, amount: number) => void
}) {
  const { fmt } = useCurrency()
  const [from, setFrom] = useState(places[0]?.id ?? 0)
  const [to, setTo] = useState(places[1]?.id ?? 0)
  const [amount, setAmount] = useState('')
  const src = places.find(p => p.id === from)
  const a = num(amount)
  const error = from === to ? 'Elige dos huchas distintas' : a > (src?.balance ?? 0) + 0.004 ? `En ${src?.name} solo hay ${fmt(src?.balance ?? 0)}` : ''
  const opt = (p: Account) => <option key={p.id} value={p.id}>{p.name} ({fmt(p.balance)})</option>
  return (
    <Modal title="Mover entre huchas" subtitle="No es un movimiento: solo queda en el historial de las huchas" onClose={onClose}
      footer={<>
        <button onClick={onClose} className={BTN}>{t('common.cancel')}</button>
        <button className={BTN_PRIMARY} disabled={!!error || a <= 0 || pending} onClick={() => onMove(from, to, a)}>Mover</button>
      </>}>
      <div><label className={LBL}>De</label><select className={INP} value={from} onChange={e => setFrom(Number(e.target.value))}>{places.map(opt)}</select></div>
      <div><label className={LBL}>A</label><select className={INP} value={to} onChange={e => setTo(Number(e.target.value))}>{places.map(opt)}</select></div>
      <div>
        <label className={LBL}>Importe (€)</label>
        <div className="flex gap-2">
          <input type="number" step="0.01" min="0" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00" className={INP} />
          <button type="button" className={BTN + ' whitespace-nowrap border border-gray-200 dark:border-gray-700 rounded-lg'} onClick={() => setAmount(String(Math.max(0, src?.balance ?? 0)))}>Todo</button>
        </div>
      </div>
      {error && a > 0 && <p className="text-xs text-red-500">{error}</p>}
    </Modal>
  )
}

function NewHuchaDialog({ onClose, onCreate, hasPool }: {
  onClose: () => void; hasPool: boolean
  onCreate: (d: { name: string; color: string; goal: number; pct: number }) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [goal, setGoal] = useState('')
  const [pct, setPct] = useState('')
  const [color, setColor] = useState(NEW_COLORS[0])
  const [busy, setBusy] = useState(false)
  return (
    <Modal title="Nueva hucha" subtitle={hasPool ? 'Se llena con tu ahorro repartido; no hace falta crear un tipo' : 'Una cuenta de tipo hucha'} onClose={onClose}
      footer={<>
        <button onClick={onClose} className={BTN}>{t('common.cancel')}</button>
        <button className={BTN_PRIMARY} disabled={!name.trim() || busy} onClick={async () => {
          setBusy(true)
          try { await onCreate({ name: name.trim(), color, goal: num(goal), pct: Math.round(num(pct)) }) } finally { setBusy(false) }
        }}>Crear</button>
      </>}>
      <div><label className={LBL}>Nombre</label><input className={INP} value={name} onChange={e => setName(e.target.value)} placeholder="ej. PC" autoFocus /></div>
      <div className="grid grid-cols-2 gap-3">
        <div><label className={LBL}><Target className="w-3 h-3" /> Objetivo (€)</label><input type="number" step="0.01" className={INP} value={goal} onChange={e => setGoal(e.target.value)} placeholder="ej. 3200" /></div>
        {hasPool && <div><label className={LBL}><Percent className="w-3 h-3" /> Reparto por defecto</label><input type="number" step="1" min="0" className={INP} value={pct} onChange={e => setPct(e.target.value)} placeholder="0" /></div>}
      </div>
      <div>
        <label className={LBL}>Color</label>
        <div className="flex gap-2 flex-wrap">
          {NEW_COLORS.map(c => (
            <button key={c} type="button" onClick={() => setColor(c)} className="w-6 h-6 rounded-full"
              style={{ backgroundColor: c, boxShadow: c === color ? `0 0 0 2px white, 0 0 0 4px ${c}` : undefined }} />
          ))}
        </div>
      </div>
    </Modal>
  )
}
