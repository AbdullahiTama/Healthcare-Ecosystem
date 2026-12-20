# Google Maps in CareFind (superseded)

**Superseded 2026-12-20 (CODE_AUDIT A159).** CareFind no longer uses or needs any Google Maps API or key. The owner's
direction is that CareFind stays free for every patient, so no essential workflow may depend on a paid per-request
map API. The current design is [CareFind-Geospatial-Services.md](../architecture/CareFind-Geospatial-Services.md).

What changed from the A158 design that this page used to describe:

| A158 (Google) | Now (A159, free and open-source) |
|---|---|
| `VITE_GOOGLE_MAPS_BROWSER_KEY` for Google map display | Not read by CareFind. Maps are Leaflet with a configurable tile provider (OpenStreetMap by default) |
| `GOOGLE_MAPS_ROUTES_API_KEY`; `POST /api/maps/route` called Google's Routes API | Not read. The same endpoint calls CareFind's own OSRM or Valhalla instance (`ROUTING_PROVIDER`, `ROUTING_URL`, `ROUTING_MODES`, non-secret server values). Off until configured |
| Travel time "from Google Maps, with traffic now"; car, motorcycle, public transport, walking | "Calculated by OSRM/Valhalla from OpenStreetMap road data; does not include traffic"; car, motorcycle (Valhalla), walking. Public transport is left to the handoff |
| Route line returned but not drawn | Drawn on the facility's map preview |
| Location started without a prompt when the permission was already granted | Starts only when the patient presses **Use my location**; **Choose a place** is always offered |
| The seller's product form asked for location when it opened, and every product saved the uploader's position | Asks only on a button; only a personal listing gets a map point |

Kept: the destination is still looked up by facility id on the server, with the same rate limit and distance check,
and every facility with a saved location still gets an **Open directions in Google Maps** link. That link is a public
URL (no key, no charge): an optional handoff to a navigation app, built from the facility's validated coordinates only.

CareHub (the provider app) keeps its optional Google display key: [Maps.md](../architecture/Maps.md).
