// @vitest-environment node
// carehub_20270312_pharmacy_chronic_care on PGlite, applied on top of carehub_20270307, 20270309, 20270310 and
// 20270311 with the live shapes (clinicalCareHarness.js).
//
// What it proves: a patient's chronic conditions are recorded, re-planned and reviewed only through their functions,
// by members of the patient's business; the plan (targets, interval, next review) is validated; baseline and review
// readings become the patient's vital signs; the profile's condition list gains the condition's name; every plan or
// status change keeps what it was and what it became with the reason, and stale revisions are refused; a review moves
// the next review unless it is back-dated; reviews link only the same patient's medication records; replays with the
// same details are answered and any other detail is refused; direct writes are refused for every role; other
// businesses and signed-out callers see nothing; a patient with chronic records is kept by delete_clients; audit
// rows carry no clinical text.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { migration, startDatabase, BIZ, OWNER, PHARMACIST, CASHIER, STRANGER, UID, ADA, BAYO, FOREIGN, json } from './clinicalCareHarness'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const A1 = migration('carehub_20270307_pharmacy_clinical_care.sql')
const A2 = migration('carehub_20270309_pharmacy_vitals_follow_ups.sql')
const A3 = migration('carehub_20270310_pharmacy_treatment_programmes.sql')
const A41 = migration('carehub_20270311_pharmacy_medications.sql')
const A42 = migration('carehub_20270312_pharmacy_chronic_care.sql')

const C1 = '95000000-0000-4000-8000-000000000001'
const C2 = '95000000-0000-4000-8000-000000000002'
const C3 = '95000000-0000-4000-8000-000000000003'
const R1 = '96000000-0000-4000-8000-000000000001'
const R2 = '96000000-0000-4000-8000-000000000002'
const R3 = '96000000-0000-4000-8000-000000000003'
const S1 = '97000000-0000-4000-8000-000000000001'
const S2 = '97000000-0000-4000-8000-000000000002'
const N1 = '98000000-0000-4000-8000-000000000001'
const E1 = '92000000-0000-4000-8000-000000000001' // Ada's medication record
const EB = '92000000-0000-4000-8000-0000000000b0' // Bayo's

const day = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const record = (id, client, details) => `select record_chronic_condition('${id}', '${client}', ${json(details)}) r`
const change = (id, rev, action, details, reason) => `select change_chronic_condition('${id}', ${rev}, '${action}', ${json(details)}, '${reason}') r`
const review = (id, condition, details) => `select record_chronic_review('${id}', '${condition}', ${json(details)}) r`
const note = (id, r, kind, text, reason = '') => `select add_chronic_review_note('${id}', '${r}', '${kind}', '${text}', '${reason}') r`

const BP = { measure: 'blood_pressure', value: 162, value2: 98 }
const HTN = {
  condition: 'hypertension', diagnosed_date: '2024-03-01', diagnosed_by: 'Dr Okafor, General Hospital',
  baseline_notes: 'On amlodipine since diagnosis', readings: [BP], vital_session_id: S1,
  targets: { bp_systolic_max: 140, bp_diastolic_max: 90 }, monitoring: 'Blood pressure at every visit',
  review_interval_days: 30, goals: 'Below 140/90 within three months',
}
const DM = { condition: 'diabetes', review_interval_days: 90, targets: { glucose_fasting_max: 7, hba1c_max: 7 } }

let db, as, fails
beforeEach(async () => {
  ;({ db, as, fails } = await startDatabase([A1, A2, A3, A41, A42]))
})

