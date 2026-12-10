import api from './client'

/** Aviso de pago del móvil que el servidor no supo leer. */
export interface DetectedNotice {
  id: number
  app: string
  app_label: string
  title: string
  text: string
  day: string
  /** El primer importe que se ve en el aviso */
  amount: number | null
  /** «título\ntexto»: sobre esto se marcan los trozos para aprender una regla */
  full: string
}

export type PieceKind = 'text' | 'amount' | 'name' | 'any'
export interface Piece { text: string; kind: PieceKind }

export interface AssignBody {
  name: string
  amount: number
  date: string
  account_id: number | null
  movement_type_id: number | null
  learn: boolean
  pieces: Piece[]
}

/** Regla aprendida de un aviso marcado a mano. */
export interface DetectionRule {
  id: number
  app: string
  app_label: string
  sample: string
  /** Nombre fijo (si no se marcó el nombre en el aviso) */
  name: string | null
  account_id: number | null
  movement_type_id: number | null
}

export const getNotices = () => api.get<DetectedNotice[]>('/detected/notices').then(r => r.data)
export const assignNotice = (id: number, body: AssignBody) =>
  api.post<{ movement_id: number; rule_id: number | null; also: number }>(`/detected/notices/${id}/assign`, body).then(r => r.data)
export const dismissNotice = (id: number) => api.post(`/detected/notices/${id}/dismiss`)
export const getRules = () => api.get<DetectionRule[]>('/detected/rules').then(r => r.data)
export const deleteRule = (id: number) => api.delete(`/detected/rules/${id}`)
