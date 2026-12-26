import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

// D1 shell migration (spec-d1-business-dashboard-foundation): BusinessDashboard
// must render through the shared DashboardShell (skip link + main landmark +
// nav slot) while keeping every module route behind the unchanged guard table.

const onlineState = vi.hoisted(() => ({ value: true }))
const homeMounts = vi.hoisted(() => ({ n: 0 }))

vi.mock('../../../modules/dashboard-home/DashboardHome', () => ({
  default: function MockDashboardHome() {
    React.useEffect(() => { homeMounts.n++ }, [])
    return <div data-testid="dashboard-home">Dashboard home</div>
  },
}))
vi.mock('../../../providers/AuthProvider', () => ({
  useAuth: vi.fn(() => ({
    auth: {
      brand: { id: 'biz-1', name: 'Pharma Hub', business_type: 'pharmacy' },
      staff: { id: 'u1', full_name: 'Ada Owner', role: 'Owner' },
    },
    logout: vi.fn(),
  })),
}))
vi.mock('../../../components/layout/NotificationBell', () => ({ default: () => null }))
vi.mock('../../../hooks/useOnlineStatus', () => ({ useOnlineStatus: () => onlineState.value }))
vi.mock('../../../utils/modulePrefetch', () => ({
  startRolePrefetching: vi.fn(),
  stopPrefetching: vi.fn(),
}))
vi.mock('../../../modules/staff/repositories', () => ({
  staffRepository: { getRoles: vi.fn(async () => []) },
}))
vi.mock('../../../modules/pos/repositories', () => ({
  saleRepository: { syncQueued: vi.fn(async () => ({ synced: 0, rejected: [] })) },
}))
vi.mock('../../../modules/inventory/hooks/useProductCatalog', () => ({
  useProductCatalog: () => ({ products: [], setProducts: vi.fn(), status: 'ready', refreshing: false, stale: false, staleReason: null, loadedCount: 0, error: null, reload: vi.fn() }),
}))
vi.mock('../../../modules/live-activity/LiveActivity', () => ({
  default: function MockField({ mode }) { return <div data-testid="field-page" data-mode={mode || 'rep'}>Field</div> },
}))
vi.mock('../../../modules/checkins/TeamLocations', () => ({ default: () => <div data-testid="team-checkins" /> }))
vi.mock('../../../modules/orders/Orders', () => ({
  default: function MockOrders({ view }) { return <div data-testid="orders" data-view={view || 'all'} /> },
}))
vi.mock('../../../modules/live-activity/PlacesToConfirm', () => ({ default: () => <div data-testid="places" /> }))
vi.mock('../../../modules/live-activity/customers/CustomersPage', () => ({ default: () => <div data-testid="customers" /> }))
vi.mock('../../../modules/live-activity/teamMap/TeamMapPage', () => ({ default: () => <div data-testid="team-map" /> }))
vi.mock('../../../modules/live-activity/ReportFieldsSetup', () => ({ default: () => <div data-testid="report-fields" /> }))
// The nav is stubbed per test; landingRoute is the real one, so the redirect rule under test is production code.
vi.mock('../../../lib/permissions', async (importOriginal) => {
  const real = await importOriginal()
  const StubIcon = () => null
  return {
    landingRoute: real.landingRoute,
    businessTypeOf: real.businessTypeOf,
    CLINICAL_CARE_TYPES: real.CLINICAL_CARE_TYPES,
    resolveModules: vi.fn(() => [['dashboard'], ['pos'], ['inventory'], ['expenses'], ['reports']]),
    getPerms: vi.fn(() => ({ nav: ['dashboard', 'pos', 'inventory', 'expenses', 'reports'] })),
    getReportTabs: vi.fn(() => ['reports']),
    getNavGroups: vi.fn(() => [{
      id: 'main',
      label: 'Menu',
      items: [['dashboard', StubIcon, 'Dashboard'], ['pos', StubIcon, 'POS / Sales']],
    }]),
    modulePath: vi.fn((key) => '/dashboard/' + key),
    isModuleActive: vi.fn(() => false),
  }
})

