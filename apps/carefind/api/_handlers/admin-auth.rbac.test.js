// Role-based access control for /api/admin-auth, end to end through the real requireAdmin() and the real
// authorisation layer (api/_lib/adminAuthorization.js + src/modules/admin/lib/adminAccess.js). Only Supabase is faked:
// every table read is scripted per test, and every call is recorded so a test can prove that a refused request did
// not read or write anything it should not have.
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../_lib/emailService.js', () => ({ processBatch: vi.fn(async () => {}) }))
// Paystack is never called from tests: the withdrawal decision is scripted per test.
const decide = vi.hoisted(() => ({ next: { action: 'block', message: 'The transfer is still processing at Paystack. Wait for it to settle.' } }))
vi.mock('../_lib/withdrawalAdmin.js', () => ({ decideAdminReject: vi.fn(async () => decide.next) }))

const h = vi.hoisted(() => {
  const s = {}
  s.reset = () => {
    s.calls = []
    s.rpcCalls = []
    s.authUser = { id: 'auth-caller' }
    s.admin = { id: 'a0000000-0000-4000-8000-000000000001', email: 'boss@example.com', role: 'super_admin', role_id: null, is_active: true, auth_user_id: 'auth-caller' }
    s.perms = { data: {}, error: null }
    s.permsThrows = false
    s.tables = {}
    s.authAdmin = {
      deleteUser: vi.fn(async () => ({ error: null })),
      updateUserById: vi.fn(async () => ({ data: { user: { banned_until: '2030-01-01T00:00:00Z' } }, error: null })),
      signOut: vi.fn(async () => ({ error: null })),
    }
  }
  const has = (ops, method, ...args) => ops.some(([m, ...a]) => m === method && args.every((v, i) => JSON.stringify(a[i]) === JSON.stringify(v)))
  s.has = has
  const builder = (table) => {
    const call = { table, ops: [] }
    s.calls.push(call)
    const resolve = (terminal) => {
      // requireAdmin's own lookup of the caller.
      if (table === 'admin_users' && has(call.ops, 'eq', 'auth_user_id', s.authUser.id) && has(call.ops, 'eq', 'is_active', true)) {
        return { data: s.admin, error: null }
      }
      const scripted = s.tables[table]
      const out = typeof scripted === 'function' ? scripted(call.ops, terminal) : scripted
      return out || (terminal === 'maybeSingle' ? { data: null, error: null } : { data: [], count: 0, error: null })
    }
    const q = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === 'then') return (ok, fail) => Promise.resolve(resolve('then')).then(ok, fail)
        if (prop === 'maybeSingle' || prop === 'single') return async () => resolve('maybeSingle')
        return (...args) => { call.ops.push([prop, ...args]); return q }
      },
    })
    return q
  }
  s.client = {
    from: (table) => builder(table),
    rpc: async (name, args) => {
      s.rpcCalls.push([name, args])
      if (name === 'get_admin_permissions') {
        if (s.permsThrows) throw new Error('connection reset')
        return s.perms
      }
      return { data: null, error: null }
    },
    auth: {
      getUser: async () => ({ data: { user: s.authUser }, error: null }),
      get admin() { return s.authAdmin },
    },
  }
  s.reset()
  return s
})
vi.mock('@supabase/supabase-js', () => ({ createClient: () => h.client }))

process.env.SUPABASE_URL = 'https://test.supabase.co'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role'
import handler from './admin-auth.js'
import { requireAdminPermission } from '../_lib/adminAuthorization.js'

const SELF_ID = 'a0000000-0000-4000-8000-000000000001'
const OTHER_ADMIN = 'a0000000-0000-4000-8000-000000000002'
const USER = 'b0000000-0000-4000-8000-000000000001'
const ROLE_SUPER = 'c0000000-0000-4000-8000-000000000001'
const ROLE_MOD = 'c0000000-0000-4000-8000-000000000002'
const REPORT = 'd0000000-0000-4000-8000-000000000001'
const SHOW = 'e0000000-0000-4000-8000-000000000001'
const OTHER_SHOW = 'e0000000-0000-4000-8000-000000000002'

