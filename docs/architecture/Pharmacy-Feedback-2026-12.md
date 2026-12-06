# Pharmacy feedback, December 2026: prices in counts and purchase edits, own categories, reorder level, Inventory layout

2026-12-01. CODE_AUDIT A64. Six changes asked for by a pharmacy using CareHub, each verified against the code and the
live database (project `szdybxmgmhndoytqanfb`) before it was changed.

| # | Request | Cause found | Change | Database |
|---|---|---|---|---|
| 1 | Edit selling and cost price in Stock Validation | The count saved quantity and expiry only | Price fields on each counted line | `carehub_20270221_stock_count_prices` |
| 2 | Create own product categories | The pickers offered a fixed list (`PRODUCT_CATS`); the purchase upload turned any other category into "Other" | "Create new category" in Inventory and Purchases; the business's list is kept | `carehub_20270222_business_product_categories` |
| 3 | Reorder point: keep 0, default 1 | Every screen read `reorder_level \|\| 5` and saved `parseInt(x) \|\| 5`, so 0 became 5 | One rule, `lib/reorderLevel.js` | same migration (column default 5 → 1) |
| 4 | Inventory: search first | Six stat cards, the full "running low" list and one chip per category came before the search box | Search first; summary and filters collapsible | none |
| 5 | Edit / Delete off-screen on laptops | 14 columns; Actions was the last | 9 columns; Actions pinned to the right edge | none |
| 6 | Edit selling and cost price when editing a purchase | Edit Purchase locked selling prices and the function ignored them | Prices editable (with "Edit prices"); set on the product | `carehub_20270223_purchase_edit_prices` |

## 1. Prices in a stock count

**Screen** (`StockValidation.jsx`): each counted line shows **Selling price (₦)** and, for roles allowed to see costs,
**Cost price (₦)**, filled with the product's current values. A changed value shows "Was ₦1,200" and tints the line;
the summary counts **Prices updated**. A line whose only change is a price is saved. Without "Edit prices" the selling
price is read-only with the reason; without "See cost prices" there is no cost field (the product rows carry no cost,
see [Cost-Price-Access.md](Cost-Price-Access.md)). An amount that is not 0 or more with up to two decimals is refused
before saving, naming the product. Stock History shows the selling price after the count with "was …" and "Cost price
updated" (no cost value).

**Database** (`save_stock_validation_session`, new argument `p_apply_prices`):

- Lines may carry `new_price` and `new_cost_price`. They are applied only when `p_apply_prices` is true, in the same
  transaction as the line's quantity and expiry. A value equal to the current one is not a change.
- `can_edit_prices(business)`: the app's "Edit prices" rule (Owner of the business or a parent, staff with role Owner,
  custom role with `canEditPrice`; a platform admin). A price change without it is refused (`PRICE_FORBIDDEN`); a cost
  change also needs `can_view_cost_price`.
- History: `previous_price`, `new_price` and `cost_price_changed` (a flag only: the history is readable by every member
  of the business, cost values are not).
- Why a flag instead of just new keys: the old function ignores unknown keys, so an app deployed before the migration
  would save the count without its prices and say it succeeded. The app sends `p_apply_prices` only when a line changes
  a price; against the old function that call fails (function not found), nothing is saved, and the screen says price
  changes become available once the database update is applied. Counts without price changes work before and after.

## 2. A business's own categories

**Screens:** the category picker in Inventory ▸ Add / Edit product and on a new product's line in Record / Edit
Purchase (`components/CategoryField.jsx`) offers, without duplicates (case ignored): the standard list, the categories
the business created, and the categories its products already use (uploads bring their own, for example BLOOD TONICS).
The last option is **+ Create new category…**: a name field (1–60 characters) with Add category / Cancel. The new
category is saved to the business's list and selected. A name that already exists in any capitalisation selects the
existing one ("already exists, so it was selected"). If saving fails the name stays to try again. Bulk edit's category
field offers the same list. The purchase upload keeps a file's category for a new product (it used to become "Other"),
taking an existing spelling when one matches.

