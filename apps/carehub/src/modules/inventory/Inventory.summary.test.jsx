// The six stock-position indicators on Inventory (docs/architecture/Inventory-Stock-Position.md): always visible,
// worked out from the product rows on screen, following the filters and every change to the rows.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../services/supabase', () => ({ sbFetch: vi.fn(async () => []), cacheData: vi.fn(), getCached: vi.fn(() => null) }))

import Inventory from './Inventory.jsx'

const OWNER = { canEditPrice: true, canEditStock: true, canAddProducts: true, canDelete: true, canViewCostPrice: true }
const READY = { status: 'ready', refreshing: false, stale: false, staleReason: null, loadedCount: 0, error: null, reload: () => {} }
// A date far enough ahead that the test does not age into "expiring soon".
const FAR = '2099-12-31'
const BASE = [
  { id: 'a', name: 'Amoxil 500', category: 'Antibiotics', price: 1500, cost_price: 1000, stock: 10, reorder_level: 2, expiry_date: FAR },
  { id: 'b', name: 'Ferrous tonic', category: 'Blood tonics', price: 900, cost_price: 600, stock: 2, reorder_level: 5, expiry_date: FAR },
  { id: 'c', name: 'Old syrup', category: 'Syrups', price: 500, cost_price: 200, stock: 4, expiry_date: '2020-01-01' },
  { id: 'd', name: 'Zinc', category: 'Vitamins', price: 300, cost_price: 100, stock: -3 },
  { id: 'e', name: 'Consultation', category: 'Services', price: 5000, stock: 999 },
]

let host, root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

async function render(products = BASE, { catalog = READY, url = '/' } = {}) {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
  await act(async () => {
    root.render(<MemoryRouter initialEntries={[url]}><Inventory brand={{ id: 'B1', plan: 'pro' }} products={products} setProducts={() => {}} catalog={catalog} role='Owner' perms={OWNER} /></MemoryRouter>)
  })
}
const section = () => [...host.querySelectorAll('section')].find(s => s.querySelector('h2')?.textContent === 'Stock position')
const tile = (label) => [...section().querySelectorAll('span')].find(s => s.textContent === label).closest('div').parentElement
const value = (label) => tile(label).children[1].textContent
const scope = () => host.querySelector('[data-testid="summary-scope"]').textContent
const button = (text) => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === text)
const click = (el) => act(async () => { el.click() })

