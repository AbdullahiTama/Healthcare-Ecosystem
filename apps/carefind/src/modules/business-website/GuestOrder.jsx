// A business website guest's order page: /order-success/<reference> (carehub_20270415). Opened with the order's reference and
// the email it was placed with (remembered on this device, or typed). Coming back from Paystack (?reference=<payment>), the
// payment is verified and settled on the SERVER; this page only shows what the server says. Returning here never marks an order
// paid.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom'
import { formatKobo } from '../shop/orderConstants'
import { guestOrderService, recallGuestEmail, rememberGuestOrder } from './guestOrderService'
import { useSiteMeta } from './siteMeta'

const STATUS = {
  pending_payment: ['Awaiting payment', 'Your order is reserved. Pay to confirm it.'],
  delivery_quote_pending: ['Waiting for the delivery quote', 'The shop will quote the delivery fee. Come back to this page to pay once it is quoted.'],
  paid: ['Payment confirmed', 'Thank you. The shop has your order and will prepare it.'],
  accepted: ['Order accepted', 'The shop has accepted your order.'],
  processing: ['Being prepared', 'The shop is preparing your order.'],
  packed: ['Packed', 'Your order is packed.'],
  ready_for_pickup: ['Ready for pickup', 'Your order is ready to collect.'],
  at_pickup_station: ['Ready for pickup', 'Your order is ready to collect.'],
  in_transit: ['On its way', 'Your order has been dispatched.'],
  delivered: ['Delivered', 'Your order has been delivered.'],
  cancelled: ['Cancelled', 'This order was cancelled. If you paid, your refund is processed to your card.'],
  rejected: ['Cancelled', 'The shop could not fulfil this order. If you paid, your refund is processed to your card.'],
  refunded: ['Refunded', 'This order was refunded.'],
  refund_requested: ['Refund requested', 'A refund for this order is being processed.'],
}
const REF = /^WO-[A-F0-9]{20}$/
const POLL_MS = 4000
const POLLS = 6

