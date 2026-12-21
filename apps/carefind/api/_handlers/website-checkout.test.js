// A business website's guest checkout (website-checkout) and the guest's order page (website-order). Real handlers and
// shared-payments code; the database, Paystack and email are fakes. The database functions themselves are proven on PGlite in
// src/test/carehub-platform/websiteGuestCheckout.db.test.js, and guest settlement in src/test/payments/centralSettlement.db.test.js.
const h = vi.hoisted(() => ({ db: null, provider: null, enqueue: null, log: null, info: null }))

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (...a) => h.db.from(...a), rpc: (...a) => h.db.rpc(...a) }) }))
vi.mock('../_lib/emailService.js', () => ({ enqueue: (...a) => h.enqueue(...a), processBatch: vi.fn(async () => {}) }))
vi.mock('../_lib/payments.js', () => ({ getPaystackProvider: () => h.provider, paymentLogger: { info: (...a) => h.info(...a), warn() {}, error: (...a) => h.log(...a) } }))

import { createFakeSupabase, createFakeProvider, verifiedPayment, createRes } from '@care-ecosystem/shared-payments/testing'
import checkout from './website-checkout.js'
import orderPage from './website-order.js'

const ORDER = 'order-guest-1'
const REF = 'WO-0123456789ABCDEF0123'
const TOTAL = 160000
const SITE = { id: 'w1', slug: 'kemi', custom_domain: 'shop.kemi.ng', custom_domain_status: 'verified' }
const order = (over = {}) => ({
  id: ORDER, customer_id: null, vendor_business_id: 'biz-1', total_kobo: TOTAL, payment_reference: 'wco_key-123456', status: 'pending_payment',
  payment_status: 'pending', order_ref: 'CF-123456', source_channel: 'business_website', website_id: 'w1', delivery_email: 'ngozi@example.com', ...over,
})
const created = (over = {}) => ({ order_id: ORDER, order_ref: 'CF-123456', reference: REF, status: 'pending_payment', total_kobo: TOTAL, created: true, ...over })
const view = (over = {}) => ({ order_id: ORDER, order_ref: 'CF-123456', reference: REF, status: 'pending_payment', payment_status: 'pending', total_kobo: TOTAL, items: [], ...over })
const BODY = {
  slug: 'kemi', idempotency_key: 'key-123456', pay_now: true,
  items: [{ listing_id: 'l-1', quantity: 2, unit_price_kobo: 1, price_kobo: 1 }],
  customer: { name: 'Ngozi Eze', email: 'ngozi@example.com', phone: '08031234567', is_admin: true },
  fulfilment: { method: 'pickup', delivery_kobo: 0 },
  total_kobo: 1,
}
const call = (handler, body, headers = {}) => { const res = createRes(); return handler({ method: 'POST', body, headers: { host: 'carefind.test', ...headers } }, res).then(() => res) }
let rpcArgs

function setup({ createdAnswer = created(), createdError = null, viewAnswer = view(), settle = async () => ({ outcome: 'settled', purpose: 'shop_order', order_id: ORDER, order_ref: 'CF-123456', vendor_business_id: 'biz-1', total_kobo: TOTAL }), tables = {} } = {}) {
  rpcArgs = {}
  h.db = createFakeSupabase({
    tables: {
      shop_orders: [order()], shop_payments: [{ id: 'sp0', order_id: ORDER, payment_reference: 'wco_key-123456', status: 'pending', created_at: '2026-12-21' }],
      payment_intents: [], payment_provider_events: [], business_websites: [SITE], staff_notifications: [], shop_order_items: [], shop_order_guest_access: [], businesses: [],
      ...tables,
    },
    rpc: {
      create_website_guest_order: async (args) => { rpcArgs.create = args; if (createdError) return { data: null, error: createdError }; return createdAnswer },
      website_guest_order: async (args) => { rpcArgs.view = args; return viewAnswer },
      settle_payment_intent: settle,
      track_purchase_pattern: async () => null,
    },
  })
}

beforeEach(() => {
  h.enqueue = vi.fn(async () => {})
  h.log = vi.fn()
  h.info = vi.fn()
  h.provider = createFakeProvider({ verify: async ({ reference }) => verifiedPayment({ reference, amountKobo: TOTAL, providerTransactionId: '9001' }) })
  h.provider.initializePayment = vi.fn(async ({ reference }) => ({ reference, authorizationUrl: `https://checkout.test/${reference}`, accessCode: 'ac' }))
  setup()
})

