import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Sparkles, X } from 'lucide-react'
import api from '../api/client'

/**
 * Novedades tras actualizar: un paso a paso con capturas que sale una sola vez por usuario.
 * El servidor apunta que ya se ha visto al pedirlo (POST /preferences/once/…), así que no vuelve
 * a salir ni en este navegador ni en otro, ni en el móvil. Para unas novedades nuevas basta con
 * cambiar `TOUR_ID` y los pasos.
 */
const TOUR_ID = 'novedades-2026-12-etiquetas-gastos-automaticos-v3'

// Capturas en public/novedades con nombre fijo (sin hash): si se redespliega con la página
// abierta, una versión anterior de la app las sigue encontrando. nginx las sirve con no-cache.
const img = (name: string) => `${import.meta.env.BASE_URL}novedades/${name}.png`
const tagsParaQue = img('tags-0-para-que')
const tagsReparto = img('tags-1-reparto')
const tagsVista = img('tags-2-vista')
const autoBorradores = img('auto-1-borradores')
const autoConfirmar = img('auto-2-confirmar')
const autoAvisos = img('auto-3-avisos')

interface Step {
  section: string
  title: string
  image: string
  alt: string
  text: string[]
}

const STEPS: Step[] = [
  {
    section: 'Etiquetas',
    title: '¿Para qué sirven las etiquetas?',
    image: tagsParaQue,
    alt: 'Etiqueta de un regalo a medias con lo gastado, lo recaudado y lo que falta por llegar',
    text: [
      'Están pensadas para los gastos compartidos con más gente: un regalo a medias, una cena, un viaje… Tú pagas y los demás te van devolviendo su parte.',
      'Pon la misma etiqueta al gasto y a cada Bizum que te llega. La etiqueta suma lo que has gastado, lo que te han devuelto y lo que te cuesta a ti de verdad.',
      'Los Bizum que aún no han llegado (sin pagar o «no contar») salen en «Falta por llegar»: así ves de un vistazo quién te debe todavía.',
      'También sirven para seguir cualquier cosa con varios tipos de gasto, como «Seguro coche» o un viaje.',
    ],
  },
  {
    section: 'Etiquetas',
    title: 'Un movimiento, varias etiquetas, cada una con su parte',
    image: tagsReparto,
    alt: 'Menú de etiquetas de un movimiento con el reparto entre etiquetas',
    text: [
      'En la ventana del movimiento, pulsa el botón de la etiqueta (arriba a la derecha) para poner o quitar etiquetas.',
      'A veces un mismo Bizum paga dos cosas (tu parte del regalo y de la bolera, por ejemplo). Ponle las dos etiquetas: en «Reparto entre etiquetas» ves lo que cuenta en cada una.',
      'Si el movimiento tiene categoría múltiple, cada etiqueta toma uno de sus tipos: tócalo para cambiarlo.',
      'También puedes escribir a mano el % o la cantidad exacta en euros que va a cada etiqueta. «Repartir solo» lo deja como estaba.',
    ],
  },
  {
    section: 'Etiquetas',
    title: 'Cada etiqueta cuenta solo su parte',
    image: tagsVista,
    alt: 'Vista de Movimientos agrupada por etiquetas',
    text: [
      'En Movimientos, el botón de la etiqueta agrupa por etiquetas: lo gastado, lo recaudado, lo pendiente y el balance de cada una.',
      'Un movimiento repartido sale con su parte y, al lado, «de 26,00 €»: el importe entero.',
    ],
  },
  {
    section: 'Gastos automáticos',
    title: 'Los pagos del móvil se apuntan solos como borrador',
    image: autoBorradores,
    alt: 'Borradores detectados en el móvil en la tabla de movimientos',
    text: [
      'La app de Android lee los avisos de pago de Google Wallet y los de ING (recibos y Bizum) y los apunta al momento como borrador, aunque Caulky esté cerrado. Se activa en la app, en Ajustes → Gastos automáticos.',
      'Los borradores salen en violeta y no cuentan en nada hasta que los confirmas. El botón violeta de arriba enseña solo los borradores.',
    ],
  },
  {
    section: 'Gastos automáticos',
    title: 'Confírmalos con un toque',
    image: autoConfirmar,
    alt: 'Borrador abierto para elegir tipo y cuenta',
    text: [
      'Pulsa un borrador: pasa a contar y se abre para que elijas el tipo y la cuenta si faltan. También se puede hacer desde el PC.',
      'Si no era un gasto, la ✕ de su fila lo descarta.',
    ],
  },
  {
    section: 'Gastos automáticos',
    title: 'Enséñale los avisos que no sabe leer',
    image: autoAvisos,
    alt: 'Ventana de avisos sin reconocer con el importe y el nombre marcados',
    text: [
      'Los avisos con importe que no sabe leer salen en el botón ámbar de Movimientos.',
      'Toca las palabras del aviso que son el importe y el nombre, elige cuenta y tipo y deja marcado «Recordarlo»: los siguientes avisos iguales entrarán solos como borrador.',
    ],
  },
]

