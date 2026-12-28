// The company answer shown on the product form is the answer that is saved.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const repo = vi.hoisted(() => ({}))
vi.mock('./repositories', async (orig) => ({ ...(await orig()), adrReportRepository: repo }))
import AdrReportPage from './AdrReportPage'

const PRODUCT = '22222222-2222-4222-8222-222222222222'
const COMPANY = '33333333-3333-4333-8333-333333333333'
let routes
beforeEach(() => {
  routes = []
  Object.assign(repo, {
    getReportWithDetails: vi.fn(async () => ({ report_id: 'r1', business_id: 'b1', status: 'draft', module_type: 'community_pharmacy', created_at: '2026-12-28T00:00:00Z' })),
    getReportEvents: vi.fn(async () => []),
    getProductRoutes: vi.fn(async () => routes),
    getRouteDelivery: vi.fn(async () => ({ byRoute: {} })),
    searchEligibleCompanies: vi.fn(async () => [{ business_id: COMPANY, business_name: 'Acme Pharma Ltd' }]),
    getRouteCompanyNames: vi.fn(async () => ({})),
    addProduct: vi.fn(async (_r, p) => [{ ...p, product_id: PRODUCT }]),
    updateProduct: vi.fn(async () => []),
    createProductRoute: vi.fn(async (x) => {
      routes = [{ route_id: 'rt', product_id: PRODUCT, selection_kind: x.kind, responsible_business_id: x.businessId, candidate_name: x.candidateName, status: 'pending' }]
      return { route_id: 'rt', status: 'pending' }
    }),
  })
})
let root, host
afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove() })

const settle = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const button = (text) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === text)
const click = async (el) => { await act(async () => { el.click() }); await settle() }

async function openReport() {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(<MemoryRouter><AdrReportPage reportId="r1" /></MemoryRouter>) })
  await settle()
}
async function openProductForm() {
  await openReport()
  await click(button('Add product'))
  const brand = host.querySelector('input[placeholder="e.g. Ampiclox"]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(brand, 'Ampiclox')
    brand.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('Company Responsible for Marketing the Product', () => {
  it('saves the preselected "I don’t know" when the reporter leaves it untouched, once', async () => {
    await openProductForm()
    expect(host.textContent).toContain('Company Responsible for Marketing the Product')
    await click(button('Save product'))
    expect(repo.createProductRoute).toHaveBeenCalledTimes(1)
    expect(repo.createProductRoute.mock.calls[0][0]).toMatchObject({ productId: PRODUCT, kind: 'unknown' })
    await click(button('Edit'))
    await click(button('Save product'))
    expect(repo.updateProduct).toHaveBeenCalledTimes(1)
    expect(repo.createProductRoute).toHaveBeenCalledTimes(1)
  })

  it('keeps the form open while a company answer is unfinished, then saves the chosen company', async () => {
    await openProductForm()
    const radio = [...host.querySelectorAll('label')].find((l) => l.textContent.startsWith('Select the company')).querySelector('input')
    await click(radio)
    await click(button('Save product'))
    expect(host.textContent).toContain('Choose the company from the list')
    expect(repo.addProduct).not.toHaveBeenCalled()
    await settle(300) // the search waits for a pause in typing
    await click(button('Acme Pharma Ltd'))
    await click(button('Save product'))
    expect(repo.createProductRoute.mock.calls[0][0]).toMatchObject({ kind: 'verified', businessId: COMPANY })
  })

  async function chooseAcme() {
    await click([...host.querySelectorAll('label')].find((l) => l.textContent.startsWith('Select the company')).querySelector('input'))
    await settle(300)
    await click(button('Acme Pharma Ltd'))
  }

  it('retries a failed company save on the product already saved, and never adds the product twice', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const save = repo.createProductRoute.getMockImplementation()
    repo.createProductRoute.mockImplementationOnce(async () => { throw new Error('network down') })
    await openProductForm()
    await chooseAcme()
    await click(button('Save product'))
    expect(repo.addProduct).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('The product is saved, but its company is not')
    // The form stays open on that product, with the company still chosen.
    expect(host.querySelector('input[placeholder="e.g. Ampiclox"]').value).toBe('Ampiclox')
    expect(host.textContent).toContain('Select the company: Acme Pharma Ltd')

    repo.createProductRoute.mockImplementation(save)
    await click(button('Save product'))
    expect(repo.addProduct).toHaveBeenCalledTimes(1)
    expect(repo.updateProduct).toHaveBeenCalledTimes(1)
    expect(repo.updateProduct.mock.calls[0][0]).toBe(PRODUCT)
    expect(repo.createProductRoute.mock.calls.map(([x]) => [x.productId, x.businessId])).toEqual([[PRODUCT, COMPANY], [PRODUCT, COMPANY]])
    expect(button('Save product')).toBeUndefined()
    expect(host.textContent).toContain('Acme Pharma Ltd (will be sent when you submit)')
    warn.mockRestore()
  })

  it('a second click while saving adds nothing', async () => {
    let finish
    repo.addProduct.mockImplementation((_r, p) => new Promise((r) => { finish = () => r([{ ...p, product_id: PRODUCT }]) }))
    await openProductForm()
    const b = button('Save product')
    await act(async () => { b.click(); b.click() })
    await act(async () => { finish() })
    await settle()
    expect(repo.addProduct).toHaveBeenCalledTimes(1)
    expect(repo.createProductRoute).toHaveBeenCalledTimes(1)
  })

  const savedProduct = () => repo.getReportWithDetails.mockResolvedValue({ report_id: 'r1', business_id: 'b1', status: 'draft', module_type: 'community_pharmacy', created_at: '2026-12-28T00:00:00Z',
    adr_products: [{ product_id: PRODUCT, product_brand_name: 'Ampiclox' }] })

  it('names a saved company that is not in the search list', async () => {
    savedProduct()
    routes = [{ route_id: 'rt', product_id: PRODUCT, selection_kind: 'verified', responsible_business_id: '44444444-4444-4444-8444-444444444444', status: 'pending' }]
    repo.getRouteCompanyNames.mockResolvedValue({ '44444444-4444-4444-8444-444444444444': 'Zed Distribution' })
    await openReport()
    expect(repo.getRouteCompanyNames).toHaveBeenCalledWith('r1')
    expect(host.textContent).toContain('Zed Distribution (will be sent when you submit)')
    await click(button('Edit'))
    expect(host.textContent).toContain('Select the company: Zed Distribution')
  })

  it('never replaces a saved company it could not read with "I don’t know"', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    savedProduct()
    repo.getProductRoutes.mockRejectedValue(new Error('offline'))
    await openReport()
    await click(button('Edit'))
    await click(button('Save product'))
    expect(repo.updateProduct).toHaveBeenCalledTimes(1)
    expect(repo.createProductRoute).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('reopens a company entered by hand with its name, and "I don’t know" as such', async () => {
    savedProduct()
    routes = [{ route_id: 'rt', product_id: PRODUCT, selection_kind: 'unverified_candidate', candidate_name: 'Acme  Pharm (Nig.)', status: 'pending' }]
    await openReport()
    expect(host.textContent).toContain('awaiting recipient verification, not sent to any company')
    await click(button('Edit'))
    expect(host.querySelector('input[placeholder="Type the name exactly as printed"]').value).toBe('Acme  Pharm (Nig.)')
    expect(repo.createProductRoute).not.toHaveBeenCalled()
  })

  it('says when a draft product has no saved company', async () => {
    savedProduct()
    await openReport()
    expect(host.textContent).toContain('Company not saved yet')
  })
})
