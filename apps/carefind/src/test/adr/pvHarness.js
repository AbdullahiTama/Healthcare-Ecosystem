// Shared set-up for the pharmacovigilance suites: the real ADR migrations on PGlite, seeded businesses and people.
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
export const M = (name) => read(`../../../../../supabase/migrations/${name}.sql`)
const FLAGS = (() => {
  const sql = read('../../../../carehub/sql/20260908_admin_platform_health.sql')
  return sql.slice(sql.indexOf('create table if not exists feature_flags'), sql.indexOf('-- ── export_logs'))
})()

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
  'carehub_20261204_adr_report_number_and_tracking',
  'carehub_20261206_adr_auto_route_verified_selections', 'carehub_20270130_adr_facility_company_routing',
  'carehub_20270422_adr_route_delivery', 'carehub_20270447_adr_company_registration_match',
  'carehub_20270448_adr_short_company_names', 'carehub_20270449_adr_company_names_and_route_alerts',
]
export const REGULATORY = 'carehub_20270451_adr_regulatory_submissions'
export const FOLLOW_UPS = 'carehub_20270452_adr_follow_up_versions'
export const PV_REVIEW = 'carehub_20270453_adr_pv_review'
export const NAFDAC_FIELDS = 'carehub_20270459_adr_nafdac_form_fields'
export const NAFDAC_QUEUE = 'carehub_20270460_adr_nafdac_submission_queue'

export const ID = {
  FAC: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', FAC_MGR: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  FAC2: 'aaaaaaaa-2222-4aaa-8aaa-aaaaaaaaaaaa', FAC2_MGR: 'bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb',
  IMP: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', IMP_MGR: '12121212-1212-4121-8121-121212121212',
  WHOLE: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', WHOLE_MGR: '13131313-1313-4131-8131-131313131313',
  ADMIN_BIZ: 'ffffffff-ffff-4fff-8fff-ffffffffffff', ADMIN: 'ffffffff-0000-4000-8000-000000000000',
  REPORTER: '22222222-2222-4222-8222-222222222222', OTHER_REPORTER: '33333333-3333-4333-8333-333333333333',
}
export const as = {
  facility: { sub: ID.FAC_MGR, email: 'mgr@a.com' },       // reporting pharmacy
  otherFacility: { sub: ID.FAC2_MGR, email: 'mgr@b.com' }, // another tenant
  company: { sub: ID.IMP_MGR, email: 'imgr@co.com' },      // the company cases are routed to
  otherCompany: { sub: ID.WHOLE_MGR, email: 'wmgr@co.com' }, // an eligible company nothing is routed to
  admin: { sub: ID.ADMIN, email: 'admin@x.com' },
  reporter: { sub: ID.REPORTER, email: 'ada@home.com' },   // CareFind reporter
  otherReporter: { sub: ID.OTHER_REPORTER, email: 'bob@home.com' },
}

