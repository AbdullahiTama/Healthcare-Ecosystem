# The stock ledger (live, not yet in the repository)

> **Update 2026-12-16 (live, migrations applied 2026-12-16):** a per-product movement history reads this ledger (`get_product_movements`, `get_product_movement_summary`), and direct edits of `products.stock` are now journaled as `adjustment` / `direct_edit`. See [CAREHUB_PRODUCT_MOVEMENT_HISTORY.md](CAREHUB_PRODUCT_MOVEMENT_HISTORY.md).

Captured 2026-10-30.

## The gap

Production's `supabase_migrations.schema_migrations` records `carehub_20261140_inventory_integrity_foundation` (applied 2026-10-21, with a `20261140b` constraint validation). No file for it exists in `supabase/migrations/` or on any branch of this repository. It created the stock ledger that every stock write is meant to go through, so code was being written against a model the repository could not show. `docs/architecture/stock-ledger-live-snapshot.sql` records the live definitions; it is a snapshot, not a migration, and must not be run. The original migration should be recovered from whoever applied it and committed in its place.

## What is live

- `apply_stock_change(business, product, delta, movement_type, batch, source..., idempotency_key, actor)`: "the single stock writing function". Locks the product (and batch), refuses negative stock, keeps `products.stock` equal to the sum of batches for tracked products, journals one `stock_movements` row with before and after quantities and the caller, idempotent on its key. `SECURITY INVOKER`.
- `stock_movements` is append only (`guard_stock_movement_append_only`); `movement_type` is one of opening, purchase_receipt, sale, sale_reversal, return_restock, return_writeoff, adjustment, write_off, transfer, tracking_change, correction.
- `products.tracking_mode` (`none`, `batch_only`, `batch_expiry`), changed only through `set_product_tracking_mode`. Floors on `products.stock` and `stock_batches.quantity` refuse new negatives. New products journal their opening stock.

At capture: all 11,351 products have `tracking_mode = 'none'`; 636 have negative stock from before the floor; no tracked product disagrees with its batches.

## Who writes to it (2026-10-30)

At first capture the ledger held 3,343 rows, every one an `opening` movement written by the product-creation trigger. Nothing else journalled. The table below is the state after the changes listed in it.

