// @vitest-environment node
// Bulk SMS parts 2 to 4: the prepaid wallet, Paystack recharge settlement, the queue, delivery reports, reports and admin.
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import { UNIFIED, createSmsDatabase, helpers, draftAndConfirm } from './smsHarness.js'

let db, h
const ADMIN = 'admin@platform.test'
const as = async (email, sql, p) => {
  await db.query(`select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000aa', false), set_config('request.jwt.claim.email', $1, false)`, [email])
  await db.exec('set role authenticated')
  try { return Object.values((await db.query(`select ${sql}`, p)).rows[0])[0] } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.email', '', false)`) }
}
const claim = async (limit = 10, live = false) => (await h.one('select sms_claim_batches($1,$2,$3) r', ['w', limit, live])).r
const begin = async (b) => (await h.one('select sms_begin_batch($1,$2) r', [b.batch_id, b.token])).r
const finish = async (b, results) => (await h.one('select sms_finish_batch($1,$2,$3) r', [b.batch_id, b.token, JSON.stringify(results)])).r
const accept = (b, extra = {}) => b.recipients.map((r) => ({ recipient_id: r.id, outcome: 'accepted', provider_message_id: `m_${r.id}`, ...extra }))
const camp = (id) => h.one('select * from sms_campaigns where id = $1', [id])
const tally = async (id) => Object.fromEntries((await h.q('select status, count(*)::int n from sms_recipients where campaign_id = $1 group by 1', [id])).map((r) => [r.status, r.n]))
const setup = async (people = 3, purpose = 'marketing', kobo = 100_000) => {
  const b = await h.ready(await h.business(), kobo); const ids = []
  for (let i = 0; i < people; i++) ids.push(await h.client(b))
  await h.consent(b, ids, purpose === 'marketing' ? 'marketing' : 'service')
  return { b, ids }
}
const report = async (id, status, event, raw = status) => (await h.one(`select sms_record_delivery('sendozi',$1,$2,$3,$4,null,now(),'webhook') r`, [event, `m_${id}`, raw, status])).r

beforeAll(async () => {
  db = await createSmsDatabase(); h = helpers((s, p) => db.query(s, p), 2)
  await h.openPlatform()
  await h.q(`insert into businesses (name, email, is_platform_admin) values ('Platform', $1, true)`, [ADMIN])
}, 240_000)
afterEach(async () => {
  expect(await h.q('select * from sms_wallet_mismatches()')).toEqual([]) // the books balance after every test
  await h.q(`update sms_batches set status = 'cancelled' where status in ('queued','leased','submitting')`)
})

describe('wallet', () => {
  it('is one per business, never negative, append-only, and a repeated reference moves nothing', async () => {
    const a = await h.ready(await h.business(), 5000), b = await h.ready(await h.business(), 0)
    expect([await h.wallet(a), await h.wallet(b)]).toEqual([{ available: 5000, reserved: 0 }, { available: 0, reserved: 0 }])
    const post = (amount, ref) => h.one(`select _sms_wallet_post($1,'reserve',$2,$3,$4) r`, [a.id, -amount, amount, ref])
    await post(4000, 'ref_a'); await post(4000, 'ref_a')
    expect(await h.wallet(a)).toEqual({ available: 1000, reserved: 4000 })
    await expect(post(1001, 'ref_b')).rejects.toThrow(/insufficient_sms_balance/)
    await expect(h.one(`select _sms_wallet_post($1,'reserve',-1,1,'ref_a')`, [b.id])).rejects.toThrow(/already used/)
    const ledger = UNIFIED ? ['business_wallet_transactions', 'spendable_delta'] : ['sms_wallet_transactions', 'available_delta_kobo']
    await expect(db.query(`update ${ledger[0]} set ${ledger[1]} = 1`)).rejects.toThrow(/append-only/)
    await expect(db.query(`delete from ${ledger[0]}`)).rejects.toThrow(/append-only/)
    await h.one(`select _sms_wallet_post($1,'release',4000,-4000,'ref_c')`, [a.id])
  })
})

