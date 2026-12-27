# CareHub development update: progress

Started 2026-12-26 from `15d60c4`. One line per fact; details are in the document of each workstream.

## Phases

| Phase | State |
|---|---|
| 0 Baseline | Done |
| 1 Pharmacovigilance company routing | Done in code |
| 2 Module visibility and provisioning | Done; `carehub_20270433` applied 2026-12-27 |
| 3B Sidebar module search | Done in code |
| 3A POS payment methods | Done; `carehub_20270431` applied 2026-12-27 |
| 4 Product units and conversions | Done; `carehub_20270432` applied 2026-12-27 |
| 5 Laboratory | Done; `carehub_20270436` applied 2026-12-27. See `LABORATORY_OPERATIONS.md` |
| 6 Imaging | Done; `carehub_20270437` applied 2026-12-27. See `IMAGING_OPERATIONS.md` |
| 7 Cross-module integrity | Done; see below |
| 8 Regression and builds | Done 2026-12-27 |
| 9 Documents | Done: one document per workstream in this folder |

## Baseline (Phase 0)

**Reused, not rebuilt**
- Clients (`clients`) as the one identity; Appointments (`appointments`) including the hospital book.
- Company routing, reviewer queue and PV Tracker.
- `sale_payments` ledger, `sale_stock_lines()` as the one place a sale becomes stock, `apply_stock_change()` as the one stock writer.
- Hospital laboratory and radiology: requests, specimens, results, validation, release, amendment, critical alerts, report templates.

**Gaps found**
- `other` had no Appointments or Clinical Care; a missing type was treated as skincare.
- Payment methods fixed to Cash, Transfer and POS in constraints and functions.
- No unit hierarchy: stock is a whole number of one unnamed unit.
- No priced service list, control-run records, equipment register, consumable usage, imaging files or diagnostic billing.

**Constraints kept**
- Pushing `main` deploys, and migrations are applied only with the owner's approval. Every screen must work before its migration.
- `planning/ROADMAP.md`, named in CLAUDE.md, does not exist.

## Migrations

| File | Purpose | Tested | Production |
|---|---|---|---|
| `carehub_20270433_clinical_access_other_healthcare` | Limits clinical records at Other Healthcare to clinical roles | PGlite, 15 checks | Applied 2026-12-27, version 20261227100911 |
| `carehub_20270431_pos_payment_methods` | A business's own payment methods at the till | PGlite: 66 new checks, 230 existing | Applied 2026-12-27, version 20261227124347 |
| `carehub_20270432_product_units` | Packaging units and one conversion rule | PGlite: 132 new checks | Applied 2026-12-27, version 20261227124705 |
| `carehub_20270436_diagnostic_operations` | Price list, direct requests, charges, quality control, equipment, consumables | 20 + 30 checks | Applied 2026-12-27, version 20261227125035 |
| `carehub_20270437_imaging_operations` | Machine booking, its appointment, private image files | 11 checks | Applied 2026-12-27, version 20261227125619 |
| `carehub_20270438_diagnostic_details` | Descriptions, machines per scan, staff, arrival, referral status, sample site and condition, files on results and equipment, paged laboratory queue | 11 checks | Applied 2026-12-27, version 20261227134447 |
| `carehub_20270439_receive_batch_in_unit` | Receive a warehouse batch in packs or cards | 11 checks | Applied 2026-12-27, version 20261227141233 |
| `carehub_20270442_credit_repayment_methods` | Customers repay credit by the business's own payment methods | 73 checks | Applied 2026-12-27, version 20261227144719 |
| `carehub_20270443_refund_methods` | Refunds by the business's own payment methods; deleting a sale refunded by another method | 55 checks | Applied 2026-12-27, version 20261227151943 |
| `carehub_20270444_payout_methods` | Expenses, suppliers, debts owed and salaries paid by the business's own payment methods | 67 checks | **Not applied** |
| `carehub_20270445_part_quantities` | Part of a unit, such as 2.5 kg, with stock still in whole smallest units | 42 + 115 checks | **Not applied** |

`20270419` to `20270422` are recorded as applied in production.

