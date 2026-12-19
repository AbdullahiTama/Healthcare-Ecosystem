import { cleanup, render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../../config/supabaseClient', () => ({ supabase: {} }))

import ProductCard from './ProductCard'

const row = (over = {}) => ({
  id: 'e1',
  business_id: 'b1',
  ecommerce_price_kobo: 650000,
  primary_image_url: null,
  prescription_required: false,
  products: { id: 'p1', name: 'ADVANT 16MG', price: 6500, stock: 20, reorder_level: 5, sale_type: 'retail' },
  businesses: { id: 'b1', name: 'MediPlus Pharmacy', business_type: 'pharmacy', logo_url: null, lat: 6.5, lng: 3.4 },
  ...over,
})

function mount(props = {}) {
  const onAddToCart = vi.fn()
  const onToggleWishlist = vi.fn()
  render(
    <MemoryRouter>
      <ProductCard row={row()} onAddToCart={onAddToCart} onToggleWishlist={onToggleWishlist} variant="shop" {...props} />
    </MemoryRouter>,
  )
  return { onAddToCart, onToggleWishlist }
}

describe('ProductCard (shop)', () => {
  // One setting decides (docs/architecture/CareFind-Price-Visibility.md): the seller's "Show product prices on
  // CareFind". With it off the card hides every price, the shop price included, and offers the seller's contacts in
  // place of Add to cart (decision B-2).
  describe('seller price setting', () => {
    const hidden = (over = {}) => row({ businesses: { id: 'b1', name: 'MediPlus Pharmacy', business_type: 'pharmacy', show_prices: false, phone: '08031234567', whatsapp: '08031234567' }, ...over })

    it('shows the price when the setting is on', () => {
      mount({ row: row({ businesses: { id: 'b1', name: 'MediPlus Pharmacy', business_type: 'pharmacy', show_prices: true } }) })
      expect(screen.getByText('₦6,500')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Add ADVANT 16MG to cart' })).toBeInTheDocument()
    })

    it('hides the shop price and offers the seller instead of the cart when the setting is off', () => {
      const { onAddToCart } = mount({ row: hidden() })
      expect(screen.queryByText('₦6,500')).toBeNull()
      expect(screen.getByText('Ask for price')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /to cart/ })).toBeNull()
      expect(screen.getByRole('link', { name: 'Call MediPlus Pharmacy' })).toHaveAttribute('href', 'tel:+2348031234567')
      expect(screen.getByRole('link', { name: 'WhatsApp MediPlus Pharmacy' }).getAttribute('href')).toMatch(/^https:\/\/wa\.me\/2348031234567/)
      expect(onAddToCart).not.toHaveBeenCalled()
    })

    it('hides the price the public view withheld, even with no seller details', () => {
      mount({ row: row({ businesses: null, products: { id: 'p1', name: 'ADVANT 16MG', price: null, stock: 20, reorder_level: 5 } }) })
      expect(screen.queryByText('₦6,500')).toBeNull()
      expect(screen.getByText('Ask for price')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /to cart/ })).toBeNull()
    })
  })

  it('shows the name, the price in naira and the seller', () => {
    mount()
    expect(screen.getByText('ADVANT 16MG')).toBeInTheDocument()
    expect(screen.getByText('₦6,500')).toBeInTheDocument()
    expect(screen.getByText('MediPlus Pharmacy')).toBeInTheDocument()
  })

  describe('stock badge', () => {
    // A147: "In stock" and "Low stock" only for a figure confirmed in the last week (lib/stockAvailability.js).
    const recent = () => new Date(Date.now() - 2 * 86400e3).toISOString()

    it('says In stock when well stocked and recently confirmed, with the date', () => {
      mount({ row: row({ products: { id: 'p1', name: 'X', price: 6500, stock: 40, reorder_level: 5, stock_checked_at: recent() } }) })
      expect(screen.getByText('In stock')).toBeInTheDocument()
      expect(screen.getByText('Updated 2 days ago')).toBeInTheDocument()
    })

    it('says Low stock at or below the seller’s reorder level', () => {
      mount({ row: row({ products: { id: 'p1', name: 'X', price: 6500, stock: 5, reorder_level: 5, stock_checked_at: recent() } }) })
      expect(screen.getByText('Low stock')).toBeInTheDocument()
    })

    it('never says In stock for an old or undated figure, and still lets the buyer try', () => {
      const old = new Date(Date.now() - 30 * 86400e3).toISOString()
      mount({ row: row({ products: { id: 'p1', name: 'X', price: 6500, stock: 40, stock_checked_at: old } }) })
      expect(screen.queryByText('In stock')).toBeNull()
      expect(screen.getByText('Last recorded in stock')).toBeInTheDocument()
      expect(screen.getByText(/weeks ago · confirm with the seller/)).toBeInTheDocument()
      cleanup()
      mount({ row: row({ products: { id: 'p1', name: 'X', price: 6500, stock: 40 } }) })
      expect(screen.getByText('Stock not confirmed')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Add X to cart/ })).not.toBeDisabled()
    })

    it('says Out of stock and will not add to the cart', () => {
      const { onAddToCart } = mount({ row: row({ products: { id: 'p1', name: 'X', price: 6500, stock: 0, reorder_level: 5 } }) })
      expect(screen.getByText('Out of stock', { selector: 'span' })).toBeInTheDocument()
      const btn = screen.getByRole('button', { name: /X is out of stock/ })
      expect(btn).toBeDisabled()
      fireEvent.click(btn)
      expect(onAddToCart).not.toHaveBeenCalled()
    })
  })

  describe('seller', () => {
    it('marks a known seller as a verified (approved) vendor', () => {
      mount()
      expect(screen.getByLabelText('Verified seller')).toBeInTheDocument()
    })

    it('shows the seller type and the distance when the buyer’s location is known', () => {
      mount({ userCoords: { lat: 6.51, lng: 3.4 } })
      expect(screen.getByText('Pharmacy • 1.1 km away')).toBeInTheDocument()
    })

    it('shows just the type when the buyer’s location is unknown', () => {
      mount({ userCoords: null })
      expect(screen.getByText('Pharmacy')).toBeInTheDocument()
      expect(screen.queryByText(/away/)).toBeNull()
    })

    it('falls back to a neutral seller, with no badge, when the business is hidden', () => {
      mount({ row: row({ businesses: null }) })
      expect(screen.getByText('CareFind seller')).toBeInTheDocument()
      expect(screen.queryByLabelText('Verified seller')).toBeNull()
    })
  })

  describe('rating', () => {
    it('shows the average and the review count', () => {
      mount({ rating: { avg: 4.8, count: 56 } })
      expect(screen.getByText('4.8')).toBeInTheDocument()
      expect(screen.getByText('(56 reviews)')).toBeInTheDocument()
    })

    it('uses the singular for one review', () => {
      mount({ rating: { avg: 5, count: 1 } })
      expect(screen.getByText('(1 review)')).toBeInTheDocument()
    })

    it('shows nothing rather than an invented rating when there are no reviews', () => {
      mount({ rating: { avg: 0, count: 0 } })
      expect(screen.queryByText(/review/)).toBeNull()
    })
  })

  it('keeps the prescription flag visible', () => {
    mount({ row: row({ prescription_required: true }) })
    expect(screen.getByText('Rx')).toBeInTheDocument()
  })

  it('adds the product to the cart with its price and seller', () => {
    const { onAddToCart } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Add ADVANT 16MG to cart' }))
    expect(onAddToCart).toHaveBeenCalledWith(expect.objectContaining({
      ecommerce_product_id: 'e1', product_name: 'ADVANT 16MG', unit_price_kobo: 650000, quantity: 1, vendor_id: 'b1',
    }))
  })

  it('toggles the wishlist and exposes its state', () => {
    const { onToggleWishlist } = mount({ wished: true })
    const heart = screen.getByRole('button', { name: 'Remove from wishlist' })
    expect(heart).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(heart)
    expect(onToggleWishlist).toHaveBeenCalledWith('e1')
  })

  it('links to the product page', () => {
    mount()
    expect(within(document.body).getAllByRole('link')[0]).toHaveAttribute('href', '/shop/e1')
  })
})
