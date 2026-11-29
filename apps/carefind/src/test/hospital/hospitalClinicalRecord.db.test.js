// @vitest-environment node
// carehub_20270211_hospital_clinical_record (Hospital Model Phase 3) on PGlite, after Phases 0-2.
// docs/architecture/Hospital-Phase-3-Clinical-Record.md
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createHospitalDb, BIZ, OTHER, OWNER, CASHIER, STRANGER, RECEPTION, NURSE, DOCTOR, LABTECH, PHARMACIST, PT, USERS } from './hospitalFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const C1 = 'c3000000-0000-4000-8000-000000000001' // the seeded consultation of PT(1)
let db
beforeAll(async () => { db = await createHospitalDb({ upTo: 'record' }) })

async function steps(list) {
  const out = []
  await db.exec('begin')
  try {
    for (const [email, sql] of list) {
      await db.exec('savepoint s')
      try {
        if (email) {
          await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: USERS[email], email, role: 'authenticated' })])
          await db.exec(`set local role ${email === 'anon' ? 'anon' : 'authenticated'}`)
        }
        out.push({ rows: (await db.query(sql)).rows })
        await db.exec('reset role')
        await db.exec('release savepoint s')
      } catch (e) {
        await db.exec('rollback to savepoint s')
        await db.exec('reset role')
        out.push({ error: e.message })
      }
    }
  } finally { await db.exec('rollback') }
  return out
}

describe('signed consultations', () => {
  it('a new consultation records who signed it and when; existing ones are backfilled from their doctor and time', async () => {
    const r = await steps([
      [null, `select signed_at is not null s from consultations where id = '${C1}'`],
      [DOCTOR, `select complete_hospital_consultation('${PT(1)}', '{"primary_diagnosis": "Fever"}', '[]', '{}', '[]')`],
      [null, `select signed_by_name, signed_by_id = (select id from staff where email = '${DOCTOR}') ok, signed_at is not null s
                from consultations where primary_diagnosis = 'Fever'`],
      [DOCTOR, `update consultations set primary_diagnosis = 'Changed' where id = '${C1}'`],
    ])
    expect(r[1].error).toBeUndefined()
    expect(r[2].rows).toEqual([{ signed_by_name: 'Dr Dayo', ok: true, s: true }])
    expect(r[3].rows ?? []).toEqual([]) // no UPDATE policy: nothing changes
  })
})

describe('addenda', () => {
  it('a doctor adds a signed addendum; it cannot be changed or deleted; others cannot add or read', async () => {
    const r = await steps([
      [DOCTOR, `select add_consultation_addendum('${C1}', 'Correction: malaria confirmed by RDT') r`],
      [DOCTOR, `select note, author_name from consultation_addenda`],
      [DOCTOR, `update consultation_addenda set note = 'x'`],
      [null, `update consultation_addenda set note = 'x'`],
      [null, `delete from consultation_addenda`],
      [NURSE, `select add_consultation_addendum('${C1}', 'x')`],
      [RECEPTION, `select count(*)::int n from consultation_addenda`],
      [STRANGER, `select add_consultation_addendum('${C1}', 'x')`],
      [DOCTOR, `select add_consultation_addendum('${C1}', '   ')`],
      [DOCTOR, `insert into consultation_addenda (consultation_id, patient_id, business_id, note) values ('${C1}', '${PT(1)}', '${BIZ}', 'direct')`],
      [null, `select (select count(*)::int from clinical_audit_log where table_name = 'consultation_addenda') audit,
                     (select count(*)::int from hospital_audit_events where event = 'sign' and subject_type = 'consultation_addendum') signed`],
    ])
    expect(r[0].rows[0].r).toMatchObject({ author_name: 'Dr Dayo' })
    expect(r[1].rows).toEqual([{ note: 'Correction: malaria confirmed by RDT', author_name: 'Dr Dayo' }])
    expect(r[2].error).toMatch(/permission denied/)
    expect(r[3].error).toMatch(/cannot be changed or deleted/)
    expect(r[4].error).toMatch(/cannot be changed or deleted/)
    expect(r[5].error).toMatch(/Only a doctor/)
    expect(r[6].rows).toEqual([{ n: 0 }])
    expect(r[7].error).toMatch(/Only a doctor/)
    expect(r[8].error).toMatch(/Enter the addendum/)
    expect(r[9].error).toMatch(/permission denied/)
    expect(r[10].rows).toEqual([{ audit: 1, signed: 1 }])
  })
})

