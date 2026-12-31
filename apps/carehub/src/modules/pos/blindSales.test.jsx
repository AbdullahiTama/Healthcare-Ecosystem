// Blind Sales at the till: no report button, and a shift closed without being told the expected cash.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../hooks/queries', () => ({
  useOpenSales: vi.fn(() => ({ data: [], isLoading: false })),
  useRecentSales: vi.fn(() => ({ data: [], isLoading: false, isError: false })),
  useSettings: vi.fn(() => ({ data: {} })),
  useClients: vi.fn(() => ({ data: [] })),
  useCreateClient: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useInvalidateSales: vi.fn(() => vi.fn()),
  useUpsertOpenSale: vi.fn(() => vi.fn()),
}))
const repo = vi.hoisted(() => ({
  getForShift: vi.fn(async () => []),
  close: vi.fn(async () => ({ shift_id: 's', counted_cash: 900, blind: true })),
}))
vi.mock('./repositories', async (orig) => ({
  ...(await orig()),
  paymentRepository: { getForShift: repo.getForShift },
  shiftRepository: { getOpen: vi.fn(async () => ({ available: true, shift: { id: 's', opened_at: '2026-12-30T08:00:00Z', opening_float: 1000 } })), close: repo.close },
}))

import POS from './POS.jsx'
import ShiftControl from './ShiftControl'

let host, root
beforeEach(() => { localStorage.clear(); vi.clearAllMocks() })
afterEach(async () => { await act(async () => root.unmount()); host.remove() })
const Where = () => <div data-testid='path'>{useLocation().pathname}</div>
async function render(el) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<MemoryRouter initialEntries={['/dashboard/pos']}><Routes><Route path='*' element={<>{el}<Where /></>} /></Routes></MemoryRouter>) })
  await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
}
const button = (name) => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent).startsWith(name))
const till = (perms) => <POS brand={{ id: 'b' }} products={[{ id: 'p', name: 'Paracetamol', category: 'OTC', price: 100, stock: 5 }]} setProducts={vi.fn()} role='Cashier' perms={perms} showToast={vi.fn()} />

describe('Blind Sales at the till', () => {
  it('replaces the report button with the shift, and keeps product search', async () => {
    await render(till({ blindSales: true, canMakeSales: true }))
    expect(button('Sales and accounts report')).toBeUndefined()
    expect(host.querySelector('input[aria-label="Search products"]')).toBeTruthy()
    expect(host.textContent).toContain('Paracetamol')
    await act(async () => button('Your shift').click())
    expect(host.querySelector('[data-testid="path"]').textContent).toBe('/dashboard/pos/shift')
  })
  it('without the switch the report button is there', async () => {
    await render(till({ canMakeSales: true }))
    await act(async () => button('Sales and accounts report').click())
    expect(host.querySelector('[data-testid="path"]').textContent).toBe('/dashboard/pos/report')
  })
  it('closes a shift without reading or showing the expected cash', async () => {
    await render(<ShiftControl brand={{ id: 'b' }} userId='u' showToast={vi.fn()} blind />)
    await act(async () => button('Shift open since').click())
    expect(repo.getForShift).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain('Expected cash')
    const input = document.querySelector('[role="dialog"] input[type="number"]')
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '900'); input.dispatchEvent(new Event('input', { bubbles: true })) })
    await act(async () => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Close shift').click())
    expect(repo.close).toHaveBeenCalledWith('s', 900, '')
    expect(document.body.textContent).toContain('Counted cash')
    expect(document.body.textContent).not.toMatch(/Expected cash|Balanced|Short by|Over by/)
  })
})
