# Purchase → Inventory: one transaction, durable recovery

**Reported by:** Al-Jazeera Pharmacy and Cosmetics (2026-12): purchases were saved while some products never reached
Inventory ("Not added to Inventory: … Add their stock from Inventory"), and the Record Purchase form was cleared.

Migration: `supabase/migrations/carehub_20270410_record_purchase_atomic.sql` (**applied 2026-12-26**, version 20261226194915). Tests:
`scripts/db-tests/purchaseInventorySync.pglite.mjs` (96 checks on PGlite) and the Vitest suites listed below.
Related: [Stock-Ledger.md](Stock-Ledger.md), [Purchases-Import-Export.md](Purchases-Import-Export.md),
[Purchases-Editing-and-Analytics.md](Purchases-Editing-and-Analytics.md).
Follow-up: `carehub_20270430_dismissed_lines_count_as_received` (applied 2026-12-26), so that a line marked "Already added
by hand" is never added twice (§ Lines marked "Already added by hand").

## Root cause

Record Purchase was assembled in the browser (`recordPurchase.js`) from many separate requests: insert the purchase,
then for each product create it or update its price and cost, then one `receive_stock` request per line, then the
"we owe" debt. Each request committed on its own. Any one failing left the purchase saved with some or all of its lines
never received:

* a dropped mobile connection part-way through;
* a product tracked by batch whose batch number or expiry was missing;
* a permission (*Add products*) or plan refusal when a line created a new product.

The page then cleared the draft and told the person to add the stock by hand, and nothing remembered which lines were
missing.

## The fix

### `record_purchase`: everything or nothing

`record_purchase(business, request_key, supplier, supply_date, due_date, notes, amount_paid, items)`, SECURITY
DEFINER, one transaction. It validates the header and every line first, then for each line with a quantity:

* **Finds the product** in this order:
  1. the product picked on the line (it must belong to the business);
  2. the one product with that barcode;
  3. the one product with that exact name, ignoring case and repeated spaces. It never makes a fuzzy match.

  If two products share the name, the purchase is refused and the person picks one. If nothing matches, a new product
  is created once and later lines with the same name reuse it. Creating a product needs *Add products* and a plan that
  is current and has room. These rules are applied inside the function, because `products_enforce_plan` does not see
  inserts made inside a definer function.
* **A new product** gets the category, barcode, cost and prices entered. Only when no price was entered does it get the
  usual 50% retail markup. It is created with stock 0, and the units arrive through the stock ledger as this purchase,
  never as opening stock.
* **An existing product** takes this purchase's unit cost as its cost. Its selling prices change only on lines the app
  marks `apply_price`, and only when the caller has *Edit prices*. Without it the purchase is still recorded and the
  answer lists the products whose price was left unchanged (`prices_skipped`).
* **Batches:** a product tracked by batch needs the line's batch number, and its expiry too for `batch_expiry`.
  Otherwise the whole purchase is refused, naming the line, before anything is saved. A line with a batch or expiry
  creates its `stock_batches` row with: product, batch, expiry, received date (the supply date), supplier,
  `received_by` from the login, and `source_type`/`source_id`/`source_line_id` naming the purchase and line.
* **Stock:** the units go through `apply_stock_change`. Each line writes one `purchase_receipt` movement with qty
  before/after, source `purchase`/`<id>`/`<line id>`, the batch, the reason "Purchase from <supplier>", the actor from
  the login, and idempotency key `purchase:<id>:<line id>`. That key format is the one the browser used, so a line can
  never be received twice.

After the lines come the purchase row (each item carries `product_id`, `batch_id` and `ledger_base 0`), the "we owe"
debt for any balance, and an `audit_log` row (`purchase.recorded`). Any error rolls all of it back.

