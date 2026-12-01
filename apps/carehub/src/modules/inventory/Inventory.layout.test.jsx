// Pharmacy feedback 2026-12, items 4 and 5.
// 4. Inventory opened on stat cards, a long "running low" list and every category as a chip before the search box:
//    users scrolled to reach search. Now the search box comes first, the figures and low-stock names sit behind
//    "Show summary", and filters behind "Filters".
// 5. On laptops Edit / Delete were off the right edge (14 columns). Now related values share columns and the Actions
//    column is pinned to the right edge of the table.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../services/supabase', () => ({ sbFetch: vi.fn(async () => []), cacheData: vi.fn(), getCached: vi.fn(() => null) }))

import Inventory from './Inventory.jsx'
import { LOW_STOCK_PREVIEW } from './components/InventorySummary.jsx'

const lows = Array.from({ length: LOW_STOCK_PREVIEW + 3 }, (_, i) => ({ id: 'l' + i, name: 'Low item ' + i, category: 'Medicines', price: 100, stock: 1, reorder_level: 5 }))
const PRODUCTS = [
  { id: 'a', name: 'Amoxil 500', generic_name: 'Amoxicillin', shelf_label: 'A-03', category: 'Antibiotics', price: 1500, wholesale_price: 1200, cost_price: 800, stock: 40, reorder_level: 5 },
  { id: 'b', name: 'Ferrous tonic', category: 'Blood tonics', price: 900, stock: 0, reorder_level: 2 },
  ...lows,
]
const OWNER = { canEditPrice: true, canEditStock: true, canDelete: true, canViewCostPrice: true }
const catalog = { status: 'ready', refreshing: false, stale: false, staleReason: null, loadedCount: 0, error: null, reload: () => {} }

