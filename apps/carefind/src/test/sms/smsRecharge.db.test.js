// @vitest-environment node
// An SMS recharge through the real parts: CareHub's /api/sms (start and "I came back from Paystack"), CareFind's one Paystack webhook,
// the shared payment engine, its recovery sweep and the database. Only Paystack's own servers are replaced, by answers in the shape its
// API documents. No Paystack account, test or live, was used.
import { createHmac } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sweepOpenIntents } from '@care-ecosystem/shared-payments'
import { createSmsDatabase, helpers } from './smsHarness.js'
import { smsClient } from './smsClient.js'

const h = vi.hoisted(() => { process.env.PAYSTACK_SECRET_KEY = 'sk_test_fixture'; process.env.SUPABASE_URL = 'http://127.0.0.1:1'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'; return { service: null, fail: null } })
const client = vi.hoisted(() => ({ from: (...a) => h.service.from(...a), rpc: (n, a) => (h.fail?.(n) ? Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement due to timeout' } }) : h.service.rpc(n, a)) }))
vi.mock('../../../../carehub/api/_lib/supabase.js', () => ({ supabase: client }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client }))
const { createSmsHandler } = await import('../../../../carehub/api/_handlers/sms.js')
const { getPaystackProvider } = await import('../../../../carehub/api/_lib/payments.js')
const { default: paystackWebhook } = await import('../../../api/_handlers/paystack-webhook.js')

let db, t, callRpc, paystack, asked, b, txn = 7_000_000
const reply = () => { const r = { statusCode: 200, status(c) { this.statusCode = c; return this }, json(x) { this.body = x; return this } }; return r }
const post = async (body, email = b.email) => {
  const res = reply()
  await createSmsHandler({ service: client, paystack: getPaystackProvider, env: { SMS_LINK_ORIGIN: 'https://hub.ng' }, log: { info() {}, warn() {}, error() {} },
    userClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: '00000000-0000-4000-8000-0000000000aa', email } }, error: null }) }, rpc: (n, a) => callRpc(n, a, email) }) })({ method: 'POST', headers: { host: 'hub.ng', authorization: `Bearer ${email}` }, body }, res)
  return { code: res.statusCode, body: res.body }
}
const start = async () => (await post({ action: 'recharge', business_id: b.id, amount_kobo: 100_000, callback_url: 'https://hub.ng/dashboard/bulk-sms?tab=wallet' })).body
const back = (reference) => post({ action: 'verify_recharge', business_id: b.id, reference })
const webhook = async (s, { event = 'charge.success', secret = 'sk_test_fixture', amount = s.total_kobo, id = `9${s.reference.length}` + s.reference.slice(-6) } = {}) => {
  const raw = Buffer.from(JSON.stringify({ event, data: { id, reference: s.reference, amount, currency: 'NGN', metadata: { purpose: 'plan_renewal', business_id: 'somebody-else' } } }))
  const req = Object.assign(new EventEmitter(), { method: 'POST', headers: { 'x-paystack-signature': createHmac('sha512', secret).update(raw).digest('hex') } }), res = reply()
  setImmediate(() => { req.emit('data', raw); req.emit('end') }); await paystackWebhook(req, res); return res.statusCode
}
/** What Paystack says about a reference. */
const says = (s, over = {}) => paystack.set(s.reference, { id: ++txn, status: 'success', reference: s.reference, amount: s.total_kobo, currency: 'NGN', fees: 1500, paid_at: '2027-01-05T08:00:00.000Z', channel: 'card', metadata: {}, ...over })
const balance = async () => (await t.wallet(b)).available
const credits = async () => Number((await t.one(`select count(*) n from sms_wallet_transactions where business_id = $1 and type = 'recharge'`, [b.id])).n)
const state = async (s) => (await t.one('select status from payment_intents where reference = $1', [s.reference])).status

beforeAll(async () => {
  for (const m of ['log', 'info', 'warn', 'error']) vi.spyOn(console, m).mockImplementation(() => {})
  db = await createSmsDatabase(); t = helpers((s, p) => db.query(s, p), 9); await t.openPlatform(); const c = await smsClient(db); callRpc = c.callRpc
  // the recovery list is CareFind's, tested there; here it is reduced to "this business's open recharges"
  h.service = { from: c.service.from, rpc: async (n, a) => (n === 'list_open_intents_to_check' ? { data: await t.q(`select id, reference, status, expires_at from payment_intents where business_id = $1 and status in ('created','pending','failed')`, [b.id]), error: null } : n === 'mark_intents_checked' ? { data: null, error: null } : c.service.rpc(n, a)) }
}, 240_000)
beforeEach(async () => {
  h.fail = null; paystack = new Map(); asked = []; b = await t.ready(await t.business(), 0)
  vi.stubGlobal('fetch', async (url, o) => {
    const u = new URL(url); if (u.host !== 'api.paystack.co') throw new Error(`unexpected request to ${u.host}`); asked.push(u.pathname)
    const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    if (u.pathname === '/transaction/initialize') { const { reference } = JSON.parse(o.body); return answer(200, { status: true, data: { authorization_url: `https://checkout.paystack.com/${reference}`, access_code: 'x', reference } }) }
    const d = paystack.get(decodeURIComponent(u.pathname.split('/').pop())); return d ? answer(200, { status: true, data: d }) : answer(404, { status: false, message: 'Transaction reference not found.' })
  })
})
afterAll(() => vi.unstubAllGlobals())

