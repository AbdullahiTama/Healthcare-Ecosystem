import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus, Minus, UserX } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Inp, Loading } from '../../components/ui'
import { fmt } from '../../lib/utils'
import { BUSINESS_TZ } from '../../lib/businessDay'
import { isMissingObject, refusalMessage } from '../../lib/dbErrors'
import { usePaymentMethods } from './usePaymentMethods'
import { methodName } from '../../lib/paymentLedger'
import { saleRepository } from './repositories'
import { draftLines, addLine, changeUnit, otherUnitLine, beforeAfter, validateSaleEdit, toPayload, NOTE_MAX } from './saleEdit'
import {
  draftPaymentMethods, withTenders, chooseMethod, setSplitAmount, draftError, splitRemaining, paymentMethodsPayload,
  describeMethodChange, allocationText, correctionChoices,
} from './paymentCorrections'
import { parseDbTime, shiftLabel } from './salesReport'
import { freeUnits } from './priceTiers'
import { useProductUnits } from '../inventory/useProductUnits'
import { amountOf, takesParts, withParts } from '../../lib/productUnits'
import CustomerPicker from './CustomerPicker'

const { navy, gray400, gray500, gray600, gray100, border, bg, danger, success, warning, tealDeep } = theme

const when = (v) => parseDbTime(v)?.toLocaleString('en-NG', { timeZone: BUSINESS_TZ, dateStyle: 'medium', timeStyle: 'short' }) || ''
const KIND_LABEL = { sale: 'Paid at the till', collection: 'Repayment', refund: 'Refund' }
const isNetworkError = (e) => e instanceof TypeError && /fetch|network|load failed/i.test(String(e?.message || ''))
// Products or discount differ from the sale (stock and money move): told to the caller with the answer, because an
// older edit_sale does not return line_changes.
const linesSignature = (ls) => JSON.stringify(ls.map((l) => [String(l.id ?? ''), String(l.name || '').trim(), Number(l.qty), Math.round(Number(l.price) * 100), l.unit?.id || '']))

