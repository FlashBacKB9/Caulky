import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Loader2, Smartphone, Trash2, X } from 'lucide-react'
import { getAccountsSummary } from '../api/accounts'
import { getMovementTypes } from '../api/movementTypes'
import {
  assignNotice, deleteRule, dismissNotice, getNotices, getRules,
  type DetectedNotice, type Piece, type PieceKind,
} from '../api/detected'

/**
 * Avisos del móvil que Caulky no supo leer. Se marca en el propio aviso cuál es el importe y
 * cuál el nombre (y lo que cambia de una vez a otra), se elige cuenta y tipo, y queda
 * aprendido: los siguientes avisos iguales entran solos como borrador.
 */

const AMOUNT_RE = /^(?:\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2})$/
const SPLIT_RE = /(\s+|\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2})/

type Token = { text: string; kind: PieceKind; space: boolean }

function tokenize(full: string): Token[] {
  const toks = full.split(SPLIT_RE).filter(Boolean).map(t => ({ text: t, kind: 'text' as PieceKind, space: /^\s+$/.test(t) }))
  // El primer importe ya va marcado
  const first = toks.find(t => AMOUNT_RE.test(t.text))
  if (first) first.kind = 'amount'
  return toks
}

/** Los espacios entre dos palabras con la misma marca van con ellas */
function effectiveKinds(toks: Token[]): PieceKind[] {
  return toks.map((t, i) => {
    if (!t.space) return t.kind
    const prev = toks.slice(0, i).reverse().find(x => !x.space)
    const next = toks.slice(i + 1).find(x => !x.space)
    return prev && next && prev.kind === next.kind && prev.kind !== 'text' && toks[i - 1] === prev && toks[i + 1] === next
      ? prev.kind : 'text'
  })
}

function toPieces(toks: Token[]): Piece[] {
  const kinds = effectiveKinds(toks)
  const out: Piece[] = []
  toks.forEach((t, i) => {
    const k = kinds[i]
    const last = out[out.length - 1]
    if (last && last.kind === k && k !== 'amount') last.text += t.text
    else out.push({ text: t.text, kind: k })
  })
  return out
}

const parseAmount = (s: string) => {
  if (!s.includes(',') && /^\d+\.\d{2}$/.test(s)) return Number(s)
  return Number(s.replace(/\./g, '').replace(',', '.'))
}

