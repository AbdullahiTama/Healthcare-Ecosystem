// Routing adapter: a road route between the patient and a facility, from open-source routing software (OSRM or
// Valhalla) over OpenStreetMap road data.
//
// Rules (docs/architecture/CareFind-Geospatial-Services.md):
//   - Distances and durations are the routing engine's own calculation. Nothing is estimated, defaulted or derived
//     from a straight line; when no calculated route exists the result says so (status 'unavailable').
//   - Which engine and where it runs is server configuration (ROUTING_PROVIDER, ROUTING_URL; config.js
//     readRoutingConfig). Until a self-hosted instance is configured, routing is 'not_configured' and screens offer
//     the external navigation handoff instead.
//   - Public demonstration servers (router.project-osrm.org, valhalla1.openstreetmap.de) are refused in production;
//     they may be set for development and testing only.
//   - Only the travel modes the instance really serves are routed; public transport never is (no timetable data).
//   - Used by POST /api/maps/route (api/_handlers/maps.js), which looks the destination up itself. A route is
//     requested only when the patient asks; the origin goes to the routing server only and is never logged.
import { validCoords } from '../../lib/geo.js'
import { ROUTING_KEY_HEADER } from './config.js'

// Engine profile (OSRM) or costing (Valhalla) for each CareFind travel mode.
const PROFILES = Object.freeze({
  osrm: { DRIVE: 'driving', WALK: 'foot' },
  valhalla: { DRIVE: 'auto', TWO_WHEELER: 'motorcycle', WALK: 'pedestrian' },
})

const TIMEOUT_MS = 12000
const CACHE_TTL_MS = 10 * 60 * 1000
const CACHE_MAX = 50

export const UNAVAILABLE_REASONS = Object.freeze({
  not_configured: 'Routes inside CareFind are not switched on yet.',
  demo_server_blocked: 'Routes inside CareFind are not switched on yet.',
  unsupported_mode: 'CareFind cannot calculate this way of travelling yet.',
  invalid_coordinates: 'A route needs both your location and the facility’s saved location.',
  no_route: 'No road route could be found between these two places.',
  timeout: 'The route service took too long to answer.',
  service_error: 'The route service is not available right now.',
  invalid_response: 'The route service gave an answer CareFind could not use.',
  unauthorized: 'The route service is not available right now.',
})

export function unavailable(reason) {
  return { status: 'unavailable', reason, message: UNAVAILABLE_REASONS[reason] || UNAVAILABLE_REASONS.service_error }
}

function ok(provider, distanceMeters, durationSeconds, geometry) {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0 || !Number.isFinite(durationSeconds) || durationSeconds < 0) {
    return unavailable('invalid_response')
  }
  return { status: 'ok', provider, distanceMeters, durationSeconds, geometry: geometry || [] }
}

// Valhalla encodes shapes as polylines with six decimal places.
export function decodePolyline(str, precision = 6) {
  const factor = 10 ** precision
  const points = []
  let index = 0
  let lat = 0
  let lng = 0
  while (index < str.length) {
    for (const axis of [0, 1]) {
      let result = 0
      let shift = 0
      let byte
      do {
        byte = str.charCodeAt(index++) - 63
        if (Number.isNaN(byte)) throw new Error('malformed polyline') // ran past the end
        result |= (byte & 0x1f) << shift
        shift += 5
      } while (byte >= 0x20)
      const delta = result & 1 ? ~(result >> 1) : result >> 1
      if (axis === 0) lat += delta
      else lng += delta
    }
    points.push({ lat: lat / factor, lng: lng / factor })
  }
  return points
}

