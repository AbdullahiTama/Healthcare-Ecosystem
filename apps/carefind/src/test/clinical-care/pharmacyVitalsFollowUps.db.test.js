// @vitest-environment node
// carehub_20270309_pharmacy_vitals_follow_ups on PGlite, applied on top of carehub_20270307 with the live shapes
// (clinicalCareHarness.js).
//
// What it proves: vital signs are recorded only through the function, by members of the patient's business, as
// real values (the same ranges as the app's catalogue), stamped with who recorded them and never changed or deleted
// (only marked entered in error, with a reason); a replayed save is harmless; follow-ups move only through their
// functions (scheduled → attended / missed / cancelled; a missed one may still be attended; attended and cancelled
// are final), with the readings and the next follow-up recorded in the same step; signing a consultation turns its
// numeric vital signs and its follow-up into records and refuses invalid ones; the backfill takes only unambiguous
// values; delete_clients keeps a patient with any of these records.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  migration, startDatabase, BIZ, OWNER, PHARMACIST, CASHIER, STRANGER, UID, ADA, BAYO, FOREIGN, DRAFT, json, COMPLETE, save, sign,
} from './clinicalCareHarness'
import { MEASURES, OTHER_LIMITS, readingError } from '../../../../carehub/src/modules/clinical-care/services/vitals.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const A1 = migration('carehub_20270307_pharmacy_clinical_care.sql')
const A2 = migration('carehub_20270309_pharmacy_vitals_follow_ups.sql')

const S1 = '51000000-0000-4000-8000-000000000001'
const S2 = '51000000-0000-4000-8000-000000000002'
const FU1 = '71000000-0000-4000-8000-000000000001'
const FU2 = '71000000-0000-4000-8000-000000000002'
const FU3 = '71000000-0000-4000-8000-000000000003'
const MERGED = 'c0000000-0000-4000-8000-0000000000aa'

// UTC calendar day n days from today, as the database's current_date (PGlite runs in UTC).
const day = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const BP = { measure: 'blood_pressure', value: 128, value2: 84 }
const PULSE = { measure: 'pulse', value: '76' }
const rec = (session, client, readings, at = 'now()', notes = '') =>
  `select record_vital_signs('${session}', '${client}', ${at}, ${json(readings)}, '${notes}') r`
const schedule = (id, client, details) => `select schedule_pharmacy_follow_up('${id}', '${client}', ${json(details)}) r`
const outcome = (id, kind, details = {}, session = null, readings = null, next = null) =>
  `select record_pharmacy_follow_up_outcome('${id}', '${kind}', ${json(details)}, ${session ? `'${session}'` : 'null'}, ` +
  `${readings ? json(readings) : 'null'}, ${next ? json(next) : 'null'}) r`

let db, scenario, as, fails
beforeEach(async () => {
  ;({ db, scenario, as, fails } = await startDatabase([A1, A2]))
  await db.exec(`insert into clients (id, business_id, full_name, phone, merged_into_client_id) values ('${MERGED}', '${BIZ}', 'Ada (duplicate)', '0811', '${ADA}')`)
})

