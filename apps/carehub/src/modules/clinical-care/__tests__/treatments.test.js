import { describe, it, expect } from 'vitest'
import {
  planSlots, sessionsUntil, scheduleLabel, durationLabel, programmeSummary, dueSessions, sessionDueLabel, programmeDetails,
  programmeErrors, sessionErrors, sessionDetails, canMarkNotDone, attendingOptions, extendErrors, extendDetails, modifyDetails,
  modifyErrors, sortProgrammes, treatmentErrorMessage, normaliseTimes, addDays,
} from '../services/treatments.js'

const TODAY = '2026-12-13'
const s = (over = {}) => ({ id: 's', sequence: 1, status: 'scheduled', planned_date: TODAY, planned_time: null, ...over })
const prog = (over = {}) => ({ id: 'p', title: 'Injection', status: 'active', schedule: 'interval', interval_days: 1, times: [],
  total_sessions: 5, sessions: [], kind: 'treatment', medication: '', dose: '', route: '', instructions: '', prescriber: '', condition: '', ...over })
const FORM = { title: 'Ceftriaxone', schedule: 'interval', interval_days: '1', times: ['09:00'], start_date: TODAY, duration: 'sessions', total_sessions: '5' }

describe('the schedule', () => {
  it('plans any interval at each time of the day, in order', () => {
    expect(planSlots('2026-12-13', 2, ['20:00', '08:00'], 5)).toEqual([
      { planned_date: '2026-12-13', planned_time: '08:00' }, { planned_date: '2026-12-13', planned_time: '20:00' },
      { planned_date: '2026-12-15', planned_time: '08:00' }, { planned_date: '2026-12-15', planned_time: '20:00' },
      { planned_date: '2026-12-17', planned_time: '08:00' },
    ])
    expect(planSlots('2026-12-30', 7, [], 3).map((x) => x.planned_date)).toEqual(['2026-12-30', '2027-01-06', '2027-01-13'])
  })

  it('continues strictly after a given session, and plans nothing for no count or interval', () => {
    expect(planSlots('2026-12-13', 1, ['08:00', '20:00'], 2, '2026-12-14', '08:00')).toEqual([
      { planned_date: '2026-12-14', planned_time: '20:00' }, { planned_date: '2026-12-15', planned_time: '08:00' }])
    expect(planSlots('2026-12-13', 3, [], 1, '2026-12-13', null)).toEqual([{ planned_date: '2026-12-16', planned_time: null }])
    expect(planSlots('2026-12-13', 1, [], 0)).toEqual([])
    expect(planSlots('2026-12-13', 0, [], 3)).toEqual([])
    expect(planSlots('nope', 1, [], 3)).toEqual([])
  })

  it('counts sessions up to an end date', () => {
    expect(sessionsUntil('2026-12-13', 7, [], '2027-01-09')).toBe(4)
    expect(sessionsUntil('2026-12-13', 1, ['08:00', '20:00'], '2026-12-17')).toBe(10)
    expect(sessionsUntil('2026-12-13', 1, [], '2026-12-12')).toBe(0)
    expect(sessionsUntil('2026-01-01', 1, ['01:00', '02:00', '03:00', '04:00', '05:00', '06:00'], '2026-12-31')).toBe(1001)
  })

  it('describes the schedule and the duration in words', () => {
    expect(scheduleLabel(prog({ interval_days: 1, times: ['08:00', '14:00', '20:00'] }))).toBe('Daily at 08:00, 14:00 and 20:00')
    expect(scheduleLabel(prog({ interval_days: 2, times: ['09:00'] }))).toBe('Alternate days at 09:00')
    expect(scheduleLabel(prog({ interval_days: 7 }))).toBe('Weekly')
    expect(scheduleLabel(prog({ interval_days: 10 }))).toBe('Every 10 days')
    expect(scheduleLabel(prog({ schedule: 'manual', interval_days: null }))).toBe('Arranged one session at a time')
    expect(durationLabel(prog({ total_sessions: null }))).toBe('Ongoing (no set end)')
    expect(durationLabel(prog({ total_sessions: 1 }))).toBe('1 session')
    expect(durationLabel(prog({ total_sessions: 7 }))).toBe('7 sessions')
    expect(normaliseTimes(['20:00', ' 08:00', '20:00', ''])).toEqual(['08:00', '20:00'])
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })
})

