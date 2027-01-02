// @vitest-environment node
// Automatic access, the few campaigns that wait for a person, saved messages, permission for an audience, and usage (carehub_20270463).
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import { UNIFIED, createSmsDatabase, helpers, draftAndConfirm, M } from './smsHarness.js'

let db, h
const ADMIN = 'admin@platform.test', WHY = 'Checked with the business by phone'
const as = async (email, sql, p) => {
  await db.query(`select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000aa', false), set_config('request.jwt.claim.email', $1, false)`, [email])
  await db.exec('set role authenticated')
  try { return Object.values((await db.query(`select ${sql}`, p)).rows[0])[0] } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.email', '', false)`) }
}
const status = (b, s) => h.q('update businesses set status = $2 where id = $1', [b.id, s])
const camp = (id) => h.one('select * from sms_campaigns where id = $1', [id])
const claim = async () => (await h.one(`select sms_claim_batches('w', 20, true) r`)).r
const live = (on) => h.q(`update sms_providers set status = $1, approval_reference = 'TEST-REF', approved_at = now() where key = 'sendozi'`, [on ? 'live' : 'sandbox'])
const settings = (sql) => h.q(`update sms_platform_settings set ${sql}`)
// Nobody touched a list, a switch or a record for this business: it only exists, with a wallet and the sender CareHub shares.
const newcomer = async (over = {}, people = 2, kobo = 100_000) => {
  const b = await h.business(over); const ids = []
  for (let i = 0; i < people; i++) ids.push(await h.client(b))
  if (people) await h.consent(b, ids)
  b.sender = { ...shared }
  if (kobo) await h.q(`select _sms_wallet_post($1,'adjustment',$2,0,$3,null,null,null,'test','Opening test balance')`, [b.id, kobo, `seed_${b.id}`])
  return { b, ids }
}
const options = (b, who = b.email) => as(who, 'sms_compose_options($1)', [b.id])
let shared

beforeAll(async () => {
  db = await createSmsDatabase(); h = helpers((s, p) => db.query(s, p), 9)
  await h.openPlatform(); await settings('pilot_only = true'); await live(true) // as production: a live provider, and the old list still on
  await h.q(`insert into businesses (name, email, is_platform_admin) values ('Platform', $1, true)`, [ADMIN])
  shared = {}
  for (const route of ['promotional', 'transactional']) shared[route] = (await h.one(`insert into sms_sender_ids (sender, route, status, provider_key, approved_at, requested_by) values ('CareHub',$1,'approved','sendozi',now(),'t') returning id`, [route])).id
}, 240_000)
afterEach(async () => {
  expect(await h.q('select * from sms_wallet_mismatches()')).toEqual([])
  await h.q(`update sms_batches set status = 'cancelled' where status in ('queued','leased','submitting')`)
})

