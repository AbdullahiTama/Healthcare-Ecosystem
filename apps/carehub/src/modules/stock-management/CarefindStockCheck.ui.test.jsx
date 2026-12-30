// The CareFind stock check prompt (CODE_AUDIT A147 follow-up): Stock Validation's banner, the CareFind Profile card,
// and Stock History's "No change" line for a product counted and found right.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
// The count is kept on the device as it is typed; each test starts without one.
beforeEach(() => localStorage.clear())

vi.mock('../../providers/AuthProvider', () => ({
  useAuth: vi.fn(() => ({ auth: { staff: { full_name: 'Ada Owner', id: 'user-1' } } })),
  AuthContext: { Provider: ({ children }) => children },
}))

import StockValidation from './StockValidation.jsx'
import StockHistory from './StockHistory.jsx'
import CarefindStockCheckCard, { STOCK_VALIDATION_PATH } from '../carefind/CarefindStockCheckCard.jsx'
import { stockValidationRepository } from './repositories/index.js'
import { carefindStockCheckRepository } from './carefindStockCheck.js'

const BRAND = { id: 'biz-1' }
const AMOX = { id: 'p1', name: 'Amoxicillin', stock: 20, price: 12, cat: 'Antibiotics', tracking_mode: 'none' }
const VITC = { id: 'p2', name: 'Vitamin C', stock: 5, price: 5, cat: 'Supplements', tracking_mode: 'none' }
const ORS = { id: 'p3', name: 'ORS sachets', stock: 9, price: 3, cat: 'Supplements', tracking_mode: 'none' }
const DUE = [{ id: 'p1', stock: 20, stock_checked_at: null }, { id: 'p2', stock: 5, stock_checked_at: '2026-10-01T00:00:00Z' }]

let saveSpy, listSpy, root, host
beforeEach(() => {
  saveSpy = vi.spyOn(stockValidationRepository, 'saveSession').mockResolvedValue({ sessionId: 's1' })
  listSpy = vi.spyOn(carefindStockCheckRepository, 'getListingsToCheck').mockResolvedValue(DUE)
})
afterEach(() => {
  act(() => root?.unmount())
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

async function mount(el) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(<MemoryRouter>{el}</MemoryRouter>) })
  return host
}
const button = (text) => [...host.querySelectorAll('button, a')].find((b) => b.textContent.trim() === text)
const lines = () => [...host.querySelectorAll('input[aria-label^="Adjustment quantity for "]')].map((i) => i.getAttribute('aria-label').replace('Adjustment quantity for ', ''))
async function saveCount() {
  await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'Save Validation' && !b.closest('[role="dialog"]')).click() })
  const dialog = host.querySelector('[role="dialog"]')
  await act(async () => { [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Save Validation').click() })
}

describe('Stock Validation: CareFind stock check prompt', () => {
  it('names how many listings need a check and why, and adds them to the count in one tap', async () => {
    await mount(<StockValidation brand={BRAND} products={[AMOX, VITC, ORS]} loadProducts={vi.fn()} />)
    expect(listSpy).toHaveBeenCalledWith('biz-1')
    const banner = host.querySelector('section[aria-labelledby="cf-check-title"]')
    expect(banner.querySelector('h3').textContent).toBe('2 products on CareFind need a stock check')
    expect(banner.textContent).toContain('Stock not confirmed')
    await act(async () => { button('Add them to this count').click() })
    expect(lines()).toEqual(['Amoxicillin', 'Vitamin C'])
    expect(banner.textContent).toContain('They are all on this count: save it to confirm them.')
    expect(button('Add them to this count')).toBeUndefined()
  })

  it('saving the count unchanged sends both lines (that is what confirms them) and checks CareFind again', async () => {
    await mount(<StockValidation brand={BRAND} products={[AMOX, VITC, ORS]} loadProducts={vi.fn()} />)
    await act(async () => { button('Add them to this count').click() })
    listSpy.mockResolvedValue([])
    await saveCount()
    const items = saveSpy.mock.calls[0][2]
    expect(items.map((i) => [i.product_id, i.adjustment_qty, i.new_stock])).toEqual([['p1', 0, 20], ['p2', 0, 5]])
    expect(listSpy).toHaveBeenCalledTimes(2)
    expect(host.querySelector('section[aria-labelledby="cf-check-title"]')).toBeNull()
  })

  it('adds only what is not on the count yet, and says how many', async () => {
    await mount(<StockValidation brand={BRAND} products={[AMOX, VITC, ORS]} loadProducts={vi.fn()} />)
    const row = [...host.querySelectorAll('div')].find((d) => d.style.cursor === 'pointer' && d.textContent.startsWith('Amoxicillin'))
    await act(async () => { row.click() })
    await act(async () => { button('Add 1 product to this count').click() })
    expect(lines()).toEqual(['Vitamin C', 'Amoxicillin']) // the newest on top
  })

  it('a listing that is not in this product list is counted in the total but cannot be added', async () => {
    listSpy.mockResolvedValue([...DUE, { id: 'gone', stock: 1, stock_checked_at: null }])
    await mount(<StockValidation brand={BRAND} products={[AMOX, VITC]} loadProducts={vi.fn()} />)
    expect(host.querySelector('#cf-check-title').textContent).toBe('3 products on CareFind need a stock check')
    expect(button('Add 2 products to this count')).toBeTruthy()
  })

  it('a long list is added 50 at a time, never-confirmed first, then the oldest', async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ id: 'x' + String(i).padStart(3, '0'), name: 'Item ' + String(i).padStart(3, '0'), stock: 2, price: 1, cat: 'Misc', tracking_mode: 'none' }))
    // x000 to x059 checked long ago (x000 oldest); x060 onward never confirmed.
    listSpy.mockResolvedValue(many.map((p, i) => ({ id: p.id, stock: 2, stock_checked_at: i < 60 ? new Date(Date.UTC(2026, 0, 1 + i)).toISOString() : null })))
    await mount(<StockValidation brand={BRAND} products={many} loadProducts={vi.fn()} />)
    expect(host.querySelector('#cf-check-title').textContent).toBe('120 products on CareFind need a stock check')
    expect(host.textContent).toContain('added 50 at a time')
    await act(async () => { button('Add the next 50 to this count').click() })
    expect(lines()).toHaveLength(50)
    expect(lines().every((n) => Number(n.slice(5)) >= 60)).toBe(true)
    await act(async () => { button('Add the next 50 to this count').click() })
    expect(lines()).toHaveLength(100)
    expect(lines()).toContain('Item 000')
    expect(lines()).toContain('Item 039')
    expect(lines()).not.toContain('Item 040')
    await act(async () => { button('Add 20 products to this count').click() })
    expect(lines()).toHaveLength(100) // 100 lines are shown at a time
    await act(async () => { button('Show more lines (100 of 120)').click() })
    expect(lines()).toHaveLength(120)
  })

  it('shows nothing when every listing is confirmed', async () => {
    listSpy.mockResolvedValue([])
    await mount(<StockValidation brand={BRAND} products={[AMOX]} loadProducts={vi.fn()} />)
    expect(host.querySelector('#cf-check-title')).toBeNull()
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it('a failed check says so, offers Try again, and leaves the count usable', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    listSpy.mockRejectedValueOnce(new Error('network'))
    await mount(<StockValidation brand={BRAND} products={[AMOX, VITC]} loadProducts={vi.fn()} />)
    expect(host.querySelector('[role="alert"]').textContent).toContain("couldn't check which CareFind listings")
    await act(async () => { button('Try again').click() })
    expect(host.querySelector('#cf-check-title').textContent).toBe('2 products on CareFind need a stock check')
  })

  it('says it is checking while the list loads', async () => {
    let resolve
    listSpy.mockReturnValue(new Promise((r) => { resolve = r }))
    await mount(<StockValidation brand={BRAND} products={[AMOX]} loadProducts={vi.fn()} />)
    expect(host.querySelector('[role="status"]').textContent).toContain('Checking which CareFind listings')
    await act(async () => { resolve([]) })
    expect(host.querySelector('[role="status"]')).toBeNull()
  })
})

