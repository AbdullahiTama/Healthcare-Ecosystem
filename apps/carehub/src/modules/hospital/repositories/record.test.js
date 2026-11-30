// Patient and encounter foundation (carehub_20270212): the repository's requests.
import { describe, it, expect } from 'vitest'
import { createHospitalRepository } from './index.js'

function recording(response = []) {
  const calls = []
  const request = async (path, options = {}) => {
    calls.push({ path, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : undefined })
    return response
  }
  return { calls, repo: createHospitalRepository(request) }
}

describe('hospitalRepository (patient and encounter foundation)', () => {
  it('searches patients only with two or more characters', async () => {
    const { calls, repo } = recording()
    expect(await repo.searchPatients('biz-1', ' a ')).toEqual([])
    await repo.searchPatients('biz-1', ' Ada ')
    expect(calls).toEqual([{ path: 'rpc/hospital_patient_search', method: 'POST', body: { p_business_id: 'biz-1', p_query: 'Ada', p_limit: 20 } }])
  })

  it('reads and writes the record through its functions', async () => {
    const { calls, repo } = recording({})
    await repo.possibleDuplicates({ businessId: 'b', fullName: 'Ada Obi', dateOfBirth: '', phone: '0801', excludeClientId: 'c1' })
    await repo.resolveDuplicate({ businessId: 'b', keepClientId: 'c1', otherClientId: 'c2', decision: 'distinct', reason: 'r' })
    await repo.patientEncounters('c1')
    await repo.patientTimeline('c1')
    await repo.patientDocuments('c1')
    await repo.patientAllergies('c1')
    await repo.saveDocument({ patientId: 'e1', noteType: 'progress_note', title: 't', body: 'b', sign: true })
    await repo.amendDocument({ documentId: 'd1', kind: 'correction', body: 'b', reason: 'r' })
    await repo.recordAllergy({ patientId: 'e1', substance: 'Penicillin' })
    await repo.setAllergyStatus({ allergyId: 'a1', status: 'inactive', reason: 'r' })
    await repo.routeEncounter({ patientId: 'e1', unitId: 'u1', reason: 'r' })
    expect(calls.map((c) => [c.path, c.body])).toEqual([
      ['rpc/hospital_find_possible_duplicates', { p_business_id: 'b', p_full_name: 'Ada Obi', p_date_of_birth: null, p_phone: '0801', p_exclude_client_id: 'c1' }],
      ['rpc/hospital_resolve_duplicate', { p_business_id: 'b', p_keep_client_id: 'c1', p_other_client_id: 'c2', p_decision: 'distinct', p_reason: 'r' }],
      ['rpc/hospital_patient_encounters', { p_client_id: 'c1' }],
      ['rpc/hospital_patient_timeline', { p_client_id: 'c1' }],
      ['rpc/hospital_patient_documents', { p_client_id: 'c1' }],
      ['patient_allergies?client_id=eq.c1&order=recorded_at.desc&select=*', undefined],
      ['rpc/save_clinical_document', { p_patient_id: 'e1', p_document_id: null, p_note_type: 'progress_note', p_title: 't', p_body: 'b', p_sign: true }],
      ['rpc/amend_clinical_document', { p_document_id: 'd1', p_kind: 'correction', p_body: 'b', p_reason: 'r' }],
      ['rpc/record_patient_allergy', { p_patient_id: 'e1', p_substance: 'Penicillin', p_reaction: null, p_severity: null, p_criticality: null }],
      ['rpc/set_patient_allergy_status', { p_allergy_id: 'a1', p_status: 'inactive', p_reason: 'r' }],
      ['rpc/route_hospital_encounter', { p_patient_id: 'e1', p_unit_id: 'u1', p_attending_staff_id: null, p_reason: 'r' }],
    ])
  })
})