describe('access follows the approval of the business', () => {
  it('an approved business sends a routine campaign with no administrator and no list, from confirmation to the provider', async () => {
    const { b, ids } = await newcomer(); const before = await h.q('select id from sms_admin_audit')
    expect(await options(b)).toMatchObject({ access: 'active', problem: null, test_mode: false })
    const c = await draftAndConfirm(h, b, { ids, body: 'We are open on Saturday.' }); expect(c.result).toMatchObject({ ok: true, status: 'queued', review: false })
    const batches = await claim(); expect(batches.flatMap((x) => x.recipients).length).toBe(2); expect((await camp(c.id)).status).toBe('sending')
    expect(await h.q('select id from sms_admin_audit')).toEqual(before) // nobody at CareHub did anything
  })
  it('pending and rejected have none, suspended stops, and approval or restoring gives it back at once', async () => {
    const { b, ids } = await newcomer({ status: 'pending' }); const why = async () => (await draftAndConfirm(h, b, { ids })).result.reason
    for (const [s, access, problem] of [['pending', 'pending', 'business_pending'], ['revoked', 'rejected', 'business_rejected'], ['suspended', 'suspended', 'business_suspended'], ['active', 'active', null]]) {
      await status(b, s); expect(await options(b)).toMatchObject({ access, problem }); if (problem) expect(await why()).toBe(problem)
    }
    expect(await why()).toBeUndefined(); await h.q(`update businesses set plan_expires_at = '2020-01-01' where id = $1`, [b.id]); expect(await options(b)).toMatchObject({ access: 'plan_ended', problem: 'plan_ended' })
  })
  it('a business suspended after confirming is stopped before its next batch, and its money stays held', async () => {
    const { b, ids } = await newcomer(); const c = await draftAndConfirm(h, b, { ids, body: 'Hello' }); await status(b, 'suspended')
    expect(await claim()).toEqual([]); expect(await camp(c.id)).toMatchObject({ status: 'paused', status_reason: 'business_suspended' }); expect((await h.wallet(b)).reserved).toBe(2000)
    await status(b, 'active'); expect(await as(b.email, `sms_campaign_action($1,$2,'resume')`, [b.id, c.id])).toMatchObject({ ok: true }); expect((await claim()).length).toBe(1)
  })
  it.skipIf(UNIFIED)('in test mode only named test businesses send or buy: nobody else is charged for messages that reach no phone', async () => {
    const { b, ids } = await newcomer(); await live(false)
    try {
      expect(await options(b)).toMatchObject({ problem: 'provider_testing' }); expect((await draftAndConfirm(h, b, { ids })).result.reason).toBe('provider_testing')
      const buy = () => h.one(`select sms_start_recharge($1,$2,null,200000,0.1,'Owner')`, [b.id, `ref_${h.uid()}`])
      await expect(buy()).rejects.toThrow(/recharge_disabled/); expect((await as(b.email, 'sms_wallet_view($1)', [b.id])).recharge.enabled).toBe(false)
      await settings(`pilot_business_ids = array['${b.id}']::uuid[]`); await buy(); expect(await options(b)).toMatchObject({ problem: null, test_mode: true })
    } finally { await live(true); await settings(`pilot_business_ids = '{}'`) }
  })
  it('approved businesses can buy, others cannot', async () => {
    const { b } = await newcomer({}, 0, 0); const view = () => as(b.email, 'sms_wallet_view($1)', [b.id]); expect(await view()).toMatchObject({ access: 'active', recharge: { enabled: true }, prices: { promotional: 1000, transactional: 1000 } })
    await status(b, 'suspended'); expect((await view()).recharge.enabled).toBe(false); await expect(h.one(`select sms_start_recharge($1,'ref_s',null,200000,0.1,'Owner')`, [b.id])).rejects.toThrow(/recharge_disabled/)
  })
})

describe('CareHub stops one business\'s SMS', () => {
  it('needs an administrator and a reason, stops sending and buying only, and can be undone', async () => {
    const { b, ids } = await newcomer(), { b: other, ids: theirs } = await newcomer()
    const set = (who, on, why = WHY) => as(who, 'sms_admin_restrict_business($1,$2,$3)', [b.id, on, why])
    await expect(set(b.email, true)).rejects.toThrow(/Platform admin/); await expect(set(ADMIN, true, 'no')).rejects.toThrow(/10 characters/); expect(await options(b)).toMatchObject({ access: 'active' })
    await set(ADMIN, true); await expect(set(ADMIN, true)).rejects.toThrow(/already stopped/)
    expect(await options(b)).toMatchObject({ access: 'restricted', problem: 'sms_restricted' }); expect((await draftAndConfirm(h, b, { ids })).result.reason).toBe('sms_restricted'); expect((await as(b.email, 'sms_wallet_view($1)', [b.id])).recharge.enabled).toBe(false)
    expect((await as(b.email, 'sms_campaign_list($1)', [b.id])).total).toBe(1) // what it did before is still there to read
    expect((await draftAndConfirm(h, other, { ids: theirs })).result.ok).toBe(true)
    const row = (await as(ADMIN, 'sms_admin_wallets()')).rows.find((r) => r.id === b.id); expect(row).toMatchObject({ access: 'restricted', restricted: true, restricted_reason: WHY })
    expect(JSON.stringify(await options(b))).not.toContain(WHY)
    await set(ADMIN, false); expect((await draftAndConfirm(h, b, { ids })).result.ok).toBe(true)
    expect((await h.q(`select action from sms_admin_audit where target = $1 order by id`, [b.id])).map((a) => a.action)).toEqual(['business_sms_stopped', 'business_sms_restored'])
  })
})

