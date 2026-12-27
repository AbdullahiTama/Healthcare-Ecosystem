// @vitest-environment node
// Bulk SMS monitoring (carehub_20270440): what is noticed, that it is noticed once, e-mailed sparingly, and closed when it ends.
// The e-mail functions are production's own (adr/fixtures/emailEnqueue.sql); nothing is delivered.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { getTemplate } from '../../../../../packages/shared-email/src/templates/index.js'
import { createSmsDatabase, draftAndConfirm, helpers } from './smsHarness.js'

let db, h
const ADMIN = 'admin@platform.test'
const as = async (email, sql, p) => {
  await db.query(`select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000aa', false), set_config('request.jwt.claim.email', $1, false)`, [email])
  await db.exec('set role authenticated')
  try { return Object.values((await db.query(`select ${sql}`, p)).rows[0])[0] } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.email', '', false)`) }
}
const run = async () => (await h.one('select sms_monitor_run() r')).r
const open = async () => Object.fromEntries((await h.q(`select key, kind, severity, status, occurrences, campaign_id, business_id, provider_key, id, title, description, action from sms_alerts where status <> 'resolved'`)).map((a) => [a.key, a]))
const kinds = async () => Object.values(await open()).map((a) => a.kind).sort()
const mails = async () => (await h.q(`select to_email, subject, payload from email_outbox order by created_at`))
const state = (set) => h.q(`update sms_worker_state set ${set}`)
const answers = async (...codes) => { for (const c of codes) await h.q(`insert into sms_worker_requests (request_id, requested_at, answered_at, status_code) values ($1, now(), now(), $2)`, [++n, c]) }
let n = 1000
/** Rows in a state the payment engine's own guards would not let a test write. */
const unguarded = async (fn) => { await db.exec(`set session_replication_role = replica`); try { return await fn() } finally { await db.exec(`set session_replication_role = origin`) } }
const act = (id, action, reason = 'Checked by the test', who = ADMIN) => as(who, 'sms_admin_alert_action($1,$2,$3)', [id, action, reason])
const queued = async (over = {}) => { const b = await h.ready(await h.business()), ids = [await h.client(b), await h.client(b), await h.client(b)]; await h.consent(b, ids, over.purpose === 'service' ? 'service' : 'marketing'); return { b, ...(await draftAndConfirm(h, b, { ids, ...over })) } }
const live = () => h.q(`update sms_providers set status = 'live', approval_reference = 'TEST-REF', approved_at = now() - interval '30 days' where key = 'sendozi'`)
/** Messages the provider took `age` ago, without a report. */
const accepted = async (count, age) => {
  const b = await h.ready(await h.business()), ids = []; for (let i = 0; i < count; i++) ids.push(await h.client(b)); await h.consent(b, ids)
  const c = await draftAndConfirm(h, b, { ids })
  await h.q(`update sms_recipients set status = 'accepted', accepted_at = now() - $2::interval, provider_message_id = 'm_' || id where campaign_id = $1`, [c.id, age])
  await h.q(`update sms_batches set status = 'done' where campaign_id = $1`, [c.id]); await h.q(`update sms_campaigns set status = 'completed' where id = $1`, [c.id]); return c
}

beforeAll(async () => {
  db = await createSmsDatabase(); h = helpers((s, p) => db.query(s, p), 7); await h.openPlatform()
  await h.q(`insert into businesses (name, email, is_platform_admin) values ('Platform', $1, true), ('Second', 'second@platform.test', true)`, [ADMIN])
}, 240_000)
beforeEach(async () => {
  await db.exec(`truncate sms_alerts, sms_worker_requests, sms_monitor_counters, email_outbox, sms_provider_health, sms_delivery_events;
    update sms_worker_state set watching_since = now(), last_tick_at = now(), last_tick_result = 'idle', tick_error = null, run_started_at = now(), run_finished_at = now(), run_failed_at = null, failed_runs = 0, poll_failed_runs = 0, notify_error = null, notify_failed_at = null;
    update sms_platform_settings set sending_enabled = true; update sms_providers set status = 'sandbox', approved_at = null where key = 'sendozi'`)
})
afterEach(async () => { await db.exec(`update sms_batches set last_error = null; update sms_batches set status = 'cancelled' where status not in ('done', 'cancelled'); update sms_campaigns set status = 'cancelled' where status not in ('completed', 'cancelled'); update sms_recipients set status = 'cancelled'`) })

