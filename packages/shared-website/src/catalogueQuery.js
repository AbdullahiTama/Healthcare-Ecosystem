// The public catalogue's filters, in one place for every template: what the URL says, what the database is asked
// (website_public_catalogue_query, carehub_20270414), the active-filter chips, and a pure mirror of the server's rules
// for the CareHub preview (which reads the business's own listings, not the public RPC).
//
// The URL is the state: filters survive a refresh, a shared link, Back and Forward, and returning from a product page.
// Changing any filter goes back to page 1. Changing the category clears the subcategory, which belongs to it.
//
// Prices in the URL and the form are naira; the database is asked in kobo.

export const CATALOGUE_PAGE_SIZE = 24
export const SORTS = ['featured', 'newest', 'oldest', 'price_asc', 'price_desc', 'name_asc', 'name_desc']
export const SORT_LABELS = {
  featured: 'Recommended', newest: 'Newest', oldest: 'Oldest', price_asc: 'Price: low to high', price_desc: 'Price: high to low',
  name_asc: 'Name: A to Z', name_desc: 'Name: Z to A',
}
export const AVAILABILITY = ['in_stock', 'out_of_stock']
export const AVAILABILITY_FILTER_LABELS = { in_stock: 'In stock', out_of_stock: 'Out of stock' }

export const EMPTY_QUERY = Object.freeze({ q: '', category: '', sub: '', min: '', max: '', availability: '', sort: 'featured', page: 1 })

const text = (v, max = 80) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
// A price box: whole or decimal naira, at most ₦100m; anything else is treated as empty.
const naira = (v) => {
  const s = String(v ?? '').trim().replace(/[,₦\s]/g, '')
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return ''
  const n = Number(s)
  return n > 0 && n <= 100_000_000 ? String(n) : ''
}

export function parseCatalogueQuery(input) {
  const p = input instanceof URLSearchParams ? input : new URLSearchParams(typeof input === 'string' ? input : '')
  const page = Number.parseInt(p.get('page') || '1', 10)
  const category = text(p.get('category'))
  return {
    q: text(p.get('q'), 100),
    category,
    sub: category ? text(p.get('sub')) : '',
    min: naira(p.get('min')),
    max: naira(p.get('max')),
    availability: AVAILABILITY.includes(p.get('availability')) ? p.get('availability') : '',
    sort: SORTS.includes(p.get('sort')) ? p.get('sort') : 'featured',
    page: Number.isFinite(page) && page >= 1 && page <= 500 ? page : 1,
  }
}

// Only what differs from the defaults goes in the URL, in a stable order.
export function serializeCatalogueQuery(query) {
  const q = { ...EMPTY_QUERY, ...query }
  const out = new URLSearchParams()
  if (q.q) out.set('q', q.q)
  if (q.category) out.set('category', q.category)
  if (q.category && q.sub) out.set('sub', q.sub)
  if (q.min) out.set('min', q.min)
  if (q.max) out.set('max', q.max)
  if (q.availability) out.set('availability', q.availability)
  if (q.sort && q.sort !== 'featured') out.set('sort', q.sort)
  if (q.page > 1) out.set('page', String(q.page))
  return out.toString()
}

// A change to the filters: back to page 1 (unless the change is the page), a new category clears the subcategory.
export function withFilter(query, patch) {
  const next = { ...query, ...patch }
  if ('category' in patch && patch.category !== query.category) next.sub = ''
  if (!('page' in patch)) next.page = 1
  return next
}

export function priceRangeProblem({ min, max }) {
  if (min && max && Number(min) > Number(max)) return 'The minimum price is higher than the maximum.'
  return ''
}

export const filtersActive = (query) => !!(query.q || query.category || query.min || query.max || query.availability)

export function activeFilterChips(query) {
  const chips = []
  if (query.q) chips.push({ key: 'q', label: `"${query.q}"`, patch: { q: '' } })
  if (query.category) chips.push({ key: 'category', label: query.category, patch: { category: '', sub: '' } })
  if (query.sub) chips.push({ key: 'sub', label: query.sub, patch: { sub: '' } })
  if (query.min || query.max) {
    const label = query.min && query.max ? `₦${Number(query.min).toLocaleString('en-NG')} – ₦${Number(query.max).toLocaleString('en-NG')}`
      : query.min ? `From ₦${Number(query.min).toLocaleString('en-NG')}` : `Up to ₦${Number(query.max).toLocaleString('en-NG')}`
    chips.push({ key: 'price', label, patch: { min: '', max: '' } })
  }
  if (query.availability) chips.push({ key: 'availability', label: AVAILABILITY_FILTER_LABELS[query.availability], patch: { availability: '' } })
  return chips
}

const kobo = (v) => (v ? Math.round(Number(v) * 100) : null)

