// Continuity services (carehub_20270219): the actions each role is offered, form checks, consent and reachability,
// queues, the job's health line and the tabs. docs/architecture/Hospital-Continuity-and-Communication.md
import { describe, it, expect } from 'vitest'
import { appointmentActions, bookingProblem, appointmentBook, consentRows, reachability, moveChannel, attemptSummary, commActions, jobHealth, taskActions,
  taskProblem, queueSections, handoverItemProblem, messageProblem, messageRecipients, careTabs, dayOf, addDays } from './continuity'

const NOW = new Date('2026-12-01T10:00:00')
const at = (h) => new Date(NOW.getTime() + h * 3600000).toISOString()

describe('appointments', () => {
  it('offers reception the front desk and a doctor only moving, cancelling and booking again', () => {
    const today = { status: 'confirmed', starts_at: at(1) }
    expect(appointmentActions(today, { modules: ['reception'], now: NOW })).toEqual(['arrive', 'check_in', 'move', 'cancel'])
    expect(appointmentActions(today, { modules: ['doctor'], now: NOW })).toEqual(['move', 'cancel'])
    expect(appointmentActions(today, { modules: ['triage'], now: NOW })).toEqual([])
    expect(appointmentActions({ status: 'confirmed', starts_at: at(48) }, { modules: ['reception'], now: NOW })).toEqual(['move', 'cancel'])
    expect(appointmentActions({ status: 'confirmed', starts_at: at(-2) }, { modules: ['reception'], now: NOW })).toEqual(['arrive', 'check_in', 'move', 'cancel', 'missed'])
    expect(appointmentActions({ status: 'pending' }, { modules: ['reception'], now: NOW })).toEqual(['confirm', 'cancel'])
    expect(appointmentActions({ status: 'arrived', starts_at: at(0) }, { modules: ['reception'], now: NOW })).toEqual(['check_in', 'cancel'])
    expect(appointmentActions({ status: 'missed', starts_at: at(-3) }, { modules: ['doctor'], now: NOW })).toEqual(['rebook'])
    expect(appointmentActions({ status: 'missed', rebooked: true }, { modules: ['reception'], now: NOW })).toEqual([])
    for (const s of ['checked_in', 'completed', 'cancelled']) expect(appointmentActions({ status: s, starts_at: at(0) }, { modules: ['reception'], now: NOW })).toEqual([])
  })

  it('checks a booking before sending it', () => {
    const ok = { clientId: 'c', startsAt: '2026-12-02T09:00', clinicianStaffId: 's', durationMinutes: '15' }
    expect(bookingProblem(ok, NOW)).toBe('')
    expect(bookingProblem({ ...ok, clientId: '' }, NOW)).toMatch(/patient/)
    expect(bookingProblem({ ...ok, startsAt: '' }, NOW)).toMatch(/date and time/)
    expect(bookingProblem({ ...ok, startsAt: '2026-11-30T09:00' }, NOW)).toMatch(/past/)
    expect(bookingProblem({ ...ok, clinicianStaffId: '' }, NOW)).toMatch(/department or the clinician/)
    expect(bookingProblem({ ...ok, durationMinutes: '600' }, NOW)).toMatch(/5 to 480/)
  })

  it('groups the book and steps through days', () => {
    const g = appointmentBook({ appointments: [{ status: 'confirmed' }, { status: 'checked_in' }, { status: 'missed' }, { status: 'arrived' }], requests: [{ status: 'pending' }] })
    expect([g.requests.length, g.upcoming.length, g.inClinic.length, g.done.length]).toEqual([1, 2, 1, 1])
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(dayOf('nonsense')).toBe('')
  })
})

