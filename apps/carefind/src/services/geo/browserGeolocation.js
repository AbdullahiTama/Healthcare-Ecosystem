// Browser Geolocation API adapter. The only module that touches navigator.geolocation / navigator.permissions.
// It never asks on its own: hooks/useGeolocation.js calls it only after the patient presses "Use my location" (or
// already did so earlier in this browser session). A position never leaves the browser except as the parameters of a
// search or route the patient asked for; it is not sent to analytics, logs or error reports.

export function geolocationApi() {
  return typeof navigator !== 'undefined' && navigator.geolocation ? navigator.geolocation : null
}

export function isGeolocationSupported() {
  return Boolean(geolocationApi())
}

