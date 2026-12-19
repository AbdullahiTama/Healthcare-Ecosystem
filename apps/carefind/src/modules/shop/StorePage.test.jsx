// A seller's store on CareFind (/store/:businessId): shown only for a publicly listed business whose online store is
// approved; its products are the Shop's own cards (add to cart through the shared cart); its website is linked only by
// its public addresses (/site/<slug>, or the custom domain once verified). The product page and the business profile
// link here.
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const h = vi.hoisted(() => ({
  business: null, approved: true, website: null, products: [], productsError: null, storeError: null,
  addItem: vi.fn(), getStoreProducts: vi.fn(), getStoreStatus: vi.fn(),
}))
vi.mock('./shopRepository', () => ({
  createShopRepository: () => ({ getStoreProducts: h.getStoreProducts, getStoreStatus: h.getStoreStatus }),
}))
vi.mock('../business-profiles-reviews/repositories', () => ({
  businessProfileRepository: { getBusinessById: async () => { if (h.storeError) throw h.storeError; return h.business } },
}))
vi.mock('./CartProvider', () => ({ useCart: () => ({ addItem: h.addItem, count: 0 }) }))
vi.mock('./WishlistProvider', () => ({ useWishlist: () => ({ has: () => false, toggle: () => {} }) }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('../../config/supabaseClient', () => ({ supabase: {} }))

import StorePage, { websiteHref, matchesStoreSearch } from './StorePage'

const BIZ = 'a0000000-0000-4000-8000-000000000001'
const KEMI = { id: BIZ, name: 'Kemi Pharmacy', business_type: 'pharmacy', city: 'Ikeja', state: 'Lagos', status: 'active', visible_on_carefind: true, logo_url: null, description: 'Your neighbourhood pharmacy' }
const listing = (id, name, over = {}) => ({
  id, business_id: BIZ, product_id: `p-${id}`, status: 'Active', category: 'medicine', ecommerce_price_kobo: 55000, is_restricted: false,
  businesses: { id: BIZ, name: 'Kemi Pharmacy', business_type: 'pharmacy', show_prices: true },
  products: { id: `p-${id}`, name, generic_name: null, price: 550, stock: 12 }, primary_image_url: null, ...over,
})

function mount(path = `/store/${BIZ}`) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path="/store/:businessId" element={<StorePage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  Object.assign(h, { business: KEMI, approved: true, website: null, products: [], productsError: null, storeError: null })
  h.addItem.mockClear()
  h.getStoreStatus.mockReset().mockImplementation(async () => ({ approved: h.approved, website: h.website }))
  h.getStoreProducts.mockReset().mockImplementation(async () => { if (h.productsError) throw h.productsError; return h.products })
})

describe('StorePage: who has a store', () => {
  it('shows an approved seller: name, type, place, its products, and a link to its profile', async () => {
    h.products = [listing('e1', 'Panadol 500mg'), listing('e2', 'Vitamin C 1000mg')]
    mount()
    expect(await screen.findByRole('heading', { level: 1, name: 'Kemi Pharmacy' })).toBeTruthy()
    expect(screen.getByText('Approved seller on CareFind')).toBeTruthy()
    expect(screen.getByText('Ikeja, Lagos')).toBeTruthy()
    expect(await screen.findByText('Panadol 500mg')).toBeTruthy()
    expect(screen.getByText('Vitamin C 1000mg')).toBeTruthy()
    expect(screen.getByText('2 products on the CareFind Shop')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Business profile and reviews' }).getAttribute('href')).toMatch(new RegExp(`^/business/.*${BIZ}$`))
    expect(h.getStoreProducts).toHaveBeenCalledWith(BIZ)
  })

  it('accepts the slugged address too', async () => {
    mount(`/store/kemi-pharmacy-ikeja-${BIZ}`)
    expect(await screen.findByRole('heading', { level: 1, name: 'Kemi Pharmacy' })).toBeTruthy()
  })

  it('is not available for a business whose online store is not approved, and reads no products', async () => {
    h.approved = false
    mount()
    expect(await screen.findByText('This store is not available')).toBeTruthy()
    expect(screen.getByText('Kemi Pharmacy does not sell on the CareFind Shop right now.')).toBeTruthy()
    expect(screen.getByRole('link', { name: "See Kemi Pharmacy's profile" })).toBeTruthy()
    expect(h.getStoreProducts).not.toHaveBeenCalled()
  })

  it('is not available for a hidden, suspended or unknown business, and never asks whether it sells', async () => {
    for (const business of [{ ...KEMI, visible_on_carefind: false }, { ...KEMI, status: 'suspended' }, null]) {
      h.business = business
      h.getStoreStatus.mockClear()
      const { unmount } = mount()
      expect(await screen.findByText('This store is not available')).toBeTruthy()
      expect(screen.queryByRole('link', { name: /profile/ })).toBeNull()
      expect(h.getStoreStatus).not.toHaveBeenCalled()
      expect(h.getStoreProducts).not.toHaveBeenCalled()
      unmount()
    }
  })

  it('is not available for an address that is not a store id', async () => {
    mount('/store/not-a-store')
    expect(await screen.findByText('This store is not available')).toBeTruthy()
    expect(h.getStoreStatus).not.toHaveBeenCalled()
  })
})

describe('StorePage: the website link', () => {
  it('links the published website at its CareFind address', async () => {
    h.website = { slug: 'kemi-pharmacy', path: '/site/kemi-pharmacy', custom_domain: null }
    mount()
    const link = await screen.findByRole('link', { name: 'Visit website' })
    expect(link.getAttribute('href')).toBe('/site/kemi-pharmacy')
  })

  it('links a verified custom domain in a new tab (the server sends it only once verified)', async () => {
    h.website = { slug: 'kemi-pharmacy', path: '/site/kemi-pharmacy', custom_domain: 'www.kemi.ng' }
    mount()
    const link = await screen.findByRole('link', { name: 'Website: www.kemi.ng (opens in a new tab)' })
    expect(link.getAttribute('href')).toBe('https://www.kemi.ng')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toMatch(/noopener/)
  })

  it('shows no website link when there is no published website', async () => {
    mount()
    await screen.findByRole('heading', { level: 1, name: 'Kemi Pharmacy' })
    expect(screen.queryByRole('link', { name: /website/i })).toBeNull()
  })

  it('websiteHref builds only the public addresses', () => {
    expect(websiteHref(null)).toBeNull()
    expect(websiteHref({ slug: 'a-b', custom_domain: null })).toEqual({ href: '/site/a-b', label: 'Visit website', external: false })
    expect(websiteHref({ slug: 'a-b', path: '/site/a-b', custom_domain: 'shop.a.ng' })).toEqual({ href: 'https://shop.a.ng', label: 'shop.a.ng', external: true })
  })
})

describe('StorePage: products', () => {
  it('adds to the shared cart from a product card', async () => {
    h.products = [listing('e1', 'Panadol 500mg')]
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Add Panadol 500mg to cart' }))
    await waitFor(() => expect(h.addItem).toHaveBeenCalledWith(expect.objectContaining({ ecommerce_product_id: 'e1' })))
  })

  it('searches the store by name, generic name and category', async () => {
    h.products = [listing('e1', 'Panadol 500mg', { products: { id: 'p1', name: 'Panadol 500mg', generic_name: 'Paracetamol', stock: 5 } }), listing('e2', 'Vitamin C 1000mg', { category: 'wellness' })]
    mount()
    await screen.findByText('Panadol 500mg')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search this store' }), { target: { value: 'paracetamol' } })
    expect(screen.getByText('1 product found')).toBeTruthy()
    expect(screen.queryByText('Vitamin C 1000mg')).toBeNull()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search this store' }), { target: { value: 'zzz' } })
    expect(screen.getByText('No products found for "zzz"')).toBeTruthy()
    expect(matchesStoreSearch(listing('e3', 'Zinc', { category: 'wellness' }), 'WELL')).toBe(true)
  })

  it('says so when the approved seller has nothing on the Shop right now', async () => {
    mount()
    expect(await screen.findByText('No products on the CareFind Shop right now')).toBeTruthy()
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('shows an error with a retry when the products cannot be read', async () => {
    h.productsError = new Error('network')
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mount()
    expect(await screen.findByText("Could not load this store's products")).toBeTruthy()
    h.productsError = null
    h.products = [listing('e1', 'Panadol 500mg')]
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Panadol 500mg')).toBeTruthy()
    spy.mockRestore()
  })

  it('shows an error with a retry when the store cannot be read', async () => {
    h.storeError = new Error('network')
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mount()
    expect(await screen.findByText("We couldn't load this store. Please try again.")).toBeTruthy()
    h.storeError = null
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Kemi Pharmacy' })).toBeTruthy()
    spy.mockRestore()
  })
})
