// How one order's payment stands: every attempt, what the settlement engine did with it, refunds, the merchant's share
// and any return. Read-only (commerce_order_payment_detail). There is deliberately no "mark as paid": a payment is
// confirmed only by Paystack through the settlement engine, and a refund only by the refund engine.
import { useEffect, useState } from 'react'
import { theme } from '../../../styles/theme'
import { GhostBtn, TealBtn, Textarea } from '../../../components/ui'
import CommerceBadge from './CommerceBadge'
import { formatNaira, LATE_PAYMENT_REASONS, REFUND_CAUSES } from '../services/commerceStatus'

const { gray600, gray500, navy, border, danger } = theme
const when = (d) => (d ? new Date(d).toLocaleString() : 'Not yet')
const h3 = { margin: '0 0 6px', fontSize: 13, fontWeight: 700, color: navy }
const row = { display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', padding: '6px 0', borderBottom: `1px solid ${border}`, fontSize: 12 }

export default function OrderPaymentPanel({ orderId, repo, ordersRepo, showToast, onChanged }) {
  const [state, setState] = useState({ status: 'loading', data: null, error: '' })
  const [deciding, setDeciding] = useState(null) // { id, action }
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)

  async function load() {
    setState((s) => ({ ...s, status: 'loading', error: '' }))
    try {
      const res = await repo.orderDetail(orderId)
      if (!res.available) setState({ status: 'unavailable', data: null, error: '' })
      else setState({ status: 'ready', data: res.data, error: '' })
    } catch (e) {
      setState({ status: 'error', data: null, error: e.message || 'Could not load the payment record.' })
    }
  }
  useEffect(() => { load() }, [orderId])

  async function decide() {
    setBusy(true)
    try {
      await ordersRepo.processReturn(deciding.id, deciding.action, notes.trim() || null)
      showToast(deciding.action === 'approve' ? 'Return approved. The customer is refunded through Paystack.' : 'Return rejected. The customer has been told.', { type: 'success' })
      setDeciding(null); setNotes('')
      await load()
      onChanged?.()
    } catch (e) {
      showToast(e.message || 'Could not record the decision', { type: 'error' })
    }
    setBusy(false)
  }

  if (state.status === 'loading') return <p role='status' style={{ fontSize: 12, color: gray500 }}>Loading the payment record…</p>
  if (state.status === 'unavailable') return <p role='status' style={{ fontSize: 12, color: gray600 }}>The detailed payment record is not available yet (a database update is pending). The payment status above is current. Payments are confirmed by Paystack and cannot be marked as paid by hand.</p>
  if (state.status === 'error') return <p role='alert' style={{ fontSize: 12, color: danger }}>{state.error} <GhostBtn type='button' onClick={load}>Retry</GhostBtn></p>
  const d = state.data
  if (!d) return <p role='status' style={{ fontSize: 12, color: gray600 }}>No payment record was found for this order.</p>

  const late = (d.intents || []).filter((i) => i.status === 'needs_refund' || (i.status === 'refunded' && !i.settled_at))
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <section aria-label='Payment attempts'>
        <h3 style={h3}>Payment attempts</h3>
        {(d.intents || []).length === 0 && (d.attempts || []).length === 0 ? <p style={{ margin: 0, fontSize: 12, color: gray600 }}>The customer has not started a payment.</p> : (
          <div>
            {(d.intents || []).map((i) => (
              <div key={i.reference} style={row}>
                <span><strong>{i.reference}</strong> · started {when(i.created_at)}</span>
                <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>{formatNaira(i.amount_kobo)} <CommerceBadge kind='intent' value={i.status} /></span>
                <span style={{ flexBasis: '100%', color: gray600 }}>
                  {i.settled_at ? `Confirmed by Paystack and applied to this order ${when(i.settled_at)}.` : i.status === 'needs_refund' || (i.status === 'refunded' && !i.settled_at) ? `Arrived but not applied: ${LATE_PAYMENT_REASONS[i.refund_reason] || 'it could not be applied to this order'}. It is refunded to the customer.` : i.status === 'failed' || i.status === 'expired' ? 'No money was taken.' : 'Waiting for Paystack to confirm.'}
                  {i.provider_fee_kobo != null && i.settled_at ? ` Paystack fee ${formatNaira(i.provider_fee_kobo)}.` : ''}
                </span>
              </div>
            ))}
            {(d.attempts || []).filter((a) => !(d.intents || []).some((i) => i.reference === a.reference)).map((a) => (
              <div key={a.reference} style={row}>
                <span><strong>{a.reference}</strong> · {when(a.created_at)}</span>
                <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>{formatNaira(a.amount_kobo)} <CommerceBadge kind='attempt' value={a.status} /></span>
              </div>
            ))}
          </div>
        )}
        {late.length > 0 && <p style={{ margin: '6px 0 0', fontSize: 12, color: gray600 }}>A payment that arrives after an order was cancelled or expired is never applied to it; the settlement engine refunds it.</p>}
      </section>

      <section aria-label='Your share'>
        <h3 style={h3}>Your share</h3>
        {d.credit ? (
          <div style={{ ...row, borderBottom: 0 }}>
            <span>{formatNaira(d.credit.amount_kobo)} after {formatNaira(d.credit.commission_kobo)} commission{d.credit.reversed_kobo ? `, ${formatNaira(d.credit.reversed_kobo)} taken back by refunds` : ''}</span>
            <CommerceBadge kind='credit' value={d.credit.status} />
            <span style={{ flexBasis: '100%', color: gray600 }}>
              {d.credit.status === 'held' ? 'Held until the order is delivered and the return window passes, then moved to your wallet.' : d.credit.status === 'released' ? `Moved to your wallet ${when(d.credit.released_at)}.` : `Reversed ${when(d.credit.reversed_at)}.`}
            </span>
          </div>
        ) : <p style={{ margin: 0, fontSize: 12, color: gray600 }}>{d.order?.payment_status === 'paid' ? 'Your share is recorded when the payment is settled.' : 'Your share is recorded once the customer has paid.'}</p>}
      </section>

      {(d.refunds || []).length > 0 && (
        <section aria-label='Refunds'>
          <h3 style={h3}>Refunds</h3>
          {d.refunds.map((r) => (
            <div key={r.reference} style={row}>
              <span><strong>{REFUND_CAUSES[r.cause] || r.cause}</strong> · {r.reference} · {when(r.created_at)}</span>
              <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>{formatNaira(r.amount_kobo)} <CommerceBadge kind='refund' value={r.status} /></span>
              {(r.failure_reason || r.shortfall_kobo > 0) && (
                <span style={{ flexBasis: '100%', color: gray600 }}>
                  {r.failure_reason ? `Failed: ${r.failure_reason}. CareHub support retries failed refunds.` : ''}
                  {r.shortfall_kobo > 0 ? ` ${formatNaira(r.shortfall_kobo)} could not be recovered from your balance and is taken from future earnings.` : ''}
                </span>
              )}
            </div>
          ))}
        </section>
      )}

      {(d.returns || []).length > 0 && (
        <section aria-label='Returns'>
          <h3 style={h3}>Returns</h3>
          {d.returns.map((x) => (
            <div key={x.id} style={row}>
              <span><strong>{x.reason || 'Return'}</strong> · requested {when(x.requested_at)}{x.description ? ` · ${x.description}` : ''}</span>
              <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>{formatNaira(x.refund_amount_kobo)} <CommerceBadge kind='return' value={x.status} /></span>
              {x.resolution_notes && <span style={{ flexBasis: '100%', color: gray600 }}>Note: {x.resolution_notes}</span>}
              {x.status === 'requested' && (d.can_decide_returns ? (
                deciding?.id === x.id ? (
                  <div style={{ flexBasis: '100%', display: 'grid', gap: 8 }}>
                    <Textarea id={`return-notes-${x.id}`} label={deciding.action === 'approve' ? 'Note to the customer (optional)' : 'Why the return is rejected'} value={notes} onChange={setNotes} rows={2} />
                    <p style={{ margin: 0, fontSize: 12, color: gray600 }}>{deciding.action === 'approve' ? `The customer is refunded up to ${formatNaira(x.refund_amount_kobo)} through Paystack, and the items go back into stock.` : 'The order is marked delivered again and the customer is told.'}</p>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <TealBtn type='button' onClick={decide} disabled={busy}>{busy ? 'Saving…' : deciding.action === 'approve' ? 'Approve return' : 'Reject return'}</TealBtn>
                      <GhostBtn type='button' onClick={() => { setDeciding(null); setNotes('') }} disabled={busy}>Cancel</GhostBtn>
                    </div>
                  </div>
                ) : (
                  <div style={{ flexBasis: '100%', display: 'flex', gap: 8 }}>
                    <TealBtn type='button' onClick={() => setDeciding({ id: x.id, action: 'approve' })}>Approve return</TealBtn>
                    <GhostBtn type='button' onClick={() => setDeciding({ id: x.id, action: 'reject' })}>Reject return</GhostBtn>
                  </div>
                )
              ) : <span style={{ flexBasis: '100%', color: gray600 }}>Only the business owner can approve or reject a return.</span>)}
            </div>
          ))}
        </section>
      )}
      <p style={{ margin: 0, fontSize: 11, color: gray500 }}>Payments are confirmed by Paystack and recorded by CareHub automatically. They cannot be marked as paid by hand.</p>
    </div>
  )
}
