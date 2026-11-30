// @vitest-environment node
// End to end (carehub_20270217): the real Report templates screen, Radiology workspace and doctor's results panel,
// through the real hospital repositories, to the real SQL of the migrations on PGlite, signed in as the real roles.
// The owner starts a radiology template from the standard layout and submits it; another administrator approves it;
// the owner activates it. A doctor orders a chest X-ray; the radiographer records it performed, writes and submits the
// report (and is not offered verification); a second radiographer verifies it, which releases it and issues the
// document; the document is viewed and printed as issued. A second template version is then activated: the document
// already issued is reprinted byte for byte as it was issued. The doctor sees the report and the document.
// docs/architecture/Hospital-Radiology-and-Reports.md
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'
import { BIZ, OWNER, DOCTOR, RADIOGRAPHER, PT, USERS } from '../../../../../carefind/src/test/hospital/hospitalFixture.js'
import { installDom, createE2E, screenHelpers } from './e2eHarness.js'

vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), getPatientMessages: vi.fn(async () => []), addPatientMessage: vi.fn(async () => ({})) }))
vi.setConfig({ testTimeout: 180000, hookTimeout: 240000 })

const RADIO2 = 'radio2@hosp.ng', ADMIN2 = 'admin2@hosp.ng'
const USERS_E2E = { ...USERS, [RADIO2]: '40000000-0000-4000-8000-000000000001', [ADMIN2]: '40000000-0000-4000-8000-000000000003' }
const SETUP = `insert into staff (business_id, full_name, email, role) values
  ('${BIZ}', 'Rita Radio', '${RADIO2}', 'Radiographer'), ('${BIZ}', 'Ada Admin', '${ADMIN2}', 'Hospital Administrator');`

let act, ImagingWorkspace, VisitResults, ReportTemplatesSetup, createHospitalRepository, createHospitalSetupRepository, e2e, ui

beforeAll(async () => {
  installDom()
  const React = await import('react')
  ;({ act } = React)
  const { createRoot } = await import('react-dom/client')
  ;({ default: ImagingWorkspace } = await import('./ImagingWorkspace.jsx'))
  ;({ VisitResults } = await import('./ResultsReview.jsx'))
  ;({ default: ReportTemplatesSetup } = await import('../ReportTemplatesSetup.jsx'))
  ;({ createHospitalRepository } = await import('../repositories/index.js'))
  ;({ createHospitalSetupRepository } = await import('../repositories/setup.js'))
  ui = screenHelpers(act, createRoot)
  e2e = await createE2E({ users: USERS_E2E, setup: SETUP })
})
afterEach(() => ui.unmount())

const issuedRow = async (id) => (await e2e.db.query('select to_jsonb(x) r from issued_reports x where id = $1', [id])).rows[0].r

