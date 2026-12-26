// @vitest-environment node
// Search engines and AI crawlers get server-rendered pages (api/_handlers/seo.js) and live sitemaps
// (api/_handlers/sitemap.js), routed by api/router.js and vercel.json; people keep the app.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
// The other handlers create a Supabase client when the router is imported; none is used here.
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => ({}), auth: {}, rpc: () => ({}) }) }))
import router from '../router.js'
import { CRAWLER_UA_REGEX_SOURCE } from '../../src/lib/seo/crawlers.js'
import { newsImageUrl } from '../../src/modules/news-publishing/articleBlocks.js'

const BIZ_ID = '0b6f2c4e-1111-4222-8333-944455556666'
const PRO_ID = '1c6f2c4e-1111-4222-8333-944455556666'
const MEMBER_ID = '2d6f2c4e-1111-4222-8333-944455556666'
const POST_ID = '3e6f2c4e-1111-4222-8333-944455556666'
const NOTE_ID = '4f6f2c4e-1111-4222-8333-944455556666'
const NEWS_ID = '5a6f2c4e-1111-4222-8333-944455556666'
const COAUTHOR_ID = '6b6f2c4e-1111-4222-8333-944455556666'
const STORY = { id: NEWS_ID, headline: 'Measles cases rise in Kano', subtitle: null, body: 'Clinics ask parents to vaccinate.', hero_image_url: null, author_id: PRO_ID, status: 'approved', created_at: '2026-11-05T00:00:00Z', published_at: '2026-11-05T00:00:00Z', posting_as_business_id: null }
const NEWS_PATH = `/news/measles-cases-rise-in-kano-${NEWS_ID}`
const PENDING_ID = '7c6f2c4e-1111-4222-8333-944455556666'
const REJECTED_ID = '8d6f2c4e-1111-4222-8333-944455556666'
const SAME_AUTHOR_ID = '9e6f2c4e-1111-4222-8333-944455556666'
const NEWEST_ID = 'af6f2c4e-1111-4222-8333-944455556666'
// Other stories: the same writer's older one, someone else's newer one, and two that are not public.
const OTHER_NEWS = [
  { id: PENDING_ID, headline: 'Secret pending headline', body: 'Not yet.', author_id: PRO_ID, status: 'pending', created_at: '2026-11-07T00:00:00Z', published_at: null },
  { id: REJECTED_ID, headline: 'Rejected headline', body: 'No.', author_id: PRO_ID, status: 'rejected', created_at: '2026-11-07T00:00:00Z', published_at: null },
  { id: NEWEST_ID, headline: 'Cholera vaccines arrive', body: 'Text.', author_id: MEMBER_ID, status: 'approved', created_at: '2026-11-06T00:00:00Z', published_at: '2026-11-06T00:00:00Z' },
  { id: SAME_AUTHOR_ID, headline: 'Malaria nets for schools', body: 'Text.', author_id: PRO_ID, status: 'approved', created_at: '2026-11-01T00:00:00Z', published_at: '2026-11-01T00:00:00Z' },
]
const SEO_COLUMNS = ['seo_title', 'seo_description', 'seo_keywords']
const BUSINESS = { id: BIZ_ID, name: 'MedPlus Pharmacy', business_type: 'pharmacy', status: 'active', visible_on_carefind: true, city: 'Ikeja', state: 'Lagos', address: '12 Allen Avenue', phone: '08030000000', created_at: '2026-10-01T00:00:00Z', show_prices: true }
const LISTING = { id: 'l1', name: 'Paracetamol 500mg', generic_name: 'Paracetamol', price: 300, show_price: true, stock: 10, created_at: '2026-11-01T00:00:00Z', business_id: BIZ_ID, businesses: { ...BUSINESS } }

