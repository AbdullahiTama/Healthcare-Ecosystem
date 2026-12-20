# Google Maps in CareFind

What CareFind uses from Google Maps, which key does what, and what happens without each key. Older background:
[docs/architecture/Maps.md](../architecture/Maps.md) (the shared map engine) and
[CareFind-Location-and-Distance.md](../architecture/CareFind-Location-and-Distance.md).

**Status (2026-12-20).** Maps, opt-in location and the travel-time panel are built and tested. Calculating routes inside
CareFind needs `GOOGLE_MAPS_ROUTES_API_KEY` on the server; it has not been tested against Google's live API from here.
Without the key, every facility still gets a working "Open directions in Google Maps" link.

## Keys

| Variable | Where | Restrict it to | Without it |
|---|---|---|---|
| `VITE_GOOGLE_MAPS_BROWSER_KEY` | Browser (public by design) | HTTP referrers of the CareFind sites; Maps JavaScript API only | Maps use OpenStreetMap |
| `GOOGLE_MAPS_ROUTES_API_KEY` | **Server only** (`api/_handlers/maps.js`) | Routes API only; no referrer restriction | The route panel says in-app routes are unavailable and links to Google Maps |

Never give the Routes key a `VITE_` prefix, and never use one key for both. Set a daily quota and a budget alert on
the Routes key in Google Cloud.

## Location (opt-in)

`hooks/useGeolocation.js` no longer shows the browser's location prompt when a screen opens. It starts only when:

- the person chooses **Use my location** (`LocationNotice`, `RouteSummary`), or
- this site already holds the location permission. The Permissions API reports `granted`, which shows no prompt.

The choice lasts for the page session. The position is never stored. It is sent only as search parameters, and to
the route endpoint rounded to about 100 m. The seller form that pins a product's place (`ProductUpload`) still asks
when it opens (`useGeolocation({ ask: true })`), because pinning the place is what that form is for. Before the person
chooses, `LocationNotice` says what the location is used for and that it is not saved.

## Routes: `POST /api/maps/route`

Request: `{ origin: { lat, lng }, facility: { kind: 'business' | 'registry', id }, mode }`, where `mode` is `DRIVE`,
`TWO_WHEELER`, `TRANSIT` or `WALK`.

- **Destination from CareFind's records, never from the browser.** The handler reads the facility's saved
  location by id: a business from `carefind_businesses` (active, listed, not deleted), or an active registry record.
  The key therefore cannot be used to route anywhere else.
- **Google Routes API `computeRoutes`** (`https://routes.googleapis.com/directions/v2:computeRoutes`). The legacy
  Directions API is not used. The key goes in the `X-Goog-Api-Key` header. An explicit field mask is used, never `*`:
  `routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.warnings`. The request uses metric
  units, `en-GB` and region `NG`, and asks for `TRAFFIC_AWARE` routing only for car and motorcycle.
- **Limits.** 20 requests a minute per address (in memory, per server instance), a 10 s timeout, and a refusal when
  the start is more than 1,500 km away.
- **Answers.** `{ available: true, mode, route: { distanceMeters, durationSeconds, polyline, warnings }, external }`,
  or `{ available: false, reason, message, external }`, where `reason` is `not_configured`, `no_route`, `quota`,
  `unsupported`, `error` or `unreachable`. `external` is always a Google Maps directions link. Google's error text and
  the origin are never sent back or logged.
- Walking answers carry a caution that the route may miss safe pedestrian paths.

## The travel-time panel (`components/maps/RouteSummary.jsx`)

On a facility's page, for a facility with a valid saved location:

1. The person picks how they are travelling: car, motorcycle, public transport or walking.
2. They choose **Show travel time**. Without a location, the panel offers **Use my location** first.
3. The panel shows "About 21 min · 12 km", says the figure is from Google Maps (with traffic now, for road vehicles),
   and adds "allow extra time in an emergency".
4. When there is no answer, it shows the reason in words and **Open directions in Google Maps**. It never shows an
   estimated number.

The page's existing **Directions** button stays. It opens the business's own map link, or its saved location in
Google Maps.