const res = () => { const r = { statusCode: 0, body: null }; r.status = (c) => { r.statusCode = c; return r }; r.json = (b) => { r.body = b; return r }; r.setHeader = () => {}; return r }
const call = async (action, body = {}) => {
  const r = res()
  await handler({ method: 'POST', url: '/api/admin-auth', headers: { authorization: 'Bearer tok' }, body: { action, ...body } }, r)
  return r
}
const tablesTouched = () => [...new Set(h.calls.map((c) => c.table))]
const writes = () => h.calls.filter((c) => c.ops.some(([m]) => ['insert', 'update', 'upsert', 'delete'].includes(m)))
const asCustomRole = (perms, role = 'custom_reviewer') => {
  h.admin = { ...h.admin, role, role_id: ROLE_MOD }
  h.perms = { data: perms, error: null }
}

beforeEach(() => h.reset())

describe('who may call what', () => {
  it('a super admin is allowed without a permission lookup', async () => {
    const r = await call('list_reports')
    expect(r.statusCode).toBe(200)
    expect(h.rpcCalls).toHaveLength(0)
  })

  it('a restricted role may use its own sections', async () => {
    asCustomRole({ reports: true })
    const r = await call('list_reports')
    expect(r.statusCode).toBe(200)
    expect(h.rpcCalls).toEqual([['get_admin_permissions', { p_admin_id: SELF_ID }]])
  })

  it.each([
    ['reject_withdrawal', { id: USER }, 'withdrawal_requests'],
    ['delete_user', { userId: USER }, 'wallets'],
    ['list_withdrawal_requests', {}, 'withdrawal_requests'],
    ['admin_run_reconciliation', {}, 'reconciliation_findings'],
  ])('a restricted role is refused %s before anything is read', async (action, body, table) => {
    asCustomRole({ reports: true })
    const r = await call(action, body)
    expect(r.statusCode).toBe(403)
    expect(r.body.error).toBe('Your admin role does not allow this action.')
    expect(tablesTouched()).toEqual(['admin_users'])
    expect(tablesTouched()).not.toContain(table)
    expect(h.authAdmin.deleteUser).not.toHaveBeenCalled()
  })

  it('a custom role (by role id) gets exactly the sections stored for it', async () => {
    asCustomRole({ businesses: true }, 'regional_ops')
    expect((await call('list_businesses')).statusCode).toBe(200)
    expect((await call('list_user_profiles')).statusCode).toBe(403)
  })

  it('a role that holds the Teams section still cannot change staff or roles', async () => {
    asCustomRole({ teams: true }, 'team_lead')
    expect((await call('list_staff')).statusCode).toBe(200)
    for (const action of ['create_staff', 'toggle_staff', 'assign_admin_role', 'create_admin_role', 'delete_admin_role']) {
      const r = await call(action, { staffId: OTHER_ADMIN, isActive: false, roleId: ROLE_MOD, name: 'x', permissions: { users: true } })
      expect(r.statusCode, action).toBe(403)
      expect(r.body.error, action).toBe('Only a super admin can do this.')
    }
    expect(writes()).toHaveLength(0)
  })

  it('ignores a role or permission map forged in the request body', async () => {
    asCustomRole({ reports: true })
    const r = await call('list_user_profiles', { role: 'super_admin', permissions: { users: true }, adminId: OTHER_ADMIN })
    expect(r.statusCode).toBe(403)
  })

  it.each(['bulk_action', 'approve_withdrawal', 'log_audit_action', 'get_admin_permissions', 'toString', undefined])(
    'refuses the unknown or removed action %s before authenticating',
    async (action) => {
      const r = await call(action)
      expect(r.statusCode).toBe(400)
      expect(h.calls).toHaveLength(0)
    },
  )
})

