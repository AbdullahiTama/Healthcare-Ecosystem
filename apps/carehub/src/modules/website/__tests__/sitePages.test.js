// The multi-page model (shared-website pages.js) and the catalogue query (catalogueQuery.js): pure rules shared by the
// CareHub editor, the CareFind public site and (mirrored) the database.
import { describe, it, expect } from 'vitest'
import {
  normalizeContent, normalizePages, pagesProblems, sitePages, resolvePage, navigationLinks, safeLink, startPages, SUGGESTED_PAGES,
  setHomePage, deletePage, renamePageSlug, moveItem, duplicateSection, newSection, customPage, uniqueSlug, LEGACY_HOME, livePages,
  parseCatalogueQuery, serializeCatalogueQuery, withFilter, catalogueRpcArgs, activeFilterChips, applyCatalogueQuery, catalogueFacets,
  priceRangeProblem, categorySlug, categoryFromSlug, productPathSegment, listingIdFromSegment, publishProblems,
} from '@care-ecosystem/shared-website'

const page = (over = {}) => ({ id: 'p_a', title: 'About', slug: 'about', status: 'published', sections: [], ...over })

describe('pages: normalising what a business saves', () => {
  it('a site without pages renders as one home page holding its template layout', () => {
    const c = normalizeContent({ about: { headline: 'Hi' } }, 'pharmacy')
    expect(c.pages).toBeNull()
    expect(sitePages(c)).toEqual([LEGACY_HOME])
    expect(resolvePage(c, '').page.sections[0].type).toBe('template_home')
  })

  it('keeps known section types only and cleans their props', () => {
    const [p] = normalizePages([{ id: 'p_1', title: 'Promo', slug: 'promo', sections: [
      { id: 's_1', type: 'hero', props: { heading: 'Big sale', primaryHref: 'javascript:alert(1)', imageUrl: 'http://insecure.example/a.png', extra: 'x' } },
      { id: 's_2', type: 'script', props: { src: 'https://evil.example/x.js' } },
      { id: 's_3', type: 'product_grid', props: { limit: 900, sort: 'drop table', columns: 7 } },
    ] }])
    expect(p.sections.map((s) => s.type)).toEqual(['hero', 'product_grid'])
    expect(p.sections[0].props).toMatchObject({ heading: 'Big sale', primaryHref: '', imageUrl: '' })
    expect(p.sections[0].props.extra).toBeUndefined()
    expect(p.sections[1].props).toMatchObject({ limit: 24, sort: 'featured', columns: '4' })
  })

  it('drops untitled pages and caps pages and sections', () => {
    const many = Array.from({ length: 40 }, (_, i) => page({ id: `p_${i}`, title: `P${i}`, slug: `p${i}`, sections: Array.from({ length: 40 }, () => ({ type: 'text', props: {} })) }))
    const pages = normalizePages([{ title: '' }, ...many])
    expect(pages).toHaveLength(30)
    expect(pages[0].sections).toHaveLength(30)
  })

  it('links: site paths, https, tel and mailto only', () => {
    expect(safeLink('/about')).toBe('/about')
    expect(safeLink('/shop?category=wellness')).toBe('/shop?category=wellness')
    expect(safeLink('//evil.example')).toBe('')
    expect(safeLink('https://wa.me/2348030000000')).toBe('https://wa.me/2348030000000')
    expect(safeLink('tel:0803 000 0001')).toBe('tel:08030000001')
    expect(safeLink('mailto:hello@kemi.ng')).toBe('mailto:hello@kemi.ng')
    expect(safeLink('data:text/html,<script>')).toBe('')
    expect(safeLink('JAVASCRIPT:alert(1)')).toBe('')
  })
})

describe('pages: rules the database enforces too', () => {
  const home = page({ id: 'p_h', title: 'Home', slug: 'home', isHome: true })
  it('needs exactly one live home page', () => {
    expect(pagesProblems([page()])).toContain('Choose exactly one home page.')
    expect(pagesProblems([home, page({ id: 'p_2', isHome: true, slug: 'two' })])).toContain('Choose exactly one home page.')
    expect(pagesProblems([{ ...home, status: 'draft' }]).join()).toMatch(/home page must be live/)
  })
  it('refuses duplicate, invalid and reserved addresses', () => {
    expect(pagesProblems([home, page(), page({ id: 'p_3', title: 'Again' })]).join()).toMatch(/same address \/about/)
    expect(pagesProblems([home, page({ slug: 'About Us' })]).join()).toMatch(/lowercase letters/)
    expect(pagesProblems([home, page({ slug: 'checkout' })]).join()).toMatch(/used by the website itself/)
    expect(pagesProblems([home, page()])).toEqual([])
  })
  it('publishProblems includes page problems', () => {
    const c = { about: { headline: 'x' }, contact: { phone: '08030000001' }, pages: [page()] }
    expect(publishProblems(c)).toContain('Choose exactly one home page.')
  })
})

