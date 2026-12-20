// Geospatial adapters (docs/architecture/CareFind-Geospatial-Services.md): configuration, geocoding policy (queue,
// one request per second, cache, no bulk on the public service), routing (real values or "unavailable", never a guess),
// navigation links from validated coordinates only.
import { describe, it, expect, vi } from 'vitest'
import { readGeoConfig, readRoutingConfig, PUBLIC_OSM_TILE_URL, PUBLIC_NOMINATIM_URL } from '../config.js'
import { createGeocoder, createNominatimGeocoder, GeocoderError, PUBLIC_MIN_INTERVAL_MS } from '../geocoder.js'
import { createRouter, decodePolyline, formatRouteDistance, formatRouteDuration } from '../routing.js'
import { googleDirectionsUrl, openStreetMapUrl, geoUri } from '../navigation.js'

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

describe('readGeoConfig (browser)', () => {
  it('defaults: OSM tiles with attribution, public Nominatim; no Google key and no routing setting in the browser', () => {
    const c = readGeoConfig({})
    expect(c.tiles).toMatchObject({ url: PUBLIC_OSM_TILE_URL, maxZoom: 19, isPublicOsm: true })
    expect(c.tiles.attribution).toContain('© OpenStreetMap contributors')
    expect(c.geocoder).toMatchObject({ provider: 'nominatim', url: PUBLIC_NOMINATIM_URL, isPublicNominatim: true })
    expect(c).not.toHaveProperty('routing')
    expect(JSON.stringify(c)).not.toMatch(/google/i)
  })

  it('a self-hosted tile server and geocoder are activated by configuration alone', () => {
    const c = readGeoConfig({
      VITE_MAP_TILE_URL: 'https://tiles.carefind.example/{z}/{x}/{y}.png',
      VITE_GEOCODER_URL: 'https://geocode.carefind.example/',
      PROD: true,
    })
    expect(c.tiles).toMatchObject({ url: 'https://tiles.carefind.example/{z}/{x}/{y}.png', isPublicOsm: false })
    expect(c.geocoder).toMatchObject({ url: 'https://geocode.carefind.example', isPublicNominatim: false })
  })
})

const KEY = 'a'.repeat(64)

