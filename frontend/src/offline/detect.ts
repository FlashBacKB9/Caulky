import { createApiKey } from '../api/apiKeys'
import { CaulkyNative } from './native'
import { getServerUrl, isNative } from './platform'

/**
 * Gastos automáticos (solo APK). ExpenseListenerService.java manda al servidor los avisos de pago
 * de Google Wallet e ING (POST /api/detected) y el servidor crea movimientos en borrador, que se
 * revisan en Movimientos (también desde el PC). Aquí solo se configura el móvil.
 */

/** Nombre de la clave API que crea el móvil para mandar los avisos */
export const DETECT_KEY_NAME = 'Móvil · gastos automáticos'

/**
 * Activa o apaga la detección. Al activarla, el móvil necesita el servidor y una clave API propia
 * (los avisos llegan con la app cerrada, sin la sesión de la app): se crea si no la tiene.
 */
export async function setDetectEnabled(enabled: boolean) {
  if (!enabled) {
    await CaulkyNative.setDetectConfig({ enabled: false })
    return
  }
  const status = await CaulkyNative.detectStatus()
  const server = getServerUrl()
  if (!status.hasKey || status.server !== server) {
    const created = await createApiKey(DETECT_KEY_NAME)
    await CaulkyNative.setDetectConfig({ enabled: true, server, apiKey: created.key })
  } else {
    await CaulkyNative.setDetectConfig({ enabled: true })
  }
}

/**
 * Al abrir la app o volver a ella: manda lo que se quedó en cola sin conexión. Si está activado
 * pero al móvil le falta la clave (o se cambió de servidor), la prepara antes.
 */
export async function flushDetectedQueue() {
  if (!isNative) return
  try {
    const status = await CaulkyNative.detectStatus()
    if (status.enabled && (!status.hasKey || status.server !== getServerUrl())) await setDetectEnabled(true)
    await CaulkyNative.flushDetected()
  } catch {
    // sin sesión o sin conexión: se reintenta la próxima vez
  }
}

/** Ya se han visto los borradores: quita el aviso de la barra de notificaciones. */
export function ackDetected() {
  if (!isNative) return
  CaulkyNative.ackDetected().catch(() => {})
}

export interface UnknownNotice { app: string; channel: string; title: string; text: string; date: string }

export async function readUnknown(): Promise<UnknownNotice[]> {
  try {
    return JSON.parse((await CaulkyNative.getUnknown()).items) as UnknownNotice[]
  } catch {
    return []
  }
}