describe('pages: routing and navigation', () => {
  const content = normalizeContent({
    pages: [
      { id: 'p_h', title: 'Home', slug: 'home', isHome: true, sections: [{ type: 'template_home' }] },
      { id: 'p_a', title: 'About', slug: 'about-us', sections: [] },
      { id: 'p_d', title: 'Secret', slug: 'secret', status: 'draft', sections: [] },
      { id: 'p_f', title: 'FAQ', slug: 'faq', showInNav: false, showInFooter: true, sections: [] },
    ],
    redirects: [{ from: 'about', to: 'about-us' }, { from: 'gone', to: 'deleted-page' }],
  }, 'general')
  it('home at /, pages at /<slug>, drafts invisible, renamed pages redirect', () => {
    expect(resolvePage(content, '').page.id).toBe('p_h')
    expect(resolvePage(content, 'about-us').page.id).toBe('p_a')
    expect(resolvePage(content, 'secret').page).toBeNull()
    expect(resolvePage(content, 'secret', { includeDrafts: true }).page.id).toBe('p_d')
    expect(resolvePage(content, 'about')).toEqual({ redirect: 'about-us' })
    expect(resolvePage(content, 'home')).toEqual({ redirect: '' })
    expect(resolvePage(content, 'gone').page).toBeNull() // a redirect to a page that no longer exists is ignored
  })
  it('header shows nav pages and the shop; footer shows footer pages', () => {
    expect(navigationLinks(content).map((l) => l.href)).toEqual(['/', '/shop', '/about-us'])
    expect(navigationLinks(content, 'footer').map((l) => l.href)).toEqual(['/shop', '/faq'])
    const noShop = { ...content, navigation: { showShop: false, footerShop: false } }
    expect(navigationLinks(noShop).map((l) => l.href)).toEqual(['/', '/about-us'])
  })
})

describe('pages: editing', () => {
  it('starts with Home (the template layout), About and Contact, all valid', () => {
    const pages = startPages()
    expect(pages.map((p) => p.slug)).toEqual(['home', 'about', 'contact'])
    expect(pages[0].sections[0].type).toBe('template_home')
    expect(pagesProblems(pages)).toEqual([])
  })
  it('every suggested page is valid alongside a home page', () => {
    const pages = [startPages()[0], ...SUGGESTED_PAGES.map((s) => s.make())]
    expect(pagesProblems(pages)).toEqual([])
  })
  it('custom pages get a unique, non-reserved address', () => {
    const pages = startPages()
    expect(customPage('About', pages).slug).toBe('about-2')
    expect(uniqueSlug('cart', [])).toBe('cart-2')
    expect(customPage('Our Team & Partners', pages).slug).toBe('our-team-and-partners')
  })
  it('the home page cannot be deleted; another page can', () => {
    const pages = startPages()
    expect(deletePage(pages, pages[0].id).error).toMatch(/home page/)
    expect(deletePage(pages, pages[1].id).pages).toHaveLength(2)
  })
  it('setting a new home page makes it live and the old one an ordinary page', () => {
    const pages = startPages()
    const draft = pages.map((p, i) => (i === 2 ? { ...p, status: 'draft' } : p))
    const next = setHomePage(draft, pages[2].id)
    expect(next.filter((p) => p.isHome).map((p) => p.id)).toEqual([pages[2].id])
    expect(next[2].status).toBe('published')
  })
  it('renaming a live page keeps its old address working', () => {
    const pages = startPages()
    let c = renamePageSlug({ pages, redirects: [] }, pages[1].id, 'who-we-are')
    expect(c.pages[1].slug).toBe('who-we-are')
    expect(c.redirects).toEqual([{ from: 'about', to: 'who-we-are' }])
    c = renamePageSlug(c, pages[1].id, 'our-story')
    expect(c.redirects).toEqual([{ from: 'about', to: 'our-story' }, { from: 'who-we-are', to: 'our-story' }])
    // a draft page was never public: no redirect
    const d = renamePageSlug({ pages: [{ ...pages[2], status: 'draft' }], redirects: [] }, pages[2].id, 'reach-us')
    expect(d.redirects).toEqual([])
  })
  it('sections move, duplicate with a new id, and order persists in the array', () => {
    const s = [newSection('hero'), newSection('text'), newSection('faq')]
    expect(moveItem(s, 2, -1).map((x) => x.type)).toEqual(['hero', 'faq', 'text'])
    expect(moveItem(s, 0, -1)).toBe(s)
    const d = duplicateSection(s, 1)
    expect(d.map((x) => x.type)).toEqual(['hero', 'text', 'text', 'faq'])
    expect(d[2].id).not.toBe(d[1].id)
  })
  it('livePages leaves drafts out', () => {
    expect(livePages([page(), page({ id: 'x', status: 'draft' })])).toHaveLength(1)
  })
})

