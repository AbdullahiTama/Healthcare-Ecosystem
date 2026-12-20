// The patient journey on the free and open-source geospatial stack (docs/architecture/CareFind-Geospatial-Services.md):
// search a facility → view the results on the map → select the facility → get directions → open the external
// navigation handoff. Real Search, ResultsMap, BusinessProfile, FacilityDirections, RouteSummary and the server's
// POST /api/maps/route handler; stand-ins (TEST FIXTURES) for the database, the map engine (Leaflet cannot draw in
// jsdom) and the OSRM routing instance.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor, act } from '@testing-library/react'
import { renderWithQueryClient as render } from '../renderWithQueryClient.jsx'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

const mockSupabase = vi.hoisted(() => {
  const data = { tables: { businesses: [], products: [], business_services: [], reviews: [], profiles: [], promotions: [], search_logs: [], service_availability: [] } }
  const ALIAS = { carefind_products: 'products', carefind_businesses: 'businesses' }
  const rows = (table) => data.tables[ALIAS[table] || table] || []
  const matches = (row, cons) => Object.entries(cons).every(([col, vals]) => vals.some((v) => (Array.isArray(v) ? v.includes(row[col]) : row[col] === v)))
  function builder(table) {
    const cons = {}
    const b = {}
    for (const m of ['select', 'or', 'ilike', 'gt', 'gte', 'lt', 'order', 'limit', 'range', 'not', 'neq', 'is']) b[m] = vi.fn(() => b)
    b.eq = vi.fn((col, v) => { (cons[col] = cons[col] || []).push(v); return b })
    b.in = vi.fn((col, vs) => { (cons[col] = cons[col] || []).push(vs); return b })
    b.maybeSingle = vi.fn(() => Promise.resolve({ data: rows(table).find((r) => matches(r, cons)) || null, error: null }))
    b.single = b.maybeSingle
    b.insert = vi.fn(() => Promise.resolve({ data: null, error: null }))
    b.upsert = b.insert
    b.then = (resolve) => Promise.resolve({ data: rows(table).filter((r) => matches(r, cons)), error: null }).then(resolve)
    return b
  }
  const supabase = {
    from: vi.fn((t) => builder(t)),
    auth: { getSession: vi.fn(() => Promise.resolve({ data: { session: null } })) },
    // Facility search is ranked on the server (search_carefind_businesses): every listed facility, unranked here.
    rpc: vi.fn((fn) => Promise.resolve({ data: fn === 'search_carefind_businesses' ? data.tables.businesses.map((b) => ({ id: b.id, distance_m: null })) : null, error: null })),
    channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis(), unsubscribe: vi.fn() })),
    removeChannel: vi.fn(),
  }
  return { supabase, data }
})

const mapState = vi.hoisted(() => ({ maps: [] }))
const routeState = vi.hoisted(() => ({ env: {}, osrm: null, calls: [] }))
const geoState = vi.hoisted(() => ({ value: null }))

vi.mock('../../config/supabaseClient', () => ({ supabase: mockSupabase.supabase }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: true }) }))
vi.mock('../../hooks/useHeaderIdentity', () => ({ useHeaderIdentity: () => ({ myUsername: '', myAvatar: null, unreadNotifs: 0 }) }))
vi.mock('../../hooks/useGeolocation', () => ({ useGeolocation: () => geoState.value }))
vi.mock('../../modules/shop/CartProvider', () => ({ useCart: () => ({ count: 0 }) }))
vi.mock('../../modules/shop/Shop', () => ({ default: () => <div>shop storefront</div> }))
vi.mock('../../modules/utils/contactLeads.js', () => ({ recordContactLead: vi.fn() }))
vi.mock('../../services/reviewNotifications.js', () => ({ notifyReview: vi.fn(() => Promise.resolve({ sent: true })) }))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../../components/layout/SidebarSection.jsx', () => ({
  StickySidebar: ({ children }) => <div>{children}</div>,
  SidebarSection: ({ children }) => <div>{children}</div>,
}))
vi.mock('@care-ecosystem/design-system/components/maps/mapEngine', () => ({
  openMap: vi.fn(async (_el, opts) => {
    const map = { opts, markers: [], routes: [] }
    mapState.maps.push(map)
    return {
      provider: 'leaflet',
      setMarkers: (m) => { map.markers = m },
      fitTo() {}, onViewChange() {}, onMapClick() {}, destroy() {},
      setRoute: (r) => { map.routes.push(r) },
    }
  }),
}))
import Search from '../../modules/healthcare-discovery/Search.jsx'
import BusinessProfile from '../../modules/business-profiles-reviews/BusinessProfile.jsx'
import routeHandler, { resetRateLimitForTests, resetRouterForTests } from '../../../api/_handlers/maps.js'

