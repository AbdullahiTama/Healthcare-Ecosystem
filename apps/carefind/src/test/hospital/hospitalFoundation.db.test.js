// @vitest-environment node
// carehub_20270208_hospital_foundation (Hospital Model Phase 1) on PGlite, after the Phase 0 migrations, with the live
// helpers and grants (hospitalFixture). Every case runs as a real signed-in role inside a rolled-back transaction.
// docs/architecture/Hospital-Phase-1-Foundation.md
import { describe, it, expect, beforeAll, vi } from 'vitest'
import {
  createHospitalDb, BIZ, OTHER, OWNER, CASHIER, STRANGER, RECEPTION, NURSE, DOCTOR, LABTECH, PHARMACIST, RADIOGRAPHER,
  LAB, LAB_OWNER, ADMIN, PT, USERS,
} from './hospitalFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

// A second hospital (another tenant), a branch of BIZ, and more BIZ staff.
const HOSP2 = 'e1000000-0000-4000-8000-000000000001'
const BRANCH = 'e2000000-0000-4000-8000-000000000001'
const OWNER2 = 'owner@hosp2.ng', DOCTOR2_OTHER = 'doctor@hosp2.ng', BRANCH_NURSE = 'nurse@branch.ng'
const HOSP_ADMIN = 'admin@hosp.ng', DOCTOR_B = 'doctor2@hosp.ng', SETUP_ROLE = 'setup@hosp.ng', PHARM_CASHIER = 'cashier@other.ng'
const IDS = {
  ...USERS,
  [OWNER2]: '30000000-0000-4000-8000-000000000001', [DOCTOR2_OTHER]: '30000000-0000-4000-8000-000000000002',
  [BRANCH_NURSE]: '30000000-0000-4000-8000-000000000003', [HOSP_ADMIN]: '30000000-0000-4000-8000-000000000004',
  [DOCTOR_B]: '30000000-0000-4000-8000-000000000005', [SETUP_ROLE]: '30000000-0000-4000-8000-000000000006',
  [PHARM_CASHIER]: '30000000-0000-4000-8000-000000000007', 'radio2@hosp.ng': '30000000-0000-4000-8000-000000000008',
}
const U = (n) => 'f1000000-0000-4000-8000-00000000000' + n // units of BIZ
const U2 = 'f2000000-0000-4000-8000-000000000001' // a unit of HOSP2
const PT2 = 'a2000000-0000-4000-8000-000000000001' // a visit at HOSP2
const LABREQ = 'c5000000-0000-4000-8000-000000000001'
const IMG = 'c6000000-0000-4000-8000-000000000001'
const RX = 'c4000000-0000-4000-8000-000000000001'

let db, ADA, AUDIT0
beforeAll(async () => {
  db = await createHospitalDb({ upTo: 'foundation' })
  await db.exec(`
    insert into businesses (id, name, email, owner_name, business_type) values ('${HOSP2}', 'Hosp Two', '${OWNER2}', 'Owen', 'hospital');
    insert into businesses (id, name, email, owner_name, business_type, parent_business_id) values ('${BRANCH}', 'Hosp Branch', null, 'Branch', 'hospital', '${BIZ}');
    insert into staff (business_id, full_name, email, role) values
      ('${HOSP2}', 'Dr Two', '${DOCTOR2_OTHER}', 'Doctor'), ('${BRANCH}', 'Branch Nurse', '${BRANCH_NURSE}', 'Nurse'),
      ('${BIZ}', 'Ada Admin', '${HOSP_ADMIN}', 'Hospital Administrator'), ('${BIZ}', 'Dr Bola', '${DOCTOR_B}', 'Doctor'),
      ('${BIZ}', 'Sam Setup', '${SETUP_ROLE}', 'Setup Lead'), ('${OTHER}', 'Pat Cashier', '${PHARM_CASHIER}', 'Cashier'),
      ('${HOSP2}', 'Preset Radio', 'radio2@hosp.ng', 'Radiographer');
    insert into roles (business_id, name, permissions) values ('${BIZ}', 'Setup Lead', '{"nav": ["dashboard", "hospital-setup", "doctor"]}');
    insert into hospital_units (id, business_id, parent_id, kind, name) values
      ('${U(1)}', '${BIZ}', null, 'department', 'Medicine'),
      ('${U(2)}', '${BIZ}', null, 'department', 'Cardiology'),
      ('${U(3)}', '${BIZ}', '${U(1)}', 'ward', 'Medical Ward'),
      ('${U(4)}', '${BIZ}', '${U(3)}', 'bed', 'Bed 1'),
      ('${U2}', '${HOSP2}', null, 'department', 'OPD');
    insert into clients (id, business_id, full_name, phone) values ('c9000000-0000-4000-8000-000000000001', '${HOSP2}', 'Two Patient', '0700000002');
    insert into patients (id, business_id, client_id, reg_no, full_name, status) values
      ('${PT2}', '${HOSP2}', 'c9000000-0000-4000-8000-000000000001', 'H2-1', '', 'at_doctor');
  `)
  ADA = (await db.query(`select client_id from patients where id = '${PT(1)}'`)).rows[0].client_id
  // Everything above is set-up; the audit cases read only what they themselves cause.
  AUDIT0 = (await db.query(`select coalesce(max(id), 0)::int n from hospital_audit_events`)).rows[0].n
})