async function fetchJson(fetchImpl, url, init) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null
  try {
    // redirect: 'error': a redirect could carry the secret header to another host; the routing URL must be final.
    const res = await fetchImpl(url, { ...init, redirect: 'error', signal: controller?.signal })
    let body = null
    try { body = await res.json() } catch { body = null }
    return { status: res.status, ok: res.ok, body }
  } catch (err) {
    return { error: err?.name === 'AbortError' ? 'timeout' : 'service_error' }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// Request headers for the routing instance. The secret goes only into this header: never into a URL, a log or an
// answer (a failure is reported by reason word only).
function requestHeaders(secret, extra) {
  return secret ? { ...extra, [ROUTING_KEY_HEADER]: secret } : extra
}

export function createOsrmRouter({ baseUrl, fetchImpl = (...a) => fetch(...a), secret = '' }) {
  return {
    provider: 'osrm',
    async route(from, to, profile = 'driving') {
      const coords = `${from.lng},${from.lat};${to.lng},${to.lat}`
      const url = `${baseUrl}/route/v1/${encodeURIComponent(profile)}/${coords}?overview=simplified&geometries=geojson&alternatives=false&steps=false`
      const r = await fetchJson(fetchImpl, url, { headers: requestHeaders(secret, { Accept: 'application/json' }) })
      if (r.error) return unavailable(r.error)
      if (r.status === 401 || r.status === 403) return unavailable('unauthorized')
      const code = r.body?.code
      if (code === 'NoRoute' || code === 'NoSegment') return unavailable('no_route')
      if (!r.ok || code !== 'Ok') return unavailable('service_error')
      const best = r.body.routes?.[0]
      if (!best) return unavailable('no_route')
      const geometry = (best.geometry?.coordinates || [])
        .map(([lng, lat]) => validCoords(lat, lng))
        .filter(Boolean)
      return ok('osrm', Number(best.distance), Number(best.duration), geometry)
    },
  }
}

export function createValhallaRouter({ baseUrl, fetchImpl = (...a) => fetch(...a), secret = '' }) {
  return {
    provider: 'valhalla',
    async route(from, to, profile = 'auto') {
      const body = {
        locations: [{ lat: from.lat, lon: from.lng }, { lat: to.lat, lon: to.lng }],
        costing: profile,
        units: 'kilometers',
        directions_type: 'none',
      }
      const r = await fetchJson(fetchImpl, `${baseUrl}/route`, {
        method: 'POST',
        headers: requestHeaders(secret, { 'Content-Type': 'application/json', Accept: 'application/json' }),
        body: JSON.stringify(body),
      })
      if (r.error) return unavailable(r.error)
      if (r.status === 401 || r.status === 403) return unavailable('unauthorized')
      // 442: no path could be found; 171: no suitable edges near a location.
      if (!r.ok) return unavailable([442, 171, 170].includes(r.body?.error_code) ? 'no_route' : 'service_error')
      const summary = r.body?.trip?.summary
      if (!summary) return unavailable('invalid_response')
      const shape = r.body.trip.legs?.[0]?.shape
      let geometry = []
      try { geometry = shape ? decodePolyline(shape, 6).map((p) => validCoords(p.lat, p.lng)).filter(Boolean) : [] } catch { geometry = [] }
      return ok('valhalla', Number(summary.length) * 1000, Number(summary.time), geometry)
    },
  }
}

/**
 * `route(from, to, { mode })` always resolves (never throws) to
 *   { status: 'ok', provider, distanceMeters, durationSeconds, geometry: [{ lat, lng }] }
 * or { status: 'unavailable', reason, message }.
 * @param {{ status: string, provider: string, url: string, modes: string[] }} config  from readRoutingConfig()
 */
export function createRouter(config, deps = {}) {
  let engine = null
  const { secret = '', ...rest } = deps
  // The secret is used only when the configuration accepted it (HTTPS, own server); otherwise none is sent.
  const engineDeps = { baseUrl: config?.url, ...rest, secret: config?.auth === 'header' ? secret : '' }
  if (config?.status === 'enabled' && config.provider === 'osrm') engine = createOsrmRouter(engineDeps)
  if (config?.status === 'enabled' && config.provider === 'valhalla') engine = createValhallaRouter(engineDeps)
  const modes = engine ? config.modes || [] : []
  const cache = new Map()
  const now = deps.now || (() => Date.now())

  return {
    provider: engine ? engine.provider : 'none',
    status: engine ? 'enabled' : config?.status || 'not_configured',
    modes,
    async route(fromRaw, toRaw, { mode = 'DRIVE' } = {}) {
      if (!engine) return unavailable(config?.status === 'demo_server_blocked' ? 'demo_server_blocked' : 'not_configured')
      const profile = PROFILES[engine.provider][mode]
      if (!profile || !modes.includes(mode)) return unavailable('unsupported_mode')
      const from = fromRaw && validCoords(fromRaw.lat, fromRaw.lng)
      const to = toRaw && validCoords(toRaw.lat, toRaw.lng)
      if (!from || !to) return unavailable('invalid_coordinates')
      const key = [mode, ...[from.lat, from.lng, to.lat, to.lng].map((n) => n.toFixed(5))].join(',')
      const hit = cache.get(key)
      if (hit && now() - hit.at < CACHE_TTL_MS) return hit.value
      let result
      try { result = await engine.route(from, to, profile) } catch { result = unavailable('service_error') }
      // Only calculated routes are cached; a failure is asked again next time.
      if (result.status === 'ok') {
        cache.set(key, { at: now(), value: result })
        while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
      }
      return result
    },
  }
}

// "12.4 km by road" style values for display. Exact figures come from the route; these only round them for reading.
export function formatRouteDistance(meters) {
  if (!Number.isFinite(meters) || meters < 0) return null
  const km = meters / 1000
  if (km < 1) return `${Math.max(10, Math.round(meters / 10) * 10).toLocaleString('en-NG')} m`
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString('en-NG')} km`
}

export function formatRouteDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return null
  const minutes = Math.max(1, Math.round(seconds / 60))
  if (minutes < 60) return `${minutes} min`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m ? `${h} h ${m} min` : `${h} h`
}
