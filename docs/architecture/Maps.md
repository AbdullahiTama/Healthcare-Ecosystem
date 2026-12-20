# Maps: Leaflet and OpenStreetMap (CareFind); Google Maps with an OpenStreetMap fallback (CareHub)

Last updated 2026-12-20.

- **CareFind (2026-12-20, owner direction):** CareFind must stay free for every patient, so its maps, place search,
  routing and navigation no longer use or need a Google Maps key or any paid per-request API. CareFind maps are
  Leaflet with a configurable tile provider (OpenStreetMap by default). The full design, policies and operating
  requirements are in [CareFind-Geospatial-Services.md](CareFind-Geospatial-Services.md); the rest of this page
  describes the shared engine and CareHub.
- **CareHub (owner decision 2026-11-18, unchanged):** the map display uses Google Maps when CareHub's build has a
  browser key; place data stays on OpenStreetMap services (Overpass, Nominatim).

## What uses it

| Screen | Component |
|---|---|
| CareHub › Field team › Team map | `apps/carehub/src/components/maps/MapView.jsx` (label "Team map") |
| CareHub › Admin › Directory › Map | the same component (label "Directory map") |
| CareFind › Search › Facilities › Map (and business discovery) | `apps/carefind/src/modules/business-discovery/components/ResultsMap.jsx` |
| CareFind › Business profile › Map and directions | `apps/carefind/src/components/maps/FacilityDirections.jsx` |
| CareFind › Choose a place (pick a point on the map) | `apps/carefind/src/components/maps/LocationPicker.jsx` |
| CareFind › Shop order and public tracking | `apps/carefind/src/components/shop/DeliveryTrackingMap.jsx` |

All draw through one engine: `packages/design-system/src/components/maps/mapEngine.js`
(`openMap(element, options)` → `setMarkers`, `fitTo`, `onViewChange`, `setRoute`, `onMapClick`, `destroy`).
`options.tiles` sets the Leaflet tile layer (`url`, `attribution`, `maxZoom`, `subdomains`); it defaults to the public
OpenStreetMap tiles with their attribution. CareFind passes `mapOptions()` from `apps/carefind/src/services/geo/tiles.js`
and never a Google key.

## Choosing the provider (CareHub; CareFind always uses step 2)

1. **Google Maps** (Maps JavaScript API) when the build has `VITE_GOOGLE_MAPS_BROWSER_KEY` (or the alias
   `VITE_GOOGLE_MAPS_API_KEY`). The script is loaded once per page, only when a map is shown.
2. **OpenStreetMap through Leaflet** when there is no key, the script fails or takes over 12 s, or Google rejects the
   key after loading (`gm_authFailure`: site not allowed, API not enabled, billing off). A rejected key switches the
   open maps to OpenStreetMap and redraws the same markers and view; the browser console says why.
3. If the fallback cannot load either, the screen says "The map could not be loaded" and the list beside it keeps
   working.

CareHub reads the key (`apps/carehub/src/components/maps/mapProvider.js`); CareFind's `mapProvider.js` re-exports its
tile configuration and reads no key. The Google loader code remains in the shared engine for CareHub, so it is in
CareFind's bundle as unused code; it runs only when a key is passed, which CareFind never does. Each app hands the engine its own Leaflet loader;
the shared package has no dependencies.

## Rules every map follows

- **Popups are DOM nodes built from text**, never HTML strings: names and addresses are typed by people.
  (`DeliveryTrackingMap` used to interpolate the pickup station's name and the address into HTML; fixed here.)
- Markers are coloured circles on both providers (no image assets).
- Each map has an accessible name (`role="region"`, `aria-label`), a loading state and a failure message.
- Maps that sit inside a scrolling page (delivery tracking) do not capture the mouse wheel: Google uses cooperative
  gestures (two fingers / ctrl + wheel).

## The key (security and cost)

This section applies to CareHub only. CareFind has no Google key.

- A `VITE_` variable is compiled into the page, so the key is **public**. Protect it in Google Cloud: application
  restriction **HTTP referrers** (the production domains of both apps, plus Vercel preview domains if previews should
  show Google), API restriction **Maps JavaScript API** only. No server key exists or is needed for display.
- Each page view that shows a map is a Google map load, billed above Google's monthly free allowance. Set a budget alert.
- Vercel inlines the key at build time: after adding or changing it, redeploy.
- Pins: with `VITE_GOOGLE_MAPS_MAP_ID` set (Google Cloud > Map Management, a JavaScript map; not a secret), the map is
  created with that Map ID and pins are Advanced Markers (`AdvancedMarkerElement`): DOM circles, keyboard-focusable
  and announced as buttons only when they open something. Without a Map ID, or if the `marker` library fails to
  load, the classic `google.maps.Marker` is used (deprecated by Google, still supported). Tested with a stand-in
  only (`mapEngine.test.js`, "Advanced Markers"); not yet seen with a real Map ID.

## Attribution

Google draws its own attribution. Every Leaflet map shows the tile layer's attribution, "© OpenStreetMap contributors"
by default (a tile provider configured for CareFind must keep the OSM credit and add its own). Screens that show
OpenStreetMap **data** (Directory › Map, directory profiles of OSM-sourced listings) keep their ODbL credit whatever
the base map is.

## Not changed

Place data and geocoding (Overpass, Nominatim, `VITE_GOOGLE_PLACES_PROXY`). The directory profile's shared location
link and directions now open Google Maps (no key needed).

## Tests

`apps/carehub/src/components/maps/__tests__/mapEngine.test.js` (provider choice, fallbacks including a rejected key,
Google drawing, popups, fit, view events, script loading and timeout), `MapView.test.jsx`, `popupContent.test.js`;
`apps/carefind/src/components/maps/__tests__/maps.test.jsx` (both CareFind maps, text-only popups, loading and failure).
**Not verified here:** rendering with the production key in a browser (the key is only in Vercel).