// Editing a completed sale (Sales & Accounts and Financial Reports; the till's Recent list never offers it), in five
// sections: Transaction & customer, Products, Discount & totals, Payment, Reason. Everything is saved by ONE call to
// edit_sale (carehub_20270411), which checks who may edit, enforces "Edit prices", recomputes the money, moves stock
// and the customer's debt, records each payment-method correction and writes the audit row in one transaction.
// The receipt number, time, cashier, shift, payment amounts and audit history are shown but never editable.
//
// `payments`: the sale's payments (paymentRepository.getForSale, one row per payment), null while loading, 'error', or
// 'unavailable' (no payments ledger in this database). `canEditPrice`: "Edit prices"; without it the line prices are
// shown read-only (edit_sale refuses a changed price all the same).
// `busy`/`setBusy` belong to the modal, whose footer holds the submit button (form={formId}). The fields sit in a plain
// container and the <form> is an empty submit target: the customer picker's "Add a new customer" is a form of its own
// (no nested forms), and Enter in an amount field never saves a financial edit by accident.
// `onSaved(result, { linesChanged })`: edit_sale's answer. On failure the form stays open with the reason; nothing is
// half-saved.
export default function SaleEditForm({
  sale, payments, products = [], clients = [], clientsLoading = false, clientsError = false, onRetryClients, onCreateClient, canEditPrice = false,
  shiftsById = {}, busy, setBusy, onSaved, formId = 'sale-edit-form', businessId = sale.business_id,
}) {
  // The business's own payment methods, switched-off ones included: a payment made with one can still be corrected to it.
  const { methods } = usePaymentMethods(businessId)
  const { unitsOf } = useProductUnits(businessId)
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  // The units a line can be switched to; the one it was sold in stays listed even when the packaging has changed since.
  const [draft, setLines] = useState(() => draftLines(sale))
  const lines = useMemo(() => draft.map((l) => withParts(l, unitsOf(l.id))), [draft, unitsOf])
  const unitChoices = (l) => {
    const now = freeUnits(lines, l.id, unitsOf(l.id), productById.get(l.id), l)
    return now.some((u) => u.id === l.unit.id) ? now : [{ id: l.unit.id, label: l.unit.label + ' (as sold)' }, ...now]
  }
  const tenders = methods.filter((m) => !m.builtin).map((m) => m.name)
  const [discount, setDiscount] = useState(() => (Number(sale.discount) > 0 ? String(sale.discount) : ''))
  const [clientId, setClientId] = useState(sale.client_id || null)
  const [customerName, setCustomerName] = useState(sale.client_name || 'Walk-in')
  const [notes, setNotes] = useState(sale.notes || '')
  const [drafts, setDrafts] = useState(() => (Array.isArray(payments) ? draftPaymentMethods(payments, tenders) : []))
  const [reason, setReason] = useState('')
  const [productQuery, setProductQuery] = useState('')
  const [error, setError] = useState('')
  const inFlight = useRef(false)

  // The payments usually arrive after the form opens: draft them once, never over the person's choices.
  useEffect(() => {
    if (Array.isArray(payments)) setDrafts((cur) => (cur.length ? cur : draftPaymentMethods(payments, tenders)))
  }, [payments]) // eslint-disable-line react-hooks/exhaustive-deps -- drafted once
  // The methods can arrive after the payments: they only add choices.
  useEffect(() => { setDrafts((cur) => cur.map((d) => withTenders(d, tenders))) }, [tenders.join('\n')]) // eslint-disable-line react-hooks/exhaustive-deps

  const totals = beforeAfter(lines, discount, sale)
  const discountError = totals.after.discount < 0 || totals.after.discount > totals.after.subtotal
    ? `Discount must be between ₦0 and ${fmt(totals.after.subtotal)}` : null
  const matches = productQuery.trim()
    ? products.filter((p) => String(p.name || '').toLowerCase().includes(productQuery.trim().toLowerCase())).slice(0, 6)
    : []
  // The linked customer: from the business's list, or (not loaded / not found) what the sale knows, so the link is
  // kept rather than dropped because the list was not available.
  const selected = useMemo(() => {
    if (!clientId) return null
    const c = (clients || []).find((x) => String(x.id) === String(clientId))
    return c || { id: clientId, full_name: String(clientId) === String(sale.client_id) ? (sale.client_name || 'Customer') : customerName, phone: '' }
  }, [clientId, clients, sale.client_id, sale.client_name, customerName])
  // A product on several lines (a pack and a loose card): each is named with its unit, and the last offers the next unit.
  const called = (l) => (lines.some((o) => o !== l && o.id === l.id) && l.unit ? `${l.name}, ${l.unit.label}` : l.name)
  const nextLine = (l) => (productById.get(l.id) && lines.filter((o) => o.id === l.id).at(-1) === l ? otherUnitLine(lines, productById.get(l.id), unitsOf(l.id)) : null)
  const canAddUnit = (l) => !!l.unit && !!nextLine(l)
  const addUnit = (l) => { const next = nextLine(l); if (next) setLines((ls) => [...ls.slice(0, lines.indexOf(l) + 1), next, ...ls.slice(lines.indexOf(l) + 1)]) }
  const setLine = (i, patch) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)))
  const setDraft = (i, next) => setDrafts((ds) => ds.map((d, k) => (k === i ? next : d)))
  const shift = sale.shift_id ? shiftsById[sale.shift_id] : null

  function pickClient(c) {
    if (c) { setClientId(c.id); setCustomerName(c.full_name || customerName) } else setClientId(null)
    setError('')
  }

  async function submit(e) {
    e?.preventDefault?.()
    if (inFlight.current || busy) return // one save at a time: a double tap never sends twice
    const problem = validateSaleEdit({ lines, discount, sale, reason, customerName, notes, drafts })
    if (problem) { setError(problem); return }
    const paymentMethods = paymentMethodsPayload(drafts)
    const notesChanged = notes.trim() !== String(sale.notes || '').trim()
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const result = await saleRepository.correct(sale.id, {
        items: toPayload(lines), discount: Number(discount) || 0,
        clientId, clientName: customerName.trim() || 'Walk-in', reason: reason.trim(),
        paymentMethods, notes: notesChanged ? notes.trim() : undefined,
      })
      const linesChanged = linesSignature(lines) !== linesSignature(draftLines(sale))
        || Math.round((Number(discount) || 0) * 100) !== Math.round((Number(sale.discount) || 0) * 100)
      onSaved?.(result, { linesChanged })
    } catch (err) {
      console.warn('[sale edit] not saved:', String(err?.message || err))
      if (isMissingObject(err) && (paymentMethods.length || notesChanged)) {
        setError('Correcting payment methods and notes needs the latest database update. Nothing was saved. Undo those changes to save the rest now.')
      } else if (isNetworkError(err)) {
        setError('We could not confirm the save because the connection dropped. Press Save changes again: a change that already went through is not made twice.')
      } else {
        setError(refusalMessage(err, 'The sale was not saved and nothing was changed. Please try again.'))
      }
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const label = { fontSize: 11, fontWeight: 700, color: gray400, textTransform: 'uppercase', letterSpacing: '0.04em' }
  const input = { padding: '6px 8px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13, color: navy, background: 'white' }

  return (
    <div aria-busy={busy} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <form id={formId} onSubmit={submit} noValidate aria-label='Save the sale edit' />
      <div style={{ padding: 12, borderRadius: theme.radius.md, background: bg, fontSize: 13, color: gray600, lineHeight: 1.6 }}>
        Everything you change here is saved together: the sale, payments, stock, the customer&apos;s balance, reports and the audit trail move in step, or nothing changes. Money already received is never rewritten: a lower total leaves an amount to refund, a higher one leaves a balance owed.
      </div>

      {error && (
        <div role='alert' style={{ padding: 12, borderRadius: theme.radius.md, background: theme.dangerBg, color: danger, fontSize: 13, lineHeight: 1.5 }}>{error}</div>
      )}

      {/* 1. Transaction & customer */}
      <Section id='sale-edit-customer' title='Transaction & customer'>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, fontSize: 13 }}>
          <ReadOnlyFact label='Receipt' value={sale.txn_no || 'Not recorded'} />
          <ReadOnlyFact label='Date' value={when(sale.created_at)} />
          <ReadOnlyFact label='Cashier' value={sale.staff_name || 'Not recorded'} />
          <ReadOnlyFact label='Shift' value={!sale.shift_id ? 'No shift' : shift ? shiftLabel(shift) : 'Recorded in a shift'} />
        </div>
        <div style={{ fontSize: 11.5, color: gray500 }}>The receipt number, time, cashier and shift stay as recorded.</div>
        <CustomerPicker idPrefix='sale-edit' label='Customer record' required={false}
          help='Link the sale to one of your customers, or leave it as a walk-in sale.'
          clients={clients} loading={clientsLoading} error={clientsError} onRetry={onRetryClients}
          selected={selected} onSelect={pickClient} onCreate={onCreateClient} />
        {selected && (
          <div style={{ fontSize: 12, color: gray500 }}>
            Phone: {selected.phone || 'none on record'} (kept on the customer&apos;s record; change it from Clients).
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <Inp id='sale-edit-customer-name' label='Name on the sale' value={customerName} onChange={(v) => { setCustomerName(v); setError('') }}
            placeholder='Walk-in' maxLength={200} style={{ flex: '1 1 220px' }}
            helperText={selected ? 'Renaming does not unlink the customer record.' : 'Shown on the receipt and in reports.'} />
          {(clientId || customerName.trim() !== 'Walk-in') && (
            <button type='button' onClick={() => { setClientId(null); setCustomerName('Walk-in'); setError('') }}
              style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '9px 12px', minHeight: 40, borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', color: gray600, fontWeight: 700, fontSize: 12.5, cursor: 'pointer' }}>
              <UserX size={14} aria-hidden='true' /> Make walk-in
            </button>
          )}
        </div>
        <div>
          <label htmlFor='sale-edit-notes' style={{ display: 'block', fontSize: 11.5, fontWeight: 800, color: navy, marginBottom: 6 }}>Notes</label>
          <textarea id='sale-edit-notes' value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={NOTE_MAX}
            aria-describedby='sale-edit-notes-help' placeholder='Optional'
            style={{ ...input, width: '100%', boxSizing: 'border-box', resize: 'vertical', fontFamily: 'inherit' }} />
          <div id='sale-edit-notes-help' style={{ fontSize: 11, color: gray500, marginTop: 4 }}>{notes.length}/{NOTE_MAX}. Clear it to remove the note.</div>
        </div>
      </Section>

      {/* 2. Products */}
      <Section id='sale-edit-products' title='Products'>
        <div style={{ border: `1px solid ${gray100}`, borderRadius: theme.radius.md, overflow: 'hidden' }}>
          {lines.map((l, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '10px 12px', borderTop: i ? `1px solid ${gray100}` : 'none' }}>
              <span style={{ flex: '1 1 140px', minWidth: 0, fontSize: 13, fontWeight: 600, color: navy, overflowWrap: 'anywhere' }}>{l.name}</span>
              {l.unit && (
                <select value={l.unit.id} aria-label={`Unit for ${called(l)}`} style={{ ...input, fontWeight: 700 }}
                  onChange={(e) => { const u = unitsOf(l.id).find((x) => x.id === e.target.value); if (u) setLine(i, changeUnit(l, u, productById.get(l.id))) }}>
                  {unitChoices(l).map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
                </select>
              )}
              <label style={{ fontSize: 11, color: gray500 }}>Qty
                <input type='number' min={takesParts(l.unit) ? '0' : '1'} step={takesParts(l.unit) ? 'any' : '1'} inputMode={takesParts(l.unit) ? 'decimal' : 'numeric'} value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} aria-label={`Quantity for ${called(l)}`}
                  style={{ ...input, width: 64, marginLeft: 6 }} />
              </label>
              <label style={{ fontSize: 11, color: gray500 }}>Price
                <input type='number' min='0' step='any' inputMode='decimal' value={l.price} onChange={(e) => setLine(i, { price: e.target.value })} aria-label={`Price for ${called(l)}`}
                  readOnly={!canEditPrice} aria-describedby='sale-edit-price-rule'
                  style={{ ...input, width: 92, marginLeft: 6, ...(canEditPrice ? {} : { background: theme.gray50, color: gray600 }) }} />
              </label>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: navy, minWidth: 72, textAlign: 'right' }}>{fmt(amountOf(l.qty, l.price))}</span>
              <button type='button' onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))} aria-label={`Remove ${called(l)}`}
                style={{ background: 'none', border: 'none', color: danger, cursor: 'pointer', padding: 6, minWidth: 32, minHeight: 32, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Minus size={16} /></button>
              {canAddUnit(l) && (
                <button type='button' onClick={() => addUnit(l)} aria-label={`Add another unit of ${l.name}`}
                  style={{ flexBasis: '100%', textAlign: 'left', background: 'none', border: 'none', padding: '4px 0', minHeight: 28, color: tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>+ Add another unit</button>
              )}
            </div>
          ))}
          {lines.length === 0 && <div role='alert' style={{ padding: 12, fontSize: 13, color: danger }}>No products left. A sale needs at least one; to remove it entirely, delete it instead.</div>}
        </div>
        <div id='sale-edit-price-rule' style={{ fontSize: 11.5, color: gray500 }}>
          {canEditPrice
            ? 'A product you add is charged at its current price; you can change any price.'
            : 'Prices are locked: changing one needs the "Edit prices" permission. A product you add is charged at its current price.'}
        </div>
        <div>
          <Inp id='sale-edit-add-product' label='Add a product' value={productQuery} onChange={setProductQuery} placeholder='Search your products' />
          {productQuery.trim() && matches.length === 0 && <div style={{ fontSize: 12, color: gray500, marginTop: 4 }}>No product matches “{productQuery.trim()}”.</div>}
          {matches.map((p) => (
            <button type='button' key={p.id} onClick={() => { setLines((ls) => addLine(ls, p, unitsOf(p.id))); setProductQuery('') }}
              style={{ display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '8px 10px', marginTop: 4, minHeight: 40, background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, cursor: 'pointer', fontSize: 13, color: navy }}>
              <span>{p.name}</span><span style={{ display: 'flex', alignItems: 'center', gap: 4, color: tealDeep, fontWeight: 700 }}><Plus size={13} aria-hidden='true' />{fmt(p.price)}</span>
            </button>
          ))}
        </div>
      </Section>

      {/* 3. Discount & totals */}
      <Section id='sale-edit-totals' title='Discount & totals'>
        <Inp id='sale-edit-discount' label='Discount (₦)' type='number' min='0' inputMode='decimal' value={discount} onChange={setDiscount} error={discountError || undefined} />
        <table aria-label='Totals before and after the edit' style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr>
              <th scope='col' style={{ textAlign: 'left', padding: '6px 0', ...label }}><span className='sr-only' style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Figure</span></th>
              <th scope='col' style={{ textAlign: 'right', padding: '6px 0', ...label }}>Before</th>
              <th scope='col' style={{ textAlign: 'right', padding: '6px 0', ...label }}>After</th>
            </tr>
          </thead>
          <tbody>
            {[
              ['Subtotal', 'subtotal'], ['Discount', 'discount'], ['Total', 'total'], ['Received', 'received'],
              ['Balance owed', 'balance'], ['Refund due', 'overpaid'],
            ].map(([name, k]) => {
              const changed = totals.before[k] !== totals.after[k]
              if ((k === 'balance' || k === 'overpaid') && !totals.before[k] && !totals.after[k]) return null
              return (
                <tr key={k} style={{ borderTop: `1px solid ${gray100}` }}>
                  <th scope='row' style={{ textAlign: 'left', padding: '6px 0', color: gray600, fontWeight: 600 }}>{name}</th>
                  <td style={{ textAlign: 'right', padding: '6px 0', color: gray500 }}>{fmt(totals.before[k])}</td>
                  <td style={{ textAlign: 'right', padding: '6px 0', fontWeight: changed || k === 'total' ? 900 : 700,
                    color: k === 'balance' && totals.after[k] > 0 ? danger : k === 'overpaid' && totals.after[k] > 0 ? warning : navy }}>{fmt(totals.after[k])}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div style={{ fontSize: 11.5, color: gray500 }}>A preview: the database recalculates every figure when you save.</div>
      </Section>

      {/* 4. Payment */}
      <Section id='sale-edit-payment' title='Payment'>
        <div style={{ fontSize: 12.5, color: gray600, lineHeight: 1.5 }}>
          Correct how each payment was made. To change how much was received, or to move a sale to or from credit, use Edit Payment Method instead. Here the amount never changes and no money is moved: cash in hand, shift cash and the reports follow the corrected method. A shift that has already closed keeps the figures it closed with and shows the correction beside them.
        </div>
        {payments === 'unavailable' ? (
          <div style={{ fontSize: 12.5, color: gray500 }}>Payment methods can be corrected once the payments record is set up for this business. You can still save the other changes.</div>
        ) : payments === null || payments === undefined ? <Loading text='Loading payments…' /> : payments === 'error' ? (
          <div role='alert' style={{ fontSize: 12.5, color: danger }}>The payments could not be loaded, so their methods cannot be corrected right now. You can still save the other changes, or close and try again.</div>
        ) : drafts.length === 0 ? (
          <div style={{ fontSize: 12.5, color: gray500 }}>No money has been received on this sale, so there is no payment method to correct.</div>
        ) : drafts.map((d, i) => {
          const problem = draftError(d)
          const change = describeMethodChange(d)
          const left = d.choice === 'Split' ? splitRemaining(d) : 0
          const payShift = d.shiftId ? shiftsById[d.shiftId] : null
          const selectId = `sale-edit-pay-${i}`
          return (
            <div key={d.paymentId} role='group' aria-labelledby={`${selectId}-title`}
              style={{ border: `1px solid ${problem ? danger : gray100}`, borderRadius: theme.radius.md, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div id={`${selectId}-title`} style={{ fontSize: 13, fontWeight: 800, color: navy }}>{KIND_LABEL[d.kind] || 'Payment'} · {fmt(d.amount)}</div>
                <div style={{ fontSize: 12, color: gray500 }}>{when(d.receivedAt)}{d.staffName ? ` · ${d.staffName}` : ''}</div>
              </div>
              <div style={{ fontSize: 12.5, color: gray600 }}>
                Recorded as <strong style={{ color: navy }}>{allocationText(d.current)}</strong>
                {d.corrected ? <> (corrected from {methodName(d.originalMethod)})</> : null}
                {payShift?.closed_at ? <span style={{ color: warning }}> · its shift has closed</span> : null}
              </div>
              <label htmlFor={selectId} style={{ fontSize: 11.5, fontWeight: 800, color: navy }}>How it was paid</label>
              <select id={selectId} value={d.choice} onChange={(e) => { setDraft(i, chooseMethod(d, e.target.value)); setError('') }}
                aria-describedby={problem ? `${selectId}-error` : undefined} aria-invalid={!!problem}
                style={{ ...input, padding: '9px 10px', minHeight: 40 }}>
                {!d.choice && <option value=''>Not recorded (leave as it is)</option>}
                {correctionChoices(d).map((c) => <option key={c} value={c}>{methodName(c)}</option>)}
              </select>
              {d.choice === 'Split' && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {d.tenders.map((m) => (
                    <label key={m} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: gray500, flex: '1 1 110px' }}>{methodName(m)} (₦)
                      <input type='number' min='0' step='0.01' inputMode='decimal' value={d.split[m]} onChange={(e) => setDraft(i, setSplitAmount(d, m, e.target.value))}
                        aria-label={`${m} part of the ${KIND_LABEL[d.kind] ? KIND_LABEL[d.kind].toLowerCase() : 'payment'} of ${fmt(d.amount)}`}
                        style={{ ...input, padding: '8px 10px' }} />
                    </label>
                  ))}
                  <div aria-live='polite' style={{ flex: '1 1 100%', fontSize: 12, color: left === 0 ? success : danger }}>
                    {left === 0 ? `Adds up to ${fmt(d.amount)}.` : left > 0 ? `${fmt(left)} still to place.` : `${fmt(-left)} too much.`}
                  </div>
                </div>
              )}
              {problem && <div id={`${selectId}-error`} role='alert' style={{ fontSize: 12, color: danger }}>{problem}</div>}
              {!problem && change && <div style={{ fontSize: 12, color: tealDeep, fontWeight: 700 }}>Will be corrected: {change}</div>}
            </div>
          )
        })}
      </Section>

      {/* 5. Reason */}
      <Section id='sale-edit-reason' title='Reason'>
        <Inp id='sale-edit-reason-input' label='Reason for the edit' value={reason} onChange={(v) => { setReason(v); setError('') }}
          placeholder='e.g. Customer paid by transfer, not cash' required maxLength={300}
          helperText='Required. Recorded in the audit trail with your name and the time.' />
      </Section>
    </div>
  )
}

function Section({ id, title, children }) {
  return (
    <section aria-labelledby={id} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <h3 id={id} style={{ margin: 0, fontSize: 12, fontWeight: 800, color: gray500, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{title}</h3>
      {children}
    </section>
  )
}

function ReadOnlyFact({ label, value }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: gray400, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</div>
      <div style={{ color: navy, fontWeight: 600, marginTop: 2, overflowWrap: 'anywhere' }}>{value}</div>
    </div>
  )
}