**Retrying is safe.** `p_request_key` identifies one attempt. If a request already succeeded (the answer was lost, or
the button was pressed twice), sending it again returns the same purchase and changes nothing (`replayed: true`). The
app keeps the key with the draft until the purchase is saved, and retries a dropped connection itself with the same key.

**Supplier payment stays separate from receiving the goods.** `amount_paid` is recorded with the purchase, and any
balance becomes the supplier debt, as before. Later payments are made from the supplier account, never by re-recording
stock.

### The app (`apps/carehub/src/modules/purchases`)

* `recordPurchase.js` calls `purchaseRepository.record` (`rpc/record_purchase`). The browser-assembled path is kept
  only for a database without the migration (`recordPurchaseLegacy`, chosen on a missing-function answer) and can be
  removed once the migration is everywhere.
* **The draft is kept until the purchase is saved.** On any failure nothing is recorded, the entries stay, and the
  toast says so. On a lost answer, pressing Save again with the same key is safe. On the legacy path, a purchase saved
  with missing lines locks the draft to that purchase and offers Retry, so it is never recorded twice.
* **Bulk upload** (`PurchaseImportModal`, `purchaseImport.js`) records each purchase through the same
  `recordPurchase`, with a request key per purchase.
* **Refreshing after a save:** the catalogue is updated with the product rows the database returned. Then
  `invalidateAfterPurchaseStock` refreshes purchases, debts, reports, owner activity, product movements and the movement
  summary.

### Purchases recorded before the fix

* `purchase_line_sync_state(purchase)`, read from the stock ledger, gives each line a state: received, missing,
  service, amount-only, dismissed, or legacy. "Legacy" means recorded before the ledger, so its state cannot be told.
* `get_purchase_inventory_sync(purchase)` and `list_purchases_needing_inventory_sync(business)` list what still needs
  adding. The Purchases page shows a banner and the purchase detail lists the missing lines (`InventorySync.jsx`).
  The app never retries on its own: only a person knows whether the stock was meanwhile added by hand.
* **Retry inventory sync** (`sync_purchase_inventory(purchase, line_ids)`) receives only the missing lines, each in its
  own sub-transaction under its original key. One failing line does not undo the others and its reason is returned. A
  line already received is never received again.
* **Already added by hand** (`dismiss_purchase_inventory_sync(purchase, line_ids, reason)`) records the lines as
  dismissed, with a required reason, in the append-only `purchase_inventory_sync_dismissals`. They stop being offered.
* Who may retry or dismiss: the Owner, a role allowed to edit purchases or stock, or the person who recorded the
  purchase.

### Lines marked "Already added by hand"

Migration: `supabase/migrations/carehub_20270430_dismissed_lines_count_as_received.sql` (applied to production
2026-12-26, version 20261226205823; CODE_AUDIT A173). Tests: `scripts/db-tests/purchaseDismissedLines.pglite.mjs` (77 checks on PGlite).

**The problem.** Found on 2026-12-26 while working out how a pharmacy should fix a purchase line; no stock was affected,
because no line had been marked yet. Only the sync banner read the mark. Edit Purchase, bulk edit and delete work from
what a line has added: `ledger_base` plus its stock-ledger movements, which is 0 for a marked line. So:

* any later save of Edit Purchase added the marked quantity again, even with nothing changed on that line;
* picking a product on a marked line that matched no product received the quantity into that product;
* bulk edit skipped the purchase;
* deleting the purchase took nothing back for the line.

**The rule.** Marking a line says its stock is already in Inventory. So the marked quantity counts as received, on the
product the line stocked when it was marked:

* `purchase_inventory_sync_dismissals.product_id` records that product (NULL when the line matched none);
* `purchase_line_received(business, purchase, line, product)` adds the marked quantity to the line's ledger movements on
  that product, through `purchase_line_hand_added` (not executable by API roles).

Its four readers then treat a marked line like a received one, with the rules they already had:

