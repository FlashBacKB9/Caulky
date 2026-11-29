import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { PieChart, Pie, Cell, ResponsiveContainer } from 'recharts'
import { Pencil, PiggyBank, X } from 'lucide-react'
import { getAccountsSummary } from '../api/accounts'
import { getMovementTypes } from '../api/movementTypes'
import type { MovementHucha } from '../api/movements'
import { useCurrency } from '../hooks/useCurrency'
import { t } from '../utils/i18n'
import {
  checkSplit, huchaStates, loadHuchaConfig, poolForType, room, ruleSplit, toAlloc, toParts,
  type HuchaState,
} from '../utils/huchas'

const UNASSIGNED_COLOR = '#e5e7eb'
const round2 = (n: number) => Math.round(n * 100) / 100
const num = (v: string | undefined) => Math.abs(parseFloat(v ?? '')) || 0
const sameParts = (a: MovementHucha[], b: MovementHucha[]) =>
  JSON.stringify([...a].sort((x, y) => x.account_id - y.account_id)) === JSON.stringify([...b].sort((x, y) => x.account_id - y.account_id))

const TONE = { ok: 'text-emerald-600 dark:text-emerald-400', warn: 'text-amber-600 dark:text-amber-400', err: 'text-red-500' }

/**
 * Reparto de un importe entre huchas, con el donut encima (como «Categoría múltiple»).
 * Trabaja en positivo; `out` indica que el dinero sale de las huchas.
 */
