# CareFind healthcare access: implementation progress

The work that turns CareFind into a patient-first way to find and reach care in Nigeria. Each phase records what was
built, the files, the database changes, the tests and their results, the external dependencies, and what remains.
Data model: [HEALTHCARE_DISCOVERY_DATA_MODEL.md](HEALTHCARE_DISCOVERY_DATA_MODEL.md). Registry:
[HFR_INTEGRATION.md](HFR_INTEGRATION.md). Maps: [GOOGLE_MAPS_INTEGRATION.md](GOOGLE_MAPS_INTEGRATION.md).

**Relationship to the transformation programme.** [CAREFIND_PRODUCT_TRANSFORMATION.md](CAREFIND_PRODUCT_TRANSFORMATION.md)
owns the programme's decisions. While this work was under way, `main` gained its first slices: the patient home at `/`
with intent search (`searchIntent.js`), five destinations, the Appointments screen, stock freshness, facility search
with distance, and the removal of the "Verified" and "Black-owned" labels. Those parts of the brief are therefore not
rebuilt here. This work builds on them: the verification ladder's records (§12 of that document), service
availability, prices and insurance, the Federal registry, routes and care journeys.

Two things hold back everything below from reaching patients:

- **A48**: CareFind production does not deploy from `main` (planning/CODE_AUDIT.md). The owner must promote a build.
- **The migration** `carefind_20270413_healthcare_access_foundation.sql` is tested on PGlite and **not applied**. It
  needs the owner's go-ahead. Until it is applied, the new screens report that the data is not available yet. They
  do not show invented data.

| Phase | Scope | Status |
|---|---|---|
| 0 | Baseline | Done |
| 1 | Healthcare data foundation | Done (migration not applied) |
| 2 | Federal Health Facility Registry | Built and tested with fixtures. **Not operational**: needs the HFR key and the documented API format |
| 3 | Google Maps: opt-in location, travel time | Done. In-app routes need `GOOGLE_MAPS_ROUTES_API_KEY` (not tested live); Places autocomplete and Advanced Markers not implemented |

## Phase 0: baseline (2026-12-20)

- Branch `main`, tracking `origin/main`; working tree clean at `b27d2c1`. Node 22, npm with `package-lock.json`.
- Read `README.md`, `docs/PROJECT_OVERVIEW.md`, `planning/CODE_AUDIT.md`, the maps, location and directory architecture
  notes, and the CareFind routes, search, facility card, business profile, geolocation, map engine, admin access
  model and router. `planning/ROADMAP.md` does not exist.
- `apps/carefind`: `npx vitest run`: 406 files passed, 10 skipped; 5815 tests passed, 72 skipped.
  `npm run build`: succeeded, with the existing chunk-size and Sentry warnings.

Findings that shape the work:

- At `b27d2c1`, `/` opened the provider marketing page, and `BusinessProfile.jsx` labelled every business "Verified on
  CareHub" and "✓ Verified". Both were fixed on `main` by the transformation programme before this work merged (see
  above).
- `directory_businesses` is a platform-admin prospecting list. It is deliberately not reused for public registry
  records, because opening it to everyone would reverse an owner decision.

## Phase 1: healthcare data foundation

**Built**: migration `supabase/migrations/carefind_20270413_healthcare_access_foundation.sql` (see the data model doc):
service catalogue, service availability with provenance and expiry, price shapes, location provenance, insurance
schemes and listings, accessibility features, specific verification records, stock freshness on products, saved
facilities, and the server-side search `search_care_facilities`.

**Tests**: `apps/carefind/src/test/healthcare-access/healthcareAccessFoundation.db.test.js` (PGlite): **42 passed**. The
test builds `carefind_businesses` from the text of `carefind_20270322`, so search is tested against the real
listing rule.

**Reconciled with `origin/main` (merged 2026-12-20, 28 commits).** While this work was under way, main gained stock
freshness (A147, `carefind_20270319` and `_20270325`), server-side facility search (A148, `_20270320`) and the public
listing view `carefind_businesses` (A154, `_20270321` and `_20270322`, applied). The migration was changed to fit:

- It was renumbered from `20270410` to `20270413`, because `carehub_20270410` to `_20270412` exist.
- The migration's own `products.stock_checked_at`, its trigger and its rebuild of `carefind_products` were removed:
  they duplicated A147 and would have replaced its view. The test for them went with them.
- It no longer grants new `businesses` columns to anon. It appends `lga`, `coordinates_source` and
  `coordinates_verified_at` to `carefind_businesses` instead.
- `search_care_facilities` and `carefind_facility_services` read `carefind_businesses`. This also fixed a bug: they
  did not exclude soft-deleted businesses (`deleted_at`). Two tests were added for it.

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

## Phase 3: Google Maps

**Built** ([GOOGLE_MAPS_INTEGRATION.md](GOOGLE_MAPS_INTEGRATION.md)):

- **Opt-in location.** `useGeolocation` used to show the browser's prompt as soon as Search, a facility page or a
  medicine page opened. It now waits for **Use my location**, unless the site already holds the permission (then no
  prompt is shown). `LocationNotice` offers the choice and says the location is used for this search only and not
  saved. The seller's product form still asks when it opens.
- **Routes.** `POST /api/maps/route` calls Google's Routes API (`computeRoutes`) from the server with an explicit field
  mask, to a destination read from CareFind's own records. `RouteSummary` on the facility page shows Google's time
  and distance for car, motorcycle, public transport or walking, on request only, or the reason there is none and a
  Google Maps link.

**Tests**: `mapsRoute.test.js` 12, `RouteSummary.test.jsx` 6, `useGeolocation.test.jsx` (4 opt-in cases added),
`LocationNotice.test.jsx` (the idle case changed: it now offers the choice instead of saying nothing).

**External**: `GOOGLE_MAPS_ROUTES_API_KEY` (server only, Routes API only). Without it, the panel links to Google Maps.

**Not implemented**: Places API (New) autocomplete for a typed starting point; Advanced Markers (need a Map ID);
drawing the route on a map.
