// Nursing and consultation workflows (carehub_20270213): the repository's requests.
import { describe, it, expect } from 'vitest'
import { createHospitalRepository } from './index.js'
import { createHospitalSetupRepository } from './setup.js'

function recording(factory) {
  const calls = []
  const request = async (path, options = {}) => {
    calls.push([path, options.body ? JSON.parse(options.body) : undefined])
    return {}
  }
  return { calls, repo: factory(request) }
}

describe('hospitalRepository (nursing and consultation)', () => {
  it('calls the database functions with their parameters', async () => {
    const { calls, repo } = recording(createHospitalRepository)
    await repo.clinicalForms('b')
    await repo.nursingQueue('b')
    await repo.doctorQueue('b')
    await repo.nurses('b')
    await repo.assignNurse({ patientId: 'p' })
    await repo.recordAssessment({ patientId: 'p', assessment: { priority_code: 'red' } })
    await repo.amendAssessment({ triageId: 't', kind: 'addendum', body: 'x' })
    await repo.raiseEscalation({ patientId: 'p', urgency: 'urgent', reason: 'r' })
    await repo.respondEscalation({ escalationId: 'e', action: 'resolve', resolution: 'done' })
    await repo.carePlan('p')
    await repo.addCarePlanItem({ patientId: 'p', item: { need: 'n' } })
    await repo.recordCarePlanEvent({ itemId: 'i', kind: 'done' })
    expect(calls).toEqual([
      ['rpc/hospital_clinical_forms', { p_business_id: 'b' }],
      ['rpc/hospital_nursing_queue', { p_business_id: 'b' }],
      ['rpc/hospital_doctor_queue', { p_business_id: 'b' }],
      ['rpc/hospital_nurses', { p_business_id: 'b' }],
      ['rpc/assign_triage_nurse', { p_patient_id: 'p', p_staff_id: null }],
      ['rpc/record_triage_assessment', { p_patient_id: 'p', p_assessment: { priority_code: 'red' } }],
      ['rpc/amend_triage_assessment', { p_triage_id: 't', p_kind: 'addendum', p_body: 'x', p_reason: null }],
      ['rpc/raise_clinical_escalation', { p_patient_id: 'p', p_urgency: 'urgent', p_reason: 'r' }],
      ['rpc/respond_clinical_escalation', { p_escalation_id: 'e', p_action: 'resolve', p_resolution: 'done' }],
      ['rpc/hospital_care_plan', { p_patient_id: 'p' }],
      ['rpc/add_care_plan_item', { p_patient_id: 'p', p_item: { need: 'n' } }],
      ['rpc/record_care_plan_event', { p_item_id: 'i', p_kind: 'done', p_note: null, p_reason: null }],
    ])
  })

  it('setup: configuration versions through the Phase 1 functions', async () => {
    const { calls, repo } = recording(createHospitalSetupRepository)
    await repo.configVersions('b')
    await repo.createConfigDraft('b', { type: 'form', key: 'triage_scale', definition: { levels: [] } })
    await repo.updateConfigDraft('v', { definition: { levels: [] } })
    await repo.transitionConfig('v', 'approve')
    expect(calls[0][0]).toMatch(/^hospital_config_versions\?business_id=eq\.b&or=/)
    expect(calls.slice(1)).toEqual([
      ['rpc/hospital_config_create_draft', { p_business_id: 'b', p_config_type: 'form', p_config_key: 'triage_scale', p_definition: { levels: [] }, p_change_note: '' }],
      ['rpc/hospital_config_update_draft', { p_version_id: 'v', p_definition: { levels: [] }, p_change_note: null }],
      ['rpc/hospital_config_transition', { p_version_id: 'v', p_action: 'approve' }],
    ])
  })
})