// Closed once the business wallet is the one balance: money is then added there (wallet/unifiedWallet.db.test.js).
describe.skipIf(UNIFIED)('Paystack recharge settlement', () => {
  const start = async (b, { pkg = null, amount = 200_000 } = {}) => {
    const ref = `ch_sms_${h.uid().slice(-10)}`
    const r = (await h.one(`select sms_start_recharge($1,$2,$3,$4,0.1,'Owner') r`, [b.id, ref, pkg, pkg ? null : amount])).r
    const total = Number(r.amount_kobo) + Number(r.fee_kobo)
    await h.q(`insert into payment_intents (reference, application, purpose, business_id, entity_type, entity_id, expected_amount, provider) values ($1,'carehub','sms_wallet_recharge',$2,'sms_recharge',$3,$4,'paystack')`, [ref, b.id, r.id, total])
    return { ref, total, r }
  }
  const settle = async (x, over = {}) => (await h.one('select settle_payment_intent($1,$2,$3,$4,$5) r', [x.ref, 'paystack', over.txn || `T${x.ref}`, over.amount ?? x.total, over.currency || 'NGN'])).r

  it('credits exactly once however often the callback and webhook arrive, and touches no other money', async () => {
    const b = await h.ready(await h.business({ expires: '2099-01-01' }), 0)
    await h.q('insert into business_wallets (business_id, available_balance) values ($1, 777)', [b.id])
    const x = await start(b)
    expect(x).toMatchObject({ total: 220_000, r: { credit_kobo: 200_000, fee_kobo: 20_000 } })
    expect((await as(b.email, 'sms_wallet_view($1)', [b.id])).recharges[0]).toMatchObject({ credited_at: null })
    expect(await settle(x)).toMatchObject({ outcome: 'settled', purpose: 'sms_wallet_recharge', credited_kobo: 200_000 })
    expect(await settle(x)).toMatchObject({ outcome: 'already_settled' })
    expect(await h.wallet(b)).toEqual({ available: 200_000, reserved: 0 })
    expect(Number((await h.one('select available_balance a from business_wallets where business_id = $1', [b.id])).a)).toBe(777)
    expect((await h.one(`select to_char(plan_expires_at,'YYYY') y from businesses where id = $1`, [b.id])).y).toBe('2099')
    expect(Number((await h.one('select count(*) n from plan_payments where business_id = $1', [b.id])).n)).toBe(0)
    expect((await as(b.email, 'sms_wallet_view($1)', [b.id])).totals).toMatchObject({ recharged: 200_000 })
  })
  it('a wrong amount or currency credits nothing and is marked for refund', async () => {
    const b = await h.ready(await h.business(), 0)
    expect(await settle(await start(b), { amount: 100 })).toMatchObject({ outcome: 'needs_refund', reason: 'amount_mismatch' })
    expect(await settle(await start(b), { currency: 'USD' })).toMatchObject({ outcome: 'needs_refund', reason: 'currency_mismatch' })
    expect(await h.wallet(b)).toEqual({ available: 0, reserved: 0 })
  })
  it('an intent pointed at another business is refused', async () => {
    const a = await h.ready(await h.business(), 0), b = await h.ready(await h.business(), 0); const x = await start(a)
    await h.q('update payment_intents set business_id = $1 where reference = $2', [b.id, x.ref]).catch(() => {}) // immutable in production; either way:
    const out = await settle(x)
    expect((await h.wallet(b)).available).toBe(0)
    expect(['settled', 'needs_refund']).toContain(out.outcome)
  })
  it('packages, limits and the switch are decided by the database', async () => {
    const b = await h.ready(await h.business(), 0)
    const pkg = await as(ADMIN, `sms_admin_save_package(null,'{"name":"Small","price_kobo":100000,"credit_kobo":110000,"active":true}','Test package only')`)
    expect((await start(b, { pkg })).r).toMatchObject({ amount_kobo: 100_000, credit_kobo: 110_000 })
    await expect(start(b, { amount: 50 })).rejects.toThrow(/invalid_amount/)
    await expect(start(b, { pkg: h.uid() })).rejects.toThrow(/package_unavailable/)
    await h.q('update sms_platform_settings set recharge_enabled = false')
    await expect(start(b)).rejects.toThrow(/recharge_disabled/)
    await h.q('update sms_platform_settings set recharge_enabled = true')
  })
})