describe('website-checkout', () => {
  it('forwards only the cart, the buyer and the fulfilment: no price, fee or total from the client reaches the database', async () => {
    const res = await call(checkout, BODY)
    expect(res.statusCode).toBe(200)
    expect(rpcArgs.create).toEqual({
      p_slug: 'kemi', p_idempotency_key: 'key-123456',
      p_items: [{ listing_id: 'l-1', quantity: 2 }],
      p_customer: { name: 'Ngozi Eze', email: 'ngozi@example.com', phone: '08031234567' },
      p_fulfilment: { method: 'pickup', address: '', city: '', state: '', instructions: '' },
    })
  })

  it('a payable order: a one-time Paystack checkout for the order\'s own total, as a guest, returning to the site\'s order page', async () => {
    const res = await call(checkout, BODY)
    const [i] = h.db.data.payment_intents
    expect(i).toMatchObject({ purpose: 'shop_order', customer_id: null, business_id: 'biz-1', entity_type: 'shop_order', entity_id: ORDER, expected_amount: TOTAL, status: 'pending' })
    const init = h.provider.initializePayment.mock.calls[0][0]
    expect(init).toMatchObject({ email: 'ngozi@example.com', amountKobo: TOTAL, reference: i.reference })
    expect(init.callbackUrl).toBe(`https://carefind.test/site/kemi/order-success/${REF}?reference=${i.reference}`)
    expect(res.body).toEqual({ reference: REF, order_ref: 'CF-123456', status: 'pending_payment', total_kobo: TOTAL, authorization_url: `https://checkout.test/${i.reference}` })
    // the checkout key's ledger row was never sent to Paystack: closed without asking it
    expect(h.provider.verifyPayment).not.toHaveBeenCalled()
    expect(h.db.data.shop_payments.find((p) => p.id === 'sp0').status).toBe('failed')
    expect(h.db.data.shop_orders[0].payment_reference).toBe(i.reference)
  })

  it('on the site\'s verified domain the return page is at the root', async () => {
    await call(checkout, BODY, { host: 'shop.kemi.ng' })
    expect(h.provider.initializePayment.mock.calls[0][0].callbackUrl).toMatch(/^https:\/\/shop\.kemi\.ng\/order-success\/WO-/)
  })

  it('without pay_now the order is placed and nothing is charged: the order page shows the total first', async () => {
    const res = await call(checkout, { ...BODY, pay_now: undefined })
    expect(res.body).toEqual({ reference: REF, order_ref: 'CF-123456', status: 'pending_payment', total_kobo: TOTAL })
    expect(h.provider.initializePayment).not.toHaveBeenCalled()
  })

  it('home delivery waits for the seller\'s quote: the order is placed, nothing is charged yet', async () => {
    setup({ createdAnswer: created({ status: 'delivery_quote_pending', total_kobo: 110000 }) })
    const res = await call(checkout, { ...BODY, fulfilment: { method: 'home', address: '12 Allen Ave', city: 'Ikeja', state: 'Lagos' } })
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ reference: REF, order_ref: 'CF-123456', status: 'delivery_quote_pending', total_kobo: 110000 })
    expect(h.db.data.payment_intents).toHaveLength(0)
    expect(h.provider.initializePayment).not.toHaveBeenCalled()
  })

  it('if Paystack cannot be reached the order still exists and the page can retry', async () => {
    h.provider.initializePayment.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'timeout', ambiguous: true }))
    const res = await call(checkout, BODY)
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ reference: REF, status: 'pending_payment', payment_error: 'timeout' })
    expect(res.body.authorization_url).toBeUndefined()
  })

  it('the database\'s refusals become the customer\'s message, with the right status', async () => {
    const cases = [
      ['ITEM_UNAVAILABLE: An item in your cart is no longer sold on this website', 409, 'An item in your cart is no longer sold on this website'],
      ['INSUFFICIENT_STOCK: Not enough Vitamin C in stock', 409, 'Not enough Vitamin C in stock'],
      ['RATE_LIMITED: Too many orders from this email. Try again later.', 429, 'Too many orders from this email. Try again later.'],
      ['INVALID_CUSTOMER: Enter a valid phone number', 400, 'Enter a valid phone number'],
      ['WEBSITE_UNAVAILABLE: This website is not available', 404, 'This website is not available'],
      ['Insufficient stock for Panadol: have 1, need 2', 409, 'An item in your cart is out of stock'],
      ['connection reset by peer', 500, 'We could not place your order. Please try again.'],
    ]
    for (const [message, status, text] of cases) {
      setup({ createdError: Object.assign(new Error(message), { message }) })
      const res = await call(checkout, BODY)
      expect([res.statusCode, res.body.error]).toEqual([status, text])
    }
    expect(h.log).toHaveBeenCalledTimes(1) // only the unexpected failure is logged as an error
  })

  it('refuses a malformed request before touching the database', async () => {
    for (const body of [{ ...BODY, slug: '' }, { ...BODY, items: [] }, { ...BODY, items: 'x' }, { ...BODY, customer: null }, { ...BODY, idempotency_key: 5 }]) {
      expect((await call(checkout, body)).statusCode).toBe(400)
    }
    expect(rpcArgs.create).toBeUndefined()
    const res = createRes()
    await checkout({ method: 'GET', headers: {} }, res)
    expect(res.statusCode).toBe(405)
  })
})

