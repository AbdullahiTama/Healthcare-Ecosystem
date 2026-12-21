// Find a service (/care), the emergency page and the facility records section: their states, and the rules that a
// registry record never offers a service, an unconfirmed service is never "available", and a check says what it was.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const repo = vi.hoisted(() => ({ search: vi.fn(), catalogue: vi.fn() }))
vi.mock('../../modules/healthcare-discovery/repositories/careSearchRepository.js', async (orig) => ({
  ...(await orig()),
  careSearchRepository: repo,
}))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: true }) }))
vi.mock('../../hooks/useHeaderIdentity', () => ({ useHeaderIdentity: () => ({ myUsername: '', myAvatar: null, unreadNotifs: 0 }) }))
vi.mock('../../hooks/useGeolocation', () => ({ useGeolocation: () => ({ status: 'idle', coords: null, request: vi.fn() }) }))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../../modules/business-discovery/components/ResultsMap.jsx', () => ({
  default: ({ businesses }) => <div data-testid="map">{businesses.length} on map</div>,
}))

import CareSearch, { ResultCard } from '../../modules/healthcare-discovery/CareSearch.jsx'
import EmergencyHelp from '../../modules/healthcare-discovery/EmergencyHelp.jsx'
import FacilityRecords from '../../modules/business-profiles-reviews/components/FacilityRecords.jsx'
import { LanguageProvider } from '../../i18n/LanguageContext.jsx'
import { createCareSearchRepository } from '../../modules/healthcare-discovery/repositories/careSearchRepository.js'
import { createBusinessProfileRepository } from '../../modules/business-profiles-reviews/repositories/businessProfileRepository.js'

function Where() {
  const l = useLocation()
  return <output data-testid="where">{l.pathname + l.search}</output>
}
function renderAt(path, el = <CareSearch />) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path="*" element={<>{el}<Where /></>} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const business = (over = {}) => ({
  kind: 'business', id: 'b1', name: 'Ikeja Clinic', slug: 'ikeja-clinic', facility_type: 'Clinic', city: 'Ikeja', state: 'Lagos',
  phone: '08031234567', latitude: 6.6, longitude: 3.35, booking_enabled: false, registry_matched: false, matched_services: [],
  service_match: 'listed', total_count: 1, ...over,
})

beforeEach(() => {
  repo.search.mockReset()
  repo.catalogue.mockReset().mockResolvedValue(null)
})

