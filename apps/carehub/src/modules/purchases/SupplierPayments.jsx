import { useState } from 'react'
import { Modal, Textarea, GhostBtn, RedBtn } from '../../components/ui'
import RecordPaymentForm from '../../components/payments/RecordPaymentForm'
import PaymentHistory from '../../components/payments/PaymentHistory'
import { usePurchasePayments, useRecordPurchasePayment, useReversePurchasePayment } from '../../hooks/queries'
import { paymentErrorMessage, refusalMessage, isMissingObject } from '../../lib/dbErrors'
import { businessDate } from '../../lib/businessDay'
import { fmt } from '../../lib/utils'
import { repaymentMethods } from '../pos/paymentMethods'
import { usePayoutMethods } from '../pos/usePaymentMethods'
import { intentKey } from '../../lib/intentKey'
import { theme } from '../../styles/theme'

const { navy, gray500, gray600, gray100, border, tealDeep, tealMist, danger, success } = theme
export const SUPPLIER_METHODS = ['Transfer', 'Cash', 'Cheque', 'POS', 'Other']

// The Purchases list's payment filter: the same three states purchaseStatus shows, as get_purchases_page takes them
// (purchase_payment_status, carehub_20270412, applies the same rule in the database).
export const PURCHASE_PAYMENT_FILTERS = [['paid', 'Paid'], ['partial', 'Partially paid'], ['unpaid', 'Unpaid']]

// Paid, part paid or unpaid. Since carehub_20270420 the database derives it from the payment transactions
// themselves (reversed and failed payments excluded) and sends it as `payment_status`; before that it is read from the
// purchase's own figures ('partial' is set by record_purchase_payment), as purchase_payment_status does.
const STATUS = { paid: { label: 'Paid', type: 'green' }, partial: { label: 'Part paid', type: 'blue' }, unpaid: { label: 'Unpaid', type: 'amber' } }
export function purchaseStatus(p) {
  if (STATUS[p?.payment_status]) return STATUS[p.payment_status]
  const bal = Number(p?.balance) || 0
  if (bal <= 0 || p?.status === 'paid') return STATUS.paid
  if ((Number(p?.amount_paid) || 0) > 0 || p?.status === 'partial') return STATUS.partial
  return STATUS.unpaid
}

// Total, paid and outstanding for a purchase: the payment-derived figures where the database sends them
// (carehub_20270420), else the purchase's stored ones. Display only: the database checks every amount again.
export function purchaseMoney(p) {
  const total = Number(p?.total_cost) || 0
  const paid = Number(p?.paid_valid ?? p?.amount_paid) || 0
  const balance = Number(p?.outstanding ?? p?.balance) || 0
  return { total, paid, balance }
}

// A fresh reference for one payment being recorded or reversed: the same reference sent again (a second tap, a retry
// after a lost answer) returns what was already recorded instead of recording it twice.
export const newPaymentRequestKey = (prefix = 'pay') => intentKey(prefix)

// A payment that can still be reversed or marked failed: a real payment (not a correction or a reversal) that is
// valid. Rows from a database without carehub_20270420 carry no status and are never offered.
export const PAYMENT_KINDS = ['payment', 'at_purchase', 'before_history']
export const canBeReversed = (p) => PAYMENT_KINDS.includes(p?.kind) && p?.status === 'valid'

// The hook that records a supplier payment, with the toast and logging every
// screen wants. Throws a user-facing message for the form to show.
function useSupplierPayment(brand, staffName, showToast, onPaid) {
  const mutation = useRecordPurchasePayment(brand?.id)
  return async (purchase, { amount, method, paidOn, note, reference = null, requestKey = null }) => {
    try {
      // record_purchase_payment is the only way a payment is recorded: since
      // carehub_20261229 a direct update of a purchase is refused, so the old
      // "mark paid in full" fallback for databases without it is gone.
      const r = await mutation.mutateAsync({ purchaseId: purchase.id, amount, method, paidOn, note, staffName: staffName || null, reference, requestKey })
      if (r?.replayed) {
        showToast(`This payment was already recorded (${fmt(r.amount)} to ${purchase.supplier_name}). Nothing was added twice.`, { type: 'info' })
      } else {
        showToast(r.balance > 0
          ? `${fmt(amount)} paid to ${purchase.supplier_name}. ${fmt(r.balance)} still owed on this purchase.`
          : `Purchase from ${purchase.supplier_name} is now fully paid.`, { type: 'success' })
      }
      console.info('[purchases] supplier payment recorded', { purchase: purchase.id, amount, balance: r.balance, replayed: !!r?.replayed })
      onPaid?.(r)
      return r
    } catch (e) {
      console.error('[purchases] supplier payment failed:', e)
      throw new Error(paymentErrorMessage(e))
    }
  }
}

