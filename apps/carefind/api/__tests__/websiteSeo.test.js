// @vitest-environment node
// Business websites for crawlers (api/_handlers/website-seo.js): one canonical address per page (a verified custom
// domain, else CareFind's /site/<slug>), 301s from every other address, published pages only, product metadata,
// robots.txt and sitemaps per host, and no page listed twice across the default address and the custom domain.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
// The other handlers create a Supabase client when the router is imported; none is used here.
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => ({}), auth: {}, rpc: () => ({}) }) }))
import router from '../router.js'
import { websiteRequest, buildWebsitePage, renderWebsitePage, websiteUrls, carefindWebsiteUrls } from '../_handlers/website-seo.js'
import { websiteCanonicalUrl } from '../../src/modules/business-website/siteCanonical.js'

const LISTING = '11111111-2222-4333-8444-555555555555'
const ITEM = { listing_id: LISTING, name: 'Panadol Extra', generic_name: 'Paracetamol', description: 'Fast relief <b>now</b>', category: 'Pain relief', price_kobo: 55000, availability: 'in_stock', images: ['https://cdn.example/p.jpg'], published_at: '2026-12-01T00:00:00Z' }
const PAGES = [
  { id: 'h', title: 'Home', slug: 'home', isHome: true, status: 'published', showInNav: true, showInFooter: false, seo: { title: '', description: '' }, sections: [{ id: 's1', type: 'hero', hidden: false, props: { heading: 'Welcome to Kemi', text: 'Open daily' } }, { id: 's2', type: 'product_grid', hidden: false, props: { heading: 'New' } }] },
  { id: 'a', title: 'About us', slug: 'about', isHome: false, status: 'published', showInNav: true, showInFooter: false, seo: { title: 'About Kemi Pharmacy', description: 'Who we are' }, sections: [{ id: 's3', type: 'faq', hidden: false, props: { heading: 'FAQ', items: [{ question: 'Open Sunday?', answer: 'Yes' }] } }] },
]
const SITE = (o = {}) => ({ id: 'w1', slug: 'kemi', published_at: '2026-12-02T00:00:00Z', custom_domain: null, commerce_enabled: true,
  business: { id: 'b1', name: 'Kemi Pharmacy', business_type: 'pharmacy', city: 'Ikeja', state: 'Lagos' },
  content: { pages: PAGES, redirects: [{ from: 'who-we-are', to: 'about' }], about: { headline: 'Care you trust', description: 'Since 1999' }, contact: { phone: '08030000001' }, branding: { logoUrl: 'https://cdn.example/logo.png' }, navigation: { showShop: true, footerShop: false, shopLabel: 'Shop' } },
  ...o,
})

function loader(site = SITE(), { hostSlug = null } = {}) {
  return {
    resolveHost: vi.fn(async () => hostSlug),
    site: vi.fn(async (slug) => (slug === site?.slug ? site : null)),
    catalogue: vi.fn(async () => ({ total: 1, categories: ['Pain relief'], items: [ITEM] })),
    product: vi.fn(async (_s, id) => (id === LISTING ? ITEM : null)),
    sitemap: vi.fn(async () => [{ slug: 'kemi', custom_domain: site?.custom_domain || null }, { slug: 'other', custom_domain: 'www.other.ng' }]),
  }
}
const ENV = { SITE_URL: 'https://carefind.app', WEBSITE_BASE_DOMAIN: 'sites.carefind.app', VITE_WEBSITE_CUSTOM_DOMAINS: 'on' }
const req = (url, host = 'carefind.app') => ({ url, headers: { host } })
const target = (url, host) => websiteRequest(req(url, host), ENV)