describe('confirming', () => {
  it('reserves the exact cost once; a second tap changes nothing', async () => {
    const { b, ids } = await setup(3)
    const c = await draftAndConfirm(h, b, { ids, segments: 2 })
    expect(c.result).toMatchObject({ ok: true, recipients: 3, segments: 6, cost_kobo: 6000, status: 'queued' })
    expect(await c.confirm()).toMatchObject({ ok: true, repeated: true })
    expect(await h.wallet(b)).toEqual({ available: 94_000, reserved: 6000 })
    expect((await h.q('select 1 from sms_batches where campaign_id = $1', [c.id])).length).toBe(2)
  })
  it('refuses, and reserves nothing, when anything is not as the person saw it', async () => {
    const { b, ids } = await setup(2, 'marketing', 1500)
    expect((await draftAndConfirm(h, b, { ids })).result).toMatchObject({ ok: false, reason: 'insufficient_balance' })
    expect((await draftAndConfirm(h, b, { ids, expected: 1 })).result).toMatchObject({ ok: false, reason: 'quote_changed' })
    const c = await draftAndConfirm(h, b, { ids, expected: 1 })
    await h.consent(b, [ids[0]], 'marketing', 'withdrawn')
    expect(await c.confirm()).toMatchObject({ ok: false, reason: 'audience_changed' })
    await h.q(`update sms_sender_ids set status = 'suspended' where id = $1`, [b.sender.promotional])
    expect((await draftAndConfirm(h, b, { ids })).result.reason).toBe('sender_not_approved')
    expect(await h.wallet(b)).toEqual({ available: 1500, reserved: 0 })
  })
  it('refuses a transactional sender for a promotion, a suspended business, and a closed platform', async () => {
    const { b, ids } = await setup(1)
    const real = b.sender.promotional
    b.sender.promotional = b.sender.transactional
    expect((await draftAndConfirm(h, b, { ids })).result.reason).toBe('sender_not_approved')
    b.sender.promotional = real
    await h.q(`update businesses set status = 'suspended' where id = $1`, [b.id])
    expect((await draftAndConfirm(h, b, { ids })).result.reason).toBe('business_suspended')
    await h.q(`update businesses set status = 'active', plan_expires_at = '2020-01-01' where id = $1`, [b.id])
    expect((await draftAndConfirm(h, b, { ids })).result.reason).toBe('plan_ended')
    await h.q(`update businesses set plan_expires_at = null where id = $1`, [b.id])
    await h.q('update sms_platform_settings set sending_enabled = false')
    expect((await draftAndConfirm(h, b, { ids })).result.reason).toBe('sending_disabled')
    await h.q('update sms_platform_settings set sending_enabled = true')
  })
  it('an unresolved placeholder can never be stored for sending', async () => {
    const { b, ids } = await setup(1)
    await expect(draftAndConfirm(h, b, { ids, body: 'Hi {{customer_name}}' })).rejects.toThrow(/check constraint/)
    expect((await h.wallet(b)).reserved).toBe(0)
  })
})

