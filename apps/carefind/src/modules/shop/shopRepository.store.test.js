// The reads behind a seller's store page (/store/:businessId): its products are what a customer can buy (Active, not
// restricted, not prescription, published on CareFind, in stock), even when the viewer is a member of the business
// and the tenant policy would also return its unpublished listings; whether it sells (is_ecommerce_vendor_approved);
// its website link (website_public_link), which never blocks the store.
import { vi } from 'vitest'
import { createShopRepository } from './shopRepository'

// A fake client that answers per table and per function, and records each table read's filters.
function fakeClient({ tables = {}, rpc = {} } = {}) {
  const reads = []
  const calls = []
  return {
    reads,
    calls,
    client: {
      from(table) {
        const read = { table, cols: '', eq: {}, in: {} }
        reads.push(read)
        const builder = {}
        for (const m of ['order', 'limit', 'maybeSingle']) builder[m] = () => builder
        builder.select = (c) => { read.cols = c; return builder }
        builder.eq = (k, v) => { read.eq[k] = v; return builder }
        builder.in = (k, v) => { read.in[k] = v; return builder }
        builder.then = (resolve) => {
          const t = tables[table]
          resolve(typeof t === 'function' ? t(read) : (t || { data: [], error: null }))
        }
        return builder
      },
      async rpc(name, args) {
        calls.push({ name, args })
        const r = rpc[name]
        return typeof r === 'function' ? r(args) : (r || { data: null, error: null })
      },
    },
  }
}

const BIZ = 'b1'
const listing = (id, over = {}) => ({ id, business_id: BIZ, product_id: `p-${id}`, status: 'Active', is_restricted: false, prescription_required: false, businesses: { id: BIZ, name: 'Kemi' }, ...over })
const product = (id, stock = 5) => ({ id: `p-${id}`, name: `Product ${id}`, stock })

describe('shopRepository.getStoreProducts', () => {
  const store = (listings, published, products) => fakeClient({
    tables: {
      ecommerce_products: { data: listings, error: null },
      product_publications: (read) => ({ data: published.filter((id) => read.in.ecommerce_product_id.includes(id)).map((id) => ({ ecommerce_product_id: id })), error: null }),
      carefind_products: { data: products, error: null },
      ecommerce_product_images: { data: [{ ecommerce_product_id: 'e1', url: 'https://cdn/e1.jpg', position: 0 }], error: null },
    },
  })

  it('reads this seller\'s Active, unrestricted listings and keeps only those published on CareFind', async () => {
    const f = store([listing('e1'), listing('e2'), listing('e3')], ['e1', 'e3'], [product('e1'), product('e2'), product('e3')])
    const rows = await createShopRepository(f.client).getStoreProducts(BIZ)
    expect(rows.map((r) => r.id)).toEqual(['e1', 'e3'])
    const catalogue = f.reads.find((r) => r.table === 'ecommerce_products')
    expect(catalogue.eq).toEqual({ business_id: BIZ, status: 'Active', is_restricted: false })
    expect(catalogue.cols).not.toMatch(/cost|supplier/)
    const pubs = f.reads.find((r) => r.table === 'product_publications')
    expect(pubs.eq).toEqual({ business_id: BIZ, channel: 'carefind', is_published: true })
    expect(pubs.in.ecommerce_product_id).toEqual(['e1', 'e2', 'e3'])
    expect(rows[0]).toMatchObject({ products: { name: 'Product e1' }, primary_image_url: 'https://cdn/e1.jpg' })
    expect(rows[1].primary_image_url).toBeNull()
  })

  it('leaves out prescription listings, sold-out products and products that are not public', async () => {
    const f = store(
      [listing('e1', { prescription_required: true }), listing('e2'), listing('e3'), listing('e4')],
      ['e1', 'e2', 'e3', 'e4'],
      [product('e1'), product('e2', 0), product('e3')], // e4 has no public product (carefind_products)
    )
    const rows = await createShopRepository(f.client).getStoreProducts(BIZ)
    expect(rows.map((r) => r.id)).toEqual(['e3'])
    expect(f.reads.find((r) => r.table === 'product_publications').in.ecommerce_product_id).toEqual(['e2', 'e3', 'e4'])
  })

  it('reads nothing more when the seller has no listings', async () => {
    const f = store([], [], [])
    expect(await createShopRepository(f.client).getStoreProducts(BIZ)).toEqual([])
    expect(f.reads.map((r) => r.table)).toEqual(['ecommerce_products'])
  })

  it('passes a read failure on, so the page can offer a retry', async () => {
    const f = fakeClient({ tables: { ecommerce_products: { data: null, error: { code: '42501', message: 'permission denied' } } } })
    await expect(createShopRepository(f.client).getStoreProducts(BIZ)).rejects.toMatchObject({ code: '42501' })
    const g = fakeClient({ tables: { ecommerce_products: { data: [listing('e1')], error: null }, product_publications: { data: null, error: { code: '500', message: 'boom' } } } })
    await expect(createShopRepository(g.client).getStoreProducts(BIZ)).rejects.toMatchObject({ message: 'boom' })
  })
})

describe('shopRepository.getStoreStatus and isStoreOpen', () => {
  it('asks whether the store is approved and reads the website link', async () => {
    const f = fakeClient({ rpc: {
      is_ecommerce_vendor_approved: { data: true, error: null },
      website_public_link: { data: { slug: 'kemi', path: '/site/kemi', custom_domain: null }, error: null },
    } })
    const repo = createShopRepository(f.client)
    expect(await repo.getStoreStatus(BIZ)).toEqual({ approved: true, website: { slug: 'kemi', path: '/site/kemi', custom_domain: null } })
    expect(f.calls).toEqual([
      { name: 'is_ecommerce_vendor_approved', args: { p_business_id: BIZ } },
      { name: 'website_public_link', args: { p_business_id: BIZ } },
    ])
    expect(await repo.isStoreOpen(BIZ)).toBe(true)
  })

  it('opens the store without a website link when the link cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const linkError of [{ code: 'PGRST202', message: 'Could not find the function' }, { code: '500', message: 'boom' }]) {
      const f = fakeClient({ rpc: { is_ecommerce_vendor_approved: { data: true, error: null }, website_public_link: { data: null, error: linkError } } })
      expect(await createShopRepository(f.client).getStoreStatus(BIZ)).toEqual({ approved: true, website: null })
    }
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls[0][0]).toMatch(/carehub_20270409 not applied/)
    warn.mockRestore()
  })

  it('anything but a yes is not approved; a failed check is passed on', async () => {
    const no = fakeClient({ rpc: { is_ecommerce_vendor_approved: { data: null, error: null } } })
    expect(await createShopRepository(no.client).isStoreOpen(BIZ)).toBe(false)
    const broken = fakeClient({ rpc: { is_ecommerce_vendor_approved: { data: null, error: { message: 'offline' } } } })
    await expect(createShopRepository(broken.client).getStoreStatus(BIZ)).rejects.toMatchObject({ message: 'offline' })
  })
})
