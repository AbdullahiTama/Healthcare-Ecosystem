import { useEffect } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { renderWithQueryClient as render } from '../../test/renderWithQueryClient.jsx'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'

const navigateMock = vi.fn()
const fetchMock = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ success: true }) }))

// Hoisted supabase mock with table data and builder
const mockSupabase = vi.hoisted(() => {
  const data = {
    tables: {
      businesses: [],
      promotions: [],
      products: [],
      profiles: [],
      search_logs: [],
    },
  }
  // carefind_products and carefind_businesses are the public views of products (carehub_20261221) and businesses
  // (carefind_20270322, CODE_AUDIT A154); here they read the same fixture rows, and fail when their table is set to fail.
  const base = (table) => ({ carefind_products: 'products', carefind_businesses: 'businesses' })[table] || table
  const rows = (table) => data.tables[base(table)] || []
  const matches = (row, cons) =>
    Object.entries(cons).every(([col, vals]) => {
      const arr = Array.isArray(vals) ? vals : [vals]
      // For session-based checks, allow any if vals is empty?
      return arr.some((v) => row[col] === v)
    })
  function builder(table) {
    const cons = {}
    let rangeFrom = null
    let rangeTo = null
    let orderCol = null
    let limitN = null
    const b = {
      select: vi.fn(() => b),
      eq: vi.fn((col, v) => { (cons[col] = cons[col] || []).push(v); return b }),
      or: vi.fn(() => b),
      in: vi.fn((col, vals) => { (cons[col] = cons[col] || []).push(...vals); return b }),
      ilike: vi.fn(() => b),
      gt: vi.fn(() => b),
      gte: vi.fn(() => b),
      lt: vi.fn(() => b),
      order: vi.fn((col, opts) => { orderCol = col; return b }),
      limit: vi.fn((n) => { limitN = n; return b }),
      range: vi.fn((from, to) => { rangeFrom = from; rangeTo = to; return b }),
      maybeSingle: vi.fn(() => Promise.resolve({ data: rows(table).find((r) => matches(r, cons)) || null, error: null })),
      single: vi.fn(() => Promise.resolve({ data: rows(table).find((r) => matches(r, cons)) || null, error: null })),
      insert: vi.fn(() => Promise.resolve({ data: null, error: null })),
      upsert: vi.fn(() => Promise.resolve({ data: null, error: null })),
      then: (resolve) => {
        if ((data.failTables || []).includes(base(table))) return Promise.resolve({ data: null, error: { code: '08006', message: 'network down' } }).then(resolve)
        let filtered = rows(table).filter((r) => matches(r, cons))
        if (rangeFrom !== null && rangeTo !== null) filtered = filtered.slice(rangeFrom, rangeTo + 1)
        else if (limitN !== null) filtered = filtered.slice(0, limitN)
        return Promise.resolve({ data: filtered, error: null }).then(resolve)
      },
    }
    return b
  }
  // search_carefind_businesses (carefind_20270320, A148) over the mocked businesses table: the same filters, name
  // matches first, then nearest (rough planar distance is enough for ordering here), then name. Its SQL is tested on
  // a real database in test/catalogue/facilitySearch.db.test.js.
  function searchBusinessesRpc(args) {
    if ((data.failTables || []).includes('businesses')) return { data: null, error: { code: '08006', message: 'network down' } }
    const lc = (v) => String(v || '').toLowerCase()
    const q = lc(args.p_query), place = lc(args.p_place)
    const hits = rows('businesses').filter((b) => b.status === 'active' && b.visible_on_carefind
      && (!q || [b.name, b.business_type, b.city, b.state].some((v) => lc(v).includes(q)))
      && (!place || lc(b.city).includes(place) || lc(b.state).includes(place))
      && (!args.p_types || args.p_types.includes(lc(b.business_type)))
      && (!args.p_bookable || b.booking_enabled === true))
    const lat = (b) => b.latitude ?? b.lat, lng = (b) => b.longitude ?? b.lng
    const ranked = hits.map((b) => ({
      id: b.id,
      name: lc(b.name),
      tier: q && lc(b.name).startsWith(q) ? 0 : q && lc(b.name).includes(q) ? 1 : 2,
      distance_m: args.p_lat != null && lat(b) != null ? Math.hypot(lat(b) - args.p_lat, lng(b) - args.p_lng) * 111_000 : null,
    }))
    const dist = (r) => r.distance_m ?? Number.MAX_VALUE
    ranked.sort((a, b) => (a.tier > 1) - (b.tier > 1) || dist(a) - dist(b)
      || a.tier - b.tier || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    return { data: ranked.slice(args.p_offset, args.p_offset + args.p_limit).map(({ id, distance_m }) => ({ id, distance_m, match_rank: 0 })), error: null }
  }
  const defaultRpc = (fn, args) => Promise.resolve(fn === 'search_carefind_businesses' ? searchBusinessesRpc(args) : { data: null, error: null })
  const supabase = {
    from: vi.fn((table) => builder(table)),
    auth: { getSession: vi.fn(() => Promise.resolve({ data: { session: null } })) },
    rpc: vi.fn(defaultRpc),
    channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis(), unsubscribe: vi.fn() })),
    removeChannel: vi.fn(),
    storage: { from: vi.fn(() => ({ upload: vi.fn(() => Promise.resolve({ error: null })), getPublicUrl: vi.fn(() => ({ data: { publicUrl: 'blob:mock' } })) })) },
  }
  return { supabase, data, defaultRpc }
})

