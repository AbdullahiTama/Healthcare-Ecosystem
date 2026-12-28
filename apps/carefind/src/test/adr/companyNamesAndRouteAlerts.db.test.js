// @vitest-environment node
// carehub_20270449_adr_company_names_and_route_alerts on PGlite, on top of the real ADR migrations: a saved company keeps
// its name on the form, each routed product is alerted once per person, and a reviewer's match changes the route only,
// never the report.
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
  'carehub_20270422_adr_route_delivery', 'carehub_20270447_adr_company_registration_match',
  'carehub_20270448_adr_short_company_names',
]
const MIGRATION = 'carehub_20270449_adr_company_names_and_route_alerts'

const FAC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' // reporting pharmacy
const MGR_A = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' // its manager (submitter chain)
const OUTSIDER = '22222222-2222-4222-8222-222222222222'
const IMP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' // eligible importer
const IMP_MGR = '12121212-1212-4121-8121-121212121212'
const WHOLE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' // eligible wholesaler
const WHOLE_MGR = '13131313-1313-4131-8131-131313131313'
const ADMIN_BIZ = 'ffffffff-ffff-4fff-8fff-ffffffffffff'

const asFacility = { sub: MGR_A, email: 'mgr@a.com' }
const asImpManager = { sub: IMP_MGR, email: 'imgr@co.com' }
const asWholesaler = { sub: WHOLE_MGR, email: 'wmgr@co.com' }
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
const one = async (sql) => (await db.query(sql)).rows[0]
const routesOf = async (rep) => (await db.query(`select * from adr_product_company_routes where report_id='${rep}' order by created_at`)).rows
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
  await db.query(`insert into auth.users (id) values ('${MGR_A}'), ('${IMP_MGR}'), ('${WHOLE_MGR}'), ('${OUTSIDER}')`)
  await db.query(`insert into public.businesses (id,email,owner,status,business_type,phone,name,city,state,is_platform_admin) values
    ('${FAC}','owner@a.com','Owner A','active','pharmacy','08010000001','Pharmacy A','Lagos','Lagos',false),
    ('${IMP}','imp@co.com','Importer','active','manufacturer_importer','2','Acme Pharma Ltd','Lagos','Lagos',false),
    ('${WHOLE}','whole@co.com','Wholesaler','active','wholesale','3','Zed Distribution','Kano','Kano',false),
    ('${ADMIN_BIZ}','admin@x.com','Admin','active','pharmacy','4','Admin','Lagos','Lagos',true)`)
  await db.query(`insert into public.staff (id,business_id,email,status,role,auth_user_id,full_name) values
    ('${MGR_A}','${FAC}','mgr@a.com','active','Manager','${MGR_A}','Manager A'),
    ('${IMP_MGR}','${IMP}','imgr@co.com','active','Regional Manager','${IMP_MGR}','Importer Manager'),
    ('${WHOLE_MGR}','${WHOLE}','wmgr@co.com','active','Regional Manager','${WHOLE_MGR}','Wholesale Manager')`)
}, 300000)
afterAll(async () => { await db?.close() })


async function refused(who, sql) {
  try { await act(who, (q) => q(sql)) } catch (e) { return e.message }
  throw new Error(`expected a refusal: ${sql}`)
}
const addProduct = async (rep, brand) => (await one(`insert into adr_report_products (report_id, product_brand_name, batch_lot_number) values ('${rep}', '${brand}', 'B9') returning product_id`)).product_id
const alertsOf = async (rep) => (await db.query(`select staff_id, is_owner, body, title, link from staff_notifications where kind='adr_case_routed' and link like '%${rep}%' order by body, is_owner desc`)).rows
const delivery = async (rep) => (await act(asFacility, (q) => q(`select get_adr_route_delivery('${rep}') d`)))[0].d
const issues = async () => (await act(asAdmin, (q) => q(`select route_id from list_adr_route_delivery_issues()`))).map((r) => r.route_id)
const retry = async (route) => (await act(asAdmin, (q) => q(`select retry_adr_route_notification('${route}') r`)))[0].r
const review = async (route, action, reason, biz) => (await act(asAdmin, (q) => q(`select review_adr_product_route('${route}','${action}','${reason}',${biz ? `'${biz}'` : 'NULL'}) r`)))[0].r
const names = (who, rep) => act(who, (q) => q(`select * from get_adr_route_company_names('${rep}') order by business_name`))
const canOpen = async (who, rep) => (await act(who, (q) => q(`select report_id from adr_pv_case_view where report_id='${rep}'`))).length === 1

