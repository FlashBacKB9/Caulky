import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, Copy, Loader2, X } from 'lucide-react'
import { Section } from '../pages/settings/shared'
import { readUnknown, setDetectEnabled, type UnknownNotice } from './detect'
import { CaulkyNative } from './native'

/** Ajustes → Gastos automáticos (solo APK). */

type Status = Awaited<ReturnType<typeof CaulkyNative.detectStatus>>

function Toggle({ on, onChange, label, hint, busy }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string; busy?: boolean }) {
  return (
    <label className="flex items-start gap-3 cursor-pointer select-none">
      <span className="flex-1">
        <span className="block text-sm text-gray-800 dark:text-gray-100">{label}</span>
        {hint && <span className="block text-xs text-gray-500 dark:text-gray-400 mt-0.5">{hint}</span>}
      </span>
      {busy ? <Loader2 className="w-5 h-5 mt-0.5 animate-spin text-gray-400" /> : (
        <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)}
          className={`relative mt-0.5 w-10 h-6 rounded-full shrink-0 transition-colors ${on ? 'bg-emerald-600' : 'bg-gray-300 dark:bg-gray-600'}`}>
          <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
        </button>
      )}
    </label>
  )
}

function StatusRow({ ok, label, children }: { ok: boolean; label: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-gray-50 dark:bg-gray-800/60 px-3 py-2.5 space-y-2">
      <div className={`flex items-center gap-2 text-sm font-medium ${ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
        {ok ? <Check className="w-4 h-4" /> : <X className="w-4 h-4" />} {label}
      </div>
      {!ok && children}
    </div>
  )
}

export default function DetectTab() {
  const [status, setStatus] = useState<Status | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unknown, setUnknown] = useState<UnknownNotice[]>([])
  const [copied, setCopied] = useState(false)

  const refresh = useCallback(() => {
    CaulkyNative.detectStatus().then(setStatus).catch(() => {})
    readUnknown().then(setUnknown)
  }, [])
  useEffect(() => {
    refresh()
    // Al volver de los ajustes de Android
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [refresh])

  const toggleEnabled = async (on: boolean) => {
    setBusy(true); setError(null)
    try {
      await setDetectEnabled(on)
    } catch {
      setError('No se pudo preparar la clave del móvil. Comprueba la conexión con el servidor y vuelve a intentarlo.')
    }
    setBusy(false)
    refresh()
  }
  const setNotify = async (on: boolean) => {
    await CaulkyNative.setDetectConfig({ notify: on })
    if (on) await CaulkyNative.requestNotificationPermission()
    refresh()
  }
  const copyUnknown = async () => {
    await navigator.clipboard.writeText(unknown.map(u => JSON.stringify(u)).join('\n')).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  if (!status) return null
  const btn = 'rounded-lg px-3 py-1.5 text-sm border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200'

  return (
    <>
      <Section title="Gastos automáticos">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Cuando <b>Google Wallet</b> avisa de un pago o <b>ING</b> de un recibo, Caulky lo apunta en{' '}
          <Link to="/movements?borradores=1" className="text-blue-600 dark:text-blue-400">Movimientos</Link> como borrador:
          no cuenta hasta que lo confirmas (también desde el PC). No se lee ninguna otra notificación.
        </p>
        <Toggle on={status.enabled} onChange={toggleEnabled} busy={busy} label="Detectar gastos en las notificaciones" />
        {error && <p className="text-xs text-red-600">{error}</p>}
        {status.enabled && (
          <>
            <StatusRow ok={status.access} label="Acceso a las notificaciones">
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Activa «Caulky · gastos automáticos». Si sale gris o dice «ajuste restringido»: abre los ajustes de la app,
                pulsa ⋮ arriba a la derecha → «Permitir ajustes restringidos», y vuelve a intentarlo.
              </p>
              <div className="flex flex-wrap gap-2">
                <button className={btn} onClick={() => CaulkyNative.openListenerSettings()}>Dar acceso</button>
                <button className={btn} onClick={() => CaulkyNative.openAppDetails()}>Ajustes de la app</button>
              </div>
            </StatusRow>
            {status.pending > 0 && (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                {status.pending === 1 ? '1 aviso espera' : `${status.pending} avisos esperan`} a que haya conexión con el servidor.
              </p>
            )}
            <Toggle on={status.notify} onChange={setNotify} label="Avisarme al apuntar un borrador"
              hint="Una notificación de Caulky que abre los borradores." />
            {status.notify && !status.notifications && (
              <StatusRow ok={false} label="Caulky no tiene permiso para avisar">
                <button className={btn} onClick={() => CaulkyNative.requestNotificationPermission()}>Permitir avisos</button>
              </StatusRow>
            )}
          </>
        )}
      </Section>

      <Section title="Tarjetas">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Google Wallet solo dice los 4 últimos dígitos de la tarjeta (••1234). Guárdalos en su cuenta, en{' '}
          <Link to="/settings?tab=cuentas" className="text-blue-600 dark:text-blue-400">Ajustes → Cuentas</Link>, y sus gastos irán
          siempre ahí. Si no, se deduce por el nombre de la tarjeta («ING Crédito»). Los recibos de ING se reconocen solos por el
          IBAN de tus cuentas reales.
        </p>
      </Section>

      {unknown.length > 0 && (
        <Section title="Avisos que no reconozco">
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Avisos con importe que aún no sé leer (Bizum, transferencias, compras con la tarjeta física…). Cópialos y mándamelos
            para añadirlos.
          </p>
          {unknown.slice(-10).reverse().map((u, i) => (
            <div key={i} className="text-xs rounded-lg bg-gray-50 dark:bg-gray-800/60 px-2.5 py-1.5">
              <span className="font-semibold text-gray-700 dark:text-gray-200">{u.title || '—'}</span>
              <span className="text-gray-500"> · {u.text}</span>
            </div>
          ))}
          <div className="flex gap-2">
            <button onClick={copyUnknown} className={`${btn} flex items-center gap-1.5`}>
              {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />} {copied ? 'Copiados' : `Copiar los ${unknown.length}`}
            </button>
            <button onClick={() => CaulkyNative.clearUnknown().then(refresh)} className={btn}>Borrarlos</button>
          </div>
        </Section>
      )}
    </>
  )
}
