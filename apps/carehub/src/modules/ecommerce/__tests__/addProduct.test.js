import { describe, it, expect, vi } from 'vitest'
import { addProductProblems, addProductToStore, emptyNewProduct, listableProducts, newProductRow } from '../services/addProduct'
import { emptyListingForm, listingFormOf, listingPayload, listingProblems } from '../services/listing'

const quiet = { info: () => {}, error: () => {} }
const goodListing = { ...emptyListingForm(null), description: 'Paracetamol 500mg, 16 tablets', category: 'medicine' }
const rows = [
  { product: { id: 'p1', name: 'Paracetamol 500mg', generic_name: 'Acetaminophen', cat: 'Medicines', barcode: '111', stock: 20 }, ecommerce: null },
  { product: { id: 'p2', name: 'Vitamin C', cat: 'Supplements', stock: 0 }, ecommerce: { id: 'l2', status: 'Active' }, status: 'Active' },
]

function repos(overrides = {}) {
  return {
    products: { create: vi.fn(async (_b, row) => ({ id: 'new1', ...row })) },
    ecommerce: {
      upsertEcommerceProduct: vi.fn(async () => ({ id: 'l1' })),
      getEcommerceProduct: vi.fn(async () => ({ id: 'l1', status: 'Inactive' })),
      addImage: vi.fn(async () => ({ id: 'img' })),
      activate: vi.fn(async () => ({})),
      setPublication: vi.fn(async () => ({})),
      ...overrides,
    },
  }
}

describe('listing form rules', () => {
  it('needs a description of 10 characters and a category; a blank online price is allowed', () => {
    expect(listingProblems(emptyListingForm(null))).toEqual({ description: expect.any(String), category: expect.any(String) })
    expect(listingProblems({ ...goodListing, ecommerce_price: '' })).toEqual({})
    expect(listingProblems({ ...goodListing, ecommerce_price: '-1' }).ecommerce_price).toBeTruthy()
    expect(listingProblems({ ...goodListing, ecommerce_price: 'abc' }).ecommerce_price).toBeTruthy()
  })

  it('sends the online price in kobo, and null for "use the inventory price"', () => {
    expect(listingPayload({ ...goodListing, ecommerce_price: '1250.5' }).ecommerce_price_kobo).toBe(125050)
    expect(listingPayload({ ...goodListing, ecommerce_price: '' }).ecommerce_price_kobo).toBeNull()
  })

  it('reads an existing listing back into the form', () => {
    const form = listingFormOf({ description: 'x'.repeat(12), category: 'device', ecommerce_price_kobo: 50000, prescription_required: true }, { price: 300 })
    expect(form).toMatchObject({ category: 'device', ecommerce_price: '500', prescription_required: true })
    expect(listingFormOf(null, { price: 300 }).ecommerce_price).toBe('300')
  })
})

describe('choosing an inventory product', () => {
  it('searches by name, generic name or exact barcode and filters by category', () => {
    expect(listableProducts(rows, { search: 'acetamin' }).map((r) => r.product.id)).toEqual(['p1'])
    expect(listableProducts(rows, { search: '111' }).map((r) => r.product.id)).toEqual(['p1'])
    expect(listableProducts(rows, { category: 'Supplements' }).map((r) => r.product.id)).toEqual(['p2'])
  })

  it('marks a product that already has a listing, and refuses to list it twice', () => {
    const [, listed] = listableProducts(rows)
    expect(listed.alreadyListed).toBe(true)
    const problems = addProductProblems({ mode: 'inventory', form: emptyNewProduct(), listing: goodListing, existing: rows[1], channels: {}, activate: false })
    expect(problems.product).toMatch(/already has an online listing/)
  })

  it('asks for a product, and will not publish a listing that is not being activated', () => {
    expect(addProductProblems({ mode: 'inventory', listing: goodListing, existing: null, channels: {} }).product).toBeTruthy()
    const p = addProductProblems({ mode: 'inventory', listing: goodListing, existing: rows[0], channels: { carefind: true }, activate: false })
    expect(p.channels).toMatch(/Activate/)
    expect(addProductProblems({ mode: 'inventory', listing: goodListing, existing: rows[0], channels: { carefind: true }, activate: true })).toEqual({})
  })
})

