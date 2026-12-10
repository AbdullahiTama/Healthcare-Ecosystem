// The dashboard against a faked admin API inside the real AdminProvider: cards from the server's counts, the
// partial-failure notice, the 7-day counts without invented growth, and recent activity from the audit log only for
// roles that hold audit_log.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import { renderWithQueryClient as render } from '../../../../test/renderWithQueryClient.jsx'

const api = vi.hoisted(() => ({ callAdminAuth: vi.fn() }))
vi.mock('../../adminApi', async () => ({ ...(await vi.importActual('../../adminApi')), callAdminAuth: api.callAdminAuth }))

import { AdminProvider } from '../../AdminContext.jsx'
import DashboardSection from '../DashboardSection.jsx'

const ADMIN = { id: 'a1', full_name: 'Amina Bello', role: 'staff' }
const ago = (m) => new Date(Date.now() - m * 60000).toISOString()
const httpError = (status, message, code) => Object.assign(new Error(message), { status, code })

function routes(map) {
  api.callAdminAuth.mockImplementation(async (action, payload) => {
    const v = map[action]
    if (v === undefined) throw httpError(404, `unexpected ${action}`)
    const out = typeof v === 'function' ? v(payload) : v
    if (out instanceof Error) throw out
    return out
  })
}
const calls = (action) => api.callAdminAuth.mock.calls.filter(([a]) => a === action).map(([, p]) => p)
const renderDash = (permissions, onOpenSection = vi.fn()) => {
  render(
    <AdminProvider admin={ADMIN} permissions={permissions} onSignOut={() => {}}>
      <DashboardSection onOpenSection={onOpenSection} />
    </AdminProvider>,
  )
  return onOpenSection
}
const summary = (metrics) => ({ metrics, generatedAt: new Date().toISOString(), windowStart: ago(7 * 24 * 60) })
const LOG = [
  { id: 'l1', actor_name: 'Musa Ade', action: 'story.update', target_table: 'stories', target_id: '3f2a1b9c-0000-4000-8000-000000000000', created_at: ago(5) },
  { id: 'l2', actor_name: 'Amina Bello', action: 'feed_ranking.save', target_table: 'feed_ranking_config_versions', target_id: '12', created_at: ago(90) },
]

beforeEach(() => vi.clearAllMocks())

describe('Dashboard', () => {
  it('greets the admin, shows the counts and opens the section behind a card', async () => {
    routes({ get_dashboard_summary: summary({ pending_reports: { value: 3 }, users_total: { value: 1200 } }) })
    const open = renderDash({ reports: true, users: true })
    expect(await screen.findByRole('heading', { name: 'Welcome back, Amina' })).toBeInTheDocument()
    expect(await screen.findByText('1,200')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Reports to review'))
    expect(open).toHaveBeenCalledWith('reports')
  })

  it('says how many figures failed and that they are not zero, and refreshes on request', async () => {
    routes({ get_dashboard_summary: summary({ pending_reports: { error: 'unavailable' }, users_total: { error: 'unavailable' }, posts_total: { value: 9 } }) })
    renderDash({ reports: true, users: true, posts: true })
    const notice = await screen.findByRole('alert')
    expect(within(notice).getByText('2 figures could not be read')).toBeInTheDocument()
    expect(within(notice).getByText(/not zero/)).toBeInTheDocument()
    expect(screen.getAllByText('Unavailable').length).toBe(2)
    const before = calls('get_dashboard_summary').length
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    await vi.waitFor(() => expect(calls('get_dashboard_summary').length).toBe(before + 1))
  })

  it('shows no failure notice and no all-clear claim when an attention source failed', async () => {
    routes({ get_dashboard_summary: summary({ pending_reports: { error: 'unavailable' } }) })
    renderDash({ reports: true })
    expect(await screen.findByText('1 figure could not be read')).toBeInTheDocument()
    expect(screen.queryByText(/Nothing is waiting for review/)).toBeNull()
  })

  it('shows the 7-day counts as plain counts with no growth rate', async () => {
    routes({ get_dashboard_summary: summary({ users_joined_7d: { value: 14 }, posts_7d: { value: 52 }, businesses_added_7d: { value: 0 } }) })
    renderDash({ users: true, posts: true, businesses: true })
    const group = within(await screen.findByRole('region', { name: 'Last 7 days' }))
    expect(group.getByText('Members joined')).toBeInTheDocument()
    expect(group.getByText('52')).toBeInTheDocument()
    expect(group.getByText(/Earlier periods are not stored/)).toBeInTheDocument()
    expect(screen.queryByText(/%/)).toBeNull()
  })

  it('lists recent admin activity from the audit log for a role with audit_log', async () => {
    routes({ get_dashboard_summary: summary({}), list_audit_logs: { data: LOG } })
    const open = renderDash({ audit_log: true })
    const panel = within(await screen.findByRole('region', { name: 'Recent admin activity' }))
    expect(await panel.findByText('Story update')).toBeInTheDocument()
    expect(panel.getByText('Musa Ade')).toBeInTheDocument()
    expect(panel.getByText('stories · 3f2a1b9c')).toBeInTheDocument()
    expect(panel.getByText('Feed ranking save')).toBeInTheDocument()
    expect(calls('list_audit_logs')).toEqual([{ limit: 8 }])
    fireEvent.click(panel.getByRole('button', { name: 'Open the audit log' }))
    expect(open).toHaveBeenCalledWith('audit_log')
  })

  it('does not ask for the audit log when the role lacks audit_log', async () => {
    routes({ get_dashboard_summary: summary({ pending_reports: { value: 0 } }) })
    renderDash({ reports: true })
    expect(await screen.findByText('Reports to review')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Recent admin activity' })).toBeNull()
    expect(calls('list_audit_logs')).toEqual([])
  })

  it('says when the audit log is empty rather than showing placeholder rows', async () => {
    routes({ get_dashboard_summary: summary({}), list_audit_logs: { data: [] } })
    renderDash({ audit_log: true })
    expect(await screen.findByText('No admin actions have been recorded yet.')).toBeInTheDocument()
  })

  it('shows a failed activity load on its own while the counts still show', async () => {
    routes({ get_dashboard_summary: summary({ pending_reports: { value: 2 } }), list_audit_logs: httpError(403, 'Your role does not include this action.', 'forbidden') })
    renderDash({ reports: true, audit_log: true })
    expect(await screen.findByText(/Recent activity could not be loaded/)).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
    // A 403 will not change on retry, so no Retry is offered.
    const panel = within(screen.getByRole('region', { name: 'Recent admin activity' }))
    expect(panel.queryByRole('button', { name: /retry/i })).toBeNull()
  })
})
