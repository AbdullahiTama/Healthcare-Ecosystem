// One online order: what was bought and by whom, how the payment stands, preparing and handing it over, its timeline
// and messages. Payment and fulfilment are separate: the payment is confirmed by Paystack and the settlement engine,
// fulfilment is moved on here through update_shop_order_status, and every change is checked by the database (the
// shop_orders permission trigger refuses a team member without "Manage online orders").
import { useState } from 'react'
import { theme } from '../../../styles/theme'
import { Modal, TealBtn, GhostBtn, RedBtn, Textarea, ConfirmDialog } from '../../../components/ui'
import CommerceBadge from './CommerceBadge'
import OrderPaymentPanel from './OrderPaymentPanel'
import VendorTrackingPanel from '../VendorTrackingPanel'
import QuoteDeliveryForm from '../QuoteDeliveryForm'
import { orderChannelLabel, orderChannel } from '../services/orderChannels'
import { orderState, fulfilmentLabel, formatNaira, statusInfo } from '../services/commerceStatus'

const { gray600, gray500, navy, border, bg, tealMist, tealDeep } = theme
const h3 = { margin: '0 0 8px', fontSize: 14, fontWeight: 700, color: navy }
const section = { borderTop: `1px solid ${border}`, paddingTop: 12 }
const line = { display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, padding: '3px 0' }

// The next fulfilment step for an order, as the vendor flow allows it (a pickup order is finished when collected).
export function nextSteps(order) {
  const s = order?.status
  const pickup = order?.delivery_preference === 'pickup'
  if (s === 'paid') return [{ to: 'accepted', label: 'Accept', note: 'Accepted by vendor', done: 'Order accepted' }]
  if (s === 'accepted') return [{ to: 'processing', label: 'Start preparing', note: null, done: 'Marked as preparing' }]
  if (s === 'processing') return [{ to: 'ready_for_pickup', label: pickup ? 'Ready for pickup' : 'Ready to dispatch', note: null, done: 'Marked ready' }]
  if (s === 'ready_for_pickup' && pickup) return [{ to: 'delivered', label: 'Collected by Customer', note: 'Collected by customer', done: 'Marked as collected' }]
  if (s === 'ready_for_pickup') return [{ to: 'in_transit', label: 'In Transit', note: null, done: 'Marked in transit' }]
  if (s === 'in_transit') return [{ to: 'delivered', label: 'Delivered', note: null, done: 'Marked delivered' }]
  return []
}

// Cancelling is offered until the order is handed over; a paid order is refunded by the refund engine.
export const canCancel = (order) => ['pending_payment', 'delivery_quote_pending', 'paid', 'accepted', 'processing', 'ready_for_pickup'].includes(order?.status)