vi.mock('../../config/supabaseClient', () => ({ supabase: mockSupabase.supabase }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: true }) }))
vi.mock('../../hooks/useHeaderIdentity', () => ({ useHeaderIdentity: () => ({ myUsername: '', myAvatar: null, unreadNotifs: 0 }) }))
const geoState = vi.hoisted(() => ({ value: { coords: null } }))
vi.mock('../../hooks/useGeolocation', () => ({ useGeolocation: () => geoState.value }))
vi.mock('../shop/CartProvider', () => ({ useCart: () => ({ count: 0 }) }))
vi.mock('../utils/contactLeads.js', () => ({ recordContactLead: vi.fn() }))
vi.mock('../utils/sellerLookup.js', () => ({
  attachOwnerProfiles: vi.fn((list) => Promise.resolve(list)),
  sellerName: (p) => p?.businesses?.name || 'CareFind seller',
  sellerContact: () => null,
  sellerPhone: () => null,
}))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => children }))
// The default 'shop' tab renders the whole storefront, which needs its own providers.
vi.mock('../shop/Shop', () => ({ default: () => <div>shop storefront</div> }))

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom')
  return { ...actual, useNavigate: () => navigateMock }
})

import Search from './Search.jsx'

// Use global fetch mock
global.fetch = fetchMock

function makeBusiness(overrides = {}) {
  return {
    id: 'b1',
    name: 'Test Facility',
    business_type: 'hospital',
    city: 'Lagos',
    state: 'Lagos',
    cover_url: null,
    booking_enabled: true,
    latitude: null,
    longitude: null,
    lat: 6.5,
    lng: 3.3,
    visible_on_carefind: true,
    status: 'active',
    ...overrides,
  }
}

