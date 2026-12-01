// Extended hospital services (carehub_20270220): the repository's database calls and their parameters.
import { describe, it, expect } from 'vitest'
import { createHospitalRepository } from './index.js'
import { createHospitalSetupRepository } from './setup.js'

const recorder = () => {
  const calls = []
  const request = async (path, o = {}) => { calls.push([path, o.body ? JSON.parse(o.body) : undefined]); return {} }
  return { calls, request }
}

describe('hospitalRepository (extended services)', () => {
  it('admission, beds, transfer, chart and discharge', async () => {
    const { calls, request } = recorder()
    const r = createHospitalRepository(request)
    await r.inpatients({ businessId: 'b' })
    await r.requestAdmission({ patientId: 'e', details: { reason: 'x' } })
    await r.decideAdmission({ admissionId: 'a', decision: 'approve', details: { ward_unit_id: 'w' } })
    await r.allocateBed({ admissionId: 'a', bedId: 'bed' })
    await r.transferPatient({ admissionId: 'a', details: { to_ward_unit_id: 'w2' } })
    await r.setBedState({ bedId: 'bed', state: 'cleaning' })
    await r.recordAdministration({ itemId: 'i', details: { outcome: 'given' } })
    await r.voidAdministration({ administrationId: 'm', reason: 'wrong' })
    await r.saveDischargeSummary({ summaryId: 's', payload: { instructions: 'Rest' } })
    await r.signDischargeSummary('s')
    await r.dischargePatient({ admissionId: 'a', details: { destination: 'home' } })
    expect(calls).toEqual([
      ['rpc/hospital_inpatients', { p_business_id: 'b', p_ward_unit_id: null }],
      ['rpc/hospital_request_admission', { p_encounter_id: 'e', p_details: { reason: 'x' } }],
      ['rpc/hospital_decide_admission', { p_admission_id: 'a', p_decision: 'approve', p_details: { ward_unit_id: 'w' } }],
      ['rpc/hospital_allocate_bed', { p_admission_id: 'a', p_bed_unit_id: 'bed' }],
      ['rpc/hospital_transfer_patient', { p_admission_id: 'a', p_details: { to_ward_unit_id: 'w2' } }],
      ['rpc/hospital_set_bed_state', { p_bed_unit_id: 'bed', p_state: 'cleaning', p_note: null }],
      ['rpc/hospital_record_administration', { p_item_id: 'i', p_details: { outcome: 'given' } }],
      ['rpc/hospital_void_administration', { p_administration_id: 'm', p_reason: 'wrong' }],
      ['rpc/hospital_save_discharge_summary', { p_summary_id: 's', p_payload: { instructions: 'Rest' } }],
      ['rpc/hospital_sign_discharge_summary', { p_summary_id: 's' }],
      ['rpc/hospital_discharge_patient', { p_admission_id: 'a', p_details: { destination: 'home' } }],
    ])
  })

  it('procedures, referrals, registers and recalls', async () => {
    const { calls, request } = recorder()
    const r = createHospitalRepository(request)
    await r.procedures({ businessId: 'b', filter: { status: 'open' } })
    await r.startProcedure({ procedureId: 'p' })
    await r.startProcedure({ procedureId: 'p', consentExceptionReason: 'Unconscious' })
    await r.referralAction({ referralId: 'r', action: 'decline', note: 'No space' })
    await r.recordRegisterEntry({ enrolmentId: 'en', details: { kind: 'measure' } })
    await r.createRecalls({ businessId: 'b' })
    await r.recallAction({ recallId: 'rc', action: 'cancel', details: { note: 'Moved' } })
    expect(calls).toEqual([
      ['rpc/hospital_procedures_list', { p_business_id: 'b', p_filter: { status: 'open' } }],
      ['rpc/hospital_start_procedure', { p_procedure_id: 'p', p_details: {} }],
      ['rpc/hospital_start_procedure', { p_procedure_id: 'p', p_details: { consent_exception_reason: 'Unconscious' } }],
      ['rpc/hospital_referral_action', { p_referral_id: 'r', p_action: 'decline', p_note: 'No space' }],
      ['rpc/hospital_register_record', { p_enrolment_id: 'en', p_details: { kind: 'measure' } }],
      ['rpc/hospital_create_recalls', { p_business_id: 'b', p_register_key: null }],
      ['rpc/hospital_recall_action', { p_recall_id: 'rc', p_action: 'cancel', p_details: { note: 'Moved' } }],
    ])
  })

  it('setup: switches a service through the database function and reads only its own configuration', async () => {
    const { calls, request } = recorder()
    const s = createHospitalSetupRepository(request)
    await s.setExtendedService('b', 'inpatient', 1)
    await s.extendedConfigVersions('b')
    expect(calls[0]).toEqual(['rpc/hospital_set_extended_service', { p_business_id: 'b', p_service: 'inpatient', p_enabled: true }])
    expect(calls[1][0]).toMatch(/config_key\.eq\.procedure_checklist/)
    expect(calls[1][0]).toMatch(/config_key\.like\.register\.\*/)
  })
})