export function HuchaSplitModal({ huchas, total, out, initial, poolBalance, title, subtitle, saveLabel, onCancel, onSave }: {
  huchas: HuchaState[]
  total: number
  out: boolean
  initial: Record<number, number>
  poolBalance: number
  title: string
  subtitle: string
  saveLabel?: string
  onCancel: () => void
  onSave: (alloc: Record<number, number>) => void
}) {
  const { fmt } = useCurrency()
  const [amounts, setAmounts] = useState<Record<number, string>>(() =>
    Object.fromEntries(Object.entries(initial).map(([k, v]) => [k, String(round2(v))])))

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); onCancel() } }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [onCancel])

  const alloc = useMemo(() => {
    const a: Record<number, number> = {}
    for (const h of huchas) { const v = round2(num(amounts[h.id])); if (v) a[h.id] = v }
    return a
  }, [amounts, huchas])
  const check = checkSplit(total, out, alloc, huchas, poolBalance, fmt)
  const assigned = round2(Object.values(alloc).reduce((s, v) => s + v, 0))
  const unassigned = round2(total - assigned)

  const setAll = (a: Record<number, number>) => setAmounts(Object.fromEntries(Object.entries(a).map(([k, v]) => [k, String(round2(v))])))
  const giveAll = (id: number) => setAll({ [id]: out ? Math.min(total, Math.max(0, huchas.find(h => h.id === id)!.balance)) : total })
  const fill = (h: HuchaState) => {
    const others = round2(assigned - (alloc[h.id] ?? 0))
    const avail = Math.max(0, round2(total - others))
    const cap = out ? Math.max(0, h.balance) : room(h)
    setAll({ ...alloc, [h.id]: Math.min(avail, cap) })
  }

  const slices = [
    ...huchas.filter(h => alloc[h.id]).map(h => ({ id: h.id, value: alloc[h.id], color: h.color })),
    ...(unassigned > 0 ? [{ id: 0, value: unassigned, color: UNASSIGNED_COLOR }] : []),
  ]
  const BTN = 'px-4 py-2 text-sm rounded-lg border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800'
  const BTN_PRIMARY = 'px-4 py-2 text-sm rounded-lg bg-gray-900 dark:bg-white text-white dark:text-gray-900 font-medium disabled:opacity-40'
  const INP = 'border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-100 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-300 dark:focus:ring-gray-600'
  const MINI = 'px-1.5 py-0.5 text-[11px] rounded-md border border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 hover:bg-white dark:hover:bg-gray-700 hover:text-gray-800 dark:hover:text-gray-100 whitespace-nowrap'

  return (
    // Se pinta dentro de otros modales: el clic no debe llegar a su fondo (que los cerraría)
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onMouseDown={onCancel} />
      <div className="relative bg-white dark:bg-gray-900 rounded-2xl shadow-2xl w-full max-w-md max-h-full flex flex-col">
        <div className="flex items-center gap-2 px-5 pt-5 pb-3 border-b border-gray-100 dark:border-gray-800">
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-semibold text-gray-800 dark:text-white">{title}</h2>
            <p className="text-xs text-gray-400 dark:text-gray-500">{subtitle}</p>
          </div>
          <button type="button" onClick={onCancel} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-400 hover:text-gray-600">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
          <div className="relative w-44 h-44 mx-auto">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={slices.length ? slices : [{ id: 0, value: 1, color: UNASSIGNED_COLOR }]}
                  dataKey="value" innerRadius="64%" outerRadius="96%" paddingAngle={slices.length > 1 ? 2 : 0}
                  isAnimationActive={false} stroke="none">
                  {(slices.length ? slices : [{ id: 0, color: UNASSIGNED_COLOR }]).map(s => <Cell key={s.id} fill={s.color} />)}
                </Pie>
              </PieChart>
            </ResponsiveContainer>
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
              <span className="text-[10px] uppercase tracking-wide text-gray-400">{out ? 'Sacas' : t('split.total')}</span>
              <span className="text-lg font-semibold text-gray-800 dark:text-white tabular-nums">{fmt(total)}</span>
              {Math.abs(unassigned) >= 0.005 && (
                <span className={`text-[11px] tabular-nums mt-0.5 ${unassigned < 0 ? 'text-red-500' : 'text-gray-400'}`}>
                  {unassigned < 0 ? t('split.over') : (out ? 'De sin repartir' : 'Sin repartir')} {fmt(Math.abs(unassigned))}
                </span>
              )}
            </div>
          </div>

          <div className="mt-4 space-y-1.5">
            {huchas.map((h, i) => {
              const v = alloc[h.id] ?? 0
              const sub = out ? `tiene ${fmt(Math.max(0, h.balance))}`
                : h.goal > 0 ? (room(h) > 0 ? `faltan ${fmt(room(h))}` : 'completa ✓') : 'sin objetivo'
              return (
                <div key={h.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 bg-gray-50 dark:bg-gray-800/60">
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: h.color }} />
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm text-gray-700 dark:text-gray-300 truncate">{h.name}</span>
                    <span className="block text-[11px] text-gray-400 tabular-nums truncate">{total ? Math.round(v / total * 100) : 0}% · {sub}</span>
                    <span className="flex gap-1 mt-1">
                      <button type="button" className={MINI} onClick={() => giveAll(h.id)}>Todo</button>
                      {(out || h.goal > 0) && <button type="button" className={MINI} onClick={() => fill(h)}>{out ? 'Todo su saldo' : 'Hasta objetivo'}</button>}
                    </span>
                  </span>
                  <span className="relative">
                    <input type="number" step="0.01" min="0" inputMode="decimal" placeholder="0.00" autoFocus={i === 0}
                      value={amounts[h.id] ?? ''} onChange={e => setAmounts(a => ({ ...a, [h.id]: e.target.value }))}
                      className={`${INP} w-28 pl-2 pr-6 py-1 text-sm text-right`} />
                    <span className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs pointer-events-none">€</span>
                  </span>
                </div>
              )
            })}
          </div>

          <div className="mt-3 flex items-center justify-between gap-2 flex-wrap text-xs">
            <span className="text-gray-500 dark:text-gray-400">
              {!out && <><button type="button" className="underline hover:text-gray-800 dark:hover:text-gray-200" onClick={() => setAll(ruleSplit(total, huchas))}>Reparto por defecto</button> · </>}
              <button type="button" className="underline hover:text-gray-800 dark:hover:text-gray-200" onClick={() => setAmounts({})}>Poner a 0</button>
            </span>
            <span className={`font-medium ${TONE[check.tone]}`}>{check.msg}</span>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-gray-100 dark:border-gray-800">
          <button type="button" onClick={onCancel} className={BTN}>{t('common.cancel')}</button>
          <button type="button" disabled={!check.ok} onClick={() => onSave(alloc)} className={BTN_PRIMARY}>
            {saveLabel ?? t('common.save')}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * Bloque «Reparto entre huchas» del formulario de movimiento. Solo aparece con un tipo que
 * reparte entre huchas. Mientras no se toque (`manual` = false) se rellena solo con el reparto
 * por defecto; al pulsarlo se abre el modal para cambiarlo.
 */