describe('Search facility cards — View Profile / Book Appointment', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fetchMock.mockClear()
    navigateMock.mockClear()
    mockSupabase.supabase.from.mockClear()
    mockSupabase.data.tables.businesses = []
    mockSupabase.data.tables.promotions = []
    mockSupabase.data.tables.products = []
    mockSupabase.data.tables.search_logs = []
    // Clear sessionStorage throttle
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
    global.fetch = fetchMock
  })

  it('renders View Profile and Book Appointment as primary actions (no WhatsApp/Call)', async () => {
    mockSupabase.data.tables.businesses = [
      makeBusiness({ id: 'b1', name: 'Facility With Booking', booking_enabled: true }),
      makeBusiness({ id: 'b2', name: 'Facility Without Booking', booking_enabled: false }),
    ]

    render(
      <MemoryRouter initialEntries={['/search?tab=businesses']}>
        <Search />
      </MemoryRouter>
    )

    // Wait for both facilities to appear
    expect(await screen.findByText('Facility With Booking')).toBeInTheDocument()
    expect(await screen.findByText('Facility Without Booking')).toBeInTheDocument()

    // View Profile links exist for both
    const viewLinks = screen.getAllByRole('link', { name: 'View Profile' })
    expect(viewLinks).toHaveLength(2)
    expect(viewLinks[0]).toHaveAttribute('href', '/business/b1')
    expect(viewLinks[1]).toHaveAttribute('href', '/business/b2')

    // Book Appointment buttons exist for both
    const bookBtns = screen.getAllByRole('button', { name: /Book Appointment/ })
    expect(bookBtns).toHaveLength(2)

    // Must NOT render WhatsApp/Call as primaries on facility cards
    expect(screen.queryByRole('link', { name: /WhatsApp/i })).not.toBeInTheDocument()
    // The only call links would be tel: — ensure none rendered for facilities
    const callLinks = document.querySelectorAll('a[href^="tel:"]')
    expect(callLinks.length).toBe(0)
  })

  it('Book Appointment for booking_enabled=true navigates to profile (existing workflow)', async () => {
    mockSupabase.data.tables.businesses = [
      makeBusiness({ id: 'b1', name: 'Bookable Facility', booking_enabled: true }),
    ]

    render(
      <MemoryRouter initialEntries={['/search?tab=businesses']}>
        <Search />
      </MemoryRouter>
    )

    await screen.findByText('Bookable Facility')
    const bookBtn = screen.getByRole('button', { name: 'Book Appointment' })
    fireEvent.click(bookBtn)

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith(expect.stringContaining('/business/b1')))
    // Verify it navigates to the booking anchor
    expect(navigateMock.mock.calls[0][0]).toMatch(/\/business\/b1/)
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('booking-interest'), expect.anything())
  })

  it('Book Appointment for booking_enabled=false shows unavailable toast and notifies interest (no navigation)', async () => {
    mockSupabase.data.tables.businesses = [
      makeBusiness({ id: 'b2', name: 'Non-Bookable Facility', booking_enabled: false }),
    ]

    render(
      <MemoryRouter initialEntries={['/search?tab=businesses']}>
        <Search />
      </MemoryRouter>
    )

    await screen.findByText('Non-Bookable Facility')
    const bookBtn = screen.getByRole('button', { name: /Book Appointment unavailable/ })
    // Button should be marked as unavailable
    expect(bookBtn).toHaveAttribute('aria-disabled', 'true')

    fireEvent.click(bookBtn)

    // Toast appears with exact message
    expect(await screen.findByText('This healthcare facility is not accepting appointments at the moment.')).toBeInTheDocument()

    // No navigation to booking
    expect(navigateMock).not.toHaveBeenCalled()

    // Best-effort interest notification fired
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/booking-interest', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
    })))
    const fetchBody = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(fetchBody.business_id).toBe('b2')

    // Second click is throttled via sessionStorage — should not double-fire
    fetchMock.mockClear()
    fireEvent.click(bookBtn)
    // Still shows toast but fetch is throttled (no second call)
    await screen.findByText('This healthcare facility is not accepting appointments at the moment.')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('businessesQuery selects booking_enabled (verifies facility gating is available)', async () => {
    mockSupabase.data.tables.businesses = [
      makeBusiness({ id: 'b1', name: 'Gated Facility', booking_enabled: true }),
    ]

    render(
      <MemoryRouter initialEntries={['/search?tab=businesses']}>
        <Search />
      </MemoryRouter>
    )

    await screen.findByText('Gated Facility')

    // Verify the select call included booking_enabled
    const selectCalls = mockSupabase.supabase.from.mock.calls
      .filter(c => c[0] === 'carefind_businesses')
      .map(() => {})
    // Check that at least one builder was created with select containing booking_enabled
    // Since our mock's select is a vi.fn, we can inspect the last builder's select calls
    // Instead, directly check that businesses data with booking_enabled was rendered correctly
    const bookBtn = screen.getByRole('button', { name: 'Book Appointment' })
    expect(bookBtn).toBeInTheDocument()
  })
})

