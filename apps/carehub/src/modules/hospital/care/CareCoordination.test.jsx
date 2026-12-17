// Care Coordination (carehub_20270219): tabs by role; work queues with loading, error and empty states and the job's
// health; appointment booking and front-desk actions; tasks with the completion note; staff messages with the
// "not the record" notice; patient contact (consent with how it was given, retry); handover given and acknowledged.
// The repository is injected. docs/architecture/Hospital-Continuity-and-Communication.md
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn() }))
import CareCoordination from './CareCoordination.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const button = (text) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text))
const tab = (name) => [...host.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim().startsWith(name))
const byId = (id) => document.getElementById(id)
async function type(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
const click = async (el) => { await act(async () => { el.click() }); await settle() }
const submit = async (form) => { await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) }); await settle() }
async function mount(repo, modules = ['reception'], canConfigure = false) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<CareCoordination businessId='b1' modules={modules} canConfigure={canConfigure} repository={repo} />) })
  await settle()
}
// A fixed midday (11:00 UTC, 12:00 in Lagos): the appointment an hour later is the same day in any time zone the suite
// runs in. With the real clock it was the next day during the last hour of the day, so Arrived was rightly not
// offered. Only Date is faked; real timers keep rendering and settling as before.
const NOON = new Date('2026-12-16T11:00:00Z')
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOON) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

const soon = new Date(NOON.getTime() + 3600000).toISOString()
const MEMBERS = [{ user_id: 'u-me', name: 'Nkem Nurse', role: 'Nurse', modules: ['triage'], me: true }, { user_id: 'u-doc', name: 'Dr Dayo', role: 'Doctor', modules: ['doctor'] }]
const APPT = { id: 'a1', client_id: 'c1', patient_name: 'Chi Eze', status: 'confirmed', starts_at: soon, time: '10:00', clinician_name: 'Dr Dayo', duration_minutes: 15, visit_type: 'outpatient' }
const repoWith = (over = {}) => ({
  workQueues: vi.fn(async () => ({ pending_consultations: { count: 0, items: [] }, follow_up_actions: { count: 1, by_kind: { missed_appointment: 1 },
    items: [{ kind: 'missed_appointment', id: 'x', name: 'Bayo Ade', due: soon }] }, my_tasks: { open: 2, overdue: 1 }, modules: ['reception'] })),
  continuityHealth: vi.fn(async () => ({ scheduled: true, last_run: { status: 'ok', started_at: soon }, stale: false, failed_runs_24h: 0, messages_7d: { sent: 3 },
    overdue_tasks: 0, last_errors: [], sms_configured: false })),
  runContinuity: vi.fn(async () => ({ status: 'ok' })),
  appointments: vi.fn(async () => ({ appointments: [APPT], requests: [] })),
  appointmentDetail: vi.fn(async () => ({ ...APPT, events: [{ event: 'booked', at: soon, by_name: 'Rita' }], messages: [] })),
  visitUnits: vi.fn(async () => [{ id: 'unit1', name: 'Medicine' }]),
  clinicians: vi.fn(async () => [{ staff_id: 's-doc', full_name: 'Dr Dayo' }]),
  searchPatients: vi.fn(async () => [{ client_id: 'c1', full_name: 'Chi Eze', phone: '0805', last_reg_no: 'REG-9' }]),
  patientEncounters: vi.fn(async () => [{ id: 'e1', reg_no: 'REG-9', created_at: soon }]),
  bookAppointment: vi.fn(async () => ({ ...APPT, date: '2026-12-02' })),
  markArrived: vi.fn(async () => ({})),
  checkInAppointment: vi.fn(async () => ({})),
  cancelAppointment: vi.fn(async () => ({})),
  careMembers: vi.fn(async () => MEMBERS),
  taskList: vi.fn(async () => [{ id: 't1', title: 'Repeat BP', owner_name: 'Nkem Nurse', owner_user_id: 'u-me', mine: true, status: 'open', priority: 'high', due_at: soon,
    created_by_name: 'Dr Dayo', overdue: false }]),
  createTask: vi.fn(async () => ({})),
  updateTask: vi.fn(async () => ({})),
  careInbox: vi.fn(async () => []),
  careThread: vi.fn(async () => [{ id: 'm1', sender_name: 'Dr Dayo', recipient_names: ['Nkem Nurse'], body: 'Recheck at 4', patient_name: 'Ada Obi', created_at: soon }]),
  sendCareMessage: vi.fn(async () => ({ id: 'm2', thread_id: 'th1' })),
  contactProfile: vi.fn(async () => ({ consent: { sms: false, email: false, in_app: false }, current: [], preferred_channels: ['in_app', 'email', 'sms'], do_not_contact: false,
    channels: { sms: { usable: false, reason: 'SMS is not configured for this hospital yet' }, email: { usable: true, contact: 'c•••@x.com' }, in_app: { usable: false } } })),
  patientCommunications: vi.fn(async () => [{ id: 'k1', purpose: 'appointment_reminder', status: 'failed', body: 'Lifecare: a reminder.', attempts: 3, max_attempts: 3,
    scheduled_for: soon, tries: [{ channel: 'email', outcome: 'failed', code: 'email_dead' }] }]),
  communicationIssues: vi.fn(async () => ({ counts: {}, items: [] })),
  recordConsent: vi.fn(async () => ({})),
  setContactPreferences: vi.fn(async () => ({})),
  retryCommunication: vi.fn(async () => ({})),
  handoverList: vi.fn(async () => []),
  handoverDetail: vi.fn(async () => ({ id: 'h1', shift: 'night', shift_date: '2026-12-01', from_name: 'Nkem Nurse', to_name: 'Dr Dayo', status: 'draft', mine: true,
    items: [{ id: 'i1', name: 'Ada Obi', reg_no: 'REG-1', situation: 'Febrile', recommendation: 'Review at 6', risk: 'watch' }] })),
  createHandover: vi.fn(async () => ({ id: 'h1' })),
  giveHandover: vi.fn(async () => ({})),
  acknowledgeHandover: vi.fn(async () => ({})),
  ...over,
})