export function HuchaSplitField({ typeId, money, value, manual, onChange, onValidity, original, originalMoney }: {
  typeId: string | number | null | undefined
  money: string
  value: MovementHucha[]
  manual: boolean
  onChange: (parts: MovementHucha[], manual: boolean) => void
  /** Si el reparto se puede guardar */
  onValidity?: (ok: boolean) => void
  /** Al editar: el reparto y el importe que el movimiento ya tenía guardados */
  original?: MovementHucha[]
  originalMoney?: number
}) {
  const { fmt } = useCurrency()
  const { data: summary } = useQuery({ queryKey: ['accounts-summary'], queryFn: getAccountsSummary })
  const { data: types = [] } = useQuery({ queryKey: ['movement-types'], queryFn: getMovementTypes })
  const accounts = useMemo(() => summary?.accounts ?? [], [summary])
  const config = useMemo(() => loadHuchaConfig(), [])
  const pool = poolForType(typeId, types, accounts)
  const huchas = useMemo(() => huchaStates(accounts, config, original), [accounts, config, original])
  const [open, setOpen] = useState(false)

  const m = parseFloat(money) || 0
  const out = m < 0
  const total = Math.abs(m)
  const alloc = toAlloc(value)
  // Lo que había sin repartir antes de este movimiento
  const poolBalance = pool
    ? round2(pool.balance - (original ? (originalMoney ?? 0) - original.reduce((s, p) => s + p.money, 0) : 0))
    : 0
  const check = checkSplit(total, out, alloc, huchas, poolBalance, fmt)

  // Sin tocar, sigue al importe con el reparto por defecto (al sacar no hay regla: se elige)
  useEffect(() => {
    if (!pool || manual) return
    const next = out ? [] : toParts(ruleSplit(total, huchas), m)
    if (!sameParts(next, value)) onChange(next, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pool?.id, manual, m, huchas])

  const ok = !pool || !total || check.ok
  useEffect(() => { onValidity?.(ok) }, [ok, onValidity])

  if (!pool) return null
  const label = out ? 'Sale de las huchas' : 'Reparto entre huchas'

  if (huchas.length === 0) {
    return (
      <div>
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{label}</label>
        <p className="text-xs text-gray-400 dark:text-gray-500 px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-800/60">
          Aún no tienes huchas: créalas en la página Huchas. Mientras, el ahorro queda en «{pool.name}».
        </p>
      </div>
    )
  }

  const shown = huchas.filter(h => alloc[h.id])
  const rest = round2(total - shown.reduce((s, h) => s + alloc[h.id], 0))
  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
        {label}
        {!out && !manual && total > 0 && <span className="ml-1.5 text-[11px] font-normal text-gray-400">· tu reparto por defecto</span>}
      </label>
      {!total ? (
        <p className="text-xs text-gray-400 dark:text-gray-500 px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-800/60 flex items-center gap-2">
          <PiggyBank className="w-3.5 h-3.5 shrink-0" />
          Pon el importe y verás cómo se reparte. En negativo, sacas dinero de las huchas.
        </p>
      ) : (
        <button type="button" onClick={() => setOpen(true)}
          className="w-full text-left rounded-lg border border-dashed border-gray-200 dark:border-gray-700 px-2.5 py-1.5 hover:bg-gray-50 dark:hover:bg-gray-800/60">
          <div className="flex h-1.5 rounded-full overflow-hidden mb-1.5 bg-gray-100 dark:bg-gray-800">
            {shown.map(h => <span key={h.id} style={{ width: `${alloc[h.id] / total * 100}%`, backgroundColor: h.color }} />)}
            {rest > 0.004 && <span style={{ width: `${rest / total * 100}%` }} className="bg-amber-300" />}
          </div>
          <div className="space-y-0.5">
            {shown.map(h => (
              <div key={h.id} className="flex items-center gap-1.5 text-[11px]">
                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: h.color }} />
                <span className="flex-1 truncate text-gray-600 dark:text-gray-400">{h.name}</span>
                <span className="tabular-nums text-gray-700 dark:text-gray-300">{fmt(alloc[h.id])}</span>
              </div>
            ))}
            {rest > 0.004 && (
              <div className="flex items-center gap-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-amber-400" />
                <span className="flex-1 truncate">{out ? 'De «sin repartir»' : 'Sin repartir'}</span>
                <span className="tabular-nums">{fmt(rest)}</span>
              </div>
            )}
          </div>
          <div className="flex items-center gap-1 mt-1 text-[10.5px] text-gray-400"><Pencil className="w-2.5 h-2.5" />Pulsa para cambiar el reparto</div>
        </button>
      )}
      {total > 0 && check.tone === 'err' && <p className={`text-xs mt-1 ${TONE.err}`}>{check.msg}</p>}
      {open && (
        <HuchaSplitModal huchas={huchas} total={total} out={out} initial={alloc} poolBalance={poolBalance}
          title={out ? 'Sacar de las huchas' : 'Reparto entre huchas'}
          subtitle={out ? 'Pon cuánto sale de cada hucha' : 'Pon cuánto va a cada hucha; lo que no pongas queda sin repartir'}
          onCancel={() => setOpen(false)}
          onSave={a => { onChange(toParts(a, m), true); setOpen(false) }} />
      )}
    </div>
  )
}
