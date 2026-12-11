import api from './client'
import { apiUrl } from '../offline/platform'

export interface MovementFile {
  id: number
  original_name: string
  mime_type: string
  created_at: string
}

/** Parte de un movimiento con categoría múltiple. */
export interface MovementSplit {
  movement_type_id: number
  money: number
}

/** Parte de un ahorro que va a una hucha; lleva el signo del movimiento. */
export interface MovementHucha {
  account_id: number
  money: number
}

/** Parte de un movimiento que le toca a una de sus etiquetas (ver utils/tagShares). */
export interface TagShare {
  tag_id: number
  /** Porcentaje elegido a mano. */
  percent?: number | null
  /** Cantidad exacta en euros (en positivo) elegida a mano. */
  amount?: number | null
  /** Tipo de la categoría múltiple que le toca (elegido o puesto solo). */
  movement_type_id?: number | null
  /** Lo que cuenta en la etiqueta (0–1); solo en lo que devuelve el servidor. */
  fraction?: number
  /** La parte salió sola, sin elegirla. */
  auto?: boolean
}

export interface Movement {
  id: number
  name: string
  money: number
  date: string
  bank_date?: string
  movement_type_id?: number
  account_id?: number
  is_transfer?: boolean
  /** Liquidación de tarjeta: corte del ciclo que cobra. Su dinero es 0 (no es gasto). */
  credit_cycle_end?: string | null
  credit_cycle_start?: string | null
  from_account_id?: number
  paid: boolean
  no_count: boolean
  notes?: string
  is_shared?: boolean
  shared_between?: number
  my_share?: number
  dinero: number
  /** Solo en las partes de expandSplits: el dinero del movimiento entero. */
  dinero_total?: number
  label: string
  color: string
  files: MovementFile[]
  /** Categoría múltiple: si hay partes, movement_type_id es el tipo de la mayor. */
  splits?: MovementSplit[]
  /** Borrador: gasto detectado en una notificación del móvil, sin confirmar (no cuenta). */
  draft?: boolean
  /** Reparto entre huchas (tipos vinculados a una cuenta «sin repartir»). Lo que falta queda sin repartir. */
  huchas?: MovementHucha[]
  /** Etiquetas (ids de /tags). */
  tag_ids?: number[]
  /** Reparto entre etiquetas; al enviarlo dice también qué etiquetas lleva. */
  tag_shares?: TagShare[]
}

export const getMovements = (params?: { year?: number; month?: number; unassigned?: boolean }) =>
  api.get<Movement[]>('/movements', { params }).then(r => r.data)

/** Liquidación de tarjeta ↔ compras: `items` si es una liquidación, `settlement` si es una compra ya cobrada. */
export interface CreditLink { items: Movement[]; settlement: Movement | null }

export const getCreditLink = (id: number) =>
  api.get<CreditLink>(`/movements/${id}/credit-link`).then(r => r.data)

export const getMovement = (id: number) =>
  api.get<Movement>(`/movements/${id}`).then(r => r.data)

export const createMovement = (data: Omit<Movement, 'id' | 'dinero' | 'label' | 'color' | 'files'>) =>
  api.post<Movement>('/movements', data).then(r => r.data)

export const updateMovement = (id: number, data: Partial<Movement>) =>
  api.put<Movement>(`/movements/${id}`, data).then(r => r.data)

export const deleteMovement = (id: number) =>
  api.delete(`/movements/${id}`)

export const uploadMovementFile = async (movementId: number, file: File): Promise<void> => {
  const form = new FormData()
  form.append('files', file)
  await api.post(`/movements/${movementId}/files`, form)
}

export const deleteMovementFile = (fileId: number): Promise<void> =>
  api.delete(`/movements/files/${fileId}`).then(() => undefined)

export const movementFileDownloadUrl = (fileId: number) =>
  apiUrl(`/movements/files/${fileId}/download`)
