// @vitest-environment node
// carehub_20270313_pharmacy_clinical_reports on PGlite, applied on top of carehub_20270307 to 20270312 with the live
// shapes (clinicalCareHarness.js).
//
// What it proves: every clinical report produced and every save, print or share of it leaves one audit row with the
// actor from the account and the report's scope only (never clinical text); only members of the patient's business
// can log one, for a patient who is not merged away; a consultation report names a signed consultation of that
// patient; unknown actions, keys, sections, dates and counts are refused; anon cannot call it.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { migration, startDatabase, OWNER, PHARMACIST, CASHIER, STRANGER, UID, ADA, BAYO, FOREIGN, COMPLETE, json, save, sign } from './clinicalCareHarness'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATIONS = ['carehub_20270307_pharmacy_clinical_care.sql', 'carehub_20270309_pharmacy_vitals_follow_ups.sql',
  'carehub_20270310_pharmacy_treatment_programmes.sql', 'carehub_20270311_pharmacy_medications.sql',
  'carehub_20270312_pharmacy_chronic_care.sql', 'carehub_20270313_pharmacy_clinical_reports.sql'].map(migration)

const CONSULT = 'e5000000-0000-4000-8000-000000000001'
const ALL = ['profile', 'consultations', 'vitals', 'follow_ups', 'treatments', 'medications', 'chronic']
const log = (client, action, scope) => `select log_clinical_report('${client}', '${action}', ${json(scope)}) r`
const auditRows = async (db) => (await db.query(`select actor_id, actor_type, action, target_type, target_id, metadata from audit_log
  where action like 'clinical_report.%' order by created_at, action`)).rows

let db, as, fails
beforeEach(async () => {
  ;({ db, as, fails } = await startDatabase(MIGRATIONS))
})

describe('logging a patient report', () => {
  it('writes one audit row per step with the actor from the account and the scope only', async () => {
    const [{ r }] = await as(PHARMACIST, log(ADA, 'generated', { kind: 'patient', sections: ['vitals', 'profile', 'vitals'], from: '2026-01-01', to: '2026-06-30', records: 12 }))
    expect(r).toEqual({ logged: true, action: 'generated' })
    await as(PHARMACIST, log(ADA, 'saved', { kind: 'patient', sections: ALL }))
    await as(OWNER, log(ADA, 'shared', { kind: 'patient', sections: ['chronic'] }))
    const rows = await auditRows(db)
    expect(rows.map((x) => x.action)).toEqual(['clinical_report.generated', 'clinical_report.saved', 'clinical_report.shared'])
    // Sections are de-duplicated and kept in the report's order; absent dates and counts are left out.
    expect(rows[0]).toMatchObject({ actor_id: UID[PHARMACIST], actor_type: 'staff', target_type: 'patient', target_id: ADA,
      metadata: { kind: 'patient', sections: ['profile', 'vitals'], from: '2026-01-01', to: '2026-06-30', records: 12 } })
    expect(rows[1].metadata).toEqual({ kind: 'patient', sections: ALL })
    expect(rows[2]).toMatchObject({ actor_id: UID[OWNER], actor_type: 'owner' })
  })

  it('lets every member log, as every member can read the records (CODE_AUDIT A106 unchanged)', async () => {
    await as(CASHIER, log(BAYO, 'printed', { kind: 'patient', sections: ['profile'] }))
    expect((await auditRows(db))[0]).toMatchObject({ actor_id: UID[CASHIER], action: 'clinical_report.printed', target_id: BAYO })
  })

  it('refuses unknown actions, keys, sections, kinds, dates and counts, and writes nothing', async () => {
    const bad = async (action, scope, msg = /REPORT_INVALID/) => expect(await fails(PHARMACIST, log(ADA, action, scope))).toMatch(msg)
    await bad('emailed', { kind: 'patient', sections: ['profile'] })
    await bad('saved', { kind: 'patient', sections: ['profile'], note: 'Penicillin allergy' })
    await bad('saved', { kind: 'patient', sections: ['profile', 'billing'] })
    await bad('saved', { kind: 'patient', sections: [] })
    await bad('saved', { kind: 'patient', sections: 'profile' })
    await bad('saved', { kind: 'patient', sections: [1] })
    await bad('saved', { kind: 'everything', sections: ['profile'] })
    await bad('saved', { sections: ['profile'] })
    await bad('saved', { kind: 'patient', sections: ['profile'], from: '2026-13-01' })
    await bad('saved', { kind: 'patient', sections: ['profile'], from: '2026-06-01', to: '2026-01-01' })
    await bad('saved', { kind: 'patient', sections: ['profile'], records: 1.5 })
    await bad('saved', { kind: 'patient', sections: ['profile'], records: '12' })
    await bad('saved', { kind: 'patient', sections: ['profile'], records: -1 })
    await bad('saved', { kind: 'patient', sections: ['profile'], consultation_id: CONSULT })
    expect(await auditRows(db)).toEqual([])
  })
})

describe('logging a consultation report', () => {
  it('needs a signed consultation of the same patient', async () => {
    const [{ r: draft }] = await as(PHARMACIST, save(CONSULT, ADA, COMPLETE, 0))
    const scope = { kind: 'consultation', sections: ['consultations'], consultation_id: CONSULT }
    // A draft is not a record yet.
    expect(await fails(PHARMACIST, log(ADA, 'generated', scope))).toMatch(/REPORT_NOT_FOUND/)
    await as(PHARMACIST, sign(CONSULT, draft.revision))
    await as(PHARMACIST, log(ADA, 'generated', scope))
    expect((await auditRows(db))[0].metadata).toEqual(scope)
    // Another patient's report cannot name it, and the id must be one.
    expect(await fails(PHARMACIST, log(BAYO, 'generated', scope))).toMatch(/REPORT_NOT_FOUND/)
    expect(await fails(PHARMACIST, log(ADA, 'generated', { ...scope, consultation_id: 'x' }))).toMatch(/REPORT_INVALID/)
    expect(await fails(PHARMACIST, log(ADA, 'generated', { kind: 'consultation', sections: ['consultations'] }))).toMatch(/REPORT_NOT_FOUND/)
  })
})

describe('who can log', () => {
  it('refuses another business, a merged-away patient, signed-out callers and anon', async () => {
    const scope = { kind: 'patient', sections: ['profile'] }
    expect(await fails(STRANGER, log(ADA, 'generated', scope))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(PHARMACIST, log(FOREIGN, 'generated', scope))).toMatch(/CLINICAL_PATIENT/)
    await db.query(`update clients set merged_into_client_id = '${BAYO}' where id = '${ADA}'`)
    expect(await fails(PHARMACIST, log(ADA, 'generated', scope))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(null, log(BAYO, 'generated', scope))).toMatch(/permission denied/)
    expect(await auditRows(db)).toEqual([])
  })

  it('grants execute to authenticated only, and runs as definer with a fixed search_path', async () => {
    const { rows: [f] } = await db.query(`select prosecdef, proconfig, has_function_privilege('anon', p.oid, 'execute') anon,
      has_function_privilege('authenticated', p.oid, 'execute') authed from pg_proc p where proname = 'log_clinical_report'`)
    expect(f).toEqual({ prosecdef: true, proconfig: ['search_path=public, pg_temp'], anon: false, authed: true })
  })
})
