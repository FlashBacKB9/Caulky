import type { Movement } from '../api/movements'
import type { Group } from '../api/groups'
import type { MovementType } from '../api/movementTypes'
import type { Account } from '../api/accounts'
import type { AdvancedFilter } from '../components/FilterPanel'

// Cálculo de los gráficos personalizados, compartido por Gráficos y el Panel.
// Sin dependencias de i18n: los textos y los nombres de mes llegan por parámetro.

// ── Types ─────────────────────────────────────────────────────────────────────

export type XAxisType   = 'month' | 'year' | 'none'
export type SplitByType = 'none' | 'group' | 'type' | 'account'
export type SignType    = 'all' | 'expense' | 'income'
export type MetricType  = 'sum' | 'count'

export interface SeriesOverride {
  key: string; display?: 'bar' | 'line' | 'area' | 'hidden'; color?: string; label?: string; stacked?: boolean; cumulative?: boolean
}
export interface CustomChartDef {
  id: string; title: string; colSpan: number; year: number | null
  filter: AdvancedFilter; sign: SignType; xAxis: XAxisType; splitBy: SplitByType
  metric: MetricType; defaultDisplay: 'bar' | 'line' | 'area' | 'donut' | 'pie'
  defaultColor: string; overrides: SeriesOverride[]; yMax?: number
  lineType?: 'monotone' | 'linear'; height?: number; showModeButtons?: boolean
  displayMode?: 'bar' | 'line' | 'area' | null
  wide?: boolean
  donutSize?: number
  donutSide?: 'left' | 'right' | 'top' | 'bottom'
  dataSource?: 'movements' | 'accounts'
  noneAxisPeriod?: 'year' | 'month'
  period?: 'current_year' | 'current_month'
  // Con «todos», pintar cada valor en positivo (ingresos y gastos del mismo lado). Sin el campo
  // (gráficos guardados antes de existir la opción) vale true, que era como se pintaban.
  absolute?: boolean
}
export interface ComputedSeries {
  key: string; label: string; color: string; display: 'bar' | 'line' | 'area' | 'hidden'; stacked: boolean; cumulative: boolean
}

export const CUR_YEAR   = new Date().getFullYear()
export const CUR_MONTH  = String(new Date().getMonth() + 1).padStart(2, '0')
export const NONE_KEY   = '__none__'
export const NONE_COLOR = '#9ca3af'

// ── Definición guardada ───────────────────────────────────────────────────────

// Los overrides antiguos copiaban el nombre y el color de la serie al tocar cualquier cosa (se reconocen
// por llevar label). El nombre ya no se lee; ese color solo vale donde ya se aplicaba: series por cuenta.
export function overrideColor(ov: SeriesOverride | undefined, byAccount: boolean) {
  return ov && (byAccount || ov.label === undefined) ? ov.color : undefined
}
// Modo elegido con los botones de la tarjeta: solo manda mientras esos botones se ven
export function cardDisplayMode(def: CustomChartDef) {
  return def.showModeButtons && def.xAxis !== 'none' ? def.displayMode ?? null : null
}
// Con «todos» el neto conserva su signo (puede ir por debajo del cero), salvo con valores en positivo
export function keepsSign(def: CustomChartDef) {
  return def.metric !== 'count' && def.sign === 'all' && def.absolute === false
}
// En vista por año no hay selector de periodo: se enseñan todos los años
export function chartYear(def: CustomChartDef) {
  return def.xAxis === 'year' ? null : def.period ? CUR_YEAR : def.year
}
// Antes el modo de la tarjeta mandaba aunque sus botones estuvieran ocultos: se vuelca al tipo
// del gráfico para que los ya guardados así se sigan viendo igual
export function normalizeChartDef(def: CustomChartDef): CustomChartDef {
  if (!def.displayMode || def.showModeButtons || def.xAxis === 'none' || def.dataSource === 'accounts') return def
  return {
    ...def, defaultDisplay: def.displayMode, displayMode: null,
    overrides: def.overrides.map(o => o.display && o.display !== 'hidden' ? { ...o, display: undefined } : o),
  }
}

// ── Month helpers ─────────────────────────────────────────────────────────────

// Año en curso: hasta el mes de hoy o el último con movimientos; cualquier otro año, entero
export function monthCutoff(year: number | null, movements: Pick<Movement, 'date'>[] = []) {
  if (year !== CUR_YEAR) return 11
  return movements.reduce((cut, m) => m.date.startsWith(String(year)) ? Math.max(cut, +m.date.slice(5, 7) - 1) : cut, new Date().getMonth())
}

