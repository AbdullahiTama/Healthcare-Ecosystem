# CareFind location and distance

2026-12-14. Platform update, Part C (item 12). Status: **plan** (no owner decision needed: every choice below follows
from the requirement).

## Requirement (summary)

**Business coordinates**
- Each business's saved latitude and longitude are stored, read and used as saved.
- They are never replaced by wrong data.
- They reach every CareFind surface.

**The user's position**
- CareFind asks for the device position with permission.
- It handles a denied permission, GPS turned off and an unavailable location service.
- It uses the user's real position for nearby pharmacies, businesses and medicines.

**Distance**
- One reliable method across the platform, shown in kilometres.
- No distance from unrelated coordinates, estimated city locations or default values.
- The same result on every device.
- When a position is missing, a clear message instead of a distance.
- The distance updates when the user moves.

**Scope:** web, Android and iOS. The Android and iOS apps are the installed CareFind web app, so one fix in
`apps/carefind` covers all three.

## Root causes (live data, 2026-12-14)

| # | Cause | Effect | Scale |
|---|---|---|---|
| 1 | **A placeholder of (0, 0) is saved as a location.** CareHub registration writes `lat: parseFloat(x) \|\| 0`. Every screen and the search function accept (0, 0) as a real place (a point at sea, south of Ghana). | Distances are invented: about 800 km from Lagos for a pharmacy in Lagos. | 25 of 41 businesses, including catalogues of 1,493, 715 and 513 listed products |
| 2 | **Two column pairs, written by different screens, read inconsistently.** Registration writes `lat`/`lng`; CareHub Settings writes `latitude`/`longitude`. Some readers prefer one pair, some select only `lat`/`lng` (the shop), and the SEO pages fall back from one to the other. | A correctly saved location is ignored on some screens. | 2 businesses (1,643 and 1,814 products) have correct `latitude`/`longitude` but `lat`/`lng` = (0, 0): right in search, at sea in the shop |
| 3 | **The user's position is coarse, old and never refreshed.** `useGeolocation` asks with `enableHighAccuracy: false` and accepts a 10-minute-old fix. It then keeps that first answer for the whole browser session (sessionStorage). | Phones answering from network location differ by hundreds of metres to kilometres, and moving does not update distances. | Every user |
| 4 | **A failed position fails silently.** On a timeout (8 s, common when GPS is off or indoors) or a refusal, screens show no distance and no reason, with no retry. | "Some mobile devices do not display distances". | Every user without a quick fix |
| 5 | **A product's own coordinates override its business's.** `productCoords` and `search_carefind_products` prefer `products.latitude` over the business. | A stale or wrong copy on a product beats the owner's saved location. | No business product has its own coordinates today (1 personal listing does); latent |
| 6 | **Distance shown in metres under 1 km** ("850m away"). | The requirement asks for kilometres. | Every short distance |

Not a cause: the distance formula.
- Haversine (mean Earth radius 6,371 km) was checked live against PostGIS's ellipsoid distance (`ST_Distance` on
  `geography`), the independent reference: 1.482 vs 1.479 km at 1.5 km, 723.5 vs 720.6 km at 720 km.
  - Corrected during implementation: the error is up to about 0.6%, not 0.5%. Short north-south distances near
    6.5° N read long, because the ellipsoid's north-south radius of curvature there is about 6,337 km, not 6,371 km.
    Measured: 100.1 m vs 99.5 m (0.58%); 10.489 vs 10.435 km Yaba to Ikeja (0.52%); 20.313 vs 20.321 km Yaba to Lekki
    (0.04%); 525.9 vs 525.5 km Lagos to Abuja (0.07%); 835.5 vs 833.6 km Lagos to Kano (0.23%).
  - At most 54 m at 10 km, which is below phone GPS accuracy and the 0.1 km display. Kept: one formula, shared by the
    browser and the database, so every device and the search agree. An ellipsoidal formula in both places is the
    upgrade if more is ever needed.
- The browser and `search_carefind_products` use the same formula with the same radius. The method stays; the inputs
  are fixed.

Found but outside this part: `/business-discovery` and `/business-directory` read a table, `business_directory`, and a
function, `search_nearby_businesses`, that do not exist live. No CareFind screen links to them (CODE_AUDIT A114).

