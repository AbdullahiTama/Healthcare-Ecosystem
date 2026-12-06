# Product stock guard: who may set stock, and who may add products

2026-12-06. Owner's instruction ("restrict the permissions") after CODE_AUDIT A93. "Add products" (below) followed
the same day ("add the can add products permission"), migration `carehub_20270304_add_products_permission`,
**applied 2026-12-06** (version 20261206230959).
Migration `supabase/migrations/carehub_20270303_product_stock_guard.sql`, **applied 2026-12-06** (version
20261206213725). Same design as the price guard ([Pharmacy-Feedback-2026-12.md](Pharmacy-Feedback-2026-12.md),
`carehub_20270224`).

## Why

The policy `products of own business` is `FOR ALL`: every member of a business, in any role, could update any column
of its products and create products. The app hid the stock field and Add product from staff without **Edit stock**
(`canEditStock`), but a direct API request could set any product's stock to any number, or create a product with
opening stock, outside the stock ledger (no movement, no reason) and without the permission. Inventory › Upload had
no permission check at all.

Found on the way: the CareFind policies `products insertable by owner or approved claimant` and `products updatable
by owner or approved claimant` accepted `owner_id = me` with **any** `business_id`, so any signed-in person could add a
product (with stock) to any pharmacy's catalogue, or move their own listing into one. CareFind sets `owner_id` only on
a person's own listing, which never has a business (live: 6 such rows, none with a business).

## Rule

`guard_product_stock`, `BEFORE INSERT OR UPDATE OF stock, category ON products`, for requests made as an API role:

| Write | Needs Edit stock? |
|---|---|
| Change a product's stock directly | Yes |
| Create a product with opening stock (Add product, Upload CSV) | Yes |
| Create a product at stock 0 (Record Purchase creates new products at 0, then receives through the ledger) | No (needs Add products, below) |
| Edit or create a Service (its stock is a placeholder: the app writes 999) | No |
| Turn a Service into a stocked product while it carries 999 | Yes |
| Any edit that leaves stock as it was | No |

Allowed for: the owner, a role with `canEditStock` (`can_edit_stock(business)`), a platform admin, a person's own
CareFind listing, an approved CareFind claimant of the business. Refused with `STOCK_FORBIDDEN` (42501) and a sentence
the app shows as is (`translateProductWriteError`).

Not checked here, because each runs through a function with its own rules: the stock ledger (`apply_stock_change`:
+ Stock, Purchases receiving), POS sales and refunds, Stock Validation, transfers, merges and restores (SECURITY
DEFINER). The two retired functions that wrote stock outside the ledger (`increment_product_stock`,
`apply_sale_stock_movement`; no caller in the apps) now need Edit stock like a direct write.

The CareFind policies now require `business_id IS NULL` for the `owner_id` route; the claimant route is unchanged.

## Add products (carehub_20270304)

A role switch, **Add products** (`canAddProducts`), on the Staff page. Creating a product needs it, in the database:

- `can_add_products(business)`: the owner (or a staff member whose role is Owner), a platform admin, or an active
  staff member whose role grants it. A custom role (a `roles` row) uses its `canAddProducts`; a role saved without
  the key (before the switch, or by an older app) gets what it could do before: Edit stock, or Purchases in its pages.
  The app reads it the same way (`defaultCanAddProducts`, `buildCustomPerms`, and the Staff role editor, so opening
  and saving an old role keeps its value). Preset roles without a role row: Owner and Manager (the presets that
  record purchases).
- `guard_product_create`, `BEFORE INSERT ON products`, for requests made as an API role: allowed for
  `can_add_products`, a platform admin, a person's own CareFind listing and an approved claimant; refused with
  `PRODUCT_CREATE_FORBIDDEN` (42501) and a sentence naming the product.
- `edit_purchase` runs as its owner and adds a product for a line that matches none, so it got its own check before
  that insert (a sentence naming the line, shown by Edit Purchase). Only that step changed: the migration patches the
  live function in place and refuses to run unless the step is found exactly once.
