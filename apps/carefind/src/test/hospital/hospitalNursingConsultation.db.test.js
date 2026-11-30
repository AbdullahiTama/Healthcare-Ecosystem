// @vitest-environment node
// carehub_20270213_hospital_nursing_consultation (Hospital Model: nursing/triage and doctor consultation) on PGlite,
// after the earlier hospital migrations. Every case runs as a real signed-in role inside a rolled-back transaction.
// docs/architecture/Hospital-Nursing-and-Consultation.md
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createHospitalDb, BIZ, OWNER, STRANGER, RECEPTION, NURSE, DOCTOR, LABTECH, PHARMACIST, PT, USERS } from './hospitalFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const HOSP2 = 'e1000000-0000-4000-8000-000000000001'
const BRANCH = 'e2000000-0000-4000-8000-000000000001'
const DOCTOR2 = 'doctor@hosp2.ng', BRANCH_NURSE = 'nurse@branch.ng', ADMIN_H = 'admin@hosp.ng', NURSE_B = 'nurse2@hosp.ng'
const IDS = {
  ...USERS,
  [DOCTOR2]: '30000000-0000-4000-8000-000000000002', [BRANCH_NURSE]: '30000000-0000-4000-8000-000000000003',
  [ADMIN_H]: '30000000-0000-4000-8000-000000000004', [NURSE_B]: '30000000-0000-4000-8000-000000000006',
}
const PT2 = 'a2000000-0000-4000-8000-000000000001' // a visit at HOSP2
const C1 = 'c3000000-0000-4000-8000-000000000001'
const LABREQ = 'c5000000-0000-4000-8000-000000000001'
const IMG = 'c6000000-0000-4000-8000-000000000001'
const RX = 'c4000000-0000-4000-8000-000000000001'

