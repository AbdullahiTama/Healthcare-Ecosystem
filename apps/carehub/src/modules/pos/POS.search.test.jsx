// The POS product search stays instant on a large catalogue: the box updates
// on every key press and the grid draws only a page of cards. Staff reported
// the search freezing when deleting the last letters of a product name, when
// almost the whole catalogue matched again and every card was drawn at once.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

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

import POS, { GRID_PAGE } from './POS.jsx'

// The sale in progress is kept in localStorage (posDraft.js); each test starts with an empty till.
beforeEach(() => { localStorage.clear() })

const CATALOGUE = Array.from({ length: 2000 }, (_, i) => ({
  id: 'p' + i, name: `Paracetamol ${String(i).padStart(4, '0')} tabs`, cat: 'OTC', category: 'OTC', price: 100 + i, stock: 10,
}))
CATALOGUE.push({ id: 'amox', name: 'Amoxicillin 500mg', cat: 'Rx', category: 'Rx', price: 1200, stock: 5 })

let unmount
afterEach(async () => { if (unmount) await unmount(); unmount = null })

async function renderPOS() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(<MemoryRouter><POS brand={{ id: 'b' }} products={CATALOGUE} setProducts={vi.fn()} role='Owner' perms={{}} /></MemoryRouter>)
  })
  unmount = async () => { await act(async () => root.unmount()); host.remove() }
  return host
}
const input = (host) => host.querySelector('input[aria-label="Search products"]')
const cards = (host) => [...host.querySelectorAll('button[aria-label^="Add "]')]
async function type(host, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input(host), value)
    input(host).dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('POS search on a large catalogue', () => {
  it('draws one page of cards, not the whole catalogue, and offers more', async () => {
    const host = await renderPOS()
    expect(cards(host)).toHaveLength(GRID_PAGE)
    expect(host.textContent).toContain(`Showing ${GRID_PAGE} of 2,001 products`)
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === `Show ${GRID_PAGE} more`).click() })
    expect(cards(host)).toHaveLength(GRID_PAGE * 2)
  })

  it('narrows as you type and widens again as you delete, never past one page', async () => {
    const host = await renderPOS()
    await type(host, 'amoxicillin')
    expect(input(host).value).toBe('amoxicillin')
    expect(cards(host).map((b) => b.getAttribute('aria-label'))).toEqual(['Add Amoxicillin 500mg'])
    // Deleting back letter by letter: the box follows every key, the grid stays bounded.
    for (const v of ['amoxicilli', 'amox', 'a', '']) {
      await type(host, v)
      expect(input(host).value).toBe(v)
      expect(cards(host).length).toBeLessThanOrEqual(GRID_PAGE)
    }
    expect(cards(host)).toHaveLength(GRID_PAGE)
  })

  it('finds words in any order', async () => {
    const host = await renderPOS()
    await type(host, '0042 paracetamol')
    expect(cards(host).map((b) => b.getAttribute('aria-label'))).toEqual(['Add Paracetamol 0042 tabs'])
  })

  it('a new search starts again from the first page', async () => {
    const host = await renderPOS()
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === `Show ${GRID_PAGE} more`).click() })
    await type(host, 'para')
    expect(cards(host)).toHaveLength(GRID_PAGE)
  })

  it('adding a product still works from the paged grid, and the card shows the quantity', async () => {
    const host = await renderPOS()
    await type(host, 'amoxicillin')
    await act(async () => { cards(host)[0].click() })
    await type(host, 'amoxicillin')
    await act(async () => { cards(host)[0].click() })
    await type(host, 'amoxicillin')
    expect(cards(host)[0].getAttribute('aria-label')).toBe('Add Amoxicillin 500mg (2 in sale)')
  })
})