export default function GuestOrder({ service = guestOrderService, pollMs = POLL_MS }) {
  const { site, channel } = useOutletContext()
  const { reference: rawRef = '' } = useParams()
  const reference = rawRef.toUpperCase()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const paymentReference = params.get('reference') || params.get('trxref') || ''
  const [email, setEmail] = useState(() => location.state?.email || recallGuestEmail(site.slug, reference))
  const [typed, setTyped] = useState('')
  const [state, setState] = useState({ status: email ? 'loading' : 'ask', order: null, error: '' })
  const [paying, setPaying] = useState(false)
  const [payError, setPayError] = useState('')
  const polls = useRef(0)
  // the payment the buyer came back with (kept after the address is cleaned)
  const returnedWith = useRef(paymentReference)

  useSiteMeta({ site, content: site.content, title: 'Your order', noindex: true })

  const load = useCallback(async ({ verify = false } = {}) => {
    try {
      const out = await service.openOrder({ reference, email, ...(verify && returnedWith.current ? { action: 'verify', paymentReference: returnedWith.current } : {}) })
      setState({ status: 'ready', order: out.order, error: '' })
      rememberGuestOrder(site.slug, { reference, email, orderRef: out.order.order_ref })
      return out.order
    } catch (err) {
      setState({ status: err.status === 404 ? 'ask' : 'error', order: null, error: err.status === 404 ? 'We could not find an order with that reference and email.' : err.message })
      return null
    }
  }, [service, reference, email, site.slug])

  // first load; back from Paystack, verify first and drop the payment reference from the address
  useEffect(() => {
    if (!email || !REF.test(reference)) return
    load({ verify: true }).then(() => {
      if (returnedWith.current && paymentReference) navigate(location.pathname, { replace: true, state: { email } })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [email, reference])

  // Just back from Paystack and not yet paid (Paystack may still be confirming): verify again a few times. Each check asks Paystack
  // on the server; nothing is assumed from having come back.
  const order = state.order
  const waitingForPayment = !!order && order.status === 'pending_payment' && !!returnedWith.current && polls.current < POLLS
  useEffect(() => {
    if (!waitingForPayment) return undefined
    const t = setTimeout(() => { polls.current += 1; load({ verify: true }) }, pollMs)
    return () => clearTimeout(t)
    // keyed on the whole state: every answer (even an unchanged order) schedules the next check
  }, [waitingForPayment, load, pollMs, state])

  async function pay() {
    setPaying(true)
    setPayError('')
    try {
      const out = await service.openOrder({ reference, email, action: 'pay' })
      if (out.authorization_url) {
        window.location.assign(out.authorization_url)
        return
      }
      returnedWith.current = ''
      setState({ status: 'ready', order: out.order, error: '' })
    } catch (err) {
      setPayError(err.message)
    }
    setPaying(false)
  }

  const wrap = { maxWidth: 720, margin: '0 auto', padding: '24px 16px 48px', fontFamily: 'system-ui, sans-serif' }
  if (!REF.test(reference)) {
    return <main style={wrap}><h1 style={{ fontSize: 22 }}>Order not found</h1><p>This order link is not complete. Check the link in your email.</p></main>
  }
  if (state.status === 'ask') {
    return (
      <main style={wrap}>
        <h1 style={{ fontSize: 22 }}>Open your order</h1>
        <p>Enter the email you used for order <strong>{reference}</strong>.</p>
        {state.error && <p role="alert" style={{ color: '#b42318' }}>{state.error}</p>}
        <form onSubmit={(e) => { e.preventDefault(); if (typed.includes('@')) { setState({ status: 'loading', order: null, error: '' }); setEmail(typed.trim()) } }} style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <label htmlFor="go-email" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Email</label>
          <input id="go-email" type="email" autoComplete="email" required value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="you@example.com"
            style={{ flex: '1 1 220px', minHeight: 44, padding: '8px 12px', border: '1px solid #9ca3af', borderRadius: 10, font: 'inherit' }} />
          <button type="submit" style={{ minHeight: 44, padding: '0 20px', borderRadius: 999, border: 0, background: '#0e6f5a', color: '#fff', fontWeight: 700 }}>Open order</button>
        </form>
      </main>
    )
  }
  if (state.status === 'loading') return <main style={wrap}><p role="status">{paymentReference ? 'Confirming your payment…' : 'Loading your order…'}</p></main>
  if (state.status === 'error') {
    return <main style={wrap}><p role="alert">{state.error} <button type="button" onClick={() => { setState((s) => ({ ...s, status: 'loading' })); load() }} style={{ minHeight: 44 }}>Try again</button></p></main>
  }

  const [title, text] = STATUS[order.status] || ['Order received', 'The shop has your order.']
  const paid = order.payment_status === 'paid'
  return (
    <main style={wrap}>
      <p style={{ margin: 0, color: '#4b5563' }}>{order.business_name || site.business.name}</p>
      <h1 style={{ fontSize: 26, margin: '4px 0 6px' }}>{title}</h1>
      <p role="status" style={{ margin: '0 0 16px' }}>{waitingForPayment ? 'Checking your payment with Paystack…' : text}</p>

      <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '6px 16px', margin: '0 0 20px' }}>
        <dt>Order reference</dt><dd style={{ margin: 0, fontWeight: 700, wordBreak: 'break-all' }}>{order.reference}</dd>
        <dt>Order number</dt><dd style={{ margin: 0 }}>{order.order_ref}</dd>
        <dt>Payment</dt><dd style={{ margin: 0 }}>{paid ? 'Paid' : order.status === 'cancelled' ? 'Not paid' : 'Not paid yet'}</dd>
        <dt>{order.fulfilment === 'home' ? 'Delivery to' : 'Collection'}</dt>
        <dd style={{ margin: 0 }}>{order.fulfilment === 'home' ? [order.address, order.city, order.state].filter(Boolean).join(', ') : `Pick up from ${order.business_name || site.business.name}`}</dd>
      </dl>
      <p style={{ fontSize: 13, color: '#4b5563' }}>Keep your order reference. With it and your email you can open this page from any device.</p>

      <section aria-labelledby="go-items" style={{ border: '1px solid #e5e7eb', borderRadius: 14, padding: 16 }}>
        <h2 id="go-items" style={{ fontSize: 18, margin: '0 0 10px' }}>Items</h2>
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
          {order.items.map((i, n) => (
            <li key={n} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <span>{i.name} × {i.quantity} <span style={{ color: '#4b5563', fontSize: 13 }}>({formatKobo(i.unit_price_kobo)} each)</span></span>
              <span>{formatKobo(i.line_total_kobo)}</span>
            </li>
          ))}
        </ul>
        <dl style={{ display: 'grid', gridTemplateColumns: '1fr max-content', gap: '6px 16px', borderTop: '1px solid #e5e7eb', marginTop: 12, paddingTop: 12, marginBottom: 0 }}>
          <dt>Items</dt><dd style={{ margin: 0 }}>{formatKobo(order.subtotal_kobo)}</dd>
          <dt>Service fee</dt><dd style={{ margin: 0 }}>{formatKobo(order.fulfilment_kobo)}</dd>
          <dt>Delivery</dt><dd style={{ margin: 0 }}>{order.fulfilment === 'home' ? (order.status === 'delivery_quote_pending' ? 'To be quoted' : formatKobo(order.delivery_kobo)) : 'Pickup'}</dd>
          <dt style={{ fontWeight: 700 }}>{paid ? 'Total paid' : 'Total'}</dt><dd style={{ margin: 0, fontWeight: 700 }}>{formatKobo(order.total_kobo)}</dd>
        </dl>
      </section>

      {order.payable && !waitingForPayment && (
        <div style={{ marginTop: 20 }}>
          {payError && <p role="alert" style={{ color: '#b42318' }}>{payError}</p>}
          <button type="button" onClick={pay} disabled={paying} aria-busy={paying}
            style={{ minHeight: 48, width: '100%', maxWidth: 360, borderRadius: 999, border: 0, background: '#0e6f5a', color: '#fff', fontWeight: 700, fontSize: 16, cursor: paying ? 'wait' : 'pointer' }}>
            {paying ? 'Opening Paystack…' : `Pay ${formatKobo(order.total_kobo)} with Paystack`}
          </button>
          <p style={{ fontSize: 13, color: '#4b5563' }}>Unpaid orders are released after a while, so the items go back on sale.</p>
        </div>
      )}
      <p style={{ marginTop: 24 }}><Link to={channel.paths.shop}>Continue shopping</Link></p>
    </main>
  )
}