describe('patient contact', () => {
  const profile = {
    consent: { sms: true, email: true, in_app: false }, do_not_contact: false, preferred_channels: ['sms', 'email', 'in_app'],
    current: [{ channel: 'email', granted: true, recorded_by_name: 'Rita', recorded_at: '2026-12-01T09:00:00Z', source: 'in_person' }],
    channels: { sms: { usable: false, reason: 'SMS is not configured' }, email: { usable: true, contact: 'c•••@x.com' }, in_app: { usable: false, reason: 'No CareFind account' } },
  }
  it('lists every channel with consent and whether it can be used', () => {
    const rows = consentRows(profile)
    expect(rows.map((r) => [r.channel, r.granted, r.usable])).toEqual([['in_app', false, false], ['email', true, true], ['sms', true, false]])
    expect(rows[1]).toMatchObject({ recordedBy: 'Rita', source: 'in_person', contact: 'c•••@x.com' })
  })
  it('says whether a message can reach the patient', () => {
    expect(reachability(profile)).toEqual({ ok: true, text: 'Messages go by Email.' })
    expect(reachability({ ...profile, do_not_contact: true }).text).toMatch(/not to be contacted/)
    expect(reachability({ ...profile, consent: {} }).text).toMatch(/No consent recorded/)
    expect(reachability({ ...profile, consent: { sms: true } }).text).toMatch(/cannot be used now/)
  })
  it('reorders channels and explains attempts', () => {
    expect(moveChannel(['sms', 'email', 'in_app'], 'email', -1)).toEqual(['email', 'sms', 'in_app'])
    expect(moveChannel(['sms', 'email'], 'sms', -1)).toEqual(['sms', 'email'])
    expect(attemptSummary({ tries: [{ channel: 'sms', outcome: 'skipped', code: 'sms_not_configured' }, { channel: 'email', outcome: 'sent' }] }))
      .toBe('SMS: SMS is not set up → Email sent')
  })
  it('lets reception retry what failed and stop what is waiting', () => {
    expect(commActions({ status: 'failed' }, ['reception'])).toEqual(['retry'])
    expect(commActions({ status: 'retry_wait' }, ['reception'])).toEqual(['stop'])
    expect(commActions({ status: 'delivered' }, ['reception'])).toEqual([])
    expect(commActions({ status: 'failed' }, ['doctor'])).toEqual([])
  })
  it('describes the job', () => {
    expect(jobHealth({ scheduled: false }).text).toMatch(/Not scheduled/)
    expect(jobHealth({ last_run: { status: 'ok' }, stale: true }).tone).toBe('red')
    expect(jobHealth({ last_run: { status: 'partial' }, stale: false, failed_runs_24h: 2 }).tone).toBe('amber')
    expect(jobHealth({ last_run: { status: 'ok' }, stale: false, failed_runs_24h: 0 })).toEqual({ tone: 'green', text: 'Running normally.' })
  })
})

describe('tasks, queues, handover, messages, tabs', () => {
  it('offers the owner start and complete, the creator cancel, any of them pass on', () => {
    expect(taskActions({ status: 'open', mine: true })).toEqual(['start', 'complete', 'reassign'])
    expect(taskActions({ status: 'in_progress', mine: true })).toEqual(['complete', 'reassign'])
    expect(taskActions({ status: 'open', created_by_me: true })).toEqual(['reassign', 'cancel'])
    expect(taskActions({ status: 'open' }, { canConfigure: true })).toEqual(['reassign', 'cancel'])
    expect(taskActions({ status: 'open' })).toEqual([])
    expect(taskActions({ status: 'completed', mine: true })).toEqual([])
  })
  it('checks a task form', () => {
    expect(taskProblem({ title: 'x', dueAt: '2026-12-01T12:00' }, NOW)).toBe('')
    expect(taskProblem({ title: '', dueAt: '2026-12-01T12:00' }, NOW)).toMatch(/title/)
    expect(taskProblem({ title: 'x', dueAt: '2026-11-30T12:00' }, NOW)).toMatch(/past/)
  })
  it('keeps the queues the database returned, in order', () => {
    const s = queueSections({ follow_up_actions: { count: 2, items: [{}], by_kind: { missed_appointment: 2 } }, pending_consultations: { count: 0, items: [] }, my_tasks: {} })
    expect(s.map((x) => [x.key, x.count])).toEqual([['pending_consultations', 0], ['follow_up_actions', 2]])
  })
  it('checks a handover entry and a message', () => {
    expect(handoverItemProblem({ patientId: 'p', situation: 's', recommendation: 'r' })).toBe('')
    expect(handoverItemProblem({ patientId: 'p', situation: 's' })).toMatch(/receiver should do/)
    expect(handoverItemProblem({ patientId: 'p', situation: 's', recommendation: 'r', taskTitle: 'x' })).toMatch(/title and a due time/)
    expect(messageProblem({ recipients: [], body: 'x' })).toMatch(/who the message is for/)
    expect(messageProblem({ recipients: ['a'], body: ' ' })).toMatch(/Write/)
    expect(messageRecipients([{ user_id: 'a', me: true }, { user_id: 'b' }])).toEqual([{ user_id: 'b' }])
  })
  it('shows each role its tabs', () => {
    expect(careTabs(['reception']).map((t) => t.key)).toEqual(['today', 'appointments', 'tasks', 'messages', 'contact'])
    expect(careTabs(['triage']).map((t) => t.key)).toEqual(['today', 'appointments', 'tasks', 'handover', 'messages', 'contact'])
    expect(careTabs(['lab']).map((t) => t.key)).toEqual(['today', 'tasks', 'messages'])
    expect(careTabs([], true)).toEqual([])
  })
})
