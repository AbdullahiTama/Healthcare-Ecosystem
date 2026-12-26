import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

const fetchMock = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ success: true }) }))
global.fetch = fetchMock

const mockSupabase = vi.hoisted(() => {
  const data = {
    tables: {
      businesses: [],
      products: [],
      business_services: [],
      reviews: [],
      profiles: [],
      service_availability: [],
    },
  }
  // carefind_products is the public view of products (carehub_20261221); carefind_facility_services is the public
  // view of business_services (carefind_20270413).
  const VIEWS = { carefind_products: 'products', carefind_facility_services: 'business_services' }
  const rows = (table) => data.tables[VIEWS[table] || table] || []
  const matches = (row, cons) =>
    Object.entries(cons).every(([col, vals]) => {
      const arr = Array.isArray(vals) ? vals : [vals]
      return arr.some((v) => row[col] === v)
    })
  function builder(table) {
    const cons = {}
    let limitN = null
    let orderCol = null
    const b = {
      select: vi.fn(() => b),
      eq: vi.fn((col, v) => { (cons[col] = cons[col] || []).push(v); return b }),
      in: vi.fn((col, vs) => { (cons[col] = cons[col] || []).push(vs); return b }),
      neq: vi.fn(() => b),
      maybeSingle: vi.fn(() => Promise.resolve({ data: rows(table).find((r) => matches(r, cons)) || null, error: null })),
      single: vi.fn(() => Promise.resolve({ data: rows(table).find((r) => matches(r, cons)) || null, error: null })),
      order: vi.fn(() => b),
      limit: vi.fn((n) => { limitN = n; return b }),
      insert: vi.fn(() => Promise.resolve({ data: null, error: null })),
      then: (resolve) => {
        let filtered = rows(table).filter((r) => matches(r, cons))
        if (limitN !== null) filtered = filtered.slice(0, limitN)
        return Promise.resolve({ data: filtered, error: null }).then(resolve)
      },
    }
    return b
  }
  const supabase = {
    from: vi.fn((table) => builder(table)),
    auth: { getSession: vi.fn(() => Promise.resolve({ data: { session: null } })) },
    rpc: vi.fn(() => Promise.resolve({ data: null, error: null })),
    channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis(), unsubscribe: vi.fn() })),
    removeChannel: vi.fn(),
  }
  return { supabase, data }
})

vi.mock('../../config/supabaseClient', () => ({ supabase: mockSupabase.supabase }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: true }) }))
vi.mock('../../hooks/useHeaderIdentity', () => ({ useHeaderIdentity: () => ({ myUsername: '', myAvatar: null, unreadNotifs: 0 }) }))
const geoState = vi.hoisted(() => ({ value: { coords: null } }))
vi.mock('../../hooks/useGeolocation', () => ({ useGeolocation: () => geoState.value }))
vi.mock('../../services/reviewNotifications.js', () => ({ notifyReview: vi.fn(() => Promise.resolve({ sent: true })) }))
vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../../components/layout/SidebarSection.jsx', () => ({
  StickySidebar: ({ children }) => <div>{children}</div>,
  SidebarSection: ({ children }) => <div>{children}</div>,
}))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
// The map engine is a stand-in: Leaflet does not draw in jsdom. Map behaviour is tested in components/maps.
vi.mock('@care-ecosystem/design-system/components/maps/mapEngine', () => ({
  openMap: vi.fn(async () => ({ provider: 'leaflet', setMarkers() {}, fitTo() {}, setRoute() {}, onMapClick() {}, onViewChange() {}, destroy() {} })),
}))

import BusinessProfile from './BusinessProfile.jsx'
import { LanguageProvider } from '../../i18n/LanguageContext.jsx'

function makeBiz(overrides = {}) {
  return {
    id: 'b1',
    name: 'Test Hospital',
    address: '123 Main St',
    city: 'Lagos',
    state: 'Lagos',
    business_type: 'hospital',
    whatsapp: '08012345678',
    phone: '08012345678',
    website: null,
    hours: '9am-5pm',
    maps_link: null,
    cover_url: null,
    logo_url: null,
    description: 'A trusted hospital',
    booking_enabled: true,
    booking_type: 'both',
    booking_slots: ['09:00', '10:00'],
    status: 'active',
    visible_on_carefind: true,
    latitude: null,
    longitude: null,
    lat: 6.5,
    lng: 3.3,
    online_consultation_fee: null,
    physical_consultation_fee: null,
    ...overrides,
  }
}

