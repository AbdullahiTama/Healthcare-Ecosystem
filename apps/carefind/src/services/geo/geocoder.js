// Geocoding adapter: turns a place name a patient typed into map coordinates, and back.
//
// Provider today: Nominatim (OpenStreetMap). The public service at nominatim.openstreetmap.org is used only within its
// acceptable-use policy:
//   - only for a lookup the user asked for (a submitted search, never autocomplete or search-as-you-type);
//   - at most one request per second from this page (requests are queued, never sent in parallel);
//   - results are cached, so asking again for the same place sends nothing;
//   - never for bulk work (imports): `policy.allowsBulk` is false for the public service.
// The browser sends its Referer, which identifies the application as the policy asks. A self-hosted Nominatim is
// activated by setting VITE_GEOCODER_URL; nothing else changes.
//
// A geocoded place is geographical context only. It is never a registered healthcare facility, and its coordinates
// never replace a facility's saved or registry coordinates.
import { validCoords } from '../../lib/geo.js'
import { geoConfig } from './config.js'

export const MIN_QUERY_LENGTH = 3
export const MAX_QUERY_LENGTH = 200
export const PUBLIC_MIN_INTERVAL_MS = 1100 // one request per second, with a margin for clock jitter
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const CACHE_MAX = 100
const TIMEOUT_MS = 10000

export class GeocoderError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'GeocoderError'
    this.code = code // 'not_configured' | 'invalid_query' | 'rate_limited' | 'unavailable'
  }
}

const sleepFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function normalisePlace(item) {
  const coords = validCoords(item?.lat, item?.lon)
  if (!coords) return null
  return {
    lat: coords.lat,
    lng: coords.lng,
    label: String(item.display_name || '').trim() || `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`,
    category: item.category || item.class || null,
    type: item.type || null,
    osmType: item.osm_type || null,
    osmId: item.osm_id ?? null,
    source: 'openstreetmap',
    // Explicit, so no screen can mistake a map search result for a facility listing.
    isRegisteredFacility: false,
  }
}

/**
 * @param {{ baseUrl: string, fetchImpl?: typeof fetch, now?: () => number, sleep?: (ms: number) => Promise<void>,
 *           minIntervalMs?: number, allowsBulk?: boolean, countryCodes?: string, language?: string }} options
 */
export function createNominatimGeocoder({
  baseUrl,
  fetchImpl = (...args) => fetch(...args),
  now = () => Date.now(),
  sleep = sleepFor,
  minIntervalMs = PUBLIC_MIN_INTERVAL_MS,
  allowsBulk = false,
  countryCodes = 'ng',
  language = 'en',
} = {}) {
  const cache = new Map() // key -> { at, value }
  let queue = Promise.resolve()
  let lastSentAt = -Infinity

  function cached(key) {
    const hit = cache.get(key)
    if (!hit) return undefined
    if (now() - hit.at > CACHE_TTL_MS) { cache.delete(key); return undefined }
    cache.delete(key); cache.set(key, hit) // most recently used last
    return hit.value
  }
  function remember(key, value) {
    cache.set(key, { at: now(), value })
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
  }

  // Serialises requests and spaces them at least minIntervalMs apart, across every caller on the page.
  function throttled(task) {
    const run = queue.then(async () => {
      const wait = lastSentAt + minIntervalMs - now()
      if (wait > 0) await sleep(wait)
      lastSentAt = now()
      return task()
    })
    queue = run.catch(() => {})
    return run
  }

  async function request(path, params, { signal } = {}) {
    const url = `${baseUrl}${path}?${new URLSearchParams(params).toString()}`
    return throttled(async () => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
      const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null
      if (signal && controller) signal.addEventListener('abort', () => controller.abort(), { once: true })
      try {
        const res = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal: controller?.signal })
        if (res.status === 429) throw new GeocoderError('rate_limited', 'The place search is busy. Wait a moment and try again.')
        if (!res.ok) throw new GeocoderError('unavailable', 'The place search is not available right now.')
        return await res.json()
      } catch (err) {
        if (err instanceof GeocoderError) throw err
        throw new GeocoderError('unavailable', 'The place search is not available right now.')
      } finally {
        if (timer) clearTimeout(timer)
      }
    })
  }

  return {
    provider: 'nominatim',
    policy: Object.freeze({ allowsBulk, allowsAutocomplete: false, minIntervalMs }),

    /** Places matching a submitted query (at most `limit`), nearest-match first. Never call this per keystroke. */
    async search(query, { limit = 5, signal } = {}) {
      const q = String(query || '').trim().replace(/\s+/g, ' ')
      if (q.length < MIN_QUERY_LENGTH) throw new GeocoderError('invalid_query', `Type at least ${MIN_QUERY_LENGTH} characters.`)
      if (q.length > MAX_QUERY_LENGTH) throw new GeocoderError('invalid_query', 'That search is too long.')
      const n = Math.min(Math.max(1, Number(limit) || 5), 10)
      const key = `s|${q.toLowerCase()}|${n}`
      const hit = cached(key)
      if (hit) return hit
      const params = { q, format: 'jsonv2', limit: String(n), 'accept-language': language }
      if (countryCodes) params.countrycodes = countryCodes
      const data = await request('/search', params, { signal })
      const places = (Array.isArray(data) ? data : []).map(normalisePlace).filter(Boolean)
      remember(key, places)
      return places
    },

    /** The place name at a point, or null. Coordinates are rounded to about 10 m for the request and the cache. */
    async reverse(lat, lng, { signal } = {}) {
      const c = validCoords(lat, lng)
      if (!c) throw new GeocoderError('invalid_query', 'That location is not valid.')
      const la = c.lat.toFixed(4)
      const lo = c.lng.toFixed(4)
      const key = `r|${la}|${lo}`
      const hit = cached(key)
      if (hit !== undefined) return hit
      const data = await request('/reverse', { lat: la, lon: lo, format: 'jsonv2', zoom: '16', 'accept-language': language }, { signal })
      const place = data && !data.error ? normalisePlace(data) : null
      remember(key, place)
      return place
    },
  }
}

function disabledGeocoder() {
  const fail = async () => { throw new GeocoderError('not_configured', 'Place search is not available.') }
  return { provider: 'none', policy: Object.freeze({ allowsBulk: false, allowsAutocomplete: false, minIntervalMs: 0 }), search: fail, reverse: fail }
}

export function createGeocoder(config = geoConfig.geocoder, deps = {}) {
  if (config.provider !== 'nominatim') return disabledGeocoder()
  return createNominatimGeocoder({
    baseUrl: config.url,
    // A self-hosted instance sets its own limits; the public one is held to one request per second and no bulk use.
    minIntervalMs: config.isPublicNominatim ? PUBLIC_MIN_INTERVAL_MS : 0,
    allowsBulk: !config.isPublicNominatim,
    ...deps,
  })
}

// The page-wide geocoder: one queue and one cache for every screen.
export const geocoder = createGeocoder()
