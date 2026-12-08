// One shop order in full: items, money, status history, tracking and messages, plus the fulfilment moves an admin may
// make. Only forward fulfilment moves on a paid order are offered (lib/orderFulfilment.js), the same rule the server
// enforces; payment, refund and cancellation are not set from here.
import { useState } from 'react'
import { Button, ErrorState, Loading, Modal, StatusBadge } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'
import { useAdmin } from '../AdminContext.jsx'
import { FULFILMENT_LABELS, nextFulfilmentSteps } from '../lib/orderFulfilment.js'

const kobo = (v) => `₦${(Number(v || 0) / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
const words = (s) => String(s || '').replace(/_/g, ' ')
const when = (d) => (d ? new Date(d).toLocaleString() : 'Not set')

function Row({ label, children }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderBottom: `1px solid ${theme.hairline}`, fontSize: 13 }}>
      <dt style={{ color: theme.textLight }}>{label}</dt>
      <dd style={{ margin: 0, color: theme.textDark, fontWeight: 600, textAlign: 'right', overflowWrap: 'anywhere' }}>{children}</dd>
    </div>
  )
}

function Heading({ children }) {
  return <h3 style={{ margin: '20px 0 8px', fontSize: 12, fontWeight: 800, color: theme.textLight, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{children}</h3>
}

export default function OrderDetailDrawer({ orderId, onClose }) {
  const { canDo, confirm } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [note, setNote] = useState('')
  const { data, isLoading, error, refetch } = useAdminQuery('get_shop_order_detail', { orderId }, { enabled: Boolean(orderId) })
  const order = data?.data
  const steps = order && canDo('admin_update_shop_order_status') ? nextFulfilmentSteps(order) : []

  async function advance(to) {
    const ok = await confirm({
      title: `Mark order ${order.order_ref} as ${FULFILMENT_LABELS[to].toLowerCase()}?`,
      consequence: `The customer and the vendor are notified that the order is now ${FULFILMENT_LABELS[to].toLowerCase()}. An order cannot be moved back.`,
      confirmLabel: `Mark ${FULFILMENT_LABELS[to].toLowerCase()}`,
      danger: false,
    })
    if (!ok) return
    const result = await run('admin_update_shop_order_status', { orderId, status: to, note: note.trim() || undefined }, {
      success: `Order ${order.order_ref} is now ${FULFILMENT_LABELS[to].toLowerCase()}.`,
      invalidate: ['get_shop_order_detail', 'get_dashboard_summary'],
    })
    if (result) setNote('')
  }

  return (
    <Modal show={Boolean(orderId)} onClose={onClose} variant="drawer" title={order ? `Order ${order.order_ref}` : 'Order'}>
      {isLoading && <Loading text="Loading the order…" />}
      {error && <ErrorState message={`The order could not be loaded. ${error.message}`} onRetry={() => refetch()} />}
      {order && (
        <div>
          <dl style={{ margin: 0 }}>
            <Row label="Status"><StatusBadge status={order.status} /> <span style={{ marginLeft: 6 }}>{words(order.status)}</span></Row>
            <Row label="Payment">{words(order.payment_status) || 'Not set'}</Row>
            <Row label="Payment reference">{order.payment_reference || order.paystack_reference || 'Not set'}</Row>
            <Row label="Placed">{when(order.created_at)}</Row>
            <Row label="Customer">{order.customer?.full_name || order.customer?.display_name || order.customer_name || 'Not set'}</Row>
            <Row label="Vendor">{order.businesses?.name || 'Not set'}</Row>
            <Row label="Delivery">{words(order.delivery_preference) || 'Not set'}{order.delivery_city ? ` · ${order.delivery_city}${order.delivery_state ? `, ${order.delivery_state}` : ''}` : ''}</Row>
            {order.shop_pickup_stations && <Row label="Pickup station">{order.shop_pickup_stations.name}</Row>}
          </dl>

          <Heading>Items</Heading>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {(order.shop_order_items || []).map((item) => (
              <li key={item.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderBottom: `1px solid ${theme.hairline}`, fontSize: 13 }}>
                <span>{item.quantity} × {item.product_name || 'Item'}</span>
                <span style={{ fontWeight: 700 }}>{kobo(item.line_total_kobo)}</span>
              </li>
            ))}
            {!(order.shop_order_items || []).length && <li style={{ fontSize: 13, color: theme.textLight }}>No items recorded.</li>}
          </ul>
          <dl style={{ margin: '8px 0 0' }}>
            {order.subtotal_kobo != null && <Row label="Subtotal">{kobo(order.subtotal_kobo)}</Row>}
            {order.delivery_kobo != null && <Row label="Delivery">{kobo(order.delivery_kobo)}</Row>}
            {Number(order.discount_kobo) > 0 && <Row label="Discount">−{kobo(order.discount_kobo)}</Row>}
            <Row label="Total">{kobo(order.total_kobo)}</Row>
            {order.commission_kobo != null && <Row label="CareFind commission">{kobo(order.commission_kobo)}</Row>}
          </dl>

          {steps.length > 0 && (
            <>
              <Heading>Move forward</Heading>
              <label htmlFor="order-note" style={{ display: 'block', fontSize: 12, fontWeight: 700, color: theme.textMid, marginBottom: 4 }}>Note for the history (optional)</label>
              <input id="order-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} style={{ width: '100%', minHeight: 44, padding: '0 12px', borderRadius: 10, border: `1px solid ${theme.border}`, boxSizing: 'border-box', marginBottom: 10, fontSize: 13 }} />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {steps.map((to) => (
                  <Button key={to} variant="secondary" disabled={Boolean(pending)} onClick={() => advance(to)}>{FULFILMENT_LABELS[to]}</Button>
                ))}
              </div>
            </>
          )}
          {order.payment_status !== 'paid' && (
            <p style={{ fontSize: 12.5, color: theme.textLight, marginTop: 16 }}>This order is not paid, so it cannot be moved through fulfilment.</p>
          )}

          <Heading>Status history</Heading>
          <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: theme.textMid }}>
            {[...(order.shop_order_status_history || [])].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).map((h) => (
              <li key={h.id} style={{ marginBottom: 6 }}>
                <strong style={{ color: theme.textDark }}>{words(h.to_status)}</strong> · {when(h.created_at)}{h.note ? ` · ${h.note}` : ''}
              </li>
            ))}
            {!(order.shop_order_status_history || []).length && <li>No status changes recorded.</li>}
          </ol>

          {(order.messages || []).length > 0 && (
            <>
              <Heading>Messages</Heading>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {order.messages.map((m) => (
                  <li key={m.id} style={{ padding: '8px 0', borderBottom: `1px solid ${theme.hairline}`, fontSize: 13 }}>
                    <div style={{ fontWeight: 700, color: theme.textDark }}>{m.sender_name || words(m.sender_role) || 'Participant'} <span style={{ fontWeight: 400, color: theme.textLight }}>· {when(m.created_at)}</span></div>
                    <div style={{ color: theme.textMid, whiteSpace: 'pre-wrap' }}>{m.message}</div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </Modal>
  )
}
