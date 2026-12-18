// The Sell view's layout (owner programme, Phase 3): one compact toolbar with the less-used filters in a popover,
// product cards that say their stock in words and show their SKU and picture, the cart beside the products at about a
// third of the width, and on a phone the sale's total kept in view. Behaviour (adding, charging) is pinned elsewhere.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const screen = vi.hoisted(() => ({ mobile: false, finePointer: false }))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: screen.mobile, isTablet: false, isMobileOrTablet: screen.mobile }) }))
vi.mock('../../hooks/queries', () => ({
  useOpenSales: vi.fn(() => ({ data: [], isLoading: false })),
  useRecentSales: vi.fn(() => ({ data: [], isLoading: false, isError: false })),
  useSettings: vi.fn(() => ({ data: {} })),
  useClients: vi.fn(() => ({ data: [] })),
  useCreateClient: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useInvalidateSales: vi.fn(() => vi.fn()),
  useUpsertOpenSale: vi.fn(() => vi.fn()),
}))

import POS from './POS.jsx'

const CATALOGUE = [
  ...Array.from({ length: 6 }, (_, i) => ({ id: 'p' + i, name: `Paracetamol ${String(i).padStart(2, '0')} tabs`, cat: 'OTC', category: 'OTC', price: 100 + i, stock: 10, reorder_level: 2 })),
  { id: 'low', name: 'Amoxil 500mg', cat: 'Antibiotics', category: 'Antibiotics', price: 900, stock: 2, reorder_level: 5, barcode: '6151234567890' },
  { id: 'pic', name: 'Vitamin C', cat: 'OTC', category: 'OTC', price: 300, stock: 20, image_url: 'https://example.test/vitc.png' },
  { id: 'gone', name: 'Insulin pen', cat: 'Diabetes', category: 'Diabetes', price: 5000, stock: 0 },
]

