// Comparing providers (prompt 6.2): no score or ranking, "Not stated" for missing facts, a provider not listing a
// service is not "not offered", at most three, and one failed listing does not lose the rest.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const geo = vi.hoisted(() => ({ value: { status: 'idle', coords: null, request: () => {}, asking: false, error: null } }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: true }) }))
vi.mock('../../hooks/useHeaderIdentity', () => ({ useHeaderIdentity: () => ({ myUsername: '', myAvatar: null, unreadNotifs: 0 }) }))
vi.mock('../../hooks/useGeolocation', () => ({ useGeolocation: () => geo.value }))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../../modules/business-discovery/components/ResultsMap.jsx', () => ({ default: () => null }))

import CompareFacilities, { loadFacility } from '../../modules/healthcare-discovery/CompareFacilities.jsx'
import { ResultCard, CompareBar } from '../../modules/healthcare-discovery/CareSearch.jsx'
import {
  buildComparison, compareSelection, comparePath, feeText, parseCompareIds, NOT_STATED,
} from '../../lib/facilityComparison.js'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'
const D = '44444444-4444-4444-8444-444444444444'

const biz = (id, over = {}) => ({ id, name: `Clinic ${id.slice(0, 1)}`, business_type: 'Clinic', city: 'Yaba', state: 'Lagos', show_prices: true, ...over })

describe('comparison rules', () => {
  it('keeps at most three valid, distinct ids in the order given', () => {
    expect(parseCompareIds(`${B},nope,${A},${B},${C},${D}`)).toEqual([B, A, C])
    expect(parseCompareIds('')).toEqual([])
    expect(comparePath([A, B], 'x-ray')).toBe(`/care/compare?ids=${A}%2C${B}&service=x-ray`)
  })

  it('states fees as the provider gave them, and never turns a missing fee into "free"', () => {
    expect(feeText(null, true)).toBe(NOT_STATED)
    expect(feeText(undefined, true)).toBe(NOT_STATED)
    expect(feeText(0, true)).toBe('No fee (provider says)')
    expect(feeText(500000, true)).toBe('₦5,000 (provider says)')
    expect(feeText(500000, false)).toBe('Ask the provider (prices not shown)')
  })

  it('says "Not stated" for every missing fact and adds no score', () => {
    const [col] = buildComparison([{ id: A, business: biz(A, { hours: '  ' }), services: [], records: null }])
    expect(col).toMatchObject({ hours: NOT_STATED, feeInPerson: NOT_STATED, insurance: NOT_STATED, checks: NOT_STATED, accessibility: NOT_STATED, distance: null })
    expect(Object.keys(col).some((k) => /score|rank|best|rating/i.test(k))).toBe(false)
  })

  it('distinguishes "not listed" from "not offered" for the service searched for', () => {
    const cols = buildComparison([
      { id: A, business: biz(A), services: [{ service_slug: 'x-ray', availability_status: 'provider_confirmed', price_type: 'fixed', price_kobo: 1000000 }], records: null },
      { id: B, business: biz(B), services: [], records: null },
      { id: C, business: biz(C), services: [{ service_slug: 'x-ray', availability_status: 'not_offered' }], records: null },
    ], { serviceSlug: 'x-ray', serviceName: 'X-ray' })
    expect(cols[0].service).toMatchObject({ name: 'X-ray', tone: 'confirmed' })
    expect(cols[0].service.text).toMatch(/^Available: confirmed by the provider/)
    expect(cols[1].service.text).toBe('Not listed by this provider: call to ask')
    expect(cols[2].service.text).toBe('Not offered here')
  })

  it('shows records in the facility page\'s words and keeps the order chosen', () => {
    const cols = buildComparison([
      { id: B, business: biz(B), services: [], records: {
        verifications: [], accessibility: [{ feature: 'ramp', status: 'available' }, { feature: 'lift', status: 'not_available' }],
        insurance: [{ listing_status: 'provider_reported', plan_name: 'Basic', insurance_schemes: { name: 'NHIA' } }],
      } },
      { id: A, business: biz(A), services: [], records: { verifications: [{ kind: 'facility_identity', verified_at: '2026-11-01' }], insurance: [], accessibility: [] } },
    ])
    expect(cols.map((c) => c.id)).toEqual([B, A])
    expect(cols[0].checks).toEqual(['No checks recorded yet: the details come from the provider'])
    expect(cols[0].accessibility).toEqual(['Provider says: ramp'])
    expect(cols[0].insurance[0]).toMatch(/The provider says they accept NHIA.*Plan: Basic\./)
    expect(cols[1].insurance).toEqual(['No insurance listing on CareFind'])
    expect(cols[1].checks[0]).toMatch(/^Facility identity checked/)
  })

  it('gives a straight-line distance only with the patient\'s location and the listing\'s', () => {
    const near = { lat: 6.5, lng: 3.38 }
    const [withLoc, noLoc] = buildComparison([
      { id: A, business: biz(A, { latitude: 6.51, longitude: 3.38 }), services: [] },
      { id: B, business: biz(B), services: [] },
    ], { coords: near })
    expect(withLoc.distance).toMatch(/km away in a straight line$/)
    expect(noLoc.distance).toBeNull()
  })

  it('loses only the column that failed to load', async () => {
    const repo = {
      getBusinessById: vi.fn(async (id) => { if (id === B) throw new Error('x'); return id === C ? null : biz(id) }),
      getBusinessServices: vi.fn(async () => { throw new Error('services down') }),
      getFacilityRecords: vi.fn(async () => ({ verifications: [], insurance: [], accessibility: [] })),
    }
    const [a, b, c] = await Promise.all([A, B, C].map((id) => loadFacility(id, repo)))
    expect(a).toMatchObject({ id: A, services: null })
    expect(b).toEqual({ id: B, error: true })
    expect(c).toEqual({ id: C, business: null })
    const cols = buildComparison([a, b, c])
    expect(cols[1]).toMatchObject({ missing: true, name: 'Could not be loaded' })
    expect(cols[2]).toMatchObject({ missing: true, name: 'No longer listed on CareFind' })
  })
})

