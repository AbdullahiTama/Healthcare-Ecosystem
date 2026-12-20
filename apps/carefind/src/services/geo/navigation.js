// External navigation handoff: links that open a facility in another app for turn-by-turn directions.
//
// This is an optional handoff, not a dependency: the URLs are public "Maps URLs" that need no API key and incur no
// API charge, and CareFind works fully without them. They are built only from validated facility coordinates
// (lib/geo.js validCoords), never from a geocoded guess or a typed address. The patient's own position is NOT put in
// the link: the navigation app uses the device's location itself, so CareFind shares nothing about the patient.
import { validCoords } from '../../lib/geo.js'

const fixed = (n) => Number(n.toFixed(6))

const GOOGLE_TRAVEL_MODES = { DRIVE: 'driving', TWO_WHEELER: 'driving', WALK: 'walking', TRANSIT: 'transit' }

/**
 * Google Maps directions to the facility, or null when its coordinates are not valid. `mode` (DRIVE, TWO_WHEELER,
 * WALK, TRANSIT) pre-selects the way of travelling; without it Google chooses.
 */
export function googleDirectionsUrl(destination, mode) {
  const c = destination && validCoords(destination.lat, destination.lng)
  if (!c) return null
  const travel = GOOGLE_TRAVEL_MODES[mode]
  return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(`${fixed(c.lat)},${fixed(c.lng)}`)
    + (travel ? `&travelmode=${travel}` : '')
}

/** The facility's point on openstreetmap.org, or null. */
export function openStreetMapUrl(destination, zoom = 17) {
  const c = destination && validCoords(destination.lat, destination.lng)
  if (!c) return null
  const la = fixed(c.lat)
  const lo = fixed(c.lng)
  return `https://www.openstreetmap.org/?mlat=${la}&mlon=${lo}#map=${zoom}/${la}/${lo}`
}

/** A geo: URI, which phones hand to whichever map app the patient has installed. */
export function geoUri(destination, label) {
  const c = destination && validCoords(destination.lat, destination.lng)
  if (!c) return null
  const q = `${fixed(c.lat)},${fixed(c.lng)}` + (label ? `(${encodeURIComponent(String(label).slice(0, 80))})` : '')
  return `geo:${fixed(c.lat)},${fixed(c.lng)}?q=${q}`
}