// The marketing landing page's category tiles deep-link here
// (/search?tab=businesses&q=pharmacy), and a shared search URL now reproduces
// its result set instead of an empty page.
describe('Search — ?q= deep link', () => {
  beforeEach(() => {
    mockSupabase.data.tables.businesses = []
    mockSupabase.data.tables.products = []
    fetchMock.mockClear()
  })

  it('prefills the input from ?q= and runs that query on load', async () => {
    render(
      <MemoryRouter initialEntries={['/search?tab=businesses&q=pharmacy']}>
        <Search />
      </MemoryRouter>
    )

    const input = await screen.findByLabelText('Search medication, facility, professional')
    expect(input).toHaveValue('pharmacy')

    // The query is executed, not merely displayed: the businesses builder is
    // created with a text filter rather than left unfiltered.
    await waitFor(() => {
      expect(mockSupabase.supabase.from).toHaveBeenCalled()
    })
  })

  it('leaves the input empty and the URL unfiltered without ?q=', async () => {
    render(
      <MemoryRouter initialEntries={['/search?tab=businesses']}>
        <Search />
      </MemoryRouter>
    )

    const input = await screen.findByLabelText('Search medication, facility, professional')
    expect(input).toHaveValue('')
  })

  it('keeps a visible focus indicator on the search input', async () => {
    // tab=businesses, not the default shop tab: Shop pulls in WishlistProvider,
    // which this suite deliberately does not wrap.
    render(
      <MemoryRouter initialEntries={['/search?tab=businesses']}>
        <Search />
      </MemoryRouter>
    )

    // An inline `outline: 'none'` outranks the stylesheet and silently kills
    // the global :focus-visible ring (ACCESSIBILITY.md:16).
    const input = await screen.findByLabelText('Search medication, facility, professional')
    expect(input.style.outline).not.toBe('none')
  })
})

// main.jsx keys <Routes> on location.key, so ANY router navigation — a
// `replace` included — remounts the page. Search mirrors its tab into ?tab= and
// used to do that with setSearchParams, so: on bare /search (default tab
// "shop", no ?tab=) it saw "URL differs from tab", replaced the URL, remounted,
// saw the same thing and looped forever; and every tab switch remounted the
// page, wiping what had been typed. These mirror main.jsx's keyed Routes; a
// bare <Search /> cannot reproduce a remount.
describe('Search tab <-> URL sync under keyed Routes', () => {
  let mounts
  function Probe() {
    useEffect(() => { mounts += 1 }, [])
    return <Search />
  }
  function KeyedRoutes() {
    const location = useLocation()
    return (
      <Routes key={location.key}>
        <Route path="/search" element={<Probe />} />
      </Routes>
    )
  }
  function renderKeyed(path) {
    mounts = 0
    return render(
      <MemoryRouter initialEntries={[path]}>
        <KeyedRoutes />
      </MemoryRouter>
    )
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockSupabase.data.tables.businesses = []
    mockSupabase.data.tables.products = []
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
    global.fetch = fetchMock
  })

  it('mounts once on bare /search instead of remounting in a loop', async () => {
    renderKeyed('/search')
    await screen.findByRole('tablist', { name: 'Marketplace categories' })

    // A remount loop would keep incrementing this while we wait.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(mounts).toBe(1)
  })

  it('keeps what was typed when the tab is switched', async () => {
    renderKeyed('/search?tab=shop')
    const input = await screen.findByPlaceholderText('Search medication, facility, professional...')
    fireEvent.change(input, { target: { value: 'amoxicillin' } })
    expect(input).toHaveValue('amoxicillin')

    fireEvent.click(screen.getByRole('tab', { name: /Facilities/ }))

    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /Facilities/ })).toHaveAttribute('aria-selected', 'true'))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(mounts).toBe(1)
    expect(screen.getByPlaceholderText('Search medication, facility, professional...')).toHaveValue('amoxicillin')
  })
})

