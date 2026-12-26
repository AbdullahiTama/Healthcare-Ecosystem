// @vitest-environment node
// carehub_20270414_website_catalogue_query on PGlite: the website shop's filters, sorting and pagination run on the
// server over exactly the website's published rows (never another business's, never unpublished or prescription
// listings), combine, count correctly, and the facets offer only values that exist.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { startDatabase, migration, json, SHOP_SCHEMA, publicationModel, publishAs, BIZ, OWNER, L } from './platformHarness.js'
import { catalogueRpcArgs, parseCatalogueQuery } from '@care-ecosystem/shared-website'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const CONTENT = { about: { headline: 'Your neighbourhood pharmacy' }, contact: { phone: '08030000001' } }

let h
beforeAll(async () => {
  h = await startDatabase([
    SHOP_SCHEMA, ...publicationModel(),
    migration('carehub_20270335_business_websites.sql'),
    migration('carehub_20270413_website_pages.sql'),
    migration('carehub_20270414_website_catalogue_query.sql'),
  ])
  await h.as(OWNER, `select save_website_draft('${BIZ}', 'pharmacy', 'kemi-pharmacy', ${json(CONTENT)}, null)`)
  await h.as(OWNER, `select publish_website('${BIZ}', 1)`)
  // website: Panadol (medicine / Analgesics, ₦550, in stock), Vitamin C (wellness / Supplements, ₦1,200, low stock),
  // Zinc (wellness / Supplements, ₦900, out of stock), Plaster (other / First aid, ₦200, in stock)
  await publishAs(h, OWNER, L(1), 'both')
  await publishAs(h, OWNER, L(2), 'website')
  await publishAs(h, OWNER, L(3), 'website')
  await h.all(`insert into ecommerce_product_images (ecommerce_product_id, url, position) values ('${L(5)}', 'https://cdn.example/plaster.jpg', 0)`)
  await publishAs(h, OWNER, L(5), 'website')
  // the other business's listing is Active on CareFind too; the prescription listing is never on a website
  await publishAs(h, OWNER, L(4), 'website').catch(() => {})
})