describe('a healthy system', () => {
  it('raises nothing, e-mails nobody and says when it looked', async () => {
    expect(await run()).toMatchObject({ ok: true, open: 0, emails: 0 }); expect(await mails()).toEqual([])
    expect(await as(ADMIN, 'sms_admin_alerts()')).toMatchObject({ critical: 0, warning: 0, monitor: { stale: false, email_error: null }, worker: { status: 'idle' }, open: [], history: { total: 0, rows: [] }, wallet_mismatches: 0, oldest_campaign: null, providers: [{ key: 'sendozi', health: 'unused' }] })
  })
})

describe('the worker', () => {
  it('an outage opens one alert however often it is found, e-mails each administrator once, and closes itself on recovery', async () => {
    await answers(null, 500, null); expect(await run()).toMatchObject({ open: 1, emails: 2 }); await run(); await run()
    const a = (await open())['worker:endpoint']; expect(a).toMatchObject({ kind: 'worker_errors', severity: 'critical', status: 'active', occurrences: 3 })
    const sent = await mails(); expect(sent.map((m) => m.to_email).sort()).toEqual([ADMIN, 'second@platform.test'])
    expect(sent[0].subject).toBe('CareHub: Bulk SMS needs attention, 1 critical'); expect(getTemplate('sms_ops_alert', 'carehub')(sent[0].payload)).toContain('The SMS worker returns errors')
    await answers(200); await run()
    expect(await h.one('select status, resolution, resolved_by, resolution_reason from sms_alerts')).toEqual({ status: 'resolved', resolution: 'recovered', resolved_by: 'CareHub', resolution_reason: 'The check no longer finds this problem.' })
    expect((await as(ADMIN, 'sms_admin_alerts()')).history).toMatchObject({ total: 1, rows: [{ kind: 'worker_errors', occurrences: 3 }] })
  })
  it.each([[[null, null, null], 'worker_unreachable', /deployed and reachable/], [[401, 401, 401], 'worker_refused', /CRON_SECRET/], [[200, 401, 401], undefined, null], [[500, 500], undefined, null]])('answers %j', async (codes, kind, advice) => {
    await answers(...codes); await run(); const a = (await open())['worker:endpoint']; expect(a?.kind).toBe(kind); if (advice) expect(a.action).toMatch(advice)
  })
  it('one that comes back is a new alert, not e-mailed again within the hour', async () => {
    await answers(500, 500, 500); await run(); await answers(200); await run(); await answers(500, 500, 500); await run()
    expect(Number((await h.one('select count(*) c from sms_alerts')).c)).toBe(2); expect((await mails()).length).toBe(2)
    await h.q(`update sms_alerts set notified_at = notified_at - interval '61 minutes' where notified_at is not null`); await run(); expect((await mails()).length).toBe(4)
  })
  it('reminds once a day until someone acknowledges it', async () => {
    await answers(500, 500, 500); await run(); const age = () => h.q(`update sms_alerts set notified_at = now() - interval '25 hours'`)
    await age(); await run(); expect((await mails()).length).toBe(4)
    await act((await open())['worker:endpoint'].id, 'acknowledge'); await age(); await run(); expect((await mails()).length).toBe(4)
    expect((await open())['worker:endpoint'].status).toBe('acknowledged')
  })
  it('notices a clock that stopped, a missing setup, no heartbeat and failing runs', async () => {
    await state(`last_tick_at = now() - interval '14 minutes'`); await run(); expect(await kinds()).toEqual([])
    await state(`last_tick_at = now() - interval '16 minutes'`); await run(); expect((await open())['worker:clock']).toMatchObject({ kind: 'clock_stopped', severity: 'warning' })
    expect((await as(ADMIN, 'sms_admin_alerts()')).worker.status).toBe('stopped')
    await queued(); await run(); expect((await open())['worker:clock'].severity).toBe('critical')
    await state(`last_tick_at = now(), last_tick_result = 'not_configured'`); await run(); expect((await open())['worker:setup'].action).toMatch(/sms_worker_url/)
    await state(`last_tick_result = 'requested', watching_since = now() - interval '1 day', run_started_at = now() - interval '20 minutes', run_finished_at = now() - interval '20 minutes'`); await answers(200, 200, 200, 200, 200); await run(); expect(await kinds()).toEqual(['heartbeat_missing'])
    await h.q(`select sms_worker_heartbeat('started')`); for (let i = 0; i < 3; i++) await h.q(`select sms_worker_heartbeat('finished', '{"errors":1,"error":"boom"}')`)
    await run(); expect(await kinds()).toEqual(['runs_failing']); await h.q(`select sms_worker_heartbeat('finished', '{"batches":1}')`); await run(); expect(await kinds()).toEqual([])
  })
  it('notices batches nobody picks up, worse after an hour, but not a big campaign in progress, a pause or a closed marketing window', async () => {
    const c = await queued(); const late = (m) => h.q(`update sms_batches set next_attempt_at = now() - make_interval(mins => $2) where campaign_id = $1`, [c.id, m])
    // from midnight, so that the start of the marketing window does not decide this test
    await h.q(`update sms_platform_settings set promo_start = '00:00'`); await h.q(`update sms_campaigns set purpose = 'service' where id = $1`, [c.id])
    await late(16); await run(); const first = (await open())['worker:overdue']; expect(first).toMatchObject({ severity: 'warning' }); await act(first.id, 'acknowledge')
    await late(61); await run(); expect((await open())['worker:overdue']).toMatchObject({ severity: 'critical', status: 'active', id: first.id }) // worse: needs attention again
    expect((await mails()).map((m) => m.payload.summary)).toEqual(['1 warning', '1 warning', '1 critical', '1 critical'])
    expect((await as(ADMIN, 'sms_admin_alerts()')).oldest_campaign).toMatchObject({ id: c.id, business: 'Hope Pharmacy' })
    await h.q('update sms_campaigns set last_claimed_at = now() where id = $1', [c.id]); await run(); expect(await kinds()).toEqual([])
    await h.q(`update sms_campaigns set last_claimed_at = null, status = 'paused' where id = $1`, [c.id]); await run(); expect(await kinds()).toEqual([])
    await h.q(`update sms_campaigns set status = 'queued', purpose = 'marketing' where id = $1`, [c.id]); await h.q(`update sms_platform_settings set promo_start = (now() at time zone 'Africa/Lagos')::time - interval '1 second', promo_end = '23:59:59.9'`); await run(); expect(await kinds()).toEqual([])
    await h.q(`update sms_campaigns set purpose = 'service' where id = $1`, [c.id]); await h.q('update sms_platform_settings set sending_enabled = false'); const before = (await mails()).length
    await run(); expect((await open())['worker:waiting'].severity).toBe('info'); expect((await mails()).length).toBe(before) // information is never e-mailed
    await h.q(`update sms_platform_settings set promo_start = '00:00'`)
  })
  it('notices a campaign stuck in sending and names it', async () => {
    const c = await queued(); await h.q(`update sms_batches set status = 'submitting', lease_until = now() - interval '16 minutes' where campaign_id = $1`, [c.id]); await h.q(`update sms_campaigns set status = 'sending' where id = $1`, [c.id])
    await run(); expect((await open())[`worker:stuck:${c.id}`]).toMatchObject({ severity: 'critical', campaign_id: c.id, business_id: c.b.id, provider_key: 'sendozi' })
    const v = await as(ADMIN, 'sms_admin_campaign($1)', [c.id]); expect(v).toMatchObject({ title: 'Test campaign', business: 'Hope Pharmacy', recipients: { queued: 3 } }); expect(v.batches[0].status).toBe('submitting'); expect(JSON.stringify(v)).not.toMatch(/\+234|Hello there/)
  })
})

