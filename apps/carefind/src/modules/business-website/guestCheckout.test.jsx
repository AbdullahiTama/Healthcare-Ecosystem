// A business website's guest checkout and order page (carehub_20270415), in the site shell: the cart's current prices and
// stock, the buyer's details, placing the order (one per checkout visit), the order page with the server's total, paying,
// and coming back from Paystack (verified on the server, never assumed).
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div data-testid="app-shell">{children}</div> }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: null, loading: false }) }))
vi.mock('../../config/supabaseClient', () => ({ supabase: { rpc: vi.fn() } }))

import SiteShell from './SiteShell'
import GuestCheckout from './GuestCheckout'
import GuestOrder from './GuestOrder'
import { createGuestOrderService, guestCheckoutProblems, recallGuestEmail, rememberGuestOrder } from './guestOrderService'
import { websiteCartKey } from '../shop/cartRepository'

const SITE = {
  id: 'w1', slug: 'mercy', template: 'pharmacy', published_at: '2026-12-01T10:00:00Z', commerce_enabled: true,
  business: { id: 'b1', name: 'Mercy Pharmacy', business_type: 'pharmacy' },
  content: { branding: { primaryColor: '#0e6f5a' }, about: { headline: 'Mercy' } },
}
const REF = 'WO-0123456789ABCDEF0123'
const ORDER = {
  reference: REF, order_ref: 'CF-123456', status: 'pending_payment', payment_status: 'pending', subtotal_kobo: 240000,
  fulfilment_kobo: 60000, delivery_kobo: 0, total_kobo: 300000, fulfilment: 'pickup', business_name: 'Mercy Pharmacy', payable: true,
  items: [{ name: 'Vitamin C 1000mg', quantity: 2, unit_price_kobo: 120000, line_total_kobo: 240000 }],
}
const repo = (over = {}) => ({
  getSite: vi.fn(async () => SITE),
  checkCart: vi.fn(async () => [{ listing_id: 'l1', name: 'Vitamin C 1000mg', price_kobo: 120000, available: 5 }]),
  ...over,
})
const service = (over = {}) => ({
  placeOrder: vi.fn(async () => ({ reference: REF, order_ref: 'CF-123456', status: 'pending_payment', total_kobo: 300000 })),
  openOrder: vi.fn(async () => ({ order: ORDER })),
  ...over,
})

function Where() {
  const l = useLocation()
  return <output data-testid="where">{l.pathname}{l.search}</output>
}
function mount({ repository = repo(), svc = service(), path = '/site/mercy/checkout' } = {}) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/site/:slug" element={<SiteShell repository={repository} />}>
          <Route path="checkout" element={<GuestCheckout service={svc} />} />
          <Route path="order-success/:reference" element={<><GuestOrder service={svc} pollMs={5} /><Where /></>} />
          <Route path="*" element={<Where />} />
        </Route>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
  return svc
}
const putInCart = (items) => localStorage.setItem(websiteCartKey('mercy'), JSON.stringify(items))
const fill = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

beforeEach(() => {
  localStorage.clear()
  putInCart([{ ecommerce_product_id: 'l1', product_name: 'Vitamin C 1000mg', unit_price_kobo: 1, quantity: 2 }])
})