// A small PostgREST stand-in: answers by table and the filters the handlers use; `updated_at` is refused (400)
// unless `hasUpdatedAt`, like the database before the carehub migration.
let calls, hasUpdatedAt, hasCredits, hasSeo, hasHeroAlt
const COLUMNS = Object.fromEntries(Object.entries({
  businesses: 'id,name,address,city,state,business_type,whatsapp,phone,website,hours,maps_link,cover_url,logo_url,description,status,visible_on_carefind,latitude,longitude,lat,lng,show_prices,created_at',
  carefind_products: 'id,business_id,owner_id,name,generic_name,category,emoji,image_url,description,whatsapp,sale_type,price_unit,min_purchase,seller_location,latitude,longitude,stock,list_on_carefind,created_at,rx_status,rx_restricted,price,show_price,updated_at,reorder_level,stock_checked_at',
  profiles: 'id,display_name,created_at,is_verified,verification_label,full_name,cover_url,location,website,specialty,avatar_url,bio',
  news: 'id,headline,subtitle,body,hero_image_url,author_id,status,created_at,published_at,posting_as_business_id',
  posts: 'id,content,post_type,image_url,image_urls,subscriber_only,is_premium,repost_of,user_id,created_at',
  business_services: 'id,name,price_kobo,duration_minutes,is_active,business_id',
  reviews: 'id,rating,comment,created_at,user_id,business_id',
  news_contributors: 'news_id,user_id,position,display_name',
}).map(([t, cols]) => [t, new Set(cols.split(','))]))
function fakeFetch(url) {
  const u = new URL(url)
  const table = u.pathname.split('/').pop()
  const q = Object.fromEntries(u.searchParams)
  calls.push({ table, q })
  const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) })
  if (!hasUpdatedAt && (q.select || '').includes('updated_at')) return json({ message: 'column updated_at does not exist' }, 400)
  if (!hasSeo && /seo_/.test(q.select || '')) return json({ message: 'column news.seo_title does not exist' }, 400)
  if (!hasHeroAlt && /hero_image_alt/.test(q.select || '')) return json({ message: 'column news.hero_image_alt does not exist' }, 400)
  // Strict like PostgREST: a column the live table does not have is a 400 (the live columns, read 2026-11-22).
  const unknown = (q.select || '').replace(/\w+\([^)]*\)/g, '').split(',').map((c) => c.trim()).filter(Boolean).filter((c) => c !== 'updated_at' && c !== 'hero_image_alt' && !SEO_COLUMNS.includes(c) && !(COLUMNS[table] || new Set()).has(c))
  if (unknown.length) return json({ message: `column ${table}.${unknown[0]} does not exist` }, 400)
  const byId = (rows) => rows.filter((r) => !q.id || q.id === `eq.${r.id}`)
  switch (table) {
    case 'businesses': return json(byId([BUSINESS]))
    case 'carefind_products': return json(q.business_id ? [LISTING] : (q.name ? (q.name.toLowerCase().includes('paracetamol') ? [LISTING] : []) : [LISTING]))
    case 'business_services': return json([])
    case 'reviews': return json([{ rating: 5, comment: 'Very helpful' }])
    case 'profiles': return json(byId([
      { id: PRO_ID, full_name: 'Ada Obi', specialty: 'Pharmacist', is_verified: true, bio: 'Community pharmacist.', created_at: '2026-09-01T00:00:00Z' },
      { id: MEMBER_ID, full_name: 'Private Member', is_verified: false, bio: 'My personal bio' },
    ]).filter((p) => !q.is_verified || p.is_verified))
    case 'news': {
      // eq./neq. on id, status and author, newest published first: the filters the handlers send.
      const match = (v, f) => !f || (f.startsWith('neq.') ? String(v) !== f.slice(4) : `eq.${v}` === f)
      return json([STORY, ...OTHER_NEWS]
        .filter((n) => match(n.id, q.id) && match(n.status, q.status) && match(n.author_id, q.author_id))
        .sort((a, b) => String(b.published_at || '').localeCompare(String(a.published_at || '')))
        .slice(0, Number(q.limit) || 1000)
        // Only the description column is filtered by the select (the one test that needs it, A89).
        .map(({ hero_image_alt, ...n }) => (/hero_image_alt/.test(q.select || '') ? { ...n, hero_image_alt } : n)))
    }
    case 'news_contributors':
      if (!hasCredits) return json({ message: 'relation "public.news_contributors" does not exist' }, 404)
      return json(q.news_id === `eq.${NEWS_ID}` ? [
        { user_id: MEMBER_ID, position: 1, display_name: 'Private Member', profiles: { full_name: 'Private Member', is_verified: false } },
        { user_id: COAUTHOR_ID, position: 2, display_name: 'Chidi Nwosu', profiles: null },
      ] : [])
    case 'posts': return json(byId([
      { id: POST_ID, post_type: 'article', content: '**Five Facts About Malaria Prevention**\n\nSleep under a net.', created_at: '2026-11-03T00:00:00Z', user_id: PRO_ID },
      { id: NOTE_ID, post_type: 'text', content: 'Good morning everyone', created_at: '2026-11-04T00:00:00Z' },
    ]).filter((p) => !q.post_type || q.post_type === `eq.${p.post_type}`))
    default: return json([])
  }
}

