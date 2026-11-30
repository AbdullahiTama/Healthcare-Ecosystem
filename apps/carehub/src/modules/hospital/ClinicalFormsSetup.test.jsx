// Hospital Setup › Clinical forms (carehub_20270213): the hospital's triage scale, observations and templates as
// versioned configuration: set up (draft), edit, approve, activate. The repository is injected.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import ClinicalFormsSetup from './ClinicalFormsSetup.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const buttons = (text) => [...host.querySelectorAll('button')].filter((b) => b.textContent.trim().startsWith(text))
const byId = (id) => document.getElementById(id)
async function type(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
const click = async (el) => { await act(async () => { el.click() }); await settle() }

function fakeRepo(versions) {
  return {
    configVersions: vi.fn(async () => versions),
    createConfigDraft: vi.fn(async () => ({ id: 'v9' })),
    updateConfigDraft: vi.fn(async () => {}),
    transitionConfig: vi.fn(async () => ({})),
  }
}
async function mount(repository, toast = vi.fn()) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<ClinicalFormsSetup businessId='biz-1' repository={repository} toast={toast} />) })
  await settle()
  return toast
}
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('ClinicalFormsSetup', () => {
  it('nothing is pre-filled: an unconfigured hospital sets up its own scale as a draft', async () => {
    const repo = fakeRepo([])
    await mount(repo)
    expect(host.textContent).toContain('Not set up')
    await click(buttons('Set up')[0])
    expect(repo.createConfigDraft).toHaveBeenCalledWith('biz-1', { type: 'form', key: 'triage_scale', definition: { levels: [] }, note: 'Edit' })
  })

  it('edits a draft (codes made from labels, editing flags not saved), refuses a bad shape, then approves and activates', async () => {
    const draft = { id: 'v2', config_type: 'form', config_key: 'triage_scale', version: 2, status: 'draft', definition: { levels: [] } }
    const repo = fakeRepo([draft])
    const toast = await mount(repo)
    await click(buttons('Edit draft')[0])
    await click(buttons('Add level')[0])
    await click(buttons('Save draft')[0])
    expect(repo.updateConfigDraft).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/code, a label, and a rank/), { type: 'warning' })
    await type(byId('lv-label-0'), 'Very urgent')
    await type(byId('lv-mins-0'), '15')
    await click(buttons('Save draft')[0])
    expect(repo.updateConfigDraft).toHaveBeenCalledWith('v2', { definition: { levels: [{ code: 'very_urgent', label: 'Very urgent', rank: 1, reassess_minutes: 15 }] } })
    await click(buttons('Approve')[0])
    expect(repo.transitionConfig).toHaveBeenCalledWith('v2', 'approve')
  })

  it('activates an approved version and shows the active one', async () => {
    const repo = fakeRepo([
      { id: 'v1', config_type: 'form', config_key: 'triage_scale', version: 1, status: 'active', definition: { levels: [{ code: 'red', label: 'Red', rank: 1 }] } },
      { id: 'v3', config_type: 'template', config_key: 'consultation.paeds', version: 1, status: 'approved', definition: { name: 'Review', specialty: 'Paediatrics', sections: [{ key: 'birth', label: 'Birth history', required: true }] } },
    ])
    await mount(repo)
    expect(host.textContent).toContain('Active: version 1')
    expect(host.textContent).toContain('Template: Paediatrics · Review')
    expect(host.textContent).toContain('Birth history (required)')
    await click(buttons('Activate')[0])
    expect(repo.transitionConfig).toHaveBeenCalledWith('v3', 'activate')
  })

  it('creates a specialty template draft from its specialty and name', async () => {
    const repo = fakeRepo([])
    await mount(repo)
    await click(buttons('New template')[0])
    await type(byId('nt-specialty'), 'Obstetrics')
    await type(byId('nt-name'), 'Antenatal visit')
    await click(buttons('Create draft')[0])
    expect(repo.createConfigDraft).toHaveBeenCalledWith('biz-1', expect.objectContaining({ type: 'template', key: 'consultation.obstetrics_antenatal_visit' }))
  })
})