describe('the queue', () => {
  it('claims each batch once, charges what was accepted, releases the rest', async () => {
    const { b, ids } = await setup(3)
    const c = await draftAndConfirm(h, b, { ids })
    const batches = await claim()
    expect(batches.length).toBe(2)
    expect(await claim()).toEqual([])
    expect(JSON.stringify(batches)).toContain('SMS_SENDOZI_API_KEY') // a name, not a key
    expect(await begin(batches[0])).toBe(true); expect(await begin(batches[0])).toBe(false)
    await finish(batches[0], accept(batches[0]))
    expect(await finish(batches[0], accept(batches[0]))).toMatchObject({ ok: false, reason: 'stale' })
    await begin(batches[1])
    await finish(batches[1], batches[1].recipients.map((r) => ({ recipient_id: r.id, outcome: 'rejected', error: 'dnd' })))
    expect(await tally(c.id)).toEqual({ accepted: 2, skipped: 1 })
    expect(await camp(c.id)).toMatchObject({ status: 'completed', charged_kobo: 2000, reserved_kobo: 0 })
    expect(await h.wallet(b)).toEqual({ available: 98_000, reserved: 0 })
  })
  it('accepted is not delivered; reports are applied once, in any order, and delivered is final', async () => {
    const { b, ids } = await setup(2)
    const c = await draftAndConfirm(h, b, { ids }); const [x] = await claim(); await begin(x)
    const [r1, r2] = x.recipients
    expect(await report(r1.id, 'delivered', 'e1')).toMatchObject({ matched: false }) // before our own request was recorded
    await finish(x, accept(x))
    expect(await tally(c.id)).toEqual({ accepted: 1, delivered: 1 })
    expect(await report(r1.id, 'delivered', 'e1')).toMatchObject({ duplicate: true })
    await report(r1.id, 'failed', 'e2'); await report(r2.id, 'failed', 'e3')
    expect(await tally(c.id)).toEqual({ delivered: 1, failed: 1 })
    expect(await h.wallet(b)).toEqual({ available: 98_000, reserved: 0 }) // undelivered is not refunded by default
    const d = await as(b.email, 'sms_dashboard($1)', [b.id])
    expect(d).toMatchObject({ accepted: 2, delivered: 1, undelivered: 1, awaiting_report: 0, segments: 2, spent_kobo: 2000 })
  })
  it('a report that crossed with our own record is matched on the next run', async () => {
    const { b, ids } = await setup(1); const c = await draftAndConfirm(h, b, { ids }); const [x] = await claim(); await begin(x); await finish(x, accept(x))
    await h.q(`insert into sms_delivery_events (provider_key, event_id, provider_message_id, raw_status, status, source) values ('sendozi','cross1',$1,'delivered','delivered','webhook')`, [`m_${x.recipients[0].id}`])
    expect((await h.one('select sms_match_reports() n')).n).toBe(1); expect((await h.one('select sms_match_reports() n')).n).toBe(0)
    expect(await tally(c.id)).toEqual({ delivered: 1 })
  })
  it('refunds an undelivered message once, only where the provider does not charge for it', async () => {
    await h.q(`update sms_providers set charges_undelivered = false`)
    const { b, ids } = await setup(1)
    await draftAndConfirm(h, b, { ids }); const [x] = await claim(); await begin(x); await finish(x, accept(x))
    await report(x.recipients[0].id, 'failed', 'r1'); await report(x.recipients[0].id, 'failed', 'r2')
    expect(await h.wallet(b)).toEqual({ available: 100_000, reserved: 0 })
    expect(Number((await h.one(`select count(*) n from _bw_sms_ledger where business_id = $1 and type = 'refund'`, [b.id])).n)).toBe(1)
    await h.q(`update sms_providers set charges_undelivered = true`)
  })
  it('refunds a failure the provider says it did not charge for, and no other', async () => {
    const { b, ids } = await setup(2)
    const c = await draftAndConfirm(h, b, { ids }); const [x] = await claim(); await begin(x); await finish(x, accept(x))
    const failed = (i, reason) => h.q(`select sms_record_delivery('sendozi',$1,$2,'failed','failed',$3,null,'webhook')`, [`why_${reason}`, `m_${x.recipients[i].id}`, reason])
    await failed(0, 'dnd'); expect((await h.wallet(b)).available).toBe(98_000) // met the block on the network: charged
    await failed(1, 'dnd_skipped'); await failed(1, 'worker_timeout'); expect((await h.wallet(b)).available).toBe(99_000)
    expect(await camp(c.id)).toMatchObject({ refunded_kobo: 1000 }); expect(await h.q('select * from sms_wallet_mismatches()')).toEqual([])
  })
  it('knows the provider as its documents describe it, and stays switched off', async () => {
    const col = (t, c) => h.one(`select column_default d from information_schema.columns where table_name = $1 and column_name = $2`, [t, c])
    expect((await h.one(`select idempotent_routes r from sms_providers where key = 'sendozi'`)).r).toEqual(['promotional', 'transactional'])
    expect((await col('sms_platform_settings', 'promo_start')).d).toMatch(/08:30/); expect((await col('sms_platform_settings', 'promo_end')).d).toMatch(/19:30/)
    expect((await col('sms_platform_settings', 'sending_enabled')).d).toBe('false')
  })
  it('a timeout is never blindly resent: without idempotency it waits for a person with its money held', async () => {
    await h.idempotent('transactional')
    const { b, ids } = await setup(2)
    const c = await draftAndConfirm(h, b, { ids }); const [x] = await claim(); await begin(x)
    await finish(x, [{ recipient_id: x.recipients[0].id, outcome: 'accepted', provider_message_id: 'm1' }, { recipient_id: x.recipients[1].id, outcome: 'unknown', error: 'timeout' }])
    expect(await camp(c.id)).toMatchObject({ status: 'needs_reconciliation', reserved_kobo: 1000, charged_kobo: 1000 })
    await h.q(`update sms_batches set next_attempt_at = now() - interval '1 hour' where campaign_id = $1`, [c.id])
    expect(await claim()).toEqual([])
    await expect(as(b.email, `sms_admin_resolve_unknown($1,true,'I say it was sent')`, [c.id])).rejects.toThrow(/Platform admin/)
    await expect(as(ADMIN, `sms_admin_resolve_unknown($1,false,'short')`, [c.id])).rejects.toThrow(/reason/)
    await as(ADMIN, `sms_admin_resolve_unknown($1,false,'Not in the provider log')`, [c.id])
    expect(await h.wallet(b)).toEqual({ available: 99_000, reserved: 0 })
    expect((await camp(c.id)).status).toBe('completed')
    await h.idempotent('promotional', 'transactional')
  })
  it.each(['service', 'marketing'])('where the provider documents idempotency the same %s message is repeated, and only for a while', async (purpose) => {
    const { b, ids } = await setup(1, purpose)
    const c = await draftAndConfirm(h, b, { ids, purpose }); let [x] = await claim(); await begin(x)
    await finish(x, []) // no answer recorded at all
    expect(await tally(c.id)).toEqual({ queued: 1 })
    const first = x.recipients[0].id
    await h.q(`update sms_batches set next_attempt_at = now() where campaign_id = $1`, [c.id]);
    [x] = await claim(); expect(x.recipients[0].id).toBe(first); await begin(x); await finish(x, [{ recipient_id: first, outcome: 'unknown' }])
    await h.q(`update sms_batches set next_attempt_at = now() where campaign_id = $1`, [c.id]); await h.q(`update sms_recipients set maybe_sent_at = now() - interval '24 hours' where id = $1`, [first])
    expect(await claim()).toEqual([])
    expect(await tally(c.id)).toEqual({ unknown: 1 })
    await as(ADMIN, `sms_admin_resolve_unknown($1,true,'Found in the provider log')`, [c.id])
    expect(await camp(c.id)).toMatchObject({ status: 'completed', charged_kobo: 1000 })
    expect(await tally(c.id)).toEqual({ accepted: 1 })
  })
  it('retries with backoff, then gives up and releases the money', async () => {
    const { b, ids } = await setup(1)
    const c = await draftAndConfirm(h, b, { ids })
    for (let i = 0; i < 5; i++) {
      const [x] = await claim(); await begin(x); await finish(x, [{ recipient_id: x.recipients[0].id, outcome: 'retry', error: 'rate_limited' }])
      if (i < 4) { expect(await claim()).toEqual([]); await h.q(`update sms_batches set next_attempt_at = now() where campaign_id = $1`, [c.id]) }
    }
    expect(await camp(c.id)).toMatchObject({ status: 'failed', charged_kobo: 0 })
    expect(await h.wallet(b)).toEqual({ available: 100_000, reserved: 0 })
  })
  it('recovers from a worker that stopped before or during sending', async () => {
    await h.idempotent('transactional')
    const { b, ids } = await setup(4)
    const c = await draftAndConfirm(h, b, { ids }); const [x, y] = await claim(); await begin(y)
    await h.q(`update sms_batches set lease_until = now() - interval '1 second' where campaign_id = $1`, [c.id])
    const again = await claim()
    expect(again.map((z) => z.batch_id)).toEqual([x.batch_id]) // the one that had started is not repeated
    expect(await begin(x)).toBe(false) // the old lease is dead
    await begin(again[0]); await finish(again[0], accept(again[0]))
    expect(await tally(c.id)).toEqual({ accepted: 2, unknown: 2 })
    expect(await finish(y, accept(y))).toMatchObject({ ok: true, accepted: 2 }) // its late answer is still welcome
    expect(await camp(c.id)).toMatchObject({ status: 'completed', charged_kobo: 4000, reserved_kobo: 0 })
    await h.idempotent('promotional', 'transactional')
  })
  it('serves campaigns in turn, respects the rate limit, and leaves a live provider alone without the server switch', async () => {
    const big = await setup(8), small = await setup(1)
    const c1 = await draftAndConfirm(h, big.b, { ids: big.ids }), c2 = await draftAndConfirm(h, small.b, { ids: small.ids })
    await h.q(`update sms_providers set requests_per_minute = 3, rate_used = 0, rate_window_start = null`)
    const got = await claim()
    expect(got.length).toBe(2)
    expect(new Set((await h.q('select campaign_id from sms_batches where id = any($1)', [got.map((g) => g.batch_id)])).map((r) => r.campaign_id))).toEqual(new Set([c1.id, c2.id]))
    await h.q(`update sms_providers set requests_per_minute = 6000, status = 'live', approval_reference = 'TEST-ONLY', approved_at = now()`)
    expect(await claim(10, false)).toEqual([])
    await h.q(`update sms_providers set status = 'sandbox'`)
  })
})