describe('which website a request is for', () => {
  it('CareFind paths, subdomains and custom domains', () => {
    expect(target('/site/kemi/about?x=1')).toEqual({ via: 'path', slug: 'kemi', host: 'carefind.app', path: '/about', query: '?x=1' })
    expect(target('/products/x', 'kemi.sites.carefind.app')).toMatchObject({ via: 'subdomain', slug: 'kemi', path: '/products/x' })
    expect(target('/', 'www.kemi.ng')).toMatchObject({ via: 'custom', host: 'www.kemi.ng', path: '/' })
    expect(target('/business/1')).toBeNull()
    expect(target('/site/Bad_Slug')).toBeNull()
  })
  it('custom domains are ignored unless enabled', () => {
    expect(websiteRequest(req('/', 'www.kemi.ng'), { ...ENV, VITE_WEBSITE_CUSTOM_DOMAINS: '' })).toBeNull()
  })
})

describe('canonical addresses', () => {
  it('a verified custom domain is canonical; otherwise /site/<slug>', () => {
    expect(websiteCanonicalUrl(SITE(), '/about?x', 'https://carefind.app')).toBe('https://carefind.app/site/kemi/about')
    expect(websiteCanonicalUrl(SITE(), '/', 'https://carefind.app')).toBe('https://carefind.app/site/kemi')
    expect(websiteCanonicalUrl(SITE({ custom_domain: 'www.kemi.ng' }), '/', 'https://carefind.app')).toBe('https://www.kemi.ng/')
  })
  it('a crawler on the default address of a site with a verified domain is sent there (301), path and query kept', async () => {
    const site = SITE({ custom_domain: 'www.kemi.ng' })
    expect(await buildWebsitePage(target('/site/kemi/about?ref=1'), { load: loader(site), env: ENV })).toEqual({ redirect: 'https://www.kemi.ng/about?ref=1' })
    expect(await buildWebsitePage(target('/about', 'kemi.sites.carefind.app'), { load: loader(site), env: ENV })).toEqual({ redirect: 'https://www.kemi.ng/about' })
  })
  it('the subdomain alias points crawlers to /site/<slug> when there is no custom domain', async () => {
    expect(await buildWebsitePage(target('/shop', 'kemi.sites.carefind.app'), { load: loader(), env: ENV })).toEqual({ redirect: 'https://carefind.app/site/kemi/shop' })
  })
  it('a custom host serves only a verified, published site', async () => {
    const page = await buildWebsitePage(target('/', 'www.unknown.ng'), { load: loader(SITE(), { hostSlug: null }), env: ENV })
    expect(page).toMatchObject({ status: 404, robots: 'noindex, follow' })
  })
})