## Plan

### C-a: one valid location per business, kept by the database

Migration `carefind_20270209_business_coordinates`:

1. **Function `valid_coordinates(lat, lng)`:** both present and finite, latitude in −90…90, longitude in −180…180, and
   not (0, 0).
2. **Trigger `businesses_sync_coordinates`** (BEFORE INSERT OR UPDATE):
   - It takes the pair the write changed. `latitude`/`longitude` wins when both changed.
   - It keeps that pair only if valid, else none. It then writes the result to both pairs.
   - Every reader, old or new, so sees the same, real location.
3. **Backfill**, in the same order: a valid `latitude`/`longitude`, else a valid `lat`/`lng`, else none.
   - The 2 pharmacies with correct `latitude`/`longitude` keep it everywhere.
   - The 23 with only (0, 0) get no location rather than an invented one.
4. **`search_carefind_products`:**
   - a business product uses its business's location;
   - only a personal listing uses its own;
   - an invalid pair counts as no location.

### C-b: one source for the user's position (`src/hooks/useGeolocation.js`)

> **Changed 2026-12-20** ([CareFind-Geospatial-Services.md](CareFind-Geospatial-Services.md) §3): the watcher no longer
> starts when a screen opens. It starts only after the patient presses **Use my location** (then resumes on later
> screens in the same tab), and the patient can **choose a place** instead (`status: 'manual'`). The rest of C-b
> (accuracy, retry, 25 m threshold, one shared watch) is unchanged.

One shared watcher for the whole app, started when the first screen needs it and stopped when the last one leaves.

- **First fix:**
  - `enableHighAccuracy: true`, accepting a fix up to 60 s old;
  - after a timeout, one retry with a longer wait;
  - then `watchPosition` keeps it current.
- **Updates:** a new position replaces the old one when the user has moved 25 m or more, or the accuracy improved.
  Distances then update on every screen.
- **No session cache:** an old position is a wrong position. The browser remembers the permission, so nobody is asked
  twice.
- **Status:**
  - `locating`, `ready`, `denied`, `unavailable` (GPS off or no fix), `unsupported`;
  - `accuracy` in metres;
  - `retry()`.
- The hook keeps its current return shape (`coords`, `error`, `asking`), so existing callers keep working.

### C-c: one distance rule (`src/modules/utils/marketplace.js`)

