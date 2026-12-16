// Total Profit (owner review 2026-12-01, item 5; docs/architecture/Total-Profit.md). Pure: no React, no network.
//
//   Total Sales   = Σ saleNet(sale)                      what the sales are worth: after discounts and refunds
//   Total Profit  = Σ [(selling price − cost price) × quantity sold], after discounts, refunds and returns
//
// Per completed sale in the period:
//   * Each line's selling value is price × qty. The sale's discount and refunds are spread over its lines in
//     proportion to their value, so a line's net value is its share of saleNet. Σ net values = saleNet.
//   * Each line's cost is unit cost × qty, the cost when it was sold (sale_costs, recorded by the database), else the
//     cost captured on the line at the sale, else the product's cost now (an estimate, counted and shown as such).
//   * Profit of a line = net value − cost. A line with no cost price anywhere is NOT profit: it is left out of the
//     profit and its net value is reported as sales without a cost price (never a 100% margin).
//   * Returns: a sale edited to fewer units has those units off both its value and its cost. A refund comes off the
//     value. Its cost depends on what came back (CAREHUB_REFUND_ACCOUNTING.md, sale_return_lines, carehub_20270319):
//       - saleable goods, back on the shelf: their cost comes off the cost of sales, at the line's own cost (the cost
//         when sold), so a full refund of a sale whose goods all came back leaves profit 0;
//       - damaged or expired goods, written off: the cost stays (the stock is lost), so the refund is a loss;
//       - money only, nothing returned: the cost stays.
//     A return can only reverse what the line sold: never more units than the line's quantity.
// Held, deleted and voided rows are not sales (isCompletedSale).

import { parseItems, saleNet, isCompletedSale } from '../pos/salesReport'
import { markupPct, marginPct } from '../../lib/pricingMath'

const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const money = (v) => Math.round(num(v) * 100) / 100
// A usable unit cost: a positive number (0 or blank means no cost set, as on the POS: costView.unitCost).
const positiveCost = (v) => {
  const c = Number(v)
  return Number.isFinite(c) && c > 0 ? c : null
}

/**
 * The cost of one line, and where it came from.
 * recorded:   sale_costs rows by sale id → { line_costs: { productId: cost }, estimated_ids: [productId] }
 * currentCost: { productId: cost } (product_costs), the last resort
 * → { cost, basis: 'sold' | 'line' | 'estimate' | null }
 */
export function lineCost(sale, line, { recorded = {}, currentCost = {} } = {}) {
  const pid = line?.id != null ? String(line.id) : null
  const rec = recorded[sale.id]
  if (pid && rec) {
    const c = positiveCost(rec.line_costs?.[pid])
    if (c != null) return { cost: c, basis: (rec.estimated_ids || []).map(String).includes(pid) ? 'estimate' : 'sold' }
  }
  const onLine = positiveCost(line?.cost_price)
  if (onLine != null) return { cost: onLine, basis: 'line' }
  const now = pid ? positiveCost(currentCost[pid]) : null
  if (now != null) return { cost: now, basis: 'estimate' }
  return { cost: null, basis: null }
}

// Returned units of a sale, by product, from sale_return_lines rows ({ sale_id, product_id, qty, condition }).
// → { saleId: { productId: { saleable, damaged, expired } } }
export function returnsBySale(rows) {
  const out = {}
  for (const r of rows || []) {
    if (r?.sale_id == null || r?.product_id == null) continue
    const q = num(r.qty)
    if (q <= 0) continue
    const cond = r.condition === 'damaged' || r.condition === 'expired' ? r.condition : 'saleable'
    const bySale = (out[r.sale_id] ||= {})
    const byProduct = (bySale[String(r.product_id)] ||= { saleable: 0, damaged: 0, expired: 0 })
    byProduct[cond] += q
  }
  return out
}

// Ids of the completed sales that have had money refunded: the only ones that can carry returns.
export function refundedSaleIds(sales) {
  return (sales || []).filter((s) => isCompletedSale(s) && num(s.refunded_amount) > 0).map((s) => s.id)
}

/**
 * The profit figures for a set of sales (already filtered to the period).
 * sources: { recorded, currentCost, returns }   returns: returnsBySale(...) (optional: none means no goods came back)
 * → { totalSales, costOfSales, totalProfit, marginPct, salesWithCost, salesWithoutCost, linesWithoutCost,
 *     estimatedLines, costReversed, writtenOffCost, returnedUnits: { restocked, writtenOff }, sales }
 *   (sales: per-sale { id, net, cost, profit, linesWithoutCost, costReversed })
 */