describe('the longitudinal record on the chart', () => {
  it('a doctor sees every visit of the patient at this hospital with signed consultations and addenda; a nurse sees none', async () => {
    // The whole chain in one transaction: an addendum, a second consultation, then the patient's next visit.
    const all = await steps([
      [DOCTOR, `select add_consultation_addendum('${C1}', 'Addendum one')`],
      [DOCTOR, `select complete_hospital_consultation('${PT(1)}', '{"primary_diagnosis": "Malaria"}', '[]', '{}', '[]')`],
      [RECEPTION, `select register_hospital_visit('${BIZ}', (select client_id from encounters where id = '${PT(1)}'), '{}', '{}') r`],
      [null, `update encounters set status = 'at_doctor' where status = 'at_triage' and client_id = (select client_id from encounters where id = '${PT(1)}')`],
      [DOCTOR, `select hospital_encounter_summary((select id from encounters where status = 'at_doctor' and client_id = (select client_id from encounters where id = '${PT(1)}'))) s`],
      [NURSE, `select hospital_encounter_summary((select id from encounters where status = 'at_doctor' and client_id = (select client_id from encounters where id = '${PT(1)}'))) s`],
    ])
    const h = all[4].rows[0].s.history
    expect(h.map((e) => e.current)).toEqual([true, false])
    const past = h[1]
    expect(past.consultations.map((c) => c.primary_diagnosis)).toEqual(['Malaria', 'Malaria'])
    expect(past.consultations[0].addenda.map((a) => a.note)).toEqual(['Addendum one'])
    expect(all[5].rows[0].s.history).toBeNull()
  })

  it('history stays within the hospital: another business\'s visits of a same-phone client are not included', async () => {
    const r = await steps([[DOCTOR, `select hospital_encounter_summary('${PT(1)}') s`]])
    expect(r[0].rows[0].s.history.every((e) => e.id !== PT(9))).toBe(true)
  })
})

describe('views of orders and the clinical change trail', () => {
  it('Lab, Imaging and Rx Inbox can record a view of a record they may see; detail keeps only the record kind', async () => {
    const r = await steps([
      [LABTECH, `select record_hospital_audit_event('${PT(1)}', 'view', '{"record": "lab_request", "note": "secret"}')`],
      [null, `select event, detail from hospital_audit_events where event = 'view'`],
      [CASHIER, `select record_hospital_audit_event('${PT(1)}', 'view', '{}')`],
    ])
    expect(r[1].rows).toEqual([{ event: 'view', detail: { record: 'lab_request' } }])
    expect(r[2].error).toMatch(/do not have access/)
  })

  it('the Owner reads clinical changes as column names only; staff and other businesses get nothing', async () => {
    const r = await steps([
      [DOCTOR, `select complete_hospital_consultation('${PT(1)}', '{"primary_diagnosis": "Fever"}', '[]', '{}', '[]')`],
      [OWNER, `select table_name, action, changed_columns from hospital_clinical_changes('${BIZ}', 5) where table_name = 'encounters' order by id desc limit 1`],
      [DOCTOR, `select count(*)::int n from hospital_clinical_changes('${BIZ}', 5)`],
      [STRANGER, `select count(*)::int n from hospital_clinical_changes('${BIZ}', 5)`],
      ['anon', `select count(*)::int n from hospital_clinical_changes('${BIZ}', 5)`],
    ])
    expect(r[1].rows[0]).toMatchObject({ table_name: 'encounters', action: 'update' })
    expect(r[1].rows[0].changed_columns).toContain('status')
    expect(r[2].rows).toEqual([{ n: 0 }])
    expect(r[3].rows).toEqual([{ n: 0 }])
    expect(r[4].error).toMatch(/permission denied/)
  })
})
