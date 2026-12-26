// The one address search engines are told to use for a business website page. Shared by the site in the browser
// (siteMeta.js) and the crawler pages and sitemaps on the server (api/_handlers/website-seo.js), so both always agree.
// Pure: no Vite-only code.
//
//   a verified custom domain (website_public_site returns custom_domain only once verified)  https://<domain><path>
//   otherwise                                                                                <CareFind>/site/<slug><path>
//
// The <slug>.<base domain> address is never canonical: it is a convenience alias, and pointing it at the /site address
// (or the custom domain) keeps one copy of each page in search results.

const DOMAIN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

export function websiteCanonicalOrigin(site, carefindUrl) {
  const domain = String(site?.custom_domain || '').toLowerCase()
  if (domain && DOMAIN.test(domain)) return `https://${domain}`
  return `${String(carefindUrl || '').replace(/\/+$/, '')}/site/${encodeURIComponent(site?.slug || '')}`
}

// `path` is site-relative ("/", "/shop", "/products/<segment>"); a query string or fragment is dropped.
export function websiteCanonicalUrl(site, path, carefindUrl) {
  const clean = String(path || '/').split(/[?#]/)[0]
  const p = clean === '/' || clean === '' ? '' : `/${clean.replace(/^\/+/, '').replace(/\/+$/, '')}`
  const origin = websiteCanonicalOrigin(site, carefindUrl)
  return p ? `${origin}${p}` : (site?.custom_domain ? `${origin}/` : origin)
}

// Is this request on another address than the canonical one (so a crawler should be sent there)?
export function isCanonicalHost(site, host, carefindUrl) {
  const want = new URL(websiteCanonicalOrigin(site, carefindUrl)).host
  return String(host || '').toLowerCase().replace(/:\d+$/, '') === want.replace(/:\d+$/, '')
}
