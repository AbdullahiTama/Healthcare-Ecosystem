// POST /api/maps/route: a road route from the patient's chosen origin to a CareFind facility, calculated by open-source
// routing software (OSRM or Valhalla) over OpenStreetMap roads (docs/architecture/CareFind-Geospatial-Services.md).
// No paid API and no third-party key: the routing instance is CareFind's own, set by non-secret server variables (ROUTING_PROVIDER,
// ROUTING_URL, ROUTING_MODES; src/services/geo/config.js readRoutingConfig), plus one server secret, ROUTING_SECRET,
// sent as the X-Routing-Key header so that only CareFind can use its routing instance.
//
// Rules:
// * Only on request: the browser calls this when the patient asks for travel time, never per card.
// * The destination is a facility CareFind lists (a business or an active registry record), looked up here by id, so
//   the endpoint cannot be used to route anywhere else. The origin is the patient's position or a place they chose.
// * No invented numbers: when there is no calculated route (routing not switched on, a mode the instance does not
//   serve, no road path, a failure), the answer says so and the screen offers the navigation handoff instead.
// * Public demonstration routing servers are refused in production.
// * The origin is never logged or stored.
import { createHash } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { validCoords, haversineMeters } from '../../src/lib/geo.js'
import { readRoutingConfig, TRAVEL_MODES } from '../../src/services/geo/config.js'
import { createRouter } from '../../src/services/geo/routing.js'
import { googleDirectionsUrl } from '../../src/services/geo/navigation.js'

export { TRAVEL_MODES }
const MAX_GEOMETRY_POINTS = 1000
const MAX_STRAIGHT_LINE_M = 1_500_000 // farther than any trip within Nigeria
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Best-effort per-instance limiter: a burst from one address is refused before it reaches the routing instance, which
// CareFind hosts and must protect. Vercel instances do not share memory; the routing host's own limits are the hard
// limit (docs/architecture/CareFind-Geospatial-Services.md).
const WINDOW_MS = 60_000
const MAX_PER_WINDOW = 20
const hits = new Map()
export function allowRequest(key, now = Date.now()) {
  const list = (hits.get(key) || []).filter((t) => now - t < WINDOW_MS)
  if (list.length >= MAX_PER_WINDOW) { hits.set(key, list); return false }
  list.push(now)
  hits.set(key, list)
  if (hits.size > 5000) hits.clear()
  return true
}
export function resetRateLimitForTests() { hits.clear() }

// One router per configuration, kept between requests on the same instance so its route cache is reused. The shared
// secret (ROUTING_SECRET) is read here, on the server only, and handed to the router; the configuration object never
// holds it. The cache key carries a hash of it, so a rotated secret takes effect without keeping the value around.
let cachedRouter = null
let cachedKey = ''
const SECRET_PROBLEMS = {
  secret_missing: 'ROUTING_SECRET is not set; routing stays off in production until it is',
  secret_invalid: 'ROUTING_SECRET must be 32 to 256 header-safe characters (for example: openssl rand -hex 32)',
  secret_needs_https: 'ROUTING_URL must be https:// when ROUTING_SECRET is set',
  secret_not_for_demo: 'ROUTING_SECRET is never sent to a public demonstration server',
}
export function routerFor(env, deps) {
  const config = readRoutingConfig(env)
  const secret = config.auth === 'header' ? String(env.ROUTING_SECRET).trim() : ''
  const key = JSON.stringify(config) + (secret ? createHash('sha256').update(secret).digest('hex') : '')
  if (deps?.fetchImpl) return createRouter(config, { ...deps, secret }) // tests: a fresh router with the stand-in fetch
  if (!cachedRouter || key !== cachedKey) {
    // Told once per configuration, for the operator; the value itself is never logged.
    if (SECRET_PROBLEMS[config.status]) console.warn('[maps/route] routing is off:', SECRET_PROBLEMS[config.status])
    cachedRouter = createRouter(config, { secret })
    cachedKey = key
  }
  return cachedRouter
}
export function resetRouterForTests() { cachedRouter = null; cachedKey = '' }

// A long line is thinned to at most MAX_GEOMETRY_POINTS (first and last kept), enough to draw it on a phone map.
export function thinGeometry(points) {
  if (!Array.isArray(points) || points.length <= MAX_GEOMETRY_POINTS) return points || []
  const step = Math.ceil(points.length / (MAX_GEOMETRY_POINTS - 1))
  const out = points.filter((_, i) => i % step === 0)
  if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1])
  return out
}