| Where | A marked line |
|---|---|
| Edit Purchase, same product and quantity | moves nothing |
| Edit Purchase, another quantity | moves only the difference (6 → 8 adds 2) |
| Edit Purchase, another product | its units leave the old product; the line is received into the new one |
| Edit Purchase, line removed | its units are taken back |
| The edit form | shows them as received, so the stock preview and the lowest quantity are right |
| Bulk edit | no longer skips the purchase because of it |
| Delete, restore | delete takes them back with the rest; restore puts them back |

A line marked while it matched no product is treated like a pre-ledger line that matches no product, because its stock
is somewhere nobody can identify:

* Edit Purchase keeps its product and quantity, and will not remove it. Its prices, batch and dates can still change.
* The form says "Marked as already in Inventory under a name that matches no product, so its product and quantity
  cannot change here."
* Delete keeps the purchase, with the reason "a line (…) was marked as already in Inventory under a name that matches
  no product, so its stock cannot be taken back".

The sync banner is unchanged: a marked line stays `dismissed` and is never offered again.

**Rollout** (done 2026-12-26: steps 1 and 2; step 3 is the app deploy).

1. Read-only pre-checks:
   * the six live md5s listed in the migration header;
   * `SELECT count(*) FROM purchase_inventory_sync_dismissals` (0 on 2026-12-26).

   If marks exist by then, the migration fills in their product. It refuses, changing nothing, if a marked line has had
   stock movements since it was marked, because an edit may already have added that stock twice.
2. Apply with the owner's approval. Afterwards (all confirmed on production on 2026-12-26):
   * the five patched functions contain `carehub_20270430`, with SECURITY DEFINER and their grants unchanged;
   * `purchase_line_hand_added` (md5 `2df22cfbf94270063695d18828ab56a9`) is executable only by postgres and
     service_role;
   * md5(prosrc) as on PGlite: edit_purchase `364547d74a76f77653814241065faebb`, get_purchase_for_edit
     `04cc2b07f59a81fb8cb3c89c85dedc4d`, purchase_line_received `21af69d73594bcbbe8b5b533d7256f25`, delete_purchases
     `6012921c45ad523b5ee089c06d964bbd`, bulk_edit_purchases `402dbc50ba0e691212923b0d4a420254`,
     dismiss_purchase_inventory_sync `fdeb4bbca8d770ef0294e396f0e6ead9`.
   * A probe on a QA test business, inside a transaction that was rolled back:
     * marking a linked line and a line matching no product recorded the product and NULL;
     * a cost change moved nothing, and a quantity change 3 → 4 added 1;
     * picking a product for the unlinked line was refused;
     * delete kept the purchase (`hand_added`), and bulk edit did not skip it.

     Nothing was left behind.
3. Deploy the app with the migration or after it.
   * Before the migration, the app shows the old wording (there is no `dismissed` flag yet).
   * An older app after the migration behaves correctly, but its wording is off: a locked marked line shows the
     pre-ledger note, and a kept purchase shows the bare reason `hand_added`.

**Rollback.** See the migration header. It re-creates the six functions from the migrations that defined them, and the
suite runs exactly that.

## Security

* **Tenant boundary:** every function checks that the caller belongs to the business (`current_business_ids()`), and a
  product id from another business is refused. Identity (actor, staff, email) comes from the login, never from the
  request.
* **No permission is widened:**
  * creating a product still needs `can_add_products`, and the plan rules still apply;
  * selling prices still need `can_edit_prices`;
  * cost values appear in the answer only for `can_view_cost_price`;
  * recording a purchase stays open to every member of the business, as it was (purchases RLS already allowed it).
* **Grants:** the definer functions pin `search_path`. EXECUTE is revoked from `PUBLIC` and `anon` and granted to
  `authenticated` only. Helper functions cannot be executed by any API role.
* **`purchase_inventory_sync_dismissals`:** RLS lets members read their business's rows; there are no write grants,
  and an append-only trigger refuses changes.

## Rollout

