import type { Account } from '../api/accounts'
import type { MovementType } from '../api/movementTypes'
import type { MovementHucha } from '../api/movements'
import { syncPref } from './prefSync'

/**
 * Reparto entre huchas. Un tipo de ahorro vinculado a una cuenta «sin repartir»
 * (`hucha_pool`) reparte cada movimiento entre las huchas; lo que no se reparte queda en esa
 * cuenta. El objetivo de cada hucha y su % del reparto por defecto son preferencias.
 */

export interface HuchaConfig {
  goal: number
  targetDate?: string  // YYYY-MM-DD
  monthly?: number     // aportación mensual prevista
  /** % que recibe en el reparto por defecto */
  pct?: number
}

export const HUCHA_CONFIG_KEY = 'huchas-config'

export function loadHuchaConfig(): Record<number, HuchaConfig> {
  try { return JSON.parse(localStorage.getItem(HUCHA_CONFIG_KEY) ?? '{}') } catch { return {} }
}
export function saveHuchaConfig(c: Record<number, HuchaConfig>) {
  syncPref(HUCHA_CONFIG_KEY, JSON.stringify(c))
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** Huchas entre las que se reparte (todas las de tipo hucha menos las «sin repartir»). */
export function splittableHuchas(accounts: Account[]): Account[] {
  return accounts.filter(a => a.category === 'hucha' && !a.hucha_pool)
}

/** Cuenta «sin repartir» del tipo, o null si el tipo no reparte entre huchas. */
export function poolForType(typeId: number | string | null | undefined, types: MovementType[], accounts: Account[]): Account | null {
  if (typeId === '' || typeId == null) return null
  const tp = types.find(x => x.id === Number(typeId))
  if (!tp?.linked_account_id) return null
  const acc = accounts.find(a => a.id === tp.linked_account_id)
  return acc?.hucha_pool ? acc : null
}

/** Reparto en positivo por hucha → partes con el signo del movimiento. */
export function toParts(alloc: Record<number, number>, money: number): MovementHucha[] {
  const sign = money < 0 ? -1 : 1
  return Object.entries(alloc)
    .map(([id, v]) => ({ account_id: Number(id), money: round2(Math.abs(v)) * sign }))
    .filter(p => p.money !== 0)
}
export function toAlloc(parts: MovementHucha[] | undefined): Record<number, number> {
  const a: Record<number, number> = {}
  for (const p of parts ?? []) a[p.account_id] = round2((a[p.account_id] ?? 0) + Math.abs(p.money))
  return a
}

export interface HuchaState { id: number; name: string; color: string; balance: number; goal: number; pct: number }

/**
 * Estado de cada hucha para el reparto. `exclude` son las partes del movimiento que se está
 * editando: su saldo se ve como estaba antes de él.
 */
export function huchaStates(accounts: Account[], config: Record<number, HuchaConfig>, exclude?: MovementHucha[]): HuchaState[] {
  return splittableHuchas(accounts).map(a => ({
    id: a.id, name: a.name, color: a.color,
    balance: round2(a.balance - (exclude ?? []).filter(p => p.account_id === a.id).reduce((s, p) => s + p.money, 0)),
    goal: config[a.id]?.goal ?? 0,
    pct: config[a.id]?.pct ?? 0,
  }))
}

/** Lo que le falta a una hucha para su objetivo (sin objetivo, no tiene tope). */
export const room = (h: HuchaState) => h.goal > 0 ? Math.max(0, round2(h.goal - h.balance)) : Infinity

/**
 * Reparto por defecto: cada hucha recibe su %, sin pasarse de su objetivo; lo que sobra de
 * una hucha llena va a las demás en proporción. Si todas están llenas, queda sin repartir.
 */
export function ruleSplit(amount: number, huchas: HuchaState[]): Record<number, number> {
  const alloc: Record<number, number> = {}
  let rest = Math.abs(amount)
  let active = huchas.filter(h => h.pct > 0 && room(h) > 0)
  while (rest > 0.004 && active.length) {
    const tot = active.reduce((s, h) => s + h.pct, 0)
    let used = 0
    const next: HuchaState[] = []
    for (const h of active) {
      const free = room(h) - (alloc[h.id] ?? 0)
      const give = Math.min(rest * h.pct / tot, free)
      alloc[h.id] = (alloc[h.id] ?? 0) + give
      used += give
      if (free - give > 0.004) next.push(h)
    }
    rest -= used
    if (used < 0.004) break
    active = next
  }
  for (const k in alloc) alloc[k] = round2(alloc[k])
  // Céntimos del redondeo: a la parte mayor
  const target = round2(Math.abs(amount) - Math.max(0, rest))
  const diff = round2(target - Object.values(alloc).reduce((s, v) => s + v, 0))
  if (Math.abs(diff) >= 0.01) {
    const big = Object.keys(alloc).sort((a, b) => alloc[+b] - alloc[+a])[0]
    if (big) alloc[+big] = round2(alloc[+big] + diff)
  }
  for (const k in alloc) if (alloc[k] <= 0) delete alloc[k]
  return alloc
}

export interface SplitCheck { ok: boolean; tone: 'ok' | 'warn' | 'err'; msg: string; left: number }

/**
 * Comprueba un reparto. `total` en positivo; `out` = se saca dinero de las huchas.
 * `poolBalance` es lo que hay sin repartir (de ahí sale lo que no se asigna al sacar).
 */
export function checkSplit(total: number, out: boolean, alloc: Record<number, number>, huchas: HuchaState[], poolBalance: number, fmt: (n: number) => string): SplitCheck {
  const sum = round2(Object.values(alloc).reduce((s, v) => s + (v || 0), 0))
  const left = round2(total - sum)
  if (left < -0.004) return { ok: false, tone: 'err', msg: `${out ? 'Sacas' : 'Te pasas'} ${fmt(-left)} de más`, left }
  if (out) {
    for (const h of huchas) {
      if ((alloc[h.id] ?? 0) > h.balance + 0.004) return { ok: false, tone: 'err', msg: `En ${h.name} solo hay ${fmt(Math.max(0, h.balance))}`, left }
    }
    if (left > 0.004) {
      if (left > poolBalance + 0.004) return { ok: false, tone: 'err', msg: `Elige de qué hucha salen ${fmt(left)}`, left }
      return { ok: true, tone: 'warn', msg: `${fmt(left)} salen de «sin repartir»`, left }
    }
    return { ok: true, tone: 'ok', msg: 'Cuadra', left }
  }
  if (left > 0.004) return { ok: true, tone: 'warn', msg: `${fmt(left)} quedan sin repartir`, left }
  return { ok: true, tone: 'ok', msg: 'Repartido entero', left }
}