describe('guest checkout', () => {
  it('shows the current price from the server, not the one stored in the cart', async () => {
    mount()
    const summary = await screen.findByRole('region', { name: 'Order summary' })
    await waitFor(() => expect(within(summary).getAllByText('₦2,400')).toHaveLength(2)) // the line and the subtotal
    expect(within(summary).queryByText('₦0.02')).toBeNull()
  })

  it('asks for the buyer\'s details before placing anything', async () => {
    const svc = mount()
    await screen.findByText('Items subtotal')
    fireEvent.click(screen.getByRole('button', { name: 'Place order and see total' }))
    expect(await screen.findByText('Enter your full name')).toBeInTheDocument()
    expect(screen.getByText('Enter a valid email address')).toBeInTheDocument()
    expect(screen.getByText('Enter a valid phone number')).toBeInTheDocument()
    expect(screen.getByLabelText('Full name')).toHaveAttribute('aria-invalid', 'true')
    expect(svc.placeOrder).not.toHaveBeenCalled()
  })

  it('places the order with listing ids and quantities, then opens the order page; the cart is emptied', async () => {
    const svc = mount()
    await screen.findByText('Items subtotal')
    fill('Full name', 'Ngozi Eze'); fill(/^Email/, 'ngozi@example.com'); fill('Phone number', '0803 123 4567')
    fireEvent.click(screen.getByRole('button', { name: 'Place order and see total' }))
    await waitFor(() => expect(svc.placeOrder).toHaveBeenCalledTimes(1))
    const arg = svc.placeOrder.mock.calls[0][0]
    expect(arg).toMatchObject({ slug: 'mercy', customer: { name: 'Ngozi Eze', email: 'ngozi@example.com', phone: '0803 123 4567' }, fulfilment: { method: 'pickup', instructions: '' } })
    expect(arg.items).toEqual([expect.objectContaining({ ecommerce_product_id: 'l1', quantity: 2 })])
    expect(arg.idempotencyKey).toMatch(/^[0-9a-f-]{16,}$/i)
    expect(await screen.findByRole('heading', { name: 'Awaiting payment' })).toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem(websiteCartKey('mercy')))).toEqual([])
    expect(recallGuestEmail('mercy', REF)).toBe('ngozi@example.com')
  })

  it('delivery needs an address, city and state', async () => {
    const svc = mount()
    await screen.findByText('Items subtotal')
    fireEvent.click(screen.getByRole('radio', { name: /Deliver to me/ }))
    fill('Full name', 'Ngozi Eze'); fill(/^Email/, 'ngozi@example.com'); fill('Phone number', '08031234567')
    fireEvent.click(screen.getByRole('button', { name: 'Place order and see total' }))
    expect(await screen.findByText('Enter the delivery address')).toBeInTheDocument()
    fill('Delivery address', '12 Allen Avenue'); fill('City or LGA', 'Ikeja'); fill('State', 'Lagos')
    fireEvent.click(screen.getByRole('button', { name: 'Place order and see total' }))
    await waitFor(() => expect(svc.placeOrder).toHaveBeenCalledTimes(1))
    expect(svc.placeOrder.mock.calls[0][0].fulfilment).toEqual({ method: 'home', address: '12 Allen Avenue', city: 'Ikeja', state: 'Lagos', instructions: '' })
  })

  it('a server refusal is shown and a retry is the same checkout (same key)', async () => {
    const svc = mount({ svc: service({ placeOrder: vi.fn().mockRejectedValueOnce(Object.assign(new Error('Not enough Vitamin C in stock'), { status: 409 })).mockResolvedValue({ reference: REF, order_ref: 'CF-1', status: 'pending_payment', total_kobo: 1 }) }) })
    await screen.findByText('Items subtotal')
    fill('Full name', 'Ngozi Eze'); fill(/^Email/, 'ngozi@example.com'); fill('Phone number', '08031234567')
    fireEvent.click(screen.getByRole('button', { name: 'Place order and see total' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Not enough Vitamin C in stock')
    fireEvent.click(screen.getByRole('button', { name: 'Place order and see total' }))
    await waitFor(() => expect(svc.placeOrder).toHaveBeenCalledTimes(2))
    expect(svc.placeOrder.mock.calls[1][0].idempotencyKey).toBe(svc.placeOrder.mock.calls[0][0].idempotencyKey)
  })

  it('an item no longer sold, or short of stock, blocks checkout with a way back to the cart', async () => {
    putInCart([{ ecommerce_product_id: 'l1', product_name: 'Vitamin C', quantity: 9 }, { ecommerce_product_id: 'gone', product_name: 'Old thing', quantity: 1 }])
    mount()
    expect(await screen.findByText(/Only 5 available/)).toBeInTheDocument()
    expect(screen.getByText(/No longer available/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Place order and see total' })).toBeDisabled()
  })

  it('loading, error with retry, and the empty cart', async () => {
    const checkCart = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue([{ listing_id: 'l1', name: 'Vitamin C 1000mg', price_kobo: 120000, available: 5 }])
    mount({ repository: repo({ checkCart }) })
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Items subtotal')).toBeInTheDocument()
    localStorage.clear()
  })

  it('an empty cart has nothing to check out', async () => {
    localStorage.clear()
    mount()
    expect(await screen.findByText('Your cart is empty.')).toBeInTheDocument()
  })
})

describe('the guest order page', () => {
  it('shows the server\'s full total before payment, and Pay goes to Paystack', async () => {
    rememberGuestOrder('mercy', { reference: REF, email: 'ngozi@example.com', orderRef: 'CF-123456' })
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign })
    const svc = mount({ path: `/site/mercy/order-success/${REF}`, svc: service({ openOrder: vi.fn(async ({ action }) => (action === 'pay' ? { order: ORDER, authorization_url: 'https://checkout.paystack.com/abc' } : { order: ORDER })) }) })
    expect(await screen.findByRole('heading', { name: 'Awaiting payment' })).toBeInTheDocument()
    expect(screen.getByText('Service fee')).toBeInTheDocument()
    expect(screen.getByText('₦3,000')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Pay ₦3,000 with Paystack' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://checkout.paystack.com/abc'))
    expect(svc.openOrder).toHaveBeenLastCalledWith({ reference: REF, email: 'ngozi@example.com', action: 'pay' })
    vi.unstubAllGlobals()
  })

  it('back from Paystack: asks the server to verify that payment, then cleans the address', async () => {
    rememberGuestOrder('mercy', { reference: REF, email: 'ngozi@example.com' })
    const svc = mount({ path: `/site/mercy/order-success/${REF}?reference=cf_shop_abc123&trxref=cf_shop_abc123`, svc: service({ openOrder: vi.fn(async () => ({ order: { ...ORDER, status: 'paid', payment_status: 'paid', payable: false }, payment: { outcome: 'settled' } })) }) })
    expect(await screen.findByRole('heading', { name: 'Payment confirmed' })).toBeInTheDocument()
    expect(svc.openOrder).toHaveBeenCalledWith({ reference: REF, email: 'ngozi@example.com', action: 'verify', paymentReference: 'cf_shop_abc123' })
    // Both in one wait: the address holds this path before it is cleaned too.
    await waitFor(() => {
      expect(screen.getByTestId('where')).toHaveTextContent(`/site/mercy/order-success/${REF}`)
      expect(screen.getByTestId('where').textContent).not.toContain('reference=')
    })
    expect(screen.getByText('Total paid')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Pay / })).toBeNull()
  })

  it('back from Paystack but not paid yet: checks again with the server a few times, never assumes success', async () => {
    rememberGuestOrder('mercy', { reference: REF, email: 'ngozi@example.com' })
    let n = 0
    const openOrder = vi.fn(async () => { n += 1; return { order: n < 3 ? ORDER : { ...ORDER, status: 'paid', payment_status: 'paid', payable: false } } })
    mount({ path: `/site/mercy/order-success/${REF}?reference=cf_shop_abc123`, svc: service({ openOrder }) })
    expect(await screen.findByRole('heading', { name: 'Payment confirmed' }, { timeout: 3000 })).toBeInTheDocument()
    expect(openOrder.mock.calls.every(([a]) => a.action === 'verify' && a.paymentReference === 'cf_shop_abc123')).toBe(true)
  })

  it('on another device: asks for the email, and a wrong one finds nothing', async () => {
    const openOrder = vi.fn().mockRejectedValueOnce(Object.assign(new Error('nope'), { status: 404 })).mockResolvedValue({ order: ORDER })
    mount({ path: `/site/mercy/order-success/${REF}`, svc: service({ openOrder }) })
    await screen.findByLabelText('Email')
    fill('Email', 'wrong@example.com')
    fireEvent.click(await screen.findByRole('button', { name: 'Open order' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not find an order with that reference and email.')
    fill('Email', 'ngozi@example.com')
    fireEvent.click(screen.getByRole('button', { name: 'Open order' }))
    expect(await screen.findByRole('heading', { name: 'Awaiting payment' })).toBeInTheDocument()
  })

  it('a delivery order waits for the quote and cannot be paid yet', async () => {
    rememberGuestOrder('mercy', { reference: REF, email: 'ngozi@example.com' })
    mount({ path: `/site/mercy/order-success/${REF}`, svc: service({ openOrder: vi.fn(async () => ({ order: { ...ORDER, status: 'delivery_quote_pending', fulfilment: 'home', address: '12 Allen Ave', payable: false } })) }) })
    expect(await screen.findByRole('heading', { name: 'Waiting for the delivery quote' })).toBeInTheDocument()
    expect(screen.getByText('To be quoted')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Pay / })).toBeNull()
  })

  it('a malformed link opens nothing', async () => {
    const svc = mount({ path: '/site/mercy/order-success/CF-123456' })
    expect(await screen.findByRole('heading', { name: 'Order not found' })).toBeInTheDocument()
    expect(svc.openOrder).not.toHaveBeenCalled()
  })
})

