// When Shop is embedded in the Search page, the Filters sheet (owned by Search) is the only filter UI — Shop's own
// controls are hidden. The sheet's values must therefore reach Shop and actually narrow/sort the catalogue.
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const rows = vi.hoisted(() => [
  { id: 'b', business_id: 'b1', ecommerce_price_kobo: 150000, ecommerce_category: 'Antibiotics', prescription_required: true, active_at: '2026-01-02',
    products: { id: 'pb', name: 'Bravo', price: 1500, stock: 10, sale_type: 'retail', category: 'brand' } },
  { id: 'a', business_id: 'b1', ecommerce_price_kobo: 50000, ecommerce_category: 'Pain', prescription_required: false, active_at: '2026-01-03',
    products: { id: 'pa', name: 'Alpha', price: 500, stock: 10, sale_type: 'retail', category: 'brand' } },
  { id: 'c', business_id: 'b1', ecommerce_price_kobo: 20000, ecommerce_category: 'Pain', prescription_required: false, active_at: '2026-01-01',
    products: { id: 'pc', name: 'Charlie', price: 200, stock: 0, sale_type: 'retail', category: 'brand' } },
])

vi.mock('./shopRepository', () => ({ createShopRepository: () => ({ getActiveProducts: async () => rows }) }))
vi.mock('./reviewsRepository', () => ({ reviewsRepository: { avg: async () => ({ avg: 0, count: 0 }) } }))
vi.mock('./wishlistRepository', () => ({ wishlistRepository: { getAll: () => [], getAllAsync: async () => [], toggle: (id) => [id] } }))
vi.mock('../../config/supabaseClient', () => ({ supabase: { auth: { getUser: async () => ({ data: { user: null } }) } } }))

import Shop from './Shop'
import { CartProvider } from './CartProvider'
import { WishlistProvider } from './WishlistProvider'

const DEFAULTS = { priceMin: '', priceMax: '', category: 'all', showRxOnly: false, confirmedOnly: false, sort: 'popular' }

function mount(props) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WishlistProvider><CartProvider><Shop embedded {...props} /></CartProvider></WishlistProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

// The grid cards expose one "Add <name> to cart" button each, in render order.
const shown = () => screen.queryAllByRole('button', { name: /^Add .+ to cart$/ }).map((b) => b.getAttribute('aria-label').replace(/^Add | to cart$/g, ''))
const settled = () => waitFor(() => expect(shown().length).toBeGreaterThan(0))

describe('Shop embedded: filters from the Search sheet', () => {
  it('without a filters prop: every item with stock, sold-out never listed', async () => {
    mount()
    await settled()
    expect(shown()).toEqual(['Bravo', 'Alpha'])
  })

  it('applies the min and max price (entered in naira)', async () => {
    mount({ filters: { ...DEFAULTS, priceMin: '1000' } })
    await settled()
    expect(shown()).toEqual(['Bravo'])
  })

  it('applies the max price', async () => {
    mount({ filters: { ...DEFAULTS, priceMax: '600' } })
    await settled()
    expect(shown()).toEqual(['Alpha'])
  })

  it('applies Rx only', async () => {
    mount({ filters: { ...DEFAULTS, showRxOnly: true } })
    await settled()
    expect(shown()).toEqual(['Bravo'])
  })

  it('"Stock confirmed this week" keeps only items whose stock was updated in the last 7 days', async () => {
    const alpha = rows[1]
    const original = alpha.products
    alpha.products = { ...original, stock_checked_at: new Date(Date.now() - 86_400_000).toISOString() }
    try {
      mount({ filters: { ...DEFAULTS, confirmedOnly: true } })
      await settled()
      expect(shown()).toEqual(['Alpha'])
    } finally { alpha.products = original }
  })

  it('with nothing confirmed, says why the list is empty and how to see every item', async () => {
    mount({ filters: { ...DEFAULTS, confirmedOnly: true } })
    expect(await screen.findByText('No stock confirmed this week')).toBeInTheDocument()
    expect(screen.getByText(/Turn off "Stock confirmed this week" to see every item/)).toBeInTheDocument()
    expect(shown()).toEqual([])
  })

  it('applies the category', async () => {
    mount({ filters: { ...DEFAULTS, category: 'Antibiotics' } })
    await settled()
    expect(shown()).toEqual(['Bravo'])
  })

  it('sorts by price, low to high and high to low', async () => {
    const { unmount } = mount({ filters: { ...DEFAULTS, sort: 'price_asc' } })
    await settled()
    expect(shown()).toEqual(['Alpha', 'Bravo'])
    unmount()

    mount({ filters: { ...DEFAULTS, sort: 'price_desc' } })
    await settled()
    expect(shown()).toEqual(['Bravo', 'Alpha'])
  })

  // docs/architecture/CareFind-Price-Visibility.md: an item whose seller hides prices has no price to filter or sort
  // by. It is left out of a price range, goes last in a price sort, and offers no Add to cart.
  describe('a seller who hides prices', () => {
    const hidden = { id: 'd', business_id: 'b2', ecommerce_price_kobo: 10000, ecommerce_category: 'Pain', prescription_required: false, active_at: '2026-01-04',
      businesses: { id: 'b2', name: 'Quiet Pharmacy', show_prices: false },
      products: { id: 'pd', name: 'Delta', price: 100, stock: 10, sale_type: 'retail', category: 'brand' } }
    beforeEach(() => { rows.push(hidden) })
    afterEach(() => { rows.splice(rows.indexOf(hidden), 1) })
    const names = () => screen.getAllByText(/^(Alpha|Bravo|Delta)$/).map((el) => el.textContent)

    it('goes last in a price sort, either way, and is not offered for the cart', async () => {
      const { unmount } = mount({ filters: { ...DEFAULTS, sort: 'price_asc' } })
      await settled()
      expect(names()).toEqual(['Alpha', 'Bravo', 'Delta'])
      expect(shown()).toEqual(['Alpha', 'Bravo'])
      unmount()

      mount({ filters: { ...DEFAULTS, sort: 'price_desc' } })
      await settled()
      expect(names()).toEqual(['Bravo', 'Alpha', 'Delta'])
    })

    it('is left out of a price range (its hidden ₦100 is not matched)', async () => {
      mount({ filters: { ...DEFAULTS, priceMax: '600' } })
      await settled()
      expect(names()).toEqual(['Alpha'])
    })
  })

  it('reports its categories so the sheet can offer them', async () => {
    const onCategoriesChange = vi.fn()
    mount({ filters: DEFAULTS, onCategoriesChange })
    await waitFor(() => expect(onCategoriesChange).toHaveBeenCalledWith(['all', 'Antibiotics', 'Pain']))
  })
})
