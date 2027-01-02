# Code Audit: Open Items

The open problems in the CareHub ecosystem, each with evidence, a severity and what would close it. Read it before a
change (`CLAUDE.md` / `AGENTS.md`); when you close or find an item, update it here in the same change.

- **Verified** means checked against the code at the stated commit or the live database on the stated date. Nothing
  here is inferred from comments or docs alone.
- Severity: **High** (security or data exposure, act soon), **Medium** (integrity, governance or a defect waiting to
  happen), **Low** (hygiene, tooling, debt).
- Detailed audits live in `docs/audits/`; this file indexes their open items rather than repeating them (section 3).

Last full review: 2026-11-02, against `main` at `c52f666` and the live Supabase project `szdybxmgmhndoytqanfb`.

## 1. Summary

| ID | Severity | Area | Item | Status |
|---|---|---|---|---|
| A1 | High | Security / ADR | PV routing P0-1 fix is live but was never probed live; the trigger is the only barrier | **Closed 2026-11-02**: probed live, holds |
| A2 | Medium | Governance | `export_logs` is not append-only: platform admins can edit or delete export records | **Closed 2026-11-02**: append-only, applied live |
| A3 | Medium | Process | 27 migrations say "not applied", "draft" or "review only" but are all live; a live migration also sits in `pending-migrations/` | Open |
| A4 | Medium | Security | Supabase security advisor: 2 errors and several actionable warnings | **Reviewed 2026-11-23**: `carehub_20270204_security_advisor_a4` fixes grant drift (anyone could inflate purchase patterns, write views under another customer, read others' browsing history; any user could read marketplace revenue), 3 search_paths, 1 trigger grant; applied and probed live 2026-11-23. Rest accepted with reasons; owner step: leaked-password protection; follow-up: `adr_icsr_missing`. See Security-Advisor-Baseline.md |
| A5 | Medium | Quality | React hook rules are not linted | **Closed 2026-12-02** for hook order: `eslint-plugin-react-hooks` 5.2.0 in both apps, `rules-of-hooks` an error (one deliberate, explained exception in `useQueryParamAction`), `exhaustive-deps` a warning (104 CareHub, 75 CareFind) to triage module by module. See Linting.md §7 |
| A6 | Medium | Data model | `plan_catalog` and `business_subscriptions` are unused mirrors; the Plan Catalog screen edits prices checkout ignores | Open: owner decision |
| A7 | Low | Admin | Hard delete of a business is selectable again | Open: owner decision. Since 2026-12-14 (A109) the Delete business dialog needs DELETE typed; a reason and an audit entry are still missing |
| A8 | Low | Tooling | CodeRabbit reviews never run on PRs to `main` | Open |
| A9 | Low | Debt | About 600 `no-unused-vars` warnings | Open, tracked in Linting.md |
| A12 | High | POS (production defect) | Re-holding an edited held sale is refused (`permission denied for table sales`); duplicate held sales; carts lost when leaving the POS | **Closed 2026-11-02**: grant live, app deployed and in use; owner review of 4 double-charged pairs pending |
| A13 | Medium | Importer operating models | Every spec section implemented (gap review 2026-11-04); applied to production 2026-11-04 and probed; two owner decisions and one proposal open | Open: owner decisions |
| A14 | Medium | Payments | Reported ~1% reduction in amounts: not reproduced in code or live data; Paystack's fee was not stored, so bank deposits could not be matched to payments | Open, **blocked by A48**: checked 2026-11-23, all 12 settled payments still have no fee; the fee code (Nov 4) never reached CareFind production. Closes after A48 is fixed and the `fees` step has run |
| A15 | Medium | Expenses | The expense budget lived only in the browser, per month: it vanished at each new month, on another device and for staff | Open: migration applied 2026-11-04; the reporting Owner opens Expenses once on the original device |
| A16 | Low | Expenses (data model) | Expenses had no payment status (every expense recorded as already paid) | **Closed 2026-11-09**: payment status, history and Record payment; migration applied and probed |
| A17 | Medium | Inventory (bulk delete) | Bulk delete / delete all and re-upload / restore through checked database functions | **Closed 2026-11-10**: applied with owner approval and probed |
| A18 | Low | Data hygiene | 6 products have no `business_id` (visible to no business; untouched by any business action) | Open: review and remove or reassign |
| A19 | Medium | Clients (bulk delete) | Client bulk delete and restore through checked database functions | **Closed 2026-11-10**: `carehub_20270111_client_bulk_delete` applied with owner approval and probed |
| A20 | Medium | Expenses (bulk delete) | Expense bulk delete and restore with payment history | **Closed 2026-11-10**: `carehub_20270112_expense_bulk_delete` applied with owner approval and probed |
| A21 | Medium | Debts (bulk delete) | Debt bulk delete and restore; sale / purchase debts kept (they are synced by source) | **Closed 2026-11-10**: `carehub_20270113_debt_bulk_delete` applied with owner approval and probed |
| A22 | Medium | Purchases (bulk edit / delete) | Purchase bulk edit through edit_purchase; delete takes stock back (kept when sold), restore puts it back | **Closed 2026-11-10**: `carehub_20270114_purchase_bulk_edit_delete` applied with owner approval and probed |
| A23 | Low | Purchases (import / export) | Bulk upload and Excel/CSV export; the export audit needed `purchases.*` in `record_export_audit`'s allow-list | **Closed 2026-11-11**: `carehub_20270115_purchase_export_audit` applied with owner approval and probed |
| A24 | Medium | Expenses (set new budget) | A used-up budget could only be edited (history rewritten, old spending counted against the new amount) | **Closed 2026-11-11**: `carehub_20270116_expense_new_budget` applied with owner approval and probed |
| A25 | Medium | Data exposure (cost price) | `products.cost_price` is readable by every member of a business; the new POS cost switch is display-only | Step 1 (screens) done 2026-11-16. **Step 2 (data level) 2026-11-22**: `carehub_20270202_cost_price_access` (can_view_cost_price, product_costs) and `carehub_20270203_cost_price_column_guard` (column closed to API roles); CareHub reads costs through product_costs. Part 1 applied and probed 2026-11-23; app deployed; **part 2 applied 2026-11-30** (version 20261130203332, owner go-ahead) and probed live: the column is closed to anon and authenticated, costs come only through product_costs. **Closed** (follow-up `stock_batches.cost_price` stays open). Follow-up: `stock_batches.cost_price` (no data today). See Cost-Price-Access.md |
| A26 | Medium | Debts / suppliers / credit accounts | Debt payment history, guarded hand-recorded debts, supplier accounts, account payments and debt import needed `carehub_20270117_debt_and_supplier_accounts` (unapplied, it was the cause of the 2026-11-15 "debt upload not working" report); Record Debt linking added | **Closed 2026-11-15**: applied with owner approval (version 20261115205734) and probed |
| A27 | High | POS (production defect) | An Owner's sales at a branch location are refused: "This sale is not authorized for your account." | **Closed 2026-11-15**: `carehub_20270118_sale_guard_branch_owner` applied with owner approval (version 20261115222717) and probed; a first version refused every sale for 72 s and was rolled back (see item) |
| A28 | Low | Suppliers (contact list) | Supplier list with contact details, import and export needs `carehub_20270119_supplier_directory` (new table; nothing existing changes); until applied the screen is as before | **Closed 2026-11-15**: applied with owner approval (version 20261115224942) and probed |
| A29 | Medium | Clients / POS (defect) | Resuming a held sale restored only the customer's name: a renamed client, or one sharing a name, was charged without (or to the wrong) client record | **Closed 2026-11-16**: re-picked by `client_id`; tested (fails on the old code) |
| A30 | Low | Clients (data integrity) | Any member can overwrite `clients.visit_count` / `total_spend` through the API (no guard); `anon` holds table grants on `clients` (RLS denies every row) | **Closed 2026-11-16**: `carehub_20270122_client_totals_guard` applied with owner approval (version 20261116104753); Owner or staff given access only |
| A31 | Medium | Clients / suppliers (opening balances) | A "we owe" debt linked to a client would have been listed and paid as a supplier; opening balances need one per client | **Closed 2026-11-16**: applied with owner approval (version 20261116092716), probed, then the app change deployed |
| A32 | Low | Debts (data hygiene) | 8 credit-sale debts have no `client_id`, some although their sale is linked to a client; Debts' Link to clients covers hand-recorded debts only | **Closed 2026-11-16**: `carehub_20270121_link_credit_sale_debts` applied with owner approval (version 20261116102618); 3 linked, 5 have no client to link |
| A33 | High | Uploads / debts / POS / Purchases | Inventory upload lost rows (generic-name duplicate rule, line breaks, .xlsx read as text, rows dropped uncounted); a failed purchase debt was reported as recorded; no supplier phone in Record Purchase or the purchase template; POS showed no price for out-of-stock products | **Closed 2026-11-16**: app only, no database change; tested |
| A34 | High | Hospital (clinical data access) | Every member of a business, in any role, can read, change and delete all clinical records through the API; deleting a patient cascades away their history; no clinical audit | **Closed 2026-11-17**: `carehub_20270124_hospital_access` applied with owner approval (version 20261117092614) and probed |
| A35 | High | Hospital (model boundary) | Hospital tables accept any business type; an owner can change their own `business_type` through the API | **Closed 2026-11-17**: `carehub_20270124_hospital_access` applied with owner approval and probed |
| A36 | High | Hospital (production defect) | Doctor → Lab / Imaging send fails (unknown `patient_name` column) and leaves partial records; jsonb read with `JSON.parse`; dispensing discharges the patient | **Closed 2026-11-17**: `carehub_20270125_hospital_identity_and_workflow` applied (version 20261117092916) and probed; app deployed |
| A37 | Medium | Hospital (schema) | The eight hospital tables, their policies and grants are not in `supabase/migrations/`; `anon` holds full grants including TRUNCATE | **Closed 2026-11-17**: `carehub_20270123_hospital_schema_baseline` (version 20261117092425) + `carehub_20270124` applied |
| A38 | Medium | Hospital (data model) | Two patient identities: Reception writes `patients`, the hospital "Patients" menu and the rest of CareHub use `clients` | **Closed 2026-11-17**: `clients` is the identity (owner); `carehub_20270125` applied; 3 test clients at pharmacies left for the owner |
| A39 | High | Business directory (visibility) | 215 bulk-imported directory listings never reached Manufacturer / Importer companies: Field Report showed verified listings only, the report link refused them, Facility Discovery never read the directory | **Closed 2026-11-18**: `carehub_20270126_directory_listings_in_field_and_discovery` applied with owner approval (version 20261118114804) and probed; app deployed |
| A40 | Medium | CareFind delivery map (XSS) | The delivery-tracking map put the pickup station's name and the delivery address into popup HTML unescaped | **Closed 2026-11-18**: popups built from text nodes during the Google Maps switch; tested |
| A41 | Low | POS (usability defect) | The product search text stayed in the box after a product was picked from the grid; the cashier deleted it by hand | **Closed 2026-11-19**: app only, `pickProduct` clears it on a successful add; tested (fails on the old code). See POS-Barcode-Scanning.md |
| A42 | Medium | Stock Validation (expiry dates) | A stock count could adjust quantities but not correct expiry dates; corrections were made elsewhere with no trace in the count history | **Closed 2026-11-19**: `carehub_20270129_stock_count_expiry` applied with owner approval (version 20261119081658) and probed; app deployed after it. See Stock-Ledger.md |
| A43 | High | ADR (facility reports never reach the company) | Facilities' company selections were saved but auto-routing, the reviewer queue and reviewer alerts were public-only (0 routes on 50 facility reports); the picker listed nothing until Search was pressed; a changed selection on a facility draft was added, not replaced | **Closed 2026-11-19**: `carehub_20270130_adr_facility_company_routing` applied with owner approval (version 20261119085426; owner chose auto-routing for facilities) and probed live end to end; app deployed after it. See ADR-Facility-Company-Routing.md |
| A44 | Medium | Purchases (totals vs Purchase Summary) | Purchases figures were all-time while the list and the summary followed their own selections (summary opened on this month); the summary re-added lines (a line without a quantity counted 0, kobo drift); an uploaded row without a quantity blocked its whole purchase | **Closed 2026-11-19**: `carehub_20270131_purchase_totals_reconcile` applied with owner approval (versions 20261119110201/110347/110416) and probed live; app deployed after it. Sub-kobo fractions in some stored totals noted (see Purchases-Totals-Reconciliation.md) |
| A45 | Low | Notifications (sales velocity, expiry) | Sales velocity opened the general Reports page (no breakdown; no slow-moving group); expiry alerts opened the whole Inventory list and did nothing when it was already open | **Closed 2026-11-19**: app only; Stock Management Sales velocity (fast / steady / slow / not moving) and Expiry tabs, one shared rule, kind-based links; tested (fail on the old wiring). See Stock-Alert-Breakdowns.md |
| A46 | High | CareFind SEO / AI search | A static canonical and title in index.html made every page a duplicate of the homepage; crawlers that do not run JavaScript (all AI crawlers) got an empty page; the sitemap listed 5 URLs; no structured data; bare-UUID URLs; no change times or indexing pings | **Closed 2026-11-22**: crawler pages (dynamic rendering, same page models as the app), JSON-LD, slug URLs (old links still work), live sitemaps, robots.txt / llms.txt, daily IndexNow; `carefind_20270201_seo_updated_at` (change times) applied with owner approval, verified and probed live. Owner: verify carefind.app in Search Console / Bing Webmaster Tools. See SEO-and-AI-Search-Visibility.md |
| A47 | High | Data exposure (cost price, cross-business) | Any signed-in user of any business (or none: CareFind sign-up is open) could read `products.cost_price` of every product listed on CareFind through the policy "public can view listed products" (11,122 costs, 14 businesses, verified 2026-11-22) | **Closed 2026-11-30**: part 2 (carehub_20270203, version 20261130203332) applied and probed; anon and other businesses are refused the column; the public listing reads through carefind_products. See Cost-Price-Access.md |
| A48 | High | Deployment (CareFind) | CareFind production has not been deployed since 2026-10-21 (`6248c0f`): every push to `main` since builds only a Preview of the Vercel project `healthcare-ecosystem`, while `carehub` deploys to Production. 61 commits touching CareFind or shared packages are not live (fee recording, SEO pages, carefind.app canonical, among others). Verified 2026-11-23 from GitHub deployment records and the live job slots (the steps that run are exactly those of `6248c0f`) | **Fixed 2026-12-22** (owner, Vercel project `healthcare-ecosystem`): production branch set to `main`, custom production domains auto-assigned, domains checked. `96d860d` deployed to production 2026-12-22 11:15 UTC and verified live on www.carefind.app. Earlier history: Open: owner, Vercel project settings (see §A48). **Update 2026-12-04:** GitHub shows one further Production deployment, `7fc4ffb` on 2026-11-26; pushes since then are still Preview-only **Update 2026-12-09 (still open, corrected):** CareFind production moves only now and then, apparently by a manual promotion in Vercel: `Production – healthcare-ecosystem` exists for `6991a3a` (2026-12-08) and `a08d4b5` (2026-12-09), each 4 to 11 minutes after its Preview, and for no other push (`878ef8b`, `dc65f1c`, `5ad2f13`, `976c225` are Preview only; `976c225` had no Production 21 minutes after its Preview). CareHub deploys every push. Until production is automatic, each CareFind change needs someone to promote the latest `main` Preview in Vercel (Deployments, the commit, Promote to Production) |
| A49 | High | Scheduling | The every-minute database scheduler (`email-outbox-carehub`, `email-outbox-carefind`) has failed every run since it was created (2026-09-28; 81,475 failures each) because its Vault secrets were never set. Email, payment reconciliation, refunds, withdrawals, vendor release and order expiry run only once a day (Vercel Hobby cron) | Open: owner, Supabase Vault (see §A49) **Update 2026-12-09:** still open. In the 24 hours to 07:11 UTC both jobs failed all 1,440 runs, every one `job startup timeout`; `vault.secrets` is still empty. Both owner steps in §A49 are needed (Vault secrets, and `cron.use_background_workers`). Listed as a launch item in [docs/launch/2026-12-10-launch-checklist.md](../docs/launch/2026-12-10-launch-checklist.md) |
| A50 | Medium | Pricing (wholesale / retail) | Pharmacy feedback 2026-11-25: optional wholesale and retail prices in Inventory, Purchases, templates and POS; the POS price guard must accept the wholesale price. Also: bulk delete hard to find, no pagination on phones, page reset after a delete, requisition cost required | Open: migration `carehub_20270205` **applied 2026-11-25** (version 20261125154202) and probed, then app deployed; owner decision on wholesale-price visibility; follow-ups listed (see §A50) |
| A51 | High | CareFind (guests, search, sharing) | Feedback 2026-11-25: MED Market refused visitors who are not signed in (`ecommerce_products` read fails for anon through products → business_claims → `is_platform_admin`); medicine search fetched the 100 newest matches before any distance sort; shared posts sent WhatsApp the media file instead of a link | Open: app done and tested; migrations `carefind_20270206_guest_shop_read` and `carefind_20270207_nearby_product_search` **applied 2026-11-26** with owner approval and probed; app reaches users only after A48. See §A51 |
| A52 | High | Hospital (authorization, foundation) | Second hospital audit (2026-11-29, Hospital-Model-Audit-2026-11-29.md), confirmed on PGlite: the department fulfilling an order can rewrite it (N3); any clinical role can set any visit status, reg no not unique (N4); the diagnosis reaches every role through the thread (N5); `javascript:` imaging links (N6); non-atomic Triage / Lab / Imaging, duplicate lab results (N7); a hospital Cashier can edit patient identity (N18). Also no facility structure, service activation, unit scope, configuration versioning or audit of views / setup / permission changes | **Closed 2026-11-29**: `carehub_20270208_hospital_foundation` applied with owner approval in three parts (versions 20261129185125/190212/190446) and probed live as the real hospital roles; app deployed. See Hospital-Phase-1-Foundation.md |
| A53 | High | Hospital (clinical workflow defect) | A visit sent only to the lab or imaging (or whose orders finish after dispensing) stays `at_lab` forever, and an `admitted` visit has no exit: the patient can never be registered again (N1). Lab results and imaging reports are not shown on the Doctor screen (N2) | Owner decided 2026-11-29: back to the doctor's queue. **Closed for results 2026-11-29**: `carehub_20270209_hospital_encounters` applied (version 20261129201231) and probed live: the last result returns the encounter to the doctor, and the results are on the doctor's chart. Admitted encounters still have no exit (inpatient module). See Hospital-Phase-2-Encounter.md |
| A54 | Low | Tests | The USB-scanner tests (`Purchases.test.jsx`, `Clients.scanner.test.jsx`, `Expenses.scanner.test.jsx`) fail intermittently in full CareHub runs (2026-11-29: 1, then 3 of them) and pass when run alone: they depend on key-timing timeouts under load | **Closed 2026-12-02**: the cause was real time between simulated keys (each key re-renders the screen; under load one render exceeded the detector's 50 ms gap). The four scan helpers (Purchases, POS, Clients, Expenses) now run the burst at a held clock (`src/test/scannerPace.js`, with its own test: a 60 ms-gap burst is a scan with it and not without); the product threshold is unchanged. **Recurred 2026-12-07** (Debts failed in a coverage run): five scanner test files written since did not use the helper (Debts, Inventory, Master Catalog, Stock Validation, Stock Transfers). All five now do; with a 60 ms stall injected between keys the four that had no protection failed 36 tests before and none after. `scannerPace.test.js` now fails if any test file that types a scan key by key does not use `atScannerPace` |
| A55 | Medium | Hospital (clinical table outside the controls) | `follow_ups` (live, empty, unused by the app, in no migration) still had pre-Phase-0 protections: one FOR ALL policy by business membership (any business type), every privilege to anon, ON DELETE CASCADE from the visit. Found 2026-11-29 while renaming `patients` | **Closed 2026-11-29**: `carehub_20270209_hospital_encounters` applied and probed (pharmacy and anon refused): version-controlled, doctor/reception only, unit scope, no deletes, audit |
| A56 | Medium | Hospital (data shown but not saved) | The Doctor screen showed Follow-up Date, Follow-up Clinic, "Lab Tests Ordered" and "Imaging Requested" fields that were never sent: a booked follow-up was lost, and tests typed there were never requested (only the "Send Patient To" lists were). Found 2026-11-30 while building the consultation workflow | **Closed 2026-11-30**: `carehub_20270213_hospital_nursing_consultation` applied and probed (the follow-up was booked): the consultation books the follow-up (`follow_ups`) with the consultation; the dead free-text fields are removed and the screen says tests and scans are requested under "Send Patient To" |
| A57 | Medium | Hospital pharmacy and stock | Rx Inbox's "Mark as Dispensed" never took stock: hospital medicines left the shelf with no stock change and no ledger row, and the stock shown was matched by product name. Partial supply, unavailability and the pharmacist's review were not recorded at all. Found 2026-11-30 | **Closed 2026-11-30** (`carehub_20270214_hospital_pharmacy`, applied and probed live): dispensing takes the quantity through `apply_stock_change` (movement `dispense`, key per event), never more than on hand; partial, unavailable (with reason) and review events are kept; see `docs/architecture/Hospital-Pharmacy.md` |
| A58 | Low | Accessibility (shared Card) | The design-system `Card` dropped every prop except `children`, `style`, `onClick` and `className`, so `aria-label`, `aria-busy` and `aria-hidden` set on Cards (POS loading skeletons, hospital screens) never reached the page. Found 2026-11-30 | **Fixed 2026-11-30**: `Card` passes `aria-*`, `data-*` and `id` through (nothing else); `components/ui/__tests__/card.passthrough.test.jsx` |
| A59 | Medium | Hospital pharmacy (bypass) | After `carehub_20270214`, the earlier one-step `dispense_prescription` stayed callable for the then-deployed app: a pharmacy member could call it directly and mark every item dispensed without the pharmacist's verification or any stock movement. Kept deliberately for the release order. Found 2026-11-30 | **Closed 2026-11-30** (`carehub_20270215_hospital_pharmacy_retire_one_step`, applied and probed live): EXECUTE withdrawn from `authenticated`; the app's unused `dispensePrescription` removed; see `docs/architecture/Hospital-Pharmacy.md` |
| A60 | Medium | Hospital lab and imaging results | Lab results were one free-text value per test with no units, ranges or flags; nobody released or validated them, a correction overwrote nothing because nothing could be corrected, and no doctor ever confirmed reading a result (a critical one included). The Doctor's "stat" priority was saved as routine. Found 2026-11-30 | **Closed 2026-11-30** (`carehub_20270216_hospital_orders_results`, applied 2026-11-30 in seven parts and probed live as the real hospital roles): the hospital's own catalogue; one line per test; values with the range applied and a computed flag; release (optional two-person); amendments with a reason, released again; acknowledgement of every released result version; "stat" is urgent; extended into the laboratory module (specimens, validation before release, doctors read only released results, critical-result alerts with escalation); see `docs/architecture/Hospital-Orders-and-Results.md` and `docs/architecture/Hospital-Laboratory.md` |
| A61 | Medium | Hospital Setup (clinical forms) | The Clinical forms tab loaded only form and consultation-template versions, so a lab test or imaging procedure added to the catalogue, and the laboratory workflow setting, never appeared once created, and "Set up" made another draft each time (`repositories/setup.js` configVersions filter). Introduced with carehub_20270216's screens; found 2026-11-30 while building radiology | **Fixed in code 2026-11-30** (app only): the query loads every type the tab shows (forms, consultation templates, the lab and imaging catalogue, the laboratory and radiology workflows), checked by `repositories/radiology.test.js` |
| A62 | Medium | Hospital imaging (radiology) | `hospital_imaging_detail` returned every report entry, unreleased ones included, to doctors (the doctor's screens did not show them, but the API did); imaging had no scheduling, no performed step, no verification by a second person and no report document; the one-step `complete_imaging_request` released without any check. Found 2026-11-30 | **Fixed 2026-11-30** (`carehub_20270217_hospital_radiology_reports`, applied 2026-11-30 and verified by a live probe): doctors read released entries only; the examination lifecycle (requested, scheduled, performed, report draft, verification, released) with the hospital's settings; verification (a second imaging member by default) releases and issues the report document; the one-step function is withdrawn from signed-in users; see `docs/architecture/Hospital-Radiology-and-Reports.md` |
| A63 | Medium | Messages (privacy) | `internal_messages` (the business mailbox, every business type) is readable by every member of the business: one policy `business_id IN current_business_ids()`, and its recipients table likewise. A message between two staff can be read through the API by any colleague, a cashier included. Found 2026-12-01 while building hospital staff messages | **Reviewed 2026-12-09 (live, read-only), still open:** wider than first recorded. All three tables (`internal_messages`, `_recipients`, `_files`) have one `FOR ALL` policy scoped only to the business, and nothing checks the sender, so any member can also edit or delete a colleague's message and send one under another name (`sender_staff_id`, `sender_name` are client-supplied). Live reach today is minimal: 1 message, 1 business, sent 2026-07-13. The attachments bucket is worse and is split out as A104. Close by: the owner decides whether the Owner reads all correspondence; then policies for participants (sender, recipients, and the Owner if so decided), the sender stamped by the database from `current_staff_id_for_business()`, read receipts through a function, no client DELETE. See §A63 |
| A64 | Medium | Inventory / Stock Validation / Purchases (pharmacy feedback 2026-12) | Prices could not be corrected in a stock count or a purchase edit; categories fixed to a standard list (uploads turned others into "Other"); a reorder level of 0 became 5 everywhere (`\|\| 5`); Inventory opened on cards and lists before the search box; Edit / Delete off-screen on laptops (14 columns). Found while fixing: `edit_purchase` returned every product's `cost_price` to staff not allowed to see costs | **Closed 2026-12-01** (follow-ups open): migrations `carehub_20270221`–`20270223` applied with owner approval (versions 20261201200706/201449/201732), md5-checked and probed live; app pushed after. See §A64 and Pharmacy-Feedback-2026-12.md |
| A65 | Low | POS (usability) | Owner review 2026-12-01, item 1: after a product was picked the search box cleared but the grid also went back to the full list, so each further product from the same search needed the search typed again; only the card's Add button was clickable | **Closed 2026-12-01**: app only; the box clears and the results stay until another search (Show all products returns the full list); the whole card adds the product; tested (fails on the old code). See POS-Barcode-Scanning.md |
| A66 | Low | Tables (usability) | Owner review 2026-12-01, item 2: no table offered a choice of rows per page; five paged at a fixed 25 or 50, six drew every row, five had "Show more" and Purchases "Load more" | **Closed 2026-12-01**: app only; one shared Pager (25, 50, 100, 200, Custom, All) under every DataTable and under Expenses, Purchases (server pages, chunked under the row cap), the Sales & Accounts report, Reports, Staff Activity and Client Account; first row kept on a size change; tested. Follow-up done 2026-12-02: Purchase History (both tables), Transaction Register (print and spreadsheet now cover every matching entry) and My Company Account (open-ended pager, no count from the server) page the same way. See Table-Rows-Per-Page.md |
| A67 | Medium | Notifications (access control) | Owner review 2026-12-01, item 3: no way to let staff see the business's notifications or to control it; one FOR ALL policy on `staff_notifications` (widening reads would have widened writes); one read_at shared by everyone; `anon` held every privilege and `authenticated` TRUNCATE (verified live 2026-12-01) | **Closed 2026-12-01**: app done and tested; `carehub_20270225_staff_notification_access` **applied 2026-12-01** (version 20261201225342) and probed live as a real owner and staff member. Per-staff grants by category, set by the Owner or a role that manages staff, audited; read-only for granted staff, own read marks; grant drift closed. See Staff-Notification-Permissions.md |
| A68 | Medium | Inventory (duplicate detection) | Owner review 2026-12-01, item 4: a product was flagged as a duplicate when ONE of name or generic name matched, so every brand of a generic was a "duplicate"; the warning had no way to add the product anyway; Clean up grouped transitively and offered to merge different products | **Closed 2026-12-01**: app only; brand name, generic name and strength together (strength read from the name, units made comparable; a blank generic does not decide, a blank strength matches only blank); warning offers Add as a separate product; exact groups; upload uses the same rule; Purchases' name matching unchanged; tested. Master Catalog: `carehub_20270228_catalogue_pairs_generic_strength` applies the same rule to `catalogue_pairs` (**applied 2026-12-02**, version 20261202104329, owner's go-ahead: 143 suggestions became 141; the IV giving sets with differently worded generic names, likely one product, are left to merge by hand). See Product-Duplicate-Detection.md |
| A69 | High | Financial reports (profit) and cost exposure | Owner review 2026-12-01, item 5: Financial Reports had no sales profit; "Net profit" was revenue − expenses − purchases. No cost was recorded at the time of sale (37% of December's lines have none since carehub_20270203). Also found: `sales.items` carries `cost_price` for lines rung by people who could see costs, readable by every member who can read sales | App done and tested: Total sales, Total profit (Σ[(selling − cost) × qty] after discounts and refunds; no-cost lines left out and reported; estimates said), Net profit = profit − expenses, stock purchased not taken off; profit shown with cost permission only. `carehub_20270226_sale_costs` (cost stamped when sold, never blocks a sale, backfill) **applied 2026-12-01** (version 20261201230457) and probed live. Cost on sale lines: **closed 2026-12-02** by `carehub_20270227_sale_lines_without_cost` (version 20261202103901, owner's go-ahead): 5,118 stored sales cleaned with nothing else changed, every new write and new sale audit record stripped; the app no longer sends costs on lines. 5 existing `sale.edited` audit rows keep their costs (append-only: owner decision). See Total-Profit.md |
| A70 | Medium | Pricing (markup) | Owner review 2026-12-01, item 6: the POS showed an unlabelled margin (₦1,350 → ₦1,800 read 25%, expected 33.33% markup); Inventory's per-product column was margin; no screen showed markup | **Closed 2026-12-01**: app only; `lib/pricingMath.js` holds markup (on cost) and margin (on selling price), 2 decimals; POS and Inventory show labelled Markup; aggregates show both, labelled; Purchases auto-pricing uses the same function; tested. See Markup-and-Margin.md |
| A71 | Medium | POS (payment collection) | Owner review 2026-12-01, item 7: Transfer and POS never asked for the amount received (always paid in full); a short cash payment created a debt against "Walk-in" (refused by the database since carehub_20261213); a short split was refused; credit sales had their own charge path | **Closed 2026-12-01**: app only; `paymentPlan.js` and one `charge()`: Amount received for Cash, Transfer and POS; part payments by any method recorded with amount paid, balance and method as credit sales linked to a customer (name required, phone optional); credit deposits with their method; receipts show paid and owed. Debt updates on later payments verified in `record_sale_payment`; tested. See POS-Payment-Collection.md |
| A72 | High | CareFind storage (uploads) | Anyone, signed in or not, can upload any file of any size to the public `news-images` bucket: one INSERT policy for `public` checking only the bucket; no size limit, no MIME list. Found 2026-12-04 (Phase 0, CareFind News audit) | **Fixed 2026-12-04**: `carefind_20270301_news_images_upload_guard` applied with owner approval (version 20261204214432) and probed live (anon refused, own folder only, no anonymous listing); the app uploads resized JPEGs into `<uid>/` (on `main`, live after A48). Follow-up: drop the transitional flat-name branch once A48 is fixed. See §A72 |
| A73 | High | CareFind News (production defects) | Submitting a story throws after the row is saved (button stuck, writer resubmits); list like/save buttons freeze after one tap: `News.jsx` and `NewsEngagementBar.jsx` destructure `{ error }` from repository methods that return nothing since `8b403e5`. Gifting from an article always fails (`gifts.post_id` references `posts`). Views stopped counting (`increment_news_view` is invoker, `news` has no UPDATE policy). Queue position counts only the writer's own submissions. Found 2026-12-04 | **B1, B2, B3, B4, B5, B6, B8, B9 fixed 2026-12-05.** B1 with the A72 hotfix; B5 in Phase 2 (`news_queue_info`); B2, B3, B4, B6, B8, B9 in Phase 4 (`carefind_20270305_news_engagement`: counts on the story, `news_engage` with the shared bar, gifts with `p_news_id`, deduplicated `record_news_view`, Saved articles tab, replies). All three migrations **applied 2026-12-05** and probed live (results in each header); the app reaches users after A48. **B10 fixed in code 2026-12-06** (Phase 5: crawler pages carry the whole story, headings and images in place; live after A48). B11 (old submissions) is the owner's. See §A73 |
| A74 | Medium | CareFind News (privacy) | `saved_news` is readable by everyone (`SELECT USING (true)`): who bookmarked which article is public. Found 2026-12-04 | **Closed 2026-12-05**: `carefind_20270305` dropped the public read policy; owners still read their own rows. Live probe as anon: `saved_news` refused (42501) |
| A75 | Medium | CareFind News (write integrity) | `approve_news` spreads the browser's `edits` into the update (any column, any admin role, audit written from the browser); an author's insert can set counters, `published_at`, any `hero_image_url` and `posting_as_business_id` (credited on crawler pages once approved); `anon`/`authenticated` hold TRUNCATE on the news tables. Found 2026-12-04 | **Closed 2026-12-05**: `carefind_20270303` (applied, probed live: a direct client insert asking for `approved` was stored as pending; inserting counters refused; client UPDATE refused) puts every write path behind table triggers and revokes UPDATE/DELETE/TRUNCATE from client roles; admin edits go through `news_admin_review` (service role only, `news` permission, allow-list, version check, revision, audit, notification). The admin handler calls it (`a277eac`). See §A73 |
| A76 | Medium | CareFind News (schema drift) | The live `news`, `news_reactions`, `news_comments`, `saved_news`, their policies and `increment_news_view` are in no migration file. Found 2026-12-04 | **Closed 2026-12-05** (baseline applied as 20261205113328; no behaviour change, a fresh build now matches). Owner decision still open: the duplicate author foreign keys (`fk_news_author` CASCADE vs `news_author_id_fkey` SET NULL), and the same duplication on `news_comments` (A84) |
| A77 | High | Financial reports (refunds) and stock | Owner review (additional developer review), item 2: a refund recorded money only; returned goods stayed off the shelf unless re-entered by hand in Inventory, with nothing linking the two (17 live refunds, 0 with stock returned on 2026-12-04) | **Closed 2026-12-04**: `carehub_20270301_refund_returns_stock` **applied 2026-12-04** (version 20261204212758, owner's go-ahead) and probed live (rolled back); app done and tested, to deploy: the Owner marks returned items per product; in one transaction the refund and a `return_restock` ledger row per product/batch (linked to the sale and the refund payment) are written, capped at sold − already returned, idempotent on a per-attempt request key; refused whole if stock cannot be restored; delete gives back only unreturned units; edits cannot drop below returned. No per-product movement screen yet (follow-up). See Refund-Stock-Returns.md |
| A78 | Medium | POS (usability, layout) | Owner review (additional developer review), item 1: the product search bar scrolled off screen. Desktop: the Sell view's `height: 100%` resolved to `auto` inside the shell's scrolling content area, so the whole page scrolled (3,132 px in a 768 px window); with a banner, reaching Charge hid search. Phone: search scrolled away above the cart, the floating menu button covered it, and on Held/Recent/Credit it covered the Sell tab | **Closed 2026-12-04**: app only; the Sell view is sized to the visible content area (`useScrollAreaHeight`, follows banners and resizes), so only the grid and the cart scroll; on a phone the search row is sticky, inset to clear the menu, and the POS tabs too; search focused when Sell appears (mouse or keyboard only). Verified in Chromium at desktop, laptop + banner and phone sizes; tested and mutation-checked. See POS-Search-Always-Visible.md |
| A79 | High | CareFind News (privacy) | A story's contact phone and email, given "for the team only", are readable by anyone through the API on every published story: `anon`/`authenticated` hold table-wide SELECT on `news` and the read policy allows approved rows (1 of 2 published stories has both on 2026-12-04). Found 2026-12-04 (Phase 2). The commit that added the fix (`9a3ff40`) calls it A77; that number was taken by CareHub before the push | **Closed 2026-12-05**: `carefind_20270303` applied; column grants leave out `contact_phone` and `contact_email`. Live probe: reading `contact_phone` as a client refused (42501). The deployed build (`7fc4ffb`) names its columns and keeps working. See §A79 |
| A80 | High | CareFind admin (News review) | The admin News list most likely never showed a story: `list_news` embedded `profiles(...)`, which is ambiguous on `news` (two foreign keys to `profiles` on `author_id`), and ignored the error, so the panel received an empty list. 4 stories have waited since July to September. Deduced from the live constraints and PostgREST's rule (the app's own reads already name `profiles!news_author_id_fkey`); not reproduced over HTTP (network policy), and the API logs of the last 24 h hold no admin News request to confirm it either way. Found 2026-12-05 (Phase 2) | **Fixed in code 2026-12-05** (`a277eac`): explicit columns, the author looked up separately, errors reported (500 with a message, never an empty list); tested. Live after A48 |
| A81 | Low | CareFind admin (accessibility) | The admin panel's phone menu button has no accessible name (announced as "button"). Found 2026-12-05 in the Phase 2 browser check | **Fixed in code 2026-12-08** (`fix/carefind-admin-security-ux`): the rebuilt top bar's menu button is "Open navigation". Live after A48 |
| A82 | Low | Design system (`Avatar`) | `Avatar` draws its image as a CSS `background-image: url(...)` built from stored profile text, so a crafted `avatar_url` can break out of the `url()` and add CSS (no script, but layout spoofing or a request to another site). Found 2026-12-05 (Phase 3). The new News byline, picker and admin Authors card use their own `<img>` limited to https (`safeAvatarUrl`); other screens still use `Avatar` | Open: render an `<img>` or validate the URL in `Avatar` (both apps) |
| A83 | Low | CareFind (members) | There is no way to block another member, so nothing stops one member crediting another as a News co-author (or mentioning them elsewhere). Mitigated for News: editors review attribution before publication, the co-author is told, and can remove their name. Found 2026-12-05 (Phase 3) | Open: owner decision (a blocking feature) |
| A84 | Medium | CareFind News (comments on production) | `news_comments` has two foreign keys from `user_id` to `profiles` (`fk_news_comments_user`, NOT VALID, and `news_comments_user_id_fkey`), so an embed written as `profiles(...)` is ambiguous to PostgREST and the request fails. The deployed build (`7fc4ffb`, `getCommentsByNewsId`) uses that form, so readers on production most likely see no comments. Pre-existing (both keys predate the 2026-12 migrations). Read from the live catalogue 2026-12-05; not reproduced over HTTP (network policy). Found 2026-12-05 (Phase 4) | **Fixed in code 2026-12-05** (Phase 4: the comment query names `profiles!news_comments_user_id_fkey`); live after A48. Owner decision: drop the duplicate key (as for A76) |
| A85 | Low | CareFind News (counts) | View and share counts accept signed-out readers, keyed by a random id the browser keeps. A script inventing new ids can add one view and up to eight shares (one per channel) per id per day. Refreshes, double requests and repeat visits are deduplicated; no IP address is stored. Found 2026-12-05 (Phase 4, by design, D16) | Open, accepted for now: an edge rate limit per address would be the next step if counts are used for anything that matters (ranking, payouts) |
| A86 | Medium | CareFind Live (gifts) | Gifts in a live show always fail: `LiveShow.jsx` passes the show's id as `p_post_id`, and `gifts.post_id` is a foreign key to `posts`, so the insert fails and the transaction rolls back (no coins lost). Live 2026-12-05: 0 of 17 gifts carry a live session. Same class as B3 (gifts on articles, fixed in Phase 4). Found 2026-12-05 (Phase 4) | **Fixed in code 2026-12-06** (Phase 6, D21). The audit's suggested fix would also fail: `gifts.live_session_id` points at `live_sessions`, a different table. Instead `gifts.live_show_id` (foreign key to `live_shows`) and `send_gift(..., p_live_show_id)`: host or guest only, one target, the ledger path unchanged; the panel offers host and guest. Migration `carefind_20270307_live_show_gifts` **applied 2026-12-11** (version 20261211193958, the owner's approval; readiness and verification in its header). The app part reaches CareFind production with A48 |
| A87 | Low | CareFind News (comments) | An article loads all its comments in one request (no paging). Fine at today's volume (largest story: 19). Found 2026-12-05 (Phase 4) | **Closed 2026-12-06** (Phase 6, D22): 20 threads per page with all their replies, keyset paging on (`created_at`, `id`), "Show more comments". App only; live after A48 |
| A88 | Low | CareFind (dead code) | `src/components/SmartRecommendations.jsx` is imported nowhere, and its news query (`src/lib/recommendations.js` `recommendNews`) selects `title` and `category`, which `news` does not have, with an ambiguous `profiles(full_name)` embed (two foreign keys), so it could only ever fail. Found 2026-12-06 (Phase 5, while moving news links to canonical URLs) | **Closed 2026-12-06** (Phase 6): `SmartRecommendations.jsx` and `recommendations.js` deleted (imported by nothing but each other) |
| A89 | Low | CareFind News (accessibility) | A story's main image has no description of its own: the article page and the share card use the headline as its alt text, so a screen reader hears the headline twice and the image itself is not described. Inline images already require a description. Found 2026-12-06 (Phase 5) | **Fixed in code 2026-12-06** (Phase 6, D23): `news.hero_image_alt`, required when a main image is added or changed (writer and editor); used on the article page, crawler page, share card and structured data. Migration `carefind_20270308_news_hero_alt` **applied 2026-12-11** (version 20261211194852, the owner's approval; readiness and verification in its header). The app part reaches CareFind production with A48 |
| A90 | Low | CareFind (crawler pages) | Feed article posts (`/post/<slug>-<id>`, `post_type 'article'`) still give crawlers the body flattened into one paragraph, as news did before B10 was fixed; their title is taken from the first line, so reusing the news renderer as is would repeat it as a heading. Found 2026-12-06 (Phase 5) | **Closed 2026-12-06** (Phase 6): feed article posts give crawlers the structured body (`articleBodyHtml`), the title line left out when it repeats the `h1`; `wordCount` added. Live after A48 |
| A91 | Low | CareFind Live (dead table) | `live_gifts` (0 rows) is written by nothing in the app and has no coin-ledger entry; show gifts now go to `gifts.live_show_id` (D21). Read from the live catalogue 2026-12-06. Found 2026-12-06 (Phase 6) | Open (owner decision): drop the table once nothing external is known to use it |
| A92 | Medium | Inventory (stock position) | Owner request 2026-12-06: the six figures sat behind "Show summary"; stock value subtracted negative stock (413 live products below zero) and valued expired (59) and held stock as sellable; the figures ignored the filters; an Owner sale edit, delete or stock-returning refund (A77) moved stock but Inventory kept the old figures; low / out / expired / expiring were split between a summary line and two selects | **Closed 2026-12-06**: app only; six indicators always visible from available stock, following the list and its filters; four stock alerts under Filters (any combination); catalog reloaded after a sale edit, delete or a refund that returned items; cost figures Restricted without "See cost prices"; tested. Follow-up: per-batch valuation (`stock_batches`). See Inventory-Stock-Position.md |
| A93 | High | Inventory / POS (production data loss) | Pharmacy report 2026-12-06: products sold for weeks, barcodes included, vanished from POS search and scanning and had to be re-registered. Cause: 36 products deleted. 18 by one Clean up duplicates run on 2026-11-30 under the pre-A68 grouping (different brands, strengths and forms merged; an eye drop into an oral suspension); `merge_duplicate_products` hard-deletes with no copy, drops the barcode and trusts the client's groups. 18 more by a plain DELETE that leaves no record, still open: the `FOR ALL` policy lets any member, any role, DELETE products and bypass `canDelete`. Keepers' stock now includes the merged products' units. Two other businesses ran merges (2026-11-23, 2026-12-01 before the A68 fix) | Open: fix in code on `main` 2026-12-06 (copy + Undo, barcode conflict and different products refused in the database, plain DELETE closed, Clean up groups unticked with barcodes and strength, Recently merged); migration `carehub_20270302_merge_keeps_products` applied 2026-12-06 as version 20261206171452, probed live. Data recovery for the pharmacy awaits its confirmation. See §A93 |
| A94 | Medium | Demand (edit / delete; history) | Pharmacy feedback 2026-12-07: Out of Stock, Customer Requests and Requisitions could not be edited or deleted. Underneath, the single FOR ALL policy on each table let any member change or delete any row through the API, fulfilled and sent included, unrecorded | **Closed 2026-12-07**: `carehub_20270305_demand_edit_delete` applied (version 20261207202144) and probed live, then app deployed (see §A94) |
| A95 | High | CareFind admin (authorisation) | The admin API checked only that the caller was an active admin: any role could call any action (refund a withdrawal, delete a user, read identity documents). The client showed every section unless a key was explicitly `false`, a failed permission lookup returned `{}` with 200, custom role permissions were written where nothing read them, the browser wrote the audit log, and raw database errors were returned to the browser. Found 2026-12-08 (admin audit S1–S10) | **Fixed in code 2026-12-08** (`fix/carefind-admin-security-ux`, not pushed): one action-to-permission map enforced on the server before any read, fail closed, super-admin protections, server audit, generic database errors, nothing about the admin kept in `localStorage`; 624 API tests. Live after A48. See `apps/carefind/docs/ADMIN_PRODUCT_AUDIT.md` §2 and §9 |
| A96 | Medium | CareFind storage (public buckets) | `story-images`, `promo-images` and `live-media` accept uploads from the `public` role, signed-out visitors included, and `story-images` / `promo-images` have no size or type limit, so anyone with the public anon key can store files in CareFind's storage. Read from the live policies 2026-12-08 | **Closed 2026-12-08**: `carefind_20270309_media_bucket_upload_hardening` applied with owner approval and probed live (rolled-back inserts: signed-out refused, signed-in allowed, in all three buckets; no probe rows left). Uploads need a signed-in user; `story-images` takes images only (no SVG) up to 25 MB, `promo-images` images up to 10 MB, `live-media` image, audio and video up to 100 MB. Stored files all fit the new limits |
| A97 | Medium | CareFind feed (reporting) | Members could not report a post: `postRepository.reportPost` inserted `entity_type`, `entity_id`, `user_id` and `description`, but the live `reports` table has `reporter_id`, `post_id` and `reason`, so every report failed (0 reports ever, *live* 2026-12-08) | **Fixed in code 2026-12-08** (`fix/carefind-admin-security-ux`): inserts the table's columns as the reporter (RLS: `reporter_id = auth.uid()`). Live after A48 |
| A98 | Low | CareFind feed (stories) | The member story upload (`Stories.jsx` `postStory`, `Profile.jsx`) ignores a storage upload error and publishes the story without its image, telling the member nothing. Since A96, a photo over 25 MB or of a type the bucket refuses ends this way. Found 2026-12-08 | **Fixed in code 2026-12-09:** both composers upload through the shared `src/lib/mediaUpload.js` (moved from `modules/admin/lib/adminUpload.js`, which re-exports it) with a `storyImage` rule matching the bucket (JPEG, PNG, WebP, GIF, HEIC/HEIF, AVIF, 25 MB). A refused or failed photo stops the post, says why, and keeps the composer with what the member wrote. Tests: `Stories.upload.test.jsx` (fails on the old code), `mediaUpload.test.js` |
| A99 | Medium | CareFind admin (feed ranking) | The feed-ranking and experiment RPCs (`set_feed_ranking_config`, `set_distribution_experiment`, `distribution_experiment_stats`) are SECURITY DEFINER, callable by any signed-in member, and allow anyone whose `profiles.is_admin` is true, outside CareFind admin roles; 0 profiles hold it, so no administrator could save. They take any key and value, create an experiment for an unknown key, and keep no history or audit. The stored weights use names the feed engine never reads, and 5 of 6 stored pools do not exist in the engine: the old screen edited values that changed nothing (only diversity and the `trending` pool took effect). The experiment stats call sent the wrong parameter name, so stats never loaded, and the failure was hidden. anon and authenticated also held TRUNCATE and write grants on the config tables. Read from the live catalogue 2026-12-08 | **Fixed in code 2026-12-08** (`fix/carefind-admin-security-ux`): the console edits the engine's own weights, diversity and pools; writes go through `/api/admin-auth` (`feed_ranking` permission) into service-role database functions that re-check admin_users + role permissions, validate, save in one transaction, version (restore) and audit. Migration `carefind_20270310_feed_ranking_admin` **applied to the live project 2026-12-09** with the owner's approval (version 20261209062712; no Supabase branch on the current plan, so the catalogue was checked read-only first). Probed after applying: authenticated can no longer execute the old RPCs or the new functions; anon/authenticated writes on the config tables are denied, reads still work; `feed_ranking_config_versions` is service-role only; an unknown admin id gets 42501; in a rolled-back transaction a super_admin save recorded the baseline and the new version with an audit row, a second save on the old version was refused as stale, restore worked, and an experiment change was audited (stale and out-of-range changes refused). The console's effective configuration from the live rows passes the database validator, so the first save will succeed. Nothing persisted. Reaches administrators after A48 |
| A100 | High | CareFind stories (integrity) | `stories` has the policy "Anyone can update story views" (UPDATE for role `public` on every active row) and anon/authenticated hold UPDATE on every column: anyone with the public key, signed out included, can rewrite the title, text and image of a platform story shown to every member, push its expiry years ahead, flip `is_platform` or reassign `user_id`. It exists only so `increment_story_view` (SECURITY INVOKER) can add 1 to `view_count`. Read from the live catalogue 2026-12-08; reproduced on PGlite | **Fixed and applied 2026-12-09** with owner approval (`carefind_20270311_stories_promotions_hardening`, live migration version 20261209062039; a Supabase branch was not available on the current plan, so it was checked read-only against the live catalogue first): `increment_story_view` is SECURITY DEFINER for active stories only (same name and grants, so the deployed build keeps counting views), the public UPDATE policy is dropped and UPDATE/TRUNCATE/REFERENCES/TRIGGER revoked from anon and authenticated. Probed live: anon UPDATE on `stories` → permission denied; in a rolled-back transaction anon still reads an active story and a view raises `view_count` 0 → 1; member story inserts and deletes unchanged |
| A101 | Low | CareFind promotions / admin | Promotions could not be edited or scheduled (no start time), and the admin create silently cut long titles. `promotions` also accepts INSERT and DELETE from any signed-in user whose CareHub business has `is_platform_admin`, outside CareFind admin roles (no code uses it). Found 2026-12-08 | **Fixed in code 2026-12-08** (`fix/carefind-admin-security-ux`): `update_story` / `update_promotion` (field whitelist, own-bucket images, link check, conflict check, audit), shared rules in `lib/contentRules.js`. Scheduling (`promotions.starts_at`, read policy honours it) and removal of the legacy `is_platform_admin()` write path were **applied 2026-12-09** in the same migration as A100. Probed live: authenticated INSERT on `promotions` → permission denied; in a rolled-back transaction anon sees a running promotion and not a scheduled one. The console's editing and scheduling reach users after A48 |
| A102 | High | CareFind admin (email templates) | Template previews rendered staff-written HTML in an unsandboxed `srcDoc` iframe, which runs in the admin console's origin: a template with a script would run with the session of any admin who previews it, including a super admin (stored XSS by anyone holding `email_templates`). The endpoint also returned 200 for an update or delete that matched no row, sent raw database errors to the browser, crashed on a non-string slug, did not validate ids or field types, kept no audit of create/update/delete/test sends, and accepted caller data inside system-template previews. In the UI, Edit opened a template with an empty body and no variables (the list carries only a summary), so saving overwrote the real body; previews of an existing template ignored the unsaved draft; a failed list load showed "No email templates yet". Found 2026-12-08 by code review; 0 custom templates exist live | **Fixed in code 2026-12-08** (`fix/carefind-admin-security-ux`): previews in `sandbox=""` frames; `/api/email-templates` validates ids and fields with shared rules (`lib/emailTemplateRules.js`), requires `expectedUpdatedAt` and refuses stale writes (409), returns 404/409 instead of false success, logs database errors and returns generic messages, audits `email_template.create/update/delete/test_send` (HTML recorded by size only), validates test recipients and returns 502 when a send fails; Edit loads the full template; load failures show an error with Retry. Tests: `email-templates.hardening.test.js` (25, mutation-checked), `EmailTemplatesTab.test.jsx` (8), `emailTemplateRules.test.js` (7). Owner decision open: whether test sends should be limited to the sending admin's own address |
| A103 | High (gate) / Low (reach) | Dependencies (CareFind, CareHub) | GHSA-2756-j7rr-9464 (Zip Slip, file write outside the target folder in `unzipper` <= 0.12.3) was published against `unzipper` 0.10.14, pulled in by `exceljs` 4.4.0 (its latest release, which still requires `unzipper ^0.10.11`). The audit gate failed both apps' CI on `main` on 2026-12-09. Reach is low: the flaw is in unzipper's extract-to-disk path, `exceljs` uses unzipper only in its streaming reader, and both apps read uploads with `xlsx.load` (JSZip) | **Fixed 2026-12-09** (`fix/unzipper-advisory`): npm `overrides` pins `unzipper ^0.12.5` (patched) in both apps; only unzipper's own dependency tree changed in the lockfiles. Checked: both audit gates pass; `xlsx.load` and the streaming `WorkbookReader` round-trip a workbook on 0.12.5; spreadsheet tests pass (CareFind 138, CareHub 1,266); both builds pass. Remove the override once `exceljs` ships a release on a patched unzipper |
| A104 | High | CareHub Messages (attachments) | Bucket `message-files` is public with no size or type limit; its storage policies let anon and authenticated INSERT anything and SELECT (list) every object. Anyone with the public key, signed out included, can list and download every business's mailbox attachments and use the bucket as free file hosting. Live contents 2026-12-09: 1 object (2.3 MB, 2026-07-13). The mailbox tables also grant TRUNCATE to anon and authenticated (not reachable through PostgREST). Found 2026-12-09 while reviewing A63 | Open (fix applied 2026-12-11): migration `carehub_20270306_message_files_bucket_hardening` applied (version 20261211193928, the owner's go-ahead) and verified: signed-in uploads only, no listing, 25 MB, TRUNCATE revoked; stored public links keep working. Remaining: a file is still downloadable by anyone holding its link; make the bucket private and show attachments through `sbSignUrl()`. See §A63 |
| A105 | High | CareHub plan reminders (email) | No subscription-expiry reminder has ever been delivered from the outbox. `apps/carefind/api/cron/check-subscription-expiry.js` inserted rows with `app` but no `event_key`, and `guard_email_outbox_quarantine()` parks such rows (`legacy_mapping_unproven`, `next_retry_at = infinity`). Live 2026-12-09: 77 `subscription_expiry` rows pending, 0 attempts, created 2026-10-31 to 2026-12-08 (74 carehub, 3 with no app); no other template is parked. Owners were not warned before expiry, grace or restriction. Found 2026-12-09 while preparing the launch checklist | **Fixed in code 2026-12-09:** the cron sets `event_key: 'subscription_expiry'`; test in `checkSubscriptionExpiry.test.js` fails without it. Takes effect at the first daily run after deploy. Open: owner decision on the 77 parked rows (leave parked is recommended: stale stages; a business now in grace or restricted gets its next stage's reminder only). See Plan-Limits-and-Expiry.md |
| A106 | Medium | CareHub pharmacy clinical records (access) | A pharmacy has no clinical role model in the database: every member of the business, cashiers included, can read every patient's consultations and clinical profile (policies are by business membership). The hospital has one (`hospital_my_access`, service activation and clinical roles). Read from the live catalog 2026-12-11 | **Closed 2026-12-15** (migration applied live, rolled-back check passed; CareHub release pending for the Clients/POS changes) (owner decision: match the Clinical Care menu): `carehub_20270317_pharmacy_clinical_access` adds `pharmacy_clinical_access` (owner, or staff whose role menu has Clinical Care; other business types unchanged) and uses it in the 18 clinical tables' policies and the 14 functions that checked membership; the till reads recommended product ids through `consultation_recommended_product_ids`; Clients hides consultations from other roles. 14 PGlite tests, 7 mutants. Pharmacy-Clinical-Care.md §13 |
| A107 | Medium | CareHub consultation records (integrity) | `consultation_forms` had one `FOR ALL` policy for every member and no trigger: any member could rewrite or delete a completed consultation through the API, unrecorded; anon and authenticated held every privilege, TRUNCATE included. Consultations lived only in React state until the final Save, so leaving the form lost them. Read from the live catalog 2026-12-11 (8 rows, 3 pharmacy) | **Closed 2026-12-11**: migration `carehub_20270307_pharmacy_clinical_care` applied (version 20261211194205, the owner's go-ahead), probed live and rolled back (28 checks, all as expected), then the app released: drafts private to their author with revisions, signed records fixed, signer stamped from the account, amendments append-only and audited, anon revoked. 32 PGlite tests, 10 mutations caught. See Pharmacy-Clinical-Care.md |
| A108 | Medium | CareHub Appointments (production defect) | Confirm and Complete fail for every booking. `confirm_appointment` writes `appointments.confirmed_at` and `complete_appointment_and_release` reads `amount`; neither column exists (`carehub_20260828_business_services` was only partly applied). The repository's fallback PATCH (`apps/carehub/src/modules/appointments/repositories/index.js`) sends `confirmed_at` or `completed_at`, which do not exist either, so both buttons end in an error. Verified 2026-12-12: rolled-back probe on the QA pharmacy (42703 for both functions) and the live columns. 15 bookings, all unpaid, newest 2026-08-27, so no held money is waiting | **Closed 2026-12-15**: applied live on the owner's go-ahead; rolled-back probe passed (CareHub-Appointments-Confirm-Complete.md): migration `carehub_20270315_appointment_confirm_complete` (status columns, both functions rewritten with membership and state checks, release once by ledger and never below the hold, `released_at` actually recorded, direct confirm/complete/un-complete refused to browser callers, release excluded from reconciliation); repository fallbacks removed; 19 PGlite tests and 7 mutants. Also found: the release trigger could release a booking twice (AFTER trigger discarded `released_at`) |
| A109 | High | CareHub Staff (production defect, access) | Activate failed for every staff member at every business ("Could not update status"): `guard_staff_writes` runs as the caller and called `staff_email_conflict()`, which C21 closed to `authenticated` on purpose, so a deactivation could not be undone from the app. Deactivate itself ran from one tap with no confirmation, and the screen hid the database's error. Found 2026-12-14 when a Mekron Pharmacy Limited staff member was deactivated by accident (Postgres logs: 50 "permission denied" in 4 minutes). The PGlite test used the default PUBLIC grant, not the live one | **Closed 2026-12-14**: `carehub_20270314_staff_reactivation` applied with owner approval (version 20261214173050) and probed live; Activate works again. Staff member restored live the same day (audited). App: Deactivate needs DEACTIVATE typed, Remove needs REMOVE, permanent deletes need DELETE (Sensitive-Action-Confirmation.md), deployed 17:11 UTC; see the section below |
| A110 | Medium | CareFind price visibility (platform update item 11) | "Show product prices on CareFind" did not decide alone: a per-product toggle hid 338 prices at a business whose setting was ON, the shop (cards, product page, wishlist, price filter and sort) ignored the setting, and the public view sent the prices of businesses that had hidden them. CareHub Settings also kept the old value in the signed-in session after a save, so the page read it back wrong and a second save reverted it | **Closed 2026-12-14** (CareFind-Price-Visibility.md): one rule in `lib/priceVisibility.js` on every surface, per-product toggles retired (decision B-1), unpriced shop items offer the seller instead of the cart (B-2), Settings updates the session. Migration `carefind_20270208` (the view applies the setting) **applied and probed live 2026-12-14**: 5,836 withheld prices no longer sent | 
| A111 | Low | CareFind shop recommendations | `get_product_recommendations` fails on every call (42804: it returns `products.price`, numeric, as integer), so "You may also like" never shows. It also reads `products` directly, so it applies neither the prescription rule nor the seller's price setting, and the screen divided a naira price by 100 | Open. The price was taken off the strip (2026-12-14) so it cannot bypass the setting once repaired; the fix returns the price through `carefind_products` |
| A112 | Low | CareFind checkout (price setting) | `create_shop_order` does not check the seller's price setting: an item put in a cart before the seller hid prices can still be bought at its stored price. The screens no longer offer Add to cart for such items | **Closed 2026-12-15** (applied live on the owner's go-ahead; rolled-back probe passed): `carefind_20270316_booking_credit_status_and_checkout_price_setting` makes `create_shop_order` refuse an order from a seller with `show_prices` off (`SELLER_PRICES_HIDDEN`, before anything is written; a payment-reference replay still returns the existing order); checkout shows a plain message. Tests in `redTeam.db.test.js`, mutants A1121/A1122 |
| A113 | Low | CareFind personal listings | A personal seller who turns "Show price on listing" off saves the product with no price, and the public view leaves out every unpriced product that is not a prescription medicine, so the listing never appears. Live 2026-12-14: none of the 6 personal listings is affected | Open: owner decision, list "Ask for price" personal listings, or require a price |
| A114 | Low | CareFind /business-discovery and /business-directory (orphaned routes) | Both screens read a table, `business_directory`, and a function, `search_nearby_businesses`, that do not exist live, so they can only fail. No CareFind screen links to them. `modules/business-directory/services/locationService.js` also keeps its own metre/kilometre formatter. Found 2026-12-14 during Part C | Open: owner decision, remove the routes and modules, or build them on `businesses` with the shared location rule (`src/lib/geo.js`) |
| A115 | High | CareFind locations and distances (platform update item 12) | Distances were invented or wrong: 25 of 41 businesses had the registration placeholder (0, 0) as their location (about 800 km from Lagos for a Lagos pharmacy), 2 pharmacies were right in search and at sea in the shop (two coordinate pairs read differently), a product's own coordinates beat its business's, the user's position was cached for the whole session and never updated, failures were silent, and short distances showed in metres | **Closed 2026-12-14** (CareFind-Location-and-Distance.md): one location rule in `src/lib/geo.js` and the database (`valid_coordinates`), one shared position watcher with retry and movement updates, kilometres everywhere, a notice for every missing or approximate position, CareHub saves real locations only. Migration `carefind_20270209` (trigger, backfill, search precedence) **applied and probed live 2026-12-14** (version 20261214231802): no (0, 0) left, both pairs identical, search distances equal the saved locations |
| A116 | Medium | CareFind product requests (platform update item 15) | A shopper whose product search found nothing had no way to say what they needed; 312 not-found searches were logged with no follow-up and no contact | **Built 2026-12-15** (CareFind-Product-Requests.md): "Request this product" on the Products tab (guest or signed in, optional photo that never blocks sending), kept in `product_requests` (no delete; submitted fields cannot be edited), private photo bucket, rate limits per network and per contact, admin section and dashboard count under the new `product_requests` permission, every photo view and status change audited. Migrations `carefind_20270312` and `carefind_20270313` (retention: no DELETE or TRUNCATE for the server key) **applied and probed live 2026-12-15** |
| A117 | High | CareFind video playback (platform update item 16) | Opening the video feed showed "No videos yet" while videos existed (every run in a browser test); a failed load also showed it, with no retry; overlapping feed loads replaced the 9-video list with 2; every clip carried `autoplay`, so off-screen clips competed for bandwidth; Retry never reloaded; no buffering indicator | **Closed 2026-12-15** (CareFind-Video-Playback.md): loader until the video list has loaded, error with Try again, latest feed load wins, no autoplay attribute, preload by distance, buffering state, Retry reloads, first frame on iOS without a poster. First play on a slow 3G phone 46.9 s → 29.8 s. Real iOS Safari not tested here (no WebKit) |
| A118 | Medium | CareFind logo and header (platform update item 17) | The header showed a redrawn SVG mark and a typed "CareFind", not the original logo; the green pin was nearly invisible on the green header; no transparent or cropped original asset existed (all PNGs RGB on white, the three SVGs the same redrawn mark); the feed search was clipped to "Se" on a 320 px phone | **Closed 2026-12-15** (CareFind-Logo-and-Header.md): transparent, trimmed 1x/2x/3x PNGs built from the original artwork by a script (colours bit for bit, banner left out), shown at fixed height with `object-fit: contain` on a cream chip in the phone app bars and plain in the desktop header; responsive height; logo, search, notifications and profile with no overlap 320–1280 px. Follow-up the same day: every page (landing, About, sign-in, password and verify pages, 404, admin sidebar) shows the original too, the redrawn `Logo.jsx` is deleted, and the invisible white wordmark on the desktop verify-email and reset-password cards is fixed |
| A119 | **High** (was Low) | CareFind bookings (`api/_handlers/booking.js`, `book_appointment_slot`) | `appointments` has no `service_id` or `amount` live, but both the booking function and the API's direct insert write them, so **every CareFind booking has failed** since about 2026-08-27 (the last one live). The function also stored `HH:MM:SS` times and source `carehub`; the one-per-slot index is missing; visitors cannot read a service's slots; the API compared `HH:MM:SS` with `HH:MM`; an unexpected function error fell back to an unlocked insert. Found 2026-12-15 during A108, re-graded 2026-12-15 | **Migration applied live 2026-12-15 (check passed); app release pending**: `carefind_20270318_service_booking_slot` (service_id, unique slot index, function on live columns, public open times) and the API writes live columns only, books a service slot only through the lock. Close when the app is released and one real booking succeeds. [CareFind-Service-Booking.md](../docs/architecture/CareFind-Service-Booking.md), mutants A1191–A1199 |
| A120 | Medium | Business wallet reconciliation vs booking credits | `fn_credit_business_booking` writes the `booking_credit` row without a status, so it takes the live default `pending`, and `reconcile_business_wallets` skips pending rows: every wallet holding a paid booking would be reported as `balance_not_derivable`. No paid booking credit exists live, so nothing is flagged today. Found 2026-12-15 during A108 | **Closed 2026-12-15** (applied live; probe: credit written `confirmed`, reconciliation delta unchanged): the same migration writes booking credits `confirmed` (they are written only after the payment settled; no reader filters them by status; no existing rows to treat). Tests in `businessWalletReconciliation.db.test.js`, mutant A1201 |
| A121 | Medium | CareHub roles guard existed only live (`guard_role_writes`) | The `roles` RLS policy lets every member write, so the role switches the database honours (refunds, cost prices, purchases …) depend entirely on the trigger `guard_role_writes` and the five helpers it calls (`can_manage_staff_as`, `is_staff_owner_level`, `role_grants_staff_management`, `is_platform_admin_email`, `is_business_owner_email`), which existed only in production. A database rebuilt from the repository would have let any member grant themselves any switch. Found 2026-12-16 before applying A122 (closed live all along) | **Closed 2026-12-16:** `carehub_20270322_roles_guard_capture` recreates the six definitions unchanged (md5, settings, grants and trigger checked against production fingerprints by `scripts/db-tests/rolesGuard.pglite.mjs`, 55 checks); applied to production as version 20261216152641, probed: nothing changed there. [CAREHUB_SALES_PERMISSION_MODEL.md](../docs/architecture/CAREHUB_SALES_PERMISSION_MODEL.md) |
| A122 | Medium | Sales corrections (business feedback 2026-12, item 4) | Refund, edit and delete of a completed sale were Owner-only; no way to delegate one without the others | **Applied and probed live 2026-12-16** (20270318 `20261216145205`, 20270319 `20261216145515`), app on `main`: `can_correct_sales` + three role switches enforced in `edit_sale`, `delete_sale`, `refund_sale`; audit rows name the staff member. Close after the first real delegated correction. [CAREHUB_SALES_PERMISSION_MODEL.md](../docs/architecture/CAREHUB_SALES_PERMISSION_MODEL.md) |
| A123 | **High** | Refund accounting (item 3), Total Profit | Every returned item was restocked, even damaged or expired ones; profit kept the cost of restocked returns, so a fully refunded and restocked sale showed a loss of its whole cost | **Applied and probed live 2026-12-16** (`20261216145515`; 6 return lines backfilled from the ledger), app on `main`: conditions, historical cost, `profit.js` reverses cost for saleable returns only. Close after the first real damaged / expired return. [CAREHUB_REFUND_ACCOUNTING.md](../docs/architecture/CAREHUB_REFUND_ACCOUNTING.md) |
| A124 | Medium | Receivables and payables (items 1, 2) | One row per credit sale, no customer balance; a payment over several invoices had to be entered one by one; supplier payments only oldest first | **Applied and probed live 2026-12-16** (`20261216150225`), app on `main`. Before applying, the file was corrected to keep carehub_20270120's live `client_id IS NULL` supplier rule (a test now covers it). Close after the first real account payment. [CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md](../docs/architecture/CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md) |
| A125 | Medium | Inventory movement history (item 5) | The stock ledger existed but no screen showed it per product; direct stock edits left no trace | **Applied and probed live 2026-12-16** (`20261216150533`), app on `main`. Close after the Owner checks one product's history. [CAREHUB_PRODUCT_MOVEMENT_HISTORY.md](../docs/architecture/CAREHUB_PRODUCT_MOVEMENT_HISTORY.md) |
| A126 | Medium | Financial Reports period (item 6) | Only today, this week, a month, this year or all time (no specific day, past year or custom range); expenses read in full and filtered in the browser | **Released on `main` 2026-12-16 (app only)**: day, month, year, custom range, validated, half-open Lagos bounds sent to every query. Close after the Owner checks a past day. [CAREHUB_FINANCIAL_REPORT_DATE_FILTERS.md](../docs/architecture/CAREHUB_FINANCIAL_REPORT_DATE_FILTERS.md) |
| A128 | Medium | Core tables `businesses`, `staff`, `roles` not in any migration | Created in the dashboard before `supabase/migrations/` existed: 30 of 55 `businesses` columns, 16 of 17 `staff` columns, all 5 `roles` columns, their keys and five indexes existed only in production. Also only in production: the trigger `guard_staff_writes` on `staff` (its CREATE TRIGGER only in a retired draft) and two read policies; `anon` holds every table privilege, TRUNCATE included, on `staff` and `roles`. Found 2026-12-16 | Tables captured 2026-12-16: `carehub_20260727_baseline_businesses_staff_roles` (203 PGlite checks against production values), applied as version 20261216213002 with no change in production. Access rules captured 2026-12-16: `carehub_20270323_staff_business_access_capture` (trigger `guard_staff_writes`, `staff_email_conflict`, `is_platform_admin`, five policies; 44 PGlite checks), applied as version 20261216214557 with no change in production. Anon grants narrowed in `carehub_20270324_core_tables_anon_grants` (52 PGlite checks), applied as version 20261216215621. Open: C21's `create_staff_invitation` is still only in production; authenticated's TRUNCATE/REFERENCES/TRIGGER/MAINTAIN on the three tables. [Core-Tables-Baseline.md](../docs/architecture/Core-Tables-Baseline.md) |
| A129 | Medium | Platform programme (publication, websites, website orders, HR, attendance, payroll) | HR migrations `carehub_20270328`–`_31` **applied 2026-12-17** (md5-verified). Publication **reworked 2026-12-17** onto production's `product_publications`: the two live 2026-12-14 migrations captured as `_32`/`_33`; `_25`–`_27` replaced by `_34`–`_36`, **applied 2026-12-17** (md5-verified, probed); CareHub's control, the website reads and the order checks moved onto it | Open: owner (domains, role switches; CareFind deploy blocked by A48). CareHub deployed (automatic from `main`; live at a89732a, 2026-12-17) |
| A130 | Low | Tests (clock-dependent) | Four existing tests depend on the time of day; none of them is in code this programme changed. CareFind `hospitalContinuity.db.test.js` (arrival, 23:30–00:00 Lagos); CareHub `utils.test.js` "returns today" (00:00–01:00 Lagos), `CareCoordination.test.jsx` arrival (the runner's last hour of its day; 23:00–00:00 UTC in CI) and `OwnerActivity.test.jsx` money records (shortly after Lagos midnight). All pass with the clock at 12:00 Lagos. Verified 2026-12-16 | **Closed 2026-12-17**: the three CareHub tests pin `Date` (`vi.useFakeTimers({ toFake: ['Date'] })`, 12:00 Lagos); CareFind's was already fixed on main (`f55c4e4`). The old versions fail at 00:02 and 00:30 Lagos and the new pass, at those times, at noon and in four time zones. No product code changed |
| A131 | Medium | CI (CareHub and CareFind) | "Test & build" fails on every `main` commit since 822da33 (2026-12-16 21:29 UTC), at the security audit step: critical GHSA-p4f5-76q4-ffq7 in `vite` 7.3.7 (development server only; production bundles are not affected). Lint, tests and build have not run in CI since. Vercel deploys CareHub regardless, so CareHub ships without a CI check meanwhile | **Fixed 2026-12-17**: `vite` 7.3.8 in both apps (Dependency-Upgrades.md); closes when CI on `main` is green. Next red: the picomatch exception expires 2026-12-18. See §A131 |
| A132 | Medium | CareHub interface (layout, dashboards, POS, stock list, website templates) | Owner brief 2026-12-17. Module pages had their own padding and tab bars (Website, HR and Attendance off the shared edge); the dashboard had no comparison with an earlier period and no trend; Reports drew bars by hand; DataTable's sort control was not a button; the POS toolbar took three rows above the products; the stock list hid SKU, reorder level and value; the website had five fixed layouts and no gallery, preview or undo | **Closed 2026-12-17 (app only, no migration)**: shared page wrapper and tokens; Tabs, ActionMenu, TrendChart, ChangeIndicator; Sales performance on the dashboard from the Sales & Accounts read (Owner / View reports only); Reports charts; POS one-row toolbar, cards and 32% cart; stock list details and More menu; 11 original website templates with device preview, confirmed apply and on-device Undo. QA at five viewports also fixed two older overflows (Reports cards on a phone, dashboard quick actions at 768–1024 px). [CareHub-Interface-Design-System-and-Dashboards.md](../docs/architecture/CareHub-Interface-Design-System-and-Dashboards.md) |
| A133 | Low | Inventory table width | The stock list needs 1238 px (1218 px before A132); on 1440 and 1366 px laptops the CareFind and Expiry columns are reached by scrolling the table sideways under the pinned Actions column. Found 2026-12-17 | Open: owner decision. Fitting without the scroll means moving History or Delete into a row menu, against the pharmacy-feedback decision that Edit and Delete stay in view. See §A133 |
| A134 | Low | Accessibility (debt) | About 20 hand-written "visually hidden" styles across CareHub modules, several without `margin: -1px` or `white-space: nowrap`; `theme.visuallyHidden` exists since A132 and eight copies were moved onto it. Found 2026-12-17 | Open: move the rest onto `theme.visuallyHidden` module by module (no visible change) |
| A135 | Medium | Tests (flaky) / CI | `src/App.reconcile.test.jsx` failed at random tests (the cached-identity and remembered-location cases): its `services/supabase` mock has no `sbFetch` / `sbUpload` / `sbSignUrl`, and the support chat (`SupportChatMount`, lazily mounted on every page since cb2929d) loads a repository that reads them, so the chunk threw into whichever test was rendering when it resolved. Reproduced deterministically by importing `SupportChatMount` under that mock. This is what kept CareHub CI red on `main` at 0ff4b21 ("Run tests") and 3ee6795 ("Test coverage"), 2026-12-17 | **Fixed 2026-12-17**: the test stubs `SupportChatMount`, as it already stubs its lazy routes (test only; nothing skipped). Close when CareHub CI is green on `main` |
| A136 | Low | Repository hygiene | `apps/carehub/coverage/` (371 generated HTML/JS files, last committed in 6f59a76) is tracked, so every `npm run test:coverage` rewrites hundreds of tracked files and adds untracked ones; easy to commit by mistake. Found 2026-12-17 | Open: remove the folder from git and add `coverage/` to `.gitignore` |
| A137 | Medium | CareHub interface (A132 follow-up) | Reported by the owner after A132: the Website, Human Resources and Attendance tabs still looked unpadded. The page wrapper was already the same as every module's; the gap was **inside** their cards. The shared `Card` has no padding of its own, and HR's `Section` card (54 uses across HR and Attendance), My HR's clock card and all seven Website editing cards set none, so headings, buttons, fields and the Website field groups touched the card's edge. A132's QA compared page edges, not card insides, so it missed this. Found 2026-12-17 | **Fixed 2026-12-17 (app only)**: those cards use `theme.layout.panelPadding.default` (16 px); Website's editing cards also space their field groups with `theme.layout.stackGap` instead of each group's own bottom margin. Tests in `hr.test.jsx`, `attendance.test.jsx` and `website.test.jsx` fail without the fix |
| A138 | Medium | POS cart layout, recipient details, credit transaction records | Owner brief 2026-12-17 (urgent). At 100% zoom on a 1366 × 768 laptop the POS payment block took the whole Current Sale panel and hid the products in the sale; the till could not record who collected a sale (name, note, signature); a credit transaction under a customer's account showed only its lines, with no time, cashier, status or print / share | **Closed 2026-12-18**: app shipped 2026-12-17 (cart list keeps its own scrolling area, payment details scroll beneath it, Total / Hold / Charge pinned, measured at seven sizes; optional Recipient Details; recipient on printed, PDF, shared and thermal receipts; full credit transaction record with Print, Save PDF and Share). Migration `carehub_20270408` applied to production 2026-12-18 with the owner's approval; self-check and live probe (Owner, Cashier, another business, anon) passed. See §A138 and [POS-Cart-Layout-and-Recipient-Details.md](../docs/architecture/POS-Cart-Layout-and-Recipient-Details.md) |
| A139 | Medium | Staff, HR and Attendance working together | Owner brief 2026-12-18: "harmonise the staff, human resource, and attendance. synchronize so that they can work together". The three pages shared one link (`employees.staff_id`), but none of them showed the other side. The Staff page did not say who had an employee record, so a person could be invited and then be unable to clock in or use My HR, with nothing saying why. HR's record of someone who had left did not say their login could still sign in. Attendance did not show who was missing from the timesheet because they had no record. An employee could only be added inside HR's list, with that list's own form | **Closed 2026-12-18 (app only, no migration)**. Each Staff card shows the person's employee record, flags mismatches, and links to Open in HR and Add to HR. Add Staff Member offers the employee record after the invitation. HR → Employees and Attendance → Today list logins without a record. An employee's record links the owner to invite or deactivate them on the Staff page. There is one add-employee form and one create-and-link service. Nothing changes the other side by itself (reasons in the doc). Also fixed: the doubled asterisk on the Add Staff Member labels. 30 new tests (`hr/__tests__/staffLink.test.jsx`, `staff/Staff.hr.test.jsx`). [HR-and-Attendance.md §8](../docs/architecture/HR-and-Attendance.md) |
| A140 | Low | Accessibility (shared form fields) | The shared `Input`, `Select` and `Textarea` (`packages/design-system/src/components/ui/Form.jsx`) take their `id` from the label when none is given (lower case, spaces as dashes), so two fields with the same label on one screen share an id. On HR → Employees, the list's Status and Department filters and the add-employee dialog's Status and Department fields have the same ids. The dialog's labels therefore point at the filters behind it: clicking a label focuses the wrong field, and a screen reader names the wrong one. This predates A139, which kept the same labels. Found 2026-12-18 while testing A139 | **Closed 2026-12-18 (app only, no migration)**. A field's id is now the caller's `id`, or the label made readable plus React's `useId` (`status-r3`, without colons). `SearchBar` had the same problem and gets the same fix. CareHub and CareFind both use these fields. No app code looked a field up by its label-derived id; 16 CareHub tests did, and now find fields by their label (`byLabel`, which also ignores the hidden required marker, as a screen reader does). Checked in a browser: the dialog's labels focus its own fields, and the page has no duplicate ids. New tests fail on the old code. [CareHub-Interface-Design-System-and-Dashboards.md §3](../docs/architecture/CareHub-Interface-Design-System-and-Dashboards.md) |
| A141 | Low | CareHub pharmacy Clinical Care (linking) | Two gaps recorded when Clinical Care shipped (Pharmacy-Clinical-Care.md §10 and §11). A treatment programme's page did not list its follow-ups, though follow-ups carry `programme_id`. A chronic condition's page did not list the medicines, follow-ups or programmes for that condition, so a pharmacist reviewing hypertension had to piece them together from the Medications tab and the patient record. Read 2026-12-18 | **Closed 2026-12-18 (app only, no migration)**. The programme page lists its follow-ups, open first, with their actions. Schedule a follow-up there is already part of the programme. On the patient record, the Follow-ups card and the chronic care links reload after a follow-up is saved there. A condition's details list its medicines, follow-ups and treatment programmes. Medicines, follow-ups and programmes name their condition in free text, so they are matched by whole words (`services/chronic.js` `CONDITION_TERMS`, `linkedRecords`), and also by hard links: medicines in the medication records linked to the condition's reviews, and follow-ups and medicines that belong to a matched programme. The page says how they were found. Reads only tables the screens already read, under the same `pharmacy_clinical_access` policies. 5 UI and 4 service tests; 5 mutants, all caught. [Pharmacy-Clinical-Care.md §14](../docs/architecture/Pharmacy-Clinical-Care.md) |
| A142 | Medium | Commerce Management Centre (CareHub), CareFind store page | Implemented 2026-12-18. The CareHub Payments and Activity sections call `carehub_20270409_commerce_management` functions. That migration was **applied to production first** (2026-12-18, version `20261218124144`; PGlite 20/20, then checked live). The code was then merged with `origin/main` and pushed to `main` (2026-12-18), so CareHub has it. CareFind needs A48's manual promotion | Open: promote CareFind (A48) |
| A143 | High | Purchases → Inventory (production defect, Al-Jazeera Pharmacy and Cosmetics) | Record Purchase was assembled in the browser from separate requests (purchase, each product, one `receive_stock` per line, debt), each committing on its own; one failure (dropped connection, missing batch on a tracked product, *Add products* or plan refusal) left the purchase saved with lines that never reached Inventory, and the form was cleared. Reported 2026-12 | **Fixed in code 2026-12-19; migration applied 2026-12-26 (version 20261226194915)**: `carehub_20270410_record_purchase_atomic` (one transaction, request-key replay, batches with source, Retry inventory sync / Already added by hand for older purchases); app on `main`. PGlite 96 checks. Owner: apply, then work through the purchases still listed as missing stock. See §A143–A144. Follow-up: A173 |
| A144 | High | Sales corrections (production defect, Al-Jazeera Pharmacy and Cosmetics) | A payment's method could not be corrected (`sale_payments` append-only, no correction model), so Cash in hand, shift expected cash and every by-method figure stayed wrong; `edit_sale` detached a linked customer when the name was retyped and could not change notes. Reported 2026-12 | **Fixed in code 2026-12-19; migration applied 2026-12-25 (version 20261225093556, see A170)**: `carehub_20270411_sale_payment_method_corrections` (append-only `sale_payment_method_corrections`, effective-method view `sale_payment_lines` read everywhere, new `edit_sale`, closed shifts keep their figures with post-close adjustments). PGlite 136 checks (fixture applies the live `carehub_20270408` first); `salesPermissions` / `refundConditions` pass with it applied on top. See §A143–A144 |
| A145 | High | CareFind public data (QA records) | Five QA/test businesses ("Test Pharmacy — QA", "Test Hospital — QA", …) are listed to the public with 310 products that appear in patient medicine search. Live 2026-12-19 | **Closed 2026-12-19** (applied to production on the owner's go-ahead): `supabase/pending/carefind_data_fix_2026-12-19_hide_qa_listings.sql` (md5 `aa840a46…`) hid the 5 businesses and unlisted their products, old values kept in `carefind_data_fix_20261219_qa` (5 businesses, 313 products, 310 of them were public; RLS on, no API access). Check: 0 public QA businesses, 0 public QA products; listed businesses 30 → 25, public products 14,687 → 14,377 (exactly −310). Undo is in the script header. The QA logins themselves are A151. [CAREFIND_PRODUCT_TRANSFORMATION.md](../docs/carefind/CAREFIND_PRODUCT_TRANSFORMATION.md) J9 |
| A146 | High | CareFind product visibility (`carefind_products`) | The public product view joins `businesses` only for prices and never checks `visible_on_carefind` or `status`: 1,666 products of businesses not visible on CareFind are public (live 2026-12-19), and a suspended business's products would stay listed | Open: owner decision (is selling without a directory profile intended?). Then a migration on the view and `search_carefind_products`. [CAREFIND_PRODUCT_TRANSFORMATION.md](../docs/carefind/CAREFIND_PRODUCT_TRANSFORMATION.md) J10 |
| A147 | Medium | CareFind stock freshness | No "last stock update": `products.updated_at` moves only when stock crosses zero (`seo_touch_products`), so a count months old reads as "In stock" | **Fixed 2026-12-19** (database live; screens live with A48): migration `carefind_20270319_stock_freshness` **applied to production 2026-12-19** (check: table under RLS and closed to anon, both triggers present, 8,199 of 14,377 public products dated, 1,813 in-stock items within 7 days, as previewed). `product_stock_freshness` is kept by triggers on `stock_movements` and `stock_validation_items` (system bookkeeping excluded; a freshness failure never blocks a stock write), backfilled, and exposed as `carefind_products.stock_checked_at`. One rule, `lib/stockAvailability.js`: In stock / Low only when confirmed in the last 7 days, otherwise "Last recorded in stock · updated … · confirm with the seller" or "Stock not confirmed"; used by product cards, the shop item page, a medicine's sellers (confirmed first), the facility page, and schema.org offers (InStock only when confirmed; no claim otherwise). PGlite test `stockFreshness.db.test.js`. **Follow-up 2026-12-20**: medicine search ranks confirmed stock first too (`carefind_20270325_search_stock_freshness`, **applied to production**; grants unchanged; `rankProducts` fallback mirrors it; test `searchStockFreshness.db.test.js`). **Seller prompt 2026-12-20** (CareHub, app only, live once CareHub is deployed): Stock Validation and CareFind Profile name the listings to check. Correction to the migration's note: a count that changed nothing did **not** date a product, because the screen dropped unchanged lines (12 live counts affected); every counted line is now saved, with no stock movement for an unchanged one. [Stock-Ledger.md](../docs/architecture/Stock-Ledger.md). **MED Market 2026-12-20**: the shop's default order weighs the stock date too (`Shop.jsx`, `Shop.nearby.test.jsx`). **Filter 2026-12-20**: the no-op "In stock only" box (ticked by default) is now "Stock confirmed this week", off by default (owner's choice; 0 of 8 shop items were confirmed). [CAREFIND_PRODUCT_TRANSFORMATION.md](../docs/carefind/CAREFIND_PRODUCT_TRANSFORMATION.md) §10.7 |
| A148 | Medium | CareFind facility search | Facilities were the first 40 unordered rows, distance sorted in the browser, and the "Near me" state is never set anywhere (dead code) | **Fixed 2026-12-19** (database live; screens live with A48): migration `carefind_20270320_facility_search` **applied to production 2026-12-19** (check as anon: 25 public facilities, 17 pharmacies, 7 with a usable location). `search_carefind_businesses` (SECURITY INVOKER, so RLS still decides what anon sees) filters every public facility by text, place, type and booking, ranks name matches first, then nearest to the location the patient chose to share (never forced), then name, and pages with limit/offset (max 100). The app reads the ranked ids, then the same public columns as before; if the function is missing it falls back to the old name-ordered query. Dead "Near me" state and browser sorts removed; "Closest matches first, using your location." says why the order is what it is. PGlite test `facilitySearch.db.test.js`; screen tests cover distance order, no location, and the fallback. [CAREFIND_PRODUCT_TRANSFORMATION.md](../docs/carefind/CAREFIND_PRODUCT_TRANSFORMATION.md) §10.8 |
| A149 | High | CareFind appointments (patients) | No CareFind screen lists a patient's own appointments: after booking, a patient cannot see its status, cancel or reschedule | **Partly fixed 2026-12-19 (app code; live with A48)**: a signed-in booking now records the verified account (`patient_user_id`, from the session token only), `/api/my-appointments` returns only that account's bookings with a fixed list of patient-safe fields, and `/appointments` lists upcoming and past bookings with the server's status and payment, Cancel under the same 24-hour rule as `cancel-appointment`, Call, Join (confirmed online, https only) and Book again. Open: bookings made before this change or without signing in are not listed (the facility page's phone lookup still finds them); patient reschedule needs a server action (today: cancel and book again); provider confirmation notifications. [CAREFIND_PRODUCT_TRANSFORMATION.md](../docs/carefind/CAREFIND_PRODUCT_TRANSFORMATION.md) §10.5 |
| A150 | Medium | CareFind facility trust and contact | Every business profile said "✓ Verified" and "Verified on CareHub" with no column behind it, and called each business "Black-owned"; the header was `role="img"`, hiding the h1 and Back link from screen readers; the fallback cover hot-linked Unsplash. Separately, Call and WhatsApp were removed from facility profiles earlier, leaving the phone as plain text | **Claims fixed 2026-12-19 (app only, tested)**; live after A48. Open: the contact decision, and the business verification ladder (§12). [CAREFIND_PRODUCT_TRANSFORMATION.md](../docs/carefind/CAREFIND_PRODUCT_TRANSFORMATION.md) J6, J13 |
| A151 | High | Security (QA logins in production) | `sql/qa_seed_carehub.sql` created production accounts whose shared password is committed in the repository, so anyone with the repository can sign in as the QA pharmacy, hospital and their staff | Open: owner. Rotate or disable those logins, then note it in the seed file. [CAREFIND_PRODUCT_TRANSFORMATION.md](../docs/carefind/CAREFIND_PRODUCT_TRANSFORMATION.md) J15 |
| A152 | Low | Process | `AGENTS.md` and `.claude/CLAUDE.md` require reading `planning/ROADMAP.md`, which does not exist | Open: create it or point the instructions at the CareFind programme document and this file |
| A153 | High | Security (CareFind appointment lookup) | `/api/lookup-appointment` (no sign-in) returned each booking's `id` and the patient's name for any business id + phone number, and `/api/cancel-appointment` accepts that id as the patient's only credential: anyone who knew or guessed a patient's phone number could list and cancel their bookings at a facility | **Fixed in code 2026-12-19 (live with A48)**: the lookup no longer selects `id` or `client_name` (test asserts it). Ids now reach a patient only through the booking response or the signed-in `/api/my-appointments`. Follow-up: rate-limit the lookup, and match the phone in the form it was stored (bookings keep spaces, the lookup strips them) |
| A154 | High | Security (business data readable without sign-in) | Column grants let `anon` read `businesses.owner` (the owner's name), `email`, `plan`, `plan_expires_at`, `referring_agent_id`, `referral_code_used` and `consultation_medium_link` on every public facility (RLS limits the rows, not the columns). Found 2026-12-19 while building A148; confirmed live with `has_column_privilege` (owner and email set on all 25 public facilities; no consultation link or referring agent set yet) | **Fixed for anonymous reads 2026-12-19 (applied to production with owner approval)**: migration `carefind_20270321_close_anon_business_columns` revokes those seven columns from anon only, and raises (committing nothing) if a column is missing, anon holds the table, or anon can still read one afterwards. Readers checked first: CareFind's browser never reads or filters them; server handlers use the service role; CareHub reads them only signed in; no anon-reachable policy, invoker view or function uses them. Live check after applying: anon reads 35 columns (was 42) and none of the seven; filtering on `email` as anon is refused; as anon the facility columns (25 rows), `search_carefind_businesses` (25) and the `carefind_products` join still work; `authenticated` keeps all seven. PGlite test `anonBusinessColumns.db.test.js` (8 cases). **Still open after it**: the public row policy covers every role, so any signed-in account can read these columns. Revoking them from `authenticated` would break seven policies, CareHub login and admin lists; option B ([ADR-Business-Private-Fields.md](../docs/architecture/ADR-Business-Private-Fields.md), chosen 2026-12-19) narrows rows instead: step 1, the public listing view `carefind_businesses` with both searches reading it, **applied to production 2026-12-19** (identical search results before and after); step 2, CareFind reads the view (guard test `publicBusinessReads.test.js`), done in code; step 3, release (A48); step 4, limiting the public row policy to anon, **prepared in `supabase/pending/`, not to be applied before the release**. Checked on a real PostgREST 12.2.3. Decide `phone` under A150 |
| A155 | Medium | CareFind "my businesses" | `profileRepository.getMyBusinesses` and `useOwnedBusinesses` filtered `businesses` on `owner_id`, which does not exist on that table, so the request always failed and the profile told every user "You don't manage any businesses" (no "Post as" a business, no business in "Add a product") (found 2026-12-19 during A154) | **Fixed 2026-12-19** (database live; screen live with A48): `my_carefind_businesses()` (migration `carefind_20270323_my_carefind_businesses`, **applied to production 2026-12-19**; signed-in only, owner rights, public columns only) returns the caller's businesses by the rules that already govern CareFind products: owner by account email, team (branches, active staff) through `current_business_ids`, and approved business claims. Identity comes from the session only. Live check: anon refused; a simulated owner session got exactly their business. The profile now shows a loading line, an error with Try again (instead of "none"), and labels hidden businesses. Tests: PGlite `myCarefindBusinesses.db.test.js`, `Profile.myBusinesses.test.jsx`, repository tests |
| A156 | High | Security (CareFind posts) | Posting "as a business" was not checked by the database: the posts insert policies only require `user_id = auth.uid()`, and nothing validated `posted_as_id`, `posted_as_name`, `posted_as_type` or `posting_as_business_id`, so any signed-in user could publish a post labelled as any business, or with any name (impersonation). Found 2026-12-19 during A155 | **Fixed 2026-12-19 (database, live)**: migration `carefind_20270324_post_identity_guard` **applied to production 2026-12-19**. Trigger `posts_guard_identity` (client writes only, as `news_guard_write`): a post may name a business only if it is in `my_carefind_businesses()` (owner, team, approved claim) and not deleted, or a staff position only with an approved staff claim; the name and title are always taken from the database; anything else is refused with "You can only post as a business or position you manage." (the feed shows it). Editing an old post's text is not re-checked. Live check (rolled back): personal post fine with a spoofed name removed; post as an unrelated business refused. PGlite `postIdentityGuard.db.test.js` (13 cases). **Existing posts**: 2 posts (12 and 30 July 2026, ids `dcecabcc…` and `c1f45620…`, same author) carry the label "Carefind pharmaceutical · Medical sales rep"; their staff record does not exist and the author has no staff claim and does not own that business, so they cannot be verified. Reviewed by the owner 2026-12-19: **left as they are** (decision recorded; no data changed). Also: `PostComposer.jsx` and `usePostComposer.js` are unused (only the feed composer writes posts) |
| A157 | High | Purchases → Inventory expiry; purchase payment filter; debt payment dates (business reminder 2026-12-20) | (1) A purchase line's expiry reached only its `stock_batches` row, never `products.expiry_date`, which Inventory, the expiry alerts and reports read (live 2026-12-20: 130 of 343 products with a purchase-batch expiry have none on the product). (2) Purchases had no Paid / Unpaid / Partially paid filter. (3) The Debts period filter read `debts.created_at` (when the goods were received) instead of when payment was made | **Fixed 2026-12-20; migration applied to production the same day** (version `20261220095022`, owner's go-ahead; 128 product expiries backfilled, owner probes passed): `carehub_20270412_purchase_expiry_and_payment_filters` (receipt trigger + batch-correction trigger + backfill of empty expiries; `p_payment_status` on `get_purchases_page` / `get_purchase_totals`; `get_debt_payment_dates` over the three payment ledgers). App: Payment status select on Purchases; Debts "Filter dates by" (Date paid by default, latest payment; or Date recorded) and a Last paid column; each falls back visibly before the migration. PGlite 13 checks. The 2 products the rule did not cover (batches not from a purchase receipt) were set by hand from their only batch on the owner's request; VERIFY count 0. See §A157 and [Purchase-Expiry-and-Payment-Filters.md](../docs/architecture/Purchase-Expiry-and-Payment-Filters.md) |
| A158 | High | CareFind healthcare access (patient-first care discovery; docs/carefind/HEALTHCARE_ACCESS_IMPLEMENTATION_PROGRESS.md) | No service-level availability, price shape, insurance listing or specific verification record exists (the verification ladder of CAREFIND_PRODUCT_TRANSFORMATION.md §12 has no data model); no link to the Federal Health Facility Registry; directions only open Google Maps | In progress 2026-12-20: phases 0–12 built (find a service at `/care`, `/emergency`, `/for-providers`, prices and checks on the facility page, CareHub service editor, saved facilities, NAFDAC lookup link, language structure, connection metrics). Migration `carefind_20270413_healthcare_access_foundation.sql` PGlite-tested (47 tests) and **applied to production 2026-12-20** (version 20261220151040, verified). Follow-up built: comparison, referrals, language picker, news/post content governance (Google Places and Advanced Markers not adopted in CareFind, A159); its migration `carefind_20270414` is tested and **applied to production 2026-12-20** (version 20261220232614, verified). HFR adapter built, not operational: needs `HFR_API_KEY` and the documented API format (docs/carefind/HFR_INTEGRATION.md) |
| A159 | High | CareFind geospatial services must be free and open-source (owner direction 2026-12-20; docs/architecture/CareFind-Geospatial-Services.md) | Essential patient workflows depended on paid Google APIs: map display on `VITE_GOOGLE_MAPS_BROWSER_KEY`, in-app routes on `GOOGLE_MAPS_ROUTES_API_KEY` (A158); location started by itself when the permission was already held; the seller form asked on open and saved the uploader's position on every product, business products included; place search and import geocoding on public Nominatim without throttling or a bulk guard; links built from unvalidated coordinates | Fixed 2026-12-20 (code; not deployed): Leaflet with a configurable tile provider and OSM attribution; Nominatim adapter (submit only, ≥1.1 s, cached, no bulk on the public service); `/api/maps/route` on OSRM or Valhalla via server `ROUTING_*` (off until configured, demo servers refused in production, real figures or "unavailable"), route drawn on the facility map; location only on the patient's action, with Choose a place; personal listings only get a map point, on a button; one validated Google Maps handoff link builder; both Google keys removed. Needs the owner: host OSRM/Valhalla (and later tiles and Nominatim) |
| A160 | High | Business website builder: responsive templates, multi-page sites, guest checkout, custom domains (docs/website-builder/WEBSITE_BUILDER_IMPLEMENTATION.md) | Websites were one page per template; the shop filtered in the browser over the first products only; buying needed a CareFind account; custom domains were saved by hand with no hosting check; no canonical URL, per-site robots or sitemap | Built 2026-12-21; **live 2026-12-22** (CareHub and CareFind production on `96d860d`, smoke-tested): pages, sections, navigation and redirects with a database guard; server-side shop filters; guest checkout with one-time Paystack payment settled once on the server; Vercel custom domains (server-side token, verified only on the provider's answer); canonical URLs, crawler pages, robots and sitemaps per host. Migrations `carehub_20270413`–`20270416` PGlite-tested and **applied to production 2026-12-21** (versions 20261221221126, 20261221221303, 20261221221614, 20261221221835; checks passed, bodies verified). Not verified live: a Paystack test payment, a real domain, SSL |
| A161 | Medium | Affiliate programme (terms and signed agreement) | Affiliates joined with no terms and no record of the rate they agreed to | **Closed 2026-12-23**: app deployed, then `carehub_20270417_affiliate_terms_and_agreements` applied with owner approval (version 20261223162445) and probed (trial signature rolled back). E-mails on rate and terms changes: `carehub_20270418_affiliate_change_emails`, applied 2026-12-23 with owner approval after the CareHub deploy (version 20261223164408) and probed (trial changes rolled back). [Affiliate-Marketing-and-Commission-System.md](../docs/architecture/Affiliate-Marketing-and-Commission-System.md) §11 |
| A162 | Medium | Purchases (receiving, batches) | A purchase could only be recorded as already received (all stock at once): no draft, no partial delivery, nothing showed a product's batches with the purchase each came from. (The expiry reaching Inventory is A157's, applied.) | **Fixed in code 2026-12-23; migration applied 2026-12-26 (version 20261226195219)**: `carehub_20270419_purchase_orders_receiving` (draft orders; receive in full or in parts through `record_purchase`, retry-safe; each delivery its own batch and expiry, the product's expiry by A157's live trigger, none invented; `get_product_batches`). PGlite `purchaseOrdersReceiving.pglite.mjs` 109 checks, on A157's triggers. See Purchase-Inventory-Sync.md § Drafts, receiving and expiry and § A162–A166 below |
| A163 | Medium | Purchases (payments) | A purchase payment could not be undone (a bounced cheque stayed paid or was hidden by editing the amount paid); no reference or request key (double taps recorded twice); UTC payment date; A157's Payment status filter reads the stored figures, and there was no payment-date filter | **Fixed in code 2026-12-23; migration applied 2026-12-26 (version 20261226195729)**: `carehub_20270420_purchase_payment_tracking` (each instalment a transaction with reference and request key; reversal rows instead of overwrites; the same Payment status filter, from the payments; Payment date period; Payment activity). Replaces A157's `get_purchases_page` / `get_purchase_totals` with supersets (no overload); a PRE-APPLY query counts purchases whose status would change. PGlite `purchasePaymentTracking.pglite.mjs` 86 checks, on A157's functions. See Purchase-Payment-Tracking.md |
| A164 | Medium | HR / Expenses (personnel costs) | Salaries were recorded as Expenses (category Salary), so individual pay was visible to anyone who could open Expenses and was outside payroll's confidentiality; Financial Reports had no personnel figure; payroll's "Paid" left no payment record | **Fixed in code 2026-12-23; migration applied 2026-12-26 (version 20261226200014)**: `carehub_20270421_personnel_payments_reporting` (`hr_salary_payments`, payroll-only; Mark as paid writes payments; Expenses refuses personnel categories; `get_personnel_expense_summary` returns one total only to the Owner, payroll and the Owner-given switch *See personnel cost totals*). Reports show operating-only figures, labelled so, to others. No money is sent; disbursement requirements in HR-and-Attendance.md. Tests `personnelPayments.db.test.js`, `salaryPayments.test.jsx`, `Reports.personnel.test.jsx`. **Owner step**: review existing Salary expenses (Reports warns where they overlap salary payments) |
| A165 | Medium | ADR (delivery status) | The reporter's screen said "sent to the company" whenever a route was routed, even when every company alert had failed; a typed company had no way to help the reviewer and no "awaiting verification" status; reviewers could not see routed cases never alerted, and a retry left no history | **Fixed in code 2026-12-23; migration applied 2026-12-26 (version 20261226200326)**: `carehub_20270422_adr_route_delivery` (`get_adr_route_delivery` from the alert log; "Company not listed? Enter company manually." with a reviewer-only contact e-mail on CareHub and CareFind; `list_adr_route_delivery_issues` with Retry; retries in the case history). PGlite `routeDelivery.db.test.js` 9 cases (B1–B8). See ADR-Facility-Company-Routing.md § Delivery status |
| A166 | Low | Tests (time of day) | `hrScheduledJobs.db.test.js` used the UTC date + 1 as "tomorrow"; from 23:00 to 24:00 UTC that is today in Lagos, so the change applied at once and the test failed | **Fixed 2026-12-23**: the test uses `hr_today(business)`. Reproduced at 23:41 UTC before the fix, passes after |
| A168 | High | Auth (emailed links) | The public `/api/auth-email` accepted any `redirectTo`; CareHub links carry the token themselves, outside Supabase's redirect allow-list, so a genuine reset email could deliver a person's token to another site (account takeover) | **Fixed in code 2026-12-25**: `trustedRedirect()` accepts only the app's own origin. Past use not established |
| A169 | High | Affiliates (email verification) | Links "expired immediately": each request replaced the last with no cooldown, the token was dropped from the page on load so a reload broke a valid link, and every failure was called "expired" or "sent" | **Fixed in code 2026-12-25; `carehub_20270428_auth_link_issuances` applied 2026-12-25; live email test outstanding.** See docs/development/AFFILIATE_VERIFICATION_FLOW.md |
| A170 | Medium | Sales (payment corrections) | How much was received on a completed sale could not be corrected (Cash to Credit, part-paid split); the method correction of `carehub_20270411` had not been applied | **Fixed in code 2026-12-25; `carehub_20270411` then `carehub_20270429_correct_sale_payment` applied 2026-12-25.** PGlite `correctSalePayment.pglite.mjs`. See docs/development/FINANCIAL_PAYMENT_CORRECTIONS.md |
| A171 | Medium | Financial Reports | Revenue by payment method put a sale's whole total under one method: splits were "Split" and unpaid credit counted as if received | **Fixed in code 2026-12-25**: real tenders from the ledger, credit outstanding on its own line, total unchanged |
| A172 | Low | Monitoring | Sentry could record page addresses holding one-time or session tokens | **Fixed in code 2026-12-25**: `lib/scrubSecrets.js`; no replay of a page opened with a one-time link |
| A173 | Medium | Purchases → Inventory (follow-up to A143) | A line marked "Already added by hand" counted as nothing added: any later Edit Purchase save added its stock again (even with the line unchanged), linking a marked line that matched no product received it, bulk edit skipped the purchase, and delete took nothing back. No line had been marked yet (0 on 2026-12-26), so no stock was wrong | **Fixed 2026-12-26; `carehub_20270430_dismissed_lines_count_as_received` applied 2026-12-26 (version 20261226205823)**: the marked quantity counts as received on the product the line had when it was marked (`purchase_line_received`); a marked line that matched no product is locked like a pre-ledger line (delete keeps the purchase, reason `hand_added`). PGlite `purchaseDismissedLines.pglite.mjs` (77 checks; 14 mutations caught). See docs/architecture/Purchase-Inventory-Sync.md § Lines marked "Already added by hand" |
| A174 | Critical | Database, sign-in (both apps) | Conflict refusals ("someone changed this since you opened it") used SQLSTATE 40001, which PostgREST retries at once and without limit. Two stale website saves looped from 2026-12-25 until 2026-12-27 02:06 UTC; from about 02:05 the shared database timed out and most sign-ins failed. The loop is the likely cause of the overload, not proven (no CPU or disk charts seen). The sign-in pages then said "Incorrect email or password" | **Fixed in code 2026-12-27; `carehub_20270434_conflicts_are_not_retried` applied to production 2026-12-27; no function raises 40001 any more.** The seven functions raise `PT409` (one HTTP 409, same message); a test refuses new migrations that raise a retried code; every sign-in page tells an outage from a wrong password (`shared-email/signInError`). See docs/architecture/Performance-and-Resilience.md § 5 |
| A175 | High | ADR (company identification) | A facility report whose company field was left untouched saved no answer, so it reached neither a company nor a reviewer; nobody was told when a company typed by hand later registered, and its name was matched only as an exact fragment | **Fixed 2026-12-28; `carehub_20270447_adr_company_registration_match` applied (version 20261228140005)**. Follow-up `carehub_20270448_adr_short_company_names` (two-letter names) applied (version 20261228143640). No submitted report was affected in production. See ADR-Facility-Company-Routing.md § When the company registers later |
| A176 | Medium | ADR (company routing reliability) | A failed company save closed the product form and lost the choice; a double click on Save product added the product twice; if saved selections failed to load, an untouched edit replaced the company with "I don't know"; company names came from the first 50 of the search; a second product of one report for the same company was never alerted and stayed "not confirmed" | **Fixed 2026-12-28; `carehub_20270449_adr_company_names_and_route_alerts` applied (version 20261228153604)**. See ADR-Facility-Company-Routing.md § Company names and alerts per product |
| A177 | High | ADR (submitted reports, exports, seriousness) | A submitted report could still be edited, and set to submitted without the completeness check, through the API; an archived one opened for editing in the app; the XML export swapped male and female, invented a reaction end date and named NAFDAC as receiver; "not sure" was shown, counted and exported as not serious; a second reaction with unanswered seriousness was saved as "no"; an item removed from a resumed CareFind draft stayed on the report | **Fixed 2026-12-29; `carehub_20270451` to `20270453` applied and probed live**. CareHub evidence photos had public addresses that anyone could list: private since 2026-12-29 (`carehub_20270454`, applied), with links that expire. See docs/carehub/NAFDAC_UMC_PHARMACOVIGILANCE_INTEGRATION.md |
| A178 | Medium | Faizal Pharmacy feedback, eight features (2026-12-30) | Blind Sales, wider purchase form, automatic prices and bulk price update, Stock Validation order and filters, inventory row menu, external stock transfers, Inventory and Expiring Products notifications. Found on the way: 674 of 2,520 stock and expiry alerts repeated the same text on the same day, because the once-a-day rule was kept per browser; the database now skips them. Plan and links: docs/architecture/Faizal-Pharmacy-Feedback-Audit-and-Plan.md | Closed: code on main; migrations `carehub_20270455` to `20270458` applied 2026-12-31 |
| A179 | High | Production outage 2026-12-30, about 16:15 to 16:48 UTC | A release called database functions before their migration was applied; each such call took 4 to 44 s and the database stopped accepting connections. App fixed (`databaseUpdate.js`). The database was already short of capacity | App fixed; capacity open |
| A180 | High | ADR (NAFDAC form, rights) | An age had no unit, so a baby of six months read as six years; several answers of NAFDAC's form had no place; an age group alone passed the completeness check; signed-in users had INSERT, UPDATE and DELETE on `adr_pv_case_view` through Supabase's default privileges, so a routed company could write to a case through the view | **Fixed 2027-01-01 (`carehub_20270459` and `20270460` applied with the owner's approval).** The view is read only for signed-in users. The NAFDAC worker is built and locked: four of twelve checks are open, NAFDAC's written permission among them. See docs/carehub/NAFDAC_EREPORTING.md |
| A181 | Low | Manual plan payments (the day of a transfer) | Both screens and both database functions took "today" from UTC, so from 00:00 to 01:00 in Lagos a transfer dated today was refused, and the administrator's form offered yesterday | **Fixed 2027-01-01 (screens, and `carehub_20270461` applied with the owner's approval).** Affiliate payouts (`admin_affiliate_mark_payout_paid`) had the same fault: **fixed 2027-01-01 (screen, and `carehub_20270462` applied with the owner's approval)** |
| A182 | High | Business wallet, Bulk SMS | SMS had its own wallet, ledger and Paystack purchase beside a business wallet that mixed customers' earnings with top-ups | **Built 2027-01-02, not switched on**: one Business Wallet (`carehub_20270465`, applied 2027-01-02) |

## 2. Items

### A1. PV routing: the P0-1 fix has never been probed live (High) — closed 2026-11-02

**Was:** [docs/audits/carefind-carehub-pv-routing-audit.md](../docs/audits/carefind-carehub-pv-routing-audit.md)
P0-1 (a public reporter could route their own case, with patient data, to any business) was fixed by the trigger
`trg_adr_guard_route_writes` (`carehub_20261113_adr_route_write_guard`, extended by `carehub_20261114_adr_route_review`),
but its live behaviour had never been tested while `authenticated` still holds column UPDATE on every route column and
12 cases were routed.

**Closed by:** a rolled-back live probe as an ordinary signed-in user owning a public draft. Every attempt to insert a
non-pending, pre-verified, forged-review or ineligible-business route, and every attempt to change status, the
responsible business, verification, hold/review fields, reporter-selection history or company workflow, was refused by
the guard; a legitimate pending route was accepted (control). Routing data was identical before and after. Full results
are in the `carehub_20261113_adr_route_write_guard` header.

**Still optional:** revoke the unused column grants as defence in depth. **Not exercised:** a submitter-chain user on a
routed *business* report, because none exists yet (all routed routes come from public reports); re-run the probe when
one does.

### A2. `export_logs` can be edited or deleted (Medium) — closed 2026-11-02

**Was:** platform admins could UPDATE or DELETE export records through the REST API (one `FOR ALL` policy), every client
role held TRUNCATE, and the actor was whatever id the browser sent.

**Closed by:** `carehub_20261231_export_logs_append_only` (applied live as version `20261102122934`): client roles keep
only SELECT and INSERT (anon nothing) under read and insert policies for platform admins; a BEFORE INSERT trigger
stamps the actor from the session and validates the reason, type, watermark and count; UPDATE, DELETE and TRUNCATE are
refused by trigger for every role. Verified by 11 PGlite tests
(`apps/carefind/src/test/admin-governance/exportLogs.db.test.js`, including one reproducing the original finding) and a
rolled-back live probe. The admin console needed no change.

### A3. Migration status headers drift from the live ledger (Medium)

**What:** headers are how a reader knows whether a protection is live. 27 files in `supabase/migrations/` still say
`NOT YET APPLIED`, `STATUS: NOT APPLIED`, `DRAFT — not yet applied` or `REVIEW ONLY — do NOT apply`.

**Evidence (live, 2026-11-02):** all 27 have a same-named entry in `supabase_migrations.schema_migrations`. They
include the ADR delete guards and routing migrations, `carehub_20261209_record_export_audit`, the businesses insert
guard, and the August referral, roles and master-catalogue migrations. Separately,
`docs/architecture/pending-migrations/carehub_20261211_sales_write_hardening.sql` is a draft in the folder for
migrations that must not be applied, yet `carehub_20261211_sales_write_hardening` is in the live ledger, and that
folder's README does not mention it.

**Risk:** someone re-applies a migration believing it is missing, or assumes a protection is absent (or present) when
it is not.

**Close by:** update the 27 headers to `APPLIED (version ...)`, move or annotate the stale draft, and add a check (a
test that reads a committed ledger snapshot, or a header convention a script can verify) so the two cannot drift
silently again. The file list is reproducible with
`grep -l -i "NOT YET APPLIED\|STATUS: NOT APPLIED\|not applied yet\|REVIEW ONLY" supabase/migrations/*.sql`
(27 files on 2026-11-02).

**Update 2026-12-11 (found while applying the four migrations approved that day):** the drift also runs the other way.
Seven files have no entry in `schema_migrations` under any name, yet what they create is live (one or more objects
checked per file, read-only): `carehub_20261212_supplier_payments` (`purchase_payments`, `record_purchase_payment`),
`carehub_20261213_credit_customer_and_purchase_items` (`purchases.items`, trigger `sales_require_credit_customer`),
`carehub_20261214_plan_enforcement` (`plan_enforcement_started_at`, trigger `products_enforce_plan`),
`carehub_20261215_catalogue_foundation` (`products.master_product_id`, `master_products.name_key`,
`push_master_product`), `carehub_20261220_client_totals_and_held_sales` (`refresh_client_totals`, trigger
`sales_refresh_client_totals`), `carehub_20261221_prescription_safety` (`is_rx_restricted`, trigger
`shop_order_items_no_prescription`, view `carefind_products`) and `carehub_20261222_branch_stock_transfers`
(`stock_transfers.transfer_no`, constraints `stock_transfers_status_check` and `stock_transfers_branches_differ`).
They were applied outside the ledger. **Do not re-apply them:** a function or view they define may have been replaced
since, and re-running the older file would put the older version back. Several other files are recorded only in parts
(`..._part1`, `_1_columns` and so on), which a same-name comparison misses; the seven above were found by also matching
the name after the date. The check proposed under "Close by" has to allow for both.

### A4. Supabase security advisor findings (Medium)

**Evidence (advisor run 2026-11-02, 208 findings in 8 groups):**

| Level | Finding | Count | Notes |
|---|---|---|---|
| ERROR | SECURITY DEFINER views | 2 | `adr_pv_case_view` is intentional and documented (column masking needs it; ADR-Privacy-Security-Audit.md). `carefind_products` has no recorded rationale: **review**. |
| ERROR | RLS disabled in public | 1 | `spatial_ref_sys`, the PostGIS reference table. Usually accepted; record the decision. |
| WARN | Mutable `search_path` | 3 | `create_shop_order`, `shop_order_receipts_guard`, `plan_enforcement_started_at`. One-line fixes (`SET search_path = public, pg_temp`). **Fix.** |
| WARN | Leaked-password protection off | 1 | Supabase Auth setting (HaveIBeenPwned check). **Enable** in the dashboard. |
| WARN | Extensions in `public` | 2 | `pg_trgm`, `postgis`. Moving them is disruptive; record as accepted unless there is a reason. |
| WARN | anon may execute SECURITY DEFINER functions | 24 | **Review** each one is meant to be public. |
| WARN | authenticated may execute SECURITY DEFINER functions | 141 | Mostly by design (RPCs that check the caller first, e.g. the three admin subscription functions). Spot-check the ones without an explicit caller check. |
| INFO | RLS enabled, no policy | 34 | Deny-all for clients; fine where only server code uses the table. |

**Close by:** fix the three `search_path` functions, enable leaked-password protection, review `carefind_products` and
the 24 anon-executable functions, and write down the accepted items so the next run only shows new findings.

### A5. React hook rules are not linted (Medium)

**Evidence (`main` at `c52f666`):** the shared `.eslintrc.json` loads only `eslint-plugin-react`; there is no
`eslint-plugin-react-hooks`, so `react-hooks/rules-of-hooks` and `exhaustive-deps` never run (a disable comment for
them fails lint with "Definition for rule ... was not found"). A real defect of this kind shipped: `DashboardStats` in
the admin console called hooks after early returns, which React rejects when the business list goes from empty to
non-empty. It was fixed in PR #39.

**Close by:** add `eslint-plugin-react-hooks` to both apps' devDependencies with `rules-of-hooks: error` and
`exhaustive-deps: warn`, then fix what it reports (expect a burst of `exhaustive-deps` warnings first).

### A6. Unused plan mirrors; Plan Catalog edits prices nothing uses (Medium, owner decision)

**Evidence (live and code, 2026-11-02):** `business_subscriptions` has 0 rows and, since PR #39, nothing in the admin
console reads it. `plan_catalog` holds `basic, pro, enterprise`, but the app sells `basic, growth, premium,
enterprise, custom`. Checkout (`api/_handlers/initiate-plan-payment.js`) takes prices from `src/lib/planLimits.js`, and
Money › Plan Catalog still creates and edits `plan_catalog` rows. An admin changing a price there changes nothing a
customer pays.

**Close by (decide one):**
1. make the database the price source (seed `plan_catalog` with the real plans; checkout and limits read it), or
2. retire `plan_catalog` and `business_subscriptions` and remove the Plan Catalog screen (or make it read-only from
   `planLimits.js`).

### A7. Hard delete of a business is selectable again (Low, owner decision)

**What:** PR #39 fixed `ConfirmDialog` props across the admin console. That made the Delete business dialog's
Soft/Hard choice visible; before, the choice never rendered and every delete was soft. `hardDeleteBusiness` issues a
plain `DELETE` on `businesses`, which the dialog itself warns "may break ledger references".

**Close by:** decide whether hard delete should exist in the console. If yes, require a typed confirmation and a
reason (and audit it); if no, remove the option and keep soft delete.

### A8. CodeRabbit never reviews pull requests to `main` (Low)

**Evidence:** on PR #39 (base `main`, the default branch) CodeRabbit skipped with "Auto reviews are disabled on
base/target branches other than the default branch", reporting `Repository: Unavailable` and no configuration
applied. Its check run is `skipped` on every push.

**Close by:** check the CodeRabbit installation's repository access and add a `.coderabbit.yaml`, or remove the app if
it is not wanted.

### A9. Lint debt (Low)

About 600 `no-unused-vars` and 140 `no-empty` warnings remain across both apps (warnings, not CI failures). The
burn-down plan and ratchet are in [docs/architecture/Linting.md](../docs/architecture/Linting.md) §3. The admin
dashboard alone reports 28.

### A12. POS held sales: re-hold refused, duplicates, lost carts (High) — closed 2026-11-02

(A10 and A11 are taken on the open A3 branch `ccr-f80f15d6-yvi6ui`; its A11 records the same refusal as this item's
first point and proposes the same grant.)

**What (verified live 2026-11-02):**
1. Re-holding an edited held sale fails every time: `updateHeld` PATCHes the held-content columns, but
   `carehub_20261211_sales_write_hardening` left `authenticated` UPDATE on only `status, is_on_hold, notes`. Edge logs:
   6 of 6 `PATCH /sales` answered 403. A held sale completed elsewhere also matched no row and the till reported success.
2. Duplicate held sales: Hold had no in-flight guard; identical held sales were created 0.0–1.5 s apart (one ₦44,700
   hold ~10 times; a new pair while this was written). Lost-response replays from the offline queue could also double.
3. Carts lost when the POS unmounts (navigation remounts routes, BuildUpdateWatcher reloads after a deploy, phones
   discard backgrounded tabs).

**Fixed in code:** a persisted per-location, per-staff POS draft; a synchronous Hold guard; client-generated sale ids
with duplicate-key recognition on replay; `updateHeld` detects a closed hold. Details, security implications and the
test plan: [POS-Drafts-and-Held-Sale-Reliability.md](../docs/architecture/POS-Drafts-and-Held-Sale-Reliability.md).

**Done:** `supabase/migrations/carehub_20270101_held_sale_edit_grants.sql` applied with the owner's approval
(version `20261102135828`); the rolled-back live probe in its header passed (owner and staff can save an edited held
sale; release, status and payment changes on a held sale and money/customer changes on a completed sale stay refused).

**Also done:** merged to `main` 2026-11-02 (`2588533`). The one duplicate held sale still open (`HLD994467`) was closed
by platform staff with an audit entry; no figure changed.

**Closed by:** CI green on `2588533` (CareHub, CareFind, financial mutation gate) and the deploy confirmed in use from
the production edge logs: the new build's held-sale save (`PATCH …&is_on_hold=eq.true&select=id`) answered 200 at
17:17 UTC, where every such save had been refused before. From 15:00 to 19:40 UTC: 4 held sales created, no
duplicates, 5 held sales charged.

**Still open (owner, not code):** the Owner of business `f7d9a912…` checks four pairs charged twice at the held amount
(₦150, ₦1,700, ₦500, ₦100), listed in the note.

### A13. Importer operating models: not applied, owner decisions open (Medium)

**What:** `supabase/migrations/carehub_20270102_importer_operating_models.sql` and `apps/carehub/src/modules/representatives/`
implement the spec "Importer & Manufacturer Operating Structures" (Centralised / Decentralised, representative ledger
and statements, switching both ways). Verified by 43 PGlite checks
(`apps/carefind/src/test/operating-models/operatingModels.db.test.js`) and unit tests. **Applied to production
2026-11-04** (seven parts; every function body verified identical to the file; rolled-back probe as a real importer's
owner passed both switch directions; security advisor clean for these objects; evidence in §10 of the note).

**Gap review 2026-11-04** (spec read section by section against the code; traceability table in
[Importer-Operating-Models.md](../docs/architecture/Importer-Operating-Models.md) §8). Closed in this pass:
Facility Discovery for reps in both models (5.1); a company transaction register filtered by representative, type,
product, territory and date, with the audit trail, print and export (7, 8); representative territories (7); switch
reconciliation before and after with full rollback on a mismatch (9.2, 9.4); open orders and customers' unpaid credit
in the migration summary (9.3); company admins notified of a switch (9.3); representative accounts no longer use up
the plan's locations or mix into the company's Locations figures (5.5).

**Live end-to-end check 2026-11-06/07** (§11 of the note): every flow passed on the live app after three fixes made
during the run (staff of an unlisted business could not sign in, applied as `carehub_20270104_staff_read_own_business`;
two refused requests on a rep account's dashboard; Facility Discovery's blank filters) and a privacy leak the last
fix exposed (Facility Discovery listed representative accounts; applied as
`carehub_20270105_discovery_excludes_rep_accounts`). The sign-up form had stopped offering Manufacturer / Importer
(removed 2026-09-02), leaving spec section 2 unreachable from the form; restored 2026-11-07 on the owner's decision.

**Owner decisions taken 2026-11-07** (§2): a Centralised supply takes the goods out of company stock
(`carehub_20270106_centralised_supply_takes_stock`); POS sales do not reduce a rep's balance; company field managers do
not see activity inside rep accounts; no charge per rep account for now; Wholesale / Distributor back on the sign-up form.

`carehub_20270106_centralised_supply_takes_stock` applied 2026-11-07 and probed live. Nothing left to close here;
A13 stays open only for the owner to review the QA test data it left in production.

### A14. Reported ~1% reduction in amounts; Paystack fee not stored (Medium)

**Report (owner, 2026-11-04):** transaction amounts appear reduced by about 1% across business types and modules.

**Verified 2026-11-04 (code at `ccd7b57`, live project read-only):** no code path or live database function applies a
1% reduction. No trigger on a money table rewrites an amount; `financial_config` has no rate near 1%. Live data:
1,030 sales, every line-item sum equals the subtotal and every total equals subtotal minus the cashier's discount
(discounts are 0.26% of sales); the `sale_payments` ledger matches what 812 completed sales were paid (one N200
difference, likely a later repayment); wallet top-ups credit the full base (the 10% fee is added on top); shop vendor
credits equal subtotal minus commission. The only deduction on card money outside our books is Paystack's own fee
(1.5%, plus N100 at N2,500 and above, capped at N2,000), kept before Paystack pays the bank. Of 12 settled payments
(N36,940, 2026-10-06 to 10-12) only 2 had that fee recorded (exactly 1.5%), in webhook payloads.

**Change:** `supabase/migrations/carefind_20270103_payment_provider_fee.sql` adds `payment_intents.provider_fee_kobo`
(write-once) and `provider_net_kobo` (generated: charged minus fee). `shared-payments` stores the fee after every
settlement (webhook and redirect), the 48-hour Paystack comparison fills it in, and a new reconciliation step
(`backfillProviderFees`, every 6 hours, up to 25 per pass) asks Paystack about older payments, so the October payments
backfill on their own. Storing the fee never changes or blocks a settlement. Verified by 35 PGlite checks
(`scripts/db-tests/paymentProviderFee.pglite.mjs`) and `shared-payments/src/__tests__/providerFee.test.js` (29).
**Migration applied to production 2026-11-04 (version 20261104071227)**; the rolled-back live probe is in its header.
The app code (`62e1292`) records fees once CareFind and CareHub are deployed.

**To close:** after the deploy and the next `fees` reconciliation step, confirm every
settled payment has a fee (`select count(*) from payment_intents where status in ('settled','refunded') and
provider_fee_kobo is null and purpose not like '%\_wallet'` returns 0); match `provider_net_kobo` against the
Paystack settlements export or the bank statement. If a ~1% gap remains in POS or report figures (which never touch
Paystack), get a specific transaction from the owner and trace it.

**Update 2026-11-23:** not closable yet. All 12 settled payments (2026-10-06 to 10-12; nothing has settled since) still
have no `provider_fee_kobo`, and no `recon_fees` slot exists: the `fees` step has never run, because CareFind production is
the 2026-10-21 build, which predates it (A48). (The close check's `purpose not like '%\_wallet'` excludes nothing: the
purposes are `wallet_topup`, `business_wallet_topup`, `plan_renewal`, `shop_order`.) After A48, the next daily run fills
in up to 25 fees; then compare `provider_net_kobo` with the Paystack settlement export.

### A48. CareFind production frozen at 2026-10-21 (High, owner)

**Fixed 2026-12-22.** The owner set the Production Branch to `main`, turned on auto-assignment of custom production
domains and checked the domains in the Vercel project. `96d860d` reached production (GitHub: `Production –
healthcare-ecosystem` 2026-12-22 11:15 UTC) and www.carefind.app serves it (checked: `/api/website-checkout`, the
`websites` sitemap, crawler pages). Pushes to `main` should now deploy CareFind without a manual promotion.

**Evidence (2026-11-23):** GitHub deployment records: `Production – carehub` on every push to `main`;
`healthcare-ecosystem` (CareFind, `healthcare-ecosystem-*.vercel.app`) has had only `Preview` deployments since its last
Production, `6248c0f` on 2026-10-21, although its previews build successfully. The live daily cron runs exactly the
finance steps of `6248c0f` (no `fees` step, no `seo_indexnow` step, both on `main` since Nov 4 and Nov 22).

**Close by (Vercel, project `healthcare-ecosystem`):** check Settings › Git (or Environments) that the Production
Branch is `main` and that production deployments are not paused or set to manual promotion; then promote the latest
`main` deployment (or redeploy). Verify: GitHub shows a `Production – healthcare-ecosystem` deployment for the current
commit, and after the next daily run `job_slots` has `recon_fees` and `job_seo_indexnow`. Check for Vercel's
"skip unaffected projects" or an Ignored Build Step that could explain it.

### A49. Every-minute scheduler never ran (High, owner)

**Evidence (2026-11-23):** `cron.job_run_details`: jobs 1 and 2 (`* * * * *`) failed 81,475 times each since
2026-09-28, never succeeded: `Vault secret email_outbox_cron_<app>_url is not set`. `vault.secrets` is empty. So the
outbox and finance steps run only from the daily Vercel crons (CareFind about 02:00-02:59 UTC, Hobby precision);
emails wait up to a day.

**Close by (Supabase SQL editor, as the owner; the secret value never goes in the repository or a chat):**
```sql
select vault.create_secret('https://<carehub production domain>/api/cron/process-email-outbox', 'email_outbox_cron_carehub_url');
select vault.create_secret('https://www.carefind.app/api/cron/process-email-outbox', 'email_outbox_cron_carefind_url');
select vault.create_secret('<the CRON_SECRET set in both Vercel projects>', 'email_outbox_cron_secret');
```
Both Vercel projects must have the same `CRON_SECRET`. Verify after two minutes:
`select status, count(*) from cron.job_run_details where start_time > now() - interval '5 minutes' group by 1` shows
`succeeded`, and `select status_code, count(*) from net._http_response group by 1` shows 200s (401 means the secret
differs from Vercel's).

**Update (2026-12-01):** still open; `vault.secrets` is still empty. In addition, since 2026-11-02 most runs of both
jobs now end `job startup timeout` before the command starts (the rest still fail on the missing secret). The database
has `max_connections = 60` with about 26 in use and `cron.use_background_workers = off`, so pg_cron starts each job
through a new database connection; when that connection is not established in time the run is recorded as a startup
timeout. The new `hospital-continuity` job (carehub_20270219, every 5 minutes, SQL only, no secret) runs through the same
launcher, so it can miss runs for the same reason: every step selects "due at or before now" and is idempotent, so a
missed run is caught up by the next one, and Care Coordination shows the last run and warns when none has run for
20 minutes. If the timeouts persist, the owner can turn on `cron.use_background_workers` (Supabase support or project
settings) or reduce the number of every-minute jobs.

### A50. Wholesale and retail prices; bulk delete, mobile paging, requisition cost (Medium)

**What (2026-11-25):** a pharmacy onboarded in Lagos needs a wholesale and a retail price on the same product, both
optional, in Stock Inventory, Purchases, the upload templates and the POS. A product had one price, and
`guard_sale_item_prices` refuses any other price from staff without "Edit prices", so a wholesale sale by a Cashier would
fail. Same report: bulk delete in Stock Management was not found (the actions appeared only after ticking a row);
Previous / Next were missing on phones (the shared DataTable's phone list had no pagination); lists went back to page 1
after every delete; a requisition could not be saved without a cost.

**Done (app, tested):** everything in [Wholesale-and-Retail-Prices.md](../docs/architecture/Wholesale-and-Retail-Prices.md).
**Migration:** `carehub_20270205_wholesale_retail_prices` (column, guard accepts either catalogue price, column grant);
PGlite-tested; **applied 2026-11-25 with owner approval** (version 20261125154202) and probed live (staff without "Edit
prices": retail and wholesale accepted, any other price refused; rolled back), then the app was pushed. Evidence in the
migration header.

**Open:**
1. Owner decision: the wholesale price is readable by whoever can read the product row, which includes any signed-in
   user for products listed on CareFind (as for the retail price). Keep, or make it private to the business (revoke the
   column, read it through a checked function like `product_costs()`).
2. Follow-up: `edit_purchase` rebuilds line items without `wholesale`, so an edited purchase stops showing the wholesale
   price its lines were recorded with (the products keep theirs), and a product first created while editing a purchase
   gets no wholesale price.
   **Fixed by `carehub_20270223_purchase_edit_prices`, applied 2026-12-01 (see §A64).**
3. Follow-up: CareFind shows the retail price only; a wholesale-only product shows like the products already at ₦0.
   Decide what CareFind should show (it is frozen at 2026-10-21 by A48 in any case).
4. Follow-up: the master-catalogue push carries the retail price only.

### A51. CareFind: guests blocked from MED Market; search not location-aware; shares send files (High)

**What (verified 2026-11-25):** (1) as `anon`, `select … from ecommerce_products` fails with 42501 "permission denied
for function is_platform_admin": the shop's public policy reads `products`, whose policy reads `business_claims`, whose
policy calls a function anon may not execute; the shop then says "Sign in to browse the shop". Every other public page
already worked for guests. (2) Products search fetched the 100 newest matches (13,988 listed) and sorted by distance only
with "Near me" on, so nearby pharmacies were often never fetched; the search text went unescaped into a PostgREST
`or()` filter. (3) `utils/share.js` attached the downloaded image / video file to the share sheet for posts and news.

**Not done on purpose:** letting anon execute `is_platform_admin` (or scoping the claims policy) would open `products`,
and with it `cost_price` (A25 / A47 part 2 not applied), to the internet.
**Update 2026-11-30:** A25 / A47 part 2 is now applied, so this reason no longer holds: `cost_price` stays closed to
anon whatever its row access. Re-verified live that day: anon still gets 42501 (`is_platform_admin`) reading
`products` and `shop_public_products`, with the old grants as well as the new. Fixing that is now a separate decision
(owner go-ahead needed).

**Done (app, tested):** see [CareFind-Guest-Access-Nearby-Search-and-Link-Sharing.md](../docs/architecture/CareFind-Guest-Access-Nearby-Search-and-Link-Sharing.md).
**Migrations (PGlite-tested):** `carefind_20270206_guest_shop_read` (checked helper in the shop policy; `reorder_level` on
the public view) and `carefind_20270207_nearby_product_search` (ranked search function), **applied 2026-11-26 with owner
approval** (versions 20261126104459, 20261126104543) and probed live as anon: guests see the same 8 shop items as a
signed-in shopper, cost price still refused; search from Yaba returns nearest in-stock matches first. Evidence in the
migration headers.

**Open:**
1. Owner: A48. CareFind production is frozen at 2026-10-21; none of the app changes reach users until it deploys.
2. Follow-up: video posts have no stored thumbnail, so their preview card shows the CareFind icon; generating a
   thumbnail at upload would give a real frame.
3. Follow-up: `search_carefind_products` takes about 0.4-0.5 s over 13,991 products (substring match on every row). If the
   catalogue grows or search feels slow, add a trigram index on lower(name) / lower(generic_name).
### A52. Hospital authorization gaps and missing foundation (High) — closed 2026-11-29

**Evidence (2026-11-29, PGlite, the Phase 0 migrations as applied):**
- a pharmacist rewrote `prescriptions.medicines`;
- a lab technician discharged a patient and rewrote the ordered tests;
- a nurse reopened a discharged visit;
- a receptionist read "Diagnosis: …" in `patient_messages`;
- a radiographer stored `javascript:alert(document.cookie)` as `report_url`;
- two lab results were saved for one request;
- a duplicate reg no was accepted.

Details: [Hospital-Model-Audit-2026-11-29.md](../docs/architecture/Hospital-Model-Audit-2026-11-29.md) §D (N3–N18).

**Fix (applied 2026-11-29, see the migration header):** `supabase/migrations/carehub_20270208_hospital_foundation.sql` and the app change described in
[Hospital-Phase-1-Foundation.md](../docs/architecture/Hospital-Phase-1-Foundation.md). Tests:
`apps/carefind/src/test/hospital/hospitalFoundation.db.test.js`.

**Close by:** pre-check, rehearsal, owner approval, apply, live probe, then deploy (§7 of the Phase 1 note).

### A53. Hospital visits that never close; results not shown to the doctor (High, clinical decision)

**Evidence:** probe P4 (2026-11-29):
- `complete_hospital_consultation` with only a lab test leaves the visit `at_lab`;
- completing the lab does not move it;
- `register_hospital_visit` then refuses the patient ("already has an open visit (at lab)");
- `Doctor.jsx` declares `labResults` and never loads it.

**Close by:** the clinical lead decides where a visit goes after results, and who may close a visit (audit Q16). Then:
- a transition function;
- a results view on the Doctor screen.

Nothing is invented before that decision.

### A15. Expense budget disappeared: stored only in the browser (Medium)

**Report (2026-11-04):** a ₦50,000 expense budget, with its remaining balance, disappeared from Expenses.

**Verified 2026-11-04 (live project read-only):** the budget was never stored on the server. `Expenses.jsx` kept it in
`localStorage` (`carehub_expense_budget[business][YYYY-MM]`); no live table or column holds a budget. Expense records are
intact (2026-10: 22 rows across 4 businesses; 2026-11: 16). So the budget vanished at every new month (it was read for
the month shown only; the report came in on 4 November), on another device, browser or profile, after site data was
cleared or evicted (Safari, 7 days unused), and staff never saw it although the screen said they could.

**Fixed in code:** `supabase/migrations/carehub_20270103_expense_budgets.sql` (table `expense_budgets`, members read,
Owner-only `set_expense_budget`), `modules/expenses/useExpenseBudget.js`. A month without its own budget uses the latest
earlier one; budgets still in the Owner's browser are moved to the database on their first visit; a failed read is
shown as an error, never as "no budget" or "all remaining". Before the migration is applied the browser is used, as
before, with a notice. Tests: `expenseBudgets.db.test.js` (PGlite, live helpers), `Expenses.budget.test.jsx`.
See [Expense-Budgets.md](../docs/architecture/Expense-Budgets.md).

**Applied 2026-11-04** (version 20261104143040) with the owner's approval; rolled-back live probe passed (Owner sets,
staff and other businesses refused, carry-over, no direct writes, anon refused); security advisor: baseline plus the
one intended `set_expense_budget` finding. **To close:** the reporting Owner opens Expenses once on the device where the
budget was set (that moves it to the database), and it shows there and to staff.

### A16. Expenses had no payment status (Low) — closed 2026-11-09

**What (verified 2026-11-09, live columns):** `expenses` holds category, description, amount, date, staff and who
recorded it; there is no paid/unpaid state. The new Expenses filters (date, category, recorded by, amount, search;
[Record-Filters-POS-Customers-and-Held-Sales.md](../docs/architecture/Record-Filters-POS-Customers-and-Held-Sales.md))
therefore cannot filter by payment status. Money the business still owes is recorded as a purchase or a "We owe" debt,
which the Debts filters cover.

**Decided 2026-11-09 (owner request):** add payment status to expenses. **Built:** migration
`carehub_20270107_expense_payments` (amount paid, method, append-only `expense_payments` history,
`record_expense_payment`, a guard on direct edits) and the app (Payment choice when logging, Paid / Still to pay
totals, status filter, Record payment, history). Verified by 14 PGlite tests and the CareHub suite. The app works
unchanged until the migration is applied.

**Closed 2026-11-09:** applied with the owner's approval (version `20261109100502`); all 55 existing expenses read
paid in full with matching history; the rolled-back live probe passed (unpaid and part-paid expenses, payments in parts
by the Owner and a cashier, over-payment, direct edits, history writes, another business and anon all behave as
intended). Results in the migration header.

### A17. Inventory bulk delete and restore (Medium) — closed 2026-11-10

**What:** a plain product delete cascades away customer reviews, shop listings and stock-count lines, is refused for
products in orders or with batches, and leaves stock out of the ledger (live foreign keys, 2026-11-10). Bulk delete,
"Delete all & re-upload" and restore therefore go through `delete_products()` / `restore_deleted_products()` in
`supabase/migrations/carehub_20270109_inventory_bulk_delete.sql`, which keep linked products with the reason, write
stock off, keep a restorable copy and audit. Verified by 9 PGlite tests; see
[Inventory-Bulk-Edit-and-Delete.md](../docs/architecture/Inventory-Bulk-Edit-and-Delete.md). Until applied, bulk
delete says the update is needed and single delete works as before.

**Closed 2026-11-10:** applied with the owner's approval (`carehub_20270109_inventory_bulk_delete`, version
`20261110075244`), plus `carehub_20270110_restore_respects_plan_limit` (restore now stops at the plan's product limit:
the plan trigger does not see the function's own inserts). Rolled-back live probe passed (results in the migration
header); live data unchanged afterwards.

### A18. Six products with no business (Low)

**What (live, 2026-11-10):** 6 of 9,930 `products` rows have `business_id` NULL. No business can see or act on them
(every policy and function is scoped by business), so they are inert, but they are orphaned data.

**Close by:** look at what created them (names and created_at), then delete them or attach them to their business.

### A23. Purchases import and export: export audit migration (Low) — closed 2026-11-11

**What (2026-11-11):** purchases can be uploaded from Excel/CSV and exported to Excel/CSV
([Purchases-Import-Export.md](../docs/architecture/Purchases-Import-Export.md)). Uploads need no database change. Exports
are audited through `record_export_audit`, whose allow-list (read live 2026-11-11, identical to
`carehub_20261210_pos_accounting` §13) does not know `purchases.xlsx` / `purchases.csv`, so until
`carehub_20270115_purchase_export_audit` is applied the export is saved with "the audit record could not be saved".
Verified by 16 PGlite checks (`scripts/db-tests/purchaseExportAudit.pglite.mjs`).

**Closed 2026-11-11:** applied with the owner's approval (version `20261111153144`). Rolled-back live probe as a real
Owner, a staff member on an export role, a staff member without it and another business's owner: purchase exports
recorded as cost data for the first two, refused for the others and for anon and unknown types; nothing persisted.
Results in the migration header.

### A24. Expenses: set a new budget once one is used up (Medium) — closed 2026-11-11

**What (2026-11-11):** only Edit existed, which overwrote the month's budget: the overspend disappeared and the spending
that exhausted the old budget counted against the new one. `carehub_20270116_expense_new_budget` adds `starts_on`, an
insert-only `expense_budget_history`, and the Owner-only `start_new_expense_budget`; Edit now records the amount it
replaces. The app offers Set new budget only once the migration is applied. Verified by 11 PGlite tests
(`apps/carefind/src/test/expenses/expenseNewBudget.db.test.js`) with the live helpers and the live `set_expense_budget`
(read 2026-11-11). Details: [Expense-Budgets.md](../docs/architecture/Expense-Budgets.md) "Set new budget".

**Closed 2026-11-11:** applied with the owner's approval (version `20261111153408`). Rolled-back live probe (22 checks)
on the business that reported A15, whose ₦50,000 November budget was already used up (₦50,700 by the 10th): the Owner's
new budget closed the old one with that spending in the history and counted from its start; staff, managers, another
business and anon were refused; nobody could write the history directly. Security advisor: the baseline plus the one
intended finding for `start_new_expense_budget`. Results in the migration header.

### A25. Cost price is readable by every member of a business (Medium, owner decision)

**What (verified in code 2026-11-11):** the shared product catalogue loads `products?select=*`, so `cost_price` reaches
every signed-in member of the business, cashiers included, and is readable through the API whatever the screen shows.
The new POS switch ([POS-Cost-Visibility.md](../docs/architecture/POS-Cost-Visibility.md), permission
`canViewCostPrice`) only controls what the POS displays; it widens nothing.

**Close by (decide):** keep costs visible to all members (record it as accepted), or make them a data-level secret: a
column-level revoke on `products.cost_price` for non-cost roles with a cost-free read for them (view or RPC), and every
cost reader (Inventory, Purchases, reports, transfers, POS) switched over. The second changes access for existing roles
and needs a plan before implementing.


**Decided 2026-11-16 (owner):** the Owner or staff given access ("See cost prices"), screens first, then data.
**Step 1 done (screens):** Inventory shows cost price, margin, total profit and profit margin, the cost field in the
product form and bulk edit, and Cost Price / Cost Value in the Excel export only to the Owner or `canViewCostPrice`;
for anyone else the product's cost is saved unchanged. The POS already followed it. The permission is now labelled
"See cost prices" (Staff › Roles). Purchases still show what was paid (entering costs is the purchase itself; the
screen is limited to roles with Purchases). Tests: `modules/inventory/Inventory.cost.test.jsx`.
**Still open (step 2, data-level):** the API still returns `products.cost_price` and purchase costs to every member;
all staff share one database role, so this needs cost moved into a protected table and every reader and writer
(14 app files, 11 database functions, purchases) switched over. To plan and approve separately.
### A33. Incomplete uploads, unreported purchase debts, supplier phone, POS out-of-stock price (High) — closed 2026-11-16

**What (verified 2026-11-16 on `main` at `56e20dd` and the live database):** the Inventory upload skipped every row
whose *generic* name matched a product in stock, split rows on raw line breaks, read .xlsx as text and dropped nameless
and over-limit rows uncounted. `recordUnderpayment` returned null for a failed write, so Purchases reported a lost debt
as recorded. No supplier phone in Record Purchase or the purchase template; no price on out-of-stock products at the POS.
Debt linking itself was checked and found complete (A26, A32).

**Closed 2026-11-16 (app only):** every Inventory row is accounted for (imported / duplicate / needs fixing / over limit /
failed, with reasons and a rows-to-fix file); failed purchase debts reported; optional supplier phone saved on the
supplier record; POS shows the price. Details and test plan:
[Bulk-Uploads-and-Debt-Linking.md](../docs/architecture/Bulk-Uploads-and-Debt-Linking.md).

### A32. Credit-sale debts without their client (Low) — closed 2026-11-16

**Found 2026-11-16 (live, read-only)** while checking the Client Account against Debt Management: 8 `credit_sale`
debts have no `client_id`. For one client both credit sales are linked to the client but their debts are not (₦22,600).
The Clients page still counts them by exact name, so nothing shown is wrong today, but a renamed client, or two
clients sharing the name, would lose them from the position. **Close by:** a data fix setting `debts.client_id` from
the sale (`source = 'credit_sale' and source_ref = sales.txn_no`, same business) where the sale has a client, and
checking why those debts were created without it. Needs owner approval (changes data).

**Closed:** `carehub_20270121_link_credit_sale_debts` (applied with owner approval, version 20261116102618, after a
dry run in a rolled-back transaction) set `client_id` on the 3 debts whose single matching sale has a client of the
same business (TXN657611 ₦17,800 and TXN804886 ₦4,800 open, TXN568634 paid); nothing else on any debt changed. The
other 5 are left as they are: 3 walk-ins, and "Musa" (₦3,200 open) and a clinic (paid), sold to without a client
record (add a client and link from Debts if wanted). **Cause: historic.** The till passes the sale's client to the debt
and `edit_sale` keeps them in step; every credit-sale debt since 2026-10-26 10:37 (42 of 42) carries its sale's
client, so no code change. After the fix every client's Client Account balance equals Debt Management's by link
(0 of 39 differ). Tests: `apps/carefind/src/test/debts/linkCreditSaleDebts.db.test.js` (2, PGlite).

### A31. Client opening balances: supplier functions and one per client (Medium) — closed 2026-11-16

**What (2026-11-16):** "We owe client" opening balances are manual `we_owe` debts linked to the client. Read live:
`get_supplier_accounts`, `get_supplier_activity` and `record_supplier_payment` take every manual `we_owe` debt as a
supplier's supply record, so such a balance would have shown as a supplier named after the client and could have
taken a supplier payment (reproduced on PGlite). `carehub_20270120_client_opening_balances` adds `client_id IS NULL`
to those predicates (checked edit of the live definitions; aborts on mismatch or a second run) and a unique index for
one opening balance per client. Details: [Client-Position-and-Opening-Balances.md](../docs/architecture/Client-Position-and-Opening-Balances.md).
Tests: 8 PGlite. **To close:** apply with owner approval, probe (supplier accounts unchanged; a client credit not
listed or payable as a supplier; second opening balance refused), then deploy the app change.

**Closed:** applied 2026-11-16 as version 20261116092716 with owner approval; probed inside a rolled-back transaction
before committing and again after: all supplier accounts identical, a client's "we owe" balance neither listed nor
payable as a supplier, a second opening balance refused, function grants unchanged. App change pushed after.

### A29. Resuming a held sale lost its client (Medium) — closed 2026-11-16

**Found 2026-11-16** while adding Edit Client: `openHeld` (POS.jsx) restored only `client_name`; checkout found the
client by exact name (`creditCustomerFor`). A client renamed after the sale was held, or two clients with the same name,
meant the completed sale was saved without the client or against the other one, and a credit sale was refused for
having no customer. **Fixed:** the client is re-picked by the held sale's `client_id`. Test: `POS.held.test.jsx`
"Held sales linked to a client" (the same-name case fails on the previous code). Details:
[Client-Edit.md](../docs/architecture/Client-Edit.md) §3.

### A30. Client totals writable by members; anon grants on clients (Low) — closed 2026-11-16

**Verified live 2026-11-16 (read-only):** `clients` has no triggers; the only policy is "clients of own business" (ALL,
`current_business_ids()`); `authenticated` and `anon` hold every table privilege. So any member can PATCH
`visit_count` and `total_spend`, which are meant to come from sales (`refresh_client_totals`). Edit Client never sends
them. **Close by:** a BEFORE UPDATE trigger keeping both columns unless the caller is the totals function or a trusted
role, and revoking `anon`'s grants (RLS already denies it). Needs owner approval (changes access for existing roles).

**Closed** (owner's decision 2026-11-16: the Owner or staff given access): `carehub_20270122_client_totals_guard`,
applied with owner approval as version 20261116104753 after a probe in a rolled-back transaction, and probed again.
`can_adjust_client_totals(business)` (Owner, or a role with the new **canAdjustClientTotals** switch in Staff › Roles)
gates a BEFORE INSERT OR UPDATE trigger on `clients`: without it, a change to visits or total spent is refused and a
new client starts at 0; the database's own recalculation after each sale (`refresh_client_totals`, run as postgres) is
unaffected. `anon` lost every privilege on `clients`; `authenticated` lost TRUNCATE, REFERENCES and TRIGGER. Edit
Client shows the two figures to the Owner and permitted staff, noting the next sale recalculates them. Tests:
`apps/carefind/src/test/clients/clientTotalsGuard.db.test.js` (6, live helpers and grants; fails if the helper is not
executable by authenticated), `clientEdit.test.js`, `Clients.edit.test.jsx`. Advisor: the helper's SECURITY DEFINER +
EXECUTE warning is intended (it answers only for the caller), as `caller_owns_business`.

### A28. Supplier list: migration to apply (Low) — closed 2026-11-15

**What (2026-11-15):** bulk supplier import/export needed somewhere to keep contact details; suppliers were only names
on purchases. `carehub_20270119_supplier_directory` adds `suppliers` keyed by the purchases' supplier key, with RLS for
members, no DELETE, and a guard that keeps the key fixed. The app shows the list, import, Add / Edit details and the
contact columns in the export only once the table exists. Details and test plan:
[Supplier-Directory.md](../docs/architecture/Supplier-Directory.md). Tests: 10 PGlite (live helpers and grants), 24 app.

**Closed:** applied with owner approval as version 20261115224942; probed before committing (inside a rolled-back
transaction) and after: member add / edit accepted, same name in other capitals ignored, rename and delete refused,
another business sees nothing and cannot insert, anon refused. Security advisor: no finding for the table.

### A27. Owner's sales at a branch refused: "This sale is not authorized for your account." (High) — closed 2026-11-15

**Report (2026-11-15):** "blocked by the server … not authorized for your account" at the till, again and again.

**Verified 2026-11-15 (live definitions, read-only):** the message comes from the BEFORE INSERT trigger
`guard_sale_item_prices`. It recognised an Owner only when `businesses.email` of *the sale's own business* is theirs,
else it looked for a staff row there, else refused. The sales RLS policy (`current_business_ids()`) also gives an Owner
every branch below their business, and a branch is its own `businesses` row with its own email (all 3 live branches
differ from their parent). So the Owner passed RLS at a branch, had no staff row there, and the trigger refused the
sale. Queued sales show it most (they are posted under the location they were rung up at); online sales at a branch are
refused the same way. Queued sales are not lost: refused sales stay in the device queue and sync once the fix is live.

**Fixed:** `carehub_20270118_sale_guard_branch_owner` recognises an Owner when the sale's business is in
`current_business_ids()` and `caller_owns_business()` holds (the helper the live "owner manages own branches" policy
uses); nothing else in the trigger changes. Widens nothing RLS did not already allow: parent staff at a branch, a
branch outside the depth limit and strangers are still refused, and price overrides by staff still are. Tests:
`apps/carefind/src/test/pos/saleGuardBranchOwner.db.test.js` (10, PGlite, live helpers, policy and **function grants**;
reproduces the refusal first).

**Applied 2026-11-15** with owner approval as version 20261115222717, probed live before committing (inside a
rolled-back transaction) and after: Owner at a branch accepted, staff at catalog price accepted, stranger refused, staff
price override refused.

**Incident during the fix (2026-11-15, 21:38:11–21:39:23 UTC, 72 s):** the first version (20261115213811) called
`is_business_owner()`, which `authenticated` cannot execute (only `postgres` and `service_role`; its other callers are
SECURITY DEFINER). The trigger runs as the caller, so every signed-in sale was refused with "permission denied for
function is_business_owner". The live probe caught it and it was rolled back (20261115213923). No sale was recorded in
that window (last sale before it: 21:28:55); a till that tried one would have shown the error, and a queued sale stays
queued. Cause of the miss: the PGlite test granted EXECUTE by Postgres' default (PUBLIC); it now reproduces the live
grants and fails on that version. Lesson for every trigger that runs as the caller: check the live `proacl` of each
helper it calls, and probe new bodies inside a rolled-back transaction before applying.

**Remaining:** a till holding refused queued sales sends them on its next Sync.

### A26. Debts, supplier accounts and credit accounts: migration to apply (Medium) — closed 2026-11-15

**What (2026-11-14):** Receivables / Payables, part payments with history on debts recorded by hand, Excel/CSV debt
import (matching or creating customers and suppliers without duplicates) and export, Purchases › Supplier summary
(supplier accounts from purchases plus supply records, one payment applied oldest first) and POS › Credit customer
accounts. Details: [Debt-Accounts-and-POS-Stock-Limits.md](../docs/architecture/Debt-Accounts-and-POS-Stock-Limits.md).
POS stock limits (same note, §1) need no database change.

**Database:** `supabase/migrations/carehub_20270117_debt_and_supplier_accounts.sql` (written against the live schema
read 2026-11-14; 16 PGlite tests in `apps/carefind/src/test/debts/debtAccounts.db.test.js`). Until it is applied the app
works as before: debts can only be marked paid in full, the supplier summary shows purchase totals without supply
records or account payments, import says it is not available yet, and a customer-account payment that fits the oldest
visit is recorded on it.

**Reported 2026-11-15 as "debt upload not working; uploaded records neither processed nor displayed":** this is the
cause. Verified live that day: none of the migration's functions (`import_debts`, `get_supplier_accounts`, …) or
`debt_payments` exist, so every import stops at the preview. Its 24 PGlite tests pass on `main`.

**Done meanwhile (2026-11-15, no migration):** Record Debt links a typed debt to its client (created once when missing,
by name or phone, never guessing between two of one name) or supplier account, and **Link to clients** links the 3 live
unlinked receivables (note §2, "Record Debt: linking a debt typed in").

**Closed by:** applied to production 2026-11-15 with the owner's approval (version `20261115205734`) after checking no
later migration had changed the functions it replaces; the rolled-back live probe passed every step and the security
advisor shows only the intended new findings (results in the migration header). The 3 existing unlinked
receivables (three businesses; no name matched an existing client) were linked on 2026-11-15 with the Link to clients
rules: one client record created for each, notes "Added automatically when a debt was linked."; 0 left unlinked.

**Also found (not changed):** `anon` holds full table grants on `debts` (RLS denies it every row; revoke as defence in
depth). **Proposed:** a `suppliers` table so a supplier is an id rather than a normalised name (note §5); it would
re-key purchases and their functions, so it needs its own plan.

### A34–A38. Hospital Model findings (verified 2026-11-16)

Found while auditing the Hospital Model against the hospital upgrade specification. Full evidence, the gap matrix and the
recommended sequence are in
[Hospital-Model-Current-State-and-Gap-Analysis.md](../docs/architecture/Hospital-Model-Current-State-and-Gap-Analysis.md)
(§3.5 and §4). Verified against `main` at `7eadd23` and the live database (read-only).

- **A34 (High): clinical data is open to every role.** Each of `patients`, `triage`, `consultations`,
  `prescriptions`, `lab_requests`, `lab_results`, `imaging_requests` and `patient_messages` has one `FOR ALL`
  policy scoped only by business membership, so a Cashier can read every diagnosis and delete a patient. Every
  clinical foreign key is `ON DELETE CASCADE`, so deleting a patient deletes their clinical history. There is no audit trail.
  **Close by:** role-scoped read and write through checked functions, no client DELETE on clinical tables,
  retention-safe deletion, an append-only clinical audit. This changes access for existing roles and needs a plan
  approved first.
- **A35 (High): the Hospital Model boundary is UI-only.** No policy checks the business type (3 live patients belong to
  non-hospital businesses). `businesses.business_type` can be changed by the owner through the API: the `own business
  row` policy allows the update, `authenticated` holds column UPDATE, and neither `guard_business_privileged_columns`
  nor `businesses_operating_model_guard` checks the column. **Close by:** guarding `business_type` (platform-only,
  audited change), and hospital-only writes on the clinical tables.
- **A36 (High, production defect): the Doctor screen cannot send to Lab or Imaging.** `Doctor.jsx` writes
  `patient_name` to `lab_requests` and `imaging_requests`, which have no such column. The consultation and prescription
  are saved first, so a failure leaves partial records, and a retry duplicates the consultation. Also: `Lab.jsx` and
  `RxInbox.jsx` `JSON.parse` jsonb values that the live rows hold as arrays; Rx Inbox discharges the patient on dispense
  whatever is pending, without a stock deduction. Not reproduced through the API (read-only audit); the evidence is the code
  and the live columns. **Close by:** fixing the writes and reads, one atomic consultation function, with tests.
- **A37 (Medium): hospital schema not under version control.** None of the eight tables is created by a migration
  file. `anon` and `authenticated` hold every privilege, TRUNCATE included (same over-breadth closed for `export_logs`
  in A2). **Close by:** a baseline migration reproducing the live schema, verified on PGlite, then revoking the
  unneeded grants.
- **A38 (Medium, owner decision): two patient identities.** Reception writes `patients`; the "Patients" menu, POS,
  debts and appointments use `clients`. The specification requires one identity, reused. **Close by:** an owner
  decision on the identity of record, then a migration plan. This blocks the encounter model (Phase 1).

**Phase 0 (2026-11-17): closed A34–A38.** The owner decided `clients` is the patient identity, asked for Phase 0 and
approved applying it. Three migrations and the app change, applied in order with a rolled-back live probe before and
after (results in each migration header):
`carehub_20270123_hospital_schema_baseline` (a record of the live schema; a no-op on production; the eight tables leave
the migration drift ratchet's known gap), `carehub_20270124_hospital_access` (database-enforced clinical roles and
Hospital Model boundary, `business_type` platform-only, no client DELETE/TRUNCATE, history kept, append-only
`clinical_audit_log`), `carehub_20270125_hospital_identity_and_workflow` (patients linked to clients, atomic
registration, consultation and dispensing). Applied as versions 20261117092425, 20261117092614 and
20261117092916; the app change deployed after the third. Verified by 37 PGlite tests (`apps/carefind/src/test/hospital/`),
21 unit tests (`apps/carehub/src/modules/hospital/`) and the live probes. **Left for the owner:** 3 test patients of
2026-07-18 at pharmacies became clients in those pharmacies' lists and are kept there while their visit rows exist. Design, the per-role access table and what changes
for existing staff: [Hospital-Phase-0.md](../docs/architecture/Hospital-Phase-0.md).

### A39. Bulk-imported directory listings invisible to companies (High) — closed 2026-11-18

**What (verified live 2026-11-18):** 215 businesses (124 pharmacies, 91 hospitals) were bulk-imported by the platform
admin into the platform Business Directory on 2026-11-17, all with address, state, LGA, city and Nigerian
coordinates, all `unverified` (every import arrives unverified). Manufacturer / Importer companies saw none of them:
1. Field Report's "Possible nearby businesses" (`nearby_directory_businesses()`) returned verified listings only.
2. `field_activities_directory_link_guard()` refused to link an unverified listing to a report.
3. Facility Discovery, the companies' business directory, read registered `businesses` (plus map data) only; since
   `carehub_20261208` companies cannot read directory tables, so there was no path at all.

The records themselves were saved correctly, with no missing coordinates or places. The cause was the read paths.

**Fix (written, not applied):** `supabase/migrations/carehub_20270126_directory_listings_in_field_and_discovery.sql`
defines one eligibility rule (platform, active, not demo, not rejected; unverified kept and labelled) for the
suggestion, the link guard and a new read-only `discover_directory_listings()` (name / category / type text,
state / LGA / city, radius). Callers must belong to a Manufacturer / Importer or Wholesale business, or be platform staff. The
CareHub Discovery engine adds the directory as a source, keeps its recorded verification, and reports when the
directory could not be read. **Security:** widens company access from "verified listings within 1 km, no contact" to
every eligible listing with business phone and coordinates (no e-mail, contact person or notes); tightens who may call
the nearby function. Details: [CareHub-Business-Directory-and-Discovery.md](../docs/architecture/CareHub-Business-Directory-and-Discovery.md).

**Verified:** 34 PGlite tests (the defect reproduced first), 7 engine tests (fail on the old code), the full CareHub
suite and build. A rolled-back live probe as a real Manufacturer / Importer account found the following.
Field suggestion at the first import's position: 4 listings including it. Discovery nationwide: 216 (215 imports + 1
verified OSM listing). Keyword "pharmacy": 124. Keyword "hospital": 95. Within 5 km: 48, nearest first. Name search
finds it. A report linking an import is refused before the change and accepted after. Direct table reads: 0 rows.
A pharmacy account is refused. Production was confirmed unchanged afterwards.

**Closed by:** the app change deployed (`a5b183a`), then the migration applied with the owner's approval (version
`20261118114804`). The post-apply probe repeated every result above against production (the report insert rolled
back; no probe row left), and confirmed the grants: both functions executable by `authenticated` only, the link guard
by no API role. **Verified 2026-11-18 (owner instruction):** all 215 imports set to `verified` in one statement, scoped to platform,
active, unverified `import` rows; `verified_at` stamped by the trigger, `verified_by` set to "owner-approved bulk
verification of 2026-11-17 import (Claude Code session, 2026-11-18)" because no admin session was signed in; one
`admin_audit_log` entry (id 11, action `directory.bulk_verify`) lists all 215 ids. After: directory 216 verified
(215 imports + 1 external), none unstamped; a Manufacturer / Importer account sees all 216 as verified in Discovery
and Field Report. **Note:** this was a bulk owner decision, not a per-business check; to undo, set the ids in audit
entry 11 back to `unverified` (the trigger clears the stamp).

### A40. Delivery map popups rendered names as HTML (Medium) — closed 2026-11-18

**What:** `apps/carefind/src/components/shop/DeliveryTrackingMap.jsx` built its Leaflet popups as
`<strong>${pickupStation.name}</strong><br/>${pickupStation.address}` and the same for the delivery address, unescaped.
A station name or an address containing `<img src=x onerror=...>` would run in the customer's (or public tracking
page visitor's) session when the marker was opened.

**Closed by:** the map switch to the shared engine ([Maps.md](../docs/architecture/Maps.md)): every popup is a DOM node
built with `textContent`. Test: `apps/carefind/src/components/maps/__tests__/maps.test.jsx` ("a station name or
address with HTML stays text").

### A64. Pharmacy feedback 2026-12: prices in counts and purchase edits, categories, reorder level, Inventory layout (Medium) — closed 2026-12-01

**What (verified 2026-12-01 against `main` at `cf27152` and the live database):** (1) `save_stock_validation_session`
saved quantity and expiry only; (2) the category pickers offered `PRODUCT_CATS` only and `purchaseImport.js` turned any
other category into "Other" (live data already holds custom categories from uploads: BLOOD TONICS, ANTIMALARIA…);
(3) 21 places (Inventory, POS, dashboard, product card, uploads, export, Record Purchase) read `reorder_level || 5` or saved `parseInt(x) || 5`, so a typed 0 became 5 (live: 0 products at 0,
10,116 of 15,323 at 5); (4) Inventory rendered six stat cards, the full running-low list and one chip per category above
the search box; (5) 14 columns with Actions last, so Edit / Delete were off-screen at 1280–1366 px; (6) Edit Purchase
locked selling prices and `edit_purchase` ignored them. **Also found:** `edit_purchase` returned `to_jsonb(products)`
including `cost_price` to anyone with "Edit purchases" (SECURITY DEFINER, so the column guard of carehub_20270203 did
not apply); and A50 follow-up 2 (wholesale lost on edit).

**Done (app, tested):** everything in [Pharmacy-Feedback-2026-12.md](../docs/architecture/Pharmacy-Feedback-2026-12.md).
The app works before the migrations (price changes are refused with a clear message, nothing saved; categories fall
back to the standard and in-use lists).

**Migrations (PGlite-tested; applied 2026-12-01 with owner approval, versions 20261201200706 / 20261201201449 /
20261201201732, md5-checked and probed live; evidence in each header):** `carehub_20270221_stock_count_prices` (can_edit_prices, count prices),
`carehub_20270222_business_product_categories` (table; reorder default 1), `carehub_20270223_purchase_edit_prices`
(edit_purchase prices, wholesale kept, cost reaches the product, cost leak closed).

**Open (follow-ups):**
1. ~~Direct price writes through the API~~ **closed 2026-12-01** by `carehub_20270224_product_price_guard`: trigger
   `guard_product_prices` (a direct change to price, wholesale or cost needs "Edit prices", cost also "See cost
   prices"; CareFind owners/claimants and checked functions unaffected); Record Purchase sets the cost through
   `set_product_cost_from_purchase`.
2. Existing products keep their stored reorder level (mostly 5); owners change them per product or with Bulk edit.

### A72. `news-images`: open uploads (High)

**Evidence (live catalogue, 2026-12-04):** `storage.objects` policy "Anyone can upload news images": `INSERT`, roles
`{public}`, `WITH CHECK (bucket_id = 'news-images')`; `storage.buckets` row `news-images`: `public = true`,
`file_size_limit` null, `allowed_mime_types` null. With the public anon key anyone can store HTML, SVG or executables of
any size on CareFind's storage domain (hosting abuse, script in SVG/HTML served from storage, storage cost).
**Close by:** authenticated only, first folder = `auth.uid()`, 5 MB, JPEG/PNG/WebP, as `post-images`; the News composer
uploads to `<uid>/…` (today `news-<uid>-<ts>.<ext>` at the root). PGlite test, owner approval, live probe as anon and
as a user writing outside their folder.
**Done 2026-12-04:** migration applied (version 20261204214432); the live probe results are in its header. Kept
deliberately: a second INSERT branch for the flat name `news-<own uid>-<digits>.<ext>`, which the deployed app
(`7fc4ffb`) still writes, so hero uploads keep working until A48 is fixed. **Still open:** remove that branch after the
folder upload (`newsImageUpload.js`) is live; check over HTTP that a declared `text/html` upload and a file over 5 MB
are refused and that published hero images still load (not reachable from the session that applied it). Plan: [docs/carefind/CAREFIND_IMPLEMENTATION_PLAN.md](../docs/carefind/CAREFIND_IMPLEMENTATION_PLAN.md) §4.1 S1.

### A73. CareFind News: workflow and engagement defects (High), with A74–A76

Full evidence and fixes in [docs/carefind/CAREFIND_IMPLEMENTATION_PLAN.md](../docs/carefind/CAREFIND_IMPLEMENTATION_PLAN.md)
§4 (B1–B11, S2–S7). Key points: B1 is in production since the 2026-11-26 deploy (`7fc4ffb`) but no one has submitted
since 2026-09-05; its tests mock the old return shape. B3 is deduced from the live foreign key and the code, not
exercised (the gift transaction rolls back, no coins are lost). Four submissions have waited since 2026-07-05 to
2026-09-05 (owner).

**2026-12-05:** migrations `carefind_20270303` (workflow), `20270304` (co-authors) and `20270305` (engagement) applied
with the owner's approval, each after a read-only readiness check, and probed live as a member and as anon inside
rolled-back transactions (evidence in each file's header). Phase 4 closes B2, B3, B4, B6, B8 and B9 in code; found
along the way: A84 (comments on production), A85 (anonymous count inflation, accepted), A86 (live-show gifts),
A87 (comment paging).

**2026-12-06 (Phase 5):** B10 fixed in code: search engines, AI crawlers and preview bots get the whole story with its
headings, lists, links and images (alt, caption, size) in the writer's order (`articleBodyHtml`), with one canonical
URL per story (301 from any other address; unpublished stories stay 404 + noindex with no redirect). Found along the
way and fixed in the same change: a story posted as a business was typed `Person` in structured data; share cards for
news advertised the requested URL as canonical (an old slug gave a second canonical); body headings rendered as extra
`h1`s on the article page; generated descriptions kept `#` heading markers and raw link addresses. Recorded: A88
(dead recommendations component), A89 (main image has no description), A90 (feed article posts still flattened).
Migration `carefind_20270306_news_seo` (editor SEO fields) applied and probed live 2026-12-06.

**2026-12-06 (Phase 6):** the items found in Phases 4 and 5 closed in code: A86 (show gifts, migration
`carefind_20270307` awaiting approval), A87 (comment paging), A88 (dead code removed), A89 (main image description,
migration `carefind_20270308` awaiting approval), A90 (feed article posts). Recorded: A91 (unused `live_gifts` table).

**2026-12-11:** migrations `carefind_20270307` (A86) and `carefind_20270308` (A89) applied with the owner's approval,
each after a read-only readiness check showing the live functions they replace were exactly the 20270304/20270305/
20270306 versions (evidence in each file's header). Their app parts reach production with A48.

### A79. CareFind News: contact details readable through the API (High)

Live 2026-12-04: `information_schema.role_column_grants` gives `anon` and `authenticated` SELECT on every `news`
column; the only SELECT policy is "Public reads approved news" (`status = 'approved' or author_id = auth.uid()`). So
`GET /rest/v1/news?select=contact_phone,contact_email&status=eq.approved` returns them to anyone. The composer asks for
them as a way for the team to reach the writer, and the article page never shows them. Fix (in
`carefind_20270303_news_editorial_workflow.sql` §F): revoke table-wide privileges, grant SELECT on the public columns
only and INSERT on the columns the composer sends. Tested on PGlite ("contact details are not readable", before and
after). **Applied 2026-12-05** and probed live: a client reading `contact_phone` is refused (42501).

### A92. Inventory stock position: six indicators and stock alerts under Filters (Medium) — closed 2026-12-06

**What (verified 2026-12-06 against `main` at `1bac2ef` and the live database):** (1) the six Inventory figures were
behind a collapsed "Show summary" (pharmacy feedback item 4, A64) and three were hidden from roles without cost access;
(2) `computeInventoryStats` added `price × stock` for every stock product, so stock below zero (413 live products)
*reduced* the value, and expired (59 live products with stock) and quarantined products were valued as sellable; (3) the
figures were for the whole catalog while the list followed search and filters; (4) `edit_sale` / `delete_sale` (and, since A77,
a `refund_sale` that returns items) move stock in the database, but Financial Reports refreshed only sales figures, so
Inventory showed the old stock until the next catalog refresh; (5) running low and out of stock were a summary line, expired and expiring a select, and the two
selects could not combine low with out, or expired with expiring. Also found: the Reports transaction test's
`hooks/queries` mock lacked `invalidateSalesFigures`, so `onChanged` threw (and was swallowed) after every correction in
that test.

**Done (app only, no database change):** everything in
[Inventory-Stock-Position.md](../docs/architecture/Inventory-Stock-Position.md). `inventoryStats.js` values available
stock only (no services, nothing at or below 0, nothing expired or held) and reports what it left out;
`inventoryFilters.js` holds search, category and the four alerts (OR across alerts), replacing the inline filter and
its copy of `daysToExpiry`; the figures are worked out from the list shown; `SaleDetailModal` gains `onStockChanged`
(an edit, a delete, or a refund whose answer lists returned items; not repayments or money-only refunds), which Reports
uses to reload the catalog. Measured in Chromium at laptop, tablet and phone widths.

**Security:** no access widened. Cost-based figures show Restricted without "See cost prices" and Not available on the
saved offline copy (which never holds costs). Potential Sales Value uses selling prices only.

**Follow-up (open):** per-batch valuation. `stock_batches` has its own quantities and expiry (79 batches in 6 businesses,
1 expired with quantity on 2026-12-06); Inventory values at product level and does not load batches. The Excel export
still values each row as stored (a row below zero exports a negative value), so its column total can differ from the
indicators by the excluded stock.

### A93. Products deleted by the duplicate merge and by plain DELETE (High) — open (fix applied 2026-12-06; data recovery remains)

**What (verified 2026-12-06 against `main` at `1bac2ef` and the live database, read-only):** a pharmacy's products
disappeared from POS search and barcode scanning. They were deleted from `products`: 18 by Inventory's Clean up
duplicates on 2026-11-30 05:29 UTC (14 groups, grouped by name OR generic name before A68's fix of 2026-12-01), 18 by a
plain DELETE with no record. 12 of them had been sold (77 lines), 5 had barcodes; 5 were re-registered without
barcodes. The client load path (paging, offline copy, search index) was checked and is not involved.

**Defects:** `merge_duplicate_products` hard-deletes with no copy (unlike `delete_products`), neither moves nor checks
barcodes, accepts any group the client sends, and writes nothing for zero-stock duplicates. The `products of own
business` policy is `FOR ALL`, so any member in any role can DELETE products through the API, bypassing `canDelete`,
unrecorded and unrestorable; `Inventory.jsx` still falls back to it.

**Close by:** (1) a migration that snapshots merged products and the rows repointed, refuses differing barcodes, checks
sameness server-side, adds `restore_merged_products` (original ids back), and closes plain DELETE on `products`;
(2) the Clean up dialog showing barcodes and strength, groups unticked, Merge history with Undo; (3) with the owner's
approval and the pharmacy's confirmation, re-create the wrongly merged products under their original ids from the
ledger and sale snapshots, restock through Stock Validation, and merge the re-registered copies into the originals;
(4) ask the two other businesses that merged whether their products were true duplicates. The 18 plain-deleted
products can only come back from a backup. Details: [docs/audits/2026-12-06-products-disappearing-after-duplicate-merge.md](../docs/audits/2026-12-06-products-disappearing-after-duplicate-merge.md).

**Progress (2026-12-06):** (1) and (2) are in code on `main`: `supabase/migrations/carehub_20270302_merge_keeps_products.sql`
(`MERGE_NOT_SAME`, `MERGE_BARCODE_CONFLICT`, `merged_products`, `restore_merged_products`, DELETE and TRUNCATE revoked
from the API roles, and `deleted_products.product` closed because it exposed cost prices), the Clean up dialog and
Recently merged with Undo. 57 PGlite tests and the CareHub tests pass; mutation checked. Migration applied 2026-12-06 as version 20261206171452
with the owner's go-ahead; live probe (rolled back) and advisors recorded in its header.

**Recovery (2026-12-06, owner's instruction):** the 2026-11-30 merge was rebuilt into `merged_products` from the
ledger and sale records (18 copies, 14 merges) and 17 products were restored under their original ids by platform
staff (sales history joins again; barcodes, prices, generic names and expiry from the last sale; 115 units moved back
through the ledger; 13 platform audit rows). The one likely true duplicate (water for injection) stays merged and can
be undone from Recently merged. 7 never-sold products came back with name only, price 0, stock 0 and unlisted from
CareFind (their 20 units stay on the kept products). The pharmacy must count the restored products and their kept
products in Stock Validation, price the 7, and decide on its 5 re-registered copies. Product-level details are kept
out of the repository.

**Permissions (2026-12-06):** `carehub_20270303_product_stock_guard` applied: direct stock writes and opening stock
need Edit stock in the database, and CareFind's own-listing policies no longer reach into a business's catalogue
(any signed-in person could add a product to any pharmacy). `carehub_20270304_add_products_permission` applied the
same day: creating a product needs the new **Add products** role switch (owner, Manager preset, and custom roles that
had Edit stock or Purchases keep it), including Edit Purchase's new lines. See docs/architecture/Product-Stock-Guard.md.

Remaining: (4) the two other businesses that merged; the 18 products removed by plain DELETE (backup only). Merges made before the migration have no copy and are not undoable from the
app. Design: [docs/architecture/Inventory-Duplicate-Merge.md](../docs/architecture/Inventory-Duplicate-Merge.md).

### A94. Demand: edit and delete records; fulfilled and sent records kept as history (Medium) — closed 2026-12-07

**What (verified 2026-12-07 against `main` at `c526728` and the live database, read-only):** Demand had no Edit or
Delete, so mistakes stayed in the out-of-stock book, the request log and draft requisitions. The live tables carry one
`FOR ALL` tenant policy each and no triggers, with DELETE and TRUNCATE granted to `anon` and `authenticated`: any member
in any role could already change or delete any row through the API, fulfilled requests and sent requisitions included,
leaving no trace. Live out-of-stock rows default to status `pending` (the tracked migration says `open`). Rows that
day: out_of_stock 84 pending / 6 fulfilled, customer_requests 9 open / 2 fulfilled, requisitions 7 draft / 2 sent.

**Done (in code):** everything in [Demand-Edit-and-Delete.md](../docs/architecture/Demand-Edit-and-Delete.md). Open
records can be edited by members and deleted (after a confirmation) by the Owner or a delete role; processed records
show a lock and are frozen in the database (`guard_demand_record`, `guard_requisition_lines`); deletes go through
`delete_demand_record` (audited, plain DELETE revoked); draft requisitions are edited atomically by
`update_requisition`. 25 PGlite tests (6 of 6 mutations caught) and 44 Demand app tests.

**Security:** narrows access only (see the migration header).

**Applied 2026-12-07** as version 20261207202144 with the owner's go-ahead, before the app was pushed. Catalog re-read
(triggers, grants, function ACLs), rows unchanged, live probe on the QA test pharmacy rolled back: all refusals and
permitted paths as designed; details in the migration header. Advisors: only the intended
`authenticated_security_definer_function_executable` for `delete_demand_record`.

**Also found, removed 2026-12-07:** `src/services/supabase.js` carried an unused copy of the Demand data functions
(`getOutOfStock` … `updateRequisition`, nine in all) without the not-found check or the new edit/delete paths. Nothing
imported them (the two admin panels that import the module whole use only admin functions); the module uses its
repository.

### A63 and A104. Business mailbox: who can read and change messages, and the open attachments bucket (Medium / High) — open

**Read from the live project 2026-12-09 (read-only; no message content read):**

| Object | Rule today | Effect |
|---|---|---|
| `internal_messages` | "internal_messages of own business": `FOR ALL`, `business_id IN current_business_ids() OR is_platform_admin()` | Any member reads every message of the business, and can edit, delete or insert one with any `sender_staff_id` / `sender_name` |
| `internal_message_recipients`, `internal_message_files` | "… via parent message": `FOR ALL` through the parent's business | Any member can read who received what, mark anyone's copy read, add or remove recipients and attachments |
| Table grants | anon and authenticated hold every privilege, TRUNCATE included | RLS blocks anon rows; TRUNCATE is not reachable through PostgREST but is unneeded |
| Bucket `message-files` | public, no limits; "message-files insert" and "message-files read" for anon and authenticated, bucket check only | Signed-out listing and download of every attachment; unlimited anonymous uploads |

Data at risk today: 1 message, 1 recipient row, 1 attachment (2.3 MB), all from 2026-07-13, one business. The exposure grows
with use, so the fix should land before businesses start using Messages in earnest.

**A104 fix (applied 2026-12-11, version 20261211193928):** `supabase/migrations/carehub_20270306_message_files_bucket_hardening.sql`,
applied with the owner's go-ahead and verified as its header describes. Narrows access only; CareHub uploads with the signed-in session, and public links keep working because a public bucket serves
them without a SELECT policy. Verification queries and rollback are in its header.

**A63 fix (needs an owner decision first):** does the business Owner read all staff correspondence, or only their own?
Then: SELECT for the sender, the recipients (`internal_message_recipients.staff_id` = the caller's staff id) and, if so
decided, the Owner; INSERT with `sender_staff_id` and `sender_name` set by a trigger from
`current_staff_id_for_business(business_id)`; read receipts through a SECURITY DEFINER function limited to the caller's
own recipient row; no client UPDATE of message text and no client DELETE. The repository (`apps/carehub/src/modules/messages/repositories/index.js`)
needs no change for reads, since its queries are already business-scoped and RLS narrows them; `send()` stops sending the sender fields.

### A106 and A107. Pharmacy clinical records: who reads them, and who could change them (Medium) — A107 closed 2026-12-11, A106 closed 2026-12-15

**A107 (closed 2026-12-11).** Before: `consultation_forms` had one policy, "consultation
forms of own business", `FOR ALL` for `current_business_ids()` or `is_platform_admin()`, and no trigger. Any member could
PATCH or DELETE a completed consultation through the API with no trace, and nothing was saved until the final Save.
`carehub_20270307_pharmacy_clinical_care` adds the draft/signed lifecycle (revisions, author-only drafts, signing through
`sign_consultation_form`, append-only amendments, audit) and revokes anon; the skincare form's plain insert is still a
completed form. Tests: `apps/carefind/src/test/clinical-care/pharmacyClinicalCare.db.test.js` (32; ten mutations caught).
Also removed: five unused helpers in `src/services/supabase.js` that read and patched `consultation_forms` unscoped.
Closed: the migration was applied on 2026-12-11 (version 20261211194205) after a read-only readiness check, probed live
as two members and as anon in a rolled-back transaction (`scripts/db-tests/pharmacy-clinical-care-live-rollback-probe.sql`,
28 checks, every one as expected, nothing kept), and the app was released after it.

**A106 (closed 2026-12-15: applied live, check in Pharmacy-Clinical-Care.md §13).** The owner chose: the database enforces the Clinical Care menu
(owner, or staff whose role menu has Clinical Care). Built as Pharmacy-Clinical-Care.md §13 describes. The original
finding and proposal follow.

**A106 (as found).** Who may read clinical records at a pharmacy was "every member of the
business". Proposal, following the hospital model:

1. A `clinical` permission on roles (preset: Owner, Pharmacist; custom roles opt in in Staff → Roles), exposed by a
   SECURITY DEFINER `pharmacy_my_clinical_access(business)` the app reads, as `hospital_my_access` is read.
2. SELECT on `consultation_forms` (pharmacy rows), `pharmacy_patient_profiles` and `consultation_form_amendments`
   (and, from phase A2, `pharmacy_vital_sessions`, `pharmacy_vital_readings` and `pharmacy_follow_ups`; from phase A3,
   the four `pharmacy_treatment_*` tables) limited to members with that permission, and the A2 and A3 write functions to
   the same members; drafts stay author-only. The request's "authorised staff" for treatment programmes (item 7) is
   this decision.
3. The `consultation` module (Clinical Care) shown only to those members; POS keeps reading the latest signed
   consultation's recommended products through a narrow function, not the whole record.
4. Clinical record views audited (who opened which patient's record), as Hospital Phase 3 does.

Decision needed: which preset roles read clinical records (today the Owner, Manager and Pharmacist presets have the
`consultation` module, as do Therapist and Doctor; Receptionist and Cashier do not, but their members can still read
the rows through the API), and whether the
Owner always does.

### A108. CareHub Appointments: Confirm and Complete fail in production (Medium) — closed 2026-12-15

**Evidence (2026-12-12).** Found while reading `appointments` for Pharmacy Clinical Care phase A2, which does not use it.
A DO block on the QA test pharmacy, as its owner and rolled back, called both functions on a booking of its own:
`confirm_appointment` failed with 42703 (`confirmed_at` does not exist), and `complete_appointment_and_release` with
42703 (`amount` does not exist). Read-only on the live catalog: the table has
`status` and `payment_status` but no `confirmed_at`, `completed_at` or `amount`. The app's fallback, taken when the error
says "does not exist", PATCHes `confirmed_at` or `completed_at`, so it fails too and the error reaches the screen.

**Impact.** Staff cannot confirm or complete a booking in CareHub. Today there are 15 bookings, all unpaid, the newest
from 2026-08-27, so no held payment is waiting to be released; a paid online booking would be, and its funds would stay
held.

**Fix (to be planned on its own).** Compare `carehub_20260828_business_services` with the live catalog section by section;
add the missing columns, or change both functions to the columns that exist, in a migration with a PGlite test on the live
table shape and a rolled-back live probe (confirm, complete with and without a held payment, wrong business, anon).
Remove the PATCH fallback from the repository: it hides a missing migration and could mark a paid booking completed without
releasing its funds. Pharmacy Clinical Care follow-ups stay separate from bookings until this is fixed
(Pharmacy-Clinical-Care.md §9).

**Fixed in code (2026-12-15).** Root causes (eight, including a double release the trigger allowed), the plan, the build and the
tests are in [CareHub-Appointments-Confirm-Complete.md](../docs/architecture/CareHub-Appointments-Confirm-Complete.md). The
migration `carehub_20270315_appointment_confirm_complete` was applied live the same day on the owner's go-ahead, and a
rolled-back probe as the QA pharmacy's owner passed every check (doc, "Live probe").

### A109. CareHub Staff: Activate failed everywhere; Deactivate ran from one tap (High) — closed 2026-12-14

**Evidence (2026-12-14).** A Mekron Pharmacy Limited staff member was deactivated by an accidental tap (PATCH 204 at
16:28:08 UTC); every Activate after it returned 403, 50 times by 16:32. The Postgres log for each:
`permission denied for function staff_email_conflict`. Read-only on the live catalog: `guard_staff_writes()` is
SECURITY INVOKER (it tells server code from the browser by `current_user`), and when a status changes to `active` it
calls `staff_email_conflict()`, whose EXECUTE is `postgres` and `service_role` only. C21
(`c21_1_staff_columns_and_helpers`, 2026-10-09) revoked it from `authenticated` on purpose: given any email, it says
whether it is a business login or staff anywhere. So reactivation has failed for everyone since C21. Deactivate
worked because the check runs only on the way to `active`. The screen showed a fixed "Could not update status" and
dropped the database's message. The PGlite test (`staffOffboarding.db.test.js`) created the function with the default
PUBLIC grant and had no test of a reactivation that should succeed, so it could not see the defect.

**Done 2026-12-14.**
- The staff member was restored directly in the database, at the owner's request: one UPDATE, guarded by the same
  conflict check the guard runs (no conflict), with a `staff.reactivated` row in `audit_log` (`actor_type` system,
  reason in `metadata`). Verified: status active, and `current_business_ids()` evaluated as that person returns the
  business. No other staff member anywhere is inactive (4 pending invitations only).
- `carehub_20270314_staff_reactivation` (not yet applied): `staff_reactivation_conflict(staff_id)`, SECURITY DEFINER,
  answers only for a staff member the caller may manage (`can_manage_staff_as`) and refuses everyone else alike;
  EXECUTE authenticated only. `guard_staff_writes` is the live definition with that one call changed.
  `staff_email_conflict` stays closed. PGlite: the test now uses the live C21 grants; 18 tests; two mutations caught.
- App: Deactivate opens a dialog stating what the person loses and keeps and needs DEACTIVATE typed; Activate is
  confirmed; the database's refusal is shown and logged. `ConfirmDialog` gained `confirmWord`, used for Remove staff
  (REMOVE) and permanent deletes (DELETE): roles, appointments, Demand records, stock batches, territories, locations,
  and in the admin console businesses, moderated posts and plans
  ([Sensitive-Action-Confirmation.md](../docs/architecture/Sensitive-Action-Confirmation.md)).

**Closed 2026-12-14.** `carehub_20270314_staff_reactivation` applied with the owner's go-ahead (version
20261214173050) and probed live on a QA business, rolled back: the Owner deactivates and reactivates; a business-login
email is still refused; outsiders, unknown ids and anon are refused alike; `staff_email_conflict` stays closed. Catalog,
advisor and probe details are in the migration's Status line. The confirmation step reached production at 17:11 UTC
(Vercel, `0088b24`). Before it did, at 16:53, the same staff member was deactivated again by one tap on the old button and
Activate failed again until the migration was applied: the case for both halves of this fix. They were reactivated
again after it, at the owner's request, through `guard_staff_writes` as the Owner's request would go (accepted), with a
second `staff.reactivated` row in `audit_log`; verified that sign-in finds the active record and the business is
reachable under RLS.

**Same defect elsewhere? Checked 2026-12-14, none.** Read-only on the live catalog: every SECURITY INVOKER trigger
function in `public` whose source calls, by name, a `public` function that `authenticated` may not execute. One match:
`guard_staff_writes` → `staff_email_conflict`. Limit: direct calls only; a closed function reached through another
invoker helper would not show.

### A110. CareFind price visibility: one setting (Medium) — closed 2026-12-14

Platform update Part B (item 11). Root causes, the plan, the two owner decisions and the build are in
[CareFind-Price-Visibility.md](../docs/architecture/CareFind-Price-Visibility.md). `carefind_20270208` applied and probed
live 2026-12-14 (results in that document).

### A111–A113. Found during A110 (Low) — open

See the summary rows. All three are outside Part B's scope and none exposes a hidden price today: A111's function
never returns, A112 needs a cart filled before the setting changed, and A113 affects no live listing.

### A118. CareFind logo and header (Medium) — closed 2026-12-15

Platform update Part G (item 17). Root causes, decisions (why a cream chip, why PNG, why the banner is left out), the
build and the browser measurements are in [CareFind-Logo-and-Header.md](../docs/architecture/CareFind-Logo-and-Header.md).
The assets are rebuilt from `public/logo-full.png` by `apps/carefind/scripts/build-logo-assets.py`.

### A117. CareFind video playback (High) — closed 2026-12-15

Platform update Part F (item 16). Root causes (found in the live data and in a browser), the build, and the before and
after measurements are in [CareFind-Video-Playback.md](../docs/architecture/CareFind-Video-Playback.md). The video
files themselves were checked and are sound (H.264 and AAC, index at the front, range requests served).

### A116. CareFind product requests (Medium) — closed 2026-12-15

Platform update Part E (item 15). Plan, security notes and the build are in
[CareFind-Product-Requests.md](../docs/architecture/CareFind-Product-Requests.md). Both migrations applied with the
owner's go-ahead and probed live 2026-12-15 (results in that document).

### A115. CareFind locations and distances (High) — closed 2026-12-14

Platform update Part C (item 12). Root causes, the plan and the build are in
[CareFind-Location-and-Distance.md](../docs/architecture/CareFind-Location-and-Distance.md). The migration
`carefind_20270209` applied with the owner's go-ahead and probed live 2026-12-14 (results in that document).

### A114. Orphaned business discovery and directory routes (Low) — open

See the summary row. Not changed by A115 beyond its distance lines, which use the shared rule.

### A121. The roles guard existed only live (Medium) — closed 2026-12-16

Found 2026-12-16 while checking the live database before applying A122. The `roles` table's only policy lets every
member of a business write it, and every custom-role switch the database honours lives in `roles.permissions`. What
stops a cashier granting themselves a switch is the trigger `guard_role_writes`, which calls `can_manage_staff_as`,
`is_staff_owner_level`, `role_grants_staff_management`, `is_platform_admin_email` and `is_business_owner_email`. None of
the six was in any migration file (four migrations call them). It works (checked live, rolled back), but a database
rebuilt from the repository would have had no guard.

**Fix (2026-12-16):** `supabase/migrations/carehub_20270322_roles_guard_capture.sql` recreates the six production
definitions character for character, with the production grants (helpers: `authenticated` and `service_role` only)
and the same trigger, after checking that the baseline `roles` / `staff` / `businesses` columns and `auth.email()`
exist (it refuses to run otherwise, naming what is missing). `scripts/db-tests/rolesGuard.pglite.mjs` (55 checks)
compares each body's md5, security mode, volatility and `search_path` with fingerprints read from production, checks
grants and the trigger text, and tests every rule; mutation-checked. `salesPermissions.pglite.mjs` now loads the
migration instead of its own copy. **Applied** to production 2026-12-16 (version 20261216152641); the probe found
every body, setting, grant, owner, OID and the trigger definition unchanged. Residual, not part of A121: the
`roles`, `staff` and `businesses` tables themselves came from the baseline schema, which was not in the migrations
folder; now A128.

### A128. Core tables `businesses`, `staff`, `roles` not in any migration (Medium) — tables and access rules captured and applied; anon grants narrowed and applied; C21 remainder open

The three tables were created in the Supabase dashboard before `supabase/migrations/` existed. Compared with every
migration on 2026-12-16: 30 of 55 `businesses` columns, 16 of 17 `staff` columns and all 5 `roles` columns, their
primary, unique and foreign keys, `staff_status_check` (NOT VALID) and five indexes were created by no file; RLS
FORCE on `businesses` and `staff` likewise. **Done:** `carehub_20260727_baseline_businesses_staff_roles` creates exactly
those, copied from production, numbered to come before every other migration, and a no-op in production.
`scripts/db-tests/coreTablesBaseline.pglite.mjs` (203 checks) proves each definition equals production, that every
live column comes from exactly one file, that re-applying changes nothing on production-shaped tables, and the keys'
behaviour; mutation-checked. **Applied** 2026-12-16 (version 20261216213002): schema and row fingerprints of the three
tables identical before and after. **Access rules captured** 2026-12-16 in
`carehub_20270323_staff_business_access_capture` (applied as version 20261216214557; fingerprints identical before and after): the trigger
`guard_staff_writes`, `staff_email_conflict` and `is_platform_admin` (bodies equal to production by md5), and five
policies that no migration created (two only in `sql/phase2_rls_pilot.sql`, one of them since changed live; three in
no file), added only when missing. The `CREATE TRIGGER` and `staff_email_conflict` came from C21
(`sql/20261009_staff_invitations_and_role_governance.sql`), applied 2026-10-09 and never committed.
`scripts/db-tests/staffBusinessAccess.pglite.mjs`, 44 checks, mutation-checked. **Anon grants narrowed** 2026-12-16 in `carehub_20270324_core_tables_anon_grants`. It revokes every privilege on
`staff` and `roles`, and INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER/MAINTAIN on `businesses`. Anon keeps its
column SELECT on the 42 public business columns. A postcondition fails the whole file if anything else remains. Nothing
anonymous used these privileges: `staff_directory` and the `staff_claims` policies already fail for anon. This was
defence in depth: PostgREST cannot TRUNCATE or LOCK, and RLS blocks anon's writes. Tested in
`coreTablesAnonGrants.pglite.mjs`, 52 checks, mutation-checked. **Applied** 2026-12-16 (version 20261216215621): only anon's entries left the three ACLs; column ACLs and policies unchanged; as anon the listing reads and `staff`, `roles` and hidden columns are refused.

**Open:** (1) C21's `create_staff_invitation` is in no file. `accept_staff_invitation` and `mint_confirmed_auth_user`
are in later migrations but have not been compared with production. (2) `authenticated` holds TRUNCATE, REFERENCES,
TRIGGER and MAINTAIN on all three tables, and every signed-in user, CareFind patients included, runs as that role.
Narrowing it needs its own check of signed-in flows, as `carehub_20270124` section 7 did for the hospital tables.
Details: [Core-Tables-Baseline.md](../docs/architecture/Core-Tables-Baseline.md).

### A122–A126. Business feedback 2026-12 (Al-Jazeera Pharmacy and Cosmetics) — applied live 2026-12-16

Built on `feature/al-jazeera-business-feedback`, merged to `main` 2026-12-16. Design, security notes, tests and limits:

* A122 — [CAREHUB_SALES_PERMISSION_MODEL.md](../docs/architecture/CAREHUB_SALES_PERMISSION_MODEL.md)
  (`carehub_20270318`; PGlite `salesPermissions.pglite.mjs`, 65 checks).
* A123 — [CAREHUB_REFUND_ACCOUNTING.md](../docs/architecture/CAREHUB_REFUND_ACCOUNTING.md)
  (`carehub_20270319`; `refundConditions.pglite.mjs`, 58 checks; `profit.test.js`).
* A124 — [CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md](../docs/architecture/CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md)
  (`carehub_20270320`; `apps/carefind/src/test/debts/accountPayments.db.test.js`, 14 tests).
* A125 — [CAREHUB_PRODUCT_MOVEMENT_HISTORY.md](../docs/architecture/CAREHUB_PRODUCT_MOVEMENT_HISTORY.md)
  (`carehub_20270321`; `productMovementHistory.pglite.mjs`, 41 checks).
* A126 — [CAREHUB_FINANCIAL_REPORT_DATE_FILTERS.md](../docs/architecture/CAREHUB_FINANCIAL_REPORT_DATE_FILTERS.md) (app only).

**Applied 2026-12-16** in order 20270318 → 20270319 → 20270320 → 20270321 (versions 20261216145205, 20261216145515,
20261216150225, 20261216150533). Before applying, every function they replace was compared with its live body:
`edit_sale`, `delete_sale`, `refund_sale`, `sale_apply_stock_delta` and `sale_refund_returned` matched the repository;
`get_supplier_accounts` / `get_supplier_activity` carried carehub_20270120's in-place `client_id IS NULL` rule, which
20270320 was corrected to keep. Each migration was then probed live in a rolled-back transaction; the evidence is in
each migration's Status line.

### A129. Platform programme: HR, publication, websites and website orders live in the database and in CareHub; CareFind not deployed (Medium, owner) — open

**What.** Parts A–C of the CareHub platform programme (2026-12-16): product publication, business websites, website
orders, and `carehub_20270328_hr_employees`, `_20270329_hr_attendance`, `_20270330_hr_core`, `_20270331_hr_advanced`.
All are tested on PGlite with every earlier migration applied (`apps/carefind/src/test/carehub-platform/*.db.test.js`);
the CareHub and CareFind suites pass (A130 fixed 2026-12-17).

**Applied 2026-12-17, owner's go-ahead ("apply the migrations"): the four HR migrations.** No staging project exists,
so each was dry-run against production first (executed, then rolled back). Each recorded text is identical to the file
as committed at cacb021, checked by md5 in `supabase_migrations.schema_migrations`:

| Migration | Version | md5 of applied text |
|---|---|---|
| `carehub_20270328_hr_employees` | 20261217063837 | 12cfb42af25185ca7a106f5d94086c8b |
| `carehub_20270329_hr_attendance` | 20261217065119 | e4c98a92539a225bd88142fa1d2d4cde |
| `carehub_20270330_hr_core` | 20261217065524 | 3065af882bb43ca760c2d12e96691fec |
| `carehub_20270331_hr_advanced` | 20261217070245 | d7f8dc622f3750d72beb45b921ff5cca |

How `_31` was applied, and the probe results (RLS, grants, anon and stranger checks, advisors): its Status line.

**Why the publication migrations were held back.** The first version (`carehub_20270325_product_publication`,
`_26_business_websites`, `_27_website_commerce`) made `ecommerce_products.status` plus a new `publish_website` column the
publication state, with a second `set_product_publication(uuid, text, text)`, its own events table and a "Publish
products" switch. Production already had a different model, applied live on 2026-12-14 from outside this repository:
`product_publications` (one row per listing and channel), `set_product_publication(p_ecommerce_product_id uuid,
p_channel text, p_is_published boolean)` with the website channel gated off, and a CareFind read policy that requires a
published `carefind` row. Applying `_25` would have given production two publication authorities, and a product
published through the new control would have been hidden from CareFind.

**Reworked 2026-12-17 (owner's go-ahead, "Start the rework").** `product_publications` is the only publication
record.
- **Captured.** `carehub_20270332_product_publications_capture` and `_33_publication_function_grants_capture` hold the
  two live migrations byte for byte (md5 of the live text 6e303c89… and 3f2824b0…, checked against
  `schema_migrations`). They are live in production and must not be applied there again; other databases apply them.
- **`_34_publication_website_channel`** (new, replaces `_25`): the live `set_product_publication`, unchanged except that
  the "Website publishing is not available yet" gate is removed. Same signature, checks, messages, audit and grants.
- **`_35_business_websites`** (was `_26`): the website catalogue requires `Active` and a published `website` row;
  `published_at` comes from that row.
- **`_36_website_commerce`** (was `_27`): every order line is checked against its channel's publication row. This also
  closes a live gap: production's `create_shop_order` checks only the status, so a listing taken off CareFind could
  still be ordered there through the API.
- **Lifecycle and publication are separate.** `status` (Activate / Pause) applies to every channel; publication is per
  channel. Pause hides a listing everywhere and keeps its channel choices.
- **Permission.** Publishing follows the live `can_add_products` ("Add products"; preset Owner and Manager; platform
  admin). The "Publish products" switch is removed. A custom role that had the Online Store in its menu but not "Add
  products" (nor Edit stock or Purchases, from which the switch defaults) can no longer publish; its online-orders
  access is unchanged.
- **History.** Read from the `audit_log` rows `set_product_publication` writes; no second events table.
- **CareHub.** `services/publication.js`, `repositories/index.js`, `components/PublicationControl.jsx` (one switch per
  channel, each one call; Activate and Pause restored), `Ecommerce.jsx`, `permissions.js`, `Staff.jsx`, the website
  preview read (`websiteRepository.getPublishedListings`, `websiteService.previewCatalogue`) and the CareFind Profile
  text (that page's toggle is the business-directory listing, not the Shop).
- **Tests.** PGlite: 158 platform tests, including a regression of the live model as captured; six mutations of the
  rules (gate left in, catalogue ignoring status or channel, CareFind order ignoring `is_published`, website order
  ignoring status, any channel row accepted) each fail at least one test. CareHub: 498 files, 5276 tests pass, and it
  builds. CareFind: 398 files, 5647 tests pass (10 files, 72 tests skipped).

**Related live facts.**
- Only `set_product_publication` creates `product_publications` rows. Activating a new listing does not publish it
  anywhere; the owner then switches on its channels (CareHub says so).
- Lifecycle writes (`status`) go through the live `ecommerce_products tenant write` policy, which any member of an
  approved business passes; CareHub offers Activate / Pause only to those who may publish. Narrowing that policy is a
  separate change.

**Applied 2026-12-17, owner's go-ahead ("Apply 34 to 36").** Before applying, production matched what the three assume:
`set_product_publication`'s body was the capture's, `create_shop_order`'s was `carefind_20270316`'s, and nothing they
create existed. Each was fetched by the database from GitHub at f2d622e, checked by md5, dry-run (all three, rolled
back) and then applied and recorded:

| Migration | Version | md5 of applied text |
|---|---|---|
| `carehub_20270334_publication_website_channel` | 20261217082159 | 519943a3cf39e0842216cdab773ca345 |
| `carehub_20270335_business_websites` | 20261217082225 | 68c37c918a761cd04a54112a60333b9c |
| `carehub_20270336_website_commerce` | 20261217082233 | 2cf029bda3cbc9218a82530f13fa7008 |

Rolled-back probes (anon, a signed-in stranger, a business owner) and the grant and advisor checks are in `_36`'s Status
line. In short: anonymous CareFind visitors see the same 8 listings as before; a CareFind order for a published listing
still goes through the channel checks, and one taken off CareFind or paused is refused; the new tables have RLS and no
client write grant; advisors show no new ERROR.

**Deployed (CareHub), checked 2026-12-17.** CareHub has no deploy step of its own: Vercel deploys every push to `main`
to CareHub production (GitHub records each as "Production – carehub"). The head, a89732a, went live at 09:09 UTC; the
reworked publication control went live with f2d622e at 08:15 UTC.

The first version of the programme reached CareHub production earlier, with 3f9dc03 (2026-12-16 23:49 UTC), before
any of its migrations was applied. The API logs for that window show:
- **HR, Attendance and My HR:** 138 "not found" responses until `_28`–`_31` were applied (06:38–07:02 UTC).
- **Website page:** 15 refused listing reads (a `publish_website` column production never had) until 08:15 UTC.
  Another 36 "not found" responses (`business_websites`, `website_templates`) came until `_35` was applied at
  08:22 UTC.
- **No writes:** every one of those requests was a read. No call to `set_product_publication` was made, so no
  owner's publish failed and no data was written or lost.
- **Since then:** the same reads return 200.

Details: Product-Publication-and-Business-Websites.md §6 step 6, HR-and-Attendance.md §10 step 6.

The lesson: migrations must be applied before the CareHub code that needs them is pushed to `main`, because the push is
the deploy.

**Steps still open (owner).**
1. Done: `_34`–`_36` applied (above).
2. Done 2026-12-17: `carehub_20270337_hr_scheduled_jobs` (version 20261217083812, md5 0395f6bf…) scheduled pg_cron
   jobs `hr-apply-due-assignments` (hourly at :05 GMT, so changes apply shortly after midnight in each business's time
   zone) and `hr-send-due-reminders` (daily 06:00 GMT, 07:00 Lagos). The first run (09:05 UTC) succeeded. Evidence in
   its Status line.
3. Set `VITE_WEBSITE_BASE_DOMAIN` / `WEBSITE_BASE_DOMAIN` (and optionally `VITE_WEBSITE_CUSTOM_DOMAINS`) on Vercel.
4. For subdomains, add a wildcard DNS record and a Vercel domain.
5. For each custom domain, add it to Vercel and to the Supabase Auth redirect URLs.
6. Give roles the new switches in Staff → Roles. Nobody but the owner has them by default.
7. CareHub: done (below). CareFind's deploy is blocked by A48.

**Owner decision (2026-12-16).** "Show product prices on CareFind" (`businesses.show_prices`, A112) refuses CareFind orders, as live, but not website orders: websites stay separate. See Product-Publication-and-Business-Websites.md §3.

**Merged with main (2026-12-16).**
- The migrations were renumbered from `20270314`–`20270320` so they sort after everything already live.
- `shop_create_order_core` carries the live A112 check.
- New owner-only guard on the pay and HR-administration switches (HR-and-Attendance.md §2).

**Known limits.**
- Clocking terminals are an integration boundary only (`attendance_ingest_device_event`, service role): a vendor integration is still to be built.
- Payroll calculates no statutory deduction, by design.
- See [Product-Publication-and-Business-Websites.md](../docs/architecture/Product-Publication-and-Business-Websites.md) §6 and [HR-and-Attendance.md](../docs/architecture/HR-and-Attendance.md) §10.

### A130. Four clock-dependent tests (Low) — closed 2026-12-17

**Evidence (2026-12-16).** `apps/carefind/src/test/hospital/hospitalContinuity.db.test.js`, "arrival and check-in open the
visit; the appointment completes when the visit closes":
- It books with `starts_at: inHours(0.5)`, then calls `hospital_mark_arrived`, which refuses an appointment on a later
  Lagos day ("This appointment is on a later day").
- It failed at 22:48 and 22:59 UTC (23:48 and 23:59 Lagos) and passed with no change at 23:00:01 UTC.

The function behaves as designed (carehub_20270219). The test depends on the clock.

**Fix.** Book at a time that is always later the same Lagos day (for example `least(now() + 30 min, end of the Lagos day − 1 min)`,
or a fixed time with a frozen clock). Do not loosen the function's same-day rule.

**Second test (found the same night).** `apps/carehub/src/lib/__tests__/utils.test.js`, "returns today as YYYY-MM-DD":
- It builds the expected date from the machine's local clock (UTC in CI), but `todayDate()` returns the Lagos date by
  design (`businessDate()`).
- It failed at 23:01 and 23:04 UTC (00:01 and 00:04 Lagos) on 2026-12-16.

Fix: expect `new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date())`, or freeze the clock.

**Third and fourth tests (same night, CareHub).**
- `src/modules/hospital/care/CareCoordination.test.jsx`, "opens an appointment with its trail; arrival, check-in and a
  cancellation that needs a reason":
  - The appointment starts at `Date.now() + 1 hour`. `appointmentActions()` (`hospital/services/continuity.js`) offers
    Arrived only on or after the appointment's day, and reads both days in the browser's time zone.
  - So in the runner's last hour of its day (23:00–00:00 UTC in CI) the booking falls on the next day and Arrived is
    rightly absent. It failed at 23:0x and 23:10 UTC.
  - The rule is correct; only the fixture is wrong.
- `src/modules/dashboard-home/__tests__/OwnerActivity.test.jsx`, "lists money records…":
  - The records are stamped some minutes before `now`, and the list shows times in Lagos time. Just after Lagos
    midnight they read "Yesterday 23:56" where the test expects "Today".
  - It failed at 23:03–23:08 UTC (00:03–00:08 Lagos) and passed at 23:10 UTC.

**Check.** All three CareHub tests failed or passed as described on the real clock. With `Date` shifted to 12:00 Lagos
(a scratch Vitest setup, not committed), all three passed (24/24).

**Fix for all four.** Freeze or pin the clock in each test (`vi.useFakeTimers({ toFake: ['Date'] })` with
`vi.setSystemTime(...)` in CareHub, or a fixed same-day time in the DB test). Do not loosen the same-day rules or the
Lagos business date.

**Closed (2026-12-17).** Only the tests changed; the same-day rules and the Lagos business date are untouched.
- `utils.test.js` pins the clock and expects the Lagos date. A new case covers 23:30 UTC (already the next day in
  Lagos), and the current month at 23:30 UTC on 31 December.
- `CareCoordination.test.jsx` pins `Date` at 11:00 UTC (12:00 Lagos). The appointment, an hour later, is the same day in
  every time zone.
- `OwnerActivity.test.jsx` pins `Date` at the same midday, so records stamped minutes earlier are "Today" in Lagos.
- `hospitalContinuity.db.test.js` was already fixed on main before this review merged it (`f55c4e4`,
  `soonTodayInLagos`: 30 minutes ahead, capped at one second before Lagos midnight). Booking accepts a start up to 5
  minutes in the past, so the cap leaves no failing second. It was left as it is.

**Evidence.** A scratch Vitest setup (not committed) started each test at a chosen instant, and PGlite's `now()`
follows it.
- CareHub, the old versions: 3 failed at 23:02 UTC (00:02 Lagos), 2 at 23:30 UTC, and all passed at 11:00 UTC.
- CareHub, the new versions: 25 of 25 passed at all three times, and on the real clock under Pacific/Kiritimati (UTC+14),
  Pacific/Pago_Pago (UTC−11), America/Los_Angeles and Africa/Lagos.
- CareFind arrival test: the pre-merge version failed at 23:45:00 and 23:59:59.7 Lagos ("on a later day"); main's version
  passed at both.

### A131. CI has been red since 2026-12-16: a critical Vite advisory stops the audit gate (Medium) — fixed 2026-12-17

**Evidence (2026-12-17).**
- Both "Test & build" jobs (CareHub CI and CareFind CI) have failed on every commit to `main` since 822da33
  (2026-12-16 21:29 UTC). The last success was ccf7301 (15:27 UTC that day).
- The log for a89732a, in both jobs: `FAIL critical GHSA-p4f5-76q4-ffq7 (vite) in a development dependency, with no
  exception: Vite: Network-exposed development server permits remote code execution`.
- `scripts/audit-gate.mjs` runs before tests and build, so neither has run in CI since.
- The financial suite, mutation gate and shared-packages CI pass.

**Exposure.**
- The advisory concerns Vite's development server (`vite`, `npm run dev`), when it is reachable over the network.
- Production serves the output of `vite build`, which does not contain the server.
- The risk is to developer machines that expose the dev server, and to CI, which is not testing what ships. Vercel
  deploys CareHub on every push whatever CI says.

**Fix.** The affected range is `>=7.0.0 <7.3.8`, and `npm audit` reports a fix: `vite` 7.3.8 in `apps/carehub` and
`apps/carefind`, which the `^7.3.7` range already allows.
1. Follow Dependency-Upgrades.md: compare the published code first.
2. Run both suites and builds.
3. Record the update in that document's table.

Do not add an exception: exceptions are for advisories with no fixed version, and this one has a fix.

**Fixed 2026-12-17 (owner's go-ahead, "Upgrade Vite and commit").**
- `vite` is now `^7.3.8` in both apps' `package.json`, and both lockfiles resolve 7.3.8.
- The published 7.3.8 code was compared with 7.3.7 first: one file, the `JSON.stringify` injection fix, and no new
  dependency or install script.
- Locally, with CI's npm 10 and a fresh `npm ci`, every CI step passes: lint, the audit gate, the tests (CareHub 5,358;
  CareFind 5,734) and both builds. Details are in Dependency-Upgrades.md.
- Close this item when "Test & build" is green on `main`.

**Still open, same area.**
- The shared packages' lockfiles resolve `vite` 8.3.5, which is affected. Their CI passes because it audits production
  dependencies only.
- The picomatch exception (GHSA-fc5q-39xc-vjpf) expires on 2026-12-18. No fix has shipped, so the gate fails again from
  2026-12-19 UTC unless the owner renews it on purpose.

### A133. Inventory table: two columns behind a sideways scroll on a laptop (Low) — open, owner decision

**Evidence (2026-12-17, Chromium, the real Inventory module with 30 products, 210 px sidebar).** The table needs
1238 px; the space is 1180 px at 1440 wide and 1106 px at 1366. Column widths: Select 71, Product 208, Category 122,
Price 126, Cost Price 115, Stock 119, CareFind 85, Expiry 83, Actions 307. At HEAD before A132 it needed 1218 px, so the
scroll is older; A132 added 20 px, 15 of them the header sort control, now a keyboard-reachable button that does not
wrap. DataTable scrolls the table inside its own box and pins Actions to the right, so Edit and Delete stay in view.

**Options.** (1) Accept the scroll. (2) Put History (and, if the owner agrees, Delete) in a row "More" menu
(`ActionMenu`), saving about 120 px, which fits 1366 and 1440. (3) Move CareFind into the product cell. Each changes the
pharmacy-feedback layout (A64), so it waits for the owner.

### A138. POS cart at 100% zoom, recipient details, credit transaction records (Medium) — closed 2026-12-18

**Evidence (2026-12-17).** Chromium on the real `POS.jsx` with a 210 px sidebar: at 1366 × 657 (the content area of a
1366 × 768 laptop at 100%), the payment block never shrank: the list of products in the sale was 146 px (one line
fully visible) for a cash sale and 16 px (none, and Charge pushed below the window) for a credit sale; at 1280 × 609,
98 px and 16 px. The `sales` table had no place for the person who collected the products, and the
customer account's transaction view showed lines and payments only.

**Done (app).** See [POS-Cart-Layout-and-Recipient-Details.md](../docs/architecture/POS-Cart-Layout-and-Recipient-Details.md):
the cart list keeps at least `clamp(150px, 34%, 280px)` and scrolls on its own; the payment details scroll beneath it;
Total, Hold and Charge are pinned; measured at 1366 × 657, 1366 × 768, 1440 × 789, 1920 × 969, 1280 × 609, 1024 × 768
and 768 × 1024 (list 207–511 px, heading and Charge always in view, no page scroll). Optional Recipient Details
(name, note, signature) at the till; on the receipt (HTML, PDF, share, ESC/POS raster); on the sale window and the
credit visits; in a full credit transaction record under the customer's account with Print, Save PDF and Share.
Account ownership, debt matching, balances, payments and receipts are unchanged.

**Migration `carehub_20270408_sale_recipient_details.sql` — applied to production 2026-12-18** (owner approval). Adds `sales.recipient_name`,
`recipient_note`, `recipient_signed` and the write-only `recipient_signature` (always NULL once stored), and
`sale_recipient_signatures` (RLS; SELECT for the business's own members only; written only by a SECURITY DEFINER
BEFORE INSERT trigger). No grant on `sales` changes. Tested on PGlite against the live grants and policy (13 tests).
Before applying, the live grants, policy and triggers were re-read and matched; no BEFORE INSERT trigger on `sales`
can skip a row. After applying: self-check passed, the trigger function's source matches the file, no existing sale
(9 522) has recipient data, and the security advisor reports nothing for these objects.

**Live probe 2026-12-18** (rolled back; nothing kept), as the Owner and the Cashier of Test Pharmacy — QA and the Owner
of Test Hospital — QA: a sale with name, note and signature is stored with `recipient_signature` NULL,
`recipient_signed` true and one signature row (Owner and Cashier); without details, false and no row; a forged
`recipient_signed` is stored false; UPDATE of the recipient columns and any write to `sale_recipient_signatures` is
denied; a non-PNG signature or an untrimmed name is refused with no sale recorded; a replay is a duplicate key (which
the till's replay treats as already recorded); the pharmacy's Owner and Cashier read its signatures, the other business
reads none and cannot insert into the pharmacy; `anon` is denied; the deferred link holds. Details in the doc, §8.

### A142. Commerce Management Centre and CareFind store page: on main, CareFind promotion pending (Medium, owner) — open

**What (2026-12-18).**
- CareHub Online Store becomes the Commerce Management Centre: Overview, Products, Orders, Payments, Storefront,
  Activity, Settings.
- Also: unified Add product, product and order drawers, a guided website setup and readiness checklist.
- CareFind gets a store page, `/store/<business>`.
- One new migration, `carehub_20270409_commerce_management.sql`. It contains read-only functions for payments,
  ledger, order payment detail, reconciliation and activity, plus `website_public_link`. It adds no write path and no
  table grants.
- Details: [Commerce-Management-Centre.md](../docs/architecture/Commerce-Management-Centre.md).

**Order of release (the lesson of A129).**
1. **Done 2026-12-18, owner's go-ahead.** `_409` applied to production as version `20261218124144` (renumbered from
   `_406` first: production already had `20270406`–`20270408`). The applied text's md5 matches the tested file. Checked
   live (doc §10):
   - the eight functions are `SECURITY DEFINER`, `STABLE` and have a pinned `search_path`; the index exists;
   - anon can execute only `website_public_link`;
   - a business owner's calls all return;
   - a signed-in non-member gets `42501`, and a signed-out caller is refused.
2. **Done 2026-12-18, owner's go-ahead.** Merged with `origin/main` and pushed to `main`, so CareHub has it. While
   this work was under way, `origin/main` had gained CODE_AUDIT items up to A141, including A132, so this item became
   A142. Main had also gained its own template gallery, site preview and apply dialog with Undo (A132, A137). The merge
   keeps main's versions and drops this work's copies of them. The guided setup's Design step and the Design and
   content tab now use main's gallery. The website cards keep A137's panel padding (`panelStyles.js`). One conflict
   did not show as a conflict: the merged `Inventory.jsx` used `reorderLevelOf` without importing it. Lint caught it,
   and the import is restored.
3. Promote CareFind (A48).

**Verified locally (2026-12-18).**
- The migration on PGlite: 20/20 tests. They found and fixed a query named `found`, which clashed with PL/pgSQL's
  `FOUND`. Production has since run it (step 1 above).
- After the merge with `origin/main`:
  - CareHub: 531 files, 5,647 tests passed, the website module's 63 among them.
  - CareFind: 5,815 tests passed, 72 skipped (the real-PostgreSQL concurrency suites).
  - Lint and `lint:undef`: 0 errors in both apps. Both builds succeed.
- Before the merge: 5,461 and 5,787 tests.
- CI on the pushed merge (`4f2681e`):
  - Passed: CareHub, the real-PostgreSQL financial suite and the mutation gate.
  - Failed: CareFind, on one test that this work did not touch. `businessWebsite.test.jsx` read the page title once,
    but `SiteShell` sets it in an effect after the render, so a busy machine could read it before the effect ran.
  - Reproduced locally under CPU load (2 of 12 runs failed). The test now waits for the title (0 of 12), and still
    fails if the title is not set.
- No browser check yet.

**Known limitations, recorded in the doc §9.**
- Payouts cover the whole wallet.
- `is_restricted` has no database guard (pre-existing).
- The CareFind Shop list shows a signed-in member their own unpublished Active listings (pre-existing; ordering them
  is refused).
- The cancel confirmation is a dialog nested in a dialog.
- The return read is widened to "Manage online orders" (deciding stays owner-only).

**Close when:** CareFind is promoted. The migration was applied and checked live on 2026-12-18, and the code reached
`main` the same day.

### A143–A144. Business feedback 2026-12, second round (Al-Jazeera Pharmacy and Cosmetics) — fixed in code 2026-12-19; migrations applied (20270411 on 2026-12-25, 20270410 on 2026-12-26)

Built on `main`; merged with `origin/main` 2026-12-19. The migrations were renamed from 20270406/20270407 to
20270410/20270411 because those versions were taken meanwhile by other migrations (support routing, agent applications). Design, security, tests and rollout:

* A143 — [Purchase-Inventory-Sync.md](../docs/architecture/Purchase-Inventory-Sync.md)
  (`carehub_20270410_record_purchase_atomic`; `purchaseInventorySync.pglite.mjs`, 96 checks, including a purchase
  recorded by `record_purchase` and then edited by the existing `edit_purchase`; `recordPurchaseAtomic.test.js`,
  `Purchases.atomic.test.jsx`).
* A144 — [Sales-Corrections.md § Complete sale editing and payment-method corrections](../docs/architecture/Sales-Corrections.md#complete-sale-editing-and-payment-method-corrections-carehub_20270411)
  and [CAREHUB_SALES_PERMISSION_MODEL.md](../docs/architecture/CAREHUB_SALES_PERMISSION_MODEL.md)
  (`carehub_20270411_sale_payment_method_corrections`; `salePaymentCorrections.pglite.mjs`, 136 checks, run after the live `carehub_20270408`; Vitest:
  `SaleEditForm.test.jsx`, `paymentCorrections.test.js`, `paymentLedger.test.js`, `saleEdit.test.js`,
  `salesReport.test.js`, `Reports.transactions.test.jsx`, repository suites).
* The load-dependent `App.reconcile.test.jsx` failure seen while testing is A135 (stubbed on `main` in 0ae6ae4).

**Found while testing, fixed before release:**
* The 20270411 VERIFY block used `'…'::regprocedure` behind `to_regprocedure(…) IS NOT NULL AND`. SQL does not
  short-circuit and the constant is resolved at plan time, so the migration failed on any database without
  `staff_activity`. It now uses `to_regprocedure` throughout, and the suite applies the migration with both
  patched functions dropped (a regression check that fails on the old form).
* After a method-only correction the sale's detail kept showing the old method, because the payments were re-read
  only when the sale id changed; reopening Edit would then have been refused as stale. Fixed (re-read after every
  save) and covered by `Reports.transactions.test.jsx`.
* The customer picker's "Add a new customer" form would have been nested inside the edit form (invalid HTML). The
  edit fields now sit in a plain container with an empty submit target; covered by `SaleEditForm.test.jsx`.

**Owner steps.** Both migrations are applied: 20270411 on 2026-12-25 (A170) and 20270410 on 2026-12-26 (version
20261226194915; see A162–A166 for what was checked). Remaining: deploy the app (it works against either database),
then open Purchases and work through the purchases listed as missing stock (on applying, 9 lines on 3 purchases in
2 businesses within the last 60 days), and correct the reported sales from Sales & Accounts ▸ Edit ▸ Payment.

**Test debt noted.** The older purchase suites (`purchaseEditing`, `purchaseEditPrices`, `purchaseBulkEditDelete`,
`purchaseTotalsReconcile`) use stand-in schemas that predate `carehub_20270303_product_stock_guard`, so a later
purchase migration cannot be layered onto them; `purchaseInventorySync` applies the whole chain instead.

### A157. Purchase expiry in Inventory, purchase payment filter, debt payment dates (High) — closed 2026-12-20

Reported again by the business on 2026-12-20 as still open. Verified against the code and, read-only, the live
database the same day:

1. **Expiry.** Inventory reads `products.expiry_date`. Every purchase path wrote the line's expiry only to its batch.
   Live: 343 products have a purchase batch with an expiry; 130 have no expiry on the product, and 168 others show a
   different date.
2. **Payment filter.** Purchases has no payment status filter. The list is paged by `get_purchases_page`, so the
   filter must be applied in the database.
3. **Debt payment dates.** `filterDebts` used `created_at`. Payment dates live in `debt_payments`,
   `purchase_payments` or `sale_payments`, depending on the debt's source. Live: every debt with `amount_paid > 0` has
   ledger rows.

**Fix:** `supabase/migrations/carehub_20270412_purchase_expiry_and_payment_filters.sql`, **applied to production
2026-12-20** (version `20261220095022`) with the owner's go-ahead. VERIFY: 128 products filled; 2 remain whose batches
were not from a purchase receipt (outside the rule). Owner probes, rolled back: payment filter 88 + 3 + 14 = 105
purchases; 657 of 657 paid debts dated; a sooner batch moved a product's expiry.
On the owner's request the same day, the 2 remaining products were set from their only batch, which holds all their
stock: "prfgetdjg" (AESTHETIC CLINIC) 2026-10-31, already past, so Inventory shows it EXPIRED; "Paracetamol 500mg
(Carton of 100 packs)" (Test Wholesale Distributors — QA) 2028-01-18. VERIFY count now 0.

* A `purchase_receipt` trigger sets the product's expiry. The product takes the batch's date when it had no expiry or
  no stock before the receipt; otherwise it keeps the earlier of the two dates.
* A batch expiry corrected later moves the product's expiry when the product still shows the old date.
* The backfill fills only products with no expiry.
* `get_purchases_page` and `get_purchase_totals` gain `p_payment_status`.
* `get_debt_payment_dates(uuid[])` is a SECURITY INVOKER function.

App changes:

* Purchases has a Payment status select.
* Debts has "Filter dates by" (Date paid, the latest payment, by default; or Date recorded) and a Last paid column.
* The older purchase path reads back the product's expiry after stock is received.
* Before the migration, each feature says it is waiting for the database update, and nothing shows wrong figures.

Tests: PGlite 13 checks; CareHub `debtFilters`, `Debts.filterTotals` and `Purchases.reconcile`.

Design and rollback: [Purchase-Expiry-and-Payment-Filters.md](../docs/architecture/Purchase-Expiry-and-Payment-Filters.md).

Closed: applied and verified 2026-12-20.

### A158. CareFind healthcare access: in progress (High) — open

**What.** Extends the CareFind product transformation ([CAREFIND_PRODUCT_TRANSFORMATION.md](../docs/carefind/CAREFIND_PRODUCT_TRANSFORMATION.md),
which owns the programme's decisions) with service availability, prices, insurance, the verification ladder's records,
the Federal registry, routes and care journeys. Recorded in
[HEALTHCARE_ACCESS_IMPLEMENTATION_PROGRESS.md](../docs/carefind/HEALTHCARE_ACCESS_IMPLEMENTATION_PROGRESS.md), with the
data model in [HEALTHCARE_DISCOVERY_DATA_MODEL.md](../docs/carefind/HEALTHCARE_DISCOVERY_DATA_MODEL.md).

**Needs the owner.**
1. ~~Apply `carefind_20270413_healthcare_access_foundation.sql`.~~ **Applied 2026-12-20** with the owner's approval
   (Supabase version 20261220151040). Its verify block passed. Checked afterwards:
   - the stored text matches the file;
   - 12 new tables, all with RLS; one overload of each new function, each with a fixed `search_path`;
   - only `search_care_facilities` and the pure helpers are executable by anon or authenticated; the registry
     functions and `healthcare_access_metrics` are service role only, and the trigger functions are not executable;
   - the two existing services became `fixed` prices awaiting confirmation; 10 listings with valid coordinates
     became `provider_confirmed` and 32 without stay unset; 37 catalogue services and NHIA seeded;
   - a rolled-back role check: anon can search but cannot read registry payloads, saved facilities or metrics; a
     signed-in user can save only for themselves and cannot call metrics or registry functions;
   - nothing was left behind.
   Security advisor changes, all expected:
   - `rls_enabled_no_policy` (INFO) on the 7 service-role-only tables: no client access is intended;
   - `search_care_facilities` executable by anon and authenticated: it is the public search and returns public
     columns only;
   - `security_definer_view` (ERROR) on `carefind_facility_services`, `carefind_registry_facilities` and
     `carefind_facility_verifications`: these views are the public projection of tables clients cannot read, the
     same pattern as `carefind_businesses` (A154). Each selects public columns only, with no staff ids, evidence
     references, raw payloads or revoked records.
   No finding disappeared.
2. Federal Health Facility Registry: an API key (requested in the owner's name at hfr.fmohconnect.gov.ng/developers),
   then the response format copied from one real response into `api/_lib/hfr/schema.js` (the documentation, read
   2026-12-20, covers the request but shows no successful response). Until then a sync makes no request and
   records `not_configured`.
3. ~~Optional: `GOOGLE_MAPS_ROUTES_API_KEY` (server only) for in-app routes.~~ Superseded by A159: in-app routes use
   CareFind's own OSRM or Valhalla instance; no Google key is read.
4. Promote CareFind (A48).
5. ~~Apply `carefind_20270414_referrals_and_health_content.sql`.~~ Done 2026-12-20: applied to production as version
   20261220232614 and verified (stored statements match the file; anon has no privileges on `reports`; client inserts
   limited to the report columns; `news_set_content_label` service role only; rolled-back role check passed; no new
   security advisor finding).
6. Optional, CareHub only: set `VITE_GOOGLE_MAPS_MAP_ID` for Advanced Markers (built, tested with a stand-in only).

Built 2026-12-20 after the first pass:
- facility comparison (`/care/compare`);
- referral navigation (`/care/referrals`);
- a language picker;
- health content governance for news and posts;
- Advanced Markers in the shared map engine (used by CareHub).

Google Places autocomplete was built for `/care`, then removed in the merge with A159 (the owner's direction that
CareFind use free and open-source geospatial services). It is kept in history at c0de113.

See the progress doc's "Follow-up" section.

Still open:
- reviewed translations (none exist; the structure refuses unreviewed ones);
- checking the NAFDAC Greenbook address before release;
- the search's place filter, which matches the state only.

Fixed on the way: "Free" was shown for services with no price, in CareFind's facility page and booking menu and in
CareHub's service list ("blank = free"). Such a service is booked at the consultation fee, so the label was wrong in
both apps. The About page claimed reviews "reflect real visits" and that businesses "set up a verified profile";
both corrected.

Already done by the transformation programme, and not repeated here: the patient home at `/`, five destinations,
Appointments, stock freshness (A147), facility search with distance (A148) and the removal of unsupported "Verified"
labels (J6).

### A162–A166. Owner brief 2026-12-19, "Additional development updates" — fixed in code 2026-12-23; migrations applied 2026-12-26

Plan: `docs/superpowers/plans/2026-12-19-purchases-pv-payroll-payments.md`. Design, security and tests are in the
documents named in each summary row.

**Owner steps.**

1. **Done 2026-12-26** with the owner's approval: applied as tracked migrations in this order, each checked read-only
   before and verified after. The applied text is each file without the comments outside function bodies (md5 in each
   header); after applying, every function body's md5 matched the file, and each file's VERIFY block passed.

   | Migration | Version | Verified after applying |
   |---|---|---|
   | `carehub_20270410` (A143) | 20261226194915 | API functions SECURITY DEFINER, not executable by `anon`; helpers by no API role; 489 purchase batches tagged with their purchase; last 60 days: 9 lines on 3 purchases (2 businesses) listed as missing stock, for Retry or dismissal |
   | `carehub_20270419` (A162) | 20261226195219 | `anon` cannot receive; `authenticated` cannot write orders directly; one expiry trigger per path; no purchase linked to an order yet |
   | `carehub_20270420` (A163) | 20261226195729 | one `get_purchases_page` / `get_purchase_totals`; amount paid equals the payment rows for all 305 purchases; list and totals agree for all 12 businesses (202 paid, 13 partly paid, 90 unpaid). PRE-APPLY: 2 purchases with a balance under one kobo moved from partly paid to paid |
   | `carehub_20270421` (A164) | 20261226200014 | `hr_salary_payments` RLS on, SELECT only; backfill 0 rows (no paid pay run); as an active staff member without payroll rights (rolled back): `{"allowed": false}`, 0 salary rows visible, a "Salaries" expense refused by the database |
   | `carehub_20270422` (A165) | 20261226200326 | `adr_route_delivery_state` executable by no API role; 14 routes: 12 delivered (each with a sent alert), 2 not applicable; no routed case without an alert |

   `carehub_20270411` (A144) was applied 2026-12-25 (A170). Supabase's security advisor afterwards: none of the new
   objects is `anon`-executable, lacks RLS or has a mutable search path; the new RPCs appear only under "authenticated
   can execute a SECURITY DEFINER function", like the project's other RPCs, and each checks the caller's business and
   permissions itself.

   20270420 does not depend on 20270410 or 20270419. 20270420 replaces A157's `get_purchases_page` and
   `get_purchase_totals` with versions that take the same parameters and more, so the app deployed for A157 keeps
   working before and after it. To roll back A157's 20270412 now, roll back 20270420 first.
2. Deploy the app. Every new screen reads "not available yet" or falls back to the previous behaviour against a
   database without its migration, and never claims success it cannot see.
3. Give *See personnel cost totals* only to the roles that should see one total of salaries, allowances and bonuses.
   Payroll holders and the Owner see it already.
4. Review old Salary expenses. Financial Reports warns when they overlap salary payments in a period.

**Limits recorded, not fixed here.**

* **Salary payments**
  * They have no attachment (payment proof).
  * The tab lists the newest 200 payments for a filter; the totals cover all of them, and the screen says so.
  * No money is sent. Paying salaries from CareHub needs a payout provider, credentials, approval and reconciliation,
    listed in HR-and-Attendance.md § Salary disbursement.
* **Purchases and inventory**
  * Products have no description, unit or packaging columns, so a purchase line carries name, quantity, cost, prices,
    batch, expiry and barcode only.
  * Order-line costs are visible to members, as purchase lines already are (A25 follow-up).
  * A supplier-account payment that also paid debts is reversed from the supplier account, not from the purchase.
  * A corrected batch expiry follows A157's live rule: the product takes the corrected date when it showed the old one,
    even if another batch on hand expires sooner (the batches themselves keep their own dates and are listed soonest
    first). Moving the product to the earliest date on hand instead is a change to A157's rule for the owner to decide.
* **Time zone.** Browser date presets use Lagos dates; the database uses each business's time zone.
* **ADR.** The candidate contact is never used to send the case. A reviewer still has to confirm a registered company.

## 3. Open items recorded in other audits

Not re-verified in this review; see each document for evidence and status.

| Source | Open items |
|---|---|
| [PV routing audit](../docs/audits/carefind-carehub-pv-routing-audit.md) | P1-1 no notifications on routing events; P1-2 unknown/typed-company routes are dead ends; P1-3 tracker picks an arbitrary route per report; P1-4 companies cannot open private attachments (no signed URLs); P1-5 follow-ups on public cases reach nobody; P1-6 tracker has no refresh; P1-7 routed-company visibility of patient fields needs privacy-lead sign-off. (P0-1: see A1.) |
| [Financial figures consistency audit](../docs/audits/2026-10-31-financial-figures-consistency-audit.md) | F7 store money in kobo; a server-side `sales_summary` as the figure of record; per-business time zone; device clock skew. |
| [Live field activity audit](../docs/audits/live-field-activity-audit.md) §18.4 | Retention period for report positions; NDPA lawful basis review for location capture; whether owners can correct or remove reports; one timing-sensitive test; F2 and F10 owner decisions. |
| [Pending migrations](../docs/architecture/pending-migrations/README.md) | `purge_old_report_coordinates` held for the retention decision; `orders_read_scope` held for the warehouse-access decision. |
| [ADR privacy and security audit](../docs/architecture/ADR-Privacy-Security-Audit.md) | Reporter masking interim until the privacy lead rules; routing/follow-up notification templates need comms and privacy sign-off. |

## 4. Recently closed

| Item | Closed in |
|---|---|
| A141: Clinical Care linking (a programme's follow-ups on its page; a chronic condition's medicines, follow-ups and programmes on its page) | app only, no migration (2026-12-18); Pharmacy-Clinical-Care.md §14 |
| A140: shared form fields took their id from the label, so equal labels on one screen shared an id (HR's add-employee dialog labels pointed at the list's filters) | app only, no migration (2026-12-18): unique ids via `useId`, `SearchBar` too; CareHub-Interface-Design-System-and-Dashboards.md §3 |
| A139: Staff, HR and Attendance working together (employee record on each Staff card, the record offered after an invitation, logins without a record listed in HR and Attendance, invite and deactivate links from HR) | app only, no migration (2026-12-18); HR-and-Attendance.md §8, Staff-Membership.md |
| A138: POS cart hidden at 100% zoom; recipient details (name, note, signature) on sales, receipts and credit transaction records | app 2026-12-17; migration carehub_20270408 applied 2026-12-18, live probe passed; POS-Cart-Layout-and-Recipient-Details.md |
| A137: Website, HR and Attendance cards had no inner padding (A132 follow-up) | app only: shared panel padding on HR `Section`, My HR's clock card and the Website editing cards, with tests |
| A132: CareHub interface programme (shared layout and tokens, dashboard comparison and charts, Reports charts, POS toolbar and cart, stock list details, website templates with preview, apply and Undo) | app only, no migration (2026-12-17); CareHub-Interface-Design-System-and-Dashboards.md |
| A130: four tests depended on the hour they ran (Lagos midnight) | CareHub `utils.test.js`, `CareCoordination.test.jsx` and `OwnerActivity.test.jsx` pin the clock (2026-12-17); CareFind `hospitalContinuity.db.test.js` was already fixed on main (`f55c4e4`) |
| A127: `scripts/db-tests/staff.pglite.mjs` loaded `carehub_20261123_staff_checkins.sql` (the file is `carehub_20261130_staff_checkins.sql`), so 3 checks failed before testing anything | path corrected in the script (2026-12-16); 29 passed, 0 failed |
| A109: staff Activate failed for every business; Deactivate and other irreversible actions ran from one tap | `carehub_20270314_staff_reactivation` (applied and probed live), typed confirmations in `ConfirmDialog` (2026-12-14) |
| A98: member story photo upload errors ignored, story posted without its photo | `src/lib/mediaUpload.js`, `Stories.jsx`, `Profile.jsx` (2026-12-09) |
| A87, A88, A90: news comments in one request; dead recommendations component; feed article posts flattened for crawlers | CareFind Phase 6 (2026-12-06), in code on `main`; live after A48 |
| A73 B10: crawler pages flattened news stories (headings and images lost) | CareFind Phase 5 (2026-12-06), in code on `main`; live after A48 |
| A74, A75, A76, A79: CareFind News bookmarks public, unchecked writes, schema drift, contact details readable | migrations `carefind_20270302`–`20270305` applied and probed live (2026-12-05) |
| Design system: every dialog's card was announced as one big button and was a tab stop (`Modal` passed a click handler to `Card`, which makes it `role="button"`); found in the CareFind Phase 2 browser check | `packages/design-system` Modal (2026-12-05): the backdrop closes only on its own click; CareFind and CareHub suites pass |
| POS: a hold saved offline (or after a failed request) was missing from Held Sales until it synced; a sync did not refresh the list; a failed read showed "No held sales" | Record-Filters-POS-Customers-and-Held-Sales.md §4 (2026-11-09) |
| Clients: a failed load showed "No clients yet" | Record-Filters-POS-Customers-and-Held-Sales.md §2.2 (2026-11-09) |
| A1: PV routing write guard verified live (no code change needed) | live probe 2026-11-02; result in `carehub_20261113_adr_route_write_guard` |
| A2: `export_logs` append-only, actor stamped by the database | `carehub_20261231_export_logs_append_only` (live 2026-11-02) |
| Stored XSS in ADR print documents (concomitant medication fields from the public form) | PR #39 (`e171e47`) |
| CSV formula injection in admin and ADR exports | PR #39 (`e171e47`) |
| Admin confirmation dialogs rendered no explanation (`message`/`variant` vs `consequence`/`danger`) | PR #39 (`e171e47`) |
| Dialogs opened from a detail sheet appeared behind it | PR #39 (`e171e47`) |
| Admin dashboard hooks after early returns | PR #39 (`88627c7`) |
| Platform staff had no audited way to change a plan (raw PATCH, no reason or actor) | PR #39, migration `carehub_20261230_admin_subscription_management` |
| Money › Revenue showed ₦0 from an empty mirror table | PR #39 (`7255952`) |

### A119. CareFind bookings fail on columns that do not exist (High) — migration applied 2026-12-15, app release pending

**Was:** recorded as a Low item about `book_appointment_slot` reading `appointments.amount`, with the API's direct insert
assumed to work. Read again on 2026-12-15, the direct insert writes `service_id` and `amount` too, and neither column
exists live, so every CareFind booking (with or without a service) is refused by PostgREST. The last CareFind booking live
was created 2026-08-27. The handler tests passed because the shared fake client accepts any column.

**Fix:** migration `carefind_20270318_service_booking_slot` adds `appointments.service_id`, the one-active-appointment-per-slot
unique index, rewrites `book_appointment_slot` on the live columns (fee in `fee_amount`, `HH:MM`, source `carefind`, slot
locked), and adds `carefind_service_open_times` for the public form. The API writes only live columns, books a service slot
only through the function (no unlocked fallback), normalises slot times and never shows database text to the client.

**Release:** migration applied live 2026-12-15 and checked (doc section 6). Release the app; bookings keep failing until then.
Close this item after the first real CareFind booking succeeds.
Details: [CareFind-Service-Booking.md](../docs/architecture/CareFind-Service-Booking.md).

### A159. CareFind geospatial services on free and open-source software (High) — fixed in code, not deployed

**Owner direction (2026-12-20).** CareFind must stay free for every patient: its healthcare discovery, maps and
navigation must not depend on Google Maps subscriptions or any other mandatory paid per-request API. Design, policies,
operating requirements and the transition to self-hosting:
[CareFind-Geospatial-Services.md](../docs/architecture/CareFind-Geospatial-Services.md).

**Found.**
- A158 (built in parallel the same day) put in-app routes on Google's Routes API (`GOOGLE_MAPS_ROUTES_API_KEY`) and
  kept the Google display key (`VITE_GOOGLE_MAPS_BROWSER_KEY`).
- `useGeolocation` started the device location by itself when the site already held the permission.
- `ProductUpload` asked for location when it opened and saved the uploader's position on every product, including
  products of a business, whose place is the business's.
- Place search and import geocoding called public Nominatim with no throttle, cache or bulk guard.
- Several Directions links were built from raw, unvalidated coordinates (a (0, 0) placeholder gave a link to the sea).

**Fixed (code).**
- Maps: Leaflet only in CareFind, tile provider set by `VITE_MAP_TILE_*` (OSM by default, pilot volume), attribution
  on every map. The shared engine gained `setRoute` and `onMapClick` (CareHub unchanged).
- Place search: `services/geo/geocoder.js`, Nominatim adapter, submit only, one page-wide queue at ≥ 1.1 s, 24 h cache,
  Nigeria only, `allowsBulk: false` on the public host (imports then report records without coordinates instead of
  geocoding them; existing coordinates are never replaced). Self-hosted by setting `VITE_GEOCODER_URL`.
- Routing: `POST /api/maps/route` keeps A158's request, lookup by facility id, rate limit and distance check, but calls
  `services/geo/routing.js` (OSRM or Valhalla) configured by non-secret server values `ROUTING_PROVIDER`,
  `ROUTING_URL`, `ROUTING_MODES`. Off until configured; public demo servers refused in production. Only the engine's
  own distance and time are shown; otherwise "Route unavailable" with the reason. Public transport is not offered
  (no timetable data); the handoff covers it.
- Facility page: `FacilityDirections` (map preview + `RouteSummary`), the route drawn on the map, handoff links to
  Google Maps (public URL, no key) and OpenStreetMap from validated coordinates only.
- Search › Facilities: List / Map switch (`ResultsMap`).
- Location: only on **Use my location**; **Choose a place** (place search or a point on the map) always offered; a
  held permission no longer starts it. `ProductUpload`: a map point only on a personal listing, only on a button.
- Removed: both Google keys from CareFind's code and `.env.example`.

**Tests.** See §11 of the design document, including the full patient journey through the real route handler.

**Not verified here.** Real tiles, Nominatim, OSRM/Valhalla over the network, and rendering in a real browser (not
reachable from the development environment).

**Needs the owner.**
1. Host an OSRM or Valhalla instance with a Nigeria extract and set `ROUTING_PROVIDER` and `ROUTING_URL` in Vercel.
   OSRM guide: [OSRM_SELF_HOSTING.md](../docs/carefind/OSRM_SELF_HOSTING.md) (written 2026-12-20; nginx part tested,
   OSRM part not yet run); Valhalla guide (car, motorcycle and walking from one server):
   [VALHALLA_SELF_HOSTING.md](../docs/carefind/VALHALLA_SELF_HOSTING.md) (same status). Also set `ROUTING_SECRET` (the shared key the server's nginx requires, added 2026-12-20;
   required in production) in Vercel and on the server.
   Until then, travel time says it is not available yet and patients use the handoff link.
2. Before traffic grows beyond a pilot: a self-hosted or contracted tile service (`VITE_MAP_TILE_URL`) and, if place
   search use grows, a self-hosted Nominatim (`VITE_GEOCODER_URL`). Costs are hosting and maintenance, not per-request
   API fees (§8 of the design document).
3. Remove `VITE_GOOGLE_MAPS_BROWSER_KEY` and `GOOGLE_MAPS_ROUTES_API_KEY` from CareFind's Vercel project if they were
   set; CareFind no longer reads them. (CareHub's own optional display key is unaffected.)
4. Deploy CareFind (A48).


### A160: Business website builder (2026-12-21)

**Found.** A business website was one page laid out by its template. The shop read the first products and filtered them
in the browser. Buying from a website needed a CareFind account. A custom domain was typed in and stayed pending until
someone verified it by hand, with nothing checking the hosting project. There was no canonical address, so the same
site could be indexed at several URLs.

**Built (code, on main; not deployed).** See docs/website-builder/WEBSITE_BUILDER_IMPLEMENTATION.md for the full report.
- Pages, sections, navigation and redirects in the website document. A trigger refuses broken or unsafe structures.
- `website_public_catalogue_query`: search, category, subcategory, price, availability, sorts and pages on the server.
- Guest checkout through the existing shop-order payment and settlement: server pricing, idempotent orders, settlement
  once, stock reserved once, guest order page by reference and email.
- Custom domains through the Vercel REST API with a server-side token. Permission is checked as the user; the site is
  served only once Vercel reports the domain attached, verified and correctly configured.
- Canonical URLs, crawler pages with JSON-LD, robots.txt and sitemaps per host (CareFind's robots output unchanged).

**Tests.** CareFind 6464 passed, CareHub 5845 passed, shared-payments 663, shared-email 508; responsive audit 1485
checks, 0 failures; both builds succeed (2026-12-21).

**Needs the owner.**
1. Done 2026-12-21: `carehub_20270413` → `20270416` applied with the owner's go-ahead after the pre-apply checks.
2. A Paystack test-key payment on a preview deployment before live use.
3. `VERCEL_TOKEN`, `VERCEL_PROJECT_ID` (and `VERCEL_TEAM_ID`) on CareHub and `VITE_WEBSITE_CUSTOM_DOMAINS=on` on CareFind,
   then one real domain connected to confirm verification and SSL. Confirm the plan's custom-domain limit.
4. Done 2026-12-22: both apps deployed (CareFind after A48 was fixed) and smoke-tested on www.carefind.app.


### A167: Bulk SMS (2026-12-24)

**Found.** CareHub had no SMS. No reliable marketing consent, customer groups or refill dates existed. The hosting plan's cron runs once a
day, so it cannot drive a queue.

**Built (code on main; migrations `carehub_20270423` to `20270426` applied 2026-12-24 with everything switched off; development only).** See docs/bulk-sms/.
- A separate prepaid SMS wallet with an append-only ledger. The business wallet and subscription payments are untouched.
- Recipients with recorded consent per purpose, opt-outs, groups, imports; a composer; the server prices and re-checks every campaign.
- A database queue run each minute by pg_cron. An unanswered message is held for a person, never sent twice.
- Signed delivery reports, a Sendozi adapter (from its published API; never run against its sandbox), sender IDs, history, exports, Super Admin.
- Six role switches, all off for every role but Owner, and a `Bulk-SMS` platform permission.

**Security.** Keys only on the server. Two locks before a real message: provider live in the database, and `SMS_LIVE_SENDING=on`. A
person with Manage staff can give a role the switches that spend the SMS balance.

**Tests.** Listed with results in docs/bulk-sms/BULK_SMS_IMPLEMENTATION_PROGRESS.md.

**Corrected once Sendozi's API documentation could be opened (same day).** Refusals such as an empty provider balance or an unapproved
sender ID are told apart by code; failure reasons are read from where Sendozi puts them; a message longer than Sendozi takes (7 parts or
1,000 characters) is stopped in the composer and at review, where 10 parts were allowed before; the retry key is sent for marketing too.
`carehub_20270427_sms_provider_facts` (applied 2026-12-24) records the hours, safe repeats and uncharged failures in the database.

**Hardened 2026-12-27 (migrations `carehub_20270440` and `carehub_20270441` applied the same day).** Exact permission wording is kept in versions that cannot
be changed, and linked to each new permission. The database watches the worker, deliveries, money and the provider every five minutes and
e-mails platform administrators. See docs/bulk-sms/. Side finding, not changed: CareFind's `financeReconcile.js` joins findings with line
breaks, which the live e-mail payload check refuses, so a finance alert with two or more findings would not be sent (none has been yet).

**Business wallet payments for SMS credit, 2026-12-27 (migration `carehub_20270446` applied; on for the pilot business only).** Owner only, withdrawal
PIN, one transaction for both wallets, a daily limit, and only money the wallet's ledger explains, so the ₦5,000 of finding Rem-06 cannot
become credit. See docs/bulk-sms/BULK_SMS_ARCHITECTURE.md.

**Corrected in the first sandbox trial (2026-12-26).** A campaign could not be opened, so a saved draft could not be edited or sent, and
the answer to a returning Paystack payment was lost. `App.jsx` remounts the page on every navigation, a tab change included, and the
module kept the open campaign in memory. Its tests had no such remount. The open campaign is now in the address
(`?tab=history&campaign=`), a draft is read again when edited, and confirmations travel in the router's state. The tests now run inside
the same remounting routes. Any page that keeps its place in React state needs the same care.

**Simplified 2027-01-01 (migration `carehub_20270463` applied the same day, with sending switched off).** The pilot list was the only manual activation; approval of
the business now decides, read live. No campaign needs an administrator, and three kinds are held for one. Six tabs instead of eight, a
one-page composer with the cost, saved messages, permission for a whole audience, a stop for one business's SMS, and usage for
administrators. An uploaded list used to leave out people who were already customers. See docs/bulk-sms/BULK_SMS_SIMPLIFICATION.md.

**First real campaign, 2027-01-01.** It stayed queued. Found: (1) the worker ran and was given nothing, which happens when the server lacks
`SMS_LIVE_SENDING=on`; (2) Supabase's `safeupdate` refuses an UPDATE without WHERE from its API, so the worker's heartbeat, *Check now* and
every save of the SMS switches, Sending included, failed in production while all tests passed (fix: `carehub_20270464`, applied the same day;
`smsSingleRow.db.test.js` now reads every SMS function for this); (3) the first Paystack purchase of SMS credit was paid with N1.68 more than
asked, which is Paystack's fee added to the customer, so it was held for a refund. Paystack purchases of SMS credit are paused until that setting is off. Any other Paystack payment with that setting on fails the same way.

**Needs the owner.** Legal review. *Sending* was switched on 2027-01-01 at the owner's request, with a live provider, for every approved
business with a current plan (17 of 41 that day). Not yet confirmed: `SMS_LIVE_SENDING` on the server, provider credit, a first real delivery.

### A179. Production outage on 2026-12-30: calls to functions that did not exist yet (High), capacity open

**What happened (UTC).** The release at about 15:52 made the bell call `my_notification_feed` and `my_notification_counts` on every
page, before `carehub_20270458` was applied. The app handled the 404 as designed, but PostgREST looks for similar names across the
whole schema (about 1,560 functions) before it answers, and on this database that took 4 to 44 s a call. The slowest 5% of requests
went from about 0.5 s to 11 to 29 s, requests failed from about 16:15, and from 16:22 no connection was accepted. A first restart
had no effect; the second brought the database up at 16:45:19, and responses were normal from about 16:49.

**Fix.** `apps/carehub/src/lib/databaseUpdate.js`: new functions are not called until a cheap call to a function that already exists
says the last migration is in. **Rule:** falling back on a 404 is not enough. Never release code that calls a missing function on
every page; apply the migration first, or ask with a function that exists.

**Not caused by the release, still open.** Statement timeouts also occurred at 12:00 to 14:45 the same day, before the release, and
in four separate hours in the day after the restart. The instance is small (60 connections, 224 MB shared buffers); the slow reads
are held and credit `sales`, `products` and `carefind_products`. Next: a larger compute size (owner), then lighter queries.

**Smaller findings while applying the migrations.**
* One till repeatedly sends an offline sale that `guard_sale_item_prices` refuses, because the signed-in account is not staff of the
  sale's business (since 2026-12-30 or earlier). The sale is only on that computer. Needs the owner.
* With Blind Sales on, a blind person's read of all `sale_payments` of a large business took about 1.5 s in the trial.
* The security advisor names `external_payment_status` for having no fixed `search_path`. It reads no table and is not callable
  through the API.

### A182. Two prepaid balances and two Paystack purchases for one business (High), built, not switched on (2027-01-02)

**Found.** SMS credit had its own wallet, ledger, Paystack purchase and administrator adjustment beside the business wallet, whose one balance
mixed customers' earnings with the owner's top-ups. Nothing could charge a wallet for another service in a common way.

**Built.** `carehub_20270465`: prepaid and reserved money in `business_wallets`, apart from earnings; one writer (`_bw_post`); one charge
function; SMS and plan renewal on it; history, administrator page and a switch-over that reports, proves its totals and can be undone.
It changes nothing until `business_wallet_cutover(false)` is run. Design, risks and steps: docs/architecture/Unified-Business-Wallet.md.

**Found on the way.** (1) A reference already used by one service was accepted for another; now refused. (2) A branch's Wallet page added
money to the main business's wallet; it now goes to the branch. (3) A pending or suspended business could add money; now refused.

**Applied 2027-01-02.** Function texts compared with the tested file inside the transaction; balances unchanged; trial report ready with no blockers.
The queued test SMS of 2027-01-01 was never picked up by the sender and expired after 24 hours; its N12 was released.

**Needs the owner.** Approval to switch over; a working SMS sender on the server first (`SMS_LIVE_SENDING`); top-ups stop being withdrawable; Paystack must stop adding its fee to the
customer; two wallets hold N5,000 each that no record explains; one payment of N111.68 is waiting for a refund. No real top-up or SMS has
gone through the new path yet.
