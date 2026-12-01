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
//   * Returns: a sale edited to fewer units has those units off both its value and its cost. A refund is money only
//     (the goods come back, if at all, through Inventory), so it comes off the value and not the cost.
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

/**
 * The profit figures for a set of sales (already filtered to the period).
 * → { totalSales, costOfSales, totalProfit, marginPct, salesWithCost, salesWithoutCost, linesWithoutCost,
 *     estimatedLines, sales }   (sales: per-sale { id, net, cost, profit, linesWithoutCost })
 */
export function computeProfit(sales, sources = {}) {
  let totalSales = 0
  let costOfSales = 0
  let salesWithCost = 0
  let salesWithoutCost = 0
  let linesWithoutCost = 0
  let estimatedLines = 0
  const perSale = []
  for (const s of sales || []) {
    if (!isCompletedSale(s)) continue
    const net = saleNet(s)
    totalSales += net
    const lines = parseItems(s.items).filter((l) => num(l?.qty) > 0)
    const gross = lines.reduce((t, l) => t + num(l.price) * num(l.qty), 0)
    // Net value per naira of selling value on this sale: discount and refunds in proportion. A sale whose lines carry
    // no value (all free) has nothing to spread.
    const factor = gross > 0 ? net / gross : 0
    let saleCost = 0
    let saleCovered = 0
    let saleMissing = 0
    for (const l of lines) {
      const lineNet = num(l.price) * num(l.qty) * factor
      const { cost, basis } = lineCost(s, l, sources)
      if (cost == null) { saleMissing++; salesWithoutCost += lineNet; continue }
      if (basis === 'estimate') estimatedLines++
      saleCost += cost * num(l.qty)
      saleCovered += lineNet
    }
    // A sale with no lines (only a total) has no cost to set against it: its value is without a cost price.
    if (lines.length === 0) salesWithoutCost += net
    linesWithoutCost += saleMissing
    costOfSales += saleCost
    salesWithCost += saleCovered
    perSale.push({ id: s.id, net: money(net), cost: money(saleCost), profit: money(saleCovered - saleCost), linesWithoutCost: saleMissing })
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
    sales: perSale,
  }
}

// Product ids on the sales (for the current-cost fallback read).
export function productIdsOf(sales) {
  const ids = new Set()
  for (const s of sales || []) for (const l of parseItems(s.items)) if (l?.id != null) ids.add(String(l.id))
  return [...ids]
}
