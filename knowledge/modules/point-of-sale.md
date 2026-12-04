# Point of Sale (POS) — Business Domain

## Purpose
The checkout/sales-transaction domain for every CareHub business type — cart building, discount application, split/credit payment handling, receipt generation, held sales, and same-day sales history. The primary revenue-recording surface of the product.

## Files
`apps/carehub/src/modules/pos/POS.jsx` (the module), `modules/pos/productSearch.js` (search/quick-add rules), `pages/dashboard/BusinessDashboard.jsx` (owns the shared `products` state POS reads from), `pages/dashboard/DashboardHome.jsx`/`Locations.jsx`/`Reports.jsx` (read-only consumers of sales totals).

## Components
Single large default-exported `POS` component with internal `view` state switching between `pos`/`held`/`recent`/`credit` sub-views, all in one file — no sub-component extraction. Shared primitives: `Card`, `Modal`, `Pill`, `GhostBtn`, `TealBtn`, `DarkBtn`, `Inp`, `Sel`, `Avatar`, `Toast`.

## Product search (counter UX contract)
The search box must be usable at any moment of a sale without scrolling. Desktop: it heads the non-scrolling products panel and is focused when the Sell view opens and after every add. Mobile: it is a top-level sticky bar pinned over both the grid and the cart (no auto-focus, to keep the keyboard off the cart). Keys: Enter adds the best match (exact barcode → exact name → first sellable in grid) and clears; Escape clears; `/` or F2 refocus. Matching rules live in `modules/pos/productSearch.js` (tested in `modules/pos/__tests__/`). POS views size to `100%` of the shell's scroll area, never `100vh`, so dashboard banners cannot push the counter into a scroll.

## Services
`lib/supabase.js`: `addSale`, `updateSale`, `getSales`, `getTodaySales`, `getSettings` (read-only), plus `queueOfflineSale`/`getOfflineQueue` (the offline-cache domain) and `addDebt`/`updateDebt` (cross-call into the Debts domain for auto-created credit-sale debts).

## Dependencies
`lib/utils.js` (`fmt`, `genId`, formatting), `components/ui/index.jsx`. Reads the `products` array as a prop from `BusinessDashboard.jsx` (Inventory domain) to build the sale screen — this is the domain's primary cross-domain dependency.

## Database Tables
`sales` (`id, business_id, txn_no, client_name, items` — a JSON-stringified blob of line items, not normalized rows — `subtotal, discount, total, payment_method, payment_split, amount_paid, balance, is_credit, is_on_hold, created_at`). Also writes to `debts` when a sale is underpaid.

## Current State
Cart, discount, split-payment, hold, and credit flows are all implemented and functional as a checkout experience, including an offline queue that stores a sale locally and replays it once connectivity returns. **The one critical gap**: on checkout, `products.stock` is decremented only in local React component state (`setProducts(prev => ...)`) — `updateProduct()` is never called, so the sale's effect on inventory is never persisted to the database (see `inventory.md`). Every underpaid or credit sale automatically creates a `debts` row via logic duplicated independently from `purchases.md`'s equivalent reconciliation code.

## Missing Documentation
No document specifies the intended contract between POS and Inventory regarding stock — nothing states whether POS was ever meant to write back to `products.stock` directly, or whether a separate reconciliation process (not found anywhere in the codebase) was intended to own that. No document describes the `items` JSON blob's schema, which every report/reconciliation feature that might need line-item detail would have to reverse-engineer from `POS.jsx`'s cart-building code, as this entry did.
