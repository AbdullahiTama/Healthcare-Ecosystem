// @vitest-environment node
// Bulk SMS part 1: customers, groups, consent, suppression, imports, sender IDs and who may touch them.
import { describe, it, expect, beforeAll } from 'vitest'
import { createSmsDatabase, helpers, SMS_MIGRATIONS } from './smsHarness.js'

let db, h
const as = async (email, fn) => {
  await db.query(`select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000aa', false), set_config('request.jwt.claim.email', $1, false)`, [email])
  await db.exec('set role authenticated')
  try { return await fn() } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.email', '', false)`) }
}
const rpc = async (email, sql, p) => as(email, async () => Object.values((await db.query(`select ${sql}`, p)).rows[0])[0])
const preview = (email, b, segment, purpose = 'marketing', search = null) => rpc(email, 'sms_audience_preview($1,$2,$3,$4)', [b.id, JSON.stringify(segment), purpose, search])

beforeAll(async () => { db = await createSmsDatabase(); h = helpers((s, p) => db.query(s, p)) }, 240_000)

describe('phone numbers', () => {
  it.each([['08012345678', '+2348012345678'], ['8012345678', '+2348012345678'], ['2348012345678', '+2348012345678'], ['+234 801 234 5678', '+2348012345678'], ['0703-123-4567', '+2347031234567'], ['+23408012345678', '+2348012345678'],
    ['0123456789', null], ['080123456', null], ['+447911123456', null], ['080123456789', null], ['06012345678', null], ['', null], [null, null], ['call me', null]])('%s -> %s', async (raw, out) => {
    expect((await h.one('select sms_normalize_phone($1) r', [raw])).r).toBe(out)
  })
})

describe('the audience', () => {
  it('counts eligible, duplicate, missing, invalid, suppressed and no-consent people, and never another business', async () => {
    const b = await h.business(), other = await h.business({ name: 'Other' })
    const ada = await h.client(b, { name: 'Ada Obi', phone: '08030000001' })
    const twin = await h.client(b, { name: 'Zed Twin', phone: '+2348030000001' })
    const none = await h.client(b, { name: 'No Phone', phone: '' })
    await h.client(b, { name: 'Bad Phone', phone: '12345' })
    const out = await h.client(b, { name: 'Opted Out', phone: '08030000002' })
    await h.client(b, { name: 'Silent', phone: '08030000003' })
    const foreign = await h.client(other, { name: 'Foreign', phone: '08030000009' })
    await h.consent(b, [ada, twin, none, out]); await h.consent(other, [foreign])
    await rpc(b.email, "sms_suppress($1,'08030000002','marketing','Asked us')", [b.id])
    const v = await preview(b.email, b, { type: 'all' })
    expect(v.counts).toEqual({ matched: 6, eligible: 1, duplicate: 1, missing_phone: 1, invalid_phone: 1, suppressed: 1, no_consent: 1 })
    expect(JSON.stringify(v)).not.toContain('Foreign')
    expect((await preview(b.email, b, { type: 'all' }, 'marketing', 'ada')).rows.map((r) => r.full_name)).toEqual(['Ada Obi'])
    expect((await preview(b.email, b, { type: 'all' }, 'marketing', '0000003')).rows.map((r) => r.full_name)).toEqual(['Silent'])
    expect((await preview(b.email, b, { type: 'all', exclude_ids: [ada] })).counts.matched).toBe(5)
    // naming another business's client selects nobody
    expect((await preview(b.email, b, { type: 'selected', client_ids: [foreign] })).counts.matched).toBe(0)
    await expect(preview(b.email, other, { type: 'all' })).rejects.toThrow(/role does not allow/)
  })

  it('finds groups, appointments, balances, inactive customers and recorded refill dates', async () => {
    const b = await h.business()
    const [a, c, d] = [await h.client(b, { name: 'A', created: '2020-01-01' }), await h.client(b, { name: 'C', created: '2020-01-01' }), await h.client(b, { name: 'D' })]
    for (const p of ['marketing', 'service', 'billing', 'health']) await h.consent(b, [a, c, d], p)
    const g = await rpc(b.email, "sms_save_group($1,null,'VIP')", [b.id])
    await rpc(b.email, 'sms_set_group_members($1,$2,$3,true)', [b.id, g, [a, c]])
    expect((await preview(b.email, b, { type: 'group', group_id: g })).counts.eligible).toBe(2)
    await h.q(`insert into sales (business_id, client_id, created_at) values ($1,$2,now())`, [b.id, a])
    expect((await preview(b.email, b, { type: 'inactive', days: 90 })).rows.map((r) => r.full_name)).toEqual(['C'])
    await h.q(`insert into appointments (business_id, client_id, client_name, date, time, status) values
      ($1,$2,'A',to_char(now()+interval '2 days','YYYY-MM-DD'),'10:00','confirmed'), ($1,$3,'C',to_char(now()-interval '2 days','YYYY-MM-DD'),'10:00','confirmed'),
      ($1,$4,'D',to_char(now()-interval '2 days','YYYY-MM-DD'),'10:00','completed')`, [b.id, a, c, d])
    expect((await preview(b.email, b, { type: 'upcoming_appointments', days: 7 }, 'appointment')).rows.map((r) => r.full_name)).toEqual(['A'])
    expect((await preview(b.email, b, { type: 'missed_appointments', days: 7 }, 'appointment')).rows.map((r) => r.full_name)).toEqual(['C'])
    await h.q(`insert into debts (business_id, client_id, direction, status, balance) values ($1,$2,'owes_us','pending',500), ($1,$3,'we_owe','pending',500), ($1,$3,'owes_us','paid',0)`, [b.id, a, c])
    expect((await preview(b.email, b, { type: 'outstanding_balance' }, 'billing')).rows.map((r) => r.full_name)).toEqual(['A'])
    await rpc(b.email, 'sms_set_refill_date($1,$2,(current_date + 3))', [b.id, [d]])
    expect((await preview(b.email, b, { type: 'refill_due', days: 7 }, 'health')).rows.map((r) => r.full_name)).toEqual(['D'])
  })

  it('a promotion cannot be labelled as anything else to reach everyone', async () => {
    const b = await h.business()
    for (const p of ['service', 'appointment', 'billing', 'health']) await expect(preview(b.email, b, { type: 'all' }, p)).rejects.toThrow(/cannot be sent to this group/)
    await expect(preview(b.email, b, { type: 'refill_due' }, 'marketing')).rejects.toThrow(/cannot be sent to this group/)
  })
})