describe('fails closed when permissions cannot be trusted', () => {
  it.each([
    ['an RPC error', () => { h.perms = { data: null, error: { message: 'boom' } } }],
    ['an RPC that throws', () => { h.permsThrows = true }],
    ['a null map', () => { h.perms = { data: null, error: null } }],
    ['an array instead of a map', () => { h.perms = { data: ['users'], error: null } }],
    ['a string instead of a map', () => { h.perms = { data: 'users', error: null } }],
  ])('%s denies the action with 500', async (_label, arrange) => {
    asCustomRole({ users: true })
    arrange()
    const r = await call('list_user_profiles')
    expect(r.statusCode).toBe(500)
    expect(r.body.error).toBe('Could not check your permissions. Try again.')
    expect(tablesTouched()).toEqual(['admin_users'])
  })

  it('values other than true grant nothing', async () => {
    asCustomRole({ users: 'true', teams: 1, revenue: null })
    expect((await call('list_user_profiles')).statusCode).toBe(403)
  })

  it('verify reports a failed permission lookup instead of returning an empty map', async () => {
    asCustomRole({})
    h.perms = { data: null, error: { message: 'down' } }
    const r = await call('verify')
    expect(r.statusCode).toBe(500)
    expect(r.body.permissions).toBeUndefined()
  })
})

describe('dashboard summary only computes what the role may see', () => {
  it('returns the permitted metrics and none of the others', async () => {
    asCustomRole({ reports: true })
    h.tables.reports = { count: 4, error: null }
    const r = await call('get_dashboard_summary')
    expect(r.statusCode).toBe(200)
    expect(r.body.metrics).toEqual({ pending_reports: { value: 4 } })
    expect(tablesTouched()).not.toContain('withdrawal_requests')
    expect(tablesTouched()).not.toContain('profiles')
  })

  it('counts the last 7 days from created_at, gated by the same section permission', async () => {
    asCustomRole({ posts: true })
    h.tables.posts = (ops) => ({ count: ops.some(([m]) => m === 'gte') ? 5 : 80, error: null })
    const before = Date.now()
    const r = await call('get_dashboard_summary')
    expect(r.body.metrics).toEqual({ posts_total: { value: 80 }, posts_7d: { value: 5 } })
    const weekly = h.calls.find((c) => c.table === 'posts' && c.ops.some(([m]) => m === 'gte'))
    const [, column, since] = weekly.ops.find(([m]) => m === 'gte')
    expect(column).toBe('created_at')
    expect(Math.abs(before - 7 * 24 * 3600000 - Date.parse(since))).toBeLessThan(5000)
    expect(r.body.windowStart).toBe(since)
    expect(tablesTouched()).not.toContain('profiles')
    expect(tablesTouched()).not.toContain('businesses')
  })

  it('reports a failed source as unavailable, never as 0', async () => {
    h.tables.profiles = { count: null, error: { message: 'timeout' } }
    const r = await call('get_dashboard_summary')
    expect(r.body.metrics.users_total).toEqual({ error: 'unavailable' })
    expect(r.body.metrics.pending_reports).toEqual({ value: 0 })
  })
})

