// Stock Validation corrects selling and cost prices as well as quantities and expiry dates
// (carehub_20270221_stock_count_prices). Pharmacy feedback 2026-12: a wrong price found while counting had to be
// corrected product by product in Inventory.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
// The count is kept on the device as it is typed; each test starts without one.
beforeEach(() => localStorage.clear())

vi.mock('../../providers/AuthProvider', () => ({
  useAuth: vi.fn(() => ({ auth: { staff: { full_name: 'Ada Owner', id: 'user-1' } } })),
  AuthContext: { Provider: ({ children }) => children },
}))

import StockValidation, { buildValidationItems, priceChange, costChange, priceInputError, worksheetLine } from './StockValidation.jsx'
import StockHistory from './StockHistory.jsx'
import { stockValidationRepository, createStockValidationRepository, translateCountError } from './repositories/index.js'

const BRAND = { id: 'biz-1' }
const AMOX = { id: 'p1', name: 'Amoxicillin', stock: 20, price: 1200, cost_price: 800, cat: 'Antibiotics', expiry_date: '2027-01-31', tracking_mode: 'none' }
// A product loaded for someone who cannot see costs has no cost_price key at all (productColumns.js).
const VITC = { id: 'p2', name: 'Vitamin C', stock: 5, price: 500, cat: 'Supplements', expiry_date: null, tracking_mode: 'none' }

const OWNER = { role: 'Owner', perms: { canEditPrice: true, canViewCostPrice: true } }
const CASHIER = { role: 'Cashier', perms: { canEditPrice: false, canViewCostPrice: false } }
const PRICE_CLERK = { role: 'Price Clerk', perms: { canEditPrice: true, canViewCostPrice: false } }

function setValue(el, value) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

let saveSpy, loadProducts
beforeEach(() => {
  saveSpy = vi.spyOn(stockValidationRepository, 'saveSession').mockResolvedValue({ sessionId: 's1' })
  loadProducts = vi.fn()
})
afterEach(() => { saveSpy.mockRestore(); document.body.innerHTML = '' })

