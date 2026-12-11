import type { Movement, MovementSplit, TagShare } from '../api/movements'

/** Lo elegido a mano para cada etiqueta (sin lo que salió solo): lo que se envía al guardar. */
export function manualShares(tagIds: number[], shares: TagShare[] | undefined): TagShare[] {
  const by = new Map((shares ?? []).map(s => [s.tag_id, s]))
  return tagIds.map(id => {
    const s = by.get(id)
    if (!s || s.auto) return { tag_id: id }
    return s.amount != null ? { tag_id: id, amount: s.amount }
      : s.percent != null ? { tag_id: id, percent: s.percent }
      : s.movement_type_id != null ? { tag_id: id, movement_type_id: s.movement_type_id }
      : { tag_id: id }
  })
}

/**
 * Parte que le toca a cada etiqueta, igual que el servidor (services/tags.py `tag_shares`):
 * cantidad exacta o porcentaje a mano; o el peso de un tipo de la categoría múltiple; y las demás se reparten
 * lo que queda (un tipo libre cada una si hay tantos como etiquetas, si no a partes iguales).
 */
export type ComputedShare = { tag_id: number; percent: number | null; amount: number | null; movement_type_id: number | null; fraction: number; auto: boolean }

export function computeTagShares(tagIds: number[], manual: TagShare[], splits: MovementSplit[] | undefined, total?: number): ComputedShare[] {
  const by = new Map(manual.map(s => [s.tag_id, s]))
  const parts = splits && splits.length > 1 ? splits : []
  const partsTotal = parts.reduce((s, p) => s + p.money, 0)
  const typeFrac = new Map<number, number>()
  if (partsTotal) for (const p of parts) typeFrac.set(p.movement_type_id, (typeFrac.get(p.movement_type_id) ?? 0) + p.money / partsTotal)
  const whole = Math.abs(total ?? partsTotal)

  const used = new Set<number>()
  const rows = tagIds.map((id): ComputedShare => {
    const m = by.get(id)
    if (m?.amount != null) return { tag_id: id, percent: null, amount: m.amount, movement_type_id: null, fraction: whole ? Math.abs(m.amount) / whole : 0, auto: false }
    if (m?.percent != null) return { tag_id: id, percent: m.percent, amount: null, movement_type_id: null, fraction: m.percent / 100, auto: false }
    if (m?.movement_type_id != null && typeFrac.has(m.movement_type_id)) {
      used.add(m.movement_type_id)
      return { tag_id: id, percent: null, amount: null, movement_type_id: m.movement_type_id, fraction: typeFrac.get(m.movement_type_id)!, auto: false }
    }
    return { tag_id: id, percent: null, amount: null, movement_type_id: null, fraction: NaN, auto: true }
  })
  const rest = rows.filter(r => Number.isNaN(r.fraction))
  if (rest.length) {
    const remaining = Math.max(0, 1 - rows.filter(r => !Number.isNaN(r.fraction)).reduce((s, r) => s + r.fraction, 0))
    const free = [...typeFrac.keys()].filter(t => !used.has(t))
    if (rest.length > 1 && free.length === rest.length) {
      rest.forEach((r, i) => { r.movement_type_id = free[i]; r.fraction = typeFrac.get(free[i])! })
    } else {
      rest.forEach(r => { r.fraction = remaining / rest.length })
    }
  }
  return rows
}

/** Parte (0–1) de un movimiento que cuenta en una etiqueta. */
export function tagFraction(mv: Movement, tagId: number): number {
  const s = mv.tag_shares?.find(t => t.tag_id === tagId)
  if (s?.fraction != null) return s.fraction
  // Sin datos del servidor (p. ej. creado sin conexión): se calcula aquí
  const ids = mv.tag_ids ?? []
  return computeTagShares(ids, manualShares(ids, mv.tag_shares), mv.splits, mv.money).find(r => r.tag_id === tagId)?.fraction ?? 1
}