const CLINIC = {
  id: '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c', name: 'Yaba Community Clinic', business_type: 'hospital', city: 'Yaba', state: 'Lagos', address: '12 Herbert Macaulay Way',
  status: 'active', visible_on_carefind: true, booking_enabled: false, latitude: 6.5095, longitude: 3.3711, lat: 6.5095, lng: 3.3711,
  maps_link: null, cover_url: null, logo_url: null, description: null, hours: null, phone: null, website: null,
}
const PATIENT = { status: 'manual', source: 'manual', label: 'Ikeja, Lagos', coords: { lat: 6.6018, lng: 3.3515 }, request: vi.fn(), setManual: vi.fn(), clear: vi.fn() }

function renderJourney() {
  return render(
    <MemoryRouter initialEntries={['/search?tab=businesses&q=clinic']}>
      <Routes>
        <Route path="/search" element={<Search />} />
        <Route path="/business/:id" element={<BusinessProfile />} />
      </Routes>
    </MemoryRouter>,
  )
}

async function searchToProfile() {
  renderJourney()
  // 1. Search: the facility is listed.
  expect(await screen.findByText('Yaba Community Clinic')).toBeInTheDocument()
  // 2. View the results on the map (OpenStreetMap tiles, no Google key).
  fireEvent.click(screen.getByRole('button', { name: 'Map' }))
  await waitFor(() => expect(mapState.maps[0]?.markers.length).toBeGreaterThan(0))
  const resultsMap = mapState.maps[0]
  expect(resultsMap.opts.tiles.attribution).toContain('OpenStreetMap')
  expect(resultsMap.opts).not.toHaveProperty('googleApiKey')
  // 3. Select the facility on the map, then open its details.
  const marker = resultsMap.markers.find((m) => m.title === 'Yaba Community Clinic')
  await act(async () => { marker.onClick() })
  fireEvent.click(screen.getByRole('link', { name: 'View Details' }))
  expect(await screen.findByRole('heading', { name: 'Map and directions' })).toBeInTheDocument()
}

const OSRM_ENV = { ROUTING_PROVIDER: 'osrm', ROUTING_URL: 'https://routing.carefind.example' }
const OSRM_OK = { code: 'Ok', routes: [{ distance: 12432, duration: 1510, geometry: { type: 'LineString', coordinates: [[3.3515, 6.6018], [3.3711, 6.5095]] } }] }

// The browser's fetch: /api/maps/route goes to the real handler (with the database row and the routing engine stood
// in); nothing else is expected.
async function browserFetch(url, init) {
  if (url !== '/api/maps/route') return { ok: true, status: 200, json: async () => ({}) }
  const req = { method: init.method, url, headers: { 'x-real-ip': '10.0.0.1' }, body: JSON.parse(init.body) }
  routeState.calls.push(req.body)
  const out = { statusCode: 200, body: null }
  const res = { status(c) { out.statusCode = c; return res }, json(b) { out.body = b; return res } }
  const row = { latitude: CLINIC.latitude, longitude: CLINIC.longitude, status: 'active', visible_on_carefind: true }
  await routeHandler(req, res, {
    env: routeState.env,
    fetchImpl: async (engineUrl) => { routeState.engineUrl = engineUrl; return { ok: routeState.osrm.code === 'Ok', status: routeState.osrm.code === 'Ok' ? 200 : 400, json: async () => routeState.osrm } },
    createDb: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }) }),
  })
  return { ok: out.statusCode < 400, status: out.statusCode, json: async () => out.body }
}