describe('campaigns that wait for a person', () => {
  const held = async (body = 'Reply with your PIN to get your refund') => { const x = await newcomer(); const c = await draftAndConfirm(h, x.b, { ids: x.ids, body }); return { ...x, c } }
  it('asking for a secret holds it: paid for, not sent, and the business cannot resume it', async () => {
    const { b, c } = await held(); expect(c.result).toMatchObject({ ok: true, status: 'paused', review: true }); expect(await camp(c.id)).toMatchObject({ status_reason: 'under_review', review_reason: 'asks_for_secret' })
    expect(await claim()).toEqual([]); expect(await as(b.email, `sms_campaign_action($1,$2,'resume')`, [b.id, c.id])).toEqual({ ok: false, reason: 'under_review' }); expect(await h.wallet(b)).toEqual({ available: 98_000, reserved: 2000 })
    await h.q('select sms_monitor_run()'); expect(await h.one(`select kind, severity from sms_alerts where campaign_id = $1 and status <> 'resolved'`, [c.id])).toEqual({ kind: 'held_for_review', severity: 'warning' })
    expect((await as(ADMIN, 'sms_admin_usage(now() - interval \'1 day\', now() + interval \'1 day\')')).held.find((x) => x.id === c.id)).toMatchObject({ body: 'Reply with your PIN to get your refund', review_reason: 'asks_for_secret' })
  })
  it('ordinary words do not', async () => { for (const body of ['Your order is ready. Please confirm your pick up time.', 'We moved. Spin and win on Friday!', 'Share this with a friend: 10% off all vitamins']) { const { c } = await held(body); expect(c.result.status, body).toBe('queued') } })
  it('released by an administrator with a reason it is sent, even days later; refused it gives the money back', async () => {
    const a = await held(), r = await held(); const decide = (who, id, ok, why = WHY) => as(who, 'sms_admin_review_campaign($1,$2,$3)', [id, ok, why])
    await expect(decide(a.b.email, a.c.id, true)).rejects.toThrow(/Platform admin/); await expect(decide(ADMIN, a.c.id, true, 'ok')).rejects.toThrow(/10 characters/); expect((await camp(a.c.id)).status).toBe('paused')
    await h.q(`update sms_campaigns set confirmed_at = now() - interval '3 days' where id = $1`, [a.c.id])
    expect(await decide(ADMIN, a.c.id, true)).toMatchObject({ status: 'queued' }); await expect(decide(ADMIN, a.c.id, false)).rejects.toThrow(/no longer waiting/); expect((await claim()).length).toBe(1); expect(await camp(a.c.id)).toMatchObject({ status: 'sending', reviewed_by: ADMIN })
    expect(await decide(ADMIN, r.c.id, false)).toMatchObject({ status: 'cancelled' }); expect(await camp(r.c.id)).toMatchObject({ status_reason: 'refused_by_carehub', reserved_kobo: 0 }); expect(await h.wallet(r.b)).toEqual({ available: 100_000, reserved: 0 })
  })
  it('the business can cancel it, or change it and go through the same checks again', async () => {
    const a = await held(), e = await held(); const act = (x, what) => as(x.b.email, 'sms_campaign_action($1,$2,$3)', [x.b.id, x.c.id, what])
    expect(await act(a, 'cancel')).toMatchObject({ status: 'cancelled' }); expect((await h.wallet(a.b)).reserved).toBe(0); await act(e, 'edit'); expect(await camp(e.c.id)).toMatchObject({ status: 'draft', review_reason: null })
    const v = (await camp(e.c.id)).version, again = () => h.one('select sms_confirm_campaign($1,$2,null,$3,$4,2000) r', [e.c.id, v, 'Test', JSON.stringify(e.c.rows)]).then((x) => x.r)
    expect(await again()).toMatchObject({ status: 'paused', review: true })
  })
  it('an unusual day, and a business whose messages mostly fail', async () => {
    const { b, ids } = await newcomer({}, 3); await h.q(`insert into sms_campaigns (business_id, title, purpose, status, recipient_count, confirmed_at, created_by) values ($1,'Big','marketing','completed',9998,now() - interval '2 hours','t')`, [b.id])
    expect((await draftAndConfirm(h, b, { ids: ids.slice(0, 2) })).result.status).toBe('queued'); await draftAndConfirm(h, b, { ids }); expect((await h.one(`select review_reason r from sms_campaigns where business_id = $1 and recipient_count = 3`, [b.id])).r).toBe('unusual_volume')
    const f = await newcomer(); const c = await draftAndConfirm(h, f.b, { ids: f.ids }); const r = await h.one('select batch_id, price_id from sms_recipients where campaign_id = $1 limit 1', [c.id])
    const add = (n, s, reason, at) => h.q(`insert into sms_recipients (campaign_id, business_id, batch_id, phone, body, encoding, segments, price_id, unit_price_kobo, cost_kobo, status, reason) select $1,$2,$3,'+23470' || ($6::int + g),'x','gsm7',1,$4,1000,1000,$5,$7 from generate_series(1,$8) g`, [c.id, f.b.id, r.batch_id, r.price_id, s, at, reason, n])
    const reason = async () => (await h.one(`select _sms_review_reason($1,'Hello',2) r`, [f.b.id])).r
    await add(80, 'delivered', null, 10_000_000); await add(300, 'failed', 'retry_limit', 20_000_000); expect(await reason()).toBeNull() // the provider's fault, not the business's
    await add(119, 'failed', 'invalid_recipient', 30_000_000); expect(await reason()).toBeNull(); await add(1, 'failed', 'invalid_recipient', 40_000_000); expect(await reason()).toBe('many_failures')
  })
})