describe('readRoutingConfig (server)', () => {
  it('is off until a routing instance is configured', () => {
    expect(readRoutingConfig({})).toMatchObject({ provider: 'none', status: 'not_configured', modes: [] })
    expect(readRoutingConfig({ ROUTING_PROVIDER: 'osrm', ROUTING_URL: 'route.example' }).status).toBe('not_configured') // not a URL
    expect(readRoutingConfig({ ROUTING_PROVIDER: 'graphhopper', ROUTING_URL: 'https://g.example' }).status).toBe('not_configured')
  })

  it('a self-hosted OSRM or Valhalla is switched on by configuration alone, with the modes it serves', () => {
    expect(readRoutingConfig({ ROUTING_PROVIDER: 'OSRM', ROUTING_URL: 'https://route.carefind.example/', VERCEL_ENV: 'production', ROUTING_SECRET: KEY }))
      .toMatchObject({ provider: 'osrm', url: 'https://route.carefind.example', status: 'enabled', modes: ['DRIVE'] })
    expect(readRoutingConfig({ ROUTING_PROVIDER: 'valhalla', ROUTING_URL: 'https://v.carefind.example' }).modes).toEqual(['DRIVE', 'TWO_WHEELER', 'WALK'])
    // Modes a provider cannot serve are dropped: OSRM has no motorcycle profile, nobody has TRANSIT.
    expect(readRoutingConfig({ ROUTING_PROVIDER: 'osrm', ROUTING_URL: 'https://r.example', ROUTING_MODES: 'drive, walk, two_wheeler, transit' }).modes)
      .toEqual(['DRIVE', 'WALK'])
  })

  it('the shared secret: required in production, sent only over HTTPS to an own server, never held in the config', () => {
    const own = { ROUTING_PROVIDER: 'osrm', ROUTING_URL: 'https://route.carefind.example' }
    expect(readRoutingConfig({ ...own, VERCEL_ENV: 'production', ROUTING_SECRET: KEY })).toMatchObject({ status: 'enabled', auth: 'header' })
    expect(JSON.stringify(readRoutingConfig({ ...own, ROUTING_SECRET: KEY }))).not.toContain(KEY)
    expect(readRoutingConfig({ ...own, VERCEL_ENV: 'production' })).toMatchObject({ status: 'secret_missing', provider: 'none', url: '' })
    expect(readRoutingConfig({ ...own, VERCEL_ENV: 'preview' })).toMatchObject({ status: 'enabled', auth: 'none' }) // optional outside production
    expect(readRoutingConfig({ ...own, ROUTING_SECRET: 'short' }).status).toBe('secret_invalid')
    expect(readRoutingConfig({ ...own, ROUTING_SECRET: `${'a'.repeat(40)}\r\nX-Evil: 1` }).status).toBe('secret_invalid') // no header injection
    expect(readRoutingConfig({ ...own, ROUTING_URL: 'http://route.carefind.example', ROUTING_SECRET: KEY }).status).toBe('secret_needs_https')
    expect(readRoutingConfig({ ...own, ROUTING_URL: 'http://localhost:5000', ROUTING_SECRET: KEY })).toMatchObject({ status: 'enabled', auth: 'header' })
    expect(readRoutingConfig({ ROUTING_PROVIDER: 'osrm', ROUTING_URL: 'https://router.project-osrm.org', ROUTING_SECRET: KEY }).status).toBe('secret_not_for_demo')
  })

  it('a public demonstration routing server is refused in production, allowed in development and preview', () => {
    const demo = { ROUTING_PROVIDER: 'osrm', ROUTING_URL: 'https://router.project-osrm.org' }
    expect(readRoutingConfig({ ...demo, VERCEL_ENV: 'production' })).toMatchObject({ status: 'demo_server_blocked', provider: 'none', url: '' })
    expect(readRoutingConfig({ ...demo, NODE_ENV: 'production' }).status).toBe('demo_server_blocked')
    expect(readRoutingConfig({ ...demo, VERCEL_ENV: 'preview', NODE_ENV: 'production' })).toMatchObject({ status: 'enabled', isPublicDemo: true })
    expect(readRoutingConfig({ ROUTING_PROVIDER: 'valhalla', ROUTING_URL: 'https://valhalla1.openstreetmap.de', VERCEL_ENV: 'production' }).status)
      .toBe('demo_server_blocked')
  })
})