describe('the programme dashboard', () => {
  it('counts completed, remaining, missed, delayed, withheld and what is not yet planned', () => {
    const sessions = [
      s({ id: 'a', sequence: 1, status: 'completed', planned_date: '2026-12-10' }),
      s({ id: 'b', sequence: 2, status: 'missed', planned_date: '2026-12-11' }),
      s({ id: 'c', sequence: 3, status: 'delayed', planned_date: '2026-12-12' }),
      s({ id: 'd', sequence: 4, status: 'withheld', planned_date: '2026-12-12', adverse_reaction: false }),
      s({ id: 'e', sequence: 5, status: 'scheduled', planned_date: '2026-12-12' }),
      s({ id: 'f', sequence: 6, status: 'scheduled', planned_date: '2026-12-15' }),
      s({ id: 'g', sequence: 7, status: 'completed', planned_date: '2026-12-13', adverse_reaction: true }),
    ]
    const sum = programmeSummary(prog({ total_sessions: 6, sessions }), TODAY)
    expect(sum).toMatchObject({ total: 6, completed: 2, remaining: 4, missed: 1, delayed: 1, withheld: 1, scheduled: 2,
      notPlanned: 2, overdue: 1, adverse: 1 })
    expect(sum.next.id).toBe('f')
    expect(sum.lastCompleted.id).toBe('g')
    expect(sum.progress).toBeCloseTo(2 / 6)
  })

  it('has no remaining count for an ongoing programme, and copes with no sessions', () => {
    expect(programmeSummary(prog({ total_sessions: null, sessions: [s()] }), TODAY)).toMatchObject({ total: null, remaining: null, notPlanned: 0, progress: null })
    expect(programmeSummary(prog({ sessions: undefined }), TODAY)).toMatchObject({ completed: 0, remaining: 5, next: null })
  })

  it('queues planned sessions due today or earlier, of active programmes, longest waiting first', () => {
    const list = [
      prog({ id: 'p1', sessions: [s({ id: 'x', planned_date: '2026-12-13', planned_time: '09:00' }), s({ id: 'y', planned_date: '2026-12-14' })] }),
      prog({ id: 'p2', sessions: [s({ id: 'z', planned_date: '2026-12-11' }), s({ id: 'w', status: 'completed', planned_date: '2026-12-10' })] }),
      prog({ id: 'p3', status: 'discontinued', sessions: [s({ id: 'v', planned_date: '2026-12-01' })] }),
    ]
    expect(dueSessions(list, TODAY).map((d) => d.session.id)).toEqual(['z', 'x'])
  })

  it('says when a session is due', () => {
    expect(sessionDueLabel(s({ planned_time: '09:00:00' }), TODAY)).toBe('Today at 09:00')
    expect(sessionDueLabel(s({ planned_date: '2026-12-14' }), TODAY)).toBe('Tomorrow')
    expect(sessionDueLabel(s({ planned_date: '2026-12-16' }), TODAY)).toBe('In 3 days')
    expect(sessionDueLabel(s({ planned_date: '2026-12-12' }), TODAY)).toBe('1 day overdue')
    expect(sessionDueLabel(s({ planned_date: '2026-12-10' }), TODAY)).toBe('3 days overdue')
  })

  it('sorts active programmes by their next session, then closed ones newest first', () => {
    const list = [
      prog({ id: 'c1', status: 'completed', closed_at: '2026-12-01' }),
      prog({ id: 'a2', sessions: [s({ planned_date: '2026-12-20' })] }),
      prog({ id: 'c2', status: 'discontinued', closed_at: '2026-12-05' }),
      prog({ id: 'a1', sessions: [s({ planned_date: '2026-12-14' })] }),
    ]
    expect(sortProgrammes(list, TODAY).map((p) => p.id)).toEqual(['a1', 'a2', 'c2', 'c1'])
  })
})

