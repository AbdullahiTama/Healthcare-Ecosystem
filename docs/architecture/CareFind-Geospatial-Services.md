# CareFind geospatial services: free and open-source maps, place search, routing and facility data

2026-12-20. Owner direction: CareFind must stay free for every patient. Its healthcare discovery, maps and navigation
must not depend on Google Maps subscriptions or any other mandatory paid per-request API. CODE_AUDIT A159, which
replaces A158's Google Routes endpoint and Google browser key.

## 1. Summary

| Concern | Technology | Adapter (one file each) | Today | Production target |
|---|---|---|---|---|
| Facility registry | Federal Ministry of Health **Health Facility Registry (HFR)** API | `apps/carefind/api/_lib/hfr/` (server only; [HFR_INTEGRATION.md](../carefind/HFR_INTEGRATION.md)) | **Off** until the key and the response format are in place | On, key server-side |
| Interactive maps | **Leaflet** | `packages/design-system/.../mapEngine.js` + `src/services/geo/tiles.js` | Public OSM tiles (pilot volume) | Self-hosted or contracted tiles |
| Map data | **OpenStreetMap** (ODbL) | — (attribution in `config.js`) | Attribution on every map | Same |
| Location | **Browser Geolocation API** | `src/services/geo/browserGeolocation.js`, `src/hooks/useGeolocation.js` | Only after the patient acts; manual choice always offered | Same |
| Geocoding | **Nominatim** | `src/services/geo/geocoder.js` | Public service: submitted searches only, 1 request/s, cached, no bulk | Self-hosted Nominatim |
| Routing | **OSRM** or **Valhalla** | `src/services/geo/routing.js`, called by the server's `POST /api/maps/route` | **Off** (no production dependency on demo servers) | Self-hosted instance |
| Navigation handoff | Google Maps / OpenStreetMap **URLs** (no API, no key) | `src/services/geo/navigation.js` | On | Optional, kept |

No screen names a provider. Screens call the adapters; the adapters read non-secret configuration
(`src/services/geo/config.js`). Moving from public services to self-hosted ones is a configuration change only:
no user interface or patient workflow changes.

Removed requirements: `VITE_GOOGLE_MAPS_BROWSER_KEY` (and its alias `VITE_GOOGLE_MAPS_API_KEY`) and
`GOOGLE_MAPS_ROUTES_API_KEY` are no longer read by CareFind. The route endpoint that A158 built on Google's Routes API
now calls OSRM or Valhalla; its request and answer shape for the browser are the same apart from the provider.
No Google Maps billing is needed for any CareFind workflow. (CareHub, the provider app, still shows Google Maps when
its own optional key is set and OpenStreetMap otherwise: [Maps.md](Maps.md).)

## 2. Configuration

All browser values are **non-secret** service addresses (`VITE_*`, compiled into the page; a change needs a new
deployment). See `apps/carefind/.env.example`.

| Variable | Default | Meaning |
|---|---|---|
| `VITE_MAP_TILE_URL` | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | Tile URL template |
| `VITE_MAP_TILE_ATTRIBUTION` | "© OpenStreetMap contributors" linked to the copyright page | Shown on every map; a provider's own credit is added here, the OSM credit kept |
| `VITE_MAP_TILE_MAX_ZOOM`, `VITE_MAP_TILE_SUBDOMAINS` | 19, none | Tile layer options |
| `VITE_GEOCODER_PROVIDER` | `nominatim` | `none` switches place search off |
| `VITE_GEOCODER_URL` | `https://nominatim.openstreetmap.org` | Any other host is treated as self-hosted: no 1/s spacing, bulk allowed |

Routing is read **on the server** (`readRoutingConfig` in `config.js`, used by `api/_handlers/maps.js`), so it can be
changed in Vercel without a new build. The values are not secret.

| Variable | Default | Meaning |
|---|---|---|
| `ROUTING_PROVIDER` | unset (off) | `osrm` or `valhalla` |
| `ROUTING_URL` | unset | Base URL (http/https) of the routing instance |
| `ROUTING_MODES` | `DRIVE` (OSRM), `DRIVE,TWO_WHEELER,WALK` (Valhalla) | Ways of travelling the instance serves. OSRM profiles: `driving`, `foot` (one OSRM process per profile, and OSRM ignores the profile name in the URL: list `WALK` only when a foot-profile process sits behind a proxy that sends `/route/v1/foot/` to it, or walking gets car routes; [OSRM_SELF_HOSTING.md](../carefind/OSRM_SELF_HOSTING.md) §1, §8). Valhalla costing: `auto`, `motorcycle`, `pedestrian`. Others are dropped |