describe('ResultCard', () => {
  const wrap = (row, slug = 'ultrasound') => render(<MemoryRouter><ul><ResultCard row={row} serviceSlug={slug} serviceText="Ultrasound scan" /></ul></MemoryRouter>)

  it('shows a confirmed service with its date and price shape', () => {
    wrap(business({ matched_services: [{ slug: 'ultrasound', name: 'Ultrasound scan', availability: 'provider_confirmed', availability_confirmed_at: '2026-12-01T00:00:00Z', price_type: 'starting_from', price_min_kobo: 800000 }] }))
    expect(screen.getByText(/Ultrasound scan: Available: confirmed by the provider on/)).toBeInTheDocument()
    expect(screen.getByText('From ₦8,000')).toBeInTheDocument()
  })
  it('does not call a listed, unconfirmed service available, nor a missing price free', () => {
    wrap(business({ matched_services: [{ slug: 'ultrasound', name: 'Ultrasound scan', availability: 'awaiting_confirmation', price_type: 'contact_provider' }] }))
    expect(screen.getByText(/call to confirm it is available/)).toBeInTheDocument()
    expect(screen.queryByText(/^Available/)).toBeNull()
    expect(screen.queryByText(/free/i)).toBeNull()
  })
  it('shows a registry record as a record, with no services and no booking or profile link', () => {
    wrap({ kind: 'registry', id: 'r1', name: 'PHC Agege', facility_type: 'Primary Health Centre', state: 'Lagos', registry_synced_at: '2026-12-10T00:00:00Z', latitude: null, longitude: null })
    expect(screen.getByText(/Official registry record · listed by the Federal Health Facility Registry as of/)).toBeInTheDocument()
    expect(screen.getByText(/services are not listed\. Call to ask about Ultrasound scan/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'PHC Agege' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Book' })).toBeNull()
    expect(screen.queryByRole('link', { name: /Directions/ })).toBeNull()
  })
  it('says a type-only match is not listed by the provider', () => {
    wrap(business({ service_match: 'facility_type_only' }))
    expect(screen.getByText(/^Not listed by this provider/)).toBeInTheDocument()
  })
  it('offers call, directions and booking only where there is something behind them', () => {
    wrap(business({ booking_enabled: true }))
    expect(screen.getByRole('link', { name: /Call/ })).toHaveAttribute('href', expect.stringMatching(/^tel:/))
    expect(screen.getByRole('link', { name: /Directions/ }).getAttribute('href')).toMatch(/^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=6\.6%2C3\.35$/)
    expect(screen.getByRole('link', { name: 'Book' })).toBeInTheDocument()
  })
})

describe('CareSearch page', () => {
  it('asks for a service before searching, and always shows 112', () => {
    renderAt('/care')
    expect(screen.getByText(/Choose a service, or type a place/)).toBeInTheDocument()
    expect(repo.search).not.toHaveBeenCalled()
    expect(screen.getByRole('link', { name: '112' })).toHaveAttribute('href', 'tel:112')
  })
  it('offers pregnancy, long-term condition and test searches before anything is chosen', () => {
    renderAt('/care')
    expect(screen.getByRole('heading', { name: 'Pregnancy, birth and newborn care' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Antenatal care' })).toHaveAttribute('href', '/care?service=antenatal-care')
    expect(screen.getByRole('link', { name: 'Blood pressure care' })).toHaveAttribute('href', '/care?service=hypertension-care')
    expect(screen.getByRole('link', { name: 'Malaria test' })).toHaveAttribute('href', '/care?service=malaria-test')
  })
  it('searches with the slug and place from the URL and lists results', async () => {
    repo.search.mockResolvedValue({ unavailable: false, rows: [business()], total: 1 })
    renderAt('/care?service=ultrasound&place=Lagos')
    expect(await screen.findByRole('link', { name: 'Ikeja Clinic' })).toBeInTheDocument()
    expect(repo.search).toHaveBeenCalledWith(expect.objectContaining({ service: 'ultrasound', place: 'Lagos', coords: null, confirmedOnly: false }))
    expect(await screen.findByText('1 result for Ultrasound scan in Lagos. Best match first.')).toHaveAttribute('aria-live', 'polite')
  })
  it('drops a malformed service from the URL', async () => {
    renderAt('/care?service=../etc')
    expect(screen.getByText(/Choose a service, or type a place/)).toBeInTheDocument()
    expect(repo.search).not.toHaveBeenCalled()
  })
  it('explains when service search is not switched on, without approximating', async () => {
    repo.search.mockResolvedValue({ unavailable: true })
    renderAt('/care?service=dental')
    expect(await screen.findByText('Service search is not switched on yet.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'browse facilities' })).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Results' })).toBeNull()
  })
  it('shows an error with a retry', async () => {
    repo.search.mockRejectedValueOnce(new Error('network')).mockResolvedValue({ unavailable: false, rows: [business()], total: 1 })
    renderAt('/care?service=dental')
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('link', { name: 'Ikeja Clinic' })).toBeInTheDocument()
  })
  it('offers to clear filters when filters emptied the list', async () => {
    repo.search.mockResolvedValue({ unavailable: false, rows: [], total: 0 })
    renderAt('/care?service=dental&confirmed=1')
    expect(await screen.findByText(/No facilities found for Dental care with these filters/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/care?service=dental'))
    expect(screen.getByTestId('where').textContent).not.toMatch(/confirmed/)
  })
  it('turns filters on in the URL and passes them to the search', async () => {
    repo.search.mockResolvedValue({ unavailable: false, rows: [], total: 0 })
    renderAt('/care?service=dental')
    const filters = screen.getByRole('group', { name: 'Filters' })
    fireEvent.click(within(filters).getByRole('button', { name: 'Wheelchair access' }))
    await waitFor(() => expect(repo.search).toHaveBeenLastCalledWith(expect.objectContaining({ accessibility: ['wheelchair_access'] })))
    expect(within(filters).getByRole('button', { name: 'Wheelchair access' })).toHaveAttribute('aria-pressed', 'true')
  })
  it('puts only CareFind listings on the map', async () => {
    repo.search.mockResolvedValue({ unavailable: false, rows: [business(), { kind: 'registry', id: 'r1', name: 'PHC', latitude: 6, longitude: 3 }], total: 2 })
    renderAt('/care?service=dental&view=map')
    expect(await screen.findByTestId('map')).toHaveTextContent('1 on map')
  })
})

describe('CareSearch in Hausa', () => {
  it('translates the interface but keeps service names, availability and the emergency line in English', async () => {
    localStorage.clear()
    repo.search.mockResolvedValue({ unavailable: false, rows: [business({ matched_services: [{ slug: 'ultrasound', name: 'Ultrasound scan', availability: 'awaiting_confirmation', price_type: 'contact_provider' }] })], total: 1 })
    renderAt('/care?service=ultrasound&place=Lagos', <LanguageProvider initial="ha"><CareSearch /></LanguageProvider>)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Nemi sabis')
    expect(await screen.findByText('Sakamako 1 na Ultrasound scan a Lagos. Mafi dacewa a farko.')).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByText('Call before you go: availability can change.')).toHaveAttribute('lang', 'en')
    expect(screen.getByRole('link', { name: '112' }).closest('[lang]')).toHaveAttribute('lang', 'en')
    expect(screen.getByText(/call to confirm it is available/)).toBeInTheDocument()
    localStorage.clear()
  })
})

describe('EmergencyHelp', () => {
  it('leads with a real call to 112 and says CareFind sends no one', () => {
    renderAt('/emergency', <EmergencyHelp />)
    expect(screen.getByRole('link', { name: /Call 112/ })).toHaveAttribute('href', 'tel:112')
    expect(screen.getByText(/CareFind does not send an ambulance/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /emergency department/i })).toHaveAttribute('href', '/care?service=emergency-department')
  })
})

describe('FacilityRecords', () => {
  const repoWith = (data) => ({ getFacilityRecords: vi.fn(() => (data instanceof Error ? Promise.reject(data) : Promise.resolve(data))) })

  it('lists checks in words, insurance by source and accessibility as the provider says', async () => {
    render(<FacilityRecords businessId="b1" repository={repoWith({
      verifications: [{ kind: 'facility_identity', source: 'a site visit', verified_at: '2026-10-01T00:00:00Z', expired: false }],
      insurance: [{ id: 'i1', listing_status: 'provider_reported', insurance_schemes: { name: 'NHIA' }, plan_name: null }],
      accessibility: [{ feature: 'ramp', status: 'available' }, { feature: 'lift', status: 'not_available' }],
    })} />)
    expect(await screen.findByText(/^Facility identity checked against a site visit/)).toBeInTheDocument()
    expect(screen.getByText(/The provider says they accept NHIA/)).toBeInTheDocument()
    expect(screen.getByText('The provider says: ramp.')).toBeInTheDocument()
    expect(screen.queryByText(/lift/)).toBeNull()
  })
  it('says plainly when nothing has been checked', async () => {
    render(<FacilityRecords businessId="b1" repository={repoWith({ verifications: [], insurance: [], accessibility: [] })} />)
    expect(await screen.findByText(/has not recorded any checks for this listing yet/)).toBeInTheDocument()
    expect(screen.queryByText('Insurance')).toBeNull()
  })
  it('shows nothing before the records exist in the database', async () => {
    const r = repoWith({ verifications: null, insurance: null, accessibility: null })
    const { container } = render(<FacilityRecords businessId="b1" repository={r} />)
    await waitFor(() => expect(r.getFacilityRecords).toHaveBeenCalled())
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })
  it('shows an error that can be retried', async () => {
    const r = { getFacilityRecords: vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue({ verifications: [], insurance: null, accessibility: null }) }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<FacilityRecords businessId="b1" repository={r} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Load them again' }))
    expect(await screen.findByText(/has not recorded any checks/)).toBeInTheDocument()
  })
})

describe('repositories', () => {
  const missing = { code: 'PGRST202', message: 'not found' }
  it('care search reports "unavailable" when the function is not installed, and rounds the location', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const rpc = vi.fn().mockResolvedValueOnce({ data: null, error: missing })
      .mockResolvedValueOnce({ data: [{ id: 'b1', total_count: 37 }], error: null })
    const r = createCareSearchRepository({ client: { rpc } })
    expect(await r.search({ service: 'dental' })).toEqual({ unavailable: true })
    expect(await r.search({ service: 'dental', coords: { lat: 6.524379, lng: 3.379206 } })).toEqual({ unavailable: false, rows: [{ id: 'b1', total_count: 37 }], total: 37 })
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_lat: 6.524, p_lng: 3.379, p_service_slugs: ['dental'] })
  })
  it('care search rethrows any other error', async () => {
    const r = createCareSearchRepository({ client: { rpc: vi.fn().mockResolvedValue({ data: null, error: { code: '57014' } }) } })
    await expect(r.search({ service: 'dental' })).rejects.toEqual({ code: '57014' })
  })

  function client(byTable) {
    return {
      from: (table) => {
        const result = byTable[table]
        const b = { select: () => b, eq: () => b, neq: () => b, order: () => b, then: (res) => Promise.resolve(result).then(res) }
        return b
      },
    }
  }
  it('services fall back to the table with honest defaults and respect "hide prices"', async () => {
    const rows = [{ id: 's1', name: 'Consultation', price_kobo: 500000, is_active: true }, { id: 's2', name: 'Scan', price_kobo: null, is_active: true }]
    const r = createBusinessProfileRepository({ client: client({ carefind_facility_services: { data: null, error: { code: '42P01' } }, business_services: { data: rows, error: null } }) })
    const shown = await r.getBusinessServices('b1', { showPrices: true })
    expect(shown.map((s) => [s.price_type, s.availability_status])).toEqual([['fixed', 'awaiting_confirmation'], ['contact_provider', 'awaiting_confirmation']])
    const hidden = await r.getBusinessServices('b1', { showPrices: false })
    expect(hidden.every((s) => s.price_kobo === null && s.price_type === 'contact_provider')).toBe(true)
  })
  it('records are null per part when that part is not installed, and expired is read from the view', async () => {
    const r = createBusinessProfileRepository({ client: client({
      carefind_facility_verifications: { data: [{ kind: 'facility_identity', status: 'expired' }], error: null },
      facility_insurance_listings: { data: null, error: { code: 'PGRST205' } },
      facility_accessibility_features: { data: [], error: null },
    }) })
    const out = await r.getFacilityRecords('b1')
    expect(out.verifications[0].expired).toBe(true)
    expect(out.insurance).toBeNull()
    expect(out.accessibility).toEqual([])
  })
})

describe('ForProviders', () => {
  it('explains the listing honestly and leads to the claim', async () => {
    const { default: ForProviders } = await import('../../modules/marketing/ForProviders.jsx')
    renderAt('/for-providers', <ForProviders />)
    expect(screen.getByRole('heading', { level: 1, name: 'For healthcare providers' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Claim or add your listing' })).toHaveAttribute('href', '/claim-business')
    expect(screen.getByText(/A listing on its own is not a licence check/)).toBeInTheDocument()
    expect(screen.getByText(/A confirmation lasts 90 days/)).toBeInTheDocument()
    // Phone layout: the page is the main landmark (AppShell supplies it on larger screens).
    expect(screen.getByRole('main')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\bverified (provider|badge)/i)
  })
})
