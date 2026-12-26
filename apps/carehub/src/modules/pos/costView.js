// Cost price at the POS (docs/architecture/POS-Cost-Visibility.md): what a
// product cost, its markup, and the estimated profit on the sale in progress,
// for users allowed to see costs. Display only: nothing here changes a price,
// a sale or what is saved. Pure, so the rules are tested without the screen.

import { markupPct, marginPct } from '../../lib/pricingMath'
import { lineTotal } from '../../lib/productUnits'

// Markup and margin have one definition each (lib/pricingMath.js, Markup-and-Margin.md); re-exported for the POS.
export { markupPct, marginPct }

const toKobo = (n) => Math.round((Number(n) || 0) * 100)

// A unit's price per base unit can be a fraction of a kobo, so a line sold in a unit is taken at its own total.
const lineKobo = (l) => (l.unit ? toKobo(lineTotal(l)) : toKobo(l.price) * (Number(l.qty) || 0))

// A product's unit cost, or null when none is recorded (0 or blank is "not set",
// never "free": a margin of 100% on a missing cost would mislead).
export function unitCost(product) {
  const c = Number(product?.cost_price)
  return Number.isFinite(c) && c > 0 ? c : null
}

/**
 * The sale in progress, at cost. `costOf(line)` returns the unit cost of a cart
 * line (from the catalogue), or null. `total` is what the customer pays (after
 * discount). Returns { cost, profit, markupPct, marginPct, missing } where `missing` is the
 * number of lines without a cost: their cost is unknown, so profit is only an
 * estimate over the lines that have one (shown as such).
 */
export function saleCostSummary(cart, costOf, total) {
  let costKobo = 0
  let missing = 0
  let pricedKobo = 0
  for (const line of cart || []) {
    const c = costOf(line)
    if (c == null) { missing++; continue }
    costKobo += toKobo(c * (Number(line.qty) || 0))
    pricedKobo += lineKobo(line)
  }
  const lines = (cart || []).length
  if (!lines || missing === lines) return { cost: null, profit: null, markupPct: null, marginPct: null, missing }
  // The discount is spread over the whole cart, so the lines with a cost carry their share of it.
  const subKobo = (cart || []).reduce((s, l) => s + lineKobo(l), 0)
  const share = subKobo > 0 ? pricedKobo / subKobo : 0
  const revenueKobo = Math.round(toKobo(total) * share)
  const profitKobo = revenueKobo - costKobo
  return {
    cost: costKobo / 100,
    profit: profitKobo / 100,
    // On the cost of the lines with one (markup) and on what they sold for after discount (margin).
    markupPct: markupPct(revenueKobo / 100, costKobo / 100),
    marginPct: marginPct(revenueKobo / 100, costKobo / 100),
    missing,
  }
}

// Costs are shown to authorised users by default (an off-by-default switch was
// missed in use: "it is not showing"). Hiding them, for a screen the customer can
// see, is remembered on this device per business and staff member; what is stored
// is the choice to HIDE, so a new device or cleared storage shows costs again.
const KEY = 'carehub_pos_hide_cost'
export function readShowCost(scope) {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}')[scope] !== true } catch { return true }
}
export function writeShowCost(scope, on) {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) || '{}') || {}
    if (on) delete all[scope]; else all[scope] = true
    localStorage.setItem(KEY, JSON.stringify(all))
  } catch { /* storage unavailable: the switch still works for this visit */ }
}