export async function pvHarness(migrations) {
  const db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`)
  await db.exec(read('./fixtures/adrTestSchema.sql'))
  await db.exec(FLAGS)
  for (const m of [...BEFORE, ...migrations]) await db.exec(M(m))
  await db.query(`insert into auth.users (id) select unnest($1::uuid[])`, [[ID.FAC_MGR, ID.FAC2_MGR, ID.IMP_MGR, ID.WHOLE_MGR, ID.ADMIN, ID.REPORTER, ID.OTHER_REPORTER]])
  await db.query(`insert into public.businesses (id,email,owner,status,business_type,phone,name,city,state,is_platform_admin) values
    ('${ID.FAC}','owner@a.com','Owner A','active','pharmacy','08010000001','Pharmacy A','Lagos','Lagos',false),
    ('${ID.FAC2}','owner@b.com','Owner B','active','pharmacy','08010000002','Pharmacy B','Abuja','FCT',false),
    ('${ID.IMP}','imp@co.com','Importer','active','manufacturer_importer','2','Acme Pharma Ltd','Lagos','Lagos',false),
    ('${ID.WHOLE}','whole@co.com','Wholesaler','active','wholesale','3','Zed Distribution','Kano','Kano',false),
    ('${ID.ADMIN_BIZ}','admin@x.com','Admin','active','pharmacy','4','Admin','Lagos','Lagos',true)`)
  await db.query(`insert into public.staff (id,business_id,email,status,role,auth_user_id,full_name) values
    ('${ID.FAC_MGR}','${ID.FAC}','mgr@a.com','active','Manager','${ID.FAC_MGR}','Manager A'),
    ('${ID.FAC2_MGR}','${ID.FAC2}','mgr@b.com','active','Manager','${ID.FAC2_MGR}','Manager B'),
    ('${ID.IMP_MGR}','${ID.IMP}','imgr@co.com','active','Regional Manager','${ID.IMP_MGR}','Importer Manager'),
    ('${ID.WHOLE_MGR}','${ID.WHOLE}','wmgr@co.com','active','Regional Manager','${ID.WHOLE_MGR}','Wholesale Manager')`)

  async function act({ sub = '', email = '' }, fn, role = 'authenticated') {
    await db.query('select set_config($1,$2,false)', ['request.jwt.claim.sub', sub])
    await db.query('select set_config($1,$2,false)', ['request.jwt.claim.email', email])
    await db.query('select set_config($1,$2,false)', ['request.jwt.claim.role', role])
    await db.query(`set role ${role}`)
    try { return await fn((s, p) => db.query(s, p).then((r) => r.rows)) } finally { await db.query('reset role') }
  }
  // From carehub_20270459 an age needs its unit, and an age group alone is not enough.
  const units = migrations.includes(NAFDAC_FIELDS)
  const h = {
    db, act,
    rows: async (sql, p) => (await db.query(sql, p)).rows,
    one: async (sql, p) => (await db.query(sql, p)).rows[0],
    // The single value a function returns, as somebody.
    call: async (who, sql, p, role) => Object.values((await act(who, (q) => q(sql, p), role))[0] ?? {})[0],
    refused: async (who, sql, p, role) => {
      try { await act(who, (q) => q(sql, p), role) } catch (e) { return e.message }
      throw new Error(`expected a refusal: ${sql}`)
    },
    flag: (key, on) => db.query('update feature_flags set enabled=$2 where key=$1', [key, on]),

    // A complete facility draft, with one product and one reaction.
    async facilityDraft({ business = ID.FAC, by = ID.FAC_MGR, patient = 'CD-PATIENT', age = 45, gender = 'male', brand = 'Ampiclox', generic = 'ampicillin', batch = 'B123', reaction = 'Rash', onset = '2026-12-01', serious = null, unknown = [] } = {}) {
      const rep = (await h.one(`insert into adr_reports (business_id, module_type, status, report_source, created_by_user_id,
          reporter_name, reporter_qualification, reporter_phone, reporter_consent_followup, patient_identifier, patient_gender, patient_age)
        values ($1,'community_pharmacy','draft','business_facility',$2,'Pharm A','pharmacist','08010000001',true,$3,$4,$5) returning report_id`, [business, by, patient, gender, age])).report_id
      if (units) await db.query(`update adr_reports set patient_age_unit='year' where report_id=$1`, [rep])
      const prod = (await h.one(`insert into adr_report_products (report_id, product_brand_name, product_generic_name, batch_lot_number) values ($1,$2,$3,$4) returning product_id`, [rep, brand, generic, batch])).product_id
      await db.query(`insert into adr_report_reactions (report_id,reaction_description,onset_date,severity,outcome,seriousness_unknown${serious ? `,seriousness_${serious}` : ''})
        values ($1,$2,$3,'mild','recovering',$4${serious ? ',true' : ''})`, [rep, reaction, onset, unknown])
      return { rep, prod }
    },
    async submitted(opts = {}) {
      const who = opts.who || (opts.business === ID.FAC2 ? as.otherFacility : as.facility)
      const c = await h.facilityDraft(opts)
      if (opts.routedTo) await h.call(as.facility, `select create_adr_product_route($1,$2,'verified',$3,NULL,NULL)`, [c.rep, c.prod, opts.routedTo])
      const out = await h.call(who, `select submit_adr_report($1)`, [c.rep])
      if (!out?.valid) throw new Error(`not submitted: ${JSON.stringify(out)}`)
      return c
    },
    // A CareFind report, submitted by its reporter.
    async publicReport({ reporter = ID.REPORTER, submit = true } = {}) {
      const rep = (await h.one(`insert into adr_reports (module_type, status, report_source, reporter_auth_user_id, reporter_name, reporter_qualification, reporter_email,
          reporter_consent_followup, patient_identifier, patient_gender, patient_age_group)
        values ('public','draft','public',$1,'Ada','consumer','ada@home.com',true,'A.B.','female','adult') returning report_id`, [reporter])).report_id
      if (units) await db.query(`update adr_reports set patient_age=30, patient_age_unit='year' where report_id=$1`, [rep])
      const prod = (await h.one(`insert into adr_report_products (report_id, product_brand_name) values ($1,'Coartem') returning product_id`, [rep])).product_id
      await db.query(`insert into adr_report_reactions (report_id,reaction_description,severity,outcome,seriousness_unknown) values ($1,'Dizziness','mild','unknown','{disability}')`, [rep])
      if (submit) {
        const who = reporter === ID.REPORTER ? as.reporter : as.otherReporter
        await h.call(who, `select create_adr_product_route($1,$2,'unknown',NULL,NULL,NULL)`, [rep, prod])
        const out = await h.call(who, `select submit_adr_public_report($1)`, [rep])
        if (!out?.valid) throw new Error(`not submitted: ${JSON.stringify(out)}`)
      }
      return { rep, prod }
    },
    // Everything the reporter wrote, for before/after comparison.
    content: async (rep) => ({
      report: await h.one(`select to_jsonb(r) j from adr_reports r where report_id=$1`, [rep]),
      products: await h.rows(`select to_jsonb(p) j from adr_report_products p where report_id=$1 order by product_id`, [rep]),
      reactions: await h.rows(`select to_jsonb(x) j from adr_report_reactions x where report_id=$1 order by reaction_id`, [rep]),
      routes: await h.rows(`select to_jsonb(x) j from adr_product_company_routes x where report_id=$1 order by route_id`, [rep]),
    }),
  }
  return h
}