describe('CareFind Profile: stock confirmation card', () => {
  it('names the count and links to Stock Validation', async () => {
    await mount(<CarefindStockCheckCard businessId='biz-1' />)
    expect(host.querySelector('h2').textContent).toBe('2 listed products need a stock check')
    expect(button('Count them in Stock Validation').getAttribute('href')).toBe(STOCK_VALIDATION_PATH)
  })
  it('without access to Stock Management: says who can do it, no link that would bounce', async () => {
    await mount(<CarefindStockCheckCard businessId='biz-1' canOpenStock={false} />)
    expect(button('Count them in Stock Validation')).toBeUndefined()
    expect(host.textContent).toContain('Ask someone who manages stock')
  })
  it('all confirmed, and a failure with Try again', async () => {
    listSpy.mockResolvedValue([])
    await mount(<CarefindStockCheckCard businessId='biz-1' />)
    expect(host.textContent).toContain('Every listed product with stock was confirmed in the last 7 days.')
    act(() => root.unmount()); document.body.innerHTML = ''
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    listSpy.mockRejectedValueOnce(new Error('down'))
    await mount(<CarefindStockCheckCard businessId='biz-1' />)
    expect(host.querySelector('[role="alert"]').textContent).toContain("couldn't check")
    expect(button('Try again')).toBeTruthy()
  })
})

describe('Stock History: a line counted and found right', () => {
  it('reads "No change" instead of +0', async () => {
    vi.spyOn(stockValidationRepository, 'getSessions').mockResolvedValue([
      { id: 's1', created_at: '2026-12-20T10:00:00Z', user_name: 'Ada', products_checked: 2, products_adjusted: 1, status: 'completed' },
    ])
    vi.spyOn(stockValidationRepository, 'getSessionById').mockResolvedValue({
      id: 's1', created_at: '2026-12-20T10:00:00Z', user_name: 'Ada', products_checked: 2, products_adjusted: 1, status: 'completed',
      items: [
        { id: 'i1', product_name: 'Amoxicillin', previous_stock: 20, adjustment_qty: 0, adjustment_direction: '+', new_stock: 20 },
        { id: 'i2', product_name: 'Vitamin C', previous_stock: 5, adjustment_qty: 2, adjustment_direction: '-', new_stock: 3 },
      ],
    })
    await mount(<StockHistory brand={BRAND} />)
    const open = [...host.querySelectorAll('button, [role="button"], tr, div')].find((el) => el.onclick && el.textContent.includes('Ada'))
      || [...host.querySelectorAll('button')].find((b) => /view|details/i.test(b.textContent))
    await act(async () => { open.click() })
    const text = host.textContent
    expect(text).toContain('No change')
    expect(text).toContain('-2')
    expect(text).not.toContain('+0')
  })
})
