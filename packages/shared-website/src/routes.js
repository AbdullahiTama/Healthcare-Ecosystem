// What a path on a business website shows. One resolver for CareFind's public site and CareHub's preview, so a link
// behaves the same in both. Paths are relative to the site root ("/", "/about", "/shop", "/products/<name>--<id>").
import { resolvePage } from './pages.js'
import { listingIdFromSegment } from './catalogueQuery.js'

const decode = (s) => { try { return decodeURIComponent(s) } catch { return '' } }

// Returns one of:
//   { kind: 'page', page }               a page (the home page for "/")
//   { kind: 'redirect', to }             a renamed page's old address → its new path
//   { kind: 'shop' }                     the product listing
//   { kind: 'category', slug }           the listing filtered to a category (matched against live categories later)
//   { kind: 'product', listingId }       a product's details (listingId '' when the address has no valid id)
//   { kind: 'cart' } | { kind: 'checkout' } | { kind: 'order', reference }
//   { kind: 'notfound' }
// includeDrafts: the CareHub preview also opens draft pages; the public site never does.
export function resolveSitePath(content, path, { includeDrafts = false } = {}) {
  const segs = String(path || '/').split(/[?#]/)[0].split('/').filter(Boolean).map(decode)
  if (segs.some((s) => !s)) return { kind: 'notfound' }
  const [first = '', second] = segs
  if (segs.length > 2) return { kind: 'notfound' }
  if (segs.length === 2) {
    if (first === 'categories') return { kind: 'category', slug: second.toLowerCase() }
    if (first === 'products') return { kind: 'product', listingId: listingIdFromSegment(second) }
    if (first === 'order-success') return /^[A-Za-z0-9_-]{6,80}$/.test(second) ? { kind: 'order', reference: second } : { kind: 'notfound' }
    return { kind: 'notfound' }
  }
  if (first === 'shop') return { kind: 'shop' }
  if (first === 'cart') return { kind: 'cart' }
  if (first === 'checkout') return { kind: 'checkout' }
  const found = resolvePage(content, first, { includeDrafts })
  if (found.redirect !== undefined) return { kind: 'redirect', to: found.redirect ? `/${found.redirect}` : '/' }
  return found.page ? { kind: 'page', page: found.page } : { kind: 'notfound' }
}
