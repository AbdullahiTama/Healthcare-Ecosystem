# CareHub Ecosystem: Project Overview

How the repository is put together, where things run, and which documents hold the detail. Product vision and mission
are in the [README](../README.md); open problems are in [planning/CODE_AUDIT.md](../planning/CODE_AUDIT.md). A roadmap
(`planning/ROADMAP.md`) is owner-maintained and has not been written yet.

Last reviewed: 2026-11-02, against `main` at `c52f666` and the live Supabase project.

## 1. Products

| Product | Who uses it | App |
|---|---|---|
| **CareHub** | Healthcare businesses (pharmacies, hospitals, clinics, labs, imaging, skincare) run their operations: POS, inventory, purchases, staff, appointments, finance, reports, ADR reporting. Platform staff run the business from its admin console. | `apps/carehub` |
| **CareFind** | The public: find providers, medicines and facilities; social feed, news, live streams, marketplace and shop, wallet. Has its own admin panel for content, shop and payments. | `apps/carefind` |

Both apps share one Supabase project, so a business created in CareHub is the same `businesses` row CareFind shows.

## 2. Repository layout

```
apps/
  carehub/      Vite + React SPA, Vercel serverless API (api/), Vitest
  carefind/     Vite + React SPA, Vercel serverless API (api/ incl. cron, webhooks), Vitest, PGlite DB tests
  docs/         older architecture notes (financial architecture, migration-ledger reconciliation)
packages/
  design-system         design tokens and UI primitives used by both apps
  shared-email          email delivery and templates (outbox, Resend)
  shared-payments       server-side payment provider abstraction (Paystack adapter)
  shared-payout-ui      client logic for payout screens (bank search, account lookup, PIN)
  shared-marketplace    marketplace logic shared by both apps
  shared-notifications  notification helpers shared by both apps
  shared-documents      printable documents: one model drawn as HTML and PDF, and the preview with Print, Save PDF, Share
  shared-website        business website content model, sanitising and the industry templates (CareHub editor, CareFind site)
supabase/migrations/    every database migration (carehub_*, carefind_*), 249 files
docs/                   architecture notes (docs/architecture), audits, privacy, plans and specs (docs/superpowers)
planning/               code audit and financial-system master plan
.github/workflows/      CI (see section 7)
```

## 3. CareHub (`apps/carehub`)

- **Business dashboard:** `src/pages/dashboard/BusinessDashboard.jsx` hosts feature modules from `src/modules/`:
  POS, inventory and stock ledger, purchases, transfers, warehouses, locations, staff, clients, debts, appointments,
  consultation, orders, expenses, reports, money and wallet, settings and billing, ADR (pharmacovigilance), business
  directory, field activity and check-ins, e-commerce (with per-product publication to CareFind and/or the business
  website), the business website builder, HR, attendance and My HR (self-service), notifications and messages, among others.
  Module convention: `components/`, `services/` (pure business logic), `repositories/` (data access with an injected
  `request` transport, so tests bind an in-memory or recording adapter).
- **Platform admin console:** `src/pages/admin/AdminDashboard.jsx` plus panels in `src/pages/admin/*`. Covers
  businesses, applications (including ambassador/agent), team, ledger, payouts, coverage, health, money (revenue,
  plan catalog, subscriptions, reconciliation, invoices), trust, growth, ops, compliance, ADR reports, PV routing and
  directory. Section permissions come from `lib/platformPermissions.js` (UI only); the database decides access with
  `is_platform_admin()`. See [Admin-Records-Subscriptions-and-Mobile.md](architecture/Admin-Records-Subscriptions-and-Mobile.md).
- **API:** `api/router.js` dispatches to `api/_handlers/*` (plan, wallet and appointment payments, withdrawals, payout
  accounts and KYC, staff invitations, registration, email, webhooks, cron). Every `/api/*` path rewrites to the
  router so the app fits the Vercel Hobby function limit.
- **Plans:** limits and prices live in `src/lib/planLimits.js` (checkout reads prices from there); state rules in
  `src/lib/planStatus.js`, mirrored by the database's `plan_state()`. See [Plan-Limits-and-Expiry.md](architecture/Plan-Limits-and-Expiry.md)
  and [Subscription-Billing.md](architecture/Subscription-Billing.md).

## 4. CareFind (`apps/carefind`)

Feature modules in `src/modules/`: healthcare and business discovery, business profiles and reviews, claims, social
feed, news publishing, live streaming, playlists, media upload, marketplace and shop, wallet and payments,
subscriptions and monetisation, safety (ADR) reporting, agents hub, account, and the admin panel
(`src/modules/admin`). The API (`api/`) includes the payment webhooks and the daily crons (email outbox drain,
subscription-expiry reminders). Deployment specifics: [apps/carefind/DEPLOYMENT.md](../apps/carefind/DEPLOYMENT.md).

- **Admin panel (`/admin-panel`):** one section per permission key (`src/modules/admin/sections/`), grouped by
  `src/modules/admin/navigation.js`. The admin is a row in `admin_users` linked to a Supabase Auth user; every
  `/api/admin-auth` action is checked on the server against the action-to-permission map in
  `src/modules/admin/lib/adminAccess.js` (deny by default, fail closed, `super_admin` holds every key). The client shows
  only what the server's `verify` grants and keeps nothing about the admin in the browser. Withdrawals are paid out
  automatically by Paystack; the admin can only check a payout and refund one that the server confirms did not go
  through. Audit and design: [apps/carefind/docs/ADMIN_PRODUCT_AUDIT.md](../apps/carefind/docs/ADMIN_PRODUCT_AUDIT.md);
  every feature traced to its action, permission and tests: [ADMIN_FUNCTIONALITY_MATRIX.md](../apps/carefind/docs/ADMIN_FUNCTIONALITY_MATRIX.md).