async function render(who = OWNER, products = [AMOX, VITC]) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  await act(async () => { createRoot(host).render(<StockValidation brand={BRAND} products={products} loadProducts={loadProducts} role={who.role} perms={who.perms} />) })
  return host
}
async function add(host, name) {
  const row = [...host.querySelectorAll('div')].find(d => d.style.cursor === 'pointer' && d.textContent.startsWith(name))
  await act(async () => { row.click() })
}
const sellInput = (host, name) => host.querySelector(`input[aria-label="Selling price for ${name}"]`)
const costInput = (host, name) => host.querySelector(`input[aria-label="Cost price for ${name}"]`)
async function openSummary(host) {
  await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent === 'Save Validation' && !b.closest('[role="dialog"]')).click() })
  return host.querySelector('[role="dialog"]')
}
async function saveCount(host) {
  const dialog = await openSummary(host)
  const text = dialog.textContent
  await act(async () => { [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Save Validation').click() })
  return text
}

describe('Stock Validation: prices', () => {
  it('shows the selling and cost price on the line, ready to correct, for the Owner', async () => {
    const host = await render()
    await add(host, 'Amoxicillin')
    expect(sellInput(host, 'Amoxicillin').value).toBe('1200')
    expect(sellInput(host, 'Amoxicillin').readOnly).toBe(false)
    expect(costInput(host, 'Amoxicillin').value).toBe('800')
    expect(host.querySelector('label[for="selling-price-0"]').textContent).toBe('Selling price (₦)')
  })

  it('saves a price-only correction with p_apply_prices, and says what the price was', async () => {
    const host = await render()
    await add(host, 'Amoxicillin')
    await act(async () => { setValue(sellInput(host, 'Amoxicillin'), '1350') })
    await act(async () => { setValue(costInput(host, 'Amoxicillin'), '850.50') })
    expect(host.textContent).toContain('Was ₦1,200')
    expect(host.textContent).toContain('Was ₦800')
    const summary = await saveCount(host)
    expect(summary).toContain('Prices updated1')
    expect(summary).toContain('Products adjusted1')
    const [, session, items, , , options] = saveSpy.mock.calls[0]
    expect(session.products_adjusted).toBe(1)
    expect(items).toEqual([expect.objectContaining({ product_id: 'p1', adjustment_qty: 0, new_price: 1350, new_cost_price: 850.5 })])
    expect(options).toEqual({ applyPrices: true })
    expect(loadProducts).toHaveBeenCalled()
  })

  it('a count without a price change does not ask for prices to be applied', async () => {
    const host = await render()
    await add(host, 'Amoxicillin')
    await act(async () => { setValue(host.querySelector('input[aria-label="Adjustment quantity for Amoxicillin"]'), '2') })
    await saveCount(host)
    const [, , items, , , options] = saveSpy.mock.calls[0]
    expect(items[0]).not.toHaveProperty('new_price')
    expect(items[0]).not.toHaveProperty('new_cost_price')
    expect(options).toEqual({ applyPrices: false })
  })

  it('a role without "Edit prices" sees the selling price read-only, and no cost', async () => {
    const host = await render(CASHIER)
    await add(host, 'Amoxicillin')
    expect(sellInput(host, 'Amoxicillin').readOnly).toBe(true)
    expect(costInput(host, 'Amoxicillin')).toBeNull()
    expect(host.textContent).toContain('Only roles allowed to edit prices can change them.')
  })

  it('"Edit prices" without "See cost prices": selling price editable, no cost field', async () => {
    const host = await render(PRICE_CLERK)
    await add(host, 'Amoxicillin')
    expect(sellInput(host, 'Amoxicillin').readOnly).toBe(false)
    expect(costInput(host, 'Amoxicillin')).toBeNull()
    await act(async () => { setValue(sellInput(host, 'Amoxicillin'), '1250') })
    await saveCount(host)
    expect(saveSpy.mock.calls[0][2][0]).toEqual(expect.objectContaining({ new_price: 1250 }))
    expect(saveSpy.mock.calls[0][2][0]).not.toHaveProperty('new_cost_price')
  })

  it('refuses to save an amount that is not a valid price, and says which product', async () => {
    const host = await render()
    await add(host, 'Amoxicillin')
    await act(async () => { setValue(sellInput(host, 'Amoxicillin'), '12.345') })
    expect(host.textContent).toContain('Enter an amount of 0 or more, with up to 2 decimals.')
    expect(sellInput(host, 'Amoxicillin').getAttribute('aria-invalid')).toBe('true')
    const dialog = await openSummary(host)
    await act(async () => { [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Save Validation').click() })
    expect(saveSpy).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Check the prices: Amoxicillin has an amount that is not valid.')
  })

  it('before the database update: says price changes are not available yet, nothing saved', async () => {
    saveSpy.mockRejectedValueOnce(new Error('Supabase error (404): Could not find the function public.save_stock_validation_session(p_apply_prices, p_business_id, ...) in the schema cache'))
    const host = await render()
    await add(host, 'Amoxicillin')
    await act(async () => { setValue(sellInput(host, 'Amoxicillin'), '1300') })
    await saveCount(host)
    expect(host.textContent).toContain('Changing prices in a stock count becomes available once the latest database update is applied.')
    expect(loadProducts).not.toHaveBeenCalled()
  })

  it('shows the server\'s refusal sentence for a price change it does not allow', async () => {
    saveSpy.mockRejectedValueOnce(translateCountError(new Error('Supabase error (403): PRICE_FORBIDDEN: You are not allowed to change prices, so the price of Amoxicillin cannot be changed in this count.')))
    const host = await render()
    await add(host, 'Amoxicillin')
    await act(async () => { setValue(sellInput(host, 'Amoxicillin'), '1300') })
    await saveCount(host)
    expect(host.textContent).toContain('You are not allowed to change prices, so the price of Amoxicillin cannot be changed in this count.')
  })
})

describe('price helpers', () => {
  it('a blank value or the current price is not a change; 0 is a price', () => {
    const line = worksheetLine(AMOX, { withCost: true })
    expect(priceChange(line)).toBeNull()
    expect(costChange(line)).toBeNull()
    expect(priceChange({ ...line, price: '' })).toBeNull()
    expect(priceChange({ ...line, price: '1200.00' })).toBeNull()
    expect(priceChange({ ...line, price: '0' })).toBe(0)
    expect(costChange({ ...line, costPrice: '799.99' })).toBe(799.99)
    // Without the cost on the line (no permission), a cost is never sent.
    expect(costChange(worksheetLine(AMOX))).toBeNull()
    expect(buildValidationItems([{ ...line, price: '1300' }])[0]).toEqual(expect.objectContaining({ new_price: 1300 }))
  })

  it('priceInputError accepts naira with up to 2 decimals', () => {
    for (const ok of ['', '0', '12', '12.5', '12.50', '1000000000']) expect(priceInputError(ok), ok).toBe('')
    for (const bad of ['-1', '12.345', 'abc', '1e5', '1000000001']) expect(priceInputError(bad), bad).not.toBe('')
  })
})

describe('repository: prices', () => {
  it('sends p_apply_prices only when asked, and normalises the amounts', async () => {
    const request = vi.fn().mockResolvedValue('s1')
    const repo = createStockValidationRepository(request)
    await repo.saveSession('biz-1', { user_name: 'A', products_checked: 1, products_adjusted: 1 },
      [{ product_id: 'p1', adjustment_qty: 0, new_price: '1350.5', new_cost_price: -3 }], null, 'k', { applyPrices: true })
    const body = JSON.parse(request.mock.calls[0][1].body)
    expect(body.p_apply_prices).toBe(true)
    expect(body.p_items[0].new_price).toBe(1350.5)
    expect(body.p_items[0]).not.toHaveProperty('new_cost_price')
    await repo.saveSession('biz-1', { user_name: 'A', products_checked: 1, products_adjusted: 1 }, [{ product_id: 'p1', adjustment_qty: 1 }], null, 'k2')
    expect(JSON.parse(request.mock.calls[1][1].body)).not.toHaveProperty('p_apply_prices')
  })

  it('PRICE_FORBIDDEN becomes its sentence', () => {
    const e = translateCountError(new Error('Supabase error (403): PRICE_FORBIDDEN: You are not allowed to see cost prices, so the cost price of X cannot be changed in this count.'))
    expect(e.code).toBe('PRICE_FORBIDDEN')
    expect(e.message).toBe('You are not allowed to see cost prices, so the cost price of X cannot be changed in this count.')
  })
})

describe('Stock History: prices', () => {
  it('shows a corrected selling price with what it was, and flags a cost correction without its value', async () => {
    const getById = vi.spyOn(stockValidationRepository, 'getSessionById').mockResolvedValue({
      id: 's1', user_name: 'Ada', created_at: '2026-12-01T10:00:00Z', products_checked: 1, products_adjusted: 1,
      items: [{ id: 'i1', product_name: 'Amoxicillin', previous_stock: 20, adjustment_qty: 0, adjustment_direction: '+', new_stock: 20,
        unit_price: 1200, previous_price: 1200, new_price: 1350, cost_price_changed: true }],
    })
    const getSessions = vi.spyOn(stockValidationRepository, 'getSessions').mockResolvedValue([
      { id: 's1', user_name: 'Ada', created_at: '2026-12-01T10:00:00Z', products_checked: 1, products_adjusted: 1, status: 'completed' }])
    const host = document.createElement('div')
    document.body.appendChild(host)
    await act(async () => { createRoot(host).render(<StockHistory brand={BRAND} />) })
    const open = [...host.querySelectorAll('button, [role="button"], tr, div')].find(el => el.onclick && el.textContent.includes('Ada'))
      || [...host.querySelectorAll('button')].find(b => /view/i.test(b.textContent))
    await act(async () => { open.click() })
    expect(host.textContent).toContain('₦1,350')
    expect(host.textContent).toContain('was ₦1,200')
    expect(host.textContent).toContain('Cost price updated')
    expect(host.textContent).not.toMatch(/₦850/)
    getById.mockRestore(); getSessions.mockRestore()
  })
})
