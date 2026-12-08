import { describe, test, expect } from 'vitest'
import {
  computeChartData, applyCumulative, buildMonthSeries, mvMonthKey, normalizeChartDef,
  type CustomChartDef, type ComputedSeries,
} from '../utils/chartData'

// ── Helpers ───────────────────────────────────────────────────────────────────

function mv(id: number, overrides: {
  dinero?: number; date?: string
  movement_type_id?: number; account_id?: number; is_transfer?: boolean
} = {}) {
  return {
    id, name: 'mv', money: overrides.dinero ?? 100, dinero: overrides.dinero ?? 100,
    date: overrides.date ?? '2024-01-15',
    movement_type_id: 'movement_type_id' in overrides ? overrides.movement_type_id : 1,
    account_id: overrides.account_id ?? undefined,
    is_transfer: overrides.is_transfer,
    paid: true, no_count: false, is_shared: false, label: '', color: '', files: [],
  }
}

function def(overrides: Partial<CustomChartDef> = {}): CustomChartDef {
  return {
    id: 'c1', title: 'Gráfico', colSpan: 2, filter: { combinator: 'and', conditions: [] },
    sign: 'expense', xAxis: 'month', splitBy: 'none',
    metric: 'sum', defaultDisplay: 'bar', defaultColor: '#3b82f6',
    overrides: [], year: 2024,
    ...overrides,
  }
}

const GROUPS  = { 10: { name: 'Alimentación', color: '#ef4444' }, 20: { name: 'Ocio', color: '#8b5cf6' } }
const TYPES   = { 1: { name: 'Supermercado', color: '#f97316' }, 2: { name: 'Cine', color: '#a855f7' } }
const ACCOUNTS = { 5: { name: 'Cuenta Principal', color: '#10b981', is_main: true } }
const TYPE_TO_GROUP = { 1: 10, 2: 20 }

// ── computeChartData – splitBy=none ──────────────────────────────────────────

describe('computeChartData – splitBy=none', () => {
  test('xAxis=none: un solo total, con el gasto en positivo', () => {
    const { data, series } = computeChartData(
      def({ xAxis: 'none', splitBy: 'none' }),
      [mv(1, { dinero: -200 }), mv(2, { dinero: -150 })],
      {}, {}, {}, {},
    )
    expect(data).toHaveLength(1)
    expect(data[0].value).toBe(350)
    expect(series).toHaveLength(1)
    expect(series[0].key).toBe('__total__')
  })

  test('xAxis=month: una columna por mes', () => {
    const { data } = computeChartData(
      def({ xAxis: 'month', splitBy: 'none', year: 2024 }),
      [mv(1, { dinero: -100, date: '2024-01-10' }), mv(2, { dinero: -50, date: '2024-02-15' })],
      {}, {}, {}, {},
    )
    expect(data).toHaveLength(12)
    expect(data[0]['__total__']).toBe(100)
    expect(data[1]['__total__']).toBe(50)
  })

  test('xAxis=year: una columna por año, sin huecos', () => {
    const { data } = computeChartData(
      def({ xAxis: 'year', splitBy: 'none' }),
      [mv(1, { dinero: -100, date: '2022-06-01' }), mv(2, { dinero: -200, date: '2024-03-01' })],
      {}, {}, {}, {},
    )
    expect(data.map(r => [r.x, r['__total__']])).toEqual([['2022', 100], ['2023', 0], ['2024', 200]])
  })

  test('metric=count: cuenta movimientos en vez de sumar', () => {
    const { data } = computeChartData(
      def({ xAxis: 'none', metric: 'count' }),
      [mv(1, { dinero: -500 }), mv(2, { dinero: -300 })],
      {}, {}, {}, {},
    )
    expect(data[0].value).toBe(2)
  })

  test('el nombre del total sale de tFn según el signo', () => {
    const label = (sign: CustomChartDef['sign']) =>
      computeChartData(def({ xAxis: 'none', sign }), [mv(1)], {}, {}, {}, {}).series[0].label
    expect(label('expense')).toBe('charts.expense')
    expect(label('income')).toBe('charts.income')
    expect(label('all')).toBe('common.total')
  })
})