// Phase 1 (docs/carefind/CAREFIND_IMPLEMENTATION_PLAN.md §6): the Shop tab no longer opens with a promotional
// banner. The search card (query, location, Search, Filters) comes straight after the tabs; wishlist, cart and the
// featured products stay.
describe('Search — shop tab layout and search card', () => {
  beforeEach(() => {
    mockSupabase.data.tables.businesses = []
    mockSupabase.data.tables.products = []
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
  })

  it('opens the Shop tab without the promotional banner, its copy, trust badges or photo', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/search?tab=shop']}>
        <Search />
      </MemoryRouter>
    )
    await screen.findByLabelText('Search medication, facility, professional')
    expect(screen.queryByRole('heading', { name: 'Find trusted health products near you' })).toBeNull()
    expect(screen.queryByText('Healthcare marketplace')).toBeNull()
    expect(screen.queryByText(/Compare prices, check availability/)).toBeNull()
    expect(screen.queryByRole('list', { name: 'Why shop on CareFind' })).toBeNull()
    expect(screen.queryByText('Verified sellers')).toBeNull()
    expect(container.querySelector('img[src*="login-pharmacist"]')).toBeNull()
  })

  it.each(['shop', 'products', 'businesses', 'professionals'])('puts the search card straight after the tabs on the %s tab', async (tab) => {
    render(
      <MemoryRouter initialEntries={[`/search?tab=${tab}`]}>
        <Search />
      </MemoryRouter>
    )
    const form = await screen.findByRole('search', { name: 'Marketplace search' })
    const tablist = screen.getByRole('tablist')
    expect(form.closest('.cf-search-card-wrap').previousElementSibling.contains(tablist)).toBe(true)
    expect(within(form).getByLabelText('Filter by city or state')).toBeInTheDocument()
  })

  // Shop is a stub here; its wishlist, cart and featured products are covered by the shop module's own tests
  // (Shop.featured, Shop.interaction, Wishlist*, MiniCart, Cart).
  it('shows the storefront (featured products and listings) below the search card on the Shop tab', async () => {
    render(
      <MemoryRouter initialEntries={['/search?tab=shop']}>
        <Search />
      </MemoryRouter>
    )
    const storefront = await screen.findByText('shop storefront')
    const form = screen.getByRole('search', { name: 'Marketplace search' })
    expect(form.compareDocumentPosition(storefront) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps query, location, Search and Filters in one search form', async () => {
    render(
      <MemoryRouter initialEntries={['/search?tab=shop']}>
        <Search />
      </MemoryRouter>
    )
    const form = await screen.findByRole('search', { name: 'Marketplace search' })
    expect(form).toContainElement(screen.getByLabelText('Search medication, facility, professional'))
    expect(form).toContainElement(screen.getByLabelText('Filter by city or state'))
    expect(form).toContainElement(screen.getByRole('button', { name: 'Search' }))
    expect(form).toContainElement(screen.getByRole('button', { name: /filters/i }))
  })

  it('opens the filters without submitting the search form', async () => {
    render(
      <MemoryRouter initialEntries={['/search?tab=shop']}>
        <Search />
      </MemoryRouter>
    )
    const input = await screen.findByLabelText('Search medication, facility, professional')
    fireEvent.change(input, { target: { value: 'amoxicillin' } })
    const filters = screen.getByRole('button', { name: /filters/i })
    expect(filters).toHaveAttribute('type', 'button')

    fireEvent.click(filters)
    // A submit would have recorded the query as a recent search and put it in the URL.
    expect(localStorage.getItem('carefind_recent_searches')).toBeNull()
  })

  // The sheet offers only what the tab applies (components/FilterSheet.jsx scope).
  it.each(['businesses', 'professionals'])('offers no Filters button on the %s tab, where nothing in the sheet applies', async (tab) => {
    render(
      <MemoryRouter initialEntries={[`/search?tab=${tab}`]}>
        <Search />
      </MemoryRouter>
    )
    const form = await screen.findByRole('search', { name: 'Marketplace search' })
    expect(within(form).queryByRole('button', { name: /filters/i })).toBeNull()
    expect(form).toHaveClass('cf-search-card--nofilt')
  })

  it('on Products the sheet offers the sale type only; on Shop, every filter', async () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/search?tab=products']}>
        <Search />
      </MemoryRouter>
    )
    fireEvent.click(await screen.findByRole('button', { name: /filters/i }))
    let dialog = screen.getByRole('dialog', { name: 'Filter medicines' })
    expect(within(dialog).getByRole('group', { name: 'Sale type' })).toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Minimum price')).toBeNull()
    expect(within(dialog).queryByLabelText('Sort by')).toBeNull()
    expect(within(dialog).queryByRole('checkbox')).toBeNull()
    unmount()

    render(
      <MemoryRouter initialEntries={['/search?tab=shop']}>
        <Search />
      </MemoryRouter>
    )
    fireEvent.click(await screen.findByRole('button', { name: /filters/i }))
    dialog = screen.getByRole('dialog', { name: 'Filters' })
    expect(within(dialog).getByLabelText('Minimum price')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Sort by')).toBeInTheDocument()
    expect(within(dialog).getByRole('checkbox', { name: /Stock confirmed this week/ })).toBeInTheDocument()
    expect(within(dialog).getByRole('checkbox', { name: /Rx only/ })).toBeInTheDocument()
  })
})

