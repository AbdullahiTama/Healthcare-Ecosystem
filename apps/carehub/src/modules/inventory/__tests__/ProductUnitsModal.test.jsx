import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useState, act } from 'react'
import { createRoot } from 'react-dom/client'
import ProductUnitsModal from '../components/ProductUnitsModal'
import UnitQuantity from '../components/UnitQuantity'
import { createProductUnitRepository } from '../repositories/productUnits'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove() })
const render = (ui) => act(async () => { root.render(ui) })
// A field by its label (or aria-label), the n-th match.
const field = (label, n = 0) => {
  const hit = (t) => (label instanceof RegExp ? label.test(t) : t.replace(/[ *]+$/, '') === label)
  return [...document.querySelectorAll('input,select')].filter((el) => hit(el.getAttribute('aria-label') || el.closest('label')?.textContent.trim() || document.querySelector(`label[for="${el.id}"]`)?.textContent.trim() || ''))[n]
}
const type = (label, value, n) => act(async () => {
  const el = field(label, n)
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value)
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
})
const click = (text) => act(async () => { [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === text).click() })
const alertText = () => document.querySelector('[role="alert"]')?.textContent || ''

const product = { id: 'p1', name: 'Ciprotab', stock: 120 }
const open = async (over = {}) => {
  const repository = { save: vi.fn().mockResolvedValue([{ id: 'n1', label: 'Tablet' }]) }
  const p = { product, units: [], canEditPrice: true, showToast: vi.fn(), onSaved: vi.fn(), onClose: vi.fn(), repository, ...over }
  await render(<ProductUnitsModal {...p} />)
  return p
}

describe('units and packaging', () => {
  it('invents nothing, explains what is missing, and sends the packaging', async () => {
    const p = await open()
    await click('Save packaging')
    expect(alertText()).toMatch(/need attention/)
    expect(p.repository.save).not.toHaveBeenCalled()
    await type(/^Name/, 'Tablet')
    await click('Add a larger unit')
    await type(/^Name/, 'Card', 1)
    await type(/How many in one Card/, '10')
    await act(async () => { field('Retail', 1).click() })
    await type(/Retail price of one Card/, '450')
    expect(document.body.textContent).toContain('One Card = 10 Tablets')
    await click('Save packaging')
    expect(p.onSaved).toHaveBeenCalled()
    const [id, rows, opts] = p.repository.save.mock.calls[0]
    expect(id).toBe('p1')
    expect(rows[1]).toMatchObject({ label: 'Card', of: 'Tablet', count: 10, retail: true, retail_price: 450 })
    expect(opts).toEqual({ confirmBase: false, expected: [] })
  })
  it('asks what the stock is counted in, and saves only after a yes', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('Supabase error (400): CONFIRM_BASE: Ciprotab has 120 in stock.')).mockResolvedValueOnce([])
    const p = await open({ repository: { save } })
    await type(/^Name/, 'Tablet')
    await click('Save packaging')
    await click('Yes, that is right')
    expect(p.onSaved).toHaveBeenCalled()
    expect(save.mock.calls[1][2].confirmBase).toBe(true)
  })
  it('shows a refusal and stays open', async () => {
    const p = await open({ repository: { save: vi.fn().mockRejectedValue(new Error('Supabase error (400): The units of this product were changed on another screen.')) } })
    await type(/^Name/, 'Tablet')
    await click('Save packaging')
    expect(alertText()).toMatch(/another screen/)
    expect(p.onSaved).not.toHaveBeenCalled()
  })
})

describe('allowing part of a unit', () => {
  const units = [{ id: 'g', label: 'Gram', factor: 1, is_base: true, base_label: 'Gram' }, { id: 'k', label: 'Kilogram', factor: 1000, base_label: 'Gram', contains_label: 'Gram', contains_count: 1000, allow_part: false }]
  const box = () => field(/^Allow part of one/)
  it('is offered for larger units once the database takes it, and is saved', async () => {
    const save = vi.fn().mockResolvedValue([])
    await open({ units, repository: { save, takesParts: vi.fn().mockResolvedValue(true) } })
    expect([...document.querySelectorAll('input[type=checkbox]')].filter((b) => /^Allow part/.test(b.closest('label').textContent))).toHaveLength(1)
    await act(async () => { box().click() })
    await click('Save packaging')
    const rows = save.mock.calls[0][1]
    expect(rows.find((r) => r.label === 'Kilogram').part).toBe(true)
    expect(rows.find((r) => r.label === 'Gram').part).toBeFalsy()
  })
  it('is not offered before that, or when it cannot be told', async () => {
    await open({ units, repository: { save: vi.fn(), takesParts: vi.fn().mockResolvedValue(false) } })
    expect(box()).toBeUndefined()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await open({ units, repository: { save: vi.fn(), takesParts: vi.fn().mockRejectedValue(new Error('network down')) } })
    expect(box()).toBeUndefined()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
  it('the database is asked for the column; only its absence says no', async () => {
    const ask = (fn) => createProductUnitRepository(fn).takesParts()
    expect(await ask(vi.fn().mockResolvedValue([]))).toBe(true)
    expect(await ask(vi.fn().mockRejectedValue(new Error('Supabase error (400): column product_units.allow_part does not exist')))).toBe(false)
    await expect(ask(vi.fn().mockRejectedValue(new Error('network down')))).rejects.toThrow('network down')
  })
})

describe('a quantity in a unit', () => {
  const units = [{ id: 't', label: 'Tablet', factor: 1, is_base: true, base_label: 'Tablet', pack: '' }, { id: 'c', label: 'Card', factor: 10, base_label: 'Tablet', pack: '10 Tablets per Card' }]
  const Host = ({ list }) => { const [e, setE] = useState({ qty: '', unitId: '', loose: '' }); return <UnitQuantity label='Quantity' units={list} entry={e} onChange={setE} /> }
  it('shows what it comes to', async () => {
    await render(<Host list={units} />)
    await type('Unit for Quantity', 'c'); await type('Quantity', '3'); await type('and loose Tablet', '4')
    expect(host.textContent).toContain('= 34 Tablets')
  })
  it('takes part of a unit that allows it, and says when it cannot be', async () => {
    await render(<Host list={[units[0], { ...units[1], allow_part: true }]} />)
    await type('Unit for Quantity', 'c'); await type('Quantity', '2.5')
    expect(host.textContent).toContain('= 25 Tablets')
    await type('Quantity', '2.55')
    expect(host.textContent).toContain('comes to a whole number of Tablets')
  })
  it('is a plain field for a product without units', async () => {
    await render(<Host list={[]} />)
    expect(field('Unit for Quantity')).toBeUndefined()
  })
})

describe('the repository', () => {
  it('says units are unavailable when the database has no tables for them', async () => {
    const r = await createProductUnitRepository(vi.fn().mockRejectedValue(new Error('Supabase error (404): Could not find the table public.product_units in the schema cache'))).list('b1')
    expect(r).toEqual({ available: false, units: [], names: [] })
  })
  it('does not hide a real failure', async () => {
    await expect(createProductUnitRepository(vi.fn().mockRejectedValue(new Error('network down'))).list('b1')).rejects.toThrow('network down')
  })
})