// ── computeChartData – splitBy=group ─────────────────────────────────────────

describe('computeChartData – splitBy=group', () => {
  test('xAxis=none: suma por categoría, de mayor a menor', () => {
    const mvs = [
      mv(1, { dinero: -100, movement_type_id: 1 }), // group 10
      mv(2, { dinero: -200, movement_type_id: 1 }), // group 10 → total 300
      mv(3, { dinero: -50,  movement_type_id: 2 }), // group 20 → total 50
    ]
    const { data, series } = computeChartData(
      def({ xAxis: 'none', splitBy: 'group' }),
      mvs, TYPE_TO_GROUP, GROUPS, TYPES, ACCOUNTS,
    )
    expect(data[0].name).toBe('Alimentación')
    expect(data[0].value).toBe(300)
    expect(data[1].name).toBe('Ocio')
    expect(data[1].value).toBe(50)
    expect(series.map(s => s.label)).toContain('Alimentación')
  })

  test('los movimientos sin categoría van a la serie «Sin categoría»', () => {
    const mvs = [
      mv(1, { dinero: -100, movement_type_id: 1 }),  // group 10
      mv(2, { dinero: -200, movement_type_id: 99 }), // sin grupo
    ]
    const { data } = computeChartData(
      def({ xAxis: 'none', splitBy: 'group' }),
      mvs, TYPE_TO_GROUP, GROUPS, TYPES, ACCOUNTS,
    )
    expect(data.map(d => [d.name, d.value])).toEqual([['analysis.noCategory', 200], ['Alimentación', 100]])
  })

  test('una transferencia sin tipo no cuenta como gasto «Sin categoría»', () => {
    const mvs = [
      mv(1, { dinero: -100, movement_type_id: 1 }),
      mv(2, { dinero: -1000, movement_type_id: undefined, is_transfer: true }),
    ]
    for (const splitBy of ['group', 'type'] as const) {
      const { data } = computeChartData(def({ xAxis: 'none', splitBy }), mvs, TYPE_TO_GROUP, GROUPS, TYPES, ACCOUNTS)
      expect(data).toHaveLength(1)
      expect(data[0].value).toBe(100)
    }
    const total = computeChartData(def({ xAxis: 'none', splitBy: 'none' }), mvs, TYPE_TO_GROUP, GROUPS, TYPES, ACCOUNTS)
    expect(total.data[0].value).toBe(1100)
  })

  test('xAxis=month: cada categoría es una serie', () => {
    const mvs = [
      mv(1, { dinero: -100, date: '2024-01-10', movement_type_id: 1 }), // group 10, Jan
      mv(2, { dinero: -50,  date: '2024-01-20', movement_type_id: 2 }), // group 20, Jan
    ]
    const { data, series } = computeChartData(
      def({ xAxis: 'month', splitBy: 'group', year: 2024 }),
      mvs, TYPE_TO_GROUP, GROUPS, TYPES, ACCOUNTS,
    )
    const jan = data[0]
    expect(jan['10']).toBe(100)
    expect(jan['20']).toBe(50)
    expect(series).toHaveLength(2)
  })

  test('el color sale de la categoría salvo que se elija otro para la serie', () => {
    const mvs = [mv(1, { dinero: -100, movement_type_id: 1 })]
    const run = (overrides: CustomChartDef['overrides']) =>
      computeChartData(def({ xAxis: 'none', splitBy: 'group', overrides }), mvs, TYPE_TO_GROUP, GROUPS, TYPES, ACCOUNTS).series[0]
    expect(run([]).color).toBe('#ef4444')
    expect(run([{ key: '10', color: '#00ff00' }]).color).toBe('#00ff00')
    // Override antiguo (lleva label): el color y el nombre copiados no se usan
    const old = run([{ key: '10', color: '#00ff00', label: 'Nombre viejo' }])
    expect(old.color).toBe('#ef4444')
    expect(old.label).toBe('Alimentación')
  })
})

// ── Devoluciones ─────────────────────────────────────────────────────────────

