# CareHub development update: progress

Started 2026-12-26 from `15d60c4`. One line per fact; details are in the document of each workstream.

## Phases

| Phase | State |
|---|---|
| 0 Baseline | Done |
| 1 Pharmacovigilance company routing | Done in code |
| 2 Module visibility and provisioning | Done; `carehub_20270433` applied 2026-12-27 |
| 3B Sidebar module search | Done in code |
| 3A POS payment methods | Done in code; `carehub_20270431` awaiting approval |
| 4 Product units and conversions | Done in code; `carehub_20270432` awaiting approval |
| 5 Laboratory | Done in code; `carehub_20270434` awaits approval. See `LABORATORY_OPERATIONS.md` |
| 6 Imaging | Done in code; `carehub_20270435` awaits approval. See `IMAGING_OPERATIONS.md` |
| 7 Cross-module integrity | Not started |
| 8 Regression and builds | Not started |
| 9 Documents | With each phase |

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
| `carehub_20270431_pos_payment_methods` | A business's own payment methods at the till | PGlite: 66 new checks, 230 existing | Not applied |
| `carehub_20270432_product_units` | Packaging units and one conversion rule | PGlite: 132 new checks | Not applied |
| `carehub_20270434_diagnostic_operations` | Price list, direct requests, charges, quality control, equipment, consumables | 20 + 30 checks | Not applied |
| `carehub_20270435_imaging_operations` | Machine booking, its appointment, private image files | 11 checks | Not applied |

`20270419` to `20270422` are recorded as applied in production.

## Test results

| When | What | Result |
|---|---|---|
| Baseline | CareHub, whole suite | 6112 passed |
| Baseline | ADR database suites | 108 passed |
| 3A | CareHub `pos` and `settings` | 672 passed |
| 5 | Laboratory database suites | 20 + 30 passed |
| 5 | CareHub `pos` and `diagnostics` | 622 passed |
| 3A | Payment database suites (new, correction, sale editing) | 296 passed |

## Outstanding

- Owner's approval to apply the migrations above.
