// One availability rule for every place CareFind shows stock: product cards, the shop item page and a medicine's
// "where to buy" list (CODE_AUDIT A147, programme doc §14.2).
//
// A stock figure is only as good as its date. `stock_checked_at` (carefind_products, carefind_20270319) is when a
// CareHub stock process last touched the product: a sale, a purchase receipt, a stock count or a stock check that
// changed nothing. "In stock" and "Low stock" are said only when that is recent; an older figure is shown as what it
// is, with its age and a prompt to confirm with the seller; a product with no stock history says so. Nothing here guesses.

export const STOCK_FRESH_DAYS = 7
const DAY_MS = 86_400_000

const isMissing = (v) => v === null || v === undefined

function checkedDate(product) {
  const raw = product?.stock_checked_at
  if (!raw) return null
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

// "today", "yesterday", "3 days ago", "2 weeks ago", or "on 12 Oct 2026" past eight weeks.
export function stockAgeLabel(date, now = new Date()) {
  if (!date) return null
  const days = Math.floor((startOfDay(now) - startOfDay(date)) / DAY_MS)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 14) return `${days} days ago`
  if (days < 56) return `${Math.floor(days / 7)} weeks ago`
  return `on ${date.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' })}`
}

function startOfDay(d) {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x.getTime()
}

// { key, label, detail, tone } or null when the stock figure itself is unknown.
//   key:  'in' | 'low' | 'out' | 'stale' | 'unconfirmed'
//   tone: 'success' | 'warning' | 'neutral' (colour carries state only, and is always paired with the label)
export function stockAvailability(product, now = new Date()) {
  const stock = product?.stock
  if (isMissing(stock)) return null
  const checked = checkedDate(product)
  const age = stockAgeLabel(checked, now)
  const updated = age ? `Updated ${age}` : null

  if (Number(stock) <= 0) return { key: 'out', label: 'Out of stock', detail: updated, tone: 'neutral' }

  if (!checked) return { key: 'unconfirmed', label: 'Stock not confirmed', detail: 'Confirm with the seller', tone: 'neutral' }

  const fresh = now.getTime() - checked.getTime() <= STOCK_FRESH_DAYS * DAY_MS
  if (!fresh) return { key: 'stale', label: 'Last recorded in stock', detail: `${updated} · confirm with the seller`, tone: 'warning' }

  const reorder = product.reorder_level
  if (!isMissing(reorder) && Number(stock) <= Number(reorder)) return { key: 'low', label: 'Low stock', detail: updated, tone: 'warning' }
  return { key: 'in', label: 'In stock', detail: updated, tone: 'success' }
}

// Can this listing be bought or reserved as available right now? Only a recent, positive figure.
export const isConfirmedAvailable = (product, now) => ['in', 'low'].includes(stockAvailability(product, now)?.key)
