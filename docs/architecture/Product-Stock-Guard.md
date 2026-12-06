# Product stock guard: who may set stock

2026-12-06. Owner's instruction ("restrict the permissions") after CODE_AUDIT A93.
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
| Create a product at stock 0 (Record Purchase creates new products at 0, then receives through the ledger) | No |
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

## App

- Inventory › **Upload CSV** is shown only with Edit stock, like Add product (an upload sets opening stock).
- Product create, bulk create and update show the database's refusal sentence instead of "Supabase error (403): …".

## Not covered

- There is no "can add products" permission: creating products at stock 0 stays open to members, because staff
  record purchases of new products without Edit stock. Adding such a permission (and moving Record Purchase's product
  creation into a checked function) is the follow-up if product creation itself must be restricted.
- Stock Validation lets staff count stock through the ledger (recorded with a reason): by design.

## Security

Narrows access only; no grant or business policy is widened. The trigger function runs as the caller and is not
executable by API roles; `can_edit_stock` is SECURITY DEFINER with a pinned search path and takes the caller from the
login (authenticated only).

## Tests

- `apps/carefind/src/test/inventory/productStockGuard.db.test.js` (PGlite, 15 tests, over the live ledger snapshot and
  the live products policies): cashier and manager refused; unchanged stock and other edits pass; owner, Edit stock
  role and platform admin allowed; opening stock refused and stock 0 allowed; anon refused; the ledger and a definer
  function still change stock; Services; CareFind seller's own listing allowed, planting into a pharmacy and moving a
  listing into one refused; claimant allowed; grants. Six mutations each caught (no trigger, the old policy, no ledger
  exemption, no Service-leaving check, no Service exemption, the wrong permission).
- CareHub: `Inventory.states.test.jsx` (no Add product or Upload CSV without Edit stock), `repositories/index.test.js`
  (refusal sentences).
- Live probe after applying: recorded in the migration header.
