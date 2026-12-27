// @vitest-environment node
// The whole path of a queued campaign, through the real parts: the database clock (sms_tick) -> its HTTP request -> CareHub's one router ->
// the worker -> the real Sendozi adapter -> the database. Only the network is replaced: pg_net and the Vault by stand-ins with the same
// shape, and Sendozi's API by answers written from its documentation. This proves CareHub's side, not Sendozi's.
import { createHmac } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSmsDatabase, draftAndConfirm, helpers } from './smsHarness.js'
import { smsClient } from './smsClient.js'

const h = vi.hoisted(() => ({ service: null, fail: null }))
vi.mock('../../../../carehub/api/_lib/supabase.js', () => ({ supabase: { from: (...a) => h.service.from(...a), rpc: (n, a) => (h.fail?.(n) ? Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement due to timeout' } }) : h.service.rpc(n, a)) } }))

const ENV = { CRON_SECRET: 'cron-secret-for-tests', SMS_SENDOZI_API_KEY: 'sk_test_fixture', SMS_SENDOZI_WEBHOOK_SECRET: 'whsec_fixture', SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'test', RESEND_API_KEY: 're_test' }
let db, t, router, requests, answer
const one = (sql, p) => t.one(sql, p)

/** A request as the platform hands it to the router: a stream, so the router itself has to keep the bytes. */
const http = (method, url, headers = {}, body = '') => new Promise((resolve, reject) => {
  const req = Object.assign(new EventEmitter(), { method, url, headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])) })
  const res = { statusCode: 200, headersSent: false, status(c) { this.statusCode = c; return this }, setHeader() {}, json(b) { this.headersSent = true; resolve({ status: this.statusCode, body: b }); return this } }
  setImmediate(() => { if (body) req.emit('data', Buffer.from(body)); req.emit('end') })
  Promise.resolve(router(req, res)).catch(reject)
})
/** pg_net's part: carry out the requests the database asked for and store the answers. */
const deliver = async () => {
  const out = []
  for (const r of (await t.q('select * from net.queue where not done order by id'))) {
    await t.q('update net.queue set done = true where id = $1', [r.id]); const u = new URL(r.url)
    const res = await http('POST', u.pathname, r.headers, JSON.stringify(r.body)); await t.q('insert into net._http_response (id, status_code, created) values ($1,$2,now())', [r.id, res.status]); out.push(res)
  }
  return out
}
const tick = async () => (await one('select sms_tick() r')).r
const queue = async (people = 3) => {
  const b = await t.ready(await t.business(), 50_000), ids = []; for (let i = 0; i < people; i++) ids.push(await t.client(b)); await t.consent(b, ids, 'service')
  return { b, ...(await draftAndConfirm(t, b, { ids, purpose: 'service' })) }
}
const webhook = (event, data, { secret = ENV.SMS_SENDOZI_WEBHOOK_SECRET, at = Math.floor(Date.now() / 1000), tamper = (x) => x } = {}) => {
  const raw = JSON.stringify({ event, data }, null, 2) // spacing that JSON.stringify(JSON.parse(raw)) would lose
  return http('POST', '/api/webhooks/sms/sendozi', { 'x-sendozi-timestamp': String(at), 'x-sendozi-signature': createHmac('sha256', secret).update(`${at}.${raw}`).digest('hex') }, tamper(raw))
}
const books = async () => { expect(await t.q('select * from sms_wallet_mismatches()')).toEqual([]) }

beforeAll(async () => {
  Object.assign(process.env, ENV); for (const m of ['info', 'warn', 'error']) vi.spyOn(console, m).mockImplementation(() => {})
  db = await createSmsDatabase(); t = helpers((s, p) => db.query(s, p), 8); await t.openPlatform(); h.service = (await smsClient(db)).service
  await db.exec(`create schema vault; create table vault.decrypted_secrets (name text, decrypted_secret text); create schema net; create table net.queue (id bigserial primary key, url text, body jsonb, headers jsonb, timeout_milliseconds int, done boolean default false);
    create table net._http_response (id bigint, status_code integer, content_type text, headers jsonb, content text, timed_out boolean, error_msg text, created timestamptz);
    create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds integer default 5000) returns bigint language sql as $$ insert into net.queue (url, body, headers, timeout_milliseconds) values ($1, $2, $4, $5) returning id $$;`)
  router = (await import('../../../../carehub/api/router.js')).default
}, 240_000)
beforeEach(async () => {
  h.fail = null; requests = []; answer = (r) => ({ status: 202, body: { success: true, data: { message_id: `sz_${r.key}`, accepted_count: 1 } } })
  vi.stubGlobal('fetch', async (url, o) => {
    if (!String(url).startsWith('https://api.sendozi.com/')) throw new Error(`unexpected request to ${new URL(url).host}`)
    const r = { url: String(url), method: o.method, key: o.headers['Idempotency-Key'], auth: o.headers.Authorization, body: o.body ? JSON.parse(o.body) : null }; requests.push(r); const a = await answer(r); return { status: a.status, text: async () => JSON.stringify(a.body) }
  })
  await db.exec(`delete from vault.decrypted_secrets; insert into vault.decrypted_secrets values ('sms_worker_url', 'https://carehub.test/api/cron/sms-worker'), ('sms_worker_secret', 'cron-secret-for-tests'); truncate net.queue, net._http_response;
    update sms_batches set status = 'cancelled' where status in ('queued','leased','submitting'); update sms_recipients set polls = 6; update sms_platform_settings set sending_enabled = true; update sms_providers set rate_used = 0`)
})
afterAll(() => vi.unstubAllGlobals())

describe('from the clock to the wallet', () => {
  it('asks the worker, sends each message once, records it, takes the reports and charges exactly what was accepted', async () => {
    const c = await queue(3); expect(await t.wallet(c.b)).toEqual({ available: 47_000, reserved: 3000 })
    expect(await tick()).toBe('requested')
    expect(await one('select url, headers, timeout_milliseconds from net.queue')).toEqual({ url: 'https://carehub.test/api/cron/sms-worker', headers: { Authorization: 'Bearer cron-secret-for-tests', 'Content-Type': 'application/json' }, timeout_milliseconds: 55_000 })
    const during = []; const normal = answer; answer = async (r) => { during.push((await one('select r.status as r, b.status as b from sms_recipients r join sms_batches b on b.id = r.batch_id where r.id = $1', [r.key]))); return normal(r) }
    expect(await deliver()).toMatchObject([{ status: 200, body: { batches: 2, accepted: 3, errors: 0 } }])
    expect(during).toEqual(Array(3).fill({ r: 'submitted', b: 'submitting' })) // written down before the provider was asked
    expect(requests.length).toBe(3); expect(new Set(requests.map((r) => r.key)).size).toBe(3); expect(requests[0]).toMatchObject({ url: 'https://api.sendozi.com/v1/sms/send', auth: 'Bearer sk_test_fixture', body: { sender: 'HopePharm', route: 'transactional', message: 'Hello there' } })
    expect(await one('select status, charged_kobo::int c, reserved_kobo::int r from sms_campaigns where id = $1', [c.id])).toEqual({ status: 'completed', c: 3000, r: 0 }); expect(await t.wallet(c.b)).toEqual({ available: 47_000, reserved: 0 })
    // nothing is left: more ticks send nothing more
    await t.q('update sms_recipients set polls = 6 where campaign_id = $1', [c.id]); expect(await tick()).toBe('idle'); expect(await deliver()).toEqual([]); expect(requests.length).toBe(3)
    for (const [i, r] of requests.entries()) expect((await webhook(i < 2 ? 'message.delivered' : 'message.failed', { message_id: `sz_${r.key}`, error: i < 2 ? null : { code: 'DELIVERY_UNCONFIRMED' } })).status).toBe(200)
    expect((await t.q('select status, count(*)::int n from sms_recipients where campaign_id = $1 group by 1 order by 1', [c.id]))).toEqual([{ status: 'delivered', n: 2 }, { status: 'failed', n: 1 }])
    expect(await t.wallet(c.b)).toEqual({ available: 48_000, reserved: 0 }); await books() // the one Sendozi does not charge for came back
    expect(await one('select last_tick_result, failed_runs, run_finished_at is not null ran, last_activity_at is not null active from sms_worker_state')).toEqual({ last_tick_result: 'idle', failed_runs: 0, ran: true, active: true })
    await t.q('select sms_monitor_run()'); expect(await one('select status_code, answered_at is not null answered from sms_worker_requests order by request_id desc limit 1')).toEqual({ status_code: 200, answered: true })
  })
  it('a refusal returns the money, and an account problem waits and is tried again with the same key', async () => {
    const c = await queue(2); const [bad, late] = (await t.q('select id from sms_recipients where campaign_id = $1 order by phone', [c.id])).map((r) => r.id)
    answer = (r) => (r.key === bad ? { status: 400, body: { error: { code: 'invalid_recipient' } } } : { status: 403, body: { error: { code: 'insufficient_balance' } } }); await tick(); await deliver()
    expect((await one('select status from sms_recipients where id = $1', [late])).status).toBe('queued'); expect(await t.wallet(c.b)).toEqual({ available: 48_000, reserved: 2000 })
    answer = (r) => ({ status: 202, body: { success: true, data: { message_id: `sz_${r.key}` } } }); await t.q('update sms_batches set next_attempt_at = now() where campaign_id = $1', [c.id]); await tick(); await deliver()
    expect(requests.map((r) => r.key).filter((k) => k === late).length).toBe(2); expect(await one('select status, charged_kobo::int c from sms_campaigns where id = $1', [c.id])).toEqual({ status: 'completed', c: 1000 }); expect(await t.wallet(c.b)).toEqual({ available: 49_000, reserved: 0 }); await books()
  })
  it('a worker that dies after sending is recovered with the same keys, or waits for a person where repeating is not safe', async () => {
    for (const safe of [true, false]) {
      await t.idempotent(...(safe ? ['promotional', 'transactional'] : [])); requests.length = 0
      const c = await queue(1); h.fail = (n) => n === 'sms_finish_batch'; await tick(); await deliver(); h.fail = null
      expect(await one('select b.status from sms_batches b where campaign_id = $1', [c.id])).toEqual({ status: 'submitting' }); expect(requests.length).toBe(1); expect(await tick()).toBe('requested'); await deliver(); expect(requests.length).toBe(1) // the lease still holds
      await t.q(`update sms_batches set lease_until = now() - interval '1 second' where campaign_id = $1`, [c.id]); await tick(); await deliver(); await t.q('update sms_batches set next_attempt_at = now() where campaign_id = $1', [c.id]); await tick(); await deliver()
      const s = await one('select status, reserved_kobo::int held from sms_campaigns where id = $1', [c.id])
      if (safe) { expect(requests.length).toBe(2); expect(requests[1]).toEqual(requests[0]); expect(s).toEqual({ status: 'completed', held: 0 }) } else { expect(requests.length).toBe(1); expect(s).toEqual({ status: 'needs_reconciliation', held: 1000 }) }
      await books()
    }
    await t.idempotent('promotional', 'transactional')
    expect(Number((await one(`select sum(count) n from sms_monitor_counters where kind = 'wallet_failure'`)).n)).toBe(2) // and someone is told
  })
  it('messages without a report are looked up, and an unusable answer is counted, not ignored', async () => {
    const c = await queue(1); await tick(); await deliver(); await t.q(`update sms_recipients set accepted_at = now() - interval '31 minutes' where campaign_id = $1`, [c.id])
    answer = () => ({ status: 401, body: {} }); await tick(); expect(await deliver()).toMatchObject([{ body: { polled: 0, poll_failed: 1 } }]); expect((await one('select poll_failed_runs n from sms_worker_state')).n).toBe(1)
    answer = () => ({ status: 200, body: { data: { status: 'delivered' } } }); await t.q(`update sms_recipients set last_polled_at = now() - interval '2 hours' where campaign_id = $1`, [c.id]); await tick(); expect(await deliver()).toMatchObject([{ body: { polled: 1 } }]); expect((await one('select status from sms_recipients where campaign_id = $1', [c.id])).status).toBe('delivered')
  })
})

describe('the clock without its settings', () => {
  it('address or secret missing, or not https: no request, and it says so', async () => {
    await queue(1)
    for (const sql of [`delete from vault.decrypted_secrets where name = 'sms_worker_secret'`, `delete from vault.decrypted_secrets`, `insert into vault.decrypted_secrets values ('sms_worker_url','http://carehub.test'), ('sms_worker_secret','x')`]) { await db.exec(sql); expect(await tick()).toBe('not_configured') }
    expect(Number((await one('select count(*) n from net.queue')).n)).toBe(0); expect((await one('select last_tick_result r from sms_worker_state')).r).toBe('not_configured')
  })
  it('a request that cannot be made is remembered without the address or the secret', async () => {
    await queue(1); await db.exec('alter table net.queue rename to gone'); expect(await tick()).toBe('request_failed'); await db.exec('alter table net.gone rename to queue'); expect(JSON.stringify(await one('select * from sms_worker_state'))).not.toMatch(/carehub\.test|cron-secret/)
  })
  it('sending switched off: nothing is asked for', async () => { await queue(1); await t.q('update sms_platform_settings set sending_enabled = false'); expect(await tick()).toBe('off') })
})

describe('the worker address', () => {
  it('refuses a missing, wrong or unset secret before it touches anything', async () => {
    const c = await queue(1); const path = '/api/cron/sms-worker'
    expect((await http('POST', path)).status).toBe(401); expect((await http('POST', path, { authorization: 'Bearer wrong' })).status).toBe(401); expect((await http('DELETE', path, { authorization: `Bearer ${ENV.CRON_SECRET}` })).status).toBe(405)
    delete process.env.CRON_SECRET; expect((await http('POST', path, { authorization: 'Bearer ' })).status).toBe(500); process.env.CRON_SECRET = ENV.CRON_SECRET
    expect(requests).toEqual([]); expect((await one('select status from sms_batches where campaign_id = $1', [c.id])).status).toBe('queued')
  })
  it('a live provider is not used unless the server allows it', async () => {
    const c = await queue(1); await t.q(`update sms_providers set status = 'live', approval_reference = 'TEST-REF', approved_at = now()`); await tick(); expect(await deliver()).toMatchObject([{ status: 200, body: { batches: 0 } }]); expect(requests).toEqual([]); expect((await one('select status from sms_batches where campaign_id = $1', [c.id])).status).toBe('queued')
    await t.q(`update sms_providers set status = 'sandbox'`)
  })
})

describe('the webhook address', () => {
  const sent = async () => { const c = await queue(1); await tick(); await deliver(); return { c, id: `sz_${requests.at(-1).key}`, status: async () => (await one('select status from sms_recipients where campaign_id = $1', [c.id])).status } }
  const refused = async () => Number((await one(`select coalesce(sum(count), 0) n from sms_monitor_counters where kind = 'webhook_refused'`)).n)
  it('refuses forged, old, future, altered and unsigned reports, and counts them', async () => {
    const m = await sent(), before = await refused(), d = { message_id: m.id }, at = Math.floor(Date.now() / 1000)
    for (const r of [await webhook('message.delivered', d, { secret: 'forged' }), await webhook('message.delivered', d, { at: at - 301 }), await webhook('message.delivered', d, { at: at + 400 }), await webhook('message.failed', d, { tamper: (x) => x.replace('failed', 'delivered') }), await http('POST', '/api/webhooks/sms/sendozi', {}, '{}')]) expect(r.status).toBe(401)
    expect(await m.status()).toBe('accepted'); expect(await refused()).toBe(before + 5)
  })
  it('a replayed report changes nothing, and a late failure does not undo a delivery', async () => {
    const m = await sent(); for (let i = 0; i < 3; i++) expect((await webhook('message.delivered', { message_id: m.id })).status).toBe(200)
    expect(Number((await one('select count(*) n from sms_delivery_events where provider_message_id = $1', [m.id])).n)).toBe(1); await webhook('message.failed', { message_id: m.id, error: { code: 'delivery_unconfirmed' } }); expect(await m.status()).toBe('delivered'); expect(await t.wallet(m.c.b)).toEqual({ available: 49_000, reserved: 0 }); await books()
  })
  it('an unknown message is kept for matching; an unknown event or provider changes nothing', async () => {
    expect((await webhook('message.delivered', { message_id: 'sz_nobody' })).status).toBe(200); expect(await one(`select recipient_id, status from sms_delivery_events where provider_message_id = 'sz_nobody'`)).toEqual({ recipient_id: null, status: 'delivered' })
    const events = () => one('select count(*)::int n from sms_delivery_events'); const n = await events(); for (const e of ['wallet.low_balance', 'something.new']) expect((await webhook(e, { x: 1 })).status).toBe(200); expect(await events()).toEqual(n)
    for (const p of ['other', 'constructor', '__proto__']) expect((await http('POST', `/api/webhooks/sms/${p}`, {}, '{}')).status).toBe(404); expect((await http('GET', '/api/webhooks/sms/sendozi')).status).toBe(405)
  })
  it('a database failure asks the provider to try again, and the second try is recorded', async () => {
    const m = await sent(); h.fail = (n) => n === 'sms_record_delivery'; expect((await webhook('message.delivered', { message_id: m.id })).status).toBe(500); h.fail = null
    expect((await webhook('message.delivered', { message_id: m.id })).status).toBe(200); expect(await m.status()).toBe('delivered'); expect(Number((await one(`select sum(count) n from sms_monitor_counters where kind = 'webhook_not_recorded'`)).n)).toBe(1)
  })
})

describe('without the monitoring update', () => {
  it('campaigns are still sent and the webhook still answers', async () => {
    h.fail = (n) => ['sms_worker_heartbeat', 'sms_count_problem'].includes(n); const c = await queue(1); await tick(); expect(await deliver()).toMatchObject([{ status: 200, body: { accepted: 1, errors: 0 } }]); expect((await one('select status from sms_campaigns where id = $1', [c.id])).status).toBe('completed')
    expect((await webhook('message.delivered', {}, { secret: 'forged' })).status).toBe(401)
  })
})