describe('patient journey: search → map → select → directions → external navigation', () => {
  beforeEach(() => {
    mapState.maps = []
    routeState.calls = []
    routeState.env = OSRM_ENV
    routeState.osrm = OSRM_OK
    routeState.engineUrl = null
    resetRateLimitForTests()
    resetRouterForTests()
    geoState.value = PATIENT
    mockSupabase.data.tables.businesses = [CLINIC]
    global.fetch = vi.fn(browserFetch)
  })

  it('with a routing server: shows the calculated road route, then hands off to navigation', async () => {
    await searchToProfile()
    expect(global.fetch).not.toHaveBeenCalled() // nothing is routed until the patient asks

    // 4. Obtain directions: the routing engine's own figures, from the place the patient chose.
    fireEvent.click(screen.getByRole('button', { name: 'Show travel time' }))
    expect(await screen.findByText('About 25 min · 12 km by road')).toBeInTheDocument()
    // The browser sends a rounded origin and the facility id; the server routes to the stored location.
    expect(routeState.calls).toEqual([{ origin: { lat: 6.602, lng: 3.352 }, facility: { kind: 'business', id: CLINIC.id }, mode: 'DRIVE' }])
    expect(routeState.engineUrl).toContain('/route/v1/driving/3.352,6.602;3.3711,6.5095?')
    expect(screen.getByText(/Calculated by OSRM from OpenStreetMap road data, starting from the place you chose/)).toBeInTheDocument()
    await waitFor(() => expect(mapState.maps.at(-1).routes.at(-1)).toHaveLength(2))

    // 5. External navigation handoff, built from the facility's validated coordinates only.
    const handoff = screen.getAllByRole('link', { name: /Open directions in Google Maps/ })[0]
    expect(handoff).toHaveAttribute('href', 'https://www.google.com/maps/dir/?api=1&destination=6.5095%2C3.3711&travelmode=driving')
    expect(handoff).toHaveAttribute('target', '_blank')
    expect(handoff.getAttribute('href')).not.toContain('6.60') // nothing about the patient in the link
  })

  it('before self-hosted routing: says the route is unavailable and still offers the handoff', async () => {
    routeState.env = {}
    vi.spyOn(console, 'info').mockImplementation(() => {})
    await searchToProfile()
    expect(screen.getByRole('link', { name: /Open directions in Google Maps/ })).toHaveAttribute('href', 'https://www.google.com/maps/dir/?api=1&destination=6.5095%2C3.3711')
    fireEvent.click(screen.getByRole('button', { name: 'Show travel time' }))
    expect(await screen.findByText(/Route unavailable. Travel time inside CareFind is not available yet/)).toBeInTheDocument()
    expect(routeState.engineUrl).toBeNull()
    expect(screen.queryByText(/by road/)).toBeNull()
    expect(screen.getByRole('link', { name: /Open directions in Google Maps/ })).toHaveAttribute('href', expect.stringContaining('destination=6.5095%2C3.3711'))
  })

  it('a route the engine cannot find is reported as unavailable, never estimated', async () => {
    routeState.osrm = { code: 'NoRoute', message: 'Impossible route between points' }
    vi.spyOn(console, 'info').mockImplementation(() => {})
    await searchToProfile()
    fireEvent.click(screen.getByRole('button', { name: 'Show travel time' }))
    expect(await screen.findByText(/Route unavailable. No route was found/)).toBeInTheDocument()
    expect(screen.queryByText(/by road/)).toBeNull()
  })
})
