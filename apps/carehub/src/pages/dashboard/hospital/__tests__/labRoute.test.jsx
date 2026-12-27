// The Lab page: a hospital gets the laboratory workspace (carehub_20270216); a stand-alone laboratory business gets
// it too once the database has carehub_20270434, and keeps its earlier bench until then.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

const sb = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../../../services/supabase', () => ({ sbFetch: sb.fetch }))

vi.mock('../../../../providers/AuthProvider', () => ({ useAuth: () => ({ auth: { staff: { full_name: 'Lanre Lab' } } }) }))
vi.mock('../../../../modules/hospital/results/LabWorkspace', () => ({ default: () => <div>hospital workspace</div> }))
vi.mock('../../../../modules/hospital/results/LaboratoryBench', () => ({ default: () => <div>laboratory bench</div> }))
import Lab from '../Lab.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root
afterEach(() => { act(() => root.unmount()); host.remove() })
async function mount(brand) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<MemoryRouter><Lab brand={brand} /></MemoryRouter>) })
  await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
}

describe('Lab page', () => {
  it('before the migration: a hospital gets the workspace; a laboratory keeps its bench', async () => {
    sb.fetch.mockRejectedValue(new Error('Supabase error (404): {"code":"PGRST205","message":"Could not find the table \'public.diagnostic_services\' in the schema cache"}'))
    await mount({ id: 'b1', business_type: 'hospital' })
    expect(host.textContent).toBe('hospital workspace')
    act(() => root.unmount()); host.remove()
    await mount({ id: 'b2', business_type: 'laboratory' })
    expect(host.textContent).toBe('laboratory bench')
  })
  it('a failed read never sends a laboratory back to its old bench', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    sb.fetch.mockRejectedValue(new Error('Failed to fetch'))
    await mount({ id: 'b2', business_type: 'laboratory' })
    expect(host.textContent).not.toContain('laboratory bench')
    expect([...host.querySelectorAll('button')].some((b) => /try again|retry/i.test(b.textContent))).toBe(true)
  })
  it('with the migration both get the workspace inside its sections', async () => {
    sb.fetch.mockImplementation(async (path) => (path.startsWith('rpc/') ? {} : []))
    await mount({ id: 'b2', business_type: 'laboratory' })
    expect(host.textContent).toContain('hospital workspace')
    expect([...host.querySelectorAll('[role=tab]')].map((t) => t.textContent)).toEqual(['Queue and results', 'New request', 'Billing', 'Tests and prices', 'Quality control', 'Equipment', 'Consumables'])
  })
})
