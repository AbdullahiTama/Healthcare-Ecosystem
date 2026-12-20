// Which of a business's CareFind listings need a stock check (CODE_AUDIT A147 follow-up, programme doc §10.7).
//
// CareFind dates every stock figure with `stock_checked_at` (carefind_products, carefind_20270319): the last time a
// CareHub stock process touched the product (a sale, a purchase receipt, a stock count). A listing with stock whose
// figure is older than a week, or was never confirmed, shows on CareFind as "Last recorded in stock" or "Stock not
// confirmed" and ranks below confirmed listings in medicine search (carefind_20270325). Counting it in Stock
// Validation and saving confirms it, even when the count finds the stock was right.
//
// The rule must match CareFind's (apps/carefind/src/lib/stockAvailability.js STOCK_FRESH_DAYS, and the tier in
// search_carefind_products): a figure checked within the last 7 days is confirmed. carefindStockCheck.test.js reads
// the CareFind file to keep the two in step.
//
// Reads only the public view CareFind itself reads (carefind_products), filtered to this business: no new access.
import { sbFetch } from '../../services/supabase'
import { pagedQuery } from '../../lib/pagedQuery.js'

export const STOCK_FRESH_DAYS = 7
const DAY_MS = 86_400_000

export function freshSince(now = new Date()) {
  return new Date(now.getTime() - STOCK_FRESH_DAYS * DAY_MS)
}

// A listing needs a check when it is not out of stock and its figure is unconfirmed or more than 7 days old.
export function needsStockCheck(listing, now = new Date()) {
  if (!listing) return false
  if (listing.stock != null && Number(listing.stock) <= 0) return false
  if (!listing.stock_checked_at) return true
  const checked = new Date(listing.stock_checked_at)
  if (Number.isNaN(checked.getTime())) return true
  return checked < freshSince(now)
}

// The same rule as a PostgREST filter, so only the listings to check come back. The date is quoted: it holds ':' and
// '.', which PostgREST reads as syntax inside a logic tree.
export function listingsToCheckPath(businessId, now = new Date()) {
  const since = freshSince(now).toISOString()
  const rule = `(or(stock.is.null,stock.gt.0),or(stock_checked_at.is.null,stock_checked_at.lt."${since}"))`
  return `carefind_products?select=id,stock,stock_checked_at&business_id=eq.${encodeURIComponent(businessId)}`
    + `&and=${encodeURIComponent(rule)}&order=id.asc`
}

export function createCarefindStockCheckRepository(request = sbFetch) {
  return {
    async getListingsToCheck(businessId, now = new Date()) {
      if (!businessId) return []
      const rows = await pagedQuery(request, listingsToCheckPath(businessId, now))
      // The server filtered already; the same rule again keeps a clock difference from listing a fresh product.
      return (rows || []).filter((r) => needsStockCheck(r, now))
    },
  }
}

export const carefindStockCheckRepository = createCarefindStockCheckRepository()
