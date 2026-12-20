import { describe, it, expect } from 'vitest'
import { slugify, idFromParam, businessPath, professionalPath, newsPath, medicinePath } from './slugs.js'
import { isSearchOrAiCrawler, CRAWLER_UA_REGEX_SOURCE } from './crawlers.js'
import { normaliseSiteUrl, serverSiteUrl } from './site.js'
import { businessPage, medicinePage, professionalPage, newsPage, articlePostPage, homePage, directoryPage, offerAvailability, INDEX, NOINDEX } from './pages.js'
import { renderPage, esc } from './render.js'
import { sitemapIndexXml, urlsetXml } from './sitemap.js'

const SITE = 'https://carefind.app'
const BIZ = { id: '0b6f2c4e-1111-4222-8333-944455556666', name: 'MedPlus Pharmacy', business_type: 'pharmacy', status: 'active', visible_on_carefind: true,
  address: '12 Allen Avenue', city: 'Ikeja', state: 'Lagos', phone: '0803 000 0000', hours: 'Mon-Sun 8am-10pm', website: 'https://medplus.ng', lat: 6.6, lng: 3.35, show_prices: true }
const ld = (page, type) => page.jsonLd.find((x) => x['@type'] === type)

describe('slugs', () => {
  it('readable slug then the id; the id is recovered from either form', () => {
    expect(businessPath(BIZ)).toBe('/business/medplus-pharmacy-ikeja-lagos-0b6f2c4e-1111-4222-8333-944455556666')
    expect(idFromParam('medplus-pharmacy-ikeja-lagos-0b6f2c4e-1111-4222-8333-944455556666')).toBe(BIZ.id)
    expect(idFromParam(BIZ.id.toUpperCase())).toBe(BIZ.id)
    expect(idFromParam('not-an-id')).toBeNull()
    expect(slugify('Dr. Ádà Obi & Sons, Ltd')).toBe('dr-ada-obi-and-sons-ltd')
    expect(medicinePath('  Ampiclox  500mg ')).toBe('/drug/ampiclox%20500mg')
    expect(professionalPath({ id: BIZ.id, full_name: 'Ada Obi', specialty: 'Pharmacist' })).toBe('/u/ada-obi-pharmacist-' + BIZ.id)
    expect(newsPath({ id: BIZ.id, headline: 'Malaria: what to know' })).toBe('/news/malaria-what-to-know-' + BIZ.id)
  })
})

