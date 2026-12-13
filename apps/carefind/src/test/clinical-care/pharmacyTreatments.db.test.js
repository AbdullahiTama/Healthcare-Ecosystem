// @vitest-environment node
// carehub_20270310_pharmacy_treatment_programmes on PGlite, applied on top of carehub_20270307 and carehub_20270309
// with the live shapes (clinicalCareHarness.js).
//
// What it proves: a programme is started, recorded and changed only through its functions, by members of the
// patient's business; any length and any every-N-days schedule (or one session at a time, or ongoing) is planned as
// the app shows it (planSlots); every attendance is its own session record with the attending staff member's name
// taken from the staff list (not from the request) and is Completed only with the confirmation; missed, delayed,
// withheld and cancelled need their reason and can plan a make-up; recorded sessions, programme changes and notes are
// never changed or deleted; a change never overwrites history (stale revisions are refused, planned sessions are
// cancelled with the reason and planned afresh); follow-ups can be part of a programme; delete_clients keeps a
// patient with a programme.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  migration, startDatabase, BIZ, OTHER, OWNER, PHARMACIST, CASHIER, STRANGER, UID, ADA, BAYO, FOREIGN, json,
} from './clinicalCareHarness'
import { planSlots, programmeSummary } from '../../../../carehub/src/modules/clinical-care/services/treatments.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const A1 = migration('carehub_20270307_pharmacy_clinical_care.sql')
const A2 = migration('carehub_20270309_pharmacy_vitals_follow_ups.sql')
const A3 = migration('carehub_20270310_pharmacy_treatment_programmes.sql')

const P1 = '81000000-0000-4000-8000-000000000001'
const P2 = '81000000-0000-4000-8000-000000000002'
const P3 = '81000000-0000-4000-8000-000000000003'
const N1 = '82000000-0000-4000-8000-000000000001'
const X1 = '83000000-0000-4000-8000-000000000001'
const X2 = '83000000-0000-4000-8000-000000000002'
const FU1 = '71000000-0000-4000-8000-000000000001'
const FU2 = '71000000-0000-4000-8000-000000000002'

const day = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const create = (id, client, details) => `select create_treatment_programme('${id}', '${client}', ${json(details)}) r`
const record = (session, status, details) => `select record_treatment_session('${session}', '${status}', ${json(details)}) r`
const change = (id, rev, action, details, reason) => `select change_treatment_programme('${id}', ${rev}, '${action}', ${json(details)}, '${reason}') r`
const plan = (id, programme, date, time = '') => `select schedule_treatment_session('${id}', '${programme}', '${date}', '${time}') r`
const note = (id, session, kind, text, reason = '') => `select add_treatment_session_note('${id}', '${session}', '${kind}', '${text}', '${reason}') r`

// A five-day daily injection course from today.
const COURSE = { kind: 'treatment', title: 'Ceftriaxone injection', medication: 'Ceftriaxone', dose: '1 g', route: 'IM',
  interval_days: 1, times: ['09:00'], start_date: day(0), total_sessions: 5, instructions: 'Daily at 9 am', prescriber: 'Dr Obi' }

let db, scenario, as, fails, AMINA, BISI
// Rows as the functions return them (to_jsonb: dates as YYYY-MM-DD text).
const sessions = async (programme) => (await db.query(`select to_jsonb(s) j from pharmacy_treatment_sessions s where programme_id = '${programme}' order by sequence`)).rows.map((x) => x.j)
const programme = async (id) => (await db.query(`select to_jsonb(p) j from pharmacy_treatment_programmes p where id = '${id}'`)).rows[0].j
const done = (staffId, extra = {}) => ({ confirmed_performed: true, performed_at: new Date().toISOString(),
  treatment_performed: 'Ceftriaxone 1 g IM', attending: { staff_id: staffId }, ...extra })

beforeEach(async () => {
  ;({ db, scenario, as, fails } = await startDatabase([A1, A2, A3]))
  const staff = (await db.query(`select id, email from staff`)).rows
  AMINA = staff.find((s) => s.email === PHARMACIST).id
  BISI = staff.find((s) => s.email === CASHIER).id
})