1. **Done 2026-12-26** with the owner's approval (version 20261226194915; checked read-only before, VERIFY passed after;
   CODE_AUDIT A162–A166 lists the results). On applying, 9 lines on 3 purchases in 2 businesses within the last 60
   days were listed as missing stock, and 489 existing purchase batches were linked to their purchase.
2. Deploy the app. It works against either database: a missing `record_purchase` falls back to the previous path.
3. Open Purchases. Any purchase still missing stock is listed. For each one, choose Retry, or "Already added by hand"
   with a reason.

## Rollback

See the migration header. The functions and the dismissals table can be dropped; the added columns and indexes are
nullable and additive. The app falls back to the previous path.

## Test plan

* **DB:** `node scripts/db-tests/purchaseInventorySync.pglite.mjs`, 96 checks. It applies every purchase migration in
  production order before this one.
  * A: one transaction, one receipt per stocked line, one debt.
  * B: replay with the same key; tracked product without a batch; fractional quantity; ambiguous name; sync state,
    retry and dismiss, including who may and a second retry; legacy purchases.
  * C: batches and items' batch ids.
  * G: Sales Rep without *Add products*; any member may record existing products; *Edit prices*; *Add products*;
    another business; another business's product; platform admin; expired plan.
  * E: a purchase recorded by `record_purchase` is edited by the existing `edit_purchase`. Every unit counts as received,
    10 → 6 takes back exactly 4, and the batch line is untouched.

  The suites `purchaseEditing`, `purchaseEditPrices`, `purchaseBulkEditDelete`, `purchaseTotalsReconcile`,
  `purchaseExportAudit`, `productPriceGuard`, `stockCount` and `productMovementHistory` pass. They do not load this
  migration: their stand-in schemas predate `carehub_20270303_product_stock_guard`, on which it depends (`can_edit_stock`,
  live since 2026-12-06). Group E covers the interaction with Edit Purchase instead.
* **App:** `recordPurchaseAtomic.test.js` (24), `Purchases.atomic.test.jsx` (8), `Purchases.test.jsx`,
  `purchaseImport.test.js`.
* **DB, lines marked "Already added by hand":** `node scripts/db-tests/purchaseDismissedLines.pglite.mjs`, 77 checks.
  * Before applying: the functions it patches have the live md5s. Marks that already exist get their product filled in
    (linked, unlinked, on a deleted purchase). A mark edited since makes the migration refuse, with nothing changed.
  * After applying: only the anchored lines changed; grants are unchanged.
  * S1, a marked linked line: an unchanged save, a cost change, 6 → 8 → 5, the lowest quantity, another product and
    back, removing the line.
  * S2, a marked line that matched no product: locked; picking a product, changing the quantity and removing it are
    refused; prices and dates can change; Retry skips it; delete keeps the purchase; bulk edit no longer skips it.
  * S3 delete and restore. S4 bulk edit.
  * The ROLLBACK brings back the live md5s, and the migration then applies again.
  * 14 mutations of the migration were all caught.
  * App: `EditPurchase.test.jsx` (the locked note on a marked line; no stock change shown for an unchanged marked
    line) and `purchaseBulkEdit.test.js` (the `hand_added` reason).
* **Manual, after applying:**
  * Record a purchase with a new product, an existing product and a batch-tracked product, then check that Inventory
    shows all three with the batch and expiry.
  * Repeat with the batch left out: the whole purchase is refused, naming the line, and the form keeps the entries.
  * Switch the network off while saving, then save again: there is one purchase.
  * As a Sales Rep, record a purchase of a new product: it is refused for *Add products*, and nothing is saved.

## Drafts, receiving and expiry (`carehub_20270419`)