describe('an SMS recharge', () => {
  it('paid: credited once, by the return or the webhook, however often each arrives', async () => {
    const s = await start(); expect(s.url || s.authorization_url || JSON.stringify(s)).toContain('checkout.paystack.com'); expect(await balance()).toBe(0); says(s)
    expect((await back(s.reference)).body).toMatchObject({ credited: true, credited_kobo: 100_000 }); expect((await back(s.reference)).body).toMatchObject({ credited: true, repeated: true })
    expect([await webhook(s), await webhook(s)]).toEqual([200, 200]); expect([await balance(), await credits()]).toEqual([100_000, 1])
    const w = await start(); says(w); expect([await webhook(w), await webhook(w)]).toEqual([200, 200]); expect((await back(w.reference)).body).toMatchObject({ credited: true, repeated: true }); expect([await balance(), await credits()]).toEqual([200_000, 2])
    expect(await t.q('select * from sms_wallet_mismatches()')).toEqual([])
  })
  it('return and webhook at the same moment still credit once', async () => {
    const s = await start(); says(s); await Promise.all([back(s.reference), webhook(s), back(s.reference), webhook(s, { id: 'again' })]); expect([await balance(), await credits()]).toEqual([100_000, 1])
  })
  it('failed, abandoned or still pending: nothing is credited, and a pending one can succeed later', async () => {
    for (const status of ['failed', 'abandoned']) { const s = await start(); says(s, { status }); expect((await back(s.reference)).code).toBe(400); expect(await state(s)).toBe('failed') }
    const s = await start(); says(s, { status: 'ongoing' }); expect((await back(s.reference)).code).toBe(400); expect(await balance()).toBe(0); says(s); expect((await back(s.reference)).body.credited).toBe(true); expect(await balance()).toBe(100_000)
  })
  it('a different amount or currency: no credit, marked for a refund, whatever the event claims', async () => {
    for (const over of [{ amount: 100 }, { currency: 'USD' }]) { const s = await start(); says(s, over); expect(await back(s.reference)).toMatchObject({ code: 409 }); expect(await webhook(s)).toBe(200); expect(await state(s)).toBe('needs_refund') }
    expect([await balance(), await credits()]).toEqual([0, 0])
  })
  it('an invalid, unknown or foreign reference credits nobody', async () => {
    expect((await back('ch_sms_never_made')).code).toBe(404); expect((await back('')).code).toBe(400); expect(await webhook({ reference: 'ch_sms_never_made', total_kobo: 1 })).toBe(200)
    const s = await start(); says(s); const owner = b; b = await t.ready(await t.business(), 0); expect((await back(s.reference)).code).toBe(403); expect(await balance()).toBe(0); b = owner; expect(await balance()).toBe(0)
    const never = await start(); expect((await back(never.reference)).code).toBe(400); expect(await state(never)).toBe('failed') // Paystack has not heard of it
  })
  it('a forged webhook is refused without asking Paystack', async () => {
    const s = await start(); says(s); asked.length = 0; expect(await webhook(s, { secret: 'forged' })).toBe(401); expect(asked).toEqual([]); expect(await balance()).toBe(0)
  })
  it('the database fails while settling: the webhook asks for a retry, and the retry or the sweep credits it once', async () => {
    const s = await start(); says(s); h.fail = (n) => n === 'settle_payment_intent'; expect(await webhook(s)).toBe(500); expect((await back(s.reference)).code).toBeGreaterThanOrEqual(500); expect(await balance()).toBe(0)
    h.fail = null; expect(await webhook(s)).toBe(200); expect([await balance(), await credits()]).toEqual([100_000, 1])
    const lost = await start(); says(lost); expect(await sweepOpenIntents(client, getPaystackProvider())).toMatchObject({ settled: 1, errors: 0 }); expect(await sweepOpenIntents(client, getPaystackProvider())).toMatchObject({ settled: 0 }); expect([await balance(), await credits()]).toEqual([200_000, 2])
  }, 30_000)
})