import BusinessDashboard from '../BusinessDashboard'
import { resolveModules, getPerms } from '../../../lib/permissions'
import { useAuth } from '../../../providers/AuthProvider'

async function mountDashboard(path = '/dashboard') {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  // As in production (main.jsx): the shell's resume refresh refetches
  // through the app's QueryClient.
  const queryClient = new QueryClient()
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path='/dashboard/*' element={<BusinessDashboard />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    )
  })
  // Flush the lazy route chunk, auth/product effects and nested renders.
  for (let i = 0; i < 8; i++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  }
  return {
    host,
    rerender: async () => {
      await act(async () => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <MemoryRouter initialEntries={[path]}>
              <Routes>
                <Route path='/dashboard/*' element={<BusinessDashboard />} />
              </Routes>
            </MemoryRouter>
          </QueryClientProvider>
        )
      })
      for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    },
    unmount: async () => {
      await act(async () => { root.unmount() })
      host.remove()
    },
  }
}

describe('BusinessDashboard shell migration', () => {
  let m
  afterEach(async () => {
    if (m) { await m.unmount(); m = null }
    onlineState.value = true
    vi.clearAllMocks()
  })

  it('renders DashboardShell landmarks: skip link, main landmark and nav slot', async () => {
    m = await mountDashboard()

    const skip = m.host.querySelector('a[href="#ds-main-content"]')
    expect(skip).toBeTruthy()
    expect(skip.textContent).toContain('Skip to main content')

    const main = m.host.querySelector('main#ds-main-content')
    expect(main).toBeTruthy()
    expect(main.getAttribute('tabindex')).toBe('-1')

    expect(m.host.querySelector('nav')).toBeTruthy()
    expect(m.host.querySelector('[aria-label="Sign Out"]')).toBeTruthy()
  })

  it('renders the home route inside the main landmark', async () => {
    m = await mountDashboard()
    const main = m.host.querySelector('main#ds-main-content')
    const home = m.host.querySelector('[data-testid="dashboard-home"]')
    expect(home).toBeTruthy()
    expect(main.contains(home)).toBe(true)
  })

  it('a Business Admin who opens /dashboard/directory by URL is sent back to the dashboard (management is platform-only)', async () => {
    m = await mountDashboard('/dashboard/directory')
    expect(m.host.querySelector('[data-testid="dashboard-home"]')).toBeTruthy()
    expect(m.host.textContent).not.toMatch(/Business Directory/i)
  })

  it('shows the offline strip in the topbar slot when offline', async () => {
    onlineState.value = false
    m = await mountDashboard()
    expect(m.host.textContent).toContain('You are offline. Sales are saved on this device and will sync when you reconnect.')
  })

  it('does not show the offline strip when online', async () => {
    m = await mountDashboard()
    expect(m.host.textContent).not.toContain('You are offline.')
  })
})

describe('where a field rep lands', () => {
  let m
  const REP_NAV = [['activity'], ['orders'], ['messages']]
  afterEach(async () => {
    if (m) { await m.unmount(); m = null }
    resolveModules.mockReset()
    resolveModules.mockImplementation(() => [['dashboard'], ['pos'], ['inventory'], ['expenses'], ['reports']])
  })

  it('a rep (no dashboard in their menu) opening /dashboard lands on Field, not in a redirect loop', async () => {
    resolveModules.mockReturnValue(REP_NAV)
    m = await mountDashboard('/dashboard')
    expect(m.host.querySelector('[data-testid="field-page"]')).toBeTruthy()
    expect(m.host.querySelector('[data-testid="dashboard-home"]')).toBeNull()
  })

  it('a rep who types the URL of a page they do not have lands on Field', async () => {
    resolveModules.mockReturnValue(REP_NAV)
    m = await mountDashboard('/dashboard/pos')
    expect(m.host.querySelector('[data-testid="field-page"]')).toBeTruthy()
  })

  it('an unknown path sends a rep to Field too', async () => {
    resolveModules.mockReturnValue(REP_NAV)
    m = await mountDashboard('/dashboard/no-such-page')
    expect(m.host.querySelector('[data-testid="field-page"]')).toBeTruthy()
  })

  it('someone with the dashboard still lands on the dashboard', async () => {
    resolveModules.mockReturnValue([['dashboard'], ['activity']])
    m = await mountDashboard('/dashboard')
    expect(m.host.querySelector('[data-testid="dashboard-home"]')).toBeTruthy()
  })
})

