// @vitest-environment node
// The CareHub API handler, worker and webhook against the real database functions, with a fake SMS provider and a fake Paystack that
// exist only in this file. This is the "automated fixtures" level of proof: nothing here has touched a real provider.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createSmsDatabase, helpers } from './smsHarness.js'

const h = vi.hoisted(() => ({ service: null, paystack: null }))
vi.mock('../../../../carehub/api/_lib/supabase.js', () => ({ supabase: { from: (...a) => h.service.from(...a), rpc: (...a) => h.service.rpc(...a) } }))
vi.mock('../../../../carehub/api/_lib/settlementEffects.js', () => ({ runSettlementEffects: async () => {} }))
vi.mock('../../../../carehub/api/_lib/payments.js', () => ({ getPaystackProvider: () => h.paystack, paymentLogger: { info() {}, warn() {}, error() {} } }))
const { createSmsHandler } = await import('../../../../carehub/api/_handlers/sms.js')
const { runSmsWorker } = await import('../../../../carehub/api/_lib/sms/worker.js')

let db, t, types
const quiet = { info() {}, warn() {}, error() {} }
// supabase-js, reduced to what the server uses, over PGlite: rpc with named arguments, and a few table calls.
const callRpc = async (name, args = {}, email = null) => {
  const keys = Object.keys(args)
  if (email) { await db.query(`select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000aa', false), set_config('request.jwt.claim.email', $1, false)`, [email]); await db.exec('set role authenticated') } else await db.exec('set role service_role')
  try {
    const r = await db.query(`select ${name}(${keys.map((k, i) => `${k} => $${i + 1}::${types[name][k]}`).join(', ')}) r`, keys.map((k) => (types[name][k] === 'jsonb' && args[k] != null ? JSON.stringify(args[k]) : args[k])))
    return { data: r.rows[0].r, error: null }
  } catch (e) { return { data: null, error: { code: e.code, message: e.message } } } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.email', '', false)`) }
}
const table = (name) => {
  const where = []; let set = null, insert = null
  const run = async (single) => {
    const vals = []; const p = (v) => { vals.push(v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v); return `$${vals.length}` }
    try {
      const sql = insert ? `insert into ${name} (${Object.keys(insert)}) values (${Object.values(insert).map(p)}) returning *`
        : set ? `update ${name} set ${Object.entries(set).map(([k, v]) => `${k} = ${p(v)}`)} ${where.length ? 'where ' + where.map(([k, v]) => (Array.isArray(v) ? `${k} = any(string_to_array(${p(v.join(','))}, ','))` : `${k} = ${p(v)}`)).join(' and ') : ''} returning *`
          : `select * from ${name} ${where.length ? 'where ' + where.map(([k, v]) => `${k} = ${p(v)}`).join(' and ') : ''}`
      const rows = (await db.query(sql, vals)).rows.map((r) => ({ ...r, ...(r.expected_amount != null ? { expected_amount: Number(r.expected_amount) } : {}) }))
      return { data: single ? rows[0] ?? null : rows, error: null }
    } catch (e) { return { data: null, error: { code: e.code, message: e.message } } }
  }
  const b = { select: () => b, eq: (k, v) => { where.push([k, v]); return b }, in: (k, v) => { where.push([k, v]); return b }, is: () => b, limit: () => b, insert: (v) => { insert = v; return b }, update: (v) => { set = v; return b }, maybeSingle: () => run(true), single: () => run(true), then: (ok, no) => run(false).then(ok, no) }
  return b
}
const handler = () => createSmsHandler({ service: h.service, paystack: () => h.paystack, env: { SMS_LINK_ORIGIN: 'https://hub.ng' }, log: quiet,
  userClient: (token) => ({ auth: { getUser: async () => (token.includes('@') ? { data: { user: { id: '00000000-0000-4000-8000-0000000000aa', email: token } }, error: null } : { data: null, error: { message: 'bad' } }) }, rpc: (n, a) => callRpc(n, a, token) }) })
const post = async (email, body) => {
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this }, json(b) { this.body = b; return this } }
  await handler()({ method: 'POST', headers: { host: 'hub.ng', ...(email ? { authorization: `Bearer ${email}` } : {}) }, body }, res)
  return { code: res.statusCode, body: res.body }
}
const fakeProvider = (decide = () => ({ outcome: 'accepted' })) => {
  const sent = []
  return { sent, sendozi: { send: async ({ recipients, sender, route }) => recipients.map((r) => { sent.push({ ...r, sender, route }); return { recipient_id: r.id, provider_message_id: `p_${r.id}`, ...decide(r) } }) } }
}
const work = (adapters) => runSmsWorker(h.service, { adapters, env: {}, log: quiet })

