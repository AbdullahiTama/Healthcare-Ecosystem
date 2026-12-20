# CareFind healthcare access: implementation progress

The work that turns CareFind into a patient-first way to find and reach care in Nigeria. Each phase records what was
built, the files, the database changes, the tests and their results, the external dependencies, and what remains.
Data model: [HEALTHCARE_DISCOVERY_DATA_MODEL.md](HEALTHCARE_DISCOVERY_DATA_MODEL.md). Registry:
[HFR_INTEGRATION.md](HFR_INTEGRATION.md). Maps: [GOOGLE_MAPS_INTEGRATION.md](GOOGLE_MAPS_INTEGRATION.md).

Two things hold back everything below from reaching patients:

- **A48**: CareFind production does not deploy from `main` (planning/CODE_AUDIT.md). The owner must promote a build.
- **The migration** `carefind_20270410_healthcare_access_foundation.sql` is tested on PGlite and **not applied**. It
  needs the owner's go-ahead. Until it is applied, the new screens report that the data is not available yet. They
  do not show invented data.

| Phase | Scope | Status |
|---|---|---|
| 0 | Baseline | Done |
| 1 | Healthcare data foundation | Done (migration not applied) |
| 2 | Federal Health Facility Registry | Built and tested with fixtures. **Not operational**: needs the HFR key and the documented API format |

## Phase 0: baseline (2026-12-20)

- Branch `main`, tracking `origin/main`; working tree clean at `b27d2c1`. Node 22, npm with `package-lock.json`.
- Read `README.md`, `docs/PROJECT_OVERVIEW.md`, `planning/CODE_AUDIT.md`, the maps, location and directory architecture
  notes, and the CareFind routes, search, facility card, business profile, geolocation, map engine, admin access
  model and router. `planning/ROADMAP.md` does not exist.
- `apps/carefind`: `npx vitest run`: 406 files passed, 10 skipped; 5815 tests passed, 72 skipped.
  `npm run build`: succeeded, with the existing chunk-size and Sentry warnings.

Findings that shape the work:

- `/` opens the provider marketing page (`ForBusiness`). Patients land on a sales page.
- `BusinessProfile.jsx` shows "Verified on CareHub", "✓ Verified" and a "Black-owned" label on **every** business,
  checked or not. These are unsupported claims (Phase 11).
- `directory_businesses` is a platform-admin prospecting list. It is deliberately not reused for public registry
  records, because opening it to everyone would reverse an owner decision.
- The geolocation hook asks for the location as soon as a page uses it (Phase 3 makes this opt-in).

## Phase 1: healthcare data foundation

**Built**: migration `supabase/migrations/carefind_20270410_healthcare_access_foundation.sql` (see the data model doc):
service catalogue, service availability with provenance and expiry, price shapes, location provenance, insurance
schemes and listings, accessibility features, specific verification records, stock freshness on products, saved
facilities, and the server-side search `search_care_facilities`.

**Tests**: `apps/carefind/src/test/healthcare-access/healthcareAccessFoundation.db.test.js` (PGlite): **41 passed**.

Bugs the tests found and fixed before commit:

- The coordinate backfill fired the provenance trigger and stamped an invented "verified at" date on every existing
  business. The trigger now leaves an unmoved location's source and date as they were.
- Search replaced `%` and `_` with spaces, so a search for `%` listed everything and `_aba` matched "Yaba". Text is
  now escaped and matched literally.

## Phase 2: Federal Health Facility Registry

**Built**: the backend adapter (`apps/carefind/api/_lib/hfr/`: schema, configuration, client, normalisation, sync and
matching); the admin actions (`apps/carefind/api/_handlers/healthcare-admin.js`, reached through `/api/admin-auth`); the
`healthcare_data` admin permission; and the **Admin, Healthcare data** screen. The screen shows the sync status and
what configuration is missing, runs and their problems, registry records with filters, match review, link and unlink
with a reason, location correction, and verification and insurance records.

**Not operational.** The registry's documentation could not be reached from the build environment (DNS failure, then a
proxy refusal for `hfr.fmohconnect.gov.ng` and `backend.hfr.fmohconnect.gov.ng`), and there is no key. The endpoint path,
pagination and field names are left empty (`HFR_SCHEMA = null`), not guessed. With them empty, a sync makes no request
and records `not_configured`. Steps to switch it on: [HFR_INTEGRATION.md](HFR_INTEGRATION.md).

**Tests** (fixture data only; `TEST_SCHEMA` is invented and is not the HFR format):

- `api/_lib/hfr/__tests__/hfr.test.js`: 26 passed
- `api/_handlers/__tests__/healthcareAdmin.test.js`: 9 passed
- `api/_handlers/admin-auth.inventory.test.js` (extended for the delegated actions): 4 passed
- The database tests above cover the sync functions, continuing a pass, missing-record marking, linking and audit

A bug the tests found: a missing `Retry-After` header was read as "retry immediately" (`Number(null)` is 0), so the
backoff was skipped. Fixed.

**Changed during the phase**: the healthcare admin actions were first given their own `/api/healthcare-admin` route.
They are now delegated from `/api/admin-auth` instead. That keeps one admin endpoint and one client path, and adds no
second entry point to defend.

**Remaining**: the key and the documented format (external); a contract test against a real page; a scheduled sync
(the cron allowance is used up); `get_healthcare_access_metrics` needs the Phase 12 metrics function.
