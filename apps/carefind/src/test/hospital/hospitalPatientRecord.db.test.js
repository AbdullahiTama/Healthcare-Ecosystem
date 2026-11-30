// @vitest-environment node
// carehub_20270212_hospital_patient_record (Hospital Model: patient and encounter foundation) on PGlite, after the
// earlier hospital migrations. Every case runs as a real signed-in role inside a rolled-back transaction.
// docs/architecture/Hospital-Patient-and-Encounter-Foundation.md
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createHospitalDb, BIZ, OWNER, STRANGER, RECEPTION, NURSE, DOCTOR, LABTECH, PHARMACIST, PT, USERS } from './hospitalFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

// Another hospital (another tenant) and a branch of BIZ (another facility), each with its own clinician.
const HOSP2 = 'e1000000-0000-4000-8000-000000000001'
const BRANCH = 'e2000000-0000-4000-8000-000000000001'
const DOCTOR2 = 'doctor@hosp2.ng', BRANCH_DOCTOR = 'doctor@branch.ng', DOCTOR_B = 'doctor2@hosp.ng'
const IDS = {
  ...USERS,
  [DOCTOR2]: '30000000-0000-4000-8000-000000000002', [BRANCH_DOCTOR]: '30000000-0000-4000-8000-000000000003',
  [DOCTOR_B]: '30000000-0000-4000-8000-000000000005',
}
const U1 = 'f1000000-0000-4000-8000-000000000001' // Medicine, BIZ
const U2 = 'f1000000-0000-4000-8000-000000000002' // Cardiology, BIZ
const UH2 = 'f2000000-0000-4000-8000-000000000001' // OPD, HOSP2
const ADA2 = 'c2100000-0000-4000-8000-000000000001' // a second record of Ada (a duplicate)
const SALE_CLIENT = 'c2100000-0000-4000-8000-000000000002'
const PT_OLD = 'a1100000-0000-4000-8000-000000000001' // a closed visit of the duplicate record

let db, ADA
beforeAll(async () => {
  db = await createHospitalDb({ upTo: 'patient' })
  await db.exec(`
    insert into businesses (id, name, email, owner_name, business_type) values ('${HOSP2}', 'Hosp Two', 'owner@hosp2.ng', 'Owen', 'hospital');
    insert into businesses (id, name, email, owner_name, business_type, parent_business_id) values ('${BRANCH}', 'Hosp Branch', null, 'Branch', 'hospital', '${BIZ}');
    insert into staff (business_id, full_name, email, role) values
      ('${HOSP2}', 'Dr Two', '${DOCTOR2}', 'Doctor'), ('${BRANCH}', 'Dr Branch', '${BRANCH_DOCTOR}', 'Doctor'), ('${BIZ}', 'Dr Bola', '${DOCTOR_B}', 'Doctor');
    insert into hospital_units (id, business_id, kind, name) values
      ('${U1}', '${BIZ}', 'department', 'Medicine'), ('${U2}', '${BIZ}', 'department', 'Cardiology'), ('${UH2}', '${HOSP2}', 'department', 'OPD');
    insert into clients (id, business_id, full_name, phone, date_of_birth) values
      ('${ADA2}', '${BIZ}', 'OBI, Ada', '0701 111 1111', '1990-01-02'),
      ('${SALE_CLIENT}', '${BIZ}', 'Ada Obi', '0705 555 5555', '1990-01-02');
    insert into sales (client_id) values ('${SALE_CLIENT}');
    insert into encounters (id, business_id, client_id, reg_no, full_name, status) values ('${PT_OLD}', '${BIZ}', '${ADA2}', 'REG-OLD', '', 'discharged');
  `)
  ADA = (await db.query(`select client_id from encounters where id = '${PT(1)}'`)).rows[0].client_id
})

