// Business websites for search engines and link previews (website builder, Phase 6): server-rendered pages, robots.txt
// and sitemaps, for every address a website answers on:
//   CareFind's host   /site/<slug>/…
//   <slug>.<WEBSITE_BASE_DOMAIN>/…
//   a verified custom domain /…   (website_resolve_host answers only for a verified domain of a published site)
//
// One canonical address per page (src/modules/business-website/siteCanonical.js): the verified custom domain when there
// is one, else CareFind's /site/<slug>. A crawler that arrives at another address is sent there with a 301, so the
// default address and the custom domain never compete in search results. People are never redirected here (vercel.json
// sends only crawlers, sitemaps and robots.txt to the router), so a customer's cart and checkout are never interrupted.
//
// Reads as a logged-out visitor (api/_lib/publicData.js: anon key): published content and website-published products
// only. Draft pages never arrive (website_public_content removes them) and unknown addresses are 404 + noindex. Every
// value is escaped; nothing a business typed becomes markup.
import { resolveSitePath } from '@care-ecosystem/shared-website/routes'
import { livePages, sitePages, pagePath, navigationLinks } from '@care-ecosystem/shared-website/pages'
import { categorySlug, productPathSegment } from '@care-ecosystem/shared-website/catalogueQuery'
import { resolveSiteHost } from '../../src/modules/business-website/siteHost.js'
import { websiteCanonicalOrigin, websiteCanonicalUrl } from '../../src/modules/business-website/siteCanonical.js'
import { serverSiteUrl } from '../../src/lib/seo/site.js'
import { esc, jsonLdScript } from '../../src/lib/seo/render.js'
import { urlsetXml } from '../../src/lib/seo/sitemap.js'
import { websiteRobotsTxt } from '../../src/lib/seo/robotsTxt.js'
import { rpc } from '../_lib/publicData.js'

const SLUG = /^[a-z0-9]([a-z0-9-]{1,46}[a-z0-9])$/
const MAX_PRODUCTS = 200

const hostOf = (req) => String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '')

// Which website, if any, this request is for. -> { via: 'path' | 'subdomain' | 'custom', slug?, host, path, query } | null
export function websiteRequest(req, env = process.env) {
  const host = hostOf(req)
  const [rawPath, rawQuery = ''] = String(req.url || '/').split('?')
  const kind = resolveSiteHost(host, {
    baseDomain: env.WEBSITE_BASE_DOMAIN || env.VITE_WEBSITE_BASE_DOMAIN || '',
    appHosts: String(env.VITE_CAREFIND_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
    customDomains: env.VITE_WEBSITE_CUSTOM_DOMAINS === 'on',
  })
  const query = rawQuery ? `?${rawQuery}` : ''
  if (kind.kind === 'subdomain') return { via: 'subdomain', slug: kind.slug, host, path: rawPath || '/', query }
  if (kind.kind === 'custom') return { via: 'custom', host, path: rawPath || '/', query }
  const m = /^\/site\/([^/]+)(\/.*)?$/.exec(rawPath)
  if (!m) return null
  const slug = decodeURIComponent(m[1]).toLowerCase()
  return SLUG.test(slug) ? { via: 'path', slug, host, path: m[2] || '/', query } : null
}

// The data a page needs. Injected so the tests run without a database.
export const defaultLoader = {
  resolveHost: (host) => rpc('website_resolve_host', { p_host: host }),
  site: (slug) => rpc('website_public_site', { p_slug: slug }),
  catalogue: (slug) => rpc('website_public_catalogue', { p_slug: slug, p_search: null, p_category: null, p_limit: MAX_PRODUCTS, p_offset: 0 }),
  product: (slug, id) => rpc('website_public_product', { p_slug: slug, p_listing_id: id }),
  sitemap: () => rpc('website_public_sitemap', {}),
}

async function siteFor(target, load) {
  const slug = target.slug || (await load.resolveHost(target.host))
  if (!slug || !SLUG.test(String(slug))) return null
  const site = await load.site(slug)
  return site && site.slug ? site : null
}

// The origin this request came in on, in the same form as the canonical origin.
function requestOrigin(target, site, carefindUrl) {
  return target.via === 'path' ? `${carefindUrl}/site/${site.slug}` : `https://${target.host}`
}

const naira = (kobo) => (Number.isFinite(kobo) ? `₦${(kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}` : '')
const https = (u) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : null)
const AVAILABILITY = { in_stock: 'https://schema.org/InStock', low_stock: 'https://schema.org/LimitedAvailability', out_of_stock: 'https://schema.org/OutOfStock' }
const AVAILABILITY_TEXT = { in_stock: 'In stock', low_stock: 'Only a few left', out_of_stock: 'Out of stock' }