describe('checks repeated just before sending', () => {
  it('skips someone who opted out, and pauses when the sender or business is no longer allowed', async () => {
    const { b, ids } = await setup(2)
    const c = await draftAndConfirm(h, b, { ids, schedule: new Date(Date.now() + 3600e3) })
    expect(c.result.status).toBe('scheduled'); expect(await claim()).toEqual([])
    await h.consent(b, [ids[0]], 'marketing', 'withdrawn')
    const due = () => h.q(`update sms_campaigns set scheduled_at = now() - interval '1 minute' where id = $1`, [c.id]).then(() => h.q(`update sms_batches set next_attempt_at = now() - interval '1 minute' where campaign_id = $1`, [c.id]))
    await due()
    await h.q(`update sms_sender_ids set expires_at = now() - interval '1 day' where id = $1`, [b.sender.promotional])
    expect(await claim()).toEqual([]); expect(await camp(c.id)).toMatchObject({ status: 'paused', status_reason: 'sender_not_approved' })
    expect(await as(b.email, `sms_campaign_action($1,$2,'resume')`, [b.id, c.id])).toEqual({ ok: false, reason: 'sender_not_approved' })
    await h.q(`update sms_sender_ids set expires_at = null where id = $1`, [b.sender.promotional])
    await as(b.email, `sms_campaign_action($1,$2,'resume')`, [b.id, c.id])
    const [x] = await claim(); expect(x.recipients.length).toBe(1); await begin(x); await finish(x, accept(x))
    expect(await tally(c.id)).toEqual({ skipped: 1, accepted: 1 }); expect(await h.wallet(b)).toEqual({ available: 99_000, reserved: 0 })
  })
  it('skips an appointment that moved', async () => {
    const { b, ids } = await setup(1, 'appointment')
    await h.q(`insert into appointments (business_id, client_id, client_name, date, time, status) values ($1,$2,'A',to_char(now()+interval '2 days','YYYY-MM-DD'),'10:00','confirmed')`, [b.id, ids[0]])
    const c = await draftAndConfirm(h, b, { segment: { type: 'upcoming_appointments', days: 7 }, purpose: 'appointment' })
    expect(c.result.ok).toBe(true)
    await h.q(`update appointments set time = '12:00' where business_id = $1`, [b.id])
    expect(await claim()).toEqual([])
    expect(await h.one('select status, reason from sms_recipients where campaign_id = $1', [c.id])).toEqual({ status: 'skipped', reason: 'appointment_changed' })
    expect(await h.wallet(b)).toEqual({ available: 100_000, reserved: 0 })
  })
  it('holds promotions outside the allowed hours but not service messages', async () => {
    const p = await setup(1), s = await setup(1, 'service')
    await draftAndConfirm(h, p.b, { ids: p.ids }); await draftAndConfirm(h, s.b, { ids: s.ids, purpose: 'service' })
    const lagos = new Date(Date.now() + 3600e3).getUTCHours()
    await h.q(`update sms_platform_settings set promo_start = $1, promo_end = $2`, lagos < 12 ? ['22:00', '23:00'] : ['01:00', '02:00'])
    expect((await claim()).map((x) => x.route)).toEqual(['transactional'])
    await h.q(`update sms_platform_settings set promo_start = '00:00', promo_end = '23:59:59.999'`)
  })
  it('does not send a campaign that could not start for a day', async () => {
    const { b, ids } = await setup(1); const c = await draftAndConfirm(h, b, { ids })
    await h.q(`update sms_campaigns set confirmed_at = now() - interval '25 hours' where id = $1`, [c.id])
    expect(await claim()).toEqual([])
    expect(await camp(c.id)).toMatchObject({ status: 'failed', status_reason: 'too_late' }); expect((await h.wallet(b)).available).toBe(100_000)
  })
})