beforeAll(async () => {
  db = await createSmsDatabase(); t = helpers((s, p) => db.query(s, p), 4); await t.openPlatform()
  types = {}
  for (const r of (await db.query(`select p.proname, p.proargnames as names, array(select format_type(x, null) from unnest(p.proargtypes) with ordinality u(x, o) order by o) as kinds from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'sms\\_%' or p.proname = 'settle_payment_intent')`)).rows) types[r.proname] = Object.fromEntries(r.kinds.map((k, i) => [r.names[i], k]))
  h.service = { rpc: (n, a) => callRpc(n, a), from: table }
}, 240_000)

const campaign = async (b, over = {}) => {
  const id = t.uid()
  const { error } = await callRpc('sms_save_draft', { p_business: b.id, p_id: id, p: { title: 'January offer', purpose: 'marketing', body: 'Hello {{customer_name}}, new stock at {{business_name}}.', sender_id: b.sender.promotional, segment: { type: 'all' }, ...over } }, b.email)
  if (error) throw new Error(error.message)
  return id
}

describe('from draft to delivered', () => {
  it('quotes, confirms once, sends each person their own text, records delivery and balances the wallet', async () => {
    const b = await t.ready(await t.business(), 50_000)
    const ids = [await t.client(b, { name: 'Ada Obi' }), await t.client(b, { name: 'Tunde Bello' }), await t.client(b, { name: 'No Consent' })]
    await t.consent(b, ids.slice(0, 2))
    const id = await campaign(b)
    const q = await post(b.email, { action: 'quote', campaign_id: id })
    expect(q).toMatchObject({ code: 200, body: { recipients: 2, segments: 2, cost_kobo: 2000, available_kobo: 50_000, blocked: null, counts: { matched: 3, no_consent: 1 } } })
    expect(q.body.examples[0].body).toMatch(/^Hello Ada Obi, new stock at Hope Pharmacy\.\nStop: https:\/\/hub\.ng\/o\/[a-z0-9]{12}$/)
    const go = { action: 'confirm', campaign_id: id, version: q.body.version, cost_kobo: 2000, recipients: 2 }
    expect((await post(b.email, { ...go, cost_kobo: 1 })).body.code).toBe('quote_changed')
    expect(await post(b.email, go)).toMatchObject({ code: 200, body: { ok: true, status: 'queued' } })
    expect(await post(b.email, go)).toMatchObject({ code: 409, body: { code: 'already_confirmed' } })
    const p = fakeProvider()
    expect(await work(p)).toMatchObject({ batches: 1, accepted: 2, errors: 0 }); expect(await work(p)).toMatchObject({ batches: 0 })
    expect(p.sent.map((s) => s.body.split(',')[0]).sort()).toEqual(['Hello Ada Obi', 'Hello Tunde Bello']); expect(p.sent[0]).toMatchObject({ sender: 'HopePharm', route: 'promotional' })
    for (const e of ['a', 'a']) await callRpc('sms_record_delivery', { p_provider: 'sendozi', p_event_id: e, p_message_id: `p_${p.sent[0].id}`, p_raw: 'delivered', p_status: 'delivered', p_reason: null, p_at: null, p_source: 'webhook' })
    const d = (await callRpc('sms_campaign_detail', { p_business: b.id, p_id: id }, b.email)).data
    expect(d.campaign).toMatchObject({ status: 'completed', accepted: 2, delivered: 1, awaiting_report: 1, charged_kobo: 2000 })
    expect(await t.wallet(b)).toEqual({ available: 48_000, reserved: 0 }); expect(await t.q('select * from sms_wallet_mismatches()')).toEqual([])
    // the link in the message works, and the next campaign leaves that person out
    const token = /\/o\/(\w+)/.exec(p.sent[0].body)[1]
    expect((await post(null, { action: 'opt_out', token })).body).toMatchObject({ found: true, business: 'Hope Pharmacy', opted_out: [] })
    expect((await post(null, { action: 'opt_out', token, scope: 'marketing' })).body.opted_out).toEqual(['marketing'])
    expect((await post(b.email, { action: 'quote', campaign_id: await campaign(b) })).body.counts).toMatchObject({ eligible: 1, suppressed: 1 })
  })
  it('a timeout where repeating is not safe is held for a person, never sent again', async () => {
    await t.idempotent('transactional')
    const b = await t.ready(await t.business(), 50_000); await t.consent(b, [await t.client(b)])
    const id = await campaign(b); const q = await post(b.email, { action: 'quote', campaign_id: id }); await post(b.email, { action: 'confirm', campaign_id: id, version: 1, cost_kobo: q.body.cost_kobo, recipients: 1 })
    const p = fakeProvider(() => ({ outcome: 'unknown', provider_message_id: undefined, error: 'timeout' }))
    await work(p); await work(p); expect(p.sent.length).toBe(1)
    expect((await t.one('select status from sms_campaigns where id = $1', [id])).status).toBe('needs_reconciliation')
    await t.idempotent('promotional', 'transactional')
  })
  it('blocks what cannot be sent and says why', async () => {
    const b = await t.ready(await t.business(), 500); await t.consent(b, [await t.client(b, { name: '' })])
    const why = async (over) => (await post(b.email, { action: 'quote', campaign_id: await campaign(b, over) })).body.blocked
    expect(await why({})).toBe('needs_correction'); expect(await why({ fallback_name: 'Customer' })).toBe('insufficient_balance'); expect(await why({ body: 'Reply STOP to end' })).toBe('template'); expect(await why({ sender_id: null, body: 'Hi' })).toBe('sender_missing')
    const id = await campaign(b, { fallback_name: 'Customer' })
    expect(await post(b.email, { action: 'confirm', campaign_id: id, version: 1, cost_kobo: 1000, recipients: 1 })).toMatchObject({ code: 409, body: { code: 'insufficient_balance' } })
  })
})

