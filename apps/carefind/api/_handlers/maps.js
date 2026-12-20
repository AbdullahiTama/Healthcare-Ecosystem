// POST /api/maps/route: a route from the patient's chosen origin to a CareFind facility, from Google's Routes API
// (computeRoutes), called on the server so the key never reaches the browser (docs/carefind/GOOGLE_MAPS_INTEGRATION.md).
//
// Rules:
// * Only on request: the browser calls this when the patient presses "Get directions", never per card.
// * The destination is a facility CareFind lists (a business or an active registry record), looked up here by id, so
//   the key cannot be used to route anywhere else. The origin is the patient's position or a place they chose.
// * An explicit field mask: distance, duration and the polyline (and step instructions only when asked). No wildcard.
// * No invented numbers: when Google returns no route, the answer says so and the screen offers Google Maps instead.
// * The origin is never logged or stored.
import { createClient } from '@supabase/supabase-js'
import { validCoords, haversineMeters } from '../../src/lib/geo.js'

export const ROUTES_ENDPOINT = 'https://routes.googleapis.com/directions/v2:computeRoutes'
export const TRAVEL_MODES = Object.freeze(['DRIVE', 'WALK', 'TWO_WHEELER', 'TRANSIT'])
const BASE_FIELDS = ['routes.distanceMeters', 'routes.duration', 'routes.polyline.encodedPolyline', 'routes.warnings']
const STEP_FIELDS = ['routes.legs.steps.navigationInstruction.instructions', 'routes.legs.steps.distanceMeters']
const MAX_STRAIGHT_LINE_M = 1_500_000 // farther than any trip within Nigeria
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Best-effort per-instance limiter: a burst from one address is refused before it reaches Google (billing). Vercel
// instances do not share memory, so the Google Cloud quota is the hard limit (see the doc).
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

export function fieldMask({ steps = false } = {}) {
  return (steps ? [...BASE_FIELDS, ...STEP_FIELDS] : BASE_FIELDS).join(',')
}

export function buildRouteRequest(origin, destination, mode) {
  const point = (c) => ({ location: { latLng: { latitude: c.lat, longitude: c.lng } } })
  const body = { origin: point(origin), destination: point(destination), travelMode: mode, units: 'METRIC', languageCode: 'en-GB', regionCode: 'NG' }
  // Traffic-aware routing exists for road vehicles only.
  if (mode === 'DRIVE' || mode === 'TWO_WHEELER') body.routingPreference = 'TRAFFIC_AWARE'
  return body
}

// "1234s" -> 1234 (Routes API durations are protobuf Duration strings).
export function durationSeconds(value) {
  const m = /^(\d+(?:\.\d+)?)s$/.exec(String(value || ''))
  return m ? Math.round(Number(m[1])) : null
}

export function parseRouteResponse(json, { steps = false } = {}) {
  const route = Array.isArray(json?.routes) ? json.routes[0] : null
  const distance = Number(route?.distanceMeters)
  const duration = durationSeconds(route?.duration)
  if (!route || !Number.isFinite(distance) || duration == null) return null
  const out = {
    distanceMeters: distance,
    durationSeconds: duration,
    polyline: typeof route.polyline?.encodedPolyline === 'string' ? route.polyline.encodedPolyline : null,
    warnings: Array.isArray(route.warnings) ? route.warnings.filter((w) => typeof w === 'string').slice(0, 5) : [],
  }
  if (steps) {
    out.steps = (route.legs || []).flatMap((leg) => leg.steps || [])
      .map((s) => ({ instruction: String(s.navigationInstruction?.instructions || '').slice(0, 300), distanceMeters: Number(s.distanceMeters) || null }))
      .filter((s) => s.instruction)
      .slice(0, 200)
  }
  return out
}

export function googleMapsDirectionsUrl(destination, mode) {
  const travel = { DRIVE: 'driving', WALK: 'walking', TWO_WHEELER: 'driving', TRANSIT: 'transit' }[mode] || 'driving'
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${destination.lat},${destination.lng}`)}&travelmode=${travel}`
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

export default async function handler(req, res, { env = process.env, fetchImpl = globalThis.fetch,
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
  const external = googleMapsDirectionsUrl(destination, mode)
  if (haversineMeters(origin.lat, origin.lng, destination.lat, destination.lng) > MAX_STRAIGHT_LINE_M) {
    return res.status(400).json({ error: 'The starting point is too far away for a route.', code: 'too_far', external })
  }

  const key = typeof env.GOOGLE_MAPS_ROUTES_API_KEY === 'string' ? env.GOOGLE_MAPS_ROUTES_API_KEY.trim() : ''
  if (!key) {
    return res.status(200).json({ available: false, reason: 'not_configured',
      message: 'In-app route calculation is not available. Open the directions in Google Maps instead.', external })
  }

  const steps = body.steps === true
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10000)
  let response
  try {
    response = await fetchImpl(ROUTES_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': fieldMask({ steps }) },
      body: JSON.stringify(buildRouteRequest(origin, destination, mode)),
      signal: controller.signal,
    })
  } catch (err) {
    clearTimeout(timer)
    console.warn('[maps/route] Routes API unreachable:', err?.name || 'error')
    return res.status(200).json({ available: false, reason: 'unreachable', message: 'The route could not be calculated right now.', external })
  }
  clearTimeout(timer)

  let json = null
  try { json = await response.json() } catch { json = null }
  if (!response.ok) {
    // Status only: Google's error text can name the key's restrictions.
    console.error('[maps/route] Routes API answered', response.status, json?.error?.status || '')
    const reason = response.status === 429 ? 'quota' : response.status === 400 ? 'unsupported' : 'error'
    return res.status(200).json({ available: false, reason, message: reason === 'unsupported'
      ? 'This kind of route is not available for this trip.' : 'The route could not be calculated right now.', external })
  }
  const route = parseRouteResponse(json, { steps })
  if (!route) {
    return res.status(200).json({ available: false, reason: 'no_route', mode,
      message: mode === 'TRANSIT' ? 'No public transport route was found for this trip.' : 'No route was found for this way of travelling.', external })
  }
  return res.status(200).json({ available: true, mode, route, external,
    caution: mode === 'WALK' ? 'Walking directions may not show every safe pedestrian path. Check the route as you go.' : null })
}
