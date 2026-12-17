// POST /api/support-staff-invite: a platform admin adds a support team member and, for a new account, e-mails the
// support_setup link. The database side (actor re-check, role rules, audit) is in
// apps/carefind/src/test/support/customerSupport.db.test.js.
import { describe, it, expect, beforeEach, vi } from 'vitest'

const h = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn(), createUser: vi.fn(), sendAuthEmail: vi.fn(), admins: [] }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: (...a) => h.rpc(...a),
    auth: { getUser: (...a) => h.getUser(...a), admin: { createUser: (...a) => h.createUser(...a) } },
    from: () => {
      const q = { filters: {} }
      q.select = () => q
      q.ilike = (col, v) => { q.filters.email = v; return q }
      q.eq = () => q
      q.limit = async () => ({ data: h.admins.filter((e) => e === q.filters.email).map(() => ({ id: 'admin-biz' })), error: null })
      return q
    },
  }),
}))
vi.mock('@care-ecosystem/shared-email', () => ({ sendAuthEmail: (...a) => h.sendAuthEmail(...a) }))

import handler from '../_handlers/support-staff-invite.js'

const call = async (body, { token = 'good', method = 'POST' } = {}) => {
  const res = { statusCode: 0, body: null, status(c) { this.statusCode = c; return this }, json(v) { this.body = v; return this } }
  await handler({ method, headers: token ? { authorization: `Bearer ${token}` } : {}, body }, res)
  return res
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('SUPABASE_URL', 'https://supabase.test')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key')
  vi.stubEnv('CAREHUB_APP_URL', 'https://carefindhub.com/')
  h.admins = ['admin@carehub.test']
  h.getUser.mockImplementation(async (t) => (t === 'good'
    ? { data: { user: { id: 'u-admin', email: 'admin@carehub.test', email_confirmed_at: '2026-01-01' } }, error: null }
    : t === 'owner'
      ? { data: { user: { id: 'u-owner', email: 'owner@shop.test', email_confirmed_at: '2026-01-01' } }, error: null }
      : { data: {}, error: { message: 'bad' } }))
  h.createUser.mockResolvedValue({ data: { user: { id: 'u-new' } }, error: null })
  h.rpc.mockResolvedValue({ data: { user_id: 'u-new', confirmed: false, role: 'support_agent' }, error: null })
  h.sendAuthEmail.mockResolvedValue({ ok: true, sent: true })
})

describe('POST /api/support-staff-invite', () => {
  it('refuses other methods, anonymous and non-admin callers before creating anything', async () => {
    expect((await call({}, { method: 'GET' })).statusCode).toBe(405)
    expect((await call({ email: 'a@b.co', role: 'support_agent' }, { token: null })).statusCode).toBe(401)
    expect((await call({ email: 'a@b.co', role: 'support_agent' }, { token: 'owner' })).statusCode).toBe(403)
    expect(h.createUser).not.toHaveBeenCalled()
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('validates the address and the role', async () => {
    expect((await call({ email: 'nope', role: 'support_agent' })).statusCode).toBe(400)
    expect((await call({ email: 'a@b.co', role: 'platform_admin' })).statusCode).toBe(400)
    expect(h.createUser).not.toHaveBeenCalled()
  })

  it('creates an unconfirmed account, grants the role as the verified admin and sends the support-desk setup link', async () => {
    const res = await call({ email: ' New.Agent@Example.com ', role: 'support_agent', display_name: ' Ada ' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ ok: true, role: 'support_agent', confirmed: false, emailSent: true })
    expect(h.createUser).toHaveBeenCalledWith({ email: 'new.agent@example.com', email_confirm: false, user_metadata: { signup_source: 'support_invite' } })
    expect(h.rpc).toHaveBeenCalledWith('support_invite_staff', {
      p_actor_user_id: 'u-admin', p_actor_email: 'admin@carehub.test', p_email: 'new.agent@example.com', p_role: 'support_agent', p_display_name: 'Ada',
    })
    expect(h.sendAuthEmail.mock.calls[0][0]).toMatchObject({
      action: 'support_setup', email: 'new.agent@example.com', app: 'carehub',
      redirectTo: 'https://carefindhub.com/reset-password?welcome=1&portal=support-desk',
    })
  })

  it('an existing confirmed user gets the role and no e-mail', async () => {
    h.createUser.mockResolvedValue({ data: null, error: { message: 'A user with this email address has already been registered' } })
    h.rpc.mockResolvedValue({ data: { user_id: 'u-old', confirmed: true, role: 'support_supervisor' }, error: null })
    const res = await call({ email: 'owner@shop.test', role: 'support_supervisor' })
    expect(res.body).toEqual({ ok: true, role: 'support_supervisor', confirmed: true, emailSent: false })
    expect(h.sendAuthEmail).not.toHaveBeenCalled()
  })

  it('maps database refusals and never leaks internals', async () => {
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'You cannot change your own support role.' } })
    expect((await call({ email: 'admin@carehub.test', role: 'support_agent' })).body).toEqual({ error: 'You cannot change your own support role.' })
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'x' } })
    expect((await call({ email: 'a@b.co', role: 'support_agent' })).statusCode).toBe(403)
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000', message: 'relation secret_table' } })
    const res = await call({ email: 'a@b.co', role: 'support_agent' })
    expect(res.statusCode).toBe(500)
    expect(JSON.stringify(res.body)).not.toContain('secret_table')
    expect(h.sendAuthEmail).not.toHaveBeenCalled()
  })

  it('a failed e-mail keeps the grant and says so', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.sendAuthEmail.mockRejectedValue(new Error('outbox down'))
    expect((await call({ email: 'a@b.co', role: 'support_agent' })).body).toMatchObject({ ok: true, emailSent: false })
  })
})
