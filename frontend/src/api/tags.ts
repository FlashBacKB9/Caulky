import api from './client'
import type { Movement } from './movements'

/** Etiqueta libre para agrupar movimientos («Seguro coche», «Cumple David 2026»). */
export interface Tag {
  id: number
  name: string
  color?: string | null
  /** Movimientos que la llevan (sin borradores). */
  count: number
  /** Lo que ya cuenta: gastos (negativo) e ingresos/devoluciones (positivo), y su suma. */
  spent: number
  received: number
  total: number
  /** Sin pagar o sin contar (p. ej. Bizum que aún no han llegado), con su signo. */
  pending: number
  pending_count: number
  first_date?: string | null
  last_date?: string | null
}

export const TAG_COLORS = [
  '#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6',
  '#ec4899', '#14b8a6', '#f97316', '#64748b', '#84cc16',
]

/** Color de una etiqueta (las que no tienen uno elegido toman uno fijo según su id). */
export const tagColor = (tag: Pick<Tag, 'id' | 'color'>) =>
  tag.color || TAG_COLORS[tag.id % TAG_COLORS.length]

export const getTags = () => api.get<Tag[]>('/tags').then(r => r.data)

export const createTag = (data: { name: string; color?: string | null }) =>
  api.post<Tag>('/tags', data).then(r => r.data)

export const updateTag = (id: number, data: { name?: string; color?: string | null }) =>
  api.put<Tag>(`/tags/${id}`, data).then(r => r.data)

export const deleteTag = (id: number) => api.delete(`/tags/${id}`)

/** Pone y quita etiquetas a varios movimientos de una vez. */
export const applyTags = (movement_ids: number[], add: number[], remove: number[] = []) =>
  api.post<Movement[]>('/tags/apply', { movement_ids, add, remove }).then(r => r.data)
