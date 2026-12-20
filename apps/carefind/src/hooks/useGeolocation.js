import { useSyncExternalStore } from 'react'
import { validCoords, distanceMeters } from '../lib/geo.js'
import { geolocationApi } from '../services/geo/browserGeolocation.js'

// The user's position for distances and nearby search (Part C, item 12; docs/architecture/CareFind-Location-and-Distance.md).
//
// The device position is requested ONLY after the patient acts (docs/architecture/CareFind-Geospatial-Services.md §3):
// request() is called from a "Use my location" button. GPS is never required: setManual() takes a place the patient
// chose instead (a place search or a point on the map), and every screen works with either or with neither.
// Once the patient has asked in this browser tab, later screens in the same tab resume without asking again
// (sessionStorage flag, not a position); clear() forgets both choices.
//
// ONE shared watcher for the whole app: while the patient has opted in, it runs while any screen needs the position
// and stops when the last one leaves, so every screen shows the same position and distances update together.
//
// * First fix: high accuracy, accepting a fix up to 60 s old. A timeout is retried once with a longer wait and
//   network positioning (GPS can be slow indoors). Then watchPosition keeps the position current.
// * A new position replaces the old one when the user has moved MOVE_THRESHOLD_M or more, or the accuracy improved,
//   so small GPS jitter does not reorder results.
// * Nothing is cached between visits: an old position is a wrong position. The browser remembers the permission,
//   so nobody is asked twice. The position never leaves the browser except as search parameters (never stored).
//
// status: 'idle' (nothing chosen yet) | 'locating' | 'ready' (device) | 'manual' (chosen by the patient) | 'denied'
//         | 'unavailable' (GPS off, no fix) | 'unsupported'

export const MOVE_THRESHOLD_M = 25
const FIRST_FIX = { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
const RETRY_FIX = { enableHighAccuracy: false, timeout: 30000, maximumAge: 120000 }
const WATCH = { enableHighAccuracy: true, timeout: 60000, maximumAge: 30000 }
const LEGACY_CACHE_KEY = 'carefind_user_location' // the old session cache; removed so a stale position is not reused
export const OPT_IN_KEY = 'carefind_location_opt_in' // '1' after the patient pressed "Use my location" in this tab
export const MANUAL_KEY = 'carefind_manual_location' // { lat, lng, label } the patient chose in this tab

const PERMISSION_DENIED = 1
const TIMEOUT = 3

const IDLE = Object.freeze({ status: 'idle', coords: null, accuracy: null, label: null })
let state = IDLE
const listeners = new Set()
let watchId = null
let run = 0 // bumped on stop/retry so late callbacks from an earlier attempt are ignored

const geolocation = geolocationApi

function session(op, key, value) {
  try {
    if (typeof sessionStorage === 'undefined') return null
    if (op === 'get') return sessionStorage.getItem(key)
    if (op === 'set') sessionStorage.setItem(key, value)
    if (op === 'remove') sessionStorage.removeItem(key)
  } catch { /* storage unavailable: the choice lasts for this screen only */ }
  return null
}

function storedManual() {
  try {
    const v = JSON.parse(session('get', MANUAL_KEY) || 'null')
    const c = v && validCoords(v.lat, v.lng)
    return c ? { coords: c, label: typeof v.label === 'string' ? v.label.slice(0, 200) : null } : null
  } catch { return null }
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
  setState({ status: 'ready', coords: c, accuracy, label: null })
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
        session('remove', OPT_IN_KEY)
        setState({ status: 'denied', coords: null, accuracy: null, label: null })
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
    setState({ status: 'unsupported', coords: null, accuracy: null, label: null })
    log('unsupported')
    return
  }
  const attempt = ++run
  setState({ status: 'locating', coords: null, accuracy: null, label: null })

  const onFix = (pos) => {
    if (attempt !== run) return
    if (!accept(pos)) {
      setState({ status: 'unavailable', coords: null, accuracy: null, label: null })
      log('invalid position')
      return
    }
    startWatch(attempt)
  }
  const fail = (err) => {
    const status = err?.code === PERMISSION_DENIED ? 'denied' : 'unavailable'
    if (status === 'denied') session('remove', OPT_IN_KEY)
    setState({ status, coords: null, accuracy: null, label: null })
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

// What a screen opening finds: the place the patient chose, else the device position if they already asked for it in
// this tab, else nothing (idle) until they act.
function resume() {
  try { sessionStorage.removeItem(LEGACY_CACHE_KEY) } catch { /* storage unavailable */ }
  const manual = storedManual()
  if (manual) { setState({ status: 'manual', coords: manual.coords, accuracy: null, label: manual.label }); return }
  if (session('get', OPT_IN_KEY) === '1') start()
}

function subscribe(listener) {
  listeners.add(listener)
  if (listeners.size === 1 && state.status === 'idle') resume()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) stop()
  }
}

const getSnapshot = () => state
const getServerSnapshot = () => IDLE

// "Use my location": the patient's action. Asks the browser (which may show its permission prompt), then keeps the
// position current. Also "Try again" after a refusal or a failed fix. Replaces a place chosen by hand.
export function requestGeolocation() {
  run++
  stopWatch()
  session('remove', MANUAL_KEY)
  session('set', OPT_IN_KEY, '1')
  start()
}
export const retryGeolocation = requestGeolocation
export const requestLocation = requestGeolocation

// A place the patient chose instead of GPS: { lat, lng, label }. Returns false (and changes nothing) when invalid.
export function setManualLocation(place) {
  const c = place && validCoords(place.lat, place.lng)
  if (!c) return false
  run++
  stopWatch()
  session('remove', OPT_IN_KEY)
  const label = typeof place.label === 'string' && place.label.trim() ? place.label.trim().slice(0, 200) : null
  session('set', MANUAL_KEY, JSON.stringify({ lat: c.lat, lng: c.lng, label }))
  setState({ status: 'manual', coords: c, accuracy: null, label })
  log('manual location chosen')
  return true
}

// Forget both choices: no position until the patient acts again.
export function clearLocation() {
  run++
  stopWatch()
  session('remove', OPT_IN_KEY)
  session('remove', MANUAL_KEY)
  setState({ ...IDLE })
}

// Tests only: forget every watcher and listener.
export function resetGeolocationForTests() {
  stop()
  listeners.clear()
}

const ERRORS = { denied: 'denied', unavailable: 'unavailable', unsupported: 'unsupported' }

// { coords, accuracy, status, source, label, error, asking, request, retry, setManual, clear }.
// coords is { lat, lng } when status is 'ready' (device) or 'manual' (chosen); source says which.
// error ('denied' | 'unavailable' | 'unsupported' | null) and asking keep the earlier return shape working.
export function useGeolocation() {
  const s = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  const has = s.status === 'ready' || s.status === 'manual'
  return {
    coords: has ? s.coords : null,
    accuracy: s.status === 'ready' ? s.accuracy : null,
    status: s.status,
    source: s.status === 'ready' ? 'device' : s.status === 'manual' ? 'manual' : null,
    label: s.status === 'manual' ? s.label : null,
    error: ERRORS[s.status] || null,
    asking: s.status === 'locating',
    request: requestGeolocation,
    retry: requestGeolocation,
    setManual: setManualLocation,
    clear: clearLocation,
  }
}
