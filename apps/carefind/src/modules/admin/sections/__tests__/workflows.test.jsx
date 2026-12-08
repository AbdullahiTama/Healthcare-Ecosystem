// The admin workflows where a wrong id or a missing confirmation does real damage: report outcomes, the withdrawal
// refund gate, account deletion's refusal message, and what a read-only role is offered. The sections run against a
// faked admin API inside the real AdminProvider (confirmation dialog, toasts, permission checks).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQueryClient as render } from '../../../../test/renderWithQueryClient.jsx'

const api = vi.hoisted(() => ({ callAdminAuth: vi.fn() }))
vi.mock('../../adminApi', async () => ({ ...(await vi.importActual('../../adminApi')), callAdminAuth: api.callAdminAuth }))

import { AdminProvider } from '../../AdminContext.jsx'
import ReportsSection from '../ReportsSection.jsx'
import ModerationSection from '../ModerationSection.jsx'
import WithdrawalsSection from '../WithdrawalsSection.jsx'
import UsersSection from '../UsersSection.jsx'
import TeamsSection from '../TeamsSection.jsx'

const SUPER = { id: 'a1', full_name: 'Boss', role: 'super_admin' }
const ALL = Object.fromEntries(['reports', 'moderation', 'posts', 'verifications', 'withdrawals', 'users', 'teams'].map((k) => [k, true]))
const withAdmin = (ui, { admin = SUPER, permissions = ALL } = {}) => render(<AdminProvider admin={admin} permissions={permissions} onSignOut={() => {}}>{ui}</AdminProvider>)
const routes = (map) => api.callAdminAuth.mockImplementation(async (action, payload) => {
  const v = map[action]
  if (v === undefined) return { data: [] }
  const out = typeof v === 'function' ? v(payload) : v
  if (out instanceof Error) throw out
  return out
})
// The confirmation is the top dialog (it may open over a drawer).
const confirmDialog = async (label) => {
  const dialogs = await screen.findAllByRole('dialog')
  fireEvent.click(within(dialogs[dialogs.length - 1]).getByRole('button', { name: label }))
}
const now = new Date().toISOString()

beforeEach(() => vi.clearAllMocks())

describe('reports', () => {
  const pending = { id: 'rep-1', post_id: 'post-1', reason: 'Spam', status: 'pending', created_at: now, posts: { content: 'Buy now', post_type: 'text' } }

  it('Dismiss closes that report as dismissed, by its own id, after confirmation', async () => {
    routes({ list_reports: { data: [pending], count: 1 }, resolve_report: { success: true } })
    withAdmin(<ReportsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))
    expect(api.callAdminAuth).not.toHaveBeenCalledWith('resolve_report', expect.anything())
    await confirmDialog('Dismiss report')
    await waitFor(() => expect(api.callAdminAuth).toHaveBeenCalledWith('resolve_report', { id: 'rep-1', outcome: 'dismissed' }))
    expect(api.callAdminAuth).not.toHaveBeenCalledWith('delete_post', expect.anything())
  })

  it('Remove post deletes the post by the post id, not the report id', async () => {
    routes({ list_reports: { data: [pending], count: 1 }, delete_post: { success: true } })
    withAdmin(<ReportsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove post' }))
    await confirmDialog('Remove post')
    await waitFor(() => expect(api.callAdminAuth).toHaveBeenCalledWith('delete_post', { id: 'post-1' }))
  })

  it('cancelling the confirmation changes nothing', async () => {
    routes({ list_reports: { data: [pending], count: 1 } })
    withAdmin(<ReportsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove post' }))
    await confirmDialog('Cancel')
    expect(api.callAdminAuth).not.toHaveBeenCalledWith('delete_post', expect.anything())
  })

  it('a role with Moderation but not Reports or Posts sees the queue without the actions', async () => {
    routes({ list_reports: { data: [pending, { ...pending, id: 'rep-2' }], count: 2 }, list_verification_requests: { data: [] } })
    withAdmin(<ModerationSection onOpenSection={() => {}} />, { admin: { id: 'm1', role: 'moderator' }, permissions: { moderation: true } })
    expect(await screen.findByText('2 reports')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Keep post' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove post' })).toBeNull()
  })

  it('Keep post in the queue dismisses every report about that post', async () => {
    routes({ list_reports: { data: [pending, { ...pending, id: 'rep-2' }], count: 2 }, list_verification_requests: { data: [] }, resolve_report: { success: true } })
    withAdmin(<ModerationSection onOpenSection={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Keep post' }))
    await confirmDialog('Dismiss reports')
    await waitFor(() => expect(api.callAdminAuth).toHaveBeenCalledWith('resolve_report', { id: 'rep-2', outcome: 'dismissed' }))
    expect(api.callAdminAuth).toHaveBeenCalledWith('resolve_report', { id: 'rep-1', outcome: 'dismissed' })
  })
})

describe('withdrawals', () => {
  const open = { id: 'wd-1', amount: 10, payout_kobo: 160000, status: 'processing', created_at: now, bank_name: 'Bank', account_number: '•••• 1234', profiles: { full_name: 'Ngozi' } }

  it('offers no refund until Paystack confirms one is safe', async () => {
    routes({ list_withdrawal_requests: { data: [open] }, check_withdrawal: { decision: 'block', message: 'The transfer is still processing at Paystack.' } })
    withAdmin(<WithdrawalsSection />)
    expect(await screen.findByText('₦1,600')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Refund coins' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Check payout' }))
    expect(await screen.findByText('The transfer is still processing at Paystack.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Refund coins' })).toBeNull()
    expect(api.callAdminAuth).not.toHaveBeenCalledWith('reject_withdrawal', expect.anything())
  })

  it('refunds only after the check says so and the admin confirms', async () => {
    routes({ list_withdrawal_requests: { data: [open] }, check_withdrawal: { decision: 'refund', message: 'Paystack reports the transfer failed.' }, reject_withdrawal: { success: true } })
    withAdmin(<WithdrawalsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Check payout' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Refund coins' }))
    await confirmDialog('Refund coins')
    await waitFor(() => expect(api.callAdminAuth).toHaveBeenCalledWith('reject_withdrawal', { id: 'wd-1' }))
  })

  it('shows the server refusing a refund (409) on the row instead of a success', async () => {
    routes({
      list_withdrawal_requests: { data: [open] },
      check_withdrawal: { decision: 'refund', message: 'Paystack reports the transfer failed.' },
      reject_withdrawal: Object.assign(new Error('The transfer is still processing at Paystack. Wait for it to settle.'), { status: 409 }),
    })
    withAdmin(<WithdrawalsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Check payout' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Refund coins' }))
    await confirmDialog('Refund coins')
    expect(await screen.findByText('The transfer is still processing at Paystack. Wait for it to settle.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Refund coins' })).toBeNull()
  })
})

