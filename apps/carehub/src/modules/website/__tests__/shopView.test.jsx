// The website shop view (packages/shared-website ShopViews): filters offered only where the data has values, filters
// combining through onQuery with the page reset, chips and Clear all, the mobile filter sheet (Apply, Clear, Escape,
// focus), price validation, pagination, loading / error / empty states. The server side of the same query is tested on
// PGlite (apps/carefind/src/test/carehub-platform/websiteCatalogueQuery.db.test.js).
import { describe, it, expect, afterEach } from 'vitest'
import { act } from 'react-dom/test-utils'
import { mount, byRole, queryByRole, allByRole, byLabel, hasText, click, type } from '../../../test/dom'
import { EMPTY_QUERY, ShopView, applyCatalogueQuery, normalizeContent, siteBrand } from '@care-ecosystem/shared-website'

const ROWS = Array.from({ length: 30 }, (_, i) => ({
  listing_id: `00000000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`,
  name: `Product ${String(i).padStart(2, '0')}`,
  category: i % 2 ? 'wellness' : 'medicine',
  subcategory: i % 2 ? 'Supplements' : 'Analgesics',
  price_kobo: (i + 1) * 10000,
  availability: i % 5 === 0 ? 'out_of_stock' : 'in_stock',
  max_order_qty: 5,
  images: [],
}))
const brand = siteBrand(normalizeContent({}, 'pharmacy'))
const ctx = { mode: 'live', commerceEnabled: true, onAddToCart: () => {} }

let mounted
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.innerHTML = '' })

async function mountShop(query = EMPTY_QUERY, result) {
  const calls = []
  const r = result || { loading: false, error: '', ...applyCatalogueQuery(ROWS, query) }
  mounted = await mount(<ShopView query={query} onQuery={(q) => calls.push(q)} result={r} ctx={ctx} brand={brand} retry={() => calls.push('retry')} />)
  return { host: mounted.host, calls }
}

describe('filters', () => {
  it('offers category, price and availability from the data, and a subcategory only inside a category', async () => {
    const { host } = await mountShop()
    const aside = host.querySelector('aside[aria-label="Filters"]')
    expect(allByRole(aside, 'radio').map((r) => r.closest('label').textContent)).toEqual(['All categories', 'medicine', 'wellness', 'Any', 'In stock', 'Out of stock'])
    expect(aside.querySelector('select')).toBeNull()
    await mounted.unmount()
    const inside = await mountShop({ ...EMPTY_QUERY, category: 'wellness' })
    expect([...byLabel(inside.host.querySelector('aside'), 'Type').options].map((o) => o.textContent)).toEqual(['All in wellness', 'Supplements'])
  })

  it('a change keeps the other filters and returns to page 1', async () => {
    const { host, calls } = await mountShop({ ...EMPTY_QUERY, q: 'prod', availability: 'in_stock', page: 2 })
    await click(byRole(host.querySelector('aside'), 'radio', 'wellness'))
    expect(calls.at(-1)).toMatchObject({ q: 'prod', availability: 'in_stock', category: 'wellness', page: 1 })
    await type(byLabel(host, 'Sort by'), 'price_desc')
    expect(calls.at(-1)).toMatchObject({ sort: 'price_desc', page: 1, q: 'prod' })
  })

  it('refuses a minimum price above the maximum', async () => {
    const { host, calls } = await mountShop()
    const aside = host.querySelector('aside')
    await type(byLabel(aside, 'Minimum'), '900')
    await type(byLabel(aside, 'Maximum'), '100')
    expect(byRole(aside, 'alert').textContent).toMatch(/minimum price is higher/)
    expect(byRole(aside, 'button', 'Apply price').disabled).toBe(true)
    await type(byLabel(aside, 'Maximum'), '1000')
    await click(byRole(aside, 'button', 'Apply price'))
    expect(calls.at(-1)).toMatchObject({ min: '900', max: '1000', page: 1 })
  })

  it('shows active filters as chips; each removes itself; Clear all keeps the sort', async () => {
    const { host, calls } = await mountShop({ ...EMPTY_QUERY, category: 'wellness', availability: 'in_stock', sort: 'name_desc' })
    const chips = host.querySelector('ul[aria-label="Active filters"]')
    await click(byRole(chips, 'button', /Remove filter wellness/i))
    expect(calls.at(-1)).toMatchObject({ category: '', availability: 'in_stock' })
    await click(byRole(chips, 'button', 'Clear all'))
    expect(calls.at(-1)).toEqual({ ...EMPTY_QUERY, sort: 'name_desc' })
  })
})

describe('the mobile filter sheet', () => {
  it('keeps changes as a draft until Apply, Clear keeps the search and sort, Escape closes and returns focus', async () => {
    const { host, calls } = await mountShop({ ...EMPTY_QUERY, q: 'prod', sort: 'price_asc' })
    const open = byRole(host, 'button', /^Filters/)
    open.focus()
    await click(open)
    const sheet = document.querySelector('[role="dialog"]')
    expect(sheet.contains(document.activeElement)).toBe(true)
    await click(byRole(sheet, 'radio', 'medicine'))
    expect(calls).toEqual([])
    await click(byRole(sheet, 'button', 'Apply filters'))
    expect(calls.at(-1)).toMatchObject({ category: 'medicine', q: 'prod', sort: 'price_asc', page: 1 })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await click(open)
    await click(byRole(document.querySelector('[role="dialog"]'), 'button', 'Clear'))
    expect(calls.at(-1)).toEqual({ ...EMPTY_QUERY, q: 'prod', sort: 'price_asc' })

    await click(open)
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(open)
  })
})

describe('results', () => {
  it('counts, paginates and moves between pages', async () => {
    const { host, calls } = await mountShop()
    expect(byRole(host, 'status').textContent).toBe('30 products')
    expect(allByRole(host, 'button', /^Add .* to cart$|Add to cart/).length).toBeGreaterThan(0)
    const pages = host.querySelector('nav[aria-label="Pages"]')
    expect(byRole(pages, 'button', 'Page 1').getAttribute('aria-current')).toBe('page')
    await click(byRole(pages, 'button', 'Next page'))
    expect(calls.at(-1)).toMatchObject({ page: 2 })
  })

  it('loading, error with retry, and empty states', async () => {
    let r = await mountShop(EMPTY_QUERY, { loading: true, error: '', items: [], total: 0, facets: null })
    expect(byRole(r.host, 'status').textContent).toBe('Loading products…')
    await mounted.unmount()
    r = await mountShop(EMPTY_QUERY, { loading: false, error: 'offline', items: [], total: 0, facets: null })
    await click(byRole(byRole(r.host, 'alert'), 'button', 'Try again'))
    expect(r.calls).toEqual(['retry'])
    await mounted.unmount()
    r = await mountShop({ ...EMPTY_QUERY, category: 'wellness' }, { loading: false, error: '', items: [], total: 0, facets: null })
    expect(hasText(r.host, 'No products match these filters.')).toBe(true)
    expect(queryByRole(r.host, 'button', 'Clear all filters')).toBeTruthy()
  })
})