describe('the schedule', () => {
  it('is the same in the database and the app, for every kind of schedule', async () => {
    const cases = [
      ['2026-01-01', 1, [], 5, null, null], ['2026-01-01', 2, ['08:00', '20:00'], 7, null, null],
      ['2026-01-31', 7, ['10:30'], 4, '2026-02-07', '10:30'], ['2026-03-01', 3, ['06:00', '14:00', '22:00'], 10, '2026-03-04', '14:00'],
      ['2026-03-01', 1, [], 3, '2026-02-01', null], ['2026-12-30', 5, ['23:59'], 6, '2027-01-04', null],
      ['2026-02-27', 1, ['09:00'], 4, '2026-02-26', '23:59'], ['2026-01-01', 365, [], 2, null, null],
      ['2026-01-01', 2, [], 3, '2026-01-03', '12:00'],
    ]
    for (const [anchor, interval, times, count, afterDate, afterTime] of cases) {
      const rows = (await db.query(`select planned_date::text d, to_char(planned_time, 'HH24:MI') t
        from pharmacy_treatment_slots($1, $2, $3, $4, $5, $6)`, [anchor, interval, times, count, afterDate, afterTime])).rows
      expect(rows.map((r) => ({ planned_date: r.d, planned_time: r.t }))).toEqual(planSlots(anchor, interval, times, count, afterDate, afterTime))
    }
  })

  it('is not callable by staff (only the functions plan)', async () => {
    expect(await fails(PHARMACIST, `select * from pharmacy_treatment_slots('2026-01-01', 1, '{}', 3)`)).toMatch(/permission denied/)
    expect(await fails(PHARMACIST, `select pharmacy_treatment_plan('${P1}', 3, null, null, 'plan')`)).toMatch(/permission denied/)
  })
})

describe('starting a programme', () => {
  it('plans every session of a finite course and records who started it', async () => {
    const [{ r }] = await as(PHARMACIST, create(P1, ADA, COURSE))
    expect(r.replayed).toBe(false)
    expect(r.sessions.map((s) => s.planned_date)).toEqual([0, 1, 2, 3, 4].map(day))
    expect(r.sessions.every((s) => s.status === 'scheduled' && s.planned_time === '09:00:00')).toBe(true)
    expect(r).toMatchObject({ status: 'active', revision: 1, total_sessions: 5, expected_end_date: day(4), created_by_name: 'Amina Bello' })
    expect(r.changes).toHaveLength(1)
    expect(r.changes[0]).toMatchObject({ action: 'created', revision: 1 })
    const audit = (await db.query(`select action from audit_log where target_id = '${P1}'`)).rows
    expect(audit.map((a) => a.action)).toEqual(['treatment.created'])
    expect((await db.query(`select 1 from pharmacy_patient_profiles where client_id = '${ADA}'`)).rows).toHaveLength(1)
  })

  it('takes any length and schedule: alternate days twice a day, an end date, weekly, ongoing, one at a time', async () => {
    const [{ r: a }] = await as(PHARMACIST, create(P1, ADA, { title: 'Dressing', interval_days: 2, times: ['20:00', '08:00'], start_date: day(0), total_sessions: 7 }))
    expect(a.sessions.map((s) => [s.planned_date, s.planned_time])).toEqual(planSlots(day(0), 2, ['08:00', '20:00'], 7)
      .map((s) => [s.planned_date, s.planned_time + ':00']))
    const [{ r: b }] = await as(PHARMACIST, create(P2, ADA, { title: 'B12 injection', interval_days: 7, start_date: day(0), end_date: day(27) }))
    expect(b.total_sessions).toBe(4)
    expect(b.expected_end_date).toBe(day(21))
    const [{ r: c }] = await as(PHARMACIST, create(P3, BAYO, { title: 'Wound care', interval_days: 3, start_date: day(-2), ongoing: true }))
    expect(c.total_sessions).toBeNull()
    expect(c.expected_end_date).toBeNull()
    expect(c.sessions.map((s) => s.planned_date)).toEqual([day(-2)])
    const [{ r: d }] = await as(PHARMACIST, create(X1, BAYO, { title: 'Physio', schedule: 'manual', times: ['15:00'], start_date: day(1), total_sessions: 6 }))
    expect(d.sessions.map((s) => [s.planned_date, s.planned_time])).toEqual([[day(1), '15:00:00']])
  })

  it('refuses what is not a programme', async () => {
    const bad = [
      [{ ...COURSE, title: ' ' }, /title is required/],
      [{ ...COURSE, interval_days: 0 }, /every 1 to 365 days/],
      [{ ...COURSE, interval_days: 366 }, /every 1 to 365 days/],
      [{ ...COURSE, total_sessions: 1001 }, /1 to 1,000/],
      [{ ...COURSE, total_sessions: undefined }, /number of sessions, an end date, or make it ongoing/],
      [{ ...COURSE, ongoing: true }, /number of sessions, an end date, or make it ongoing/],
      [{ ...COURSE, times: ['9am'] }, /HH:MM/],
      [{ ...COURSE, times: ['01:00', '02:00', '03:00', '04:00', '05:00', '06:00', '07:00'] }, /at most 6 times/],
      [{ ...COURSE, total_sessions: undefined, end_date: day(-1) }, /before the start date/],
      [{ ...COURSE, total_sessions: undefined, interval_days: 1, times: ['01:00', '02:00', '03:00', '04:00', '05:00', '06:00'], end_date: day(200) }, /more than 1,000/],
      [{ ...COURSE, schedule: 'manual', total_sessions: undefined, end_date: day(9) }, /one session at a time/],
      [{ ...COURSE, start_date: day(400) }, /within a year/],
      [{ ...COURSE, kind: 'surgery' }, /treatment or procedure/],
      [{ ...COURSE, secret: 1 }, /only kind, title/],
      [{ ...COURSE, title: 'x'.repeat(201) }, /limited to 200/],
      [{ ...COURSE, consultation_id: FU1 }, /TREATMENT_LINK/],
    ]
    for (const [details, why] of bad) expect(await fails(PHARMACIST, create(P1, ADA, details))).toMatch(why)
    expect((await db.query('select count(*)::int n from pharmacy_treatment_programmes')).rows[0].n).toBe(0)
  })

  it('is for members of the patient’s business only, and a replay is answered as it stands', async () => {
    expect(await fails(STRANGER, create(P1, ADA, COURSE))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(PHARMACIST, create(P1, FOREIGN, COURSE))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(null, create(P1, ADA, COURSE))).toMatch(/permission denied/)
    await as(OWNER, create(P1, ADA, COURSE))
    const [{ r }] = await as(OWNER, create(P1, ADA, COURSE))
    expect(r.replayed).toBe(true)
    expect(await sessions(P1)).toHaveLength(5)
    expect(await fails(OWNER, create(P1, ADA, { ...COURSE, title: 'Other' }))).toMatch(/TREATMENT_CONFLICT/)
    expect(await fails(PHARMACIST, create(P1, ADA, COURSE))).toMatch(/TREATMENT_CONFLICT/)
    expect(await as(STRANGER, `select * from pharmacy_treatment_programmes`)).toHaveLength(0)
    expect(await as(STRANGER, `select * from pharmacy_treatment_sessions`)).toHaveLength(0)
    expect(await as(CASHIER, `select * from pharmacy_treatment_sessions`)).toHaveLength(5)
  })
})