// The shop's own URL state → the RPC's arguments, exactly as CareFind sends them.
const query = (qs, slug = 'kemi-pharmacy') => {
  const a = catalogueRpcArgs(slug, parseCatalogueQuery(qs))
  return `select website_public_catalogue_query(${[a.p_slug, a.p_search, a.p_category, a.p_subcategory].map((v) => (v == null ? 'null' : `'${String(v).replace(/'/g, "''")}'`)).join(', ')},
    ${a.p_min_kobo ?? 'null'}, ${a.p_max_kobo ?? 'null'}, ${a.p_availability ? `'${a.p_availability}'` : 'null'}, '${a.p_sort}', ${a.p_limit}, ${a.p_offset}) r`
}
const run = async (qs, slug) => (await h.scenario(null, query(qs, slug))).out[0][0].r
const names = (r) => r.items.map((i) => i.name)

describe('the rows are the website’s', () => {
  it('lists only this site’s published, non-prescription listings, with no cost or supplier data', async () => {
    const r = await run('')
    expect(r.total).toBe(4)
    expect(names(r).sort()).toEqual(['Panadol 500mg', 'Plaster', 'Vitamin C 1000mg', 'Zinc 50mg'])
    const keys = Object.keys(r.items[0])
    for (const secret of ['cost_price', 'supplier', 'stock', 'prescription_required']) expect(keys).not.toContain(secret)
    expect(keys).toContain('subcategory')
  })
  it('an unknown or unpublished site gets nothing', async () => {
    expect(await run('', 'no-such-site')).toBeNull()
    const r = await h.scenario(OWNER, [`select unpublish_website('${BIZ}')`, query('')])
    expect(r.out.at(-1)[0].r).toBeNull()
  })
})

describe('filters', () => {
  it('category, and subcategory within it', async () => {
    expect(names(await run('category=wellness'))).toEqual(['Vitamin C 1000mg', 'Zinc 50mg'])
    expect((await run('category=wellness&sub=Supplements')).total).toBe(2)
    expect((await run('category=wellness&sub=Analgesics')).total).toBe(0)
    // a subcategory without a category is ignored (the UI only offers it within a category)
    expect((await run('sub=Analgesics')).total).toBe(4)
  })
  it('search covers name, generic name, description and categories; wildcards are literal', async () => {
    expect(names(await run('q=ascorbic'))).toEqual(['Vitamin C 1000mg'])
    expect(names(await run('q=strips'))).toEqual(['Plaster'])
    expect(names(await run('q=analgesics'))).toEqual(['Panadol 500mg'])
    expect((await run('q=%25')).total).toBe(0)
    expect((await run('q=_')).total).toBe(0)
  })
  it('price range in naira, inclusive, swapped when reversed', async () => {
    expect(names(await run('min=500&max=1000&sort=price_asc'))).toEqual(['Panadol 500mg', 'Zinc 50mg'])
    expect(names(await run('min=1000&max=500&sort=price_asc'))).toEqual(['Panadol 500mg', 'Zinc 50mg'])
    expect(names(await run('min=1200'))).toEqual(['Vitamin C 1000mg'])
    expect(names(await run('max=200'))).toEqual(['Plaster'])
  })
  it('availability', async () => {
    expect(names(await run('availability=out_of_stock'))).toEqual(['Zinc 50mg'])
    expect((await run('availability=in_stock')).total).toBe(3)
  })
  it('filters combine, and the total counts the combination', async () => {
    const r = await run('category=wellness&availability=in_stock&max=1500&q=vitamin')
    expect(r.total).toBe(1)
    expect(names(r)).toEqual(['Vitamin C 1000mg'])
  })
})

describe('sorting and pagination', () => {
  it('every sort', async () => {
    expect(names(await run('sort=price_asc'))).toEqual(['Plaster', 'Panadol 500mg', 'Zinc 50mg', 'Vitamin C 1000mg'])
    expect(names(await run('sort=price_desc'))).toEqual(['Vitamin C 1000mg', 'Zinc 50mg', 'Panadol 500mg', 'Plaster'])
    expect(names(await run('sort=name_asc'))).toEqual(['Panadol 500mg', 'Plaster', 'Vitamin C 1000mg', 'Zinc 50mg'])
    expect(names(await run('sort=name_desc'))).toEqual(['Zinc 50mg', 'Vitamin C 1000mg', 'Plaster', 'Panadol 500mg'])
    // featured: out of stock last
    expect(names(await run('')).at(-1)).toBe('Zinc 50mg')
  })
  it('newest and oldest follow when the listing was published on the website', async () => {
    const r = await h.scenario(null, [
      'set local role postgres',
      `update product_publications set published_at = now() - interval '1 day' * (case ecommerce_product_id when '${L(1)}' then 4 when '${L(2)}' then 1 when '${L(3)}' then 3 else 2 end) where channel = 'website'`,
      query('sort=newest'), query('sort=oldest'),
    ])
    expect(r.error).toBeUndefined()
    expect(names(r.out[2][0].r)).toEqual(['Vitamin C 1000mg', 'Plaster', 'Zinc 50mg', 'Panadol 500mg'])
    expect(names(r.out[3][0].r)).toEqual(['Panadol 500mg', 'Zinc 50mg', 'Plaster', 'Vitamin C 1000mg'])
  })
  it('pages do not repeat or skip, and the limit is capped', async () => {
    const pageOf = (n) => `select website_public_catalogue_query('kemi-pharmacy', null, null, null, null, null, null, 'name_asc', 3, ${n}) r`
    const r = await h.scenario(null, [pageOf(0), pageOf(3)])
    expect([...names(r.out[0][0].r), ...names(r.out[1][0].r)]).toEqual(['Panadol 500mg', 'Plaster', 'Vitamin C 1000mg', 'Zinc 50mg'])
    expect(r.out[1][0].r.total).toBe(4)
    const big = await h.scenario(null, `select jsonb_array_length(website_public_catalogue_query('kemi-pharmacy', p_limit => 100000) -> 'items') n`)
    expect(big.out[0][0].n).toBe(4)
  })
})

describe('facets', () => {
  it('offer only values that exist', async () => {
    const r = await run('category=wellness')
    expect(r.facets.categories).toEqual(['medicine', 'other', 'wellness'])
    expect(r.facets.subcategories).toEqual(['Supplements'])
    expect(r.facets.price).toEqual({ min: 20000, max: 120000 })
    expect(r.facets.availability).toEqual({ in_stock: 3, out_of_stock: 1 })
    expect((await run('')).facets.subcategories).toEqual([])
  })
})