describe('the measure catalogue', () => {
  // Every boundary of every measure (and unit): the database and the app's readingError agree on what is real.
  it('accepts and refuses exactly what the app does, at every boundary', async () => {
    const cases = []
    const add = (reading) => cases.push(reading)
    MEASURES.forEach((m) => {
      const step = m.whole ? 1 : 0.01
      const ranges = m.units ? Object.entries(m.units).map(([unit, r]) => ({ unit, ...r })) : [{ unit: m.unit, min: m.min, max: m.max }]
      ranges.forEach(({ unit, min, max }) => {
        const base = { measure: m.key, unit, ...(m.key === 'blood_glucose' ? { context: 'random' } : {}) }
        const pair = (v) => ({ value: v, ...(m.key === 'blood_pressure' ? { value2: m.min2 } : {}) })
        ;[min, max, Math.round((min - step) * 100) / 100, Math.round((max + step) * 100) / 100].forEach((v) => add({ ...base, ...pair(v) }))
      })
      if (m.key === 'blood_pressure') {
        ;[m.min2, m.max2, m.min2 - 1, m.max2 + 1].forEach((d) => add({ measure: m.key, value: 250, value2: d }))
        add({ measure: m.key, value: 120, value2: 120 })
        add({ measure: m.key, value: 120.5, value2: 80 })
      }
    })
    add({ measure: 'other', label: 'Peak flow', unit: 'L/min', value: OTHER_LIMITS.max })
    add({ measure: 'other', label: 'Peak flow', unit: 'L/min', value: OTHER_LIMITS.max + 1 })
    add({ measure: 'other', label: '', value: 1 })
    add({ measure: 'other', label: 'x'.repeat(61), value: 1 })
    add({ measure: 'blood_glucose', unit: 'mmol/L', context: '', value: 5 })
    add({ measure: 'blood_glucose', unit: 'mg', context: 'random', value: 90 })
    add({ measure: 'pulse', value: '7 6' })
    add({ measure: 'temperature', value: '36,4' })
    add({ measure: 'unknown', value: 1 })

    const disagreements = []
    for (const c of cases) {
      let dbOk = true
      try { await db.query(`select pharmacy_vital_reading_normalise(${json(c)})`) } catch { dbOk = false }
      const appOk = readingError(c) === null
      if (dbOk !== appOk) disagreements.push({ c, dbOk, appOk })
    }
    expect(disagreements).toEqual([])
    expect(cases.length).toBeGreaterThan(50)
  })

  it('normalises units, rounds to two decimals and keeps a named measurement', async () => {
    const one = async (r) => (await db.query(`select pharmacy_vital_reading_normalise(${json(r)}) n`)).rows[0].n
    expect(await one({ measure: 'temperature', value: '36.456', unit: 'F' })).toEqual({ measure: 'temperature', label: '', value: 36.46, value2: null, unit: '°C', context: '' })
    expect(await one({ measure: 'other', label: ' Peak flow ', unit: 'L/min', value: 420 })).toMatchObject({ label: 'Peak flow', unit: 'L/min', value: 420 })
  })
})