describe('saved messages', () => {
  it('belong to one business and to people who may send', async () => {
    const { b } = await newcomer({}, 0, 0), { b: other } = await newcomer({}, 0, 0); const viewer = await h.staff(b, { canViewSms: true }), sender = await h.staff(b, { canSendSms: true }); const id = h.uid()
    const save = (who, biz, tid, name, body) => as(who, 'sms_save_template($1,$2,$3,$4)', [biz.id, tid, name, body])
    await expect(save(viewer, b, id, 'Open', 'We are open')).rejects.toThrow(/does not allow/); await save(sender, b, id, 'Open', 'We are open'); await save(sender, b, id, 'Open', 'We are open today'); await expect(save(sender, b, h.uid(), ' open ', 'x')).rejects.toThrow(/already exists/); await expect(save(sender, b, h.uid(), '', 'x')).rejects.toThrow(/2 to 60/)
    expect((await options(b, sender)).templates).toEqual([{ id, name: 'Open', body: 'We are open today' }]); expect((await options(b, viewer)).templates).toEqual([]); expect((await options(other)).templates).toEqual([])
    await expect(save(other.email, other, id, 'Mine', 'Changed')).rejects.toThrow(/not found/); await expect(as(other.email, 'sms_delete_template($1,$2)', [other.id, id])).rejects.toThrow(/not found/); await expect(as(other.email, 'sms_delete_template($1,$2)', [b.id, id])).rejects.toThrow(/does not allow/)
    await as(sender, 'sms_delete_template($1,$2)', [b.id, id]); expect((await options(b)).templates).toEqual([])
  })
})