export function buildMonthSeries(
  movements: Pick<Movement, 'date'>[], year: number | null,
  monthNames: string[] = Array.from({ length: 12 }, (_, i) => String(i)),
) {
  if (year !== null) {
    const cut = monthCutoff(year, movements)
    return Array.from({ length: cut + 1 }, (_, i) => ({ key: String(i), label: monthNames[i] }))
  }
  if (!movements.length) return []
  const seen = movements.map(m => m.date.slice(0, 7)).sort()
  const last = seen[seen.length - 1]
  const out: { key: string; label: string }[] = []
  for (let y = +seen[0].slice(0, 4), m = +seen[0].slice(5, 7); ; m === 12 ? (y++, m = 1) : m++) {
    const key = `${y}-${String(m).padStart(2, '0')}`
    out.push({ key, label: `${monthNames[m - 1]} '${key.slice(2, 4)}` })
    if (key >= last) break
  }
  return out
}
export function mvMonthKey(mv: Pick<Movement, 'date'>, year: number | null): string {
  return year !== null ? String(+mv.date.slice(5, 7) - 1) : mv.date.slice(0, 7)
}

// ── Qué movimientos entran en un gráfico ──────────────────────────────────────

// Los «no cuenta» quedan fuera, salvo que el filtro pregunte expresamente por ese campo
export function countable(movements: Movement[], filter: AdvancedFilter) {
  return filter.conditions.some(c => c.field === 'no_count') ? movements : movements.filter(mv => !mv.no_count)
}
// Ingreso o gasto según el tipo del movimiento: una devolución sigue siendo de su categoría de gasto
export function isIncomeMv(mv: Movement, typeToGroup: Record<number,number>, groupById: Record<number,Pick<Group,'name'>>) {
  return groupById[typeToGroup[mv.movement_type_id ?? -1]]?.name === 'Ingreso'
}

// ── computeChartData ──────────────────────────────────────────────────────────

