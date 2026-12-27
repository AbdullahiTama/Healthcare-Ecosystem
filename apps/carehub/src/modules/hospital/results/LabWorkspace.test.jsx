// The hospital laboratory (carehub_20270216): the queues; patient context; collection, receipt and rejection of
// specimens; entry per component with comments and the flag shown before saving; validation (blocked for the enterer
// when the hospital requires a second person, and for roles it does not allow) and release; changes and amendments need
// a reason; "cannot be done" needs a reason; critical results with the record of contact; load failures. The
// repository is injected.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), getPatientMessages: vi.fn(async () => []), addPatientMessage: vi.fn(async () => ({})) }))
import LabWorkspace from './LabWorkspace.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const button = (text, scope = document) => [...scope.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text))
const tab = (name) => [...host.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim().startsWith(name))
const byId = (id) => document.getElementById(id)
const card = (name) => host.querySelector(`[aria-label="${name}"]`)
async function type(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
const click = async (el) => { await act(async () => { el.click() }); await settle() }
async function mount(repo, diagnostics) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<LabWorkspace businessId='b1' staffName='Lanre Lab' repository={repo} {...(diagnostics ? { diagnostics } : {})} />) })
  await settle()
}
afterEach(() => { act(() => root.unmount()); host.remove() })

const LIST = [
  { id: 'r1', patient_id: 'p1', patient_name: 'Ada Obi', reg_no: 'R1', priority: 'urgent', status: 'pending', requested_by: 'Dr Dayo', department: 'General OPD', created_at: '2026-11-30T09:00:00Z',
    items: [{ id: 'i1', name: 'Glucose test', status: 'requested', catalogued: true }, { id: 'i2', name: 'Malaria smear', status: 'collected', specimen_status: 'collected' }] },
  { id: 'r2', patient_id: 'p2', patient_name: 'Bayo Ade', reg_no: 'R2', status: 'pending', created_at: '2026-11-30T08:00:00Z',
    items: [{ id: 'i3', name: 'Panel', status: 'completed' }, { id: 'i4', name: 'Urine', status: 'validated' }] },
  { id: 'r3', patient_id: 'p3', patient_name: 'Chi Eze', reg_no: 'R3', status: 'completed', created_at: '2026-11-30T07:00:00Z', items: [{ id: 'i5', name: 'FBC', status: 'reviewed' }] },
]
const GLUCOSE = { name: 'Glucose test', specimen: 'Blood', components: [{ code: 'glucose', label: 'Glucose', kind: 'numeric', unit: 'u/L', ranges: [{ sex: 'any', low: 10, high: 20, critical_low: 5 }] }] }
const SPECIMEN = { id: 's1', accession_no: 'S261130-ABC123', type: 'Blood', status: 'received', collected_at: '2026-11-30T09:10:00Z', collected_by: 'Nkem Nurse', received_by: 'Lanre Lab' }
const line = (over) => ({ id: 'i1', test_name: 'Glucose test', status: 'requested', catalogued: true, definition: GLUCOSE, result_version: 0, entries: [], acknowledgements: [], ...over })
const ENTERED = [{ entry_no: 1, by: 'Lanre Lab', comment: 'Rechecked', values: [{ code: 'glucose', label: 'Glucose', kind: 'numeric', value_numeric: 4, unit: 'u/L', flag: 'critical_low', range: { low: 10, high: 20 } }] }]
const detail = (items, over = {}) => ({
  request: { id: 'r1', status: 'pending', priority: 'urgent', notes: 'Fasting', requested_by: 'Dr Dayo', department: 'General OPD', created_at: '2026-11-30T09:00:00Z' },
  patient: { encounter_id: 'p1', full_name: 'Ada Obi', reg_no: 'R1', sex: 'female', age_years: 36.9, encounter_type: 'outpatient', department: 'General OPD' },
  lifecycle: {}, can_validate: true, me: 'u-lanre', specimens: [], items, events: [{ event: 'status', item_id: 'i1', to: 'requested', by: 'Dr Dayo', at: '2026-11-30T09:00:00Z' }],
  ...over,
})
const fakeRepo = (over = {}) => ({
  labWorklist: vi.fn(async () => LIST),
  labRequestDetail: vi.fn(async () => detail([line()])),
  criticalAlerts: vi.fn(async () => []),
  escalateCriticalAlerts: vi.fn(async () => 0),
  recordCriticalContact: vi.fn(async () => ({})),
  acceptLabItems: vi.fn(async () => ({})),
  collectSpecimen: vi.fn(async () => ({ accession_no: 'S261130-XYZ789' })),
  receiveSpecimen: vi.fn(async () => ({})),
  rejectSpecimen: vi.fn(async () => ({})),
  startLabProcessing: vi.fn(async () => ({})),
  recordLabResults: vi.fn(async () => ({ status: 'completed' })),
  validateLabResults: vi.fn(async () => ({ validated: 1, released: false })),
  releaseLabResults: vi.fn(async () => ({ critical: true })),
  cancelLabItem: vi.fn(async () => ({ status: 'cancelled' })),
  ...over,
})

