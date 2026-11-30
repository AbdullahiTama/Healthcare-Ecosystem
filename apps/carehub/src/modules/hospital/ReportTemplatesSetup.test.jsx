// Hospital Setup › Report templates (carehub_20270217): a new template starts from the standard layout (or an uploaded
// file); a draft is edited, checked against a sample-data preview, saved and submitted; a version in review is approved
// or returned by someone who did not write it (the author is told why they cannot); an approved version is activated.
// The repository is injected. docs/architecture/Hospital-Radiology-and-Reports.md
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import ReportTemplatesSetup from './ReportTemplatesSetup.jsx'
import { defaultTemplate } from './services/reportTemplates'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const buttons = (text) => [...host.querySelectorAll('button')].filter((b) => b.textContent.trim().startsWith(text))
const byId = (id) => document.getElementById(id)
async function type(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
const click = async (el) => { await act(async () => { el.click() }); await settle() }

const FIELDS = [{ key: 'patient.full_name', label: 'Patient name', kind: 'value' }, { key: 'report.released_at', label: 'Released', kind: 'value' },
  { key: 'report.findings', label: 'Findings', kind: 'text' }, { key: 'report.impression', label: 'Impression', kind: 'text' }]
const version = (over) => ({ id: 'v1', config_key: 'report.radiology', version: 1, status: 'draft', definition: defaultTemplate('radiology'), mine: true, ...over })
function fakeRepo(versions = [], over = {}) {
  return {
    reportTemplates: vi.fn(async () => versions),
    units: vi.fn(async () => [{ id: '0f0f0f0f-0000-4000-8000-000000000001', kind: 'department', name: 'Chest Clinic', active: true }]),
    reportFields: vi.fn(async () => FIELDS),
    createConfigDraft: vi.fn(async () => ({ id: 'v9' })),
    uploadReportTemplate: vi.fn(async () => ({ id: 'v9' })),
    updateConfigDraft: vi.fn(async () => {}),
    transitionConfig: vi.fn(async () => ({})),
    previewReportTemplate: vi.fn(async () => ({ problem: null, html: '<html><body>PREVIEW WITH SAMPLE DATA</body></html>', fields: FIELDS })),
    ...over,
  }
}
async function mount(repository, toast = vi.fn()) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<ReportTemplatesSetup businessId='biz-1' repository={repository} toast={toast} />) })
  await settle()
  return toast
}
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('ReportTemplatesSetup', () => {
  it('says what happens without a template, and starts one for the hospital or a department from the standard layout', async () => {
    const repo = fakeRepo()
    await mount(repo)
    expect(host.textContent).toContain('No radiology template yet')
    await click(buttons('New template')[0])
    await type(byId('rt-scope-radiology'), '0f0f0f0f-0000-4000-8000-000000000001')
    await click(buttons('Start from the standard layout')[0])
    expect(repo.createConfigDraft).toHaveBeenCalledWith('biz-1', { type: 'report_layout', key: 'report.radiology.unit.0f0f0f0f-0000-4000-8000-000000000001',
      definition: defaultTemplate('radiology'), note: 'New template' })
  })

  it('uploads a template file as a new draft, refusing a file of the wrong type', async () => {
    const repo = fakeRepo()
    const toast = await mount(repo)
    await click(buttons('New template')[0])
    const input = host.querySelector('input[aria-label="Upload a radiology report template file"]')
    const send = async (text, name) => {
      const file = new File([text], name, { type: 'application/json' })
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
      await settle()
    }
    await send(JSON.stringify(defaultTemplate('laboratory')), 'lab.json')
    expect(repo.uploadReportTemplate).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/laboratory template, not a radiology template/), { type: 'warning' })
    await send(JSON.stringify(defaultTemplate('radiology')), 'radiology.json')
    expect(repo.uploadReportTemplate).toHaveBeenCalledWith('biz-1', 'report.radiology', defaultTemplate('radiology'), 'Uploaded from radiology.json')
  })

  it('edits a draft: title, margins and a block; checks it against the preview; saves; submits for review', async () => {
    const repo = fakeRepo([version()])
    await mount(repo)
    await click(buttons('Edit draft')[0])
    await type(byId('rt-title'), 'Chest imaging report')
    await type(byId('rt-m-top'), '20')
    const before = defaultTemplate('radiology').blocks.length
    await click([...host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add'))
    await click(buttons('Check and preview')[0])
    expect(repo.previewReportTemplate).toHaveBeenCalledWith('biz-1', 'report.radiology', expect.objectContaining({ title: 'Chest imaging report' }))
    expect(host.querySelector('iframe[title="Report template preview"]').getAttribute('srcdoc')).toContain('PREVIEW WITH SAMPLE DATA')
    expect(host.textContent).toContain('Ready for review')
    await click(buttons('Save draft')[0])
    const saved = repo.updateConfigDraft.mock.calls[0]
    expect(saved[0]).toBe('v1')
    expect(saved[1].definition.title).toBe('Chest imaging report')
    expect(saved[1].definition.page.margins_mm.top).toBe(20)
    expect(saved[1].definition.blocks).toHaveLength(before + 1)
    await click(buttons('Submit for review')[0])
    expect(repo.transitionConfig).toHaveBeenCalledWith('v1', 'submit')
  })

  it('shows what the preview finds wrong', async () => {
    await mount(fakeRepo([version()], { previewReportTemplate: vi.fn(async () => ({ problem: "The report must show the patient's name.", html: null })) }))
    await click(buttons('Edit draft')[0])
    await click(buttons('Check and preview')[0])
    expect(host.querySelector('[role="alert"]').textContent).toContain("Not ready for review: The report must show the patient's name.")
  })

  it('an author is told someone else approves; another administrator approves or returns with a note; an approved version is activated', async () => {
    const own = fakeRepo([version({ status: 'in_review', mine: true, submitted_by_name: 'Tama' })])
    await mount(own)
    expect(host.textContent).toContain('You wrote or changed this version, so another administrator must approve it.')
    expect(buttons('Approve')).toHaveLength(0)
    act(() => root.unmount()); host.remove()

    const other = fakeRepo([version({ status: 'in_review', mine: false, submitted_by_name: 'Tama' })])
    const toast = await mount(other)
    await click(buttons('Return')[0])
    expect(other.transitionConfig).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('Say what needs to change.', { type: 'warning' })
    await type(byId('rt-return-v1'), 'Add the department name')
    await click(buttons('Return')[0])
    expect(other.transitionConfig).toHaveBeenCalledWith('v1', 'return', 'Add the department name')
    await click(buttons('Approve')[0])
    expect(other.transitionConfig).toHaveBeenCalledWith('v1', 'approve')
    act(() => root.unmount()); host.remove()

    const approved = fakeRepo([version({ status: 'approved' }), version({ id: 'v0', version: 0, status: 'active' })])
    await mount(approved)
    await click(buttons('Activate version 1')[0])
    expect(approved.transitionConfig).toHaveBeenCalledWith('v1', 'activate')
  })

  it('shows a load failure with a retry', async () => {
    await mount(fakeRepo([], { reportTemplates: vi.fn(async () => { throw new Error('offline') }) }))
    expect(host.textContent).toMatch(/Could not load|offline|try again/i)
  })
})