describe('pages', () => {
  it('the home page: title, description, canonical, organisation data, products, navigation', async () => {
    const page = await buildWebsitePage(target('/site/kemi'), { load: loader(), env: ENV })
    expect(page).toMatchObject({ status: 200, robots: 'index, follow', title: 'Kemi Pharmacy', canonical: 'https://carefind.app/site/kemi', h1: 'Care you trust' })
    const html = renderWebsitePage(page)
    expect(html).toContain('<link rel="canonical" href="https://carefind.app/site/kemi" />')
    expect(html).toContain('<meta property="og:image" content="https://cdn.example/logo.png" />')
    expect(html).toContain('Welcome to Kemi')
    expect(html).toContain('href="https://carefind.app/site/kemi/about"')
    expect(html).toContain(`href="https://carefind.app/site/kemi/products/panadol-extra--${LISTING}"`)
    expect(html).toContain('"@type":"Pharmacy"')
  })
  it('a page uses its own SEO fields; a renamed page redirects', async () => {
    const page = await buildWebsitePage(target('/', 'www.kemi.ng'), { load: loader(SITE({ custom_domain: 'www.kemi.ng' }), { hostSlug: 'kemi' }), env: ENV })
    expect(page.canonical).toBe('https://www.kemi.ng/')
    const about = await buildWebsitePage(target('/about', 'www.kemi.ng'), { load: loader(SITE({ custom_domain: 'www.kemi.ng' }), { hostSlug: 'kemi' }), env: ENV })
    expect(about).toMatchObject({ title: 'About Kemi Pharmacy | Kemi Pharmacy', description: 'Who we are', canonical: 'https://www.kemi.ng/about' })
    expect(renderWebsitePage(about)).toContain('Open Sunday? — Yes')
    expect(await buildWebsitePage(target('/site/kemi/who-we-are'), { load: loader(), env: ENV })).toEqual({ redirect: 'https://carefind.app/site/kemi/about' })
  })
  it('a draft page, an unknown page or category is 404 + noindex with no canonical', async () => {
    const site = SITE()
    site.content.pages = [PAGES[0], { ...PAGES[1], status: 'draft' }]
    // the public read already removes drafts (website_public_content); a stale or crafted one still is not served
    const draft = await buildWebsitePage(target('/site/kemi/about'), { load: loader(site), env: ENV })
    expect(draft).toMatchObject({ status: 404, robots: 'noindex, follow' })
    expect(draft.canonical).toBeUndefined()
    expect((await buildWebsitePage(target('/site/kemi/categories/nope'), { load: loader(), env: ENV })).status).toBe(404)
  })
  it('cart, checkout and order pages are never indexed', async () => {
    for (const p of ['/cart', '/checkout', '/order-success/WO-ABCDEF0123456789ABCD']) {
      expect((await buildWebsitePage(target('/site/kemi' + p), { load: loader(), env: ENV })).robots).toBe('noindex, nofollow')
    }
  })
  it('a product: Product data with price and availability, escaped text, canonical slug enforced', async () => {
    const page = await buildWebsitePage(target(`/site/kemi/products/panadol-extra--${LISTING}`), { load: loader(), env: ENV })
    const html = renderWebsitePage(page)
    expect(html).toContain('<meta property="og:type" content="product" />')
    expect(html).toContain('<meta property="product:price:amount" content="550.00" />')
    expect(html).toContain('Fast relief &lt;b&gt;now&lt;/b&gt;')
    expect(html).not.toContain('<b>now</b>')
    const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])
    expect(ld).toMatchObject({ '@type': 'Product', name: 'Panadol Extra', offers: { price: '550.00', priceCurrency: 'NGN', availability: 'https://schema.org/InStock' } })
    expect(await buildWebsitePage(target(`/site/kemi/products/old-name--${LISTING}`), { load: loader(), env: ENV })).toEqual({ redirect: `https://carefind.app/site/kemi/products/panadol-extra--${LISTING}` })
    expect((await buildWebsitePage(target('/site/kemi/products/x--99999999-2222-4333-8444-555555555555'), { load: loader(), env: ENV })).status).toBe(404)
  })
  it('a category page lists only its products', async () => {
    const page = await buildWebsitePage(target('/site/kemi/categories/pain-relief'), { load: loader(), env: ENV })
    expect(page).toMatchObject({ status: 200, h1: 'Pain relief', canonical: 'https://carefind.app/site/kemi/categories/pain-relief' })
    expect(page.products).toHaveLength(1)
  })
})

describe('sitemaps', () => {
  it('a website\'s URLs at its canonical address: published pages, shop, categories, products', async () => {
    const urls = (await websiteUrls(SITE({ custom_domain: 'www.kemi.ng' }), { load: loader(), env: ENV })).map((u) => u.path)
    expect(urls).toEqual(['https://www.kemi.ng/', 'https://www.kemi.ng/about', 'https://www.kemi.ng/shop', 'https://www.kemi.ng/categories/pain-relief', `https://www.kemi.ng/products/panadol-extra--${LISTING}`])
  })
  it('CareFind lists only sites without a verified domain, so no page is listed twice', async () => {
    const l = loader()
    const urls = (await carefindWebsiteUrls({ load: l, env: ENV })).map((u) => u.path)
    expect(urls[0]).toBe('https://carefind.app/site/kemi')
    expect(urls.every((u) => u.startsWith('https://carefind.app/site/kemi'))).toBe(true)
    expect(l.site).not.toHaveBeenCalledWith('other')
  })
})