describe('LabWorkspace queues', () => {
  it('shows each queue with counts, urgency, and checks escalation on opening', async () => {
    const repo = fakeRepo()
    await mount(repo)
    expect(repo.escalateCriticalAlerts).toHaveBeenCalledWith('b1')
    expect(['Pending orders', 'Specimens', 'Processing', 'Validation', 'Release', 'Done'].map((t) => tab(t).textContent.match(/\((\d+)\)/)[1])).toEqual(['1', '1', '0', '1', '1', '1'])
    expect(host.textContent).toContain('Urgent')
    expect(host.textContent).toContain('General OPD')
    await click(tab('Validation'))
    expect(host.textContent).toContain('Bayo Ade')
    expect(host.textContent).not.toContain('Ada Obi')
  })

  it('lists critical results and records contact with the clinician (who and how required)', async () => {
    const repo = fakeRepo({ criticalAlerts: vi.fn(async () => [{ id: 'a1', item_id: 'i1', patient_name: 'Ada Obi', reg_no: 'R1', test_name: 'Glucose test', status: 'escalated', level: 1, overdue: true, notify_name: 'Dr Dayo', events: [{ event: 'notified' }] }]) })
    await mount(repo)
    const panel = host.querySelector('[aria-label="Critical results not yet acknowledged"]')
    expect(panel.textContent).toContain('Escalated (level 1)')
    expect(panel.textContent).toContain('Overdue')
    await click(button('Record contact', panel))
    expect(repo.recordCriticalContact).not.toHaveBeenCalled()
    await type(byId('contact-a1'), 'Phoned Dr Dayo at 10:05')
    await click(button('Record contact', panel))
    expect(repo.recordCriticalContact).toHaveBeenCalledWith({ alertId: 'a1', note: 'Phoned Dr Dayo at 10:05' })
  })

  it('shows a load failure with a retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const repo = fakeRepo({ labWorklist: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]) })
    await mount(repo)
    await click(button('Try again') || button('Retry'))
    expect(host.textContent).toContain('Nothing in pending orders')
  })
})

