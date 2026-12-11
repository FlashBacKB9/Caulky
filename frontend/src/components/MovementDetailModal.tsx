import { useMemo, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { updateMovement, deleteMovement, createMovement, getMovement, getCreditLink, type Movement, type MovementHucha, type MovementSplit, type TagShare } from '../api/movements'
import { HuchaSplitField } from './HuchaSplit'
import { poolForType } from '../utils/huchas'
import SplitCategoryModal, { SplitSummary } from './SplitCategoryModal'
import { MULTI_TYPE, mainSplitType } from '../utils/splits'
import { type MovementType } from '../api/movementTypes'
import FileUpload from './FileUpload'
import TagMenuButton from './TagMenuButton'
import { manualShares } from '../utils/tagShares'
import { TagPanel } from './TagsView'
import { X, Trash2, Copy, ArrowLeft, CreditCard, ChevronRight } from 'lucide-react'
import { useSharedMovements } from '../hooks/useSharedMovements'
import { t } from '../utils/i18n'
import { useCurrency } from '../hooks/useCurrency'
import { useDateFormat } from '../hooks/useDateFormat'

export interface DraftRow {
  id: number
  name: string
  money: string
  date: string
  bank_date: string
  movement_type_id: string
  account_id: string
  is_transfer: boolean
  from_account_id: string
  paid: boolean
  no_count: boolean
  notes: string
  is_shared: boolean
  shared_between: string
  my_share: string
}

export function toDraft(mv: Movement): DraftRow {
  return {
    id: mv.id,
    name: mv.name,
    money: String(mv.money),
    date: mv.date,
    bank_date: mv.bank_date ?? '',
    movement_type_id: String(mv.movement_type_id ?? ''),
    account_id: String(mv.account_id ?? ''),
    is_transfer: mv.is_transfer ?? false,
    from_account_id: String(mv.from_account_id ?? ''),
    paid: mv.paid,
    no_count: mv.no_count,
    notes: mv.notes ?? '',
    is_shared: mv.is_shared ?? false,
    shared_between: String(mv.shared_between ?? 2),
    my_share: mv.my_share != null ? String(mv.my_share) : '',
  }
}

export function draftPayload(d: DraftRow, original: Movement) {
  const shared_between = d.is_shared && !d.my_share ? (parseInt(d.shared_between) || 2) : null
  const my_share = d.is_shared && d.my_share ? (parseFloat(d.my_share) || null) : null
  return {
    name: d.name,
    money: parseFloat(d.money) || original.money,
    date: d.date,
    bank_date: d.bank_date || null,
    movement_type_id: d.movement_type_id ? parseInt(d.movement_type_id) : null,
    account_id: d.account_id ? parseInt(d.account_id) : null,
    is_transfer: d.is_transfer,
    from_account_id: d.is_transfer && d.from_account_id ? parseInt(d.from_account_id) : null,
    paid: d.paid,
    no_count: d.no_count,
    notes: d.notes || null,
    is_shared: d.is_shared,
    shared_between,
    my_share,
  }
}

export function duplicatePayload(mv: Movement) {
  return {
    name: mv.name, money: mv.money, date: mv.date,
    bank_date: mv.bank_date, movement_type_id: mv.movement_type_id,
    splits: mv.splits?.length ? mv.splits : undefined,
    huchas: mv.huchas?.length ? mv.huchas : undefined,
    account_id: mv.account_id, is_transfer: mv.is_transfer,
    from_account_id: mv.from_account_id, paid: mv.paid, no_count: mv.no_count, notes: mv.notes,
    tag_ids: mv.tag_ids?.length ? mv.tag_ids : undefined,
  }
}

function Toggle({ value, onChange, color = '#3b82f6' }: {
  value: boolean; onChange: (v: boolean) => void; color?: string
}) {
  return (
    <button type="button" onClick={() => onChange(!value)}
      className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors duration-200 focus:outline-none ${!value ? 'bg-gray-300 dark:bg-gray-600' : ''}`}
      style={value ? { backgroundColor: color } : {}}>
      <span className={`absolute top-0.5 h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${value ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
    </button>
  )
}

/**
 * Detalle de un movimiento. Desde una liquidación de tarjeta se puede abrir cada compra, y
 * desde una compra cobrada su liquidación: se apilan y la flecha vuelve al anterior.
 */
export default function MovementDetailModal({ movement, types, onClose }: {
  movement: Movement
  types: MovementType[]
  onClose: () => void
}) {
  const [stack, setStack] = useState<Movement[]>([movement])
  const current = stack[stack.length - 1]
  const back = stack.length > 1 ? () => setStack(s => s.slice(0, -1)) : undefined
  return (
    <MovementDetailBody
      key={current.id} movement={current} types={types} onClose={onClose}
      onBack={back} onOpen={mv => setStack(s => [...s, mv])}
    />
  )
}

function MovementDetailBody({ movement, types, onClose, onBack, onOpen }: {
  movement: Movement
  types: MovementType[]
  onClose: () => void
  onBack?: () => void
  onOpen: (mv: Movement) => void
}) {
  const qc = useQueryClient()
  const { fmt } = useCurrency()
  const { fmtDate } = useDateFormat()
  // Al guardar o borrar un movimiento abierto desde otro, se vuelve a ese en vez de cerrar todo
  const done = onBack ?? onClose
  const { data: creditLink } = useQuery({
    queryKey: ['credit-link', movement.id],
    queryFn: () => getCreditLink(movement.id),
    enabled: movement.credit_cycle_end != null || (movement.account_id != null && !movement.is_transfer),
  })
  const { sharedEnabled } = useSharedMovements()
  const [draft, setDraft] = useState<DraftRow>(() => {
    const d = toDraft(movement)
    if (d.is_transfer && !d.movement_type_id && d.account_id) {
      const linked = types.find(t => t.linked_account_id === parseInt(d.account_id))
      if (linked) d.movement_type_id = String(linked.id)
    }
    return d
  })
  // Los adjuntos se piden aparte: el `movement` que llega es la instantánea que el
  // listado tenía al abrir el modal, así que no refleja lo que subas o borres aquí.
  const { data: freshMovement } = useQuery({
    queryKey: ['movement', movement.id],
    queryFn: () => getMovement(movement.id),
  })
  const files = freshMovement?.files ?? movement.files

  const { data: accountsSummary } = useQuery({ queryKey: ['accounts-summary'], queryFn: () => import('../api/accounts').then(m => m.getAccountsSummary()) })
  const accounts = accountsSummary?.accounts ?? []
  const setField = <K extends keyof DraftRow>(k: K, v: DraftRow[K]) =>
    setDraft(d => ({ ...d, [k]: v }))

  const byCategory = useMemo(() => {
    const map: Record<string, MovementType[]> = {}
    for (const t of types) {
      if (!map[t.category]) map[t.category] = []
      map[t.category].push(t)
    }
    return map
  }, [types])

  // Categoría múltiple: solo se envía si se ha tocado (si no, el backend escala las partes al cambiar el importe)
  const [splits, setSplits] = useState<MovementSplit[]>(movement.splits ?? [])
  const [splitsDirty, setSplitsDirty] = useState(false)
  const [splitOpen, setSplitOpen] = useState(false)
  const isSplit = splits.length > 0 && !draft.is_transfer
  const saveSplits = (parts: MovementSplit[]) => {
    const sign = parseFloat(draft.money) < 0 ? -1 : 1
    const signed = parts.map(p => ({ ...p, money: p.money * sign }))
    const total = signed.reduce((acc, p) => acc + p.money, 0)
    setDraft(d => ({ ...d, money: total.toFixed(2), movement_type_id: String(mainSplitType(signed) ?? '') }))
    setSplits(signed.length > 1 ? signed : [])
    setSplitsDirty(true)
    setSplitOpen(false)
  }
  const splitInitial: MovementSplit[] = splits.length
    ? splits
    : draft.movement_type_id && parseFloat(draft.money)
      ? [{ movement_type_id: parseInt(draft.movement_type_id), money: Math.abs(parseFloat(draft.money)) }]
      : []

  // Etiquetas: se guardan al momento desde la cabecera, sin esperar a «Guardar»
  const [tagIds, setTagIds] = useState<number[]>(movement.tag_ids ?? [])
  // Reparto entre etiquetas (lo elegido a mano); también se guarda al momento
  const [tagShares, setTagShares] = useState<TagShare[]>(() => manualShares(movement.tag_ids ?? [], movement.tag_shares))
  const [tagPanel, setTagPanel] = useState<number | null>(null)
  const tagMut = useMutation({
    mutationFn: (data: { tag_ids?: number[]; tag_shares?: TagShare[] }) => updateMovement(movement.id, data),
    onSuccess: mv => {
      setTagIds(mv.tag_ids ?? [])
      setTagShares(manualShares(mv.tag_ids ?? [], mv.tag_shares))
      qc.invalidateQueries({ queryKey: ['movements'], refetchType: 'all' })
      qc.invalidateQueries({ queryKey: ['tags'] })
    },
    onError: (e: { response?: { data?: { detail?: string } } }) => {
      setTagIds(movement.tag_ids ?? [])
      setTagShares(manualShares(movement.tag_ids ?? [], movement.tag_shares))
      if (typeof e.response?.data?.detail === 'string') alert(e.response.data.detail)
    },
  })
  const changeTags = (ids: number[]) => { setTagIds(ids); tagMut.mutate({ tag_ids: ids }) }
  const changeTagShares = (sh: TagShare[]) => { setTagShares(sh); tagMut.mutate({ tag_shares: sh }) }

  const selType = isSplit ? undefined : types.find(t => String(t.id) === draft.movement_type_id)

  // Reparto entre huchas: el guardado se respeta; con un tipo nuevo que reparte, sigue la regla
  const [huchas, setHuchas] = useState<MovementHucha[]>(movement.huchas ?? [])
  const [huchasManual, setHuchasManual] = useState(true)
  const [huchasOk, setHuchasOk] = useState(true)
  const setMoney = (v: string) => {
    // Cambiar el importe ajusta el reparto en proporción (igual que hace el backend)
    const prev = parseFloat(draft.money), next = parseFloat(v)
    if (huchas.length && prev && next && (prev < 0) === (next < 0)) {
      setHuchas(hs => hs.map(h => ({ ...h, money: Math.round(h.money * next / prev * 100) / 100 })))
    }
    setField('money', v)
  }

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['movements'], refetchType: 'all' })
    qc.invalidateQueries({ queryKey: ['dashboard'], refetchType: 'all' })
    qc.invalidateQueries({ queryKey: ['annual'], refetchType: 'all' })
    qc.invalidateQueries({ queryKey: ['accounts-summary'], refetchType: 'all' })
    qc.invalidateQueries({ queryKey: ['credit-link'] })
    qc.invalidateQueries({ queryKey: ['credit-cycles'] })
    qc.invalidateQueries({ queryKey: ['tags'] })
  }

  const updateMut = useMutation({
    mutationFn: (data: object) => updateMovement(movement.id, data),
    onSuccess: () => { invalidate(); done() },
  })
  const deleteMut = useMutation({
    mutationFn: () => deleteMovement(movement.id),
    onSuccess: () => { invalidate(); done() },
  })
  const duplicateMut = useMutation({
    mutationFn: () => createMovement(duplicatePayload(movement)),
    onSuccess: () => { invalidate(); onClose() },
  })

  const handleDelete = () => {
    if (!confirm(t('detail.deleteConfirm'))) return
    deleteMut.mutate()
  }

  const IN = 'w-full bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg px-3 py-2 text-sm text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-gray-300 dark:focus:ring-gray-600'

  const linkedAcc = selType?.linked_account_id ? accounts.find(a => a.id === selType.linked_account_id) : null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm" onMouseDown={onClose}>
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-2xl w-full max-w-md max-h-full flex flex-col" onMouseDown={e => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-4 border-b border-gray-100 dark:border-gray-800">
          <div className="flex items-center gap-2 min-w-0 shrink-0">
            {onBack && (
              <button onClick={onBack} title={t('detail.back')}
                className="p-1.5 -ml-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors text-gray-400 hover:text-gray-600">
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <h2 className="text-base font-semibold text-gray-800 dark:text-white truncate">{t('detail.title')}</h2>
          </div>
          <div className="flex items-center justify-end gap-1 min-w-0">
            <TagMenuButton value={tagIds} onChange={changeTags} onOpenTag={tg => setTagPanel(tg.id)}
              shares={tagShares} onSharesChange={changeTagShares}
              splits={movement.splits} amount={movement.money} types={types} />
            <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors text-gray-400 hover:text-gray-600 shrink-0">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Fields */}
        <div className="px-5 py-4 space-y-3 overflow-y-auto flex-1 min-h-0">
          {/* Name */}
          <div>
            <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">{t('common.name')}</label>
            <input className={IN} value={draft.name} onChange={e => setField('name', e.target.value)} />
          </div>

          {/* Importe + Fecha */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">{t('form.amountLabel')}</label>
              <input type="number" step="0.01" className={IN + (isSplit ? ' cursor-pointer' : '')} value={draft.money}
                readOnly={isSplit} onClick={() => { if (isSplit) setSplitOpen(true) }}
                onChange={e => setMoney(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">{t('common.date')}</label>
              <input type="date" className={IN} value={draft.date} onChange={e => setField('date', e.target.value)} />
            </div>
          </div>

          {/* Tipo + Fecha banco */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">{t('common.type')}</label>
              {draft.is_transfer
                ? (() => {
                    const destId = draft.account_id ? parseInt(draft.account_id) : null
                    const linkedType = destId ? types.find(t => t.linked_account_id === destId) : null
                    return linkedType
                      ? (
                        <div className="flex items-center gap-2 py-1.5">
                          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: linkedType.color }} />
                          <span className="text-xs text-gray-700 dark:text-gray-200">{linkedType.name}</span>
                        </div>
                      )
                      : <p className="text-xs text-gray-400 dark:text-gray-500 italic py-1.5">Sin tipo — es una transferencia</p>
                  })()
                : <>
                    <div className="relative">
                      {selType && <span className="absolute left-3 top-1/2 -translate-y-1/2 w-2 h-2 rounded-full z-10 pointer-events-none" style={{ backgroundColor: selType.color }} />}
                      <select className={IN + (selType ? ' pl-8' : '')} value={isSplit ? MULTI_TYPE : draft.movement_type_id}
                        onChange={e => {
                          if (e.target.value === MULTI_TYPE) { setSplitOpen(true); return }
                          setField('movement_type_id', e.target.value)
                          if (splits.length) { setSplits([]); setSplitsDirty(true) }
                          setHuchas([]); setHuchasManual(false)
                        }}>
                        <option value="">{t('detail.noType')}</option>
                        <option value={MULTI_TYPE}>{isSplit ? `${t('split.option')} · ${t('split.parts').replace('{n}', String(splits.length))}` : t('split.option')}</option>
                        {Object.entries(byCategory).map(([cat, items]) => (
                          <optgroup key={cat} label={cat}>
                            {items.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                          </optgroup>
                        ))}
                      </select>
                    </div>
                    {isSplit && (
                      <div className="mt-1.5"><SplitSummary splits={splits} types={types} onEdit={() => setSplitOpen(true)} /></div>
                    )}
                    {linkedAcc && !linkedAcc.hucha_pool && (
                      <div className="mt-1.5 px-3 py-1.5 bg-blue-50 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900 rounded-lg text-xs text-blue-600 dark:text-blue-400">
                        {parseFloat(draft.money) < 0
                          ? <><span className="font-semibold">{linkedAcc.name}</span> → {t('detail.linkedAccount')}</>
                          : <>{t('detail.linkedAccount')} → <span className="font-semibold">{linkedAcc.name}</span></>}
                      </div>
                    )}
                  </>
              }
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">{t('movement.bankDate')}</label>
              <input type="date" className={IN} value={draft.bank_date} onChange={e => setField('bank_date', e.target.value)} />
            </div>
          </div>

          {!draft.is_transfer && !isSplit && (
            <HuchaSplitField typeId={draft.movement_type_id} money={draft.money} value={huchas} manual={huchasManual}
              onChange={(parts, manual) => { setHuchas(parts); setHuchasManual(manual) }} onValidity={setHuchasOk}
              original={movement.huchas} originalMoney={movement.money} />
          )}

          {/* Account / transfer accounts */}
          {(() => {
            const allAccounts = accounts.filter(a => a.category === 'corriente' || a.category === 'ahorro' || a.category === 'credito')
            if (allAccounts.length === 0) return null
            if (draft.is_transfer) {
              return (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Cuenta origen</label>
                    <select value={draft.from_account_id} onChange={e => setField('from_account_id', e.target.value)} className={IN}>
                      <option value="">— Selecciona —</option>
                      {allAccounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Cuenta destino</label>
                    <select value={draft.account_id} onChange={e => {
                      const newAccId = e.target.value
                      const linked = newAccId ? types.find(t => t.linked_account_id === parseInt(newAccId)) : null
                      setDraft(d => ({ ...d, account_id: newAccId, movement_type_id: linked ? String(linked.id) : '' }))
                    }} className={IN}>
                      <option value="">— Selecciona —</option>
                      {allAccounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </div>
                </div>
              )
            }
            if (allAccounts.length <= 1) return null
            const mainAcc = allAccounts.find(a => a.is_main)
            return (
              <div>
                <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">{t('settings.affectedAccount')}</label>
                <select className={IN} value={draft.account_id} onChange={e => setField('account_id', e.target.value)}>
                  <option value="">{mainAcc ? `${mainAcc.name} ${t('settings.defaultSuffix')}` : t('settings.mainAccount')}</option>
                  {allAccounts.filter(a => !a.is_main).map(a => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
              </div>
            )
          })()}

          {/* Transferencia / Pagado / No contar / Compartido */}
          <div className={`grid gap-3 ${sharedEnabled ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
            <div>
              <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">Transferencia</label>
              <Toggle
                value={draft.is_transfer}
                onChange={v => setDraft(d => ({ ...d, is_transfer: v, movement_type_id: v ? '' : d.movement_type_id, from_account_id: v ? d.from_account_id : '' }))}
                color="#8b5cf6"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">{t('form.paid')}</label>
              <Toggle value={draft.paid} onChange={v => setField('paid', v)} color="#22c55e" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">{t('form.noCount')}</label>
              <Toggle value={draft.no_count} onChange={v => setField('no_count', v)} color="#f59e0b" />
            </div>
            {sharedEnabled && (
              <div>
                <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">{t('form.shared')}</label>
                <Toggle
                  value={draft.is_shared}
                  onChange={v => setDraft(d => ({ ...d, is_shared: v, ...(v ? {} : { shared_between: '2', my_share: '' }) }))}
                  color="#3b82f6"
                />
              </div>
            )}
          </div>

          {/* Shared detail */}
          {sharedEnabled && draft.is_shared && (
            <div className="p-3 rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900 space-y-2">
              <p className="text-xs text-blue-600 dark:text-blue-400">{t('detail.sharedInfo')}</p>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">{t('detail.numPeople')}</label>
                  <input type="number" min={2} max={99} className={IN + ' text-sm'}
                    value={draft.shared_between}
                    onChange={e => setDraft(d => ({ ...d, shared_between: e.target.value, my_share: '' }))}
                    placeholder="2" />
                </div>
                <div>
                  <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">{t('detail.myShare')}</label>
                  <input type="number" step="0.01" min={0} className={IN + ' text-sm'}
                    value={draft.my_share}
                    onChange={e => setDraft(d => ({ ...d, my_share: e.target.value, shared_between: e.target.value ? '' : d.shared_between }))}
                    placeholder="ej. 10.00" />
                </div>
              </div>
              {(() => {
                const total = Math.abs(parseFloat(draft.money) || 0)
                if (draft.my_share) {
                  const share = parseFloat(draft.my_share) || 0
                  return <p className="text-xs text-blue-500 dark:text-blue-400">Tu parte: <strong>{share.toFixed(2)}€</strong> de {total.toFixed(2)}€</p>
                }
                const n = parseInt(draft.shared_between) || 2
                const share = total / n
                return <p className="text-xs text-blue-500 dark:text-blue-400">Tu parte: <strong>{share.toFixed(2)}€</strong> ({n} personas)</p>
              })()}
            </div>
          )}

          {/* Notas */}
          <div>
            <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">{t('common.notes')}</label>
            <textarea rows={2} className={IN + ' resize-none'} value={draft.notes} onChange={e => setField('notes', e.target.value)} placeholder={t('detail.noNotes')} />
          </div>

          {/* Liquidación de tarjeta: las compras que cobra */}
          {creditLink && creditLink.items.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">
                {t('detail.creditItems')} ({creditLink.items.length})
              </label>
              <div className="rounded-lg border border-gray-200 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-800 max-h-48 overflow-y-auto">
                {creditLink.items.map(item => (
                  <button key={item.id} type="button" onClick={() => onOpen(item)}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors">
                    <span className="text-xs text-gray-400 dark:text-gray-500 tabular-nums shrink-0">{fmtDate(item.date)}</span>
                    <span className="flex-1 min-w-0 truncate text-sm text-gray-700 dark:text-gray-200">{item.name}</span>
                    <span className={`text-sm font-mono tabular-nums shrink-0 ${item.dinero >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-500 dark:text-red-400'}`}>
                      {fmt(item.dinero)}
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-gray-300 dark:text-gray-600 shrink-0" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Compra con tarjeta ya cobrada: acceso a su liquidación */}
          {creditLink?.settlement && (
            <button type="button" onClick={() => onOpen(creditLink.settlement!)}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-lg bg-violet-50 dark:bg-violet-950/30 border border-violet-100 dark:border-violet-900 text-left hover:bg-violet-100 dark:hover:bg-violet-950/50 transition-colors">
              <CreditCard className="w-4 h-4 text-violet-500 shrink-0" />
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-medium text-violet-700 dark:text-violet-300">{t('detail.goToCharge')}</span>
                <span className="block text-xs text-violet-500/80 dark:text-violet-400/70 truncate">
                  {t('detail.paidWith')} {fmtDate(creditLink.settlement.date)} · {fmt(Math.abs(creditLink.settlement.money))}
                </span>
              </span>
              <ChevronRight className="w-4 h-4 text-violet-400 shrink-0" />
            </button>
          )}

          {/* Adjuntos */}
          <div>
            <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">{t('form.attachments')}</label>
            <FileUpload movementId={movement.id} existingFiles={files} />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 pt-3 pb-5 shrink-0">
          <button onClick={handleDelete} disabled={deleteMut.isPending}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-lg transition-colors disabled:opacity-50">
            <Trash2 className="w-3.5 h-3.5" />
            {t('common.delete')}
          </button>
          <div className="flex items-center gap-2">
            <button onClick={() => duplicateMut.mutate()} disabled={duplicateMut.isPending}
              className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg transition-colors disabled:opacity-50">
              <Copy className="w-3.5 h-3.5" />
              {t('detail.duplicate')}
            </button>
            <button onClick={onClose} className="px-3 py-1.5 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors">
              {t('common.cancel')}
            </button>
            <button onClick={() => updateMut.mutate({
                ...draftPayload(draft, movement),
                ...(splitsDirty ? { splits: draft.is_transfer ? [] : splits } : {}),
                ...(!draft.is_transfer && !isSplit && poolForType(draft.movement_type_id, types, accounts) ? { huchas } : {}),
              })} disabled={updateMut.isPending || (!draft.is_transfer && !isSplit && !huchasOk)}
              className="px-4 py-1.5 bg-gray-900 dark:bg-white text-white dark:text-gray-900 text-sm font-medium rounded-lg hover:bg-gray-700 dark:hover:bg-gray-100 transition-colors disabled:opacity-50">
              {updateMut.isPending ? t('form.saving') : t('common.save')}
            </button>
          </div>
        </div>
      </div>
      {tagPanel !== null && (
        <TagPanel tagId={tagPanel} onClose={() => setTagPanel(null)}
          onOpen={mv => { setTagPanel(null); if (mv.id !== movement.id) onOpen(mv) }} />
      )}
      {splitOpen && (
        <SplitCategoryModal types={types} initial={splitInitial} total={Math.abs(parseFloat(draft.money)) || 0}
          onCancel={() => setSplitOpen(false)} onSave={saveSplits} />
      )}
    </div>
  )
}
