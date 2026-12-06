# Products disappearing from Inventory and POS: investigation (2026-12-06)

Status: **investigation complete; fix implemented in code 2026-12-06 (migration `carehub_20270302_merge_keeps_products` written, tested and applied 2026-12-06 as version 20261206171452); 17 wrongly merged products restored 2026-12-06 on the owner's instruction (see CODE_AUDIT A93, "Recovery"); direct stock writes restricted by carehub_20270303.** CODE_AUDIT item A93.

## 1. Report

A pharmacy (onboarded 2026-10-25, about 3,270 products, 4,500 sales) reported that products it had been selling,
barcodes included, could no longer be found in POS search or by scanning, and that it had to register at least one of
them again as a new product. Several products were affected.

## 2. Conclusion

The products were **deleted from `products`**. They were not hidden, filtered out, re-scoped to another business or
dropped by the client. Two routes removed them:

| Route | Products | When | Record left |
|---|---|---|---|
| Inventory › **Clean up duplicates** (`merge_duplicate_products`) run from the owner's account | 18 | 2026-11-30 05:29:32–05:29:38 UTC (one run, 14 groups) | Ledger `correction` movements only (`source_type = 'product_merge'`); no copy of the product |
| A plain `DELETE` on `products` (the pre-2026-10-30 client cleanup, or Inventory's pre-2026-11-10 single delete; still open through the API) | 18 | Between 2026-10-25 and an unknown date | **None**: only the product's opening-stock movement survives |

Of the 36 deleted products, 12 had been sold (77 sale lines between 2026-10-26 and 2026-11-28) and 5 had barcodes.
Between 2026-11-30 and 2026-12-05 the pharmacy re-registered 5 of the merged products as new products, all **without
their barcodes**, which matches the report.

### 2.1 Why the merge deleted different products

Until `adcd182` (2026-12-01 21:09 UTC, CODE_AUDIT A68) Inventory treated two products as duplicates when the name
**or** the generic name matched, and grouped transitively. Every brand of one generic was therefore a "duplicate".
The 30 Nov run merged, among others:

- three diclofenac products (two brands, two strengths, two barcodes) into a third brand;
- an amoxicillin syrup into an ampiclox product, and another ampiclox brand into a third product;
- a **fluconazole eye drop into an oral suspension** (different route of administration: a clinical risk if stock or
  sales are read from the merged product);
- cefixime, cefuroxime, ciprofloxacin, methyldopa, metronidazole and ramipril brands into other brands.

Only 1 or 2 of the 14 groups look like true duplicates. The A68 app fix stops the client from proposing such groups.
**The database function still accepts any group it is given.**

### 2.2 Why the merge is unrecoverable from the app

`merge_duplicate_products` (live; still keeps no copy and ignores barcodes, checked 2026-12-06):

1. **Hard-deletes** the duplicates and keeps no copy. Bulk delete keeps a restorable row in `deleted_products`
   (A17); the merge does not. The product's name, barcode, generic name, prices, expiry, shelf and settings are gone.
2. **Does not carry or check barcodes.** The duplicate's barcode is neither moved to the keeper nor treated as a
   reason to refuse, so a scan of the old barcode finds nothing.
3. **Trusts the client's grouping.** It checks authorisation, tenancy, batch tracking, services and shop listings,
   but nothing says the products are the same product (barcode, strength, form).
4. **Moves stock into the keeper.** The keepers now hold the merged products' units: one keeper shows 56 on hand of
   which 48 came from a different brand. Stock figures for the 14 keepers are wrong until counted.
5. **Writes nothing for a duplicate with zero stock**, so a merge of out-of-stock products leaves no trace at all.

What survives: `stock_movements` (the duplicate's id, units moved, the keeper, and `Merged from <name>` on the
keeper's side, so every merged product's **name** survives) and `sales.items` (each sale line is a full product
snapshot, so barcode, generic, category, price and expiry survive for products that were sold). Cost prices do not
survive (stripped from sale lines by carehub_20270227).

### 2.3 Plain DELETE still open (security)

`products` has one policy, `products of own business`, `FOR ALL` to `authenticated`. Any member of the business,
**in any role**, can `DELETE` products through the REST API. Nothing is recorded, nothing can be restored, and
`canDelete` (checked by `delete_products` and `merge_duplicate_products`) is bypassed. `Inventory.jsx` still falls
back to a plain delete when `delete_products` is unavailable, and `services/supabase.js` exports an unused
`deleteProduct`. There is no DELETE trigger on `products`.

### 2.4 Ruled out

| Hypothesis | Evidence |
|---|---|
| 1,000-row cap | Catalogue is offset-paged (`lib/pagedQuery.js`); 3,268 rows load |
| Stale offline copy | Used only when the server fails or answers empty (`productCatalog.js`), and flagged |
| POS search or barcode index | `productSearch.js` indexes every loaded product, out-of-stock included, for barcodes |
| Moved to another location or business | 0 of the sold products exist under another `business_id` |
| Bulk delete | `deleted_products` has 0 rows for this business |
| The second, `pending` business row with a similar name | 0 products, 0 sales |

### 2.5 Other businesses

Two other businesses ran a merge: one on 2026-11-23 (1 product) and one on 2026-12-01 at 13:05 UTC (2 products, about
8 hours **before** the A68 fix was committed). Their removed products have no surviving names, so whether they were
true duplicates cannot be established from the database. Their owners should be asked.

## 3. Fix (implemented and applied 2026-12-06)

What was built is described in
[Inventory-Duplicate-Merge.md, A93 section](../architecture/Inventory-Duplicate-Merge.md#2026-12-06-a-copy-an-undo-and-only-the-same-product-a93).
It follows the proposal below, with these differences:

- The copy is a new table, `merged_products` (not `deleted_products`), so a merge and a deletion each have their own
  undo and the copy can hold the repointed rows.
- The sameness check is the app's own rule in SQL (brand, generic, strength), not category: categories are free
  text a business sets, while the rule is the one the dialog already shows.
- Groups are unticked and each is ticked on its own; there is no extra per-group confirmation step.
- `deleted_products.product` (the full copy, with cost prices) was found readable by every member and is closed in
  the same migration.
- Undo does not list merges made before the migration (they have no copy); §3.3 still applies to the pharmacy.

The proposal, as written for review:


### 3.1 Database: `carehub_2027xxxx_merge_keeps_products` (new migration)

1. **Keep a copy.** Before deleting, write each duplicate's full row (and the ids of every row repointed) to a
   snapshot table (or `deleted_products` with a `merge_id` and `reason = 'merge'`), with the actor and time.
2. **Barcodes.** Refuse a group whose products carry different non-empty barcodes (`MERGE_BARCODE_CONFLICT`):
   a barcode identifies one pack, so two barcodes are two products. When only a duplicate has a barcode, copy it to
   the keeper.
3. **Server-side sameness check.** Refuse groups that differ in category, or (mirroring the A68 rule) in strength
   read from the name. The client rule stays; the database stops being the weaker check.
4. **Undo.** `restore_merged_products(p_business_id, p_merge_id)`: re-creates each duplicate under its **original
   id** (so `sales.items` and the ledger join again), repoints the recorded rows back, and moves units back through
   `apply_stock_change` only as far as the keeper still holds them.
5. **Close plain DELETE.** Split the `FOR ALL` policy so `DELETE` is no longer granted to `authenticated` (or add a
   DELETE policy that refuses), leaving `delete_products` (SECURITY DEFINER, restorable, `canDelete`) and the merge as
   the only paths. Remove the client fallback in `Inventory.jsx` and the unused `deleteProduct` in
   `services/supabase.js`.

**Security implications:** narrows access only (removes a delete path that bypassed `canDelete`); the merge keeps its
explicit authorisation; the snapshot table gets RLS by `current_business_ids()` and no client write grants. To check
before applying: no other client or function relies on plain DELETE (`grep`, and the live function bodies).

### 3.2 App

- Clean up dialog: show each group's barcodes, strength and form side by side; groups unticked by default; a
  per-group confirmation; a Merge history list with **Undo** (from 3.1.4).
- Tests: function tests on PGlite (barcode conflict refused, snapshot written, undo restores the original id and
  repointed rows, plain DELETE refused for every role); `Inventory` tests for the dialog. Each test must fail on the
  current code.

### 3.3 Data recovery for the affected pharmacy (owner approval and the pharmacy's confirmation)

1. Confirm with the pharmacy which of the 14 groups were true duplicates (likely 1–2).
2. For the others, re-create each product under its **original id** from the surviving data (name from the ledger;
   barcode, generic, category, price, unit and expiry from the last sale snapshot where it was sold). Cost prices must
   be re-entered.
3. Stock: do not move units back blindly (the keepers have sold since). Restore at 0 and have the pharmacy count the
   restored products and their keepers in Stock Validation, so every correction goes through the ledger.
4. The 5 re-registered products: once the originals are back, merge each re-registered copy **into the original**
   with the fixed function, so the sales history, the barcode and the new stock end up on one product.
5. The 18 products removed by plain DELETE cannot be rebuilt from the database (only their ids and opening stock
   survive). Only a database backup taken before their deletion could recover them; check the project's backup
   retention.

## 4. Reproducing the findings (read-only)

```sql
-- Products sold by a business that no longer exist (sales.items is a JSON string inside jsonb).
with lines as (
  select l from sales s,
    jsonb_array_elements(case when jsonb_typeof(s.items) = 'string' then (s.items #>> '{}')::jsonb else s.items end) l
  where s.business_id = :business_id)
select l->>'id' id, max(l->>'name') name, max(nullif(trim(l->>'barcode'), '')) barcode, count(*) lines
from lines left join products p on p.id::text = l->>'id'
where p.id is null group by 1;

-- Every product removed by a merge: the duplicate, its name, units moved and the keeper.
select o.product_id dup_id, replace(i.reason, 'Merged from ', '') dup_name, -o.quantity units, o.source_id keeper_id, o.created_at
from stock_movements o
left join stock_movements i on i.source_type = 'product_merge' and i.quantity > 0 and i.source_id = o.product_id::text
where o.business_id = :business_id and o.source_type = 'product_merge' and o.quantity < 0;

-- Products deleted with no merge record: an opening movement and no row.
select m.product_id, max(m.created_at) last_movement
from stock_movements m left join products p on p.id = m.product_id
where m.business_id = :business_id and p.id is null
group by 1 having not bool_or(m.source_type = 'product_merge');
```