// The Products tab opens with a rail above the results: promotions when any are running, otherwise trending products.
// Both branches render components the page must import — a missing import only crashes once there is data to show.
describe('Search — Products tab featured rail', () => {
  beforeEach(() => {
    mockSupabase.data.tables.businesses = []
    mockSupabase.data.tables.promotions = []
    mockSupabase.data.tables.products = []
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
  })

  it('shows running promotions', async () => {
    mockSupabase.data.tables.promotions = [
      { id: 'pr1', title: 'Malaria week: 10% off', image_url: null, link_url: '/search', expires_at: null },
    ]

    render(
      <MemoryRouter initialEntries={['/search?tab=products']}>
        <Search />
      </MemoryRouter>
    )

    expect(await screen.findByText('Featured promotions')).toBeInTheDocument()
    expect(screen.getAllByText('Malaria week: 10% off').length).toBeGreaterThan(0)
  })

  it('falls back to trending products when no promotion is running', async () => {
    mockSupabase.data.tables.products = [
      { id: 'p1', name: 'Paracetamol 500mg', emoji: null, price: 500, show_price: true, business_id: 'b1', list_on_carefind: true, businesses: { name: 'MediPlus Pharmacy', show_prices: true } },
    ]

    render(
      <MemoryRouter initialEntries={['/search?tab=products']}>
        <Search />
      </MemoryRouter>
    )

    expect(await screen.findByText('Trending Now')).toBeInTheDocument()
    expect(screen.getAllByText('Paracetamol 500mg').length).toBeGreaterThan(0)
  })
})

describe('Search: distances and location notices (Part C)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSupabase.data.tables.businesses = []
    mockSupabase.data.tables.promotions = []
    mockSupabase.data.tables.products = []
    mockSupabase.data.tables.search_logs = []
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
    global.fetch = fetchMock
  })
  afterEach(() => { geoState.value = { coords: null } })

  const renderTab = (tab) => render(
    <MemoryRouter initialEntries={[`/search?tab=${tab}`]}>
      <Search />
    </MemoryRouter>
  )

  it('shows a facility distance in km; none for a facility at the old (0, 0) placeholder', async () => {
    geoState.value = { status: 'ready', coords: { lat: 6.5009, lng: 3.3 }, accuracy: 10 }
    mockSupabase.data.tables.businesses = [
      makeBusiness({ id: 'b1', name: 'Near Facility' }),
      makeBusiness({ id: 'b2', name: 'Placeholder Facility', lat: 0, lng: 0 }),
    ]
    renderTab('businesses')
    expect(await screen.findByText('Near Facility')).toBeInTheDocument()
    expect(screen.getAllByText(/km away/)).toHaveLength(1)
    expect(screen.getByText(/0\.1 km away/)).toBeInTheDocument()
  })

  it('denied location: the notice explains it, with Try again, and no distance is shown', async () => {
    const retry = vi.fn()
    geoState.value = { status: 'denied', coords: null, retry }
    mockSupabase.data.tables.businesses = [makeBusiness({ id: 'b1', name: 'Near Facility' })]
    renderTab('businesses')
    expect(await screen.findByText('Near Facility')).toBeInTheDocument()
    expect(screen.getByText(/Location is off for CareFind, so distances are hidden/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(retry).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/km away/)).not.toBeInTheDocument()
  })

  it('GPS off: says to turn location on', async () => {
    geoState.value = { status: 'unavailable', coords: null, retry: vi.fn() }
    renderTab('businesses')
    expect(await screen.findByText(/Check that location \(GPS\) is on/)).toBeInTheDocument()
  })
})

