// @vitest-environment node
// carehub_20270447_adr_company_registration_match on PGlite, on top of the real ADR migrations. A report naming a
// company that is not on CareHub waits; when the company is approved, reviewers are alerted and offered the match; a
// reviewer confirms it and the original report reaches that company's PV Tracker unchanged. Nothing routes by name.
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
  'carehub_20270422_adr_route_delivery',
]
const MIGRATION = 'carehub_20270447_adr_company_registration_match'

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
  await db.exec(M(MIGRATION))
  await db.exec(M('carehub_20270448_adr_short_company_names'))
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


const NEW_CO = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const OTHER_CO = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const asNewCo = { sub: 'dddddddd-0000-4000-8000-000000000000', email: 'emzor@co.com' }
const queue = (state = 'all') => act(asAdmin, (q) => q(`select * from list_adr_route_review_queue('${state}')`))
const alerts = async () => (await db.query(`select * from staff_notifications where title='Registered company may match waiting safety reports' order by body`)).rows
const register = (id, email, name, status = 'pending', type = 'manufacturer_importer') => db.query(
  `insert into businesses (id,email,owner,status,business_type,name,is_platform_admin) values ('${id}','${email}','O','${status}','${type}','${name}',false)`)
const tracker = (who, rep) => act(who, (q) => q(`select report_id from adr_pv_case_view where report_id='${rep}'`))

describe('a company typed by hand registers later', () => {
  let c, before
  it('keeps the submitted report waiting, with no suggestion and no company able to read it', async () => {
    c = await facilityDraft()
    await select(c, 'unverified_candidate', null, 'Emzor Pharmaceutical Industries Ltd.')
    await submit(c.rep)
    before = await one(`select to_jsonb(r) j from adr_reports r where report_id='${c.rep}'`)
    const row = (await queue('open')).find((r) => r.report_id === c.rep)
    expect(row).toMatchObject({ selection_kind: 'unverified_candidate', candidate_name: 'Emzor Pharmaceutical Industries Ltd.', suggestions: [] })
    expect(await tracker(asImpManager, c.rep)).toHaveLength(0)
  })

  it('does nothing at sign-up: a company awaiting approval is neither suggested nor announced', async () => {
    await register(NEW_CO, 'emzor@co.com', 'Emzor Pharma')
    expect(await alerts()).toHaveLength(0)
    expect((await queue()).find((r) => r.report_id === c.rep).suggestions).toEqual([])
  })

  it('alerts reviewers once when the company is approved, and offers the match without routing', async () => {
    await db.query(`update businesses set status='active' where id='${NEW_CO}'`)
    await db.query(`update businesses set status='active' where id='${NEW_CO}'`)
    const sent = await alerts()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ business_id: ADMIN_BIZ, kind: 'adr_routing_review_needed', link: `/admin#adr-${c.rep}` })
    expect(sent[0].body).toBe('Emzor Pharma is now registered. 1 waiting safety report may belong to it. Confirm the match in PV Routing.')
    expect((await queue()).find((r) => r.report_id === c.rep).suggestions.map((s) => s.name)).toEqual(['Emzor Pharma'])
    expect((await routesOf(c.rep))[0]).toMatchObject({ status: 'pending', responsible_business_id: null })
    expect(await tracker(asNewCo, c.rep)).toHaveLength(0)
  })

  it('reaches only that company once a reviewer confirms; the report, its date and the typed name are kept', async () => {
    const [route] = await routesOf(c.rep)
    const call = `select review_adr_product_route('${route.route_id}','redirect','Name and licence confirmed','${NEW_CO}') r`
    await expect(act(asNewCo, (q) => q(call))).rejects.toThrow(/admin only/)
    expect((await act(asAdmin, (q) => q(call)))[0].r).toMatchObject({ status: 'routed' })
    expect(await tracker(asNewCo, c.rep)).toHaveLength(1)
    expect(await tracker(asImpManager, c.rep)).toHaveLength(0)
    expect((await routesOf(c.rep))[0]).toMatchObject({ responsible_business_id: NEW_CO, reporter_candidate_name: 'Emzor Pharmaceutical Industries Ltd.' })
    expect(await one(`select to_jsonb(r) j from adr_reports r where report_id='${c.rep}'`)).toEqual(before)
  })
})

