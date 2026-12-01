// Inventory summary maths — the single definition of every figure the
// Inventory KPI row shows. Previously these were five separate filter/reduce
// passes inlined in Inventory.jsx (and duplicated in hooks/useInventory.js,
// since deleted);
// keeping them here makes the money figures unit-testable and means the
// profit/margin rules live in one place.
//
// Services are excluded from all stock money: they carry a sentinel stock of
// 999 and no cost price, so counting them would make stock value meaningless.
// This matches how the rest of the module treats them.
import { referencePrice } from '../../lib/productPricing'
import { reorderLevelOf } from '../../lib/reorderLevel'

export const isStockItem = (p) => (p.cat || p.category) !== 'Services'

// Same thresholds computeInventoryStats uses, for a single product.
export function stockStatus(p) {
  if (!isStockItem(p)) return 'Service'
  const stock = p.stock || 0
  if (stock <= 0) return 'Out of stock'
  if (stock <= reorderLevelOf(p)) return 'Low stock'
  return 'In stock'
}

export function computeInventoryStats(products = []) {
  const lowStock = []
  const outOfStock = []
  let stockValue = 0
  let costValue = 0
  let missingCost = 0
  let onCareFind = 0

  for (const p of products) {
    if (p.list_on_carefind !== false && p.stock > 0) onCareFind++
    if (!isStockItem(p)) continue

    const stock = p.stock || 0
    if (stock <= 0) {
      outOfStock.push(p)
    } else {
      if (stock <= reorderLevelOf(p)) lowStock.push(p)
      // A product held in stock with no cost price contributes its full
      // selling value to profit, which overstates it — surface the count so
      // the owner knows the figure is optimistic rather than wrong.
      if (!(p.cost_price > 0)) missingCost++
    }

    // At the retail price, or the wholesale price for a product sold only wholesale (lib/productPricing.js).
    stockValue += referencePrice(p) * stock
    costValue += (p.cost_price || 0) * stock
  }

  // Profit is the margin still to be earned on stock currently on the shelf,
  // not realised profit — that comes from sales (see the Reports module).
  const profit = stockValue - costValue
  // Margin is on selling value, markup on cost (lib/pricingMath.js): 2 decimals, null with no stock (or no cost, for
  // markup). They are different figures and are labelled as such.
  const margin = stockValue > 0 ? Math.round((profit / stockValue) * 10000) / 100 : null
  const markup = stockValue > 0 && costValue > 0 ? Math.round((profit / costValue) * 10000) / 100 : null

  return { lowStock, outOfStock, stockValue, costValue, profit, margin, markup, missingCost, onCareFind }
}