describe('changing a confirmed campaign', () => {
  it('edit returns a scheduled campaign to a draft and it can be confirmed again', async () => {
    const { b, ids } = await setup(2); const c = await draftAndConfirm(h, b, { ids, schedule: new Date(Date.now() + 3600e3) })
    expect(await as(b.email, `sms_campaign_action($1,$2,'edit')`, [b.id, c.id])).toMatchObject({ status: 'draft' })
    expect(await h.wallet(b)).toEqual({ available: 100_000, reserved: 0 })
    expect((await h.one(`select sms_confirm_campaign($1,2,null,'T',$2,2000) r`, [c.id, JSON.stringify(c.rows)])).r.ok).toBe(true)
    await as(b.email, `sms_campaign_action($1,$2,'cancel')`, [b.id, c.id])
    expect(await camp(c.id)).toMatchObject({ status: 'cancelled', reserved_kobo: 0 }); expect(await h.wallet(b)).toEqual({ available: 100_000, reserved: 0 })
  })
  it('cancel stops what has not gone and keeps what has', async () => {
    const { b, ids } = await setup(4); const c = await draftAndConfirm(h, b, { ids }); const [x, y] = await claim()
    await begin(x)
    await as(b.email, `sms_campaign_action($1,$2,'cancel')`, [b.id, c.id])
    expect(await begin(y)).toBe(false)
    await finish(x, accept(x))
    expect(await tally(c.id)).toEqual({ accepted: 2, cancelled: 2 }); expect(await camp(c.id)).toMatchObject({ status: 'cancelled', charged_kobo: 2000, reserved_kobo: 0 })
    await expect(as(b.email, `sms_campaign_action($1,$2,'cancel')`, [b.id, c.id])).rejects.toThrow(/no longer/)
  })
  it('pause holds the queue and resume continues it', async () => {
    const { b, ids } = await setup(1); const c = await draftAndConfirm(h, b, { ids }); const [x] = await claim()
    await as(b.email, `sms_campaign_action($1,$2,'pause')`, [b.id, c.id])
    expect(await begin(x)).toBe(false); expect(await claim()).toEqual([])
    await as(b.email, `sms_campaign_action($1,$2,'resume')`, [b.id, c.id])
    expect((await claim()).length).toBe(1)
  })
})