## 5. Data and security model (Supabase project `szdybxmgmhndoytqanfb`, eu-west-1)

- **Row-level security everywhere.** A business is identified by the signed-in email (`businesses.email`), staff
  through `staff`, and `current_business_ids()` / `is_business_owner()` scope tenant rows. Platform staff are rows
  with `businesses.is_platform_admin`, checked by `is_platform_admin()`.
- **Privileged columns are guarded by triggers**, not just policies (for example `guard_business_privileged_columns`
  keeps plan, expiry, status and the admin flag platform-only).
- **Sensitive writes go through SECURITY DEFINER functions** that validate and audit, with client write grants
  revoked: plan renewals (`renew_business_plan`), stock and sales ledgers, ADR routing, export audit
  (`record_export_audit`), admin subscription changes (`admin_manage_subscription`).
- **Money is server-authoritative.** Payment intents, settlement, commissions, refunds, withdrawals and
  reconciliation run in the database and serverless handlers. See [Financial-Architecture.md](../apps/docs/architecture/Financial-Architecture.md)
  and [Payment-Security-Matrix.md](architecture/Payment-Security-Matrix.md).
- **Audit trails:** `admin_audit_log` (platform changes), `audit_log` (append-only; tenant exports),
  `export_logs` (platform-admin exports, reason and watermark), `subscription_events` (append-only),
  `adr_report_events` (case timeline).

### Migrations

- Files in `supabase/migrations/` are named `carehub_YYYYMMDD_*` or `carefind_YYYYMMDD_*`. They are applied to the
  live project deliberately (Supabase migration ledger: 446 entries on 2026-11-02), not by a pipeline.
- Each migration opens with a header: problem, fix, security implications, rollback, and a **Status** line that is
  updated to `APPLIED ... (version ...)` with verification evidence once it is live. Drafts that must not be applied
  live in `docs/architecture/pending-migrations/`.
- Database behaviour is tested on PGlite (real Postgres in WebAssembly) with the live table shapes, in
  `apps/carefind/src/test/*/*.db.test.js`, before anything is applied.

## 6. Deployment

- **Vercel, through its GitHub integration.** Each app is its own Vercel project (`carehub` → `apps/carehub`,
  `healthcare-ecosystem` → `apps/carefind`). Every push builds a preview; a push to `main` is the production deploy.
  Vercel reports both as commit statuses ("Vercel – carehub", "Vercel – healthcare-ecosystem").
- Both projects are shaped around the Vercel Hobby plan: at most two cron jobs each, daily schedules, a single
  serverless router per app. A repo-wide test enforces the cron contract (see DEPLOYMENT.md §4).
- Server secrets (`SUPABASE_SERVICE_ROLE_KEY`, Paystack, Resend, `CAREHUB_APP_URL`, `CRON_SECRET`) are set in each
  Vercel project; `.env.example` in each app lists them.

## 7. CI (`.github/workflows`)

| Workflow | Runs | On |
|---|---|---|
| CareHub CI | lint, `lint:undef`, security audit (`scripts/audit-gate.mjs`: high/critical fail; see Dependency-Upgrades.md), tests, build | `apps/carehub/**`, `packages/**` |
| CareFind CI | the same, plus the financial suite on real Postgres (which also runs the PGlite migration tests) | `apps/carefind/**`, `packages/**`, `supabase/**`, `apps/carehub/vercel.json` |
| Financial mutation gate | mutation tests for money code in CareFind and the shared payment/email packages | `supabase/**`, `apps/carefind/api/**`, the payment tests, `packages/shared-payments`, `packages/shared-email` |
| Shared packages CI | tests and `npm audit` per package | `packages/**` |

## 8. Testing

