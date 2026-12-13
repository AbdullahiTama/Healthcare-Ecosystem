import { describe, it, expect } from 'vitest'
import { createVitalsRepository, createFollowUpRepository } from '../repositories/index.js'

// A transport that records each path and answers by table.
function recording(answers = {}) {
  const calls = []
  const request = async (path, opts = {}) => {
    calls.push({ path, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : undefined })
    const answer = answers[path.split('?')[0]]
    return typeof answer === 'function' ? answer(path) : answer ?? []
  }
  return { calls, request }
}

describe('vitalsRepository', () => {
  it('reads a patient’s sessions within the business, newest first, with their readings, in pages', async () => {
    const { calls, request } = recording({ pharmacy_vital_sessions: [{ id: 's1', readings: [] }] })
    expect(await createVitalsRepository({ request }).listForPatient('c1', 'biz')).toEqual([{ id: 's1', readings: [] }])
    expect(calls[0].path).toMatch(/^pharmacy_vital_sessions\?client_id=eq\.c1&business_id=eq\.biz&order=measured_at\.desc,id\.desc&select=\*,readings:pharmacy_vital_readings\(\*\)&limit=1000&offset=0$/)
  })

  it('reads the latest visits of the business with the patient', async () => {
    const { calls, request } = recording()
    await createVitalsRepository({ request }).recent('biz', 5)
    expect(calls[0].path).toContain('pharmacy_vital_sessions?business_id=eq.biz&order=created_at.desc,id.desc&limit=5')
    expect(calls[0].path).toContain('client:clients(id,full_name,phone,gender,date_of_birth,profile:pharmacy_patient_profiles(patient_no))')
  })

  it('writes only through the database functions, with the ids chosen by the form', async () => {
    const { calls, request } = recording()
    const repo = createVitalsRepository({ request })
    const readings = [{ measure: 'pulse', value: '72' }]
    await repo.record({ sessionId: 's1', clientId: 'c1', measuredAt: '2026-12-12T09:00:00.000Z', readings })
    await repo.voidReading('r1', 'Wrong patient')
    expect(calls).toEqual([
      { path: 'rpc/record_vital_signs', method: 'POST', body: { p_session_id: 's1', p_client_id: 'c1', p_measured_at: '2026-12-12T09:00:00.000Z', p_readings: readings, p_notes: '' } },
      { path: 'rpc/void_vital_reading', method: 'POST', body: { p_reading_id: 'r1', p_reason: 'Wrong patient' } },
    ])
  })
})

describe('followUpRepository', () => {
  it('lists every open follow-up and those closed since the date given', async () => {
    const { calls, request } = recording({
      pharmacy_follow_ups: (path) => (path.includes('status=eq.scheduled') ? [{ id: 'open' }] : [{ id: 'closed' }]),
    })
    expect(await createFollowUpRepository({ request }).listForBusiness('biz', { closedSince: '2026-09-12' })).toEqual([{ id: 'open' }, { id: 'closed' }])
    expect(calls.map((c) => c.path.split('&select=')[0])).toEqual([
      'pharmacy_follow_ups?business_id=eq.biz&status=eq.scheduled&order=due_date.asc,id.asc',
      'pharmacy_follow_ups?business_id=eq.biz&status=neq.scheduled&due_date=gte.2026-09-12&order=due_date.desc,id.asc',
    ])
    expect(calls[0].path).toContain('consultation:consultation_forms(id,consultation_date)')
  })

  it('lists a patient’s follow-ups within the business', async () => {
    const { calls, request } = recording()
    await createFollowUpRepository({ request }).listForPatient('c1', 'biz')
    expect(calls[0].path).toContain('pharmacy_follow_ups?client_id=eq.c1&business_id=eq.biz&order=due_date.desc,id.asc')
  })

  it('writes only through the database functions', async () => {
    const { calls, request } = recording()
    const repo = createFollowUpRepository({ request })
    await repo.schedule('f1', 'c1', { due_date: '2026-12-19', reason: 'Recheck BP' })
    await repo.reschedule('f1', '2026-12-20')
    await repo.cancel('f1', 'Moved away')
    expect(calls).toEqual([
      { path: 'rpc/schedule_pharmacy_follow_up', method: 'POST', body: { p_id: 'f1', p_client_id: 'c1', p_details: { due_date: '2026-12-19', reason: 'Recheck BP' } } },
      { path: 'rpc/reschedule_pharmacy_follow_up', method: 'POST', body: { p_id: 'f1', p_due_date: '2026-12-20', p_due_time: '' } },
      { path: 'rpc/cancel_pharmacy_follow_up', method: 'POST', body: { p_id: 'f1', p_reason: 'Moved away' } },
    ])
  })

  it('records an outcome with its readings and next follow-up in one call, sending no session for no readings', async () => {
    const { calls, request } = recording()
    const repo = createFollowUpRepository({ request })
    const next = { id: 'f2', due_date: '2027-03-12', reason: 'Review' }
    await repo.recordOutcome('f1', 'attended', { findings: 'BP 128/84' }, { sessionId: 's1', readings: [{ measure: 'pulse', value: '70' }], next })
    await repo.recordOutcome('f1', 'missed', null, { sessionId: 's2', readings: [] })
    expect(calls.map((c) => c.body)).toEqual([
      { p_id: 'f1', p_outcome: 'attended', p_details: { findings: 'BP 128/84' }, p_session_id: 's1', p_readings: [{ measure: 'pulse', value: '70' }], p_next: next },
      { p_id: 'f1', p_outcome: 'missed', p_details: {}, p_session_id: null, p_readings: null, p_next: null },
    ])
  })
})