const UNAVAILABLE = {
  not_configured: ['not_configured', 'Travel time inside CareFind is not available yet. Open the directions in a navigation app instead.'],
  demo_server_blocked: ['not_configured', 'Travel time inside CareFind is not available yet. Open the directions in a navigation app instead.'],
  // The routing instance refused CareFind's key (a mismatch after a rotation, or nginx misconfigured).
  unauthorized: ['error', 'The route could not be calculated right now.'],
  unsupported_mode: ['unsupported', 'CareFind cannot calculate this way of travelling yet. Open the directions in a navigation app instead.'],
  no_route: ['no_route', 'No route was found for this way of travelling.'],
  timeout: ['unreachable', 'The route could not be calculated right now.'],
  service_error: ['error', 'The route could not be calculated right now.'],
  invalid_response: ['error', 'The route could not be calculated right now.'],
  invalid_coordinates: ['error', 'The route could not be calculated right now.'],
}


async function facilityDestination(db, kind, id) {
  if (kind === 'registry') {
    const { data, error } = await db.from('registry_facilities').select('latitude, longitude, listing_status').eq('id', id).maybeSingle()
    if (error) throw error
    return data && data.listing_status === 'active' ? validCoords(data.latitude, data.longitude) : null
  }
  // The public listing view (CODE_AUDIT A154): only active, listed, not deleted facilities can be routed to.
  const { data, error } = await db.from('carefind_businesses').select('latitude, longitude, status, visible_on_carefind').eq('id', id).maybeSingle()
  if (error) throw error
  return data && data.status === 'active' && data.visible_on_carefind !== false ? validCoords(data.latitude, data.longitude) : null
}

export default async function handler(req, res, { env = process.env, fetchImpl,
  createDb = () => createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY) } = {}) {
  const sub = (req.url || '').split('?')[0].replace(/\/+$/, '').split('/').filter(Boolean).slice(2).join('/')
  if (sub !== 'route') return res.status(404).json({ error: 'Not found' })
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const mode = TRAVEL_MODES.includes(body.mode) ? body.mode : 'DRIVE'
  const origin = validCoords(body.origin?.lat, body.origin?.lng)
  const kind = body.facility?.kind === 'registry' ? 'registry' : 'business'
  const facilityId = body.facility?.id
  if (!origin) return res.status(400).json({ error: 'Choose a starting point first.', code: 'origin_required' })
  if (typeof facilityId !== 'string' || !UUID_RE.test(facilityId)) return res.status(400).json({ error: 'Unknown facility.' })

  const ip = String(req.headers?.['x-real-ip'] || req.headers?.['x-forwarded-for'] || 'unknown').split(',')[0].trim()
  if (!allowRequest(ip)) return res.status(429).json({ error: 'Too many route requests. Wait a minute and try again.', code: 'rate_limited' })

  let destination
  try {
    destination = await facilityDestination(createDb(), kind, facilityId)
  } catch (err) {
    console.error('[maps/route] facility lookup failed:', err?.code || '', String(err?.message || '').slice(0, 120))
    return res.status(500).json({ error: 'Directions are unavailable right now.', code: 'lookup_failed' })
  }
  if (!destination) {
    return res.status(404).json({ error: 'This facility has no confirmed location, so directions cannot be calculated.', code: 'no_destination' })
  }
  const external = googleDirectionsUrl(destination, mode) // optional handoff: a public Maps URL, no key, no charge
  if (haversineMeters(origin.lat, origin.lng, destination.lat, destination.lng) > MAX_STRAIGHT_LINE_M) {
    return res.status(400).json({ error: 'The starting point is too far away for a route.', code: 'too_far', external })
  }

  if (mode === 'TRANSIT') {
    return res.status(200).json({ available: false, reason: 'unsupported', mode, external,
      message: 'Public transport routes are not available in CareFind. Open the directions in a navigation app for public transport.' })
  }

  const result = await routerFor(env, fetchImpl ? { fetchImpl } : undefined).route(origin, destination, { mode })
  if (result.status !== 'ok') {
    if (['timeout', 'service_error', 'invalid_response', 'unauthorized'].includes(result.reason)) {
      console.warn('[maps/route] routing failed:', result.reason) // the reason only, never positions
    }
    const [reason, message] = UNAVAILABLE[result.reason] || UNAVAILABLE.service_error
    return res.status(200).json({ available: false, reason, mode, message, external })
  }
  return res.status(200).json({
    available: true,
    mode,
    route: {
      distanceMeters: Math.round(result.distanceMeters),
      durationSeconds: Math.round(result.durationSeconds),
      geometry: thinGeometry(result.geometry),
      provider: result.provider,
      source: 'openstreetmap',
    },
    external,
    caution: mode === 'WALK' ? 'Walking directions may not show every safe pedestrian path. Check the route as you go.' : null,
  })
}
