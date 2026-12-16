# Product movement history

Business feedback 2026-12 (Al-Jazeera Pharmacy and Cosmetics), item 5:
Stock Management ▸ Inventory ▸ product ▸ **History**.

Migration: `supabase/migrations/carehub_20270321_product_movement_history.sql`
(**applied 2026-12-16**, version `20261216150533`; live probe in the migration header). App: `modules/inventory/components/ProductMovementHistory.jsx`
(lazy-loaded from `Inventory.jsx`), `modules/inventory/movementHistory.js`,
`modules/inventory/repositories/index.js` (`getMovements`,
`getMovementSummary`). Builds on [Stock-Ledger.md](Stock-Ledger.md).

## What is shown

**Ledger** (newest first, 50 per page, server-side paging): date and time,
type, reference (the sale's TXN, the purchase's supplier, else the source), in,
out, balance after, unit cost, staff, branch, notes.

**Summary** of the period: current stock, stock at the start and end of the
period, received, sold, returned to stock, adjustments, written off,
transferred in / out, dispensed, other, damaged / expired returns that never
re-entered stock, net change, movement count, first movement on record.

**Sales figures** (for a chosen period, not *All time*): quantity sold, units
returned, revenue, cost of sales, gross profit, number of sales — computed by
`productSalesMetrics` in `modules/reports/profit.js`, the same code as Total
Profit, including return conditions, so the two screens cannot disagree.

Filters: period *All time* / *Day* / *Month* / *Year* / *Custom range* (bounds
computed in the business timezone, Africa/Lagos, half-open `[from, to)`), and
type (*All*, received, sold, returned, adjustments, written off, transfers,
dispensed). Loading, error, empty and *not installed* states; the table
scrolls horizontally on narrow screens; the period and type controls are
labelled.

## Never fabricated

* Every row is a `stock_movements` row. Nothing is reconstructed.
* *Balance after* is the ledger's `qty_after`; when the ledger did not record
  it, the cell is blank.
* Stock at the start / end of a period comes from the ledger and is blank when
  the ledger does not reach that far back. The screen says when the ledger
  starts (`ledgerStartNote`).
* A staff member no longer on the staff list shows as *Former staff member*;
  emails are never returned.
* Unit cost is the sale-time cost for sales and returns, the purchase line cost
  for receipts when the line names the product, otherwise blank.

## Direct stock edits are now journaled

Changing `products.stock` directly (Inventory ▸ Edit with "Edit stock", CSV
update) was allowed by `guard_product_stock` but left no trace.
`journal_direct_stock_edit` (AFTER UPDATE OF stock on products) writes one
`adjustment` / `direct_edit` movement with before / after and the signed-in
person, for API requests outside the ledger, so every change is journaled
exactly once. The insert function refuses to run outside a trigger, so it
cannot be called to invent a movement.

## Permissions and security

* `get_product_movements`, `get_product_movement_summary`: SECURITY DEFINER
  (they resolve names and references across tables), pinned `search_path`,
  membership first, product must be the business's own (else *Product not
  found*), EXECUTE `authenticated` only.
* `unit_cost` is returned only to callers with `can_view_cost_price`; the
  response says `cost_visible`.
* The app shows sales figures only to the Owner or holders of *View reports*,
  and cost / profit only to the Owner or *See cost prices*.
* The trigger only records a change the caller was already allowed to make.

## Tests

* `scripts/db-tests/productMovementHistory.pglite.mjs` — 41 checks: paging and
  totals, half-open bounds, type filter, references, staff names without
  emails, cost hidden without the permission, another business refused, the
  summary totals, direct edit journaled once, ledger changes not double
  journaled, the helper refuses to run outside a trigger.
* `inventory/movementHistory.test.js`, `inventory/components/ProductMovementHistory.test.jsx`,
  `inventory/repositories/index.test.js`, `Inventory.layout.test.jsx` (the
  *History* action).

## Not journaled (unchanged, documented)

* `adjust_stock_batch` / `transfer_stock_batch` (enterprise batch tools that do
  not touch `products.stock`);
* writes inside older SECURITY DEFINER functions that bypass the ledger (the
  sale-ledger fallback, which logs a WARNING);
* anything before the ledger existed.

Sales figures are not computed for *All time* (it would read every sale of the
business); choose a period.