describe('website-order (the guest\'s order page)', () => {
  const ask = (body) => call(orderPage, { reference: REF, email: 'ngozi@example.com', ...body })

  it('opens the order with its reference and email, without internal ids', async () => {
    const res = await ask({})
    expect(res.statusCode).toBe(200)
    expect(rpcArgs.view).toEqual({ p_reference: REF, p_email: 'ngozi@example.com' })
    expect(res.body.order).not.toHaveProperty('order_id')
    expect(res.body.order).toMatchObject({ reference: REF, payable: true })
  })

  it('a wrong email or reference finds nothing, and a malformed one is refused', async () => {
    setup({ viewAnswer: null })
    expect((await ask({})).statusCode).toBe(404)
    expect((await call(orderPage, { reference: 'CF-123456', email: 'ngozi@example.com' })).statusCode).toBe(400)
    expect((await call(orderPage, { reference: REF })).statusCode).toBe(400)
  })

  it('back from Paystack: the payment is verified and settled on the server, and the effects run once', async () => {
    const reference = 'cf_shop_orderguest_aaaaaaaaaaaa'
    setup({ tables: { payment_intents: [{ id: 'i1', reference, provider: 'paystack', purpose: 'shop_order', customer_id: null, business_id: 'biz-1', entity_type: 'shop_order', entity_id: ORDER, status: 'pending', expected_amount: TOTAL, currency: 'NGN', metadata: {} }] } })
    const res = await ask({ action: 'verify', payment_reference: reference })
    expect(res.statusCode).toBe(200)
    expect(res.body.payment).toEqual({ outcome: 'settled' })
    expect(h.provider.verifyPayment).toHaveBeenCalledWith(expect.objectContaining({ reference }))
    expect(h.db.calls.filter((c) => c.op === 'rpc' && c.name === 'settle_payment_intent')).toHaveLength(1)
  })

  it('a payment reference that belongs to another order cannot settle this one', async () => {
    const reference = 'cf_shop_other_aaaaaaaaaaaaaaaa'
    setup({ tables: { payment_intents: [{ id: 'i9', reference, provider: 'paystack', purpose: 'shop_order', customer_id: null, business_id: 'biz-1', entity_type: 'shop_order', entity_id: 'someone-elses-order', status: 'pending', expected_amount: TOTAL, currency: 'NGN', metadata: {} }] } })
    const res = await ask({ action: 'verify', payment_reference: reference })
    expect(res.statusCode).toBe(200)
    expect(res.body.payment.outcome).not.toBe('settled')
    expect(h.db.calls.filter((c) => c.op === 'rpc' && c.name === 'settle_payment_intent')).toHaveLength(0)
  })

  it('pay: starts a checkout once payable; not while delivery is being quoted', async () => {
    const res = await ask({ action: 'pay' })
    expect(res.statusCode).toBe(200)
    expect(res.body.authorization_url).toMatch(/^https:\/\/checkout\.test\/cf_shop_/)
    setup({ tables: { shop_orders: [order({ status: 'delivery_quote_pending' })] } })
    const waiting = await ask({ action: 'pay' })
    expect(waiting.statusCode).toBe(409)
    expect(h.provider.initializePayment).toHaveBeenCalledTimes(1)
  })

  it('pay never charges an account order through the guest page', async () => {
    setup({ tables: { shop_orders: [order({ customer_id: 'user-1' })] } })
    expect((await ask({ action: 'pay' })).statusCode).toBe(404)
  })
})