function call(path, ua = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)') {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, body: '' }
    res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
    res.status = (c) => { res.statusCode = c; return res }
    res.send = (b) => { res.body = b; resolve(res) }
    res.end = () => resolve(res)
    res.json = (b) => { res.body = b; resolve(res) }
    router({ url: path, method: 'GET', headers: { 'user-agent': ua, host: 'carefind.app' } }, res)
  })
}
const jsonLd = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]))

beforeEach(() => {
  calls = []
  hasUpdatedAt = false
  hasCredits = true
  hasSeo = false
  hasHeroAlt = false
  vi.stubEnv('SUPABASE_URL', 'https://db.test')
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key')
  vi.stubEnv('SITE_URL', '')
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('pages for search engines and AI crawlers', () => {
  it('a pharmacy: its own title, canonical (carefind.app, readable URL), products and Pharmacy structured data', async () => {
    const res = await call('/business/' + BIZ_ID)
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toMatch(/text\/html/)
    expect(res.body).toContain('<title>MedPlus Pharmacy: Pharmacy in Ikeja, Lagos | CareFind</title>')
    expect(res.body).toContain(`<link rel="canonical" href="https://carefind.app/business/medplus-pharmacy-ikeja-lagos-${BIZ_ID}" />`)
    expect(res.body).toContain('href="/drug/paracetamol%20500mg"')
    const org = jsonLd(res.body).find((x) => x['@type'] === 'Pharmacy')
    expect(org).toMatchObject({ name: 'MedPlus Pharmacy', aggregateRating: { ratingValue: 5 } })
    // Only the public key is ever used.
    expect(fetch.mock.calls.every(([, init]) => init.headers.apikey === 'anon-key')).toBe(true)
  })

  it('the same page by its readable URL; an unknown id is a noindex 404', async () => {
    expect((await call(`/business/medplus-pharmacy-${BIZ_ID}`)).statusCode).toBe(200)
    const missing = await call('/business/not-a-real-id')
    expect(missing.statusCode).toBe(404)
    expect(missing.headers['x-robots-tag']).toBe('noindex, follow')
  })

  it('a medicine: the pharmacies that have it, with Product offers', async () => {
    const res = await call('/drug/paracetamol%20500mg', 'Mozilla/5.0 (compatible; bingbot/2.0)')
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('Paracetamol 500mg: price and availability in Nigeria (1 pharmacy)')
    expect(res.body).toContain(`href="/business/medplus-pharmacy-ikeja-lagos-${BIZ_ID}"`)
    expect(jsonLd(res.body).find((x) => x['@type'] === 'Product').offers).toMatchObject({ lowPrice: 300, priceCurrency: 'NGN' })
  })

  it('AI crawlers get the same pages', async () => {
    for (const ua of ['GPTBot/1.1 (+https://openai.com/gptbot)', 'ClaudeBot/1.0', 'PerplexityBot/1.0']) {
      expect((await call('/drug/paracetamol', ua)).body, ua).toContain('price and availability in Nigeria')
    }
  })

  it('a verified professional is indexed; an ordinary member is not described', async () => {
    const pro = await call('/u/' + PRO_ID)
    expect(pro.body).toContain('Ada Obi, Pharmacist')
    expect(jsonLd(pro.body).some((x) => x['@type'] === 'Person')).toBe(true)
    const member = await call('/u/' + MEMBER_ID)
    expect(member.statusCode).toBe(404)
    expect(member.body).not.toContain('Private Member')
    expect(member.body).not.toContain('My personal bio')
  })

  it('an article post is an Article page; an ordinary post keeps its preview card', async () => {
    const art = await call('/post/' + POST_ID)
    expect(art.body).toContain('<h1>Five Facts About Malaria Prevention</h1>')
    expect(jsonLd(art.body).find((x) => x['@type'] === 'Article')).toMatchObject({ author: { name: 'Ada Obi' } })
    const note = await call('/post/' + NOTE_ID)
    expect(note.body).toContain('og:title')
    expect(note.body).not.toContain('application/ld+json')
  })

  it('a published story names the lead writer and every co-author; only crawlable profiles are linked', async () => {
    const res = await call(NEWS_PATH)
    expect(res.statusCode).toBe(200)
    expect(res.body.replace(/<[^>]+>/g, '')).toContain('By Ada Obi, Private Member and Chidi Nwosu')
    expect(res.body).toContain(`<a href="/u/ada-obi-pharmacist-${PRO_ID}" rel="author">Ada Obi</a>`)
    expect(jsonLd(res.body).find((x) => x['@type'] === 'NewsArticle').author).toEqual([
      { '@type': 'Person', name: 'Ada Obi', url: `https://carefind.app/u/ada-obi-pharmacist-${PRO_ID}` },
      { '@type': 'Person', name: 'Private Member' },
      { '@type': 'Person', name: 'Chidi Nwosu' },
    ])
    expect(calls.find((c) => c.table === 'news_contributors').q).toMatchObject({ news_id: `eq.${NEWS_ID}`, order: 'position.asc' })
  })

  it('before the co-authors table exists, a story still credits its lead writer', async () => {
    hasCredits = false
    const res = await call(NEWS_PATH)
    expect(res.statusCode).toBe(200)
    expect(jsonLd(res.body).find((x) => x['@type'] === 'NewsArticle').author).toEqual({ '@type': 'Person', name: 'Ada Obi', url: `https://carefind.app/u/ada-obi-pharmacist-${PRO_ID}` })
  })

  it('home and directory link to every business; /search lists medicines A to Z', async () => {
    expect((await call('/')).body).toContain(`/business/medplus-pharmacy-ikeja-lagos-${BIZ_ID}`)
    expect((await call('/business-directory')).body).toContain('<h2>Lagos</h2>')
    const search = await call('/search')
    expect(search.body).toContain('href="/drug/paracetamol%20500mg"')
    expect((await call('/search?q=amox')).headers['x-robots-tag']).toBe('noindex, follow')
  })

  it('SITE_URL changes the canonical host', async () => {
    vi.stubEnv('SITE_URL', 'https://www.carefind.app')
    expect((await call('/business/' + BIZ_ID)).body).toContain('href="https://www.carefind.app/business/')
  })
})

describe('routing', () => {
  it('people are not served these pages (the app keeps the URL); preview bots keep their cards', async () => {
    const human = await call('/business/' + BIZ_ID, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1')
    expect(human.statusCode).toBe(404)                      // only reachable by a mis-routed request: no page leaks
    const preview = await call('/business/' + BIZ_ID, 'WhatsApp/2.23.20.0')
    expect(preview.body).toContain('og:title')
    expect(preview.body).not.toContain('application/ld+json')
  })
  it('an /api path is never turned into a page', async () => {
    const res = await call('/api/nope')
    expect(res.statusCode).toBe(404)
    expect(typeof res.body).toBe('object')
  })
  it('vercel.json sends search and AI crawlers and sitemaps to the router, before the app fallback; the static sitemap is gone', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const cfg = JSON.parse(readFileSync(root + 'vercel.json', 'utf8'))
    const idx = (pred) => cfg.rewrites.findIndex(pred)
    const seo = idx((r) => r.has?.some((h) => h.key === 'user-agent' && h.value === CRAWLER_UA_REGEX_SOURCE))
    const spa = idx((r) => r.destination === '/index.html')
    expect(seo).toBeGreaterThan(-1)
    expect(cfg.rewrites[seo].destination).toBe('/api/router')
    expect(spa).toBeGreaterThan(seo)
    expect(idx((r) => r.source === '/sitemap.xml')).toBeLessThan(spa)
    expect(idx((r) => r.source === '/sitemaps/(.*)')).toBeLessThan(spa)
    expect(existsSync(root + 'public/sitemap.xml')).toBe(false)
    // robots.txt is served by the router (each host its own), so no static file may shadow the rewrite.
    expect(idx((r) => r.source === '/robots.txt' && r.destination === '/api/router')).toBeLessThan(spa)
    expect(existsSync(root + 'public/robots.txt')).toBe(false)
  })
  it('CareFind\'s robots.txt is served unchanged on CareFind\'s hosts', async () => {
    const res = await call('/robots.txt', 'Mozilla/5.0')
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toMatch(/text\/plain/)
    expect(res.body).toContain('Sitemap: https://carefind.app/sitemap.xml')
    expect(res.body).toContain('User-agent: GPTBot')
    expect(res.body).toContain('Disallow: /track/')
  })
})

describe('sitemaps', () => {
  it('the index lists one sitemap per kind on carefind.app', async () => {
    const res = await call('/sitemap.xml', 'Mozilla/5.0')
    expect(res.headers['content-type']).toMatch(/xml/)
    for (const k of ['pages', 'businesses', 'medicines', 'professionals', 'articles']) expect(res.body).toContain(`<loc>https://carefind.app/sitemaps/${k}.xml</loc>`)
  })
  it('each kind lists its public pages with lastmod, by the same rules as the pages', async () => {
    expect((await call('/sitemaps/businesses.xml')).body).toContain(`<loc>https://carefind.app/business/medplus-pharmacy-ikeja-lagos-${BIZ_ID}</loc><lastmod>2026-10-01</lastmod>`)
    const meds = (await call('/sitemaps/medicines.xml')).body
    expect(meds).toContain('<loc>https://carefind.app/drug/paracetamol%20500mg</loc>')
    expect(meds).toContain('<loc>https://carefind.app/drug/paracetamol</loc>')     // the generic name too
    const pros = (await call('/sitemaps/professionals.xml')).body
    expect(pros).toContain(`/u/ada-obi-pharmacist-${PRO_ID}`)
    expect(pros).not.toContain(MEMBER_ID)
    const arts = (await call('/sitemaps/articles.xml')).body
    expect(arts).toContain(`/post/five-facts-about-malaria-prevention-${POST_ID}`)
    expect(arts).not.toContain(NOTE_ID)
    expect((await call('/sitemaps/nope.xml')).statusCode).toBe(404)
  })
  it('uses updated_at once the database has it (and works before)', async () => {
    hasUpdatedAt = true
    BUSINESS.updated_at = '2026-11-21T08:00:00Z'
    try {
      expect((await call('/sitemaps/businesses.xml')).body).toContain('<lastmod>2026-11-21</lastmod>')
    } finally { delete BUSINESS.updated_at }
    expect(calls.some((c) => c.table === 'businesses' && c.q.select.includes('updated_at'))).toBe(true)
  })
})

// Phase 5: one URL per story, the full story for crawlers, accurate metadata and structured data, previews, sitemap.
describe('news stories (Phase 5)', () => {
  const IMG_PATH = `${PRO_ID}/1733400000000-abc123.jpg`
  // Built from the configured project URL, as the page builds it (never from a URL stored in the body).
  const IMG_URL = newsImageUrl(IMG_PATH)
  const BODY = JSON.stringify([
    { id: 'a', type: 'text', content: 'Clinics ask parents to **vaccinate**.' },
    { id: 'b', type: 'text', content: '# Why it matters\nMeasles spreads fast.' },
    { id: 'c', type: 'image', path: IMG_PATH, alt: 'A nurse vaccinating a child', caption: 'Vaccination day in Kano', width: 1200, height: 800 },
    { id: 'd', type: 'text', content: '- Check the card\n- Visit a clinic' },
    { id: 'e', type: 'image', path: 'https://evil.example/x.jpg', alt: 'tampered' },
    { id: 'f', type: 'text', content: '<script>alert(1)</script> and [a link](https://who.int)' },
  ])
  async function withStory(patch, fn) {
    const saved = { ...STORY }
    Object.assign(STORY, patch)
    try { return await fn() } finally { for (const k of Object.keys(STORY)) delete STORY[k]; Object.assign(STORY, saved) }
  }
  const articleLd = (html) => jsonLd(html).find((x) => x['@type'] === 'NewsArticle')
  const head = (html) => html.slice(0, html.indexOf('</head>'))

  it('the canonical address answers 200 with its own canonical, Open Graph and index directives', async () => {
    const res = await call(NEWS_PATH)
    expect(res.statusCode).toBe(200)
    expect(res.headers['x-robots-tag']).toMatch(/^index, follow/)
    expect(res.body).toContain(`<link rel="canonical" href="https://carefind.app${NEWS_PATH}" />`)
    expect(res.body).toContain(`<meta property="og:url" content="https://carefind.app${NEWS_PATH}" />`)
    expect(res.body).toContain('<meta property="og:type" content="article" />')
    // Exactly one canonical and one description: no duplicate metadata.
    expect(res.body.match(/rel="canonical"/g)).toHaveLength(1)
    expect(res.body.match(/<meta name="description"/g)).toHaveLength(1)
  })

  it('any other address of a published story moves permanently to the canonical one (query kept)', async () => {
    for (const path of ['/news/' + NEWS_ID, `/news/an-old-headline-${NEWS_ID}`, `/news/measles-cases-rise-in-kano-${NEWS_ID.toUpperCase()}`, NEWS_PATH + '/']) {
      const res = await call(path)
      expect(res.statusCode, path).toBe(301)
      expect(res.headers.location, path).toBe(`https://carefind.app${NEWS_PATH}`)
    }
    expect((await call(`/news/${NEWS_ID}?utm_source=whatsapp`)).headers.location).toBe(`https://carefind.app${NEWS_PATH}?utm_source=whatsapp`)
  })

  it('a pending or rejected story is a noindex 404 at any address: never redirected, never described', async () => {
    for (const id of [PENDING_ID, REJECTED_ID]) {
      for (const path of ['/news/' + id, `/news/guess-${id}`]) {
        const res = await call(path)
        expect(res.statusCode, path).toBe(404)
        expect(res.headers.location).toBeUndefined()
        expect(res.headers['x-robots-tag']).toBe('noindex, follow')
        expect(res.body).not.toMatch(/Secret pending headline|Rejected headline|Not yet/)
        expect(res.body).not.toContain('NewsArticle')
      }
    }
    const missing = await call('/news/does-not-exist-bf6f2c4e-1111-4222-8333-944455556666')
    expect([missing.statusCode, missing.headers['x-robots-tag']]).toEqual([404, 'noindex, follow'])
  })

  it('the image address comes from the configured project', () => expect(IMG_URL).toMatch(/^https?:\/\/.+\/storage\/v1\/object\/public\/news-images\//))
  it('crawlers get the whole story in order: one h1, headings, images with alt and caption where the writer put them', async () => {
    await withStory({ body: BODY, subtitle: 'Parents urged to act' }, async () => {
      const html = (await call(NEWS_PATH)).body
      expect(html.match(/<h1[ >]/g)).toHaveLength(1)
      const order = ['<h1>Measles cases rise in Kano</h1>', 'Parents urged to act', '<strong>vaccinate</strong>', '>Why it matters</h2>',
        `<img src="${IMG_URL}" alt="A nurse vaccinating a child" width="1200" height="800"`, '<figcaption>Vaccination day in Kano</figcaption>',
        '<li>Check the card</li>', '&lt;script&gt;alert(1)&lt;/script&gt;', 'href="https://who.int"']
      const bodyHtml = html.slice(html.indexOf('<body>'))
      const at = order.map((piece) => bodyHtml.indexOf(piece))
      expect(at.every((i) => i > -1), JSON.stringify(order.filter((_, i) => at[i] < 0))).toBe(true)
      expect([...at].sort((a, b) => a - b)).toEqual(at)
      expect(html).not.toContain('evil.example')
      expect(html).not.toContain('<script>alert')
      expect(html).toMatch(/<article>[\s\S]*<header>[\s\S]*<time datetime="2026-11-05T00:00:00.000Z">5 November 2026<\/time>/)
      // No main image: the first image in the story is the share image, but it is shown once, in its place.
      expect(html.split(`src="${IMG_URL}"`)).toHaveLength(2)
    })
  })

  it('NewsArticle structured data reflects the real story (Google\'s article properties)', async () => {
    hasUpdatedAt = true
    await withStory({ body: BODY, updated_at: '2026-11-08T10:00:00Z' }, async () => {
      const html = (await call(NEWS_PATH)).body
      const ld = articleLd(html)
      expect(ld).toMatchObject({
        '@context': 'https://schema.org', headline: 'Measles cases rise in Kano', url: `https://carefind.app${NEWS_PATH}`,
        mainEntityOfPage: { '@type': 'WebPage', '@id': `https://carefind.app${NEWS_PATH}` },
        image: [IMG_URL], datePublished: '2026-11-05T00:00:00Z', dateModified: '2026-11-08T10:00:00Z',
        publisher: { '@type': 'Organization', name: 'CareFind', logo: { '@type': 'ImageObject', url: 'https://carefind.app/icon-512.png' } },
        isAccessibleForFree: true, articleSection: 'Health', inLanguage: 'en-NG',
      })
      expect(ld.headline.length).toBeLessThanOrEqual(110)
      expect(ld.wordCount).toBeGreaterThan(10)
      expect(ld.keywords).toBeUndefined()                       // none set: none invented
      expect(html).toContain('<meta property="article:modified_time" content="2026-11-08T10:00:00Z" />')
      expect(html).toContain('Updated <time datetime="2026-11-08T10:00:00.000Z">')
      // Every JSON-LD block parses and names its type.
      for (const block of jsonLd(html)) expect(block['@type']).toBeTruthy()
    })
  })

  it('an editor\'s search title, description and keywords are used; the headline stays the headline', async () => {
    hasSeo = true
    await withStory({ seo_title: 'Measles in Kano: where to vaccinate', seo_description: 'Measles cases are rising in Kano. Which clinics vaccinate children for free, and what parents should look out for.', seo_keywords: ['measles', 'kano'] }, async () => {
      const html = (await call(NEWS_PATH)).body
      expect(head(html)).toContain('<title>Measles in Kano: where to vaccinate | CareFind</title>')
      expect(head(html)).toContain('<meta property="og:title" content="Measles in Kano: where to vaccinate" />')
      expect(head(html)).toContain('<meta name="description" content="Measles cases are rising in Kano. Which clinics vaccinate children for free, and what parents should look out for." />')
      expect(head(html)).toContain('<meta name="keywords" content="measles, kano" />')
      expect(head(html)).toContain('<meta property="article:tag" content="measles" />')
      expect(articleLd(html)).toMatchObject({ headline: 'Measles cases rise in Kano', keywords: 'measles, kano' })
      expect(html).toContain('<h1>Measles cases rise in Kano</h1>')
    })
    hasSeo = false
    const plain = head((await call(NEWS_PATH)).body)
    expect(plain).toContain('<title>Measles cases rise in Kano | CareFind</title>')
    expect(plain).toContain('<meta name="description" content="Clinics ask parents to vaccinate." />')
    expect(plain).not.toContain('name="keywords"')
  })

  it('links more published stories: the same writer\'s first, never an unpublished one', async () => {
    const html = (await call(NEWS_PATH)).body
    const aside = html.slice(html.indexOf('<aside'), html.indexOf('</aside>'))
    expect(aside).toContain('More from CareFind News')
    expect(aside.indexOf(`/news/malaria-nets-for-schools-${SAME_AUTHOR_ID}`)).toBeGreaterThan(-1)
    expect(aside.indexOf(`/news/malaria-nets-for-schools-${SAME_AUTHOR_ID}`)).toBeLessThan(aside.indexOf(`/news/cholera-vaccines-arrive-${NEWEST_ID}`))
    expect(aside).not.toMatch(new RegExp(`${PENDING_ID}|${REJECTED_ID}|${NEWS_ID}`))
  })

  it('a story posted as a business credits the business as an Organization, linked to its page', async () => {
    await withStory({ posting_as_business_id: BIZ_ID }, async () => {
      const ld = articleLd((await call(NEWS_PATH)).body)
      expect(ld.author[0]).toEqual({ '@type': 'Organization', name: 'MedPlus Pharmacy', url: `https://carefind.app/business/medplus-pharmacy-ikeja-lagos-${BIZ_ID}` })
    })
  })

  it('share previews (WhatsApp, Facebook, X, LinkedIn, Telegram) get the story\'s own card and canonical URL', async () => {
    hasSeo = true
    await withStory({ hero_image_url: 'https://xyz.supabase.co/storage/v1/object/public/news-images/hero.jpg', seo_title: 'Measles in Kano: where to vaccinate' }, async () => {
      for (const ua of ['WhatsApp/2.23.20.0 A', 'facebookexternalhit/1.1', 'Twitterbot/1.0', 'LinkedInBot/1.0', 'TelegramBot (like TwitterBot)']) {
        const res = await call(NEWS_PATH, ua)
        const h = head(res.body)
        expect(res.statusCode, ua).toBe(200)
        expect(h, ua).toContain('<meta property="og:title" content="Measles in Kano: where to vaccinate" />')
        expect(h, ua).toContain('<meta property="og:image" content="https://xyz.supabase.co/storage/v1/object/public/news-images/hero.jpg" />')
        expect(h, ua).toContain('<meta property="og:image:alt" content="Measles cases rise in Kano" />')
        expect(h, ua).toContain('<meta name="twitter:card" content="summary_large_image" />')
        expect(h, ua).toContain('<meta name="twitter:image" content="https://xyz.supabase.co/storage/v1/object/public/news-images/hero.jpg" />')
        expect(h, ua).toContain(`<meta property="og:url" content="https://carefind.app${NEWS_PATH}" />`)
        expect(h, ua).toContain('<meta property="og:site_name" content="CareFind" />')
        // The main image is shown above the body, as in the app.
        expect(res.body.slice(res.body.indexOf('<header>'))).toContain('<figure><img src="https://xyz.supabase.co/storage/v1/object/public/news-images/hero.jpg" alt="Measles cases rise in Kano" fetchpriority="high" /></figure>')
      }
      expect((await call('/news/' + NEWS_ID, 'WhatsApp/2.23.20.0 A')).statusCode).toBe(301)
      const hidden = await call('/news/' + PENDING_ID, 'facebookexternalhit/1.1')
      expect(hidden.statusCode).toBe(404)
      expect(hidden.body).not.toContain('Secret pending headline')
    })
  })

  it('the main image description is used once the database has it; before, the SEO values still load (A89)', async () => {
    hasSeo = true
    hasUpdatedAt = true // as live: only the description column is missing
    await withStory({ hero_image_url: 'https://xyz.supabase.co/storage/v1/object/public/news-images/hero.jpg', hero_image_alt: 'A nurse vaccinating a child', seo_title: 'Measles in Kano: where to vaccinate' }, async () => {
      // Without the column: one read refused, the next without only the description keeps the editor's title.
      let res = await call(NEWS_PATH)
      expect(head(res.body)).toContain('<meta property="og:title" content="Measles in Kano: where to vaccinate" />')
      expect(head(res.body)).toContain('<meta property="og:image:alt" content="Measles cases rise in Kano" />')
      const storyReads = calls.filter((c) => c.table === 'news' && c.q.id === `eq.${NEWS_ID}`)
      expect(storyReads.map((c) => /hero_image_alt/.test(c.q.select))).toEqual([true, false])
      expect(storyReads[1].q.select).toContain('seo_title')
      // With it: the image is described by its own description on the card and above the body.
      hasHeroAlt = true
      res = await call(NEWS_PATH)
      expect(head(res.body)).toContain('<meta property="og:image:alt" content="A nurse vaccinating a child" />')
      expect(head(res.body)).toContain('<meta name="twitter:image:alt" content="A nurse vaccinating a child" />')
      expect(res.body).toContain('<figure><img src="https://xyz.supabase.co/storage/v1/object/public/news-images/hero.jpg" alt="A nurse vaccinating a child" fetchpriority="high" /></figure>')
    })
  })

  it('people are never served the crawler page for a story', async () => {
    expect((await call(NEWS_PATH, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1')).statusCode).toBe(404)
  })

  it('the articles sitemap lists every published story at its canonical URL with its image, and nothing unpublished', async () => {
    await withStory({ hero_image_url: 'https://xyz.supabase.co/storage/v1/object/public/news-images/hero.jpg' }, async () => {
      const xml = (await call('/sitemaps/articles.xml', 'Mozilla/5.0')).body
      expect(xml).toContain('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"')
      expect(xml).toContain(`<loc>https://carefind.app${NEWS_PATH}</loc><lastmod>2026-11-05</lastmod>`)
      expect(xml).toContain('<image:image><image:loc>https://xyz.supabase.co/storage/v1/object/public/news-images/hero.jpg</image:loc></image:image>')
      expect(xml).toContain(`/news/cholera-vaccines-arrive-${NEWEST_ID}</loc>`)
      expect(xml).not.toMatch(new RegExp(`${PENDING_ID}|${REJECTED_ID}`))
      expect(calls.find((c) => c.table === 'news' && !c.q.id).q.status).toBe('eq.approved')
    })
  })
})