export function computeChartData(
  def: CustomChartDef, allMovements: Movement[],
  typeToGroup: Record<number,number>, groupById: Record<number,Pick<Group,'name'|'color'>>,
  typeById: Record<number,Pick<MovementType,'name'|'color'>>,
  accountById: Record<number,Pick<Account,'name'|'color'> & { is_main?: boolean }>,
  tFn: (key: string) => string = k => k,
  monthNames?: string[],
): { data: Record<string,unknown>[]; series: ComputedSeries[] } {

  const overrideMap: Record<string, SeriesOverride | undefined> = Object.fromEntries(def.overrides.map(o => [o.key, o]))
  const byAccount = def.splitBy !== 'group' && def.splitBy !== 'type'

  // Sin cuenta = cuenta principal, como en el backend
  const mainAccountId = Object.entries(accountById).find(([, a]) => a.is_main)?.[0]
  function seriesKey(mv: Movement): string {
    if (def.splitBy === 'none')    return '__total__'
    if (def.splitBy === 'group')   { const g = typeToGroup[mv.movement_type_id ?? -1]; return g ? String(g) : NONE_KEY }
    if (def.splitBy === 'type')    return mv.movement_type_id ? String(mv.movement_type_id) : NONE_KEY
    return mv.account_id ? String(mv.account_id) : mainAccountId ?? NONE_KEY
  }
  function baseInfo(key: string): { label: string; color: string } {
    if (key === NONE_KEY)    return { label: tFn('analysis.noCategory'), color: NONE_COLOR }
    if (key === '__total__') return { label: def.sign === 'expense' ? tFn('charts.expense') : def.sign === 'income' ? tFn('charts.income') : tFn('common.total'), color: def.defaultColor }
    if (def.splitBy === 'group')   return { label: groupById[+key]?.name ?? '?',   color: groupById[+key]?.color   ?? '#6b7280' }
    if (def.splitBy === 'type')    return { label: typeById[+key]?.name   ?? '?',   color: typeById[+key]?.color    ?? '#6b7280' }
    return                                { label: accountById[+key]?.name ?? '?',  color: accountById[+key]?.color ?? '#6b7280' }
  }
  function makeSeries(key: string): ComputedSeries {
    const info = baseInfo(key); const ov = overrideMap[key]
    const fallback = (def.defaultDisplay === 'donut' || def.defaultDisplay === 'pie') ? 'bar' : def.defaultDisplay
    return { key, label: info.label, color: overrideColor(ov, byAccount) ?? info.color, display: ov?.display ?? fallback, stacked: ov?.stacked ?? false, cumulative: ov?.cumulative ?? false }
  }
  // Una transferencia entre cuentas propias sin tipo no es un gasto «Sin categoría»
  const movements = byAccount ? allMovements : allMovements.filter(mv => !(mv.is_transfer && seriesKey(mv) === NONE_KEY))

  // Se suma dinero con signo para que las devoluciones compensen dentro de su categoría.
  // En el recuento, un movimiento dividido cuenta una sola vez por celda.
  const counted = new Set<string>()
  const val = (mv: Movement, cell: string) => {
    if (def.metric !== 'count') return mv.dinero
    const id = `${cell}|${mv.id}`
    if (counted.has(id)) return 0
    counted.add(id); return 1
  }
  // Los gastos se pintan en positivo; con «todos» el neto conserva su signo, salvo con valores en positivo
  const keepSign = keepsSign(def)
  const absolute = def.metric !== 'count' && def.sign === 'all' && !keepSign
  // Con valores en positivo, cada serie de gasto se gira de signo y la de ingreso se queda igual: así una
  // devolución sigue restando dentro de su categoría. Solo se usa el valor absoluto donde la serie mezcla
  // ingresos y gastos (total, por cuenta) o no tiene categoría.
  function seriesIsIncome(key: string): boolean | null {
    if (key === NONE_KEY) return null
    if (def.splitBy === 'group') return groupById[+key]?.name === 'Ingreso'
    if (def.splitBy === 'type')  return groupById[typeToGroup[+key]]?.name === 'Ingreso'
    return null
  }
  const norm = (v: number, key: string) => {
    if (absolute) { const inc = seriesIsIncome(key); return inc === null ? Math.abs(v) : inc ? v : 0 - v }
    return def.metric !== 'count' && def.sign === 'expense' ? 0 - v : v
  }

  // Collect unique keys in appearance order
  const keyOrder: string[] = []; const keySeen = new Set<string>()
  for (const mv of movements) { const k = seriesKey(mv); if (!keySeen.has(k)) { keySeen.add(k); keyOrder.push(k) } }

  if (def.xAxis === 'none') {
    const byKey: Record<string,number> = {}
    for (const mv of movements) { const k = seriesKey(mv); byKey[k] = (byKey[k] ?? 0) + val(mv, k) }
    // size: tamaño del sector en donut/tarta, que no admiten negativos
    const data = keyOrder.map(key => {
      const info = baseInfo(key); const ov = overrideMap[key]
      const value = norm(byKey[key] ?? 0, key)
      return { name: info.label, value, size: keepSign ? Math.abs(value) : Math.max(0, value), color: overrideColor(ov, byAccount) ?? info.color }
    }).sort((a, b) => b.size - a.size)
    return { data, series: keyOrder.map(makeSeries) }
  }

  const isYear = def.xAxis === 'year'
  const year = def.period ? CUR_YEAR : def.year
  const years = movements.map(mv => +mv.date.slice(0,4))
  const firstYear = Math.min(...years)
  const xBuckets = isYear
    ? (years.length ? Array.from({ length: Math.max(...years) - firstYear + 1 }, (_, i) => String(firstYear + i)) : []).map(y => ({ key: y, label: y }))
    : buildMonthSeries(movements, year, monthNames)

  const byBucket: Record<string,Record<string,number>> = {}
  for (const { key } of xBuckets) byBucket[key] = {}
  for (const mv of movements) {
    const bucket = isYear ? mv.date.slice(0,4) : mvMonthKey(mv, year)
    const k = seriesKey(mv)
    if (!byBucket[bucket]) continue
    byBucket[bucket][k] = (byBucket[bucket][k] ?? 0) + val(mv, `${bucket}|${k}`)
  }
  const data = xBuckets.map(({ key, label }) => ({
    x: label, ...Object.fromEntries(keyOrder.map(k => [k, norm(byBucket[key]?.[k] ?? 0, k)]))
  }))
  return { data, series: keyOrder.map(makeSeries) }
}

export function applyCumulative(data: Record<string,unknown>[], series: ComputedSeries[]): Record<string,unknown>[] {
  const cumKeys = series.filter(s => s.cumulative && s.display !== 'hidden').map(s => s.key)
  if (cumKeys.length === 0) return data
  const running: Record<string,number> = {}
  return data.map(row => {
    const newRow = { ...row }
    for (const k of cumKeys) {
      running[k] = (running[k] ?? 0) + ((row[k] as number) ?? 0)
      newRow[k] = running[k]
    }
    return newRow
  })
}