describe('the records cannot be written around the functions', () => {
  it('refuses direct writes from the app and changes or deletes from anyone', async () => {
    await as(PHARMACIST, create(P1, ADA, COURSE))
    const [s] = await sessions(P1)
    for (const sql of [
      `insert into pharmacy_treatment_programmes (id, business_id, client_id, title, schedule_anchor, start_date) values ('${P2}', '${BIZ}', '${ADA}', 'x', current_date, current_date)`,
      `update pharmacy_treatment_sessions set status = 'completed' where id = '${s.id}'`,
      `update pharmacy_treatment_programmes set total_sessions = 50 where id = '${P1}'`,
      `delete from pharmacy_treatment_sessions where id = '${s.id}'`,
      `delete from pharmacy_treatment_programme_changes`,
    ]) expect(await fails(OWNER, sql)).toMatch(/permission denied/)
    await expect(db.query(`delete from pharmacy_treatment_programmes where id = '${P1}'`)).rejects.toThrow(/TREATMENT_FIXED/)
    await expect(db.query(`delete from pharmacy_treatment_sessions where id = '${s.id}'`)).rejects.toThrow(/TREATMENT_FIXED/)
    await expect(db.query(`update pharmacy_treatment_programme_changes set reason = 'x'`)).rejects.toThrow(/TREATMENT_FIXED/)
    await expect(db.query(`update pharmacy_treatment_programmes set title = 'x' where id = '${P1}'`)).rejects.toThrow(/new revision/)
    await expect(db.query(`update pharmacy_treatment_programmes set client_id = '${BAYO}', revision = 2 where id = '${P1}'`)).rejects.toThrow(/TREATMENT_FIXED/)
    await expect(db.query(`update pharmacy_treatment_sessions set programme_id = programme_id, sequence = 99 where id = '${s.id}'`)).rejects.toThrow(/TREATMENT_FIXED/)
    await expect(db.query(`update pharmacy_treatment_sessions set status = 'completed', recorded_at = now() where id = '${s.id}'`))
      .rejects.toThrow(/pharmacy_treatment_sessions_completed/)
  })
})