describe('starting a programme', () => {
  it('sends the duration chosen and only that', () => {
    expect(programmeDetails(FORM)).toMatchObject({ title: 'Ceftriaxone', interval_days: 1, total_sessions: 5, times: ['09:00'] })
    expect(programmeDetails({ ...FORM, duration: 'end_date', end_date: '2026-12-20' })).not.toHaveProperty('total_sessions')
    expect(programmeDetails({ ...FORM, duration: 'ongoing' })).toMatchObject({ ongoing: true })
    expect(programmeDetails({ ...FORM, schedule: 'manual' })).not.toHaveProperty('interval_days')
  })

  it('tells staff what is missing before the database does', () => {
    expect(programmeErrors(FORM, TODAY)).toEqual({})
    expect(programmeErrors({ ...FORM, title: ' ' }, TODAY).title).toBeTruthy()
    expect(programmeErrors({ ...FORM, interval_days: '0' }, TODAY).interval_days).toBeTruthy()
    expect(programmeErrors({ ...FORM, interval_days: '1.5' }, TODAY).interval_days).toBeTruthy()
    expect(programmeErrors({ ...FORM, total_sessions: '1001' }, TODAY).total_sessions).toBeTruthy()
    expect(programmeErrors({ ...FORM, times: ['9am'] }, TODAY).times).toBeTruthy()
    expect(programmeErrors({ ...FORM, schedule: 'manual', times: ['08:00', '09:00'] }, TODAY).times).toBeTruthy()
    expect(programmeErrors({ ...FORM, start_date: '2026-02-30' }, TODAY).start_date).toBeTruthy()
    expect(programmeErrors({ ...FORM, start_date: '2028-01-01' }, TODAY).start_date).toBeTruthy()
    expect(programmeErrors({ ...FORM, duration: 'end_date', end_date: '2026-12-01' }, TODAY).end_date).toMatch(/before the start/)
    expect(programmeErrors({ ...FORM, duration: 'end_date', end_date: '2027-12-01', times: ['01:00', '02:00', '03:00', '04:00', '05:00', '06:00'] }, TODAY).end_date).toMatch(/1,000/)
    expect(programmeErrors({ ...FORM, schedule: 'manual', duration: 'end_date', end_date: '2026-12-20' }, TODAY).end_date).toBeTruthy()
    expect(programmeErrors({ ...FORM, duration: 'ongoing', total_sessions: '' }, TODAY)).toEqual({})
  })
})

describe('recording a session', () => {
  const NOW = new Date('2026-12-13T10:00:00Z')
  const DONE = { confirmed_performed: true, performed_at: '2026-12-13T09:30', treatment_performed: 'Ceftriaxone 1 g IM', attending: 'st1' }

  it('needs the confirmation, the time, the treatment and who attended to mark it Completed', () => {
    expect(sessionErrors('completed', DONE, { today: TODAY, now: NOW })).toEqual({})
    expect(Object.keys(sessionErrors('completed', {}, { today: TODAY, now: NOW })).sort())
      .toEqual(['attending', 'confirmed_performed', 'performed_at', 'treatment_performed'])
    expect(sessionErrors('completed', { ...DONE, performed_at: '2026-12-14T09:00' }, { today: TODAY, now: NOW }).performed_at).toMatch(/future/)
    expect(sessionErrors('completed', { ...DONE, adverse_reaction: true }, { today: TODAY, now: NOW }).adverse_reaction_details).toBeTruthy()
    expect(sessionErrors('completed', { ...DONE, site: 'x'.repeat(101) }, { today: TODAY, now: NOW }).site).toBeTruthy()
  })

  it('needs the reason otherwise, and a new date to delay', () => {
    expect(sessionErrors('missed', {}, { today: TODAY }).reason).toBeTruthy()
    expect(sessionErrors('delayed', { reason: 'Closed' }, { today: TODAY }).new_date).toBeTruthy()
    expect(sessionErrors('delayed', { reason: 'Closed', new_date: '2026-12-12' }, { today: TODAY }).new_date).toBeTruthy()
    expect(sessionErrors('withheld', { reason: 'BP low', new_date: '2026-12-14', new_time: '25:00' }, { today: TODAY }).new_time).toBeTruthy()
    expect(sessionErrors('cancelled', { reason: 'Duplicate' }, { today: TODAY })).toEqual({})
  })

  it('allows missed and withheld only once the session is due', () => {
    expect(canMarkNotDone(s({ planned_date: '2026-12-13' }), TODAY)).toBe(true)
    expect(canMarkNotDone(s({ planned_date: '2026-12-14' }), TODAY)).toBe(true)
    expect(canMarkNotDone(s({ planned_date: '2026-12-15' }), TODAY)).toBe(false)
    expect(canMarkNotDone(s({ status: 'completed' }), TODAY)).toBe(false)
  })

  it('sends the attending staff member as an id (the name comes from the staff list), the owner as owner', () => {
    const d = sessionDetails('completed', { ...DONE, site: ' Arm ', notes: '' })
    expect(d).toMatchObject({ confirmed_performed: true, attending: { staff_id: 'st1' }, site: 'Arm', adverse_reaction: false })
    expect(d).not.toHaveProperty('notes')
    expect(d.performed_at).toBe(new Date('2026-12-13T09:30').toISOString())
    expect(sessionDetails('completed', { ...DONE, attending: 'owner' }).attending).toEqual({ owner: true })
    expect(sessionDetails('missed', { reason: ' Away ', new_date: '2026-12-14', replacement_id: 'r1' }))
      .toEqual({ reason: 'Away', new_date: '2026-12-14', replacement_id: 'r1' })
  })

  it('offers the active staff, and the owner when named', () => {
    const staff = [{ id: 'b', full_name: 'Bisi', role: 'Nurse', status: 'active' }, { id: 'a', full_name: 'Amina', role: 'Pharmacist', status: 'active' },
      { id: 'c', full_name: 'Gone', role: 'Nurse', status: 'inactive' }]
    expect(attendingOptions(staff, 'Kemi Ade').map((o) => o.value)).toEqual(['owner', 'a', 'b'])
    expect(attendingOptions(staff, '').map((o) => o.label)).toEqual(['Amina', 'Bisi'])
  })
})