describe('drafts and quotes through the signed-in functions', () => {
  it('saves, quotes with an opt-out token per person, and fixes the refill wording', async () => {
    const { b, ids } = await setup(2)
    const id = h.uid(), draft = { title: 'Offer', purpose: 'marketing', body: 'Hi', sender_id: b.sender.promotional, segment: { type: 'all', browse: true } }
    expect(await as(b.email, 'sms_save_draft($1,$2,$3)', [b.id, id, JSON.stringify(draft)])).toEqual({ id, version: 1 })
    expect(await as(b.email, 'sms_save_draft($1,$2,$3)', [b.id, id, JSON.stringify(draft)])).toEqual({ id, version: 2 })
    const v = await as(b.email, 'sms_quote_rows($1)', [id])
    expect(v).toMatchObject({ problem: null, available_kobo: 100_000, counts: { eligible: 2 }, campaign: { route: 'promotional', version: 2 } })
    expect(v.rows.every((r) => /^[a-z0-9]{12}$/.test(r.token) && r.price_kobo === 1000)).toBe(true)
    const again = await as(b.email, 'sms_quote_rows($1)', [id]); expect(again.rows.map((r) => r.token)).toEqual(v.rows.map((r) => r.token))
    const hid = h.uid()
    await as(b.email, 'sms_save_draft($1,$2,$3)', [b.id, hid, JSON.stringify({ title: 'Refill', purpose: 'health', body: 'Your insulin is due', segment: { type: 'refill_due' } })])
    expect((await camp(hid)).body).not.toMatch(/insulin/)
    const other = await h.business()
    await expect(as(other.email, 'sms_quote_rows($1)', [id])).rejects.toThrow(/role does not allow/)
    await expect(as(other.email, 'sms_save_draft($1,$2,$3)', [other.id, id, JSON.stringify({ title: 'Steal', purpose: 'marketing', segment: { type: 'all' } })])).rejects.toThrow(/Only a draft/)
    await as(b.email, 'sms_delete_draft($1,$2)', [b.id, id]); expect(await camp(id)).toBeUndefined(); expect(ids.length).toBe(2)
  })
})

describe('reports and tenant isolation', () => {
  it('hides content and numbers from view-only staff, controls export, and never crosses businesses', async () => {
    const { b, ids } = await setup(2); const c = await draftAndConfirm(h, b, { ids, body: 'Secret offer' })
    const viewer = await h.staff(b, { canViewSms: true }), exporter = await h.staff(b, { canExportSms: true }), other = await h.business()
    const v = await as(viewer, 'sms_campaign_detail($1,$2)', [b.id, c.id])
    expect(v.recipients[0]).toMatchObject({ name: null, message: null }); expect(v.recipients[0].phone).toMatch(/•••/); expect(JSON.stringify(v)).not.toContain('Secret offer')
    expect((await as(b.email, 'sms_campaign_detail($1,$2)', [b.id, c.id])).recipients[0]).toMatchObject({ message: 'Secret offer' })
    await expect(as(viewer, 'sms_campaign_export($1,$2)', [b.id, c.id])).rejects.toThrow(/role does not allow/)
    expect((await as(exporter, 'sms_campaign_export($1,$2)', [b.id, c.id])).rows.length).toBe(2)
    expect(Number((await h.one(`select count(*) n from audit_log where action = 'sms.campaign_exported' and target_id = $1`, [c.id])).n)).toBe(1)
    await expect(as(other.email, 'sms_campaign_detail($1,$2)', [b.id, c.id])).rejects.toThrow(/role does not allow/)
    await expect(as(other.email, 'sms_campaign_detail($1,$2)', [other.id, c.id])).rejects.toThrow(/not found/)
    await expect(as(other.email, 'sms_wallet_view($1)', [b.id])).rejects.toThrow(/role does not allow/)
    await expect(as(other.email, `sms_campaign_action($1,$2,'cancel')`, [other.id, c.id])).rejects.toThrow(/not found/)
    for (const what of ['sms_dashboard($1)', 'sms_campaign_list($1)', 'sms_wallet_view($1)', 'sms_compose_options($1)']) {
      const text = JSON.stringify(await as(b.email, what, [b.id])); expect(text).not.toMatch(/provider_cost|sendozi|SMS_SENDOZI|margin/i)
    }
    const l = (f) => as(b.email, 'sms_campaign_list($1,$2)', [b.id, JSON.stringify(f)]).then((r) => r.total)
    expect([await l({}), await l({ search: 'test' }), await l({ search: 'zzz' }), await l({ status: 'pending' }), await l({ route: 'transactional' }), await l({ sender_id: b.sender.promotional }), await l({ from: '2099-01-01' })]).toEqual([1, 1, 0, 1, 0, 1, 0])
  })
})

