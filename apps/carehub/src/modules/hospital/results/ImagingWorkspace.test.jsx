// Radiology workspace (carehub_20270217): the worklist by step; booking; performed; the report draft and its
// submission (findings and impression required, https links only, an amendment needs a reason); verification (not
// offered to the reporter under the second-person rule, with the reason shown) and return; the documents with view
// and print as issued. The repository is injected. docs/architecture/Hospital-Radiology-and-Reports.md
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), getPatientMessages: vi.fn(async () => []), addPatientMessage: vi.fn(async () => ({})) }))
import ImagingWorkspace from './ImagingWorkspace.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const button = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text))
const tab = (name) => [...host.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim().startsWith(name))
const byId = (id) => document.getElementById(id)
async function type(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const click = async (el) => { await act(async () => { el.click() }); await settle() }
async function mount(repo) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<ImagingWorkspace businessId='b1' staffName='Remi Radio' repository={repo} />) })
  await settle()
}
afterEach(() => { act(() => root.unmount()); host.remove() })

const LIST = [
  { id: 's1', patient_id: 'p1', patient_name: 'Ada Obi', reg_no: 'R1', scan_type: 'Chest X-ray', body_part: 'Chest', modality: 'X-ray', exam_status: 'requested',
    priority: 'urgent', accession_no: 'RAD-261130-AAAAAA', catalogued: true, created_at: '2026-11-30T09:00:00Z' },
  { id: 's2', patient_id: 'p2', patient_name: 'Bayo Ade', reg_no: 'R2', scan_type: 'USS', exam_status: 'draft', draft_by: 'Remi Radio', created_at: '2026-11-30T09:00:00Z' },
  { id: 's3', patient_id: 'p3', patient_name: 'Chi Eze', reg_no: 'R3', scan_type: 'CT head', exam_status: 'verification', created_at: '2026-11-30T09:00:00Z' },
  { id: 's4', patient_id: 'p4', patient_name: 'Dayo Ola', reg_no: 'R4', scan_type: 'MRI knee', exam_status: 'released', created_at: '2026-11-30T09:00:00Z' },
]
const exam = (examStatus, over = {}, extra = {}) => ({
  scan: { id: 's1', scan_type: 'Chest X-ray', body_part: 'Chest', modality: 'X-ray', exam_status: examStatus, clinical_info: 'Cough', preparation: 'Remove metal objects',
    catalogued: true, accession_no: 'RAD-261130-AAAAAA', priority: 'urgent', requested_by: 'Dr Dayo', result_version: examStatus === 'released' ? 1 : 0,
    latest_entry_by_id: ['verification', 'released'].includes(examStatus) ? 'u-remi' : null,
    reports: ['verification', 'released'].includes(examStatus) ? [{ entry_no: 1, technique: 'PA', findings: 'Clear lungs.', impression: 'Normal chest.', by: 'Remi Radio', role: 'Radiographer' }] : [],
    acknowledgements: [], ...over },
  patient: { encounter_id: 'p1', full_name: 'Ada Obi', reg_no: 'R1' }, lifecycle: {}, can_verify: true, me: 'u-remi', draft: null, events: [], documents: [], ...extra,
})
const fakeRepo = (over = {}) => ({
  imagingWorklist: vi.fn(async () => LIST),
  imagingDetail: vi.fn(async () => exam('requested')),
  scheduleImaging: vi.fn(async () => ({})),
  performImaging: vi.fn(async () => ({})),
  saveImagingDraft: vi.fn(async () => ({})),
  submitImagingReport: vi.fn(async () => ({})),
  verifyImagingReport: vi.fn(async () => ({})),
  returnImagingReport: vi.fn(async () => ({})),
  cancelImaging: vi.fn(async () => ({})),
  attachImagingStudy: vi.fn(async () => ({})),
  issueReport: vi.fn(async () => ({})),
  issuedReport: vi.fn(async () => ({ id: 'd1', report_no: 'RAD-261130-BBBBBB', report_type: 'radiology', template_version: 1, title: 'Radiology report',
    content_hash: 'abcdef0123456789abcdef', html: '<!DOCTYPE html><html><body>As issued</body></html>' })),
  printReport: vi.fn(async () => ({ event: 'reprint', print_no: 2 })),
  ...over,
})