**Database:** `business_product_categories (business_id, name, created_by, created_at)`, unique per business ignoring
case. Members of the business (and platform admins) read and add; nobody updates or deletes through the API; anon has
no access; `created_by` must be the caller. Before the migration, the picker offers the standard list and the
products' categories, and a created category is used for the product being saved ("will be saved with this product").

**CareFind:** a custom category behaves like the categories uploads already bring: `category_code_for` maps it to
`medicines_other` and `rx_status_for` to `pharmacy_only`. Nothing becomes more visible than with a standard category.

## 3. Reorder level

`lib/reorderLevel.js` is the one rule, used by Inventory (list, filter, figures, form, upload, export), the POS (cards,
low-stock filter, out-of-stock list), the dashboard and the product card:

- `reorderLevelOf(p)`: the stored whole number, 0 included; 1 when nothing is stored.
- `parseReorderLevel(input)`: blank → 1, a whole number ≥ 0 kept, anything else refused (the form says so).
- `isLowStock(p)`: stock above 0 and at or under the level; never for services. A level of 0 turns the alert off
  (the product shows "Out of stock" at 0).

New products created by Record Purchase, an upload with a blank column, or the database (column default, an edit that
creates a product) get 1. **Existing products are not changed** (live 2026-12-01: 15,323 products, 10,116 at 5, none at
0 because 0 could never be saved; a stored 5 cannot be told apart from a chosen 5). Owners who want 0 or another level
set it per product or with Bulk edit ▸ Reorder level. CareFind's "Low stock" badge already used the stored level.

## 4. Inventory opens on search

> **Superseded in part (2026-12-06, [Inventory-Stock-Position.md](Inventory-Stock-Position.md)):** the search box still
> comes first, but the six figures are now always visible under it (no "Show summary"), and the Stock and Expiry selects
> and the "running low · out of stock" line are replaced by four stock alerts under Filters. The text below describes the
> 2026-12-01 layout.

`components/InventorySearchBar.jsx` and `components/InventorySummary.jsx`:

- The search box is the first thing under the title. On a computer (`pointer: fine`) the cursor is placed in it; on a
  phone it is not (focus would open the keyboard over the list). A clear button appears once something is typed.
- **Filters** (closed by default) holds Category, Stock and Expiry as three selects. Applied filters show as removable
  chips under the search box, also when they came from a link (`?stock=low`, `?expiry=expiring`).
- One summary line: "60 products · 14 running low · 9 out of stock"; the two counts filter the list. **Show summary**
  opens the six figures and the low-stock names (the first 8, then "View N more", and "Show only these in the list").
  Whether it was left open is remembered per browser (`localStorage`, optional; the page works without it).

## 5. Laptop and desktop fit

- Inventory has 9 columns instead of 14: generic name and shelf under the product name, wholesale under the retail
  price, margin under the cost, the status badge under the stock figure. "Del" is now "Delete" (with the product's
  name for screen readers).
- The shared `DataTable` (`packages/design-system`) pins the **Actions** column to the right edge (`position: sticky`)
  with the row's own tint, so Edit / Delete stay in view on any wide table, in CareHub and CareFind alike.
- Phones keep the card list (unchanged).

Measured in Chromium (Playwright) with 60 products: at 1366×768, 1280×720, iPad (810 wide) and iPhone 13 (390 wide)
the page has no horizontal overflow and the first row's Delete button is fully inside the viewport.

## 6. Prices when editing a purchase

**Screen** (`EditPurchase.jsx`, `PurchaseForm.jsx`): for roles with "Edit prices" the retail and wholesale price of each
line are editable (wholesale is now shown in an edit too). Lines open with the **product's current prices**, so the
screen shows what Inventory and the POS sell at. Only lines whose price the person changed are marked (`apply_price`);
the toast says which products' selling and cost prices were updated, and when a cost was kept. Without "Edit prices"
the fields are read-only, as when recording.