describe('catalogue query', () => {
  it('parses the URL defensively and serialises only what differs from defaults', () => {
    const q = parseCatalogueQuery('q=para&category=medicine&sub=Analgesics&min=2,000&max=abc&availability=in_stock&sort=price_asc&page=3')
    expect(q).toEqual({ q: 'para', category: 'medicine', sub: 'Analgesics', min: '2000', max: '', availability: 'in_stock', sort: 'price_asc', page: 3 })
    expect(serializeCatalogueQuery(q)).toBe('q=para&category=medicine&sub=Analgesics&min=2000&availability=in_stock&sort=price_asc&page=3')
    expect(parseCatalogueQuery('sub=Analgesics&sort=evil&page=-4&availability=all')).toMatchObject({ sub: '', sort: 'featured', page: 1, availability: '' })
    expect(serializeCatalogueQuery(parseCatalogueQuery(''))).toBe('')
  })
  it('a filter change returns to page 1; a category change clears the subcategory', () => {
    const q = parseCatalogueQuery('category=medicine&sub=Analgesics&page=4')
    expect(withFilter(q, { sort: 'newest' })).toMatchObject({ page: 1, sub: 'Analgesics' })
    expect(withFilter(q, { category: 'wellness' })).toMatchObject({ page: 1, sub: '' })
    expect(withFilter(q, { page: 5 }).page).toBe(5)
  })
  it('asks the database in kobo with the page offset; a reversed range is swapped', () => {
    const args = catalogueRpcArgs('kemi', { ...parseCatalogueQuery('min=10000&max=2000&page=2'), q: '' })
    expect(args).toMatchObject({ p_slug: 'kemi', p_min_kobo: 200000, p_max_kobo: 1000000, p_offset: 24, p_limit: 24, p_sort: 'featured', p_search: null })
    expect(priceRangeProblem({ min: '10', max: '2' })).toMatch(/higher/)
  })
  it('chips describe every active filter and clear only their own', () => {
    const chips = activeFilterChips(parseCatalogueQuery('q=vit&category=wellness&min=2000&availability=in_stock'))
    expect(chips.map((c) => c.key)).toEqual(['q', 'category', 'price', 'availability'])
    expect(chips[2].label).toBe('From ₦2,000')
  })

  const rows = [
    { listing_id: '1', name: 'Panadol', generic_name: 'Paracetamol', category: 'medicine', subcategory: 'Analgesics', price_kobo: 55000, availability: 'in_stock', published_at: '2026-12-01' },
    { listing_id: '2', name: 'Vitamin C', category: 'wellness', subcategory: 'Supplements', price_kobo: 120000, availability: 'low_stock', published_at: '2026-12-10' },
    { listing_id: '3', name: 'Zinc', category: 'wellness', subcategory: 'Supplements', price_kobo: 90000, availability: 'out_of_stock', published_at: '2026-12-05' },
    { listing_id: '4', name: 'Ibuprofen', category: 'medicine', subcategory: 'Analgesics', price_kobo: 30000, availability: 'in_stock', published_at: '2026-11-20' },
    { listing_id: '5', name: 'Thermometer', category: 'device', subcategory: 'device', price_kobo: 800000, availability: 'in_stock', published_at: '2026-12-15' },
  ]
  it('combined filters must all hold at once, then sort', () => {
    const r = applyCatalogueQuery(rows, parseCatalogueQuery('category=wellness&min=800&max=1500&availability=in_stock&sort=price_asc'))
    expect(r.items.map((x) => x.name)).toEqual(['Vitamin C'])
    const all = applyCatalogueQuery(rows, parseCatalogueQuery('sort=price_desc'))
    expect(all.items.map((x) => x.listing_id)).toEqual(['5', '2', '3', '1', '4'])
    expect(applyCatalogueQuery(rows, parseCatalogueQuery('sort=newest')).items[0].name).toBe('Thermometer')
    expect(applyCatalogueQuery(rows, parseCatalogueQuery('q=paracet')).items.map((x) => x.name)).toEqual(['Panadol'])
    expect(applyCatalogueQuery(rows, parseCatalogueQuery('availability=out_of_stock')).total).toBe(1)
  })
  it('paginates and reports the total for the filtered set', () => {
    const r = applyCatalogueQuery(rows, parseCatalogueQuery('page=2'), 2)
    expect(r.total).toBe(5)
    expect(r.items).toHaveLength(2)
  })
  it('facets offer only populated values; subcategories only for the chosen category', () => {
    const f = catalogueFacets(rows, parseCatalogueQuery('category=device'))
    expect(f.categories).toEqual(['device', 'medicine', 'wellness'])
    expect(f.subcategories).toEqual([]) // the same as its category: not a useful filter
    expect(catalogueFacets(rows, parseCatalogueQuery('category=medicine')).subcategories).toEqual(['Analgesics'])
    expect(catalogueFacets(rows).price).toEqual({ min: 30000, max: 800000 })
  })
  it('category and product addresses round-trip', () => {
    expect(categorySlug('Mother & Baby')).toBe('mother-and-baby')
    expect(categoryFromSlug('mother-and-baby', ['Mother & Baby', 'Wellness'])).toBe('Mother & Baby')
    const id = '6f1c2a54-1111-4222-8333-944455556666'
    const seg = productPathSegment({ name: 'Panadol 500mg', listing_id: id })
    expect(seg).toBe(`panadol-500mg--${id}`)
    expect(listingIdFromSegment(seg)).toBe(id)
    expect(listingIdFromSegment('not-a-product')).toBe('')
  })
})