describe('Radiology workspace', () => {
  it('shows the worklist by step, urgent and amendment marked', async () => {
    await mount(fakeRepo())
    expect(host.textContent).toContain('Ada Obi')
    expect(host.textContent).toContain('Urgent')
    expect(host.textContent).toContain('RAD-261130-AAAAAA')
    expect(host.textContent).not.toContain('Bayo Ade')
    await click(tab('To report'))
    expect(host.textContent).toContain('Bayo Ade')
    expect(host.textContent).toContain('draft by Remi Radio')
    await click(tab('To verify'))
    expect(host.textContent).toContain('Chi Eze')
    await click(tab('Recently released'))
    expect(host.textContent).toContain('Dayo Ola')
  })

  it('books an examination and records it as performed', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await click(button('Open'))
    expect(host.textContent).toContain('Indication: Cough')
    expect(host.textContent).toContain('Preparation: Remove metal objects')
    expect(host.querySelector('[aria-current="step"]').textContent).toBe('Requested')
    await click(button('Book'))
    await click(button('Save booking'))
    expect(repo.scheduleImaging).not.toHaveBeenCalled()
    await type(byId('rx-when'), '2026-12-01T09:30')
    await type(byId('rx-room'), 'X-ray room 1')
    await click(button('Save booking'))
    expect(repo.scheduleImaging).toHaveBeenCalledWith({ requestId: 's1', scheduledFor: new Date('2026-12-01T09:30').toISOString(), location: 'X-ray room 1', note: null })
    await click(button('Performed now'))
    expect(repo.performImaging).toHaveBeenCalledWith({ requestId: 's1' })
  })

  it('needs a booking first when the hospital requires one', async () => {
    await mount(fakeRepo({ imagingDetail: vi.fn(async () => exam('requested', {}, { lifecycle: { require_scheduling: true } })) }))
    await click(button('Open'))
    expect(button('Performed now')).toBeUndefined()
    expect(host.textContent).toContain('Book this examination before recording it as performed.')
  })

  it('a report needs findings and an impression and only an https link; saving and submitting go through the database', async () => {
    const repo = fakeRepo({ imagingDetail: vi.fn(async () => exam('performed')) })
    await mount(repo)
    await click(button('Open'))
    await click(button('Write the report'))
    await type(byId('rx-findings'), 'Clear lungs.')
    await click(button('Submit for verification'))
    expect(repo.submitImagingReport).not.toHaveBeenCalled()
    await type(byId('rx-impression'), 'Normal chest.')
    await type(byId('rx-url'), 'http://insecure/x')
    await click(button('Submit for verification'))
    expect(repo.saveImagingDraft).not.toHaveBeenCalled()
    await type(byId('rx-url'), '')
    await click(button('Save draft'))
    expect(repo.saveImagingDraft).toHaveBeenLastCalledWith({ requestId: 's1', technique: null, findings: 'Clear lungs.', impression: 'Normal chest.', reason: null, reportUrl: null })
    expect(repo.submitImagingReport).not.toHaveBeenCalled()
    await click(button('Submit for verification'))
    expect(repo.submitImagingReport).toHaveBeenCalledWith('s1')
  })

  it('the reporter is not offered verification under the second-person rule, and sees why; another member verifies or returns', async () => {
    const own = fakeRepo({ imagingDetail: vi.fn(async () => exam('verification')) })
    await mount(own)
    await click(button('Open'))
    expect(host.textContent).toContain('Report waiting for verification')
    expect(button('Verify and release')).toBeUndefined()
    expect(host.textContent).toContain('Another member of imaging must verify a report you wrote.')
    act(() => root.unmount()); host.remove()

    const other = fakeRepo({ imagingDetail: vi.fn(async () => exam('verification', {}, { me: 'u-rita' })) })
    await mount(other)
    await click(button('Open'))
    await click(button('Return for changes'))
    expect(other.returnImagingReport).not.toHaveBeenCalled()
    await type(byId('rx-return'), 'State the projection')
    await click(button('Return for changes'))
    expect(other.returnImagingReport).toHaveBeenCalledWith({ requestId: 's1', reason: 'State the projection' })
    await type(byId('rx-vnote'), 'Checked')
    await click(button('Verify and release'))
    expect(other.verifyImagingReport).toHaveBeenCalledWith({ requestId: 's1', note: 'Checked' })
  })

  it('an amendment of a released report needs a reason', async () => {
    const repo = fakeRepo({ imagingDetail: vi.fn(async () => exam('released')) })
    await mount(repo)
    await click(button('Open'))
    expect(host.textContent).toContain('Released report')
    await click(button('Amend'))
    expect(byId('rx-findings').value).toBe('Clear lungs.')
    await click(button('Submit for verification'))
    expect(repo.saveImagingDraft).not.toHaveBeenCalled()
    await type(byId('rx-reason'), 'Missed effusion')
    await click(button('Submit for verification'))
    expect(repo.saveImagingDraft).toHaveBeenCalledWith(expect.objectContaining({ reason: 'Missed effusion' }))
    expect(repo.submitImagingReport).toHaveBeenCalledWith('s1')
  })

  it('shows the documents; viewing shows the stored document in a sandbox, and printing records it first', async () => {
    const docs = [{ id: 'd1', report_no: 'RAD-261130-BBBBBB', report_type: 'radiology', template_version: 1, subject_version: 1, issued_at: '2026-11-30T12:00:00Z', superseded: false }]
    const repo = fakeRepo({ imagingDetail: vi.fn(async () => exam('released', {}, { documents: docs })) })
    await mount(repo)
    await click(button('Open'))
    expect(button('Issue report')).toBeUndefined()
    await click(button('View'))
    const frame = host.querySelector('iframe[title="Report RAD-261130-BBBBBB"]')
    expect(frame.getAttribute('sandbox')).toBe('allow-same-origin allow-modals')
    expect(frame.getAttribute('srcdoc')).toBe('<!DOCTYPE html><html><body>As issued</body></html>')
    await click(button('Print / Save as PDF'))
    expect(repo.printReport).toHaveBeenCalledWith('d1')
  })

  it('offers to issue the document for a released result that has none', async () => {
    const repo = fakeRepo({ imagingDetail: vi.fn(async () => exam('released')) })
    await mount(repo)
    await click(button('Open'))
    await click(button('Issue report'))
    expect(repo.issueReport).toHaveBeenCalledWith({ subjectType: 'imaging_request', subjectId: 's1' })
  })

  it('links the images with a valid study UID', async () => {
    const repo = fakeRepo({ imagingDetail: vi.fn(async () => exam('performed')) })
    await mount(repo)
    await click(button('Open'))
    await click(button('Link images'))
    await type(byId('rx-uid'), '1.2.abc')
    await click(button('Save link'))
    expect(repo.attachImagingStudy).not.toHaveBeenCalled()
    await type(byId('rx-uid'), '1.2.840.1')
    await click(button('Save link'))
    expect(repo.attachImagingStudy).toHaveBeenCalledWith({ requestId: 's1', studyUid: '1.2.840.1', viewerUrl: null })
  })
})