describe('two products of one report, one company', () => {
  it('before: the second product was never alerted and stayed "unconfirmed" whatever a reviewer did', async () => {
    const c = await facilityDraft()
    const second = await addProduct(c.rep, 'Coartem')
    await select(c, 'verified', IMP)
    await select({ rep: c.rep, prod: second }, 'verified', IMP)
    await submit(c.rep)
    expect((await delivery(c.rep)).map((d) => d.delivery).sort()).toEqual(['delivered', 'unconfirmed'])
    const stuck = (await delivery(c.rep)).find((d) => d.delivery === 'unconfirmed').route_id
    expect(await retry(stuck)).toEqual({ notified: 0, failed: 0 })
    expect(await issues()).toContain(stuck)

    // The migration sends nothing by itself; the same Retry then clears it, once.
    const before = (await alertsOf(c.rep)).length
    await db.exec(M(MIGRATION))
    expect(await alertsOf(c.rep)).toHaveLength(before)
    expect(await retry(stuck)).toEqual({ notified: 2, failed: 0 })
    expect(await retry(stuck)).toEqual({ notified: 0, failed: 0 })
    expect(await issues()).not.toContain(stuck)
  })

  it('after: each product is alerted once per person, and both read delivered', async () => {
    const c = await facilityDraft()
    const second = await addProduct(c.rep, 'Coartem')
    await select(c, 'verified', IMP)
    await select({ rep: c.rep, prod: second }, 'verified', IMP)
    await submit(c.rep)
    expect((await delivery(c.rep)).map((d) => d.delivery)).toEqual(['delivered', 'delivered'])
    const sent = await alertsOf(c.rep)
    expect(sent.map((n) => [n.body.match(/Ampiclox|Coartem/)[0], n.staff_id])).toEqual([
      ['Ampiclox', null], ['Ampiclox', IMP_MGR], ['Coartem', null], ['Coartem', IMP_MGR]])
    for (const n of sent) expect(`${n.title} ${n.body} ${n.link}`).not.toMatch(/CD-PATIENT|Pharm A|08010000001|Rash/)
    // Routing again (a replayed trigger) changes nothing.
    expect((await one(`select adr_auto_route_report('${c.rep}') r`)).r).toEqual({ routed: 0, left_for_review: 0 })
    expect(await alertsOf(c.rep)).toHaveLength(4)
    expect(await routesOf(c.rep)).toHaveLength(2)
  })
})

describe('a wholesaler', () => {
  it('is selectable and receives the case, and nobody else does', async () => {
    const c = await facilityDraft()
    await select(c, 'verified', WHOLE)
    expect(await canOpen(asWholesaler, c.rep)).toBe(false) // nothing before submission
    await submit(c.rep)
    expect(await canOpen(asWholesaler, c.rep)).toBe(true)
    expect(await canOpen(asImpManager, c.rep)).toBe(false)
  })
})