describe('the six indicators', () => {
  it('are on screen at once, worked out from available stock only', async () => {
    await render()
    expect(scope()).toBe('All 5 products')
    expect(value('Total Products')).toBe('5')
    // Available: Amoxil 10 and Ferrous 2. Not: expired syrup, Zinc below zero, the service.
    expect(value('Total Stock Quantity')).toBe('12')
    expect(value('Total Stock Value (Cost Price)')).toBe('₦11,200')     // 10 × 1,000 + 2 × 600
    expect(value('Potential Sales Value')).toBe('₦16,800')              // 10 × 1,500 + 2 × 900
    expect(value('Expected Gross Profit')).toBe('₦5,600')               // 16,800 − 11,200
    expect(value('Expected Profit Margin (%)')).toBe('33.33%')          // 5,600 ÷ 16,800 × 100
  })

  it('say what was left out, and "Show expired" lists it', async () => {
    await render()
    const note = section().querySelector('p').textContent
    expect(note).toContain('4 expired units in 1 product (₦800 at cost) not counted.')
    expect(note).toContain('1 product show stock below zero and count as 0')
    await click(button('Show expired'))
    const rows = [...host.querySelectorAll('tbody tr')].map(r => r.textContent)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('Old syrup')
    expect(host.querySelector('button[aria-label="Remove filter: Expired"]')).toBeTruthy()
    // Expired stock has no available value, so the figures say 0 for this list, as they should.
    expect(scope()).toBe('1 of 5 products, as filtered')
    expect(value('Total Stock Quantity')).toBe('0')
    expect(value('Expected Profit Margin (%)')).toBe('—')
    expect(button('Show expired')).toBeUndefined()
  })

  it('follow the search and filters', async () => {
    await render()
    await click(button('Filters'))
    await click(host.querySelector('button[aria-pressed][aria-label^="Running low:"]'))
    expect(scope()).toBe('1 of 5 products, as filtered')
    expect(value('Total Products')).toBe('1')
    expect(value('Total Stock Quantity')).toBe('2')
    expect(value('Total Stock Value (Cost Price)')).toBe('₦1,200')
    expect(value('Potential Sales Value')).toBe('₦1,800')
    expect(value('Expected Gross Profit')).toBe('₦600')
    await click(button('Clear filters'))
    expect(scope()).toBe('All 5 products')
    expect(value('Potential Sales Value')).toBe('₦16,800')
  })

  it('follow the rows: a sale, a purchase, a count or a refund that returns stock changes the figures at once', async () => {
    await render()
    // A sale of 4 Amoxil (the POS decrements the shared catalog; the ledger does the same in the database).
    await render(BASE.map(p => (p.id === 'a' ? { ...p, stock: 6 } : p)))
    expect(value('Total Stock Quantity')).toBe('8')
    expect(value('Potential Sales Value')).toBe('₦10,800')
    // A purchase at a new cost, and a count that corrects Zinc from −3 to 5.
    await render(BASE.map(p => (p.id === 'a' ? { ...p, stock: 20, cost_price: 1100 } : p.id === 'd' ? { ...p, stock: 5 } : p)))
    expect(value('Total Stock Quantity')).toBe('27')
    expect(value('Total Stock Value (Cost Price)')).toBe('₦23,700')     // 20 × 1,100 + 2 × 600 + 5 × 100
    expect(section().querySelector('p').textContent).not.toContain('below zero')
  })

  it('warn when available products have no cost price or no selling price', async () => {
    await render([
      { id: 'x', name: 'No cost', category: 'Medicines', price: 1000, stock: 3 },
      { id: 'y', name: 'No price', category: 'Medicines', price: 0, cost_price: 200, stock: 1 },
    ])
    expect(tile('Total Stock Value (Cost Price)').textContent).toContain('1 product with no cost price')
    expect(tile('Potential Sales Value').textContent).toContain('1 product with no selling price')
  })

  it('a dashboard link with ?stock=out opens with that alert applied and the figures for it', async () => {
    await render(BASE, { url: '/?stock=out' })
    expect(host.querySelector('button[aria-label="Remove filter: Out of stock"]')).toBeTruthy()
    expect(scope()).toBe('1 of 5 products, as filtered')
    expect(value('Total Stock Quantity')).toBe('0')
  })
})

describe('loading, error and empty', () => {
  it('no figures while the catalog loads or after it failed', async () => {
    await render([], { catalog: { ...READY, status: 'loading' } })
    expect(section()).toBeUndefined()
    await render([], { catalog: { ...READY, status: 'error', error: 'Network down' } })
    expect(section()).toBeUndefined()
    expect(host.textContent).toContain('Network down')
  })

  it('a business with no products sees the empty state, not six zeros', async () => {
    await render([])
    expect(section()).toBeUndefined()
    expect(host.textContent).toContain('No products yet')
  })
})

describe('on a phone', () => {
  // The scaled figures' size cap (clamp() with container units) is not parsed by jsdom; it was measured in Chromium
  // (Inventory-Stock-Position.md, Phone layout).
  const tiles = () => host.querySelector('[data-testid="summary-tiles"]')
  async function renderAt(width) {
    vi.stubGlobal('innerWidth', width)
    await render()
  }

  it('compact tiles, always two to a row, with the same six figures', async () => {
    await renderAt(320)
    expect(tiles().dataset.compact).toBe('true')
    expect(tiles().style.gridTemplateColumns).toBe('repeat(2, minmax(0, 1fr))')
    expect(tile('Total Products').style.padding).toBe('12px')
    expect(value('Total Stock Value (Cost Price)')).toBe('₦11,200')
    expect(value('Expected Profit Margin (%)')).toBe('33.33%')
  })

  it('a tablet or laptop keeps the full-size tiles', async () => {
    await renderAt(1024)
    expect(tiles().dataset.compact).toBeUndefined()
    expect(tiles().style.gridTemplateColumns).toBe('repeat(auto-fit, minmax(min(100%, 155px), 1fr))')
    expect(tile('Total Products').style.padding).toBe('18px')
  })
})