describe('staff and role safeguards', () => {
  it('refuses to deactivate the last active super admin', async () => {
    h.tables.admin_users = (ops, terminal) => {
      if (terminal === 'maybeSingle') return { data: { id: OTHER_ADMIN, role: 'super_admin', is_active: true }, error: null }
      return { count: 1, error: null }
    }
    const r = await call('toggle_staff', { staffId: OTHER_ADMIN, isActive: false })
    expect(r.statusCode).toBe(409)
    expect(writes()).toHaveLength(0)
  })

  it('refuses to deactivate the caller\'s own account', async () => {
    const r = await call('toggle_staff', { staffId: SELF_ID, isActive: false })
    expect(r.statusCode).toBe(400)
    expect(writes()).toHaveLength(0)
  })

  it('refuses to change the caller\'s own role', async () => {
    const r = await call('assign_admin_role', { staffId: SELF_ID, roleId: ROLE_MOD })
    expect(r.statusCode).toBe(400)
    expect(writes()).toHaveLength(0)
  })

  it('granting super admin needs explicit confirmation', async () => {
    h.tables.admin_roles = { data: { id: ROLE_SUPER, name: 'super_admin' }, error: null }
    h.tables.admin_users = { data: { id: OTHER_ADMIN, role: 'moderator', role_id: ROLE_MOD, is_active: true }, error: null }
    const r = await call('assign_admin_role', { staffId: OTHER_ADMIN, roleId: ROLE_SUPER })
    expect(r.statusCode).toBe(400)
    expect(r.body.code).toBe('confirm_super_admin')
    expect(writes()).toHaveLength(0)
  })

  it('assigns by role id, stores the role name with it, and audits', async () => {
    h.tables.admin_roles = { data: { id: ROLE_MOD, name: 'moderator' }, error: null }
    h.tables.admin_users = (ops, terminal) => (terminal === 'maybeSingle'
      ? { data: { id: OTHER_ADMIN, role: 'news_editor', role_id: 'old', is_active: true }, error: null }
      : { data: [{ id: OTHER_ADMIN }], error: null })
    const r = await call('assign_admin_role', { staffId: OTHER_ADMIN, roleId: ROLE_MOD })
    expect(r.statusCode).toBe(200)
    const update = writes().find((c) => c.table === 'admin_users')
    expect(update.ops).toContainEqual(['update', { role_id: ROLE_MOD, role: 'moderator' }])
    const auditRow = writes().find((c) => c.table === 'admin_audit_log').ops.find(([m]) => m === 'insert')[1]
    expect(auditRow).toMatchObject({ actor_admin_id: SELF_ID, action: 'staff.role', target_id: OTHER_ADMIN })
  })

  it('refuses to demote the last super admin', async () => {
    h.tables.admin_roles = { data: { id: ROLE_MOD, name: 'moderator' }, error: null }
    h.tables.admin_users = (ops, terminal) => (terminal === 'maybeSingle'
      ? { data: { id: OTHER_ADMIN, role: 'super_admin', role_id: ROLE_SUPER, is_active: true }, error: null }
      : { count: 1, error: null })
    const r = await call('assign_admin_role', { staffId: OTHER_ADMIN, roleId: ROLE_MOD })
    expect(r.statusCode).toBe(409)
    expect(writes()).toHaveLength(0)
  })

  it('stores a new role\'s permissions where they are read, with unknown keys dropped', async () => {
    h.tables.admin_roles = (ops, terminal) => (terminal === 'maybeSingle' && h.has(ops, 'insert')
      ? { data: { id: ROLE_MOD, name: 'regional_ops' }, error: null }
      : { data: null, error: null })
    h.tables.admin_role_permissions = { error: null }
    const r = await call('create_admin_role', { name: 'Regional Ops', permissions: { businesses: true, teams: 'yes', root: true } })
    expect(r.statusCode).toBe(200)
    const upsert = writes().find((c) => c.table === 'admin_role_permissions').ops.find(([m]) => m === 'upsert')
    expect(upsert[1]).toMatchObject({ role_id: ROLE_MOD, permissions: { businesses: true } })
  })
})