describe('computeChartData – las devoluciones netean el gasto', () => {
  test('splitBy=none: gasto 250 + devolución 125 → 125 (no 375)', () => {
    const { data } = computeChartData(
      def({ xAxis: 'none', splitBy: 'none' }),
      [mv(1, { dinero: -250 }), mv(2, { dinero: 125 })],
      {}, {}, {}, {},
    )
    expect(data[0].value).toBe(125)
  })

  test('splitBy=group: el neteo ocurre dentro del mismo grupo', () => {
    const { data } = computeChartData(
      def({ xAxis: 'none', splitBy: 'group' }),
      [mv(1, { dinero: -250, movement_type_id: 1 }), mv(2, { dinero: 125, movement_type_id: 1 })],
      TYPE_TO_GROUP, GROUPS, TYPES, ACCOUNTS,
    )
    expect(data).toHaveLength(1)
    expect(data[0].name).toBe('Alimentación')
    expect(data[0].value).toBe(125)
  })

  test('xAxis=month: neteo dentro del mismo mes y grupo', () => {
    const { data } = computeChartData(
      def({ xAxis: 'month', splitBy: 'group', year: 2024 }),
      [
        mv(1, { dinero: -250, date: '2024-07-05', movement_type_id: 1 }),
        mv(2, { dinero: 125,  date: '2024-07-20', movement_type_id: 1 }),
      ],
      TYPE_TO_GROUP, GROUPS, TYPES, ACCOUNTS,
    )
    // Año pasado → 12 columnas; julio = índice 6
    expect(data[6]['10']).toBe(125)
  })

  test('con «todos» sin valores en positivo el neto conserva su signo y el sector usa el tamaño', () => {
    const { data } = computeChartData(
      def({ xAxis: 'none', splitBy: 'none', sign: 'all', absolute: false }),
      [mv(1, { dinero: -250 }), mv(2, { dinero: 125 })],
      {}, {}, {}, {},
    )
    expect(data[0].value).toBe(-125)
    expect(data[0].size).toBe(125)
  })
})

describe('computeChartData – valores en positivo con «todos»', () => {
  const GROUPS_IE = { 10: { name: 'Alimentación', color: '#ef4444' }, 30: { name: 'Ingreso', color: '#22c55e' } }
  const T2G = { 1: 10, 3: 30 }
  const mvs = [
    mv(1, { dinero: -400, date: '2024-03-10', movement_type_id: 1 }),
    mv(2, { dinero: 1500, date: '2024-03-28', movement_type_id: 3 }),
  ]

  test('los gráficos guardados sin la opción siguen pintando ingresos y gastos en positivo', () => {
    const { data } = computeChartData(def({ sign: 'all', splitBy: 'group' }), mvs, T2G, GROUPS_IE, TYPES, ACCOUNTS)
    expect(data[2]['10']).toBe(400)
    expect(data[2]['30']).toBe(1500)
    const none = computeChartData(def({ sign: 'all', splitBy: 'group', xAxis: 'none' }), mvs, T2G, GROUPS_IE, TYPES, ACCOUNTS)
    expect(none.data.map(d => [d.name, d.value])).toEqual([['Ingreso', 1500], ['Alimentación', 400]])
  })

  test('una devolución resta dentro de su categoría en vez de sumarse como gasto', () => {
    const conDevolucion = [
      ...mvs,
      mv(3, { dinero: -3000, date: '2024-04-10', movement_type_id: 1 }),
      mv(4, { dinero: 3000,  date: '2024-11-10', movement_type_id: 1 }),
      mv(5, { dinero: -200,  date: '2024-11-20', movement_type_id: 1 }),
    ]
    for (const splitBy of ['group', 'type'] as const) {
      const { data } = computeChartData(def({ sign: 'all', splitBy }), conDevolucion, T2G, GROUPS_IE, TYPES, ACCOUNTS)
      const k = splitBy === 'group' ? '10' : '1'
      expect(data[3][k]).toBe(3000)
      expect(data[10][k]).toBe(-2800)
      expect(data[2][splitBy === 'group' ? '30' : '3']).toBe(1500)
    }
    // En donut el sector de una categoría en negativo no se pinta
    const none = computeChartData(def({ sign: 'all', splitBy: 'group', xAxis: 'none' }),
      [mv(1, { dinero: -100, movement_type_id: 1 }), mv(2, { dinero: 300, movement_type_id: 1 })], T2G, GROUPS_IE, TYPES, ACCOUNTS)
    expect(none.data[0].value).toBe(-200)
    expect(none.data[0].size).toBe(0)
  })

  test('sin categoría o por cuenta se sigue usando el valor absoluto', () => {
    const { data } = computeChartData(def({ sign: 'all', splitBy: 'none' }), mvs, T2G, GROUPS_IE, TYPES, ACCOUNTS)
    expect(data[2]['__total__']).toBe(1100)
  })

  test('con la opción desmarcada el gasto va por debajo del cero', () => {
    const { data } = computeChartData(def({ sign: 'all', splitBy: 'group', absolute: false }), mvs, T2G, GROUPS_IE, TYPES, ACCOUNTS)
    expect(data[2]['10']).toBe(-400)
    expect(data[2]['30']).toBe(1500)
  })
})