const MODES: { kind: PieceKind; label: string; hint: string; cls: string }[] = [
  { kind: 'amount', label: 'Importe', hint: 'La cantidad', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200 ring-emerald-400' },
  { kind: 'name', label: 'Nombre', hint: 'El comercio o concepto', cls: 'bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-200 ring-blue-400' },
  { kind: 'any', label: 'Cambia', hint: 'Cambia cada vez y no importa (saldo, otra persona…)', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200 ring-amber-400' },
  { kind: 'text', label: 'Quitar', hint: 'Texto fijo del aviso', cls: '' },
]
const kindCls = (k: PieceKind) => MODES.find(m => m.kind === k)?.cls ?? ''

/** «BAR CENTRO» → «Bar Centro» (como hace el servidor con lo que lee) */
const niceName = (s: string) => s !== s.toUpperCase() ? s : s.toLowerCase().replace(/(^|[\s\-/(.])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())

const fmtDay = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })
const fmtMoney = (n: number) => n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR' })

const input = 'w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-2.5 py-1.5 text-sm text-gray-800 dark:text-gray-100'

function NoticeEditor({ notice, onDone, onBack }: { notice: DetectedNotice; onDone: (movementId: number, also: number) => void; onBack: () => void }) {
  const qc = useQueryClient()
  const { data: summary } = useQuery({ queryKey: ['accounts-summary'], queryFn: getAccountsSummary })
  const { data: types = [] } = useQuery({ queryKey: ['movement-types'], queryFn: getMovementTypes })
  const accounts = summary?.accounts ?? []

  const [tokens, setTokens] = useState<Token[]>(() => tokenize(notice.full))
  const [mode, setMode] = useState<PieceKind>('name')
  const [name, setName] = useState('')
  const [nameTouched, setNameTouched] = useState(false)
  const [amount, setAmount] = useState(notice.amount != null ? String(notice.amount).replace('.', ',') : '')
  const [amountTouched, setAmountTouched] = useState(false)
  const [day, setDay] = useState(notice.day)
  const [accountId, setAccountId] = useState<number | ''>('')
  const [typeId, setTypeId] = useState<number | ''>('')
  const [learn, setLearn] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Vacío = la cuenta principal (como en el resto de Caulky)
  const mainAcc = accounts.find(a => a.is_main)
  const account = accountId

  // Lo marcado rellena el nombre y el importe (mientras no se escriban a mano)
  const kinds = useMemo(() => effectiveKinds(tokens), [tokens])
  const markedName = tokens.filter((_, i) => kinds[i] === 'name').map(t => t.text).join('').trim()
  const markedAmount = tokens.find(t => t.kind === 'amount')?.text
  const nameValue = nameTouched ? name : niceName(markedName || notice.title.trim())
  const amountValue = amountTouched || !markedAmount ? amount : markedAmount

  const click = (i: number) => {
    if (tokens[i].space) return
    setTokens(ts => ts.map((t, j) => {
      if (j === i) return { ...t, kind: t.kind === mode ? 'text' : mode }
      // Un solo importe
      if (mode === 'amount' && t.kind === 'amount') return { ...t, kind: 'text' }
      return t
    }))
  }

  const pieces = useMemo(() => toPieces(tokens), [tokens])
  const nameRuns = pieces.filter(p => p.kind === 'name').length
  const amountRuns = pieces.filter(p => p.kind === 'amount').length
  const learnProblem = !learn ? null
    : amountRuns !== 1 ? 'Para recordarlo, marca el importe en el aviso.'
    : nameRuns > 1 ? 'El nombre tiene que ser un trozo seguido.'
    : null

  const mut = useMutation({
    mutationFn: () => assignNotice(notice.id, {
      name: nameValue.trim(), amount: parseAmount(amountValue.trim()), date: day,
      account_id: account === '' ? null : account, movement_type_id: typeId === '' ? null : typeId,
      learn, pieces: learn ? pieces : [],
    }),
    onSuccess: r => {
      for (const key of ['detected-notices', 'detected-rules', 'movements', 'dashboard']) qc.invalidateQueries({ queryKey: [key] })
      onDone(r.movement_id, r.also)
    },
    onError: (e: unknown) => {
      const detail = (e as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
      setError(typeof detail === 'string' ? detail : 'No se pudo guardar')
    },
  })

  const amountNum = parseAmount(amountValue.trim())
  const canSave = nameValue.trim() && amountNum > 0 && day && !learnProblem && !mut.isPending

  // Tipos agrupados por categoría
  const byCategory = useMemo(() => {
    const m = new Map<string, typeof types>()
    for (const t of [...types].sort((a, b) => a.name.localeCompare(b.name))) {
      const k = t.category || 'Otros'
      m.set(k, [...(m.get(k) ?? []), t])
    }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [types])

  const firstBreak = tokens.findIndex(t => t.text.includes('\n'))

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="flex items-center gap-1 text-xs text-gray-500 hover:text-gray-800 dark:hover:text-gray-200">
        <ArrowLeft className="w-3.5 h-3.5" /> Todos los avisos
      </button>

      <div>
        <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
          Elige qué marcar y toca las palabras del aviso:
        </p>
        <div className="flex flex-wrap gap-1.5 mb-2">
          {MODES.map(m => (
            <button key={m.kind} onClick={() => setMode(m.kind)} title={m.hint}
              className={`rounded-full px-2.5 py-1 text-xs font-semibold border transition-colors ${
                mode === m.kind
                  ? 'border-gray-800 dark:border-gray-100 ' + (m.cls || 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200')
                  : 'border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400'
              }`}>
              {m.label}
            </button>
          ))}
        </div>
        <div className="rounded-xl bg-gray-50 dark:bg-gray-800/60 px-3 py-2.5 text-sm leading-7 select-none">
          <div className="text-[11px] uppercase tracking-wide text-gray-400 mb-0.5 flex items-center gap-1">
            <Smartphone className="w-3 h-3" /> {notice.app_label} · {fmtDay(notice.day)}
          </div>
          {tokens.map((t, i) => {
            if (t.space) {
              const k = kinds[i]
              return t.text.includes('\n') ? <br key={i} /> : <span key={i} className={k !== 'text' ? kindCls(k) : ''}>{' '}</span>
            }
            const bold = firstBreak === -1 || i < firstBreak
            return (
              <span key={i} onClick={() => click(i)}
                className={`cursor-pointer rounded px-0.5 transition-colors ${bold ? 'font-semibold text-gray-800 dark:text-gray-100' : 'text-gray-700 dark:text-gray-300'} ${
                  t.kind !== 'text' ? kindCls(t.kind) + ' ring-1' : 'hover:bg-gray-200 dark:hover:bg-gray-700'
                }`}>
                {t.text}
              </span>
            )
          })}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="col-span-2 text-xs text-gray-500 dark:text-gray-400 space-y-1">
          <span>Nombre</span>
          <input className={input} value={nameValue} onChange={e => { setName(e.target.value); setNameTouched(true) }} />
        </label>
        <label className="text-xs text-gray-500 dark:text-gray-400 space-y-1">
          <span>Importe (€)</span>
          <input className={input} inputMode="decimal" value={amountValue}
            onChange={e => { setAmount(e.target.value); setAmountTouched(true) }} />
        </label>
        <label className="text-xs text-gray-500 dark:text-gray-400 space-y-1">
          <span>Fecha</span>
          <input type="date" className={input} value={day} onChange={e => setDay(e.target.value)} />
        </label>
        <label className="text-xs text-gray-500 dark:text-gray-400 space-y-1">
          <span>Cuenta</span>
          <select className={input} value={account} onChange={e => setAccountId(e.target.value ? Number(e.target.value) : '')}>
            <option value="">{mainAcc ? `${mainAcc.name} (principal)` : 'Cuenta principal'}</option>
            {accounts.filter(a => !a.is_main).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label className="text-xs text-gray-500 dark:text-gray-400 space-y-1">
          <span>Tipo</span>
          <select className={input} value={typeId} onChange={e => setTypeId(e.target.value ? Number(e.target.value) : '')}>
            <option value="">— El de la última vez —</option>
            {byCategory.map(([cat, ts]) => (
              <optgroup key={cat} label={cat}>
                {ts.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
      </div>

      <label className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-200 cursor-pointer">
        <input type="checkbox" checked={learn} onChange={e => setLearn(e.target.checked)} className="mt-0.5" />
        <span>
          Recordarlo para los próximos avisos como este
          <span className="block text-xs text-gray-500 dark:text-gray-400">
            Entrarán solos como borrador en esta cuenta, {markedName ? 'con el nombre que traigan' : `como «${nameValue.trim()}»`} y este tipo (o el de la última vez con ese nombre).
          </span>
        </span>
      </label>

      {(learnProblem || error) && <p className="text-xs text-red-600 dark:text-red-400">{learnProblem || error}</p>}

      <div className="flex justify-end gap-2">
        <button onClick={() => mut.mutate()} disabled={!canSave}
          className="flex items-center gap-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 disabled:opacity-40 px-3 py-1.5 text-sm font-semibold text-white">
          {mut.isPending && <Loader2 className="w-4 h-4 animate-spin" />} Crear movimiento
        </button>
      </div>
    </div>
  )
}

function RulesList() {
  const qc = useQueryClient()
  const { data: rules = [] } = useQuery({ queryKey: ['detected-rules'], queryFn: getRules })
  const { data: summary } = useQuery({ queryKey: ['accounts-summary'], queryFn: getAccountsSummary })
  const { data: types = [] } = useQuery({ queryKey: ['movement-types'], queryFn: getMovementTypes })
  const del = useMutation({
    mutationFn: deleteRule,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['detected-rules'] }),
  })
  if (rules.length === 0) {
    return <p className="text-sm text-gray-500 dark:text-gray-400">Aún no hay ninguna. Se crean al asignar un aviso con «Recordarlo».</p>
  }
  return (
    <div className="space-y-2">
      {rules.map(r => {
        const [title, ...rest] = r.sample.split('\n')
        const acc = r.account_id == null
          ? (summary?.accounts.find(a => a.is_main)?.name ?? 'cuenta principal')
          : summary?.accounts.find(a => a.id === r.account_id)?.name
        const type = types.find(t => t.id === r.movement_type_id)?.name
        return (
          <div key={r.id} className="flex items-start gap-2 rounded-xl bg-gray-50 dark:bg-gray-800/60 px-3 py-2">
            <div className="flex-1 min-w-0 text-xs">
              <div className="text-gray-400">{r.app_label}</div>
              <div className="text-gray-700 dark:text-gray-200"><b>{title}</b> {rest.join(' ')}</div>
              <div className="mt-1 text-gray-500 dark:text-gray-400">
                → {r.name ? `«${r.name}»` : 'el nombre del aviso'} · {acc ?? 'cuenta borrada'}{type ? ` · ${type}` : ''}
              </div>
            </div>
            <button onClick={() => del.mutate(r.id)} title="Olvidar esta regla"
              className="p-1 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40">
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        )
      })}
    </div>
  )
}

export default function NoticesModal({ onClose, onCreated }: { onClose: () => void; onCreated: (movementId: number) => void }) {
  const qc = useQueryClient()
  const { data: notices = [], isLoading } = useQuery({ queryKey: ['detected-notices'], queryFn: getNotices })
  const [tab, setTab] = useState<'notices' | 'rules'>('notices')
  const [openId, setOpenId] = useState<number | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const open = notices.find(n => n.id === openId) ?? null

  const dismiss = useMutation({
    mutationFn: dismissNotice,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['detected-notices'] }),
  })

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-white dark:bg-gray-900 rounded-t-2xl sm:rounded-2xl shadow-xl w-full sm:max-w-lg max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-100 dark:border-gray-800">
          <h2 className="font-semibold text-gray-800 dark:text-white">Avisos sin reconocer</h2>
          <button onClick={onClose} className="p-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800">
            <X className="w-4 h-4" />
          </button>
        </div>
        {!open && (
          <div className="flex gap-1 px-5 pt-3">
            {([['notices', `Avisos${notices.length ? ` (${notices.length})` : ''}`], ['rules', 'Reglas aprendidas']] as const).map(([id, label]) => (
              <button key={id} onClick={() => setTab(id)}
                className={`rounded-lg px-3 py-1 text-sm ${tab === id ? 'bg-gray-800 text-white dark:bg-gray-100 dark:text-gray-900' : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800'}`}>
                {label}
              </button>
            ))}
          </div>
        )}
        <div className="px-5 py-4 overflow-y-auto">
          {open ? (
            <NoticeEditor key={open.id} notice={open} onBack={() => setOpenId(null)}
              onDone={(movementId, also) => {
                setOpenId(null)
                setMessage(also ? `Creado. La regla nueva también ha leído ${also === 1 ? 'otro aviso' : `otros ${also} avisos`}.` : null)
                onCreated(movementId)
              }} />
          ) : tab === 'rules' ? <RulesList /> : (
            <div className="space-y-2">
              {message && <p className="text-xs text-emerald-700 dark:text-emerald-400">{message}</p>}
              {isLoading && <Loader2 className="w-5 h-5 animate-spin text-gray-400" />}
              {!isLoading && notices.length === 0 && (
                <p className="text-sm text-gray-500 dark:text-gray-400">No hay ninguno: todos los avisos de pago se han sabido leer.</p>
              )}
              {notices.length > 0 && (
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Avisos con importe que no sé leer. Tócalos para decirme qué son; puedo recordarlo para los siguientes.
                </p>
              )}
              {notices.map(n => (
                <div key={n.id} className="flex items-start gap-2 rounded-xl bg-gray-50 dark:bg-gray-800/60 hover:bg-violet-50 dark:hover:bg-violet-950/30 px-3 py-2 cursor-pointer"
                  onClick={() => setOpenId(n.id)}>
                  <div className="flex-1 min-w-0 text-xs">
                    <div className="text-gray-400">{n.app_label} · {fmtDay(n.day)}</div>
                    <div className="text-gray-700 dark:text-gray-200"><b>{n.title}</b> {n.text}</div>
                  </div>
                  {n.amount != null && <span className="text-sm font-semibold tabular-nums text-gray-700 dark:text-gray-200">{fmtMoney(n.amount)}</span>}
                  <button onClick={e => { e.stopPropagation(); dismiss.mutate(n.id) }} title="No es un gasto: descartarlo"
                    className="p-1 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
