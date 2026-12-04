// The POS search bar stays on screen while products are added and the sale is
// charged (owner review; docs/architecture/POS-Search-Always-Visible.md).
//   * desktop: the Sell view is sized to the shell's visible content area, so
//     only the grid and the cart scroll and the search header never moves;
//   * phone: the search row is the till's first, sticky row, inset to clear
//     the shell's floating menu button;
//   * Held, Recent and Credit start their tabs right of that button, so Sell
//     (and its search) can always be reached;
//   * with a mouse or keyboard, search is focused when Sell appears.
// The layout itself is checked in a real browser (see the doc); these tests pin
// the structure and styles that produce it.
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

const CATALOGUE = Array.from({ length: 40 }, (_, i) => ({ id: 'p' + i, name: `Paracetamol ${String(i).padStart(2, '0')} tabs`, cat: 'OTC', category: 'OTC', price: 100 + i, stock: 10 }))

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

describe('POS search bar on a desktop', () => {
  it('sizes the till to the visible content area so the page itself never scrolls', async () => {
    const host = await renderPOS({ areaHeight: 640 })
    const root = input(host).closest('div[style*="overflow: hidden"][style*="flex-direction: row"]')
    expect(root.style.height).toBe('640px')
    // A banner appearing above the content shrinks the area: the till follows.
    Object.defineProperty(host, 'clientHeight', { get: () => 600, configurable: true })
    await act(async () => { observers.forEach((o) => o.cb([])) })
    expect(root.style.height).toBe('600px')
  })

  it('keeps search at the top of the products panel, with its shortcut hint', async () => {
    const host = await renderPOS()
    expect(host.querySelector('[data-testid="pos-search-bar"]')).toBeNull()
    expect(host.querySelectorAll('input[aria-label="Search products"]')).toHaveLength(1)
    expect(input(host).placeholder).toBe('Search products or scan...')
    expect(host.textContent).toContain('Ctrl+K')
  })

  it('focuses search when the till opens and when the cashier comes back to Sell', async () => {
    screen.finePointer = true
    const host = await renderPOS()
    expect(document.activeElement).toBe(input(host))
    await click(tab(host, 'Held'))
    expect(input(host)).toBeNull()
    await click(tab(host, 'Sell'))
    expect(document.activeElement).toBe(input(host))
  })

  it('stays focused on search after a product is added, ready for the next one', async () => {
    screen.finePointer = true
    const host = await renderPOS()
    await click(host.querySelector('button[aria-label^="Add Paracetamol 03"]'))
    expect(host.textContent).toContain('Paracetamol 03 tabs')
    expect(document.activeElement).toBe(input(host))
  })
})

describe('POS search bar on a phone', () => {
  beforeEach(() => { screen.mobile = true })

  it('is the first, sticky row of the till, clear of the menu button', async () => {
    const host = await renderPOS()
    const bar = host.querySelector('[data-testid="pos-search-bar"]')
    expect(bar).not.toBeNull()
    // One search box only (it moved; it was not copied).
    expect(host.querySelectorAll('input[aria-label="Search products"]')).toHaveLength(1)
    expect(bar.contains(input(host))).toBe(true)
    expect(bar.style.position).toBe('sticky')
    expect(bar.style.top).toBe('0px')
    // MOBILE_MENU_LEFT (12) + MOBILE_MENU_SIZE (44) + 8.
    expect(bar.style.paddingLeft).toBe('64px')
    // A direct child of the till root, so it stays pinned over the grid AND the cart below it.
    expect(bar.parentElement.firstElementChild).toBe(bar)
    const cartHeading = [...host.querySelectorAll('*')].find((el) => el.textContent === 'Current Sale')
    expect(bar.parentElement.contains(cartHeading)).toBe(true)
    // The till root must not clip or scroll, or sticky would stop working.
    expect(bar.parentElement.style.overflow).toBe('visible')
  })

  it('stays in place while products are added', async () => {
    const host = await renderPOS()
    for (const n of ['00', '01', '02']) await click(host.querySelector(`button[aria-label^="Add Paracetamol ${n}"]`))
    const bar = host.querySelector('[data-testid="pos-search-bar"]')
    expect(bar.style.position).toBe('sticky')
    expect(bar.contains(input(host))).toBe(true)
  })

  it('leaves the box room to type: short placeholder, no shortcut hint', async () => {
    const host = await renderPOS()
    expect(input(host).placeholder).toBe('Search or scan...')
    expect(host.textContent).not.toContain('Ctrl+K')
  })

  it('never moves focus by itself on a touch screen (no on-screen keyboard over the grid)', async () => {
    const host = await renderPOS()
    expect(document.activeElement).not.toBe(input(host))
  })

  it.each(['Held', 'Recent', 'Credit'])('starts the %s tabs right of the menu button, so Sell can be reached', async (name) => {
    const host = await renderPOS()
    await click(tab(host, name))
    const header = host.querySelector('[role="tablist"]').parentElement
    expect(header.style.paddingLeft).toBe('64px')
    await click(tab(host, 'Sell'))
    expect(input(host)).not.toBeNull()
  })
})