describe('consent', () => {
  it('is per purpose, withdrawable, append-only, and a hospital yes covers care messages only', async () => {
    const b = await h.business(); const c = await h.client(b)
    const elig = async (p) => (await h.one('select _sms_eligibility($1, sms_normalize_phone(phone), id, $3) r from clients where id = $2', [b.id, c, p])).r
    expect(await elig('marketing')).toBe('no_consent')
    await rpc(b.email, "sms_record_consent($1,$2,null,'marketing','granted','in_person','Asked at the counter')", [b.id, [c]])
    expect([await elig('marketing'), await elig('billing'), await elig('health')]).toEqual(['eligible', 'no_consent', 'no_consent'])
    await rpc(b.email, "sms_record_consent($1,$2,null,'marketing','withdrawn','phone_call','Called to stop')", [b.id, [c]])
    expect(await elig('marketing')).toBe('no_consent')
    await h.q(`insert into hospital_contact_consents (business_id, client_id, channel, granted) values ($1,$2,'sms',true)`, [b.id, c])
    expect([await elig('appointment'), await elig('marketing'), await elig('health')]).toEqual(['eligible', 'no_consent', 'no_consent'])
    await h.q(`insert into hospital_contact_consents (business_id, client_id, channel, granted) values ($1,$2,'sms',false)`, [b.id, c])
    expect(await elig('appointment')).toBe('suppressed')
    await expect(db.query('update sms_consents set status = $1', ['granted'])).rejects.toThrow(/append-only/)
    await expect(db.query('delete from sms_consents')).rejects.toThrow(/append-only/)
  })

  it('do-not-contact always wins, and lifting a suppression does not restore consent', async () => {
    const b = await h.business(); const c = await h.client(b, { phone: '08031112222' })
    await h.consent(b, [c])
    await h.q('insert into hospital_contact_preferences values ($1,$2,true)', [b.id, c])
    expect((await preview(b.email, b, { type: 'all' })).counts.suppressed).toBe(1)
    await h.q('delete from hospital_contact_preferences where client_id = $1', [c])
    await h.q(`insert into sms_opt_out_links values ('tokentoken12', $1, '+2348031112222')`, [b.id])
    const r = (await h.one(`select sms_opt_out('tokentoken12','all') r`)).r
    expect(r).toMatchObject({ found: true, business: 'Hope Pharmacy', phone: '+234803•••222', opted_out: ['all'] })
    await h.one(`select sms_opt_out('tokentoken12','all') r`)
    expect(Number((await h.one(`select count(*) n from sms_consents where business_id = $1 and method = 'opt_out_link'`, [b.id])).n)).toBe(4)
    const s = (await h.one('select id from sms_suppressions where business_id = $1', [b.id])).id
    await rpc(b.email, "sms_lift_suppression($1,$2,'They asked in person today')", [b.id, s])
    expect((await preview(b.email, b, { type: 'all' })).counts.no_consent).toBe(1)
    expect((await h.one(`select sms_opt_out('unknowntoken') r`)).r).toEqual({ found: false })
  })
})