Each workspace has its own Vitest setup (see the README's Testing table). Tests exercise public interfaces:
repositories with recording transports, services as pure functions, components mounted with `react-dom` and `act`,
and database migrations on PGlite. On 2026-11-02 CareHub had 304 test files and 3,207 tests.

## 9. Engineering conventions

- Read the README, this overview, the roadmap and the code audit before a change (`CLAUDE.md` / `AGENTS.md`).
- Business logic in services, data access in repositories, presentation in components.
- Every screen has loading, error and empty states, works on phones, and is keyboard and screen-reader usable.
- Security changes state their implications; nothing widens access without saying so.
- Every change updates its architecture note in `docs/architecture/` (the folder has one per feature area) and adds a
  test plan.

## 10. Where to read more

| Topic | Document |
|---|---|
| Admin console, subscriptions, exports, revenue | [architecture/Admin-Records-Subscriptions-and-Mobile.md](architecture/Admin-Records-Subscriptions-and-Mobile.md) |
| Plans, limits, expiry, reminders | [architecture/Plan-Limits-and-Expiry.md](architecture/Plan-Limits-and-Expiry.md), [architecture/Subscription-Billing.md](architecture/Subscription-Billing.md) |
| Payments, settlement, wallets, withdrawals | [architecture/CareHub-Payment-Flows.md](architecture/CareHub-Payment-Flows.md), [architecture/Settlement-Engine.md](architecture/Settlement-Engine.md), [architecture/Withdrawal-Engine.md](architecture/Withdrawal-Engine.md) |
| Affiliate marketing programme (independent promoters, 30% default commission on referred plan payments, separate from referral agents; versioned terms and electronically signed agreements in carehub_20270417, applied 2026-12-23; e-mails on rate and terms changes in carehub_20270418, applied 2026-12-23), referral attribution, manual bank-transfer confirmation and payment reversals; 24/7 request intake for customer support with an honest-availability support desk (carehub_20270401–27 **not applied**) | [architecture/Affiliate-Marketing-and-Commission-System.md](architecture/Affiliate-Marketing-and-Commission-System.md), [architecture/Referral-Attribution-and-Payment-Settlement.md](architecture/Referral-Attribution-and-Payment-Settlement.md), [architecture/Customer-Support-System.md](architecture/Customer-Support-System.md), [security/Affiliate-and-Support-Permissions.md](security/Affiliate-and-Support-Permissions.md) |
| Stock and inventory | [architecture/Stock-Ledger.md](architecture/Stock-Ledger.md), [architecture/Purchase-Inventory-Sync.md](architecture/Purchase-Inventory-Sync.md), [architecture/Inventory-Large-Catalogs.md](architecture/Inventory-Large-Catalogs.md), [architecture/Inventory-Bulk-Edit-and-Delete.md](architecture/Inventory-Bulk-Edit-and-Delete.md) |
| ADR / pharmacovigilance | [architecture/ADR-Routing-Foundation.md](architecture/ADR-Routing-Foundation.md), [architecture/ADR-Facility-Company-Routing.md](architecture/ADR-Facility-Company-Routing.md), [architecture/ADR-Privacy-Security-Audit.md](architecture/ADR-Privacy-Security-Audit.md), [audits/carefind-carehub-pv-routing-audit.md](audits/carefind-carehub-pv-routing-audit.md) |
| Importer / manufacturer operating models, representative ledgers, transaction register | [architecture/Importer-Operating-Models.md](architecture/Importer-Operating-Models.md) |
| Debts, Clients and Expenses filters; adding customers at the POS; held sales shown at once | [architecture/Record-Filters-POS-Customers-and-Held-Sales.md](architecture/Record-Filters-POS-Customers-and-Held-Sales.md) |
| Purchases bulk upload and Excel/CSV export | [architecture/Purchases-Import-Export.md](architecture/Purchases-Import-Export.md) |
| Purchases totals and Purchase Summary reconciling; uploaded rows without a quantity | [architecture/Purchases-Totals-Reconciliation.md](architecture/Purchases-Totals-Reconciliation.md) |
| Inventory stock position: six indicators (products, quantity, stock value at cost, potential sales, expected gross profit and margin) from available stock, following the filters; running low / out of stock / expired / expiring under Filters | [architecture/Inventory-Stock-Position.md](architecture/Inventory-Stock-Position.md) |
| Stock alerts (sales velocity, expiry) opening their breakdown in Stock Management | [architecture/Stock-Alert-Breakdowns.md](architecture/Stock-Alert-Breakdowns.md) |
| Client Account: financial summary, ledger, summary and detailed statements (Excel / PDF) | [architecture/Client-Account.md](architecture/Client-Account.md) |
| Client Owes Us / We Owe Client; opening balances on the client upload | [architecture/Client-Position-and-Opening-Balances.md](architecture/Client-Position-and-Opening-Balances.md) |
| Edit Client; a client's current name on linked sales and debts | [architecture/Client-Edit.md](architecture/Client-Edit.md) |
| Supplier list: contact details, Excel/CSV import with validation, export | [architecture/Supplier-Directory.md](architecture/Supplier-Directory.md) |
| Inventory upload accounting for every row, purchase debts reported, supplier phone in Purchases, POS out-of-stock price | [architecture/Bulk-Uploads-and-Debt-Linking.md](architecture/Bulk-Uploads-and-Debt-Linking.md) |
| Expense budgets, including Set new budget and budget history | [architecture/Expense-Budgets.md](architecture/Expense-Budgets.md) |
| POS payment collection: Amount received, part payments by any method, credit sales with the customer's name, debts kept in step | [architecture/POS-Payment-Collection.md](architecture/POS-Payment-Collection.md) |
| Markup (on cost) and margin (on selling price): one definition, labelled everywhere | [architecture/Markup-and-Margin.md](architecture/Markup-and-Margin.md) |
| Total Profit in Financial Reports: (selling − cost) × qty after discounts and refunds; cost when sold (carehub_20270226, applied 2026-12-01); net profit | [architecture/Total-Profit.md](architecture/Total-Profit.md) |
| Product duplicate detection: brand name, generic name and strength together; strength read from the name; Add as a separate product | [architecture/Product-Duplicate-Detection.md](architecture/Product-Duplicate-Detection.md) |
| Who may set stock and add products: direct stock writes and opening stock need Edit stock, creating a product needs Add products (a role switch; Edit Purchase included), in the database; CareFind listings cannot reach into a pharmacy (carehub_20270303 and carehub_20270304 applied 2026-12-06) | [architecture/Product-Stock-Guard.md](architecture/Product-Stock-Guard.md) |
| Clean up duplicates: the merge keeps a copy and can be undone (Recently merged), refuses different products and barcodes, plain DELETE of products closed (CODE_AUDIT A93; carehub_20270302 applied 2026-12-06); why a pharmacy's products disappeared | [architecture/Inventory-Duplicate-Merge.md](architecture/Inventory-Duplicate-Merge.md), [audits/2026-12-06-products-disappearing-after-duplicate-merge.md](audits/2026-12-06-products-disappearing-after-duplicate-merge.md) |
| Staff membership: joining by invitation, one business per person, removal, Activate and Deactivate (reactivation fixed by carehub_20270314, applied and probed live 2026-12-14; CODE_AUDIT A109) | [architecture/Staff-Membership.md](architecture/Staff-Membership.md) |
| Confirming sensitive actions: never from one tap; DEACTIVATE, REMOVE or DELETE typed for actions that cannot be undone (`ConfirmDialog` `confirmWord`), and where it is used | [architecture/Sensitive-Action-Confirmation.md](architecture/Sensitive-Action-Confirmation.md) |
| Staff notification permissions: which business notifications each staff member sees (by category), set by the Owner or a staff manager; carehub_20270225 applied 2026-12-01 | [architecture/Staff-Notification-Permissions.md](architecture/Staff-Notification-Permissions.md) |
| Demand: editing and deleting Out of Stock, Customer Requests and Requisitions; fulfilled and sent records kept as history; deletes by the owner or a delete role, audited (carehub_20270305 applied 2026-12-07) | [architecture/Demand-Edit-and-Delete.md](architecture/Demand-Edit-and-Delete.md) |
| Pharmacy Clinical Care (phases A1–A5.1): one Clinical Care module with eight sections, Patient Records with a Patient ID and clinical profile, the upgraded consultation form saved automatically as a database draft (recovery after leaving, reload or going offline; conflicts never overwritten), signing, addenda and corrections, Clinical Reports register (carehub_20270307 applied and probed live 2026-12-11). Phase A2 released 2026-12-12 (carehub_20270309 applied and probed live): Vital Signs Monitoring (numeric readings from monitoring visits, consultations and follow-ups, flags, trend charts with a table view, entered-in-error with a reason) and Follow-ups (upcoming, overdue, missed, completed; attendance, findings, progress and outcome with the next follow-up in one step). Phase A3 released 2026-12-13 (carehub_20270310 applied and probed live): Treatment and Procedures (programmes of any schedule and length or ongoing, a record per session with the staff member who attended, Completed only when confirmed, missed, delayed, withheld and cancelled with reasons and make-ups, modify, extend, discontinue and complete with the full history kept; follow-ups can be part of a programme). Phase A4.1 released 2026-12-14 (carehub_20270311 applied and probed live): Medication Management (current and previous medicines with every modification and stop kept with its reason; reconciliation, adherence, adverse reactions linked to Pharmacovigilance, drug-related problems, interactions, interventions with their outcome once, therapy reviews). Phase A4.2 released 2026-12-14 (carehub_20270312 applied and probed live): Chronic Disease Management (each condition's baseline, care plan and targets, reviews with readings saved as vital signs, adherence, counselling, interventions, referrals and outcomes, trends against the targets, reviews due). Phase A5.1 released 2026-12-14 (carehub_20270313 applied and probed live): the patient's clinical report (whole history, chosen parts or a period) shown in full first, then Print, Save PDF (a real PDF, pdfmake, loaded only when needed) or Share (the device's share sheet with the PDF attached), each step recorded in the audit log; the signed consultation uses the same preview. The preview and actions are one shared component for Part D. Phase A5.2 (practice reports, a planning addition) dropped by the owner 2026-12-14: item 10 is delivered by A5.1 | [architecture/Pharmacy-Clinical-Care.md](architecture/Pharmacy-Clinical-Care.md) |
| Rows per page on every table (25, 50, 100, 200, Custom, All): the shared Pager, Purchases server paging | [architecture/Table-Rows-Per-Page.md](architecture/Table-Rows-Per-Page.md) |
| Documents: preview first, then Print, Save PDF or Share (Part D). D1 built 2026-12-14: POS receipts and held-sale invoices (58/80 mm PDF with QR, paired thermal printer first, never a second copy after a partial print), the receipt lookup page, requisitions (markup injection closed) and subscription receipts. D2a built 2026-12-14: skincare consultation and every ADR document (case, combined export, PV analytics; analytics escaping fixed; case exports recorded when printed, saved or shared). D2b built 2026-12-14: client, representative and admin statements, the transaction register, the sales report, the directory and facility lists (landscape) and the signed discharge summary (naming the patient and stay); every CareHub print path now goes through the preview. D3 built 2026-12-14: the document layer is the shared package `packages/shared-documents` (each app binds its own name); CareFind's shop invoice and directory PDF open in the same preview (jsPDF removed). Part D complete; issued hospital result reports keep browser printing (owner decision) | [architecture/Document-Handling.md](architecture/Document-Handling.md) |
| CareFind price visibility (Part B, CODE_AUDIT A110): "Show product prices on CareFind" in CareHub Settings is the only price control, on every CareFind surface (search, medication pages, business profile, shop, wishlist, SEO pages); per-product toggles retired; shop items with hidden prices offer the seller, not the cart; Settings keeps a saved setting without a sign-in. Released 2026-12-14: migration carefind_20270208 (the public view applies the setting) applied and probed live | [architecture/CareFind-Price-Visibility.md](architecture/CareFind-Price-Visibility.md) |
| CareFind locations and distances (Part C, CODE_AUDIT A115): one location rule in the browser and the database (no (0, 0) placeholder, a business product measured from its business), one shared position watcher that updates as the user moves, distances in kilometres, a notice whenever the position is missing or approximate; CareHub registration and Settings save real locations only, with "Use my current location". Released 2026-12-14: migration carefind_20270209 applied and probed live | [architecture/CareFind-Location-and-Distance.md](architecture/CareFind-Location-and-Distance.md) |
| CareFind product requests (Part E, CODE_AUDIT A116): "Request this product" when a Products search finds nothing (name, phone or email, product, optional photo), kept permanently and shown to the CareFind team in the admin "Product requests" section and the dashboard, with contact links and an audited status and note. Released 2026-12-15: migrations carefind_20270312 and carefind_20270313 applied and probed live | [architecture/CareFind-Product-Requests.md](architecture/CareFind-Product-Requests.md) |
| CareFind video playback (Part F, CODE_AUDIT A117): the video feed shows a loader until its videos have loaded and an error with Try again if they fail, never a false "No videos yet"; the latest feed load wins; only the visible clip plays and loads fully, its neighbours load their first frame; buffering indicator; Retry reloads. Released with the app 2026-12-15 (no database change) | [architecture/CareFind-Video-Playback.md](architecture/CareFind-Video-Playback.md) |
| CareFind logo and header (Part G, CODE_AUDIT A118): the headers show the original CareFind logo (pin and CAREFIND wordmark) from transparent, trimmed 1x/2x/3x assets built from the original artwork, on a cream chip in the green phone app bars and plain in the desktop header; height-only sizing with `object-fit: contain`; logo, search, notifications and profile with no overlap from 320 px. Released with the app 2026-12-15 (no database change) | [architecture/CareFind-Logo-and-Header.md](architecture/CareFind-Logo-and-Header.md) |
| CareHub appointments Confirm and Complete (CODE_AUDIT A108): both steps run through membership-checked database functions with a plain reason for every refusal; free bookings completable; a paid booking's held payment is released once, from its own credit, with the release time and 72-hour dispute window recorded; staff cannot set confirmed/completed directly or reopen a completed booking. Migration `carehub_20270315_appointment_confirm_complete` applied live 2026-12-15, probe passed | [architecture/CareHub-Appointments-Confirm-Complete.md](architecture/CareHub-Appointments-Confirm-Complete.md) |
| CareFind bookings and service slots (CODE_AUDIT A119): the booking API writes only columns that exist live (every CareFind booking had been failing since about 2026-08-27); a service slot is booked only through the locking database function, once, enforced by a unique index; visitors see a service's open times. Migration `carefind_20270318_service_booking_slot` applied live 2026-12-15, check passed; app release pending | [architecture/CareFind-Service-Booking.md](architecture/CareFind-Service-Booking.md) |
| CareFind stock freshness (CODE_AUDIT A147): every public product carries `stock_checked_at`, the last time a CareHub stock process touched it (sales, receipts, counts, stock checks), kept by triggers that never block a stock write; one rule says "In stock" only when that is within 7 days, and otherwise shows the figure's age. Migration `carefind_20270319_stock_freshness` applied live 2026-12-19, check passed; app release pending | [carefind/CAREFIND_PRODUCT_TRANSFORMATION.md](carefind/CAREFIND_PRODUCT_TRANSFORMATION.md) §10.7 |
| CareFind facility search (CODE_AUDIT A148): facilities are filtered and ranked on the server by `search_carefind_businesses` (name matches, then nearest when the patient has shared a location, then name), paged 20 at a time. Migration `carefind_20270320_facility_search` applied live 2026-12-19, check passed; app release pending | [carefind/CAREFIND_PRODUCT_TRANSFORMATION.md](carefind/CAREFIND_PRODUCT_TRANSFORMATION.md) §10.8 |
| Cost price at the POS (who sees it, what it shows) | [architecture/POS-Cost-Visibility.md](architecture/POS-Cost-Visibility.md) |
| Wholesale and retail prices (Inventory, Purchases, templates, POS); bulk stock delete; mobile pagination; optional requisition cost | [architecture/Wholesale-and-Retail-Prices.md](architecture/Wholesale-and-Retail-Prices.md) |
| Pharmacy feedback 2026-12: selling and cost prices in Stock Validation and Edit Purchase (with "Edit prices"), a business's own product categories ("Create new category"), reorder level kept as entered (0 allowed, blank is 1), Inventory opening on search with collapsible summary and filters, Actions column pinned so Edit / Delete fit laptops; migrations carehub_20270221–20270223 applied 2026-12-01 | [architecture/Pharmacy-Feedback-2026-12.md](architecture/Pharmacy-Feedback-2026-12.md) |
| Hospital Model: current state, defects and gap analysis against the hospital upgrade specification | [architecture/Hospital-Model-Current-State-and-Gap-Analysis.md](architecture/Hospital-Model-Current-State-and-Gap-Analysis.md) |
| Hospital Model second audit (2026-11-29): new defects N1–N19, full gap matrix, dependency graph, phased plan | [architecture/Hospital-Model-Audit-2026-11-29.md](architecture/Hospital-Model-Audit-2026-11-29.md) |
| Hospital Model Phase 3 (clinical record): signed consultations and addenda, earlier visits on the doctor's chart, order views audited, clinical change trail; applied 2026-11-29 | [architecture/Hospital-Phase-3-Clinical-Record.md](architecture/Hospital-Phase-3-Clinical-Record.md) |
| Hospital Model patient and encounter foundation: safe patient matching and controlled duplicate resolution, typed encounters with routing, allergies, signed clinical documents with amendments, patient timeline, Patient Records screen; applied 2026-11-30 | [architecture/Hospital-Patient-and-Encounter-Foundation.md](architecture/Hospital-Patient-and-Encounter-Foundation.md) |
| Hospital Model nursing/triage and doctor consultation: triage assessments with reassessment, pain, configurable triage scale and observations, escalation, care plans, nursing and doctor queues, structured consultation with specialty templates, booked follow-up, doctor's clinical context; applied 2026-11-30 | [architecture/Hospital-Nursing-and-Consultation.md](architecture/Hospital-Nursing-and-Consultation.md) |
| Hospital Model prescription and pharmacy: signed prescriptions with structured items, pharmacist review (verify, clarify, reject), dispensing from stock through the stock ledger (partial, unavailable), medication record, administration table for the inpatient module; applied 2026-11-30 | [architecture/Hospital-Pharmacy.md](architecture/Hospital-Pharmacy.md) |
| Hospital Model catalogues, orders, results and review: the hospital's own lab test and imaging catalogue (versioned, approved; no clinical values shipped), one order line per test, structured results with flags from the hospital's ranges, release (optional two-person), amendments with a reason, the doctor's acknowledgement (critical needs the action taken); stand-alone laboratories unchanged; applied 2026-11-30 | [architecture/Hospital-Orders-and-Results.md](architecture/Hospital-Orders-and-Results.md) |
| Hospital Model laboratory: configurable lifecycle (requested, accepted, sample collected, processing, completed, validated, released, reviewed), specimens (collected, received, rejected with a reason), results with comments, validation by an authorised person before release, doctors see only released results, critical-result alerts (notification, contact, escalation, acknowledgement, trail), Patient Records › Results; part of carehub_20270216, applied 2026-11-30 | [architecture/Hospital-Laboratory.md](architecture/Hospital-Laboratory.md) |
| Hospital Model radiology and clinical reports: the examination lifecycle (requested, scheduled, performed, report draft, verification, released) with the hospital's settings, verification by a second imaging member by default, amendments, accession numbers and DICOM/PACS/RIS-ready interfaces (study link, outbox); report templates for laboratory and radiology (hospital, branch, department; letterhead, logo, page, margins, header, footer, page numbers, approved fields only) with review and four-eyes approval; documents issued on release and kept exactly as issued (template version, data, author, verifier, hash), viewed and printed (browser PDF) from the stored copy; applied 2026-11-30 | [architecture/Hospital-Radiology-and-Reports.md](architecture/Hospital-Radiology-and-Reports.md) |
| Hospital Model continuity of care and communication: hospital appointments (book, move, cancel, arrival, check-in into a visit, missed, follow-up and booking again), patient messages with opt-in consent per channel, preferences, retries and no clinical content (in-app and email; SMS modelled, not configured), staff messages about a patient readable by participants only and not the record, clinical tasks with overdue escalation, work queues, structured SBAR handover, and a monitored database job every 5 minutes; applied 2026-12-01 | [architecture/Hospital-Continuity-and-Communication.md](architecture/Hospital-Continuity-and-Communication.md) |
| Hospital Model extended services: admission (request, approval into an inpatient visit, decline), wards and beds with no double allocation, documented transfers, medication administration kept apart from prescribing and dispensing, discharge summaries with medication reconciliation fixed once signed, procedures (scheduling, assessment with the hospital's own checklist, consent, signed note, observations), referrals with acknowledgement and outcome, configurable chronic disease registers with care gaps and recalls; each a service the hospital turns on (off by default); applied 2026-12-01 | [architecture/Hospital-Extended-Services.md](architecture/Hospital-Extended-Services.md) |
| Hospital Model Phase 2 (encounter): `patients` renamed `encounters`, attending clinician, results back to the doctor and on the chart, follow_ups locked down; applied 2026-11-29 | [architecture/Hospital-Phase-2-Encounter.md](architecture/Hospital-Phase-2-Encounter.md) |
| Hospital Model Phase 1 (foundation): facility structure and services, unit scope, hospital roles, configuration versions, audit events; migration not yet applied | [architecture/Hospital-Phase-1-Foundation.md](architecture/Hospital-Phase-1-Foundation.md) |
| Hospital Model Phase 0: clinical roles and boundary in the database, clients as the patient identity, atomic clinical writes | [architecture/Hospital-Phase-0.md](architecture/Hospital-Phase-0.md) |
| Receivables / payables, debt import and export, supplier summary, customer credit accounts, POS stock limits | [architecture/Debt-Accounts-and-POS-Stock-Limits.md](architecture/Debt-Accounts-and-POS-Stock-Limits.md) |
| Business directory and discovery | [architecture/CareHub-Business-Directory-and-Discovery.md](architecture/CareHub-Business-Directory-and-Discovery.md) |
| Maps: CareFind on Leaflet and OpenStreetMap only (no paid map API); CareHub Google Maps display with OpenStreetMap fallback | [architecture/Maps.md](architecture/Maps.md) |
| CareFind geospatial services (2026-12-20, CODE_AUDIT A159): free and open-source maps (Leaflet, configurable OSM tiles), place search (Nominatim, submit only, 1/s, cached), road routing through the server's `/api/maps/route` on CareFind's own OSRM or Valhalla (off until configured; demo servers refused in production), Google Maps link only as an optional handoff; location only after the patient acts, with manual selection; no Google key needed | [architecture/CareFind-Geospatial-Services.md](architecture/CareFind-Geospatial-Services.md) |
| Security advisor baseline: what was fixed, what is accepted and why | [architecture/Security-Advisor-Baseline.md](architecture/Security-Advisor-Baseline.md) |
| Cost price as a data-level permission: who may read products.cost_price, product_costs() | [architecture/Cost-Price-Access.md](architecture/Cost-Price-Access.md) |
| CareFind for guests (MED Market without an account), nearby-first medicine search, sharing links instead of files | [architecture/CareFind-Guest-Access-Nearby-Search-and-Link-Sharing.md](architecture/CareFind-Guest-Access-Nearby-Search-and-Link-Sharing.md) |
| CareFind News and MED Market programme (2026-12): Phase 0 audit, six-phase plan, progress, decisions, test report | [carefind/CAREFIND_IMPLEMENTATION_PLAN.md](carefind/CAREFIND_IMPLEMENTATION_PLAN.md), [progress](carefind/CAREFIND_IMPLEMENTATION_PROGRESS.md), [decisions](carefind/CAREFIND_TECHNICAL_DECISIONS.md), [tests](carefind/CAREFIND_TEST_REPORT.md) |
| CareFind Shop demonstration catalogue (2026-12): 23 real Carefind pharmacy products listed with CC0 photos served from CareFind, how they were chosen, list and undo scripts | [architecture/Shop-Demo-Catalogue.md](architecture/Shop-Demo-Catalogue.md) |
| CareFind SEO and AI search visibility: crawler pages, structured data, slug URLs, sitemaps, IndexNow | [architecture/SEO-and-AI-Search-Visibility.md](architecture/SEO-and-AI-Search-Visibility.md) |
| Launch checklist for 2026-12-10: owner steps (scheduler, leaked passwords, backups), decisions, smoke test, launch-day monitoring, rollback | [launch/2026-12-10-launch-checklist.md](launch/2026-12-10-launch-checklist.md) |
| Production readiness, performance | [architecture/Production-Readiness.md](architecture/Production-Readiness.md), [architecture/Performance-and-Resilience.md](architecture/Performance-and-Resilience.md) |
| Sales corrections permissions: Process refunds, Edit sales, Delete sales as independent role switches; the roles guard they rely on (captured from production in carehub_20270322) | [architecture/CAREHUB_SALES_PERMISSION_MODEL.md](architecture/CAREHUB_SALES_PERMISSION_MODEL.md) |
| Core tables baseline: `businesses`, `staff`, `roles` as created before the migrations folder; what is still only in production | [architecture/Core-Tables-Baseline.md](architecture/Core-Tables-Baseline.md) |
| Refund accounting: return conditions (saleable / damaged / expired), restock, historical cost, cost-of-sales reversal | [architecture/CAREHUB_REFUND_ACCOUNTING.md](architecture/CAREHUB_REFUND_ACCOUNTING.md) |
| Receivables by customer, supplier accounts, one payment across chosen transactions | [architecture/CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md](architecture/CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md) |
| Product movement history: per-product stock ledger, summary, sales figures, direct-edit journal | [architecture/CAREHUB_PRODUCT_MOVEMENT_HISTORY.md](architecture/CAREHUB_PRODUCT_MOVEMENT_HISTORY.md) |
| Financial Reports date selection: day, month, year, custom range in the business timezone | [architecture/CAREHUB_FINANCIAL_REPORT_DATE_FILTERS.md](architecture/CAREHUB_FINANCIAL_REPORT_DATE_FILTERS.md) |
| CareHub interface (2026-12-17): one page layout for every module, layout / chart / visually-hidden tokens, Tabs, ActionMenu, TrendChart, ChangeIndicator; dashboard Sales performance (7 / 30 complete days against the period before, Owner and View reports only); Reports charts; responsive QA at five viewports. POS layout, stock list rows and website templates are in their own notes | [architecture/CareHub-Interface-Design-System-and-Dashboards.md](architecture/CareHub-Interface-Design-System-and-Dashboards.md) |
| POS cart at 100% zoom and recipient details (2026-12-17): Current Sale panel layout (products list keeps its own scroll area, payment details scroll beneath, Total / Hold / Charge pinned); optional Recipient Details (name, note, signature) on the sale, its receipts (print, PDF, share, thermal) and the customer's credit transaction record with Print, Save PDF and Share; migration carehub_20270408 (applied 2026-12-18, A138) | [architecture/POS-Cart-Layout-and-Recipient-Details.md](architecture/POS-Cart-Layout-and-Recipient-Details.md) |
| Linting | [architecture/Linting.md](architecture/Linting.md) |
| Held draft migrations | [architecture/pending-migrations/README.md](architecture/pending-migrations/README.md) |
| Platform programme Parts A–B (2026-12-16, reworked and applied 2026-12-17; live in CareHub, CareFind not deployed (A48)): publication per product and channel on production's `product_publications` (CareFind, website; Activate / Pause for every channel; audit in `audit_log`); a business website per business (industry templates, draft and publish, /site/<slug>, subdomain and verified custom domains, enquiries, appointments, promotions, reviews); website orders on the shop order and payment flow with the channel recorded and checked per line (carehub_20270332–20270336; `_32`/`_33` are captures of what is live) | [architecture/Product-Publication-and-Business-Websites.md](architecture/Product-Publication-and-Business-Websites.md) |
| Commerce Management Centre (2026-12-18; migration applied to production, then the code merged and pushed to `main`, so live in CareHub; CareFind not deployed (A48); CODE_AUDIT A142): the Online Store becomes one centre (Overview, Products, Orders, Payments, Storefront, Activity, Settings) over the one catalogue, order system and payment engine; unified Add product; product and order drawers; read-only payment, refund, payout, reconciliation and activity views (`carehub_20270409`, no write path); guided five-step website setup and readiness checklist; CareFind store page `/store/<business>` | [architecture/Commerce-Management-Centre.md](architecture/Commerce-Management-Centre.md) |
| Platform programme Part C (2026-12-16, applied 2026-12-17; live in CareHub): employee records and job history, documents, attendance (server-time clocking, terminals as an integration boundary, shifts, the day calculation, corrections with approval), recruitment, onboarding, exit and rehire, leave (balances, sickness privacy), payroll (no statutory calculation; confidential), performance, training, formal records, self-service, reports; the daily and hourly HR jobs run in pg_cron (carehub_20270328–20270331 and 20270337, applied 2026-12-17) | [architecture/HR-and-Attendance.md](architecture/HR-and-Attendance.md) |
| Purchase expiry in Inventory, purchase payment filter, debt payment dates (2026-12-20; migration carehub_20270412 applied to production 2026-12-20; CODE_AUDIT A157): a purchase line's expiry sets the product's expiry, keeping the soonest date while older stock remains; Purchases has a Payment status filter (Paid / Partially paid / Unpaid); Debts filter dates by the latest payment (default) or the date recorded, with a Last paid column | [architecture/Purchase-Expiry-and-Payment-Filters.md](architecture/Purchase-Expiry-and-Payment-Filters.md) |
| Purchase receiving and payments (2026-12-19/23, carehub_20270410 and 20270419–20 applied 2026-12-26; builds on the expiry and payment filter of carehub_20270412, applied): save a purchase as a draft order and receive it in full or in parts (stock moves only on receipt, each receipt one `record_purchase` transaction, retry-safe); each delivery's batch keeps its own expiry (Inventory's expiry rule is carehub_20270412's); a product's batches with their purchase; purchase payments as transactions with reference and request key, reversal instead of overwrite, the Payment status filter now derived from the payments (a bounced payment no longer counts), a Payment date period (Today, Yesterday, This week, This month, Custom) and a Payment activity tab (CODE_AUDIT A162–A163) | [architecture/Purchase-Inventory-Sync.md](architecture/Purchase-Inventory-Sync.md) (§ Drafts, receiving and expiry), [architecture/Purchase-Payment-Tracking.md](architecture/Purchase-Payment-Tracking.md) |
| Salary payments and personnel costs (2026-12-23, carehub_20270421 applied 2026-12-26): salaries, allowances and bonuses recorded in HR ▸ Payroll ▸ Salary payments (never in Expenses); one aggregate "Personnel expenses" in Financial Reports for the Owner, payroll and the Owner-given *See personnel cost totals* switch; operating-only figures, labelled so, for everyone else; no money is sent (disbursement requirements documented) (CODE_AUDIT A164) | [architecture/HR-and-Attendance.md](architecture/HR-and-Attendance.md) (§ Salary payments and personnel costs) |
| ADR delivery status (2026-12-23, carehub_20270422 applied 2026-12-26): "delivered" only when an alert to the company was written; "Company not listed? Enter company manually." with a reviewer-only contact e-mail on CareHub and CareFind; reviewers see routed cases not confirmed as delivered and retry them (CODE_AUDIT A165) | [architecture/ADR-Facility-Company-Routing.md](architecture/ADR-Facility-Company-Routing.md) (§ Delivery status) |
| ADR company identification (2026-12-28, carehub_20270447 and 20270448 applied 2026-12-28): the company answer is always saved; reviewers are alerted when a company named on waiting reports registers, and confirm the match (CODE_AUDIT A175) | [architecture/ADR-Facility-Company-Routing.md](architecture/ADR-Facility-Company-Routing.md) (§ When the company registers later) |
| ADR company routing reliability (2026-12-28, carehub_20270449 applied 2026-12-28): a failed company save is retried on the saved product; company names read by report; one alert per routed product (CODE_AUDIT A176) | [architecture/ADR-Facility-Company-Routing.md](architecture/ADR-Facility-Company-Routing.md) (§ Company names and alerts per product) |
| NAFDAC handoff, regulatory status, ICSR completeness, follow-up versions, duplicate review, PV review queue and figures, E2B corrections (2026-12-29; `carehub_20270451` to `20270453` applied 2026-12-29). Nothing is sent to NAFDAC or UMC (CODE_AUDIT A177) | [carehub/NAFDAC_UMC_PHARMACOVIGILANCE_INTEGRATION.md](carehub/NAFDAC_UMC_PHARMACOVIGILANCE_INTEGRATION.md) |
| One Business Wallet for every CareHub service (2027-01-02, `carehub_20270465` applied 2027-01-02, **switch-over not run**): one prepaid balance and ledger for SMS, plans and later services, customers' earnings kept apart, one Add Money, one history, administrator overview with audited adjustments (CODE_AUDIT A182) | [architecture/Unified-Business-Wallet.md](architecture/Unified-Business-Wallet.md) |
| NAFDAC e-Reporting (2026-12-31; `carehub_20270459` and `20270460` applied 2027-01-01): the form's fields in both apps, a submission register, manual submission with evidence, and a worker (`services/nafdac-worker`) that is locked until NAFDAC permits it and its form is verified (CODE_AUDIT A180) | [carehub/NAFDAC_EREPORTING.md](carehub/NAFDAC_EREPORTING.md) |
| Bulk SMS (2026-12-24, carehub_20270423 to 20270426 applied 2026-12-24 with everything switched off; development only): prepaid SMS wallet with its own ledger, recipients with recorded consent and opt-outs, composer with exact pricing, queue without duplicate sends, delivery reports, sender IDs, Super Admin panel. Permission wording versions and alerts added 2026-12-27 (carehub_20270440 and 20270441, applied). The owner can buy SMS credit from the business wallet (carehub_20270446, applied; pilot business only). Simpler workflow and automatic access for approved businesses, 2027-01-01 (carehub_20270463, applied; sending on since the same day). ₦12 a part since 2027-01-01; CODE_AUDIT A167 | [bulk-sms/BULK_SMS_ARCHITECTURE.md](bulk-sms/BULK_SMS_ARCHITECTURE.md) |
| Purchase lines marked "Already added by hand" (2026-12-26, carehub_20270430 applied 2026-12-26): a marked line counts its quantity as received, so Edit Purchase, bulk edit and delete never add its stock twice; a marked line that matched no product is locked like a pre-ledger line (CODE_AUDIT A173) | [architecture/Purchase-Inventory-Sync.md](architecture/Purchase-Inventory-Sync.md) (§ Lines marked "Already added by hand") |
| Conflicts answered once, and outages told from wrong passwords at sign-in (2026-12-27, carehub_20270434 applied): a stale save is refused with HTTP 409 instead of being retried by PostgREST without end; both apps' sign-in pages say when the server could not be reached (CODE_AUDIT A174) | [architecture/Performance-and-Resilience.md](architecture/Performance-and-Resilience.md) (§ 5) |
| Faizal Pharmacy feedback (2026-12-30, `carehub_20270455` to `20270458`, applied 2026-12-31): Blind Sales, automatic prices and bulk price update, Stock Validation order and filters, inventory row menu, external stock transfers, separate expiry notifications | docs/architecture/Faizal-Pharmacy-Feedback-Audit-and-Plan.md |
