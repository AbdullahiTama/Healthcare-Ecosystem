# Refunds put returned items back into stock

> **Update 2026-12-16 (live, migrations applied 2026-12-16):** each returned item now has a condition. Only saleable items go back into stock; damaged or expired items are recorded in `sale_return_lines` as written off with no stock movement. Refunds are no longer Owner-only: a role with "Process refunds" may refund. See [CAREHUB_REFUND_ACCOUNTING.md](CAREHUB_REFUND_ACCOUNTING.md) and [CAREHUB_SALES_PERMISSION_MODEL.md](CAREHUB_SALES_PERMISSION_MODEL.md).

Owner review (CareHub additional developer review), item 2: *"When a refund is
processed, the system must automatically reverse the inventory: returned quantity
back into stock, updated immediately, recorded in stock history, refund and
inventory linked, no duplicate restoration, partial refunds restore only what was
returned."*

Migration: `supabase/migrations/carehub_20270301_refund_returns_stock.sql`
(**applied 2026-12-04**, version `20261204212758`, owner's go-ahead; probed live, see
*Live verification*). Tests: `scripts/db-tests/refundReturns.pglite.mjs`
(64 real-Postgres checks) and the vitest suites listed at the end.

Builds on [Sales-Corrections.md](Sales-Corrections.md) (Owner-only edit / refund /
delete) and [Stock-Ledger.md](Stock-Ledger.md) (`apply_stock_change`,
`stock_movements`).

## What was wrong

`refund_sale` moved money only: a `refund` row on `sale_payments` and
`sales.refunded_amount`. The returned goods stayed off the shelf unless someone
re-entered them in Inventory, with nothing linking that adjustment to the refund.
Live on 2026-12-04: 17 refunds, none with stock returned (0 `return_restock` rows).

## What happens now

Financial Reports ▸ Transactions ▸ open a sale ▸ **Refund** (Owner only):

1. **Items returned to stock** lists each product on the sale once (two lines of
   one product are one item), with *sold*, *already returned* and a stepper capped
   at what can still come back. **Return all** fills every stepper. Services and
   lines that never moved stock are not listed. When everything is back the
   section says **All returned**.