// Cashiers had to delete the search text by hand after every pick before looking up the next item.
describe('POS search clears after a product is picked', () => {
  afterEach(() => { delete window.matchMedia })
  const pointer = (fine) => { window.matchMedia = vi.fn((q) => ({ matches: q === '(pointer: fine)' ? fine : false })) }

  // Owner review 2026-12-01: the box clears, but the results stay exactly as they were until another search, so
  // several products from one search can be added one after another.
  it('clears the box but keeps the results on screen once the product is in the sale', async () => {
    const host = await renderPOS()
    await type(host, '004')
    const before = cards(host).map((b) => b.getAttribute('aria-label'))
    expect(before.length).toBeGreaterThan(3)
    expect(before.length).toBeLessThan(GRID_PAGE)
    await act(async () => { cards(host)[3].click() })
    expect(input(host).value).toBe('')
    const after = cards(host).map((b) => b.getAttribute('aria-label').replace(/ \(\d+ in sale\)$/, ''))
    expect(after).toEqual(before)
    expect(cards(host)[3].getAttribute('aria-label')).toBe(before[3] + ' (1 in sale)')
    expect(host.textContent).toContain('Showing results for "004"')
    expect(host.textContent).not.toContain('of 2,001 products')
  })

  it('adds the next product from the same results, and the box stays clear', async () => {
    const host = await renderPOS()
    await type(host, '004')
    const before = cards(host).map((b) => b.getAttribute('aria-label'))
    await act(async () => { cards(host)[0].click() })
    await act(async () => { cards(host)[1].click() })
    expect(input(host).value).toBe('')
    expect(cards(host)[0].getAttribute('aria-label')).toBe(before[0] + ' (1 in sale)')
    expect(cards(host)[1].getAttribute('aria-label')).toBe(before[1] + ' (1 in sale)')
    expect(cards(host)).toHaveLength(before.length)
  })

  it('a new search replaces the kept results', async () => {
    const host = await renderPOS()
    await type(host, '004')
    await act(async () => { cards(host)[0].click() })
    await type(host, 'amox')
    expect(cards(host).map((b) => b.getAttribute('aria-label'))).toEqual(['Add Amoxicillin 500mg'])
    expect(host.textContent).not.toContain('Showing results for')
  })

  it('"Show all products" brings the full list back', async () => {
    const host = await renderPOS()
    await type(host, 'amoxicillin')
    await act(async () => { cards(host)[0].click() })
    const showAll = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show all products')
    await act(async () => { showAll.click() })
    expect(cards(host)).toHaveLength(GRID_PAGE)
    expect(host.textContent).toContain('Showing ' + GRID_PAGE + ' of 2,001 products')
    expect(host.textContent).not.toContain('Showing results for')
  })

  it('keeps the text when the add is refused (stock limit), so the product stays on screen', async () => {
    const host = await renderPOS()
    await type(host, 'amoxicillin')
    for (let i = 0; i < 5; i++) {
      await act(async () => { cards(host)[0].click() })
      await type(host, 'amoxicillin')
    }
    await act(async () => { cards(host)[0].click() })
    expect(input(host).value).toBe('amoxicillin')
    expect(cards(host)[0].getAttribute('aria-label')).toBe('Add Amoxicillin 500mg (5 in sale)')
  })

  it('puts focus back in the search box with a mouse or keyboard, ready for the next item', async () => {
    pointer(true)
    const host = await renderPOS()
    await type(host, 'amoxicillin')
    await act(async () => { cards(host)[0].click() })
    expect(document.activeElement).toBe(input(host))
  })

  it('does not focus the search box on a touch screen (no on-screen keyboard over the grid)', async () => {
    pointer(false)
    const host = await renderPOS()
    await type(host, 'amoxicillin')
    const card = cards(host)[0]
    card.focus()
    await act(async () => { card.click() })
    expect(input(host).value).toBe('')
    expect(document.activeElement).not.toBe(input(host))
  })
})

// The product card itself is clickable, not only its Add button.
describe('POS product cards are clickable', () => {
  const cardEls = (host) => [...host.querySelectorAll('[data-testid="pos-product-card"]')]

  it('clicking the card adds the product and clears the box, keeping the results', async () => {
    const host = await renderPOS()
    await type(host, 'amoxicillin')
    await act(async () => { cardEls(host)[0].click() })
    expect(cards(host)[0].getAttribute('aria-label')).toBe('Add Amoxicillin 500mg (1 in sale)')
    expect(input(host).value).toBe('')
    expect(cardEls(host)).toHaveLength(1)
  })

  it('the Add button inside the card adds exactly one unit (no double add)', async () => {
    const host = await renderPOS()
    await type(host, 'amoxicillin')
    await act(async () => { cards(host)[0].click() })
    expect(cards(host)[0].getAttribute('aria-label')).toBe('Add Amoxicillin 500mg (1 in sale)')
  })
})
