# Total Profit

> **Update 2026-12-16 (live, migrations applied 2026-12-16):** returns now carry a condition. Saleable returns take their historical cost off the cost of sales; damaged or expired returns keep it (shown as written off); a refund with no return reduces revenue only. See [CAREHUB_REFUND_ACCOUNTING.md](CAREHUB_REFUND_ACCOUNTING.md). Report periods gained day, year and custom range: [CAREHUB_FINANCIAL_REPORT_DATE_FILTERS.md](CAREHUB_FINANCIAL_REPORT_DATE_FILTERS.md).

Owner review 2026-12-01, item 5: Total Profit in Financial Reports must be the profit actually made from sales,
Σ[(selling price − cost price) × quantity sold], after discounts, returns and refunds, for the report's period. Total
Sales and Total Profit are different figures.

Parts: app (Financial Reports, `modules/reports/profit.js`) and migration `carehub_20270226_sale_costs`: **applied
2026-12-01** (version 20261201230457) and probed live (see the migration header). The app also works without it.

## 1. Before (verified 2026-12-01)

- Financial Reports had **no sales profit**. Its only profit figure, *Net profit*, was revenue − expenses −
  **purchases**: buying stock counted as a loss in the month it arrived, sold or not. A month of restocking read as a
  loss; a month selling old stock read as a windfall.
- Nothing recorded what a product cost **when it was sold**. `stock_movements` has no cost; `sales.items` carries a
  `cost_price` only because the browser copies the product into the cart. Since `carehub_20270203` (2026-11-30) staff
  without "See cost prices" no longer receive costs, so their lines have none: 37% of December's lines so far
  (live, aggregate counts). A cost written by the browser is also whatever the browser sends.

## 2. The figures

| Figure | Definition |
|---|---|
| **Total sales** | Σ completed sales' value after discounts and refunds (`saleNet`), as before (renamed from "Total revenue") |
| **Cost of sales** | Σ unit cost × quantity of the lines with a cost |
| **Total profit** | Σ (line net value − line cost). A line's net value is its share of the sale's value after discount and refunds, in proportion to price × quantity, so Σ = Σ[(selling − cost) × qty] − discounts − refunds |
| **Margin** | Total profit ÷ the sales it was worked out on (the lines with a cost) |
| **Net profit** | Total profit − the period's expenses (incurred, paid or not, as before) |
| **Stock purchased** | Shown under expenses, **not** taken off profit: stock is a cost only once it sells (its cost is then in cost of sales) |

Rules:

- **Period:** the report's period (today, week, month, year, all time), the same sales as Total sales.
- **Discounts:** off the sale's value, spread over its lines by value.
- **Refunds:** money only (Sales-Corrections.md): off the value, not off the cost (goods come back, if at all, through
  Inventory).
- **Returns by editing a sale:** fewer units take value and cost off together.
- **Held, deleted and voided** rows are not sales.
- **No cost price:** never counted as 100% profit. The line is left out of profit and its value is reported under the
  figure ("₦X of sales (N items) have no cost price and are not in this figure").
- **Cost used, in order:** the cost recorded by the database when it was sold (`sale_costs`); else the cost captured on
  the line at the sale; else the product's cost today, counted as an estimate and said under the figure.

## 3. The cost when it was sold (`carehub_20270226_sale_costs`)

- `sale_costs (sale_id, business_id, sale_created_at, line_costs { product id: unit cost }, estimated_ids)`.
- `sales_stamp_costs`, **AFTER INSERT OR UPDATE OF items** on `sales`: records `products.cost_price` for each product on
  the sale with no cost recorded yet. A later edit keeps the costs already recorded and records products it adds.
  It runs as definer (the cost column is closed to API roles), so a cashier's sale is costed although the cashier
  cannot see costs. **It never blocks a sale:** any error becomes a WARNING and the sale is written as before.
- `sale_lines(items)` reads `sales.items` whether it is a JSON array or (as on almost every live row) a JSON string.
- **Backfill:** existing sales from the line's own `cost_price` (captured at the sale), else today's cost (listed in
  `estimated_ids`).

## 4. Security

- Profit and cost of sales are shown only to the **Owner and roles allowed to see cost prices** (`canViewCostPrice`).
  Others see Total sales and expenses, and "Shown to the Owner and roles allowed to see cost prices" in place of profit;
  the page does not read costs for them. Before, Net profit (from purchases) was shown to anyone with Reports.
- `sale_costs` is readable only through `can_view_cost_price` (RLS), written only by the trigger; anon has nothing.
- **Cost on sale lines (CODE_AUDIT A69):** `sales.items` carried a line's `cost_price` when the person who rang the
  sale could see costs, and every member who can read sales (a cashier included) could read it; the Owner's sale edits
  copied it into `audit_log`, which every member also reads. Fixed by `carehub_20270227_sale_lines_without_cost`
  (**applied 2026-12-02**, version 20261202103901, with the owner's go-ahead, after live dry runs): lines and new
  sale audit records are stored without `cost_price` whoever writes them, and the 5,118 stored sales were cleaned
  (`sale_costs` keeps the cost when sold). The app no longer sends it (`pos/saleLines.js`, in the sales repository).
  The 5 existing `sale.edited` audit rows with costs stay: `audit_log` is append-only.

## 5. Release order

1. Deploy the app. Before the migration, costs come from the lines and today's catalogue (more lines are estimates, and
   all are said to be).
2. With owner approval, apply `carehub_20270226`. Probe in a rolled-back block: a sale inserted as a cashier gets a
   `sale_costs` row with the current costs; an edit keeps them; the Owner reads it, a cashier does not.

## 6. Tests

| File | What |
|---|---|
| `reports/profit.test.js` (17) | The owner's ₦1,800 / ₦1,350 example; (selling − cost) × qty over lines; discount; refund; return by edit; discount spread by value; no cost never profit; held / deleted / voided; margin; loss; items as array / string / string of a string; kobo-safe; cost order (recorded, line, today), estimates, 0 is no cost |
| `reports/Reports.profit.test.jsx` (8) | Total sales and Total profit differ; net profit = profit − expenses, purchases not taken off; costs read for the period; what is left out and what is estimated is said; staff without cost permission see no profit and nothing is read; a role with it does; a failed cost read shows Try again, never a figure |
| `reports/Reports.expensePayments.test.jsx` | Expenses still count in full against profit |
| `apps/carefind/src/test/sale-costs/saleCosts.db.test.js` (PGlite, 9) | Backfill (line cost, else estimate, no cost left out); a cashier's sale costed; an edit keeps recorded costs and costs added products; an update not touching items leaves it; a failure never blocks the sale; malformed items; reads by cost permission only (Owner, Manager yes; cashier, other business, anon no); no writes; re-runnable |

## 7. Manual check

1. Sell a product costing ₦1,350 at ₦1,800. Financial Reports › Today: Total sales ₦1,800, Total profit ₦450, 25%
   margin.
2. Sell 2 × ₦1,000 (cost ₦600) with ₦200 discount: profit rises by ₦600. Refund ₦300 on it: profit falls by ₦300.
3. Sell a product with no cost price: profit is unchanged and the card says that sale's value has no cost price.
4. Record a purchase: Total profit is unchanged; Stock purchased shows it.
5. As a cashier with Reports: Total sales shows, Total profit says who can see it.