describe('treatmentRepository', () => {
  it('reads programmes with their sessions, changes and notes, bounded for closed ones, in pages', async () => {
    const { createTreatmentRepository } = await import('../repositories/index.js')
    const { calls, request } = recording()
    const repo = createTreatmentRepository({ request })
    await repo.listForBusiness('biz', { closedSince: '2026-06-13' })
    await repo.listForPatient('c1', 'biz')
    await repo.listStaff('biz')
    expect(calls[0].path).toMatch(/^pharmacy_treatment_programmes\?business_id=eq\.biz&status=eq\.active&order=start_date\.desc,id\.asc&select=\*,client:clients/)
    expect(calls[0].path).toContain('sessions:pharmacy_treatment_sessions(*),changes:pharmacy_treatment_programme_changes(*),notes:pharmacy_treatment_session_notes(*)')
    expect(calls[1].path).toContain('status=neq.active&closed_at=gte.2026-06-13&order=closed_at.desc')
    expect(calls[2].path).toMatch(/^pharmacy_treatment_programmes\?client_id=eq\.c1&business_id=eq\.biz&/)
    expect(calls[3].path).toBe('staff?business_id=eq.biz&status=eq.active&order=full_name.asc&select=id,full_name,role,status')
  })

  it('writes only through the database functions, with the ids chosen by the form', async () => {
    const { createTreatmentRepository } = await import('../repositories/index.js')
    const { calls, request } = recording()
    const repo = createTreatmentRepository({ request })
    await repo.create('p1', 'c1', { title: 'x' })
    await repo.recordSession('s1', 'missed', { reason: 'Away' })
    await repo.scheduleSession('s2', 'p1', '2026-12-20')
    await repo.change('p1', 3, 'discontinue', null, 'Reaction')
    await repo.addNote('n1', 's1', 'addendum', 'Called patient')
    expect(calls).toEqual([
      { path: 'rpc/create_treatment_programme', method: 'POST', body: { p_id: 'p1', p_client_id: 'c1', p_details: { title: 'x' } } },
      { path: 'rpc/record_treatment_session', method: 'POST', body: { p_session_id: 's1', p_status: 'missed', p_details: { reason: 'Away' } } },
      { path: 'rpc/schedule_treatment_session', method: 'POST', body: { p_id: 's2', p_programme_id: 'p1', p_date: '2026-12-20', p_time: '' } },
      { path: 'rpc/change_treatment_programme', method: 'POST', body: { p_programme_id: 'p1', p_revision: 3, p_action: 'discontinue', p_details: {}, p_reason: 'Reaction' } },
      { path: 'rpc/add_treatment_session_note', method: 'POST', body: { p_id: 'n1', p_session_id: 's1', p_kind: 'addendum', p_text: 'Called patient', p_reason: '' } },
    ])
  })
})