describe('the inventory row of a new product', () => {
  const form = { ...emptyNewProduct(), name: ' Ibuprofen ', price: '800', cost_price: '500', stock: '12' }

  it('only records opening stock for someone allowed to set stock', () => {
    expect(newProductRow(form, { canEditStock: true, canSeeCost: true }).stock).toBe(12)
    expect(newProductRow(form, { canEditStock: false, canSeeCost: true }).stock).toBe(0)
  })

  it('drops the cost price for someone who may not see costs', () => {
    expect(newProductRow(form, { canEditStock: true, canSeeCost: true }).cost_price).toBe(500)
    expect(newProductRow(form, { canEditStock: true, canSeeCost: false })).not.toHaveProperty('cost_price')
  })

  it('names and prices the product the way Inventory does', () => {
    const row = newProductRow(form, { canEditStock: true, canSeeCost: false })
    expect(row).toMatchObject({ name: 'Ibuprofen', category: 'Medicines', price: 800, sale_type: 'retail' })
    expect(row).not.toHaveProperty('cat')
    expect(newProductRow({ ...form, cat: 'Services' }, { canEditStock: false }).stock).toBe(999)
  })

  it('reports a missing name', () => {
    expect(addProductProblems({ mode: 'new', form: emptyNewProduct(), listing: goodListing, channels: {} }).product).toBeTruthy()
  })
})

describe('adding the product', () => {
  it('lists an inventory product as a draft: nothing is activated or published by default', async () => {
    const r = repos()
    const res = await addProductToStore({ businessId: 'b1', mode: 'inventory', existing: rows[0], listing: goodListing, repos: r, log: quiet })
    expect(r.products.create).not.toHaveBeenCalled()
    expect(r.ecommerce.upsertEcommerceProduct).toHaveBeenCalledWith('b1', 'p1', expect.objectContaining({ description: goodListing.description, category: 'medicine' }))
    expect(r.ecommerce.activate).not.toHaveBeenCalled()
    expect(r.ecommerce.setPublication).not.toHaveBeenCalled()
    expect(res.ok).toBe(true)
  })

  it('creates the inventory product first, then the listing, photos, and only the chosen channels', async () => {
    const r = repos()
    const files = [{ name: 'a.jpg', type: 'image/jpeg' }, { name: 'b.png', type: 'image/png' }]
    const res = await addProductToStore({
      businessId: 'b1', mode: 'new', form: { ...emptyNewProduct(), name: 'Ibuprofen', stock: '5' }, listing: goodListing, files,
      activate: true, channels: { carefind: false, website: true }, perms: { canEditStock: true }, repos: r, log: quiet,
    })
    expect(r.products.create).toHaveBeenCalledWith('b1', expect.objectContaining({ name: 'Ibuprofen', stock: 5 }))
    expect(r.ecommerce.upsertEcommerceProduct).toHaveBeenCalledWith('b1', 'new1', expect.any(Object))
    expect(r.ecommerce.addImage).toHaveBeenCalledTimes(2)
    expect(r.ecommerce.activate).toHaveBeenCalledWith('b1', 'new1')
    expect(r.ecommerce.setPublication).toHaveBeenCalledTimes(1)
    expect(r.ecommerce.setPublication).toHaveBeenCalledWith('l1', 'website', true)
    expect(res.steps.map((s) => s.key)).toEqual(['product', 'listing', 'photos', 'activate', 'publish:website'])
  })

  it('stops before writing anything else when the inventory product is refused', async () => {
    const r = repos()
    r.products.create.mockRejectedValueOnce(new Error('You do not have permission to add products'))
    await expect(addProductToStore({ businessId: 'b1', mode: 'new', form: { ...emptyNewProduct(), name: 'X' }, listing: goodListing, repos: r, log: quiet }))
      .rejects.toThrow(/permission/)
    expect(r.ecommerce.upsertEcommerceProduct).not.toHaveBeenCalled()
  })

  it('reports a failed photo or a refused channel without hiding what was done', async () => {
    const r = repos({
      addImage: vi.fn().mockRejectedValueOnce(new Error('too large')).mockResolvedValueOnce({}),
      setPublication: vi.fn().mockRejectedValueOnce(new Error('Add at least one image')),
    })
    const res = await addProductToStore({
      businessId: 'b1', mode: 'inventory', existing: rows[0], listing: goodListing, files: [{ name: 'big.jpg', type: 'image/jpeg' }, { name: 'ok.jpg', type: 'image/jpeg' }],
      activate: true, channels: { carefind: true }, repos: r, log: quiet,
    })
    expect(res.ok).toBe(false)
    expect(res.steps.find((s) => s.key === 'photo')).toMatchObject({ ok: false, message: expect.stringMatching(/big\.jpg.*too large/) })
    expect(res.steps.find((s) => s.key === 'photos')).toMatchObject({ ok: true, message: '1 photo added.' })
    expect(res.steps.find((s) => s.key === 'publish:carefind')).toMatchObject({ ok: false })
  })

  it('does not publish when activation is refused', async () => {
    const r = repos({ activate: vi.fn().mockRejectedValueOnce(new Error('Add at least one image before activating')) })
    const res = await addProductToStore({ businessId: 'b1', mode: 'inventory', existing: rows[0], listing: goodListing, activate: true, channels: { carefind: true }, repos: r, log: quiet })
    expect(r.ecommerce.setPublication).not.toHaveBeenCalled()
    expect(res.steps.at(-1)).toMatchObject({ key: 'activate', ok: false })
  })
})
