// The head of a business website page: title, description, robots, canonical URL, Open Graph and product tags. Runs
// after SiteShell's own (layout) title, so the page's values win while the page is open, and on leaving the page
// everything it changed is put back. Crawlers that do not run JavaScript get the same tags from the server
// (api/_handlers/website-seo.js), built with the same canonical rule (siteCanonical.js).
//
// noindex marks addresses search engines must not keep (an unknown page or product, an order page): they get no
// canonical. A verified custom domain is the canonical address; otherwise CareFind's /site/<slug> address is.
import { useEffect } from 'react'
import { normaliseSiteUrl } from '../../lib/seo/site.js'
import { websiteCanonicalUrl } from './siteCanonical.js'

const carefindUrl = () => normaliseSiteUrl(import.meta.env?.VITE_SITE_URL)

// Sets one head element's attribute; returns how to put it back as it was.
function setHead(selector, create, attr, value) {
  let el = document.head.querySelector(selector)
  const before = el ? el.getAttribute(attr) : null
  const created = !el
  if (value == null || value === '') {
    if (!el) return () => {}
    el.remove()
    return () => { document.head.appendChild(el) }
  }
  if (!el) { el = create(); document.head.appendChild(el) }
  el.setAttribute(attr, value)
  return () => { if (created) el.remove(); else el.setAttribute(attr, before) }
}
const metaName = (name) => () => { const m = document.createElement('meta'); m.setAttribute('name', name); return m }
const metaProp = (prop) => () => { const m = document.createElement('meta'); m.setAttribute('property', prop); return m }
const linkRel = (rel) => () => { const l = document.createElement('link'); l.setAttribute('rel', rel); return l }

export function pageTitle(title, businessName) {
  const t = String(title || '').trim()
  return t && t !== businessName ? `${t} | ${businessName}` : businessName
}

const httpsOnly = (u) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : null)

// `path`: the site-relative path of this page (no query), for the canonical URL. `image`: an https image for previews.
// `product`: { price_kobo, availability } for a product page (price only when the business shows prices).
export function useSiteMeta({ site, content, title, description, noindex = false, path = null, image = null, product = null }) {
  const name = site?.business?.name || ''
  const full = pageTitle(title, name)
  const desc = String(description || '').trim() || content?.seo?.description || content?.about?.tagline || ''
  const canonical = !noindex && path != null && site?.slug ? websiteCanonicalUrl(site, path, carefindUrl()) : null
  const img = httpsOnly(image) || httpsOnly(content?.seo?.image) || httpsOnly(content?.branding?.logoUrl)
  const favicon = httpsOnly(content?.branding?.logoUrl)
  const price = product && Number.isFinite(product.price_kobo) ? (product.price_kobo / 100).toFixed(2) : null
  const isProduct = !!product
  const availability = product?.availability ? (product.availability === 'out_of_stock' ? 'out of stock' : 'in stock') : null
  useEffect(() => {
    if (!name) return undefined
    const previous = document.title
    document.title = full
    const undo = [
      setHead('meta[name="description"]', metaName('description'), 'content', desc || null),
      setHead('meta[name="robots"]', metaName('robots'), 'content', noindex ? 'noindex' : null),
      setHead('link[rel="canonical"]', linkRel('canonical'), 'href', canonical),
      setHead('meta[property="og:title"]', metaProp('og:title'), 'content', full),
      setHead('meta[property="og:description"]', metaProp('og:description'), 'content', desc || null),
      setHead('meta[property="og:url"]', metaProp('og:url'), 'content', canonical),
      setHead('meta[property="og:site_name"]', metaProp('og:site_name'), 'content', name),
      setHead('meta[property="og:type"]', metaProp('og:type'), 'content', isProduct ? 'product' : 'website'),
      setHead('meta[property="og:image"]', metaProp('og:image'), 'content', img),
      setHead('meta[name="twitter:card"]', metaName('twitter:card'), 'content', img ? 'summary_large_image' : 'summary'),
      setHead('meta[property="product:price:amount"]', metaProp('product:price:amount'), 'content', price),
      setHead('meta[property="product:price:currency"]', metaProp('product:price:currency'), 'content', price ? 'NGN' : null),
      setHead('meta[property="product:availability"]', metaProp('product:availability'), 'content', availability),
      setHead('link[rel="icon"]', linkRel('icon'), 'href', favicon),
    ]
    return () => { document.title = previous; for (const u of undo.reverse()) u() }
  }, [name, full, desc, noindex, canonical, img, favicon, price, availability, isProduct])
}