// Una sola petición por carga de la página: el componente puede montarse varias veces al
// arrancar y solo la primera respuesta del servidor dice «first»
let claim: Promise<boolean> | null = null
const claimOnce = () => claim ??= api.post<{ first: boolean }>(`/preferences/once/${TOUR_ID}`)
  .then(r => !!r.data?.first)
  .catch(() => { claim = null; return false })   // sin conexión: se intentará la próxima vez

export default function WhatsNew() {
  // ?novedades en la dirección lo abre siempre (para volver a verlo); si no, solo la primera vez
  const [forced] = useState(() => new URLSearchParams(window.location.search).has('novedades'))
  const [open, setOpen] = useState(forced)
  const [step, setStep] = useState(0)

  useEffect(() => {
    if (forced) return
    claimOnce().then(first => { if (first) setOpen(true) })
  }, [forced])

  useEffect(() => {
    if (!open) return
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
      else if (e.key === 'ArrowRight') setStep(s => Math.min(s + 1, STEPS.length - 1))
      else if (e.key === 'ArrowLeft') setStep(s => Math.max(s - 1, 0))
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [open])

  if (!open) return null
  const s = STEPS[step]
  const last = step === STEPS.length - 1
  const sectionSteps = STEPS.filter(x => x.section === s.section)
  const inSection = sectionSteps.indexOf(s) + 1

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-3 sm:p-6" onMouseDown={() => setOpen(false)}>
      <div className="w-full max-w-2xl max-h-full flex flex-col rounded-2xl bg-white dark:bg-gray-900 shadow-2xl overflow-hidden"
        onMouseDown={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Novedades de Caulky">
        {/* Cabecera */}
        <div className="flex items-center gap-2 px-5 pt-4 pb-3 border-b border-gray-100 dark:border-gray-800 shrink-0">
          <Sparkles className="w-4 h-4 text-violet-500 shrink-0" />
          <span className="font-semibold text-gray-800 dark:text-white">Novedades</span>
          <span className="text-xs text-gray-400 dark:text-gray-500 truncate">
            · {s.section} · paso {inSection} de {sectionSteps.length}
          </span>
          <button type="button" onClick={() => setOpen(false)} title="Cerrar"
            className="ml-auto p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-gray-800 shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Paso */}
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-3">
          <h3 className="text-lg font-semibold text-gray-800 dark:text-white leading-snug">{s.title}</h3>
          <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50 p-2 flex justify-center">
            <img src={s.image} alt={s.alt} className="max-w-full max-h-[36vh] object-contain rounded-lg" />
          </div>
          <ol className="space-y-1.5">
            {s.text.map((t, i) => (
              <li key={i} className="flex gap-2 text-sm text-gray-600 dark:text-gray-300 leading-relaxed">
                <span className="shrink-0 w-5 h-5 mt-0.5 rounded-full bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300 text-[11px] font-semibold flex items-center justify-center">{i + 1}</span>
                <span>{t}</span>
              </li>
            ))}
          </ol>
        </div>

        {/* Pie */}
        <div className="flex items-center gap-3 px-5 py-3 border-t border-gray-100 dark:border-gray-800 shrink-0">
          <div className="flex items-center gap-1.5">
            {STEPS.map((_, i) => (
              <button key={i} type="button" onClick={() => setStep(i)} title={`Paso ${i + 1}`}
                className={`h-1.5 rounded-full transition-all ${i === step ? 'w-5 bg-violet-500' : 'w-1.5 bg-gray-300 dark:bg-gray-600 hover:bg-gray-400'}`} />
            ))}
          </div>
          <div className="ml-auto flex items-center gap-2">
            {step > 0 && (
              <button type="button" onClick={() => setStep(step - 1)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-sm text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800">
                <ChevronLeft className="w-4 h-4" /> Anterior
              </button>
            )}
            <button type="button" onClick={() => last ? setOpen(false) : setStep(step + 1)}
              className="inline-flex items-center gap-1 px-4 py-1.5 rounded-lg text-sm font-semibold bg-gray-900 dark:bg-white text-white dark:text-gray-900 hover:opacity-90">
              {last ? 'Entendido' : <>Siguiente <ChevronRight className="w-4 h-4" /></>}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