| `ROUTING_SECRET` | unset | **Secret.** Shared key sent as the `X-Routing-Key` header; the routing server's proxy refuses requests without it. Required in production. 32–256 header-safe characters |

Server-only secrets: `ROUTING_SECRET` (above), and `HFR_API_KEY` (and `HFR_API_BASE_URL`, official host only),
described in [HFR_INTEGRATION.md](../carefind/HFR_INTEGRATION.md).

Routing is refused (and the function log says which setting is wrong, never the key) when, in production, the key is
missing; or, anywhere, when the key is malformed, the URL is not `https://` (plain `http://` to the same machine is
allowed for local testing), or the URL is a public demonstration server. CareFind's routing requests never follow
redirects, so the key cannot be carried to another host.

In production (`VERCEL_ENV=production`, or `NODE_ENV=production` when `VERCEL_ENV` is unset) the server refuses
`router.project-osrm.org` and `valhalla1.openstreetmap.de` even when configured: routing then reports "not available
yet" and patients get the navigation handoff. Preview and development deployments may use them for testing.

## 3. The patient's location

- CareFind **never asks for the device position by itself**. Screens show "Distances are hidden until you share your
  location or choose a place" (or, on a facility page, "Travel time needs a starting point") with two buttons: **Use my location** (calls the Geolocation API, which may show the
  browser's prompt) and **Choose a place**.
- **GPS is never required.** Choose a place offers a place search (sent on submit only) and **Pick a point on the map**
  (Leaflet click). The search is the keyboard-accessible way; the map is the extra way for places search does not know.