describe('account deletion', () => {
  const noHistory = () => {
    h.tables.wallets = { data: [], error: null }
    h.tables.transactions = { count: 0, error: null }
    h.tables.withdrawal_requests = { count: 0, error: null }
    h.tables.shop_orders = { count: 0, error: null }
  }

  it('deletes the Auth identity (the profile cascades) and audits', async () => {
    noHistory()
    const r = await call('delete_user', { userId: USER })
    expect(r.statusCode).toBe(200)
    expect(h.authAdmin.deleteUser).toHaveBeenCalledWith(USER)
    expect(writes().find((c) => c.table === 'admin_audit_log')).toBeTruthy()
  })

  it('refuses an account with financial history and says why', async () => {
    noHistory()
    h.tables.transactions = { count: 3, error: null }
    const r = await call('delete_user', { userId: USER })
    expect(r.statusCode).toBe(409)
    expect(r.body.code).toBe('has_financial_history')
    expect(r.body.error).toMatch(/3 wallet transactions/)
    expect(h.authAdmin.deleteUser).not.toHaveBeenCalled()
  })

  it('refuses when the money records cannot be checked', async () => {
    noHistory()
    h.tables.shop_orders = { count: null, error: { message: 'timeout' } }
    const r = await call('delete_user', { userId: USER })
    expect(r.statusCode).toBe(500)
    expect(h.authAdmin.deleteUser).not.toHaveBeenCalled()
  })

  it('refuses a staff account', async () => {
    noHistory()
    h.tables.admin_users = { data: { id: OTHER_ADMIN }, error: null }
    const r = await call('delete_user', { userId: USER })
    expect(r.statusCode).toBe(409)
    expect(r.body.error).toMatch(/staff account/)
    expect(h.authAdmin.deleteUser).not.toHaveBeenCalled()
  })

  it('refuses the caller\'s own account (compared by Auth user id)', async () => {
    h.admin = { ...h.admin, auth_user_id: USER }
    h.authUser = { id: USER }
    const r = await call('delete_user', { userId: USER })
    expect(r.statusCode).toBe(409)
    expect(r.body.error).toMatch(/your own account/)
    expect(h.authAdmin.deleteUser).not.toHaveBeenCalled()
  })

  it('a failed staff check is a server error, not a refusal that looks final', async () => {
    h.tables.admin_users = { data: null, error: { message: 'down' } }
    const r = await call('suspend_user', { userId: USER, days: 7 })
    expect(r.statusCode).toBe(500)
    expect(h.authAdmin.updateUserById).not.toHaveBeenCalled()
  })

  it('suspends through an Auth ban for the chosen number of days', async () => {
    const r = await call('suspend_user', { userId: USER, days: 7 })
    expect(r.statusCode).toBe(200)
    expect(h.authAdmin.updateUserById).toHaveBeenCalledWith(USER, { ban_duration: '168h' })
  })

  it.each([0, 366, 'seven'])('refuses a suspension of %s days', async (days) => {
    const r = await call('suspend_user', { userId: USER, days })
    expect(r.statusCode).toBe(400)
    expect(h.authAdmin.updateUserById).not.toHaveBeenCalled()
  })
})

describe('report outcomes', () => {
  it.each(['dismissed', 'content_removed'])('records the %s outcome on the report itself', async (outcome) => {
    h.tables.reports = { data: [{ id: REPORT, post_id: USER }], error: null }
    const r = await call('resolve_report', { id: REPORT, outcome })
    expect(r.statusCode).toBe(200)
    const update = writes().find((c) => c.table === 'reports')
    expect(update.ops).toContainEqual(['update', { status: outcome }])
    expect(update.ops).toContainEqual(['eq', 'id', REPORT])
    expect(update.ops).toContainEqual(['eq', 'status', 'pending'])
  })

  it('refuses an unknown outcome', async () => {
    const r = await call('resolve_report', { id: REPORT, outcome: 'resolved' })
    expect(r.statusCode).toBe(400)
    expect(writes()).toHaveLength(0)
  })

  it('reports a conflict when the report was already handled', async () => {
    h.tables.reports = { data: [], error: null }
    const r = await call('resolve_report', { id: REPORT, outcome: 'dismissed' })
    expect(r.statusCode).toBe(409)
  })
})

describe('live control is per show', () => {
  it('reads only the requested show and reports each statistic honestly', async () => {
    h.tables.live_items = { data: [{ id: 'i1', kind: 'text', content: 'hi' }], error: null }
    h.tables.live_comments = { data: [], error: null }
    h.tables.live_reactions = { count: 5, error: null }
    h.tables.live_shares = { count: 2, error: null }
    h.tables.live_views = { count: null, error: { message: 'timeout' } }
    h.tables.gifts = { data: null, error: { code: '42703', message: 'column gifts.live_show_id does not exist' } }
    const r = await call('get_live_control', { showId: SHOW })
    expect(r.statusCode).toBe(200)
    expect(r.body.showId).toBe(SHOW)
    expect(r.body.stats).toEqual({ likes: 5, shares: 2, views: null, gifts: 0 })
    for (const c of h.calls.filter((x) => x.table.startsWith('live_'))) {
      expect(c.ops, c.table).toContainEqual(['eq', 'show_id', SHOW])
      expect(c.ops, c.table).not.toContainEqual(['eq', 'show_id', OTHER_SHOW])
    }
  })

  it('a gift read that fails for another reason is unavailable, not 0', async () => {
    h.tables.gifts = { data: null, error: { code: '57014', message: 'timeout' } }
    const r = await call('get_live_control', { showId: SHOW })
    expect(r.body.stats.gifts).toBeNull()
  })
})

