// Transaction Register pages with the shared Pager (25, 50, 100, 200, Custom, All; Table-Rows-Per-Page.md), read from
// rep_ledger_register page by page (at most 500 entries per call), and Print / Spreadsheet cover every matching entry.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const ENTRIES = Array.from({ length: 450 }, (_, i) => ({ id: 'e' + i, entry_no: 'RL-' + String(i).padStart(3, '0'), entry_type: 'supply', status: 'posted',
  entry_date: '2026-11-01', debit: 100, credit: 0, representative_name: 'Ada Obi', rep_code: 'REP-001', lines: [] }))
const repo = vi.hoisted(() => ({ register: vi.fn(), searchProducts: vi.fn(async () => []) }))
const exp = vi.hoisted(() => ({ registerDocument: vi.fn(), exportRegisterXlsx: vi.fn(async () => {}) }))
vi.mock('../repositories', () => ({ representativesRepository: repo }))
// The real register document is drawn; only the call is watched.
vi.mock('../services/statementExport', async (actual) => {
  const real = await actual()
  exp.registerDocument.mockImplementation(real.registerDocument)
  return { ...real, ...exp }
})
vi.mock('../useProductSearch', () => ({ useProductSearch: () => ({ results: [], searching: false }) }))

import TransactionRegister from '../TransactionRegister.jsx'

let host, root
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
const pager = () => host.querySelector('nav[aria-label="Pagination"]')
const btn = (label) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === label || b.getAttribute('aria-label') === label)
async function choose(value) {
  const sel = pager().querySelector('select')
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, value); sel.dispatchEvent(new Event('change', { bubbles: true })) })
  await settle()
}

beforeEach(async () => {
  vi.clearAllMocks()
  repo.register.mockImplementation(async (_co, { limit, offset }) => ({
    period: { from: '2026-11-01', to: '2026-11-30' }, totals: { count: ENTRIES.length, posted: ENTRIES.length, pending: 0, rejected: 0, debits: 0, credits: 0 },
    entries: ENTRIES.slice(offset, offset + Math.min(limit, 500)), has_more: offset + limit < ENTRIES.length,
  }))
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<TransactionRegister companyId='co' companyName='Zenith' representatives={[]} territories={[]} />) })
  await settle()
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('Transaction Register pages', () => {
  it('opens on 200 entries out of every matching one, and Next reads the next page', async () => {
    expect(host.querySelectorAll('tbody tr')).toHaveLength(200)
    expect(pager().textContent).toContain('1 to 200 of 450')
    expect(host.textContent).not.toContain('Show more')
    await act(async () => { btn('Next page').click() })
    await settle()
    expect(repo.register).toHaveBeenLastCalledWith('co', expect.objectContaining({ offset: 200, limit: 200 }))
    expect(pager().textContent).toContain('201 to 400 of 450')
  })

  it('All reads every entry, in chunks the database accepts', async () => {
    await choose('all')
    expect(host.querySelectorAll('tbody tr')).toHaveLength(450)
    expect(repo.register.mock.calls.slice(-1)[0][1]).toMatchObject({ offset: 0, limit: 500 })
  })

  it('Print and Spreadsheet cover every matching entry, not just the page', async () => {
    const open = vi.spyOn(window, 'open')
    await act(async () => { btn('Print, save or share').click() })
    await settle()
    expect(exp.registerDocument.mock.calls[0][0].entries).toHaveLength(450)
    // The register is shown in full first (landscape); nothing prints until the user chooses to.
    const frame = document.body.querySelector('iframe[title="Preview of Representative transactions"]')
    expect(frame.getAttribute('srcdoc')).toContain('RL-449')
    expect(frame.getAttribute('srcdoc')).toContain('@page{size:A4 landscape')
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
    await act(async () => { [...document.body.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Close' || b.textContent.trim() === 'Close')?.click() })
    await act(async () => { btn('Spreadsheet').click() })
    await settle()
    expect(exp.exportRegisterXlsx.mock.calls[0][0].entries).toHaveLength(450)
    expect(exp.exportRegisterXlsx.mock.calls[0][0].totals.count).toBe(450)
  })

  it('a new filter goes back to the first page', async () => {
    await act(async () => { btn('Next page').click() })
    await settle()
    const type = host.querySelector('#register-type')
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(type, 'payment'); type.dispatchEvent(new Event('change', { bubbles: true })) })
    await settle()
    expect(repo.register).toHaveBeenLastCalledWith('co', expect.objectContaining({ entryType: 'payment', offset: 0 }))
  })
})
