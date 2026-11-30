// The Lab page: a hospital gets the laboratory workspace (carehub_20270216); a stand-alone laboratory business keeps
// its earlier bench unchanged (owner decision 2026-11-30).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

vi.mock('../../../../providers/AuthProvider', () => ({ useAuth: () => ({ auth: { staff: { full_name: 'Lanre Lab' } } }) }))
vi.mock('../../../../modules/hospital/results/LabWorkspace', () => ({ default: () => <div>hospital workspace</div> }))
vi.mock('../../../../modules/hospital/results/LaboratoryBench', () => ({ default: () => <div>laboratory bench</div> }))
import Lab from '../Lab.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root
afterEach(() => { act(() => root.unmount()); host.remove() })
async function mount(brand) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<Lab brand={brand} />) })
}

describe('Lab page', () => {
  it('a hospital gets the workspace; a laboratory keeps its bench', async () => {
    await mount({ id: 'b1', business_type: 'hospital' })
    expect(host.textContent).toBe('hospital workspace')
    act(() => root.unmount()); host.remove()
    await mount({ id: 'b2', business_type: 'laboratory' })
    expect(host.textContent).toBe('laboratory bench')
  })
})