describe('crawlers and site', () => {
  it('search and AI crawlers are recognised, people and preview bots are not', () => {
    for (const ua of ['Mozilla/5.0 (compatible; Googlebot/2.1)', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'GPTBot/1.1', 'OAI-SearchBot/1.0', 'ClaudeBot/1.0', 'PerplexityBot/1.0'])
      expect(isSearchOrAiCrawler(ua), ua).toBe(true)
    for (const ua of ['Mozilla/5.0 (iPhone) Safari', 'WhatsApp/2.23', 'facebookexternalhit/1.1', '', null]) expect(isSearchOrAiCrawler(ua), String(ua)).toBe(false)
    expect(new RegExp(CRAWLER_UA_REGEX_SOURCE).test('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe(true)
  })
  it('the canonical site defaults to carefind.app; a bad setting falls back to it', () => {
    expect(serverSiteUrl({})).toBe(SITE)
    expect(serverSiteUrl({ SITE_URL: 'https://carefind.app/' })).toBe(SITE)
    expect(normaliseSiteUrl('javascript:alert(1)')).toBe(SITE)
  })
})

describe('business page', () => {
  const products = [
    { id: 'p1', name: 'Paracetamol 500mg', generic_name: 'Paracetamol', price: 300, show_price: true, stock: 20 },
    { id: 'p2', name: 'Ampiclox 500mg', price: null, rx_restricted: true, stock: 5 },
    { id: 'p3', name: 'Zinc Cream', price: 900, show_price: false, stock: 3 },   // the retired per-product toggle
    { id: 'p4', name: 'Sold Out Syrup', price: 500, stock: 0 },
  ]
  it('carries the name, type, place, contacts, products (linked) and structured data', () => {
    const page = businessPage(SITE, BIZ, { products, reviews: [{ rating: 5, comment: 'Helpful staff' }, { rating: 4, comment: '' }] })
    expect(page.robots).toBe(INDEX)
    expect(page.title).toBe('MedPlus Pharmacy: Pharmacy in Ikeja, Lagos')
    expect(page.canonical).toBe(SITE + businessPath(BIZ))
    expect(page.description).toMatch(/pharmacy in Ikeja, Lagos/)
    const list = page.sections.find((s) => /Medicines and products/.test(s.heading)).items
    expect(list.map((i) => i.text)).toEqual(['Paracetamol 500mg', 'Ampiclox 500mg', 'Zinc Cream'])   // sold out is left out
    expect(list[0]).toMatchObject({ href: '/drug/paracetamol%20500mg', meta: 'Paracetamol · ₦300' })
    expect(list[1].meta).toBe('Prescription: ask the pharmacist')
    expect(list[2].meta).toBe('₦900')       // the business shows prices: the retired per-product toggle no longer hides one (B-1)
    const org = ld(page, 'Pharmacy')
    expect(org).toMatchObject({ name: 'MedPlus Pharmacy', telephone: '0803 000 0000', address: { addressLocality: 'Ikeja', addressRegion: 'Lagos', addressCountry: 'NG' },
      geo: { latitude: 6.6, longitude: 3.35 }, aggregateRating: { ratingValue: 4.5, reviewCount: 2 } })
    expect(org.hasOfferCatalog.itemListElement.map((o) => o.itemOffered.name)).toEqual(['Paracetamol 500mg', 'Zinc Cream'])
    expect(ld(page, 'BreadcrumbList').itemListElement.map((c) => c.name)).toEqual(['Home', 'Pharmacies', 'MedPlus Pharmacy'])
  })
  it('a business that hides all prices shows none, in the page or the structured data', () => {
    const page = businessPage(SITE, { ...BIZ, show_prices: false }, { products })
    expect(page.sections[0].items[0].meta).toBe('Paracetamol · Ask for price')
    expect(ld(page, 'Pharmacy').hasOfferCatalog).toBeUndefined()
  })
  it('a business that is not public gives a noindex page with none of its details', () => {
    for (const b of [{ ...BIZ, status: 'suspended' }, { ...BIZ, visible_on_carefind: false }, null]) {
      const page = businessPage(SITE, b, { products })
      expect(page.robots).toBe(NOINDEX)
      expect(JSON.stringify(page)).not.toMatch(/0803|Allen Avenue|Paracetamol/)
    }
  })
})

describe('medicine page', () => {
  const listings = [
    { name: 'Paracetamol 500mg', generic_name: 'Paracetamol', price: 300, show_price: true, stock: 10, business_id: BIZ.id, businesses: { ...BIZ } },
    { name: 'paracetamol 500mg', price: 250, show_price: true, stock: 4, business_id: 'b2', businesses: { id: 'b2', name: 'Alpha Pharmacy', city: 'Yaba', state: 'Lagos', business_type: 'pharmacy', show_prices: true } },
    { name: 'Paracetamol 500mg', price: 999, show_price: true, stock: 0, business_id: 'b3', businesses: { id: 'b3', name: 'Out Of Stock Ltd', city: 'Ikeja' } },
    { name: 'Paracetamol 500mg', price: 100, stock: 9, business_id: 'b4', businesses: null },   // business not public (RLS)
  ]
  it('lists the pharmacies that have it, with prices, the range and Product structured data', () => {
    const page = medicinePage(SITE, 'paracetamol 500mg', { listings, related: ['Panadol Extra'] })
    expect(page.h1).toBe('Paracetamol 500mg')
    expect(page.title).toMatch(/^Paracetamol 500mg: price and availability in Nigeria \(2 pharmacies\)/)
    expect(page.description).toMatch(/available at 2 pharmacies in Ikeja, Yaba\. Prices from ₦250/)
    const where = page.sections.find((s) => /Where to get/.test(s.heading)).items
    expect(where.map((i) => i.text)).toEqual(['MedPlus Pharmacy', 'Alpha Pharmacy'])
    expect(where[0].href).toBe(businessPath(BIZ))
    const product = ld(page, 'Product')
    expect(product.offers).toMatchObject({ lowPrice: 250, highPrice: 300, priceCurrency: 'NGN', offerCount: 2 })
    expect(product.alternateName).toEqual(['Paracetamol'])
  })
  it('nothing in stock at a public seller: noindex', () => {
    expect(medicinePage(SITE, 'Unobtainium', { listings: [listings[2], listings[3]] }).robots).toBe(NOINDEX)
  })
  it('a prescription medicine shows no price and says why', () => {
    const page = medicinePage(SITE, 'Ampiclox', { listings: [{ name: 'Ampiclox', rx_restricted: true, price: null, stock: 2, business_id: BIZ.id, businesses: BIZ }] })
    expect(ld(page, 'Product').offers).toBeUndefined()
    expect(page.sections.some((s) => s.heading === 'Prescription')).toBe(true)
  })
})

describe('professionals and articles', () => {
  const pro = { id: BIZ.id, full_name: 'Ada Obi', specialty: 'Pharmacist', bio: 'Community pharmacist.', is_verified: true, location: 'Lagos' }
  it('a verified professional is indexable, with Person data; anyone else is noindex', () => {
    const page = professionalPage(SITE, pro)
    expect(page.robots).toBe(INDEX)
    expect(ld(page, 'Person')).toMatchObject({ name: 'Ada Obi', jobTitle: 'Pharmacist' })
    const member = professionalPage(SITE, { ...pro, is_verified: false })
    expect(member.robots).toBe(NOINDEX)
    expect(JSON.stringify(member)).not.toMatch(/Ada Obi|Community pharmacist/)
  })
  it('approved news is a NewsArticle; a pending one is not described', () => {
    const page = newsPage(SITE, { id: BIZ.id, headline: 'Malaria season', subtitle: 'Protect your family', body: 'First paragraph.\n\nSecond.', status: 'approved', published_at: '2026-11-01T09:00:00Z' }, { authors: [{ name: 'Ada Obi' }] })
    expect(ld(page, 'NewsArticle')).toMatchObject({ headline: 'Malaria season', datePublished: '2026-11-01T09:00:00Z', author: { '@type': 'Person', name: 'Ada Obi' } })
    expect(page.intro).toMatch(/^By Ada Obi · Published 2026-11-01$/)
    // The body keeps its structure (B10): the summary under the headline, each paragraph its own <p>.
    expect(page.article.subtitle).toBe('Protect your family')
    expect(page.article.bodyHtml).toBe('<p>First paragraph.</p><p>Second.</p>')
    expect(newsPage(SITE, { id: BIZ.id, headline: 'Draft', status: 'pending' }).robots).toBe(NOINDEX)
  })
  it('dateModified is a later change only: an update stamped before publication reads as the publication date', () => {
    const base = { id: BIZ.id, headline: 'Malaria season', body: 'Text.', status: 'approved', published_at: '2026-11-01T09:00:00Z' }
    // Approval can stamp updated_at a moment before published_at: that is not an update.
    const early = newsPage(SITE, { ...base, updated_at: '2026-11-01T08:59:59Z' })
    expect(ld(early, 'NewsArticle').dateModified).toBe('2026-11-01T09:00:00Z')
    expect(early.article.modified).toBe('2026-11-01T09:00:00Z')
    const later = newsPage(SITE, { ...base, updated_at: '2026-11-03T12:00:00Z' })
    expect(ld(later, 'NewsArticle').dateModified).toBe('2026-11-03T12:00:00Z')
    expect(later.article.modified).toBe('2026-11-03T12:00:00Z')
  })
  it('a story with co-authors names everyone, and links only profiles crawlers can open', () => {
    const story = {
      id: BIZ.id, headline: 'Malaria season', body: 'Text.', status: 'approved', published_at: '2026-11-01T09:00:00Z',
      author_id: pro.id, profiles: { full_name: 'Ada Obi', specialty: 'Pharmacist', is_verified: true },
      news_contributors: [
        { user_id: 'b1111111-1111-4111-8111-111111111111', position: 2, display_name: 'Mary Eze', profiles: { full_name: 'Mary Eze', is_verified: false } },
        { user_id: 'c2222222-2222-4222-8222-222222222222', position: 1, display_name: 'Dan', profiles: { full_name: 'Daniel Okafor', verification_label: 'Doctor', is_verified: true } },
        { user_id: 'd3333333-3333-4333-8333-333333333333', position: 3, display_name: 'Chidi Nwosu', profiles: null },
        { user_id: 'e4444444-4444-4444-8444-444444444444', position: 4, display_name: 'Hauwa Bello', profiles: null },
      ],
    }
    const page = newsPage(SITE, story)
    expect(page.intro).toMatch(/^By Ada Obi, Daniel Okafor, Mary Eze, Chidi Nwosu and Hauwa Bello · /)
    expect(ld(page, 'NewsArticle').author).toEqual([
      { '@type': 'Person', name: 'Ada Obi', url: `${SITE}/u/ada-obi-pharmacist-${pro.id}` },
      { '@type': 'Person', name: 'Daniel Okafor', url: `${SITE}/u/daniel-okafor-doctor-c2222222-2222-4222-8222-222222222222` },
      { '@type': 'Person', name: 'Mary Eze' },
      { '@type': 'Person', name: 'Chidi Nwosu' },
      { '@type': 'Person', name: 'Hauwa Bello' },
    ])
  })
  it('the main image is shown above the body and on share cards with its description, else the headline (A89)', () => {
    const hero = 'https://x.supabase.co/storage/v1/object/public/news-images/a.jpg'
    const story = { id: BIZ.id, headline: 'Malaria season', body: 'Text.', status: 'approved', published_at: '2026-11-01T09:00:00Z', hero_image_url: hero }
    const described = newsPage(SITE, { ...story, hero_image_alt: 'A nurse hands out bed nets' })
    expect([described.article.image, described.article.imageAlt, described.imageAlt]).toEqual([hero, 'A nurse hands out bed nets', 'A nurse hands out bed nets'])
    const older = newsPage(SITE, story)
    expect([older.article.imageAlt, older.imageAlt]).toEqual(['Malaria season', 'Malaria season'])
  })
  it('a public article post is an Article; paid posts and other post types are not', () => {
    const post = { id: BIZ.id, post_type: 'article', content: '**Movement Is Medicine at Every Age**\n\nWalk daily.', created_at: '2026-11-02T10:00:00Z' }
    const page = articlePostPage(SITE, post)
    expect(page.h1).toBe('Movement Is Medicine at Every Age')
    expect(page.canonical).toBe(SITE + '/post/movement-is-medicine-at-every-age-' + BIZ.id)
    expect(articlePostPage(SITE, { ...post, subscriber_only: true })).toBeNull()
    expect(articlePostPage(SITE, { ...post, post_type: 'text' })).toBeNull()
  })
  it('an article post gives crawlers its structured body without repeating the title (A90)', () => {
    const content = JSON.stringify([
      { id: 1, type: 'text', content: '**Movement Is Medicine at Every Age**\n# Why walk\nWalk **daily**.\n- 30 minutes\n- Any pace' },
      { id: 2, type: 'drawing', strokes: [], caption: 'A simple stretch' },
      { id: 3, type: 'text', content: 'See the [WHO advice](https://who.int).' },
    ])
    const page = articlePostPage(SITE, { id: BIZ.id, post_type: 'article', content, created_at: '2026-11-02T10:00:00Z', image_urls: ['https://cdn.example/walk.jpg'] }, { authorName: 'Ada Obi' })
    expect(page.h1).toBe('Movement Is Medicine at Every Age')
    expect(page.sections).toEqual([])
    const html = page.article.bodyHtml
    expect(html).not.toMatch(/Movement Is Medicine/)
    const order = ['>Why walk</h2>', '<strong>daily</strong>', '<li>30 minutes</li>', 'Drawing: A simple stretch', 'href="https://who.int"'].map((x) => html.indexOf(x))
    expect(order.every((i) => i > -1)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(page.article.image).toBe('https://cdn.example/walk.jpg')
    expect(page.article.related).toEqual([])
    const ld = page.jsonLd.find((x) => x['@type'] === 'Article')
    expect(ld.wordCount).toBeGreaterThan(5)
    expect(ld.author).toEqual({ '@type': 'Person', name: 'Ada Obi' })
    expect(renderPage(page)).not.toMatch(/More from CareFind News/)
  })
})

describe('hubs, rendering and sitemaps', () => {
  it('home links to businesses, medicines and articles, with WebSite search', () => {
    const page = homePage(SITE, { businesses: [BIZ], medicines: ['Paracetamol'], articles: [{ title: 'A', path: '/news/a' }] })
    expect(page.sections.map((s) => s.heading)).toEqual(['Pharmacies and healthcare providers', 'Popular medicines', 'Health articles and news'])
    expect(ld(page, 'WebSite').potentialAction.target.urlTemplate).toBe(SITE + '/search?q={search_term_string}')
    expect(directoryPage(SITE, [BIZ]).sections[0]).toMatchObject({ heading: 'Lagos' })
  })
  it('escapes every value and keeps JSON-LD from closing its script', () => {
    const page = businessPage(SITE, { ...BIZ, name: '<script>alert(1)</script>', description: '</script><img src=x>' }, {})
    const html = renderPage(page, { siteUrl: SITE })
    expect(html).not.toContain('<script>alert(1)')
    expect(html).not.toContain('</script><img')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('<link rel="canonical" href="https://carefind.app/business/')
    expect(html).toContain('<meta name="robots" content="index, follow')
    expect(esc('"&\'')).toBe('&quot;&amp;&#39;')
  })
  it('sitemaps: an index, and url sets with absolute, de-duplicated, escaped URLs', () => {
    expect(sitemapIndexXml(SITE, [{ path: '/sitemaps/businesses.xml', lastmod: '2026-11-20T10:00:00Z' }])).toContain('<sitemap><loc>https://carefind.app/sitemaps/businesses.xml</loc><lastmod>2026-11-20</lastmod></sitemap>')
    const xml = urlsetXml(SITE, [{ path: '/drug/a%26b' }, { path: '/drug/a%26b' }, { path: '/x?y=1&z=2' }])
    expect(xml.match(/<url>/g)).toHaveLength(2)
    expect(xml).toContain('https://carefind.app/x?y=1&amp;z=2')
  })
})

// A147: structured data claims InStock only for a figure confirmed recently, the same rule the screens use.
describe('offerAvailability', () => {
  const recent = new Date(Date.now() - 2 * 86400e3).toISOString()
  const old = new Date(Date.now() - 40 * 86400e3).toISOString()
  it('InStock only when recently confirmed; OutOfStock at zero; no claim otherwise', () => {
    expect(offerAvailability({ stock: 5, stock_checked_at: recent })).toEqual({ availability: 'https://schema.org/InStock' })
    expect(offerAvailability({ stock: 0, stock_checked_at: old })).toEqual({ availability: 'https://schema.org/OutOfStock' })
    expect(offerAvailability({ stock: 5, stock_checked_at: old })).toEqual({})
    expect(offerAvailability({ stock: 5 })).toEqual({})
    expect(offerAvailability({ stock: null })).toEqual({})
  })
  it('a medicine page\'s offers follow it', () => {
    const listings = [
      { name: 'Zinc', price: 300, show_price: true, stock: 10, stock_checked_at: recent, business_id: BIZ.id, businesses: { ...BIZ } },
      { name: 'Zinc', price: 250, show_price: true, stock: 4, stock_checked_at: old, business_id: 'b2', businesses: { id: 'b2', name: 'Alpha Pharmacy', city: 'Yaba', business_type: 'pharmacy', show_prices: true } },
    ]
    const offers = ld(medicinePage(SITE, 'Zinc', { listings }), 'Product').offers.offers
    expect(offers.map((o) => o.availability)).toEqual(['https://schema.org/InStock', undefined])
  })
})