describe('requireAdminPermission (email endpoints)', () => {
  const req = { headers: { authorization: 'Bearer tok' } }

  it('allows a super admin', async () => {
    const r = await requireAdminPermission(req, h.client, 'email_templates')
    expect(r.admin.id).toBe(SELF_ID)
  })

  it('refuses a custom role without the key', async () => {
    asCustomRole({ news: true })
    expect(await requireAdminPermission(req, h.client, 'email_templates')).toMatchObject({ status: 403 })
  })

  it('allows a custom role with the key', async () => {
    asCustomRole({ email_templates: true })
    expect((await requireAdminPermission(req, h.client, 'email_templates')).admin).toBeTruthy()
  })

  it('fails closed when the permission lookup fails', async () => {
    asCustomRole({ email_templates: true })
    h.perms = { data: null, error: { message: 'down' } }
    expect(await requireAdminPermission(req, h.client, 'email_templates')).toMatchObject({ status: 500 })
  })

  it('refuses a request with no session', async () => {
    expect(await requireAdminPermission({ headers: {} }, h.client, 'email_templates')).toMatchObject({ status: 401 })
  })
})

describe('order status changes are fulfilment-only', () => {
  const ORDER = 'f0000000-0000-4000-8000-000000000001'
  const order = (status, payment_status = 'paid') => { h.tables.shop_orders = { data: { status, payment_status }, error: null } }
  const rpcStatusCalls = () => h.rpcCalls.filter(([n]) => n === 'update_shop_order_status')

  it('moves a paid order forward and audits the before and after status', async () => {
    order('accepted')
    const r = await call('admin_update_shop_order_status', { orderId: ORDER, status: 'packed' })
    expect(r.statusCode).toBe(200)
    expect(rpcStatusCalls()).toHaveLength(1)
    const auditRow = writes().find((c) => c.table === 'admin_audit_log').ops.find(([m]) => m === 'insert')[1]
    expect(auditRow).toMatchObject({ action: 'order.status', before: { status: 'accepted' }, after: { status: 'packed' } })
  })

  it.each(['paid', 'refunded', 'cancelled', 'disputed', 'pending_payment'])('refuses to set the money state %s', async (status) => {
    order('accepted')
    const r = await call('admin_update_shop_order_status', { orderId: ORDER, status })
    expect(r.statusCode).toBe(400)
    expect(rpcStatusCalls()).toHaveLength(0)
  })

  it('refuses to move an order backwards', async () => {
    order('in_transit')
    const r = await call('admin_update_shop_order_status', { orderId: ORDER, status: 'packed' })
    expect(r.statusCode).toBe(409)
    expect(rpcStatusCalls()).toHaveLength(0)
  })

  it('refuses to fulfil an order that is not paid', async () => {
    order('accepted', 'pending')
    const r = await call('admin_update_shop_order_status', { orderId: ORDER, status: 'delivered' })
    expect(r.statusCode).toBe(409)
    expect(rpcStatusCalls()).toHaveLength(0)
  })
})

