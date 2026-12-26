// The till with packaging units (carehub_20270432): choosing a unit, its price, the stock limit and what is saved.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const createSale = vi.fn()
vi.mock('../../hooks/queries', () => ({
  useOpenSales: vi.fn(() => ({ data: [], isLoading: false })),
  useRecentSales: vi.fn(() => ({ data: [], isLoading: false, isError: false })),
  useSettings: vi.fn(() => ({ data: {} })),
  useClients: vi.fn(() => ({ data: [] })),
  useCreateClient: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useInvalidateSales: vi.fn(() => vi.fn()),
  useUpsertOpenSale: vi.fn(() => vi.fn()),
}))
vi.mock('./repositories', async (orig) => {
  const real = await orig()
  return { ...real, saleRepository: { ...real.saleRepository, create: (...a) => createSale(...a) } }
})

vi.mock('../inventory/repositories/productUnits', () => ({ productUnitRepository: { list: vi.fn() } }))
import { productUnitRepository } from '../inventory/repositories/productUnits'
import POS from './POS.jsx'

const U = (id, label, factor, over) => ({ id, product_id: 'cip', label, factor, base_label: 'Tablet', pack: '', is_base: factor === 1, ...over })
const UNITS = [U('t', 'Tablet', 1, { for_retail: true }), U('c', 'Card', 10, { pack: '10 Tablets per Card', for_retail: true, retail_price: 450 }),
  U('p', 'Pack', 20, { pack: '2 Cards per Pack; 10 Tablets per Card', for_wholesale: true, wholesale_price: 800 }), U('k', 'Carton', 1000, { for_purchase: true })]

const CATALOGUE = [
  { id: 'cip', name: 'Ciprotab', cat: 'Rx', category: 'Rx', price: 50, stock: 45 },
  { id: 'pan', name: 'Panadol', cat: 'Rx', category: 'Rx', price: 100, stock: 9 },
]

let unmount, root, host
beforeEach(() => { localStorage.clear(); createSale.mockReset().mockResolvedValue([{ id: 's1' }]); productUnitRepository.list.mockReset().mockResolvedValue({ available: true, units: UNITS, names: [] }) })
afterEach(async () => { if (unmount) await unmount(); unmount = null })

async function renderPOS(products = CATALOGUE) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root.render(<MemoryRouter><POS brand={{ id: 'b' }} products={products} setProducts={vi.fn()} role='Owner' perms={{}} /></MemoryRouter>)
  })
  unmount = async () => { await act(async () => root.unmount()); host.remove() }
  return host
}
const rerender = async (products) => {
  await act(async () => { root.render(<MemoryRouter><POS brand={{ id: 'b' }} products={products} setProducts={vi.fn()} role='Owner' perms={{}} /></MemoryRouter>) })
}
const click = async (el) => { await act(async () => { el.click() }) }
const add = (name) => click(host.querySelector(`button[aria-label^="Add ${name}"]`))
const qtyInput = (name) => host.querySelector(`input[aria-label="Quantity of ${name}"]`)
const type = async (input, value) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const text = () => host.textContent

const unit = () => host.querySelector('select[aria-label="Unit for Ciprotab"]')
const pick = (value) => act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(unit(), value); unit().dispatchEvent(new Event('change', { bubbles: true })) })
const total = () => host.querySelector('[data-testid="pos-line-total"]').textContent
const charge = async () => { await click([...host.querySelectorAll('button')].find((b) => /^(Charge|Complete|Pay)/.test(b.textContent.trim()))); await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }

describe('selling in packaging units', () => {
  it('offers only the units on sale, each at its own price, and saves stock units with what was sold', async () => {
    await renderPOS()
    await add('Ciprotab')
    expect([...unit().options].map((o) => o.textContent)).toEqual(['Tablet', 'Card', 'Pack'])
    await pick('p'); await type(qtyInput('Ciprotab'), '2')
    expect(total()).toContain('1,600')
    expect(text()).toContain('2 Cards per Pack; 10 Tablets per Card')
    await charge()
    const sale = createSale.mock.calls[0].find((a) => a?.items)
    expect(sale.total).toBe(1600)
    expect(JSON.parse(sale.items)[0]).toMatchObject({ id: 'cip', qty: 40, price: 40, unit: { id: 'p', label: 'Pack', qty: 2, factor: 20, price: 800 } })
    expect(text()).toContain('2 Packs')
  })
  it('never sells more whole units than are in stock', async () => {
    await renderPOS()
    await add('Ciprotab'); await pick('p'); await type(qtyInput('Ciprotab'), '5')
    expect(qtyInput('Ciprotab').value).toBe('2')
    expect(text()).toContain('Only 45 Tablets of Ciprotab in stock: up to 2 Packs.')
  })
  it('a product without units has no unit choice', async () => {
    await renderPOS()
    await add('Panadol')
    expect(host.querySelector('select[aria-label^="Unit for"]')).toBeNull()
  })
  it('when units cannot be loaded, the till still sells as before', async () => {
    productUnitRepository.list.mockRejectedValue(new Error('network'))
    await renderPOS()
    await add('Ciprotab')
    expect(unit()).toBeNull()
    expect(total()).toContain('50')
  })
})
