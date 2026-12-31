// Markup and margin: the one definition of each (owner review 2026-12-01, item 6;
// docs/architecture/Markup-and-Margin.md). They are not the same figure:
//
//   Markup (%) = (Selling price − Cost price) ÷ Cost price    × 100     on cost
//   Margin (%) = (Selling price − Cost price) ÷ Selling price × 100     on the selling price
//
// Cost ₦1,350, selling ₦1,800: profit ₦450, markup 33.33%, margin 25%. Screens that show "a product's percentage"
// show markup, labelled "Markup"; margin appears only where it is labelled "margin".
//
// Both return a number rounded to 2 decimals, or null when it cannot be worked out: no cost (0 or blank is "not
// set", never "free": a 100% figure on a missing cost would mislead), or for margin a selling price not above zero.

const round2 = (n) => Math.round(n * 100) / 100
const positive = (v) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** (selling − cost) ÷ cost × 100, 2 decimals; null without a cost. */
export function markupPct(sellingPrice, costPrice) {
  const cost = positive(costPrice)
  const sell = Number(sellingPrice)
  if (cost == null || sellingPrice == null || sellingPrice === '' || !Number.isFinite(sell)) return null
  return round2(((sell - cost) / cost) * 100)
}

/** (selling − cost) ÷ selling × 100, 2 decimals; null without a cost or a selling price above zero. */
export function marginPct(sellingPrice, costPrice) {
  const cost = positive(costPrice)
  const sell = positive(sellingPrice)
  if (cost == null || sell == null) return null
  return round2(((sell - cost) / sell) * 100)
}

/** The selling price that gives `pct` markup on `costPrice` (cost × (1 + pct ÷ 100)), 2 decimals. */
export function priceForMarkup(costPrice, pct) {
  const cost = Number(costPrice) || 0
  return round2(cost * (1 + (Number(pct) || 0) / 100))
}

/** "33.33%", "40%", "-20%"; "Not set" for null. Up to 2 decimals, no trailing zeros. */
export function formatPct(pct) {
  if (pct == null || !Number.isFinite(Number(pct))) return 'Not set'
  return String(round2(Number(pct))) + '%'
}

/** The automatic selling price: cost plus `pct` markup, up to the next whole naira (auto_selling_price in the database,
 * carehub_20270456). Null without a cost or a markup. */
export function autoSellingPrice(costPrice, pct) {
  const cost = positive(costPrice)
  if (cost == null || pct == null || pct === '' || !Number.isFinite(Number(pct))) return null
  return Math.ceil(priceForMarkup(cost, pct))
}