describe('withdrawals: a refund is offered only when Paystack confirms the payout failed', () => {
  const WD = '90000000-0000-4000-8000-000000000001'
  const openRow = { id: WD, status: 'processing', paystack_reference: 'ref', paystack_transfer_code: 'TRF_1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }

  it('check_withdrawal reports a payout still in flight and changes nothing', async () => {
    h.tables.withdrawal_requests = { data: openRow, error: null }
    decide.next = { action: 'block', message: 'The transfer is still processing at Paystack. Wait for it to settle.' }
    const r = await call('check_withdrawal', { id: WD })
    expect(r.statusCode).toBe(200)
    expect(r.body).toEqual({ decision: 'block', message: expect.stringMatching(/still processing/) })
    expect(writes()).toHaveLength(0)
    expect(h.rpcCalls.filter(([n]) => n !== 'get_admin_permissions')).toHaveLength(0)
  })

  it('check_withdrawal offers a refund only when Paystack says it did not pay', async () => {
    h.tables.withdrawal_requests = { data: openRow, error: null }
    decide.next = { action: 'refund', providerStatus: 'failed' }
    const r = await call('check_withdrawal', { id: WD })
    expect(r.body.decision).toBe('refund')
    expect(writes()).toHaveLength(0)
  })

  it('check_withdrawal does not ask Paystack about a settled withdrawal', async () => {
    h.tables.withdrawal_requests = { data: { ...openRow, status: 'completed' }, error: null }
    const r = await call('check_withdrawal', { id: WD })
    expect(r.body.decision).toBe('block')
  })

  it('reject_withdrawal refuses while the payout may still complete, and refunds nothing', async () => {
    h.tables.withdrawal_requests = { data: openRow, error: null }
    decide.next = { action: 'block', message: 'The transfer is still processing at Paystack. Wait for it to settle.' }
    const r = await call('reject_withdrawal', { id: WD })
    expect(r.statusCode).toBe(409)
    expect(h.rpcCalls.find(([n]) => n === 'settle_withdrawal')).toBeUndefined()
    expect(writes()).toHaveLength(0)
  })

  it('a restricted role cannot even check a withdrawal', async () => {
    asCustomRole({ reports: true })
    const r = await call('check_withdrawal', { id: WD })
    expect(r.statusCode).toBe(403)
  })
})

describe('uploaded media must come from the bucket made for it', () => {
  const url = (bucket, name = 'a.jpg') => `https://test.supabase.co/storage/v1/object/public/${bucket}/${name}`

  it.each([
    ['create_story', { title: 'Hi', imageUrl: url('story-images') }, 'stories'],
    ['create_promotion', { title: 'Sale', imageUrl: url('promo-images') }, 'promotions'],
    ['schedule_show', { title: 'Show', scheduledAt: '2999-01-01T10:00:00Z', trailerUrl: url('live-media', 't.mp4') }, 'live_shows'],
  ])('%s accepts its own bucket', async (action, body, table) => {
    h.tables[table] = () => ({ data: { id: SHOW, scheduled_at: '2999-01-01T10:00:00Z' }, error: null })
    const r = await call(action, body)
    expect(r.statusCode).toBe(200)
  })

  it.each([
    ['create_story', { title: 'Hi', imageUrl: url('avatars') }],
    ['create_story', { title: 'Hi', imageUrl: url('promo-images') }],
    ['create_promotion', { title: 'Sale', imageUrl: url('story-images') }],
    ['create_promotion', { title: 'Sale', imageUrl: 'https://evil.example/storage/v1/object/public/promo-images/a.jpg' }],
    ['create_promotion', { title: 'Sale', imageUrl: url('promo-images', '../avatars/a.jpg') }],
    ['schedule_show', { title: 'Show', scheduledAt: '2999-01-01T10:00:00Z', trailerUrl: url('story-images', 't.mp4') }],
  ])('%s refuses %o', async (action, body) => {
    const r = await call(action, body)
    expect(r.statusCode).toBe(400)
    expect(writes()).toHaveLength(0)
  })

  it('post_live_item refuses media outside live-media before reading the show', async () => {
    const r = await call('post_live_item', { showId: SHOW, kind: 'image', content: url('story-images') })
    expect(r.statusCode).toBe(400)
    expect(tablesTouched()).not.toContain('live_shows')
  })
})

describe('database failures are not echoed to the browser', () => {
  it('a failed write answers with a plain message and logs the detail', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.tables.admin_teams = () => ({ data: null, error: { code: '23514', message: 'new row for relation "admin_teams" violates check constraint "admin_teams_name_check"' } })
    const r = await call('create_team', { name: 'Ops' })
    expect(r.statusCode).toBe(500)
    expect(JSON.stringify(r.body)).not.toMatch(/admin_teams|constraint/)
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('a duplicate staff email from Auth is a clear 409, not the Auth message', async () => {
    h.authAdmin.createUser = vi.fn(async () => ({ data: null, error: { message: 'A user with this email address has already been registered' } }))
    h.tables.admin_roles = () => ({ data: { id: ROLE_MOD, name: 'moderator', is_system: false }, error: null })
    const r = await call('create_staff', { newEmail: 'a@b.co', newPassword: 'long-enough-pw', newName: 'Ada', newRole: 'moderator' })
    expect(r.statusCode).toBe(409)
    expect(r.body.error).toBe('An account with that email already exists.')
  })
})
