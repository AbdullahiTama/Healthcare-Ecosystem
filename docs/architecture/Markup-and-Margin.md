# Markup and Margin

Owner review 2026-12-01, item 6: markup must be calculated the same, correct way everywhere:

**Markup (%) = (Selling price − Cost price) ÷ Cost price × 100**

Cost ₦1,350, selling ₦1,800: profit ₦450, **markup 33.33%**. Markup and profit margin are different figures:
margin divides by the selling price (here 25%).

App only. No database change.

## Before

| Where | Showed | Problem |
|---|---|---|
| POS product card (cost shown) | "33%" with no label | margin, read as markup (the owner's 25% vs 33.33% example) |
| POS cart, estimated profit | "· 33%" with no label | margin |
| Inventory › Margin column | margin on the selling price, whole percent | the per-product figure staff use for pricing |
| Inventory › Profit Margin card | margin of stock value, whole percent | correctly a margin, but no markup anywhere |
| Purchases auto-pricing | cost × 1.5 | correct (50% markup), but its own arithmetic |

## Now

One definition of each, `apps/carehub/src/lib/pricingMath.js`:

| Function | Formula | Notes |
|---|---|---|
| `markupPct(selling, cost)` | (selling − cost) ÷ cost × 100 | 2 decimals; null without a cost (0 or blank is "not set", never a 100% figure) |
| `marginPct(selling, cost)` | (selling − cost) ÷ selling × 100 | 2 decimals; null without a cost or a selling price above zero |
| `priceForMarkup(cost, pct)` | cost × (1 + pct ÷ 100) | |
| `formatPct(pct)` | "33.33%", "40%", "Not set" | |

| Where | Shows |
|---|---|
| POS product card | **Markup 33.33%** (labelled; tooltip gives the formula) |
| POS cart | Est. profit ₦X · **33.33% markup** |
| Inventory › column | **Markup** (sortable; red for a loss, green otherwise) |
| Inventory › Profit Margin card | margin of stock value, and "markup X%" under it |
| Financial Reports › Total profit | "X% markup · Y% margin"; the CSV has both, labelled "Markup on Cost" and "Profit Margin on Sales" |
| Purchases auto-pricing | `priceForMarkup(cost, 50)`, rounded up to the naira as before; the message says "50% markup on cost" |

`pos/costView.js` re-exports the two functions; its sale summary returns `markupPct` and `marginPct`. Bulk edit's
"increase / decrease prices by %" is a price change, not a markup, and is unchanged.

## Security

None: display arithmetic. Every markup is shown only where cost is already shown (the Owner, or "See cost prices").

## Tests

| File | What |
|---|---|
| `lib/pricingMath.test.js` | The owner's example (33.33% markup, 25% margin, not equal); other values, loss, no cost, text input; priceForMarkup round trip; formatting |
| `pos/costView.test.js` | Markup on cost; margin to 2 decimals; the sale summary's markup and margin, with discount, loss and lines without cost |
| `pos/POS.cost.test.jsx` | Card reads "Markup 50%" (₦1,200 / ₦800; it read an unlabelled 33%); cart reads "50% markup", "25% markup" after a discount |
| `inventory/inventoryStats.test.js` | Stock markup on cost; the owner's example |
| `inventory/Inventory.stock.test.jsx` › markup column | "Markup" column (no "Margin"), 33.33% for the owner's example |
| `reports/profit.test.js` | Total profit's margin (and markup via the same functions) |

## Manual check

Set a product's cost to ₦1,350 and price to ₦1,800. POS (cost shown): "Markup 33.33%". Inventory: Markup 33.33%.
Sell it: Financial Reports › Total profit ₦450 · 33.33% markup · 25% margin.
