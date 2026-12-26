# CareFind healthcare access: implementation progress

The work that turns CareFind into a patient-first way to find and reach care in Nigeria. Each phase records what was
built, the files, the database changes, the tests and their results, the external dependencies, and what remains.
Data model: [HEALTHCARE_DISCOVERY_DATA_MODEL.md](HEALTHCARE_DISCOVERY_DATA_MODEL.md). Registry:
[HFR_INTEGRATION.md](HFR_INTEGRATION.md). Maps: [CareFind-Geospatial-Services.md](../architecture/CareFind-Geospatial-Services.md) (Phase 3's Google design is superseded: [GOOGLE_MAPS_INTEGRATION.md](GOOGLE_MAPS_INTEGRATION.md)).

**Relationship to the transformation programme.** [CAREFIND_PRODUCT_TRANSFORMATION.md](CAREFIND_PRODUCT_TRANSFORMATION.md)
owns the programme's decisions. While this work was under way, `main` gained its first slices: the patient home at `/`
with intent search (`searchIntent.js`), five destinations, the Appointments screen, stock freshness, facility search
with distance, and the removal of the "Verified" and "Black-owned" labels. Those parts of the brief are therefore not
rebuilt here. This work builds on them: the verification ladder's records (§12 of that document), service
availability, prices and insurance, the Federal registry, routes and care journeys.

One thing holds back everything below from reaching patients:

- **A48**: CareFind production does not deploy from `main` (planning/CODE_AUDIT.md). The owner must promote a build.

**The migration** `carefind_20270413_healthcare_access_foundation.sql` was **applied to production on 2026-12-20**
with the owner's approval (version 20261220151040) and verified (CODE_AUDIT A158). The database now holds the
catalogue and the empty registry, insurance, accessibility and verification tables. No provider has confirmed a
service yet, so search finds facilities by type until providers confirm their services in CareHub.

| Phase | Scope | Status |
|---|---|---|
| 0 | Baseline | Done |
| 1 | Healthcare data foundation | Done; migration applied 2026-12-20 |
| 2 | Federal Health Facility Registry | Built and tested with fixtures. **Not operational**: needs the HFR key; the documentation (read 2026-12-20) does not show the response format, so it must come from a real response |
| 3 | Google Maps: opt-in location, travel time | Done. In-app routes need `GOOGLE_MAPS_ROUTES_API_KEY` (not tested live); Places autocomplete and Advanced Markers not implemented |
| 4 | Find a service: `/care`, intent routing, filters, server ranking | Done (the database side is live; the page reaches patients once A48 is done) |
| 5 | Patient home, emergency page, provider page | Done: home was already patient-first; `/emergency` and `/for-providers` added |
| 6 | Prices, insurance, checks on the facility page; provider editor in CareHub | Done. Facility comparison not built |
| 7 | Medicines: NAFDAC lookup, requests, owner badges | Done (NAFDAC: link only; no registration data exists) |
| 8 | Saved facilities; appointments | Saving done. Appointments already existed. Referrals not built |
| 9 | Emergency, pregnancy, long-term conditions, accessibility | Done (entry points and filters; no clinical content) |
| 10 | Low data use, languages, accessibility | Structure done: five languages, English only until reviewed translations exist |
| 11 | Specific checks, privacy, claims | Done for the screens in this work; About page claims corrected |
| 12 | Metrics and journeys | Done: `healthcare_access_metrics` (live); journeys checked in a browser against an unreachable backend |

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

> **Superseded 2026-12-20 (A159).** CareFind no longer uses any Google Maps API or key. The route endpoint and panel
> below now use CareFind's own OSRM or Valhalla instance (off until configured), maps are Leaflet on OpenStreetMap,
> location never starts by itself (even with a held permission), a place can be chosen instead, the route is drawn on
> the facility's map, and the seller form asks only on a button. See
> [CareFind-Geospatial-Services.md](../architecture/CareFind-Geospatial-Services.md). The record below is kept as history.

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

## Phases 4 to 6: find a service, entry points, prices and records

**Find a service (`/care`, Phase 4).** Choose a service from CareFind's catalogue and, optionally, a place. The
server (`search_care_facilities`) ranks: the provider lists the service, then confirmed and current, then a facility
type that usually offers it, then distance, insurance, a shown price and checks. The page keeps that order and says
for each result who said what and when:

- "Available: confirmed by the provider on …";
- "Listed by the provider: call to confirm it is available";
- "Not listed by this provider. Facilities of this type often offer …: call to check";
- "Official registry record: services are not listed".

Filters (confirmed only, online booking, wheelchair access) and list or map are in the URL, so a search can be
shared. Registry records are never put on the map and never get a profile link or a Book button. Until the
migration is applied, the page says service search is not switched on and links to facility browsing. It does not
approximate.

**Intent routing.** The home search sends service words to `/care?service=…` ("antenatal", "scan", "x-ray", "ct
scan", "malaria test", "dentist" and so on; specific words are checked before general ones) and emergency words to
`/emergency`. Everything else goes where it went before.

**Entry points (Phase 5).**

- The patient home at `/` already existed (transformation programme). It gains an "Emergency help" link.
- `/emergency` leads with a real `tel:112` link. It says CareFind sends no ambulance and contacts no one, and links
  to emergency departments and emergency obstetric care on `/care`.
- `/for-providers` explains what a listing shows and where it comes from, and what CareFind checks and does not. It
  leads to the existing claim flow. The landing menu's "For healthcare businesses" now opens it.
- Discover covers `/care` and `/emergency`. On phones each new page is the main landmark (`AppShell` supplies it on
  larger screens).

**Facility page (Phase 6).**

- Services read `carefind_facility_services`: the provider's availability statement with its date, and the price in
  its own shape, with conditions and the date it changed.
- "Free" for a service with no price is gone. It was wrong: such a service is booked at the consultation fee. The
  booking menu now shows the fee that will apply.
- A records section lists what has been checked (what, against what, when, and whether it has expired), insurance
  listings by source ("listed in the network" or "the provider says"), and accessibility as the provider's statement.
  A part whose table does not exist yet is left out.

**Provider editor (CareHub, Phase 6).** Settings, Services gains the catalogue service, "Is it available now?"
(listed, available and confirmed, temporarily unavailable, not offered; "confirm again" restarts the 90 days) and
the price shape. These fields appear only once the catalogue can be read; before that the form saves exactly the
old columns. The provider's list shows the same words patients see and warns when a confirmation has expired. The
old label "blank = free" was wrong and has been replaced.

**Found and fixed in the migration.** CareHub saves only `price_kobo`. Without a change, a price entered there after
the migration would have been hidden as "contact the provider", and clearing a fixed price would have failed the
shape check. The provenance trigger now keeps price-only writers working
([data model](HEALTHCARE_DISCOVERY_DATA_MODEL.md#prices)). `matched_services` now carries
`availability_confirmed_at`, so the search card can date a confirmation.

**Files.**

- CareFind: `src/lib/careLabels.js` (the words for availability, price, match, insurance, checks and accessibility),
  `modules/healthcare-discovery/CareSearch.jsx`, `EmergencyHelp.jsx`, `repositories/careSearchRepository.js`,
  `modules/business-profiles-reviews/components/FacilityRecords.jsx`, `repositories/businessProfileRepository.js`
  (`getBookableServices`, `getBusinessServices` with fallback, `getFacilityRecords`), `BusinessProfile.jsx`,
  `modules/marketing/ForProviders.jsx`, `searchIntent.js`, `main.jsx`, `primaryDestinations.js`, `HomeTasks.jsx`,
  `landingContent.js`.
- CareHub: `modules/settings/ServiceCareFields.jsx`, `services/serviceForm.js`, `Settings.jsx`, `repositories/index.js`
  (`getServiceCatalogue`).

**Tests.**

- CareFind:
  - `careLabels.test.js`: 26.
  - `careSearch.test.jsx`: 23 (result cards; page states: idle, results, malformed slug, not switched on, error and
    retry, filtered empty, filters, map; emergency page; records; repository fallbacks; provider page).
  - `BusinessProfile.test.jsx`: 36 (one added: availability and price wording, no "Free").
  - `searchIntent.test.js`: 9.
  - `healthcareAccessFoundation.db.test.js`: 44 (two added for price-only writers, plus the confirmation date in
    search).
  - Full suite 2026-12-20: 431 files, 6134 tests passed, 72 skipped. Lint 0 errors (285 warnings, unchanged).
    Build OK.
- CareHub:
  - `serviceForm.test.js`: 14.
  - `Settings.services.test.jsx`: 4.
  - Full suite: 541 files, 5767 passed. Lint 0 errors (426 warnings, unchanged). Build OK.

**Not built.** Side-by-side comparison of facilities, and a saved-facilities screen (the `saved_facilities` table
exists); a public, private or faith-based ownership filter (registry `ownership` is stored verbatim but not shown);
showing insurance on the search card beyond "has an insurance listing".

## Phases 7 to 12

**Medicines (Phase 7).**

- Stock freshness already existed (A147).
- The medicine page gains "Before you buy". It says CareFind does not check NAFDAC registration and asks the patient
  to check the number on the pack. It links to NAFDAC's public register, the Greenbook (`greenbook.nafdac.gov.ng`).
  The register is linked, never queried, and no product is called "registered". The address could not be opened from
  the build environment; confirm it before release.
- The page also offers the existing medicine request form ("Ask CareFind to find it" when no seller lists it).
- A pharmacist owner's professional badge next to a pharmacy now reads "Owner: Pharmacist". It is not a check of the
  pharmacy's premises; that check is a facility record (`pharmacy_premises`) and appears on the facility page.

**Saved facilities (Phase 8).** "Save" on a facility page; `/care/saved` lists them (sign-in required). Saved
facilities are private (RLS, tested) and read back through the public listing view. Before the migration, Save does
not appear. Appointments (`/appointments`) already existed. Referrals were added later (see "Follow-up" below). Not built: a
combined care history.

**Emergency, pregnancy and long-term conditions (Phase 9).** `/emergency` (Phases 4 to 6). `/care` opens with
searches grouped by need: pregnancy, birth and newborn care; long-term conditions; tests and scans. The wheelchair
filter is on `/care`; accessibility features are shown as the provider's statement. No clinical advice is given
anywhere.

**Languages and low data use (Phase 10).**

- `src/i18n/` holds catalogues for English, Hausa, Yoruba, Igbo and Nigerian Pidgin, with English fallback. The
  lookup returns the language actually used, so an element can set `lang` (WCAG 3.1.2).
- A translation counts only with a named reviewer (`reviewedBy`). The test refuses any committed entry without one.
  No translations were written: unreviewed machine translation of emergency or clinical text is not acceptable.
- The emergency page is the first screen on the catalogue. Other screens still hold their English text inline. A
  language picker was added later (see "Follow-up" below).
- Low data use: results come 20 at a time (at most 50); the map, routes and location load only on request.

**Accessibility (Phase 10).**

- Each new page has one main landmark at every width.
- Filters are toggle buttons with `aria-pressed`. Result counts are announced politely.
- Controls are at least 44px high.
- The browser check found no interactive target under 24px apart from inline links in sentences, which WCAG 2.5.8
  exempts.

**Checks, privacy and claims (Phase 11).**

- Facility checks are specific records (Phases 4 to 6).
- Privacy:
  - location is asked for only on request and used for that search;
  - search rounds coordinates to about 100 m before they leave the browser;
  - routes are computed on the server to CareFind's own stored destination;
  - saved facilities are visible to their owner only;
  - the metrics are counts with no patient detail.
- The About page claimed that reviews "reflect real visits" and that hospitals and laboratories "can set up a
  verified profile". Neither is true (reviews are not tied to visits; only professionals are verified), and both
  are corrected.
- Health content governance for news and posts was added later (see "Follow-up" below).

**Metrics (Phase 12).** `healthcare_access_metrics(p_days)` (migration section 13; the service role only; the admin
action checks the `healthcare_data` permission).

- A **successful healthcare connection** is a CareFind booking that the provider marked arrived, checked in or
  completed.
- Bookings requested, cancellations and call or WhatsApp taps are reported separately and never counted as
  connections: a tap records a press, not a conversation.
- Data quality: listings with a confirmed location; services in the catalogue, confirmed and current, expired,
  priced; current check records; registry records and links.
- The admin Healthcare data screen shows these figures for 7, 30 or 90 days, or says they need the migration.

**Journeys checked in a browser** (production build, phone size, Supabase pointed at an unreachable address; so this
checks routing, states and accessibility, not live data):

- A: a service word on the home page opens `/care?service=…`.
- B: a search with no backend shows the error state with Retry.
- C: the pregnancy and long-term condition links search.
- D: "emergency" on the home page opens `/emergency`, with `tel:112`.
- E: `/for-providers` leads to the claim flow.
- F: `/care/saved` asks for sign-in.
- G: filters go into the URL and set `aria-pressed`.
- H: target sizes.

All passed, with no page errors. Journeys that need live data (a confirmed service found and booked, a visit
recorded and counted) are covered by unit and PGlite tests, plus a rolled-back role check on production after the migration was applied.

**Tests added.**

- `medicineChecks.test.jsx`: 4.
- `savedFacilities.test.jsx`: 7.
- `metricsPanel.test.jsx`: 3.
- `i18n.test.js`: 8.
- `careSearch.test.jsx`: 24 (one added).
- `healthcareAccessFoundation.db.test.js`: 47 (three added for the metrics).
- `healthcareAdmin.test.js`: one added for the metrics action.

Full suite 2026-12-20, after phases 7 to 12: 435 files, 6161 tests passed, 72 skipped. Lint 0 errors (285 warnings,
unchanged). Build OK. CareHub unchanged since its run above.

## Follow-up: comparison, referrals, languages, content governance; Places and Advanced Markers (2026-12-20)

New migration `supabase/migrations/carefind_20270414_referrals_and_health_content.sql`. It was **applied to
production 2026-12-20** on the owner's go-ahead (version 20261220232614). Verified after apply: the stored statements
match the file; `care_referrals` has RLS (own rows) and no anon access; anon has no privileges on `reports` and
authenticated may insert only (reporter_id, post_id, news_id, reason, category); `news_set_content_label` and the
trigger functions are not executable by anon or authenticated; a rolled-back role check confirmed the owner is forced,
future dates and duplicate open article reports are refused, a client cannot set a report's status, update reports or
set a label, another user cannot see a referral; the security advisors raised nothing about the new objects. The
screens' "not switched on yet" fallbacks remain for databases without it. PGlite tests: `src/test/healthcare-access/referralsAndHealthContent.db.test.js`
(19). The data is described in HEALTHCARE_DISCOVERY_DATA_MODEL.md.

**Comparing providers (6.2).** `/care/compare?ids=a,b,c[&service=slug]`, public.
- Choosing: **Compare** on CareFind listings in `/care` (registry records have nothing to compare), then a compare
  bar. Up to three; the choice is kept for this tab only (sessionStorage).
- Rows:
  - type and place;
  - distance, only after the patient shares their location, "in a straight line";
  - the searched service, in the facility page's words;
  - consultation fees in person and online;
  - opening hours;
  - insurance;
  - what has been checked;
  - accessibility (the provider's statement);
  - contact.
- **No score, ranking or "best" marker.** Missing facts say "Not stated". A missing fee is never "free": 39 of 42
  live businesses state no fee. A service the provider does not list reads "Not listed by this provider: call to
  ask", not "not offered".
- Data comes through the facility page's own repository, so there are no new queries or permissions. One failed
  listing loses only its column.
- Files: `lib/facilityComparison.js`, `healthcare-discovery/CompareFacilities.jsx`. Tests: `compareFacilities.test.jsx` (12).

**Referrals (8.3).** `/care/referrals`, sign-in required.
- The patient records:
  - what the referral is for (a catalogue service or text);
  - who referred them (a CareFind listing or a name);
  - the date;
  - a private note.
- Each open referral links to **Find a provider for X** (`/care?service=…`, or a text search).
- Updating a referral records the status, where the patient is going (listing or name) and the outcome.
- The facility page links **Find another provider for X** under any service the provider marked not offered or
  temporarily unavailable. Nothing is suggested where availability is unknown.
- `/care` and `/care/saved` link to the page.
- **Privacy:** private to the patient (RLS). The page says that CareFind does not send it to any provider. This is
  navigation only, as the prompt allows, because CareHub has no consent model for sharing referrals.
- Tests: `referrals.test.jsx` (14), plus the DB tests.

**Language picker (10).** `i18n/LanguageContext.jsx`, `i18n/LanguagePicker.jsx`; shown on `/emergency`, the only
screen whose text is in the catalogue.
- All five languages are offered. Those without reviewed translations are marked "not translated yet", and choosing
  one says the page stays in English. Nothing is machine-translated.
- The choice is kept in this browser (localStorage).
- Each message carries the `lang` it is actually in. `<html lang>` changes only for a fully translated language.
- Tests: `i18n/languagePicker.test.jsx` (5).

**Places autocomplete (3.5) and Advanced Markers (3.1): not adopted in CareFind.**
- While this work was in progress, A159 landed on `main` ("owner direction 2026-12-20"): CareFind's maps, place search
  and routing must be free and open-source. It removed the Google browser key from CareFind, moved maps to Leaflet
  only and place search to Nominatim, which searches on submit with no autocomplete, as Nominatim's usage policy
  requires.
- A Google Places (New) autocomplete was built for `/care`. Its design:
  - session tokens reused for Place Details;
  - Nigeria only, with location bias;
  - three detail fields only;
  - a 300 ms debounce;
  - an ARIA combobox;
  - a plain-text fallback.
  It was removed again in the merge commit so as not to override that direction. It remains in commit c0de113 if a
  paid, optional autocomplete is ever wanted.
- Advanced Markers stay in the shared map engine, where they serve **CareHub**, which still uses Google. With
  `VITE_GOOGLE_MAPS_MAP_ID` set, pins are `AdvancedMarkerElement`s; otherwise classic markers (docs/architecture/Maps.md).
  They were tested with a stand-in only, not with a real Map ID.

**Health content governance (11.3).**

*News labels.* An editor labels an article in the admin News review (`NewsLabelPanel`) as one of:
- news;
- official public health information (source name and https link);
- reviewed by a clinician (a professional CareFind has verified, dated that day);
- sponsored (the sponsor).

The database re-checks each label. A clinician review lapses when the text or images change.

*Readers see.* On the article (`ContentLabel`):
- the source with its link;
- "Reviewed by X (role) on D Month YYYY. The review covers this article as it was then. It is not personal medical
  advice.", linking to the reviewer's profile;
- "Paid for by X. This is advertising, not medical advice or a recommendation from CareFind."

*Promotions.* A post author can mark a post as promoting a product, service or business. It then shows
"Promotion · not medical advice". The author cannot remove the mark; a moderator can.

*Reports*
- Readers can report an article (`ReportArticle`, sign-in required) as well as posts.
- New health categories: dangerous health advice, misleading health claim, hidden advertising. These raise a
  report's moderation priority.
- Moderation groups reports by article. It can dismiss them or open the article in News, where rejecting takes it
  down and keeps its history.
- The Reports list shows the category and the article.

*Access.* Anonymous visitors lose all access to `reports`; they had every privilege before. Signed-in users may insert
only the report columns, with the status forced to pending.

*Tests:*
- DB tests;
- `healthContent.test.js`;
- `newsArticle.test.jsx` (8 added);
- `NewsLabelPanel.test.jsx` (13);
- admin handler tests (15 added to `admin-auth.news.test.js`);
- `priorityScoring.test.js` (5 added);
- `contentRepository.news.test.js` (2 added);
- `PostCard.test.jsx` (1 added).

**Found and fixed on the way**
- The label panel passed an event where the design-system `Input` passes a value: typing in it would have crashed.
  A test caught it.
- A misplaced import in `Profile.jsx` broke three Profile test files. It was caught by the full run and fixed before
  commit.

**Not checked in a browser.** These screens were tested with Testing Library only, not driven in a real browser.

**Full suite after this work:**
- CareFind, before merging A159: 452 files, 6277 tests passed, 72 skipped (the Postgres concurrency suites, as
  before). Lint 0 errors. Build OK.
- CareFind after merging A159: 457 files, 6324 passed, 72 skipped. Lint 0 errors. Build OK.
- CareHub: 541 files, 5770 tests passed. Build OK.


## Entry points for the care pages (2026-12-21)

The care pages were built but could only be reached by typing a service word into the home search, or from
`/emergency`. They now have their own way in:

- Home (`/`): four more task tiles, making twelve (three rows on desktop): **Find a health service** (`/care`),
  **Compare providers** (`/care`, where Compare is ticked on results), **Your referrals** (`/care/referrals`) and
  **Emergency help** (`/emergency`).
- Desktop sidebar: a **Care** section with Find a health service, Saved places (`/care/saved`) and Referrals. Only the
  page you are on is marked (`careActive` in `components/navigation/primaryDestinations.js`).
- Account (`/profile`, the phone's way to personal pages): a "Your care" row with the same three links.
- Discover (`/search`): a line above the tabs, "Need a particular service…? Find a health service and compare providers."

The language picker is on `/emergency` and, since 2026-12-21 at the owner's request, at the foot of the desktop
sidebar (a compact form; hidden when the sidebar is collapsed) and on the Account page under "Your care", for
phones. All three set the same choice. No language has a reviewed
translation yet (0 of 8 messages each), so choosing one says plainly that CareFind stays in English. Content labels show on an article only once an editor sets one;
all live articles are plain news. Tests: `components/navigation/careEntryPoints.test.jsx`, `ForBusiness.test.jsx`.

## Translations: drafts for review (2026-12-21)

The owner asked for Hausa, Yoruba, Igbo and Nigerian Pidgin translations. All eight messages are emergency-safety text,
and the Phase 10 rule is that emergency and clinical text is never shown machine-translated and that every shown
translation names its reviewer. So:

- Complete drafts of all eight messages in all four languages are in `apps/carefind/src/i18n/drafts/`. They are
  machine-assisted and **unreviewed**. The app never imports that folder (`i18n.test.js` checks every source file), so
  nothing changes on screen yet.
- `docs/carefind/TRANSLATION_REVIEW.md` is the review sheet: English beside each draft, what a reviewer checks, a
  column for corrections and how to publish. `node scripts/translation-review-sheet.mjs` regenerates it.
- A language appears once a named reviewer's corrected entries are copied into `src/i18n/messages/<code>.js`.

## Interface text in Hausa, Yoruba, Igbo and Pidgin (2026-12-21)

The owner decided that interface text may be shown before review. Health and safety text still may not.

- Two kinds of message (`src/i18n/index.js`): keys starting `ui.` are interface text (menus, buttons, labels, page
  headings that give no health advice) and may be a plain, unreviewed string; every other key needs `reviewedBy` to
  be shown. `isInterfaceKey` decides; the test refuses anything else without a reviewer, even as a plain string.
- Translated now (59 messages × 4 languages, machine-assisted, unreviewed): the home page (heading, search form, the
  twelve task tiles), the phone's bottom bar, the desktop sidebar (sections, links, Create, Log in), Account's
  "Your care" links, and the language picker's own words.
- Kept in English until reviewed: Emergency help, the home page's emergency note, and the emergency tile's
  description (`safety.*` keys; drafts in `src/i18n/drafts/`).
- Not translated yet (when this section was written): every other screen (search results, facility pages, booking,
  feed, news, account settings), the landing header (Sign in, Sign up, menu) and the desktop header's search box. Their text is still inline English.
- English home-page text is written once in `landingContent.js`; `messages/en.js` reads it from there.
- A language with interface text is "partly translated"; `<html lang>` stays `en` until every message is shown.
- `docs/carefind/TRANSLATION_REVIEW.md` lists both kinds for review (`node scripts/translation-review-sheet.mjs`).
- Checked in a browser (Vite dev server, Chromium): the home page in Hausa and the sidebar in Yoruba render with
  their diacritics and hooked letters; the emergency text stays English with `lang="en"`.

## Search, comparison and facility screens in four languages (2026-12-21)

Interface text on the next screens is in the catalogue: 216 new `ui.*` messages × 4 languages, machine-assisted and
unreviewed, as the owner allowed for interface text.

- Screens: Find a service (`/care`: form, filters, result summary, empty, error and "not switched on" states, the
  compare bar), Compare (`/care/compare`: heading, explanation, table headings, empty and error states), Search
  (`/search`: tabs, search form, Search and Filters buttons, facility-type chips, recent searches, active-filter
  chips, empty and error states, location notice), the medicine filter sheet, facility and product cards, the save
  button, and the facility page's own text (headings, counts, per-facility search, reviews form, map heading).
- Sentences are built from whole fragments (`ui.care.resultsOne` + `forService` + `inPlace` + `order`), not
  word-by-word, so each language can order its own phrases. Hooks that build text list `text` as a dependency, so a
  language switch updates them.
- Kept in English on purpose, because each is a statement a patient may rely on and must be reviewed before it is
  shown in another language (they are marked `lang="en"` where they sit inside translated text):
  - service names and the need groups (clinical terms);
  - availability, price, insurance, registry and verification statements (`careLabels.js`, `FacilityRecords`, the
    comparison's cell values);
  - "Call before you go: availability can change." and every emergency line (112, emergency departments);
  - booking and payment on the facility page (booking card, appointment lookup, payment messages);
  - route summaries, stock statements, sale-type and minimum-quantity labels, and the WhatsApp prefilled message.
- Still not translated (when this section was written): booking, feed, news, appointments, account settings, the
  landing header and the desktop header's search box.
- Tests: the i18n test requires every `ui.*` key in all four catalogues with the same placeholders; new tests render
  `/care` in Hausa and the facility page in Yoruba and check that availability, price and the emergency line stay
  English.
- Checked in a browser (Vite dev server, Chromium, phone size): `/care`, `/care/compare` and `/search` in Hausa and
  `/search` in Yoruba. The facility page could not be checked there (no database behind the dev server); the test
  covers it.

## Appointments, Health News and the feed in four languages (2026-12-26)

Interface text on the next screens is in the catalogue: 232 new `ui.*` messages × 4 languages, machine-assisted and
unreviewed.

- Screens: Appointments (`/appointments`: heading, sections, buttons, empty, loading and error states, the cancel
  dialog's title and buttons), Health News (`/news`: masthead, submissions, queue, empty and error states, "By" and
  "2h ago"), the article page's own text (back links, errors, co-author note, report link and dialog), the news
  engagement row and comments, and the feed's reading side (tabs, search, empty and error states, new-posts pill,
  pull to refresh, create menu, delete and report dialogs) with the post card's actions.
- Counts are whole messages per language (`ui.eng.likeOne` / `likeMany`, "4 likes"), not English words glued on.
- The shared `ConfirmDialog` gained an optional `cancelLabel` (default "Cancel", unchanged for every other caller), so
  a translated dialog has no English button. Cancelling an appointment now offers "Keep appointment" beside
  "Cancel appointment".
- Kept in English on purpose (marked `lang="en"`): an appointment's status, date and type line, payment and refund
  statements, the cancellation deadline, and the cancel dialog's description (what will happen and what is refunded);
  the report reasons (they name health harms) and "If someone is in danger now, call 112"; content labels on stories.
- Not translated because they are not interface text: headlines, stories, posts, comments and bylines stay as their
  writers wrote them. Dates on stories stay in English format; the comment's short "5m" time stays as is.
- Still not translated: the post and news composers (writing tools), booking and payment on the facility page,
  account settings, the landing header and the shared header's search box.
- Tests: Appointments in Hausa (status and refund stay English; dialog buttons translated) and the news list in
  Yoruba (counts translated, story text untouched).
- Checked in a browser (Vite dev server, Chromium, phone size): the feed in Hausa and Igbo, the news list in Pidgin.
  Appointments needs a signed-in user, so its test covers it.

## Booking, the Account page and the headers in four languages (2026-12-26)

Interface text on these screens is in the catalogue: 145 new `ui.*` messages × 4 languages (140 written here, 5 menu
links generated from `NAV_LINKS` in `landingContent.js`), machine-assisted and unreviewed.

- Headers: the landing header (Sign in, Sign up, menu button, the menu's links), the desktop header (search hint,
  notifications, account menu, Profile, Sign out) and the feed's header search box.
- Facility page booking: the form's labels, choices, time slots, empty and loading states, messages, the review
  dialog's headings and buttons, and the "find my bookings by phone" box.
- Account page (`/profile`): the profile header and edit form, counts, story and live-show rows, tabs, empty states,
  the account menu (wallet heading, MedMarket, businesses and positions, saved links), Sign Out and the delete and
  report dialogs.
- Kept in English on purpose (`lang="en"`): everything about money in booking (the fee, the payment choices, "Pay
  Now", the fixed-price and redirect notes, the price in the review dialog), a found booking's status, fee and payment
  line, the paid-subscription price block on the Account page, and report reasons.
- Not translated: names, bios, business names and show titles people wrote. The story composer and live-show editor
  are writing tools and stay English, like the post and news composers.
- Fixed on the way: the feed's two report messages ("Thanks: our team will review this post", "Could not send the
  report") were still English; they now use the catalogue on both the feed and the Account page.
- Still not translated: the post and news composers, the payment and wallet pages, login and sign-up, and business
  tools.
- Tests: the booking form in Hausa (fee stays English), the Account page in Igbo (business names untouched), and the
  landing header in Pidgin.

## Sign in, sign up, password reset and the composers in four languages (2026-12-26)

Interface text on these screens is in the catalogue: 139 new `ui.*` messages × 4 languages (133 written here, 6
trust points generated from `TRUST_POINTS` in `marketplace/trustPoints.js` through an `id`), machine-assisted and
unreviewed.

- Screens: sign in and sign up (`/login`: headings, the email/phone switch, fields, the confirm-your-email step,
  the desktop panel and its trust points, the photo's description), password reset (`/reset-password`), the feed's
  post composer (post types, themes, hints, photo limits, rating, mention list, messages) and the news composer's own
  text (title, fields, the main-image description, contact details, the preview, the editor's note, messages).
- Kept as they come, marked `lang="en"`: messages from the sign-in service (for example "Invalid login
  credentials") and from the server; on the news composer, messages from the shared checks (`articleBlocks.js`,
  `articleContent.js`, `newsImageUpload.js`).
- Not translated: what people write; @-mention category names ("Pharmacists"), because they are inserted into the
  post itself.
- Accessibility on the way: the post composer's text box has a name, and each rating star says what it is ("3 stars")
  and whether it is chosen.
- Still English: the news block editor (`ArticleEditor`) and the co-author picker, the shared article checks, email
  verification, the payment and wallet pages, and business tools.
- Noticed, not changed: the post composer refuses an empty plain post but lets an empty question, review or article
  through. Behaviour is unchanged by this work.
- Tests: sign in in Yoruba (a sign-in service error stays English), the post composer in Hausa and the news composer
  in Pidgin (`src/i18n/composers.lang.test.jsx`).

## News block editor, co-author picker, email verification and the wallet in four languages (2026-12-26)

Interface text on these screens is in the catalogue: 105 new `ui.*` messages × 4 languages, machine-assisted and
unreviewed.

- News block editor (`ArticleEditor`, `ImageBlock`, `DrawingBlock`): the formatting toolbar and highlight colours,
  the Image and Drawing buttons, the link form and its messages, the image card (position, alt text, caption, move,
  replace, remove), the drawing tools, and the hints under the editor.
- Co-author picker (`ContributorPicker`): headings, lead writer and co-author tags, the search box and every search
  message (searching, none found, how many found, limit reached, search failed).
- Email verification (`/verify-email`): the heading, all three results (verified, expired link, missing link) and the
  buttons.
- Wallet (`/wallet`): the heading, balance label, the three tabs, "Choose a package", the history list's loading and
  empty states, and the sign-in prompt.
- Kept in English on purpose (`lang="en"`): everything about money in the wallet. That covers the coin value, the
  packages and their prices, the processing-fee note, each transaction line, the whole withdrawal section (amounts,
  bank details, PIN, one-time code, limits) and payment and withdrawal messages. Messages from the server or the
  image upload are also shown as they come.
- Not translated: drawing labels and captions people write, and member names in the co-author picker.
- Accessibility on the way: the drawing tool's icon-only buttons (undo, redo, delete drawing, edit and delete label,
  cancel) and its text boxes now have names. The wallet's tabs are a named group, and the chosen tab says it is
  pressed.
- Wording kept: "Back to login" on the email-verification and password-reset pages now has its own message,
  `ui.common.backToLogin`, so the English text the existing tests check did not change.
- Still English: the payout account, bank picker, withdrawal PIN and one-time-code panels (money flows), and
  business tools.
- Tests: the editor in Hausa, the co-author picker in Pidgin, the wallet in Yoruba (the frame is translated, a
  package and the coin value stay English) in `src/i18n/editorWallet.lang.test.jsx`, and an expired verification
  link in Igbo in `VerifyEmail.test.jsx`.