// ── Recuento y cuentas ───────────────────────────────────────────────────────

describe('computeChartData – recuento y series por cuenta', () => {
  test('recuento: un movimiento dividido cuenta una vez por serie', () => {
    const { data } = computeChartData(
      def({ xAxis: 'none', splitBy: 'group', metric: 'count' }),
      [mv(1, { dinero: -30, movement_type_id: 1 }), mv(1, { dinero: -10, movement_type_id: 1 }), mv(1, { dinero: -5, movement_type_id: 2 })],
      TYPE_TO_GROUP, GROUPS, TYPES, ACCOUNTS,
    )
    expect(data.map(d => d.value)).toEqual([1, 1])
  })

  test('por cuenta: sin cuenta va a la principal', () => {
    const { series } = computeChartData(
      def({ xAxis: 'none', splitBy: 'account' }),
      [mv(1, { dinero: -30 }), mv(2, { dinero: -10, account_id: 5 })],
      TYPE_TO_GROUP, GROUPS, TYPES, ACCOUNTS,
    )
    expect(series.map(s => s.key)).toEqual(['5'])
  })
})

// ── computeChartData – splitBy=type ──────────────────────────────────────────

describe('computeChartData – splitBy=type', () => {
  test('una serie por subtipo, con su nombre y su color', () => {
    const mvs = [
      mv(1, { dinero: -100, movement_type_id: 1 }),
      mv(2, { dinero: -200, movement_type_id: 2 }),
    ]
    const { data, series } = computeChartData(
      def({ xAxis: 'none', splitBy: 'type' }),
      mvs, TYPE_TO_GROUP, GROUPS, TYPES, ACCOUNTS,
    )
    expect(data.map(d => d.name)).toContain('Supermercado')
    expect(data.map(d => d.name)).toContain('Cine')
    expect(series.find(s => s.key === '1')?.color).toBe('#f97316')
  })
})

// ── computeChartData – overrides ─────────────────────────────────────────────

describe('computeChartData – series overrides', () => {
  test('el nombre copiado en overrides antiguos no se usa', () => {
    const { series } = computeChartData(
      def({
        xAxis: 'none', splitBy: 'none',
        overrides: [{ key: '__total__', label: 'Mi Total', display: 'bar', color: '#ff0000' }],
      }),
      [mv(1)], {}, {}, {}, {},
    )
    expect(series[0].label).toBe('charts.expense')
  })

  test('sin desglose o por cuenta, el color del override manda', () => {
    const { series } = computeChartData(
      def({
        xAxis: 'none', splitBy: 'none',
        overrides: [{ key: '__total__', label: '', display: 'bar', color: '#ff0000' }],
      }),
      [mv(1)], {}, {}, {}, {},
    )
    expect(series[0].color).toBe('#ff0000')
  })

  test('el acumulativo llega a la serie', () => {
    const { series } = computeChartData(
      def({
        xAxis: 'none', splitBy: 'none',
        overrides: [{ key: '__total__', display: 'bar', color: '#aaa', cumulative: true }],
      }),
      [mv(1)], {}, {}, {}, {},
    )
    expect(series[0].cumulative).toBe(true)
  })
})

// ── Definiciones guardadas ───────────────────────────────────────────────────

