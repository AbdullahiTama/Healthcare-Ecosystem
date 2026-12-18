// The shop product page follows one price setting, the seller's "Show product prices on CareFind"
// (docs/architecture/CareFind-Price-Visibility.md). With prices off, the page hides the shop price and offers the
// seller's contacts in place of the quantity and Add to cart (decision B-2).
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const h = vi.hoisted(() => ({ product: null, addItem: vi.fn() }))
vi.mock('./shopRepository', () => ({ createShopRepository: () => ({ getProductDetail: async () => h.product }) }))
vi.mock('./CartProvider', () => ({ useCart: () => ({ addItem: h.addItem }) }))
vi.mock('./WishlistProvider', () => ({ useWishlist: () => ({ has: () => false, toggle: () => {} }) }))
vi.mock('./reviewsRepository', () => ({ reviewsRepository: { list: async () => [], avg: async () => ({ avg: 0, count: 0 }) } }))
vi.mock('./qaRepository', () => ({ qaRepository: { list: async () => [] } }))
vi.mock('./recommendationsRepository', () => ({ recommendationsRepository: { trackView: async () => {}, getRecommendations: async () => [] } }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('../../config/supabaseClient', () => ({ supabase: {} }))

import ProductDetail from './ProductDetail'

const item = (businesses) => ({
  id: 'e1', business_id: 'b1', product_id: 'p1', status: 'Active', ecommerce_price_kobo: 650000, is_restricted: false,
  businesses, images: [],
  products: { id: 'p1', name: 'ADVANT 16MG', price: 6500, stock: 20, sale_type: 'retail', price_unit: 'pack' },
})

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/shop/e1']}>
        <Routes><Route path="/shop/:productId" element={<ProductDetail />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => { h.addItem.mockClear() })

describe('ProductDetail: the seller', () => {
  it('names the seller and links its CareFind store', async () => {
    h.product = item({ show_prices: true, name: 'MediPlus', phone: '08031234567' })
    mount()
    expect(await screen.findByText('MediPlus', { exact: false })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Visit store' }).getAttribute('href')).toBe('/store/b1')
  })
})

describe('ProductDetail: seller price setting', () => {
  it('shows the price and adds to the cart when the seller shows prices', async () => {
    h.product = item({ show_prices: true, name: 'MediPlus', phone: '08031234567' })
    mount()
    expect((await screen.findAllByText(/₦6,500/)).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: /Add 1 to Cart/ }))
    expect(h.addItem).toHaveBeenCalledWith(expect.objectContaining({ ecommerce_product_id: 'e1', unit_price_kobo: 650000 }))
  })

  it('hides the price and offers the seller, not the cart, when the seller turned prices off', async () => {
    h.product = item({ show_prices: false, name: 'MediPlus', phone: '08031234567', whatsapp: '08031234567' })
    mount()
    expect(await screen.findByText('Ask for price')).toBeTruthy()
    expect(screen.queryByText(/₦6,500/)).toBeNull()
    expect(screen.queryByRole('button', { name: /to Cart/i })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Increase quantity' })).toBeNull()
    expect(screen.getByRole('group', { name: 'Ask the seller for the price' })).toBeTruthy()
    expect(screen.getByRole('link', { name: /Call seller/ })).toHaveAttribute('href', 'tel:+2348031234567')
    expect(screen.getByRole('link', { name: /WhatsApp seller/ }).getAttribute('href')).toMatch(/^https:\/\/wa\.me\/2348031234567\?text=/)
    expect(h.addItem).not.toHaveBeenCalled()
  })

  it('links to the seller when it has no phone or WhatsApp', async () => {
    h.product = item({ show_prices: false, name: 'MediPlus' })
    mount()
    expect(await screen.findByText('Ask for price')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'View the seller' })).toHaveAttribute('href', '/business/b1')
  })
})