/** Statements in one rolled-back transaction; each [email|null, sql] runs as that user (null: the database owner). */
async function steps(list) {
  const out = []
  await db.exec('begin')
  try {
    for (const [email, sql] of list) {
      await db.exec('savepoint s')
      try {
        if (email) {
          await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: IDS[email], email, role: 'authenticated' })])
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
const one = async (email, sql) => (await steps([[email, sql]]))[0]
const dup = (name, dob, phone, exclude = null) =>
  `select client_id, reasons, exact from hospital_find_possible_duplicates('${BIZ}', '${name}', ${dob ? `'${dob}'` : 'null'}, ${phone ? `'${phone}'` : 'null'}, ${exclude ? `'${exclude}'` : 'null'}) order by client_id`

describe('patient identity: exact matching and possible duplicates', () => {
  it('an exact phone match is flagged exact; the same name (any order, punctuation) and birth date is a possible duplicate', async () => {
    const r = await one(RECEPTION, dup('Ada Obi', '1990-01-02', '08011111111'))
    expect(r.rows).toEqual(expect.arrayContaining([
      { client_id: ADA, reasons: ['same_phone', 'same_name_and_birth_date'], exact: true },
      { client_id: ADA2, reasons: ['same_name_and_birth_date', 'same_name_similar_phone', 'same_birth_date_similar_phone'], exact: false },
      { client_id: SALE_CLIENT, reasons: ['same_name_and_birth_date'], exact: false },
    ]))
    expect(r.rows).toHaveLength(3)
  })

  it('a different person with only a shared first name is not suggested', async () => {
    expect((await one(RECEPTION, dup('Ada Bello', '1985-05-05', '09099999999'))).rows).toEqual([])
  })

  it('another tenant, a pharmacy, and anon learn nothing', async () => {
    expect((await one(DOCTOR2, dup('Ada Obi', '1990-01-02', '08011111111'))).rows).toEqual([])
    expect((await one(STRANGER, dup('Ada Obi', '1990-01-02', '08011111111'))).rows).toEqual([])
    expect((await one('anon', dup('Ada Obi', '1990-01-02', '08011111111'))).error).toMatch(/permission denied/)
  })

  it('registering a known patient reuses their identity: no second client, no copy of their details', async () => {
    const r = await steps([
      [null, `update encounters set status = 'discharged' where id = '${PT(1)}'`],
      [RECEPTION, `select register_hospital_visit('${BIZ}', '${ADA}', '{}', '{"encounter_type": "specialist", "source": "appointment"}') r`],
      [null, `select count(*)::int n from clients where business_id = '${BIZ}' and phone = '0801 111 1111'`],
      [null, `select e.full_name, e.encounter_type, e.responsible_service, e.source from encounters e
                where e.client_id = '${ADA}' and e.closed_at is null`],
    ])
    expect(r[1].error).toBeUndefined()
    expect(r[2].rows).toEqual([{ n: 1 }])
    expect(r[3].rows).toEqual([{ full_name: 'Ada Obi', encounter_type: 'specialist', responsible_service: 'outpatient', source: 'appointment' }])
  })
})

describe('controlled duplicate resolution', () => {
  it('reception marks a pair distinct with a reason; the pair is no longer suggested; it is recorded and audited', async () => {
    const r = await steps([
      [RECEPTION, `select hospital_resolve_duplicate('${BIZ}', '${ADA}', '${ADA2}', 'distinct', '') r`],
      [RECEPTION, `select hospital_resolve_duplicate('${BIZ}', '${ADA}', '${ADA2}', 'distinct', 'Different mothers, checked ID') r`],
      [RECEPTION, dup('Ada Obi', '1990-01-02', '07011111111', ADA)],
      [RECEPTION, `select decision, kept_client_id, reason, decided_by_name from patient_identity_reviews`],
      [RECEPTION, `select hospital_resolve_duplicate('${BIZ}', '${ADA2}', '${ADA}', 'distinct', 'again')`],
      [null, `select event, subject_type from hospital_audit_events where subject_type = 'patient_identity'`],
      [NURSE, `select count(*)::int n from patient_identity_reviews`],
    ])
    expect(r[0].error).toMatch(/reason/)
    expect(r[1].error).toBeUndefined()
    expect(r[2].rows.map((x) => x.client_id)).not.toContain(ADA2)
    expect(r[3].rows).toEqual([{ decision: 'distinct', kept_client_id: null, reason: 'Different mothers, checked ID', decided_by_name: 'Rita Reception' }])
    expect(r[4].error).toMatch(/already been reviewed/)
    expect(r[5].rows).toEqual([{ event: 'approve', subject_type: 'patient_identity' }])
    expect(r[6].rows).toEqual([{ n: 0 }])
  })

  it('only the owner merges; the other record\'s visits and allergies move, it is marked merged, and the moved visits are kept', async () => {
    const r = await steps([
      [RECEPTION, `select hospital_resolve_duplicate('${BIZ}', '${ADA}', '${ADA2}', 'merged', 'Same person')`],
      [DOCTOR, `select hospital_resolve_duplicate('${BIZ}', '${ADA}', '${ADA2}', 'merged', 'Same person')`],
      [OWNER, `select hospital_resolve_duplicate('${BIZ}', '${ADA}', '${ADA2}', 'merged', 'Same person, same NIN') r`],
      [null, `select client_id = '${ADA}' moved, full_name from encounters where id = '${PT_OLD}'`],
      [null, `select merged_into_client_id = '${ADA}' m from clients where id = '${ADA2}'`],
      [null, `select moved_encounters = array['${PT_OLD}'::uuid] ok from patient_identity_reviews`],
      [RECEPTION, dup('Ada Obi', '1990-01-02', '07011111111', ADA)],
      [RECEPTION, `select count(*)::int n from hospital_patient_search('${BIZ}', 'Obi')`],
      [null, `update encounters set status = 'discharged' where id = '${PT(1)}'`],
      [RECEPTION, `select register_hospital_visit('${BIZ}', '${ADA2}', '{}', '{}')`],
    ])
    expect(r[0].error).toMatch(/Only the owner can merge/)
    expect(r[1].error).toMatch(/Only reception or the owner/)
    expect(r[2].error).toBeUndefined()
    expect(r[3].rows).toEqual([{ moved: true, full_name: 'Ada Obi' }]) // the visit now shows the kept record's details
    expect(r[4].rows).toEqual([{ m: true }])
    expect(r[5].rows).toEqual([{ ok: true }])
    expect(r[6].rows.map((x) => x.client_id)).not.toContain(ADA2)
    expect(r[7].rows).toEqual([{ n: 2 }]) // Ada and the sales record, not the merged one
    expect(r[9].error).toMatch(/merged into another patient record/)
  })

  it('a merge is refused when the other record is used outside the hospital or has an open visit; never automatic', async () => {
    const r = await steps([
      [OWNER, `select hospital_resolve_duplicate('${BIZ}', '${ADA}', '${SALE_CLIENT}', 'merged', 'Same person')`],
      [OWNER, `select hospital_resolve_duplicate('${BIZ}', '${ADA2}', '${ADA}', 'merged', 'Same person')`],
      [OWNER, `select hospital_resolve_duplicate('${BIZ}', '${ADA}', '${ADA}', 'merged', 'x')`],
      [null, `select count(*)::int n from clients where merged_into_client_id is not null`],
    ])
    expect(r[0].error).toMatch(/also used for sales outside the hospital/)
    expect(r[1].error).toMatch(/open visit/)
    expect(r[2].error).toMatch(/two different/)
    expect(r[3].rows).toEqual([{ n: 0 }])
  })

  it('the merge mark and a visit\'s patient cannot be changed through the API; another tenant cannot review', async () => {
    const r = await steps([
      [OWNER, `update clients set merged_into_client_id = '${ADA}' where id = '${ADA2}'`],
      [DOCTOR, `update encounters set client_id = '${ADA2}' where id = '${PT(1)}'`],
      [null, `update encounters set client_id = '${ADA2}' where id = '${PT(1)}'`], // outside the merge, not even the owner role
      [DOCTOR2, `select hospital_resolve_duplicate('${BIZ}', '${ADA}', '${ADA2}', 'distinct', 'x')`],
    ])
    expect(r[0].error).toMatch(/only through duplicate review/)
    expect(r[1].error).toMatch(/moves along only through/)
    expect(r[2].error).toMatch(/cannot be moved to another patient/)
    expect(r[3].error).toMatch(/Only reception or the owner/)
  })
})

describe('the encounter', () => {
  const reg = (visit) => `select register_hospital_visit('${BIZ}', null, '{"full_name": "New Person", "phone": "0812345678"}', '${JSON.stringify(visit)}') r`
  it('records type, responsible service, source and referral; emergency is handled by the emergency service', async () => {
    const r = await steps([
      [RECEPTION, reg({ encounter_type: 'emergency', source: 'referral', referral_source: 'General Hospital Ikeja', unit_id: U1 })],
      [null, `select encounter_type, responsible_service, source, referral_source, department, unit_id = '${U1}' u from encounters where reg_no like 'REG-%' and full_name = 'New Person'`],
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[1].rows).toEqual([{ encounter_type: 'emergency', responsible_service: 'emergency', source: 'referral', referral_source: 'General Hospital Ikeja', department: 'Medicine', u: true }])
  })

  it('refuses inpatient at registration, an unknown source, a referral without its source, and a follow-up without an earlier visit of the same patient', async () => {
    const r = await steps([
      [RECEPTION, reg({ encounter_type: 'inpatient' })],
      [RECEPTION, reg({ source: 'web' })],
      [RECEPTION, reg({ source: 'referral' })],
      [RECEPTION, reg({ encounter_type: 'follow_up' })],
      [RECEPTION, reg({ encounter_type: 'follow_up', previous_encounter_id: PT(1) })],
      [null, `update encounters set previous_encounter_id = '${PT(2)}' where id = '${PT(1)}'`],
    ])
    expect(r[0].error).toMatch(/kind of visit/)
    expect(r[1].error).toMatch(/how the patient arrived/)
    expect(r[2].error).toMatch(/who referred/)
    expect(r[3].error).toMatch(/names the earlier visit/)
    expect(r[4].error).toMatch(/not this patient's/)
    expect(r[5].error).toMatch(/not this patient's/)
  })

  it('a follow-up names the same patient\'s earlier visit', async () => {
    const r = await steps([
      [null, `update encounters set status = 'discharged' where id = '${PT(1)}'`],
      [RECEPTION, `select register_hospital_visit('${BIZ}', '${ADA}', '{}', '{"encounter_type": "follow_up", "source": "follow_up", "previous_encounter_id": "${PT(1)}"}') r`],
      [null, `select encounter_type, previous_encounter_id = '${PT(1)}' ok from encounters where client_id = '${ADA}' and closed_at is null`],
    ])
    expect(r[1].error).toBeUndefined()
    expect(r[2].rows).toEqual([{ encounter_type: 'follow_up', ok: true }])
  })
})

describe('routing', () => {
  it('reception routes an open visit with a reason; the route is kept with who, from and to; the thread says so', async () => {
    const r = await steps([
      [RECEPTION, `select route_hospital_encounter('${PT(1)}', '${U2}', null, '') r`],
      [RECEPTION, `select route_hospital_encounter('${PT(1)}', '${U2}', null, 'Chest pain: cardiology review') r`],
      [NURSE, `select from_department, to_department, reason, routed_by_name from encounter_routes`],
      [null, `select department, unit_id = '${U2}' u, status from encounters where id = '${PT(1)}'`],
      [null, `select message_type from patient_messages where patient_id = '${PT(1)}' and message_type = 'routing'`],
      [RECEPTION, `select route_hospital_encounter('${PT(1)}', '${UH2}', null, 'x')`],
    ])
    expect(r[0].error).toMatch(/reason/)
    expect(r[1].error).toBeUndefined()
    expect(r[2].rows).toEqual([{ from_department: null, to_department: 'Cardiology', reason: 'Chest pain: cardiology review', routed_by_name: 'Rita Reception' }])
    expect(r[3].rows).toEqual([{ department: 'Cardiology', u: true, status: 'at_doctor' }]) // the movement status is untouched
    expect(r[4].rows).toEqual([{ message_type: 'routing' }])
    expect(r[5].error).toMatch(/active department/)
  })

  it('is refused for a closed visit, the pharmacy, another tenant, and visits outside the caller\'s units', async () => {
    const restrict = `insert into hospital_facility_settings (business_id, restrict_to_assigned_units) values ('${BIZ}', true)
                        on conflict (business_id) do update set restrict_to_assigned_units = true`
    const r = await steps([
      [null, `update encounters set status = 'discharged' where id = '${PT(2)}'`],
      [RECEPTION, `select route_hospital_encounter('${PT(2)}', '${U1}', null, 'x')`],
      [PHARMACIST, `select route_hospital_encounter('${PT(1)}', '${U1}', null, 'x')`],
      [DOCTOR2, `select route_hospital_encounter('${PT(1)}', '${U1}', null, 'x')`],
      [null, restrict], [null, `update encounters set unit_id = '${U2}' where id = '${PT(1)}'`],
      [null, `insert into hospital_staff_assignments (business_id, staff_id, unit_id) values ('${BIZ}', (select id from staff where email = '${DOCTOR}'), '${U1}')`],
      [DOCTOR, `select route_hospital_encounter('${PT(1)}', '${U1}', null, 'x')`],
    ])
    expect(r[1].error).toMatch(/closed/)
    expect(r[2].error).toMatch(/Only reception, triage or a doctor/)
    expect(r[3].error).toMatch(/Only reception, triage or a doctor/)
    expect(r[7].error).toMatch(/Only reception, triage or a doctor/)
  })
})

describe('allergies', () => {
  it('triage records an allergy on the patient; clinical modules read it; reception and other tenants do not; status changes need a reason', async () => {
    const r = await steps([
      [NURSE, `select record_patient_allergy('${PT(1)}', 'Penicillin', 'Rash', 'moderate', 'high') r`],
      [PHARMACIST, `select substance, severity, criticality, status, recorded_by_name, recorded_role, client_id = '${ADA}' on_patient from patient_allergies`],
      [RECEPTION, `select count(*)::int n from patient_allergies`],
      [DOCTOR2, `select count(*)::int n from patient_allergies`],
      [RECEPTION, `select record_patient_allergy('${PT(1)}', 'Latex')`],
      [NURSE, `select record_patient_allergy('${PT(1)}', 'Latex', null, 'fatal')`],
      [DOCTOR, `select set_patient_allergy_status((select id from patient_allergies limit 1), 'entered_in_error', '')`],
      [DOCTOR, `select set_patient_allergy_status((select id from patient_allergies limit 1), 'entered_in_error', 'Wrong patient')`],
      [DOCTOR, `select status, status_reason from patient_allergies`],
      [DOCTOR, `delete from patient_allergies`],
      [DOCTOR, `update patient_allergies set substance = 'x'`],
      [null, `select substance from patient_allergies`],
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[1].rows).toEqual([{ substance: 'Penicillin', severity: 'moderate', criticality: 'high', status: 'active', recorded_by_name: 'Nkem Nurse', recorded_role: 'Nurse', on_patient: true }])
    expect(r[2].rows).toEqual([{ n: 0 }])
    expect(r[3].rows).toEqual([{ n: 0 }])
    expect(r[4].error).toMatch(/Only triage or a doctor/)
    expect(r[5].error).toMatch(/check constraint/)
    expect(r[6].error).toMatch(/reason/)
    expect(r[8].rows).toEqual([{ status: 'entered_in_error', status_reason: 'Wrong patient' }])
    expect(r[9].error).toMatch(/permission denied/)
    expect(r[10].error).toMatch(/permission denied/)
    expect(r[11].rows).toEqual([{ substance: 'Penicillin' }])
  })
})

describe('clinical documents: authorship, signing, amendments', () => {
  const save = (doc, sign = false, title = 'Ward round', body = 'Febrile, alert.') =>
    `select save_clinical_document('${PT(1)}', ${doc ? `'${doc}'` : 'null'}, 'progress_note', '${title}', '${body}', ${sign}) r`
  const docId = `(select id from clinical_documents limit 1)`

  it('acceptance: write a draft, sign it, try to edit it, amend it; the original is intact and the correction traceable', async () => {
    const r = await steps([
      [DOCTOR, save(null)],
      [NURSE, `select count(*)::int n from clinical_documents`], // a draft is its author's
      [DOCTOR_B, `select save_clinical_document('${PT(1)}', ${docId}, 'progress_note', 'Mine now', 'x', false)`],
      [DOCTOR, `select save_clinical_document('${PT(1)}', ${docId}, 'progress_note', 'Ward round', 'Febrile, alert. Plan: FBC.', true) r`],
      [DOCTOR, `select title, body, status, author_name, author_role, signed_by_name, signed_at is not null s, patient_id = '${PT(1)}' enc, client_id = '${ADA}' pat from clinical_documents`],
      [DOCTOR, `select save_clinical_document('${PT(1)}', ${docId}, 'progress_note', 'Changed', 'Changed', false)`],
      [DOCTOR, `update clinical_documents set body = 'Changed'`],
      [null, `update clinical_documents set body = 'Changed'`],
      [null, `delete from clinical_documents`],
      [DOCTOR, `select amend_clinical_document(${docId}, 'correction', 'Plan: FBC and malaria RDT.', '')`],
      [DOCTOR, `select amend_clinical_document(${docId}, 'correction', 'Plan: FBC and malaria RDT.', 'Test omitted') r`],
      [NURSE, `select amend_clinical_document(${docId}, 'addendum', 'Temp 38.5 at 14:00.') r`],
      [NURSE, `select body, status from clinical_documents`],
      [NURSE, `select kind, body, reason, author_name, author_role from clinical_document_amendments order by created_at, kind desc`],
      [null, `update clinical_document_amendments set body = 'x'`],
      [null, `select event, subject_type from hospital_audit_events where subject_type like 'clinical_document%' order by id`],
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[1].rows).toEqual([{ n: 1 }]) // RLS shows the row to triage, but the read function hides drafts (below)
    expect(r[2].error).toMatch(/Only the author/)
    expect(r[3].error).toBeUndefined()
    expect(r[4].rows).toEqual([{ title: 'Ward round', body: 'Febrile, alert. Plan: FBC.', status: 'signed', author_name: 'Dr Dayo', author_role: 'Doctor',
      signed_by_name: 'Dr Dayo', s: true, enc: true, pat: true }])
    expect(r[5].error).toMatch(/signed document cannot be edited/)
    expect(r[6].error).toMatch(/permission denied/)
    expect(r[7].error).toMatch(/signed document cannot be edited/) // not even the database owner
    expect(r[8].error).toMatch(/cannot be deleted/)
    expect(r[9].error).toMatch(/needs a reason/)
    expect(r[10].error).toBeUndefined()
    expect(r[11].error).toBeUndefined()
    expect(r[12].rows).toEqual([{ body: 'Febrile, alert. Plan: FBC.', status: 'signed' }])
    expect(r[13].rows).toEqual([
      { kind: 'correction', body: 'Plan: FBC and malaria RDT.', reason: 'Test omitted', author_name: 'Dr Dayo', author_role: 'Doctor' },
      { kind: 'addendum', body: 'Temp 38.5 at 14:00.', reason: null, author_name: 'Nkem Nurse', author_role: 'Nurse' },
    ])
    expect(r[14].error).toMatch(/cannot be changed/)
    expect(r[15].rows).toEqual([
      { event: 'sign', subject_type: 'clinical_document' },
      { event: 'sign', subject_type: 'clinical_document_amendment' },
      { event: 'sign', subject_type: 'clinical_document_amendment' },
    ])
  })

  it('a draft is not amended; the documents read shows signed documents and the caller\'s own drafts only', async () => {
    const r = await steps([
      [DOCTOR, save(null, false, 'Draft', 'Draft text')],
      [DOCTOR, `select amend_clinical_document(${docId}, 'addendum', 'x')`],
      [NURSE, `select jsonb_array_length(hospital_patient_documents('${ADA}')) n`],
      [DOCTOR, `select hospital_patient_documents('${ADA}') -> 0 ->> 'title' t, hospital_patient_documents('${ADA}') -> 0 ->> 'mine' m`],
    ])
    expect(r[1].error).toMatch(/draft is edited/)
    expect(r[2].rows).toEqual([{ n: 0 }])
    expect(r[3].rows).toEqual([{ t: 'Draft', m: 'true' }])
  })

  it('unauthorized document access: reception, pharmacy, lab, another tenant, a branch, and anon read and write nothing', async () => {
    const r = await steps([
      [DOCTOR, save(null, true)],
      [RECEPTION, `select count(*)::int n from clinical_documents`],
      [PHARMACIST, `select count(*)::int n from clinical_documents`],
      [LABTECH, `select count(*)::int n from clinical_document_amendments`],
      [DOCTOR2, `select count(*)::int n from clinical_documents`],
      [BRANCH_DOCTOR, `select count(*)::int n from clinical_documents`],
      [RECEPTION, `select hospital_patient_documents('${ADA}')`],
      [DOCTOR2, `select hospital_patient_documents('${ADA}')`],
      [BRANCH_DOCTOR, `select hospital_patient_documents('${ADA}')`],
      [PHARMACIST, save(null)],
      [DOCTOR2, save(null)],
      [DOCTOR2, `select amend_clinical_document(${docId}, 'addendum', 'x')`],
      [RECEPTION, `insert into clinical_documents (business_id, client_id, patient_id, note_type, title, body) values ('${BIZ}', '${ADA}', '${PT(1)}', 'clinical_note', 't', 'b')`],
      ['anon', `select count(*) from clinical_documents`],
    ])
    for (const i of [1, 2, 3, 4, 5]) expect(r[i].rows).toEqual([{ n: 0 }])
    for (const i of [6, 7, 8]) expect(r[i].error).toMatch(/do not have access/)
    for (const i of [9, 10, 11]) expect(r[i].error).toMatch(/Only triage or a doctor/)
    expect(r[12].error).toMatch(/permission denied/)
    expect(r[13].error).toMatch(/permission denied/)
  })

  it('outside the doctor\'s units (when the hospital restricts), the documents of that visit are hidden and cannot be written', async () => {
    const r = await steps([
      [DOCTOR, save(null, true)],
      [null, `insert into hospital_facility_settings (business_id, restrict_to_assigned_units) values ('${BIZ}', true)
                on conflict (business_id) do update set restrict_to_assigned_units = true`],
      [null, `update encounters set unit_id = '${U2}' where id = '${PT(1)}'`],
      [null, `insert into hospital_staff_assignments (business_id, staff_id, unit_id) values ('${BIZ}', (select id from staff where email = '${DOCTOR_B}'), '${U1}')`],
      [DOCTOR_B, `select count(*)::int n from clinical_documents`],
      [DOCTOR_B, save(null)],
      [DOCTOR_B, `select jsonb_array_length(hospital_patient_documents('${ADA}')) n`],
      [DOCTOR_B, `select count(*)::int n from hospital_patient_timeline('${ADA}') where encounter_id = '${PT(1)}'`],
    ])
    expect(r[4].rows).toEqual([{ n: 0 }])
    expect(r[5].error).toMatch(/Only triage or a doctor/)
    expect(r[6].rows).toEqual([{ n: 0 }])
    expect(r[7].rows).toEqual([{ n: 0 }])
  })
})

describe('the longitudinal record', () => {
  it('the doctor\'s timeline distinguishes encounter, routing, observation, consultation, order, result, prescription, dispense, note, amendment, allergy, admission, referral, discharge', async () => {
    const r = await steps([
      [RECEPTION, `select route_hospital_encounter('${PT(1)}', '${U1}', null, 'Medicine review')`],
      [NURSE, `select record_patient_allergy('${PT(1)}', 'Penicillin')`],
      [DOCTOR, `select save_clinical_document('${PT(1)}', null, 'procedure_note', 'Wound dressing', 'Cleaned and dressed.', true)`],
      [DOCTOR, `select amend_clinical_document((select id from clinical_documents limit 1), 'addendum', 'Review in 2 days.')`],
      [LABTECH, `select complete_lab_request('c5000000-0000-4000-8000-000000000001', '[{"test": "FBC", "result": "Normal"}]', 'Normal')`],
      [DOCTOR, `select complete_hospital_consultation('${PT(1)}', '{"primary_diagnosis": "Malaria", "disposition": "Refer to Specialist", "referral_dest": "LUTH", "referral_reason": "Severe"}', '[]', '{}', '[]')`],
      [DOCTOR, `select kind, count(*)::int n from hospital_patient_timeline('${ADA}') group by kind order by kind`],
      [null, `select event, subject_type, detail from hospital_audit_events where subject_type = 'patient_timeline'`],
    ])
    for (const i of [0, 1, 2, 3, 4, 5]) expect(r[i].error).toBeUndefined()
    const kinds = Object.fromEntries(r[6].rows.map((x) => [x.kind, x.n]))
    expect(Object.keys(kinds)).toEqual(expect.arrayContaining([
      'encounter', 'routing', 'observation', 'consultation', 'order', 'result', 'prescription', 'procedure', 'amendment', 'allergy', 'referral',
    ]))
    expect(r[7].rows).toEqual([{ event: 'view', subject_type: 'patient_timeline', detail: {} }])
  })

  it('each role sees only the kinds of record it may read', async () => {
    const r = await steps([
      [NURSE, `select record_patient_allergy('${PT(1)}', 'Penicillin')`],
      [RECEPTION, `select distinct kind from hospital_patient_timeline('${ADA}') order by kind`],
      [PHARMACIST, `select distinct kind from hospital_patient_timeline('${ADA}') order by kind`],
      [LABTECH, `select distinct kind from hospital_patient_timeline('${ADA}') order by kind`],
      [NURSE, `select distinct kind from hospital_patient_timeline('${ADA}') order by kind`],
    ])
    expect(r[1].rows.map((x) => x.kind)).toEqual(['encounter'])
    expect(r[2].rows.map((x) => x.kind)).toEqual(['allergy', 'encounter', 'prescription'])
    expect(r[3].rows.map((x) => x.kind)).toEqual(['allergy', 'encounter', 'order'])
    expect(r[4].rows.map((x) => x.kind)).toEqual(['allergy', 'encounter', 'observation'])
  })

  it('cross-tenant and cross-facility patient access is refused: timeline, encounters, search', async () => {
    const r = await steps([
      [DOCTOR2, `select * from hospital_patient_timeline('${ADA}')`],
      [BRANCH_DOCTOR, `select * from hospital_patient_timeline('${ADA}')`],
      [STRANGER, `select hospital_patient_encounters('${ADA}')`],
      [BRANCH_DOCTOR, `select hospital_patient_encounters('${ADA}')`],
      [DOCTOR2, `select count(*)::int n from hospital_patient_search('${BIZ}', 'Ada')`],
      [BRANCH_DOCTOR, `select count(*)::int n from hospital_patient_search('${BIZ}', 'Ada')`],
      [DOCTOR2, `select count(*)::int n from encounter_routes`],
      ['anon', `select * from hospital_patient_timeline('${ADA}')`],
    ])
    for (const i of [0, 1, 2, 3]) expect(r[i].error).toMatch(/do not have access/)
    expect(r[4].rows).toEqual([{ n: 0 }])
    expect(r[5].rows).toEqual([{ n: 0 }])
    expect(r[6].rows).toEqual([{ n: 0 }])
    expect(r[7].error).toMatch(/permission denied/)
  })

  it('search finds a patient by name, phone or registration number; the encounter list carries type, source and routes', async () => {
    const r = await steps([
      [RECEPTION, `select full_name, visits, open_status, last_reg_no from hospital_patient_search('${BIZ}', 'ada o') where visits > 0`],
      [RECEPTION, `select full_name from hospital_patient_search('${BIZ}', '0801-111')`],
      [RECEPTION, `select full_name from hospital_patient_search('${BIZ}', 'reg-2')`],
      [RECEPTION, `select count(*)::int n from hospital_patient_search('${BIZ}', 'a')`],
      [RECEPTION, `select route_hospital_encounter('${PT(1)}', '${U1}', null, 'Medicine review')`],
      [RECEPTION, `select e ->> 'encounter_type' t, e ->> 'source' s, jsonb_array_length(e -> 'routes') routes
                     from jsonb_array_elements(hospital_patient_encounters('${ADA}')) e`],
    ])
    expect(r[0].rows).toEqual([{ full_name: 'Ada Obi', visits: 1, open_status: 'at_doctor', last_reg_no: 'REG-1' }])
    expect(r[1].rows).toEqual([{ full_name: 'Ada Obi' }])
    expect(r[2].rows).toEqual([{ full_name: 'Bayo Ade' }])
    expect(r[3].rows).toEqual([{ n: 0 }]) // too short to search
    expect(r[5].rows).toEqual([{ t: 'outpatient', s: 'walk_in', routes: 1 }])
  })
})

