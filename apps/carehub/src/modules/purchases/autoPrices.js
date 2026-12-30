import { autoSellingPrice } from '../../lib/pricingMath'
import { isAmountOnly } from './purchaseInvoice'

// Selling prices worked out from the cost typed on a purchase line (docs/architecture/Automatic-Prices-and-Bulk-Update.md).
// Pure, so the rules are tested without the form.
//
// Each tier stands alone. `sellAuto` / `wholesaleAuto` on the line: true = filled in here, false = typed by the person
// (never touched again), undefined = as it came. The save sends the true ones so the database can record how the price
// was set.
//   New product        retail from the default markup (50% when none is set), wholesale only with a default.
//   Existing product   only when its cost changed, its tier has a default, and its price was not set by hand.
export const FALLBACK_RETAIL_PCT = 50

export const TIERS = [
  { tier: 'retail', field: 'sell', flag: 'sellAuto', column: 'price' },
  { tier: 'wholesale', field: 'wholesale', flag: 'wholesaleAuto', column: 'wholesale_price' },
]

const shown = (v) => (Number(v) > 0 ? String(v) : '')
export const baseCost = (item) => (Number(item?.cost) || 0) / (item?.unit?.factor || 1)
export const markupFor = (tier, defaults, product) => defaults?.[tier] ?? (tier === 'retail' && !product ? FALLBACK_RETAIL_PCT : null)

/** `origins`: { [productId]: { retail, wholesale } }; a product missing from it has not been read yet and is left alone. */
export function withAutoPrices(item, product, { defaults, origins = {}, canReprice = false } = {}) {
  if (!item || isAmountOnly(item) || product?.category === 'Services') return item
  if (product && !canReprice) return item
  const cost = baseCost(item)
  const sameCost = !!product && Number(product.cost_price) > 0 && Math.abs(cost - Number(product.cost_price)) < 0.005
  const next = { ...item }
  for (const { tier, field, flag, column } of TIERS) {
    if (item[flag] === false) continue
    const auto = autoSellingPrice(cost, markupFor(tier, defaults, product))
    if (!product) {
      if (item[flag] === undefined && String(item[field] || '').trim()) continue
      next[field] = auto == null ? '' : String(auto)
      next[flag] = auto == null ? undefined : true
      continue
    }
    const origin = origins[product.id]
    const fill = auto != null && !sameCost && origin && !(origin[tier] === 'manual' && Number(product[column]) > 0)
    if (fill) { next[field] = String(auto); next[flag] = true }
    else if (item[flag] === true) { next[field] = shown(product[column]); next[flag] = undefined }
  }
  return TIERS.some(({ field, flag }) => next[field] !== item[field] || next[flag] !== item[flag]) ? next : item
}

/** The automatic price of a hand-set tier when the cost moved, so the person can choose it; null otherwise. */
export function suggestedPrice(item, product, tier, { defaults, origins = {}, canReprice = false } = {}) {
  const t = TIERS.find((x) => x.tier === tier)
  if (!product || !canReprice || item[t.flag] === true || isAmountOnly(item)) return null
  if (origins[product.id]?.[tier] !== 'manual' || Math.abs(baseCost(item) - (Number(product.cost_price) || 0)) < 0.005) return null
  const auto = autoSellingPrice(baseCost(item), markupFor(tier, defaults, product))
  return auto != null && auto !== Number(item[t.field]) ? auto : null
}