describe('radiology end to end: template -> order -> performed -> report -> verification -> issued document -> reprint', () => {
  it('runs through the real screens and database; a later template never changes the issued document', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const toast = vi.fn()
    const repo = createHospitalRepository(e2e.transport)
    // Departments are read with a plain REST call this harness does not route; the hospital has none here.
    const setupRepo = { ...createHospitalSetupRepository(e2e.transport), units: async () => [] }

    // 1. The owner starts the radiology template and submits it; the author is not offered approval.
    e2e.signIn(OWNER)
    await ui.mount(<ReportTemplatesSetup businessId={BIZ} repository={setupRepo} toast={toast} />)
    await ui.until(() => ui.state.host.textContent.includes('No radiology template yet'), 'the templates screen')
    await ui.click(ui.button('New template'))
    await ui.click(ui.button('Start from the standard layout'))
    await ui.until(() => ui.button('Submit for review'), 'the draft')
    await ui.click(ui.button('Submit for review'))
    await ui.until(() => ui.state.host.textContent.includes('waiting for review'), 'the review')
    expect(ui.state.host.textContent).toContain('You wrote or changed this version, so another administrator must approve it.')
    ui.unmount()

    // 2. Another administrator approves it; the owner activates it.
    e2e.signIn(ADMIN2)
    await ui.mount(<ReportTemplatesSetup businessId={BIZ} repository={setupRepo} toast={toast} />)
    await ui.until(() => ui.button('Approve'), 'the approval')
    await ui.click(ui.button('Approve'))
    await ui.until(() => ui.button('Activate version 1'), 'the approved version')
    ui.unmount()
    e2e.signIn(OWNER)
    await ui.mount(<ReportTemplatesSetup businessId={BIZ} repository={setupRepo} toast={toast} />)
    await ui.until(() => ui.button('Activate version 1'), 'the approved version')
    await ui.click(ui.button('Activate version 1'))
    await ui.until(() => ui.state.host.textContent.includes('Active: version 1'), 'activation')
    ui.unmount()

    // 3. The doctor orders a chest X-ray in the consultation.
    e2e.signIn(DOCTOR)
    const consult = await repo.completeConsultation({ patientId: PT(1), consultation: { presenting_complaint: 'Cough', primary_diagnosis: 'Cough under investigation', management_plan: 'Imaging' },
      medicines: [], lab: { priority: 'urgent' }, imaging: [{ scan_type: 'Chest X-ray', body_part: 'Chest', clinical_info: 'Cough for two weeks' }] })
    expect(consult.status).toBe('at_lab')

    // 4. The radiographer: performed, the report, submitted; verification is not offered to them.
    e2e.signIn(RADIOGRAPHER)
    await ui.mount(<ImagingWorkspace businessId={BIZ} staffName='Remi Radio' repository={repo} />)
    await ui.until(() => ui.state.host.textContent.includes('Chest X-ray'), 'the worklist')
    expect(ui.state.host.textContent).toContain('Urgent')
    await ui.click([...ui.state.host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Open the examination for Ada Obi' && b.closest('li')?.textContent.includes('Chest X-ray')))
    await ui.until(() => ui.button('Performed now'), 'the examination')
    expect(ui.state.host.textContent).toContain('Indication: Cough for two weeks')
    await ui.click(ui.button('Performed now'))
    await ui.until(() => ui.button('Write the report'), 'performed')
    await ui.click(ui.button('Write the report'))
    await ui.type(document.getElementById('rx-technique'), 'PA erect')
    await ui.type(document.getElementById('rx-findings'), 'Clear lungs. No effusion.')
    await ui.type(document.getElementById('rx-impression'), 'Normal chest radiograph.')
    await ui.click(ui.button('Submit for verification'))
    await ui.until(() => ui.state.host.textContent.includes('Report waiting for verification'), 'submission')
    expect(ui.button('Verify and release')).toBeUndefined()
    expect(ui.state.host.textContent).toContain('Another member of imaging must verify a report you wrote.')
    ui.unmount()

    // Not visible to the doctor before verification.
    e2e.signIn(DOCTOR)
    const before = await repo.visitResults(PT(1))
    expect(before.imaging.find((s) => s.scan_type === 'Chest X-ray')).toMatchObject({ exam_status: 'verification', reports: [] })

    // 5. A second radiographer verifies, which releases the report and issues the document; it is viewed and printed.
    e2e.signIn(RADIO2)
    await ui.mount(<ImagingWorkspace businessId={BIZ} staffName='Rita Radio' repository={repo} toast={toast} />)
    await ui.until(() => ui.state.host.textContent.includes('To verify (1)'), 'the worklist')
    await ui.click([...ui.state.host.querySelectorAll('[role="tab"]')].find((b) => b.textContent.startsWith('To verify')))
    await ui.until(() => ui.state.host.textContent.includes('Chest X-ray'), 'the examination to verify')
    await ui.click([...ui.state.host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Open the examination for Ada Obi'))
    await ui.until(() => ui.button('Verify and release'), 'verification')
    await ui.type(document.getElementById('rx-vnote'), 'Checked against the images')
    await ui.click(ui.button('Verify and release'))
    await ui.until(() => ui.state.host.textContent.includes('RAD-'), 'the issued document')
    const docId = (await e2e.db.query("select id from issued_reports where report_type = 'radiology'")).rows[0].id
    const issued = await issuedRow(docId)
    expect(issued.template_version).toBe(1)
    expect(issued.rendered_html).toContain('Clear lungs. No effusion.')
    expect(issued.rendered_html).toContain('Rita Radio')
    await ui.click(ui.button('View'))
    await ui.until(() => ui.state.host.querySelector('iframe[title^="Report RAD-"]'), 'the viewer')
    expect(ui.state.host.querySelector('iframe[title^="Report RAD-"]').getAttribute('srcdoc')).toBe(issued.rendered_html)
    await ui.click(ui.button('Print / Save as PDF'))
    ui.unmount()

    // 6. A second template version is activated; the issued document is reprinted exactly as issued.
    e2e.signIn(ADMIN2)
    const v2 = (await e2e.sqlAs(ADMIN2, `select (hospital_config_create_draft('${BIZ}', 'report_layout', 'report.radiology',
      (select definition || '{"title": "Radiology report (second layout)"}' from hospital_config_versions where config_key = 'report.radiology' and status = 'active'), 'v2') ->> 'id') id`))[0].id
    await e2e.sqlAs(ADMIN2, `select hospital_config_transition('${v2}', 'submit')`)
    await e2e.sqlAs(OWNER, `select hospital_config_transition('${v2}', 'approve')`)
    await e2e.sqlAs(OWNER, `select hospital_config_transition('${v2}', 'activate')`)
    e2e.signIn(RADIOGRAPHER)
    const reprint = await repo.printReport(docId)
    expect(reprint.event).toBe('reprint')
    expect(reprint.html).toBe(issued.rendered_html)
    expect(reprint.html).not.toContain('second layout')
    expect(await issuedRow(docId)).toEqual(issued)

    // 7. The doctor sees the verified report and the document.
    e2e.signIn(DOCTOR)
    await ui.mount(<VisitResults patientId={PT(1)} repository={repo} toast={toast} />)
    await ui.until(() => ui.state.host.textContent.includes('Normal chest radiograph.'), 'the released report')
    expect(ui.state.host.textContent).toContain('verified by Rita Radio')
    await ui.until(() => ui.state.host.textContent.includes(issued.report_no), 'the documents')

    const audit = (await e2e.db.query(`select string_agg(event, ',' order by id) e from hospital_audit_events where subject_type = 'issued_report' and subject_id = $1`, [docId])).rows[0].e
    expect(audit).toBe('generate,view,print,reprint')
    const tpl = (await e2e.db.query(`select string_agg(event, ',' order by id) e from hospital_audit_events where subject_type = 'config_version' and subject_id = (select id::text from hospital_config_versions where config_key = 'report.radiology' and version = 1)`)).rows[0].e
    expect(tpl).toBe('config_change,submit,approve,activate')
  })
})