describe('recording permission for an audience', () => {
  const record = (who, b, { segment = { type: 'all' }, purpose = 'marketing', method = 'written_form', source = 'Registration forms, front desk', on = '2026-12-01' } = {}) => as(who, 'sms_record_consent_for($1,$2,$3,$4,$5,$6)', [b.id, JSON.stringify(segment), purpose, method, source, on])
  it('covers only people with no answer on record, never someone who withdrew or opted out, and keeps the evidence', async () => {
    const { b } = await newcomer({}, 0, 0); const [yes, asked, left, out] = [await h.client(b), await h.client(b), await h.client(b), await h.client(b)]; await h.client(b, { phone: '12' })
    await h.consent(b, [yes, left]); await h.consent(b, [left], 'marketing', 'withdrawn'); await h.q(`insert into sms_suppressions (business_id, phone, scope, source, created_by) select business_id, sms_normalize_phone(phone), 'all', 'staff', 't' from clients where id = $1`, [out])
    expect(await record(b.email, b)).toEqual({ recorded: 1, skipped: 1 }); expect(await record(b.email, b)).toEqual({ recorded: 0, skipped: 1 })
    expect(await h.one(`select method, source, obtained_on::text, recorded_by, purpose from sms_consents where client_id = $1`, [asked])).toEqual({ method: 'written_form', source: 'Registration forms, front desk', obtained_on: '2026-12-01', recorded_by: b.email, purpose: 'marketing' })
    const who = (await h.q(`select client_id from _sms_audience($1,'{"type":"all"}','marketing') where status = 'eligible'`, [b.id])).map((r) => r.client_id).sort(); expect(who).toEqual([yes, asked].sort())
    expect((await h.one(`select metadata m from audit_log where branch_id = $1 and action = 'sms.consent_recorded_for_audience' order by created_at limit 1`, [b.id])).m).toMatchObject({ recorded: 1, segment: 'all' })
  })
  it('needs the right role, the right business, a method, a source and a past date', async () => {
    const { b } = await newcomer({}, 0, 0), { b: other } = await newcomer({}, 0, 0); await h.client(b); const sender = await h.staff(b, { canSendSms: true })
    await expect(record(sender, b)).rejects.toThrow(/does not allow/); await expect(record(other.email, b)).rejects.toThrow(/does not allow/); await expect(record(b.email, b, { method: 'staff_request' })).rejects.toThrow(/how these people/); await expect(record(b.email, b, { source: 'form' })).rejects.toThrow(/10 characters/)
    await expect(record(b.email, b, { on: '2099-01-01' })).rejects.toThrow(/future/); await expect(record(b.email, b, { purpose: 'service' })).rejects.toThrow(/cannot be sent/); expect(Number((await h.one('select count(*) n from sms_consents where business_id = $1', [b.id])).n)).toBe(0)
    const contacts = await h.staff(b, { canManageSmsContacts: true }); await expect(record(contacts, b, { segment: { type: 'refill_due' }, purpose: 'health' })).rejects.toThrow(/does not allow/); expect(await record(contacts, b)).toMatchObject({ recorded: 1 })
  })
})

describe('choosing a list that was just uploaded', () => {
  it('finds customers and contacts of this business only, and the whole list is one audience', async () => {
    const { b } = await newcomer({}, 0, 0), { b: other } = await newcomer({}, 0, 0); const known = await h.client(b, { phone: '08031112222' }); await h.client(other, { phone: '08031112223' }); await h.client(b, { phone: '08031119999' })
    await as(b.email, 'sms_import_contacts($1,$2,$3,$4,null,$5)', [b.id, h.uid(), 'x.csv', 'Front desk register', JSON.stringify([{ name: 'Ada', phone: '08031112222' }, { name: 'New', phone: '+2348031112224' }])])
    const found = await as(b.email, 'sms_people_by_phone($1,$2)', [b.id, JSON.stringify(['08031112222', '08031112223', '08031112224', 'bad'])]); expect(found.client_ids).toEqual([known]); expect(found.contact_ids).toHaveLength(1)
    expect((await h.q(`select status from _sms_audience($1,$2,'marketing')`, [b.id, JSON.stringify({ type: 'selected', ...found })])).length).toBe(2)
    const viewer = await h.staff(b, { canViewSms: true }); for (const who of [viewer, other.email]) await expect(as(who, 'sms_people_by_phone($1,$2)', [b.id, '[]'])).rejects.toThrow(/does not allow/)
  })
})