describe('deliveries', () => {
  it('unresolved messages count only for a live provider and only after 75 hours', async () => {
    await accepted(2, '76 hours'); await run(); expect(await kinds()).toEqual([]); await live(); await run(); expect(await kinds()).toEqual(['reports_overdue'])
    await h.q(`update sms_recipients set accepted_at = now() - interval '74 hours' where status = 'accepted'`); await run(); expect(await kinds()).toEqual([])
  })
  it('notices that reports stopped arriving, and that they resumed', async () => {
    await live(); await accepted(10, '7 hours'); await run(); expect((await open())['delivery:silent:sendozi'].action).toContain('/api/webhooks/sms/sendozi')
    await h.q(`insert into sms_provider_health (provider_key, last_webhook_at) values ('sendozi', now())`); await run(); expect(await kinds()).toEqual([])
  })
  it('refused reports are counted by the hour, alert at five, and closing the alert starts the count again', async () => {
    const refuse = (k) => h.q(`select sms_count_problem('webhook_refused', 'sendozi') from generate_series(1, $1)`, [k])
    await refuse(4); await run(); expect(await kinds()).toEqual([]); await refuse(1); await run(); const a = (await open())['delivery:refused:sendozi']; expect(a).toMatchObject({ severity: 'warning', provider_key: 'sendozi' })
    await refuse(500); expect(Number((await h.one('select count(*) c from sms_monitor_counters')).c)).toBeLessThanOrEqual(2) // a flood adds to a number, not to a table
    await act(a.id, 'resolve'); await run(); expect(await kinds()).toEqual([]); await refuse(5); await run(); expect(await kinds()).toEqual(['webhooks_refused'])
  })
  it('reports that could not be recorded, that match nothing, and lookups that fail', async () => {
    await h.q(`select sms_count_problem('webhook_not_recorded', 'sendozi', 'timeout') from generate_series(1, 3)`)
    await h.q(`insert into sms_delivery_events (provider_key, event_id, provider_message_id, raw_status, source, received_at) select 'sendozi', 'e' || i, 'nobody' || i, 'delivered', 'webhook', now() - interval '2 hours' from generate_series(1, 5) i`)
    for (let i = 0; i < 3; i++) await h.q(`select sms_worker_heartbeat('finished', '{"poll_failed":2}')`)
    await run(); expect(await kinds()).toEqual(['lookups_failing', 'reports_unmatched', 'webhooks_not_recorded'])
    await h.q(`select sms_worker_heartbeat('finished', '{"polled":1,"poll_failed":1}')`); await run(); expect(await kinds()).not.toContain('lookups_failing')
  })
  it('a campaign waiting for a decision is linked', async () => {
    const c = await queued(); await h.q(`update sms_campaigns set status = 'needs_reconciliation' where id = $1`, [c.id]); await run(); expect((await open())[`delivery:reconcile:${c.id}`]).toMatchObject({ campaign_id: c.id, severity: 'warning' })
  })
})