describe('users', () => {
  const member = { id: 'u-1', full_name: 'Tunde', created_at: now }

  it('shows why an account with money history cannot be deleted', async () => {
    routes({
      list_user_profiles: { data: [member], count: 1 },
      get_user_profile: { data: { ...member, account: { email: 't@example.com', banned_until: null }, isStaff: false, isSelf: false } },
      get_user_posts: { data: [], count: 0 },
      delete_user: Object.assign(new Error('This account has 3 wallet transactions. Deleting it would erase financial records, so suspend it instead.'), { status: 409, code: 'has_financial_history' }),
    })
    withAdmin(<UsersSection />)
    fireEvent.click(await screen.findByRole('button', { name: /Tunde/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete account' }))
    await confirmDialog('Delete account')
    expect(await screen.findByText(/suspend it instead/)).toBeInTheDocument()
  })

  it('offers no suspend or delete on your own account or a staff account', async () => {
    routes({
      list_user_profiles: { data: [member], count: 1 },
      get_user_profile: { data: { ...member, account: { email: 't@example.com', banned_until: null }, isStaff: true, isSelf: false } },
      get_user_posts: { data: [], count: 0 },
    })
    withAdmin(<UsersSection />)
    fireEvent.click(await screen.findByRole('button', { name: /Tunde/ }))
    expect(await screen.findByText(/This is a staff account/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete account' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Suspend' })).toBeNull()
  })
})

describe('teams', () => {
  const roles = [
    { id: 'r-super', name: 'super_admin', fullAccess: true, is_system: true, permissions: null, staffCount: 1 },
    { id: 'r-mod', name: 'moderator', fullAccess: false, is_system: false, permissions: { reports: true }, staffCount: 1 },
  ]
  const staff = [
    { id: 'a1', full_name: 'Boss', email: 'b@x.co', role: 'super_admin', role_id: 'r-super', is_active: true },
    { id: 's2', full_name: 'Mod', email: 'm@x.co', role: 'moderator', role_id: 'r-mod', is_active: true },
  ]

  it('granting super admin asks a second time when the server requires it', async () => {
    let calls = 0
    routes({
      list_staff: { staff }, list_teams: { teams: [] }, list_admin_roles: { data: roles },
      assign_admin_role: (p) => { calls += 1; return p.confirmSuperAdmin ? { success: true } : Object.assign(new Error('Granting super admin needs confirmation.'), { status: 400, code: 'confirm_super_admin' }) },
    })
    withAdmin(<TeamsSection />)
    fireEvent.change(await screen.findByRole('combobox', { name: 'Role for Mod' }), { target: { value: 'r-super' } })
    await confirmDialog('Change role')
    await confirmDialog('Grant super admin')
    await waitFor(() => expect(api.callAdminAuth).toHaveBeenCalledWith('assign_admin_role', { staffId: 's2', roleId: 'r-super', confirmSuperAdmin: true }))
    expect(calls).toBe(2)
  })

  it('a non-super admin with Teams can look but is offered no changes', async () => {
    routes({ list_staff: { staff }, list_teams: { teams: [] }, list_admin_roles: { data: roles } })
    withAdmin(<TeamsSection />, { admin: { id: 's2', role: 'moderator' }, permissions: { teams: true } })
    expect(await screen.findByText('Mod')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add staff member' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Deactivate' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Role for Boss' })).toBeNull()
  })

  it('does not let you change your own role or deactivate yourself', async () => {
    routes({ list_staff: { staff }, list_teams: { teams: [] }, list_admin_roles: { data: roles } })
    withAdmin(<TeamsSection />)
    expect(await screen.findByRole('combobox', { name: 'Role for Mod' })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Role for Boss' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Deactivate' })).toHaveLength(1)
  })
})