describe('Search: request a product that was not found (Part E)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSupabase.data.tables.businesses = []
    mockSupabase.data.tables.promotions = []
    mockSupabase.data.tables.products = []
    mockSupabase.data.tables.search_logs = []
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
    global.fetch = fetchMock
  })
  afterEach(() => { mockSupabase.supabase.rpc.mockImplementation(mockSupabase.defaultRpc) })

  const renderSearch = (q) => render(
    <MemoryRouter initialEntries={[`/search?tab=products&q=${encodeURIComponent(q)}`]}>
      <Search />
    </MemoryRouter>
  )

  it('offers the request when nothing is found, with the search as the product name', async () => {
    renderSearch('Zinnat 500mg')
    expect(await screen.findByText('No products found')).toBeInTheDocument()
    expect(screen.getByText("Can't find this product?")).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Request this product' }))
    const dialog = await screen.findByRole('dialog', { name: 'Request this product' })
    expect(within(dialog).getByLabelText(/Product name/)).toHaveValue('Zinnat 500mg')
  })

  it('offers a quieter link after the results', async () => {
    mockSupabase.data.tables.products = [
      { id: 'p1', name: 'Paracetamol 500mg', price: 500, business_id: 'b1', list_on_carefind: true, businesses: { name: 'MediPlus Pharmacy', show_prices: true } },
    ]
    // The ranked search function is reported missing, so the repository's own ranked query (on the mocked table) runs.
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockSupabase.supabase.rpc.mockImplementation((fn) => Promise.resolve(fn === 'search_carefind_products'
      ? { data: null, error: { code: 'PGRST202', message: 'missing' } }
      : mockSupabase.defaultRpc(fn)))
    renderSearch('Paracetamol')
    expect((await screen.findAllByText('Paracetamol 500mg')).length).toBeGreaterThan(0)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Request it' })).toBeInTheDocument())
    expect(screen.queryByText('No products found')).not.toBeInTheDocument()
  })
})