describe('guestOrderService', () => {
  it('sends only listing ids and quantities, and surfaces the server\'s message', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 409, json: async () => ({ error: 'Not enough Vitamin C in stock' }) }))
    const s = createGuestOrderService({ fetchImpl })
    await expect(s.placeOrder({ slug: 'mercy', items: [{ ecommerce_product_id: 'l1', quantity: 2, unit_price_kobo: 1, product_name: 'x' }], customer: {}, fulfilment: {}, idempotencyKey: 'k' }))
      .rejects.toMatchObject({ message: 'Not enough Vitamin C in stock', status: 409 })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('/api/website-checkout')
    expect(JSON.parse(init.body).items).toEqual([{ listing_id: 'l1', quantity: 2 }])
  })

  it('offline is a clear message', async () => {
    const s = createGuestOrderService({ fetchImpl: vi.fn(async () => { throw new TypeError('Failed to fetch') }) })
    await expect(s.openOrder({ reference: REF, email: 'a@b.ng' })).rejects.toMatchObject({ status: 0, message: expect.stringMatching(/offline/) })
  })

  it('validates like the database', () => {
    expect(guestCheckoutProblems({ name: 'Ngozi', email: 'n@e.ng', phone: '+234 803 123 4567', method: 'pickup' })).toEqual({})
    expect(Object.keys(guestCheckoutProblems({ name: 'N', email: 'x', phone: '1', method: 'home' }))).toEqual(['name', 'email', 'phone', 'address', 'city', 'state'])
  })
})
