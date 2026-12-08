// The admin console end to end in the browser: the session outcomes, what a role can see, the dashboard's honesty
// about unavailable counts, and the attention bell. Only Supabase and the admin API are faked; the navigation model,
// permission checks, sections and design-system components are the real ones.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { renderWithQueryClient as render } from '../../test/renderWithQueryClient.jsx'

const navigateMock = vi.hoisted(() => vi.fn())
const supa = vi.hoisted(() => ({
  auth: {
    getSession: vi.fn(),
    signOut: vi.fn(async () => ({ error: null })),
  },
}))
const api = vi.hoisted(() => ({ callAdminAuth: vi.fn() }))

vi.mock('../../config/supabaseClient', () => ({ supabase: supa }))
vi.mock('./adminApi', async () => {
  const actual = await vi.importActual('./adminApi')
  return { ...actual, callAdminAuth: api.callAdminAuth }
})
vi.mock('react-router-dom', async () => ({ ...(await vi.importActual('react-router-dom')), useNavigate: () => navigateMock }))

import AdminPanel from './AdminPanel.jsx'

const fail = (status, message = 'nope') => Object.assign(new Error(message), { status })
const ADMIN = { id: 'admin-1', full_name: 'Ada Admin', email: 'ada@example.com', role: 'moderator' }

function serve({ verify, summary = { metrics: {} }, ...rest } = {}) {
  api.callAdminAuth.mockImplementation(async (action) => {
    if (action === 'verify') { if (verify instanceof Error) throw verify; return verify }
    if (action === 'get_dashboard_summary') { if (summary instanceof Error) throw summary; return summary }
    if (action in rest) { const v = rest[action]; if (v instanceof Error) throw v; return v }
    return { data: [] }
  })
}

const renderAt = (path = '/admin-panel') => render(<MemoryRouter initialEntries={[path]}><AdminPanel /></MemoryRouter>)

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  supa.auth.getSession.mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'u1' } } }, error: null })
})

describe('session', () => {
  it('goes to sign-in when there is no session, without calling the admin API', async () => {
    supa.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
    serve()
    renderAt()
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/login', { replace: true }))
    expect(api.callAdminAuth).not.toHaveBeenCalled()
  })

  it('signs out and goes to sign-in when the account is not an admin (403)', async () => {
    serve({ verify: fail(403) })
    renderAt()
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/login', { replace: true, state: { reason: 'not_admin' } }))
    expect(supa.auth.signOut).toHaveBeenCalled()
  })

  it('shows an error with Retry, not a sign-out, when the access check fails for another reason', async () => {
    serve({ verify: fail(500, 'Could not load your admin permissions. Try again.') })
    renderAt()
    expect(await screen.findByText(/Your admin access could not be checked/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /try again|retry/i })).toBeInTheDocument()
    expect(navigateMock).not.toHaveBeenCalled()
    expect(supa.auth.signOut).not.toHaveBeenCalled()
  })

  it('treats a malformed permission map as a failure, not as no access', async () => {
    serve({ verify: { admin: ADMIN, permissions: ['reports'] } })
    renderAt()
    expect(await screen.findByText(/Your admin access could not be checked/)).toBeInTheDocument()
  })

  it('removes admin details an earlier version stored in the browser', async () => {
    localStorage.setItem('admin_user', JSON.stringify({ role: 'super_admin' }))
    localStorage.setItem('admin_permissions', '{"withdrawals":true}')
    serve({ verify: { admin: ADMIN, permissions: { reports: true } } })
    renderAt()
    await screen.findByRole('navigation', { name: 'Admin sections' })
    expect(localStorage.getItem('admin_user')).toBeNull()
    expect(localStorage.getItem('admin_permissions')).toBeNull()
  })
})

describe('what a role can see', () => {
  it('lists only the sections the role includes', async () => {
    serve({ verify: { admin: ADMIN, permissions: { reports: true, users: true } } })
    renderAt()
    const nav = await screen.findByRole('navigation', { name: 'Admin sections' })
    expect(within(nav).getByRole('link', { name: /Reports/ })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: /Users/ })).toBeInTheDocument()
    expect(within(nav).queryByRole('link', { name: /Withdrawals/ })).toBeNull()
    expect(within(nav).queryByRole('link', { name: /Teams/ })).toBeNull()
  })

  it('opens the first allowed section when none is asked for', async () => {
    serve({ verify: { admin: ADMIN, permissions: { reports: true } } })
    renderAt()
    expect(await screen.findByRole('heading', { level: 1, name: 'Reports' })).toBeInTheDocument()
  })

  it('refuses a section the role does not include, even when linked to directly', async () => {
    serve({ verify: { admin: ADMIN, permissions: { reports: true } } })
    renderAt('/admin-panel?section=withdrawals')
    expect(await screen.findByText('You do not have access to Withdrawals')).toBeInTheDocument()
    expect(api.callAdminAuth).not.toHaveBeenCalledWith('list_withdrawal_requests', expect.anything())
  })

  it('says so when the role includes no section at all', async () => {
    serve({ verify: { admin: ADMIN, permissions: {} } })
    renderAt()
    expect(await screen.findByText('Your role does not include any admin sections')).toBeInTheDocument()
  })
})

describe('dashboard and attention bell', () => {
  const superAdmin = { ...ADMIN, role: 'super_admin' }
  const all = Object.fromEntries(['overview', 'reports', 'news', 'withdrawals', 'users'].map((k) => [k, true]))

  it('shows an unavailable count as unavailable, never as 0', async () => {
    serve({ verify: { admin: superAdmin, permissions: all }, summary: { metrics: { pending_reports: { error: 'unavailable' }, users_total: { value: 12 } } } })
    renderAt('/admin-panel?section=overview')
    expect(await screen.findByText('Unavailable')).toBeInTheDocument()
    expect(screen.getByText('12')).toBeInTheDocument()
  })

  it('adds up the attention counts in the bell and says when some are missing', async () => {
    serve({ verify: { admin: superAdmin, permissions: all }, summary: { metrics: { pending_reports: { value: 2 }, pending_news: { value: 3 }, withdrawals_stuck: { error: 'unavailable' } } } })
    renderAt('/admin-panel?section=overview')
    expect(await screen.findByRole('button', { name: 'Attention: 5 items, some counts unavailable' })).toBeInTheDocument()
  })

  it('shows an error with Retry when the whole summary fails, instead of zeros', async () => {
    serve({ verify: { admin: superAdmin, permissions: all }, summary: fail(500, 'Service unavailable') })
    renderAt('/admin-panel?section=overview')
    // A 5xx is retried twice (about 3 seconds) before the error is shown.
    expect(await screen.findByText(/The dashboard could not be loaded/, {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.queryByText('0')).toBeNull()
  }, 12000)
})