describe('recording vital signs', () => {
  it('records a session, stamps who recorded it, assigns the Patient ID and audits measure names only', async () => {
    const [{ r }] = await as(PHARMACIST, rec(S1, ADA, [BP, PULSE], "'2026-12-01 09:30+00'", 'Before breakfast'))
    expect(r).toMatchObject({ id: S1, client_id: ADA, source: 'reading', notes: 'Before breakfast', recorded_by_name: 'Amina Bello', recorded_by_user_id: UID[PHARMACIST], replayed: false })
    expect(r.readings.map((x) => [x.measure, Number(x.value), x.value2 === null ? null : Number(x.value2), x.unit])).toEqual([['blood_pressure', 128, 84, 'mmHg'], ['pulse', 76, null, 'bpm']])
    expect((await db.query(`select patient_no from pharmacy_patient_profiles where client_id = '${ADA}'`)).rows).toEqual([{ patient_no: 'PT-00001' }])
    const audit = (await db.query(`select action, actor_id, target_id, metadata from audit_log where action like 'vitals.%'`)).rows
    expect(audit).toEqual([{ action: 'vitals.recorded', actor_id: UID[PHARMACIST], target_id: ADA, metadata: { session_id: S1, measures: ['blood_pressure', 'pulse'] } }])
  })

  it('a replayed save is answered as success; the same id with other values is refused', async () => {
    await as(PHARMACIST, rec(S1, ADA, [BP, PULSE], "'2026-12-01 09:30+00'"))
    const [{ r }] = await as(PHARMACIST, rec(S1, ADA, [PULSE, { ...BP, value: '128' }], "'2026-12-01 09:30+00'"))
    expect(r.replayed).toBe(true)
    expect((await db.query(`select count(*)::int n from pharmacy_vital_readings`)).rows[0].n).toBe(2)
    expect((await db.query(`select count(*)::int n from audit_log where action = 'vitals.recorded'`)).rows[0].n).toBe(1)
    expect(await fails(PHARMACIST, rec(S1, ADA, [{ ...BP, value: 130 }, PULSE], "'2026-12-01 09:30+00'"))).toMatch(/VITALS_CONFLICT/)
    expect(await fails(PHARMACIST, rec(S1, BAYO, [BP, PULSE], "'2026-12-01 09:30+00'"))).toMatch(/VITALS_CONFLICT/)
  })

  it('refuses impossible values, repeats, nothing, the future, other businesses, merged-away patients and anon', async () => {
    expect(await fails(PHARMACIST, rec(S1, ADA, [{ measure: 'pulse', value: 400 }]))).toMatch(/VITALS_INVALID: Pulse: must be between 20 and 250 bpm/)
    expect(await fails(PHARMACIST, rec(S1, ADA, [{ measure: 'blood_pressure', value: 80, value2: 120 }]))).toMatch(/systolic must be higher/)
    expect(await fails(PHARMACIST, rec(S1, ADA, [PULSE, { measure: 'pulse', value: 80 }]))).toMatch(/recorded twice/)
    expect(await fails(PHARMACIST, rec(S1, ADA, []))).toMatch(/at least one/)
    expect(await fails(PHARMACIST, rec(S1, ADA, [PULSE], "now() + interval '1 hour'"))).toMatch(/future/)
    expect(await fails(PHARMACIST, rec(S1, ADA, [PULSE], "'1999-12-31 23:00+00'"))).toMatch(/VITALS_INVALID/)
    expect(await fails(PHARMACIST, rec(S1, FOREIGN, [PULSE]))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(STRANGER, rec(S1, ADA, [PULSE]))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(PHARMACIST, rec(S1, MERGED, [PULSE]))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(null, rec(S1, ADA, [PULSE]))).toMatch(/permission denied/)
    expect((await db.query(`select count(*)::int n from pharmacy_vital_sessions`)).rows[0].n).toBe(0)
  })

  it('are read by members of the business only; anon has no access', async () => {
    await as(PHARMACIST, rec(S1, ADA, [BP]))
    expect((await scenario(CASHIER, 'select count(*)::int n from pharmacy_vital_readings')).out[0]).toEqual([{ n: 1 }])
    expect((await scenario(STRANGER, 'select count(*)::int n from pharmacy_vital_readings')).out[0]).toEqual([{ n: 0 }])
    expect((await scenario(STRANGER, 'select count(*)::int n from pharmacy_vital_sessions')).out[0]).toEqual([{ n: 0 }])
    expect((await scenario(null, 'select count(*) from pharmacy_vital_readings')).error).toMatch(/permission denied/)
  })

  it('can never be written, changed or deleted through the API, and not changed by the table owner either', async () => {
    await as(PHARMACIST, rec(S1, ADA, [BP]))
    expect((await scenario(OWNER, `update pharmacy_vital_readings set value = 90`)).error).toMatch(/permission denied/)
    expect((await scenario(OWNER, `delete from pharmacy_vital_sessions`)).error).toMatch(/permission denied/)
    expect((await scenario(OWNER, `insert into pharmacy_vital_sessions (id, business_id, client_id, measured_at) values (gen_random_uuid(), '${BIZ}', '${ADA}', now())`)).error).toMatch(/permission denied/)
    await expect(db.query(`update pharmacy_vital_readings set value = 90`)).rejects.toThrow(/VITALS_FIXED/)
    await expect(db.query(`delete from pharmacy_vital_readings`)).rejects.toThrow(/VITALS_FIXED/)
    await expect(db.query(`update pharmacy_vital_sessions set notes = 'x'`)).rejects.toThrow(/VITALS_FIXED/)
    await expect(db.query(`delete from pharmacy_vital_sessions`)).rejects.toThrow(/VITALS_FIXED/)
  })

  it('a wrong reading is marked entered in error with a reason, once; it stays in the record', async () => {
    const [{ r }] = await as(PHARMACIST, rec(S1, ADA, [BP, PULSE]))
    const pulse = r.readings.find((x) => x.measure === 'pulse').id
    expect(await fails(CASHIER, `select void_vital_reading('${pulse}', '  ')`)).toMatch(/VITALS_REASON/)
    expect(await fails(STRANGER, `select void_vital_reading('${pulse}', 'typo')`)).toMatch(/VITALS_NOT_FOUND/)
    const [{ v }] = await as(CASHIER, `select void_vital_reading('${pulse}', 'Typed 76, was 67') v`)
    expect(v).toMatchObject({ voided_by_name: 'Bisi', voided_by_user_id: UID[CASHIER], void_reason: 'Typed 76, was 67' })
    expect(await fails(OWNER, `select void_vital_reading('${pulse}', 'again')`)).toMatch(/VITALS_VOIDED/)
    expect((await db.query(`select count(*)::int n from pharmacy_vital_readings`)).rows[0].n).toBe(2)
    expect((await db.query(`select action, metadata from audit_log where action = 'vitals.voided'`)).rows).toEqual([{ action: 'vitals.voided', metadata: { session_id: S1, measure: 'pulse', client_id: ADA } }])
    await expect(db.query(`update pharmacy_vital_readings set void_reason = 'changed' where id = '${pulse}'`)).rejects.toThrow(/VITALS_FIXED/)
  })
})