describe('recording a session', () => {
  it('records what was done and who attended, with the name from the staff list', async () => {
    await as(OWNER, create(P1, ADA, COURSE))
    const [s1, s2] = await sessions(P1)
    const sig = 'data:image/png;base64,iVBORw0KGgo='
    const [{ r }] = await as(PHARMACIST, record(s1.id, 'completed', done(BISI, {
      dose_administered: '1 g', site: 'Left gluteal', signature: sig, observations: 'Calm', patient_response: 'Less pain',
      instructions_given: 'Rest', adverse_reaction: true, adverse_reaction_details: 'Mild rash', designation: 'Nurse' })))
    expect(r.session).toMatchObject({ status: 'completed', attending_staff_id: BISI, attending_name: 'Bisi', attending_designation: 'Nurse',
      recorded_by_name: 'Amina Bello', signature: sig, adverse_reaction: true, site: 'Left gluteal', performed_confirmed: true })
    // The owner attends the next one: the name is the business's owner name; the designation defaults to the role.
    const [{ r: r2 }] = await as(PHARMACIST, record(s2.id, 'completed', done(null, { attending: { owner: true } })))
    expect(r2.session).toMatchObject({ attending_is_owner: true, attending_staff_id: null, attending_name: 'Pharm. Kemi Ade', attending_designation: 'Owner' })
    const summary = programmeSummary(r2.programme, day(0))
    expect(summary).toMatchObject({ total: 5, completed: 2, remaining: 3, scheduled: 3, notPlanned: 0, adverse: 1 })
    expect((await db.query(`select action from audit_log where target_type = 'treatment_session' order by created_at`)).rows.map((a) => a.action))
      .toEqual(['treatment.session_completed', 'treatment.session_completed'])
  })

  it('is Completed only when confirmed, with the time, the treatment and a real attending staff member', async () => {
    await as(OWNER, create(P1, ADA, COURSE))
    const [s] = await sessions(P1)
    await db.exec(`insert into staff (business_id, full_name, email, role, status) values ('${BIZ}', 'Gone', 'gone@pharm.ng', 'Nurse', 'inactive')`)
    const gone = (await db.query(`select id from staff where email = 'gone@pharm.ng'`)).rows[0].id
    await db.exec(`insert into staff (business_id, full_name, email, role) values ('${OTHER}', 'Elsewhere', 'x@other.ng', 'Nurse')`)
    const foreign = (await db.query(`select id from staff where email = 'x@other.ng'`)).rows[0].id
    const bad = [
      [{ ...done(AMINA), confirmed_performed: false }, /TREATMENT_UNCONFIRMED/],
      [{ ...done(AMINA), performed_at: undefined }, /between the start of the programme and now/],
      [{ ...done(AMINA), performed_at: new Date(Date.now() + 3600e3).toISOString() }, /between the start of the programme and now/],
      [{ ...done(AMINA), treatment_performed: '' }, /treatment performed is required/],
      [{ ...done(AMINA), attending: undefined }, /TREATMENT_ATTENDING/],
      [done(gone), /TREATMENT_ATTENDING/],
      [done(foreign), /TREATMENT_ATTENDING/],
      [{ ...done(AMINA), attending: { name: 'Anyone' } }, /TREATMENT_ATTENDING/],
      [{ ...done(AMINA), adverse_reaction: true }, /describe the adverse reaction/],
      [{ ...done(AMINA), signature: 'data:text/html;base64,PHNjcmlwdD4=' }, /PNG or JPEG/],
      [{ ...done(AMINA), attending_name: 'Forged' }, /only confirmed_performed/],
    ]
    for (const [details, why] of bad) expect(await fails(PHARMACIST, record(s.id, 'completed', details))).toMatch(why)
    expect(await fails(PHARMACIST, record(s.id, 'done', done(AMINA)))).toMatch(/completed, missed, delayed/)
    expect(await fails(STRANGER, record(s.id, 'completed', done(AMINA)))).toMatch(/TREATMENT_NOT_FOUND/)
    await db.exec(`update businesses set owner_name = '' where id = '${BIZ}'`)
    expect(await fails(PHARMACIST, record(s.id, 'completed', { ...done(AMINA), attending: { owner: true } }))).toMatch(/owner's name is not recorded/)
    expect((await sessions(P1)).every((x) => x.status === 'scheduled')).toBe(true)
  })

  it('records a session once; a replay is answered as it stands', async () => {
    await as(OWNER, create(P1, ADA, COURSE))
    const [s] = await sessions(P1)
    const details = done(AMINA)
    await as(PHARMACIST, record(s.id, 'completed', details))
    const [{ r }] = await as(PHARMACIST, record(s.id, 'completed', details))
    expect(r.replayed).toBe(true)
    expect(await fails(PHARMACIST, record(s.id, 'completed', { ...details, treatment_performed: 'Other' }))).toMatch(/TREATMENT_SESSION_CLOSED/)
    expect(await fails(OWNER, record(s.id, 'cancelled', { reason: 'x' }))).toMatch(/TREATMENT_SESSION_CLOSED/)
    await expect(db.query(`update pharmacy_treatment_sessions set notes = 'x' where id = '${s.id}'`)).rejects.toThrow(/TREATMENT_SESSION_CLOSED/)
  })

  it('needs the reason for missed, delayed, withheld and cancelled, and plans the make-up', async () => {
    await as(OWNER, create(P1, ADA, COURSE))
    const [s1, s2, s3, s4, s5] = await sessions(P1)
    expect(await fails(PHARMACIST, record(s1.id, 'missed', {}))).toMatch(/reason is required/)
    expect(await fails(PHARMACIST, record(s3.id, 'missed', { reason: 'Away' }))).toMatch(/TREATMENT_NOT_DUE/)
    expect(await fails(PHARMACIST, record(s1.id, 'delayed', { reason: 'Clinic closed' }))).toMatch(/date it is delayed to/)
    expect(await fails(PHARMACIST, record(s1.id, 'cancelled', { reason: 'x', new_date: day(2) }))).toMatch(/delay it instead/)
    // Missed today with a make-up tomorrow at 17:00.
    const [{ r }] = await as(PHARMACIST, record(s1.id, 'missed', { reason: 'Did not come', new_date: day(1), new_time: '17:00', replacement_id: X1 }))
    expect(r.session).toMatchObject({ status: 'missed', reason: 'Did not come' })
    const makeUp = r.programme.sessions.find((x) => x.id === X1)
    expect(makeUp).toMatchObject({ origin: 'replacement', replaces_session_id: s1.id, planned_date: day(1), planned_time: '17:00:00', status: 'scheduled' })
    // Delayed to next week: the replacement moves the expected end.
    const [{ r: r2 }] = await as(PHARMACIST, record(s5.id, 'delayed', { reason: 'Travel', new_date: day(9), replacement_id: X2 }))
    expect(r2.programme.expected_end_date).toBe(day(9))
    // Withheld without a make-up: one prescribed session is now not planned.
    const [{ r: r3 }] = await as(PHARMACIST, record(s2.id, 'withheld', { reason: 'BP too low', attending: { staff_id: AMINA } }))
    expect(r3.session).toMatchObject({ status: 'withheld', attending_name: 'Amina Bello' })
    await as(PHARMACIST, record(s4.id, 'cancelled', { reason: 'Duplicate visit' }))
    expect(programmeSummary(r3.programme, day(0))).toMatchObject({ completed: 0, remaining: 5, missed: 1, delayed: 1, withheld: 1, scheduled: 4, notPlanned: 1 })
    expect(programmeSummary(await (async () => (await db.query(`select pharmacy_treatment_json('${P1}') j`)).rows[0].j)(), day(0)))
      .toMatchObject({ cancelled: 1, scheduled: 3, notPlanned: 2 })
  })

  it('keeps an ongoing programme’s next session planned', async () => {
    await as(OWNER, create(P1, ADA, { title: 'Dialysis', interval_days: 2, times: ['07:00'], start_date: day(0), ongoing: true }))
    const [s1] = await sessions(P1)
    await as(PHARMACIST, record(s1.id, 'completed', done(AMINA)))
    expect((await sessions(P1)).map((s) => [s.planned_date, s.status, s.origin])).toEqual([[day(0), 'completed', 'plan'], [day(2), 'scheduled', 'ongoing']])
    const s2 = (await sessions(P1))[1]
    await db.exec(`update pharmacy_treatment_sessions set planned_date = '${day(-10)}' where id = '${s2.id}'`)
    await as(PHARMACIST, record(s2.id, 'missed', { reason: 'Admitted elsewhere' }))
    // The next one is from today, not ten days ago.
    const next = (await sessions(P1)).find((s) => s.status === 'scheduled')
    expect(next.planned_date >= day(0)).toBe(true)
    expect((await programme(P1)).expected_end_date).toBeNull()
  })
})

describe('planning one more session', () => {
  it('plans sessions one at a time, never beyond what is prescribed', async () => {
    await as(OWNER, create(P1, ADA, { title: 'Physio', schedule: 'manual', start_date: day(0), total_sessions: 2 }))
    const [{ r }] = await as(PHARMACIST, plan(X1, P1, day(3), '10:00'))
    expect(r.session).toMatchObject({ origin: 'added', planned_date: day(3), planned_time: '10:00:00', sequence: 2 })
    const [{ r: again }] = await as(PHARMACIST, plan(X1, P1, day(3), '10:00'))
    expect(again.replayed).toBe(true)
    expect(await fails(PHARMACIST, plan(X2, P1, day(5)))).toMatch(/extend the programme/)
    expect(await fails(PHARMACIST, plan(X2, P1, day(500)))).toMatch(/TREATMENT_INVALID/)
    expect(await fails(STRANGER, plan(X2, P1, day(5)))).toMatch(/TREATMENT_NOT_FOUND/)
    // A missed session without a make-up frees its place.
    const [s1] = await sessions(P1)
    await as(PHARMACIST, record(s1.id, 'missed', { reason: 'Unwell' }))
    await as(PHARMACIST, plan(X2, P1, day(6)))
    expect((await programme(P1)).expected_end_date).toBe(day(6))
  })
})

describe('reviewing a programme', () => {
  it('modifies the details as a new revision, keeping what it was', async () => {
    await as(OWNER, create(P1, ADA, COURSE))
    expect(await fails(PHARMACIST, change(P1, 1, 'modify', { dose: '2 g' }, ''))).toMatch(/reason for the change/)
    expect(await fails(PHARMACIST, change(P1, 1, 'modify', { dose: '1 g' }, 'x'))).toMatch(/nothing was changed/)
    expect(await fails(PHARMACIST, change(P1, 1, 'modify', { total_sessions: 9 }, 'x'))).toMatch(/only kind, title/)
    const [{ r }] = await as(PHARMACIST, change(P1, 1, 'modify', { dose: '2 g', instructions: 'With food' }, 'Weight-based dose'))
    expect(r).toMatchObject({ revision: 2, dose: '2 g', instructions: 'With food' })
    expect(r.changes[1]).toMatchObject({ action: 'modified', revision: 2, reason: 'Weight-based dose', author_name: 'Amina Bello',
      before: { dose: '1 g', instructions: 'Daily at 9 am' }, after: { dose: '2 g', instructions: 'With food' } })
    // Someone who opened revision 1 cannot overwrite it.
    expect(await fails(OWNER, change(P1, 1, 'modify', { dose: '3 g' }, 'x'))).toMatch(/TREATMENT_STALE/)
    expect((await sessions(P1)).every((s) => s.status === 'scheduled')).toBe(true)
  })

  it('a new schedule cancels only the planned sessions, with the reason, and plans what is left', async () => {
    await as(OWNER, create(P1, ADA, { ...COURSE, start_date: day(-2) }))
    const [s1, s2] = await sessions(P1)
    await as(PHARMACIST, record(s1.id, 'completed', done(AMINA, { performed_at: new Date(Date.now() - 2 * 86400e3).toISOString() })))
    await as(PHARMACIST, record(s2.id, 'missed', { reason: 'Away' }))
    const before = await sessions(P1)
    const [{ r }] = await as(PHARMACIST, change(P1, 1, 'modify', { interval_days: 2, times: ['18:00'], from_date: day(1) }, 'Every other evening'))
    const after = r.sessions
    // Recorded sessions are untouched.
    expect(after.find((s) => s.id === s1.id)).toMatchObject({ status: 'completed', recorded_at: before[0].recorded_at })
    expect(after.find((s) => s.id === s2.id)).toMatchObject({ status: 'missed', reason: 'Away' })
    // The three that were planned are cancelled with the reason; four (5 - 1 completed) are planned afresh.
    const cancelled = after.filter((s) => s.status === 'cancelled')
    expect(cancelled.map((s) => s.reason)).toEqual(Array(3).fill('Replaced by a programme change'))
    const planned = after.filter((s) => s.status === 'scheduled')
    expect(planned.map((s) => [s.planned_date, s.origin])).toEqual([1, 3, 5, 7].map((n) => [day(n), 'change']))
    expect(r.expected_end_date).toBe(day(7))
    expect(r.schedule_anchor).toBe(day(1))
    expect(r.changes[1].before).toMatchObject({ interval_days: 1, times: ['09:00'] })
    expect(await fails(PHARMACIST, change(P1, 2, 'modify', { interval_days: 1, from_date: day(-5) }, 'x'))).toMatch(/from today/)
  })

  it('extends by sessions, to a date, or into an ongoing programme', async () => {
    await as(OWNER, create(P1, ADA, COURSE))
    const [{ r }] = await as(PHARMACIST, change(P1, 1, 'extend', { add_sessions: 2 }, 'Slow response'))
    expect(r.total_sessions).toBe(7)
    expect(r.sessions.filter((s) => s.status === 'scheduled').map((s) => s.planned_date)).toEqual([0, 1, 2, 3, 4, 5, 6].map(day))
    expect(r.changes[1]).toMatchObject({ action: 'extended', before: { total_sessions: 5, expected_end_date: day(4) }, after: { total_sessions: 7, expected_end_date: day(6) } })
    const [{ r: r2 }] = await as(PHARMACIST, change(P1, 2, 'extend', { end_date: day(9) }, 'To the review'))
    expect(r2).toMatchObject({ total_sessions: 10, expected_end_date: day(9) })
    expect(await fails(PHARMACIST, change(P1, 3, 'extend', { end_date: day(9) }, 'x'))).toMatch(/adds no session/)
    expect(await fails(PHARMACIST, change(P1, 3, 'extend', { add_sessions: 991 }, 'x'))).toMatch(/at most 1,000/)
    expect(await fails(PHARMACIST, change(P1, 3, 'extend', { add_sessions: 1, ongoing: true }, 'x'))).toMatch(/sessions to add, a new end date/)
    const [{ r: r3 }] = await as(PHARMACIST, change(P1, 3, 'extend', { ongoing: true }, 'Long-term'))
    expect(r3).toMatchObject({ total_sessions: null, expected_end_date: null, revision: 4 })
    expect(await fails(PHARMACIST, change(P1, 4, 'extend', { add_sessions: 1 }, 'x'))).toMatch(/ongoing programme has no end/)
  })

  it('discontinues or completes, cancelling only what is still planned, and is then closed', async () => {
    await as(OWNER, create(P1, ADA, COURSE))
    await as(OWNER, create(P2, BAYO, COURSE))
    const [a1] = await sessions(P1)
    await as(PHARMACIST, record(a1.id, 'completed', done(AMINA)))
    const [{ r }] = await as(PHARMACIST, change(P1, 1, 'discontinue', {}, 'Allergic reaction'))
    expect(r).toMatchObject({ status: 'discontinued', outcome: 'Allergic reaction', closed_by_name: 'Amina Bello', expected_end_date: day(4) })
    expect(r.sessions.map((s) => s.status)).toEqual(['completed', 'cancelled', 'cancelled', 'cancelled', 'cancelled'])
    expect(r.sessions[1].reason).toBe('Programme discontinued')
    const [{ r: r2 }] = await as(OWNER, change(P2, 1, 'complete', {}, 'Course finished early, infection cleared'))
    expect(r2.status).toBe('completed')
    expect(r2.changes.map((c) => c.action)).toEqual(['created', 'completed'])
    const s = r.sessions[1]
    expect(await fails(PHARMACIST, record(s.id, 'completed', done(AMINA)))).toMatch(/TREATMENT_SESSION_CLOSED/)
    expect(await fails(PHARMACIST, change(P1, 2, 'modify', { dose: '2 g' }, 'x'))).toMatch(/TREATMENT_CLOSED/)
    expect(await fails(PHARMACIST, plan(X1, P1, day(3)))).toMatch(/TREATMENT_CLOSED/)
    await expect(db.query(`update pharmacy_treatment_programmes set status = 'active', revision = 3 where id = '${P1}'`)).rejects.toThrow(/TREATMENT_CLOSED/)
    expect((await db.query(`select action from audit_log where target_type = 'treatment_programme' and action like 'treatment.%' order by created_at`)).rows
      .map((x) => x.action)).toEqual(['treatment.created', 'treatment.created', 'treatment.discontinued', 'treatment.completed'])
  })
})

describe('notes on a recorded session', () => {
  it('adds an addendum or a correction beside the record, never changing it', async () => {
    await as(OWNER, create(P1, ADA, COURSE))
    const [s1, s2] = await sessions(P1)
    expect(await fails(PHARMACIST, note(N1, s1.id, 'addendum', 'x'))).toMatch(/record the session first/)
    await as(PHARMACIST, record(s1.id, 'completed', done(AMINA, { site: 'Left arm' })))
    expect(await fails(PHARMACIST, note(N1, s1.id, 'correction', 'Site was the right arm'))).toMatch(/needs the reason/)
    const [{ r }] = await as(OWNER, note(N1, s1.id, 'correction', 'Site was the right arm', 'Entered the wrong side'))
    expect(r).toMatchObject({ kind: 'correction', author_name: 'Pharm. Kemi Ade', programme_id: P1 })
    expect((await as(OWNER, note(N1, s1.id, 'correction', 'Site was the right arm', 'Entered the wrong side')))[0].r.replayed).toBe(true)
    expect((await sessions(P1))[0].site).toBe('Left arm')
    expect(await fails(STRANGER, note(X1, s1.id, 'addendum', 'x'))).toMatch(/TREATMENT_NOT_FOUND/)
    await expect(db.query(`delete from pharmacy_treatment_session_notes`)).rejects.toThrow(/TREATMENT_FIXED/)
    expect(await fails(PHARMACIST, `insert into pharmacy_treatment_session_notes (id, session_id, programme_id, business_id, body) values ('${X1}', '${s2.id}', '${P1}', '${BIZ}', 'x')`))
      .toMatch(/permission denied/)
  })
})

describe('follow-ups and the patient record', () => {
  it('a follow-up can be part of a programme of the same patient, and the next one stays in it', async () => {
    await as(OWNER, create(P1, ADA, COURSE))
    await as(OWNER, create(P2, BAYO, COURSE))
    const fu = (id, client, programmeId) => `select schedule_pharmacy_follow_up('${id}', '${client}', ${json({ due_date: day(7), reason: 'Review course', programme_id: programmeId })}) r`
    expect(await fails(PHARMACIST, fu(FU1, ADA, P2))).toMatch(/FOLLOWUP_LINK/)
    expect(await fails(PHARMACIST, fu(FU1, ADA, 'nope'))).toMatch(/unknown treatment programme/)
    const [{ r }] = await as(PHARMACIST, fu(FU1, ADA, P1))
    expect(r.programme_id).toBe(P1)
    expect((await as(PHARMACIST, fu(FU1, ADA, P1)))[0].r.replayed).toBe(true)
    expect(await fails(PHARMACIST, fu(FU1, ADA, null))).toMatch(/FOLLOWUP_CONFLICT/)
    await db.exec(`update pharmacy_follow_ups set due_date = current_date where id = '${FU1}'`)
    await as(PHARMACIST, `select record_pharmacy_follow_up_outcome('${FU1}', 'attended', ${json({ findings: 'Better' })}, null, null, ${json({ id: FU2, due_date: day(14), reason: 'Again' })}) r`)
    expect((await db.query(`select programme_id from pharmacy_follow_ups where id = '${FU2}'`)).rows[0].programme_id).toBe(P1)
    await expect(db.query(`update pharmacy_follow_ups set programme_id = null where id = '${FU2}'`)).rejects.toThrow(/FOLLOWUP_FIXED/)
  })

  it('delete_clients keeps a patient with a treatment programme', async () => {
    await as(OWNER, create(P1, BAYO, COURSE))
    const [{ r }] = await as(OWNER, `select delete_clients('${BIZ}', array['${BAYO}']::uuid[]) r`)
    expect(r.deleted).toBe(0)
    expect(r.kept[0].reasons).toContain('clinical')
  })

  it('refuses a programme for a patient merged into another', async () => {
    await as(OWNER, create(P1, BAYO, COURSE))
    await db.exec(`update clients set merged_into_client_id = '${ADA}' where id = '${BAYO}'`)
    expect(await fails(OWNER, create(P2, BAYO, COURSE))).toMatch(/CLINICAL_PATIENT/)
    const [s] = await sessions(P1)
    expect(await fails(OWNER, record(s.id, 'completed', done(AMINA)))).toMatch(/CLINICAL_PATIENT/)
  })
})