// "Record payment" for one purchase: what is owed, the form, and its history. `canReverse` (Owner, or Edit
// purchases) offers "Reverse or mark failed" on each valid payment; the database checks the same permission.
export function PurchasePaymentModal({ brand, purchase, staffName, showToast, onClose, onPaid, canReverse = false }) {
  const pay = useSupplierPayment(brand, staffName, showToast, onPaid)
  const history = usePurchasePayments(brand?.id, purchase ? { purchaseId: purchase.id } : null)
  // Kept until the payment is recorded, so a retry after a lost answer is the same payment.
  const [requestKey, setRequestKey] = useState(() => newPaymentRequestKey())
  const [reversing, setReversing] = useState(null)
  const ownMethods = usePayoutMethods(purchase ? brand?.id : null)
  if (!purchase) return null
  const { total, paid, balance: bal } = purchaseMoney(purchase)
  return (
    <Modal show onClose={onClose} title={`Pay ${purchase.supplier_name}`}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ fontSize: 13, color: gray600 }}>{purchase.product_name || 'Purchase'}{purchase.supply_date ? ' · supplied ' + purchase.supply_date : ''}</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
          <Figure label='Total' value={fmt(total)} />
          <Figure label='Paid' value={fmt(paid)} color={success} />
          <Figure label='Balance' value={fmt(bal)} color={bal > 0 ? danger : success} />
        </div>
        {reversing ? (
          <ReversePaymentForm brand={brand} payment={reversing} supplierName={purchase.supplier_name} staffName={staffName} showToast={showToast}
            onDone={(r) => { setReversing(null); onPaid?.(r); onClose() }} onCancel={() => setReversing(null)} />
        ) : bal > 0 ? (
          <RecordPaymentForm idPrefix={`purchase-${purchase.id}`} balance={bal} methods={repaymentMethods(SUPPLIER_METHODS, ownMethods)} defaultMethod='Transfer'
            showDate showReference showNote today={businessDate()} submitLabel='Record payment'
            onSubmit={async (p) => { await pay(purchase, { ...p, requestKey }); setRequestKey(newPaymentRequestKey()); onClose() }} />
        ) : (
          <div role='status' style={{ fontSize: 13, color: success, fontWeight: 700 }}>This purchase is fully paid.</div>
        )}
        <section aria-label='Payments on this purchase'>
          <div style={{ fontWeight: 800, fontSize: 13, color: navy, marginBottom: 8 }}>Payments on this purchase</div>
          <PaymentHistory payments={history.data} loading={history.isLoading} onRetry={() => history.refetch()}
            unavailable={history.isError && isMissingObject(history.error)} error={history.isError && !isMissingObject(history.error)}
            renderAction={canReverse && !reversing ? (p) => (canBeReversed(p) ? (
              <button type='button' onClick={() => setReversing(p)} aria-label={`Reverse or mark failed: ${fmt(p.amount)} paid ${p.paid_on || ''}`.trim()}
                style={{ background: 'none', border: 'none', padding: 0, color: tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer', textDecoration: 'underline', minHeight: 24 }}>
                Reverse or mark failed
              </button>
            ) : null) : undefined} />
        </section>
      </div>
    </Modal>
  )
}

const OUTCOMES = [
  ['failed', 'Failed', 'The transfer or cheque did not go through.'],
  ['reversed', 'Reversed', 'The money came back, or it was recorded by mistake.'],
]