describe('Care Coordination', () => {
  it('shows each role its tabs, and the queues with the reminders job for reception', async () => {
    await mount(repoWith())
    expect([...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(['Today', 'Appointments', 'Tasks', 'Messages', 'Patient contact'])
    expect(host.textContent).toContain('Your tasks: 2 open')
    expect(host.textContent).toContain('1 overdue')
    expect(host.textContent).toContain('Nobody is waiting for a doctor.')
    expect(host.textContent).toContain('Missed appointment')
    expect(host.textContent).toContain('Running normally.')
    expect(host.textContent).toContain('SMS is not set up for CareHub yet')
    expect(button('Run now')).toBeUndefined()
  })

  it('shows an error with a retry when the queues cannot load', async () => {
    let fail = true
    const repo = repoWith({ workQueues: vi.fn(async () => { if (fail) throw new Error('Supabase error (500): boom'); return { my_tasks: { open: 0, overdue: 0 } } }) })
    await mount(repo, ['lab'])
    expect(host.textContent).toContain('Could not load this')
    fail = false
    await click(button('Try again') || button('Retry'))
    expect(host.textContent).toContain('No queues for your role.')
  })

  it('books an appointment: patient, time and clinician, then the database decides', async () => {
    const repo = repoWith()
    await mount(repo)
    await click(tab('Appointments'))
    expect(host.textContent).toContain('Chi Eze')
    await click(button('Book an appointment'))
    await submit(host.querySelector('form[aria-label="Book an appointment"]'))
    expect(host.textContent).toContain('Choose the patient.')
    await type(byId('book-pt-q'), 'Chi')
    await submit(byId('book-pt-q').closest('form'))
    await click(button('Chi Eze'))
    await type(byId('book-when'), '2030-01-02T09:00')
    await type(byId('book-clin'), 's-doc')
    await submit(host.querySelector('form[aria-label="Book an appointment"]'))
    expect(repo.bookAppointment).toHaveBeenCalledWith(expect.objectContaining({ businessId: 'b1', clientId: 'c1',
      details: expect.objectContaining({ clinician_staff_id: 's-doc', duration_minutes: 15, visit_type: 'outpatient' }) }))
  })

  it('opens an appointment with its trail; arrival, check-in and a cancellation that needs a reason', async () => {
    const repo = repoWith()
    await mount(repo)
    await click(tab('Appointments'))
    await click(button('Open'))
    expect(host.textContent).toContain('Booked')
    expect(button('Arrived')).toBeTruthy()
    await click(button('Arrived'))
    expect(repo.markArrived).toHaveBeenCalledWith('a1')
    await click(button('Check in'))
    expect(repo.checkInAppointment).toHaveBeenCalledWith({ appointmentId: 'a1' })
    await click(button('Cancel'))
    await type(byId('cancel-reason'), 'Patient unwell')
    await submit(host.querySelector('form[aria-label="Cancel the appointment"]'))
    expect(repo.cancelAppointment).toHaveBeenCalledWith({ appointmentId: 'a1', reason: 'Patient unwell' })
  })

  it('a doctor is not offered the front desk', async () => {
    await mount(repoWith(), ['doctor'])
    await click(tab('Appointments'))
    await click(button('Open'))
    expect(button('Arrived')).toBeUndefined()
    expect(button('Move')).toBeTruthy()
  })

  it('completes a task only with a note of what was done', async () => {
    const repo = repoWith()
    await mount(repo, ['triage'])
    await click(tab('Tasks'))
    expect(host.textContent).toContain('Repeat BP')
    await click(button('Complete'))
    await type(byId('task-t1-note'), 'BP 128/82')
    await submit(host.querySelector('form[aria-label="Complete"]'))
    expect(repo.updateTask).toHaveBeenCalledWith({ taskId: 't1', action: 'complete', note: 'BP 128/82', ownerUserId: null })
  })

  it('a message about a patient says it is not the clinical record', async () => {
    const repo = repoWith()
    await mount(repo, ['triage'])
    await click(tab('Messages'))
    expect(host.textContent).toContain('No conversations yet.')
    await click(button('New message'))
    await click(byId('to-u-doc'))
    await click(byId('about-patient'))
    expect(host.textContent).toContain('They are not part of the clinical record')
    await type(byId('msg-pt-q'), 'Ada')
    await submit(byId('msg-pt-q').closest('form'))
    await click(button('Chi Eze'))
    await type(byId('msg-body'), 'Please review')
    await submit(host.querySelector('form[aria-label="New care message"]'))
    expect(repo.sendCareMessage).toHaveBeenCalledWith({ businessId: 'b1', recipients: ['u-doc'], body: 'Please review', patientId: 'e1' })
    expect(host.textContent).toContain('Recheck at 4')
    expect(host.querySelector('[role="note"]')).toBeTruthy()
  })

  it('records consent with how it was given, and retries a failed message', async () => {
    const repo = repoWith()
    await mount(repo)
    await click(tab('Patient contact'))
    await type(byId('contact-pt-q'), 'Chi')
    await submit(byId('contact-pt-q').closest('form'))
    await click(button('Chi Eze'))
    expect(host.textContent).toContain('No consent recorded')
    expect(host.textContent).toContain('SMS is not configured for this hospital yet')
    const emailRow = [...host.querySelectorAll('tbody tr')].find((r) => r.textContent.startsWith('Email'))
    await click([...emailRow.querySelectorAll('button')].find((b) => b.textContent === 'Record consent'))
    await type(byId('consent-source'), 'in_person')
    await submit(host.querySelector('form[aria-label="Record the patient’s answer"]'))
    expect(repo.recordConsent).toHaveBeenCalledWith({ clientId: 'c1', channel: 'email', granted: true, source: 'in_person', note: '' })
    expect(host.textContent).toContain('Email failed')
    await click(button('Try again'))
    expect(repo.retryCommunication).toHaveBeenCalledWith('k1')
  })

  it('a handover is given by its author and acknowledged by its receiver', async () => {
    const repo = repoWith()
    await mount(repo, ['triage'])
    await click(tab('Handover'))
    expect(host.textContent).toContain('No handovers for you.')
    await click(button('Start a handover'))
    await type(byId('ho-shift'), 'night')
    await type(byId('ho-to'), 'u-doc')
    await submit(host.querySelector('form[aria-label="Start a handover"]'))
    expect(repo.createHandover).toHaveBeenCalledWith({ businessId: 'b1', details: expect.objectContaining({ shift: 'night', to_user_id: 'u-doc' }) })
    expect(host.textContent).toContain('Febrile')
    await click(button('Give handover'))
    expect(repo.giveHandover).toHaveBeenCalledWith('h1')
    act(() => root.unmount()); host.remove()
    const repo2 = repoWith({ handoverList: vi.fn(async () => [{ id: 'h1', shift: 'night', shift_date: '2026-12-01', from_name: 'Nkem', to_name: 'Dr Dayo', status: 'given', for_me: true, item_count: 1 }]),
      handoverDetail: vi.fn(async () => ({ id: 'h1', shift: 'night', shift_date: '2026-12-01', from_name: 'Nkem', to_name: 'Dr Dayo', status: 'given', for_me: true, items: [] })) })
    await mount(repo2, ['doctor'])
    await click(tab('Handover'))
    expect(host.textContent).toContain('To acknowledge')
    await click(button('Open'))
    await submit(host.querySelector('form[aria-label="Acknowledge the handover"]'))
    expect(repo2.acknowledgeHandover).toHaveBeenCalledWith({ handoverId: 'h1', note: null })
  })
})
