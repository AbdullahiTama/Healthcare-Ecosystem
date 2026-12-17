import { BUSINESS_TZ } from '../../lib/businessDay'
import { useEffect, useState } from 'react'
import { Pencil, Printer, RotateCcw, Trash2, Wallet, Plus, Minus, History } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Modal, GhostBtn, TealBtn, Inp, Pill, Loading } from '../../components/ui'
import { fmt } from '../../lib/utils'
import { paymentRepository, saleRepository } from './repositories'
import { draftLines, addLine, editTotals, validateEdit, toPayload, describeCorrection } from './saleEdit'
import { parseItems, parseDbTime, saleReceived, saleOutstanding, saleRefunded, paymentStatus, methodLabel, shiftLabel, METHODS } from './salesReport'
import { saleToReceipt } from './receiptPrint'
import ReceiptPreview from './ReceiptPreview'
import RecipientDetails from './RecipientDetails'
import { recipientFromSale, saleHasSignature, withSignature } from './recipientDetails'
import { returnedByProduct, returnedByCondition, returnableItems, clampQty, suggestedRefund, returnsPayload, describeReturnPlan, splitReturned, RETURN_CONDITIONS } from './refundReturns'
import { intentKey } from '../../lib/intentKey'

const { navy, gray400, gray500, gray600, gray100, border, bg, danger, success, warning, tealDeep, tealMist } = theme

const cleanServerError = (e) => String(e?.message || e).replace(/^Supabase error \(\d{3}\):\s*/, '')
const when = (v) => parseDbTime(v)?.toLocaleString('en-NG', { timeZone: BUSINESS_TZ, dateStyle: 'medium', timeStyle: 'short' }) || ''
const STATUS_PILL = { Paid: 'green', 'Part-paid': 'amber', Unpaid: 'red' }
const KIND_LABEL = { sale: 'Paid at the till', collection: 'Repayment', refund: 'Refund' }