describe('choosing providers to compare', () => {
  beforeEach(() => { sessionStorage.clear(); compareSelection._reset() })
  afterEach(cleanup)

  it('allows three and refuses a fourth', () => {
    expect([A, B, C].map((id) => compareSelection.toggle(id))).toEqual(['added', 'added', 'added'])
    expect(compareSelection.toggle(D)).toBe('full')
    expect(compareSelection.toggle(A)).toBe('removed')
    expect(compareSelection.get()).toEqual([B, C])
    expect(sessionStorage.getItem('carefind_compare_ids')).toBe(`${B},${C}`)
  })

  it('offers Compare on CareFind listings only, and the bar links once two are chosen', () => {
    const wrap = (el) => render(<MemoryRouter>{el}</MemoryRouter>)
    wrap(<ul><ResultCard row={{ kind: 'business', id: A, name: 'Clinic A' }} /><ResultCard row={{ kind: 'registry', id: B, name: 'PHC B' }} /></ul>)
    expect(screen.getAllByRole('button', { name: 'Compare' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    expect(screen.getByRole('button', { name: 'Chosen to compare' })).toHaveAttribute('aria-pressed', 'true')
    cleanup()
    compareSelection.toggle(B)
    wrap(<CompareBar serviceSlug="x-ray" />)
    expect(screen.getByText('2 of 3 chosen to compare')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Compare now' })).toHaveAttribute('href', comparePath([A, B], 'x-ray'))
  })
})

describe('Compare providers page', () => {
  const repo = {
    getBusinessById: vi.fn(async (id) => biz(id, { physical_consultation_fee: id === A ? 300000 : null, phone: '08030000000' })),
    getBusinessServices: vi.fn(async () => []),
    getFacilityRecords: vi.fn(async () => ({ verifications: null, insurance: null, accessibility: null })),
  }
  const catalogue = { catalogue: vi.fn(async () => [{ slug: 'x-ray', name: 'X-ray' }]) }
  const show = (path) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><CompareFacilities repository={repo} catalogueRepository={catalogue} /></MemoryRouter></QueryClientProvider>)
  }
  afterEach(cleanup)

  it('explains how to start when nothing is chosen', () => {
    show('/care/compare')
    expect(screen.getByText(/Nothing to compare yet/)).toBeInTheDocument()
  })

  it('compares side by side with "Not stated" and says it does not score providers', async () => {
    show(`/care/compare?ids=${A},${B}&service=x-ray`)
    const table = await screen.findByRole('table')
    expect(within(table).getAllByRole('columnheader')).toHaveLength(2)
    const fee = within(table).getByRole('rowheader', { name: 'Consultation fee (in person)' }).closest('tr')
    expect(within(fee).getByText('₦3,000 (provider says)')).toBeInTheDocument()
    expect(within(fee).getByText(NOT_STATED)).toBeInTheDocument()
    expect(await within(table).findByRole('rowheader', { name: 'X-ray' })).toBeInTheDocument()
    expect(screen.getByText(/does not score or rank providers/)).toBeInTheDocument()
    expect(within(table).queryByRole('rowheader', { name: 'Distance' })).toBeNull()
  })

  it('removes a provider from the comparison', async () => {
    show(`/care/compare?ids=${A},${B}`)
    fireEvent.click(await screen.findByRole('button', { name: `Remove Clinic 1 from the comparison` }))
    await waitFor(() => expect(screen.getAllByRole('columnheader')).toHaveLength(1))
  })
})
