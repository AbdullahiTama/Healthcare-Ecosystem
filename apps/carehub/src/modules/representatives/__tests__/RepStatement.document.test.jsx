// The Representative Account Statement is shown in full first (Part D, docs/architecture/Document-Handling.md); it is
// printed, saved as a PDF or shared only from the preview, and the view on screen (Summary or Detailed) is the one shown.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const STATEMENT = {
  company: { name: 'Zenith Pharma Ltd', city: 'Ikeja', state: 'Lagos' },
  representative: { full_name: 'Ada Obi', rep_code: 'REP-001' },
  period: { from: '2026-11-01', to: '2026-11-30' }, generated_at: '2026-11-02T10:00:00Z', currency: 'NGN',
  opening_balance: 0, closing_balance: 10000, position: 'owes',
  totals: { supplies: 10000, payments: 0, returns: 0, transfers_in: 0, transfers_out: 0, adjustments_debit: 0, adjustments_credit: 0, debits: 10000, credits: 0 },
  entries: [{ id: 'e1', entry_no: 'RL-1', entry_type: 'supply', entry_date: '2026-11-01', description: 'Products supplied <on credit>', reference: 'INV-1',
    debit: 10000, credit: 0, running_balance: 10000, created_by_name: 'Musa', lines: [] }],
  pending: [],
}
const repo = vi.hoisted(() => ({ statement: vi.fn(), newRequestKey: () => 'k' }))
vi.mock('../repositories', () => ({ representativesRepository: repo }))

import RepStatement from '../RepStatement.jsx'

const ACTIONS = { createPdf: vi.fn(async () => new Blob(['%PDF'])), save: vi.fn(), share: vi.fn(), print: vi.fn(), canShare: () => false }
let host, root
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
const button = (label, scope = host) => [...scope.querySelectorAll('button')].find((b) => b.textContent.trim() === label)
const frame = () => document.body.querySelector('iframe[title="Preview of Representative Account Statement"]')

beforeEach(async () => {
  vi.clearAllMocks()
  repo.statement.mockResolvedValue(STATEMENT)
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<RepStatement repId='r1' title='Ada Obi' documentActions={ACTIONS} />) })
  await settle()
})
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = '' })

describe('Representative statement document', () => {
  it('shows the statement first; nothing prints until the user chooses to', async () => {
    const open = vi.spyOn(window, 'open')
    await act(async () => { button('Print, save or share').click() })
    const html = frame().getAttribute('srcdoc')
    expect(frame().getAttribute('sandbox')).toBe('')
    for (const t of ['Zenith Pharma Ltd', 'Ada Obi (REP-001)', 'RL-1', 'Products supplied &lt;on credit&gt;', 'Recorded by Musa', 'Closing balance carried forward']) expect(html).toContain(t)
    expect(open).not.toHaveBeenCalled()
    expect(ACTIONS.print).not.toHaveBeenCalled()
    open.mockRestore()
  })

  it('Save PDF saves the statement under its own file name', async () => {
    await act(async () => { button('Print, save or share').click() })
    await act(async () => { button('Save PDF', document.body).click() })
    await settle()
    expect(ACTIONS.save).toHaveBeenCalledWith(expect.any(Blob), 'rep-statement-rep-001-2026-11-01-2026-11-30.pdf')
  })

  it('the Summary view leaves the transactions out', async () => {
    await act(async () => { [...host.querySelectorAll('[role="tab"]')].find((b) => b.textContent === 'Summary').click() })
    await act(async () => { button('Print, save or share').click() })
    expect(frame().getAttribute('srcdoc')).not.toContain('RL-1')
  })
})