| Writer | Path | Ledger? |
|---|---|---|
| Purchases | `receive_stock` (`purchase_receipt`, one movement per line, key `purchase:<purchase id>:<line id>`, batch created in the same transaction) | Yes, since `carehub_20261223_receive_stock` |
| Record Purchase and bulk upload (since `carehub_20270410`, applied 2026-12-26) | `record_purchase` → `apply_stock_change` (`purchase_receipt`, source `purchase`, one movement per stocked line, same key `purchase:<purchase id>:<line id>`, batch created with `source_type`/`source_id`/`source_line_id` in the same transaction as the purchase, products and debt); Retry inventory sync: `sync_purchase_inventory` (same keys, missing lines only). See [Purchase-Inventory-Sync.md](Purchase-Inventory-Sync.md) | Yes |
| Purchase edits (Purchases ▸ Edit) | `edit_purchase` → `apply_stock_change` (`correction`, or `purchase_receipt` for a received line; source `purchase_edit`, one movement per changed line, key `purchase_edit:<purchase>:<edit no>:<line>:<kind>:<product>`); never takes back units already sold. See `Purchases-Editing-and-Analytics.md` | Yes, since `carehub_20261229_purchase_editing_and_analytics` (version 20261031155522) |
| Inventory + Stock | `receive_stock` (`adjustment`, key fixed per restock dialog, batch and expiry required for tracked products) | Yes, same migration |
| Inventory "Update Existing Product" | `receive_stock` (`adjustment`, key fixed per warning) | Yes, same migration |
| Clean up duplicates | `merge_duplicate_products` (two `correction` movements per duplicate) | Yes, `carehub_20261220` |
| New product with stock | `journal_opening_stock` trigger (`opening`) | Yes |
| POS sales | `apply_sale_ledger` trigger → `sale_take_stock` (`sale`, one movement per product and batch, key `sale:<sale id>:<product>:<batch or ->`) | Yes, since `carehub_20261224_sale_stock_ledger` |
| Sale edits and deletes (Owner, Financial Reports) | `edit_sale` / `delete_sale` → `sale_apply_stock_delta` (`sale_reversal` for units given back, `sale` for extra units); since `carehub_20270411` (drafted) a payment-method-only correction calls neither and moves no stock | Yes, same migration |
| Refunds with returned items (Owner, Financial Reports) | `refund_sale` → `sale_refund_restock` (`return_restock`, source `sale_refund`, source id the sale, source line the refund's `sale_payments` row, key `sale_refund:<payment>:<product>:<batch or rest>`; at most sold − already returned) | Yes, since `carehub_20270301_refund_returns_stock` (applied 2026-12-04; see Refund-Stock-Returns.md) |
| Shop orders (CareFind) | `create_shop_order` → `shop_take_stock` (`sale`, source `shop_order`, one movement per order line, key `shop_order:<order>:<line>`) | Yes, since `carehub_20261225_shop_order_stock_ledger` |
| Shop order cancel, expiry, cleanup, approved return | `cancel_shop_order`, `expire_unpaid_shop_orders`, `cleanup_pending_shop_orders`, `process_shop_return` → `shop_restore_inventory_on_cancel` (`sale_reversal`, or `return_restock` after an approved return; at most once per line) | Yes, same migration |
| Stock counts (Stock Management ▸ Stock Validation) | `save_stock_validation_session` (`adjustment`, source `stock_count`, one movement per adjusted line, key `stock_count:<session>:<line>`; the count itself is idempotent on the screen's worksheet key) | Yes, since `carehub_20261226_stock_count_ledger` |
| Branch transfers | `send_stock_transfer` / `receive_stock_transfer` / `cancel_stock_transfer` (`transfer`, sources `branch_transfer_out` / `_in` / `_cancel`, one movement per line, key `transfer:<transfer>:<line>:out|in|cancel`) | Yes, since `carehub_20261228_branch_transfers_ledger` |
| Hospital pharmacy dispensing | `dispense_prescription_items` → `apply_stock_change` (`dispense`, source `hospital_dispense`, source id the prescription, source line the dispensing event, key `dispense:<event id>`); refuses more than on hand; a batch-tracked product needs its batch. The movement type `dispense` was added to `stock_movements_type_check`. See `Hospital-Pharmacy.md` | Yes, since `carehub_20270214_hospital_pharmacy` (applied 2026-11-30) |
| Batch adjust and move | `adjust_stock_batch`, `transfer_stock_batch` (callable by signed-in users, `SECURITY INVOKER`) | **No** |

Each movement records the locked row's real before and after quantities, so rows stay correct individually. Consecutive rows for a product chain (one row's `qty_after` is the next row's `qty_before`) only while every writer journals; the batch adjust / move functions (`adjust_stock_batch`, `transfer_stock_batch`) still do not, so a product touched by one of them has a gap at that point. They are the remaining step.

## Branch transfers on the ledger (2026-10-30)

`carehub_20261228_branch_transfers_ledger` (applied live as version 20261030221602). Tests: `apps/carefind/src/test/stock-transfers/branchStockTransfers.db.test.js` (13 checks: the original suite now runs on the new path, plus chaining, per transfer totals, batch refusal and keys), on PGlite with the live ledger snapshot.

What was wrong: the three transfer functions (carehub_20261222) already wrote `stock_movements` rows, but wrote `products.stock` themselves and inserted the rows by hand. A send recorded a positive quantity for stock that left (40 to 25 journalled as +15), the opposite sign of every other decrease, so a product's movements did not add up; there was no idempotency key or source line, and a batch-tracked product would have moved without its batches. Live there were no transfers yet (0 transfers, 0 movements, one business with a branch), so nothing needed correcting.

What changed, and only this: each line now moves stock through `apply_stock_change` (send `-qty`, receive `+qty received`, cancel `+qty sent`), keyed per line, with the line as `source_line_id`. Permissions, checks, messages, notifications and return values are unchanged, and the screen needed no change. A batch-tracked product is refused with a sentence when sent or received into (none is tracked live; carrying batch and expiry between branches is a later step).

Verified live: a rolled-back probe as the real owner of the one business with a branch (send 5: 20 to 15 journalled as -5; receive 4 of 5: the branch's product created from the master item with 4, shortfall 1; send 2 and cancel: back to 15; send 99 refused; every row consistent and keyed). After applying, the three bodies match the repository and the security advisor findings are unchanged.

Rollback: re-run the three functions from `carehub_20261222_branch_stock_transfers.sql`. Re-running that file on its own also restores the old bodies, so `carehub_20261228` must always be run after it.

## Stock counts on the ledger (2026-10-30)

`carehub_20261226_stock_count_ledger` (applied live as version 20261030143915) with the Stock Validation screen change. Tests: `scripts/db-tests/stockCount.pglite.mjs` (23 checks, starting from the live pre-ledger function in `docs/architecture/stock-count-pre-ledger-snapshot.sql`, md5 checked) and the `stock-management` vitest suites.

What was wrong: the function set `products.stock` to a `new_stock` worked out in the browser from the stock on screen, with no ledger row. A sale made while the count was open was overwritten (screen 10, a sale to 9, "Remove 3" saved 7, not 6), and the screen showed a negative stock as current but worked out "New Stock" from 0.

What it does now:

- Each line's adjustment (Add / Remove N, as typed) is applied to the stock as it is when the count is saved, through `apply_stock_change` (`adjustment`, source `stock_count`). Sales made meanwhile are kept. The history line records the real before and after; when the stock had moved since the screen loaded, the ledger reason says so (`screen showed 10, stock was 9`).
- The screen shows the real stock, negative included, and "New Stock" is the honest preview (no longer capped at 10,000; the per line quantity still is). Only a removal can be blocked for going below zero; a negative stock can be brought back up.
- A count is refused as a whole, with a sentence naming the product, when a removal is more than is in stock now (`INSUFFICIENT_STOCK`), the product is batch-tracked (`BATCH_REQUIRED`: counts have no batch field; none is tracked live), or the product is gone (`PRODUCT_NOT_FOUND`). The screen shows that sentence.
- Saving is idempotent on a key the screen keeps per worksheet (`p_request_key`, unique per business): a retry after a lost reply or a second tap returns the first session instead of adjusting twice; any change to the worksheet makes it a new count. Screens without the key (older deploys) still work.
- `anon` can no longer execute it. It stays `SECURITY INVOKER`: products, sessions and lines are reached through their RLS, as before. The ledger row records the real signed-in user; the session's `user_id` / `user_name` are still the screen's display values.

Between this migration and the screen deploy, an older screen that clamped a negative stock to 0 will see its adjustment applied to the real (negative) stock, so its preview can be off for those products only.

Count history locked (`carehub_20261227_lock_stock_count_history`, applied live as version 20261030215014): `save_stock_validation_session` is now `SECURITY DEFINER` and checks the boundary RLS used to give (the caller's own business, an owner's branches included, or a platform admin; otherwise `COUNT_FORBIDDEN`). `stock_validation_sessions` and `stock_validation_items` are read only for signed-in users (`SELECT` grant and `FOR SELECT` policies) and closed to `anon`, so count history can no longer be edited or erased through the API. The session records who counted from the login (`auth.uid()`, and the staff member's name or `Owner`), not what the screen sends. Verified with a rolled-back probe (direct insert and update refused; a count still saved through the ledger and recorded as `Owner` with the real login although the screen sent another name and id; another business refused) and after applying (body matches, grants and policies as above, the 6 sessions and 23 lines intact). The security advisor gained one expected finding: the function is a definer callable by `authenticated`, by design, as `merge_duplicate_products`. Deleting a product still cascades to its count lines; the ledger rows remain.

Verified live: a rolled-back probe as a business's signed-in owner (a sale during the count kept: 9, Remove 3 gave 6; the same key again returned the same session with no second change; a removal of 5 with 2 in stock refused with the sentence; another business's product refused; a six argument call still saved). After applying, the body matches the repository, the old six argument signature is gone, `anon` cannot execute it, and the security advisor findings are unchanged (202).

Rollback: `DROP FUNCTION public.save_stock_validation_session(uuid, uuid, text, integer, integer, jsonb, text)`, then run the snapshot.

## Expiry dates in a stock count (2026-11-19)

**Problem:** Stock Management ▸ Stock Validation adjusted quantities only. A count is when staff handle every pack, so it
is when a wrong or missing expiry is found, but the date had to be corrected separately in Inventory ▸ Edit, and that
correction left no trace in the count history.

**Change:** `carehub_20270129_stock_count_expiry` (database) and `StockValidation.jsx` / `StockHistory.jsx` (app).

- Each worksheet line shows an **Expiry date** field with the product's current date ("Not set" when there is none,
  "Expired" when it has passed). Changing it marks the line ("Was 31 Jan 2027"), and warns when the new date has passed.
  The summary counts **Expiry dates updated**. No field for services or batch-tracked products (their dates live on
  their batches; none is tracked live).
- A line whose only change is its expiry is saved (quantity 0). Unchanged dates are not sent.
- `save_stock_validation_session` sets `products.expiry_date` from the line's `new_expiry_date` in the **same
  transaction** as the quantity adjustment, so the count saves whole or not at all, and is idempotent on the request
  key as before. Lines without `new_expiry_date` leave the expiry alone (older screens keep working). Clearing an
  expiry is not done from a count (Inventory ▸ Edit).
- Refusals: `COUNT_INVALID` for a date that is not a real `YYYY-MM-DD` between 2000 and 2100 (for example 2027-02-30),
  `BATCH_REQUIRED` for an expiry change on a batch-tracked product; a date sent for a service is ignored.
- `stock_validation_items` gains `previous_expiry_date` and `new_expiry_date`; Stock History shows the saved date and
  "was …" when the count corrected it ("Not recorded" for counts saved before this change).

**Security:** no new access. Stock Management already requires the `inventory` permission, the same as Inventory ▸
Edit, and the "products of own business" policy already lets members change `expiry_date`. The function keeps its
membership check and business-scoped product match; the history tables stay SELECT-only for clients.

**Deployment order:** apply the migration, probe it, then deploy the app. An app deployed first would send
`new_expiry_date` to the old function, which ignores it: the count would save its quantities but not the dates.

**Tests:** `apps/carefind/src/test/stock-count/stockCountExpiry.db.test.js` (10, on PGlite over the live-matching
previous body; 9 fail without the migration) and `apps/carehub/src/modules/stock-management/StockValidation.expiry.test.jsx`
(13; 11 fail against the previous screen).

**Manual check:** Stock Validation ▸ add a product ▸ change only its expiry ▸ Save ▸ the summary shows "Expiry dates
updated 1" ▸ Inventory shows the new date ▸ Stock History ▸ View Details shows it with "was …". Repeat with a quantity
change on the same line: both are saved. Enter 2027-02-30 (typed on a desktop browser that allows it): refused, nothing saved.

## Prices in a stock count (2026-12-01)

A count can also correct a product's selling price and (for roles allowed to see costs) its cost price, in the same
transaction as its quantity and expiry: `carehub_20270221_stock_count_prices` adds `p_apply_prices` to
`save_stock_validation_session`, checks "Edit prices" (`can_edit_prices`) and, for the cost, "See cost prices" in the
database, and records `previous_price` / `new_price` and a `cost_price_changed` flag (no cost values) in the count history.
No price change moves stock. Details, security and release order: [Pharmacy-Feedback-2026-12.md](Pharmacy-Feedback-2026-12.md) §1.

## Products counted and found right (2026-12-20)

**Problem:** the Stock Validation screen sent only lines that changed something. A product counted and found right left
no record, so CareFind never learned that its stock had been checked (CareFind dates each figure from
`stock_validation_items` and `stock_movements`, `carefind_20270319`). Live on 2026-12-20: 12 saved counts included
products checked but unchanged, and none of those lines was recorded.

**Change (app only; no migration):** every line on the count is sent. `save_stock_validation_session` already accepted
a line with no adjustment: it records it in the count history and writes **no** stock movement (proven on PGlite with
the real function and freshness trigger, `apps/carefind/src/test/stock-count/stockCountPrices.db.test.js`). Stock
History shows such a line as "No change".

**Prompt:** Stock Validation shows how many CareFind listings have stock but no check in the last 7 days, and adds them
to the count 50 at a time (never confirmed first, then oldest). CareFind Profile shows the same number with a link to
Stock Validation (or, without access to Stock Management, says who can do it). Both read the business's own rows from
the public `carefind_products` view: no new access. Rule and request: `modules/stock-management/carefindStockCheck.js`
(kept equal to CareFind's 7 days by a test that reads both files).

**Manual check:** CareFind Profile ▸ "N listed products need a stock check" ▸ Count them in Stock Validation ▸ Add the
next 50 ▸ change nothing ▸ Save ▸ Stock History shows the lines as "No change"; the number drops; on CareFind the
products read "In stock · Updated today".

## Shop orders on the ledger (2026-10-30)

`carehub_20261225_shop_order_stock_ledger` (applied live as version 20261030141913). Tests: `scripts/db-tests/shopOrderStock.pglite.mjs` (23 checks), which first places orders with the live pre-ledger code (`docs/architecture/shop-stock-pre-ledger-snapshot.sql`, md5 checked against production) and then upgrades.

What changed:

- `create_shop_order` keeps the live body; each line is inserted first and its stock reserved by `shop_take_stock` through `apply_stock_change`. Not enough stock still refuses the whole order with `Insufficient stock for <name>: have N, need M`, which the CareFind app maps to `INSUFFICIENT_STOCK`. Unlike a till sale, an online order is refused rather than kept, because nothing has been paid yet.
- The product must belong to the vendor. The listing write policy on `ecommerce_products` checks the listing's business but not the product's, so before this a listing pointing at another business's product would have reduced that business's stock. None does live (0 of 16); orders against such a listing are now refused. Fixing the listing policy itself is still open.
- Batch-tracked products reserve from available, unexpired batches, earliest expiry first; expired units are not sold online even though they count in `products.stock`. (No listed product is tracked today.)
- `shop_restore_inventory_on_cancel` is the one way order stock goes back. It gives back what the ledger recorded for each line, to the batches it came from; orders reserved before this migration give back the line quantity, as before. Each line goes back at most once whichever path calls it (key `shop_order:<order>:<line>:release:<batch or ->`), which closes a double restock: approving a second return on the same order used to restock the whole order again. It never raises, so a cancellation or refund is never blocked by stock; a line whose product is gone (7 order lines live point at deleted products) is skipped with a notice, and any other refusal with a `WARNING`, leaving stock under rather than over counted.
- Ledger rows record the signed-in user as `actor_id` (the customer for an order or their own cancellation, vendor staff for theirs) and the label `Online shop order`, or `Online shop (automatic)` for expiry, so customer emails are not copied into the vendor's stock history.

Verified live: a rolled-back probe through the real `create_shop_order` and `cancel_shop_order` (order 3: 10 → 7 with one `sale` row; ordering 20 refused with the mapped message; a listing pointing at another business refused; cancel back to 10, a second cancel `already_cancelled` with no change; restoring all 12 open pre-ledger orders twice journalled the 7 units still restorable, once). After applying, the four function bodies match the repository, the helpers are not executable by `anon` or `authenticated`, and the security advisor findings are unchanged (202).

`cleanup_pending_shop_orders` has no caller in the repository or the database schedule (`expire_unpaid_shop_orders`, run by the CareFind finance job, replaced it); it now restores through the same path and can be dropped.

Rollback: run the three functions in `docs/architecture/shop-stock-pre-ledger-snapshot.sql`, then `DROP FUNCTION public.shop_take_stock(uuid, uuid, integer, uuid, uuid, text, text)`.

## POS sales on the ledger (2026-10-30)

`carehub_20261224_sale_stock_ledger` (applied live as version 20261030135055; cutover **2026-10-30 13:50:55.58739 UTC**) plus `carehub_20261224b_pin_cutover_search_path`. Tests: `scripts/db-tests/salesLedger.pglite.mjs` (24 checks) and `salesCorrections.pglite.mjs` (66 checks), both against the live stock schema, movement-type CHECK and ledger snapshot.

What replaced what:

- One `AFTER INSERT` trigger, `sale_stock_ledger` → `apply_sale_ledger()`, replaces `sale_stock_movement` and `sale_batch_movement`. Held sales still move nothing (the real charge inserts a new row). Lines are taken in product order so concurrent sales lock in the same order.
- `sale_take_stock` / `sale_return_stock` are the only places a sale takes or puts back units, both through `apply_stock_change`, so product and batch move together in one row that names the cashier and the sale.
- `sale_apply_stock_delta` keeps its signature and callers, matches old and new lines on product **and** batch, and journals `sale_reversal` / `sale`. The old version wrote `sale_correction`, which the movement-type CHECK refuses, so any edit or delete of a sale with a batch line would have failed (none had happened).

Behaviour that changed, on purpose:

| Before | Now |
|---|---|
| Selling 5 with 2 on hand set stock to 0 and recorded nothing | Takes the 2, journals them, and the row's reason says `short by 3`; the sale is kept |
| A sale raised a negative stock to 0 | A negative stock is left as it is (636 products live) |
| A batch line moved the batch and the product in two triggers, journalling a row with no product | One row, product and batch together |
| Edit or delete gave back the line quantity | Gives back what the ledger recorded for that sale, never more, to the batches it came from (a sale that took 2 of 5 gives back 2) |

Sales created before the cutover with no ledger rows keep the old rule on edit or delete (the line quantity goes back), because their stock was taken by the old trigger without a record.

"A sale is never lost": neither helper raises. If the ledger refuses for an unexpected reason (a tracked product whose batches disagree with its stock), the change falls back to the old direct write and logs a `WARNING` in the Postgres logs, so a sale never leaves stock overstated. A sale with no ledger rows after the cutover therefore points at a fallback worth investigating.

Verified live: a rolled-back probe through the real `edit_sale` / `delete_sale` paths (oversell, held sale, edit, delete); after applying, the function bodies match the repository, every sale since the cutover has ledger rows with the cashier, product stock equals the last `qty_after`, and the security advisor findings are unchanged.

Security: `apply_sale_ledger` and `sale_apply_stock_delta` are `SECURITY DEFINER` with a pinned `search_path`; every statement is scoped to the sale's `business_id`, which the sales RLS `WITH CHECK` (own business or platform admin) already authorised. The helpers, the trigger function, the cutover function and the delta are revoked from `PUBLIC`, `anon` and `authenticated`, so nobody can journal a "sale" without inserting a sale.

Rollback: re-attach the old triggers, which are left in place, unattached and commented `SUPERSEDED`:

```sql
DROP TRIGGER sale_stock_ledger ON public.sales;
CREATE TRIGGER sale_stock_movement AFTER INSERT ON public.sales FOR EACH ROW EXECUTE FUNCTION apply_sale_stock_movement();
CREATE TRIGGER sale_batch_movement AFTER INSERT ON public.sales FOR EACH ROW EXECUTE FUNCTION apply_sale_batch_movement();
```

and restore `sale_apply_stock_delta` from `carehub_20261216_sales_owner_corrections`. Once this has run cleanly for a while, drop `apply_sale_stock_movement` and `apply_sale_batch_movement`.

`receive_stock` replays an already journalled idempotency key (backed by `stock_movements_idem_uniq`), so a retry after a lost reply or a second tap never adds twice. It is `SECURITY INVOKER`: the boundary is RLS, which on products and stock is "own business, or a platform admin". Platform admins can therefore receive stock into any business, exactly as they could already PATCH `products.stock` (verified live: a non-admin owner of another business is refused; a platform admin is not).

`increment_product_stock` is marked deprecated in production and no longer called by the client. It stays only until the client with this change is deployed everywhere; then drop it.