describe('LabWorkspace request', () => {
  it('shows the patient context and the hospital\'s workflow; collects a specimen with the catalogue\'s type', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await click(button('Open'))
    const ctx = card('Patient context')
    expect(ctx.textContent).toContain('female')
    expect(ctx.textContent).toContain('36 years')
    expect(ctx.textContent).toContain('Doctor\'s notes: Fasting')
    expect(ctx.textContent).toContain('a received specimen → validation → release')
    await click(card('Glucose test').querySelector('input[type="checkbox"]'))
    await click(button('Collect specimen (1)'))
    expect(byId('collect-type').value).toBe('Blood')
    await click(button('Record collection'))
    expect(repo.collectSpecimen).toHaveBeenCalledWith(expect.objectContaining({ itemIds: ['i1'], specimenType: 'Blood' }))
    expect(document.body.textContent).toContain('Specimen S261130-XYZ789 recorded')
  })

  it('receives or rejects a specimen (a reason is required to reject)', async () => {
    const repo = fakeRepo({ labRequestDetail: vi.fn(async () => detail([line({ status: 'collected', specimen: { ...SPECIMEN, status: 'collected' } })],
      { specimens: [{ id: 's1', accession_no: 'S261130-ABC123', specimen_type: 'Blood', status: 'collected', collected_at: '2026-11-30T09:10:00Z', collected_by_name: 'Nkem Nurse' }] })) })
    await mount(repo)
    await click(button('Open'))
    const panel = card('Specimens')
    expect(panel.textContent).toContain('Collected, not yet received')
    await click(button('Receive', panel))
    expect(repo.receiveSpecimen).toHaveBeenCalledWith('s1')
    await click(button('Reject', panel))
    await click(button('Reject specimen', panel))
    expect(repo.rejectSpecimen).not.toHaveBeenCalled()
    await type(byId('reject-s1'), 'Haemolysed')
    await click(button('Reject specimen', panel))
    expect(repo.rejectSpecimen).toHaveBeenCalledWith({ specimenId: 's1', reason: 'Haemolysed' })
  })

  it('enters results from a received specimen, with comments and the flag shown before saving; saves as completed, not released', async () => {
    const repo = fakeRepo({ labRequestDetail: vi.fn(async () => detail([line({ status: 'collected', specimen: SPECIMEN })])) })
    await mount(repo)
    await click(button('Open'))
    expect(host.textContent).toContain('Range: 10–20 u/L; critical < 5')
    await type(byId('res-i1-glucose'), 'high')
    await click(button('Save results'))
    expect(repo.recordLabResults).not.toHaveBeenCalled()
    await type(byId('res-i1-glucose'), '4')
    expect(card('Glucose test').textContent).toContain('Critically low')
    await type(byId('res-i1-glucose-comment'), 'Checked')
    await type(byId('res-i1-comment'), 'Repeated')
    await click(button('Save results'))
    expect(repo.recordLabResults).toHaveBeenCalledWith({ itemId: 'i1', values: { glucose: 4 }, reason: null, comment: 'Repeated', comments: { glucose: 'Checked' } })
    expect(document.body.textContent).toContain('released only after validation')
  })

  it('validates and releases selected results; a change needs a reason', async () => {
    const repo = fakeRepo({ labRequestDetail: vi.fn(async () => detail([line({ status: 'completed', specimen: SPECIMEN, entries: ENTERED, resulted_by_id: 'u-other' }),
      line({ id: 'i2', test_name: 'Malaria smear', catalogued: false, definition: null, status: 'validated', entries: [{ entry_no: 1, values: [{ code: 'result', kind: 'text', value_text: 'Seen' }] }] })])) })
    await mount(repo)
    await click(button('Open'))
    expect(card('Glucose test').textContent).toContain('Comment: Rechecked')
    await click(card('Glucose test').querySelector('input[type="checkbox"]'))
    await click(card('Malaria smear').querySelector('input[type="checkbox"]'))
    await type(byId('validation-note'), 'QC passed')
    await click(button('Validate (1)'))
    expect(repo.validateLabResults).toHaveBeenCalledWith(['i1'], 'QC passed')
    await click(card('Malaria smear').querySelector('input[type="checkbox"]'))
    await click(button('Release (1)'))
    expect(repo.releaseLabResults).toHaveBeenCalledWith(['i2'])
    expect(document.body.textContent).toContain('A critical result: the doctor has been alerted')
    await click(button('Change results', card('Glucose test')))
    await type(byId('res-i1-glucose'), '6')
    await click(button('Save results', card('Glucose test')))
    expect(repo.recordLabResults).not.toHaveBeenCalled()
    await type(byId('res-i1-reason'), 'Transcription error')
    await click(button('Save results', card('Glucose test')))
    expect(repo.recordLabResults).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'i1', values: { glucose: 6 }, reason: 'Transcription error' }))
  })

  it('does not offer validation to the person who entered (when a second person is required) or to a role that does not validate', async () => {
    await mount(fakeRepo({ labRequestDetail: vi.fn(async () => detail([line({ status: 'completed', specimen: SPECIMEN, entries: ENTERED, resulted_by_id: 'u-lanre' })],
      { lifecycle: { validator_must_differ: true } })) }))
    await click(button('Open'))
    expect(card('Glucose test').querySelector('input[type="checkbox"]').disabled).toBe(true)
    expect(card('Glucose test').textContent).toContain('Another member must validate this.')
    act(() => root.unmount()); host.remove()
    await mount(fakeRepo({ labRequestDetail: vi.fn(async () => detail([line({ status: 'completed', specimen: SPECIMEN, entries: ENTERED, resulted_by_id: 'u-other' })], { can_validate: false })) }))
    await click(button('Open'))
    expect(card('Patient context').textContent).toContain('Your role does not validate results here.')
    expect(card('Glucose test').querySelector('input[type="checkbox"]').disabled).toBe(true)
  })

  it('records a test that cannot be done only with a reason', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await click(button('Open'))
    await click(button('Cannot be done', card('Glucose test')))
    await click(button('Record as not done', card('Glucose test')))
    expect(repo.cancelLabItem).not.toHaveBeenCalled()
    await type(byId('cancel-i1'), 'Test not offered')
    await click(button('Record as not done', card('Glucose test')))
    expect(repo.cancelLabItem).toHaveBeenCalledWith({ itemId: 'i1', reason: 'Test not offered' })
  })
})