describe('follow-ups', () => {
  const details = (extra = {}) => ({ due_date: day(7), due_time: '10:30', reason: 'Recheck blood pressure', condition: 'High Blood Pressure', ...extra })

  it('are scheduled with date, time, reason and condition, stamped, audited and given a Patient ID', async () => {
    const [{ r }] = await as(PHARMACIST, schedule(FU1, ADA, details()))
    expect(r).toMatchObject({ id: FU1, status: 'scheduled', due_date: day(7), due_time: '10:30:00', reason: 'Recheck blood pressure', condition: 'High Blood Pressure', created_by_name: 'Amina Bello', replayed: false })
    expect((await db.query(`select patient_no from pharmacy_patient_profiles where client_id = '${ADA}'`)).rows).toEqual([{ patient_no: 'PT-00001' }])
    expect((await db.query(`select action, metadata from audit_log where action = 'follow_up.scheduled'`)).rows)
      .toEqual([{ action: 'follow_up.scheduled', metadata: { client_id: ADA, due_date: day(7), consultation_id: null, previous_follow_up_id: null } }])
    const [{ r: again }] = await as(PHARMACIST, schedule(FU1, ADA, details()))
    expect(again.replayed).toBe(true)
    expect(await fails(PHARMACIST, schedule(FU1, ADA, details({ reason: 'Other' })))).toMatch(/FOLLOWUP_CONFLICT/)
  })

  it('refuse a past date, a bad time, no reason, unknown keys, links to another patient or a draft, and other businesses', async () => {
    expect(await fails(PHARMACIST, schedule(FU1, ADA, details({ due_date: day(-3) })))).toMatch(/from today/)
    expect(await fails(PHARMACIST, schedule(FU1, ADA, details({ due_date: '2026-02-30' })))).toMatch(/does not exist/)
    expect(await fails(PHARMACIST, schedule(FU1, ADA, details({ due_time: '25:00' })))).toMatch(/HH:MM/)
    expect(await fails(PHARMACIST, schedule(FU1, ADA, details({ reason: ' ' })))).toMatch(/reason/)
    expect(await fails(PHARMACIST, schedule(FU1, ADA, details({ status: 'attended' })))).toMatch(/only/)
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, null))
    expect(await fails(PHARMACIST, schedule(FU1, ADA, details({ consultation_id: DRAFT })))).toMatch(/FOLLOWUP_LINK/)
    await as(PHARMACIST, schedule(FU2, BAYO, details()))
    expect(await fails(PHARMACIST, schedule(FU1, ADA, details({ previous_follow_up_id: FU2 })))).toMatch(/FOLLOWUP_LINK/)
    expect(await fails(STRANGER, schedule(FU1, ADA, details()))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(null, schedule(FU1, ADA, details()))).toMatch(/permission denied/)
  })

  it('move while scheduled, counting each move; a replayed move changes nothing', async () => {
    await as(PHARMACIST, schedule(FU1, ADA, details()))
    const [{ r }] = await as(CASHIER, `select reschedule_pharmacy_follow_up('${FU1}', '${day(14)}', '') r`)
    expect(r).toMatchObject({ due_date: day(14), due_time: null, reschedule_count: 1, replayed: false })
    const [{ r: again }] = await as(CASHIER, `select reschedule_pharmacy_follow_up('${FU1}', '${day(14)}', '') r`)
    expect(again).toMatchObject({ reschedule_count: 1, replayed: true })
    expect((await db.query(`select metadata from audit_log where action = 'follow_up.rescheduled'`)).rows).toEqual([{ metadata: { client_id: ADA, from: day(7), to: day(14) } }])
    expect(await fails(PHARMACIST, `select reschedule_pharmacy_follow_up('${FU1}', '${day(-5)}', '')`)).toMatch(/from today/)
    expect(await fails(STRANGER, `select reschedule_pharmacy_follow_up('${FU1}', '${day(20)}', '')`)).toMatch(/FOLLOWUP_NOT_FOUND/)
  })

  it('attended: findings, progress and outcome, the readings taken and the next follow-up, in one step', async () => {
    await as(PHARMACIST, schedule(FU1, ADA, details({ due_date: day(0) })))
    expect(await fails(PHARMACIST, outcome(FU1, 'attended', { progress: 'improved' }))).toMatch(/findings or the outcome/)
    expect(await fails(PHARMACIST, outcome(FU1, 'attended', { findings: 'x', progress: 'better' }))).toMatch(/progress is/)
    const [{ r }] = await as(PHARMACIST, outcome(FU1, 'attended', { findings: 'BP lower', progress: 'improved', outcome: 'Continue amlodipine' },
      S2, [{ measure: 'blood_pressure', value: 132, value2: 82 }], { id: FU2, due_date: day(90), reason: '3-month review', condition: 'High Blood Pressure' }))
    expect(r).toMatchObject({ status: 'attended', findings: 'BP lower', progress: 'improved', outcome: 'Continue amlodipine', closed_by_name: 'Amina Bello', next_follow_up_id: FU2, vital_session_id: S2 })
    const session = (await db.query(`select source, follow_up_id, consultation_id, recorded_by_name from pharmacy_vital_sessions where id = '${S2}'`)).rows[0]
    expect(session).toEqual({ source: 'follow_up', follow_up_id: FU1, consultation_id: null, recorded_by_name: 'Amina Bello' })
    const next = (await db.query(`select status, due_date::text, previous_follow_up_id, reason from pharmacy_follow_ups where id = '${FU2}'`)).rows[0]
    expect(next).toEqual({ status: 'scheduled', due_date: day(90), previous_follow_up_id: FU1, reason: '3-month review' })
    expect((await db.query(`select action from audit_log where action like 'follow_up.%' order by created_at, action`)).rows.map((a) => a.action).sort())
      .toEqual(['follow_up.attended', 'follow_up.scheduled', 'follow_up.scheduled'])
    // The same answer again (its reply was lost) is answered as it stands.
    const [{ r: again }] = await as(PHARMACIST, outcome(FU1, 'attended', { findings: 'BP lower', progress: 'improved', outcome: 'Continue amlodipine' }))
    expect(again).toMatchObject({ replayed: true, next_follow_up_id: FU2, vital_session_id: S2 })
  })

  it('missed: only when due; may still become attended; never with readings', async () => {
    await as(PHARMACIST, schedule(FU1, ADA, details({ due_date: day(5) })))
    expect(await fails(PHARMACIST, outcome(FU1, 'missed', { note: 'No show' }))).toMatch(/FOLLOWUP_NOT_DUE/)
    await as(PHARMACIST, schedule(FU2, ADA, details({ due_date: day(0) })))
    expect(await fails(PHARMACIST, outcome(FU2, 'missed', {}, S1, [PULSE]))).toMatch(/readings belong/)
    const [{ r }] = await as(CASHIER, outcome(FU2, 'missed', { note: 'Phoned, no answer' }, null, null, { id: FU3, due_date: day(3), reason: 'Rebooked' }))
    expect(r).toMatchObject({ status: 'missed', note: 'Phoned, no answer', closed_by_name: 'Bisi', next_follow_up_id: FU3 })
    const [{ r: late }] = await as(PHARMACIST, outcome(FU2, 'attended', { findings: 'Came in the afternoon' }))
    expect(late.status).toBe('attended')
    expect(late.missed_at).not.toBeNull()
  })

  it('cancelling needs a reason; attended and cancelled are final for everyone', async () => {
    await as(PHARMACIST, schedule(FU1, ADA, details()))
    expect(await fails(PHARMACIST, `select cancel_pharmacy_follow_up('${FU1}', '')`)).toMatch(/FOLLOWUP_REASON/)
    await as(PHARMACIST, `select cancel_pharmacy_follow_up('${FU1}', 'Moved away')`)
    expect(await fails(PHARMACIST, outcome(FU1, 'attended', { findings: 'x' }))).toMatch(/FOLLOWUP_CLOSED/)
    expect(await fails(PHARMACIST, `select reschedule_pharmacy_follow_up('${FU1}', '${day(9)}', '')`)).toMatch(/FOLLOWUP_CLOSED/)
    expect((await scenario(OWNER, `update pharmacy_follow_ups set status = 'scheduled'`)).error).toMatch(/permission denied/)
    await expect(db.query(`update pharmacy_follow_ups set status = 'scheduled', cancelled_at = null, note = ''`)).rejects.toThrow(/FOLLOWUP_CLOSED/)
    await expect(db.query(`delete from pharmacy_follow_ups`)).rejects.toThrow(/FOLLOWUP_FIXED/)
    await as(PHARMACIST, schedule(FU2, ADA, details()))
    await expect(db.query(`update pharmacy_follow_ups set client_id = '${BAYO}' where id = '${FU2}'`)).rejects.toThrow(/FOLLOWUP_FIXED/)
    expect((await db.query(`select metadata from audit_log where action = 'follow_up.cancelled'`)).rows).toEqual([{ metadata: { client_id: ADA, due_date: day(7) } }])
  })
})