// The words on a page section, in the order the site shows them.
function sectionBlocks(section, content) {
  const p = section?.props || {}
  const out = { heading: p.heading || '', paragraphs: [], items: [] }
  for (const k of ['text', 'intro', 'body', 'note']) if (p[k]) out.paragraphs.push(...String(p[k]).split(/\n{2,}/).map((s) => s.trim()).filter(Boolean))
  for (const it of p.items || []) {
    if (it.question) out.items.push(`${it.question} — ${it.answer || ''}`)
    else if (it.quote) out.items.push(`“${it.quote}”${it.author ? ` — ${it.author}` : ''}`)
    else if (it.title) out.items.push(it.description ? `${it.title}: ${it.description}` : it.title)
  }
  if (section.type === 'about' || section.type === 'template_home') {
    if (content?.about?.headline) out.paragraphs.push(content.about.headline)
    if (content?.about?.description) out.paragraphs.push(content.about.description)
  }
  return out
}

function businessJsonLd(site, url) {
  const c = site.content || {}
  return {
    '@context': 'https://schema.org',
    '@type': site.business?.business_type === 'pharmacy' ? 'Pharmacy' : site.business?.business_type === 'hospital' ? 'MedicalOrganization' : 'LocalBusiness',
    name: site.business?.name,
    url,
    ...(https(c.branding?.logoUrl) ? { logo: c.branding.logoUrl, image: c.branding.logoUrl } : {}),
    ...(c.contact?.phone ? { telephone: c.contact.phone } : {}),
    ...(c.about?.description ? { description: c.about.description.slice(0, 500) } : {}),
    address: { '@type': 'PostalAddress', addressLocality: site.business?.city || undefined, addressRegion: site.business?.state || undefined, addressCountry: 'NG' },
  }
}

// A page model: { status, robots, title, description, canonical, image, ogType, jsonLd, h1, blocks, products, links }
// or { redirect } (absolute URL).
export async function buildWebsitePage(target, { load = defaultLoader, env = process.env } = {}) {
  const carefindUrl = serverSiteUrl(env)
  const site = await siteFor(target, load)
  if (!site) return { status: 404, robots: 'noindex, follow', title: 'Website not found', description: 'This website is not available.', h1: 'Website not found', blocks: [], products: [], links: [] }

  const canonicalOrigin = websiteCanonicalOrigin(site, carefindUrl)
  if (requestOrigin(target, site, carefindUrl) !== canonicalOrigin) {
    return { redirect: websiteCanonicalUrl(site, target.path, carefindUrl) + target.query }
  }
  const url = (path) => websiteCanonicalUrl(site, path, carefindUrl)
  const content = site.content || {}
  const name = site.business?.name || 'Business website'
  const siteDescription = content.seo?.description || content.about?.tagline || content.about?.description?.slice(0, 160) || ''
  const links = [...navigationLinks(content, 'header'), ...navigationLinks(content, 'footer')]
    .filter((l, i, all) => all.findIndex((x) => x.href === l.href) === i)
    .map((l) => ({ text: l.label, href: url(l.href) }))
  const base = { status: 200, robots: 'index, follow', image: https(content.seo?.image) || https(content.branding?.logoUrl), ogType: 'website', siteName: name, links, products: [], blocks: [] }
  const titled = (t) => (t && t !== name ? `${t} | ${name}` : name)
  const notFound = { ...base, status: 404, robots: 'noindex, follow', title: titled('Page not found'), description: siteDescription, h1: 'Page not found' }

  const route = resolveSitePath(content, target.path)
  if (route.kind === 'redirect') return { redirect: url(route.to) + target.query }
  if (['cart', 'checkout', 'order'].includes(route.kind)) return { ...base, robots: 'noindex, nofollow', title: titled(route.kind === 'cart' ? 'Cart' : route.kind === 'checkout' ? 'Checkout' : 'Your order'), description: siteDescription, h1: name }
  if (route.kind === 'notfound') return notFound

  const productLine = (it) => ({ text: it.name, href: url(`/products/${productPathSegment(it)}`), meta: [naira(it.price_kobo), AVAILABILITY_TEXT[it.availability]].filter(Boolean).join(' · ') })

  if (route.kind === 'page') {
    const page = route.page
    const blocks = (page.sections || []).map((s) => sectionBlocks(s, content)).filter((b) => b.heading || b.paragraphs.length || b.items.length)
    const wantsProducts = (page.sections || []).some((s) => ['product_grid', 'products', 'template_home'].includes(s.type))
    const cat = wantsProducts ? await load.catalogue(site.slug) : null
    const canonical = url(pagePath(page))
    return {
      ...base,
      title: titled(page.seo?.title || (page.isHome ? '' : page.title)),
      description: page.seo?.description || siteDescription,
      canonical,
      h1: page.isHome ? (content.about?.headline || name) : page.title,
      blocks,
      products: (cat?.items || []).slice(0, 24).map(productLine),
      jsonLd: page.isHome ? [businessJsonLd(site, canonical)] : [],
    }
  }

  if (route.kind === 'shop' || route.kind === 'category') {
    const cat = await load.catalogue(site.slug)
    const items = cat?.items || []
    let category = ''
    if (route.kind === 'category') {
      category = (cat?.categories || []).find((c) => categorySlug(c) === route.slug) || ''
      if (!category) return notFound
    }
    const shown = category ? items.filter((it) => it.category === category) : items
    return {
      ...base,
      title: titled(category || 'Shop'),
      description: category ? `${category} from ${name}.` : (siteDescription || `Shop online from ${name}.`),
      canonical: url(route.kind === 'category' ? `/categories/${route.slug}` : '/shop'),
      h1: category || 'Shop',
      products: shown.map(productLine),
      blocks: route.kind === 'shop' && (cat?.categories || []).length
        ? [{ heading: 'Categories', paragraphs: [], items: [], links: cat.categories.map((c) => ({ text: c, href: url(`/categories/${categorySlug(c)}`) })) }]
        : [],
    }
  }

  // product
  const item = route.listingId ? await load.product(site.slug, route.listingId) : null
  if (!item || !item.listing_id) return notFound
  const canonicalPath = `/products/${productPathSegment(item)}`
  if (target.path.split('?')[0].replace(/\/+$/, '') !== canonicalPath) return { redirect: url(canonicalPath) + target.query }
  const canonical = url(canonicalPath)
  const images = (item.images || []).map(https).filter(Boolean)
  return {
    ...base,
    ogType: 'product',
    title: titled(item.name),
    description: String(item.description || `${item.name}${item.generic_name ? ` (${item.generic_name})` : ''} from ${name}.`).slice(0, 300),
    canonical,
    image: images[0] || base.image,
    h1: item.name,
    price: Number.isFinite(item.price_kobo) ? item.price_kobo : null,
    availability: item.availability,
    blocks: [{ heading: '', paragraphs: [item.generic_name, naira(item.price_kobo), AVAILABILITY_TEXT[item.availability], item.description, item.category && `Category: ${item.category}`].filter(Boolean), items: [] }],
    jsonLd: [{
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: item.name,
      ...(item.description ? { description: String(item.description).slice(0, 1000) } : {}),
      ...(images.length ? { image: images } : {}),
      ...(item.category ? { category: item.category } : {}),
      ...(Number.isFinite(item.price_kobo) ? {
        offers: {
          '@type': 'Offer', url: canonical, priceCurrency: 'NGN', price: (item.price_kobo / 100).toFixed(2),
          availability: AVAILABILITY[item.availability] || AVAILABILITY.in_stock, seller: { '@type': 'Organization', name },
        },
      } : {}),
    }],
  }
}