describe('recording a chronic condition', () => {
  it('records the condition with its plan, saves the baseline readings as vital signs, names it on the profile and audits ids only', async () => {
    await db.query(`insert into pharmacy_patient_profiles (business_id, client_id, patient_no, medical_conditions) values ('${BIZ}', '${ADA}', 'PT-00001', array['None'])`)
    const [{ r }] = await as(PHARMACIST, record(C1, ADA, HTN))
    expect(r).toMatchObject({
      id: C1, client_id: ADA, condition: 'hypertension', condition_label: '', diagnosed_date: '2024-03-01', status: 'active',
      baseline_session_id: S1, targets: { bp_systolic_max: 140, bp_diastolic_max: 90 }, review_interval_days: 30,
      next_review_date: day(30), last_review_date: null, last_control: '', revision: 1,
      created_by_user_id: UID[PHARMACIST], created_by_name: 'Amina Bello', reviews: [], replayed: false,
    })
    expect(r.changes).toHaveLength(1)
    expect(r.changes[0]).toMatchObject({ action: 'created', revision: 1, reason: '' })
    const session = (await db.query(`select client_id, source, notes from pharmacy_vital_sessions where id = '${S1}'`)).rows
    expect(session).toEqual([{ client_id: ADA, source: 'reading', notes: 'Recorded at a chronic care visit' }])
    expect((await db.query(`select medical_conditions from pharmacy_patient_profiles where client_id = '${ADA}'`)).rows[0].medical_conditions).toEqual(['High Blood Pressure'])
    const audit = (await db.query(`select action, actor_id, metadata from audit_log where target_id = '${C1}'`)).rows
    expect(audit).toEqual([{ action: 'chronic.condition_recorded', actor_id: UID[PHARMACIST],
      metadata: { client_id: ADA, next_review_date: day(30), review_interval_days: 30, vital_session_id: S1 } }])
  })

  it('adds the profile name once, ensures the profile, and records without readings', async () => {
    const [{ r }] = await as(OWNER, record(C2, BAYO, DM))
    expect(r).toMatchObject({ baseline_session_id: null, created_by_name: 'Pharm. Kemi Ade', next_review_date: day(90) })
    expect((await db.query(`select medical_conditions from pharmacy_patient_profiles where client_id = '${BAYO}'`)).rows[0].medical_conditions).toEqual(['Diabetes'])
    await as(OWNER, change(C2, 1, 'status', { status: 'resolved' }, 'Diet controlled'))
    await as(OWNER, record(C3, BAYO, DM))
    expect((await db.query(`select medical_conditions from pharmacy_patient_profiles where client_id = '${BAYO}'`)).rows[0].medical_conditions).toEqual(['Diabetes'])
  })

  it('validates the condition and its plan', async () => {
    const bad = async (details, msg) => expect(await fails(PHARMACIST, record(C1, ADA, details))).toMatch(msg)
    await bad({ ...DM, condition: 'gout' }, /CHRONIC_INVALID: choose the condition/)
    await bad({ condition: 'diabetes' }, /how often it is reviewed/)
    await bad({ condition: 'other', review_interval_days: 30 }, /name the condition/)
    await bad({ ...DM, review_interval_days: 6 }, /7 to 365/)
    await bad({ ...DM, review_interval_days: 366 }, /7 to 365/)
    await bad({ ...DM, review_interval_days: '30' }, /7 to 365/)
    await bad({ ...DM, review_interval_days: 'monthly' }, /number of days/)
    await bad({ ...DM, targets: { bp_systolic_max: 140 } }, /both the systolic and the diastolic/)
    await bad({ ...DM, targets: { bp_systolic_max: 90, bp_diastolic_max: 90 } }, /higher than the diastolic/)
    await bad({ ...DM, targets: { bp_systolic_max: 140.5, bp_diastolic_max: 90 } }, /whole number between 80 and 250/)
    await bad({ ...DM, targets: { hba1c_max: 20 } }, /hba1c max must be a number between 4 and 14/)
    await bad({ ...DM, targets: { glucose_fasting_max: '7' } }, /is a number/)
    await bad({ ...DM, targets: { cholesterol: 5 } }, /unknown target "cholesterol"/)
    await bad({ ...DM, targets: [] }, /targets must be an object/)
    await bad({ ...DM, next_review_date: day(-1) }, /from today, within a year/)
    await bad({ ...DM, next_review_date: day(400) }, /from today, within a year/)
    await bad({ ...DM, diagnosed_date: day(5) }, /cannot be in the future/)
    await bad({ ...DM, readings: [BP] }, /the readings need an id/)
    await bad({ ...DM, vital_session_id: S1 }, /a readings id was given without readings/)
    await bad({ ...DM, medical_conditions: [] }, /only condition, condition_label/)
    await bad({ ...DM, readings: [{ measure: 'blood_pressure', value: 400, value2: 90 }], vital_session_id: S1 }, /VITALS_INVALID/)
    expect((await db.query(`select count(*)::int n from pharmacy_chronic_conditions`)).rows[0].n).toBe(0)
    expect((await db.query(`select count(*)::int n from pharmacy_vital_sessions`)).rows[0].n).toBe(0)
  })

  it('keeps an "other" condition by its name and the other targets as given', async () => {
    const [{ r }] = await as(PHARMACIST, record(C1, ADA, { condition: 'other', condition_label: ' Gout ', review_interval_days: 60,
      targets: { other: 'Uric acid below 360', weight_kg: 82.46, peak_flow_min: null } }))
    expect(r).toMatchObject({ condition_label: 'Gout', targets: { other: 'Uric acid below 360', weight_kg: 82.5 } })
    expect(r.targets).not.toHaveProperty('peak_flow_min')
    expect(await fails(PHARMACIST, record(C2, ADA, { condition: 'other', condition_label: 'GOUT', review_interval_days: 60 }))).toMatch(/CHRONIC_DUPLICATE/)
    await as(PHARMACIST, record(C2, ADA, { condition: 'other', condition_label: 'Psoriasis', review_interval_days: 60 }))
  })

  it('answers a replay with the same details and refuses the same id with any other detail', async () => {
    await as(PHARMACIST, record(C1, ADA, HTN))
    const [{ r }] = await as(PHARMACIST, record(C1, ADA, HTN))
    expect(r).toMatchObject({ id: C1, replayed: true })
    // The readings are compared as the A2 insert normalises them.
    expect((await as(PHARMACIST, record(C1, ADA, { ...HTN, readings: [{ ...BP, value: '162' }] })))[0].r.replayed).toBe(true)
    for (const other of [{ goals: 'Other goal' }, { review_interval_days: 31 }, { baseline_notes: 'x' }, { next_review_date: day(10) },
      { targets: { bp_systolic_max: 130, bp_diastolic_max: 80 } }, { vital_session_id: S2 }, { readings: [{ ...BP, value: 160 }] },
      { readings: [BP, { measure: 'pulse', value: 80 }] }, { readings: [], vital_session_id: undefined }]) {
      expect(await fails(PHARMACIST, record(C1, ADA, { ...HTN, ...other }))).toMatch(/CHRONIC_CONFLICT/)
    }
    expect(await fails(OWNER, record(C1, ADA, HTN))).toMatch(/CHRONIC_CONFLICT/)
    expect(await fails(PHARMACIST, record(C1, BAYO, HTN))).toMatch(/CHRONIC_CONFLICT/)
    expect((await db.query(`select count(*)::int n from pharmacy_vital_sessions`)).rows[0].n).toBe(1)
    expect((await db.query(`select count(*)::int n from audit_log where action = 'chronic.condition_recorded'`)).rows[0].n).toBe(1)
  })

  it('refuses a second open record of the same condition and readings already recorded', async () => {
    await as(PHARMACIST, record(C1, ADA, HTN))
    expect(await fails(PHARMACIST, record(C2, ADA, { ...HTN, vital_session_id: S2 }))).toMatch(/CHRONIC_DUPLICATE/)
    expect(await fails(PHARMACIST, record(C2, BAYO, { ...HTN }))).toMatch(/CHRONIC_CONFLICT: those readings were already recorded/)
    await as(PHARMACIST, record(C2, BAYO, { ...HTN, vital_session_id: S2 }))
  })

  it('records only for members of the patient\'s business, never for a merged-away patient', async () => {
    expect(await fails(STRANGER, record(C1, ADA, DM))).toMatch(/CLINICAL_PATIENT|not found/)
    expect(await fails(PHARMACIST, record(C1, FOREIGN, DM))).toMatch(/CLINICAL_PATIENT|not found/)
    expect(await fails(null, record(C1, ADA, DM))).toMatch(/permission denied/)
    await db.query(`update clients set merged_into_client_id = '${BAYO}' where id = '${ADA}'`)
    expect(await fails(PHARMACIST, record(C1, ADA, DM))).toMatch(/CLINICAL_PATIENT/)
  })
})