describe('signing a consultation', () => {
  const withVitals = (vitals, assessment = {}, clientInfo = {}) => ({
    ...COMPLETE,
    client_info: { ...COMPLETE.client_info, ...clientInfo },
    vitals,
    assessment: { followup_yesno: '', followup_date: '', followup_plan: '', ...assessment },
  })

  it('records its numeric vital signs and schedules its follow-up, linked to it, in the same step', async () => {
    const data = withVitals({ bp_systolic: '150', bp_diastolic: '95', glucose: '110', glucose_unit: 'mg/dL', glucose_context: 'fasting', temp: '36.8', pulse: '88', resp_rate: '', spo2: '97' },
      { followup_yesno: 'yes', followup_date: day(14), followup_plan: 'Recheck BP after starting amlodipine' }, { weight: '82', height: '170' })
    await as(PHARMACIST, save(DRAFT, ADA, data, null))
    const [{ r }] = await as(PHARMACIST, sign(DRAFT, 1))
    expect(r.vital_session_id).toBeTruthy()
    expect(r.follow_up_id).toBeTruthy()
    const readings = (await db.query(`select measure, value::float8 v, value2::float8 v2, unit, context from pharmacy_vital_readings where session_id = '${r.vital_session_id}' order by measure`)).rows
    expect(readings).toEqual([
      { measure: 'blood_glucose', v: 110, v2: null, unit: 'mg/dL', context: 'fasting' },
      { measure: 'blood_pressure', v: 150, v2: 95, unit: 'mmHg', context: '' },
      { measure: 'height', v: 170, v2: null, unit: 'cm', context: '' },
      { measure: 'oxygen_saturation', v: 97, v2: null, unit: '%', context: '' },
      { measure: 'pulse', v: 88, v2: null, unit: 'bpm', context: '' },
      { measure: 'temperature', v: 36.8, v2: null, unit: '°C', context: '' },
      { measure: 'weight', v: 82, v2: null, unit: 'kg', context: '' },
    ])
    const session = (await db.query(`select source, consultation_id, recorded_by_name from pharmacy_vital_sessions where id = '${r.vital_session_id}'`)).rows[0]
    expect(session).toEqual({ source: 'consultation', consultation_id: DRAFT, recorded_by_name: 'Amina Bello' })
    const fu = (await db.query(`select status, due_date::text, consultation_id, reason, created_by_name from pharmacy_follow_ups where id = '${r.follow_up_id}'`)).rows[0]
    expect(fu).toEqual({ status: 'scheduled', due_date: day(14), consultation_id: DRAFT, reason: 'Recheck BP after starting amlodipine', created_by_name: 'Amina Bello' })
    const audit = (await db.query(`select metadata from audit_log where action = 'consultation.signed'`)).rows[0].metadata
    expect(audit).toMatchObject({ vital_session_id: r.vital_session_id, follow_up_id: r.follow_up_id })
  })

  it('"Follow-up: yes" needs its date, on or after the consultation date', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, withVitals({}, { followup_yesno: 'yes' }), null))
    expect(await fails(PHARMACIST, sign(DRAFT, 1))).toMatch(/CONSULT_INCOMPLETE: follow-up date/)
    await as(PHARMACIST, save(DRAFT, ADA, withVitals({}, { followup_yesno: 'yes', followup_date: '2026-01-01' }), 1, { date: '2026-06-01' }))
    expect(await fails(PHARMACIST, sign(DRAFT, 2))).toMatch(/CONSULT_INVALID: the follow-up date must be on or after/)
    expect((await db.query(`select status from consultation_forms where id = '${DRAFT}'`)).rows[0].status).toBe('draft')
  })

  it('refuses an impossible value in the numeric fields, and signs nothing', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, withVitals({ pulse: '760' }), null))
    expect(await fails(PHARMACIST, sign(DRAFT, 1))).toMatch(/CONSULT_INVALID: vital signs: Pulse: must be between 20 and 250 bpm/)
    await as(PHARMACIST, save(DRAFT, ADA, withVitals({ bp_systolic: '120' }), 1))
    expect(await fails(PHARMACIST, sign(DRAFT, 2))).toMatch(/CONSULT_INVALID: vital signs: Blood pressure: enter the diastolic/)
    expect((await db.query(`select status from consultation_forms where id = '${DRAFT}'`)).rows[0].status).toBe('draft')
    expect((await db.query(`select count(*)::int n from pharmacy_vital_sessions`)).rows[0].n).toBe(0)
  })

  it('keeps old free text as written: not converted, not a reason to refuse; a unit with no value is nothing entered', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, withVitals({ bp: 'First: Before Quantum: 193/109', glucose: '', glucose_unit: 'mmol/L', glucose_context: 'random' }), null))
    const [{ r }] = await as(PHARMACIST, sign(DRAFT, 1))
    expect(r).toMatchObject({ status: 'signed', vital_session_id: null, follow_up_id: null })
    expect((await db.query(`select data->'vitals'->>'bp' bp from consultation_forms where id = '${DRAFT}'`)).rows[0].bp).toBe('First: Before Quantum: 193/109')
    // Old text shaped like a reading but impossible (systolic below diastolic) is kept as written too.
    const OLD = 'e0000000-0000-4000-8000-0000000000b1'
    await as(PHARMACIST, save(OLD, BAYO, withVitals({ bp: '80/120' }), null))
    const [{ r: old }] = await as(PHARMACIST, sign(OLD, 1))
    expect(old).toMatchObject({ status: 'signed', vital_session_id: null })
  })

  it('leaves the skincare form exactly as it was', async () => {
    const [row] = await as(OWNER, `insert into consultation_forms (business_id, client_id, client_name, consultation_type, data) values ('${BIZ}', '${BAYO}', 'Bayo', 'skincare', '{"vitals": {"pulse": "900"}}') returning status`)
    expect(row.status).toBe('signed')
    expect((await db.query(`select count(*)::int n from pharmacy_vital_sessions`)).rows[0].n).toBe(0)
  })
})