2. The **amount** is suggested from the picked items (unit price × quantity, less
   the sale's discount in proportion, never above what can still be refunded). The
   Owner can type a different amount; after that, picks no longer overwrite it.
   Returning nothing is still allowed: a money-only refund, as before.
3. **Record refund** sends one call. In **one transaction** with the sale row
   locked, the server:
   * writes the `refund` row on `sale_payments` (method, shift, who) and raises
     `refunded_amount`, exactly as before;
   * puts each returned quantity back through `apply_stock_change` as
     `return_restock`, which updates `products.stock` (and the batch) at once;
   * writes the `sale.refunded` audit row, now with `payment_id` and
     `returned: [{product_id, name, qty}]`.
4. The toast says what came back (*"Refund of ₦1,200 recorded. Back in stock:
   1 × Amoxil, 1 × Paracetamol."*) or *"Money only; stock unchanged."*. The sale
   detail shows *"· 2 returned to stock"* against each product, and the change
   history line reads *"… · returned to stock: 1 × Amoxil"*.

If stock cannot be restored (the product was deleted, or it is tracked by batch
and has no batch left), the **whole refund is refused** with a sentence naming the
product. Money and stock never disagree.

## How each requirement is met

| Requirement | Where |
|---|---|
| Return exactly the refunded quantity | `p_returns [{product_id, qty}]`; whole numbers > 0; merged per product |
| Stock updated immediately | same transaction as the refund (`apply_stock_change`) |
| Recorded in stock history | the `stock_movements` row: `movement_type = 'return_restock'`, `source_type = 'sale_refund'`, reason = the refund reason, actor = the Owner |
| Refund and inventory linked | `source_id` = the sale, `source_line_id` = the refund's `sale_payments.id`; audit row carries `payment_id` and `returned` |
| No duplicate restoration | (a) per product, returns ≤ sold − already returned, checked under the sale row lock; (b) `p_request_key` (unique per business on `sale_payments`) makes a double tap or a retry after a lost reply return the first refund (`replayed: true`) instead of a second; (c) each ledger row's idempotency key is `sale_refund:<payment>:<product>:<batch>` |
| Partial refunds restore only what was returned | the Owner picks quantities; unpicked items stay sold |

### Which batch the units go back to

For a sale recorded on the ledger, units go back to the batches the sale took them
from, latest first, net of edits and earlier returns. Units the ledger never
recorded taking (a sale from before the ledger cut-over, or one rung up short) go
to the line's batch, else the newest batch of a tracked product, else product
stock only.

### Edits and deletes after a return

* **Delete** gives back only what was not already returned (sold 5, returned 2 →
  delete returns 3), for ledger and pre-ledger sales alike
  (`sale_apply_stock_delta`).
* **Edit** cannot take a product's quantity below what was returned for it
  (`sales_guard_returned_items`: *"2 of Amoxil were returned on a refund, so this
  sale must keep at least 2 of it"*). Held sales are not affected.

## Stock history screen

The ledger row **is** the stock-history record, and every stock figure in the app
reads from the stock the same transaction changed. The current *Stock History*
screen in Inventory lists stock-count sessions, not per-product movements, so a
refund return is not shown there. A per-product movement view (all
`stock_movements` for a product: sales, purchases, counts, refunds) is a suggested
follow-up; the data is already there and readable by business members under RLS.

## Security

* `refund_sale` keeps every rule it had: SECURITY DEFINER, `search_path` pinned,
  membership via `current_business_ids()`, **Owner only** (`is_business_owner()`),
  completed sales only, refund capped by the payments ledger, reason required.
* Returned products are matched on `business_id` as well as id: a product of
  another business, one not on the sale, or a service is refused.
* The helpers (`sale_refund_returned`, `sale_refund_restock`,
  `sale_apply_stock_delta`, the trigger function) are revoked from `PUBLIC`,
  `anon` and `authenticated`: nobody can journal a "return" without a refund.
  EXECUTE on `refund_sale` (6 arguments): `authenticated` only.
* The screen reads earlier returns from `stock_movements`, which members could
  already read; no new read access was added.

## Live verification (2026-12-04)

Before applying: the last migration was 2026-12-02, `refund_sale` was still the
4-argument version, `sale_payments` had no `request_key`, and `return_restock` was
an allowed movement type. After applying: `refund_sale(uuid,numeric,text,text,jsonb,text)`
executable by `authenticated` only (not `anon`); the four helpers by neither; the
old signature gone; the trigger in place. The security advisor lists only
`refund_sale` among the new objects (callable by signed-in users, as intended and as
before).

A probe as a business's signed-in Owner on a real sale (4 sold of one product),
inside one transaction that was then rolled back (stock, payments, ledger and
audit confirmed unchanged afterwards):

| Step | Result |
|---|---|
| Refund ₦500 returning 2 | stock 665 → 667; one `return_restock` row linked to the refund payment; `returned` names the product |
| Same request key again | `replayed: true`, same payment, stock still 667 |
| Return 3 more | refused: "at most 2 can still be returned on this sale (4 sold, 2 already returned)" |
| Old 4-argument named call (current app) | works, money only (`returned: []`) |
| Edit keeping 1 of the product | refused: "2 … were returned on a refund, so this sale must keep at least 2 of it" |
| Delete the sale | stock 669 = 665 + 4 sold, of which 2 came back on the refund and 2 on the delete |

## Compatibility and rollout

* The 4-argument `refund_sale` is replaced by a 6-argument one whose new
  parameters default to NULL, so the current app (four named arguments) keeps
  working, money only.
* The new app sends `p_returns` and `p_request_key` **only when there is
  something to send**. Against the old database a money-only refund still works;
  a refund with returns fails with PostgREST's "function not found" and nothing
  is recorded.
* **Deploy order: migration first (done 2026-12-04), then the app.** `proacl` was
  re-read after applying: `anon` has no EXECUTE on any of the new functions.
* Existing refunds are not changed: their goods were (or were not) re-entered by
  hand, and guessing would double-count stock.
* Rollback steps are in the migration header. Stock already returned stays
  returned (it is on the ledger).

## Files

| | |
|---|---|
| `supabase/migrations/carehub_20270301_refund_returns_stock.sql` | `sale_payments.request_key`, `sale_refund_returned`, `sale_refund_restock`, new `refund_sale`, return-aware `sale_apply_stock_delta`, `sales_guard_returned_items` |
| `apps/carehub/src/modules/pos/refundReturns.js` | pure rules mirrored from the server: returnable items, clamp, suggested amount, payload, summary |
| `apps/carehub/src/modules/pos/repositories/index.js` | `refund(…, { returns, requestKey })`, `getReturned(businessId, saleId)` |
| `apps/carehub/src/modules/pos/SaleDetailModal.jsx` | *Items returned to stock* section, toast, per-line "returned" note |
| `apps/carehub/src/modules/pos/saleEdit.js` | history line for returns |
| `scripts/db-tests/_salesFixture.mjs` | shared PGlite sales setup (used by `salesCorrections` and `refundReturns`) |

## Test plan

* DB (`npm i --no-save @electric-sql/pglite`, then
  `node scripts/db-tests/refundReturns.pglite.mjs`): 64 checks covering the old
  4-argument call, partial returns, ledger linkage, the caps, another business's
  product, services, invalid payloads, the money cap, Owner-only, idempotent
  replay, batch attribution, atomic failure, the edit guard, delete after a
  return, pre-ledger sales, held-sale edits, grants and the append-only ledger.
  Mutation-checked: 6 deliberate breaks, all caught. `salesCorrections`,
  `salesLedger`, `posAccounting` and the other sales/purchase suites still pass.
* App (`apps/carehub`, `npx vitest run`): `refundReturns.test.js`,
  `repositories/accounting.test.js`, `saleEdit.test.js`,
  `Reports.transactions.test.jsx` (*Refund puts returned items back into stock*).
* Manual, after applying the migration, as Owner: sell 3 of a batch-tracked
  product and 2 of another; refund 1 of the first (amount suggested, reason) →
  stock +1 at once, Inventory agrees, the sale shows "1 returned to stock". Refund
  again: the stepper allows 2 at most; **Return all** fills 2 and 2. Double-tap
  **Record refund**: one refund. Edit the sale to remove a returned product:
  refused. Delete the sale: only the unreturned units come back. As a Manager:
  details open, no Refund.