describe('a reviewer matches a company typed by hand', () => {
  // Every column of the report and of its products and reactions, compared before and after.
  const content = async (rep) => ({
    report: await one(`select to_jsonb(r) j from adr_reports r where report_id='${rep}'`),
    products: (await db.query(`select to_jsonb(p) j from adr_report_products p where report_id='${rep}' order by product_id`)).rows,
    reactions: (await db.query(`select to_jsonb(x) j from adr_report_reactions x where report_id='${rep}' order by reaction_id`)).rows,
  })

  it('changes the route only: no column of the report, its products or reactions, nor any date', async () => {
    const c = await facilityDraft()
    await select(c, 'unverified_candidate', null, 'Zed Distributors (Nig.)')
    await submit(c.rep)
    const before = await content(c.rep)
    expect(before.report.j.gate_validated_at).toBeTruthy()
    const [pending] = await routesOf(c.rep)
    expect(await canOpen(asWholesaler, c.rep)).toBe(false)

    expect(await review(pending.route_id, 'hold', 'asked the facility')).toMatchObject({ action: 'hold', noop: false })
    expect(await canOpen(asWholesaler, c.rep)).toBe(false)
    expect(await review(pending.route_id, 'redirect', 'confirmed by phone', WHOLE)).toMatchObject({ status: 'routed', noop: false, notification: { notified: 2, failed: 0 } })
    expect(await content(c.rep)).toEqual(before)

    const routes = await routesOf(c.rep)
    expect(routes).toHaveLength(1)
    expect(routes[0]).toMatchObject({ route_id: pending.route_id, product_id: c.prod, status: 'routed', responsible_business_id: WHOLE,
      reporter_candidate_name: 'Zed Distributors (Nig.)', reporter_selected_business_id: null, review_reason: 'confirmed by phone', reviewed_by: asAdmin.sub })
    expect(routes[0].reviewed_at).toBeTruthy()
    expect(await canOpen(asWholesaler, c.rep)).toBe(true)
    expect(await canOpen(asImpManager, c.rep)).toBe(false)

    // The same decision again: no second route, event or alert.
    const events = () => one(`select count(*)::int c from adr_report_events where report_id='${c.rep}'`)
    const n = await events()
    expect(await review(pending.route_id, 'redirect', 'confirmed by phone', WHOLE)).toMatchObject({ noop: true })
    expect(await events()).toEqual(n)
    expect(await alertsOf(c.rep)).toHaveLength(2)
  })

  it('is refused to anyone but a reviewer, and for an inactive or ineligible company', async () => {
    const c = await facilityDraft()
    await select(c, 'unverified_candidate', null, 'Zed Distribution')
    await submit(c.rep)
    const [r] = await routesOf(c.rep)
    const call = (biz) => `select review_adr_product_route('${r.route_id}','redirect','looks right','${biz}')`
    expect(await refused(asFacility, call(WHOLE))).toMatch(/admin only/)
    expect(await refused(asWholesaler, call(WHOLE))).toMatch(/admin only/)
    expect(await refused(asAdmin, call(FAC))).toMatch(/not an eligible/)
    await db.query(`update businesses set status='suspended' where id='${WHOLE}'`)
    expect(await refused(asAdmin, call(WHOLE))).toMatch(/not an eligible/)
    await db.query(`update businesses set status='active' where id='${WHOLE}'`)
    expect((await routesOf(c.rep))[0]).toMatchObject({ status: 'pending', responsible_business_id: null })
    expect(await canOpen(asWholesaler, c.rep)).toBe(false)
  })
})

describe('get_adr_route_company_names', () => {
  it('names a chosen company beyond the first 50, and after it stops being selectable', async () => {
    await db.exec(`insert into businesses (id,email,owner,status,business_type,name) select gen_random_uuid(), 'm'||g||'@x.com', 'o', 'active', 'manufacturer_importer', 'Maker '||lpad(g::text,3,'0') from generate_series(1,60) g`)
    const c = await facilityDraft()
    await select(c, 'verified', WHOLE)
    const listed = await act(asFacility, (q) => q(`select business_id from search_eligible_product_companies('', 50)`))
    expect(listed.map((x) => x.business_id)).not.toContain(WHOLE)
    expect(await names(asFacility, c.rep)).toEqual([{ business_id: WHOLE, business_name: 'Zed Distribution' }])
    await db.query(`update businesses set status='suspended' where id='${WHOLE}'`)
    expect(await names(asFacility, c.rep)).toEqual([{ business_id: WHOLE, business_name: 'Zed Distribution' }])
    await db.query(`update businesses set status='active' where id='${WHOLE}'`)
  })

  it('answers the reporting side and reviewers only, with nothing for a typed name', async () => {
    const c = await facilityDraft()
    await select(c, 'unverified_candidate', null, 'Zed Distribution')
    expect(await names(asFacility, c.rep)).toEqual([])
    await submit(c.rep)
    expect(await names(asAdmin, c.rep)).toEqual([])
    expect(await refused(asOutsider, `select * from get_adr_route_company_names('${c.rep}')`)).toMatch(/Report not found/)
    expect(await refused(asWholesaler, `select * from get_adr_route_company_names('${c.rep}')`)).toMatch(/Report not found/)
  })

  it('grants: no anon, and the alert function is callable by no API role', async () => {
    const rows = (await db.query(`select p.proname n, has_function_privilege('anon', p.oid, 'EXECUTE') anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') auth, p.proconfig is not null pinned
      from pg_proc p where p.proname in ('get_adr_route_company_names','adr_notify_route_routed') order by 1`)).rows
    expect(rows).toEqual([{ n: 'adr_notify_route_routed', anon: false, auth: false, pinned: true }, { n: 'get_adr_route_company_names', anon: false, auth: true, pinned: true }])
    await db.exec(M(MIGRATION)) // applies again without harm
  })
})