// Through the router, with the public reads faked at the fetch level.
describe('router', () => {
  let site
  beforeEach(() => {
    site = SITE({ custom_domain: 'www.kemi.ng' })
    vi.stubEnv('SUPABASE_URL', 'https://db.test')
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key')
    vi.stubEnv('SITE_URL', 'https://carefind.app')
    vi.stubEnv('VITE_WEBSITE_CUSTOM_DOMAINS', 'on')
    vi.stubEnv('WEBSITE_BASE_DOMAIN', 'sites.carefind.app')
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      const name = new URL(url).pathname.replace('/rest/v1/rpc/', '')
      const args = init?.body ? JSON.parse(init.body) : {}
      const out = {
        website_resolve_host: args.p_host === 'www.kemi.ng' ? 'kemi' : null,
        website_public_site: args.p_slug === 'kemi' ? site : null,
        website_public_catalogue: { total: 1, categories: ['Pain relief'], items: [ITEM] },
        website_public_product: ITEM,
        website_public_sitemap: [{ slug: 'kemi', custom_domain: 'www.kemi.ng' }],
      }[name]
      return { ok: true, status: 200, json: async () => out ?? null, text: async () => JSON.stringify(out ?? null) }
    }))
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

  const call = (path, host, ua = 'Mozilla/5.0 (compatible; Googlebot/2.1)') => new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, body: '' }
    res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
    res.status = (c) => { res.statusCode = c; return res }
    res.send = (b) => { res.body = b; resolve(res) }
    res.json = (b) => { res.body = b; resolve(res) }
    router({ url: path, method: 'GET', headers: { 'user-agent': ua, host } }, res)
  })

  it('a crawler on the custom domain gets the page; on CareFind\'s address, a 301 to the domain', async () => {
    const home = await call('/', 'www.kemi.ng')
    expect(home.statusCode).toBe(200)
    expect(home.body).toContain('<link rel="canonical" href="https://www.kemi.ng/" />')
    const moved = await call('/site/kemi/about', 'carefind.app')
    expect(moved.statusCode).toBe(301)
    expect(moved.headers.location).toBe('https://www.kemi.ng/about')
  })
  it('link-preview bots get the same tags', async () => {
    const res = await call('/products/panadol-extra--' + LISTING, 'www.kemi.ng', 'WhatsApp/2.23')
    expect(res.body).toContain('<meta property="og:title" content="Panadol Extra | Kemi Pharmacy" />')
  })
  it('robots.txt and sitemap.xml on the custom domain are the site\'s own', async () => {
    const robots = await call('/robots.txt', 'www.kemi.ng', 'Mozilla/5.0')
    expect(robots.body).toContain('Sitemap: https://www.kemi.ng/sitemap.xml')
    expect(robots.body).toContain('Disallow: /checkout')
    const sm = await call('/sitemap.xml', 'www.kemi.ng', 'Mozilla/5.0')
    expect(sm.headers['content-type']).toMatch(/xml/)
    expect(sm.body).toContain('<loc>https://www.kemi.ng/about</loc>')
    expect(sm.body).not.toContain('carefind.app')
  })
  it('the subdomain alias has no sitemap of its own and no Sitemap line', async () => {
    expect((await call('/sitemap.xml', 'kemi.sites.carefind.app', 'Mozilla/5.0')).statusCode).toBe(404)
    expect((await call('/robots.txt', 'kemi.sites.carefind.app', 'Mozilla/5.0')).body).not.toContain('Sitemap:')
  })
  it('CareFind\'s own robots.txt is unchanged, and its sitemap index lists the websites sitemap', async () => {
    expect((await call('/robots.txt', 'carefind.app', 'Mozilla/5.0')).body).toContain('Sitemap: https://carefind.app/sitemap.xml')
    expect((await call('/sitemap.xml', 'carefind.app', 'Mozilla/5.0')).body).toContain('<loc>https://carefind.app/sitemaps/websites.xml</loc>')
    // the only site has a verified domain: listed there, not here
    expect((await call('/sitemaps/websites.xml', 'carefind.app', 'Mozilla/5.0')).body).not.toContain('<loc>')
  })
  it('people are never served these pages (the app keeps the address)', async () => {
    const res = await call('/site/kemi/about', 'carefind.app', 'Mozilla/5.0 (iPhone) Safari/604.1')
    expect(res.statusCode).toBe(404)
  })
})
