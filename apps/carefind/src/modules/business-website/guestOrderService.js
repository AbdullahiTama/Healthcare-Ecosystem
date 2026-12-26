// A business website's guest checkout and order page, through CareFind's API (api/website-checkout, api/website-order).
// The browser sends only what the buyer chose (listing ids, quantities) and who they are; prices, fees, totals, stock and
// payment are the server's (carehub_20270415). Nothing here can mark an order paid.

export class GuestOrderError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

export function createGuestOrderService({ fetchImpl = (...args) => fetch(...args) } = {}) {
  async function post(path, body) {
    let res
    try {
      res = await fetchImpl(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    } catch {
      throw new GuestOrderError('You seem to be offline. Check your connection and try again.', 0)
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new GuestOrderError(data.error || 'Something went wrong. Please try again.', res.status)
    return data
  }
  return {
    // -> { reference, order_ref, status, total_kobo }
    placeOrder: ({ slug, items, customer, fulfilment, idempotencyKey }) => post('/api/website-checkout', {
      slug,
      items: items.map((i) => ({ listing_id: i.ecommerce_product_id, quantity: i.quantity })),
      customer,
      fulfilment,
      idempotency_key: idempotencyKey,
    }),
    // -> { order, payment?, authorization_url? }
    openOrder: ({ reference, email, action, paymentReference }) => post('/api/website-order', {
      reference, email, ...(action ? { action } : {}), ...(paymentReference ? { payment_reference: paymentReference } : {}),
    }),
  }
}

export const guestOrderService = createGuestOrderService()

// The buyer's own orders on this device, so the order page opens without retyping the email. Their own data, on their own
// device; the order is still opened on the server with the email.
const key = (slug) => `carefind.website.guestOrders.${slug}`
function storage() {
  try { return window.localStorage } catch { return null }
}
export function rememberGuestOrder(slug, { reference, email, orderRef }) {
  const s = storage()
  if (!s) return
  try {
    const list = recallGuestOrders(slug).filter((o) => o.reference !== reference)
    s.setItem(key(slug), JSON.stringify([{ reference, email, orderRef, at: new Date().toISOString() }, ...list].slice(0, 10)))
  } catch { /* storage full or blocked: the buyer can still open the order with its reference and email */ }
}
export function recallGuestOrders(slug) {
  try {
    const list = JSON.parse(storage()?.getItem(key(slug)) || '[]')
    return Array.isArray(list) ? list.filter((o) => o && typeof o.reference === 'string' && typeof o.email === 'string') : []
  } catch {
    return []
  }
}
export const recallGuestEmail = (slug, reference) => recallGuestOrders(slug).find((o) => o.reference === reference)?.email || ''

export const newCheckoutKey = () => {
  const c = typeof crypto !== 'undefined' ? crypto : null
  if (c?.randomUUID) return c.randomUUID()
  const bytes = new Uint8Array(16)
  if (c?.getRandomValues) c.getRandomValues(bytes)
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

// The same rules the database applies (create_website_guest_order), checked first so the buyer is told at once.
export function guestCheckoutProblems({ name, email, phone, method, address, city, state }) {
  const problems = {}
  if (String(name || '').trim().length < 2) problems.name = 'Enter your full name'
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(String(email || '').trim())) problems.email = 'Enter a valid email address'
  if (!/^\+?[0-9]{7,15}$/.test(String(phone || '').replace(/[\s().-]/g, ''))) problems.phone = 'Enter a valid phone number'
  if (!['pickup', 'home'].includes(method)) problems.method = 'Choose pickup or delivery'
  if (method === 'home') {
    if (String(address || '').trim().length < 5) problems.address = 'Enter the delivery address'
    if (!String(city || '').trim()) problems.city = 'Enter the city or LGA'
    if (!String(state || '').trim()) problems.state = 'Enter the state'
  }
  return problems
}