## Place suggestions on `/care` (Places API (New))

`src/lib/placesAutocomplete.js` and `src/modules/healthcare-discovery/components/PlaceField.jsx`.

- **Requests.** `AutocompleteSuggestion.fetchAutocompleteSuggestions` through the Maps JavaScript API:
  - with an `AutocompleteSessionToken`;
  - `includedRegionCodes: ['ng']`;
  - biased to the patient's position (50 km) only when they chose to share it;
  - at least three characters, after a 300 ms pause.
- **Session.** The chosen prediction's `toPlace()` carries the token into the one Place Details (New) call
  (`fetchFields`). That call asks for `location`, `formattedAddress` and `addressComponents` only. A new token then
  starts the next session.
- **Loading.** Google loads only once someone types three characters in the field.
- **What a choice does.**
  - It sets the state filter: Google's state name in CareFind's form, so "Lagos State" becomes "Lagos" and the
    Federal Capital Territory becomes "FCT".
  - It adds `at=<lat,lng>`, rounded to about 100 m, and `area=<address>` to the page address. Results are ordered
    by distance from that place, ahead of the device's own position.
  - The map's "Your location" pin stays the device position.
- **Storage.** Nothing from Google is stored. The values live only in the page address and that one search request.
  Suggestions never create or import a facility.
- **Fallback.** With no key, a key without Places API (New), or any failure, the field is the plain text box it was
  before.
- **Accessibility and attribution.** The field is an ARIA combobox (arrows, Enter, Escape). The list shows
  "Suggestions from Google Maps" while it is open.
- **Not verified with a real key.** The tests use a stand-in for the Places library. Before release:
  - enable Places API (New) on the browser key;
  - try a search on the deployed site;
  - check the attribution against Google's current Places policies.
- **Existing limitation, not changed here.** `search_care_facilities` filters typed place text against the
  facility's **state** only. A typed town that is not chosen from the suggestions therefore finds nothing unless
  it is also a state name.

## Advanced Markers

`packages/design-system/src/components/maps/mapEngine.js`.

- **With a Map ID.** When the app has `VITE_GOOGLE_MAPS_MAP_ID`, the map is created with that ID and pins are
  `AdvancedMarkerElement`s from the `marker` library:
  - a DOM circle in the pin's colour;
  - a `title`;
  - `gmpClickable` (focusable and announced as a button) only when the pin opens something;
  - `gmp-click` opens the same popup node.
- **Without one.** Without a Map ID, or if the library fails to load, the classic `Marker` is used, so a missing ID
  never breaks a map.
- **Both apps.** CareFind and CareHub pass the ID through `mapProvider.js`.
- **Not verified with a real Map ID.** The tests use a stand-in.

## Not implemented

- **Drawing the route on a map.** The polyline is returned, but no page has a map beside the travel-time panel yet.

## Cost control

- Routes are calculated only when the person asks, never on page load or for a list.
- One request per choice. Changing the way of travelling makes a new request only after a first answer.
- The field mask asks only for distance, duration, the polyline and warnings. Traffic-aware routing (car and motorcycle)
  may be billed at a higher Routes tier than plain routing: check Google's current price list before setting the quota.

## Files and tests

| File | Tests |
|---|---|
| `apps/carefind/api/_handlers/maps.js` | `api/_handlers/__tests__/mapsRoute.test.js` (12; Google's API is a recorded stand-in) |
| `apps/carefind/src/lib/routeApi.js`, `src/components/maps/RouteSummary.jsx` | `src/components/maps/RouteSummary.test.jsx` (6) |
| `apps/carefind/src/hooks/useGeolocation.js`, `src/components/LocationNotice.jsx` | `useGeolocation.test.jsx` (opt-in cases added), `LocationNotice.test.jsx` |
| `apps/carefind/src/lib/placesAutocomplete.js`, `healthcare-discovery/components/PlaceField.jsx` | `src/test/healthcare-access/placesAutocomplete.test.jsx` (9; Places library stand-in) |
| `packages/design-system/.../mapEngine.js` (Advanced Markers) | `apps/carehub/src/components/maps/__tests__/mapEngine.test.js` (3 added) |
