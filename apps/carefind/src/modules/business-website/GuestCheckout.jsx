// A business website's checkout for a visitor who is not signed in (carehub_20270415): name, email, phone and how they get the
// order. No account is needed. Placing the order reserves the items and opens the order page, which shows the complete total
// the server calculated (items, service fee, delivery) before the buyer pays with Paystack.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useOutletContext } from 'react-router-dom'
import { useCart } from '../shop/CartProvider'
import { formatKobo } from '../shop/orderConstants'
import { guestOrderService, guestCheckoutProblems, newCheckoutKey, rememberGuestOrder } from './guestOrderService'

const field = { display: 'grid', gap: 4, fontSize: 14 }
const input = { minHeight: 44, padding: '8px 12px', border: '1px solid #9ca3af', borderRadius: 10, font: 'inherit', width: '100%', boxSizing: 'border-box' }
const errorText = { color: '#b42318', fontSize: 13 }

export default function GuestCheckout({ service = guestOrderService }) {
  const { site, channel, basePath } = useOutletContext()
  const { items, isEmpty, clearCart } = useCart()
  const navigate = useNavigate()
  const location = useLocation()
  const [form, setForm] = useState({ name: '', email: '', phone: '', method: 'pickup', address: '', city: '', state: '', instructions: '' })
  const [touched, setTouched] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [prices, setPrices] = useState({ status: 'loading', rows: [] })
  const [attempt, setAttempt] = useState(0)
  // one key per checkout visit: a double click or a retried request is the same order, never two
  const checkoutKey = useRef(newCheckoutKey())

  const ids = useMemo(() => items.map((i) => i.ecommerce_product_id), [items])
  useEffect(() => {
    if (ids.length === 0) return undefined
    let live = true
    setPrices({ status: 'loading', rows: [] })
    channel.checkStock(ids)
      .then((rows) => { if (live) setPrices({ status: 'ready', rows }) })
      .catch((err) => {
        console.error('[website] cart check failed', err)
        if (live) setPrices({ status: 'error', rows: [] })
      })
    return () => { live = false }
  }, [ids, channel, attempt])

  const lines = items.map((i) => {
    const row = prices.rows.find((r) => r.listing_id === i.ecommerce_product_id)
    return { ...i, row, unavailable: prices.status === 'ready' && !row, short: !!row && i.quantity > row.available }
  })
  const subtotal = lines.reduce((s, l) => s + (l.row ? l.row.price_kobo * l.quantity : 0), 0)
  const blocked = prices.status !== 'ready' || lines.some((l) => l.unavailable || l.short)
  const problems = guestCheckoutProblems(form)
  const shown = touched ? problems : {}
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  async function submit(e) {
    e.preventDefault()
    setTouched(true)
    setError('')
    if (Object.keys(problems).length > 0 || blocked || submitting) return
    setSubmitting(true)
    try {
      const placed = await service.placeOrder({
        slug: site.slug,
        items,
        customer: { name: form.name.trim(), email: form.email.trim(), phone: form.phone.trim() },
        fulfilment: form.method === 'home'
          ? { method: 'home', address: form.address.trim(), city: form.city.trim(), state: form.state.trim(), instructions: form.instructions.trim() }
          : { method: 'pickup', instructions: form.instructions.trim() },
        idempotencyKey: checkoutKey.current,
      })
      rememberGuestOrder(site.slug, { reference: placed.reference, email: form.email.trim(), orderRef: placed.order_ref })
      clearCart()
      navigate(`${basePath.replace(/\/+$/, '')}/order-success/${placed.reference}`, { replace: true, state: { email: form.email.trim(), placed: true } })
    } catch (err) {
      setError(err.message)
      // a refusal the buyer can fix (details, stock) keeps the same key: retrying the same checkout is still one order
      setSubmitting(false)
    }
  }

  if (isEmpty) {
    return (
      <main style={{ maxWidth: 640, margin: '0 auto', padding: '32px 16px', fontFamily: 'system-ui, sans-serif' }}>
        <h1 style={{ fontSize: 22 }}>Checkout</h1>
        <p>Your cart is empty.</p>
        <Link to={channel.paths.shop}>Browse products</Link>
      </main>
    )
  }

  return (
    <main style={{ maxWidth: 960, margin: '0 auto', padding: '24px 16px 48px', fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 24, margin: '0 0 4px' }}>Checkout</h1>
      <p style={{ margin: '0 0 20px', color: '#4b5563' }}>
        No account needed. Already have a CareFind account? <Link to="/login" state={{ from: location.pathname }}>Sign in</Link>
      </p>
      <div style={{ display: 'grid', gap: 24, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', alignItems: 'start' }}>
        <form onSubmit={submit} noValidate aria-describedby={error ? 'checkout-error' : undefined} style={{ display: 'grid', gap: 14 }}>
          <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 12 }}>
            <legend style={{ fontWeight: 700, marginBottom: 8 }}>Your details</legend>
            <Field id="gc-name" label="Full name" error={shown.name}>
              <input id="gc-name" style={input} value={form.name} onChange={set('name')} autoComplete="name" required aria-invalid={!!shown.name} aria-describedby={shown.name ? 'gc-name-error' : undefined} />
            </Field>
            <Field id="gc-email" label="Email" hint="Your receipt and order updates go here." error={shown.email}>
              <input id="gc-email" type="email" style={input} value={form.email} onChange={set('email')} autoComplete="email" inputMode="email" required aria-invalid={!!shown.email} aria-describedby={shown.email ? 'gc-email-error' : 'gc-email-hint'} />
            </Field>
            <Field id="gc-phone" label="Phone number" error={shown.phone}>
              <input id="gc-phone" type="tel" style={input} value={form.phone} onChange={set('phone')} autoComplete="tel" inputMode="tel" required aria-invalid={!!shown.phone} aria-describedby={shown.phone ? 'gc-phone-error' : undefined} />
            </Field>
          </fieldset>

          <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 10 }}>
            <legend style={{ fontWeight: 700, marginBottom: 8 }}>How do you want your order?</legend>
            {[['pickup', 'Pick up from the shop', 'Pay now, then collect it.'], ['home', 'Deliver to me', `${site.business.name} quotes the delivery fee first; you pay once it is quoted.`]].map(([value, label, help]) => (
              <label key={value} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: 12, border: `1px solid ${form.method === value ? '#0e6f5a' : '#d1d5db'}`, borderRadius: 10, cursor: 'pointer', minHeight: 44 }}>
                <input type="radio" name="gc-method" value={value} checked={form.method === value} onChange={set('method')} style={{ marginTop: 3 }} />
                <span><strong>{label}</strong><br /><span style={{ fontSize: 13, color: '#4b5563' }}>{help}</span></span>
              </label>
            ))}
            {form.method === 'home' && (
              <div style={{ display: 'grid', gap: 12 }}>
                <Field id="gc-address" label="Delivery address" error={shown.address}>
                  <input id="gc-address" style={input} value={form.address} onChange={set('address')} autoComplete="street-address" aria-invalid={!!shown.address} aria-describedby={shown.address ? 'gc-address-error' : undefined} />
                </Field>
                <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))' }}>
                  <Field id="gc-city" label="City or LGA" error={shown.city}>
                    <input id="gc-city" style={input} value={form.city} onChange={set('city')} autoComplete="address-level2" aria-invalid={!!shown.city} aria-describedby={shown.city ? 'gc-city-error' : undefined} />
                  </Field>
                  <Field id="gc-state" label="State" error={shown.state}>
                    <input id="gc-state" style={input} value={form.state} onChange={set('state')} autoComplete="address-level1" aria-invalid={!!shown.state} aria-describedby={shown.state ? 'gc-state-error' : undefined} />
                  </Field>
                </div>
              </div>
            )}
            <Field id="gc-notes" label="Instructions (optional)">
              <textarea id="gc-notes" style={{ ...input, minHeight: 72 }} value={form.instructions} onChange={set('instructions')} maxLength={500} />
            </Field>
          </fieldset>

          {error && <p id="checkout-error" role="alert" style={{ ...errorText, fontSize: 14, margin: 0 }}>{error}</p>}
          <button type="submit" disabled={submitting || blocked} aria-busy={submitting}
            style={{ minHeight: 48, borderRadius: 999, border: 0, background: '#0e6f5a', color: '#fff', fontWeight: 700, fontSize: 16, cursor: submitting || blocked ? 'not-allowed' : 'pointer', opacity: submitting || blocked ? 0.6 : 1 }}>
            {submitting ? 'Placing your order…' : 'Place order and see total'}
          </button>
          <p style={{ fontSize: 13, color: '#4b5563', margin: 0 }}>
            Next you see the full total, including the service fee{form.method === 'home' ? ' (delivery is added when the shop quotes it)' : ''}, and pay securely with Paystack.
          </p>
        </form>

        <section aria-labelledby="gc-summary" style={{ border: '1px solid #e5e7eb', borderRadius: 14, padding: 16 }}>
          <h2 id="gc-summary" style={{ fontSize: 18, margin: '0 0 12px' }}>Order summary</h2>
          {prices.status === 'loading' && <p role="status">Checking current prices and stock…</p>}
          {prices.status === 'error' && (
            <p role="alert">We could not check prices and stock. <button type="button" onClick={() => setAttempt((n) => n + 1)} style={{ minHeight: 44 }}>Try again</button></p>
          )}
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
            {lines.map((l) => (
              <li key={l.ecommerce_product_id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <span>{l.row?.name || l.product_name} × {l.quantity}
                  {l.unavailable && <span style={{ ...errorText, display: 'block' }}>No longer available. <Link to={channel.paths.cart}>Edit cart</Link></span>}
                  {l.short && <span style={{ ...errorText, display: 'block' }}>Only {l.row.available} available. <Link to={channel.paths.cart}>Edit cart</Link></span>}
                </span>
                <span>{l.row ? formatKobo(l.row.price_kobo * l.quantity) : '—'}</span>
              </li>
            ))}
          </ul>
          {prices.status === 'ready' && (
            <p style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid #e5e7eb', paddingTop: 10, marginBottom: 0 }}>
              <span>Items subtotal</span><strong>{formatKobo(subtotal)}</strong>
            </p>
          )}
        </section>
      </div>
    </main>
  )
}

function Field({ id, label, hint, error, children }) {
  return (
    <div style={field}>
      <label htmlFor={id} style={{ fontWeight: 600 }}>{label}</label>
      {children}
      {hint && <span id={`${id}-hint`} style={{ fontSize: 13, color: '#4b5563' }}>{hint}</span>}
      {error && <span id={`${id}-error`} style={errorText}>{error}</span>}
    </div>
  )
}
