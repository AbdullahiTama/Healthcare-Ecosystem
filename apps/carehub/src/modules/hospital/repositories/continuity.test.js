// Continuity of care and communication (carehub_20270219): the repository's database calls and their parameters.
import { describe, it, expect } from 'vitest'
import { createHospitalRepository } from './index.js'

const recorder = () => {
  const calls = []
  const request = async (path, o = {}) => { calls.push([path, o.body ? JSON.parse(o.body) : undefined]); return {} }
  return { calls, request }
}

describe('hospitalRepository (continuity)', () => {
  it('appointments, contact and messages', async () => {
    const { calls, request } = recorder()
    const r = createHospitalRepository(request)
    await r.appointments({ businessId: 'b', from: '2026-12-01' })
    await r.bookAppointment({ businessId: 'b', clientId: 'c', details: { starts_at: 'T' } })
    await r.confirmAppointment({ appointmentId: 'a', clientId: 'c', details: { starts_at: 'T' } })
    await r.rescheduleAppointment({ appointmentId: 'a', details: { starts_at: 'T2' }, reason: 'Asked' })
    await r.cancelAppointment({ appointmentId: 'a', reason: 'Ill' })
    await r.markArrived('a')
    await r.checkInAppointment({ appointmentId: 'a' })
    await r.markMissed('a')
    await r.recordConsent({ clientId: 'c', channel: 'email', granted: true, source: 'in_person' })
    await r.setContactPreferences({ clientId: 'c', channels: ['email'] })
    await r.retryCommunication('m')
    await r.stopCommunication({ communicationId: 'm', reason: 'Spoke' })
    await r.sendCareMessage({ businessId: 'b', recipients: ['u'], body: 'Hi', patientId: 'p' })
    await r.sendCareMessage({ businessId: 'b', body: 'Ok', replyTo: 'x' })
    expect(calls).toEqual([
      ['rpc/hospital_appointments', { p_business_id: 'b', p_from: '2026-12-01', p_to: null, p_unit_id: null, p_clinician_staff_id: null }],
      ['rpc/hospital_book_appointment', { p_business_id: 'b', p_client_id: 'c', p_details: { starts_at: 'T' } }],
      ['rpc/hospital_confirm_appointment', { p_id: 'a', p_client_id: 'c', p_details: { starts_at: 'T' } }],
      ['rpc/hospital_reschedule_appointment', { p_id: 'a', p_details: { starts_at: 'T2' }, p_reason: 'Asked' }],
      ['rpc/hospital_cancel_appointment', { p_id: 'a', p_reason: 'Ill' }],
      ['rpc/hospital_mark_arrived', { p_id: 'a' }],
      ['rpc/hospital_check_in_appointment', { p_id: 'a', p_visit: {} }],
      ['rpc/hospital_mark_missed', { p_id: 'a' }],
      ['rpc/record_contact_consent', { p_client_id: 'c', p_channel: 'email', p_granted: true, p_source: 'in_person', p_note: null }],
      ['rpc/set_contact_preferences', { p_client_id: 'c', p_channels: ['email'], p_do_not_contact: false }],
      ['rpc/retry_hospital_communication', { p_id: 'm' }],
      ['rpc/cancel_hospital_communication', { p_id: 'm', p_reason: 'Spoke' }],
      ['rpc/send_care_message', { p_business_id: 'b', p_recipient_user_ids: ['u'], p_body: 'Hi', p_patient_id: 'p', p_reply_to: null }],
      ['rpc/send_care_message', { p_business_id: 'b', p_recipient_user_ids: null, p_body: 'Ok', p_patient_id: null, p_reply_to: 'x' }],
    ])
  })

  it('tasks, queues, handover and the job', async () => {
    const { calls, request } = recorder()
    const r = createHospitalRepository(request)
    await r.taskList({ businessId: 'b' })
    await r.createTask({ businessId: 'b', details: { title: 'T' } })
    await r.updateTask({ taskId: 't', action: 'reassign', note: 'n', ownerUserId: 'u' })
    await r.workQueues('b')
    await r.createHandover({ businessId: 'b', details: { shift: 'night' } })
    await r.saveHandoverItem({ handoverId: 'h', item: { patient_id: 'p' } })
    await r.giveHandover('h')
    await r.acknowledgeHandover({ handoverId: 'h' })
    await r.continuityHealth('b')
    await r.runContinuity('b')
    expect(calls).toEqual([
      ['rpc/hospital_task_list', { p_business_id: 'b', p_scope: 'mine', p_patient_id: null, p_include_closed: false }],
      ['rpc/create_hospital_task', { p_business_id: 'b', p_details: { title: 'T' } }],
      ['rpc/update_hospital_task', { p_task_id: 't', p_action: 'reassign', p_note: 'n', p_owner_user_id: 'u' }],
      ['rpc/hospital_work_queues', { p_business_id: 'b' }],
      ['rpc/create_handover', { p_business_id: 'b', p_details: { shift: 'night' } }],
      ['rpc/save_handover_item', { p_handover_id: 'h', p_item: { patient_id: 'p' } }],
      ['rpc/give_handover', { p_id: 'h' }],
      ['rpc/acknowledge_handover', { p_id: 'h', p_note: null }],
      ['rpc/hospital_continuity_health', { p_business_id: 'b' }],
      ['rpc/run_hospital_continuity', { p_business_id: 'b' }],
    ])
  })
})