// The arguments website_public_catalogue_query takes. An inverted price range is swapped rather than returning nothing.
export function catalogueRpcArgs(slug, query, pageSize = CATALOGUE_PAGE_SIZE) {
  let min = kobo(query.min)
  let max = kobo(query.max)
  if (min != null && max != null && min > max) [min, max] = [max, min]
  return {
    p_slug: slug,
    p_search: query.q || null,
    p_category: query.category || null,
    p_subcategory: query.category && query.sub ? query.sub : null,
    p_min_kobo: min,
    p_max_kobo: max,
    p_availability: query.availability || null,
    p_sort: query.sort || 'featured',
    p_limit: pageSize,
    p_offset: (Math.max(query.page || 1, 1) - 1) * pageSize,
  }
}

export const pageCount = (total, pageSize = CATALOGUE_PAGE_SIZE) => Math.max(1, Math.ceil((total || 0) / pageSize))

// The server's rules, for rows already in hand (the CareHub preview). Rows have the website_catalogue_rows shape plus
// `subcategory` (the inventory category) and `published_at`.
export function applyCatalogueQuery(rows, query, pageSize = CATALOGUE_PAGE_SIZE) {
  const q = (query.q || '').toLowerCase()
  let min = kobo(query.min)
  let max = kobo(query.max)
  if (min != null && max != null && min > max) [min, max] = [max, min]
  const matches = rows.filter((r) => (!q || [r.name, r.generic_name, r.description, r.category, r.subcategory].some((v) => String(v || '').toLowerCase().includes(q)))
    && (!query.category || r.category === query.category)
    && (!query.category || !query.sub || r.subcategory === query.sub)
    && (min == null || r.price_kobo >= min)
    && (max == null || r.price_kobo <= max)
    && (!query.availability || (query.availability === 'in_stock' ? r.availability !== 'out_of_stock' : r.availability === 'out_of_stock')))
  const by = {
    featured: (a, b) => (a.availability === 'out_of_stock') - (b.availability === 'out_of_stock') || a.name.localeCompare(b.name),
    newest: (a, b) => String(b.published_at || '').localeCompare(String(a.published_at || '')) || a.name.localeCompare(b.name),
    oldest: (a, b) => String(a.published_at || '').localeCompare(String(b.published_at || '')) || a.name.localeCompare(b.name),
    price_asc: (a, b) => a.price_kobo - b.price_kobo || a.name.localeCompare(b.name),
    price_desc: (a, b) => b.price_kobo - a.price_kobo || a.name.localeCompare(b.name),
    name_asc: (a, b) => a.name.localeCompare(b.name),
    name_desc: (a, b) => b.name.localeCompare(a.name),
  }[query.sort] || ((a, b) => a.name.localeCompare(b.name))
  const sorted = [...matches].sort(by)
  const offset = (Math.max(query.page || 1, 1) - 1) * pageSize
  return { total: sorted.length, items: sorted.slice(offset, offset + pageSize), facets: catalogueFacets(rows, query) }
}

// What the filter panel offers: only values the business has filled in, so no filter is ever offered that cannot match.
export function catalogueFacets(rows, query = EMPTY_QUERY) {
  const uniq = (xs) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b))
  const prices = rows.map((r) => r.price_kobo).filter((n) => Number.isFinite(n))
  return {
    categories: uniq(rows.map((r) => r.category)),
    subcategories: query.category ? uniq(rows.filter((r) => r.category === query.category && r.subcategory !== r.category).map((r) => r.subcategory)) : [],
    price: prices.length ? { min: Math.min(...prices), max: Math.max(...prices) } : null,
    availability: { in_stock: rows.filter((r) => r.availability !== 'out_of_stock').length, out_of_stock: rows.filter((r) => r.availability === 'out_of_stock').length },
  }
}

// Category names are what the business typed; their addresses are slugs, matched back against the live list.
export const categorySlug = (name) => String(name || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
export const categoryFromSlug = (slug, categories) => (categories || []).find((c) => categorySlug(c) === String(slug || '').toLowerCase()) || ''

// A product's address: its name for people and search engines, its listing id for the lookup.
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
export const productPathSegment = (item) => `${categorySlug(item?.name).slice(0, 60) || 'product'}--${item?.listing_id}`
export const listingIdFromSegment = (segment) => String(segment || '').match(UUID)?.[1]?.toLowerCase() || ''

// A loadProducts for SiteRenderer from rows already in memory (the CareHub preview): the same filtering and order as
// the server query, so a product grid in the preview shows what the public site will.
export const loadProductsFrom = (rows) => ({ category = '', sort = 'featured', limit = CATALOGUE_PAGE_SIZE } = {}) => {
  const r = applyCatalogueQuery(rows || [], { ...EMPTY_QUERY, category: category || '', sort: sort || 'featured' }, limit || CATALOGUE_PAGE_SIZE)
  return { items: r.items, categories: r.facets.categories, total: r.total }
}