// Marking one payment reversed or failed. Nothing is overwritten: the payment stays in the history marked as such, a
// reversal entry takes it back out, the purchase owes the amount again and the reason is kept (audit log too).
export function ReversePaymentForm({ payment, supplierName, staffName, showToast, onDone, onCancel }) {
  const mutation = useReversePurchasePayment()
  const [outcome, setOutcome] = useState('failed')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  // One reference for this change: pressing again after a lost answer is the same change, never a second reversal.
  const [requestKey] = useState(() => newPaymentRequestKey('rev'))
  const amount = Number(payment.amount) || 0

  async function submit(e) {
    e?.preventDefault?.()
    const why = reason.trim()
    if (why.length < 3) { setError('Say why, in a few words (at least 3 characters).'); return }
    setError('')
    setSaving(true)
    try {
      const r = await mutation.mutateAsync({ paymentId: payment.id, reason: why, outcome, requestKey, staffName: staffName || null })
      const total = Number(r?.amount) || amount
      showToast(r?.replayed
        ? 'This change was already saved. Nothing was reversed twice.'
        : `${fmt(total)} to ${supplierName || 'the supplier'} marked ${r?.outcome || outcome}. It is owed again.`, { type: r?.replayed ? 'info' : 'success' })
      console.info('[purchases] supplier payment ' + (r?.outcome || outcome), { payment: payment.id, amount: total, replayed: !!r?.replayed })
      onDone?.(r)
    } catch (err) {
      console.error('[purchases] payment reversal failed:', err)
      setError(isMissingObject(err) ? 'Reversing a payment becomes available once the latest database update is applied.'
        : refusalMessage(err, "We couldn't change the payment. Check your connection and try again."))
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate aria-label='Reverse or mark a payment failed'
      style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 14, borderRadius: theme.radius.md, border: `1px solid ${border}` }}>
      <div style={{ fontSize: 13, color: navy }}>
        <strong>{fmt(amount)}</strong> paid{payment.paid_on ? ' on ' + payment.paid_on : ''}{payment.method ? ' by ' + payment.method : ''}{payment.reference ? ' (ref ' + payment.reference + ')' : ''}
      </div>
      {payment.allocation_id && (
        <div style={{ fontSize: 12, color: gray600 }}>This was one payment to the supplier across several purchases. All of it is reversed together.</div>
      )}
      <div role='radiogroup' aria-label='What happened to this payment' style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {OUTCOMES.map(([v, label, hint]) => (
          <button key={v} type='button' role='radio' aria-checked={outcome === v} onClick={() => setOutcome(v)}
            style={{ flex: '1 1 160px', minHeight: 40, padding: '8px 10px', textAlign: 'left', borderRadius: theme.radius.md, fontSize: 12.5, cursor: 'pointer',
              border: `1px solid ${outcome === v ? tealDeep : border}`, background: outcome === v ? tealMist : 'white', color: outcome === v ? tealDeep : gray600 }}>
            <span style={{ display: 'block', fontWeight: 800 }}>{label}</span>
            <span style={{ display: 'block', fontSize: 11.5, color: gray500 }}>{hint}</span>
          </button>
        ))}
      </div>
      <Textarea id={`reverse-${payment.id}-reason`} label='Why? *' value={reason} onChange={(v) => { setReason(v); if (error) setError('') }}
        maxLength={300} rows={2} placeholder='e.g. cheque 0012 returned unpaid' error={error || undefined} />
      <div style={{ fontSize: 12, color: gray500 }}>The payment stays in the history, marked {outcome}. The purchase owes {fmt(amount)} again.</div>
      <div style={{ display: 'flex', gap: 8 }}>
        <GhostBtn type='button' onClick={onCancel} disabled={saving}>Keep the payment</GhostBtn>
        <RedBtn type='submit' disabled={saving} aria-busy={saving} style={{ flex: 1, minHeight: 40 }}>{saving ? 'Saving…' : `Mark ${outcome}`}</RedBtn>
      </div>
    </form>
  )
}

export function Figure({ label, value, color = navy }) {
  return (
    <div style={{ padding: '10px 12px', borderRadius: theme.radius.md, background: gray100 }}>
      <div style={{ fontSize: 11, color: gray500, fontWeight: 700 }}>{label}</div>
      <div style={{ fontSize: 15, fontWeight: 900, color }}>{value}</div>
    </div>
  )
}
