// Business website rules for the CareHub editor. Pure functions: the repository does the I/O, the page renders.
// The database enforces every rule here again (slug format and reservation, revision, publish requirements); these
// exist so the owner sees the problem before pressing a button.

import { channelsOf } from '../../ecommerce/services/publication'

const CAREFIND_ORIGIN = (import.meta.env.VITE_CAREFIND_URL || 'https://carefind.app').replace(/\/+$/, '')
// Optional: the wildcard domain CareFind serves business subdomains on (e.g. sites.carefind.app). Unset → path URLs only.
const BASE_DOMAIN = String(import.meta.env.VITE_WEBSITE_BASE_DOMAIN || '').trim().toLowerCase().replace(/^\.+|\.+$/g, '')

export const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{1,46}[a-z0-9])$/
export const RESERVED_SLUGS = new Set(['admin', 'api', 'app', 'www', 'mail', 'carefind', 'carehub', 'shop', 'store', 'orders',
  'order', 'site', 'sites', 'login', 'signin', 'signup', 'register', 'dashboard', 'support', 'help', 'static', 'assets',
  'cdn', 'media', 'auth', 'account', 'wallet', 'pay', 'payments', 'checkout', 'cart', 'news', 'live', 'admin-panel'])

export function slugFromName(name) {
  const s = String(name || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/g, '')
  return s.length >= 3 ? s : s ? `${s}-site` : ''
}

export function slugProblem(slug) {
  const s = String(slug || '').trim().toLowerCase()
  if (!s) return 'Choose a web address.'
  if (!SLUG_PATTERN.test(s)) return 'Use 3 to 48 lowercase letters, numbers or hyphens, starting and ending with a letter or number.'
  if (RESERVED_SLUGS.has(s)) return 'That address is reserved. Choose another.'
  return null
}

export function publicSiteUrl(slug) {
  return slug ? `${CAREFIND_ORIGIN}/site/${encodeURIComponent(slug)}` : ''
}
export function subdomainUrl(slug, baseDomain = BASE_DOMAIN) {
  return slug && baseDomain ? `https://${slug}.${baseDomain}` : ''
}

export const DOMAIN_PATTERN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
export function domainProblem(domain) {
  const d = String(domain || '').trim().toLowerCase()
  if (!d) return null
  if (!DOMAIN_PATTERN.test(d)) return 'Enter a domain like www.yourpharmacy.ng (no https:// or slashes).'
  if (/(^|\.)(carefind|carehub)\.|vercel\.app$/.test(d)) return 'Use a domain you own.'
  return null
}

// Where the website stands, for the status pill and the publish button.
export function websiteStatus(website) {
  if (!website || website.unavailable) return { key: 'none', label: 'Not created', tone: 'gray', changes: false }
  const changes = website.published_revision == null || website.draft_revision > website.published_revision
  if (website.status === 'published') {
    return changes
      ? { key: 'published', label: 'Published · unpublished changes', tone: 'amber', changes: true }
      : { key: 'published', label: 'Published', tone: 'green', changes: false }
  }
  if (website.status === 'unpublished') return { key: 'unpublished', label: 'Unpublished', tone: 'gray', changes }
  return { key: 'draft', label: 'Draft', tone: 'gray', changes: true }
}

export const DOMAIN_STATUS_LABELS = {
  none: 'No custom domain', pending: 'Waiting for verification', verified: 'Verified and live', failed: 'Verification failed',
}

export const ENQUIRY_STATUSES = [
  { value: 'new', label: 'New' }, { value: 'in_progress', label: 'In progress' }, { value: 'responded', label: 'Responded' },
  { value: 'closed', label: 'Closed' }, { value: 'spam', label: 'Spam' },
]
export const ENQUIRY_KIND_LABELS = { enquiry: 'Enquiry', appointment: 'Appointment request', quote: 'Quote request', distributor: 'Distributor enquiry' }

export const HISTORY_LABELS = {
  created: 'Website created', published: 'Published', unpublished: 'Unpublished', template_changed: 'Template changed',
  address_changed: 'Web address changed', domain_requested: 'Custom domain requested', domain_status_changed: 'Domain status changed',
  domain_removed: 'Custom domain removed',
}

export function historyDetail(event) {
  const d = event?.detail || {}
  switch (event?.action) {
    case 'template_changed': return `${d.from || '—'} → ${d.to || '—'}`
    case 'address_changed': return `${d.from || '—'} → ${d.to || '—'}`
    case 'published': return event.revision ? `Revision ${event.revision}` : ''
    case 'unpublished': return d.reason || ''
    case 'domain_requested': case 'domain_removed': return d.domain || ''
    case 'domain_status_changed': return `${d.domain || ''}: ${d.from || ''} → ${d.to || ''}`
    default: return ''
  }
}