export default function OrderDrawer({ order, detail, ordersRepo, paymentsRepo, showToast, onClose, onChanged, onQuote }) {
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState('')
  const [cancelOpen, setCancelOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [paymentKey, setPaymentKey] = useState(0)
  const o = detail || order

  async function run(key, action, success) {
    setBusy(key)
    try {
      await action()
      showToast(success, { type: 'success' })
      await onChanged()
      setPaymentKey((k) => k + 1)
    } catch (e) {
      showToast(e.message || 'Could not update this order', { type: 'error' })
    }
    setBusy('')
  }

  async function cancel() {
    setBusy('cancel')
    try {
      const outcome = await ordersRepo.cancelOrder(o.id, reason.trim() || 'Cancelled by the business')
      if (outcome === 'not_found') showToast('This order could not be found.', { type: 'error' })
      else if (typeof outcome === 'string' && outcome.startsWith('already_')) showToast(`This order is already ${statusInfo('fulfilment', outcome.slice(8)).label.toLowerCase()}.`, { type: 'warning' })
      else showToast(o.payment_status === 'paid' ? 'Order cancelled. The customer is refunded through Paystack.' : 'Order cancelled.', { type: 'success' })
      setCancelOpen(false); setReason('')
      await onChanged()
      setPaymentKey((k) => k + 1)
    } catch (e) {
      showToast(e.message || 'Could not cancel this order', { type: 'error' })
    }
    setBusy('')
  }

  async function send() {
    const text = message.trim()
    if (!text) return
    setBusy('message')
    try {
      await ordersRepo.sendMessage(o.id, text)
      setMessage('')
      await onChanged()
    } catch (e) { showToast(e.message || 'Could not send the message', { type: 'error' }) }
    setBusy('')
  }

  return (
    <Modal show onClose={onClose} variant='drawer' size='lg' title={`Order ${o.order_ref || ''}`.trim()}
      footer={(
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          {detail && canCancel(detail) ? <RedBtn type='button' onClick={() => setCancelOpen(true)} disabled={!!busy}>Cancel order</RedBtn> : <span />}
          <GhostBtn type='button' onClick={onClose}>Close</GhostBtn>
        </div>
      )}>
      {!detail ? <p role='status' style={{ fontSize: 13, color: gray500 }}>Loading order…</p> : (
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <CommerceBadge kind='order' value={orderState(o)} />
            <CommerceBadge kind='payment' value={o.payment_status} />
            <CommerceBadge kind='fulfilment' value={o.status} label={fulfilmentLabel(o)} />
          </div>

          <section aria-label='Order summary' style={{ fontSize: 12, color: gray600, display: 'grid', gap: 2 }}>
            <div><b>Ordered on:</b> {orderChannelLabel(o)}{orderChannel(o) === 'business_website' ? ' (checkout on CareFind)' : ''}</div>
            <div><b>Placed:</b> {new Date(o.created_at).toLocaleString()}</div>
            <div><b>Customer:</b> {o.customer_name || 'Customer'}{o.delivery_phone ? ` · ${o.delivery_phone}` : ''}{o.delivery_email ? ` · ${o.delivery_email}` : ''}{o.customer_id == null && orderChannel(o) === 'business_website' ? ' · Guest (no CareFind account): contact them by phone or email' : ''}</div>
            <div><b>{o.delivery_preference === 'pickup' ? 'Pickup' : 'Delivery to'}:</b> {[o.delivery_address, o.delivery_city, o.delivery_state].filter(Boolean).join(', ')}{o.distance_km != null ? ` · ${o.distance_km} km` : ''}</div>
            {o.delivery_instructions && <div><b>Instructions:</b> {o.delivery_instructions}</div>}
          </section>

          <section aria-label='Items' style={section}>
            <h3 style={h3}>Items</h3>
            {(o.items || []).map((it) => (
              <div key={it.id} style={line}><span>{it.product_name} × {it.quantity}</span><span>{formatNaira(it.unit_price_kobo)} each · {formatNaira(it.line_total_kobo)}</span></div>
            ))}
            <div style={{ ...line, marginTop: 6 }}><span>Subtotal</span><span>{formatNaira(o.subtotal_kobo)}</span></div>
            {o.discount_kobo > 0 && <div style={line}><span>Discount</span><span>−{formatNaira(o.discount_kobo)}</span></div>}
            <div style={line}><span>Fulfilment fee (paid by the customer)</span><span>{formatNaira(o.fulfilment_kobo)}</span></div>
            <div style={line}><span>Delivery</span><span>{o.delivery_kobo === 0 && o.is_approved_city === false ? 'Waiting for your quote' : formatNaira(o.delivery_kobo)}</span></div>
            <div style={{ ...line, fontWeight: 800, color: tealDeep, fontSize: 13, borderTop: `1px solid ${border}`, paddingTop: 6 }}><span>Total</span><span>{formatNaira(o.total_kobo)}</span></div>
            <p style={{ margin: '4px 0 0', fontSize: 11, color: gray500 }}>Commission {formatNaira(o.commission_kobo)} is deducted from your share. Prices are the ones the customer paid.</p>
          </section>

          <section aria-label='Payment' style={section}>
            <h3 style={h3}>Payment</h3>
            <OrderPaymentPanel key={paymentKey} orderId={o.id} repo={paymentsRepo} ordersRepo={ordersRepo} showToast={showToast} onChanged={onChanged} />
          </section>

          <section aria-label='Fulfilment' style={section}>
            <h3 style={h3}>Fulfilment</h3>
            {o.payment_status !== 'paid' && !['delivery_quote_pending'].includes(o.status) && <p style={{ margin: '0 0 8px', fontSize: 12, color: gray600 }}>Prepare the order once the payment shows Paid.</p>}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {nextSteps(o).map((step) => (
                <TealBtn key={step.to} type='button' disabled={!!busy} onClick={() => run(step.to, () => ordersRepo.updateStatus(o.id, step.to, step.note), step.done)}>
                  {busy === step.to ? 'Saving…' : step.label}
                </TealBtn>
              ))}
              {o.status === 'delivery_quote_pending' && <QuoteDeliveryForm key={o.id} order={o} onSubmit={onQuote} />}
            </div>
          </section>

          <VendorTrackingPanel order={o} showToast={showToast} onStatusUpdate={onChanged} />

          <section aria-label='Timeline' style={section}>
            <h3 style={h3}>Timeline</h3>
            {(o.history || []).length === 0 ? <p style={{ margin: 0, fontSize: 12, color: gray600 }}>No changes recorded yet.</p> : (
              <ol style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
                {o.history.map((h) => (
                  <li key={h.id} style={{ fontSize: 12, color: gray600 }}>
                    <time dateTime={h.created_at}>{new Date(h.created_at).toLocaleString()}</time> · <b style={{ color: navy }}>{statusInfo('fulfilment', h.to_status).label}</b>{h.note ? ` · ${h.note}` : ''}
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section aria-label='Messages' style={section}>
            <h3 style={h3}>Messages with CareFind</h3>
            <div style={{ maxHeight: 180, overflowY: 'auto', border: `1px solid ${border}`, borderRadius: 8, padding: 8, background: bg, display: 'grid', gap: 6 }}>
              {(o.messages || []).length === 0 ? <p style={{ margin: 0, fontSize: 12, color: gray500, textAlign: 'center' }}>No messages yet. Instructions from CareFind appear here.</p> : o.messages.map((m) => (
                <div key={m.id} style={{ fontSize: 12, background: m.sender_role === 'vendor' ? tealMist : '#fff', border: `1px solid ${border}`, borderRadius: 6, padding: '6px 8px' }}>
                  <b style={{ color: navy }}>{m.sender_role === 'vendor' ? 'You' : m.sender_role}</b> · {new Date(m.created_at).toLocaleString()}
                  <div style={{ color: gray600 }}>{m.message}</div>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <input aria-label='Message to CareFind about this order' value={message} onChange={(e) => setMessage(e.target.value)} placeholder='Fulfilment information for CareFind'
                style={{ flex: 1, minWidth: 0, border: `1px solid ${border}`, borderRadius: 8, padding: '8px 10px', fontSize: 13 }} />
              <TealBtn type='button' onClick={send} disabled={busy === 'message' || !message.trim()}>Send</TealBtn>
            </div>
          </section>
        </div>
      )}
      {cancelOpen && (
        <ConfirmDialog show title={`Cancel order ${o.order_ref}?`} confirmLabel='Cancel order' busy={busy === 'cancel'} onClose={() => setCancelOpen(false)} onConfirm={cancel}
          consequence={(
            <div style={{ display: 'grid', gap: 8 }}>
              <span>{o.payment_status === 'paid' ? `The customer is refunded ${formatNaira(o.total_kobo)} through Paystack and the items go back into stock.` : 'The customer is told and the items go back into stock.'} This cannot be undone.</span>
              <Textarea id='cancel-reason' label='Reason (sent to the customer)' value={reason} onChange={setReason} rows={2} />
            </div>
          )} />
      )}
    </Modal>
  )
}
