# Commerce Management Centre, guided website setup and the CareFind store page

Status: on `main` since 2026-12-18 (merged with `origin/main` and pushed, owner's go-ahead), so CareHub production
has it: Vercel deploys every push to CareHub production. The migration `carehub_20270409_commerce_management.sql` was
**applied to production first** (2026-12-18, version `20261218124144`; the checks made are in §10 and in the
migration's header). CareFind production is deployed only by manual promotion (CODE_AUDIT A48), so the store page is
not live until then. Tracked in CODE_AUDIT A142.

This builds on [Product-Publication-and-Business-Websites.md](Product-Publication-and-Business-Websites.md) (one
catalogue, publication per channel, business websites, website orders) and
[Shop-Flow-Review.md](Shop-Flow-Review.md) (the CareFind order and payment flow). Nothing in those designs changes:
there is still one product table, one listing per product, one publication record, one order system and one payment
engine.

## 1. What the merchant sees

**Online Store** (`/dashboard/ecommerce`, `apps/carehub/src/modules/ecommerce/`) is now the Commerce Management Centre.
Its sections are chosen with `?section=`. An order opens at `?section=orders&order=<id>` or `/dashboard/ecommerce/orders/<id>`.

| Section | What it does | Shown to |
|---|---|---|
| Overview | Confirmed sales, orders, awaiting payment, to fulfil, being refunded, refunded, for a chosen period; a sales trend; orders by channel; best sellers; recent orders; alerts (orders to accept, delivery quotes to send, returns to decide, products out of stock, the store not approved). Each count opens the matching Orders filter. | everyone with access |
| Products | Every inventory product with its listing, stock and channels: search, filters, sort, paging; Add product; the product drawer; safe bulk actions (pause, publish on or take off one channel) | "Add products" |
| Orders | One inbox for CareFind and website orders, filtered and paged in the database; the order drawer | "Manage online orders" |
| Payments | Figures, Transactions, Refunds and returns, Payouts, Reconciliation (§3) | "Manage online orders" |
| Storefront | The CareFind store page (live or why not) and the business website (status, addresses, domain) | "Add products" |
| Activity | One timeline of orders, payments, refunds, returns, publication, website events and payouts | "Manage online orders" |
| Settings | The seller application and its terms (unchanged), and links to where each setting really lives | everyone with access |

**Add product** (`services/addProduct.js`, `components/AddProductDialog.jsx`) has two doors. **From inventory** lists a
product that has no listing yet; a product that already has one is never listed twice, and the dialog opens the
existing listing. **New product** creates the inventory product through the same path the Inventory page uses
(`inventory/productPayload.js`, `productRepository.create`), so the database guards, the plan cap and the duplicate
check apply unchanged. Nothing is activated or published unless the person asks for it in the dialog.

**The product drawer** (`components/ProductDrawer.jsx`) has General, Inventory, Pricing, Media, Online listing and
Channels tabs. Stock and the inventory price are shown there but edited in Inventory, where stock changes are recorded
with a reason. When a channel switch is refused, the drawer gives the reason in words (`services/listing.js`).

**The order drawer** (`components/OrderDrawer.jsx`, `OrderPaymentPanel.jsx`) shows the order summary, payment and
fulfilment as two separate statuses, the payment record (§3), the timeline (status history), and the customer
messages. Every action uses an existing RPC: `update_shop_order_status`, `quote_shop_order_delivery`,
`cancel_shop_order`, `process_shop_return` and `shop_add_message`. **No control marks an order paid.**

**Business Website** (`apps/carehub/src/modules/website/`). A business with no website gets a five-step guided setup:
Design, Business information, Products and services, Preview, Publish (`components/SetupWizard.jsx`). Its first step is
the template gallery of the CareHub interface programme (A132 on `main`: `TemplateGallery`, `ApplyTemplateDialog`,
`SitePreview`, with apply through the revision-checked save and Undo/Restore), then the brand. A business with a website
gets tabs: Overview (with the readiness checklist), Templates (the same gallery), Design and content (one tab, its
fields in sections that open on demand; an old `?tab=content` link opens it), Products (the listed products and their
channels), Preview (desktop, tablet, phone), Enquiries, Domain and publishing. A link with `?tab=` opens that tab even
before the website exists. The readiness checklist is `services/readiness.js`: the required items mirror
`publish_website`'s own checks; the recommended items do not block publishing. Publishing is still `publish_website`;
nothing becomes public on save.

When this work was merged with `main` (2026-12-18), `main` already had its own template gallery, preview and apply
dialog. This work had built simpler ones under the same names; those were dropped for `main`'s, and the setup wizard
and the Design and content tab were changed to use them, so there is one gallery, one preview and one apply path.

**Statuses** have one vocabulary (`services/commerceStatus.js`, `components/CommerceBadge.jsx`). Listing, stock,
payment, fulfilment, order, refund, payment intent, payment attempt, vendor credit, return and payout statuses each
have their own labels, icon and spoken prefix, so "Paid" (payment) is never confused with "Delivered" (fulfilment).

## 2. Source of truth

| What | Kept in | Written by | The centre |
|---|---|---|---|
| Product, stock, cost | `products` | Inventory, the stock ledger | reads; never shows cost or supplier to staff without "View cost price" |
| Listing (description, online price, photos) | `ecommerce_products`, `ecommerce_product_images` | the repository, under RLS and the listing guards | reads and edits |
| Where a listing is published | `product_publications` | `set_product_publication` only | reads; switches through the RPC |
| Orders | `shop_orders` (one table, both channels) | `create_shop_order`, `create_website_order` (one core) | reads; moves them through the existing RPCs |
| Where an order came from | `shop_orders.source_channel`, `website_id` | the server at creation; immutable (`shop_orders_channel_guard`) | reads |
| Payment of an order | `shop_orders.payment_status`, `payment_intents`, `shop_payments` | the settlement engine (Paystack redirect verification and webhook) | reads only |
| Refunds | `refunds` | the refund engine | reads only |
| Returns | `shop_order_returns` | the customer (request), the owner (`process_shop_return`) | reads; the owner decides |
| The merchant's share | `shop_vendor_credits` | settlement and the refund engine | reads only |
| Payouts | `business_withdrawal_requests` | the wallet withdrawal flow | reads only (no bank details) |
| Platform reconciliation | `reconciliation_findings` | `run_db_reconciliation` | reads this business's open findings |
| Website | `business_websites`, `business_website_events` | the website functions | reads and edits through them |

There is no second ledger, no second payment record and no per-storefront stock.

## 3. Payments

`sections/PaymentsSection.jsx`, `repositories/commercePayments.js`, migration functions in §5.

- **Figures**:
  - confirmed sales, awaiting payment, failed and refunded orders, by the date the order was placed;
  - collected through Paystack and Paystack's fee, by settlement date;
  - late payments (paid after the order could no longer take them; these are refunded automatically);
  - refunds open, failed and completed, and the commission given back;
  - the merchant's share: credited, commission, reversed, net, held and released;
  - payouts completed and in progress.
- **Transactions**: one row per payment intent, plus each legacy `shop_payments` attempt that has no intent. Each row
  opens its order. Filters: channel, order payment status, search (escaped; `%` and `_` are literal). Paged in the
  database, at most 200 rows a page.
- **Refunds and returns**, **Payouts** (amount, status, dates; never the account number), **Reconciliation** (the
  platform's open findings about this business's orders, plus live checks: several successful attempts on one order, a
  payment not confirmed after 30 minutes, a late payment awaiting refund, a failed refund, a refund waiting more than
  three days, a refund shortfall, a return awaiting the owner).

What the merchant **cannot** do here: mark anything paid, change an amount, retry or cancel a refund, or move money.
Payments are confirmed by Paystack and applied by the settlement engine. A merchant who believes a payment is missing
uses Reconciliation and CareHub support.

## 4. Permissions

Business permissions and platform-admin authority stay separate. Every check that matters is in the database.

| Who | Products, Storefront | Orders, Payments, Activity | Decide a return | Platform data |
|---|---|---|---|---|
| Owner (the business's login) | yes | yes | yes | no |
| Staff with "Add products" (`canAddProducts`) | yes (publishing via `can_add_products`) | no | no | no |
| Staff with "Manage online orders" (`canManageCommerceOrders`, or a legacy custom role with the Online Store in its menu) | no, unless also "Add products" | yes (`commerce_can_manage_orders`) | no (sees returns, `can_decide_returns` false) | no |
| A preset role (Manager, Cashier, …) without those switches | no | **no**: the database refuses it (42501) | no | no |
| Another business, a customer, a signed-out visitor | no | no (42501; signed out: no execute grant) | no | no |
| Platform admin | through the admin tools | read (`is_platform_admin()`) | no | yes |

The centre's tabs follow the same switches (`commerceAccess`, `SECTIONS` in `Ecommerce.jsx`), but they are only
convenience: the functions refuse a caller who should not see the data whatever the screen shows.

## 5. Migration `carehub_20270409_commerce_management.sql`

Forward-only, read-only, idempotent (`create or replace`, `create index if not exists`). It refuses to run before
`carehub_20270336`, the payment engine migrations, `reconciliation_findings`, `shop_order_returns`,
`business_withdrawal_requests`, `business_website_events`, `audit_log` and `payment_intents.provider_fee_kobo`.

| Function | Returns | Callable by |
|---|---|---|
| `commerce_can_view_payments(business)` | whether the caller may read the business's commerce money records | authenticated |
| `commerce_payment_summary(business, from, to)` | the figures in §3 | authenticated, checked |
| `_commerce_payment_rows(business)` | the ledger rows (internal) | no client role: only its owner and, by the project's default privileges, `service_role` (server-only) |
| `commerce_payment_ledger(business, from, to, channel, payment_status, search, limit, offset)` | `{rows, total}` | authenticated, checked |
| `commerce_order_payment_detail(order)` | attempts, intents, refunds, credit, returns, `can_decide_returns`; null when no such order | authenticated, checked |
| `commerce_reconciliation(business)` | findings, most serious first | authenticated, checked |
| `commerce_activity(business, limit, before, before_key)` | `{events, next}`, newest first; keyset paging on (time, key) so events written in one transaction are never skipped or repeated | authenticated, checked |
| `website_public_link(business)` | `{slug, path, custom_domain (verified only), published_at}` for a publicly listed business with a published site, else null | anon, authenticated |

Every function is `STABLE` and `SECURITY DEFINER` with `search_path = public, pg_temp`. It grants no table privileges,
and adds one index (`refunds_business_idx`). Its header has WHAT / WHY / SECURITY / ROLLBACK.

**Deliberate widening, documented.** Return requests were readable only by the business owner. A person with "Manage
online orders" now sees them through `commerce_order_payment_detail`, because returns are part of the order they
manage. Deciding a return stays owner-only (`process_shop_return` is unchanged).

## 6. The CareFind store page

`/store/<business id>` (a slugged form also works) shows a seller's store on CareFind
(`apps/carefind/src/modules/shop/StorePage.jsx`):
- the business's name, logo, type, place, description, and "Approved seller on CareFind";
- its products as the Shop's own cards (`ProductGrid`), searchable, added to the shared cart;
- links to its business profile and to its website.

**Who has one.** A business that is publicly listed (active, not hidden from CareFind, not deleted: the marketplace's
own rule, `isPublicBusiness`) and whose online store is approved (`is_ecommerce_vendor_approved`). Anyone else gets
"This store is not available".

**Which products.** The ones a customer can buy: Active, not restricted, not prescription, published on CareFind, in
stock (`shopRepository.getStoreProducts`). The public read rule already enforces this for visitors. A signed-in member
of the business can also read its own unpublished listings through the tenant policy, so the store filters on the
CareFind publication itself: the merchant sees what a customer sees. No cost, supplier or exact stock is read beyond
what the Shop already reads.

**The website.** Linked only through its public addresses: `/site/<slug>`, or the custom domain once it is verified
(`website_public_link`). Where the function cannot be read (a database without the migration, a network error) the store opens without the link and logs a warning.

**Links in:**
- the product page ("Sold by … · Visit store");
- the business profile ("Shop online", only when the store is approved);
- CareHub's Storefront section ("View your CareFind store").

The page is `noindex`: the business profile stays the indexed page. Crawlers get the site's generic preview tags, as
they do for product pages.

Checkout, payment and order creation are unchanged.

## 7. Security implications

- **No new write path.** Every new database function only reads. Money, refunds, payouts and order amounts change
  only through the existing engines, and every merchant action uses the existing RPCs.
- **Tenant isolation.** Each function checks the business with `commerce_can_manage_orders` (which requires the
  business in `current_business_ids()`) or `is_platform_admin()`. The order detail checks the order's own vendor. The
  PGlite tests prove another business's owner, a preset role, a customer and a signed-out visitor are refused.
- **What is never returned.** No provider payload (`gateway_response`), no bank account numbers, no actor e-mail
  addresses (stripped from website events), no supplier cost.
- **Search.** The ledger search is length-limited and escapes `\`, `%` and `_`.
- **Public function.** `website_public_link` returns only what a published site already shows at its address, and only
  a custom domain that has been verified.
- **The publication guard, the prescription controls, the channel guard, stock reservation, idempotency and payment
  settlement are untouched.**

## 8. Tests (run 2026-12-18)

| Where | What | Result |
|---|---|---|
| `apps/carefind/src/test/carehub-platform/commerceManagement.db.test.js` | The migration on PGlite, on top of `_35`/`_36` and the payment engine tables with their production columns: who may read, no table grants, figures, ledger (dedupe, filters, escaping, paging, cap), order detail, reconciliation (and that it changes nothing), activity (all kinds, nothing private, keyset paging across tied timestamps), `website_public_link` (verified domains only; hidden, suspended, deleted or unpublished give null), re-applying, prerequisites | 20/20 passed. It found one bug, now fixed: a query named `found` clashed with PL/pgSQL's `FOUND` |
| `apps/carehub/src/modules/ecommerce/__tests__/` (`commerceCentre`, `commerceSections`, `Ecommerce`, `addProduct`, `OnlineStorePublication`, `orderChannels`, …) | Sections by permission, deep links, inbox filters, payment and fulfilment kept apart, no mark-paid control, cancel and returns through the existing RPCs, figures, alerts, product table, add product, store problems | 167/167 passed |
| `apps/carehub/src/modules/website/__tests__/` | Guided setup (its Design step is `main`'s template gallery), readiness, the Design and content tab, old `?tab=` links, preview devices, publishing, and `main`'s own gallery, apply and Undo tests | 63/63 passed after the merge |
| `apps/carefind/src/modules/shop/StorePage.test.jsx`, `shopRepository.store.test.js`, `ProductDetail.price.test.jsx`, `business-profiles-reviews/BusinessProfile.test.jsx` | Who has a store, slugged address, website links, search, empty and error states with retry, cart; publication and prescription filtering for members; the store links | passed |
| Full suites, after the merge with `main` | CareHub `npm test`: 531 files, 5,647 tests passed. CareFind `npm test`: 406 files passed, 10 skipped (the payment concurrency tests that need a real PostgreSQL); 5,815 tests passed, 72 skipped. Before the merge: 5,461 and 5,787 | passed |
| Lint and build, after the merge | CareHub lint: 0 errors, 425 warnings. Most were there before; the new sections add `exhaustive-deps` warnings in the project's usual load-in-effect pattern. During the merge, lint found that `Inventory.jsx` used `reorderLevelOf` without importing it; the import was restored. CareFind lint: 0 errors, 291 warnings, none in the new store code. `lint:undef` is clean in both apps, and both builds succeed | passed |

Not run: a browser check of the screens, and the PostgreSQL concurrency suites (they need a real database).

## 9. Limitations and follow-ups

- **Payouts are wallet-wide.** `business_withdrawal_requests` holds payouts of the whole business wallet, which also
  receives booking and appointment earnings. The Payouts tab says so; there is no per-order payout.
- **`is_restricted` has no database guard** against the merchant clearing it on their own listing (pre-existing). The
  centre does not offer it as a control.
- **The CareFind Shop list** (`getActiveProducts`) does not filter on the CareFind publication for a signed-in member of
  the selling business, who can therefore see their own unpublished Active listings there. Ordering them is still
  refused by the order core. The store page filters; the Shop list is unchanged (pre-existing).
- **Nested dialogs.** The cancel confirmation opens inside the order drawer's dialog, because the design system's
  `Modal` renders in place, without a portal. Not checked in a browser.
- **Preset Manager.** A preset Manager has no "Manage online orders" in the database (`commerce_can_manage_orders`
  needs a roles row with the switch). Owners who want a manager to handle orders create a custom role with it.

## 10. Deployment steps

1. **Done 2026-12-18 (owner's go-ahead).** `carehub_20270409_commerce_management.sql` applied to production as
   version `20261218124144`; the applied text's md5 matches the tested file (`68d137e6…`, before its status line
   changed). Before applying: every prerequisite and column was present, and none of the eight functions or the index
   existed. It was renumbered from `20270406` first, because production already had `20270406`–`20270408` from other
   work. Checked after applying:
   - the eight functions exist, all `SECURITY DEFINER`, `STABLE`, `search_path = public, pg_temp`; `refunds_business_idx`
     exists; one row in the migration history;
   - EXECUTE: anon only on `website_public_link`; authenticated on the six client functions; `_commerce_payment_rows`
     on no client role;
   - as the owner of a business with 30 orders (claims set in a transaction, nothing written): permission true; the
     summary, ledger (33 rows), reconciliation (3 findings), activity (a full page with a next cursor) and an order's
     detail all returned;
   - a signed-in person who is not a member of that business: `42501 Not authorized`;
   - signed out: `commerce_payment_summary` is refused (permission denied); `website_public_link` answers, and gives
     null for a draft website and an unknown business (no production website is published yet).
2. **Done 2026-12-18 (owner's go-ahead).** The CareHub and CareFind code was merged with `origin/main` and pushed to
   `main`. A push to `main` deploys CareHub. The merge is described under "Business Website" in §1. This work's
   CODE_AUDIT item became A142, because main already had items up to A141.
3. CareFind: promote a deployment manually (CODE_AUDIT A48). The store page works with the applied migration,
   including the website link once a merchant publishes a website.