// The editor's preview catalogue: the same rows website_public_catalogue serves (website_catalogue_rows), built from
// the listings the business can already read and the catalogue the dashboard has loaded. Prescription and restricted
// listings are left out exactly as the public site leaves them out, and so is a listing that is not Active or not
// published on the website channel (product_publications), whatever else it is published on.
export function previewCatalogue({ listings = [], images = [], products = [], search = '', category = '', vendorApproved = true }) {
  if (!vendorApproved) return { items: [], categories: [], total: 0 }
  const byProduct = new Map(products.map((p) => [p.id, p]))
  const imagesBy = new Map()
  for (const img of [...images].sort((a, b) => a.position - b.position)) {
    if (!imagesBy.has(img.ecommerce_product_id)) imagesBy.set(img.ecommerce_product_id, [])
    imagesBy.get(img.ecommerce_product_id).push(img.url)
  }
  const rows = listings
    .filter((l) => l.status === 'Active' && channelsOf(l).website && !l.is_restricted && !l.prescription_required)
    .map((l) => {
      const p = byProduct.get(l.product_id)
      if (!p || isRx(p)) return null
      const stock = Number(p.stock || 0)
      return {
        listing_id: l.id, product_id: p.id, name: p.name, generic_name: p.generic_name || null, description: l.description || null,
        category: l.category || null, subcategory: p.category || null, sale_type: p.sale_type || null,
        published_at: l.product_publications?.[0]?.published_at || l.active_at || l.created_at || null,
        price_kobo: l.ecommerce_price_kobo ?? Math.round(Number(p.price || 0) * 100),
        availability: stock <= 0 ? 'out_of_stock' : p.reorder_level != null && stock <= p.reorder_level ? 'low_stock' : 'in_stock',
        max_order_qty: Math.max(Math.min(stock, 50), 0), images: imagesBy.get(l.id) || [], warnings: l.warnings || null,
      }
    })
    .filter(Boolean)
  const categories = [...new Set(rows.map((r) => r.category).filter(Boolean))].sort()
  const q = search.trim().toLowerCase()
  const items = rows
    .filter((r) => !q || [r.name, r.generic_name, r.category].some((v) => String(v || '').toLowerCase().includes(q)))
    .filter((r) => !category || r.category === category)
    .sort((a, b) => (a.availability === 'out_of_stock') - (b.availability === 'out_of_stock') || a.name.localeCompare(b.name))
  return { items, categories, total: items.length, search, category }
}

// Mirrors is_rx_restricted (carehub_20261221): prescription-only and controlled medicines never appear online.
const isRx = (product) => ['prescription_only', 'controlled'].includes(product.rx_status || '')

// Friendly messages for the errors the website RPCs raise.
export function websiteErrorMessage(e) {
  const msg = String(e?.message || e || '')
  const m = msg.match(/Supabase error \(\d+\): (.*)$/s)
  const detail = (m ? m[1] : msg).trim()
  if (/not allowed to manage/i.test(detail)) return 'You do not have permission to manage this website.'
  if (/permission denied/i.test(detail)) return 'You do not have permission to do that.'
  return detail || 'Something went wrong. Please try again.'
}

// ── Restoring the design from before a template was applied ──────────────────────────────────────────────────────
// Applying a template saves the draft; the draft as it was just before is kept on this device so the owner can restore
// it (the published site is untouched either way until they publish). Kept per business, one snapshot (the latest
// apply). It holds the website's own draft content, which is public-facing text, nothing secret. Storage can be full
// or switched off (private browsing): then there is simply nothing to restore, and the apply itself still works.
const SNAPSHOT_KEY = (businessId) => `carehub.website.beforeTemplate.${businessId}`

export function rememberPreviousDesign(businessId, snapshot, storage = globalThis.localStorage) {
  if (!businessId || !storage) return false
  try {
    storage.setItem(SNAPSHOT_KEY(businessId), JSON.stringify({ ...snapshot, savedAt: new Date().toISOString() }))
    return true
  } catch (e) {
    console.warn('[website] could not keep the previous design on this device', e?.message)
    return false
  }
}

export function previousDesign(businessId, storage = globalThis.localStorage) {
  if (!businessId || !storage) return null
  try {
    const raw = JSON.parse(storage.getItem(SNAPSHOT_KEY(businessId)) || 'null')
    return raw && typeof raw.template === 'string' && raw.content && typeof raw.content === 'object' ? raw : null
  } catch {
    return null
  }
}

export function forgetPreviousDesign(businessId, storage = globalThis.localStorage) {
  try { storage?.removeItem(SNAPSHOT_KEY(businessId)) } catch { /* nothing to forget */ }
}
