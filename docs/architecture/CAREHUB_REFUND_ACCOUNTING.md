# Refund accounting: return conditions, stock and cost of sales

Business feedback 2026-12 (Al-Jazeera Pharmacy and Cosmetics), item 3.

Migration: `supabase/migrations/carehub_20270319_refund_return_conditions.sql`
(**applied 2026-12-16**, version `20261216145515`, after `carehub_20270318`; needs `sale_costs` from
`carehub_20270226`). App: `modules/pos/refundReturns.js`,
`modules/pos/SaleDetailModal.jsx`, `modules/reports/profit.js`,
`modules/reports/Reports.jsx`. Builds on
[Refund-Stock-Returns.md](Refund-Stock-Returns.md) and
[Total-Profit.md](Total-Profit.md).

## The rules

| Situation | Stock | Revenue | Cost of sales |
|---|---|---|---|
| Item returned **saleable** | back into stock through the ledger (`return_restock`) | reduced by the refund | reduced by the item's **historical** unit cost × units |
| Item returned **damaged** or **expired** | no movement (never re-enters stock) | reduced by the refund | unchanged — the cost stays as a loss (shown as *written off*) |
| Refund with **no** item returned | none | reduced by the refund | unchanged |

Partial and repeated refunds work at line level: each refund may return part
of a line, with one condition per product; units already returned (any
condition) are subtracted from what may be returned next, and from what an
edit or delete of the sale gives back to stock.

## What is recorded — `sale_return_lines`

One row per refund × product × condition:

* `qty`, `condition` (`saleable` | `damaged` | `expired`), `disposition`
  (`restocked` | `written_off`; saleable ⇔ restocked);
* `unit_cost` and `cost_basis`: the cost recorded **when the item was sold**
  (`sale_costs` → basis `sold` / `estimate`, else the cost on the sale line →
  `line`). `NULL` when neither exists. Never today's cost, never invented;
* `refund_amount`: this line's share of the refund money by selling value;
* `stock_movement_ids`: the ledger rows that restocked it (empty for a
  write-off);
* `reason`, `staff_id`, `staff_name`, `created_at`, `refund_payment_id`,
  `backfilled`.

Readable by members of the business **except** `unit_cost` and `cost_basis`
(column grants); cost is read through definer functions that check
`can_view_cost_price`. No INSERT / UPDATE / DELETE for API roles — only
`refund_sale` writes it; it is append-only.

### Historical data (backfill)

Every existing refund restock (`stock_movements` `return_restock` with source
`sale_refund`) becomes one saleable / restocked line with `backfilled = true`,
the refund's staff and time, the sale's recorded cost when there is one, and
`refund_amount = NULL` (how the money was split across items was never
recorded). A refund that moved no stock gets **no** line. Nothing is invented.
Live on 2026-12-16: 6 lines backfilled, one per existing refund restock, all with
the cost recorded when sold.

## `refund_sale`

Same signature. Each element of `p_returns` may carry `"condition"`; missing
means saleable, so older screens behave exactly as before. Permission:
`can_correct_sales(business, 'refund')` (Owner or "Process refunds", see
[CAREHUB_SALES_PERMISSION_MODEL.md](CAREHUB_SALES_PERMISSION_MODEL.md)).
Still: definer, pinned `search_path`, membership first, completed sales only,
money capped by the payments ledger, reason required, idempotent on
`p_request_key`, one transaction. Choosing *damaged* moves no stock, so it
cannot inflate stock; *saleable* is capped exactly as before.

## Profit (`modules/reports/profit.js`)

`computeProfit(sales, sources, returns)` — `returns` is
`returnsBySale(rows)` from `getReturnLines` (reports repository; batches of 80
sale ids, refunded sales only). Per sale, per line, returned units are used up
line by line:

```
restocked = min(saleable returned of that product, qty on the line)
lost      = min(damaged + expired, qty − restocked)
cost      = unitCost × (qty − restocked)
costReversed   += unitCost × restocked
writtenOffCost += unitCost × lost
```

New outputs: `costReversed`, `writtenOffCost`, `returnedUnits {restocked,
writtenOff}`, and per-sale `costReversed`. The Profit card says
*"Returned to stock: ₦X taken off the cost of sales."* and *"Written off
(damaged or expired returns): ₦X kept as a cost."*

Refunds stay in the **original sale's period** (as revenue already did); a
refund made in May on an April sale corrects April. This keeps revenue and
cost in the same period.

Before the migration is applied (`sale_return_lines` missing) `getReturnLines`
returns `available: false` and profit treats refunds as money only, exactly as
today. Any other database error is rethrown, not hidden.

## Interface

Sale detail ▸ **Refund**: each returned item gets a condition — *Saleable*
(back to stock), *Damaged* or *Expired* (written off, not restocked). The hint
reads: *"saleable items go back into stock and come off the cost of sales;
damaged or expired items are written off and stay out of stock. A refund with
no items returned is money only."* Earlier returns of the sale are read
(`getReturnLines`) so the caps include them, and the audit text names each
written-off item with its condition. The condition is sent only once the
database records it (before the migration, returns are saleable as today).

## Tests

* `scripts/db-tests/refundConditions.pglite.mjs` — 58 checks: saleable restocks
  through the ledger and links movements; damaged / expired move no stock;
  partial and repeated refunds capped across conditions; delete after a damaged
  return gives back only what remains; historical cost from `sale_costs` then
  line cost; backfill counts and fields; column grants hide cost; permission
  per role; idempotent retry.
* `modules/reports/profit.test.js` — full / partial / damaged / expired / no
  return / multiple refunds / mixed lines; `productSalesMetrics`.
* `modules/reports/repositories/profitRepository.test.js`,
  `Reports.profit.test.jsx`, `pos/SalesReport.test.jsx`.

## Limits

* Backfilled lines have no money split (`refund_amount NULL`) and are all
  saleable (that is all the ledger recorded).
* A line whose sale recorded no cost has `unit_cost NULL`; profit counts it in
  *lines without cost*, as before.