describe('the Field team pages', () => {
  let m
  const MANAGER_NAV = [['dashboard'], ['activity'], ['field-reports'], ['field-map'], ['field-customers'], ['field-checkins'], ['field-approvals'], ['field-places'], ['field-fields']]
  afterEach(async () => {
    if (m) { await m.unmount(); m = null }
    resolveModules.mockReset()
    resolveModules.mockImplementation(() => [['dashboard'], ['pos'], ['inventory'], ['expenses'], ['reports']])
  })
  const at = async (path) => { resolveModules.mockReturnValue(MANAGER_NAV); m = await mountDashboard(path); return m.host }

  it('Team reports is the activity feed in team mode', async () => {
    const host = await at('/dashboard/field-team/reports')
    expect(host.querySelector('[data-testid="field-page"]').getAttribute('data-mode')).toBe('team')
  })
  it('Team map has its own page', async () => {
    expect((await at('/dashboard/field-team/map')).querySelector('[data-testid="team-map"]')).toBeTruthy()
  })
  it('Customers has its own page', async () => {
    expect((await at('/dashboard/field-team/customers')).querySelector('[data-testid="customers"]')).toBeTruthy()
  })
  it('Team check-ins shows the team check-in view', async () => {
    expect((await at('/dashboard/field-team/checkins')).querySelector('[data-testid="team-checkins"]')).toBeTruthy()
  })
  it('Order approvals is the Orders page in its approvals view', async () => {
    const host = await at('/dashboard/field-team/approvals')
    expect(host.querySelector('[data-testid="orders"]').getAttribute('data-view')).toBe('approvals')
  })
  it('Places to confirm and Report fields have their own pages', async () => {
    expect((await at('/dashboard/field-team/places')).querySelector('[data-testid="places"]')).toBeTruthy()
    await m.unmount(); m = null
    expect((await at('/dashboard/field-team/fields')).querySelector('[data-testid="report-fields"]')).toBeTruthy()
  })
  it('the rep\'s own Field page is still the activity feed in rep mode', async () => {
    const host = await at('/dashboard/activity')
    expect(host.querySelector('[data-testid="field-page"]').getAttribute('data-mode')).toBe('rep')
  })
  it('a rep who types a Field team URL is sent to their Field page instead', async () => {
    resolveModules.mockReturnValue([['activity'], ['orders'], ['messages']])
    m = await mountDashboard('/dashboard/field-team/reports')
    const page = m.host.querySelector('[data-testid="field-page"]')
    expect(page).toBeTruthy()
    expect(page.getAttribute('data-mode')).toBe('rep')
  })
})

// Switching location swaps auth.brand without a navigation. Every module must start over for the new location, or a
// half-built cart or form from the previous location survives the switch.
describe('switching location', () => {
  it('remounts the open module when the business changes, and not on an ordinary re-render', async () => {
    const owner = (id) => ({ auth: { brand: { id, name: 'Pharma ' + id, business_type: 'pharmacy' }, staff: null, role: 'Owner' }, logout: vi.fn() })
    useAuth.mockImplementation(() => owner('biz-1'))
    homeMounts.n = 0
    const m = await mountDashboard('/dashboard/dashboard')
    expect(homeMounts.n).toBe(1)
    await m.rerender()
    expect(homeMounts.n).toBe(1)
    useAuth.mockImplementation(() => owner('biz-2'))
    await m.rerender()
    expect(homeMounts.n).toBe(2)
    await m.unmount()
  })
})