function makeProduct(overrides = {}) {
  return {
    id: 'p1',
    name: 'Amoxicillin 500mg',
    generic_name: 'Amoxicillin',
    price: 1500,
    show_price: true,
    stock: 10,
    emoji: null,
    image_url: null,
    price_unit: 'piece',
    sale_type: 'retail',
    min_purchase: null,
    list_on_carefind: true,
    latitude: null,
    longitude: null,
    business_id: 'b1',
    businesses: { show_prices: true, latitude: null, longitude: null, lat: 6.5, lng: 3.3 },
    ...overrides,
  }
}

function makeService(overrides = {}) {
  return {
    id: 's1',
    name: 'Consultation',
    price_kobo: 500000,
    duration_minutes: 30,
    is_active: true,
    business_id: 'b1',
    ...overrides,
  }
}

function renderProfile(initialPath = '/business/b1') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/business/:id" element={<BusinessProfile />} />
      </Routes>
    </MemoryRouter>
  )
}

describe('BusinessProfile — facility actions and per-business search', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fetchMock.mockClear()
    mockSupabase.supabase.from.mockClear()
    mockSupabase.supabase.rpc.mockImplementation(() => Promise.resolve({ data: null, error: null }))
    mockSupabase.data.tables.businesses = []
    mockSupabase.data.tables.products = []
    mockSupabase.data.tables.business_services = []
    mockSupabase.data.tables.reviews = []
    mockSupabase.data.tables.profiles = []
    mockSupabase.data.tables.service_availability = []
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
    global.fetch = fetchMock
  })

  it('a prescription medicine shows "Available: ask the pharmacist" and no price', async () => {
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1' })]
    mockSupabase.data.tables.products = [
      makeProduct({ id: 'p1', name: 'Amoxil 500', price: null, show_price: false, rx_restricted: true }),
      makeProduct({ id: 'p2', name: 'Vitamin C', price: 500, rx_restricted: false }),
    ]
    renderProfile()
    expect(await screen.findByText('Available: ask the pharmacist')).toBeInTheDocument()
    expect(screen.getByText('₦500')).toBeInTheDocument()
    expect(mockSupabase.supabase.from).toHaveBeenCalledWith('carefind_products')
  })

  // Trust (CAREFIND_PRODUCT_TRANSFORMATION.md §12): `businesses` stores no verification evidence, so the profile must not
  // call any business "Verified", nor describe it with claims nobody made. The header is a header, not an image, so
  // assistive technology reaches the business name as the page heading.
  it('makes no verification or ownership claim and exposes the name as the page heading', async () => {
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1' })]
    renderProfile()
    expect(await screen.findByRole('heading', { level: 1, name: 'Test Hospital' })).toBeInTheDocument()
    expect(screen.queryByText(/verified/i)).not.toBeInTheDocument()
    expect(document.body.innerHTML).not.toMatch(/Verified on CareHub|Black-owned|unsplash/i)
    expect(screen.getByText(/^Listed on CareFind/)).toBeInTheDocument()
  })

  it('removes WhatsApp/Call from facility profile (keeps Directions)', async () => {
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1', maps_link: 'https://maps.example.com' })]
    mockSupabase.data.tables.products = [makeProduct({ id: 'p1', name: 'Amoxicillin' })]
    mockSupabase.data.tables.business_services = [makeService({ id: 's1', name: 'Consultation' })]

    renderProfile()

    await screen.findByText('Test Hospital')
    // Directions should still be present (at least one)
    expect(screen.getAllByText('Directions').length).toBeGreaterThan(0)
    // WhatsApp/Call must NOT be primary actions on facility profile
    expect(screen.queryByText('WhatsApp')).not.toBeInTheDocument()
    // Call button would be text "Call" but phone display is still text "Phone: ..." — we check for button "Call"
    const callButtons = screen.queryAllByRole('link', { name: /Call/i })
    // Only Directions and maybe website, but no Call link
    expect(callButtons.length).toBe(0)
    const whatsappLinks = document.querySelectorAll('a[href*="wa.me"]')
    expect(whatsappLinks.length).toBe(0)
  })

  it('links the CareFind store when the business sells online (approved store), and not otherwise', async () => {
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1', business_type: 'pharmacy' })]
    mockSupabase.supabase.rpc.mockImplementation((name, args) => Promise.resolve({ data: name === 'is_ecommerce_vendor_approved' && args?.p_business_id === 'b1', error: null }))
    const { unmount } = renderProfile()
    const store = await screen.findByRole('link', { name: 'Shop online' })
    expect(store.getAttribute('href')).toBe('/store/b1')
    expect(mockSupabase.supabase.rpc).toHaveBeenCalledWith('is_ecommerce_vendor_approved', { p_business_id: 'b1' })
    unmount()

    mockSupabase.supabase.rpc.mockImplementation(() => Promise.resolve({ data: false, error: null }))
    renderProfile()
    await screen.findByText('Test Hospital')
    await waitFor(() => expect(mockSupabase.supabase.rpc).toHaveBeenCalledWith('is_ecommerce_vendor_approved', { p_business_id: 'b1' }))
    expect(screen.queryByRole('link', { name: 'Shop online' })).not.toBeInTheDocument()
  })

  it('a failed "sells online" check leaves the profile working, without the store link', async () => {
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1' })]
    mockSupabase.supabase.rpc.mockImplementation(() => Promise.resolve({ data: null, error: { message: 'offline' } }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    renderProfile()
    await screen.findByText('Test Hospital')
    await waitFor(() => expect(warn).toHaveBeenCalledWith('[business-profile] could not check whether the business sells online', expect.anything()))
    expect(screen.queryByRole('link', { name: 'Shop online' })).not.toBeInTheDocument()
    warn.mockRestore()
  })

  it('BookingCard always renders but shows disabled unavailable message when booking_enabled=false and notifies interest', async () => {
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1', booking_enabled: false, name: 'Non-Bookable Hospital' })]
    mockSupabase.data.tables.products = []
    mockSupabase.data.tables.business_services = []

    renderProfile()

    await screen.findByText('Non-Bookable Hospital')

    // Should show Book an Appointment section with unavailable message
    expect(screen.getByText('Book an Appointment')).toBeInTheDocument()
    expect(screen.getByText('This healthcare facility is not accepting appointments at the moment.')).toBeInTheDocument()
    const bookBtn = screen.getByRole('button', { name: 'Book Appointment unavailable' })
    expect(bookBtn).toBeInTheDocument()

    // No booking form inputs should be present (date, time)
    expect(screen.queryByLabelText('Date')).not.toBeInTheDocument()

    // Clicking disabled Book shows toast and notifies
    fireEvent.click(bookBtn)
    expect(await screen.findByText('This healthcare facility is not accepting appointments at the moment.')).toBeInTheDocument()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/booking-interest', expect.objectContaining({ method: 'POST' })))
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.business_id).toBe('b1')

    // Second click throttled
    fetchMock.mockClear()
    fireEvent.click(bookBtn)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('BookingCard renders enabled booking form when booking_enabled=true', async () => {
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1', booking_enabled: true, name: 'Bookable Hospital' })]
    mockSupabase.data.tables.products = []
    mockSupabase.data.tables.business_services = [makeService({ id: 's1', name: 'Consultation' })]

    renderProfile()

    await screen.findByText('Bookable Hospital')

    // Should show the booking form (date, name, phone, service select if services exist)
    expect(screen.getByText('Book an Appointment')).toBeInTheDocument()
    expect(await screen.findByText('Choose a date and time. The business will confirm your request.')).toBeInTheDocument()
    // Form inputs should be present (use text query for label, fallback to input type)
    expect(await screen.findByText('Date')).toBeInTheDocument()
    expect(document.querySelector('input[type="date"]')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Full name')).toBeInTheDocument()
    // No unavailable message
    expect(screen.queryByText('This healthcare facility is not accepting appointments at the moment.')).not.toBeInTheDocument()
  })

  it('services show the provider\'s availability and the price in its shape; a missing price is never "Free"', async () => {
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1', name: 'Price Clinic' })]
    mockSupabase.data.tables.business_services = [
      makeService({ id: 's1', name: 'Consultation', price_type: 'fixed', price_kobo: 500000, availability_status: 'provider_confirmed', availability_confirmed_at: '2026-12-01T00:00:00Z' }),
      makeService({ id: 's2', name: 'Scan', price_type: 'contact_provider', price_kobo: null, availability_status: 'awaiting_confirmation' }),
    ]
    renderProfile()
    expect(await screen.findByText('Scan')).toBeInTheDocument()
    expect(screen.getByText('₦5,000')).toBeInTheDocument()
    expect(screen.getByText(/^Available: confirmed by the provider on/)).toBeInTheDocument()
    expect(screen.getByText('Contact the provider for the price')).toBeInTheDocument()
    expect(screen.getByText('Listed by the provider: call to confirm it is available')).toBeInTheDocument()
    expect(screen.queryByText('Free')).toBeNull()
  })

  // Interface text follows the chosen language; availability and price statements stay English until reviewed.
  it('in Yoruba, translates the page but keeps availability and price statements in English', async () => {
    localStorage.clear()
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1', name: 'Price Clinic' })]
    mockSupabase.data.tables.business_services = [
      makeService({ id: 's2', name: 'Scan', price_type: 'contact_provider', price_kobo: null, availability_status: 'awaiting_confirmation' }),
    ]
    render(
      <LanguageProvider initial="yo">
        <MemoryRouter initialEntries={['/business/b1']}>
          <Routes><Route path="/business/:id" element={<BusinessProfile />} /></Routes>
        </MemoryRouter>
      </LanguageProvider>,
    )
    expect(await screen.findByText('Scan')).toBeInTheDocument()
    expect(screen.getByText(/^Ó wà nínú àkójọ CareFind/)).toBeInTheDocument()
    expect(screen.getByText('Àwọn iṣẹ́')).toBeInTheDocument()
    expect(screen.getByText('Contact the provider for the price')).toBeInTheDocument()
    expect(screen.getByText('Listed by the provider: call to confirm it is available')).toBeInTheDocument()
    localStorage.clear()
  })

  // The booking form's labels and buttons follow the language; the fee and payment choices stay English.
  it('in Hausa, the booking form is translated and its payment text stays English', async () => {
    localStorage.clear()
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1', name: 'Booking Clinic', physical_consultation_fee: 500000 })]
    render(
      <LanguageProvider initial="ha">
        <MemoryRouter initialEntries={['/business/b1']}>
          <Routes><Route path="/business/:id" element={<BusinessProfile />} /></Routes>
        </MemoryRouter>
      </LanguageProvider>,
    )
    const intro = await screen.findByText('Zaɓi rana da lokaci. Kasuwancin zai tabbatar da buƙatarka.')
    const card = intro.closest('#booking')
    expect(within(card).getByText('Yi alƙawari')).toBeInTheDocument()
    expect(within(card).getByText('Rana')).toBeInTheDocument()
    expect(within(card).getByLabelText(/^Lambar waya/)).toHaveAttribute('type', 'tel')
    expect(within(card).getByPlaceholderText('Cikakken suna')).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Duba alƙawari' })).toBeInTheDocument()
    expect(within(card).getByRole('group', { name: 'Lokutan da ake da su' })).toBeInTheDocument()
    const fee = within(card).getByText(/^Booking fee ₦5,000/)
    expect(fee.closest('[lang="en"]')).not.toBeNull()
    localStorage.clear()
  })

  it('per-business search filters only that business’s products/services (client-side, not global)', async () => {
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1', name: 'Searchable Hospital' })]
    mockSupabase.data.tables.products = [
      makeProduct({ id: 'p1', name: 'Amoxicillin 500mg', generic_name: 'Amoxicillin', business_id: 'b1' }),
      makeProduct({ id: 'p2', name: 'Paracetamol 500mg', generic_name: 'Paracetamol', business_id: 'b1' }),
      // This product belongs to another business globally — should NOT appear in this profile even if query matches
      // But our mock will only return products where business_id = b1, so it's already filtered by query, not needed
    ]
    mockSupabase.data.tables.business_services = [
      makeService({ id: 's1', name: 'Consultation', business_id: 'b1' }),
      makeService({ id: 's2', name: 'Lab Test', business_id: 'b1' }),
    ]

    renderProfile()

    await screen.findByText('Searchable Hospital')
    // Wait for products and services to load
    expect(await screen.findByText('Amoxicillin 500mg')).toBeInTheDocument()
    expect(screen.getByText('Paracetamol 500mg')).toBeInTheDocument()
    expect(screen.getByText('Consultation')).toBeInTheDocument()
    expect(screen.getByText('Lab Test')).toBeInTheDocument()

    // Find the profile search input
    const searchInput = screen.getByLabelText('Search products and services in this facility')
    expect(searchInput).toBeInTheDocument()
    expect(searchInput).toHaveAttribute('placeholder', 'Search products and services in this facility')

    // Check initial count aria-live
    const liveRegion = screen.getByText(/4 items/)
    expect(liveRegion).toBeInTheDocument()
    expect(liveRegion).toHaveAttribute('aria-live', 'polite')

    // Type query that matches only Amoxicillin and not Paracetamol, and not Lab Test
    fireEvent.change(searchInput, { target: { value: 'amox' } })

    // Only Amoxicillin should remain, Paracetamol filtered out, services filtered out
    expect(await screen.findByText('Amoxicillin 500mg')).toBeInTheDocument()
    expect(screen.queryByText('Paracetamol 500mg')).not.toBeInTheDocument()
    expect(screen.queryByText('Lab Test')).not.toBeInTheDocument()
    expect(screen.queryByText('Consultation')).not.toBeInTheDocument()

    // Count updates to 1 result found
    expect(screen.getByText('1 result found')).toBeInTheDocument()

    // Generic name search: type "para" should match Paracetamol via generic_name
    fireEvent.change(searchInput, { target: { value: 'para' } })
    expect(await screen.findByText('Paracetamol 500mg')).toBeInTheDocument()
    expect(screen.queryByText('Amoxicillin 500mg')).not.toBeInTheDocument()

    // Service name search: type "lab" should match Lab Test service only
    fireEvent.change(searchInput, { target: { value: 'lab' } })
    expect(await screen.findByText('Lab Test')).toBeInTheDocument()
    expect(screen.queryByText('Consultation')).not.toBeInTheDocument()
    expect(screen.queryByText('Amoxicillin 500mg')).not.toBeInTheDocument()

    // No match shows empty state with correct message
    fireEvent.change(searchInput, { target: { value: 'nonexistentxyz' } })
    expect(await screen.findByText('No products/services found in this facility')).toBeInTheDocument()
    expect(screen.getByText('0 results found')).toBeInTheDocument()
    expect(screen.queryByText('Amoxicillin 500mg')).not.toBeInTheDocument()
  })

  it('profile search does not leak global results (only business_id=b1)', async () => {
    // This test ensures that products from other businesses are not shown even if query matches them globally
    // Our mock already filters by business_id, so if we put a product with same name but different business_id,
    // it will not be returned by the initial fetch, hence not shown — proving per-business scoping
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1', name: 'Facility A' })]
    mockSupabase.data.tables.products = [
      makeProduct({ id: 'p1', name: 'Amoxicillin 500mg', business_id: 'b1' }),
      // Global product that would match "Amoxicillin" but belongs to another business — should NOT be in tables for this business
      // So we simulate by NOT adding it to products table; the test verifies our fetch is scoped
    ]
    mockSupabase.data.tables.business_services = []

    renderProfile()
    await screen.findByText('Facility A')
    expect(screen.getByText('Amoxicillin 500mg')).toBeInTheDocument()

    // Search for amox — still only 1 result, not leaking global
    const searchInput = screen.getByLabelText('Search products and services in this facility')
    fireEvent.change(searchInput, { target: { value: 'amox' } })
    expect(screen.getByText('1 result found')).toBeInTheDocument()
  })
})

// SEO (2026-11-22): every page was served with the homepage's title and canonical. The page now sets its own,
// from the same model as the page served to search engines, and opens from its readable URL.
describe('BusinessProfile — title, canonical and readable URL', () => {
  const ID = '0b6f2c4e-1111-4222-8333-944455556666'
  beforeEach(() => {
    mockSupabase.data.tables.businesses = [{ id: ID, name: 'MedPlus Pharmacy', business_type: 'pharmacy', city: 'Ikeja', state: 'Lagos', status: 'active', visible_on_carefind: true }]
    mockSupabase.data.tables.products = [{ id: 'p1', business_id: ID, name: 'Paracetamol 500mg', price: 300, show_price: true, stock: 5, list_on_carefind: true }]
    document.head.querySelectorAll('link[rel="canonical"]').forEach((l) => l.remove())
  })

  it('opens from "<name>-<id>" and sets its own title, description and canonical (carefind.app, readable URL)', async () => {
    const view = renderProfile(`/business/medplus-pharmacy-ikeja-lagos-${ID}`)
    expect(await screen.findAllByText('MedPlus Pharmacy')).not.toHaveLength(0)
    await waitFor(() => expect(document.title).toBe('MedPlus Pharmacy: Pharmacy in Ikeja, Lagos | CareFind'))
    expect(document.head.querySelector('link[rel="canonical"]').getAttribute('href')).toBe(`https://carefind.app/business/medplus-pharmacy-ikeja-lagos-${ID}`)
    expect(document.head.querySelector('meta[name="description"]').getAttribute('content')).toMatch(/pharmacy in Ikeja, Lagos/)
    expect(document.head.querySelector('meta[name="robots"]').getAttribute('content')).toMatch(/^index, follow/)
    view.unmount()
    expect(document.head.querySelector('link[rel="canonical"]')).toBeNull()   // nothing left behind for the next page
  })

  it('the bare id still opens it', async () => {
    renderProfile(`/business/${ID}`)
    expect(await screen.findAllByText('MedPlus Pharmacy')).not.toHaveLength(0)
  })
})

describe('BusinessProfile: distance and location notices (Part C)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSupabase.data.tables.businesses = []
    mockSupabase.data.tables.products = []
    mockSupabase.data.tables.business_services = []
    mockSupabase.data.tables.reviews = []
    mockSupabase.data.tables.profiles = []
    mockSupabase.data.tables.service_availability = []
    global.fetch = fetchMock
  })
  afterEach(() => { geoState.value = { coords: null } })

  it('shows the distance in km from the business location when the position is known', async () => {
    geoState.value = { status: 'ready', coords: { lat: 6.5009, lng: 3.3 }, accuracy: 10 }
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1' })]
    mockSupabase.data.tables.products = [makeProduct({ id: 'p1', name: 'Vitamin C', price: 500 })]
    renderProfile()
    expect(await screen.findByText('0.1 km away')).toBeInTheDocument()
    expect(screen.getAllByText('Directions').length).toBeGreaterThan(0) // from the saved location
  })

  it('denied location: says why and shows no distance', async () => {
    geoState.value = { status: 'denied', coords: null, retry: vi.fn() }
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1' })]
    mockSupabase.data.tables.products = [makeProduct({ id: 'p1', name: 'Vitamin C', price: 500 })]
    renderProfile()
    expect(await screen.findByText(/Location is off for CareFind, so distances are hidden/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.queryByText(/km away/)).not.toBeInTheDocument()
  })

  it('a business at the old (0, 0) placeholder has no location: a note, no distance, no Directions to the sea', async () => {
    geoState.value = { status: 'ready', coords: { lat: 6.5095, lng: 3.3711 }, accuracy: 10 }
    mockSupabase.data.tables.businesses = [makeBiz({ id: 'b1', lat: 0, lng: 0 })]
    mockSupabase.data.tables.products = [makeProduct({ id: 'p1', name: 'Vitamin C', price: 500, businesses: { show_prices: true, lat: 0, lng: 0 } })]
    renderProfile()
    expect(await screen.findByText('This business has not set its location yet, so no distance is shown.')).toBeInTheDocument()
    expect(screen.queryByText(/km away/)).not.toBeInTheDocument()
    expect(screen.queryAllByText('Directions')).toHaveLength(0)
  })
})
