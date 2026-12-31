# Faizal Pharmacy feedback (December 2026): audit and plan

Eight requirements from the Faizal Pharmacy developer update. This page records what was found in the source and in the live
database catalogue (read only) before any code was written, and what was decided. `planning/ROADMAP.md`, which the engineering
rules ask for, does not exist in the repository.

## 1. Architecture as it is

| Area | Finding |
|---|---|
| Frontend | `apps/carehub`: React 18, Vite 7, react-router 7, TanStack Query, vitest. Routes and guards in `pages/dashboard/BusinessDashboard.jsx`; the module registry in `lib/permissions.js`. Shared components in `packages/design-system`. |
| Backend | Supabase Postgres 17 through PostgREST (`sbFetch`). There is no application server in between: row level security (RLS), triggers and `SECURITY DEFINER` functions **are** the backend. Vercel functions (`apps/carehub/api`) cover e-mail, payments and invitations only. |
| Tenancy | Every business table has `business_id`; policies compare it with `current_business_ids()`. |
| Roles | `staff.role` names a preset (`ROLES`) or a row of `roles` (`permissions` jsonb, edited in Staff › Roles). The database reads the same jsonb, one function per right (`can_edit_prices`, `can_edit_purchases`, …). The Owner always has everything. |
| Permission refresh | `useAccountRefresh` re-reads the account and roles when the person returns to the app; the database reads the role on every request. |
| Stock | `apply_stock_change()` is the one writer: it locks the product, refuses to go below zero, writes `stock_movements` (append only) and is idempotent by key. |
| Internal transfers | `modules/transfers`, `stock_transfers`, `send/receive/cancel_stock_transfer`. Between locations of one business only. Untouched by this work. |
| Audit | `audit_log`, written only by definer functions. |

## 2. The eight requirements: what existed, what was wrong

| # | Existing | Limitation found |
|---|---|---|
| 1 Blind Sales | Sales & Accounts opens from the till for anyone with POS. "View reports" decides whether a person sees everyone's sales. | A screen rule only. Any staff member could read all sales, payments and shifts of the business through the API. |
| 2 Purchase width | `Purchases.jsx` and `EditPurchase.jsx` use a 700 px dialog. | All line fields share equal columns of 110 px, so names and prices are cut. |
| 3 Pricing | New products get cost + 50%, rounded **up** to the naira, hard-coded in the app and in `record_purchase`, `edit_purchase`, `sync_purchase_inventory`. Wholesale is never calculated. | No business setting, no bulk update, no price history. `products.price_source` means "master or branch catalogue", so it cannot mark a manual price. |
| 4 Validation order | The worksheet is React state, appended at the end. | A refresh loses the whole count. |
| 5 Validation filters | Search and category buttons, always open. Inventory already has the filter rules (`inventoryFilters.js`). | No stock or date filters. |
| 6 Row menu | Four buttons on each row. `ActionMenu` exists in the design system. | Its list is positioned inside its parent, so a scrolling table would cut it off. |
| 7 Consignment | None. | |
| 8 Notifications | One category, "Inventory & Expiry". The bell loads the latest 50 of everything and counts those. | High-volume stock alerts push expiry alerts out of the 50, so counts were wrong as well as mixed. |

## 3. Decisions

1. **Blind Sales is a restriction**, so it is not a `PLATFORM_FLAGS` right (the Owner holds all of those). Enforced by *restrictive*
   RLS policies, which narrow every existing and future permissive policy.
2. **Rounding is unchanged**: calculated prices are rounded up to the naira, everywhere, by one database function and one JS function.
   Until a business sets its own percentages, retail stays at 50% and wholesale is not calculated, exactly as today.
3. **Price origin is persisted** per product and tier, set by a trigger whoever writes the price. Prices older than the change are
   `unknown` and are shown as such; the option to protect customised prices protects them too, because nobody can say they were automatic.
4. **Bulk price update is one database transaction** computed by the server, tied to the preview by a fingerprint and to the
   confirmation by a request key. 3,341 products is the largest business today; one statement handles that, so there is no background job.
5. **Stock Validation** is fixed where the order is decided: the worksheet. It is kept on the device per business and person, so it
   survives a refresh. Saved sessions keep their order.
6. **External transfers** have their own tables and functions. Stock leaves through `apply_stock_change`; nothing writes to `sales`.
   Tables are read-only to the app; every change is a function that checks the permission and writes an event.
7. **Notification categories** stay in the database function that already classifies kinds; `expiry` becomes its own category with
   its own list and count query. No notification row is rewritten.

## 4. Sequence and dependencies

Blind Sales → purchase and pricing → stock validation → row menu (hosts "Price history") → external transfers (uses the pricing
columns and the stock ledger) → notifications → integration. Migrations `carehub_20270455` to `20270459`, one per database change,
independent of each other and safe before or after the app.

## Result (2026-12-30)

All eight features are on `main`. Each works, or says it is waiting, before its migration is applied.

| Feature | Migration | Document |
|---|---|---|
| Blind Sales | `20270455` | Blind-Sales.md |
| Purchase form width, default markups, bulk price update | `20270456` | Automatic-Prices-and-Bulk-Update.md |
| Stock Validation order and filters | none | Stock-Validation-Order-and-Filters.md |
| Inventory row menu | none | Inventory-Row-Menu.md |
| External stock transfers | `20270457` | External-Stock-Transfers.md |
| Inventory and Expiring Products notifications | `20270458` | Staff-Notification-Permissions.md |

The four migrations were applied to production on 2026-12-31, in order, each after a trial on live data that was rolled back.
Trial results: a blind staff member read 14 of 6,707 sales and the owner all of them; a bulk update of 285 products took 0.5 s and
a repeated request changed nothing; one transfer went from draft to fully reconciled with stock 193, 183, 186; other businesses
and staff without the switches were refused. No existing price changed.

Left for each Owner: set role switches (Blind Sales, external transfers) and default markups, and follow one external transfer end
to end on the screens. Outage during the release: CODE_AUDIT A179.
