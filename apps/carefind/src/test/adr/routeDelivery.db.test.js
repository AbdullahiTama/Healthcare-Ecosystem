// @vitest-environment node
// carehub_20270422_adr_route_delivery on PGlite, on top of the real ADR migrations (as facilityCompanyRouting.db.test.js).
// Covers the brief's pharmacovigilance tests: a registered company is associated and alerted (B1–B3); a company typed
// by hand keeps its name exactly, is never matched to a registered one, and waits for a reviewer with an optional
// contact only reviewers read (B4–B6); a failed alert is never shown as delivered, is listed for reviewers and can be
// retried without alerting anyone twice (B7); earlier reports stay readable and nothing widens access (B8).
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 300000 })
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const M = (name) => read(`../../../../../supabase/migrations/${name}.sql`)
const BEFORE = [
  'carehub_20260810_recursive_business_ids', 'carehub_20260816_adr_reports_basic',
  'carehub_20260818_adr_reports_phase1', 'carehub_20260818_adr_phase2_hospital',
  'carehub_20260818_adr_phase2_reports_analytics', 'carehub_20260818_adr_phase2_visibility',
  'carehub_20260818_adr_phase2_events', 'carehub_20260819_adr_fix_returning_rls',
  'carehub_20261102_adr_routing_foundation', 'carehub_20261103_adr_public_access',
  'carehub_20261104_adr_icsr_hardening', 'carehub_20261105_adr_pv_tracker',
  'carehub_20261106_adr_source_governance', 'carehub_20261107_adr_analytics_access',
  'carehub_20261108_adr_deadline_rules', 'carehub_20261109_adr_trigger_execute_hardening',
  'carehub_20261110_adr_delete_guards', 'carehub_20261111_adr_public_single_company',
  'carehub_20261112_adr_notify_party', 'carehub_20261113_adr_route_write_guard',
  'carehub_20261114_adr_route_review', 'carehub_20261203_adr_route_change_selection',
  'carehub_20261206_adr_auto_route_verified_selections', 'carehub_20270130_adr_facility_company_routing',
]
const MIGRATION = 'carehub_20270422_adr_route_delivery'

const FAC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' // reporting pharmacy
const MGR_A = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' // its manager (submitter chain)
const OUTSIDER = '22222222-2222-4222-8222-222222222222'
const IMP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' // eligible importer
const IMP_MGR = '12121212-1212-4121-8121-121212121212'
const ADMIN_BIZ = 'ffffffff-ffff-4fff-8fff-ffffffffffff'

const asFacility = { sub: MGR_A, email: 'mgr@a.com' }
const asImpManager = { sub: IMP_MGR, email: 'imgr@co.com' }
const asAdmin = { sub: 'ffffffff-0000-4000-8000-000000000000', email: 'admin@x.com' }
const asOutsider = { sub: OUTSIDER, email: 'x@nowhere.com' }

let db
async function act({ sub = '', email = '' }, fn, role = 'authenticated') {
  await db.query('select set_config($1,$2,false)', ['request.jwt.claim.sub', sub])
  await db.query('select set_config($1,$2,false)', ['request.jwt.claim.email', email])
  await db.query(`select set_config('request.jwt.claim.role','${role}',false)`)
  await db.query(`set role ${role}`)
  try { return await fn((s) => db.query(s).then((r) => r.rows)) } finally { await db.query('reset role') }
}
async function refused(who, sql) {
  try { await act(who, (q) => q(sql)) } catch (e) { return e.message }
  throw new Error(`expected a refusal: ${sql}`)
}
const one = async (sql) => (await db.query(sql)).rows[0]
const notifications = async (rep) => (await one(`select count(*)::int c from staff_notifications where kind='adr_case_routed' and link like '%${rep}%'`)).c
const routesOf = async (rep) => (await db.query(`select * from adr_product_company_routes where report_id='${rep}' order by created_at`)).rows
const delivery = async (who, rep) => (await act(who, (q) => q(`select get_adr_route_delivery('${rep}') d`)))[0].d
const routeCall = (rep, prod, kind, biz, cand) =>
  `select create_adr_product_route('${rep}','${prod}','${kind}',${biz ? `'${biz}'` : 'NULL'},${cand ? `'${cand.replace(/'/g, "''")}'` : 'NULL'},NULL) r`

