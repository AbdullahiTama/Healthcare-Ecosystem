// Checkout on a business website: the same checkout, but stock is checked through the website's catalogue (website-only
// products are not readable on the CareFind Shop), the order is created through create_website_order (so it is recorded as a
// website order), the customer returns to the website's order page, and CareFind platform promo codes are not offered.
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: false, isTablet: false }) }))
// One user object for every render, as the real AuthProvider gives (a new object each render re-runs Checkout's address effect).
const auth = vi.hoisted(() => ({ user: { id: 'u1', email: 'ada@example.com', user_metadata: { full_name: 'Ada Obi' } } }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('../account/addressesRepository', () => ({ addressesRepository: { getByUser: async () => [], list: async () => [], create: async () => ({}) } }))
const shop = vi.hoisted(() => ({ validateStock: vi.fn(async () => []) }))
vi.mock('./shopRepository', () => ({ shopRepository: {
  getPickupStations: async () => [{ id: 'st1', name: 'Lekki Pickup Hub', address: '22 Admiralty Way', city: 'Lagos' }],
  validateStock: shop.validateStock,
} }))
const orders = vi.hoisted(() => ({ create: vi.fn(async () => 'o1') }))
vi.mock('./orderRepository', () => ({ orderRepository: { create: orders.create } }))
const pay = vi.hoisted(() => ({ startShopPayment: vi.fn(async () => { throw new Error('Paystack is unavailable.') }) }))
vi.mock('./shopPaymentService', () => ({ shopPaymentService: { startShopPayment: pay.startShopPayment } }))

import Checkout from './Checkout'
import { CartProvider } from './CartProvider'
import { createCartRepository, websiteCartKey } from './cartRepository'
import { ShopChannelProvider, websiteShop } from './shopChannel'

const ITEM = { ecommerce_product_id: 'e1', vendor_id: 'v1', product_name: 'Vitamin C 1000mg', unit_price_kobo: 120000, quantity: 2 }

function Where() {
  const loc = useLocation()
  return <output data-testid="where">{loc.pathname}</output>
}

function mount(checkStock) {
  localStorage.setItem(websiteCartKey('mercy'), JSON.stringify([ITEM]))
  const channel = websiteShop({ slug: 'mercy', basePath: '/site/mercy', checkStock })
  return render(
    <MemoryRouter initialEntries={['/site/mercy/checkout']}>
      <ShopChannelProvider value={channel}>
        <CartProvider repository={createCartRepository(websiteCartKey('mercy'))}>
          <Routes>
            <Route path="/site/mercy/checkout" element={<Checkout />} />
            <Route path="*" element={<Where />} />
          </Routes>
        </CartProvider>
      </ShopChannelProvider>
    </MemoryRouter>,
  )
}

async function fillAndPay() {
  await screen.findByText('Order Summary')
  fireEvent.change(screen.getByPlaceholderText('080...'), { target: { value: '08031234567' } })
  fireEvent.change(screen.getByPlaceholderText('123 Main Street'), { target: { value: '1 Allen Avenue' } })
  fireEvent.change(screen.getByPlaceholderText('Lagos'), { target: { value: 'Ikeja' } })
  fireEvent.change(screen.getByPlaceholderText('Lagos State'), { target: { value: 'Lagos' } })
  fireEvent.submit(screen.getByRole('button', { name: /pay ₦/i }).closest('form'))
}

describe('Checkout on a business website', () => {
  beforeEach(() => { localStorage.clear(); vi.clearAllMocks() })

  it('reads the website cart, not the CareFind cart', async () => {
    localStorage.setItem('carefind_cart', JSON.stringify([{ ...ITEM, ecommerce_product_id: 'other', product_name: 'From CareFind' }]))
    mount(vi.fn(async () => []))
    const list = await screen.findByRole('list', { name: /items in this order/i })
    expect(list.textContent).toContain('Vitamin C 1000mg')
    expect(list.textContent).not.toContain('From CareFind')
  })

  it('checks stock through the website, creates a website order and returns to the website order page', async () => {
    const checkStock = vi.fn(async () => [{ listing_id: 'e1', name: 'Vitamin C 1000mg', price_kobo: 120000, available: 5 }])
    mount(checkStock)
    await fillAndPay()

    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/site/mercy/orders/o1'))
    expect(checkStock).toHaveBeenCalledWith(['e1'])
    expect(shop.validateStock).not.toHaveBeenCalled()
    expect(orders.create).toHaveBeenCalledTimes(1)
    expect(orders.create.mock.calls[0][1]).toEqual({ websiteSlug: 'mercy' })
    expect(pay.startShopPayment).toHaveBeenCalledWith('o1', { orderPath: '/site/mercy/orders/o1' })
    expect(localStorage.getItem(websiteCartKey('mercy'))).toBe('[]')
  })

  it('stops before creating an order when the website has too little stock', async () => {
    mount(vi.fn(async () => [{ listing_id: 'e1', name: 'Vitamin C 1000mg', price_kobo: 120000, available: 1 }]))
    await fillAndPay()

    expect(await screen.findByText(/Requested: 2 · Available: 1/)).toBeTruthy()
    expect(orders.create).not.toHaveBeenCalled()
  })

  it('does not offer CareFind promo codes on a business website', async () => {
    mount(vi.fn(async () => []))
    await screen.findByText('Order Summary')
    expect(screen.queryByPlaceholderText('Enter promo code')).toBeNull()
  })
})