Owner brief 2026-12-19, "Purchase and inventory synchronisation". **Applied 2026-12-26** (version 20261226195219), after `carehub_20270410`.
It builds on `carehub_20270412` (applied 2026-12-20), which carries the expiry entered on a purchase to Inventory:
[Purchase-Expiry-and-Payment-Filters.md](Purchase-Expiry-and-Payment-Filters.md). This migration adds no expiry rule
of its own; it checks that 20270412's trigger is present before changing anything.

### What changed

| Before | Now |
|---|---|
| Recording a purchase was the only way to enter one, and it put every line into stock at once. | **Save as draft (not received)** keeps a purchase order with no stock, spend or debt. Stock moves only when it is received. |
| A partial delivery could not be recorded. | **Receive** takes all outstanding quantities, or the quantity, batch and expiry per line for this delivery. Each receipt goes through `record_purchase`: one transaction for products, batches, ledger, debt and audit. |
| (Expiry to Inventory: done by `carehub_20270412`, applied.) | A receipt from an order is a `record_purchase` call, so 20270412's trigger sets the product's expiry from it exactly as from a purchase recorded directly. Each delivery keeps the batch and expiry entered on it; a line without an expiry changes nothing: no date is invented. |
| Nothing linked a product's batches to their purchases. | Inventory ▸ product ▸ movement history lists its batches with quantity, expiry, supplier, date received and the purchase. The unit cost shows only to people allowed to see cost prices. |

### Rules

* **Relationships.** `purchase_orders` (lines shaped as `record_purchase` takes them) → `purchases.order_id` (each
  receipt) → purchase lines → product → `stock_batches` (with expiry and supplier) → `stock_movements`. What has been
  received of an order line is read from the receipts themselves. Editing, deleting or restoring a receipt changes the
  order's status at once (draft, partially received, received); a cancelled order stays cancelled.
* **Idempotency.** Saving an order is idempotent on its request key. A receipt's key comes from the order and the
  caller's key, so a retry returns the receipt already recorded. It never receives twice.
* **Limits.** A receipt cannot exceed what is outstanding. A line can never go below what has been received. Raising
  a line is the authorised way to receive more than was ordered (Owner or *Edit purchases* once partly received).
  A change made meanwhile by someone else is refused, not overwritten.
* **Edits after receipt.** These stay on `edit_purchase`. It moves stock by the difference only and records the old
  and new values in the audit (group E above).
* **Distinct batches.** Two receipts with different batch numbers or expiries create separate batches. They are never
  merged.
* **Expiry corrections.** 20270412's rule: when a batch's expiry is corrected and the product shows the old date, the
  product takes the new one, even if another batch on hand expires sooner. The batches keep their own dates and are
  listed soonest first. An earlier version of this migration moved the product to the earliest date on hand instead;
  it was dropped in favour of the live rule (CODE_AUDIT A162 limits).

### Security

No permission is widened. Receiving goes through `record_purchase`: creating a product needs *Add products*, prices
need *Edit prices*, and plan rules apply. Every member may save an order, as recording a purchase is. Changing or
cancelling one needs its author, the Owner or *Edit purchases*. `purchase_orders` is readable by members, with no
client writes. The cost on order lines is visible to members, exactly as purchase lines already are (CODE_AUDIT A25
follow-up).

### Tests

* `node scripts/db-tests/purchaseOrdersReceiving.pglite.mjs`: 109 checks on the production purchase chain with
  20270412's expiry triggers loaded from its file.
  * Drafts move no stock.
  * Full and partial receipts; retries.
  * More than outstanding is refused.
  * Separate batches and expiries; the product's expiry from each receipt (20270412's trigger, no second trigger).
  * Order status follows receipt edits, deletes and restores.
  * Permissions and other businesses.
  * Batch reads with and without cost access.
* Vitest: `purchaseOrders.test.js` (receive maths, edit checks, keys), `__tests__/Purchases.orders.test.jsx`
  (Save as draft, Awaiting delivery, Receive, Edit, Cancel) and `ProductMovementHistory.test.jsx` (batches panel).
