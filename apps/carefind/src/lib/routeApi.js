// Client for POST /api/maps/route (api/_handlers/maps.js; docs/architecture/CareFind-Geospatial-Services.md §6). The
// server calculates the route with CareFind's open-source routing instance (OSRM or Valhalla) and looks the destination
// up itself, so only the patient's chosen origin and the facility id are sent. The origin is rounded to about 100 m:
// enough for a route, less precise than the device's fix. It goes to CareFind's own server only, never to analytics.
//
// Public transport is not offered: no open routing engine CareFind runs has Nigerian transit timetables. The
// navigation handoff link covers it.
export const TRAVEL_MODES = [
  { value: 'DRIVE', label: 'Car' },
  { value: 'TWO_WHEELER', label: 'Motorcycle' },
  { value: 'WALK', label: 'Walking' },
]

const round = (n) => Math.round(n * 1000) / 1000

export async function fetchRoute({ origin, facility, mode = 'DRIVE' }, { fetchImpl = fetch } = {}) {
  let res
  try {
    res = await fetchImpl('/api/maps/route', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: { lat: round(origin.lat), lng: round(origin.lng) }, facility, mode }),
    })
  } catch {
    return { available: false, reason: 'offline', message: 'The route could not be requested. Check your connection.' }
  }
  let body = null
  try { body = await res.json() } catch { body = null }
  if (!res.ok) {
    return { available: false, reason: body?.code || 'error', message: body?.error || 'The route could not be calculated right now.', external: body?.external || null }
  }
  return body || { available: false, reason: 'error', message: 'The route could not be calculated right now.' }
}

// 1260 -> "21 min"; 5400 -> "1 h 30 min"
export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return null
  const mins = Math.max(1, Math.round(seconds / 60))
  if (mins < 60) return `${mins} min`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m ? `${h} h ${m} min` : `${h} h`
}

export function formatRouteDistance(meters) {
  if (!Number.isFinite(meters) || meters < 0) return null
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(meters < 10000 ? 1 : 0)} km`
}