**Database** (`edit_purchase`, new argument `p_apply_prices`):

- With it, the caller needs `can_edit_prices` (else the edit is refused). Each marked line sets its product's retail
  price (blank → 0, as in Inventory) and wholesale price (blank → none). Unmarked lines never move a price.
- A unit cost changed in the edit becomes the product's cost, unless another purchase has received the product since
  (that newer cost is kept, and reported as `cost_kept`). This applies to every edit; before, the cost moved only when
  the product's cost still equalled the old line cost.
- Lines keep `wholesale` (A50 follow-up 2); a product created by an edit gets its wholesale price and reorder level 1.
- Result and audit row: `prices` (selling before/after; cost set or kept).
- Returned `products` carry `cost_price` only for callers allowed to see costs. Before, anyone with "Edit purchases"
  got the cost of every product in the purchase (the function runs as its owner, so the column guard did not apply).
- `bulk_edit_purchases` calls `edit_purchase` with 11 positional arguments; the new 12th has a default, and the test
  proves bulk edit still works after the old signature is dropped.

## Security implications

- **Narrower, not wider.** Members of a business could already update `products.price` and `cost_price` directly under
  the "products of own business" policy. The new paths check "Edit prices" (and "See cost prices" for a count's cost)
  in the database, with the caller taken from the login.
- **Cost exposure closed:** `edit_purchase`'s returned products (above). Count history and audit rows never hold cost
  values.
- New table `business_product_categories`: tenant-scoped RLS, SELECT/INSERT only, no anon.
- `can_edit_prices` is SECURITY DEFINER with a pinned `search_path`, answers only for a business the caller belongs to,
  executable by `authenticated` only.
- Direct price writes are now checked in the database too: see the next section.

## Price writes in the database (carehub_20270224)

Applied 2026-12-01 (version 20261201222407), probed live; evidence in the migration header.

Before this, the policy "products of own business" let any member change `price`, `wholesale_price` and `cost_price`
with a direct API request; only the screens hid the fields. Now:

- **`guard_product_prices`** (BEFORE UPDATE OF price, wholesale_price, cost_price on `products`): a change made as an
  API role needs "Edit prices" (`can_edit_prices`), and a cost change also "See cost prices". Exempt: platform admins,
  the product's `owner_id`, and approved CareFind claimants of the business (they manage the listing as its owner).
  A value sent unchanged is not a change; inserts are not checked (staff may price a product they add, by design).
  Functions that run as their owner (stock counts, `edit_purchase`, the stock ledger, catalogue fixes) check the
  caller themselves and are not affected. `carry_master_items` and `push_master_product` run as the caller, so a
  location price they change now needs "Edit prices" as well.
- **Recording a purchase** sets the product's cost through `set_product_cost_from_purchase(purchase, product, cost)`:
  allowed for a member of the business only when that purchase was recorded in the last day and has a line for that
  product at that cost. Older costs are corrected with Edit purchase. If the cost cannot be set, the stock is still
  received and the toast names the product. Against a database without the function, the app writes the cost
  directly as before.
- **Inventory ▸ Edit** by staff without "Edit prices" no longer sends prices (the fields are read-only). Before, a page
  loaded before the Owner repriced would put the old price back on save.

Tests: `scripts/db-tests/productPriceGuard.pglite.mjs` (32: direct writes refused for Cashier and preset Manager,
unchanged values pass, Owner / "Edit prices" / claimant allowed, cost needs "See cost prices", ledger sale and
`edit_purchase` still work for staff, purchase cost path including refusals, grants), `purchaseWholesalePrices.test.js`,
`Purchases.test.jsx`, `Purchases.importExport.test.jsx`, `Inventory.stock.test.jsx`.

## Release order

**Done 2026-12-01 (owner approval):** the three migrations were applied in order (versions 20261201200706,
20261201201449, 20261201201732), checked against the files by md5 and probed live in rolled-back blocks (evidence in
each header), then the app was pushed to `main`.

1. Apply `carehub_20270221`, then `carehub_20270222`, then `carehub_20270223` (223 needs 221's `can_edit_prices`).
   Probe each in a rolled-back block as the Owner and as a Cashier.
2. Deploy the app (a push to `main`).

The app may also go first: counts and purchase edits **without** price changes work against the old functions;
with price changes the screens refuse and say the update is pending (nothing is saved); categories fall back to the
standard and in-use lists; reorder level, layout and desktop fit need no database change.

Rollback: each migration header has its own. App rollback is a revert of the commit.

## Tests

| What | Where |
|---|---|
| Count prices: Owner, custom roles with/without cost permission, Cashier and preset Manager refused, unchanged values not refused, old 7-argument call, services, invalid amounts, other business, idempotency, grants, history read-only | `apps/carefind/src/test/stock-count/stockCountPrices.db.test.js` (15, PGlite) |
| Categories table: members read/add own only, branch, duplicates ignoring case, forged `created_by`, bad names, no update/delete/anon, reorder default 1 and 0 kept, re-run | `apps/carefind/src/test/inventory/businessProductCategories.db.test.js` (9) |
| Purchase edit prices: old call untouched, apply_price lines only, before/after, audit, wholesale kept/cleared, permissions, cost stripping, later-purchase cost kept, created product, bulk edit still works, grants, re-run | `scripts/db-tests/purchaseEditPrices.pglite.mjs` (34; run with `@electric-sql/pglite` resolvable, e.g. from `apps/carefind`) |
| Stock Validation prices (screen, payload, refusals, before the update, history) | `apps/carehub/src/modules/stock-management/StockValidation.prices.test.jsx` (13) |
| Categories (list, repository, Create new category, duplicates, failure) | `apps/carehub/src/modules/inventory/productCategories.test.jsx`, `Inventory.stock.test.jsx` |
| Reorder level rule, stats, upload, export, Inventory form | `apps/carehub/src/lib/reorderLevel.test.js`, `Inventory.stock.test.jsx`, `inventoryStats.test.js`, `csvImport.test.js` |
| Inventory layout and desktop fit | `apps/carehub/src/modules/inventory/Inventory.layout.test.jsx` (8) |
| Edit Purchase prices | `apps/carehub/src/modules/purchases/__tests__/EditPurchase.test.jsx` |

## Manual test plan (phone, tablet, laptop)

Sign in as the Owner, then as a Cashier and as a role with "Edit prices" but not "See cost prices".

1. Stock Validation: add a product, change only the selling price ▸ Save ▸ summary "Prices updated 1" ▸ Inventory and
   POS show the new price ▸ Stock History ▸ View Details shows "was …". Change the cost too: "Cost price updated".
   As the Cashier: the price is read-only, no cost field.
2. Inventory ▸ Add product ▸ Category ▸ Create new category ▸ "Blood tonics" ▸ Add ▸ save the product. Open Add product
   again: "Blood tonics" is in the list. Type "blood TONICS": the existing one is selected. Record Purchase with a new
   product: the same list and option.
3. Edit a product's reorder level to 0 ▸ save ▸ reopen: 0. It no longer shows as low stock. A new product with the
   field blank gets 1.
4. Open Inventory on a laptop: the cursor is in the search box; the summary is one line; Filters and Show summary open
   and close. On a phone: search on the first screen, no keyboard pops up.
5. At 1280 and 1366 wide (and a tablet): Edit and Delete are visible on every row without scrolling sideways. Shrink
   the window: the Actions column stays at the right edge while the table scrolls under it.
6. Purchases ▸ Edit a purchase: change a line's retail and wholesale price ▸ Save ▸ toast "Selling price updated: …" ▸
   Inventory shows the new prices. Change a unit cost: the product's cost follows, unless a later purchase of it exists
   ("Cost kept for …"). As a role without "Edit prices": prices read-only.
