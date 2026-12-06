# Inventory: stock writes that no longer erase sales, and a safe duplicate merge

> Which products count as duplicates changed on 2026-12-01: brand name, generic name and strength together. See
> [Product-Duplicate-Detection.md](Product-Duplicate-Detection.md).
>
> **2026-12-06 (CODE_AUDIT A93):** the merge deleted different products with no copy (a pharmacy lost products,
> barcodes included). It now keeps a copy and can be undone, refuses different products and different barcodes, and
> plain DELETE on `products` is closed. See [the A93 section](#2026-12-06-a-copy-an-undo-and-only-the-same-product-a93)
> below. Migration applied 2026-12-06 as version 20261206171452.

2026-10-30. Client changes plus one applied database function
(`supabase/migrations/carehub_20261220_merge_duplicate_products.sql`).

## Why

Inventory's product list is loaded once and goes stale as POS sells. Several paths wrote `products.stock` back as an absolute value computed from that list, so every sale made since the list loaded was erased:

| Path | What it did | Now |
|---|---|---|
| Edit product | Always sent the form's stock, so changing only a price reset stock to the page load figure | Stock is sent only when the user changed it (a deliberate count correction) |
| "Update Existing Product" (Add Product with a name that exists) | Wrote `existing.stock + incoming.stock`, and changed prices for any role | Adds the units through the stock ledger (`receive_stock`, keyed to the warning); prices change only with `canEditPrice` |
| Clean up duplicates | Wrote the keeper's stock as the sum of the group's stale counts, then bulk deleted the rest | `merge_duplicate_products`, below |

**+ Stock** goes through the stock ledger (`receive_stock`, an `adjustment` keyed to the dialog, so pressing Add Stock again after a lost reply replays instead of adding twice; a product tracked by batch asks for its batch and expiry). It also: is shown only with `canEditStock` (as Add Product and the Edit form's stock field already were); is disabled while saving, because each press is a real increment and a double tap added twice; rejects decimals instead of truncating 2.5 to 2; stays open with the typed value when the save fails; reports the database's new stock level. Its "Note" field was never stored anywhere and was replaced by a pointer to Purchases.

The bulk delete in the duplicate cleanup was worse than the stale total. `ON DELETE CASCADE` silently removed the duplicate's product reviews, shop listing and stock count history, and a duplicate with stock batches, LPO lines or shop order lines (foreign keys without cascade) made the delete fail after the keeper's summed stock had already been written: stock counted twice and the duplicates left in place.

## The merge function

`merge_duplicate_products(p_business_id, p_keeper_id, p_duplicate_ids)`, one transaction per group:

1. Authorises the business owner (`is_business_owner`), or active staff whose custom role grants `canDelete`, the rule the app uses to show the button.
2. Locks the keeper and duplicates in id order; all must belong to the business.
3. Moves each duplicate's **current** stock (read under the lock) into the keeper through `apply_stock_change`, as two journalled `correction` movements per duplicate, so the stock ledger's rules apply. Positive stocks move first; a group whose total would be below zero is refused by the ledger and nothing in it changes (636 products live have negative stock from before the floor existed).
4. Repoints every reference to the keeper: stock batches, LPO lines, shop order lines, shop listing, out of stock requests, stock count items, transfer lines, reviews.
5. Deletes the duplicates.

Refused, with a reason shown per group (other groups still merge): a shop listing on more than one product in the group (listings carry orders and shopper alerts, so the owner chooses); batch tracked products (none live today); a service grouped with a stocked product. Reviews: a customer who reviewed two of the products keeps the most recent review (one review per customer per product). The ledger rows of a deleted duplicate stay under its id (append only); historical `sales.items` keep the ids they were sold under.

The dialog now names the product each group keeps and marks it "Kept"; the button is shown only with `canDelete`.

## Security

- `SECURITY DEFINER`, pinned `search_path = public, pg_temp`, EXECUTE for `authenticated` only (revoked from PUBLIC and anon). Definer is required: under `SECURITY INVOKER` the owner cannot UPDATE a customer's review or a shop order line, the repoint would match nothing, and the delete's cascade would remove them, the data loss being fixed. Authorisation is therefore explicit and every statement is scoped to `p_business_id`. `auth.uid()`/`auth.email()` still identify the caller, so ledger rows record who merged.
- Advisors after applying: exactly one new finding, `authenticated_security_definer_function_executable` for this function, which is the intended design. No anon or search path finding.
- `productRepository.deleteBulk` had no callers left and was removed.

## Verification

- Scratch Postgres 16 with production's ledger, authorisation and guard functions copied verbatim, RLS on every table: 36 checks (stale sale preserved, ledger rows and actor, every repoint, review rule, cross tenant owner refused, Manager refused, custom role allowed, deactivated staff refused, smuggled foreign product refused, negative totals refused and rolled back, listing conflict, batch tracked, services, retry, grants). Three mutations each caught (invoker instead of definer, ordering, custom role branch).
- Production, inside a `DO` block that raised at the end so everything rolled back, on a test business: another business's owner refused; the owner's merge gave 15 from current stock (stale total 18), four ledger rows, batch and out of stock request repointed; anon cannot execute. Zero residue afterwards. Then applied as `carehub_20261220_merge_duplicate_products` (version 20261030090338); live body md5 matches the file.
- Client: `apps/carehub/src/modules/inventory/Inventory.stock.test.jsx` (12 tests) and `repositories/index.test.js`; mutation checked. Real Chromium run of the cleanup dialog and merge.

## 2026-12-06: a copy, an undo, and only the same product (A93)

`supabase/migrations/carehub_20270302_merge_keeps_products.sql`. **Status: applied 2026-12-06 as version 20261206171452** with the owner's go-ahead; live probe and advisors in the migration header.
Investigation: [docs/audits/2026-12-06-products-disappearing-after-duplicate-merge.md](../audits/2026-12-06-products-disappearing-after-duplicate-merge.md).

### What went wrong

On 2026-11-30 a pharmacy ran Clean up duplicates with the pre-A68 grouping (name **or** generic name): 14 groups, 18
products deleted, among them different brands, strengths and forms. The function trusted the client's groups, kept no
copy, ignored barcodes and recorded nothing for a duplicate without stock. Another 18 products had gone by a plain
`DELETE`, which RLS (`FOR ALL`) allowed to any member, whatever their role.

### Database

| Part | What it does |
|---|---|
| `product_identity(name, generic)` and helpers | The app's duplicate rule (`lib/productMatches.js`) in SQL: brand, generic and strength. Not callable from the API. Kept in step by a parity test over about 40 names. |
| `merge_duplicate_products` (replaced) | Same authorisation, locks and refusals as before, plus: **`MERGE_NOT_SAME`** when a duplicate's brand or strength differs from the kept product's, or the group has more than one generic name (a blank generic does not decide); **`MERGE_BARCODE_CONFLICT`** when the group carries more than one barcode. When only a duplicate has a barcode, the kept product takes it (`barcode_set`). Before deleting, writes a full copy of every duplicate to `merged_products`, with the ids of every row it repointed and the reviews it removed. Stock still moves through `apply_stock_change`, now keyed per merge (`merge:<merge_id>:<product>:out/in`), so a product merged again after an undo moves again. Audit: `inventory.products_merged`. Returns `merge_id`. |
| `merged_products` | One row per merged product. RLS: members of the business (or platform admins) read it; no client writes. Column grants leave out `product` (the full copy, with its cost price) and the repoint records. |
| `restore_merged_products(business, merge_id)` | Undo. Same people as merging. Puts each product back under its **original id** (sales lines and ledger rows join again) at stock 0, repoints the recorded rows back where they still point at the kept product, re-inserts removed reviews, then moves units back through the ledger as far as the kept product still holds them (the rest is reported as `units_not_returned`, never forced below zero). Restores the kept product's previous barcode if the merge set it. Writes only the columns the copy holds (others take table defaults); a copy without a selling price comes back without stock (`units_unpriced`), so it cannot be sold at no price. Respects the plan's product limit; skips products already back. Audit: `inventory.merge_restored`. Refusals: `MERGE_NOT_ALLOWED`, `RESTORE_NOT_FOUND`. |
| Plain DELETE | `revoke delete, truncate on products from anon, authenticated`. Products are removed only by `delete_products` (restorable, `canDelete`) and the merge. |
| `deleted_products` | Column grants now leave out `product` (the copy with `cost_price`): on 2026-12-06 any member could read 584 costs across 4 businesses through it, bypassing [Cost-Price-Access.md](Cost-Price-Access.md). |

### App

- **Clean up duplicates:** every group is **unticked**; the owner ticks the groups to merge ("Merge N groups"). Each
  product shows its strength (as the rule reads it) and barcode. A group with different barcodes cannot be ticked and
  says why ("Different barcodes: these are different products and cannot be merged."). Pure logic in
  `modules/inventory/mergeReview.js`.
- **Recently merged** (toolbar, with `canDelete`): one line per merge with the products, barcodes and units moved,
  and **Undo merge**. Loading, error (retry), empty and "not installed yet" states; result as a status message,
  refusal as an alert. `components/RecentlyMergedModal.jsx`.
- The plain-delete fallback in `Inventory.jsx` and the unused `deleteProduct` / `deleteProductsBulk` in
  `services/supabase.js` are gone. Where `delete_products` is missing (an out-of-date database) a delete now says
  "Deleting products needs the latest CareHub update" instead of falling back.
- `productMatches.js`: `tablet` is tried before `tab` in a strength's "per" part ("20 mg/tablet" left "let" in the
  brand); found by the SQL parity test.

### Security

Narrows access only. Plain DELETE and TRUNCATE are withdrawn from the API roles (they bypassed `canDelete` and left
no record). The two functions are `SECURITY DEFINER` (the repoint and restore must reach customers' reviews and order
lines), `search_path = public, pg_temp`, authorise the caller first, act on one business, and are executable by
`authenticated` only. The copies hold cost prices, so the copy column is not granted to API roles in either table.

### Not covered

- Merges made **before** this migration had no copy. For the affected pharmacy the 2026-11-30 merge was rebuilt into
  `merged_products` from the ledger and sale records and 17 products were restored on 2026-12-06 (CODE_AUDIT A93,
  "Recovery"); it now shows in its Recently merged. Other businesses' earlier merges are not rebuilt.
- Products re-registered under a slightly different name ("Curefenac 50" vs "Curefenac 50mg") are refused by
  `MERGE_NOT_SAME` until one is renamed: the rule reads strength from the name.
- Products removed by plain DELETE before this change can only come back from a database backup.

### Tests and test plan

- `apps/carefind/src/test/inventory/mergeKeepsProducts.db.test.js` (PGlite, 57 tests, over the live ledger snapshot,
  the migrations replaced, and the live foreign keys): SQL/JS parity; refusals (the 2026-11-30 pairs: different brands,
  Ramipril into Ramitace, strengths, generics, barcodes, another business); the copy, repoint records, barcode carried,
  audit and ledger keys; undo restores ids, rows, reviews, barcode, prices and stock; undo shortfall; merge again after
  undo; plan limit; partial copy; who may merge and undo; plain DELETE and TRUNCATE refused for every role while
  `delete_products` works; column privileges. Mutations each caught: no brand check, no strength check, the old
  ledger key, no barcode check, no revoke.
- CareHub: `mergeReview.test.js`, `repositories/index.test.js`, `Inventory.stock.test.jsx` (unticked by default,
  strength and barcode shown, conflict group disabled, barcode carried, Recently merged list, Undo and reload, refused
  undo as an alert, empty state, hidden without `canDelete`), `Inventory.bulk.test.jsx` (no plain-delete fallback).
- Live probe after applying (2026-12-06, rolled back): refusals for strength, barcode, plain DELETE, the
  `deleted_products` copy and a cashier's undo; a true duplicate merged and undone with stock, price and cost back;
  audit rows written. Remaining manual check in the browser: on a test business, merge two copies of one product with stock and a barcode on one; check
  the barcode, stock and Recently merged; Undo; check both products, stock and POS search by barcode. Try a group with
  two barcodes (refused) and a cashier's account (no button; API refused). `DELETE /rest/v1/products?id=eq.<id>` with a
  member's token must return 401/403. Run the advisors: no new finding expected beyond the two definer functions.
