// The admin ledger statement is shown in full first (Part D, docs/architecture/Document-Handling.md): no print window,
// no script in the page, and a quoted, formula-safe consolidated CSV.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const sb = vi.hoisted(() => ({
  getBusinesses: vi.fn(), getAgentsDetailed: vi.fn(), getLedgerForEntity: vi.fn(),
}))
vi.mock('../../../services/supabase', async (actual) => ({ ...(await actual()), ...sb }))
const csv = vi.hoisted(() => ({ downloadCsv: vi.fn() }))
vi.mock('../../../lib/carefindhubExports', async (actual) => ({ ...(await actual()), ...csv }))
vi.mock('../../../providers/AuthProvider', () => { const value = { logout: () => {}, auth: { isAdmin: true } }; return { useAuth: () => value } })
vi.mock('../../../lib/authClient', () => {
  const channel = { on() { return channel }, subscribe() { return channel }, unsubscribe() {} }
  return { authClient: { channel: () => channel, removeChannel: () => {}, auth: { getUser: async () => ({ data: { user: null } }) } } }
})
vi.mock('../../../lib/sessionFetch', () => ({ fetchWithSession: () => Promise.resolve({ ok: true }) }))

import { LedgerUnifiedPanel } from '../AdminDashboard.jsx'

const ACTIONS = { createPdf: vi.fn(async () => new Blob(['%PDF'])), save: vi.fn(), share: vi.fn(), print: vi.fn(), canShare: () => false }
let host, root
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
const button = (label, scope = host) => [...scope.querySelectorAll('button')].find((b) => b.textContent.trim() === label || b.textContent.trim().startsWith(label))

beforeEach(async () => {
  vi.clearAllMocks()
  sb.getBusinesses.mockResolvedValue([{ id: 'b1', name: '=Acme, Ltd', owner: 'Ada', state: 'Lagos' }])
  sb.getAgentsDetailed.mockResolvedValue([])
  sb.getLedgerForEntity.mockResolvedValue([{ date: '2026-12-01', description: 'Wallet top-up', type: 'wallet', amount: 500 }, { date: '2026-12-02', description: 'Plan payment', type: 'subscription', amount: -200 }])
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<LedgerUnifiedPanel documentActions={ACTIONS} />) })
  await settle()
})
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = '' })

describe('Admin ledger statement', () => {
  it('shows the statement first, with the running and closing balance; nothing prints until chosen', async () => {
    const open = vi.spyOn(window, 'open')
    await act(async () => { button('=Acme, Ltd').click() })
    await settle()
    await act(async () => { button('Print, save or share').click() })
    const html = document.body.querySelector('iframe[title="Preview of Ledger Statement"]').getAttribute('srcdoc')
    for (const t of ['=Acme, Ltd', 'Wallet top-up', '500.00', '-200.00', 'Closing balance: 300.00']) expect(html).toContain(t)
    expect(html).not.toContain('<script')
    expect(open).not.toHaveBeenCalled()
    expect(ACTIONS.print).not.toHaveBeenCalled()
    open.mockRestore()
  })

  it('the consolidated CSV quotes names and keeps a formula-like name as text', async () => {
    await act(async () => { button('Bulk export').click() })
    await settle()
    const [name, text] = csv.downloadCsv.mock.calls[0]
    expect(name).toMatch(/^ledger_bulk_\d{4}-\d{2}-\d{2}\.csv$/)
    expect(text.split('\n')[0]).toBe('Entity,Date,Description,Type,Amount')
    expect(text).toContain(`"'=Acme, Ltd",2026-12-01,Wallet top-up,wallet,500`)
  })
})