export function renderWebsitePage(page) {
  const title = page.title || page.siteName || ''
  const head = [
    `<title>${esc(title)}</title>`,
    page.description && `<meta name="description" content="${esc(page.description)}" />`,
    `<meta name="robots" content="${esc(page.robots)}" />`,
    page.canonical && `<link rel="canonical" href="${esc(page.canonical)}" />`,
    page.siteName && `<meta property="og:site_name" content="${esc(page.siteName)}" />`,
    `<meta property="og:type" content="${esc(page.ogType || 'website')}" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    page.description && `<meta property="og:description" content="${esc(page.description)}" />`,
    page.canonical && `<meta property="og:url" content="${esc(page.canonical)}" />`,
    '<meta property="og:locale" content="en_NG" />',
    page.image && `<meta property="og:image" content="${esc(page.image)}" />`,
    page.image && `<link rel="icon" href="${esc(page.image)}" />`,
    `<meta name="twitter:card" content="${page.image ? 'summary_large_image' : 'summary'}" />`,
    page.price != null && `<meta property="product:price:amount" content="${esc((page.price / 100).toFixed(2))}" />`,
    page.price != null && '<meta property="product:price:currency" content="NGN" />',
    page.availability && `<meta property="product:availability" content="${page.availability === 'out_of_stock' ? 'out of stock' : 'in stock'}" />`,
    ...(page.jsonLd || []).map(jsonLdScript),
  ].filter(Boolean).join('\n')
  const nav = (page.links || []).length ? `<nav aria-label="Site"><ul>${page.links.map((l) => `<li><a href="${esc(l.href)}">${esc(l.text)}</a></li>`).join('')}</ul></nav>` : ''
  const blocks = (page.blocks || []).map((b) => [
    '<section>',
    b.heading ? `<h2>${esc(b.heading)}</h2>` : '',
    ...(b.paragraphs || []).map((p) => `<p>${esc(p)}</p>`),
    (b.items || []).length ? `<ul>${b.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : '',
    (b.links || []).length ? `<ul>${b.links.map((l) => `<li><a href="${esc(l.href)}">${esc(l.text)}</a></li>`).join('')}</ul>` : '',
    '</section>',
  ].join('')).join('\n')
  const products = (page.products || []).length
    ? `<section><h2>Products</h2><ul>${page.products.map((p) => `<li><a href="${esc(p.href)}">${esc(p.text)}</a>${p.meta ? ` <span>${esc(p.meta)}</span>` : ''}</li>`).join('')}</ul></section>`
    : ''
  return `<!doctype html>
<html lang="en-NG">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
${head}
</head>
<body>
<header><p>${esc(page.siteName || '')}</p>${nav}</header>
<main>
<h1>${esc(page.h1 || title)}</h1>
${blocks}
${products}
</main>
</body>
</html>
`
}