/** Statements as a signed-in user (or anon for null) in one rolled-back transaction: { out } or { error }. */
async function as(email, sql) {
  await db.exec('begin')
  try {
    if (email) await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: IDS[email], email, role: 'authenticated' })])
    await db.exec(`set local role ${email ? 'authenticated' : 'anon'}`)
    const out = []
    for (const s of [].concat(sql)) out.push((await db.query(s)).rows)
    return { out }
  } catch (e) {
    return { error: e.message }
  } finally {
    await db.exec('rollback')
  }
}

/** Several steps, each as its user ([email|null, sql]; null = database owner), in one rolled-back transaction. */
async function steps(list) {
  const out = []
  await db.exec('begin')
  try {
    for (const [email, sql] of list) {
      await db.exec('savepoint s')
      try {
        if (email) {
          await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: IDS[email], email, role: 'authenticated' })])
          await db.exec('set local role authenticated')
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
const rows = (r) => { if (r.error) throw new Error(r.error); return r.out[r.out.length - 1] }
const restrict = `insert into hospital_facility_settings (business_id, restrict_to_assigned_units) values ('${BIZ}', true)`
const staffId = (email) => `(select id from staff where email = '${email}')`

describe('business-model boundary', () => {
  it('a pharmacy, a laboratory and the platform admin cannot configure hospital units', async () => {
    expect((await as(STRANGER, `insert into hospital_units (business_id, kind, name) values ('${OTHER}', 'department', 'X')`)).error)
      .toMatch(/row-level security|only be set up for a hospital/)
    expect((await as(LAB_OWNER, `insert into hospital_units (business_id, kind, name) values ('${LAB}', 'department', 'X')`)).error)
      .toMatch(/row-level security|only be set up for a hospital/)
    expect((await as(ADMIN, `insert into hospital_units (business_id, kind, name) values ('${BIZ}', 'department', 'X')`)).error).toMatch(/row-level security/)
    // Even the database owner cannot attach hospital configuration to a non-hospital.
    expect((await steps([[null, `insert into hospital_units (business_id, kind, name) values ('${OTHER}', 'department', 'X')`]]))[0].error)
      .toMatch(/only be set up for a hospital/)
  })

  it('non-hospital members see no hospital configuration and get no access from hospital_my_access', async () => {
    expect(rows(await as(STRANGER, `select count(*)::int n from hospital_units`))).toEqual([{ n: 0 }])
    expect(rows(await as(STRANGER, `select hospital_my_access('${OTHER}') a`))[0].a).toEqual({ modules: [], can_configure: false })
    expect(rows(await as(LAB_OWNER, `select hospital_my_access('${LAB}') a`))[0].a).toEqual({ modules: ['lab'], can_configure: false })
  })

  it('anon has no access to any new table or function', async () => {
    expect((await as(null, `select * from hospital_units`)).error).toMatch(/permission denied/)
    expect((await as(null, `select * from hospital_audit_events`)).error).toMatch(/permission denied/)
    expect((await as(null, `select hospital_my_access('${BIZ}')`)).error).toMatch(/permission denied/)
    expect((await as(null, `select hospital_encounter_summary('${PT(1)}')`)).error).toMatch(/permission denied/)
  })
})

describe('tenant isolation and IDOR', () => {
  it('another hospital\'s owner cannot read or attach to this hospital\'s units, staff or visits', async () => {
    expect(rows(await as(OWNER2, `select id from hospital_units`))).toEqual([{ id: U2 }])
    expect((await as(OWNER2, `insert into hospital_units (business_id, parent_id, kind, name) values ('${HOSP2}', '${U(1)}', 'ward', 'Stolen')`)).error)
      .toMatch(/not part of this facility/)
    expect((await as(OWNER2, `insert into hospital_staff_assignments (business_id, staff_id, unit_id) values ('${HOSP2}', ${staffId(DOCTOR)}, '${U2}')`)).error)
      .toMatch(/not a member of this facility/)
    expect((await as(OWNER2, `insert into hospital_staff_assignments (business_id, staff_id, unit_id) values ('${BIZ}', ${staffId(DOCTOR)}, '${U(1)}')`)).error)
      .toMatch(/row-level security/)
    expect((await as(OWNER2, `select hospital_encounter_summary('${PT(1)}')`)).error).toMatch(/do not have access/)
    expect(rows(await as(OWNER2, `select count(*)::int n from patients where business_id = '${BIZ}'`))).toEqual([{ n: 0 }])
  })

  it('a doctor of another hospital cannot act on this hospital\'s records by id', async () => {
    expect((await as(DOCTOR2_OTHER, `select complete_hospital_consultation('${PT(1)}', '{"primary_diagnosis": "x"}', '[]', '{}', '[]')`)).error)
      .toMatch(/Only a doctor of this hospital/)
    expect((await as(DOCTOR2_OTHER, `select record_hospital_audit_event('${PT(1)}', 'print', '{}')`)).error).toMatch(/do not have access/)
    expect((await as(DOCTOR, `select hospital_encounter_summary('${PT2}')`)).error).toMatch(/do not have access/)
  })

  it('a registration cannot use another hospital\'s unit', async () => {
    expect((await as(RECEPTION, `select register_hospital_visit('${BIZ}', null, '{"full_name": "New", "phone": "08099990000"}', '{"unit_id": "${U2}"}')`)).error)
      .toMatch(/active department or service point of this hospital/)
  })
})

describe('facility and branch isolation', () => {
  it('a branch\'s staff see nothing of the parent hospital; the parent owner sees the branch (owner tree)', async () => {
    expect(rows(await as(BRANCH_NURSE, `select count(*)::int n from hospital_units where business_id = '${BIZ}'`))).toEqual([{ n: 0 }])
    expect(rows(await as(BRANCH_NURSE, `select hospital_my_access('${BIZ}') a`))[0].a).toEqual({ modules: [], can_configure: false })
    expect(rows(await as(BRANCH_NURSE, `select hospital_my_access('${BRANCH}') a`))[0].a).toEqual({ modules: ['triage'], can_configure: false })
    expect(rows(await as(OWNER, `select hospital_can_configure('${BRANCH}') ok`))).toEqual([{ ok: true }])
  })

  it('a unit belongs to one facility: it cannot move, nor change kind, nor nest a bed outside a ward or room', async () => {
    expect((await as(OWNER, `update hospital_units set business_id = '${BRANCH}' where id = '${U(1)}'`)).error).toMatch(/cannot be moved/)
    expect((await as(OWNER, `update hospital_units set kind = 'ward' where id = '${U(1)}'`)).error).toMatch(/change its kind/)
    expect((await as(OWNER, `insert into hospital_units (business_id, parent_id, kind, name) values ('${BIZ}', '${U(1)}', 'bed', 'B')`)).error).toMatch(/ward or a room/)
    expect((await as(OWNER, `insert into hospital_units (business_id, parent_id, kind, name) values ('${BIZ}', '${U(4)}', 'room', 'R')`)).error).toMatch(/inside a bed/)
    expect((await as(OWNER, `update hospital_units set parent_id = '${U(3)}' where id = '${U(1)}'`)).error).toMatch(/inside itself/)
    expect((await as(OWNER, `delete from hospital_units where id = '${U(4)}'`)).error).toMatch(/permission denied/)
  })
})

describe('roles', () => {
  it('Radiographer preset (no roles row) gets Imaging; Pharmacist Rx Inbox; the Cashier nothing', async () => {
    // HOSP2 has no roles row named Radiographer, so this is the preset (at BIZ a custom role of that name decides).
    expect(rows(await as('radio2@hosp.ng', `select hospital_clinical_modules('${HOSP2}') m`))[0].m).toEqual(['imaging'])
    expect(rows(await as(PHARMACIST, `select hospital_clinical_modules('${BIZ}') m`))[0].m).toEqual(['rx_inbox'])
    expect(rows(await as(CASHIER, `select hospital_my_access('${BIZ}') a`))[0].a).toEqual({ modules: [], can_configure: false })
  })

  it('the Hospital Administrator configures the facility and reads no clinical record', async () => {
    expect(rows(await as(HOSP_ADMIN, `select hospital_my_access('${BIZ}') a`))[0].a).toEqual({ modules: [], can_configure: true })
    expect(rows(await as(HOSP_ADMIN, [`insert into hospital_units (business_id, kind, name) values ('${BIZ}', 'service_point', 'Front desk')`,
      `select count(*)::int n from hospital_units where name = 'Front desk'`]))).toEqual([{ n: 1 }])
    expect(rows(await as(HOSP_ADMIN, `select count(*)::int n from patients`))).toEqual([{ n: 0 }])
    expect(rows(await as(HOSP_ADMIN, `select count(*)::int n from consultations`))).toEqual([{ n: 0 }])
  })

  it('a custom role with hospital-setup ticked may configure; a doctor or nurse may not', async () => {
    expect(rows(await as(SETUP_ROLE, `select hospital_my_access('${BIZ}') a`))[0].a).toEqual({ modules: ['doctor'], can_configure: true })
    expect((await as(DOCTOR, `insert into hospital_units (business_id, kind, name) values ('${BIZ}', 'department', 'ENT')`)).error).toMatch(/row-level security/)
    expect((await as(NURSE, `insert into hospital_services (business_id, service, enabled) values ('${BIZ}', 'laboratory', false)`)).error).toMatch(/row-level security/)
  })
})

describe('service activation', () => {
  it('switching the laboratory off removes the lab module and its data for everyone, the owner included', async () => {
    const r = await steps([
      [OWNER, `insert into hospital_services (business_id, service, enabled) values ('${BIZ}', 'laboratory', false)`],
      [LABTECH, `select hospital_clinical_modules('${BIZ}') m`],
      [LABTECH, `select count(*)::int n from lab_requests`],
      [OWNER, `select hospital_clinical_modules('${BIZ}') m`],
      [DOCTOR, `select hospital_clinical_modules('${BIZ}') m`],
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[1].rows[0].m).toEqual([])
    expect(r[2].rows).toEqual([{ n: 0 }])
    expect(r[3].rows[0].m).toEqual(['reception', 'triage', 'doctor', 'rx_inbox', 'imaging'])
    expect(r[4].rows[0].m).toEqual(['doctor'])
  })

  it('a hospital with no service rows keeps every module; services outside the current modules are refused', async () => {
    expect(rows(await as(OWNER, `select hospital_clinical_modules('${BIZ}') m`))[0].m).toEqual(['reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging'])
    expect((await as(OWNER, `insert into hospital_services (business_id, service, enabled) values ('${BIZ}', 'inpatient', true)`)).error).toMatch(/check constraint/)
  })
})

describe('unit scope (care relationship)', () => {
  const inCardiology = `update patients set unit_id = '${U(2)}' where id = '${PT(1)}'`
  it('off by default: every doctor sees every visit', async () => {
    const r = await steps([[null, inCardiology], [DOCTOR, `select count(*)::int n from patients where id = '${PT(1)}'`]])
    expect(r[1].rows).toEqual([{ n: 1 }])
  })

  it('when restricted, a doctor sees and acts on visits of their units (and child units) only; the owner sees all', async () => {
    const r = await steps([
      [null, restrict], [null, inCardiology],
      [null, `insert into hospital_staff_assignments (business_id, staff_id, unit_id) values ('${BIZ}', ${staffId(DOCTOR)}, '${U(1)}')`],
      [DOCTOR, `select count(*)::int n from patients where id = '${PT(1)}'`],
      [DOCTOR, `select count(*)::int n from triage where patient_id = '${PT(1)}'`],
      [DOCTOR, `select complete_hospital_consultation('${PT(1)}', '{"primary_diagnosis": "x"}', '[]', '{}', '[]')`],
      [OWNER, `select count(*)::int n from patients where id = '${PT(1)}'`],
      [null, `update patients set unit_id = '${U(3)}' where id = '${PT(1)}'`], // the Medical Ward, inside Medicine
      [DOCTOR, `select count(*)::int n from patients where id = '${PT(1)}'`],
      [DOCTOR_B, `select count(*)::int n from patients where id = '${PT(1)}'`],
      [NURSE, `select count(*)::int n from patients where id = '${PT(2)}'`], // PT(2) has no unit: visible
    ])
    expect(r[3].rows).toEqual([{ n: 0 }])
    expect(r[4].rows).toEqual([{ n: 0 }])
    expect(r[5].error).toMatch(/Only a doctor of this hospital/)
    expect(r[6].rows).toEqual([{ n: 1 }])
    expect(r[8].rows).toEqual([{ n: 1 }])
    expect(r[9].rows).toEqual([{ n: 0 }])
    expect(r[10].rows).toEqual([{ n: 1 }])
  })

  it('a visit\'s unit must be an active department, unit, ward or service point of its hospital', async () => {
    expect((await steps([[null, `update patients set unit_id = '${U(4)}' where id = '${PT(1)}'`]]))[0].error).toMatch(/active department/)
    expect((await steps([[null, `update patients set unit_id = '${U2}' where id = '${PT(1)}'`]]))[0].error).toMatch(/active department/)
  })
})

describe('visit closing time', () => {
  it('backfills closed visits once, and stamps a visit when it closes', async () => {
    const r = await steps([
      [null, `update patients set status = 'discharged' where id = '${PT(2)}'`],
      [null, `select closed_at is not null c from patients where id = '${PT(2)}'`],
      [null, `update patients set closed_at = null where id = '${PT(2)}'`],
      [null, `select closed_at is null c from patients where id = '${PT(2)}'`],
      [null, `update patients set closed_at = created_at::timestamptz where id = '${PT(2)}' and closed_at is null`],
      [null, `select closed_at is not null c from patients where id = '${PT(2)}'`],
      [null, `update patients set status = 'at_triage' where id = '${PT(2)}'`],
      [null, `select closed_at is null c from patients where id = '${PT(2)}'`],
    ])
    expect(r[1].rows).toEqual([{ c: true }])
    expect(r[5].rows).toEqual([{ c: true }]) // the backfill's update is not undone by the trigger
    expect(r[7].rows).toEqual([{ c: true }])
  })
})

describe('direct writes are refused outside the flows (audit P1, P2, P5, P6, P7, P9)', () => {
  it('a pharmacist cannot rewrite a prescription', async () => {
    expect((await as(PHARMACIST, `update prescriptions set medicines = '[{"name": "Tramadol"}]' where id = '${RX}'`)).error).toMatch(/cannot be changed/)
  })
  it('a lab technician cannot discharge a patient; a nurse cannot reopen a closed visit; reception cannot rewrite reg_no or pay status', async () => {
    expect((await as(LABTECH, `update patients set status = 'discharged' where id = '${PT(1)}'`)).error).toMatch(/moves along only through/)
    const r = await steps([[null, `update patients set status = 'discharged' where id = '${PT(2)}'`],
      [NURSE, `update patients set status = 'at_doctor' where id = '${PT(2)}'`]])
    expect(r[1].error).toMatch(/moves along only through/)
    expect((await as(RECEPTION, `update patients set pay_status = 'Waived' where id = '${PT(2)}'`)).error).toMatch(/moves along only through/)
  })
  it('the deployed Triage screen\'s one direct update still works', async () => {
    expect(rows(await as(NURSE, `update patients set status = 'at_doctor' where id = '${PT(2)}' returning status`))).toEqual([{ status: 'at_doctor' }])
  })
  it('the lab cannot change the tests; imaging cannot change the scan or store a javascript: link', async () => {
    expect((await as(LABTECH, `update lab_requests set tests = '[{"name": "Nothing"}]' where id = '${LABREQ}'`)).error).toMatch(/cannot be changed/)
    expect(rows(await as(LABTECH, `update lab_requests set status = 'completed' where id = '${LABREQ}' returning status`))).toEqual([{ status: 'completed' }])
    expect((await as(RADIOGRAPHER, `update imaging_requests set scan_type = 'MRI' where id = '${IMG}'`)).error).toMatch(/cannot be changed/)
    expect((await as(RADIOGRAPHER, `update imaging_requests set report_url = 'javascript:alert(1)' where id = '${IMG}'`)).error).toMatch(/report_url_https/)
  })
  it('one lab result per request (audit P8); registration numbers are unique', async () => {
    const r = await steps([
      [LABTECH, `insert into lab_results (lab_request_id, patient_id, business_id, results) values ('${LABREQ}', '${PT(1)}', '${BIZ}', '[]')`],
      [LABTECH, `insert into lab_results (lab_request_id, patient_id, business_id, results) values ('${LABREQ}', '${PT(1)}', '${BIZ}', '[]')`],
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[1].error).toMatch(/already has its results/)
    expect((await as(RECEPTION, `select register_hospital_visit('${BIZ}', null, '{"full_name": "Dup", "phone": "08012121212"}', '{"reg_no": "REG-1"}')`)).error)
      .toMatch(/registration number is already in use/)
  })
})

describe('the clinical functions', () => {
  it('registration keeps working and records the unit (regression)', async () => {
    const r = await steps([
      [RECEPTION, `select register_hospital_visit('${BIZ}', null, '{"full_name": "Chidi Eze", "phone": "0812 345 6789", "insurance": "NHIS"}', '{"unit_id": "${U(1)}"}') r`],
      [null, `select p.status, p.department, p.unit_id, c.insurance from patients p join clients c on c.id = p.client_id where c.full_name = 'Chidi Eze'`],
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[0].rows[0].r).toMatchObject({ status: 'at_triage', unit_id: U(1) })
    expect(r[1].rows).toEqual([{ status: 'at_triage', department: 'Medicine', unit_id: U(1), insurance: 'NHIS' }])
  })

  it('triage records vitals and moves the visit in one step, with the nurse from the session; only from at_triage', async () => {
    const r = await steps([
      [NURSE, `select record_hospital_triage('${PT(2)}', '{"bp": "120/80", "allergies": "Sulfa"}') r`],
      [null, `select t.nurse_name, t.allergies, p.status from triage t join patients p on p.id = t.patient_id where t.patient_id = '${PT(2)}'`],
      [NURSE, `select record_hospital_triage('${PT(2)}', '{}')`],
      [RECEPTION, `select record_hospital_triage('${PT(2)}', '{}')`],
    ])
    expect(r[0].rows[0].r).toMatchObject({ status: 'at_doctor' })
    expect(r[1].rows).toEqual([{ nurse_name: 'Nkem Nurse', allergies: 'Sulfa', status: 'at_doctor' }])
    expect(r[2].error).toMatch(/not waiting for triage/)
    expect(r[3].error).toMatch(/Only triage/)
  })

  it('the consultation message no longer carries the diagnosis (audit P3); reception cannot read the diagnosis', async () => {
    const r = await steps([
      [DOCTOR, `select complete_hospital_consultation('${PT(1)}', '{"primary_diagnosis": "HIV stage 2"}', '[]', '{"tests": ["CD4"]}', '[]')`],
      [RECEPTION, `select string_agg(message, ' | ') m from patient_messages where patient_id = '${PT(1)}'`],
      [RECEPTION, `select count(*)::int n from consultations`],
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[1].rows[0].m).not.toMatch(/HIV/)
    expect(r[1].rows[0].m).toMatch(/Consultation complete\. Sent to: lab\./)
    expect(r[2].rows).toEqual([{ n: 0 }])
  })

  it('the lab completes a request atomically, once, with no result text in the thread', async () => {
    const r = await steps([
      [LABTECH, `select complete_lab_request('${LABREQ}', '[{"test_name": "FBC", "result": "low"}]', 'anaemia') r`],
      [LABTECH, `select complete_lab_request('${LABREQ}', '[{"test_name": "FBC", "result": "x"}]', '')`],
      [null, `select (select status from lab_requests where id = '${LABREQ}') s, (select count(*)::int from lab_results where lab_request_id = '${LABREQ}') n,
                     (select message from patient_messages where message_type = 'lab_result') m`],
      [DOCTOR, `select complete_lab_request('${LABREQ}', '[{}]', '')`],
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[1].error).toMatch(/already has its results/)
    expect(r[2].rows).toEqual([{ s: 'completed', n: 1, m: 'Lab results are ready for the doctor.' }])
    expect(r[3].error).toMatch(/Only the laboratory/)
  })

  it('imaging reports with an https link only', async () => {
    expect((await as(RADIOGRAPHER, `select complete_imaging_request('${IMG}', 'Normal chest', 'javascript:alert(1)')`)).error).toMatch(/https/)
    expect(rows(await as(RADIOGRAPHER, `select complete_imaging_request('${IMG}', 'Normal chest', 'https://pacs.example/1') r`))[0].r)
      .toMatchObject({ status: 'completed' })
  })

  it('the encounter summary reads the patient from the client and is audited as a view', async () => {
    const r = await steps([
      [null, `update clients set insurance = 'Hygeia' where id = (select client_id from patients where id = '${PT(1)}')`],
      [DOCTOR, `select hospital_encounter_summary('${PT(1)}') s`],
      [null, `select event, subject_type, subject_id, actor_name, patient_client_id is not null has_client, detail from hospital_audit_events where event = 'view' and id > ${AUDIT0}`],
      [LABTECH, `select hospital_encounter_summary('${PT(1)}')`],
    ])
    const s = r[1].rows[0].s
    expect(s.patient).toMatchObject({ full_name: 'Ada Obi', insurance: 'Hygeia' })
    expect(s.triage).toMatchObject({ allergies: 'Penicillin' })
    expect(s.visit).toMatchObject({ id: PT(1), status: 'at_doctor' })
    expect(r[2].rows).toEqual([{ event: 'view', subject_type: 'encounter', subject_id: PT(1), actor_name: 'Dr Dayo', has_client: true, detail: {} }])
    expect(r[3].error).toMatch(/do not have access/)
  })
})

describe('patient identity at a hospital', () => {
  const clientOf = () => `'${ADA}'`
  it('only reception or the owner change a patient\'s details; a hospital Cashier or doctor cannot', async () => {
    expect((await as(CASHIER, `update clients set insurance = 'X' where id = ${clientOf()}`)).error).toMatch(/only reception or the owner/)
    expect((await as(DOCTOR, `update clients set full_name = 'X' where id = ${clientOf()}`)).error).toMatch(/only reception or the owner/)
    expect(rows(await as(RECEPTION, `update clients set insurance = 'AXA' where id = ${clientOf()} returning insurance`))).toEqual([{ insurance: 'AXA' }])
    expect(rows(await as(OWNER, `update clients set insurance = 'AXA' where id = ${clientOf()} returning insurance`))).toEqual([{ insurance: 'AXA' }])
  })
  it('other business types are untouched: a pharmacy cashier still edits their customers', async () => {
    const r = await steps([
      [null, `insert into clients (id, business_id, full_name, phone) values ('c9000000-0000-4000-8000-000000000009', '${OTHER}', 'Shop Customer', '0811')`],
      [PHARM_CASHIER, `update clients set full_name = 'Shop Customer B' where id = 'c9000000-0000-4000-8000-000000000009' returning full_name`],
    ])
    expect(r[1]).toEqual({ rows: [{ full_name: 'Shop Customer B' }] })
  })
  it('there is still one patient record: the visit holds no identity of its own', async () => {
    const r = await steps([[RECEPTION, `update clients set full_name = 'Ada Renamed' where id = ${clientOf()}`],
      [null, `select full_name from patients where id = '${PT(1)}'`]])
    expect(r[1].rows).toEqual([{ full_name: 'Ada Renamed' }])
  })
})

describe('audit events', () => {
  it('configuration and assignment changes are recorded with column names, not values; members cannot read the trail', async () => {
    const r = await steps([
      [OWNER, `update hospital_units set name = 'General Medicine' where id = '${U(1)}'`],
      [OWNER, `insert into hospital_staff_assignments (business_id, staff_id, unit_id, is_lead) values ('${BIZ}', ${staffId(DOCTOR)}, '${U(1)}', true)`],
      [OWNER, `select event, subject_type, detail from hospital_audit_events where id > ${AUDIT0} order by id`],
      [DOCTOR, `select count(*)::int n from hospital_audit_events`],
    ])
    expect(r[2].rows).toEqual([
      { event: 'config_change', subject_type: 'hospital_units', detail: { op: 'update', changed: ['name'] } },
      { event: 'permission_change', subject_type: 'hospital_staff_assignments', detail: { op: 'insert', changed: [] } },
    ])
    expect(r[3].rows).toEqual([{ n: 0 }])
  })

  it('staff role changes and roles are audited at hospitals only', async () => {
    const r = await steps([
      [null, `update staff set role = 'Doctor' where email = '${NURSE}'`],
      [null, `update staff set role = 'Manager' where email = '${PHARM_CASHIER}'`],
      [null, `update roles set permissions = '{"nav": ["imaging", "lab"]}' where business_id = '${BIZ}' and name = 'Radiographer'`],
      [null, `select business_id, subject_type, detail ->> 'role' r, detail ->> 'previous_role' p from hospital_audit_events where event = 'permission_change' and id > ${AUDIT0} order by id`],
    ])
    expect(r[3].rows).toEqual([
      { business_id: BIZ, subject_type: 'staff', r: 'Doctor', p: 'Nurse' },
      { business_id: BIZ, subject_type: 'role', r: 'Radiographer', p: null },
    ])
  })

  it('prints, exports and disclosures are recorded with safe detail only; other events cannot be forged', async () => {
    const r = await steps([
      [DOCTOR, `select record_hospital_audit_event('${PT(1)}', 'print', '{"format": "pdf", "note": "Patient has HIV"}')`],
      [null, `select event, detail from hospital_audit_events where event = 'print'`],
      [DOCTOR, `select record_hospital_audit_event('${PT(1)}', 'sign', '{}')`],
      [CASHIER, `select record_hospital_audit_event('${PT(1)}', 'export', '{}')`],
    ])
    expect(r[1].rows).toEqual([{ event: 'print', detail: { format: 'pdf' } }])
    expect(r[2].error).toMatch(/Only a print, an export or a disclosure/)
    expect(r[3].error).toMatch(/do not have access/)
  })

  it('the trail is append-only for everyone, and nobody but the functions writes it', async () => {
    const r = await steps([
      [OWNER, `select record_hospital_audit_event('${PT(1)}', 'export', '{}')`],
      [OWNER, `insert into hospital_audit_events (business_id, event, subject_type) values ('${BIZ}', 'view', 'encounter')`],
      [null, `update hospital_audit_events set event = 'view'`],
      [null, `delete from hospital_audit_events`],
    ])
    expect(r[1].error).toMatch(/permission denied/)
    expect(r[2].error).toMatch(/cannot be changed or deleted/)
    expect(r[3].error).toMatch(/cannot be changed or deleted/)
  })
})

describe('configuration versions', () => {
  it('draft -> approved -> active; a newer activated version retires the older; approved definitions are frozen', async () => {
    const r = await steps([
      [HOSP_ADMIN, `select hospital_config_create_draft('${BIZ}', 'form', 'triage.vitals', '{"fields": ["bp"]}', 'first') r`],
      [HOSP_ADMIN, `select hospital_config_transition((select id from hospital_config_versions where version = 1), 'approve')`],
      [HOSP_ADMIN, `select hospital_config_update_draft((select id from hospital_config_versions where version = 1), '{"fields": []}')`],
      [HOSP_ADMIN, `select hospital_config_transition((select id from hospital_config_versions where version = 1), 'activate')`],
      [OWNER, `select hospital_config_create_draft('${BIZ}', 'form', 'triage.vitals', '{"fields": ["bp", "spo2"]}', 'second') r`],
      [OWNER, `select hospital_config_transition((select id from hospital_config_versions where version = 2), 'activate')`],
      [OWNER, `select hospital_config_transition((select id from hospital_config_versions where version = 2), 'approve')`],
      [OWNER, `select hospital_config_transition((select id from hospital_config_versions where version = 2), 'activate')`],
      [null, `select version, status, approved_by_name from hospital_config_versions order by version`],
      [DOCTOR, `select version from hospital_config_versions`],
      [DOCTOR, `select hospital_config_create_draft('${BIZ}', 'form', 'x', '{}', '')`],
      [OWNER, `update hospital_config_versions set status = 'active'`],
      [null, `select event, detail ->> 'op' op from hospital_audit_events where subject_type = 'config_version' order by id`],
    ])
    expect(r[0].rows[0].r).toMatchObject({ version: 1, status: 'draft' })
    expect(r[2].error).toMatch(/cannot be edited/)
    expect(r[5].error).toMatch(/cannot be given the action/)
    expect(r[8].rows).toEqual([{ version: 1, status: 'retired', approved_by_name: 'Ada Admin' }, { version: 2, status: 'active', approved_by_name: 'Tama' }])
    expect(r[9].rows).toEqual([{ version: 2 }])
    expect(r[10].error).toMatch(/Only the owner or a hospital administrator/)
    expect(r[11].error).toMatch(/permission denied/)
    expect(r[12].rows.map((x) => x.event + ':' + (x.op || ''))).toEqual([
      'config_change:draft', 'approve:', 'config_change:activate', 'config_change:draft', 'approve:', 'config_change:activate'])
  })
})
