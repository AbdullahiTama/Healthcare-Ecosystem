// Inventory stock position: the single definition of the quantity and money figures Inventory shows
// (docs/architecture/Inventory-Stock-Position.md). Pure: no I/O, no React. The six indicators are
//
//   Total Products           every product in the list given (services and out-of-stock included)
//   Total Stock Quantity     available units
//   Total Stock Value        available units × cost price
//   Potential Sales Value    available units × current selling price (retail, or wholesale when it is the only price)
//   Expected Gross Profit    Potential Sales Value − Total Stock Value
//   Expected Profit Margin   Expected Gross Profit ÷ Potential Sales Value × 100 (margin on the selling value, 2 dp)
//
// Available stock is what could be sold today. Not available, and so not counted in any of the money figures:
//   * services (a sentinel stock of 999 and no cost: counting them would make stock value meaningless);
//   * stock at or below zero (a negative figure is a counting gap, not stock: 413 live products on 2026-12-06. It used
//     to be multiplied in and REDUCED the value);
//   * expired products (lib/expiry.js, the rule the expiry notifications and the Expiry breakdown use);
//   * products on a moderation hold (`is_quarantined`, platform admins).
// What was left out is reported (`unavailable`), so the figures can be explained next to each other.
//
// Every figure follows the stock ledger through the product rows: purchases, sales, sale edits and deletions, stock
// counts, transfers and restocks all change `products.stock`, and the page recomputes from the rows it holds.
import { referencePrice } from '../../lib/productPricing'
import { reorderLevelOf } from '../../lib/reorderLevel'
import { daysToExpiry } from '../../lib/expiry'

export const isStockItem = (p) => (p.cat || p.category) !== 'Services'

// Same thresholds the Stock alerts use (inventoryFilters.js), for a single product.
export function stockStatus(p) {
  if (!isStockItem(p)) return 'Service'
  const stock = p.stock || 0
  if (stock <= 0) return 'Out of stock'
  if (stock <= reorderLevelOf(p)) return 'Low stock'
  return 'In stock'
}

// Why a stock product's units are not available, or null when they are. `now` is injectable for tests.
export function unavailableReason(p, now = Date.now()) {
  if (!isStockItem(p)) return 'service'
  if (!((Number(p.stock) || 0) > 0)) return 'none'
  if (p.is_quarantined === true) return 'quarantined'
  const days = daysToExpiry(p, now)
  if (days !== null && days < 0) return 'expired'
  return null
}

// The units of `p` that count as available stock.
export function availableQuantity(p, now = Date.now()) {
  return unavailableReason(p, now) === null ? Number(p.stock) : 0
}

// Money is held in naira with kobo; summing thousands of float products drifts (0.1 + 0.2). Round to the kobo once.
const toKobo = (n) => Math.round(n * 100) / 100
const positive = (v) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

export function computeInventoryStats(products = [], { now = Date.now() } = {}) {
  let stockQuantity = 0
  let costValue = 0
  let salesValue = 0
  // Available products with no cost price add nothing to stock value, so profit and margin read high; with no selling
  // price they add nothing to potential sales. Counted so the screen can qualify the figure.
  let missingCost = 0
  let missingPrice = 0
  let onCareFind = 0
  const unavailable = { expiredProducts: 0, expiredUnits: 0, expiredCostValue: 0, expiredSalesValue: 0, quarantinedProducts: 0, quarantinedUnits: 0, negativeProducts: 0 }

  for (const p of products) {
    if (!p) continue
    if (p.list_on_carefind !== false && p.stock > 0) onCareFind++
    const reason = unavailableReason(p, now)
    if (reason === 'service') continue
    if (reason === 'none') {
      if ((Number(p.stock) || 0) < 0) unavailable.negativeProducts++
      continue
    }
    const units = Number(p.stock)
    const cost = positive(p.cost_price)
    const price = referencePrice(p)
    if (reason === 'quarantined') {
      unavailable.quarantinedProducts++
      unavailable.quarantinedUnits += units
      continue
    }
    if (reason === 'expired') {
      unavailable.expiredProducts++
      unavailable.expiredUnits += units
      unavailable.expiredCostValue += cost * units
      unavailable.expiredSalesValue += price * units
      continue
    }
    stockQuantity += units
    costValue += cost * units
    salesValue += price * units
    if (!cost) missingCost++
    if (!(price > 0)) missingPrice++
  }

  costValue = toKobo(costValue)
  salesValue = toKobo(salesValue)
  unavailable.expiredCostValue = toKobo(unavailable.expiredCostValue)
  unavailable.expiredSalesValue = toKobo(unavailable.expiredSalesValue)
  // The profit still to be earned on stock on the shelf, not realised profit (that comes from sales: Total-Profit.md).
  const grossProfit = toKobo(salesValue - costValue)
  // Margin is on the selling value, markup on cost (lib/pricingMath.js): 2 decimals, null when it cannot be worked out.
  const margin = salesValue > 0 ? Math.round((grossProfit / salesValue) * 10000) / 100 : null
  const markup = salesValue > 0 && costValue > 0 ? Math.round((grossProfit / costValue) * 10000) / 100 : null

  return {
    productCount: products.length,
    stockQuantity,
    costValue,
    salesValue,
    grossProfit,
    margin,
    markup,
    missingCost,
    missingPrice,
    onCareFind,
    unavailable,
  }
}