describe('when to alert', () => {
  it('stays quiet for an unrelated company, an ineligible type and an unsubmitted draft', async () => {
    const n = (await alerts()).length
    const d = await facilityDraft()
    await select(d, 'unverified_candidate', null, 'Fidson Healthcare Plc')
    await register(OTHER_CO, 'f@co.com', 'Fidson', 'active') // the only report naming it is still a draft
    await register('99999999-9999-4999-8999-999999999999', 'z@co.com', 'Zolon Labs', 'active')
    expect(await alerts()).toHaveLength(n)
    await submit(d.rep)
    await db.query(`update businesses set business_type='pharmacy' where id='${OTHER_CO}'`)
    expect(await alerts()).toHaveLength(n)
    await db.query(`update businesses set business_type='manufacturer_importer' where id='${OTHER_CO}'`)
    expect(await alerts()).toHaveLength(n + 1)
  })

  it('alerts when a company the reporter selected was inactive at submission and is reactivated', async () => {
    const c = await facilityDraft()
    await select(c, 'verified', IMP)
    await db.query(`update businesses set status='suspended' where id='${IMP}'`)
    await submit(c.rep)
    expect((await routesOf(c.rep))[0].status).toBe('pending')
    await db.query(`update businesses set status='active' where id='${IMP}'`)
    expect((await alerts()).some((a) => a.link.endsWith(c.rep) && a.body.startsWith('Acme Pharma Ltd'))).toBe(true)
  })

  it('never blocks the approval of a business when the alert cannot be written', async () => {
    const c = await facilityDraft()
    await select(c, 'unverified_candidate', null, 'Juhel Nigeria')
    await submit(c.rep)
    await db.exec('alter table adr_notification_log rename to adr_notification_log_off')
    try {
      await register('88888888-8888-4888-8888-888888888888', 'j@co.com', 'Juhel', 'active')
    } finally { await db.exec('alter table adr_notification_log_off rename to adr_notification_log') }
    expect((await one(`select status from businesses where name='Juhel'`)).status).toBe('active')
  })
})

describe('comparing names', () => {
  const matches = async (text) => (await one(`select adr_company_name_matches('${IMP}', '${text}') m`)).m
  it('ignores punctuation, legal endings and trade words', async () => {
    for (const t of ['Acme', 'ACME PHARMACEUTICALS LTD.', 'Acme Nigeria Plc', 'acme pharma', 'Acme-Laboratories']) expect(await matches(t), t).toBe(true)
  })
  it('does not match on trade words, fragments or nothing', async () => {
    for (const t of ['Pharmaceuticals Ltd', 'Acmeron Pharma', 'ac', '', '%%%']) expect(await matches(t), t).toBe(false)
  })
  it('matches a two-letter name only when it is the whole distinctive name', async () => {
    await register('77777777-7777-4777-8777-777777777777', 'jj@co.com', 'JJ Pharmaceuticals')
    const jj = async (t) => (await one(`select adr_company_name_matches('77777777-7777-4777-8777-777777777777','${t}') m`)).m
    expect(await jj('JJ Pharma Ltd')).toBe(true)
    expect(await jj('JJ Kendall Pharma')).toBe(false)
  })
  it('uses approved aliases only', async () => {
    await db.query(`insert into business_aliases (business_id, alias, is_approved) values ('${IMP}','Zenith Remedies',true), ('${IMP}','Orion Remedies',false)`)
    expect(await matches('Zenith Remedies Limited')).toBe(true)
    expect(await matches('Orion Remedies Limited')).toBe(false)
  })
})

it('no API role can call the new functions, and only reviewers read the queue', async () => {
  for (const f of ['adr_company_name_key(text)', 'adr_company_name_matches(uuid,text)', 'adr_notify_company_registered()'])
    for (const role of ['anon', 'authenticated'])
      expect((await one(`select has_function_privilege('${role}','public.${f}','EXECUTE') p`)).p, `${role} ${f}`).toBe(false)
  expect(await act(asFacility, (q) => q(`select * from list_adr_route_review_queue('all')`))).toHaveLength(0)
  expect((await one(`select has_function_privilege('anon','public.list_adr_route_review_queue(text)','EXECUTE') p`)).p).toBe(false)
})