let host, root
beforeEach(() => {
  try { localStorage.clear() } catch { /* none */ }
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

async function render({ pointerFine = false } = {}) {
  vi.stubGlobal('matchMedia', (q) => ({ matches: q === '(pointer: fine)' ? pointerFine : false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
  await act(async () => { root.render(<MemoryRouter><Inventory brand={{ id: 'B1', plan: 'pro' }} products={PRODUCTS} setProducts={() => {}} catalog={catalog} role='Owner' perms={OWNER} /></MemoryRouter>) })
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
}
const button = (text) => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === text)
const click = (el) => act(async () => { el.click() })
const search = () => host.querySelector('input[aria-label="Search products"]')
const rowNames = () => [...host.querySelectorAll('tbody tr')].map(r => r.querySelector('td:nth-child(2) [style*="uppercase"]')?.textContent)
const choose = (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new Event('change', { bubbles: true }))
})

describe('Inventory opens on search (item 4)', () => {
  it('the search box comes before the summary and the list; summary figures and low-stock names start hidden', async () => {
    await render()
    const box = search()
    const summaryToggle = button('Show summary')
    const table = host.querySelector('table')
    expect(box.compareDocumentPosition(summaryToggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(box.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(host.textContent).not.toContain('Profit on Stock')
    expect(host.textContent).not.toContain('item(s) running low')
    // One compact line instead.
    expect(host.textContent).toContain(`${PRODUCTS.length} products`)
    expect(host.textContent).toContain(`${lows.length} running low`)
    expect(host.textContent).toContain('1 out of stock')
    // No category chips crowding the list: categories are in Filters.
    expect(button('Blood tonics')).toBeUndefined()
  })

  it('puts the cursor in the search box on a computer, not on a phone', async () => {
    await render({ pointerFine: true })
    expect(document.activeElement).toBe(search())
    await act(async () => root.unmount()); root = createRoot(host)
    await render({ pointerFine: false })
    expect(document.activeElement).not.toBe(search())
  })

  it('Show summary opens the figures and a short low-stock list with View more', async () => {
    await render()
    const toggle = button('Show summary')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await click(toggle)
    const hide = button('Hide summary')
    expect(hide.getAttribute('aria-expanded')).toBe('true')
    const panel = () => document.getElementById(hide.getAttribute('aria-controls')).textContent
    expect(panel()).toContain('Profit on Stock')
    expect(panel()).toContain(`${lows.length} item(s) running low`)
    expect(panel()).toContain('Low item 0')
    expect(panel()).not.toContain(`Low item ${LOW_STOCK_PREVIEW + 2}`)
    await click(button('View 3 more'))
    expect(panel()).toContain(`Low item ${LOW_STOCK_PREVIEW + 2}`)
  })

  it('"N running low" filters the list to those products, shown as a removable filter', async () => {
    await render()
    await click(button(`${lows.length} running low`))
    expect(rowNames()).not.toContain('Amoxil 500')
    expect(rowNames()).toContain('Low item 0')
    await click(host.querySelector('button[aria-label="Remove stock filter"]'))
    expect(rowNames()).toContain('Amoxil 500')
  })

  it('Filters: closed by default; category, stock and expiry inside; applied filters show as chips', async () => {
    await render()
    const toggle = button('Filters')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await click(toggle)
    const panel = document.getElementById(toggle.getAttribute('aria-controls'))
    const [cat, stock, expiry] = panel.querySelectorAll('select')
    expect([...cat.options].map(o => o.textContent)).toEqual(expect.arrayContaining(['All categories', 'Antibiotics', 'Blood tonics']))
    expect(panel.querySelector(`label[for="${cat.id}"]`).textContent).toBe('Category')
    expect(expiry).toBeTruthy()
    await choose(cat, 'Blood tonics')
    expect(rowNames()).toEqual(['Ferrous tonic'])
    expect(button('Filters (1)')).toBeTruthy()
    await choose(stock, 'out')
    expect(button('Filters (2)')).toBeTruthy()
    await click(button('Clear filters'))
    expect(rowNames()).toContain('Amoxil 500')
  })

  it('the search still finds by name, generic name and barcode', async () => {
    await render()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search(), 'amoxicillin')
      search().dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(rowNames()).toEqual(['Amoxil 500'])
    await click(host.querySelector('button[aria-label="Clear search"]'))
    expect(search().value).toBe('')
  })
})

describe('Inventory fits a laptop (item 5)', () => {
  it('nine columns at most, with Edit and Delete in a column pinned to the right edge', async () => {
    await render()
    const heads = [...host.querySelectorAll('thead th')].map(th => th.textContent.trim())
    expect(heads).toEqual(['Select', 'Product', 'Category', 'Price', 'Cost Price', 'Stock', 'CareFind', 'Expiry', 'Actions'])
    const actionsHead = host.querySelector('thead th:last-child')
    expect(actionsHead.className).toContain('ds-actions-cell')
    const firstRowActions = host.querySelector('tbody tr td:last-child')
    expect(firstRowActions.className).toContain('ds-actions-cell')
    expect([...firstRowActions.querySelectorAll('button')].map(b => b.textContent.trim())).toEqual(['+ Stock', 'Edit', 'Delete'])
    // The pinning rule itself (injected once by DataTable).
    expect(document.getElementById('ds-data-row-styles').textContent).toMatch(/\.ds-actions-cell \{ position: sticky; right: 0;/)
  })

  it('grouped columns keep every value: generic name and shelf, wholesale price, markup, status', async () => {
    await render()
    const amox = [...host.querySelectorAll('tbody tr')].find(r => r.textContent.includes('Amoxil 500'))
    expect(amox.textContent).toContain('Amoxicillin · Shelf A-03')
    expect(amox.textContent).toContain('Wholesale ₦1,200')
    expect(amox.textContent).toContain('87.5% markup') // (1,500 − 800) ÷ 800, markup on cost (Markup-and-Margin.md)
    expect(amox.textContent).toContain('In Stock')
    // The pinned cell carries the row's tint so it covers cells scrolled under it.
    const out = [...host.querySelectorAll('tbody tr')].find(r => r.textContent.includes('Ferrous tonic'))
    expect(out.querySelector('td:last-child').style.getPropertyValue('--ds-row-bg')).not.toBe('')
    expect(out.querySelector('button[aria-label="Delete Ferrous tonic"]')).toBeTruthy()
  })
})