describe('importing contacts', () => {
  it('never touches customers, reports every row, and records consent only with evidence', async () => {
    const b = await h.business()
    const c = await h.client(b, { name: 'Existing Name', phone: '08040000001' })
    const rows = [{ name: 'Changed Name', phone: '08040000001', marketing_consent: true }, { name: 'New One', phone: '08040000002', marketing_consent: true }, { name: 'New Two', phone: '8040000003' },
      { name: 'Again', phone: '+2348040000002' }, { name: 'Bad', phone: '123' }, { name: '', phone: '08040000009' }]
    const id = h.uid()
    const run = () => rpc(b.email, "sms_import_contacts($1,$2,'list.csv','Loyalty card sign-ups','written_form',$3)", [b.id, id, JSON.stringify(rows)])
    const r = await run()
    expect(r).toMatchObject({ rows_received: 6, rows_added: 2, rows_existing_customer: 1, rows_duplicate: 1, rows_invalid: 2, consents_recorded: 2, imported_by: b.email })
    expect(await run()).toMatchObject({ rows_added: 2 }) // the same import again adds nothing
    expect(Number((await h.one('select count(*) n from sms_contacts where business_id = $1', [b.id])).n)).toBe(2)
    expect((await h.one('select full_name from clients where id = $1', [c])).full_name).toBe('Existing Name')
    const v = await preview(b.email, b, { type: 'imported', import_id: id })
    expect(v.counts).toMatchObject({ matched: 2, eligible: 1, no_consent: 1 })
    // no declared method: no consent at all
    const r2 = await rpc(b.email, "sms_import_contacts($1,$2,'x.csv','Bought from nowhere',null,$3)", [b.id, h.uid(), JSON.stringify([{ name: 'Z', phone: '08040000077', marketing_consent: true }])])
    expect(r2.consents_recorded).toBe(0)
  })
})

describe('permissions', () => {
  it('each switch opens only its own door', async () => {
    const b = await h.business(); const c = await h.client(b)
    const viewer = await h.staff(b, { canViewSms: true }), sender = await h.staff(b, { canSendSms: true }), nobody = await h.staff(b, {})
    await expect(rpc(nobody, 'sms_dashboard($1)', [b.id])).rejects.toThrow(/role does not allow/)
    expect(await rpc(viewer, 'sms_dashboard($1)', [b.id])).toMatchObject({ accepted: 0, available_kobo: 0, recent: [] })
    await expect(preview(viewer, b, { type: 'all' })).rejects.toThrow(/role does not allow/)
    await expect(rpc(sender, "sms_suppress($1,'08011112222','all','x')", [b.id])).rejects.toThrow(/role does not allow/)
    await expect(preview(sender, b, { type: 'refill_due' }, 'health')).rejects.toThrow(/role does not allow/)
    await expect(preview(sender, b, { type: 'outstanding_balance' }, 'billing')).rejects.toThrow(/customer balances/)
    await expect(rpc(sender, 'sms_set_refill_date($1,$2,current_date)', [b.id, [c]])).rejects.toThrow(/role does not allow/)
    expect(await rpc(sender, "sms_can($1,'canViewSms')", [b.id])).toBe(true)
  })

  it('no table is readable by a browser, and internal functions cannot be called', async () => {
    const b = await h.business()
    const tables = (await h.q(`select tablename from pg_tables where schemaname = 'public' and (tablename like 'sms\\_%' or tablename in ('client_groups','client_group_members','client_refill_dates'))`)).map((r) => r.tablename)
    expect(tables.length).toBeGreaterThanOrEqual(22)
    for (const t of tables) await expect(as(b.email, () => db.query(`select 1 from ${t}`)), t).rejects.toThrow(/permission denied/)
    expect(Number((await h.one(`select count(*) n from pg_class where relname like 'sms\\_%' and relkind = 'r' and not relrowsecurity`)).n)).toBe(0)
    const open = (await h.q(`select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like '\\_sms\\_%' or p.proname in ('_settle_sms_recharge','sms_confirm_campaign','sms_claim_batches','sms_begin_batch','sms_finish_batch','sms_record_delivery','sms_poll_due','sms_match_reports','sms_start_recharge','sms_opt_out','sms_tick','sms_wallet_mismatches')) and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))`)).map((r) => r.proname)
    expect(open).toEqual([])
    const anon = (await h.q(`select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'sms\\_%' and has_function_privilege('anon', p.oid, 'execute')`)).map((r) => r.proname)
    expect(anon).toEqual([])
  })

  it('every migration can be run again', async () => { for (const sql of SMS_MIGRATIONS) await db.exec(sql) }, 60_000)
})

describe('sender IDs', () => {
  it('a business can ask but never approve', async () => {
    const b = await h.business()
    const id = await rpc(b.email, "sms_request_sender($1,'Hope Pharm','promotional','Offers for our customers',false)", [b.id])
    await rpc(b.email, 'sms_submit_sender($1,$2)', [b.id, id])
    expect((await rpc(b.email, 'sms_sender_list($1)', [b.id]))[0]).toMatchObject({ status: 'submitted', usable: false })
    await expect(rpc(b.email, "sms_request_sender($1,'HOPE PHARM','promotional','Offers for our customers',true)", [b.id])).rejects.toThrow(/already have a request/)
    await expect(rpc(b.email, "sms_request_sender($1,'12345','promotional','Offers for our customers',true)", [b.id])).rejects.toThrow(/3 to 11/)
    await expect(rpc(b.email, "sms_admin_decide_sender($1,'{\"status\":\"approved\",\"provider_key\":\"sendozi\"}','because I want to')", [id])).rejects.toThrow(/Platform admin/)
  })
})
