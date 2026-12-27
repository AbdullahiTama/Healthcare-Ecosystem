import { useMemo, useState } from 'react'
import { Modal, GhostBtn, TealBtn } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { fmt } from '../../../lib/utils'
import { businessDate, businessDateOf } from '../../../lib/businessDay'
import { intentKey } from '../../../lib/intentKey'
import { paymentErrorMessage } from '../../../lib/dbErrors'
import { useRecordAccountPayment } from '../../../hooks/queries'
import { repaymentMethods } from '../../pos/paymentMethods'
import { usePayoutMethods, useRepaymentMethods } from '../../pos/usePaymentMethods'
import { toKobo, fromKobo, amountKobo, allocateOldestFirst, validateAccountPayment, RECEIVABLE_METHODS, CREDIT_SALE_METHODS, PAYABLE_METHODS } from '../accountPayments'

const { navy, gray600, gray500, gray400, border, danger, tealDeep, gray50 } = theme
const field = { width: '100%', boxSizing: 'border-box', padding: '9px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13, color: navy, background: 'white' }
const labelStyle = { display: 'block', fontSize: 12, fontWeight: 700, color: gray600, marginBottom: 4 }

/**
 * Record Payment on a customer or supplier account (CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md): one payment, shared over
 * the open transactions the person ticks, with method, date, reference and note. The database applies it in one
 * transaction (record_account_payment) and refuses anything over a balance; this form only helps get it right first.
 *
 * open: [{ id, label, date, balance, kind }]   kind 'credit_sale' limits method and date (till ledger)
 * direction: 'receivable' | 'payable'; partyKey: the account's key; partyName: for the title
 */
export default function AccountPaymentForm({ brandId, direction, partyKey, partyName, open, onPaid, onClose }) {
  const receivable = direction === 'receivable'
  const today = businessDate()
  // One key per intended payment: a retry after a lost answer is recognised by the database and not paid twice.
  const [requestKey, setRequestKey] = useState(() => intentKey(receivable ? 'acct-recv' : 'acct-pay'))
  const [picks, setPicks] = useState({})
  const [lump, setLump] = useState('')
  const [chosenMethod, setMethod] = useState(receivable ? 'Cash' : 'Transfer')
  const [paidOn, setPaidOn] = useState(today)
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const [shownErrors, setShownErrors] = useState([])
  const [serverError, setServerError] = useState('')
  const mutation = useRecordAccountPayment(brandId)

  const hasCreditSale = Object.keys(picks).some((id) => open.find((t) => String(t.id) === String(id))?.kind === 'credit_sale')
  const repayBy = useRepaymentMethods(receivable ? brandId : null)
  const payBy = usePayoutMethods(receivable ? null : brandId)
  const methods = useMemo(() => (receivable ? repaymentMethods(hasCreditSale ? CREDIT_SALE_METHODS : RECEIVABLE_METHODS, repayBy) : repaymentMethods(PAYABLE_METHODS, payBy)),
    [receivable, hasCreditSale, repayBy, payBy])
  // Ticking a credit sale leaves out Cheque and Other (the till ledger does not take them): a method it does not take
  // falls back to the first one it does, shown in the select.
  const method = methods.includes(chosenMethod) ? chosenMethod : methods[0]
  const check = useMemo(() => validateAccountPayment({ open, picks, method, paidOn, today, reference, note, methods, hasCreditSale }),
    [open, picks, method, paidOn, today, reference, note, methods, hasCreditSale])
  const owed = open.reduce((t, x) => t + amountKobo(x.balance), 0)

  function toggle(t) {
    setServerError('')
    setPicks((p) => {
      const next = { ...p }
      if (next[t.id] != null) delete next[t.id]
      else next[t.id] = String(fromKobo(amountKobo(t.balance)))
      return next
    })
  }
  function shareOldestFirst() {
    const k = toKobo(lump)
    if (k == null || k <= 0) { setShownErrors(['Enter the amount received to share it out.']); return }
    const shares = allocateOldestFirst(open, k)
    setPicks(Object.fromEntries(Object.entries(shares).map(([id, kobo]) => [id, String(fromKobo(kobo))])))
    setShownErrors(k > owed ? [`That is ${fmt(fromKobo(k - owed))} more than everything owed; only ${fmt(fromKobo(owed))} was shared out.`] : [])
  }

  async function submit(e) {
    e?.preventDefault()
    setServerError('')
    if (!check.ok) { setShownErrors(check.errors); return }
    setShownErrors([])
    try {
      const result = await mutation.mutateAsync({
        direction, partyKey, allocations: check.allocations, method, paidOn,
        reference: reference.trim() || null, note: note.trim() || null, requestKey,
      })
      setRequestKey(intentKey(receivable ? 'acct-recv' : 'acct-pay'))
      onPaid?.(result)
    } catch (err) {
      console.error('[accounts] payment failed:', err?.message)
      // The key is kept: trying again after a lost answer cannot pay twice.
      setServerError(paymentErrorMessage(err))
    }
  }

  const busy = mutation.isPending
  const total = fromKobo(check.totalKobo)
  return (
    <Modal show onClose={busy ? () => {} : onClose} preventClose={busy} size='lg' title={`Record payment: ${partyName || 'account'}`}
      footer={
        <div style={{ display: 'flex', gap: 8, width: '100%' }}>
          <GhostBtn onClick={onClose} disabled={busy} style={{ flex: 1, padding: 12 }}>Cancel</GhostBtn>
          <TealBtn type='submit' form='account-payment-form' disabled={busy || check.totalKobo <= 0} style={{ flex: 2, padding: 12 }}>
            {busy ? 'Recording…' : check.totalKobo > 0 ? `Record ${fmt(total)}` : 'Record payment'}
          </TealBtn>
        </div>
      }>
      <form id='account-payment-form' onSubmit={submit} noValidate>
        {open.length === 0 ? (
          <p style={{ fontSize: 13, color: gray500 }}>Nothing is owed on this account.</p>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
              <div style={{ flex: '1 1 180px' }}>
                <label htmlFor='acct-lump' style={labelStyle}>{receivable ? 'Amount received' : 'Amount paid'} (optional)</label>
                <input id='acct-lump' inputMode='decimal' value={lump} onChange={(e) => setLump(e.target.value)} placeholder={`Up to ${fmt(fromKobo(owed))}`} style={field} />
              </div>
              <GhostBtn type='button' onClick={shareOldestFirst} disabled={busy} style={{ padding: '9px 12px' }}>Share oldest first</GhostBtn>
            </div>

            <fieldset style={{ border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: 0, margin: '0 0 12px' }}>
              <legend style={{ fontSize: 12, fontWeight: 800, color: navy, padding: '0 6px', marginLeft: 8 }}>Transactions to pay</legend>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 280, overflowY: 'auto' }}>
                {open.map((t) => {
                  const on = picks[t.id] != null
                  const id = `acct-alloc-${t.id}`
                  return (
                    <li key={t.id} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '8px 10px', borderTop: `1px solid ${border}`, background: on ? gray50 : 'white' }}>
                      <input type='checkbox' id={`${id}-pick`} checked={on} onChange={() => toggle(t)} disabled={busy} />
                      <label htmlFor={`${id}-pick`} style={{ flex: '1 1 180px', minWidth: 0, cursor: 'pointer' }}>
                        <span style={{ display: 'block', fontSize: 13, fontWeight: 700, color: navy }}>{t.label}</span>
                        <span style={{ display: 'block', fontSize: 11.5, color: gray500 }}>{businessDateOf(t.date) || '—'} · balance {fmt(t.balance)}</span>
                      </label>
                      <input id={id} aria-label={`Amount for ${t.label}`} inputMode='decimal' disabled={!on || busy} value={on ? picks[t.id] : ''}
                        onChange={(e) => { const v = e.target.value; setPicks((p) => ({ ...p, [t.id]: v })) }}
                        style={{ ...field, width: 130, textAlign: 'right' }} />
                    </li>
                  )
                })}
              </ul>
            </fieldset>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 10, marginBottom: 10 }}>
              <div>
                <label htmlFor='acct-method' style={labelStyle}>Method</label>
                <select id='acct-method' value={method} onChange={(e) => setMethod(e.target.value)} disabled={busy} style={field}>
                  {methods.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor='acct-date' style={labelStyle}>Date paid</label>
                <input id='acct-date' type='date' value={paidOn} max={today} onChange={(e) => setPaidOn(e.target.value)} disabled={busy} style={field} />
              </div>
              <div>
                <label htmlFor='acct-ref' style={labelStyle}>Reference (optional)</label>
                <input id='acct-ref' value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} placeholder='Transfer ref, cheque no.' disabled={busy} style={field} />
              </div>
            </div>
            <div style={{ marginBottom: 10 }}>
              <label htmlFor='acct-note' style={labelStyle}>Note (optional)</label>
              <textarea id='acct-note' value={note} maxLength={300} rows={2} onChange={(e) => setNote(e.target.value)} disabled={busy} style={{ ...field, resize: 'vertical' }} />
            </div>
            {hasCreditSale && receivable && (
              <p style={{ fontSize: 11.5, color: gray500, margin: '0 0 8px' }}>Credit sales are paid into the till by {repayBy.length ? 'Cash, Transfer, POS or one of your own methods' : 'Cash, Transfer or POS'}, on the day the money is received.</p>
            )}
            <div aria-live='polite' style={{ fontSize: 13, color: gray600, marginBottom: 6 }}>
              {check.totalKobo > 0 ? <>Total <strong style={{ color: tealDeep }}>{fmt(total)}</strong> across {check.allocations.length} transaction{check.allocations.length === 1 ? '' : 's'}</> : <span style={{ color: gray400 }}>Tick the transactions this payment covers.</span>}
            </div>
          </>
        )}
        {(shownErrors.length > 0 || serverError) && (
          <div role='alert' style={{ fontSize: 12.5, color: danger, lineHeight: 1.5 }}>
            {serverError && <div>{serverError}</div>}
            {shownErrors.map((m) => <div key={m}>{m}</div>)}
          </div>
        )}
      </form>
    </Modal>
  )
}