- The 22 existing custom roles got the key written with the value they had (20 on, 2 off).
- Opening stock still also needs Edit stock: with Add products only, Add product creates the product at 0 (the stock
  field is read-only) and Upload CSV is not offered.

Who lost it on 2026-12-06: 9 active staff with preset roles other than Owner and Manager (Pharmacist, Cashier, Nurse
and others) and one custom role with no permissions. None of them had Add product or Purchases in the app.

Not checked by this rule, by design: receiving a branch transfer (the sent product is added at the receiving branch),
Recently deleted and Recently merged restores (products that existed), representative accounts. Each runs as its
owner with its own caller checks. Master Catalog's carry to a branch runs as the caller and is checked.

## App

- Inventory: **Add product** needs Add products; **Upload CSV** needs Add products and Edit stock (an upload sets
  opening stock). "Update existing product" from the duplicate warning adds units only with Edit stock.
- Record Purchase: without Add products, a line naming an item not in Inventory is named before anything is saved
  (the purchase is saved first and products created after, so this check is what prevents a half-recorded purchase).
  Purchase upload marks those purchases as needing fixing.
- Staff: the Add products switch; Edit stock's description now says what it covers.
- Product create, bulk create and update show the database's refusal sentence instead of "Supabase error (403): …"
  (`STOCK_FORBIDDEN`, `PRICE_FORBIDDEN`, `PRODUCT_CREATE_FORBIDDEN`).

## Not covered

- Stock Validation lets staff count stock through the ledger (recorded with a reason): by design.
- Edit Purchase has no check before saving for lines that would add a product; the server refuses with a sentence
  naming the line, and nothing is saved.

## Security

Narrows access only; no grant or business policy is widened. The trigger functions run as the caller and are not
executable by API roles; `can_edit_stock` and `can_add_products` are SECURITY DEFINER with a pinned search path and
take the caller from the login (authenticated only). The `edit_purchase` patch keeps its owner, search path and
grants; its body differs from the previous one only by the inserted check (verified by md5 after applying).

## Tests

- `apps/carefind/src/test/inventory/productStockGuard.db.test.js` (PGlite, 15 tests, over the live ledger snapshot and
  the live products policies): cashier and manager refused; unchanged stock and other edits pass; owner, Edit stock
  role and platform admin allowed; opening stock refused and stock 0 allowed; anon refused; the ledger and a definer
  function still change stock; Services; CareFind seller's own listing allowed, planting into a pharmacy and moving a
  listing into one refused; claimant allowed; grants. Six mutations each caught (no trigger, the old policy, no ledger
  exemption, no Service-leaving check, no Service exemption, the wrong permission).
- `apps/carefind/src/test/inventory/addProductsPermission.db.test.js` (PGlite, 19 tests): owner, staff Owner and
  admin allowed; a custom role follows its switch, even against Edit stock; preset Manager allowed, Pharmacist and
  Cashier refused; an inactive staff row does not count; outsider and anon refused; edits unaffected; the backfill and
  the default for a role without the key; CareFind seller and claimant allowed; a definer function not checked;
  edit_purchase refuses a new line without the permission and allows a known product, the patch runs once and keeps
  its grants, and refuses an unexpected edit_purchase; grants. Nine mutations: eight caught, one equivalent.
- CareHub: `Inventory.states.test.jsx` and `Inventory.stock.test.jsx` (Add product and Upload CSV gates, product at
  0 without Edit stock, no units from Update existing product), `Purchases.test.jsx` (new item named and nothing
  saved, restock still saves, the switch lets a non-owner add), `purchaseImport.test.js`, `permissions.test.js`
  (defaults and presets), `roleTemplates.test.js`, `Staff.roles.test.jsx` (old roles keep their value),
  `repositories/index.test.js` (refusal sentences).
- Live probe after applying: recorded in the migration header.