// Each line of a completed sale with its share of the sale's net value, its cost and what came back on it.
// → { net, lines: [{ line, pid, qty, net, cost, basis, restocked, lost }] }. The one place the spreading and the
// return rules live: computeProfit and productSalesMetrics both read it.
function costedLines(s, sources, returns) {
  const net = saleNet(s)
  const lines = parseItems(s.items).filter((l) => num(l?.qty) > 0)
  const gross = lines.reduce((t, l) => t + num(l.price) * num(l.qty), 0)
  // Net value per naira of selling value on this sale: discount and refunds in proportion. A sale whose lines carry
  // no value (all free) has nothing to spread.
  const factor = gross > 0 ? net / gross : 0
  // What came back on this sale, used up line by line (a product sold on two lines is reversed across both, never
  // past either line's quantity).
  const left = {}
  for (const [pid, r] of Object.entries(returns[s.id] || {})) left[pid] = { saleable: num(r.saleable), lost: num(r.damaged) + num(r.expired) }
  const out = []
  for (const l of lines) {
    const qty = num(l.qty)
    const pid = l?.id != null ? String(l.id) : null
    const { cost, basis } = lineCost(s, l, sources)
    const back = pid ? left[pid] : null
    let restocked = 0
    let lost = 0
    if (back) {
      restocked = Math.min(back.saleable, qty)
      back.saleable -= restocked
      lost = Math.min(back.lost, qty - restocked)
      back.lost -= lost
    }
    out.push({ line: l, pid, qty, net: num(l.price) * qty * factor, cost, basis, restocked, lost })
  }
  return { net, lines: out }
}

export function computeProfit(sales, sources = {}) {
  let totalSales = 0
  let costOfSales = 0
  let salesWithCost = 0
  let salesWithoutCost = 0
  let linesWithoutCost = 0
  let estimatedLines = 0
  let costReversed = 0
  let writtenOffCost = 0
  let restockedUnits = 0
  let writtenOffUnits = 0
  const returns = sources.returns || {}
  const perSale = []
  for (const s of sales || []) {
    if (!isCompletedSale(s)) continue
    const { net, lines } = costedLines(s, sources, returns)
    totalSales += net
    let saleCost = 0
    let saleCovered = 0
    let saleMissing = 0
    let saleReversed = 0
    for (const l of lines) {
      restockedUnits += l.restocked
      writtenOffUnits += l.lost
      if (l.cost == null) { saleMissing++; salesWithoutCost += l.net; continue }
      if (l.basis === 'estimate') estimatedLines++
      saleCost += l.cost * (l.qty - l.restocked)
      saleReversed += l.cost * l.restocked
      writtenOffCost += l.cost * l.lost
      saleCovered += l.net
    }
    // A sale with no lines (only a total) has no cost to set against it: its value is without a cost price.
    if (lines.length === 0) salesWithoutCost += net
    linesWithoutCost += saleMissing
    costOfSales += saleCost
    costReversed += saleReversed
    salesWithCost += saleCovered
    perSale.push({ id: s.id, net: money(net), cost: money(saleCost), profit: money(saleCovered - saleCost), linesWithoutCost: saleMissing, costReversed: money(saleReversed) })
  }
  const totalProfit = salesWithCost - costOfSales
  return {
    totalSales: money(totalSales),
    costOfSales: money(costOfSales),
    totalProfit: money(totalProfit),
    // Margin: profit as a share of the sales it was worked out on (those with a cost). Markup: profit on the cost of
    // sales. Both 2 decimals (lib/pricingMath.js).
    marginPct: marginPct(salesWithCost, costOfSales),
    markupPct: markupPct(salesWithCost, costOfSales),
    salesWithCost: money(salesWithCost),
    salesWithoutCost: money(salesWithoutCost),
    linesWithoutCost,
    estimatedLines,
    // Cost taken back off the cost of sales for goods returned to stock; cost kept in it for goods written off.
    costReversed: money(costReversed),
    writtenOffCost: money(writtenOffCost),
    returnedUnits: { restocked: restockedUnits, writtenOff: writtenOffUnits },
    sales: perSale,
  }
}

/**
 * One product's sales in a set of sales (Product Movement History): the same rules as computeProfit, for its lines
 * only. Quantity sold is the units on its lines less those that came back (any condition); revenue is its lines'
 * share of each sale's net value (after discounts and refunds); cost and profit only where its lines have a cost.
 * → { qtySold, unitsReturned, revenue, costOfSales, grossProfit, revenueWithoutCost, linesWithoutCost, saleCount,
 *     costed }   (costed: false when no line had a cost price: cost and profit are then unknown, not 0)
 */
export function productSalesMetrics(sales, productId, sources = {}) {
  const pid = String(productId)
  const returns = sources.returns || {}
  let qtySold = 0
  let unitsReturned = 0
  let revenue = 0
  let cost = 0
  let covered = 0
  let withoutCost = 0
  let linesWithoutCost = 0
  let costedCount = 0
  const saleIds = new Set()
  for (const s of sales || []) {
    if (!isCompletedSale(s)) continue
    for (const l of costedLines(s, sources, returns).lines) {
      if (l.pid !== pid) continue
      saleIds.add(s.id)
      qtySold += l.qty - l.restocked - l.lost
      unitsReturned += l.restocked + l.lost
      revenue += l.net
      if (l.cost == null) { linesWithoutCost++; withoutCost += l.net; continue }
      costedCount++
      cost += l.cost * (l.qty - l.restocked)
      covered += l.net
    }
  }
  return {
    qtySold,
    unitsReturned,
    revenue: money(revenue),
    costOfSales: money(cost),
    grossProfit: money(covered - cost),
    revenueWithoutCost: money(withoutCost),
    linesWithoutCost,
    saleCount: saleIds.size,
    costed: costedCount > 0,
  }
}

// Product ids on the sales (for the current-cost fallback read).
export function productIdsOf(sales) {
  const ids = new Set()
  for (const s of sales || []) for (const l of parseItems(s.items)) if (l?.id != null) ids.add(String(l.id))
  return [...ids]
}