let observers
class FakeResizeObserver {
  constructor(cb) { this.cb = cb; observers.push(this) }
  observe() {}
  disconnect() {}
}
const realRO = globalThis.ResizeObserver
const realMatchMedia = window.matchMedia
beforeEach(() => {
  localStorage.clear()
  observers = []
  screen.mobile = false
  screen.finePointer = false
  globalThis.ResizeObserver = FakeResizeObserver
  window.matchMedia = (q) => ({ matches: q === '(pointer: fine)' ? screen.finePointer : false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
})
let unmount
afterEach(async () => {
  if (unmount) await unmount()
  unmount = null
  globalThis.ResizeObserver = realRO
  window.matchMedia = realMatchMedia
})

// Rendered inside a stand-in for the shell's scrolling content area.
async function renderPOS({ areaHeight = 700 } = {}) {
  const area = document.createElement('div')
  area.style.overflowY = 'auto'
  Object.defineProperty(area, 'clientHeight', { get: () => areaHeight, configurable: true })
  document.body.appendChild(area)
  const root = createRoot(area)
  await act(async () => {
    root.render(<MemoryRouter><POS brand={{ id: 'b' }} products={CATALOGUE} setProducts={vi.fn()} role='Owner' perms={{}} showToast={vi.fn()} /></MemoryRouter>)
  })
  unmount = async () => { await act(async () => root.unmount()); area.remove() }
  return area
}
const input = (host) => host.querySelector('input[aria-label="Search products"]')
const tab = (host, name) => [...host.querySelectorAll('[role="tab"]')].find((t) => t.textContent.startsWith(name))
const click = async (el) => act(async () => { el.click() })

const cards = (host) => [...host.querySelectorAll('[data-testid="pos-product-card"]')]
const btn = (host, text) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text))
async function choose(select, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('POS toolbar', () => {
  it('puts the tabs, then search, then one row of categories, sort, filters and out of stock above the products', async () => {
    const host = await renderPOS()
    const tablist = host.querySelector('[role="tablist"]')
    const search = input(host)
    // Tabs come first, search after them (document order).
    expect(tablist.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const categories = host.querySelector('[role="group"][aria-label="Category"]')
    expect([...categories.querySelectorAll('button')].map((b) => b.textContent)).toEqual(expect.arrayContaining(['OTC', 'Antibiotics']))
    expect(categories.style.overflowX).toBe('auto')
    expect(host.querySelector('select[aria-label="Sort products"]')).not.toBeNull()
    expect(btn(host, 'Out of Stock (1)')).toBeTruthy()
    // Stock level and expiry are not on the toolbar until Filters is opened.
    expect(host.textContent).not.toContain('All stock levels')
  })

  it('opens the filters in a popover, applies them, counts them, and closes on Escape back to its button', async () => {
    const host = await renderPOS()
    const filters = btn(host, 'Filters')
    expect(filters.getAttribute('aria-expanded')).toBe('false')
    await click(filters)
    expect(filters.getAttribute('aria-expanded')).toBe('true')
    const panel = host.querySelector('#pos-more-filters')
    expect(panel.getAttribute('role')).toBe('group')
    const stock = [...panel.querySelectorAll('label')].find((l) => l.textContent.startsWith('Stock level')).querySelector('select')
    await choose(stock, 'low')
    expect(cards(host).map((c) => c.textContent)).toEqual([expect.stringContaining('Amoxil 500mg')])
    expect(filters.textContent).toContain('1')
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(host.querySelector('#pos-more-filters')).toBeNull()
    expect(document.activeElement).toBe(filters)
    // Clearing brings every product back.
    await click(filters)
    await click(btn(host, 'Clear filters'))
    expect(cards(host).length).toBeGreaterThan(1)
  })

  it('a click outside the popover closes it', async () => {
    const host = await renderPOS()
    await click(btn(host, 'Filters'))
    await act(async () => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(host.querySelector('#pos-more-filters')).toBeNull()
  })
})

describe('POS product cards', () => {
  it('say stock in words, show the SKU, and use the product picture with the icon as fallback', async () => {
    const host = await renderPOS()
    const amoxil = cards(host).find((c) => c.textContent.includes('Amoxil'))
    expect(amoxil.textContent).toContain('2 left · Low')
    expect(amoxil.textContent).toContain('SKU 6151234567890')
    const para = cards(host).find((c) => c.textContent.includes('Paracetamol 00'))
    expect(para.textContent).toContain('10 in stock')
    const vit = cards(host).find((c) => c.textContent.includes('Vitamin C'))
    const img = vit.querySelector('img')
    expect(img.getAttribute('alt')).toBe('')
    expect(img.getAttribute('loading')).toBe('lazy')
    await act(async () => { img.dispatchEvent(new Event('error')) })
    expect(vit.querySelector('img')).toBeNull()
    expect(vit.querySelector('svg')).not.toBeNull()
  })
})

describe('POS cart panel', () => {
  it('takes about a third of the width beside the products on a desktop', async () => {
    const host = await renderPOS()
    const panel = host.querySelector('section[data-testid="pos-cart-panel"]')
    // A named region: its heading is "Current Sale".
    expect(host.querySelector('#' + panel.getAttribute('aria-labelledby')).textContent).toMatch(/^Current Sale/)
    // 32% of the till, never narrower than 300px or wider than 420px.
    expect([panel.style.width, panel.style.minWidth, panel.style.maxWidth]).toEqual(['32%', '300px', '420px'])
    expect(host.querySelector('[data-testid="pos-mobile-total"]')).toBeNull()
  })

  it('on a phone keeps the sale total in a sticky bar that jumps to the cart', async () => {
    screen.mobile = true
    const host = await renderPOS()
    expect(host.querySelector('[data-testid="pos-mobile-total"]')).toBeNull()
    await click(host.querySelector('button[aria-label^="Add Paracetamol 01"]'))
    await click(host.querySelector('button[aria-label^="Add Paracetamol 01"]'))
    const bar = host.querySelector('[data-testid="pos-mobile-total"]')
    expect(bar.style.position).toBe('sticky')
    expect(bar.style.bottom).toBe('0px')
    expect(bar.textContent).toContain('2 items in this sale')
    expect(bar.textContent).toContain('₦202')
    await click(btn(bar, 'Review and pay'))
    expect(document.activeElement.textContent).toBe('Current Sale')
  })
})