describe('normalizeChartDef', () => {
  test('modo de tarjeta guardado con los botones ocultos: pasa a ser el tipo del gráfico', () => {
    const out = normalizeChartDef(def({
      displayMode: 'line',
      overrides: [{ key: '10', display: 'bar', color: '#ff0000' }, { key: '20', display: 'hidden' }],
    }))
    expect(out.displayMode).toBeNull()
    expect(out.defaultDisplay).toBe('line')
    expect(out.overrides).toEqual([{ key: '10', display: undefined, color: '#ff0000' }, { key: '20', display: 'hidden' }])
  })

  test('con los botones visibles o sin eje no se toca', () => {
    const shown = def({ displayMode: 'line', showModeButtons: true })
    expect(normalizeChartDef(shown)).toBe(shown)
    const noAxis = def({ displayMode: 'line', xAxis: 'none', defaultDisplay: 'donut' })
    expect(normalizeChartDef(noAxis)).toBe(noAxis)
  })
})

// ── applyCumulative ───────────────────────────────────────────────────────────

describe('applyCumulative', () => {
  const makeSeries = (key: string, cumulative: boolean): ComputedSeries => ({
    key, label: key, color: '#000', display: 'bar', stacked: false, cumulative,
  })

  test('no cumulative series → data unchanged', () => {
    const data = [{ x: 'Jan', a: 10 }, { x: 'Feb', a: 20 }]
    const series = [makeSeries('a', false)]
    expect(applyCumulative(data, series)).toEqual(data)
  })

  test('single cumulative series → running total', () => {
    const data = [{ x: 'Jan', a: 10 }, { x: 'Feb', a: 20 }, { x: 'Mar', a: 5 }]
    const series = [makeSeries('a', true)]
    const result = applyCumulative(data, series)
    expect(result.map(r => r['a'])).toEqual([10, 30, 35])
  })

  test('hidden cumulative series is excluded from accumulation', () => {
    const data = [{ x: 'Jan', a: 10 }, { x: 'Feb', a: 20 }]
    const series = [{ ...makeSeries('a', true), display: 'hidden' as const }]
    const result = applyCumulative(data, series)
    expect(result.map(r => r['a'])).toEqual([10, 20]) // unchanged
  })

  test('multiple series: only cumulative ones accumulate', () => {
    const data = [{ x: 'Jan', a: 10, b: 5 }, { x: 'Feb', a: 20, b: 15 }]
    const series = [makeSeries('a', true), makeSeries('b', false)]
    const result = applyCumulative(data, series)
    expect(result.map(r => r['a'])).toEqual([10, 30])
    expect(result.map(r => r['b'])).toEqual([5, 15]) // unchanged
  })

  test('empty data → empty result', () => {
    expect(applyCumulative([], [makeSeries('a', true)])).toEqual([])
  })
})

// ── buildMonthSeries ──────────────────────────────────────────────────────────

describe('buildMonthSeries', () => {
  const MONTHS = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic']

  test('year=2024 past year: returns 12 months (Jan–Dec, keys 0–11)', () => {
    const result = buildMonthSeries([], 2024, MONTHS)
    expect(result).toHaveLength(12)
    expect(result[0]).toEqual({ key: '0', label: 'Ene' })
    expect(result[11]).toEqual({ key: '11', label: 'Dic' })
  })

  test('year=null: del primer al último mes con movimientos, sin huecos', () => {
    const mvs = [{ date: '2023-03-01' }, { date: '2023-05-15' }, { date: '2023-03-20' }]
    const result = buildMonthSeries(mvs, null, MONTHS)
    expect(result.map(r => r.key)).toEqual(['2023-03', '2023-04', '2023-05'])
  })
})

// ── mvMonthKey ────────────────────────────────────────────────────────────────

describe('mvMonthKey', () => {
  const m = (date: string) => ({ date } as { date: string })

  test('year mode: returns 0-based month index as string', () => {
    expect(mvMonthKey(m('2024-01-15'), 2024)).toBe('0')
    expect(mvMonthKey(m('2024-12-01'), 2024)).toBe('11')
  })

  test('all-time mode (year=null): returns YYYY-MM string', () => {
    expect(mvMonthKey(m('2024-03-15'), null)).toBe('2024-03')
  })
})