describe('wallets and recharges', () => {
  it('a wallet that differs from its ledger is critical, names the business, and cannot be closed while it is true', async () => {
    const b = await h.ready(await h.business(), 5000); await h.q('update sms_wallets set available_kobo = 9000 where business_id = $1', [b.id])
    await run(); const [a] = Object.values(await open()); expect(a).toMatchObject({ kind: 'wallet_mismatch', severity: 'critical', business_id: b.id })
    await expect(act(a.id, 'resolve')).rejects.toThrow(/still there/); expect((await as(ADMIN, 'sms_admin_alerts()')).wallet_mismatches).toBe(1)
    await h.q('update sms_wallets set available_kobo = 5000 where business_id = $1', [b.id]); await act(a.id, 'resolve', 'Balance corrected and checked')
    expect(await h.one('select resolution, resolved_by, resolution_reason from sms_alerts where id = $1', [a.id])).toEqual({ resolution: 'by_hand', resolved_by: ADMIN, resolution_reason: 'Balance corrected and checked' })
    expect(await h.one(`select action, reason from sms_admin_audit order by id desc limit 1`)).toEqual({ action: 'alert_resolve', reason: 'Balance corrected and checked' })
  })
  it('recharges: refund needed, paid but not settled, settled without credit, credited without payment, and left open', async () => {
    const b = await h.ready(await h.business(), 0)
    const recharge = async (status, { credit = false, verified = 'now()', expires = `now() + interval '1 day'` } = {}) => {
      const ref = `ch_sms_mon_${++n}`, r = await h.one(`insert into sms_wallet_recharges (business_id, reference, amount_kobo, credit_kobo, started_by) values ($1,$2,20000,20000,'t') returning id`, [b.id, ref])
      if (status) await unguarded(() => h.q(`insert into payment_intents (reference, application, purpose, business_id, entity_type, entity_id, expected_amount, status, verified_at, settled_at, provider_transaction_id, expires_at) values ($1,'carehub','sms_wallet_recharge',$2,'sms_recharge',$3,20000,$4,${verified},case when $4 = 'settled' then now() end,$1,${expires})`, [ref, b.id, r.id, status]))
      if (credit) { await h.q(`select _sms_wallet_post($1,'recharge',20000,0,$2,null,$3)`, [b.id, `sms:recharge:${ref}`, r.id]); await h.q('update sms_wallet_recharges set credited_at = now() where id = $1', [r.id]) }
    }
    await recharge('settled', { credit: true }); await recharge('verified'); await recharge('pending'); await run(); expect(await kinds()).toEqual([])
    await recharge('needs_refund'); await recharge('verified', { verified: `now() - interval '31 minutes'` }); await recharge('settled'); await recharge(null, { credit: true }); await recharge('pending', { expires: `now() - interval '7 hours'` })
    await run(); expect(await kinds()).toEqual(['credit_without_payment', 'recharge_needs_refund', 'recharge_not_credited', 'recharge_not_settled', 'recharges_unresolved'])
    expect(Object.values(await open()).filter((a) => a.severity === 'critical').length).toBe(4)
    await unguarded(() => db.exec(`delete from payment_intents where reference like 'ch_sms_mon_%'; delete from sms_wallet_transactions where business_id = '${b.id}'; delete from sms_wallet_recharges where business_id = '${b.id}'; update sms_wallets set available_kobo = 0 where business_id = '${b.id}'`))
  })
  it('findings of the payment money checks about SMS recharges are pointed to', async () => {
    await db.exec(`create table reconciliation_findings (subject_id text, severity text, status text)`)
    await h.q(`insert into payment_intents (reference, application, purpose, expected_amount) values ('ch_sms_find_1','carehub','sms_wallet_recharge',100), ('other_find_1','carehub','plan_renewal',100)`)
    await h.q(`insert into reconciliation_findings values ('other_find_1','critical','open')`); await run(); expect(await kinds()).toEqual([])
    await h.q(`insert into reconciliation_findings values ('ch_sms_find_1','critical','open')`); await run(); expect(await kinds()).toEqual(['payment_findings'])
    await db.exec('drop table reconciliation_findings')
  })
  it('a failed wallet operation stays open until a person closes it', async () => {
    await h.q(`select sms_count_problem('wallet_failure', null, 'deadlock detected')`); await h.q(`update sms_monitor_counters set hour = hour - interval '20 days', last_at = now() - interval '20 days'`)
    await run(); const [a] = Object.values(await open()); expect(a).toMatchObject({ kind: 'wallet_failure', severity: 'critical' }); await act(a.id, 'resolve'); await run(); expect(await kinds()).toEqual([])
  })
})