let db
beforeAll(async () => {
  db = await createHospitalDb({ upTo: 'nursing' })
  await db.exec(`
    insert into businesses (id, name, email, owner_name, business_type) values ('${HOSP2}', 'Hosp Two', 'owner@hosp2.ng', 'Owen', 'hospital');
    insert into businesses (id, name, email, owner_name, business_type, parent_business_id) values ('${BRANCH}', 'Hosp Branch', null, 'Branch', 'hospital', '${BIZ}');
    insert into staff (business_id, full_name, email, role) values
      ('${HOSP2}', 'Dr Two', '${DOCTOR2}', 'Doctor'), ('${BRANCH}', 'Branch Nurse', '${BRANCH_NURSE}', 'Nurse'),
      ('${BIZ}', 'Ada Admin', '${ADMIN_H}', 'Hospital Administrator'), ('${BIZ}', 'Nora Nurse', '${NURSE_B}', 'Nurse');
    insert into clients (id, business_id, full_name, phone) values ('c9000000-0000-4000-8000-000000000001', '${HOSP2}', 'Two Patient', '0700000002');
    insert into encounters (id, business_id, client_id, reg_no, full_name, status) values
      ('${PT2}', '${HOSP2}', 'c9000000-0000-4000-8000-000000000001', 'H2-1', '', 'at_triage');
  `)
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
const j = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'`
const assess = (visit, a) => `select record_triage_assessment('${visit}', ${j(a)}) r`
const VITALS = { bp: '120/80', pulse: '84', temperature: '37.9' }
const INITIAL = { presenting_concern: 'Fever for 3 days', ...VITALS, priority_code: 'urgent' }
const consult = (visit, c, meds = [], lab = {}, imaging = []) => `select complete_hospital_consultation('${visit}', ${j(c)}, ${j(meds)}, ${j(lab)}, ${j(imaging)}) r`
const CONSULT = { presenting_complaint: 'Fever', hpi: '3 days', review_of_systems: 'No cough', examination: 'Warm', assessment: 'Likely malaria',
  primary_diagnosis: 'Malaria', management_plan: 'Treat and review', disposition: 'Discharge' }
const register = (name, phone, visit = {}) => `select register_hospital_visit('${BIZ}', null, ${j({ full_name: name, phone })}, ${j(visit)}) r`
const visitOf = (name) => `(select id from encounters where full_name = '${name}' and business_id = '${BIZ}')`
const draft = (type, key, def) => `select (hospital_config_create_draft('${BIZ}', '${type}', '${key}', ${j(def)}, 'test') ->> 'id') id`
const activate = (type, key) => [
  [ADMIN_H, `select hospital_config_transition((select id from hospital_config_versions where config_type = '${type}' and config_key = '${key}' and status = 'draft'), 'approve')`],
  [ADMIN_H, `select hospital_config_transition((select id from hospital_config_versions where config_type = '${type}' and config_key = '${key}' and status = 'approved'), 'activate')`],
]

describe('normal workflow: reception → triage → doctor → department, all persisted', () => {
  it('a walk-in is registered, triaged, seen, sent to the lab, comes back, is prescribed, dispensed and discharged', async () => {
    const V = visitOf('Walk In')
    const r = await steps([
      [RECEPTION, register('Walk In', '0811111111')],
      [NURSE, `select full_name, triage_status, priority_label from hospital_nursing_queue('${BIZ}') where full_name = 'Walk In'`],
      [NURSE, `select assign_triage_nurse(${V}) r`],
      [NURSE, `select triage_status, assigned_nurse from hospital_nursing_queue('${BIZ}') where full_name = 'Walk In'`],
      [NURSE, `select record_triage_assessment(${V}, ${j({ ...INITIAL, relevant_history: 'Diabetic', pain_score: 6, pain_location: 'Head', reassess_in_minutes: 30 })}) r`],
      [null, `select e.status, assessment_kind, priority_label, priority_rank, pain_score, nurse_name, reassess_due_at - assessed_at = interval '30 minutes' due
                from triage t join encounters e on e.id = t.patient_id where e.id = ${V}`],
      [DOCTOR, `select full_name, priority_label, presenting_concern from hospital_doctor_queue('${BIZ}') where full_name = 'Walk In'`],
      [DOCTOR, `select complete_hospital_consultation(${V}, ${j({ ...CONSULT, follow_up_date: '2099-01-01', follow_up_clinic: 'General OPD', follow_up_reason: 'Review' })}, '[]', ${j({ tests: ['FBC'] })}, '[]') ->> 'status' s`],
      [null, `select presenting_complaint, review_of_systems, assessment, management_plan, follow_up_id is not null fu, signed_by_name from consultations where patient_id = ${V}`],
      [null, `select follow_up_date, clinic, reason, status from follow_ups where patient_id = ${V}`],
      [LABTECH, `select complete_lab_request((select id from lab_requests where patient_id = ${V}), '[{"test": "FBC", "result": "Normal"}]', 'Normal')`],
      [null, `select status from encounters where id = ${V}`],
      [DOCTOR, `select complete_hospital_consultation(${V}, ${j({ ...CONSULT, primary_diagnosis: 'Malaria, confirmed' })}, ${j([{ name: 'Artemether', dose: '80mg' }])}, '{}', '[]') ->> 'status' s`],
      [PHARMACIST, `select dispense_prescription((select id from prescriptions where patient_id = ${V}))`],
      [null, `select status, closed_at is not null closed from encounters where id = ${V}`],
    ])
    for (const [i, x] of r.entries()) expect(x.error, `step ${i}`).toBeUndefined()
    expect(r[1].rows).toEqual([{ full_name: 'Walk In', triage_status: 'waiting', priority_label: null }])
    expect(r[3].rows).toEqual([{ triage_status: 'in_progress', assigned_nurse: 'Nkem Nurse' }])
    expect(r[5].rows).toEqual([{ status: 'at_doctor', assessment_kind: 'initial', priority_label: 'Urgent', priority_rank: 2, pain_score: 6, nurse_name: 'Nkem Nurse', due: true }])
    expect(r[6].rows).toEqual([{ full_name: 'Walk In', priority_label: 'Urgent', presenting_concern: 'Fever for 3 days' }])
    expect(r[7].rows).toEqual([{ s: 'at_lab' }])
    expect(r[8].rows).toEqual([{ presenting_complaint: 'Fever', review_of_systems: 'No cough', assessment: 'Likely malaria', management_plan: 'Treat and review', fu: true, signed_by_name: 'Dr Dayo' }])
    expect(r[9].rows).toEqual([{ follow_up_date: '2099-01-01', clinic: 'General OPD', reason: 'Review', status: 'booked' }])
    expect(r[11].rows).toEqual([{ status: 'at_doctor' }])
    expect(r[12].rows).toEqual([{ s: 'at_pharmacy' }])
    expect(r[14].rows).toEqual([{ status: 'discharged', closed: true }])
  })

  it('the presenting complaint falls back to triage\'s; the deployed form (without a management plan) keeps working', async () => {
    const r = await steps([
      [DOCTOR, consult(PT(1), { primary_diagnosis: 'Malaria', disposition: 'Discharge' })],
      [null, `select presenting_complaint, management_plan from consultations where patient_id = '${PT(1)}' and id <> '${C1}'`],
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[1].rows).toEqual([{ presenting_complaint: 'Headache', management_plan: null }])
  })

  it('regression: registration still opens the visit at triage, and the earlier triage function still works', async () => {
    const r = await steps([
      [RECEPTION, register('Reg Check', '0822222222', { encounter_type: 'specialist' })],
      [null, `select status, encounter_type from encounters where id = ${visitOf('Reg Check')}`],
      [NURSE, `select record_hospital_triage(${visitOf('Reg Check')}, '{"bp": "110/70", "chief_complaint": "Rash"}') ->> 'status' s`],
      [null, `select assessment_kind, assessed_at is not null a from triage where patient_id = ${visitOf('Reg Check')}`],
    ])
    expect(r[1].rows).toEqual([{ status: 'at_triage', encounter_type: 'specialist' }])
    expect(r[2].rows).toEqual([{ s: 'at_doctor' }])
    expect(r[3].rows).toEqual([{ assessment_kind: 'initial', a: true }])
  })
})

describe('emergency and priority', () => {
  it('a waiting emergency is first in the nursing queue; the doctor sees the most urgent first, escalated before all', async () => {
    const r = await steps([
      [RECEPTION, register('Routine One', '0831111111')],
      [RECEPTION, register('Emergency One', '0832222222', { encounter_type: 'emergency' })],
      [NURSE, `select full_name from hospital_nursing_queue('${BIZ}') where status = 'at_triage' limit 1`],
      [NURSE, assess(PT(2), { ...INITIAL, priority_code: 'standard' })],
      [NURSE, `select record_triage_assessment(${visitOf('Emergency One')}, ${j({ ...INITIAL, priority_code: 'immediate' })})`],
      [DOCTOR, `select full_name, priority_rank from hospital_doctor_queue('${BIZ}')`],
      [NURSE, `select raise_clinical_escalation('${PT(2)}', 'urgent', 'Drowsy')`],
      [DOCTOR, `select full_name, open_escalations from hospital_doctor_queue('${BIZ}')`],
    ])
    for (const [i, x] of r.entries()) expect(x.error, `step ${i}`).toBeUndefined()
    expect(r[2].rows).toEqual([{ full_name: 'Emergency One' }])
    expect(r[5].rows.map((x) => x.full_name)).toEqual(['Emergency One', 'Bayo Ade', 'Ada Obi'])
    expect(r[7].rows[0]).toEqual({ full_name: 'Bayo Ade', open_escalations: 1 })
  })
})

describe('reassessment', () => {
  it('is recorded while the patient waits for the doctor, does not move them, and shows when the next one is overdue', async () => {
    const r = await steps([
      [null, `update encounters set created_at = now() - interval '3 hours' where id = '${PT(1)}'`],
      // The seeded assessment is made older (as the database owner, with the immutability trigger off in this test only).
      [null, `alter table triage disable trigger hospital_clinical_row_immutable`],
      [null, `update triage set assessed_at = now() - interval '150 minutes' where patient_id = '${PT(1)}'`],
      [null, `alter table triage enable trigger hospital_clinical_row_immutable`],
      [NURSE, `select record_triage_assessment('${PT(1)}', ${j({ pulse: '120', priority_code: 'immediate', assessed_at: new Date(Date.now() - 3600e3).toISOString(), reassess_in_minutes: 15 })}) ->> 'kind' k`],
      [null, `select status from encounters where id = '${PT(1)}'`],
      [NURSE, `select priority_label, reassessment_overdue from hospital_nursing_queue('${BIZ}') where patient_id = '${PT(1)}'`],
      [DOCTOR, `select jsonb_array_length(hospital_encounter_summary('${PT(1)}') -> 'assessments') n,
                       hospital_encounter_summary('${PT(1)}') -> 'assessments' -> 0 ->> 'assessment_kind' k`],
      [NURSE, `select record_triage_assessment('${PT(1)}', ${j({ pulse: '90', priority_code: 'urgent', assessed_at: '2000-01-01T00:00:00Z' })})`],
      [null, `update encounters set status = 'discharged' where id = '${PT(1)}'`],
      [NURSE, `select record_triage_assessment('${PT(1)}', ${j({ pulse: '90', priority_code: 'urgent' })})`],
    ])
    expect(r[4].rows).toEqual([{ k: 'reassessment' }])
    expect(r[5].rows).toEqual([{ status: 'at_doctor' }])
    expect(r[6].rows).toEqual([{ priority_label: 'Immediate', reassessment_overdue: true }])
    expect(r[7].rows).toEqual([{ n: 2, k: 'reassessment' }])
    expect(r[8].error).toMatch(/between the patient's arrival and now/)
    expect(r[10].error).toMatch(/closed|not under nursing care/)
  })
})

describe('escalation', () => {
  it('raised with an assessment or alone; only a doctor acknowledges and resolves it, with what was done; it never changes after', async () => {
    const E = `(select id from clinical_escalations limit 1)`
    const r = await steps([
      [NURSE, assess(PT(2), { ...INITIAL, escalation: { urgency: 'emergency', reason: 'SpO2 falling' } })],
      [NURSE, `select open_escalations, escalation_urgency from hospital_nursing_queue('${BIZ}') where patient_id = '${PT(2)}'`],
      [NURSE, `select respond_clinical_escalation(${E}, 'acknowledge')`],
      [DOCTOR, `select respond_clinical_escalation(${E}, 'acknowledge') ->> 'status' s`],
      [DOCTOR, `select respond_clinical_escalation(${E}, 'resolve', '')`],
      [DOCTOR, `select respond_clinical_escalation(${E}, 'resolve', 'Oxygen started, reviewed') ->> 'status' s`],
      [DOCTOR, `select respond_clinical_escalation(${E}, 'resolve', 'again')`],
      [null, `update clinical_escalations set reason = 'changed'`],
      [null, `select status, raised_by_name, acknowledged_by_name, resolved_by_name, resolution, triage_id is not null t from clinical_escalations`],
      [DOCTOR, `select count(*)::int n from hospital_patient_timeline((select client_id from encounters where id = '${PT(2)}')) where kind = 'escalation'`],
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[1].rows).toEqual([{ open_escalations: 1, escalation_urgency: 'emergency' }])
    expect(r[2].error).toMatch(/Only a doctor/)
    expect(r[3].rows).toEqual([{ s: 'acknowledged' }])
    expect(r[4].error).toMatch(/what was done/)
    expect(r[5].rows).toEqual([{ s: 'resolved' }])
    expect(r[6].error).toMatch(/already resolved/)
    expect(r[7].error).toMatch(/only acknowledged and then resolved/)
    expect(r[8].rows).toEqual([{ status: 'resolved', raised_by_name: 'Nkem Nurse', acknowledged_by_name: 'Dr Dayo', resolved_by_name: 'Dr Dayo', resolution: 'Oxygen started, reviewed', t: true }])
    expect(r[9].rows).toEqual([{ n: 1 }])
  })
})

describe('incomplete forms are refused, nothing is saved', () => {
  it('triage assessment', async () => {
    const r = await steps([
      [NURSE, assess(PT(2), { ...INITIAL, presenting_concern: ' ' })],
      [NURSE, assess(PT(2), { ...INITIAL, priority_code: '' })],
      [NURSE, assess(PT(2), { ...INITIAL, priority_code: 'red' })],
      [NURSE, assess(PT(2), { presenting_concern: 'x', priority_code: 'urgent', weight: '70' })],
      [NURSE, assess(PT(2), { ...INITIAL, pain_score: 11 })],
      [NURSE, assess(PT(2), { ...INITIAL, assessed_at: '2999-01-01T00:00:00Z' })],
      [NURSE, assess(PT(2), { ...INITIAL, reassess_in_minutes: 2 })],
      [NURSE, assess(PT(2), { ...INITIAL, escalation: { urgency: 'urgent' } })],
      [NURSE, assess(PT(2), { ...INITIAL, observations: [{ code: 'gcs', value: '15' }] })],
      [null, `select count(*)::int n from triage where patient_id = '${PT(2)}'`],
      [null, `select status from encounters where id = '${PT(2)}'`],
    ])
    expect(r[0].error).toMatch(/presenting concern/)
    expect(r[1].error).toMatch(/Choose the priority/)
    expect(r[2].error).toMatch(/not on this hospital's triage scale/)
    expect(r[3].error).toMatch(/at least one vital sign/)
    expect(r[4].error).toMatch(/0 to 10/)
    expect(r[5].error).toMatch(/between the patient's arrival and now/)
    expect(r[6].error).toMatch(/between 5 minutes and 24 hours/)
    expect(r[7].error).toMatch(/urgency and the reason/)
    expect(r[8].error).toMatch(/not on this hospital's list/)
    expect(r[9].rows).toEqual([{ n: 0 }])
    expect(r[10].rows).toEqual([{ status: 'at_triage' }])
  })

  it('consultation', async () => {
    const r = await steps([
      [RECEPTION, register('No Triage', '0841111111')],
      [null, `update encounters set status = 'at_doctor' where id = ${visitOf('No Triage')}`],
      [DOCTOR, `select complete_hospital_consultation(${visitOf('No Triage')}, ${j({ primary_diagnosis: 'X' })}, '[]', '{}', '[]')`],
      [DOCTOR, consult(PT(1), { ...CONSULT, management_plan: ' ' })],
      [DOCTOR, consult(PT(1), { ...CONSULT, primary_diagnosis: '' })],
      [DOCTOR, consult(PT(1), { ...CONSULT, disposition: 'Refer to Specialist' })],
      [DOCTOR, consult(PT(1), { ...CONSULT, follow_up_date: '2000-01-01' })],
      [DOCTOR, consult(PT(1), { ...CONSULT, template_key: 'consultation.none' })],
      [null, `select count(*)::int n from consultations where patient_id = '${PT(1)}'`],
      [null, `select count(*)::int n from follow_ups`],
    ])
    expect(r[2].error).toMatch(/presenting complaint/)
    expect(r[3].error).toMatch(/management plan/)
    expect(r[4].error).toMatch(/primary diagnosis/)
    expect(r[5].error).toMatch(/where the patient is referred/)
    expect(r[6].error).toMatch(/cannot be in the past/)
    expect(r[7].error).toMatch(/template is not in use/)
    expect(r[8].rows).toEqual([{ n: 1 }]) // the seeded one only
    expect(r[9].rows).toEqual([{ n: 0 }])
  })

  it('care plan', async () => {
    const ITEM = { need: 'Risk of falls', goal: 'No falls', intervention: 'Bed rails, assist to walk', rationale: 'Drowsy', frequency: 'Every 4 hours' }
    const I = `(select id from care_plan_items limit 1)`
    const r = await steps([
      [NURSE, `select add_care_plan_item('${PT(1)}', ${j({ ...ITEM, goal: '' })})`],
      [NURSE, `select add_care_plan_item('${PT(1)}', ${j({ ...ITEM, review_date: '2000-01-01' })})`],
      [NURSE, `select add_care_plan_item('${PT(1)}', ${j({ ...ITEM, responsible_staff_id: '00000000-0000-4000-8000-000000000000' })})`],
    ])
    expect(r[0].error).toMatch(/need, the goal and the intervention/)
    expect(r[1].error).toMatch(/cannot be in the past/)
    expect(r[2].error).toMatch(/nurse or doctor of this hospital/)
    const s = await steps([
      [NURSE, `select add_care_plan_item('${PT(1)}', jsonb_build_object('need', 'Risk of falls', 'goal', 'No falls', 'intervention', 'Bed rails', 'frequency', 'Every 4 hours',
                 'responsible_staff_id', (select id from staff where email = '${NURSE_B}'), 'review_date', current_date::text))`],
      [NURSE, `select record_care_plan_event(${I}, 'done', 'Rails up')`],
      [NURSE, `select record_care_plan_event(${I}, 'delayed')`],
      [NURSE, `select record_care_plan_event(${I}, 'delayed', null, 'Patient in X-ray')`],
      [NURSE, `select record_care_plan_event(${I}, 'omitted', null, 'Refused')`],
      [NURSE, `select record_care_plan_event(${I}, 'evaluation')`],
      [NURSE, `select record_care_plan_event(${I}, 'evaluation', 'No falls so far; continue')`],
      [NURSE, `select record_care_plan_event(${I}, 'completed') ->> 'item_status' s`],
      [NURSE, `select record_care_plan_event(${I}, 'done')`],
      [NURSE, `select care_plan_reviews_due from hospital_nursing_queue('${BIZ}') where patient_id = '${PT(1)}'`],
      [DOCTOR, `select jsonb_array_length(hospital_care_plan('${PT(1)}') -> 0 -> 'events') n, hospital_care_plan('${PT(1)}') -> 0 ->> 'responsible_name' who`],
      [null, `update care_plan_items set goal = 'changed'`],
      [null, `update care_plan_events set note = 'changed'`],
    ])
    expect(s[0].error).toBeUndefined()
    expect(s[2].error).toMatch(/reason it was delayed/)
    expect(s[5].error).toMatch(/Enter the evaluation/)
    expect(s[7].rows).toEqual([{ s: 'completed' }])
    expect(s[8].error).toMatch(/already completed/)
    expect(s[9].rows).toEqual([{ care_plan_reviews_due: 0 }])
    expect(s[10].rows).toEqual([{ n: 5, who: 'Nora Nurse' }])
    expect(s[11].error).toMatch(/cannot be changed/)
    expect(s[12].error).toMatch(/cannot be changed/)
  })
})

describe('signed records and their amendment', () => {
  it('assessments and consultations never change, even for the database owner; amendments are kept with author and reason', async () => {
    const T = `(select id from triage where patient_id = '${PT(1)}' limit 1)`
    const r = await steps([
      [null, `update triage set bp = '1/1' where patient_id = '${PT(1)}'`],
      [null, `update consultations set primary_diagnosis = 'Changed' where id = '${C1}'`],
      [NURSE, `select amend_triage_assessment(${T}, 'correction', 'BP was 130/85', '')`],
      [NURSE, `select amend_triage_assessment(${T}, 'correction', 'BP was 130/85', 'Misread') ->> 'kind' k`],
      [DOCTOR, `select amend_triage_assessment(${T}, 'addendum', 'Reviewed') ->> 'kind' k`],
      [PHARMACIST, `select amend_triage_assessment(${T}, 'addendum', 'x')`],
      [null, `update triage_amendments set body = 'x'`],
      [null, `select bp from triage where patient_id = '${PT(1)}'`],
      [DOCTOR, `select hospital_encounter_summary('${PT(1)}') -> 'assessments' -> 0 -> 'amendments' -> 0 ->> 'reason' reason,
                       hospital_encounter_summary('${PT(1)}') -> 'assessments' -> 0 -> 'amendments' -> 0 ->> 'author_role' role`],
      [DOCTOR, `select add_consultation_addendum('${C1}', 'Diagnosis confirmed by RDT') is not null ok`],
      [null, `select primary_diagnosis from consultations where id = '${C1}'`],
    ])
    expect(r[0].error).toMatch(/cannot be changed/)
    expect(r[1].error).toMatch(/cannot be changed/)
    expect(r[2].error).toMatch(/needs a reason/)
    expect(r[3].rows).toEqual([{ k: 'correction' }])
    expect(r[4].rows).toEqual([{ k: 'addendum' }])
    expect(r[5].error).toMatch(/Only triage or a doctor/)
    expect(r[6].error).toMatch(/cannot be changed/)
    expect(r[7].rows).toEqual([{ bp: '120/80' }])
    expect(r[8].rows).toEqual([{ reason: 'Misread', role: 'Nurse' }])
    expect(r[9].rows).toEqual([{ ok: true }])
    expect(r[10].rows).toEqual([{ primary_diagnosis: 'Malaria' }])
  })
})

describe('configurable triage scale, observations and specialty templates', () => {
  const SCALE = { levels: [{ code: 'red', label: 'Red', rank: 1, reassess_minutes: 15 }, { code: 'green', label: 'Green', rank: 3 }] }
  const OBS = { items: [{ code: 'gcs', label: 'GCS', kind: 'number', min: 3, max: 15 }, { code: 'avpu', label: 'AVPU', kind: 'text' }] }
  const TEMPLATE = { name: 'Paediatric review', specialty: 'Paediatrics', sections: [
    { key: 'birth_history', label: 'Birth history', required: true }, { key: 'immunisation', label: 'Immunisation', hint: 'As recorded' }] }

  it('a draft may be incomplete; only a well-shaped version is approved; only the owner or a hospital administrator configures', async () => {
    const approve = (key) => [ADMIN_H, `select hospital_config_transition((select id from hospital_config_versions where config_key = '${key}' and status = 'draft' order by version desc limit 1), 'approve')`]
    const r = await steps([
      [ADMIN_H, draft('form', 'triage_scale', { levels: [] })], approve('triage_scale'),
      [ADMIN_H, `select hospital_config_update_draft((select id from hospital_config_versions where config_key = 'triage_scale' and status = 'draft'),
                   ${j({ levels: [{ code: 'a', label: 'A', rank: 1 }, { code: 'b', label: 'B', rank: 1 }] })})`], approve('triage_scale'),
      [ADMIN_H, draft('form', 'nursing_observations', { items: [{ code: 'x', label: 'X', kind: 'colour' }] })], approve('nursing_observations'),
      [ADMIN_H, draft('template', 'consultation.paeds', { name: 'P', specialty: 'Paeds', sections: [] })], approve('consultation.paeds'),
      [DOCTOR, draft('template', 'consultation.paeds', TEMPLATE)],
      [NURSE, draft('form', 'triage_scale', SCALE)],
      [ADMIN_H, `select hospital_config_update_draft((select id from hospital_config_versions where config_key = 'triage_scale' and status = 'draft'), ${j(SCALE)})`],
      approve('triage_scale'),
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[1].error).toMatch(/1 to 10 levels/)
    expect(r[3].error).toMatch(/own code and its own rank/)
    expect(r[5].error).toMatch(/kind \(number or text\)/)
    expect(r[7].error).toMatch(/1 to 30 sections/)
    expect(r[8].error).toMatch(/Only the owner or a hospital administrator/)
    expect(r[9].error).toMatch(/Only the owner or a hospital administrator/)
    expect(r[11].error).toBeUndefined()
  })

  it('once active, triage uses the hospital\'s scale and observations, and the doctor its template', async () => {
    const r = await steps([
      [NURSE, `select hospital_clinical_forms('${BIZ}') -> 'triage_scale' ->> 'configured' c`],
      [ADMIN_H, draft('form', 'triage_scale', SCALE)], ...activate('form', 'triage_scale'),
      [ADMIN_H, draft('form', 'nursing_observations', OBS)], ...activate('form', 'nursing_observations'),
      [ADMIN_H, draft('template', 'consultation.paeds', TEMPLATE)], ...activate('template', 'consultation.paeds'),
      [NURSE, `select f -> 'triage_scale' ->> 'configured' c, jsonb_array_length(f -> 'observations' -> 'items') o, jsonb_array_length(f -> 'templates') t
                 from hospital_clinical_forms('${BIZ}') f`],
      [DOCTOR, `select jsonb_array_length(hospital_clinical_forms('${BIZ}') -> 'templates') t`],
      [NURSE, assess(PT(2), { ...INITIAL, priority_code: 'urgent' })],
      [NURSE, assess(PT(2), { ...INITIAL, priority_code: 'red', observations: [{ code: 'gcs', value: '16' }] })],
      [NURSE, assess(PT(2), { presenting_concern: 'Fitting', priority_code: 'red', observations: [{ code: 'gcs', value: '13' }, { code: 'avpu', value: 'V' }] })],
      [null, `select t.priority_label, t.reassess_due_at - t.assessed_at = interval '15 minutes' due, t.scale_version_id is not null v,
                     (select string_agg(o.label || '=' || o.value, ',' order by o.label) from triage_observations o where o.triage_id = t.id) obs
                from triage t where t.patient_id = '${PT(2)}'`],
      [DOCTOR, consult(PT(2), { ...CONSULT, template_key: 'consultation.paeds', sections: { immunisation: 'Up to date' } })],
      [DOCTOR, consult(PT(2), { ...CONSULT, template_key: 'consultation.paeds', sections: { birth_history: 'Term, SVD', immunisation: 'Up to date', other: 'ignored' } })],
      [null, `select string_agg(s.label || ': ' || s.body, ' | ' order by s.position) secs, c.template_key from consultation_sections s
                join consultations c on c.id = s.consultation_id group by c.template_key`],
      [NURSE, `select count(*)::int n from consultation_sections`],
      [null, `update consultation_sections set body = 'x'`],
    ])
    for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 14, 15, 17, 18, 19]) expect(r[i].error, `step ${i}`).toBeUndefined()
    expect(r[0].rows).toEqual([{ c: 'false' }])
    expect(r[10].rows).toEqual([{ c: 'true', o: 2, t: 0 }]) // nurses get no templates
    expect(r[11].rows).toEqual([{ t: 1 }])
    expect(r[12].error).toMatch(/not on this hospital's triage scale/)
    expect(r[13].error).toMatch(/GCS must be between 3 and 15/)
    expect(r[15].rows).toEqual([{ priority_label: 'Red', due: true, v: true, obs: 'AVPU=V,GCS=13' }])
    expect(r[16].error).toMatch(/Complete the template section "Birth history"/)
    expect(r[18].rows).toEqual([{ secs: 'Birth history: Term, SVD | Immunisation: Up to date', template_key: 'consultation.paeds' }])
    expect(r[19].rows).toEqual([{ n: 0 }])
    expect(r[20].error).toMatch(/cannot be changed/)
  })
})

describe('authorization', () => {
  it('nurses get no doctor functions; doctors no triage writes or administration; others nothing', async () => {
    const r = await steps([
      [NURSE, consult(PT(1), CONSULT)],
      [NURSE, `select count(*)::int n from consultations`],
      [NURSE, `select hospital_encounter_summary('${PT(1)}') ? 'medicines' has, hospital_encounter_summary('${PT(1)}') -> 'medicines' = 'null'::jsonb none,
                      hospital_encounter_summary('${PT(1)}') -> 'history' = 'null'::jsonb nohist`],
      [NURSE, `select count(*)::int n from hospital_doctor_queue('${BIZ}')`],
      [DOCTOR, assess(PT(2), INITIAL)],
      [DOCTOR, `select assign_triage_nurse('${PT(2)}')`],
      [DOCTOR, `select raise_clinical_escalation('${PT(1)}', 'urgent', 'x')`],
      [DOCTOR, `select count(*)::int n from hospital_nursing_queue('${BIZ}')`],
      [DOCTOR, `select hospital_my_access('${BIZ}') ->> 'can_configure' c`],
      [RECEPTION, `select add_care_plan_item('${PT(1)}', '{"need": "a", "goal": "b", "intervention": "c"}')`],
      [RECEPTION, `select count(*)::int n from hospital_nursing_queue('${BIZ}')`],
      [RECEPTION, `select hospital_clinical_forms('${BIZ}')`],
      [PHARMACIST, `select count(*)::int n from clinical_escalations`],
      [LABTECH, `select hospital_care_plan('${PT(1)}')`],
      [NURSE, `insert into triage (patient_id, business_id, bp) values ('${PT(2)}', '${BIZ}', '1/1')`],
      [DOCTOR, `insert into consultations (patient_id, business_id, primary_diagnosis) values ('${PT(1)}', '${BIZ}', 'x')`],
      [NURSE, `select assign_triage_nurse('${PT(2)}', (select id from staff where email = '${DOCTOR}'))`],
      ['anon', `select * from hospital_nursing_queue('${BIZ}')`],
    ])
    expect(r[0].error).toMatch(/Only a doctor/)
    expect(r[1].rows).toEqual([{ n: 0 }])
    expect(r[2].rows).toEqual([{ has: true, none: true, nohist: true }])
    expect(r[3].rows).toEqual([{ n: 0 }])
    expect(r[4].error).toMatch(/Only triage/)
    expect(r[5].error).toMatch(/Only triage/)
    expect(r[6].error).toMatch(/Only triage/)
    expect(r[7].rows).toEqual([{ n: 0 }])
    expect(r[8].rows).toEqual([{ c: 'false' }])
    expect(r[9].error).toMatch(/Only triage or a doctor/)
    expect(r[10].rows).toEqual([{ n: 0 }])
    expect(r[11].error).toMatch(/Only clinical staff/)
    expect(r[12].rows).toEqual([{ n: 0 }])
    expect(r[13].error).toMatch(/do not have access/)
    expect(r[14].error).toMatch(/permission denied/)
    expect(r[15].error).toMatch(/permission denied/)
    expect(r[16].error).toMatch(/Choose a nurse of this hospital/)
    expect(r[17].error).toMatch(/permission denied/)
  })

  it('cross-facility: another hospital and a branch see and change nothing here, and the reverse', async () => {
    const r = await steps([
      [NURSE, assess(PT(2), { ...INITIAL, escalation: { urgency: 'urgent', reason: 'x' } })],
      [DOCTOR2, `select count(*)::int n from hospital_doctor_queue('${BIZ}')`],
      [BRANCH_NURSE, `select count(*)::int n from hospital_nursing_queue('${BIZ}')`],
      [BRANCH_NURSE, assess(PT(1), { pulse: '90', priority_code: 'urgent' })],
      [DOCTOR2, `select hospital_encounter_summary('${PT(2)}')`],
      [DOCTOR2, `select respond_clinical_escalation((select id from clinical_escalations limit 1), 'acknowledge')`],
      [DOCTOR2, `select count(*)::int n from clinical_escalations`],
      [BRANCH_NURSE, `select count(*)::int n from triage`],
      [BRANCH_NURSE, `select hospital_care_plan('${PT(1)}')`],
      [NURSE, assess(PT2, INITIAL)],
      [NURSE, `select count(*)::int n from hospital_nursing_queue('${HOSP2}')`],
      [STRANGER, `select count(*)::int n from hospital_nursing_queue('${BIZ}')`],
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[1].rows).toEqual([{ n: 0 }])
    expect(r[2].rows).toEqual([{ n: 0 }])
    expect(r[3].error).toMatch(/Only triage/)
    expect(r[4].error).toMatch(/do not have access/)
    expect(r[5].error).toMatch(/Only a doctor/)
    expect(r[6].rows).toEqual([{ n: 0 }])
    expect(r[7].rows).toEqual([{ n: 0 }])
    expect(r[8].error).toMatch(/do not have access/)
    expect(r[9].error).toMatch(/Only triage/)
    expect(r[10].rows).toEqual([{ n: 0 }])
    expect(r[11].rows).toEqual([{ n: 0 }])
  })

  it('the doctor\'s chart carries the clinical context: allergies, medicines, assessments with observations, escalations, care plan', async () => {
    const r = await steps([
      [NURSE, `select record_patient_allergy('${PT(1)}', 'Penicillin', 'Rash', 'moderate')`],
      [NURSE, `select record_triage_assessment('${PT(1)}', ${j({ pulse: '110', priority_code: 'urgent', escalation: { urgency: 'urgent', reason: 'Tachycardic' } })})`],
      [NURSE, `select add_care_plan_item('${PT(1)}', '{"need": "Hydration", "goal": "Oral intake 2L", "intervention": "Encourage fluids"}')`],
      [DOCTOR, `select s -> 'allergies' -> 0 ->> 'substance' allergy, jsonb_array_length(s -> 'medicines') meds, s -> 'medicines' -> 0 -> 'medicines' -> 0 ->> 'name' med,
                       jsonb_array_length(s -> 'assessments') assessments, s -> 'escalations' -> 0 ->> 'status' esc, s -> 'care_plan' -> 0 ->> 'need' plan,
                       s -> 'visit' ->> 'encounter_type' type
                  from hospital_encounter_summary('${PT(1)}') s`],
    ])
    for (const x of r.slice(0, 3)) expect(x.error).toBeUndefined()
    expect(r[3].rows).toEqual([{ allergy: 'Penicillin', meds: 1, med: 'Artemether', assessments: 2, esc: 'open', plan: 'Hydration', type: 'outpatient' }])
  })
})
