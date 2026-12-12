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
