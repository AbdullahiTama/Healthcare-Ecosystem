// POST /api/manual-plan-payments: admin-only confirmation of a received bank transfer.
import { describe, it, expect, beforeEach, vi } from 'vitest'

const h = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn(), admins: [], business: null, bizError: null }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: (...a) => h.rpc(...a),
    auth: { getUser: (...a) => h.getUser(...a) },
    from: (table) => {
      const q = { filters: {} }
      q.select = () => q
      q.ilike = (col, v) => { q.filters.email = v; return q }
      q.eq = (col, v) => { q.filters[col] = v; return q }
      q.limit = async () => ({ data: h.admins.filter((e) => e === q.filters.email).map(() => ({ id: 'admin-biz' })), error: null })
      q.maybeSingle = async () => ({ data: table === 'businesses' ? h.business : null, error: h.bizError })
      return q
    },
  }),
}))

import handler, { listPriceFor } from '../_handlers/manual-plan-payments.js'
import { PLAN_MONTHLY_NAIRA, PLAN_YEARLY_NAIRA } from '../../src/lib/planLimits.js'

const BIZ = 'b0000000-0000-4000-8000-000000000001'
const KEY = 'c0000000-0000-4000-8000-000000000001'
const valid = { business_id: BIZ, months: 1, amount: PLAN_MONTHLY_NAIRA.basic, bank_reference: ' TRF-001 ', paid_on: '2026-12-01', idempotency_key: KEY }
const call = async (body, { token = 'good', method = 'POST' } = {}) => {
  const res = { statusCode: 0, body: null, status(c) { this.statusCode = c; return this }, json(v) { this.body = v; return this } }
  await handler({ method, headers: token ? { authorization: `Bearer ${token}` } : {}, body }, res)
  return res
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('SUPABASE_URL', 'https://supabase.test')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key')
  h.admins = ['admin@carehub.test']
  h.business = { id: BIZ, plan: 'basic' }
  h.bizError = null
  h.getUser.mockImplementation(async (t) => (t === 'good'
    ? { data: { user: { id: 'u-admin', email: 'admin@carehub.test', email_confirmed_at: '2026-01-01' } }, error: null }
    : t === 'owner'
      ? { data: { user: { id: 'u-owner', email: 'owner@shop.test', email_confirmed_at: '2026-01-01' } }, error: null }
      : { data: {}, error: { message: 'bad' } }))
  h.rpc.mockResolvedValue({ data: { already_processed: false, manual_payment_id: 'm1', plan_payment_id: 'p1' }, error: null })
})

describe('listPriceFor', () => {
  it('uses the server price table, never the request', () => {
    expect(listPriceFor('basic', 1)).toBe(PLAN_MONTHLY_NAIRA.basic)
    expect(listPriceFor('premium', 12)).toBe(PLAN_YEARLY_NAIRA.premium)
    expect(listPriceFor('custom', 12)).toBeNull()
    expect(listPriceFor('basic', 6)).toBeNull()
  })
})

describe('POST /api/manual-plan-payments', () => {
  it('rejects other methods and unauthenticated or non-admin callers before touching payments', async () => {
    expect((await call(valid, { method: 'GET' })).statusCode).toBe(405)
    expect((await call(valid, { token: null })).statusCode).toBe(401)
    expect((await call(valid, { token: 'bad' })).statusCode).toBe(401)
    expect((await call(valid, { token: 'owner' })).statusCode).toBe(403)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('validates the body', async () => {
    for (const [k, v] of [['business_id', 'x'], ['months', 6], ['amount', 10.5], ['amount', -1], ['bank_reference', 'ab'],
      ['paid_on', '01/12/2026'], ['idempotency_key', 'nope'], ['submission_id', 'x']]) {
      const res = await call({ ...valid, [k]: v })
      expect(res.statusCode, k).toBe(400)
      expect(res.body.error).toBe(`Invalid ${k}`)
    }
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('confirms with the server-computed list price and the verified admin identity', async () => {
    const res = await call({ ...valid, expected_amount: 1, actor_email: 'someone@else.test' })
    expect(res.statusCode).toBe(200)
    const [fn, args] = h.rpc.mock.calls[0]
    expect(fn).toBe('confirm_manual_plan_payment')
    expect(args).toMatchObject({
      p_actor_user_id: 'u-admin', p_actor_email: 'admin@carehub.test', p_business_id: BIZ, p_months: 1,
      p_amount: PLAN_MONTHLY_NAIRA.basic, p_expected_amount: PLAN_MONTHLY_NAIRA.basic, p_bank_reference: 'TRF-001', p_idempotency_key: KEY,
    })
    expect(res.body.expectedAmount).toBe(PLAN_MONTHLY_NAIRA.basic)
  })

  it('an unknown business is 404', async () => {
    h.business = null
    expect((await call(valid)).statusCode).toBe(404)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('maps database refusals without leaking internals', async () => {
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'The amount differs from the list price (5000); explain why (5 characters or more).' } })
    let res = await call({ ...valid, amount: 4000 })
    expect(res.statusCode).toBe(400)
    expect(res.body).toMatchObject({ error: expect.stringMatching(/explain why/), expectedAmount: PLAN_MONTHLY_NAIRA.basic })
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "x"' } })
    res = await call(valid)
    expect(res.statusCode).toBe(409)
    expect(res.body.error).not.toMatch(/constraint/)
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000', message: 'internal detail' } })
    res = await call(valid)
    expect(res.statusCode).toBe(500)
    expect(res.body.error).not.toMatch(/internal detail/)
  })

  it('returns the first result for a retried request', async () => {
    h.rpc.mockResolvedValueOnce({ data: { already_processed: true, manual_payment_id: 'm1', plan_payment_id: 'p1' }, error: null })
    const res = await call(valid)
    expect(res.statusCode).toBe(200)
    expect(res.body.already_processed).toBe(true)
  })
})
