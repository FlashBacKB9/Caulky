import { registerPlugin } from '@capacitor/core'

/** Plugin propio de la APK (CaulkyNativePlugin.java). */
interface CaulkyNativePlugin {
  /** Color de la franja de la barra de estado y de la de navegación. */
  setBarColor(options: { color: string }): Promise<void>
  /** Ids de los widgets de presupuestos que hay en el escritorio. */
  listWidgets(): Promise<{ budgets: number[] }>
  /** Guarda los datos (JSON) de los widgets del escritorio y los repinta. */
  updateWidgets(options: { data: string }): Promise<void>

  // ── Gastos automáticos (ExpenseListenerService.java) ──
  /** Acceso a las notificaciones, permiso para avisar, configuración y colas. */
  detectStatus(): Promise<{
    access: boolean; notifications: boolean; enabled: boolean; notify: boolean
    server: string; hasKey: boolean; pending: number; unknown: number
  }>
  /** Los que vengan se guardan; apiKey es la clave con la que el móvil manda los avisos. */
  setDetectConfig(options: { enabled?: boolean; notify?: boolean; server?: string; apiKey?: string }): Promise<void>
  openListenerSettings(): Promise<void>
  openAppDetails(): Promise<void>
  requestNotificationPermission(): Promise<void>
  /** Manda ya los avisos en cola; devuelve cuántos quedan. */
  flushDetected(): Promise<{ pending: number }>
  /** Ya se han visto los borradores: quita el aviso de la barra. */
  ackDetected(): Promise<void>
  /** Avisos con importe que el servidor no supo leer (JSON). */
  getUnknown(): Promise<{ items: string }>
  clearUnknown(): Promise<void>
}

export const CaulkyNative = registerPlugin<CaulkyNativePlugin>('CaulkyNative')
