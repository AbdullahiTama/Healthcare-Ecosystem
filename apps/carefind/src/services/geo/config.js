// CareFind geospatial configuration (docs/architecture/CareFind-Geospatial-Services.md).
//
// Every value is a NON-SECRET service address. Map tiles and place search are read at build time (Vite inlines
// VITE_* variables); routing is read on the server (readRoutingConfig), where the route endpoint runs. No paid API key is
// needed for any patient workflow: maps, place lookup and routing use free and open-source software over OpenStreetMap
// data, and each provider can be swapped for a self-hosted instance by changing these values only.
//
// The facility registry (HFR) key is a server secret and is never read here; see api/_lib/hfr (docs/carefind/HFR_INTEGRATION.md).

const env = (typeof import.meta !== 'undefined' && import.meta.env) || {}

// Public OpenStreetMap Foundation tile server: allowed for a compliant low-volume pilot only (valid Referer, no bulk
// downloading, no offline archives, attribution shown). Production sets VITE_MAP_TILE_URL to its own tile server or a
// contracted provider.
export const PUBLIC_OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
export const PUBLIC_NOMINATIM_URL = 'https://nominatim.openstreetmap.org'
// Public routing demonstration servers. Development and testing only: refused by production servers.
export const PUBLIC_DEMO_ROUTING_HOSTS = Object.freeze(['router.project-osrm.org', 'valhalla1.openstreetmap.de'])

export const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright'
export const OSM_ATTRIBUTION_HTML =
  `<a href="${OSM_COPYRIGHT_URL}" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>`

function text(value, fallback = '') {
  const v = typeof value === 'string' ? value.trim() : ''
  return v || fallback
}

function positiveInt(value, fallback) {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : fallback
}

function stripSlash(url) {
  return url.replace(/\/+$/, '')
}

export function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase() } catch { return '' }
}

/**
 * Builds the configuration from an environment object. Exported for tests; the app uses `geoConfig` below.
 * @param {Record<string, any>} e
 */
export function readGeoConfig(e = {}) {
  const production = e.PROD === true || e.MODE === 'production'

  const tileUrl = text(e.VITE_MAP_TILE_URL, PUBLIC_OSM_TILE_URL)
  const tiles = Object.freeze({
    url: tileUrl,
    // Required whenever OSM data or tiles are shown. A provider that adds its own credit puts it here as well.
    attribution: text(e.VITE_MAP_TILE_ATTRIBUTION, OSM_ATTRIBUTION_HTML),
    maxZoom: positiveInt(e.VITE_MAP_TILE_MAX_ZOOM, 19),
    subdomains: text(e.VITE_MAP_TILE_SUBDOMAINS) || undefined,
    isPublicOsm: hostOf(tileUrl) === 'tile.openstreetmap.org',
  })

  const geocoderProvider = text(e.VITE_GEOCODER_PROVIDER, 'nominatim').toLowerCase()
  const geocoderUrl = stripSlash(text(e.VITE_GEOCODER_URL, PUBLIC_NOMINATIM_URL))
  const geocoder = Object.freeze({
    provider: geocoderProvider === 'nominatim' ? 'nominatim' : 'none',
    url: geocoderUrl,
    // The public Nominatim service allows moderate, user-triggered lookups only (1 request per second, no
    // autocomplete, no bulk). A self-hosted instance may lift these limits.
    isPublicNominatim: hostOf(geocoderUrl) === 'nominatim.openstreetmap.org',
  })

  return Object.freeze({ production, tiles, geocoder })
}

export const geoConfig = readGeoConfig(env)

export const TRAVEL_MODES = Object.freeze(['DRIVE', 'TWO_WHEELER', 'WALK', 'TRANSIT'])
// The modes each engine can calculate from OpenStreetMap roads. Public transport needs timetable data that neither
// engine has here, so TRANSIT is never routed (the screen says so and offers the navigation handoff).
const ENGINE_MODES = Object.freeze({ osrm: ['DRIVE', 'WALK'], valhalla: ['DRIVE', 'TWO_WHEELER', 'WALK'] })
// A self-hosted OSRM usually serves one profile (car); Valhalla serves all of its modes from one instance.
const DEFAULT_MODES = Object.freeze({ osrm: ['DRIVE'], valhalla: ['DRIVE', 'TWO_WHEELER', 'WALK'] })

// The header carrying the shared secret between CareFind's server and its own routing instance (the reverse proxy in
// front of OSRM or Valhalla refuses requests without it; docs/carefind/OSRM_SELF_HOSTING.md §7).
export const ROUTING_KEY_HEADER = 'X-Routing-Key'
// 32 to 256 header-safe characters; `openssl rand -hex 32` gives 64.
const SECRET_RE = /^[A-Za-z0-9._~+/=-]{32,256}$/
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/**
 * Routing configuration, read on the SERVER (api/_handlers/maps.js):
 *   ROUTING_PROVIDER  'osrm' | 'valhalla'      (unset: routes off)
 *   ROUTING_URL       base URL of YOUR instance
 *   ROUTING_MODES     optional, comma separated: which of DRIVE, TWO_WHEELER, WALK the instance serves
 *   ROUTING_SECRET    SECRET, server only: sent as the X-Routing-Key header. Required in production.
 * Public demonstration servers are refused in production (VERCEL_ENV or NODE_ENV 'production').
 *
 * The returned object never holds the secret (it is safe to log or compare); it says only whether one is used
 * (`auth: 'header' | 'none'`). The caller reads the value itself and hands it to the router (routerFor in maps.js).
 * A secret is sent only over HTTPS (plain HTTP to this machine is allowed for local testing) and never to a public
 * demonstration server; a configuration that would do either is refused, not quietly downgraded.
 */
export function readRoutingConfig(e = {}) {
  const production = e.VERCEL_ENV === 'production' || (!e.VERCEL_ENV && e.NODE_ENV === 'production')
  const provider = text(e.ROUTING_PROVIDER).toLowerCase()
  const url = stripSlash(text(e.ROUTING_URL))
  const isDemo = PUBLIC_DEMO_ROUTING_HOSTS.includes(hostOf(url))
  let status = 'enabled'
  const secret = typeof e.ROUTING_SECRET === 'string' ? e.ROUTING_SECRET.trim() : ''
  const local = LOCAL_HOSTS.has(hostOf(url))
  if (!ENGINE_MODES[provider] || !/^https?:\/\//.test(url)) status = 'not_configured'
  else if (isDemo && production) status = 'demo_server_blocked'
  else if (secret && !SECRET_RE.test(secret)) status = 'secret_invalid'
  else if (secret && isDemo) status = 'secret_not_for_demo'
  else if (secret && !url.startsWith('https://') && !local) status = 'secret_needs_https'
  else if (!secret && production) status = 'secret_missing'
  const asked = text(e.ROUTING_MODES).toUpperCase().split(',').map((m) => m.trim()).filter(Boolean)
  const modes = status === 'enabled'
    ? (asked.length ? asked.filter((m) => ENGINE_MODES[provider].includes(m)) : DEFAULT_MODES[provider])
    : []
  return Object.freeze({
    provider: status === 'enabled' ? provider : 'none',
    url: status === 'enabled' ? url : '',
    status,
    modes: Object.freeze([...modes]),
    isPublicDemo: isDemo,
    auth: status === 'enabled' && secret ? 'header' : 'none',
  })
}