describe('reviewing a programme', () => {
  it('extends by sessions, to a later date, or into ongoing, always with the reason', () => {
    const p = prog({ total_sessions: 5, expected_end_date: '2026-12-17' })
    expect(extendErrors(p, { mode: 'sessions', add_sessions: '2', reason: 'Slow' })).toEqual({})
    expect(extendErrors(p, { mode: 'sessions', add_sessions: '996', reason: 'x' }).add_sessions).toMatch(/995/)
    expect(extendErrors(p, { mode: 'end_date', end_date: '2026-12-17', reason: 'x' }).end_date).toBeTruthy()
    expect(extendErrors(prog({ schedule: 'manual' }), { mode: 'end_date', end_date: '2026-12-30', reason: 'x' }).end_date).toBeTruthy()
    expect(extendErrors(p, { mode: 'ongoing', reason: '' }).reason).toBeTruthy()
    expect(extendDetails({ mode: 'sessions', add_sessions: '2' })).toEqual({ add_sessions: 2 })
    expect(extendDetails({ mode: 'end_date', end_date: '2026-12-30' })).toEqual({ end_date: '2026-12-30' })
    expect(extendDetails({ mode: 'ongoing' })).toEqual({ ongoing: true })
  })

  it('sends only what changed; a new schedule carries the date it starts', () => {
    const p = prog({ dose: '1 g', times: ['09:00'] })
    const form = { kind: 'treatment', title: 'Injection', dose: '2 g', interval_days: '1', times: ['09:00'], from_date: '2026-12-14', reason: 'x' }
    expect(modifyDetails(p, form)).toEqual({ dose: '2 g' })
    expect(modifyDetails(p, { ...form, dose: '1 g', interval_days: '2' })).toEqual({ interval_days: 2, from_date: '2026-12-14' })
    expect(modifyErrors(p, { ...form, dose: '1 g' }, TODAY).form).toMatch(/Nothing/)
    expect(modifyErrors(p, form, TODAY)).toEqual({})
    expect(modifyErrors(p, { ...form, interval_days: '2', from_date: '2026-12-01' }, TODAY).from_date).toBeTruthy()
    expect(modifyErrors(p, { ...form, reason: '' }, TODAY).reason).toBeTruthy()
  })
})

describe('errors in words', () => {
  it('turns the database codes into sentences', () => {
    expect(treatmentErrorMessage({ message: 'TREATMENT_INVALID: the number of sessions is 1 to 1,000' })).toBe('The number of sessions is 1 to 1,000.')
    expect(treatmentErrorMessage({ message: 'TREATMENT_ATTENDING: choose the staff member who attended' })).toBe('Choose the staff member who attended.')
    expect(treatmentErrorMessage({ message: 'TREATMENT_STALE: x' })).toMatch(/changed by someone else/)
    expect(treatmentErrorMessage({ message: 'TREATMENT_UNCONFIRMED: x' })).toMatch(/actually performed/)
    expect(treatmentErrorMessage({ message: 'TREATMENT_NOT_DUE: x' })).toMatch(/not due yet/)
    expect(treatmentErrorMessage({ message: 'TREATMENT_SESSION_CLOSED: x' })).toMatch(/already been recorded/)
    expect(treatmentErrorMessage({ message: 'TREATMENT_CLOSED: x' })).toMatch(/closed/)
    expect(treatmentErrorMessage({ message: 'CLINICAL_AUTH: x' })).toMatch(/Sign in/)
    expect(treatmentErrorMessage(new Error('Failed to fetch'))).toMatch(/connection/)
  })
})
