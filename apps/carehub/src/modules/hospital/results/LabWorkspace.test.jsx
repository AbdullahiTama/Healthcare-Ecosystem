// The hospital laboratory (carehub_20270216): the worklist by view; entering per component with the flag shown before
// saving; corrections and amendments need a reason; release (blocked for the enterer under two-person release);
// "cannot be done" needs a reason; failures are shown. The repository is injected.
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
async function type(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
const click = async (el) => { await act(async () => { el.click() }); await settle() }
async function mount(repo) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<LabWorkspace businessId='b1' staffName='Lanre Lab' repository={repo} />) })
  await settle()
}
afterEach(() => { act(() => root.unmount()); host.remove() })

const LIST = [
  { id: 'r1', patient_id: 'p1', patient_name: 'Ada Obi', reg_no: 'R1', priority: 'urgent', status: 'pending', requested_by: 'Dr Dayo', created_at: '2026-11-30T09:00:00Z',
    items: [{ id: 'i1', name: 'Glucose test', status: 'ordered', catalogued: true }, { id: 'i2', name: 'Malaria smear', status: 'resulted', catalogued: false }] },
  { id: 'r2', patient_id: 'p2', patient_name: 'Bayo Ade', reg_no: 'R2', status: 'completed', created_at: '2026-11-30T08:00:00Z', items: [{ id: 'i3', name: 'Panel', status: 'released' }] },
]
const GLUCOSE = { name: 'Glucose test', components: [{ code: 'glucose', label: 'Glucose', kind: 'numeric', unit: 'u/L', ranges: [{ sex: 'any', low: 10, high: 20, critical_low: 5 }] }] }
const detail = (over = {}) => ({
  request: { id: 'r1', status: 'pending', priority: 'urgent', notes: 'Fasting', requested_by: 'Dr Dayo' },
  patient: { encounter_id: 'p1', full_name: 'Ada Obi', reg_no: 'R1', sex: 'female', age_years: 36.9 },
  two_person_release: false, me: 'u-lanre',
  items: [
    { id: 'i1', test_name: 'Glucose test', status: 'ordered', catalogued: true, definition: GLUCOSE, result_version: 0, entries: [], acknowledgements: [] },
    { id: 'i2', test_name: 'Malaria smear', status: 'resulted', catalogued: false, result_version: 0, resulted_by_id: 'u-lanre', resulted_by_name: 'Lanre Lab',
      entries: [{ entry_no: 1, by: 'Lanre Lab', values: [{ code: 'result', label: 'Malaria smear', kind: 'text', value_text: 'Seen' }] }], acknowledgements: [] },
  ],
  ...over,
})
const fakeRepo = (over = {}) => ({
  labWorklist: vi.fn(async () => LIST),
  labRequestDetail: vi.fn(async () => detail()),
  recordLabResults: vi.fn(async () => ({ status: 'resulted' })),
  releaseLabResults: vi.fn(async () => ({ critical: false })),
  cancelLabItem: vi.fn(async () => ({ status: 'cancelled' })),
  ...over,
})

describe('LabWorkspace', () => {
  it('shows the worklist by view, with counts and urgency', async () => {
    await mount(fakeRepo())
    expect(tab('Enter results').textContent).toContain('(1)')
    expect(tab('To release').textContent).toContain('(1)')
    expect(tab('Recently done').textContent).toContain('(1)')
    expect(host.textContent).toContain('Ada Obi')
    expect(host.textContent).toContain('Urgent')
    await click(tab('Recently done'))
    expect(host.textContent).toContain('Bayo Ade')
    expect(host.textContent).not.toContain('Ada Obi')
  })

  it('enters a value per component, shows the flag before saving, and sends numbers', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await click(button('Open'))
    expect(host.textContent).toContain('Doctor\'s notes: Fasting')
    expect(host.textContent).toContain('Range: 10–20 u/L; critical < 5')
    await type(byId('res-i1-glucose'), '4')
    expect(host.textContent).toContain('Critically low')
    await click(button('Save results'))
    expect(repo.recordLabResults).toHaveBeenCalledWith({ itemId: 'i1', values: { glucose: 4 }, reason: null })
  })

  it('refuses a non-number before sending, and a change to entered results without a reason', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await click(button('Open'))
    await type(byId('res-i1-glucose'), 'high')
    await click(button('Save results'))
    expect(repo.recordLabResults).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Enter Glucose as a number.')
    const smear = host.querySelector('[aria-label="Malaria smear"]')
    await click(button('Change results', smear))
    expect(byId('res-i2-result').value).toBe('Seen')
    await type(byId('res-i2-result'), 'Not seen')
    await click(button('Save results', smear))
    expect(repo.recordLabResults).not.toHaveBeenCalled()
    await type(byId('res-i2-reason'), 'Misread')
    await click(button('Save results', smear))
    expect(repo.recordLabResults).toHaveBeenCalledWith({ itemId: 'i2', values: { result: 'Not seen' }, reason: 'Misread' })
  })

  it('releases selected results; under two-person release the enterer cannot select their own', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await click(button('Open'))
    const box = host.querySelector('[aria-label="Malaria smear"] input[type="checkbox"]')
    await click(box)
    await click(button('Release selected (1)'))
    expect(repo.releaseLabResults).toHaveBeenCalledWith(['i2'])

    act(() => root.unmount()); host.remove()
    await mount(fakeRepo({ labRequestDetail: vi.fn(async () => detail({ two_person_release: true })) }))
    await click(button('Open'))
    expect(host.querySelector('[aria-label="Malaria smear"] input[type="checkbox"]').disabled).toBe(true)
    expect(host.textContent).toContain('Another member must release this.')
  })

  it('records a test that cannot be done only with a reason', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await click(button('Open'))
    const glucose = host.querySelector('[aria-label="Glucose test"]')
    await click(button('Cannot be done', glucose))
    await click(button('Record as not done', glucose))
    expect(repo.cancelLabItem).not.toHaveBeenCalled()
    await type(byId('cancel-i1'), 'Sample haemolysed')
    await click(button('Record as not done', glucose))
    expect(repo.cancelLabItem).toHaveBeenCalledWith({ itemId: 'i1', reason: 'Sample haemolysed' })
  })

  it('shows a load failure with a retry, and an empty view', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const repo = fakeRepo({ labWorklist: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]) })
    await mount(repo)
    expect(host.textContent).toMatch(/Could not load|Try again|Retry/)
    await click(button('Try again') || button('Retry'))
    expect(host.textContent).toContain('No tests waiting for results')
  })
})