describe('who may use the endpoint', () => {
  it('no session, another business, or a role without the switch gets nothing', async () => {
    const b = await t.ready(await t.business()), other = await t.business(), viewer = await t.staff(b, { canViewSms: true }); const id = await campaign(b)
    expect((await post(null, { action: 'quote', campaign_id: id })).code).toBe(401); expect((await post('expired', { action: 'quote', campaign_id: id })).code).toBe(401)
    for (const who of [other.email, viewer]) { expect((await post(who, { action: 'quote', campaign_id: id })).code).toBe(403); expect((await post(who, { action: 'recharge', business_id: b.id, amount_kobo: 100_000, callback_url: 'https://hub.ng/x' })).code).toBe(403); expect((await post(who, { action: 'verify_recharge', business_id: b.id, reference: 'x' })).code).toBe(403) }
    expect((await post(b.email, { action: 'constructor' })).code).toBe(400); expect((await post(null, { action: 'opt_out', token: "x' or 1=1" })).body).toEqual({ found: false })
  })
})

describe('recharging with Paystack', () => {
  it('starts, verifies with Paystack, credits once, and a webhook replay adds nothing', async () => {
    const b = await t.ready(await t.business(), 0)
    const paid = { status: 'success' }
    h.paystack = { name: 'paystack', initializePayment: vi.fn(async () => ({ authorizationUrl: 'https://checkout.paystack.com/x' })), verifyPayment: vi.fn(async (reference) => ({ status: paid.status, reference: typeof reference === 'string' ? reference : reference.reference, amountKobo: paid.amount, currency: 'NGN', providerTransactionId: '991', paidAt: new Date().toISOString() })) }
    const s = await post(b.email, { action: 'recharge', business_id: b.id, amount_kobo: 100_000, callback_url: 'https://hub.ng/dashboard/bulk-sms?tab=wallet' })
    expect(s).toMatchObject({ code: 200, body: { amount_kobo: 100_000, credit_kobo: 100_000 } }); expect(s.body.total_kobo).toBe(100_000 + s.body.fee_kobo)
    expect((await t.wallet(b)).available).toBe(0)
    paid.amount = s.body.total_kobo
    expect(await post(b.email, { action: 'verify_recharge', business_id: b.id, reference: s.body.reference })).toMatchObject({ code: 200, body: { credited: true, credited_kobo: 100_000 } })
    expect((await post(b.email, { action: 'verify_recharge', business_id: b.id, reference: s.body.reference })).body).toMatchObject({ credited: true, repeated: true })
    expect((await callRpc('settle_payment_intent', { p_reference: s.body.reference, p_provider: 'paystack', p_provider_txn_id: '991', p_amount_kobo: paid.amount, p_currency: 'NGN' })).data.outcome).toBe('already_settled')
    expect((await t.wallet(b)).available).toBe(100_000)
    const other = await t.ready(await t.business(), 0); expect((await post(other.email, { action: 'verify_recharge', business_id: other.id, reference: s.body.reference })).code).toBe(403); expect((await t.wallet(other)).available).toBe(0)
    expect((await post(b.email, { action: 'recharge', business_id: b.id, amount_kobo: 100_000, callback_url: 'https://evil.test/' })).body.code).toBe('invalid_callback_url')
  })
})