describe('changing the plan or the status', () => {
  beforeEach(async () => { await as(PHARMACIST, record(C1, ADA, HTN)) })

  it('keeps only what changed, with the reason, as a new revision', async () => {
    const [{ r }] = await as(OWNER, change(C1, 1, 'plan', { targets: { bp_systolic_max: 130, bp_diastolic_max: 80 }, goals: HTN.goals,
      review_interval_days: 14, next_review_date: day(14) }, 'Diabetes diagnosed too'))
    expect(r).toMatchObject({ revision: 2, review_interval_days: 14, next_review_date: day(14), targets: { bp_systolic_max: 130, bp_diastolic_max: 80 } })
    expect(r.changes[1]).toMatchObject({
      action: 'plan_changed', revision: 2, reason: 'Diabetes diagnosed too', author_name: 'Pharm. Kemi Ade',
      before: { targets: { bp_systolic_max: 140, bp_diastolic_max: 90 }, review_interval_days: 30, next_review_date: day(30) },
      after: { targets: { bp_systolic_max: 130, bp_diastolic_max: 80 }, review_interval_days: 14, next_review_date: day(14) },
    })
    expect(r.changes[1].before).not.toHaveProperty('goals')
    const audit = (await db.query(`select metadata from audit_log where action = 'chronic.plan_changed'`)).rows[0].metadata
    expect(audit).toMatchObject({ client_id: ADA, revision: 2, status: 'active' })
    expect([...audit.fields].sort()).toEqual(['next_review_date', 'review_interval_days', 'targets'])
    expect(JSON.stringify(audit)).not.toMatch(/Diabetes|130/)
    // Clearing a detail (the screen sends null for an emptied date) is a change like any other.
    const [{ r: cleared }] = await as(OWNER, change(C1, 2, 'plan', { diagnosed_date: null }, 'Date not known'))
    expect(cleared.diagnosed_date).toBe(null)
    expect(cleared.changes[2]).toMatchObject({ before: { diagnosed_date: '2024-03-01' }, after: { diagnosed_date: null } })
  })

  it('refuses a stale revision, no reason, nothing changed and unknown fields', async () => {
    await as(PHARMACIST, change(C1, 1, 'plan', { goals: 'New' }, 'Agreed'))
    expect(await fails(PHARMACIST, change(C1, 1, 'plan', { goals: 'Newer' }, 'Agreed'))).toMatch(/CHRONIC_STALE/)
    expect(await fails(PHARMACIST, change(C1, 2, 'plan', { goals: 'Newer' }, ' '))).toMatch(/give the reason/)
    expect(await fails(PHARMACIST, change(C1, 2, 'plan', { goals: 'New' }, 'x'))).toMatch(/nothing was changed/)
    expect(await fails(PHARMACIST, change(C1, 2, 'plan', { status: 'resolved' }, 'x'))).toMatch(/only condition_label/)
    expect(await fails(PHARMACIST, change(C1, 2, 'plan', { baseline_notes: 'x' }, 'x'))).toMatch(/only condition_label/)
    expect(await fails(PHARMACIST, change(C1, 2, 'status', { goals: 'x' }, 'x'))).toMatch(/only status/)
    expect(await fails(PHARMACIST, change(C1, 2, 'stop', {}, 'x'))).toMatch(/plan or status/)
    expect(await fails(PHARMACIST, change(C1, 2, 'plan', { next_review_date: day(-1) }, 'x'))).toMatch(/from today, within a year/)
    expect(await fails(PHARMACIST, change(C1, 2, 'plan', { next_review_date: null }, 'x'))).toMatch(/CHRONIC_INVALID/)
    expect(await fails(STRANGER, change(C1, 2, 'plan', { goals: 'x' }, 'x'))).toMatch(/CHRONIC_NOT_FOUND/)
    expect(await fails(null, change(C1, 2, 'plan', { goals: 'x' }, 'x'))).toMatch(/permission denied/)
  })

  it('resolves, refuses plan changes and reviews while resolved, and reactivates from today', async () => {
    await db.query(`alter table pharmacy_chronic_conditions disable trigger guard_pharmacy_chronic_condition`)
    await db.query(`update pharmacy_chronic_conditions set next_review_date = '${day(-20)}' where id = '${C1}'`)
    await db.query(`alter table pharmacy_chronic_conditions enable trigger guard_pharmacy_chronic_condition`)
    const [{ r }] = await as(PHARMACIST, change(C1, 1, 'status', { status: 'resolved' }, 'Normotensive off treatment'))
    expect(r.changes[1]).toMatchObject({ action: 'status_changed', before: { status: 'active' }, after: { status: 'resolved' } })
    expect(await fails(PHARMACIST, change(C1, 2, 'status', { status: 'resolved' }, 'x'))).toMatch(/nothing was changed/)
    expect(await fails(PHARMACIST, change(C1, 2, 'plan', { goals: 'x' }, 'x'))).toMatch(/CHRONIC_RESOLVED/)
    expect(await fails(PHARMACIST, review(R1, C1, { control: 'well' }))).toMatch(/CHRONIC_RESOLVED/)
    // A new record of the condition is allowed now, and then the old one cannot be made active beside it.
    await as(PHARMACIST, record(C2, ADA, { ...HTN, vital_session_id: S2 }))
    expect(await fails(PHARMACIST, change(C1, 2, 'status', { status: 'active' }, 'Back'))).toMatch(/CHRONIC_DUPLICATE/)
    await as(PHARMACIST, change(C2, 1, 'status', { status: 'resolved' }, 'Entered twice'))
    const [{ r: back }] = await as(PHARMACIST, change(C1, 2, 'status', { status: 'active' }, 'Raised again'))
    expect(back).toMatchObject({ status: 'active', revision: 3, next_review_date: day(0) })
    const [{ r: rem }] = await as(PHARMACIST, change(C1, 3, 'status', { status: 'in_remission' }, 'Controlled'))
    expect(rem.status).toBe('in_remission')
    await as(PHARMACIST, review(R1, C1, { control: 'well' }))
  })
})

