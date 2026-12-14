// A consultation is shown as a document first, from the Consultations screen and from Clinical Care's consultation
// detail; nothing prints, saves or shares until chosen (Part D). Skincare records are not clinical-care records: no
// audit row is written for them; pharmacy records keep theirs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const SKIN = { id: 'k1', client_id: 'c1', client_name: 'Ayo <b>Bello</b>', consultation_type: 'skincare', consultation_date: '2026-12-01', provider_name: 'Tola',
  data: JSON.stringify({ skin_concerns: { selected: ['Acne'] } }) }
const PHARM = { id: 'p1', client_id: 'c2', client_name: 'Jane', consultation_type: 'pharmacy', consultation_date: '2026-12-02', provider_name: 'Ade', data: {} }

vi.mock('../../hooks/queries', () => ({ useClients: () => ({ data: [] }) }))
vi.mock('./ConsultationRegister', () => ({ default: ({ onSelect }) => <button onClick={() => onSelect(SKIN)}>Open Ayo</button> }))
vi.mock('./ConsultationForm', () => ({ default: () => null }))

import Consultation from './Consultation.jsx'
import ConsultationDetailModal from '../clinical-care/components/ConsultationDetailModal.jsx'

const ACTIONS = { createPdf: vi.fn(async () => new Blob(['%PDF-1.7'], { type: 'application/pdf' })), save: vi.fn(async () => 'saved'), share: vi.fn(async () => 'shared'), print: vi.fn(() => 'opened'), canShare: () => true }
let host, root
const buttons = () => [...document.body.querySelectorAll('button')]
const byText = (t) => buttons().find((b) => b.textContent.trim() === t)
const frame = () => document.body.querySelector('iframe[title^="Preview of"]')
async function flush() { await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
async function click(el) { expect(el).toBeTruthy(); await act(async () => { el.click() }); await flush() }
async function render(node) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<MemoryRouter>{node}</MemoryRouter>) }); await flush()
}
beforeEach(() => { Object.values(ACTIONS).forEach((f) => f.mockClear?.()) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = '' })

describe('Consultations screen', () => {
  it('Print, save or share shows the skincare record first; the name stays text; Save PDF names it', async () => {
    const open = vi.spyOn(window, 'open')
    await render(<Consultation brand={{ id: 'b', name: 'Glow' }} products={[]} documentActions={ACTIONS} />)
    await click(byText('Open Ayo'))
    await click(document.body.querySelector('button[aria-label="Consultation record for Ayo <b>Bello</b>: view, print, save or share"]'))
    const html = frame().getAttribute('srcdoc')
    expect(frame().getAttribute('sandbox')).toBe('')
    expect(html).toContain('Skin &amp; Aesthetic Consultation')
    expect(html).toContain('Acne')
    expect(html).toContain('Ayo &lt;b&gt;Bello&lt;/b&gt;')
    expect(open).not.toHaveBeenCalled()
    expect(ACTIONS.print).not.toHaveBeenCalled()
    await click(byText('Save PDF'))
    expect(ACTIONS.save).toHaveBeenCalledWith(expect.any(Blob), 'skincare-consultation-ayo-b-bello-b-2026-12-01.pdf')
    open.mockRestore()
  })
})

describe('Clinical Care consultation detail', () => {
  const repository = { getAmendments: vi.fn(async () => []) }
  const reports = { log: vi.fn(async () => ({})) }
  beforeEach(() => { reports.log.mockClear() })

  it('a skincare record opens as its document, with no audit row before or after saving', async () => {
    await render(<ConsultationDetailModal consultation={SKIN} brand={{ name: 'Glow' }} repository={repository} reports={reports} previewActions={ACTIONS} onClose={() => {}} />)
    await click(byText('Print, save or share'))
    expect(frame().getAttribute('srcdoc')).toContain('Skin &amp; Aesthetic Consultation')
    await click(byText('Save PDF'))
    expect(ACTIONS.save).toHaveBeenCalled()
    expect(reports.log).not.toHaveBeenCalled()
  })

  it('a pharmacy record is still recorded when produced and when saved', async () => {
    await render(<ConsultationDetailModal consultation={PHARM} brand={{ name: 'Pharm' }} repository={repository} reports={reports} previewActions={ACTIONS} onClose={() => {}} />)
    await click(byText('Print, save or share'))
    expect(frame().getAttribute('srcdoc')).toContain('Pharmacy Consultation Record')
    await click(byText('Save PDF'))
    expect(reports.log.mock.calls.map((c) => c[1])).toEqual(['generated', 'saved'])
  })
})
