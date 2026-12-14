// Facility Discovery's PDF is the list document shown in full first (Part D, docs/architecture/Document-Handling.md):
// nothing prints until the user chooses Print, Save PDF or Share in the preview.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const discover = vi.hoisted(() => vi.fn())
vi.mock('../../lib/facilityDiscovery.js', async (actual) => ({ ...(await actual()), discoverFacilities: discover }))

import FacilityDiscovery from './FacilityDiscovery.jsx'

const FACILITIES = [
  { id: 'f1', name: 'LUTH <Teaching>', category: 'Hospital', address: 'Idi-Araba', lga: 'Mushin', state: 'Lagos', phone: '0801', distanceM: 320, source: 'carefind', verification: 'verified', confidence: 88, lat: 6.5, lng: 3.3 },
]
const ACTIONS = { createPdf: vi.fn(async () => new Blob(['%PDF'])), save: vi.fn(), share: vi.fn(), print: vi.fn(), canShare: () => false }
let host, root
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
const button = (label, scope = host) => [...scope.querySelectorAll('button')].find((b) => b.textContent.trim() === label)

beforeEach(async () => {
  vi.clearAllMocks()
  discover.mockResolvedValue({ facilities: FACILITIES, total: 1, hasMore: false, unavailableSources: [] })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<FacilityDiscovery brand={{ id: 'B1', name: 'Acme Health' }} documentActions={ACTIONS} />) })
  await act(async () => { button('Search').click() })
  await settle()
})
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = '' })

describe('Facility Discovery list document', () => {
  it('PDF shows the list first, with the criteria and the source attribution; nothing prints until chosen', async () => {
    const open = vi.spyOn(window, 'open')
    await act(async () => { button('PDF').click() })
    await settle()
    const frame = document.body.querySelector('iframe[title="Preview of Facility Discovery"]')
    const html = frame.getAttribute('srcdoc')
    for (const t of ['Acme Health', 'LUTH &lt;Teaching&gt;', 'Idi-Araba', '320 m', 'Criteria', 'OpenStreetMap contributors', '@page{size:A4 landscape']) expect(html).toContain(t)
    expect(open).not.toHaveBeenCalled()
    expect(ACTIONS.print).not.toHaveBeenCalled()
    open.mockRestore()
  })

  it('Save PDF saves the list under a dated file name', async () => {
    await act(async () => { button('PDF').click() })
    await settle()
    await act(async () => { button('Save PDF', document.body).click() })
    await settle()
    expect(ACTIONS.save).toHaveBeenCalledWith(expect.any(Blob), expect.stringMatching(/^facilities-\d{4}-\d{2}-\d{2}\.pdf$/))
  })
})