// Crawler page handler.
export async function websitePageHandler(req, res, target, opts = {}) {
  let page
  try {
    page = await buildWebsitePage(target, opts)
  } catch (err) {
    console.error('[website-seo] page failed', { path: req.url, error: err?.message })
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Robots-Tag', 'noindex')
    return res.status(503).send('Temporarily unavailable')
  }
  res.setHeader('Vary', 'User-Agent')
  if (page.redirect) {
    res.setHeader('Location', page.redirect)
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400')
    return res.status(301).send('')
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('X-Robots-Tag', page.robots)
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=600, stale-while-revalidate=3600')
  return res.status(page.status || 200).send(req.method === 'HEAD' ? '' : renderWebsitePage(page))
}

// The URLs of one website, at its canonical address.
export async function websiteUrls(site, { load = defaultLoader, env = process.env } = {}) {
  const carefindUrl = serverSiteUrl(env)
  const url = (path) => websiteCanonicalUrl(site, path, carefindUrl)
  const content = site.content || {}
  const out = livePages(sitePages(content)).map((p) => ({ path: url(pagePath(p)), lastmod: site.published_at, changefreq: 'weekly', priority: p.isHome ? 1.0 : 0.6 }))
  const cat = site.commerce_enabled === false ? null : await load.catalogue(site.slug)
  if (cat && (cat.items || []).length) {
    out.push({ path: url('/shop'), lastmod: site.published_at, changefreq: 'daily', priority: 0.8 })
    for (const c of cat.categories || []) out.push({ path: url(`/categories/${categorySlug(c)}`), changefreq: 'weekly', priority: 0.5 })
    for (const it of cat.items) out.push({ path: url(`/products/${productPathSegment(it)}`), lastmod: it.published_at, changefreq: 'weekly', priority: 0.7, images: it.images })
  }
  return out
}

// robots.txt and sitemap.xml on a website's own host (a subdomain or a verified custom domain).
export async function websiteHostFile(req, res, target, { load = defaultLoader, env = process.env } = {}) {
  const file = target.path.replace(/\/+$/, '')
  const site = await siteFor(target, load).catch(() => null)
  const carefindUrl = serverSiteUrl(env)
  const canonicalHere = site && websiteCanonicalOrigin(site, carefindUrl) === `https://${target.host}`
  if (file === '/robots.txt') {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600')
    return res.status(200).send(websiteRobotsTxt({ sitemapUrl: canonicalHere ? `https://${target.host}/sitemap.xml` : null }))
  }
  // sitemap.xml: only on the canonical host; anywhere else the site's pages are listed at their canonical address
  // (CareFind's sitemap for a site without a custom domain).
  res.setHeader('Content-Type', 'application/xml; charset=utf-8')
  if (!canonicalHere) {
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600')
    return res.status(404).send('<?xml version="1.0" encoding="UTF-8"?><error>No sitemap on this address</error>')
  }
  try {
    const urls = await websiteUrls(site, { load, env })
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400')
    return res.status(200).send(urlsetXml(`https://${target.host}`, urls))
  } catch (err) {
    console.error('[website-seo] sitemap failed', { host: target.host, error: err?.message })
    res.setHeader('Cache-Control', 'no-store')
    return res.status(503).send('<?xml version="1.0" encoding="UTF-8"?><error>Sitemap temporarily unavailable</error>')
  }
}

// CareFind's /sitemaps/websites.xml: every published website WITHOUT a verified custom domain, at /site/<slug>. A site
// with a verified domain is listed in that domain's own sitemap instead, so no page is listed twice.
export async function carefindWebsiteUrls({ load = defaultLoader, env = process.env, maxSites = 500 } = {}) {
  const rows = (await load.sitemap()) || []
  const out = []
  for (const row of rows.filter((r) => !r.custom_domain).slice(0, maxSites)) {
    const site = await load.site(row.slug)
    if (site?.slug && !site.custom_domain) out.push(...(await websiteUrls(site, { load, env })))
  }
  return out
}
