// Pharmacy feedback 2026-12, items 4 and 5.
// 4. Inventory opened on stat cards, a long "running low" list and every category as a chip before the search box:
//    users scrolled to reach search. Now the search box comes first and filters sit behind "Filters". Since
//    2026-12-06 (Inventory-Stock-Position.md) the six stock-position figures sit straight under the search box, always
//    visible, and the four stock alerts (running low, out of stock, expired, expiring soon) are chosen under Filters.
// 5. On laptops Edit / Delete were off the right edge (14 columns). Now related values share columns and the Actions
//    column is pinned to the right edge of the table.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../services/supabase', () => ({ sbFetch: vi.fn(async () => []), cacheData: vi.fn(), getCached: vi.fn(() => null) }))

import Inventory from './Inventory.jsx'

const lows = Array.from({ length: 11 }, (_, i) => ({ id: 'l' + i, name: 'Low item ' + i, category: 'Medicines', price: 100, stock: 1, reorder_level: 5 }))
const PRODUCTS = [
  { id: 'a', name: 'Amoxil 500', generic_name: 'Amoxicillin', shelf_label: 'A-03', category: 'Antibiotics', price: 1500, wholesale_price: 1200, cost_price: 800, stock: 40, reorder_level: 5, barcode: '6151234567890', updated_at: '2025-12-05T23:30:00Z' },
  { id: 'q', name: 'Held syrup', category: 'Medicines', price: 700, cost_price: 300, stock: 6, reorder_level: 2, is_quarantined: true, updated_at: new Date().toISOString() },
  { id: 'b', name: 'Ferrous tonic', category: 'Blood tonics', price: 900, stock: 0, reorder_level: 2 },
  ...lows,
]
const OWNER = { canEditPrice: true, canEditStock: true, canAddProducts: true, canDelete: true, canViewCostPrice: true }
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
  it('the search box comes first, then the six figures (no "Show summary" to open), then the list', async () => {
    await render()
    const box = search()
    const heading = [...host.querySelectorAll('h2')].find(h => h.textContent === 'Stock position')
    const table = host.querySelector('table')
    expect(box.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(heading.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(button('Show summary')).toBeUndefined()
    for (const label of ['Total Products', 'Total Stock Quantity', 'Total Stock Value (Cost Price)', 'Potential Sales Value', 'Expected Gross Profit', 'Expected Profit Margin (%)']) {
      expect(host.textContent).toContain(label)
    }
    // No category chips crowding the list, and no alert line outside Filters.
    expect(button('Blood tonics')).toBeUndefined()
    expect(host.textContent).not.toContain('running low')
  })

  it('puts the cursor in the search box on a computer, not on a phone', async () => {
    await render({ pointerFine: true })
    expect(document.activeElement).toBe(search())
    await act(async () => root.unmount()); root = createRoot(host)
    await render({ pointerFine: false })
    expect(document.activeElement).not.toBe(search())
  })

  it('Filters: closed by default; category and the four stock alerts inside, each with its count', async () => {
    await render()
    const toggle = button('Filters')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('[aria-pressed][aria-label^="Running low"]')).toBeNull()
    await click(toggle)
    const panel = document.getElementById(toggle.getAttribute('aria-controls'))
    const [cat] = panel.querySelectorAll('select')
    expect([...cat.options].map(o => o.textContent)).toEqual(expect.arrayContaining(['All categories', 'Antibiotics', 'Blood tonics']))
    expect(panel.querySelector(`label[for="${cat.id}"]`).textContent).toBe('Category')
    const alerts = [...panel.querySelectorAll('[role="group"] button[aria-pressed]')]
    expect(alerts.map(b => b.getAttribute('aria-label'))).toEqual([
      `Running low: ${lows.length} products`, 'Out of stock: 1 product', 'Expired: 0 products', 'Expiring within 60 days: 0 products',
    ])
    expect(alerts.every(b => b.getAttribute('aria-pressed') === 'false')).toBe(true)
  })

  it('selecting an alert filters the list, shows a removable chip, and counts in the Filters button', async () => {
    await render()
    await click(button('Filters'))
    const alert = (name) => host.querySelector(`button[aria-pressed][aria-label^="${name}:"]`)
    await click(alert('Running low'))
    expect(alert('Running low').getAttribute('aria-pressed')).toBe('true')
    expect(rowNames()).not.toContain('Amoxil 500')
    expect(rowNames()).toContain('Low item 0')
    expect(button('Filters (1)')).toBeTruthy()
    // A second alert widens the list: running low OR out of stock.
    await click(alert('Out of stock'))
    expect(rowNames()).toContain('Ferrous tonic')
    expect(rowNames()).toContain('Low item 0')
    expect(button('Filters (2)')).toBeTruthy()
    await click(host.querySelector('button[aria-label="Remove filter: Running low"]'))
    expect(rowNames()).toEqual(['Ferrous tonic'])
    await click(button('Clear filters'))
    expect(rowNames()).toContain('Amoxil 500')
  })

  it('category and an alert together: the alert counts follow the category', async () => {
    await render()
    const toggle = button('Filters')
    await click(toggle)
    const [cat] = document.getElementById(toggle.getAttribute('aria-controls')).querySelectorAll('select')
    await choose(cat, 'Blood tonics')
    expect(rowNames()).toEqual(['Ferrous tonic'])
    expect(host.querySelector('button[aria-pressed][aria-label^="Running low:"]').getAttribute('aria-label')).toBe('Running low: 0 products')
    expect(host.querySelector('button[aria-pressed][aria-label^="Out of stock:"]').getAttribute('aria-label')).toBe('Out of stock: 1 product')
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
    expect([...firstRowActions.querySelectorAll('button')].map(b => b.textContent.trim())).toEqual(['+ Stock', 'History', 'Edit', 'Delete'])   // History: Product Movement History (CAREHUB_PRODUCT_MOVEMENT_HISTORY.md)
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

describe('Inventory stock list details (Phase 4)', () => {
  it('each row carries SKU, reorder level, value at cost of sellable units and last update, within the same nine columns', async () => {
    await render()
    expect([...host.querySelectorAll('thead th')]).toHaveLength(9)
    const amox = [...host.querySelectorAll('tbody tr')].find(r => r.textContent.includes('Amoxil 500'))
    expect(amox.textContent).toContain('SKU 6151234567890')
    expect(amox.textContent).toContain('Reorder at 5')
    expect(amox.textContent).toContain('Value ₦32,000')          // 40 × ₦800
    expect(amox.textContent).toContain('Updated 6 Dec 2025')     // 23:30 UTC is the next day in Lagos; an earlier year is shown
    // Held (quarantined) stock is said in words and has no value: it cannot be sold.
    const held = [...host.querySelectorAll('tbody tr')].find(r => r.textContent.includes('Held syrup'))
    expect(held.textContent).toContain('On hold')
    expect(held.textContent).toMatch(/Updated \d{1,2} [A-Z][a-z]{2}(?! \d)/)  // this year: day and month only
    expect(held.textContent).not.toContain('Value ₦')
  })

  it('the header keeps the everyday actions in view and the occasional ones under "More"', async () => {
    await render()
    expect(host.querySelector('h2').textContent).toBe('Inventory')
    const more = host.querySelector('button[aria-label="More inventory actions"]')
    expect(more.getAttribute('aria-haspopup')).toBe('menu')
    await act(async () => { more.click() })
    expect([...host.querySelectorAll('[role="menuitem"]')].map(b => b.textContent)).toEqual(['Bulk price update', 'Default markups', 'Download CSV template', 'Recently deleted', 'Recently merged', 'Delete all & re-upload'])
    expect(document.activeElement.textContent).toBe('Bulk price update')
  })

  it('on a phone each product is a compact card: name, SKU, stock with its status in words, prices and the row actions', async () => {
    vi.stubGlobal('innerWidth', 390)
    await render()
    const cards = [...host.querySelectorAll('input[aria-label^="Select "]')].map(i => i.closest('div[style*="flex-direction: column"]'))
    const amox = cards.find(c => c.textContent.includes('Amoxil 500'))
    expect(host.querySelector('table')).toBeNull()
    expect(amox.textContent).toContain('Antibiotics · SKU 6151234567890 · Shelf A-03')
    expect(amox.textContent).toContain('In Stock')
    expect(amox.textContent).toContain('Price ₦1,500')
    expect(amox.textContent).toContain('Reorder at 5')
    expect(amox.querySelector('button[aria-label="Edit Amoxil 500"]')).not.toBeNull()
    expect(amox.querySelector('button[aria-label="Delete Amoxil 500"]')).not.toBeNull()
  })
})
