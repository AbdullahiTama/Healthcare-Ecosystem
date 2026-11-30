// Imaging (carehub_20270216): the worklist by view; a report needs findings and an impression and only an https link;
// release (blocked for the reporter under two-person release); an amendment needs a reason. The repository is injected.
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
  { id: 's1', patient_id: 'p1', patient_name: 'Ada Obi', reg_no: 'R1', scan_type: 'Chest X-ray', body_part: 'Chest', modality: 'X-ray', status: 'pending', catalogued: true, created_at: '2026-11-30T09:00:00Z' },
  { id: 's2', patient_id: 'p2', patient_name: 'Bayo Ade', reg_no: 'R2', scan_type: 'USS', status: 'reported', created_at: '2026-11-30T09:00:00Z' },
]
const scan = (status, over = {}) => ({
  scan: { id: 's1', scan_type: 'Chest X-ray', body_part: 'Chest', modality: 'X-ray', status, clinical_info: 'Cough', preparation: 'Remove metal objects', catalogued: true,
    reported_by_id: 'u-remi', reported_by_name: 'Remi Radio', result_version: status === 'completed' ? 1 : 0,
    reports: status === 'pending' ? [] : [{ entry_no: 1, technique: 'PA', findings: 'Clear', impression: 'Normal', by: 'Remi Radio' }], acknowledgements: [], ...over },
  patient: { encounter_id: 'p1', full_name: 'Ada Obi', reg_no: 'R1' }, two_person_release: false, me: 'u-remi',
})
const fakeRepo = (over = {}) => ({
  imagingWorklist: vi.fn(async () => LIST),
  imagingDetail: vi.fn(async () => scan('pending')),
  reportImaging: vi.fn(async () => ({ status: 'reported' })),
  releaseImaging: vi.fn(async () => ({ status: 'completed' })),
  cancelImaging: vi.fn(async () => ({ status: 'cancelled' })),
  ...over,
})

describe('ImagingWorkspace', () => {
  it('shows the worklist by view', async () => {
    await mount(fakeRepo())
    expect(tab('To report').textContent).toContain('(1)')
    expect(tab('To release').textContent).toContain('(1)')
    expect(host.textContent).toContain('Chest X-ray · Chest · X-ray')
  })

  it('a report needs findings and an impression, and only an https link', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await click(button('Open'))
    expect(host.textContent).toContain('Preparation: Remove metal objects')
    await type(byId('ir-findings'), 'Clear lung fields')
    await click(button('Save report'))
    expect(repo.reportImaging).not.toHaveBeenCalled()
    await type(byId('ir-impression'), 'Normal')
    await type(byId('ir-url'), 'http://insecure')
    await click(button('Save report'))
    expect(repo.reportImaging).not.toHaveBeenCalled()
    await type(byId('ir-url'), 'https://pacs.example/1')
    await click(button('Save report'))
    expect(repo.reportImaging).toHaveBeenCalledWith({ requestId: 's1', findings: 'Clear lung fields', impression: 'Normal', technique: '', reportUrl: 'https://pacs.example/1', reason: null })
  })

  it('releases a report; under two-person release the reporter cannot', async () => {
    const repo = fakeRepo({ imagingDetail: vi.fn(async () => scan('reported')) })
    await mount(repo)
    await click(button('Open'))
    expect(host.textContent).toContain('Findings: Clear')
    await click(button('Release to the doctor'))
    expect(repo.releaseImaging).toHaveBeenCalledWith('s1')

    act(() => root.unmount()); host.remove()
    await mount(fakeRepo({ imagingDetail: vi.fn(async () => ({ ...scan('reported'), two_person_release: true })) }))
    await click(button('Open'))
    expect(button('Release to the doctor').disabled).toBe(true)
    expect(host.textContent).toContain('Another member of imaging must release')
  })

  it('an amendment of a released report needs a reason', async () => {
    const repo = fakeRepo({ imagingDetail: vi.fn(async () => scan('completed')) })
    await mount(repo)
    await click(button('Open'))
    await click(button('Amend'))
    expect(byId('ir-findings').value).toBe('Clear')
    await click(button('Save report'))
    expect(repo.reportImaging).not.toHaveBeenCalled()
    await type(byId('ir-reason'), 'Missed fracture')
    await click(button('Save report'))
    expect(repo.reportImaging).toHaveBeenCalledWith(expect.objectContaining({ requestId: 's1', reason: 'Missed fracture' }))
  })
})