describe('Nominatim geocoder', () => {
  function setup({ minIntervalMs = PUBLIC_MIN_INTERVAL_MS, body = [] } = {}) {
    let clock = 0
    const waits = []
    const fetchImpl = vi.fn(async () => json(body))
    const g = createNominatimGeocoder({
      baseUrl: PUBLIC_NOMINATIM_URL, fetchImpl, minIntervalMs,
      now: () => clock,
      sleep: async (ms) => { waits.push(ms); clock += ms },
    })
    return { g, fetchImpl, waits, tick: (ms) => { clock += ms } }
  }
  const YABA = { lat: '6.5095', lon: '3.3711', display_name: 'Yaba, Lagos, Nigeria', osm_type: 'relation', osm_id: 1, category: 'boundary', type: 'administrative' }

  it('sends a submitted search restricted to Nigeria and returns places labelled as not facilities', async () => {
    const { g, fetchImpl } = setup({ body: [YABA, { lat: 'x', lon: '3' }] })
    const places = await g.search('  Yaba,   Lagos ')
    const url = new URL(fetchImpl.mock.calls[0][0])
    expect(url.origin + url.pathname).toBe('https://nominatim.openstreetmap.org/search')
    expect(url.searchParams.get('q')).toBe('Yaba, Lagos')
    expect(url.searchParams.get('countrycodes')).toBe('ng')
    expect(url.searchParams.get('format')).toBe('jsonv2')
    expect(places).toEqual([expect.objectContaining({ lat: 6.5095, lng: 3.3711, label: 'Yaba, Lagos, Nigeria', source: 'openstreetmap', isRegisteredFacility: false })])
  })

  it('spaces requests at least one second apart and never sends two at once', async () => {
    const { g, fetchImpl, waits } = setup()
    await Promise.all([g.search('Yaba'), g.search('Ikeja'), g.search('Surulere')])
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(waits).toEqual([PUBLIC_MIN_INTERVAL_MS, PUBLIC_MIN_INTERVAL_MS])
  })

  it('caches answers: the same search (any spacing or case) sends nothing the second time', async () => {
    const { g, fetchImpl } = setup({ body: [YABA] })
    await g.search('Yaba')
    await g.search('  yaba ')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('refuses very short queries (no lookup per keystroke) and reports busy / failed service', async () => {
    const { g, fetchImpl } = setup()
    await expect(g.search('ya')).rejects.toMatchObject({ code: 'invalid_query' })
    expect(fetchImpl).not.toHaveBeenCalled()

    const busy = createNominatimGeocoder({ baseUrl: 'x', minIntervalMs: 0, fetchImpl: async () => json({}, 429) })
    await expect(busy.search('Yaba')).rejects.toMatchObject({ code: 'rate_limited' })
    const down = createNominatimGeocoder({ baseUrl: 'x', minIntervalMs: 0, fetchImpl: async () => { throw new TypeError('network') } })
    await expect(down.search('Yaba')).rejects.toBeInstanceOf(GeocoderError)
  })

  it('reverse lookups are rounded to about 10 m and cached', async () => {
    const fetchImpl = vi.fn(async () => json(YABA))
    const g = createNominatimGeocoder({ baseUrl: 'https://n.example', minIntervalMs: 0, fetchImpl })
    await g.reverse(6.509512, 3.371149)
    await g.reverse(6.509534, 3.371101)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const url = new URL(fetchImpl.mock.calls[0][0])
    expect([url.searchParams.get('lat'), url.searchParams.get('lon')]).toEqual(['6.5095', '3.3711'])
  })

  it('the public service is never available for bulk work; a self-hosted one may be', () => {
    expect(createGeocoder({ provider: 'nominatim', url: PUBLIC_NOMINATIM_URL, isPublicNominatim: true }).policy)
      .toMatchObject({ allowsBulk: false, allowsAutocomplete: false, minIntervalMs: PUBLIC_MIN_INTERVAL_MS })
    expect(createGeocoder({ provider: 'nominatim', url: 'https://geo.example', isPublicNominatim: false }).policy.allowsBulk).toBe(true)
  })

  it('a disabled geocoder says it is not configured', async () => {
    await expect(createGeocoder({ provider: 'none' }).search('Yaba')).rejects.toMatchObject({ code: 'not_configured' })
  })
})

describe('router', () => {
  const FROM = { lat: 6.5095, lng: 3.3711 }
  const TO = { lat: 6.6018, lng: 3.3515 }
  const osrm = (fetchImpl) => createRouter({ status: 'enabled', provider: 'osrm', url: 'https://route.example', modes: ['DRIVE', 'WALK'] }, { fetchImpl })

  it('OSRM: returns the engine’s own distance, duration and line (lng,lat turned into lat,lng)', async () => {
    const fetchImpl = vi.fn(async () => json({ code: 'Ok', routes: [{ distance: 12432.7, duration: 1510.2, geometry: { coordinates: [[3.3711, 6.5095], [3.36, 6.55], [3.3515, 6.6018]] } }] }))
    const r = await osrm(fetchImpl).route(FROM, TO)
    expect(fetchImpl.mock.calls[0][0]).toBe('https://route.example/route/v1/driving/3.3711,6.5095;3.3515,6.6018?overview=simplified&geometries=geojson&alternatives=false&steps=false')
    expect(r).toEqual({ status: 'ok', provider: 'osrm', distanceMeters: 12432.7, durationSeconds: 1510.2, geometry: [FROM, { lat: 6.55, lng: 3.36 }, TO] })
  })

  it('OSRM: no route, a server error, a timeout and a malformed answer are "unavailable" with no numbers', async () => {
    for (const [fetchImpl, reason] of [
      [async () => json({ code: 'NoRoute' }, 400), 'no_route'],
      [async () => json({ code: 'InvalidQuery' }, 400), 'service_error'],
      [async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e }, 'timeout'],
      [async () => json({ code: 'Ok', routes: [{ distance: null, duration: 'soon' }] }), 'invalid_response'],
    ]) {
      const r = await osrm(fetchImpl).route(FROM, TO)
      expect(r).toMatchObject({ status: 'unavailable', reason })
      expect(r.message).toBeTruthy()
      expect(r).not.toHaveProperty('distanceMeters')
      expect(r).not.toHaveProperty('durationSeconds')
    }
  })

  it('Valhalla: posts the two locations and converts kilometres to metres; decodes the six-digit polyline', async () => {
    const shape = encode([[6.5095, 3.3711], [6.6018, 3.3515]])
    const fetchImpl = vi.fn(async () => json({ trip: { summary: { length: 13.104, time: 1622 }, legs: [{ shape }] } }))
    const r = await createRouter({ status: 'enabled', provider: 'valhalla', url: 'https://v.example', modes: ['DRIVE'] }, { fetchImpl }).route(FROM, TO)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://v.example/route')
    expect(JSON.parse(init.body)).toMatchObject({ costing: 'auto', locations: [{ lat: 6.5095, lon: 3.3711 }, { lat: 6.6018, lon: 3.3515 }] })
    expect(r).toMatchObject({ status: 'ok', provider: 'valhalla', distanceMeters: 13104, durationSeconds: 1622 })
    expect(r.geometry).toEqual([FROM, TO])
  })

  it('Valhalla "no path" is no_route', async () => {
    const r = await createRouter({ status: 'enabled', provider: 'valhalla', url: 'https://v.example', modes: ['DRIVE'] }, { fetchImpl: async () => json({ error_code: 442 }, 400) }).route(FROM, TO)
    expect(r).toMatchObject({ status: 'unavailable', reason: 'no_route' })
  })

  it('not configured, or a blocked demo server: unavailable, and nothing is sent', async () => {
    const fetchImpl = vi.fn()
    expect(await createRouter({ status: 'not_configured', provider: 'none' }, { fetchImpl }).route(FROM, TO)).toMatchObject({ status: 'unavailable', reason: 'not_configured' })
    expect(await createRouter({ status: 'demo_server_blocked', provider: 'none' }, { fetchImpl }).route(FROM, TO)).toMatchObject({ status: 'unavailable', reason: 'demo_server_blocked' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('each way of travelling uses its own profile; one the instance does not serve is unsupported, nothing sent', async () => {
    const fetchImpl = vi.fn(async () => json({ code: 'Ok', routes: [{ distance: 900, duration: 700, geometry: { coordinates: [] } }] }))
    const r = osrm(fetchImpl)
    await r.route(FROM, TO, { mode: 'WALK' })
    expect(fetchImpl.mock.calls[0][0]).toContain('/route/v1/foot/')
    expect(await r.route(FROM, TO, { mode: 'TWO_WHEELER' })).toMatchObject({ status: 'unavailable', reason: 'unsupported_mode' })
    expect(await r.route(FROM, TO, { mode: 'TRANSIT' })).toMatchObject({ status: 'unavailable', reason: 'unsupported_mode' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const fetchV = vi.fn(async () => json({ trip: { summary: { length: 1, time: 60 }, legs: [] } }))
    await createRouter({ status: 'enabled', provider: 'valhalla', url: 'https://v.example', modes: ['TWO_WHEELER'] }, { fetchImpl: fetchV }).route(FROM, TO, { mode: 'TWO_WHEELER' })
    expect(JSON.parse(fetchV.mock.calls[0][1].body).costing).toBe('motorcycle')
  })

  it('sends the secret header only when the configuration accepted it, and never follows a redirect', async () => {
    const ok = json({ code: 'Ok', routes: [{ distance: 1, duration: 1, geometry: { coordinates: [] } }] })
    const withKey = vi.fn(async () => ok)
    await createRouter({ status: 'enabled', provider: 'osrm', url: 'https://route.example', modes: ['DRIVE'], auth: 'header' }, { fetchImpl: withKey, secret: KEY }).route(FROM, TO)
    expect(withKey.mock.calls[0][1].headers['X-Routing-Key']).toBe(KEY)
    expect(withKey.mock.calls[0][1].redirect).toBe('error')
    expect(withKey.mock.calls[0][0]).not.toContain(KEY)
    const noAuth = vi.fn(async () => ok)
    await createRouter({ status: 'enabled', provider: 'osrm', url: 'https://route.example', modes: ['DRIVE'], auth: 'none' }, { fetchImpl: noAuth, secret: KEY }).route(FROM, TO)
    expect(noAuth.mock.calls[0][1].headers).not.toHaveProperty('X-Routing-Key')
    const valhalla = vi.fn(async () => json({ trip: { summary: { length: 1, time: 60 }, legs: [] } }))
    await createRouter({ status: 'enabled', provider: 'valhalla', url: 'https://v.example', modes: ['DRIVE'], auth: 'header' }, { fetchImpl: valhalla, secret: KEY }).route(FROM, TO)
    expect(valhalla.mock.calls[0][1].headers['X-Routing-Key']).toBe(KEY)
  })

  it('a refused key is reported as unauthorized, with no numbers', async () => {
    const r = await osrm(async () => json({}, 401)).route(FROM, TO)
    expect(r).toMatchObject({ status: 'unavailable', reason: 'unauthorized' })
    expect(r).not.toHaveProperty('distanceMeters')
  })

  it('invalid or (0, 0) coordinates are refused before any request', async () => {
    const fetchImpl = vi.fn()
    expect(await osrm(fetchImpl).route({ lat: 0, lng: 0 }, TO)).toMatchObject({ status: 'unavailable', reason: 'invalid_coordinates' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('caches calculated routes only', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(json({ code: 'NoRoute' }, 400))
      .mockResolvedValue(json({ code: 'Ok', routes: [{ distance: 100, duration: 20, geometry: { coordinates: [] } }] }))
    const r = osrm(fetchImpl)
    await r.route(FROM, TO)
    await r.route(FROM, TO)
    await r.route(FROM, TO)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('formats real values for reading, and nothing for missing ones', () => {
    expect(formatRouteDistance(12432.7)).toBe('12 km')
    expect(formatRouteDistance(3420)).toBe('3.4 km')
    expect(formatRouteDistance(436)).toBe('440 m')
    expect(formatRouteDuration(1510)).toBe('25 min')
    expect(formatRouteDuration(3900)).toBe('1 h 5 min')
    expect(formatRouteDuration(7200)).toBe('2 h')
    expect(formatRouteDistance(null)).toBeNull()
    expect(formatRouteDuration(NaN)).toBeNull()
  })

  it('decodePolyline rejects a truncated string', () => {
    expect(() => decodePolyline('_', 6)).toThrow()
  })
})

describe('navigation handoff links', () => {
  it('are built from validated coordinates only, with nothing about the patient', () => {
    expect(googleDirectionsUrl({ lat: 6.6018, lng: 3.3515 })).toBe('https://www.google.com/maps/dir/?api=1&destination=6.6018%2C3.3515')
    expect(googleDirectionsUrl({ lat: '6.60181234567', lng: '3.3515' })).toBe('https://www.google.com/maps/dir/?api=1&destination=6.601812%2C3.3515')
    expect(openStreetMapUrl({ lat: 6.6018, lng: 3.3515 })).toBe('https://www.openstreetmap.org/?mlat=6.6018&mlon=3.3515#map=17/6.6018/3.3515')
    expect(geoUri({ lat: 6.6018, lng: 3.3515 }, 'Clinic')).toBe('geo:6.6018,3.3515?q=6.6018,3.3515(Clinic)')
    for (const bad of [null, {}, { lat: 0, lng: 0 }, { lat: 95, lng: 3 }, { lat: 'x', lng: 3 }]) {
      expect(googleDirectionsUrl(bad)).toBeNull()
      expect(openStreetMapUrl(bad)).toBeNull()
    }
  })
})

// Polyline encoder (precision 6) for the Valhalla fixture.
function encode(points) {
  let out = ''
  let pLat = 0
  let pLng = 0
  const enc = (v) => {
    let n = v < 0 ? ~(v << 1) : v << 1
    let s = ''
    while (n >= 0x20) { s += String.fromCharCode((0x20 | (n & 0x1f)) + 63); n >>= 5 }
    return s + String.fromCharCode(n + 63)
  }
  for (const [lat, lng] of points) {
    const a = Math.round(lat * 1e6)
    const b = Math.round(lng * 1e6)
    out += enc(a - pLat) + enc(b - pLng)
    pLat = a
    pLng = b
  }
  return out
}