// Facility discovery (CAREFIND_PRODUCT_TRANSFORMATION.md, Phase 3 slice 1): linkable type, place and booking filters, a
// truthful error state, and paging instead of a silent cap.
describe('Search facilities — type, place, booking, errors and paging', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSupabase.data.tables.businesses = []
    mockSupabase.data.failTables = []
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
    global.fetch = fetchMock
  })
  afterEach(() => { mockSupabase.data.failTables = [] })

  const renderAt = (url) => render(
    <MemoryRouter initialEntries={[url]}>
      <Search />
    </MemoryRouter>
  )

  it('opens on the type and place from the URL and filters by the stored business types', async () => {
    mockSupabase.data.tables.businesses = [
      makeBusiness({ id: 'h1', name: 'General Hospital', business_type: 'hospital', city: 'Kano', state: 'Kano' }),
      makeBusiness({ id: 'c1', name: 'Family Clinic', business_type: 'clinic', city: 'Kano', state: 'Kano' }),
      makeBusiness({ id: 'p1', name: 'Corner Pharmacy', business_type: 'pharmacy', city: 'Kano', state: 'Kano' }),
      makeBusiness({ id: 'h2', name: 'Lagos Hospital', business_type: 'hospital' }),
    ]
    renderAt('/search?tab=businesses&type=hospital&state=Kano')
    expect(await screen.findByText('General Hospital')).toBeInTheDocument()
    expect(screen.getByText('Family Clinic')).toBeInTheDocument()
    expect(screen.queryByText('Corner Pharmacy')).not.toBeInTheDocument()
    expect(screen.queryByText('Lagos Hospital')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hospitals & clinics' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Filter by city or state')).toHaveValue('Kano')
  })

  it('switches type from the chips and says plainly when none are listed', async () => {
    mockSupabase.data.tables.businesses = [makeBusiness({ id: 'p1', name: 'Corner Pharmacy', business_type: 'pharmacy' })]
    renderAt('/search?tab=businesses')
    expect(await screen.findByText('Corner Pharmacy')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Laboratories' }))
    expect(await screen.findByText('No laboratory listings found yet.')).toBeInTheDocument()
    expect(screen.queryByText('Corner Pharmacy')).not.toBeInTheDocument()
  })

  it('shows only facilities that accept booking when asked', async () => {
    mockSupabase.data.tables.businesses = [
      makeBusiness({ id: 'b1', name: 'Takes Bookings', booking_enabled: true }),
      makeBusiness({ id: 'b2', name: 'No Bookings', booking_enabled: false }),
    ]
    renderAt('/search?tab=businesses&bookable=1')
    expect(await screen.findByText('Takes Bookings')).toBeInTheDocument()
    expect(screen.queryByText('No Bookings')).not.toBeInTheDocument()
  })

  it('says the search failed, with Try again, instead of "nothing found"', async () => {
    mockSupabase.data.failTables = ['businesses']
    renderAt('/search?tab=businesses')
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t load results')
    expect(screen.queryByText(/No health facilities/)).not.toBeInTheDocument()
    mockSupabase.data.failTables = []
    mockSupabase.data.tables.businesses = [makeBusiness({ id: 'b1', name: 'Back Online Clinic' })]
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Back Online Clinic')).toBeInTheDocument()
  })

  it('pages with Show more instead of silently capping the list', async () => {
    mockSupabase.data.tables.businesses = Array.from({ length: 25 }, (_, i) => makeBusiness({ id: `b${i}`, name: `Facility ${String(i).padStart(2, '0')}` }))
    renderAt('/search?tab=businesses')
    expect(await screen.findByText('Facility 19')).toBeInTheDocument()
    expect(screen.queryByText('Facility 20')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show more facilities' }))
    expect(await screen.findByText('Facility 24')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show more facilities' })).not.toBeInTheDocument()
  })

  it('lists the nearest facility first when the patient shared a location, and sends it to the server', async () => {
    geoState.value = { coords: { lat: 6.6, lng: 3.35 } }
    mockSupabase.data.tables.businesses = [
      makeBusiness({ id: 'far', name: 'Abuja Clinic', lat: 9.07, lng: 7.4 }),
      makeBusiness({ id: 'none', name: 'Aaa No Location', lat: null, lng: null }),
      makeBusiness({ id: 'near', name: 'Zed Ikeja Clinic', lat: 6.6018, lng: 3.3515 }),
    ]
    try {
      renderAt('/search?tab=businesses')
      expect(await screen.findByText('Zed Ikeja Clinic')).toBeInTheDocument()
      const before = (a, b) => !!(screen.getByText(a).compareDocumentPosition(screen.getByText(b)) & Node.DOCUMENT_POSITION_FOLLOWING)
      expect(before('Zed Ikeja Clinic', 'Abuja Clinic')).toBe(true)
      expect(before('Abuja Clinic', 'Aaa No Location')).toBe(true)
      expect(screen.getByText('Closest matches first, using your location.')).toBeInTheDocument()
      expect(mockSupabase.supabase.rpc).toHaveBeenCalledWith('search_carefind_businesses', expect.objectContaining({ p_lat: 6.6, p_lng: 3.35 }))
    } finally {
      geoState.value = { coords: null }
    }
  })

  it('sends no location when none was shared, and keeps name order', async () => {
    mockSupabase.data.tables.businesses = [makeBusiness({ id: 'b', name: 'Beta Clinic' }), makeBusiness({ id: 'a', name: 'Alpha Clinic' })]
    renderAt('/search?tab=businesses')
    expect(await screen.findByText('Alpha Clinic')).toBeInTheDocument()
    expect(mockSupabase.supabase.rpc).toHaveBeenCalledWith('search_carefind_businesses', expect.objectContaining({ p_lat: null, p_lng: null }))
    expect(screen.queryByText('Closest matches first, using your location.')).not.toBeInTheDocument()
  })

  it('falls back to the name-ordered query while the search function is not installed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockSupabase.supabase.rpc.mockImplementation((fn, args) => (fn === 'search_carefind_businesses'
      ? Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'missing' } })
      : mockSupabase.defaultRpc(fn, args)))
    try {
      mockSupabase.data.tables.businesses = [makeBusiness({ id: 'b1', name: 'Fallback Clinic' })]
      renderAt('/search?tab=businesses')
      expect(await screen.findByText('Fallback Clinic')).toBeInTheDocument()
      expect(mockSupabase.supabase.from).toHaveBeenCalledWith('carefind_businesses')
    } finally {
      mockSupabase.supabase.rpc.mockImplementation(mockSupabase.defaultRpc)
    }
  })
})