describe('the backfill of signed consultations', () => {
  it('takes their follow-ups and their unambiguous values only, assigns no Patient ID, and runs once', async () => {
    const fresh = await startDatabase([A1])
    const legacy = (id, vitals, assessment, client = ADA, ci = {}) => fresh.db.exec(`insert into consultation_forms (id, business_id, client_id, client_name, consultation_type, provider_name, consultation_date, created_at, data)
      values ('${id}', '${BIZ}', '${client}', 'x', 'pharmacy', 'Pharm. Old', '2026-12-04', '2026-12-04 11:05+00', ${json({ vitals, assessment, client_info: ci })})`)
    await legacy('d1000000-0000-4000-8000-000000000001', { bp: '108/62', temp: '36.4', pulse: '92', glucose: 'RBS: 84' }, { followup_yesno: 'yes', followup_date: '2026-12-05' })
    await legacy('d1000000-0000-4000-8000-000000000002', { bp: 'First: Before Quantum: 193/109', temp: '36.4', pulse: '97', glucose: '85' }, { followup_yesno: 'yes', followup_date: '2026-12-09', followup_plan: 'Review' }, BAYO)
    await legacy('d1000000-0000-4000-8000-000000000003', { bp: '', temp: 'hot', pulse: '' }, { followup_yesno: '', followup_date: '' }, BAYO, { weight: '70' })
    await fresh.db.exec(A2)
    const readings = (await fresh.db.query(`select r.client_id, r.measure, r.value::float8 v, r.value2::float8 v2, s.recorded_by_name, s.measured_at from pharmacy_vital_readings r join pharmacy_vital_sessions s on s.id = r.session_id order by r.client_id, r.measure`)).rows
    expect(readings.map(({ client_id, measure, v, v2 }) => [client_id === ADA ? 'ADA' : 'BAYO', measure, v, v2])).toEqual([
      ['ADA', 'blood_pressure', 108, 62], ['ADA', 'pulse', 92, null], ['ADA', 'temperature', 36.4, null],
      ['BAYO', 'pulse', 97, null], ['BAYO', 'temperature', 36.4, null], ['BAYO', 'weight', 70, null],
    ])
    expect(readings[0]).toMatchObject({ recorded_by_name: 'Pharm. Old', measured_at: new Date('2026-12-04T11:05:00Z') })
    const fus = (await fresh.db.query(`select due_date::text, status, reason, created_by_name from pharmacy_follow_ups order by due_date`)).rows
    expect(fus).toEqual([
      { due_date: '2026-12-05', status: 'scheduled', reason: 'Follow-up of the consultation of 04 Dec 2026', created_by_name: 'Pharm. Old' },
      { due_date: '2026-12-09', status: 'scheduled', reason: 'Review', created_by_name: 'Pharm. Old' },
    ])
    expect((await fresh.db.query(`select count(*)::int n from pharmacy_patient_profiles`)).rows[0].n).toBe(0)
    expect((await fresh.db.query(`select count(*)::int n from audit_log`)).rows[0].n).toBe(0)
    await fresh.db.exec(A2)
    expect((await fresh.db.query(`select (select count(*) from pharmacy_vital_readings)::int r, (select count(*) from pharmacy_follow_ups)::int f`)).rows[0]).toEqual({ r: 6, f: 2 })
  })
})