describe('usage, and who may see it', () => {
  it('counts messages, money and businesses for the period, and is for administrators', async () => {
    const use = () => as(ADMIN, `sms_admin_usage(now() - interval '1 day', now() + interval '1 day')`); const before = await use(); const { b, ids } = await newcomer(); const c = await draftAndConfirm(h, b, { ids })
    for (const x of await claim()) { await h.q('select sms_begin_batch($1,$2)', [x.batch_id, x.token]); await h.q('select sms_finish_batch($1,$2,$3)', [x.batch_id, x.token, JSON.stringify(x.recipients.map((r) => ({ recipient_id: r.id, outcome: 'accepted', provider_message_id: `u_${r.id}` })))]) }
    const first = (await h.one(`select provider_message_id m from sms_recipients where campaign_id = $1 limit 1`, [c.id])).m; await h.q(`update sms_recipients set status = 'rejected' where campaign_id = $1 and provider_message_id <> $2`, [c.id, first]); expect((await as(b.email, `sms_campaign_detail($1,$2,'undelivered')`, [b.id, c.id])).found).toBe(1); await h.q(`update sms_recipients set status = 'accepted' where campaign_id = $1`, [c.id])
    await h.q(`select sms_record_delivery('sendozi','ev_usage',$1,'delivered','delivered',null,now(),'webhook')`, [first])
    const after = await use(); expect({ messages: after.messages - before.messages, delivered: after.delivered - before.delivered, revenue: after.revenue_kobo - before.revenue_kobo, active: after.active_businesses - before.active_businesses }).toEqual({ messages: 2, delivered: 1, revenue: 2000, active: 1 })
    expect(after.businesses.find((x) => x.id === b.id)).toMatchObject({ messages: 2, delivered: 1, paid_kobo: 2000 }); expect(after.providers[0]).toMatchObject({ id: 'sendozi' })
    expect((await as(ADMIN, 'sms_admin_wallets($1)', ['Hope'])).rows.find((x) => x.id === b.id)).toMatchObject({ sent_30_days: 2, access: 'active' })
    for (const s of ['sms_admin_usage(now(), now())', 'sms_admin_wallets()', `sms_admin_review_campaign('${c.id}', true, '${WHY}')`]) await expect(as(b.email, s)).rejects.toThrow(/Platform admin/)
  })
  it('the new tables and inner functions are closed to the browser', async () => {
    for (const t of ['sms_templates', 'sms_business_restrictions']) await expect(as(ADMIN, `(select count(*) from ${t})`)).rejects.toThrow(/permission denied/)
    for (const f of [`_sms_access('${h.uid()}')`, `_sms_can_buy('${h.uid()}')`, `_sms_review_reason('${h.uid()}','x',1)`]) await expect(as(ADMIN, f)).rejects.toThrow(/permission denied/)
    expect(await h.q(`select proname from pg_proc where pronamespace = 'public'::regnamespace and proname like '%sms%' and has_function_privilege('anon', oid, 'execute')`)).toEqual([])
  })
  it('the limit that holds an unusual day is a setting, and the migration can run again', async () => {
    await as(ADMIN, `sms_admin_save_settings('{"review_daily_messages": 500}', $1)`, [WHY]); await db.exec(M('carehub_20270463_sms_automatic_access')); expect((await h.one('select review_daily_messages n from sms_platform_settings')).n).toBe(500); await settings('review_daily_messages = 10000')
  })
})