describe('platform admin', () => {
  it.skipIf(UNIFIED)('is closed to businesses; every change needs a reason and is recorded', async () => {
    const b = await h.ready(await h.business(), 1000)
    for (const [s, p] of [['sms_admin_overview()', []], ['sms_admin_wallets()', []], ['sms_admin_finance(now(),now())', []], [`sms_admin_adjust_wallet($1,$2,5,'because because')`, [h.uid(), b.id]], [`sms_admin_save_settings('{}','because because')`, []], [`sms_admin_save_provider('sendozi','{}','because because')`, []], [`sms_admin_add_price('{}','because because')`, []]]) await expect(as(b.email, s, p), s).rejects.toThrow(/Platform admin/)
    const adj = (id, n, why = 'Payment dispute settled') => as(ADMIN, 'sms_admin_adjust_wallet($1,$2,$3,$4)', [id, b.id, n, why])
    const id = h.uid(); await adj(id, 500); expect(await adj(id, 500)).toMatchObject({ repeated: true })
    expect((await h.wallet(b)).available).toBe(1500)
    await expect(adj(h.uid(), 500, 'x')).rejects.toThrow(/reason/); await expect(adj(h.uid(), -5000)).rejects.toThrow(/smaller/)
    expect((await as(ADMIN, 'sms_wallet_view($1)', [b.id])).transactions[0]).toMatchObject({ type: 'adjustment', actor: ADMIN, reason: 'Payment dispute settled' })
    await expect(db.query('delete from sms_admin_audit')).rejects.toThrow(/append-only/)
  })
  it('a provider needs a recorded approval to go live, and never holds a key', async () => {
    const save = (p) => as(ADMIN, `sms_admin_save_provider('sendozi',$1,'Testing the rules')`, [JSON.stringify(p)])
    await h.q(`update sms_providers set status = 'sandbox', approval_reference = null, approved_at = null`)
    await expect(save({ status: 'live' })).rejects.toThrow(/approval/)
    await expect(save({ secret_name: 'SUPABASE_SERVICE_ROLE_KEY' })).rejects.toThrow(/check constraint/)
    await expect(save({ base_url: 'http://insecure.test' })).rejects.toThrow(/check constraint/)
    await expect(db.query(`insert into sms_providers (key, name, secret_name) values ('fake','Fake','SMS_X_KEY')`)).rejects.toThrow(/check constraint/)
    await save({ requests_per_minute: 6000 })
    const o = await as(ADMIN, 'sms_admin_overview()'); expect(o.providers[0]).toMatchObject({ key: 'sendozi', status: 'sandbox' }); expect(o.audit.length).toBeGreaterThan(0)
  })
  it('keeps price history: a campaign stays on the price it was sent at', async () => {
    const { b, ids } = await setup(1); const c = await draftAndConfirm(h, b, { ids })
    await as(ADMIN, `sms_admin_add_price('{"provider_key":"sendozi","route":"promotional","provider_cost_kobo":700,"provider_vat_bps":750,"selling_price_kobo":1500,"selling_vat_bps":750}','New test price now')`)
    await expect(db.query('update sms_prices set selling_price_kobo = 1')).rejects.toThrow(/never changed/)
    const [x] = await claim(); await begin(x); await finish(x, accept(x))
    expect((await camp(c.id)).charged_kobo).toBe(1000)
    expect((await draftAndConfirm(h, b, { ids, expected: 1500 })).result).toMatchObject({ ok: true, cost_kobo: 1500 })
  })
  it('margin excludes VAT, fees and refunds', async () => {
    const f = await as(ADMIN, `sms_admin_finance(now() - interval '1 day', now() + interval '1 day')`)
    expect(f.net_revenue_kobo).toBe(f.charges_kobo - f.output_vat_kobo)
    expect(f.gross_margin_kobo).toBe(f.net_revenue_kobo - f.provider_cost_kobo)
    if (!UNIFIED) expect(f.fees_kobo).toBeGreaterThan(0)
    expect(Number((await h.one(`select _sms_provider_cost(id, 2) n from sms_prices limit 1`)).n)).toBe(1505)
  })
})