- `coordsFrom` accepts only valid coordinates (C-a's rule): numbers or numeric strings, in range, not (0, 0).
- `productCoords`: the business's location for a business product; its own for a personal listing.
- `formatDistance` is in kilometres:
  - "Under 0.1 km away";
  - one decimal under 10 km ("0.8 km away", "3.4 km away");
  - whole kilometres beyond ("24 km away").
- Every surface uses these: search (products and businesses), "near me" sorting, the medicine page, the business
  profile, the shop cards and sorting, and the SEO pages' map point. `nearbyRanking` uses the same validity rule.
- The shop's seller read adds `latitude`/`longitude`.

### C-d: say why there is no distance

`LocationNotice` appears where distances are shown: search, the medicine page and the business profile.

| Status | Message |
|---|---|
| `locating` | "Finding your location…" |
| `denied` | "Location is off for CareFind, so distances are hidden. Allow location for this site in your browser or phone settings, then try again." Includes a Try again button. |
| `unavailable` | "Your location could not be found. Check that location (GPS) is on, then try again." Includes a Try again button. |
| `unsupported` | "This browser cannot share your location, so distances are hidden." |
| `ready`, accuracy worse than 1 km | "Your location is approximate (within about N km), so distances are estimates." |

It is a polite live region and keyboard reachable. A distance never appears without a valid position on both sides.

### C-e: CareHub writes real locations only

- **Registration** saves no location (null) when none is given, never (0, 0).
- **Settings:**
  - validates the pair before saving:
    - both or neither;
    - in range;
    - not (0, 0);
    - "looks swapped" when the reversed pair would fall in Nigeria and the given one does not;
  - offers **Use my current location**, which fills the pair from the device and shows its accuracy;
  - shows "Not set: CareFind shows no distance to your business" when it is empty.

### Security and privacy

- The user's position stays in the browser. It is sent only as search parameters to `search_carefind_products`, as
  today, and is never stored.
- Business coordinates are already public on CareFind.
- The trigger and function change nothing about who may write `businesses`: the existing guards still run first.

### Tests

- **Unit:**
  - coordinate validity;
  - the km format;
  - `productCoords` precedence;
  - haversine against the PostGIS-measured distances above (independent reference, within 0.6%);
  - the same inputs give the same output (no device dependence).
- **Hook** (with a stand-in for `navigator.geolocation`):
  - permission given, denied, GPS off and timeout, with retry;
  - movement updates and the 25 m threshold;
  - accuracy;
  - one watch shared by two screens, cleared when both leave;
  - unsupported.
- **Components:** each notice on search, the medicine page and the business profile; no distance without a position.
- **CareHub:** Settings validation, "Use my current location", and registration sending null.
- **PGlite:** the trigger (each pair written, both, invalid, (0, 0), insert and update), the backfill (live shapes,
  including the 2 split pharmacies), and the search function's precedence and (0, 0) rejection.
- **Live probe after applying:** no (0, 0) left, the two pairs identical, the 2 pharmacies at their saved location, and
  search distances equal to the browser's for the same points.
- **Mutation checks:** accept (0, 0) again; prefer product coordinates again; restore the session cache.

## As built (2026-12-14, CODE_AUDIT A115)

### Database: `supabase/migrations/carefind_20270209_business_coordinates.sql` (applied live 2026-12-14)

- `valid_coordinates(lat, lng)`, the trigger `businesses_sync_coordinates`, the backfill and `search_carefind_products`
  as planned in C-a.
- PGlite: `apps/carefind/src/test/search/businessCoordinates.db.test.js`, 26 tests.
  - Validity: (0, 0), NaN, infinities, out of range and half pairs are rejected; the equator is not.
  - Backfill: the live shapes, including the split pharmacy.
  - Trigger: registration, Settings, both pairs changed, clearing, a half pair, an unrelated update.
  - Search: a business product is measured from its business, a personal listing from itself, never from (0, 0) or a
    business hidden from guests. Distances equal the browser's formula.
- The existing `nearbyProductSearch.db.test.js` still passes with both migrations applied.

### CareFind

- **`src/lib/geo.js`** (new, dependency-free so the server-rendered pages use it too):
  - `validCoords`, `coordsFrom`, `businessCoords`, `productCoords`, `haversineMeters`, `distanceMeters`, `formatDistance`,
    `distanceLabel`;
  - re-exported from `modules/utils/marketplace.js`, so existing imports keep working.
- **Users of the rule:**
  - `lib/nearbyRanking.js` (ranking), `lib/seo/pages.js` (map point);
  - Search (product and facility distances, "near me" sorting; unknown distances sort last without NaN);
  - the orphaned discovery list's fallback (A114);
  - the shop seller embed now reads `latitude`/`longitude` too.
- **`src/hooks/useGeolocation.js`:** one shared watcher (`useSyncExternalStore`).
  - First fix: high accuracy, at most 60 s old. A timeout is retried once with network positioning and a 30 s wait.
  - Then `watchPosition`. An update is taken when the user has moved 25 m or more, or the accuracy improved.
  - A watch timeout keeps the last position; a withdrawn permission hides it.
  - No cache between visits; the old session cache is removed. The position is never logged.
  - Returns `{ coords, accuracy, status, error, asking, retry }`. The earlier `{ coords, error, asking }` callers are
    unchanged (ProductUpload).
  - Search's query key already rounds the position to about 110 m, so walking refetches at most every ~110 m;
    displayed distances use the exact position.
- **`src/components/LocationNotice.jsx`:**
  - the C-d messages and a Try again button;
  - `role="status"`, `aria-live="polite"`;
  - on Search (not the professionals tab), the medicine page's "Where to buy" and the business profile.
  - The business profile also says "This business has not set its location yet, so no distance is shown." when the
    business has none.

### CareHub

- **`src/lib/businessLocation.js`** (new): `checkBusinessLocation`, which rejects:
  - a half pair;
  - not a number;
  - out of range;
  - (0, 0);
  - a pair that looks swapped (the reversed pair is in Nigeria and the given one is not).
  - It also provides `savedLocationText`.
- **Registration:**
  - sends `null` for no location;
  - an invalid pair shows an alert linked to both fields and blocks Continue.
  - The API already drops null fields; a test now pins that.
- **Settings:**
  - the same check before saving, with an alert linked to the fields;
  - "Use my current location", which fills the pair to 6 decimals (about 0.1 m) and shows the fix's accuracy;
  - "Not set: CareFind shows no distance to your business." when the pair is empty;
  - the old (0, 0) placeholder shows as not set.

### Accuracy of the distance method (correction to the analysis above)

- Haversine against PostGIS geodesic distances, measured on the live database 2026-12-14:

  | Pair | PostGIS | Haversine | Difference |
  |---|---|---|---|
  | Yaba, 100 m north | 99.5 m | 100.1 m | +0.58% |
  | Yaba to Ikeja | 10.435 km | 10.489 km | +0.52% |
  | Yaba to Lekki | 20.321 km | 20.313 km | −0.04% |
  | Lagos to Abuja | 525.5 km | 525.9 km | +0.07% |
  | Lagos to Kano | 833.6 km | 835.5 km | +0.23% |

- These are pinned in `marketplace.test.js` with a 0.6% bound.

### Tests and checks

- New and updated tests:
  - CareFind: `marketplace.test.js` (validity, precedence, km format, reference distances), `useGeolocation.test.jsx`
    (13), `LocationNotice.test.jsx`, the Search and BusinessProfile notice and distance tests, and the PGlite test above;
  - CareHub: `businessLocation.test.js`, `Register.location.test.jsx`, `Settings.location.test.jsx`, and the
    registration API test.
- Mutations, each caught by a failing test:
  - the database accepting (0, 0) again;
  - search preferring product coordinates again;
  - the browser accepting (0, 0);
  - the browser preferring product coordinates;
  - a 10-minute-old first fix;
  - no movement threshold;
  - a watch never stopped;
  - registration sending `|| 0` again;
  - CareHub accepting (0, 0);
  - no swap check.
- Not covered by a screen test: the medicine page (DrugProfile has no test harness). It uses the same tested
  component and rule as Search.

### Release

1. Deploy the apps (they work before and after the migration: the browser already ignores (0, 0) and reads either pair).
2. Apply `carefind_20270209` with the owner's go-ahead, then probe live:
   - no (0, 0) left;
   - the two pairs identical;
   - the 2 pharmacies at their saved location;
   - search distances equal to the browser's.
3. The 23 businesses left with no location are told nothing automatically. Their owners can set it in Settings with
   "Use my current location".

### Applied live (2026-12-14, owner's go-ahead)

- `carefind_20270209_business_coordinates` applied: version 20261214231802.
  - Header correction before applying: 7 businesses (not 9) had a valid location in `lat`/`lng` only.
- **Before:**
  - 41 businesses: 25 at (0, 0), 7 with a valid `lat`/`lng` only, 9 with nothing;
  - the 2 pharmacies with the real place in `latitude`/`longitude` and (0, 0) in `lat`/`lng`;
  - 32 rows where the two pairs disagreed.
- **After:**
  - no (0, 0) left;
  - 0 rows where the pairs disagree;
  - 9 businesses located, 32 with no location;
  - the 2 pharmacies at 6.703859, 3.255545 and 6.709301, 3.216717 in both pairs.
- **Trigger probe** (rolled back):
  - setting `lat`/`lng` to (0, 0) cleared the location;
  - setting `latitude`/`longitude` (Settings) wrote both pairs;
  - setting `lat`/`lng` wrote both pairs;
  - the row was unchanged afterwards.
- **Search as a guest from Yaba** ("para", 200 results):
  - 177 results with a distance, each equal (0 m difference) to the haversine distance from the business's saved location.
  - Nearest 15.3 km (Ikorodu), farthest 734.7 km.
  - The 24 results over 500 km all belong to one business at its real location in Talata Mafara, Zamfara, not a
    placeholder.
- **Owner data to review, not changed:** one business's address says "IKEJA, FCT" while its saved point is in Sango Ota,
  Ogun. Only its owner can say which is right.
