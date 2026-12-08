// Shared fake for /api/admin-auth tests that run through the real requireAdmin() and the real authorisation layer.
// Only Supabase is replaced. Each table read is scripted per test (harness.tables[name] = result | (ops, terminal) =>
// result) and every query is recorded, so a test can prove a refused request read or wrote nothing it should not.
//
// Usage in a test file:
//   vi.mock('@supabase/supabase-js', async () => {
//     const { harness } = await import('./__tests__/adminAuthHarness.js')
//     return { createClient: () => harness.client }
//   })
//   import { harness, callAdmin, writesTo } from './__tests__/adminAuthHarness.js'
//   import handler from './admin-auth.js'
//   beforeEach(() => harness.reset())
import { vi } from 'vitest'

export const ADMIN_ID = 'a0000000-0000-4000-8000-000000000001'

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
export const hasOp = (ops, method, ...args) => ops.some(([m, ...a]) => m === method && args.every((v, i) => same(a[i], v)))

export const harness = {
  reset() {
    this.calls = []
    this.rpcCalls = []
    this.authUser = { id: 'auth-caller' }
    this.admin = { id: ADMIN_ID, email: 'boss@example.com', full_name: 'Boss', role: 'super_admin', role_id: null, is_active: true, auth_user_id: 'auth-caller' }
    this.perms = { data: {}, error: null }
    this.permsThrows = false
    this.tables = {}
    this.rpc = {}
  },
  // A restricted admin whose stored role map is `perms`.
  asRole(perms, role = 'custom_role') {
    this.admin = { ...this.admin, role, role_id: 'c0000000-0000-4000-8000-000000000009' }
    this.perms = { data: perms, error: null }
  },
}

function builder(table) {
  const call = { table, ops: [] }
  harness.calls.push(call)
  const resolve = (terminal) => {
    if (table === 'admin_users' && hasOp(call.ops, 'eq', 'auth_user_id', harness.authUser.id) && hasOp(call.ops, 'eq', 'is_active', true)) {
      return { data: harness.admin, error: null }
    }
    const scripted = harness.tables[table]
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

harness.client = {
  from: (table) => builder(table),
  rpc: async (name, args) => {
    harness.rpcCalls.push([name, args])
    if (name === 'get_admin_permissions') {
      if (harness.permsThrows) throw new Error('connection reset')
      return harness.perms
    }
    const scripted = harness.rpc[name]
    return (typeof scripted === 'function' ? scripted(args) : scripted) || { data: null, error: null }
  },
  auth: {
    getUser: async () => ({ data: { user: harness.authUser }, error: null }),
    admin: { signOut: vi.fn(async () => ({ error: null })) },
  },
}
harness.reset()

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://test.supabase.co'
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role'

const response = () => {
  const r = { statusCode: 0, body: null }
  r.status = (c) => { r.statusCode = c; return r }
  r.json = (b) => { r.body = b; return r }
  r.setHeader = () => {}
  return r
}

export async function callAdmin(handler, action, body = {}) {
  const r = response()
  await handler({ method: 'POST', url: '/api/admin-auth', headers: { authorization: 'Bearer tok' }, body: { action, ...body } }, r)
  return r
}

// Queries against `table` that wrote (insert / update / upsert / delete), with their recorded operations.
export const writesTo = (table) => harness.calls.filter((c) => c.table === table && c.ops.some(([m]) => ['insert', 'update', 'upsert', 'delete'].includes(m)))
export const tablesTouched = () => [...new Set(harness.calls.map((c) => c.table))]
export const opArgs = (call, method) => call.ops.filter(([m]) => m === method).map(([, ...a]) => a)
