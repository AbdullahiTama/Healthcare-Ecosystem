// Hospital Setup (Hospital Model Phase 1): services, units, staff assignments and the audit trail, each with its
// loading, error and empty states. The repository is injected, so nothing here reaches the network.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import HospitalSetup from './HospitalSetup.jsx'
import { useHospitalAccess } from './useHospitalAccess.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const button = (text) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text))
const tab = (name) => [...host.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim() === name)
const field = (labelStart) => {
  const label = [...host.querySelectorAll('label')].find((l) => l.textContent.trim().startsWith(labelStart))
  return label && document.getElementById(label.htmlFor)
}
async function type(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
const click = async (el) => { await act(async () => { el.click() }); await settle() }

function fakeRepo(over = {}) {
  return {
    services: vi.fn(async () => []), settings: vi.fn(async () => ({ restrictToAssignedUnits: false })),
    setService: vi.fn(async () => {}), setRestrictToAssignedUnits: vi.fn(async () => {}),
    units: vi.fn(async () => []), addUnit: vi.fn(async () => {}), updateUnit: vi.fn(async () => {}),
    staff: vi.fn(async () => []), assignments: vi.fn(async () => []), addAssignment: vi.fn(async () => {}),
    setLead: vi.fn(async () => {}), removeAssignment: vi.fn(async () => {}), auditEvents: vi.fn(async () => []),
    ...over,
  }
}
async function mount(repository) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<HospitalSetup brand={{ id: 'biz-1', business_type: 'hospital' }} repository={repository} />) })
  await settle()
}
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('HospitalSetup', () => {
  it('shows the four services on by default and switches one off', async () => {
    const repo = fakeRepo()
    await mount(repo)
    const switches = [...host.querySelectorAll('[role="switch"]')]
    expect(switches.map((s) => s.getAttribute('aria-label'))).toEqual(['Outpatient care', 'Pharmacy', 'Laboratory', 'Radiology', 'Limit clinical staff to their assigned units'])
    expect(switches.slice(0, 4).every((s) => s.getAttribute('aria-checked') === 'true')).toBe(true)
    await click(switches[2])
    expect(repo.setService).toHaveBeenCalledWith('biz-1', 'laboratory', false)
    expect(repo.services).toHaveBeenCalledTimes(2) // reloaded after the change
  })

  it('shows a load failure with a retry', async () => {
    const repo = fakeRepo({ services: vi.fn().mockRejectedValueOnce(new Error('Supabase error (500): x')).mockResolvedValue([]) })
    await mount(repo)
    expect(host.textContent).toContain('Could not load this section')
    await click(button('Try again') || button('Retry'))
    expect(host.querySelectorAll('[role="switch"]').length).toBe(5)
  })

  it('units: empty state, then adds a department; a bed without a ward is explained before sending', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await click(tab('Departments & wards'))
    expect(host.textContent).toContain('No departments yet')
    await type(field('Name'), 'Medicine')
    await click(button('Add'))
    expect(repo.addUnit).toHaveBeenCalledWith('biz-1', { kind: 'department', name: 'Medicine', code: '', parentId: null })
    await type(field('What'), 'bed')
    await type(field('Name'), 'Bed 1')
    await click(button('Add'))
    expect(repo.addUnit).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('A bed must be placed in a ward or a room.')
  })

  it('units: lists the tree and shows the database\'s reason when a change is refused', async () => {
    const repo = fakeRepo({
      units: vi.fn(async () => [{ id: 'm', parent_id: null, kind: 'department', name: 'Medicine', active: true }, { id: 'w', parent_id: 'm', kind: 'ward', name: 'Ward A', active: true }]),
      updateUnit: vi.fn(async () => { throw new Error('Supabase error (403): new row violates row-level security policy for table "hospital_units"') }),
    })
    await mount(repo)
    await click(tab('Departments & wards'))
    expect([...host.querySelectorAll('ul[aria-label="Departments, wards and beds"] li')].map((li) => li.textContent)).toEqual([
      expect.stringContaining('Medicine'), expect.stringContaining('Ward A')])
    await click(host.querySelector('button[aria-label="Deactivate Ward A"]'))
    expect(repo.updateUnit).toHaveBeenCalledWith('biz-1', 'w', { active: false })
    expect(host.textContent).toContain('You do not have permission to do this here')
  })

  it('staff: asks for a department first, then assigns a lead', async () => {
    const empty = fakeRepo()
    await mount(empty)
    await click(tab('Staff assignments'))
    expect(host.textContent).toContain('Add a department first')
    act(() => root.unmount()); host.remove()

    const repo = fakeRepo({
      units: vi.fn(async () => [{ id: 'm', parent_id: null, kind: 'department', name: 'Cardiology', active: true }]),
      staff: vi.fn(async () => [{ id: 's1', full_name: 'Dr Dayo', role: 'Doctor' }]),
    })
    await mount(repo)
    await click(tab('Staff assignments'))
    expect(host.textContent).toContain('Nobody is assigned yet')
    await type(field('Staff member'), 's1')
    await type(field('Unit'), 'm')
    await act(async () => { field('Lead of this unit').click() })
    await click(button('Assign'))
    expect(repo.addAssignment).toHaveBeenCalledWith('biz-1', { staffId: 's1', unitId: 'm', isLead: true })
  })

  it('audit trail: empty state, then events in plain words', async () => {
    const repo = fakeRepo({ auditEvents: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([
      { id: 1, event: 'view', subject_type: 'encounter', actor_name: 'Dr Dayo', detail: {}, at: '2026-11-29T10:00:00Z' }]) })
    await mount(repo)
    await click(tab('Audit trail'))
    expect(host.textContent).toContain('Nothing recorded yet')
    await click(tab('Services'))
    await click(tab('Audit trail'))
    expect(host.textContent).toContain('Viewed a record a visit')
    expect(host.textContent).toContain('Dr Dayo')
  })

  it('audit trail: the Owner sees clinical record changes as column names only (Phase 3)', async () => {
    const repo = fakeRepo({ clinicalChanges: vi.fn(async () => [
      { id: 9, table_name: 'encounters', action: 'update', actor_name: 'Dr Dayo', at: '2026-11-29T10:00:00Z', changed_columns: ['status', 'closed_at'] }]) })
    await mount(repo)
    await click(tab('Audit trail'))
    const list = host.querySelector('ul[aria-label="Clinical record changes"]')
    expect(list.textContent).toContain('Changed a visit')
    expect(list.textContent).toContain('changed status, closed at')
  })

  it('tabs are keyboard reachable with the arrow keys', async () => {
    await mount(fakeRepo())
    await act(async () => { tab('Services').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    await settle()
    expect(tab('Departments & wards').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tab('Departments & wards'))
  })
})

describe('useHospitalAccess', () => {
  function Probe({ brand, request, out }) { out.current = useHospitalAccess(brand, request); return null }
  async function run(brand, request) {
    const out = { current: null }
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
    await act(async () => { root.render(<Probe brand={brand} request={request} out={out} />) })
    await settle()
    return out.current
  }
  it('asks hospitals and laboratories only, and reads the answer', async () => {
    const request = { myAccess: vi.fn(async () => ({ modules: ['triage'], can_configure: false })) }
    expect(await run({ id: 'b', business_type: 'hospital' }, request)).toEqual({ loaded: true, access: { modules: ['triage'], canConfigure: false, services: [] } })
    act(() => root.unmount()); host.remove()
    expect(await run({ id: 'p', business_type: 'pharmacy' }, request)).toEqual({ loaded: true, access: undefined })
    expect(request.myAccess).toHaveBeenCalledTimes(1)
  })
  it('a failed call leaves the role registry in charge (no answer), never a blank menu', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const request = { myAccess: vi.fn(async () => { throw new Error('function hospital_my_access does not exist') }) }
    expect(await run({ id: 'b', business_type: 'hospital' }, request)).toEqual({ loaded: true, access: undefined })
  })
})