describe('reviews', () => {
  beforeEach(async () => { await as(PHARMACIST, record(C1, ADA, HTN)) })

  it('records a review with readings and moves the next review, last review and control', async () => {
    await as(PHARMACIST, `select start_medication('91000000-0000-4000-8000-000000000001', '${ADA}', ${json({ drug_name: 'Amlodipine', dose: '5 mg', frequency: 'Once daily', start_date: day(-30) })})`)
    await as(PHARMACIST, `select record_medication_entry('${E1}', '${ADA}', 'adherence', ${json({ summary: 'Misses evening doses', rating: 'Sometimes Misses' })})`)
    const [{ r }] = await as(PHARMACIST, review(R1, C1, {
      readings: [{ measure: 'blood_pressure', value: 148, value2: 92 }], vital_session_id: S2, control: 'partly',
      adherence: 'Sometimes Misses', symptoms: 'Morning headaches', lifestyle: 'Salt reduced', education: 'Explained missed doses',
      interventions: 'Pill box advised', medication_entry_ids: [E1, E1], referral_to: 'Dr Okafor', referral_reason: 'Above target for 3 months',
      outcome: 'Improving',
    }))
    expect(r).toMatchObject({ id: R1, condition_id: C1, client_id: ADA, review_date: day(0), vital_session_id: S2, control: 'partly',
      medication_entry_ids: [E1], next_review_date: day(30), author_name: 'Amina Bello', notes: [], replayed: false })
    const [{ c }] = await as(PHARMACIST, `select to_jsonb(x) c from pharmacy_chronic_conditions x where id = '${C1}'`)
    expect(c).toMatchObject({ last_review_date: day(0), last_control: 'partly', next_review_date: day(30), revision: 1 })
    expect((await db.query(`select source from pharmacy_vital_sessions where id = '${S2}'`)).rows).toEqual([{ source: 'reading' }])
    const audit = (await db.query(`select metadata from audit_log where action = 'chronic.review_recorded'`)).rows[0].metadata
    expect(audit).toEqual({ client_id: ADA, review_id: R1, review_date: day(0), control: 'partly', next_review_date: day(30), vital_session_id: S2, referral: true })
  })

  it('times a back-dated review\'s readings on its day and leaves the latest review in charge', async () => {
    await as(PHARMACIST, review(R1, C1, { control: 'well', next_review_date: day(20) }))
    await as(PHARMACIST, review(R2, C1, { review_date: day(-10), control: 'poorly', readings: [BP], vital_session_id: S2 }))
    const [{ c }] = await as(PHARMACIST, `select to_jsonb(x) c from pharmacy_chronic_conditions x where id = '${C1}'`)
    expect(c).toMatchObject({ last_review_date: day(0), last_control: 'well', next_review_date: day(20) })
    const at = (await db.query(`select measured_at::text t from pharmacy_vital_sessions where id = '${S2}'`)).rows[0].t
    expect(at.startsWith(`${day(-10)} 12:00:00`)).toBe(true)
    const [{ r }] = await as(PHARMACIST, `select pharmacy_chronic_condition_json('${C1}') r`).catch(() => [{ r: null }])
    expect(r).toBe(null) // the reader is internal
  })

  it('validates a review', async () => {
    const bad = async (details, msg) => expect(await fails(PHARMACIST, review(R1, C1, details))).toMatch(msg)
    await bad({}, /choose how well the condition is controlled/)
    await bad({ control: 'fine' }, /choose how well/)
    await bad({ control: 'well', adherence: 'Never' }, /adherence is Always/)
    await bad({ control: 'well', review_date: day(2) }, /within the last year, up to today/)
    await bad({ control: 'well', review_date: day(-400) }, /within the last year, up to today/)
    await bad({ control: 'well', next_review_date: day(0) }, /after this one, from today/)
    await bad({ control: 'well', review_date: day(-30), next_review_date: day(-2) }, /after this one, from today/)
    await bad({ control: 'well', referral_to: 'Dr Okafor' }, /both to whom and why/)
    await bad({ control: 'well', referral_reason: 'High' }, /both to whom and why/)
    await bad({ control: 'well', medication_entry_ids: 'x' }, /must be a list/)
    await bad({ control: 'well', medication_entry_ids: ['nope'] }, /not valid/)
    await bad({ control: 'well', medication_entry_ids: Array.from({ length: 21 }, (_, i) => `92000000-0000-4000-8000-${String(i).padStart(12, '0')}`) }, /at most 20/)
    await bad({ control: 'well', medication_entry_ids: [E1] }, /CHRONIC_LINK/)
    await bad({ control: 'well', diagnosis: 'x' }, /only review_date/)
    await as(PHARMACIST, `select start_medication('91000000-0000-4000-8000-0000000000b0', '${BAYO}', ${json({ drug_name: 'Metformin', start_date: day(-30) })})`)
    await as(PHARMACIST, `select record_medication_entry('${EB}', '${BAYO}', 'adherence', ${json({ summary: 'Good', rating: 'Always' })})`)
    await bad({ control: 'well', medication_entry_ids: [EB] }, /CHRONIC_LINK/)
    expect(await fails(STRANGER, review(R1, C1, { control: 'well' }))).toMatch(/CHRONIC_NOT_FOUND/)
    expect((await db.query(`select count(*)::int n from pharmacy_chronic_reviews`)).rows[0].n).toBe(0)
  })

  it('answers a replay with the same details and refuses the same id with any other detail', async () => {
    const R = { control: 'partly', adherence: 'Always', education: 'Diet', readings: [BP], vital_session_id: S2 }
    await as(PHARMACIST, review(R1, C1, R))
    const [{ r }] = await as(PHARMACIST, review(R1, C1, R))
    expect(r).toMatchObject({ id: R1, replayed: true })
    for (const other of [{ control: 'well' }, { adherence: 'Often Misses' }, { education: 'x' }, { outcome: 'x' }, { review_date: day(-1) },
      { next_review_date: day(10) }, { vital_session_id: S1 }, { readings: [{ ...BP, value2: 90 }] }, { readings: [] }]) {
      expect(await fails(PHARMACIST, review(R1, C1, { ...R, ...other }))).toMatch(/CHRONIC_CONFLICT/)
    }
    expect(await fails(OWNER, review(R1, C1, R))).toMatch(/CHRONIC_CONFLICT/)
    await as(PHARMACIST, record(C2, ADA, DM))
    expect(await fails(PHARMACIST, review(R1, C2, R))).toMatch(/CHRONIC_CONFLICT/)
    expect((await db.query(`select count(*)::int n from audit_log where action = 'chronic.review_recorded'`)).rows[0].n).toBe(1)
    // A replay is answered even once the condition is resolved.
    await as(PHARMACIST, change(C1, 1, 'status', { status: 'resolved' }, 'x'))
    expect((await as(PHARMACIST, review(R1, C1, R)))[0].r.replayed).toBe(true)
  })

  it('adds addenda and corrections beside a review', async () => {
    await as(PHARMACIST, review(R1, C1, { control: 'well' }))
    const [{ r }] = await as(OWNER, note(N1, R1, 'correction', 'Reading was 148/92', 'Typo'))
    expect(r).toMatchObject({ review_id: R1, kind: 'correction', body: 'Reading was 148/92', reason: 'Typo', author_name: 'Pharm. Kemi Ade', replayed: false })
    expect((await as(OWNER, note(N1, R1, 'correction', 'Reading was 148/92', 'Typo')))[0].r.replayed).toBe(true)
    expect(await fails(OWNER, note(N1, R1, 'correction', 'Other', 'Typo'))).toMatch(/CHRONIC_CONFLICT/)
    expect(await fails(OWNER, note(R3, R1, 'correction', 'x'))).toMatch(/needs the reason/)
    expect(await fails(OWNER, note(R3, R1, 'remark', 'x'))).toMatch(/addendum or a correction/)
    expect(await fails(OWNER, note(R3, R1, 'addendum', ' '))).toMatch(/write the note/)
    expect(await fails(STRANGER, note(R3, R1, 'addendum', 'x'))).toMatch(/CHRONIC_NOT_FOUND/)
    expect((await db.query(`select metadata from audit_log where action = 'chronic.review_note'`)).rows).toEqual([
      { metadata: { client_id: ADA, review_id: R1, note_id: N1, kind: 'correction' } }])
    const [{ c }] = await db.query(`select pharmacy_chronic_condition_json('${C1}') c`).then((x) => x.rows)
    expect(c.reviews[0].notes).toHaveLength(1)
  })
})

