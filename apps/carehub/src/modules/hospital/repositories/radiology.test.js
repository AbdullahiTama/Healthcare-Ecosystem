// Radiology, issued reports and report templates (carehub_20270217): the repositories' requests.
import { describe, it, expect } from 'vitest'
import { createHospitalRepository } from './index.js'
import { createHospitalSetupRepository, CLINICAL_FORMS } from './setup.js'

const recorder = () => {
  const calls = []
  const request = async (path, o = {}) => { calls.push([path, o.body ? JSON.parse(o.body) : undefined]); return {} }
  return { calls, request }
}

describe('hospitalRepository (radiology and issued reports)', () => {
  it('calls the database functions with their parameters', async () => {
    const { calls, request } = recorder()
    const repo = createHospitalRepository(request)
    await repo.scheduleImaging({ requestId: 's', scheduledFor: '2026-12-01T09:00:00.000Z', location: 'Room 1' })
    await repo.performImaging({ requestId: 's' })
    await repo.saveImagingDraft({ requestId: 's', technique: 'PA', findings: 'F', impression: 'I' })
    await repo.submitImagingReport('s')
    await repo.returnImagingReport({ requestId: 's', reason: 'Add the side' })
    await repo.verifyImagingReport({ requestId: 's', note: 'Checked' })
    await repo.attachImagingStudy({ requestId: 's', studyUid: '1.2.3' })
    await repo.issuedReports({ patientId: 'p' })
    await repo.issuedReports({ clientId: 'c' })
    await repo.issuedReport('r')
    await repo.printReport('r')
    await repo.issueReport({ subjectType: 'lab_request', subjectId: 'l' })
    expect(calls).toEqual([
      ['rpc/schedule_imaging', { p_request_id: 's', p_scheduled_for: '2026-12-01T09:00:00.000Z', p_location: 'Room 1', p_note: null }],
      ['rpc/perform_imaging', { p_request_id: 's', p_performed_at: null, p_note: null }],
      ['rpc/save_imaging_draft', { p_request_id: 's', p_technique: 'PA', p_findings: 'F', p_impression: 'I', p_reason: null, p_report_url: null }],
      ['rpc/submit_imaging_report', { p_request_id: 's' }],
      ['rpc/return_imaging_report', { p_request_id: 's', p_reason: 'Add the side' }],
      ['rpc/verify_imaging_report', { p_request_id: 's', p_note: 'Checked' }],
      ['rpc/attach_imaging_study', { p_request_id: 's', p_study_instance_uid: '1.2.3', p_viewer_url: null }],
      ['rpc/hospital_issued_reports', { p_patient_id: 'p', p_client_id: null }],
      ['rpc/hospital_issued_reports', { p_patient_id: null, p_client_id: 'c' }],
      ['rpc/hospital_issued_report', { p_report_id: 'r' }],
      ['rpc/record_report_print', { p_report_id: 'r' }],
      ['rpc/issue_clinical_report', { p_subject_type: 'lab_request', p_subject_id: 'l' }],
    ])
  })
})

describe('hospitalSetupRepository (report templates and the clinical forms)', () => {
  it('reads every configuration type the Clinical forms tab shows (the catalogue and workflows included)', async () => {
    const { calls, request } = recorder()
    await createHospitalSetupRepository(request).configVersions('b')
    expect(calls[0][0]).toContain(`or=(${CLINICAL_FORMS})`)
    expect(CLINICAL_FORMS).toContain('and(config_type.eq.terminology,or(config_key.like.lab_test.*,config_key.like.imaging.*))')
    expect(CLINICAL_FORMS).toContain('config_key.in.(lab_lifecycle,imaging_lifecycle,imaging_integration,continuity)')
  })

  it('reads, previews, uploads and moves report templates; a note is sent only with a return', async () => {
    const { calls, request } = recorder()
    const repo = createHospitalSetupRepository(request)
    await repo.reportTemplates('b')
    await repo.reportFields('radiology')
    await repo.previewReportTemplate('b', 'report.radiology', { title: 'T' })
    await repo.uploadReportTemplate('b', 'report.radiology', { title: 'T' }, 'From file')
    await repo.transitionConfig('v', 'submit')
    await repo.transitionConfig('v', 'return', 'Add the department')
    expect(calls).toEqual([
      ['rpc/hospital_report_templates', { p_business_id: 'b' }],
      ['rpc/hospital_report_fields', { p_type: 'radiology' }],
      ['rpc/preview_report_template', { p_business_id: 'b', p_config_key: 'report.radiology', p_definition: { title: 'T' } }],
      ['rpc/upload_report_template', { p_business_id: 'b', p_config_key: 'report.radiology', p_definition: { title: 'T' }, p_change_note: 'From file' }],
      ['rpc/hospital_config_transition', { p_version_id: 'v', p_action: 'submit' }],
      ['rpc/hospital_config_transition', { p_version_id: 'v', p_action: 'return', p_note: 'Add the department' }],
    ])
  })
})
