// @vitest-environment node
// The /api/business-wallet endpoint. The money rules are proven on the real functions (apps/carefind/src/test/wallet); here: who may
// ask, the PIN before any money, the price from the server, and plain words for a refusal.
const h = vi.hoisted(() => ({ pin: null, effects: [] }))
vi.mock('../_lib/supabase.js', () => ({ supabase: {} }))
vi.mock('../_lib/settlementEffects.js', () => ({ runSettlementEffects: async (_, r) => { h.effects.push(r) } }))
vi.mock('@care-ecosystem/shared-payments', async (original) => ({ ...(await original()), checkWithdrawalPin: async (...a) => h.pin(...a) }))
import { createBusinessWalletHandler } from '../_handlers/business-wallet.js'
import { createFakeSupabase, createRes } from '@care-ecosystem/shared-payments/testing'
import { PLAN_MONTHLY_NAIRA, PLAN_YEARLY_NAIRA } from '../../src/lib/planLimits.js'

const ID = (d) => `${String(d).repeat(8)}-1111-4111-8111-111111111111`
const REQ = ID(7), OWNER = ID(1), BRANCH = ID(2)
const open = [{ key: 'business_wallet_cutover_epoch', value: 1_790_000_000 }]
let db, auth, answer
function setup({ config = open } = {}) {
  const rpc = async (args) => answer(args)
  db = createFakeSupabase({ tables: { financial_config: config, business_wallet_settings: [{ id: true, min_topup_kobo: 10_000, max_topup_kobo: 9_000_000 }], businesses: [{ id: BRANCH, status: 'active', parent_business_id: OWNER }] }, rpc: { business_wallet_move_earnings: rpc, pay_plan_from_business_wallet: rpc } })
  db.auth.getUser = async (t) => ({ data: { user: t === 'good' ? { id: 'u1' } : null } })
}
beforeEach(() => {
  auth = { business: { id: OWNER, plan: 'growth', status: 'active' }, user: { id: 'u1', email: 'o@x.com' } }
  answer = () => ({ ok: true, repeated: false, spendable_kobo: 70_000, reference: 'ch_planbw_1', new_expiry: '2027-03-01' })
  h.pin = vi.fn(async () => ({ ok: true })); h.effects = []
  setup()
})
const call = async (body, headers = { authorization: 'Bearer good' }, method = 'POST') => { const res = createRes(); await createBusinessWalletHandler({ service: db, verify: async () => auth, log: { info() {}, warn() {}, error() {} } })({ method, body, headers }, res); return res }
const rpcs = () => db.calls.filter((c) => c.op === 'rpc')

describe('state', () => {
  it('tells a signed-in person whether the wallet is open, and the limits', async () => {
    expect((await call({ action: 'state' })).body).toMatchObject({ unified: true, min_kobo: 10_000, max_kobo: 9_000_000 })
    setup({ config: [] })
    expect((await call({ action: 'state' })).body).toMatchObject({ unified: false, min_kobo: 10_000, max_kobo: 10_000_000 })
    expect(db.calls.some((c) => c.table === 'business_wallet_settings')).toBe(false)
  })
  it('refuses a visitor', async () => { expect((await call({ action: 'state' }, {})).statusCode).toBe(401); expect((await call({ action: 'state' }, { authorization: 'Bearer bad' })).statusCode).toBe(401) })
})

describe('move_earnings', () => {
  const body = { action: 'move_earnings', business_id: OWNER, amount_kobo: 50_000, request_id: REQ, pin: '1234' }
  it('checks the PIN, then moves exactly what was asked as the verified person', async () => {
    const r = await call({ ...body, actor: 'someone' })
    expect(r.body).toEqual({ ok: true, available_kobo: 70_000 })
    expect(h.pin.mock.calls[0].slice(1, 3)).toEqual(['u1', '1234'])
    expect(rpcs()[0].args).toEqual({ p_request: REQ, p_business: OWNER, p_amount: 50_000, p_actor_id: 'u1', p_actor_email: 'o@x.com' })
  })
  it('works for a branch of the owner and for no other business', async () => {
    expect((await call({ ...body, business_id: BRANCH })).statusCode).toBe(200)
    expect((await call({ ...body, business_id: ID(9) })).statusCode).toBe(403)
    expect(rpcs()).toHaveLength(1)
  })
  it('moves nothing on a wrong PIN, a bad amount, or before the wallet is open', async () => {
    h.pin = async () => ({ ok: false, status: 403, code: 'pin_wrong', error: 'Wrong PIN' })
    expect(await call(body)).toMatchObject({ statusCode: 403, body: { error: 'Wrong PIN' } })
    for (const amount_kobo of [0, -50_000, 1.5, '50000', 9_999, null]) expect((await call({ ...body, amount_kobo })).statusCode).toBe(400)
    expect((await call({ ...body, request_id: 'x' })).statusCode).toBe(400)
    setup({ config: [] }); h.pin = vi.fn()
    expect((await call(body)).body.code).toBe('not_open'); expect(h.pin).not.toHaveBeenCalled()
    expect(rpcs()).toHaveLength(0)
  })
  it('says why in plain words, and hides an unexpected error', async () => {
    answer = () => ({ ok: false, reason: 'insufficient', movable_kobo: 20_000 })
    expect(await call(body)).toMatchObject({ statusCode: 409, body: { code: 'insufficient', error: 'You can move up to ₦200 right now.' } })
    answer = () => { throw new Error('relation secret_table does not exist') }
    const r = await call(body); expect(r.statusCode).toBe(500); expect(JSON.stringify(r.body)).not.toContain('secret_table')
  })
})

describe('pay_plan', () => {
  it.each([[1, PLAN_MONTHLY_NAIRA.growth], [12, PLAN_YEARLY_NAIRA.growth]])('charges the server price for %i months and sends the usual e-mail once', async (months, price) => {
    const r = await call({ action: 'pay_plan', months, request_id: REQ, naira: 1, plan: 'starter', business_id: ID(9) })
    expect(r.body).toEqual({ ok: true, newExpiry: '2027-03-01', available_kobo: 70_000 })
    expect(rpcs()[0].args).toMatchObject({ p_business: OWNER, p_months: months, p_naira: price })
    answer = () => ({ ok: true, repeated: true, spendable_kobo: 70_000, new_expiry: '2027-03-01' })
    await call({ action: 'pay_plan', months, request_id: REQ })
    expect(h.effects).toEqual([{ outcome: 'settled', purpose: 'plan_renewal', intent: { business_id: OWNER, reference: 'ch_planbw_1' } }])
  })
  it('refuses other periods, a custom plan, and says how much is there when it is too little', async () => {
    expect((await call({ action: 'pay_plan', months: 6, request_id: REQ })).statusCode).toBe(400)
    answer = () => ({ ok: false, reason: 'insufficient', spendable_kobo: 30_000 })
    expect((await call({ action: 'pay_plan', months: 1, request_id: REQ })).body).toMatchObject({ code: 'insufficient', error: expect.stringContaining('₦300') })
    auth.business.plan = 'custom'
    expect((await call({ action: 'pay_plan', months: 1, request_id: REQ })).statusCode).toBe(400)
  })
})

it('refuses an unknown action, another method and a person without a business', async () => {
  expect((await call({ action: 'constructor' })).statusCode).toBe(400)
  expect((await call({ action: 'state' }, {}, 'GET')).statusCode).toBe(405)
  auth = { error: 'no_business' }
  expect((await call({ action: 'pay_plan', months: 1, request_id: REQ })).statusCode).toBe(401)
})