describe('who sees and keeps the records', () => {
  beforeEach(async () => {
    await as(PHARMACIST, record(C1, ADA, HTN))
    await as(PHARMACIST, review(R1, C1, { control: 'well' }))
    await as(PHARMACIST, note(N1, R1, 'addendum', 'Seen with daughter'))
  })

  it('shows them to members of the business only', async () => {
    for (const t of ['pharmacy_chronic_conditions', 'pharmacy_chronic_condition_changes', 'pharmacy_chronic_reviews', 'pharmacy_chronic_review_notes']) {
      expect((await as(CASHIER, `select count(*)::int n from ${t}`))[0].n).toBe(1)
      expect((await as(STRANGER, `select count(*)::int n from ${t}`))[0].n).toBe(0)
      expect(await fails(null, `select count(*) from ${t}`)).toMatch(/permission denied/)
    }
    for (const f of [`pharmacy_chronic_condition_json('${C1}')`, `pharmacy_chronic_for_update('${C1}')`, `pharmacy_chronic_plan('{}', '{}')`,
      `pharmacy_chronic_readings('${BIZ}', '${ADA}', '{}', now(), 'x')`]) {
      expect(await fails(PHARMACIST, `select ${f}`)).toMatch(/permission denied/)
    }
  })

  it('guards the rows against direct writes, for every role', async () => {
    expect(await fails(PHARMACIST, `update pharmacy_chronic_conditions set goals = 'x' where id = '${C1}'`)).toMatch(/permission denied/)
    expect(await fails(PHARMACIST, `insert into pharmacy_chronic_reviews (id, condition_id, business_id, client_id, review_date, control, next_review_date)
      values ('${R2}', '${C1}', '${BIZ}', '${ADA}', current_date, 'well', current_date + 1)`)).toMatch(/permission denied/)
    expect(await fails(PHARMACIST, `delete from pharmacy_chronic_review_notes`)).toMatch(/permission denied/)
    // The table owner, too:
    await expect(db.query(`update pharmacy_chronic_conditions set goals = 'x' where id = '${C1}'`)).rejects.toThrow(/new revision/)
    await expect(db.query(`update pharmacy_chronic_conditions set status = 'resolved' where id = '${C1}'`)).rejects.toThrow(/new revision/)
    await expect(db.query(`update pharmacy_chronic_conditions set goals = 'x', revision = 3 where id = '${C1}'`)).rejects.toThrow(/new revision/)
    await expect(db.query(`update pharmacy_chronic_conditions set client_id = '${BAYO}', revision = 2 where id = '${C1}'`)).rejects.toThrow(/cannot be changed/)
    await expect(db.query(`update pharmacy_chronic_conditions set baseline_notes = 'x', revision = 2 where id = '${C1}'`)).rejects.toThrow(/cannot be changed/)
    await expect(db.query(`update pharmacy_chronic_conditions set condition = 'asthma', revision = 2 where id = '${C1}'`)).rejects.toThrow(/cannot be changed/)
    await expect(db.query(`delete from pharmacy_chronic_conditions`)).rejects.toThrow(/cannot be deleted/)
    for (const t of ['pharmacy_chronic_condition_changes', 'pharmacy_chronic_reviews', 'pharmacy_chronic_review_notes']) {
      await expect(db.query(`update ${t} set author_name = 'x'`)).rejects.toThrow(/CHRONIC_FIXED/)
      await expect(db.query(`delete from ${t}`)).rejects.toThrow(/CHRONIC_FIXED/)
    }
    // Only the review dates and control move without a revision.
    await db.query(`update pharmacy_chronic_conditions set next_review_date = current_date + 3, last_control = 'poorly' where id = '${C1}'`)
  })

  it('keeps a patient with chronic records from deletion, and refuses a merged-away patient', async () => {
    const [{ r }] = await as(OWNER, `select delete_clients('${BIZ}', array['${ADA}']::uuid[]) r`)
    expect(r.deleted).toBe(0)
    expect(r.kept[0].reasons).toContain('clinical')
    await db.query(`update clients set merged_into_client_id = '${BAYO}' where id = '${ADA}'`)
    expect(await fails(PHARMACIST, change(C1, 1, 'plan', { goals: 'x' }, 'x'))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(PHARMACIST, review(R2, C1, { control: 'well' }))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(PHARMACIST, note(R3, R1, 'addendum', 'x'))).toMatch(/CHRONIC_NOT_FOUND/)
  })
})
