// Hospital Model Phase 1: the repository's new requests (carehub_20270208_hospital_foundation).
import { describe, it, expect } from 'vitest'
import { createHospitalRepository } from './index.js'
import { createHospitalSetupRepository } from './setup.js'

function recording(factory, response = []) {
  const calls = []
  const request = async (path, options = {}) => {
    calls.push({ path, method: options.method || 'GET', prefer: options.prefer, body: options.body ? JSON.parse(options.body) : undefined })
    return response
  }
  return { calls, repo: factory(request) }
}

describe('hospitalRepository (Phase 1)', () => {
  it('asks the database for the caller\'s hospital access', async () => {
    const { calls, repo } = recording(createHospitalRepository, { modules: ['triage'], can_configure: false })
    expect(await repo.myAccess('biz-1')).toEqual({ modules: ['triage'], can_configure: false })
    expect(calls).toEqual([{ path: 'rpc/hospital_my_access', method: 'POST', prefer: undefined, body: { p_business_id: 'biz-1' } }])
  })

  it('records triage, completes lab and imaging requests, and reads the chart through their functions', async () => {
    const { calls, repo } = recording(createHospitalRepository, {})
    await repo.recordTriage({ patientId: 'p1', vitals: { bp: '120/80' } })
    await repo.completeLabRequest({ requestId: 'l1', results: [{ test_name: 'FBC', result: '12' }], summary: 's' })
    await repo.completeImagingRequest({ requestId: 'i1', report: 'Normal', reportUrl: 'https://x/1' })
    await repo.encounterSummary('p1')
    expect(calls.map((c) => [c.path, c.body])).toEqual([
      ['rpc/record_hospital_triage', { p_patient_id: 'p1', p_vitals: { bp: '120/80' } }],
      ['rpc/complete_lab_request', { p_request_id: 'l1', p_results: [{ test_name: 'FBC', result: '12' }], p_summary: 's' }],
      ['rpc/complete_imaging_request', { p_request_id: 'i1', p_report: 'Normal', p_report_url: 'https://x/1' }],
      ['rpc/hospital_encounter_summary', { p_patient_id: 'p1' }],
    ])
  })

  it('adds an addendum and records a view through their functions (Phase 3)', async () => {
    const { calls, repo } = recording(createHospitalRepository, {})
    await repo.addAddendum({ consultationId: 'c1', note: 'Correction' })
    await repo.recordView({ patientId: 'p1', record: 'lab_request' })
    expect(calls.map((c) => [c.path, c.body])).toEqual([
      ['rpc/add_consultation_addendum', { p_consultation_id: 'c1', p_note: 'Correction' }],
      ['rpc/record_hospital_audit_event', { p_patient_id: 'p1', p_event: 'view', p_detail: { record: 'lab_request' } }],
    ])
  })

  it('reads the clinical change trail through hospital_clinical_changes (Phase 3)', async () => {
    const { calls, repo } = recording(createHospitalSetupRepository, [])
    await repo.clinicalChanges('b', 50)
    expect(calls[0]).toMatchObject({ path: 'rpc/hospital_clinical_changes', method: 'POST', body: { p_business_id: 'b', p_limit: 50 } })
  })

  it('lists the hospital\'s clinicians through hospital_clinicians (Phase 2)', async () => {
    const { calls, repo } = recording(createHospitalRepository, [])
    await repo.clinicians('biz-1')
    expect(calls).toEqual([{ path: 'rpc/hospital_clinicians', method: 'POST', prefer: undefined, body: { p_business_id: 'biz-1' } }])
  })

  it('lists the active units a visit can belong to, scoped to the business', async () => {
    const { calls, repo } = recording(createHospitalRepository)
    await repo.visitUnits('biz-1')
    expect(calls[0].path).toBe('hospital_units?business_id=eq.biz-1&active=is.true&kind=in.(department,unit,ward,service_point)&select=id,name,kind,parent_id&order=name.asc')
  })
})

describe('hospitalSetupRepository', () => {
  it('scopes every read to the business', async () => {
    const { calls, repo } = recording(createHospitalSetupRepository)
    await repo.services('b'); await repo.units('b'); await repo.staff('b'); await repo.assignments('b'); await repo.auditEvents('b', 9999)
    for (const c of calls) expect(c.path).toMatch(/business_id=eq\.b&/)
    expect(calls[2].path).toContain('status=eq.active')
    expect(calls[4].path).toMatch(/limit=500$/) // capped
  })

  it('upserts services and the unit-scope setting on their keys', async () => {
    const { calls, repo } = recording(createHospitalSetupRepository)
    await repo.setService('b', 'laboratory', false)
    await repo.setRestrictToAssignedUnits('b', 1)
    expect(calls).toEqual([
      { path: 'hospital_services?on_conflict=business_id,service', method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
        body: { business_id: 'b', service: 'laboratory', enabled: false } },
      { path: 'hospital_facility_settings?on_conflict=business_id', method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
        body: { business_id: 'b', restrict_to_assigned_units: true } },
    ])
  })

  it('adds and changes units, and changes or removes assignments, only within the business', async () => {
    const { calls, repo } = recording(createHospitalSetupRepository)
    await repo.addUnit('b', { kind: 'ward', name: '  Ward A ', code: ' ', parentId: 'u1' })
    await repo.updateUnit('b', 'u2', { name: ' Renamed ', active: 0, ignored: 'x' })
    await repo.addAssignment('b', { staffId: 's1', unitId: 'u1', isLead: 1 })
    await repo.setLead('b', 'a1', false)
    await repo.removeAssignment('b', 'a1')
    expect(calls[0]).toMatchObject({ path: 'hospital_units', method: 'POST', body: { business_id: 'b', kind: 'ward', name: 'Ward A', code: null, parent_id: 'u1' } })
    expect(calls[1]).toMatchObject({ path: 'hospital_units?id=eq.u2&business_id=eq.b', method: 'PATCH', body: { name: 'Renamed', active: false } })
    expect(calls[2]).toMatchObject({ path: 'hospital_staff_assignments', body: { business_id: 'b', staff_id: 's1', unit_id: 'u1', is_lead: true } })
    expect(calls[3]).toMatchObject({ path: 'hospital_staff_assignments?id=eq.a1&business_id=eq.b', method: 'PATCH', body: { is_lead: false } })
    expect(calls[4]).toMatchObject({ path: 'hospital_staff_assignments?id=eq.a1&business_id=eq.b', method: 'DELETE' })
  })

  it('reads the unit-scope setting as off when the facility has none', async () => {
    const { repo } = recording(createHospitalSetupRepository, [])
    expect(await repo.settings('b')).toEqual({ restrictToAssignedUnits: false })
  })
})