describe('the provider', () => {
  const fails = async (error, attempts = 1) => { const c = await queued(); await h.q(`update sms_batches set last_error = $2, attempts = $3, updated_at = now() where campaign_id = $1 and seq = (select min(seq) from sms_batches where campaign_id = $1)`, [c.id, error, attempts]); await h.q(`insert into sms_provider_health (provider_key, last_error_at, last_error) values ('sendozi', now(), $1) on conflict (provider_key) do update set last_error_at = now(), last_error = $1`, [error]) }
  it.each([['provider_refused_account', 1, 'provider_auth', 'critical'], ['key_missing', 1, 'provider_auth', 'critical'], ['provider_balance', 1, 'provider_balance', 'critical'], ['rate_limited', 3, 'provider_rate', 'warning'], ['rate_limited', 2, null], ['no_connection', 3, 'provider_unavailable', 'warning'], ['http_503', 3, 'provider_unavailable', 'warning'],
    ['internal_error', 5, 'provider_other', 'warning'], ['internal_error', 4, null], ['dnd', 9, null], ['message_policy_violation', 9, null]])('%s after %s tries: %s', async (error, tries, kind, severity) => {
    await live(); await fails(error, tries); await run(); const a = (await open())['provider:sendozi']; expect(a?.kind).toBe(kind ?? undefined); if (kind) expect(a.severity).toBe(severity)
  })
  it('a success closes it; test mode is never critical; closing by hand waits for a new error', async () => {
    await fails('provider_balance'); await run(); expect((await open())['provider:sendozi']).toMatchObject({ severity: 'warning', provider_key: 'sendozi' }); expect((await as(ADMIN, 'sms_admin_alerts()')).providers[0].health).toBe('problem')
    await act((await open())['provider:sendozi'].id, 'resolve'); await run(); expect(await kinds()).toEqual([]); await fails('provider_balance'); await run(); expect(await kinds()).toEqual(['provider_balance'])
    await h.q(`update sms_provider_health set last_success_at = clock_timestamp() + interval '1 second'`); await run(); expect(await kinds()).toEqual([])
  })
})

