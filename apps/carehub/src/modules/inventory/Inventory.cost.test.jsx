// Cost price, margin and profit in Inventory are shown to the Owner or staff with "See cost prices" (canViewCostPrice)
// only (CODE_AUDIT A25, step 1: screens): the stock-position figures, the list columns and the Excel export. Without the
// permission the three cost-based figures are shown as Restricted (Inventory-Stock-Position.md): the rows carry no cost.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const exporter = vi.hoisted(() => ({ exportInventoryXlsx: vi.fn(async () => true) }))
vi.mock('../../services/supabase', () => ({ sbFetch: vi.fn(), cacheData: vi.fn(), getCached: vi.fn(() => null) }))
vi.mock('./inventoryExport', async (orig) => ({ ...(await orig()), exportInventoryXlsx: exporter.exportInventoryXlsx }))
vi.mock('../audit/repositories', () => ({ auditRepository: { recordExport: vi.fn(async () => ({ status: 'recorded' })) } }))

import Inventory from './Inventory.jsx'
import { INVENTORY_EXPORT_COLUMNS, INVENTORY_COST_KEYS } from './inventoryExport'

let host, root
const brand = { id: 'biz-1', plan: 'pro' }
const products = [{ id: '1', name: 'Amoxil', generic_name: 'Amoxicillin', category: 'Medicines', price: 100, cost_price: 60, stock: 10, reorder_level: 2 }]
const catalog = { status: 'ready', refreshing: false, stale: false, staleReason: null, loadedCount: 0, error: null, reload: vi.fn() }
const text = () => host.textContent
const button = (label) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim().includes(label))
// The figures are always on screen (Inventory-Stock-Position.md); `rows` lets a test drop the cost field as the
// server does for roles without "See cost prices" (product_costs answers {}).
async function render(role, perms, rows = products) {
  await act(async () => {
    root.render(<MemoryRouter><Inventory brand={brand} perms={perms} role={role} setProducts={vi.fn()} products={rows} catalog={catalog} /></MemoryRouter>)
  })
}
const tile = (label) => [...host.querySelectorAll('section span')].find((s) => s.textContent === label)?.closest('div').parentElement

beforeEach(() => { vi.clearAllMocks(); try { localStorage.clear() } catch { /* none */ } host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = '' })

describe('Inventory: who sees cost', () => {
  it('staff without "See cost prices": the cost figures say Restricted; no cost, profit or margin value anywhere', async () => {
    // Even if a row still carried a cost (it does not, since product_costs), nothing is worked out from it.
    await render('Pharmacist', { canEditStock: true, canExportReports: true, canViewCostPrice: false })
    expect(text()).toContain('Amoxil')
    expect(host.querySelector('thead').textContent).not.toContain('Cost Price')
    for (const label of ['Total Stock Value (Cost Price)', 'Expected Gross Profit', 'Expected Profit Margin (%)']) {
      expect(tile(label).textContent).toContain('Restricted')
      expect(tile(label).textContent).toContain('Needs "See cost prices"')
    }
    expect(text()).not.toContain('₦60')   // the cost price
    expect(text()).not.toContain('₦600')  // stock value at cost
    expect(text()).not.toContain('₦400')  // gross profit
    expect(text()).not.toContain('40%')   // margin
    expect(text()).not.toContain('markup')
    // Selling prices are not restricted: Potential Sales Value is shown.
    expect(tile('Potential Sales Value').textContent).toContain('₦1,000')
  })

  it('the Owner and staff given access see the figures worked out', async () => {
    await render('Owner', { canViewCostPrice: true })
    expect(tile('Total Stock Value (Cost Price)').textContent).toContain('₦600')
    expect(tile('Expected Gross Profit').textContent).toContain('₦400')
    expect(tile('Expected Profit Margin (%)').textContent).toContain('40%')
    expect(host.querySelector('thead').textContent).toContain('Cost Price')
    await act(async () => root.unmount()); root = createRoot(host)
    await render('Pharmacist', { canEditStock: true, canViewCostPrice: true })
    expect(tile('Expected Profit Margin (%)').textContent).toContain('40%')
    expect(text()).not.toContain('Restricted')
  })

  it('the saved offline copy holds no costs: the cost figures say Not available instead of reading as free stock', async () => {
    const offline = { ...catalog, stale: true, staleReason: 'offline' }
    const noCosts = products.map(({ cost_price: _c, ...rest }) => rest)
    await act(async () => {
      root.render(<MemoryRouter><Inventory brand={brand} perms={{ canViewCostPrice: true }} role='Owner' setProducts={vi.fn()} products={noCosts} catalog={offline} /></MemoryRouter>)
    })
    expect(tile('Total Stock Value (Cost Price)').textContent).toContain('Not available')
    expect(tile('Expected Profit Margin (%)').textContent).not.toContain('100%')
    expect(tile('Potential Sales Value').textContent).toContain('₦1,000')
  })

  it('the Excel export leaves out Cost Price and Cost Value for staff without access', async () => {
    await render('Pharmacist', { canExportReports: true, canViewCostPrice: false })
    await act(async () => button('Export Excel').click())
    expect(exporter.exportInventoryXlsx.mock.calls[0][1]).toMatchObject({ includeCost: false })
    await act(async () => root.unmount()); root = createRoot(host)
    await render('Owner', { canExportReports: true, canViewCostPrice: true })
    await act(async () => button('Export Excel').click())
    expect(exporter.exportInventoryXlsx.mock.calls[1][1]).toMatchObject({ includeCost: true })
    expect(INVENTORY_EXPORT_COLUMNS.filter((c) => INVENTORY_COST_KEYS.includes(c.key)).map((c) => c.header)).toEqual(['Cost Price (NGN)', 'Cost Value (NGN)'])
  })
})