describe('the queue counted and paged by the database (carehub_20270438)', () => {
  const page = (over = {}) => ({ rows: LIST.map((r) => ({ ...r, extra: { reference: 'L-' + r.id, accessions: [], billing: 'none' } })), total: 60, counts: { pending: 60, rejected: 2 }, charges: false, ...over })
  it('asks for one page of one step, and does not read the whole worklist', async () => {
    const labQueue = vi.fn(async () => page()); const repo = fakeRepo()
    await mount(repo, { labQueue })
    expect(repo.labWorklist).not.toHaveBeenCalled()
    expect(tab('Rejected samples').textContent).toBe('Rejected samples (2)')
    expect(byId('lab-billing')).toBeNull()
    expect(host.textContent).toContain('1 to 25 of 60')
    await click(host.querySelector('[aria-label="Next page"]'))
    expect(labQueue).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'pending', limit: 25, offset: 25 }))
    await click(tab('Rejected samples'))
    expect(labQueue).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'rejected', offset: 0 }))
  })
  it('an answer to an earlier question never replaces the latest', async () => {
    const waiting = {}
    const labQueue = vi.fn(({ view }) => new Promise((r) => { waiting[view] = r }))
    await mount(fakeRepo(), { labQueue })
    await click(tab('Release'))
    await act(async () => { waiting.release(page({ rows: [], total: 0 })) }); await act(async () => { waiting.pending(page()) }); await settle()
    expect(host.textContent).toContain('Nothing in release')
    expect(host.textContent).not.toContain('Ada Obi')
  })
  it('says when the queue could not be read, and reads it again', async () => {
    const labQueue = vi.fn(async () => { throw new Error('network') })
    await mount(fakeRepo(), { labQueue })
    expect(host.querySelector('[role="alert"]')).toBeTruthy()
    labQueue.mockImplementation(async () => page())
    await click(button('Try again') || button('Retry'))
    expect(host.textContent).toContain('Ada Obi')
  })
})