describe('when the monitoring itself fails', () => {
  it('a check that cannot run is an alert, and the alerts it covers stay open', async () => {
    const b = await h.ready(await h.business(), 5000); await h.q('update sms_wallets set available_kobo = 9000 where business_id = $1', [b.id]); await run()
    await db.exec('alter table sms_wallet_recharges rename to hidden'); expect(await run()).toMatchObject({ ok: false, failed_checks: ['wallet'] }); expect(await kinds()).toEqual(['check_failed', 'wallet_mismatch'])
    await expect(act((await open())['monitor:wallet'].id, 'resolve')).rejects.toThrow(/closes by itself/)
    await db.exec('alter table hidden rename to sms_wallet_recharges'); await run(); expect(await kinds()).toEqual(['wallet_mismatch']); await h.q('update sms_wallets set available_kobo = 5000 where business_id = $1', [b.id])
  })
  it('an e-mail that cannot be queued loses no alert, is shown, and is tried again', async () => {
    await h.q(`update email_event_catalog set enabled = false where event_key = 'sms_ops_alert'`); await answers(500, 500, 500); expect(await run()).toMatchObject({ ok: true, open: 1, emails: 0 }); expect((await as(ADMIN, 'sms_admin_alerts()')).monitor.email_error).toMatch(/switched off/)
    await h.q(`update email_event_catalog set enabled = true where event_key = 'sms_ops_alert'`); await run(); expect((await mails()).length).toBe(2); expect((await as(ADMIN, 'sms_admin_alerts()')).monitor.email_error).toBe(null)
  })
  it('many problems at once are one e-mail that fits', async () => {
    await answers(500, 500, 500); for (let i = 0; i < 12; i++) { const c = await queued(); await h.q(`update sms_campaigns set status = 'needs_reconciliation' where id = $1`, [c.id]) }
    await run(); const sent = await mails(); expect(sent.length).toBe(2); expect(sent[0].payload).toMatchObject({ critical_count: '1', warning_count: '12', more_count: '3' }); expect(sent[0].payload.lines.length).toBeLessThanOrEqual(4000); expect(sent[0].payload.lines).toMatch(/^Critical: /)
  })
})

describe('who may see and change alerts', () => {
  it('only a platform administrator, with a reason, and never directly', async () => {
    const b = await h.ready(await h.business()); await answers(500, 500, 500); await run(); const id = (await open())['worker:endpoint'].id
    for (const call of ['sms_admin_alerts()', 'sms_admin_check_now()', `sms_admin_alert_action('${id}','acknowledge','Because I want to')`, `sms_admin_campaign('${id}')`]) await expect(as(b.email, call), call).rejects.toThrow(/Platform admin access required/)
    for (const call of ['sms_monitor_run()', `sms_worker_heartbeat('started')`, `sms_count_problem('wallet_failure')`, 'sms_tick()', '(select count(*) from sms_alerts)', '(select count(*) from sms_worker_state)']) await expect(as(ADMIN, call), call).rejects.toThrow(/permission denied/)
    await expect(act(id, 'acknowledge', 'short')).rejects.toThrow(/at least 10/); await expect(act(id, 'delete')).rejects.toThrow(/Unknown action/); expect((await open())['worker:endpoint'].status).toBe('active')
    await act(id, 'acknowledge'); await expect(act(id, 'acknowledge')).rejects.toThrow(/already/)
    await db.exec('set role service_role'); try { for (const sql of [`update sms_alerts set status = 'resolved'`, 'delete from sms_alerts', 'delete from sms_monitor_counters', 'update sms_worker_state set failed_runs = 0']) await expect(db.query(sql), sql).rejects.toThrow(/permission denied/) } finally { await db.exec('reset role') }
    expect(await as(ADMIN, 'sms_admin_check_now()')).toMatchObject({ ok: true })
  })
  it('keeps names, numbers and message text out of the stored alert and the e-mail', async () => {
    const c = await queued(); await h.q(`update sms_campaigns set status = 'needs_reconciliation' where id = $1`, [c.id]); await run()
    expect(JSON.stringify([await h.q('select * from sms_alerts'), await mails()])).not.toMatch(/\+234|080|Hello there|Test campaign|Hope Pharmacy/)
  })
})