async function facilityDraft() {
  const rep = (await one(`insert into adr_reports (business_id, module_type, status, report_source, created_by_user_id,
      reporter_name, reporter_qualification, reporter_phone, reporter_consent_followup, patient_identifier, patient_gender, patient_age)
    values ('${FAC}', 'community_pharmacy', 'draft', 'business_facility', '${MGR_A}',
      'Pharm A', 'pharmacist', '08010000001', true, 'CD-PATIENT', 'male', 45) returning report_id`)).report_id
  const prod = (await one(`insert into adr_report_products (report_id, product_brand_name, batch_lot_number) values ('${rep}', 'Ampiclox', 'B123') returning product_id`)).product_id
  await db.query(`insert into adr_report_reactions (report_id,reaction_description,severity,outcome,
      seriousness_death,seriousness_life_threatening,seriousness_hospitalization,seriousness_disability,
      seriousness_congenital_anomaly,seriousness_other_medically_important,seriousness_unknown)
    values ('${rep}','Rash','mild','recovered',false,false,false,false,false,false,'{}')`)
  return { rep, prod }
}
const select = async (c, kind, biz = null, cand = null) => (await act(asFacility, (q) => q(routeCall(c.rep, c.prod, kind, biz, cand))))[0].r
async function submit(rep) {
  const out = (await act(asFacility, (q) => q(`select submit_adr_report('${rep}') r`)))[0].r
  expect(out, JSON.stringify(out)).toMatchObject({ valid: true })
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`)
  await db.exec(read('./fixtures/adrTestSchema.sql'))
  for (const m of BEFORE) await db.exec(M(m))
  await db.exec(M(MIGRATION))
  await db.query(`insert into auth.users (id) values ('${MGR_A}'), ('${IMP_MGR}'), ('${OUTSIDER}')`)
  await db.query(`insert into public.businesses (id,email,owner,status,business_type,phone,name,city,state,is_platform_admin) values
    ('${FAC}','owner@a.com','Owner A','active','pharmacy','08010000001','Pharmacy A','Lagos','Lagos',false),
    ('${IMP}','imp@co.com','Importer','active','manufacturer_importer','2','Acme Pharma Ltd','Lagos','Lagos',false),
    ('${ADMIN_BIZ}','admin@x.com','Admin','active','pharmacy','4','Admin','Lagos','Lagos',true)`)
  await db.query(`insert into public.staff (id,business_id,email,status,role,auth_user_id,full_name) values
    ('${MGR_A}','${FAC}','mgr@a.com','active','Manager','${MGR_A}','Manager A'),
    ('${IMP_MGR}','${IMP}','imgr@co.com','active','Regional Manager','${IMP_MGR}','Importer Manager')`)
}, 300000)
afterAll(async () => { await db?.close() })

describe('a registered company (B1–B3)', () => {
  it('is associated with the report, routed at submission and alerted; the reporter sees it delivered', async () => {
    const c = await facilityDraft()
    await select(c, 'verified', IMP)
    expect((await delivery(asFacility, c.rep))[0]).toMatchObject({ selection_kind: 'verified', status: 'pending', delivery: 'awaiting_submission', attempts: 0 })

    await submit(c.rep)
    const [route] = await routesOf(c.rep)
    expect(route).toMatchObject({ status: 'routed', responsible_business_id: IMP })
    const [d] = await delivery(asFacility, c.rep)
    expect(d).toMatchObject({ route_id: route.route_id, status: 'routed', delivery: 'delivered', failed: 0 })
    expect(d.sent).toBeGreaterThan(0)
    expect(d.attempts).toBe(d.sent)
    expect(d.last_attempt_at).toBeTruthy()
    // Counts and a time only: no recipient, no error text.
    expect(Object.keys(d).sort()).toEqual(['attempts', 'contact_provided', 'delivery', 'failed', 'last_attempt_at', 'product_id', 'route_id', 'selection_kind', 'sent', 'status'])
    // The configured recipients are the company's PV Tracker users: its owner and manager.
    const to = (await db.query(`select is_owner, staff_id from staff_notifications where kind='adr_case_routed' and link like '%${c.rep}%' order by is_owner desc`)).rows
    expect(to).toEqual([{ is_owner: true, staff_id: null }, { is_owner: false, staff_id: IMP_MGR }])
    expect((await one(`select count(*)::int c from staff_notifications where kind='adr_case_routed' and link like '%${c.rep}%' and business_id <> '${IMP}'`)).c).toBe(0)
  })
})

describe('a company entered by hand (B4–B6)', () => {
  it('keeps the name exactly as typed, is not matched to a registered company and waits for a reviewer', async () => {
    const c = await facilityDraft()
    const r = await select(c, 'unverified_candidate', null, '  Acme  Pharma (Nig.) ')
    const out = (await act(asFacility, (q) => q(`select set_adr_route_candidate_contact('${r.route_id}', ' Safety@AcmeNig.com ') o`)))[0].o
    expect(out).toEqual({ route_id: r.route_id, contact_provided: true })
    await submit(c.rep)

    const [route] = await routesOf(c.rep)
    expect(route).toMatchObject({ selection_kind: 'unverified_candidate', candidate_name: 'Acme  Pharma (Nig.)', reporter_candidate_name: 'Acme  Pharma (Nig.)', responsible_business_id: null, status: 'pending' })
    expect((await delivery(asFacility, c.rep))[0]).toMatchObject({ delivery: 'awaiting_verification', contact_provided: true, attempts: 0 })
    expect(await notifications(c.rep)).toBe(0)
    // The registered company with a similar name sees nothing.
    expect(await act(asImpManager, (q) => q(`select report_id from adr_pv_case_view where report_id='${c.rep}'`))).toHaveLength(0)

    // Reviewers: the case is in their queue, with the contact beside it.
    expect((await act(asAdmin, (q) => q(`select route_id from list_adr_route_review_queue('open')`))).map((x) => x.route_id)).toContain(r.route_id)
    expect(await act(asAdmin, (q) => q(`select route_id, contact_email from list_adr_candidate_contacts() where route_id='${r.route_id}'`)))
      .toEqual([{ route_id: r.route_id, contact_email: 'safety@acmenig.com' }])
    // The history records that a contact was given, never the address.
    const ev = (await db.query(`select metadata from adr_report_events where report_id='${c.rep}' and event_type='routing_contact_provided'`)).rows
    expect(ev).toEqual([{ metadata: { route_id: r.route_id, removed: false } }])
    expect(JSON.stringify(ev)).not.toContain('acmenig')
  })

  it('shows the contact to reviewers only', async () => {
    const c = await facilityDraft()
    const r = await select(c, 'unverified_candidate', null, 'Zenith Labs')
    await act(asFacility, (q) => q(`select set_adr_route_candidate_contact('${r.route_id}', 'pv@zenith.com')`))
    expect(await act(asFacility, (q) => q(`select * from adr_route_candidate_contacts where route_id='${r.route_id}'`))).toHaveLength(0)
    expect(await act(asImpManager, (q) => q(`select * from adr_route_candidate_contacts`))).toHaveLength(0)
    expect(await act(asAdmin, (q) => q(`select contact_email from adr_route_candidate_contacts where route_id='${r.route_id}'`))).toEqual([{ contact_email: 'pv@zenith.com' }])
    expect(await refused(asFacility, `select * from list_adr_candidate_contacts()`)).toMatch(/Only platform reviewers/)
    expect(await refused(asFacility, `insert into adr_route_candidate_contacts (route_id, report_id, contact_email) values ('${r.route_id}', '${c.rep}', 'x@y.co')`)).toMatch(/permission denied/)
  })

  it('validates the contact, refuses it on other selections and to outsiders, and drops it when the selection changes', async () => {
    const c = await facilityDraft()
    const r = await select(c, 'unverified_candidate', null, 'Typed Co')
    expect(await refused(asFacility, `select set_adr_route_candidate_contact('${r.route_id}', 'not-an-email')`)).toMatch(/e-mail address/)
    expect(await refused(asOutsider, `select set_adr_route_candidate_contact('${r.route_id}', 'pv@typed.co')`)).toMatch(/not found/)
    await act(asFacility, (q) => q(`select set_adr_route_candidate_contact('${r.route_id}', 'pv@typed.co')`))
    // Same address again (an autosave): nothing changes and no second history entry; empty with none given: nothing.
    await act(asFacility, (q) => q(`select set_adr_route_candidate_contact('${r.route_id}', 'PV@typed.co')`))
    expect((await one(`select count(*)::int c from adr_report_events where report_id='${c.rep}' and event_type='routing_contact_provided'`)).c).toBe(1)
    // Another name typed: the contact for the old name goes.
    await select(c, 'unverified_candidate', null, 'Other Typed Co')
    expect((await one(`select count(*)::int c from adr_route_candidate_contacts where route_id='${r.route_id}'`)).c).toBe(0)
    // A registered company: no contact can be given.
    await select(c, 'verified', IMP)
    expect(await refused(asFacility, `select set_adr_route_candidate_contact('${r.route_id}', 'pv@typed.co')`)).toMatch(/only for a company entered by hand/)
    // Removing (empty) is recorded as removed.
    const c2 = await facilityDraft()
    const r2 = await select(c2, 'unverified_candidate', null, 'Typed Two')
    await act(asFacility, (q) => q(`select set_adr_route_candidate_contact('${r2.route_id}', NULL)`))
    expect((await one(`select count(*)::int c from adr_report_events where report_id='${c2.rep}' and event_type='routing_contact_provided'`)).c).toBe(0)
    await act(asFacility, (q) => q(`select set_adr_route_candidate_contact('${r2.route_id}', 'pv@two.co')`))
    expect((await act(asFacility, (q) => q(`select set_adr_route_candidate_contact('${r2.route_id}', '') o`)))[0].o).toEqual({ route_id: r2.route_id, contact_provided: false })
    expect((await db.query(`select metadata->>'removed' removed from adr_report_events where report_id='${c2.rep}' and event_type='routing_contact_provided' order by created_at`)).rows.map((x) => x.removed)).toEqual(['false', 'true'])
  })
})

describe('a failed alert (B7)', () => {
  it('is never shown as delivered, is listed for reviewers, and a retry alerts each person once', async () => {
    await db.exec(`create or replace function test_fail_alerts() returns trigger language plpgsql as $$
                   begin if new.kind = 'adr_case_routed' then raise exception 'mail relay down'; end if; return new; end $$;
                   create trigger test_fail_alerts before insert on staff_notifications for each row execute function test_fail_alerts();`)
    const c = await facilityDraft()
    await select(c, 'verified', IMP)
    await submit(c.rep) // the submission itself succeeds
    const [route] = await routesOf(c.rep)
    expect(route.status).toBe('routed')
    expect(await notifications(c.rep)).toBe(0)
    expect((await delivery(asFacility, c.rep))[0]).toMatchObject({ delivery: 'alert_failed', sent: 0, failed: 2, attempts: 2 })

    const issues = await act(asAdmin, (q) => q(`select route_id, company_name, report_number, product_name, failed_count, last_error from list_adr_route_delivery_issues()`))
    expect(issues.find((i) => i.route_id === route.route_id)).toMatchObject({ company_name: 'Acme Pharma Ltd', product_name: 'Ampiclox', failed_count: 2, last_error: 'mail relay down' })
    expect(await refused(asFacility, `select * from list_adr_route_delivery_issues()`)).toMatch(/Only platform reviewers/)
    expect(await refused(asFacility, `select retry_adr_route_notification('${route.route_id}')`)).toMatch(/admin only/)

    await db.exec(`drop trigger test_fail_alerts on staff_notifications; drop function test_fail_alerts();`)
    expect((await act(asAdmin, (q) => q(`select retry_adr_route_notification('${route.route_id}') r`)))[0].r).toEqual({ notified: 2, failed: 0 })
    expect((await delivery(asFacility, c.rep))[0]).toMatchObject({ delivery: 'delivered', sent: 2, failed: 2, attempts: 4 })
    expect((await act(asAdmin, (q) => q(`select route_id from list_adr_route_delivery_issues()`))).map((i) => i.route_id)).not.toContain(route.route_id)

    // Retried again (a second click): nobody is alerted twice.
    expect((await act(asAdmin, (q) => q(`select retry_adr_route_notification('${route.route_id}') r`)))[0].r).toEqual({ notified: 0, failed: 0 })
    expect(await notifications(c.rep)).toBe(2)
    const retried = (await db.query(`select actor_type, metadata from adr_report_events where report_id='${c.rep}' and event_type='routing_notification_retried' order by created_at`)).rows
    expect(retried.map((e) => [e.actor_type, e.metadata.notified])).toEqual([['platform_reviewer', 2], ['platform_reviewer', 0]])
  })

  it('a routed case with no alert recorded reads as unconfirmed, not delivered', async () => {
    const c = await facilityDraft()
    await select(c, 'verified', IMP)
    await submit(c.rep)
    const [route] = await routesOf(c.rep)
    await db.query(`delete from adr_notification_log where route_id='${route.route_id}'`) // as for routes from before the log
    expect((await delivery(asFacility, c.rep))[0]).toMatchObject({ delivery: 'unconfirmed', attempts: 0 })
    expect((await act(asAdmin, (q) => q(`select route_id, failed_count, last_attempt_at from list_adr_route_delivery_issues() where route_id='${route.route_id}'`))))
      .toEqual([{ route_id: route.route_id, failed_count: 0, last_attempt_at: null }])
  })
})

describe('access and existing reports (B8)', () => {
  it('earlier reports stay readable, and delivery is answered only to people who may open the report', async () => {
    const c = await facilityDraft()
    await select(c, 'unknown')
    await submit(c.rep)
    expect(await act(asFacility, (q) => q(`select report_id from adr_reports where report_id='${c.rep}'`))).toHaveLength(1)
    expect(await act(asFacility, (q) => q(`select route_id from adr_product_company_routes where report_id='${c.rep}'`))).toHaveLength(1)
    expect((await delivery(asFacility, c.rep))[0]).toMatchObject({ delivery: 'not_applicable' })
    expect((await delivery(asAdmin, c.rep))).toHaveLength(1)
    expect(await refused(asOutsider, `select get_adr_route_delivery('${c.rep}')`)).toMatch(/Report not found/)
    expect(await refused(asImpManager, `select get_adr_route_delivery('${c.rep}')`)).toMatch(/Report not found/)
  })

  it('grants: nothing to anon, and the internal helpers to nobody', async () => {
    const rows = (await db.query(`select p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') auth
                                    from pg_proc p where p.proname in ('get_adr_route_delivery','list_adr_route_delivery_issues','set_adr_route_candidate_contact',
                                      'list_adr_candidate_contacts','retry_adr_route_notification','adr_route_delivery_state','adr_route_contact_follow_selection') order by 1`)).rows
    expect(rows).toEqual([
      { proname: 'adr_route_contact_follow_selection', anon: false, auth: false },
      { proname: 'adr_route_delivery_state', anon: false, auth: false },
      { proname: 'get_adr_route_delivery', anon: false, auth: true },
      { proname: 'list_adr_candidate_contacts', anon: false, auth: true },
      { proname: 'list_adr_route_delivery_issues', anon: false, auth: true },
      { proname: 'retry_adr_route_notification', anon: false, auth: true },
      { proname: 'set_adr_route_candidate_contact', anon: false, auth: true },
    ])
  })

  it('applies again without harm', async () => {
    await db.exec(M(MIGRATION))
    expect((await one(`select count(*)::int c from adr_route_candidate_contacts`)).c).toBeGreaterThan(0)
  })
})