- After the patient presses Use my location, other screens in the same browser tab resume without asking again
  (a `sessionStorage` flag, not a position). A refusal clears the flag. A chosen place is kept for the tab
  (`sessionStorage`, the patient's own choice) until they change it, use their location or the tab closes.
- The device position is kept current with one shared watcher, as before ([CareFind-Location-and-Distance.md](CareFind-Location-and-Distance.md) C-b).
- A permission the site already holds does **not** start location by itself (A158 started it; A159 removed that): the
  patient presses the button in each new tab.
- Business products no longer carry the uploader's position: only a personal listing gets a map point, and only one the
  seller chose or shared with a button on the form.
- **Privacy:** the position (device or chosen) goes only to the search function that ranks nearby results (as before)
  and, when the patient presses Show travel time, to CareFind's route endpoint (rounded to about 100 m), which passes
  it to CareFind's own routing instance. It is never sent to analytics, logs, error
  reports, the registry, or the external navigation links (which carry the facility only). Logs carry status words,
  never coordinates.

## 4. Facility registry (HFR)

Built separately (A158) and described in [HFR_INTEGRATION.md](../carefind/HFR_INTEGRATION.md): an admin-run sync from
the official REST API (`https://backend.hfr.fmohconnect.gov.ng/api/v1`, `X-API-Key` header, key server-side only) into
`registry_facilities`, admin-reviewed linking to CareFind businesses, and a public view of active records. It is off
until the key exists and one real response has fixed the field names. This document adds nothing to it beyond the
source rules below.

## 5. Data integrity: which source wins

| Source | Role | Location |
|---|---|---|
| CareHub (`businesses`) | Operational source for participating providers: services, stock, bookings, the owner-saved location | The owner's saved point |
| HFR (`registry_facilities`) | Official registration record. Registration does not confirm that a facility is open or offers a service | The registry's point, unless an admin corrected it (`coordinates_source = 'verified_manual'`, which syncs keep) |
| OpenStreetMap | Geographical context: roads, places, typed addresses | **Never** a facility's location |

- A place search result is labelled `isRegisteredFacility: false` and the picker says "A place in this list is not a
  registered health facility". Facility markers come only from saved CareHub or registry coordinates; CareFind never
  geocodes a facility's address to place it on the map, so an OSM coordinate cannot replace a better one.
- The route endpoint routes only to the location stored for the facility id (a business that is active and listed, or
  an active registry record), whatever the browser sends.
- Services and availability come only from the provider. Missing availability is shown as not confirmed, never as
  available (`lib/stockAvailability.js`, `lib/careLabels.js`).
- Imports (`business-directory/services/importService.js`) do not geocode addresses on the public Nominatim service
  (bulk use is forbidden there): records without coordinates are reported for correction. With a self-hosted geocoder
  they are filled, and coordinates already in the file are never replaced.

## 6. Maps, routing and the navigation handoff

- **Search › Facilities** has a **List / Map** switch. The map draws every result with a saved location; tapping one
  opens a card with **View Details**, **Directions** (handoff) and Call. If no result has a location, the map says so.
- **Business profile › Map and directions** (`FacilityDirections.jsx` with `RouteSummary.jsx`): a map preview of the
  facility (and the patient's starting point when known). **Show travel time** (Car, Motorcycle, Walking) calls
  `POST /api/maps/route` with the rounded starting point and the facility id. The server looks the facility up, checks
  the request (origin required, valid id, 20 requests a minute per address per instance, within 1,500 km), and asks the
  routing instance. The answer is the engine's own figures, shown as "About 25 min · 12 km by road", with "Calculated
  by OSRM from OpenStreetMap road data. It does not include traffic" and the route line drawn on the map. Otherwise the
  panel says "Route unavailable." with the reason: not available yet (no instance, or a demo server in production), a
  way of travelling the instance does not serve, no road route found, or a failure. No travel figure is ever estimated
  or derived from a straight line. The straight-line distances elsewhere ("3.4 km away") are unchanged and are not
  presented as travel distance. Public transport is not offered: no engine CareFind runs has Nigerian transit
  timetables, so the handoff covers it.
- Endpoint answer: `{ available: true, mode, route: { distanceMeters, durationSeconds, geometry: [{lat,lng}] (at most
  1,000 points), provider, source: 'openstreetmap' }, external, caution }` or `{ available: false, reason
  ('not_configured' | 'unsupported' | 'no_route' | 'unreachable' | 'error'), mode, message, external }`.
- **Handoff:** "Open directions in Google Maps" (`https://www.google.com/maps/dir/?api=1&destination=<lat>,<lng>`, with
  `travelmode` when the patient picked one) and "View
  on OpenStreetMap", built only from validated facility coordinates, opened in a new tab, with nothing about the
  patient in the link. This is a public URL scheme: no key, no API charge, and CareFind works without it. A facility
  with no saved location gets no constructed link; its own typed map link, if any, is shown as "Map link provided by
  the facility".
- If a map cannot load or draw, only the map is replaced by a message; the list, profile and links keep working.

## 7. Usage policies the code enforces

| Service | Policy point | How |
|---|---|---|
| OSM tiles (public) | Attribution | Default attribution on every Leaflet map; picker footnote links the copyright page |
| | Valid identification | Browsers send their User-Agent and a Referer: the app's `Referrer-Policy: strict-origin-when-cross-origin` (vercel.json) sends the site's origin to the tile and Nominatim servers |
| | No bulk download, no offline archives | Tiles are fetched only by Leaflet for the visible map; no prefetching, no service-worker tile cache |
| | Low volume | Documented as pilot-only; production sets `VITE_MAP_TILE_URL` |
| Nominatim (public) | Max 1 request/s | One page-wide queue spacing requests ≥ 1.1 s |
| | No autocomplete | Lookups only on form submit; the adapter reports `allowsAutocomplete: false` |
| | Caching | 24 h in-memory cache, 100 entries; reverse lookups rounded to about 10 m |
| | No bulk geocoding | `allowsBulk: false`; imports refuse |
| OSRM/Valhalla demo servers | Development and testing only | Refused by the server in production |
| Own routing instance | Protect it from abuse | Only requests with CareFind's key are routed (nginx, [OSRM_SELF_HOSTING.md](../carefind/OSRM_SELF_HOSTING.md) §7); requests only on a patient's press; destination looked up by id; 20/min per address per instance; only calculated routes cached (10 min, by mode and rounded points) |

## 8. Operating requirements (separate from API subscription costs)

The aim is no mandatory third-party **per-request charges** for the core patient experience. Self-hosting still costs
money and time:

| Component | Needs | Notes |
|---|---|---|
| Tile server (raster or vector) | A server or container with an OSM extract import (Nigeria or West Africa keeps it small), storage for rendered/cached tiles, a CDN in front, periodic data refresh | Alternative: a contracted tile provider whose licence allows this use (cost then becomes a subscription; keep OSM attribution) |
| Nominatim | Database server (PostgreSQL/PostGIS) with the extract imported; RAM and fast disk scale with the area; replication updates | A country extract is far smaller than the planet |
| OSRM or Valhalla | Preprocessing of the same extract per profile (OSRM) or tile build (Valhalla); a service process with the graph in memory (OSRM) | Re-run preprocessing on each data refresh |
| HFR | An authorised key; no hosting | Watch the registry's own rate limits |
| All | Monitoring, uptime alerts, OS and security patching, backups of configuration, a data refresh schedule (for example monthly), bandwidth | One engineer-owner per service |

## 9. Transition path

1. **Now (pilot):** public OSM tiles at low volume, public Nominatim within policy, routing off, navigation handoff on,
   HFR off until the key and documentation arrive.
2. **HFR:** follow "Switching it on" in [HFR_INTEGRATION.md](../carefind/HFR_INTEGRATION.md).
3. **Routing:** deploy OSRM ([OSRM_SELF_HOSTING.md](../carefind/OSRM_SELF_HOSTING.md)) or Valhalla
   ([VALHALLA_SELF_HOSTING.md](../carefind/VALHALLA_SELF_HOSTING.md)) with a Nigeria extract → set `ROUTING_PROVIDER`, `ROUTING_URL` and, if needed,
   `ROUTING_MODES` in Vercel (server variables; no rebuild needed for the function, a redeploy applies them). Show
   travel time then returns figures; nothing else changes. Until then it says travel time is not available yet.
4. **Geocoding:** deploy Nominatim → set `VITE_GEOCODER_URL`. Spacing and the bulk restriction lift automatically.
5. **Tiles:** deploy a tile server or contract a provider → set `VITE_MAP_TILE_URL` and the attribution. Required
   before public traffic grows beyond a pilot.

## 10. Security

- Two secrets, both read only on the server: `HFR_API_KEY` ([HFR_INTEGRATION.md](../carefind/HFR_INTEGRATION.md))
  and `ROUTING_SECRET`. The routing key goes only in the `X-Routing-Key` header, only over HTTPS, only to the
  configured own server; never in a URL, a response or a log, and never to a demonstration server. The configuration
  object that is cached and compared never holds it. No map or place-search value is secret.
- The route endpoint cannot be used to route to arbitrary places: it routes only to a listed facility's stored location,
  rate-limits per address, and returns generic messages (an engine's error text is never returned). Its logs carry the
  failure reason only, never positions.
- The patient's position is rounded before it leaves the browser and goes only to CareFind's own server and routing
  instance; never to analytics, error reports or the external links.
- Popups and labels are built from text nodes (names and addresses are typed by people).
- External links use `rel="noopener noreferrer"`.
- No authentication or permission path changed.

## 11. Tests

- `src/services/geo/__tests__/adapters.test.js`: browser configuration (defaults, self-hosted switch, no Google key, no
  routing in the browser), server routing configuration (off until set, modes per engine, demo servers refused in
  production), geocoder (submitted search, Nigeria restriction, ≥ 1.1 s spacing, cache, short queries, rate-limit and
  failure errors, reverse rounding, bulk policy), routing (OSRM and Valhalla values and lines, profile per mode,
  unsupported mode, no route, server error, timeout, malformed answer, not configured, invalid coordinates, cache of real
  routes only), navigation links.
- `api/_handlers/__tests__/mapsRoute.test.js`: real figures and line from OSRM, Valhalla motorcycle costing, no
  credential sent, destination from the database only, not configured, demo server refused in production, public
  transport and unsupported modes, no route, failures without leaked text or logged positions, walking caution, input
  checks, rate limit, line thinning.
- `src/components/maps/__tests__/leafletEngine.test.js`, `directions.test.jsx`, `maps.test.jsx`, `RouteSummary.test.jsx`;
  `LocationNotice.test.jsx`; `hooks/useGeolocation.test.jsx` (asks nothing until the patient acts, even with a held
  permission; manual places; tab resume; clear); `ProductUpload.location.test.jsx`; `importGeocoding.test.js`.
- **Patient journey** (`src/test/search/patientJourney.geo.test.jsx`): search a facility → Map → select it → View
  Details → Show travel time → handoff link, through the real route handler with the routing instance stood in; with a
  routing instance, before routing exists, and with no route found.
- **Not verified here:** real tiles, Nominatim, OSRM/Valhalla and HFR over the network (the development environment
  cannot reach them), and rendering in a real browser. Check each after deployment: a map shows tiles and attribution;
  a place search returns places; with routing configured, a route returns real figures; the handoff opens navigation.