// One transaction, in full: customer, items, prices, money, who handled it,
// and every payment against it.
//
// Who can do what (the database enforces all of it; this only decides what is
// offered):
//   everyone      Reprint
//   readOnly      nothing else — the till's Recent list shows Reprint only
//   !readOnly     record a repayment on an unpaid balance
//   corrections   { refund, edit, delete }: each offered on its own, from the
//                 Owner's authority or the role switches "Process refunds",
//                 "Edit sales" and "Delete sales" (carehub_20270318; the
//                 database checks the same switches). canCorrect = all three.
// A refund names the items coming back and their condition: saleable items
// return to stock in the same database transaction as the money (refund_sale);
// damaged or expired items are recorded as written off and stay out of stock.
// Edit/Refund/Delete each need a reason and leave an audit entry; money moves
// only through database functions that stamp who did it, and the corrections
// are offered once the payments ledger exists.
// `onChanged`: after any change. `onStockChanged`: after a change that moved stock in the database (an edit, a delete,
// or a refund that returned items; repayments and money-only refunds do not), so the caller can refresh the product
// catalog the Inventory figures use.
export default function SaleDetailModal({ sale, show, onClose, shiftsById = {}, brand, settings, readOnly = false, canCorrect = false, corrections, ledgerAvailable, products = [], clients = [], showToast, onChanged, onStockChanged, receiptActions }) {
  const [payments, setPayments] = useState(null)
  const [history, setHistory] = useState(null)
  const [action, setAction] = useState(null) // null | 'collect' | 'refund' | 'edit' | 'delete'
  const [receiptOpen, setReceiptOpen] = useState(null) // the receipt in the preview
  const [lines, setLines] = useState([])
  const [discount, setDiscount] = useState('')
  const [customer, setCustomer] = useState('')
  const [productQuery, setProductQuery] = useState('')
  const clientRecord = sale?.client_id ? clients.find((c) => String(c.id) === String(sale.client_id)) : null
  // The customer's current name when the sale is linked to a client (Edit Client), and what the sale was saved as when
  // that differs. The sale itself keeps client_name as recorded; a reprinted receipt shows the recorded name.
  const savedName = sale?.recorded_name || sale?.client_name || 'Walk-in'
  const shownName = clientRecord?.full_name || sale?.client_name || 'Walk-in'
  const recordedAs = savedName !== shownName ? savedName : ''
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('Cash')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  // Refund returns: units earlier refunds already put back (null = loading,
  // 'error'), the quantities picked now, whether the Owner typed the amount
  // themselves, and the key that makes this one refund attempt idempotent.
  const [returnedRows, setReturnedRows] = useState(null)
  const [conditionsSupported, setConditionsSupported] = useState(false)
  const [picks, setPicks] = useState({})
  const [conditions, setConditions] = useState({})
  const allowed = readOnly ? { refund: false, edit: false, delete: false }
    : { refund: !!(corrections ? corrections.refund : canCorrect), edit: !!(corrections ? corrections.edit : canCorrect), delete: !!(corrections ? corrections.delete : canCorrect) }
  const anyCorrection = allowed.refund || allowed.edit || allowed.delete
  const [amountTouched, setAmountTouched] = useState(false)
  const [requestKey, setRequestKey] = useState(null)

  useEffect(() => {
    if (!show || !sale || !ledgerAvailable) { setPayments(null); return }
    let live = true
    setPayments(null)
    paymentRepository.getForSale(brand.id, sale.id)
      .then((rows) => { if (live) setPayments(rows || []) })
      .catch((e) => { console.warn('[sales report] payments for sale failed:', e); if (live) setPayments('error') })
    return () => { live = false }
  }, [show, sale?.id, ledgerAvailable, brand?.id])

  // The recipient's signature, when one was recorded with the sale: kept apart from the sale row (carehub_20270408).
  const [signature, setSignature] = useState({ status: 'idle', value: '' })
  const [signatureAttempt, setSignatureAttempt] = useState(0)
  const signed = saleHasSignature(sale)
  useEffect(() => {
    if (!show || !sale?.id || !signed || !brand?.id) { setSignature({ status: 'idle', value: '' }); return }
    let live = true
    setSignature({ status: 'loading', value: '' })
    saleRepository.getRecipientSignature(brand.id, sale.id)
      .then((value) => { if (live) setSignature({ status: 'ready', value: value || '' }) })
      .catch((e) => { console.warn('[sale detail] recipient signature failed:', e?.message); if (live) setSignature({ status: 'error', value: '' }) })
    return () => { live = false }
  }, [show, sale?.id, signed, brand?.id, signatureAttempt])
  const recipient = withSignature(recipientFromSale(sale), signature.value)

  // The audit trail, for whoever may correct this sale.
  useEffect(() => {
    if (!show || !sale || !anyCorrection) { setHistory(null); return }
    let live = true
    setHistory(null)
    saleRepository.history(brand.id, sale.id)
      .then((rows) => { if (live) setHistory(rows || []) })
      .catch((e) => { console.warn('[sale history] failed:', e); if (live) setHistory('error') })
    return () => { live = false }
  }, [show, sale?.id, sale?.edited_at, sale?.refunded_amount, anyCorrection, brand?.id])

  // What earlier refunds returned to stock: the Owner's detail view shows it per
  // item and the refund form subtracts it. Re-read after each refund.
  const saleId = sale?.id
  const refundedSoFar = sale?.refunded_amount
  useEffect(() => {
    if (!show || !saleId || !anyCorrection || !ledgerAvailable) { setReturnedRows(null); return }
    let live = true
    setReturnedRows(null)
    paymentRepository.getReturnLines(brand.id, saleId)
      .then((r) => { if (live) { setReturnedRows(r?.rows || []); setConditionsSupported(!!r?.conditionsSupported) } })
      .catch((e) => { console.warn('[refund returns] failed:', e); if (live) setReturnedRows('error') })
    return () => { live = false }
  }, [show, saleId, refundedSoFar, anyCorrection, ledgerAvailable, brand?.id])

  useEffect(() => { setAction(null); setReceiptOpen(null); setAmount(''); setMethod('Cash'); setReason(''); setPicks({}); setConditions({}); setAmountTouched(false) }, [sale?.id, show])

  if (!sale) return null
  const items = parseItems(sale.items)
  const outstanding = saleOutstanding(sale)
  // The ledger is the record of money moved, so once it has loaded the refund
  // limit is what it still holds (after an edit down this can exceed the total).
  const ledgerNet = Array.isArray(payments) && payments.length
    ? payments.reduce((n, p) => n + (p.kind === 'refund' ? -Number(p.amount) : Number(p.amount)), 0)
    : null
  const refundable = ledgerNet ?? (saleReceived(sale) - saleRefunded(sale))
  const overpaid = ledgerNet !== null ? Math.max(Math.round((ledgerNet - Number(sale.total || 0)) * 100) / 100, 0) : 0
  const draftTotals = action === 'edit' ? editTotals(lines, discount, sale) : null
  const returnsKnown = Array.isArray(returnedRows)
  const returnedMap = returnsKnown ? returnedByProduct(returnedRows) : {}
  const conditionMap = returnsKnown && conditionsSupported ? returnedByCondition(returnedRows) : {}
  const returnable = returnableItems(items, returnedMap)
  const pickedPayload = returnsPayload(picks, conditions, { conditionsSupported })
  const pickedSummary = describeReturnPlan(returnable, picks, conditionsSupported ? conditions : {})
  const matches = productQuery.trim()
    ? products.filter((p) => String(p.name || '').toLowerCase().includes(productQuery.trim().toLowerCase())).slice(0, 6)
    : []

  function startEdit() {
    setLines(draftLines(sale)); setDiscount(Number(sale.discount) > 0 ? String(sale.discount) : '')
    setCustomer(sale.client_name || 'Walk-in'); setProductQuery(''); setReason(''); setAction('edit')
  }
  const setLine = (i, patch) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)))

  function startRefund() {
    setPicks({}); setConditions({}); setAmount(''); setAmountTouched(false); setReason(''); setMethod('Cash')
    setRequestKey(intentKey('refund')) // one per refund attempt; kept across retries of it
    setAction('refund')
  }
  // Picking returned items suggests the refund they are worth, until the
  // Owner types an amount of their own.
  function pick(productId, value) {
    const it = returnable.find((x) => x.productId === productId)
    if (!it) return
    const next = { ...picks, [productId]: clampQty(value, it.remaining) }
    setPicks(next)
    if (!amountTouched) {
      const suggested = suggestedRefund(returnable, next, sale, refundable)
      setAmount(suggested > 0 ? String(suggested) : '')
    }
  }
  const returnAll = () => {
    const next = Object.fromEntries(returnable.map((it) => [it.productId, it.remaining]))
    setPicks(next)
    if (!amountTouched) {
      const suggested = suggestedRefund(returnable, next, sale, refundable)
      setAmount(suggested > 0 ? String(suggested) : '')
    }
  }

  // The receipt shown in full, then printed (the thermal printer first), saved as a PDF or shared.
  const reprint = () => setReceiptOpen(saleToReceipt({ ...sale, client_name: savedName }))

  async function submitEdit() {
    const problem = validateEdit(lines, discount, sale, reason)
    if (problem) { showToast(problem, { type: 'warning' }); return }
    const renamed = customer.trim() !== (sale.client_name || 'Walk-in')
    setBusy(true)
    try {
      await saleRepository.correct(sale.id, {
        items: toPayload(lines), discount: Number(discount) || 0,
        clientId: renamed ? null : sale.client_id, clientName: customer.trim() || 'Walk-in', reason: reason.trim(),
      })
      showToast('Sale updated. Totals, payments, stock and the audit trail are in step.', { type: 'success' })
      setAction(null)
      onChanged?.()
      onStockChanged?.()
    } catch (e) {
      showToast(cleanServerError(e), { type: 'error' })
    } finally { setBusy(false) }
  }

  async function submitDelete() {
    if (reason.trim().length < 3) { showToast('Give a reason for deleting this sale.', { type: 'warning' }); return }
    setBusy(true)
    try {
      await saleRepository.remove(sale.id, reason.trim())
      showToast('Sale deleted. Payments were reversed and stock returned.', { type: 'success' })
      setAction(null)
      onChanged?.()
      onStockChanged?.()
    } catch (e) {
      showToast(cleanServerError(e), { type: 'error' })
    } finally { setBusy(false) }
  }

  async function submit() {
    if (action === 'edit') return submitEdit()
    if (action === 'delete') return submitDelete()
    const n = Number(amount)
    if (!Number.isFinite(n) || n <= 0) { showToast('Enter an amount greater than zero.', { type: 'warning' }); return }
    if (action === 'refund' && reason.trim().length < 3) { showToast('Give a reason for the refund.', { type: 'warning' }); return }
    setBusy(true)
    let stockMoved = false
    try {
      if (action === 'collect') {
        const r = await paymentRepository.recordCollection(sale.id, n, method)
        showToast(`Repayment of ${fmt(r.applied)} recorded.` + (Number(r.balance) > 0 ? ` ${fmt(r.balance)} still owed.` : ' Fully paid.'), { type: 'success' })
      } else {
        const r = await paymentRepository.refund(sale.id, n, method, reason.trim(), { returns: pickedPayload, requestKey })
        const back = splitReturned(r?.returned)
        stockMoved = !!back.restocked
        showToast(r?.replayed
          ? 'This refund was already recorded; nothing was refunded twice.'
          : `Refund of ${fmt(n)} recorded.` + (back.restocked ? ` Back in stock: ${back.restocked}.` : '')
            + (back.writtenOff ? ` Written off, not restocked: ${back.writtenOff}.` : '')
            + (!back.restocked && !back.writtenOff ? ' Money only; stock unchanged.' : ''), { type: 'success' })
      }
      setAction(null)
      onChanged?.()
      if (stockMoved) onStockChanged?.()
    } catch (e) {
      showToast(cleanServerError(e), { type: 'error' })
    } finally { setBusy(false) }
  }

  const row = (label, value, color = navy, strong = false) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 13 }}>
      <span style={{ color: gray600 }}>{label}</span><span style={{ color, fontWeight: strong ? 900 : 700 }}>{value}</span>
    </div>
  )

  const confirmLabel = { collect: 'Record repayment', refund: 'Record refund', edit: 'Save changes', delete: 'Delete sale' }[action]
  const footer = action ? (
    <>
      <GhostBtn onClick={() => setAction(null)} style={{ flex: 1, padding: 12 }}>Back</GhostBtn>
      <TealBtn onClick={submit} disabled={busy} style={{ flex: 1, padding: 12, ...(action === 'delete' ? { background: danger } : {}) }}>{busy ? 'Saving…' : confirmLabel}</TealBtn>
    </>
  ) : (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', width: '100%', justifyContent: 'flex-end' }}>
      <GhostBtn onClick={reprint} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: 12 }}><Printer size={14} /> Reprint</GhostBtn>
      {!readOnly && ledgerAvailable && outstanding > 0 && (
        <TealBtn onClick={() => { setAction('collect'); setAmount(String(outstanding)) }} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: 12 }}><Wallet size={14} /> Record repayment</TealBtn>
      )}
      {anyCorrection && ledgerAvailable && (
        <>
          {allowed.edit && <GhostBtn onClick={startEdit} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: 12 }}><Pencil size={14} /> Edit</GhostBtn>}
          {allowed.refund && refundable > 0 && <GhostBtn onClick={startRefund} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: 12, color: danger }}><RotateCcw size={14} /> Refund</GhostBtn>}
          {allowed.delete && <GhostBtn onClick={() => { setAction('delete'); setReason('') }} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: 12, color: danger }}><Trash2 size={14} /> Delete</GhostBtn>}
        </>
      )}
    </div>
  )

  return (
    <Modal show={show} onClose={onClose} title={`Receipt ${sale.txn_no || ''}`} wide footer={footer}>
      {action === 'edit' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ padding: 12, borderRadius: theme.radius.md, background: bg, fontSize: 13, color: gray600, lineHeight: 1.6 }}>
            Changing a sale updates the sales totals, financial reports, stock and the customer&apos;s balance together. Money already received is not rewritten: a lower total leaves an amount to refund, a higher one leaves a balance owed.
          </div>
          <Inp label='Customer' value={customer} onChange={setCustomer} placeholder='Walk-in' />
          <div style={{ border: `1px solid ${gray100}`, borderRadius: theme.radius.md, overflow: 'hidden' }}>
            {lines.map((l, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '10px 12px', borderTop: i ? `1px solid ${gray100}` : 'none' }}>
                <span style={{ flex: '1 1 140px', minWidth: 0, fontSize: 13, fontWeight: 600, color: navy }}>{l.name}</span>
                <label style={{ fontSize: 11, color: gray500 }}>Qty
                  <input type='number' min='1' step='1' value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} aria-label={`Quantity for ${l.name}`}
                    style={{ width: 64, marginLeft: 6, padding: '6px 8px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13 }} />
                </label>
                <label style={{ fontSize: 11, color: gray500 }}>Price
                  <input type='number' min='0' step='any' value={l.price} onChange={(e) => setLine(i, { price: e.target.value })} aria-label={`Price for ${l.name}`}
                    style={{ width: 92, marginLeft: 6, padding: '6px 8px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13 }} />
                </label>
                <button onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))} aria-label={`Remove ${l.name}`}
                  style={{ background: 'none', border: 'none', color: danger, cursor: 'pointer', padding: 4, display: 'flex' }}><Minus size={16} /></button>
              </div>
            ))}
            {lines.length === 0 && <div style={{ padding: 12, fontSize: 13, color: danger }}>No products left. A sale needs at least one; to remove it entirely, delete it instead.</div>}
          </div>
          <div>
            <Inp label='Add a product' value={productQuery} onChange={setProductQuery} placeholder='Search your products' />
            {matches.map((p) => (
              <button key={p.id} onClick={() => { setLines((ls) => addLine(ls, p)); setProductQuery('') }}
                style={{ display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '8px 10px', marginTop: 4, background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, cursor: 'pointer', fontSize: 13, color: navy }}>
                <span>{p.name}</span><span style={{ display: 'flex', alignItems: 'center', gap: 4, color: tealDeep, fontWeight: 700 }}><Plus size={13} />{fmt(p.price)}</span>
              </button>
            ))}
          </div>
          <Inp label='Discount (₦)' type='number' min='0' value={discount} onChange={setDiscount} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {row('Subtotal', fmt(draftTotals.subtotal))}
            {row('New total', fmt(draftTotals.total), navy, true)}
            {row('Already received', fmt(draftTotals.paid), success)}
            {draftTotals.balance > 0 && row('Balance owed after edit', fmt(draftTotals.balance), danger, true)}
            {draftTotals.overpaid > 0 && row('Received above the new total (refund due)', fmt(draftTotals.overpaid), warning, true)}
            {draftTotals.discountError && <div role='alert' style={{ fontSize: 12.5, color: danger }}>{draftTotals.discountError}</div>}
          </div>
          <Inp label='Reason for the edit' value={reason} onChange={setReason} placeholder='e.g. Wrong quantity entered at the till' required />
        </div>
      ) : action === 'delete' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div role='alert' style={{ padding: 12, borderRadius: theme.radius.md, background: theme.dangerBg, fontSize: 13, color: danger, lineHeight: 1.6 }}>
            Delete {sale.txn_no} ({fmt(sale.total)})? It stops counting as a sale in every total and report. Money received is reversed on the payments record, products return to stock and any balance owed by the customer is removed. This is recorded in the audit trail and cannot be undone.
          </div>
          <Inp label='Reason for deleting' value={reason} onChange={setReason} placeholder='e.g. Duplicate entry' required />
        </div>
      ) : action ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ padding: 12, borderRadius: theme.radius.md, background: bg, fontSize: 13, color: gray600, lineHeight: 1.6 }}>
            {action === 'collect'
              ? <>Outstanding on this sale: <strong style={{ color: navy }}>{fmt(outstanding)}</strong>. Anything above that is not recorded.</>
              : <>Paid on this sale, less earlier refunds: <strong style={{ color: navy }}>{fmt(refundable)}</strong>. {conditionsSupported
                ? 'Mark what comes back and its condition: saleable items go back into stock and come off the cost of sales; damaged or expired items are written off and stay out of stock. A refund with no items returned is money only.'
                : 'Items you mark as returned go back into stock with the refund.'}</>}
          </div>
          {action === 'refund' && (
            <ReturnedItems returnable={returnable} picks={picks} onPick={pick} onReturnAll={returnAll}
              conditions={conditions} conditionsSupported={conditionsSupported}
              onCondition={(id, c) => setConditions((cur) => ({ ...cur, [id]: c }))}
              state={returnedRows === null ? 'loading' : returnedRows === 'error' ? 'error' : 'ready'} summary={pickedSummary} />
          )}
          <Inp label={action === 'collect' ? 'Amount received (₦)' : 'Amount refunded (₦)'} type='number' min='0' value={amount}
            onChange={(v) => { setAmount(v); if (action === 'refund') setAmountTouched(true) }} required />
          <div role='radiogroup' aria-label='Method' style={{ display: 'flex', gap: 8 }}>
            {METHODS.map((m) => (
              <button key={m} role='radio' aria-checked={method === m} onClick={() => setMethod(m)}
                style={{ flex: 1, padding: '10px 0', borderRadius: theme.radius.md, fontWeight: 700, fontSize: 13, cursor: 'pointer',
                  border: `1px solid ${method === m ? tealDeep : border}`, background: method === m ? tealMist : 'white', color: method === m ? tealDeep : gray600 }}>{m}</button>
            ))}
          </div>
          {action === 'refund' && <Inp label='Reason' value={reason} onChange={setReason} placeholder='e.g. Damaged pack returned' required />}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, fontSize: 13 }}>
            <Fact label='Date' value={when(sale.created_at)} />
            <Fact label='Customer' value={shownName} />
            {recordedAs && <Fact label='Recorded on the sale as' value={recordedAs} />}
            {clientRecord?.phone && <Fact label='Phone' value={clientRecord.phone} />}
            {clientRecord?.email && <Fact label='Email' value={clientRecord.email} />}
            {clientRecord?.address && <Fact label='Address' value={clientRecord.address} />}
            <Fact label='Cashier' value={sale.staff_name || 'Not recorded'} />
            <Fact label='Shift' value={!sale.shift_id ? 'No shift' : shiftsById[sale.shift_id] ? shiftLabel(shiftsById[sale.shift_id]) : 'Recorded in a shift'} />
            <Fact label='Method' value={methodLabel(sale)} />
            <Fact label='Status' value={<span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}><Pill label={paymentStatus(sale)} type={STATUS_PILL[paymentStatus(sale)]} />{saleRefunded(sale) > 0 && <Pill label='Refund' type='gray' />}</span>} />
          </div>

          {/* Who collected the products, when recorded with this sale (nothing is shown for a sale without). */}
          <RecipientDetails recipient={recipient} accountName={shownName}
            signature={{ loading: signature.status === 'loading', error: signature.status === 'error', onRetry: () => setSignatureAttempt((n) => n + 1) }} />

          <div style={{ border: `1px solid ${gray100}`, borderRadius: theme.radius.md, overflow: 'hidden' }}>
            {items.length === 0 ? <div style={{ padding: 14, fontSize: 13, color: gray400 }}>No line items were recorded on this sale.</div> : items.map((it, i) => (
              <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '10px 14px', borderTop: i ? `1px solid ${gray100}` : 'none', fontSize: 13 }}>
                <span style={{ color: navy, minWidth: 0 }}>{it.name || 'Item'} <span style={{ color: gray400 }}>×{Number(it.qty) || 1} @ {fmt(it.price)}</span>
                  {/* Returns are per product: shown once, on the product's first line. */}
                  {returnedMap[it.id] > 0 && items.findIndex((x) => x.id === it.id) === i && (
                    <span style={{ marginLeft: 6, fontSize: 11.5, fontWeight: 700, color: warning, whiteSpace: 'nowrap' }}>· {conditionMap[it.id]
                      ? [conditionMap[it.id].saleable > 0 && `${conditionMap[it.id].saleable} returned to stock`,
                         conditionMap[it.id].damaged > 0 && `${conditionMap[it.id].damaged} returned damaged`,
                         conditionMap[it.id].expired > 0 && `${conditionMap[it.id].expired} returned expired`].filter(Boolean).join(' · ')
                      : `${returnedMap[it.id]} returned to stock`}</span>
                  )}
                </span>
                <span style={{ fontWeight: 700, color: navy, whiteSpace: 'nowrap' }}>{fmt((Number(it.price) || 0) * (Number(it.qty) || 1))}</span>
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {Number(sale.discount) > 0 && row('Discount', '−' + fmt(sale.discount), success)}
            {row('Total', fmt(sale.total), navy, true)}
            {row('Paid', fmt(saleReceived(sale)), success)}
            {row('Outstanding', fmt(outstanding), outstanding > 0 ? danger : gray500, outstanding > 0)}
            {saleRefunded(sale) > 0 && row('Refunded', fmt(saleRefunded(sale)), warning)}
            {anyCorrection && overpaid > 0 && row('Received above the total (refund due)', fmt(overpaid), warning, true)}
          </div>

          <div>
            <div style={{ fontSize: 12, fontWeight: 800, color: gray500, textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 8 }}>Payments</div>
            {!ledgerAvailable ? (
              <div style={{ fontSize: 12.5, color: gray500 }}>Payment history becomes available once the accounting update is applied.</div>
            ) : payments === null ? <Loading text='Loading payments…' /> : payments === 'error' ? (
              <div role='alert' style={{ fontSize: 12.5, color: danger }}>Could not load the payments for this sale.</div>
            ) : payments.length === 0 ? (
              <div style={{ fontSize: 12.5, color: gray500 }}>No money has been received on this sale.</div>
            ) : payments.map((p) => (
              <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderTop: `1px solid ${gray100}`, fontSize: 12.5 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ color: navy, fontWeight: 700 }}>{KIND_LABEL[p.kind] || p.kind} · {p.method === 'Unspecified' ? 'method not recorded' : p.method}</div>
                  <div style={{ color: gray500 }}>{when(p.received_at)} · {p.staff_name || 'Not recorded'}{p.backfilled ? ' · recorded before payment history' : ''}</div>
                  {p.kind === 'refund' && p.note && <div style={{ color: gray600, fontStyle: 'italic' }}>{p.note}</div>}
                </div>
                <span style={{ fontWeight: 800, color: p.kind === 'refund' ? danger : success, whiteSpace: 'nowrap' }}>{p.kind === 'refund' ? '−' : ''}{fmt(p.amount)}</span>
              </div>
            ))}
          </div>

          {anyCorrection && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 800, color: gray500, textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}><History size={13} aria-hidden='true' /> Change history</div>
              {history === null ? <Loading text='Loading history…' /> : history === 'error' ? (
                <div role='alert' style={{ fontSize: 12.5, color: danger }}>Could not load the change history.</div>
              ) : history.length === 0 ? (
                <div style={{ fontSize: 12.5, color: gray500 }}>This sale has not been changed.</div>
              ) : history.map((h) => {
                const d = describeCorrection(h)
                return (
                  <div key={h.id} style={{ padding: '8px 0', borderTop: `1px solid ${gray100}`, fontSize: 12.5 }}>
                    <div style={{ color: navy, fontWeight: 700 }}>{d.label}{d.detail ? ` · ${d.detail}` : ''}</div>
                    <div style={{ color: gray500 }}>{when(h.created_at)}{d.reason ? ` · ${d.reason}` : ''}</div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
      <ReceiptPreview receipt={receiptOpen} business={brand} settings={settings} actions={receiptActions} onClose={() => setReceiptOpen(null)} />
    </Modal>
  )
}

// The refund form's "Items returned" list: one row per stocked product on the
// sale, with how many can still come back. Nothing picked = money-only refund.
function ReturnedItems({ returnable, picks, onPick, onReturnAll, state, summary, conditions = {}, conditionsSupported = false, onCondition }) {
  const heading = <div id='refund-returns-heading' style={{ fontSize: 12, fontWeight: 800, color: gray500, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{conditionsSupported ? 'Items returned' : 'Items returned to stock'}</div>
  if (state === 'loading') return <div>{heading}<Loading text='Checking earlier returns…' /></div>
  if (state === 'error') {
    return (
      <div>{heading}
        <div role='alert' style={{ fontSize: 12.5, color: danger, marginTop: 6 }}>Could not check what earlier refunds returned, so items cannot be returned right now. You can still refund money only, or close and try again.</div>
      </div>
    )
  }
  if (returnable.length === 0) {
    return <div>{heading}<div style={{ fontSize: 12.5, color: gray500, marginTop: 6 }}>No stocked items on this sale. The refund is money only.</div></div>
  }
  const canReturnAny = returnable.some((it) => it.remaining > 0)
  return (
    <div role='group' aria-labelledby='refund-returns-heading'>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        {heading}
        {canReturnAny && <button onClick={onReturnAll} style={{ background: 'none', border: 'none', color: tealDeep, fontWeight: 700, fontSize: 12.5, cursor: 'pointer', padding: 4 }}>Return all</button>}
      </div>
      <div style={{ border: `1px solid ${gray100}`, borderRadius: theme.radius.md, overflow: 'hidden' }}>
        {returnable.map((it, i) => {
          const q = picks[it.productId] || 0
          const step = { width: 30, height: 30, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'white', border: 'none', cursor: 'pointer', color: gray600 }
          return (
            <div key={it.productId} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 12px', borderTop: i ? `1px solid ${gray100}` : 'none' }}>
              <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: navy, overflowWrap: 'anywhere' }}>{it.name}</div>
                <div style={{ fontSize: 11.5, color: gray500 }}>{it.sold} sold{it.returned > 0 ? ` · ${it.returned} already returned` : ''} · {fmt(it.unitPrice)} each</div>
              </div>
              {it.remaining === 0 ? (
                <span style={{ fontSize: 12, color: gray400 }}>All returned</span>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', border: `1px solid ${border}`, borderRadius: theme.radius.md, overflow: 'hidden' }}>
                  <button onClick={() => onPick(it.productId, q - 1)} disabled={q <= 0} aria-label={`One fewer ${it.name} returned`} style={{ ...step, opacity: q <= 0 ? 0.4 : 1 }}><Minus size={13} /></button>
                  <input type='number' min='0' max={it.remaining} step='1' value={q} onChange={(e) => onPick(it.productId, e.target.value)}
                    aria-label={`Quantity of ${it.name} returned (up to ${it.remaining})`}
                    style={{ width: 44, textAlign: 'center', padding: '5px 0', border: 'none', borderLeft: `1px solid ${border}`, borderRight: `1px solid ${border}`, fontSize: 13, fontWeight: 700, color: navy }} />
                  <button onClick={() => onPick(it.productId, q + 1)} disabled={q >= it.remaining} aria-label={`One more ${it.name} returned`} style={{ ...step, color: tealDeep, opacity: q >= it.remaining ? 0.4 : 1 }}><Plus size={13} /></button>
                </div>
              )}
              {conditionsSupported && q > 0 && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: gray500, flex: '1 1 100%' }}>Condition
                  <select value={conditions[it.productId] || 'saleable'} onChange={(e) => onCondition?.(it.productId, e.target.value)}
                    aria-label={`Condition of ${it.name} returned`}
                    style={{ flex: 1, padding: '6px 8px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13, color: navy, background: 'white' }}>
                    {RETURN_CONDITIONS.map((c) => <option key={c.value} value={c.value}>{c.label} — {c.effect}</option>)}
                  </select>
                </label>
              )}
            </div>
          )
        })}
      </div>
      <div aria-live='polite' style={{ fontSize: 12.5, marginTop: 6, color: summary ? success : gray500 }}>
        {summary ? `${summary}.` : 'No items picked: money only, stock unchanged.'}
      </div>
    </div>
  )
}

function Fact({ label, value }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: gray400, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</div>
      <div style={{ color: navy, fontWeight: 600, marginTop: 2, overflowWrap: 'anywhere' }}>{value}</div>
    </div>
  )
}