## Cross-module integrity (Phase 7)

| Area | What holds | Checked by |
|---|---|---|
| Identity | Diagnostics, billing and bookings use `clients`; merging two records moves scans and charges. A record with an appointment or open visit is refused (existing rule) | `imagingOperations.db` |
| Stock | One writer. A test paid at the till moves no stock; its consumables are taken once, when it is done | `diagnosticSales`, `diagnosticOperations.db` |
| Money | A charge belongs to one sale at a time. Editing or deleting the sale makes it payable again | `diagnosticSales`, `diagnosticConcurrency.pg` |
| Units | Units, custom methods and test charges work on the same sale functions. Credit statements show the unit sold | `productUnitSales`, `diagnosticSales`, `accountPayments` |
| Documents | Imaging and laboratory reports use the existing hospital templates | `hospital` suites |
| Privacy | Appointments never name the scan; files open only after an audited check | `imagingOperations.db` |

## Test results

| When | What | Result |
|---|---|---|
| Baseline | CareHub, whole suite | 6112 passed |
| Baseline | ADR database suites | 108 passed |
| 3A | CareHub `pos` and `settings` | 672 passed |
| 5 | Laboratory database suites | 20 + 30 passed |
| 5 | CareHub `pos` and `diagnostics` | 622 passed |
| 3A | Payment database suites (new, correction, sale editing) | 296 passed |
| 8 | CareHub, whole suite | 6223 passed |
| 8 | CareFind, whole suite, with the hospital database | 6634 passed |
| 8 | Concurrency on PostgreSQL 16 (skipped without `PG_CONCURRENCY_URL`) | 78 passed |
| 8 | Database suites in `scripts/db-tests` | 2677 in 43 suites, all passed |
| 8 | Lint, undefined names, both production builds | No errors |
| 8 | Laboratory and imaging screens in Chromium, 1200 and 375 wide | No page errors, no overflow |
| Details | CareHub, whole suite, with `20270438` | 6234 passed |
| Details | CareFind, whole suite, with the hospital database | 6652 passed, 78 need a real PostgreSQL |
| Details | Machine and till races on PostgreSQL 16, with `20270438` | 2 passed |
| Details | `scripts/db-tests`; lint, undefined names, both builds; the changed screens in Chromium | 2677 passed; no errors; no overflow |
| Stock | CareHub and CareFind, whole suites; `scripts/db-tests`; lint and both builds | 6239 and 6652 passed; 2688 passed; no errors |
| Stock | Twelve tills selling units at once, PostgreSQL 16 | 4 passed, no deadlock |
| Repayments | CareHub and CareFind, whole suites; `scripts/db-tests` (44 suites); lint and both builds | 6250 and 6652 passed; 2761 passed; no errors |
| Repayments | Three repayment screens in Chromium, 1200 and 375 wide | No page errors, no overflow |
| Refunds | CareHub and CareFind, whole suites; `scripts/db-tests` (45 suites); lint and both builds | 6265 and 6721 passed, 82 need a real PostgreSQL; 2816 passed; no errors |
| Refunds | Refund form and Sales & Accounts in Chromium, 1200 and 375 wide | No page errors, no overflow |
| Payouts, units | CareHub and CareFind, whole suites; `scripts/db-tests` (47 suites); lint and both builds | 6285 (one failure fixed, then its 2558 dependent tests re-run) and 6721 passed, 82 need a real PostgreSQL; 2944 passed; no errors |
| Payouts, units | Till, packaging editor and Edit sale in Chromium, 1200 and 375 wide | No page errors, no overflow |

## Outstanding

- `20270444` and `20270445` need the owner's approval before they run on production. The screens work without them.
- Not built: a DICOM viewer. The brief says not to build one unless an integration already exists; none does.
- All other migrations listed above are applied. After applying them, every function body on production matched its tested file, `anon` could reach
  none of the new tables or functions, and real sales continued.
- One live check of each by a person: a sale with an own payment method, a sale in a pack, a test request paid at the
  till, an image uploaded and opened (the storage rules were tested on a copy of the storage tables only).
