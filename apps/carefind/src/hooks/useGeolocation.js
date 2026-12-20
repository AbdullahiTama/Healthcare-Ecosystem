import { useEffect, useSyncExternalStore } from 'react'
import { validCoords, distanceMeters } from '../lib/geo.js'

// The user's position for distances and nearby search (Part C, item 12; docs/architecture/CareFind-Location-and-Distance.md).
//
// ONE shared watcher for the whole app: it starts when the first screen needs the position and stops when the last one
// leaves, so every screen shows the same position and distances update together when the user moves.
//
// * First fix: high accuracy, accepting a fix up to 60 s old. A timeout is retried once with a longer wait and
//   network positioning (GPS can be slow indoors). Then watchPosition keeps the position current.
// * A new position replaces the old one when the user has moved MOVE_THRESHOLD_M or more, or the accuracy improved,
//   so small GPS jitter does not reorder results.
// * Nothing is cached between visits: an old position is a wrong position. The browser remembers the permission,
//   so nobody is asked twice. The position never leaves the browser except as search parameters (never stored).
// * OPT-IN (docs/carefind/GOOGLE_MAPS_INTEGRATION.md, "Location"): opening a screen never shows the browser's location
//   prompt. The watcher starts only after the person chooses "Use my location" (requestLocation, or the hook's
//   request()), or when this site already holds the location permission (Permissions API "granted": no prompt is
//   shown). The choice lasts for this page session only. A seller form that pins a place may pass { ask: true }.
//
// status: 'idle' (not asked) | 'locating' | 'ready' | 'denied' | 'unavailable' (GPS off, no fix) | 'unsupported'

export const MOVE_THRESHOLD_M = 25
const FIRST_FIX = { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
const RETRY_FIX = { enableHighAccuracy: false, timeout: 30000, maximumAge: 120000 }
const WATCH = { enableHighAccuracy: true, timeout: 60000, maximumAge: 30000 }
const LEGACY_CACHE_KEY = 'carefind_user_location' // the old session cache; removed so a stale position is not reused

const PERMISSION_DENIED = 1
const TIMEOUT = 3

const IDLE = Object.freeze({ status: 'idle', coords: null, accuracy: null })
let state = IDLE
const listeners = new Set()
let watchId = null
let run = 0 // bumped on stop/retry so late callbacks from an earlier attempt are ignored
let consented = false // the person chose to share their location in this page session

function geolocation() {
  return typeof navigator !== 'undefined' && navigator.geolocation ? navigator.geolocation : null
}

function setState(next) {
  state = Object.freeze({ ...state, ...next })
  listeners.forEach((l) => l())
}

function log(event, detail) {
  // Status only; never the position itself.
  if (import.meta.env?.DEV) console.info(`[geolocation] ${event}`, detail ?? '')
}

function accept(pos) {
  const c = validCoords(pos?.coords?.latitude, pos?.coords?.longitude)
  if (!c) return false
  const accuracy = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null
  const moved = distanceMeters(state.coords, c)
  const improved = accuracy != null && (state.accuracy == null || accuracy < state.accuracy)
  if (state.status === 'ready' && moved != null && moved < MOVE_THRESHOLD_M && !improved) return true
  setState({ status: 'ready', coords: c, accuracy })
  return true
}

function startWatch(attempt) {
  const geo = geolocation()
  if (!geo || watchId != null || typeof geo.watchPosition !== 'function') return
  watchId = geo.watchPosition(
    (pos) => { if (attempt === run) accept(pos) },
    (err) => {
      if (attempt !== run) return
      // A permission withdrawn while watching hides distances; a passing timeout keeps the last good position.
      if (err?.code === PERMISSION_DENIED) {
        stopWatch()
        setState({ status: 'denied', coords: null, accuracy: null })
        log('denied while watching')
      }
    },
    WATCH,
  )
}

function stopWatch() {
  const geo = geolocation()
  if (watchId != null && geo && typeof geo.clearWatch === 'function') geo.clearWatch(watchId)
  watchId = null
}

function start() {
  const geo = geolocation()
  try { sessionStorage.removeItem(LEGACY_CACHE_KEY) } catch { /* storage unavailable */ }
  if (!geo) {
    setState({ status: 'unsupported', coords: null, accuracy: null })
    log('unsupported')
    return
  }
  const attempt = ++run
  setState({ status: 'locating', coords: null, accuracy: null })

  const onFix = (pos) => {
    if (attempt !== run) return
    if (!accept(pos)) {
      setState({ status: 'unavailable', coords: null, accuracy: null })
      log('invalid position')
      return
    }
    startWatch(attempt)
  }
  const fail = (err) => {
    const status = err?.code === PERMISSION_DENIED ? 'denied' : 'unavailable'
    setState({ status, coords: null, accuracy: null })
    log(status, err?.code)
  }
  geo.getCurrentPosition(onFix, (err) => {
    if (attempt !== run) return
    if (err?.code === TIMEOUT) {
      log('timeout, retrying')
      geo.getCurrentPosition(onFix, (err2) => { if (attempt === run) fail(err2) }, RETRY_FIX)
      return
    }
    fail(err)
  }, FIRST_FIX)
}

function stop() {
  run++
  stopWatch()
  state = IDLE
}

// Starts without asking only when the browser says the permission is already granted. Any failure of the
// Permissions API (absent, or a browser that cannot query geolocation) leaves the status idle: nothing is asked.
function startIfAlreadyAllowed() {
  const perms = typeof navigator !== 'undefined' ? navigator.permissions : null
  if (!perms || typeof perms.query !== 'function') return
  const attempt = run
  Promise.resolve()
    .then(() => perms.query({ name: 'geolocation' }))
    .then((p) => {
      if (p?.state === 'granted' && attempt === run && listeners.size > 0 && state.status === 'idle') start()
    })
    .catch(() => {})
}

function subscribe(listener) {
  listeners.add(listener)
  if (listeners.size === 1 && state.status === 'idle') {
    if (consented) start()
    else startIfAlreadyAllowed()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) stop()
  }
}

const getSnapshot = () => state
const getServerSnapshot = () => IDLE

// The person chose "Use my location": ask the browser now (if a screen is showing distances) and remember the choice
// for this page session.
export function requestLocation() {
  consented = true
  if (listeners.size > 0 && state.status !== 'locating' && state.status !== 'ready') {
    run++
    stopWatch()
    start()
  }
}

// Ask again (after the user allows location or turns GPS on).
export function retryGeolocation() {
  consented = true
  run++
  stopWatch()
  if (listeners.size > 0) start()
}

// Tests only: forget every watcher and listener.
export function resetGeolocationForTests() {
  stop()
  consented = false
  listeners.clear()
}

const ERRORS = { denied: 'denied', unavailable: 'unavailable', unsupported: 'unsupported' }

// { coords, accuracy, status, error, asking, retry, request }. coords is { lat, lng } only when status is 'ready'.
// error ('denied' | 'unavailable' | 'unsupported' | null) and asking keep the earlier return shape working.
// asking: the browser is being asked now (not merely "not asked yet").
export function useGeolocation({ ask = false } = {}) {
  const s = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  useEffect(() => { if (ask) requestLocation() }, [ask])
  return {
    coords: s.status === 'ready' ? s.coords : null,
    accuracy: s.status === 'ready' ? s.accuracy : null,
    status: s.status,
    error: ERRORS[s.status] || null,
    asking: s.status === 'locating',
    retry: retryGeolocation,
    request: requestLocation,
  }
}