describe('delete_clients and grants', () => {
  it('keeps a patient with vital signs or follow-ups ("clinical")', async () => {
    await as(PHARMACIST, rec(S1, BAYO, [PULSE]))
    await db.exec(`delete from pharmacy_patient_profiles where client_id = '${BAYO}'`) // a record without a profile still keeps the patient
    const [{ r }] = await as(OWNER, `select delete_clients('${BIZ}', array['${BAYO}']::uuid[]) r`)
    expect(r).toMatchObject({ deleted: 0, kept: [{ id: BAYO, name: 'Bayo', reasons: ['clinical'] }] })
  })

  it('give anon nothing, keep the internal helpers internal, and re-applying changes nothing', async () => {
    for (const t of ['pharmacy_vital_sessions', 'pharmacy_vital_readings', 'pharmacy_follow_ups']) {
      expect((await db.query(`select has_table_privilege('anon', '${t}', 'select') a, has_table_privilege('authenticated', '${t}', 'insert') i`)).rows[0]).toEqual({ a: false, i: false })
    }
    for (const f of ['pharmacy_vitals_insert(uuid, uuid, uuid, timestamptz, jsonb, text, text, uuid, uuid, uuid, text)',
      'pharmacy_follow_up_insert(uuid, uuid, uuid, jsonb, uuid, text, timestamptz, boolean)', 'pharmacy_vital_reading_normalise(jsonb)',
      'pharmacy_vitals_from_consultation(jsonb, boolean)', 'pharmacy_clinical_member_client(uuid)', 'pharmacy_follow_up_for_update(uuid)']) {
      expect((await db.query(`select has_function_privilege('authenticated', 'public.${f}', 'execute') x`)).rows[0].x).toBe(false)
    }
    expect((await db.query(`select has_function_privilege('anon', 'public.record_vital_signs(uuid, uuid, timestamptz, jsonb, text)', 'execute') x`)).rows[0].x).toBe(false)
    await as(PHARMACIST, schedule(FU1, ADA, { due_date: day(7), reason: 'Review' }))
    await db.exec(A2)
    expect((await db.query(`select count(*)::int n from pharmacy_follow_ups`)).rows[0].n).toBe(1)
    expect((await db.query(`select count(*)::int n from pg_policies where tablename in ('pharmacy_vital_sessions', 'pharmacy_vital_readings', 'pharmacy_follow_ups')`)).rows[0].n).toBe(3)
  })
})
