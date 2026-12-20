// POST /api/maps/route. The routing engine (OSRM or Valhalla) is replaced by a recorded stand-in (TEST FIXTURE): these
// tests prove the request we build and how answers are handled, not that a live routing instance works.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import handler, { resetRateLimitForTests, resetRouterForTests, thinGeometry } from '../maps.js'

const ID = '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c'
const ORIGIN = { lat: 6.5095, lng: 3.3711 }
const DEST = { latitude: 6.6018, longitude: 3.3515, status: 'active', visible_on_carefind: true }
const OSRM = { ROUTING_PROVIDER: 'osrm', ROUTING_URL: 'https://routing.carefind.example' }
const VALHALLA = { ROUTING_PROVIDER: 'valhalla', ROUTING_URL: 'https://valhalla.carefind.example' }
const res = () => { const r = { statusCode: null, body: null }; r.status = (c) => { r.statusCode = c; return r }; r.json = (b) => { r.body = b; return r }; return r }
const dbWith = (row) => () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }) })
const call = async (body, { env = OSRM, fetchImpl, row = DEST, url = '/api/maps/route' } = {}) => {
  const r = res()
  await handler({ method: 'POST', url, headers: { 'x-real-ip': '1.2.3.4' }, body }, r, { env, fetchImpl, createDb: dbWith(row) })
  return r
}
const good = { origin: ORIGIN, facility: { kind: 'business', id: ID }, mode: 'DRIVE' }
const osrmOk = () => vi.fn().mockResolvedValue({
  ok: true, status: 200,
  json: async () => ({ code: 'Ok', routes: [{ distance: 12345.6, duration: 1260.4, geometry: { type: 'LineString', coordinates: [[3.3711, 6.5095], [3.3515, 6.6018]] } }] }),
})

beforeEach(() => { resetRateLimitForTests(); resetRouterForTests() })

describe('POST /api/maps/route', () => {
  it('returns the distance and time OSRM calculated, with the line to draw', async () => {
    const fetchImpl = osrmOk()
    const r = await call(good, { fetchImpl })
    expect(r.statusCode).toBe(200)
    expect(r.body).toMatchObject({
      available: true, mode: 'DRIVE',
      route: { distanceMeters: 12346, durationSeconds: 1260, provider: 'osrm', source: 'openstreetmap' },
    })
    expect(r.body.route.geometry).toEqual([{ lat: 6.5095, lng: 3.3711 }, { lat: 6.6018, lng: 3.3515 }])
    expect(fetchImpl.mock.calls[0][0]).toMatch(/^https:\/\/routing\.carefind\.example\/route\/v1\/driving\/3\.3711,6\.5095;3\.3515,6\.6018\?/)
  })
  it('sends no API key or other credential to the routing instance', async () => {
    const fetchImpl = osrmOk()
    await call(good, { fetchImpl })
    const init = fetchImpl.mock.calls[0][1] || {}
    expect(JSON.stringify(init.headers || {})).not.toMatch(/key|authorization/i)
  })
  it('routes only to the facility\'s stored location, whatever the browser sends', async () => {
    const fetchImpl = osrmOk()
    await call({ ...good, destination: { lat: 1, lng: 1 } }, { fetchImpl })
    expect(fetchImpl.mock.calls[0][0]).toContain(';3.3515,6.6018?')
  })
  it('without a routing instance: no invented route, the navigation handoff instead', async () => {
    const fetchImpl = vi.fn()
    const r = await call(good, { env: {}, fetchImpl })
    expect(r.body).toMatchObject({ available: false, reason: 'not_configured' })
    expect(r.body.external).toMatch(/^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=6\.6018%2C3\.3515/)
    expect(r.body.route).toBeUndefined()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('sends the shared secret as X-Routing-Key, and never returns or logs it', async () => {
    const KEY = 'k'.repeat(64)
    const fetchImpl = osrmOk()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = await call(good, { env: { ...OSRM, ROUTING_SECRET: KEY, VERCEL_ENV: 'production' }, fetchImpl })
    expect(r.body.available).toBe(true)
    expect(fetchImpl.mock.calls[0][1].headers['X-Routing-Key']).toBe(KEY)
    expect(JSON.stringify(r.body)).not.toContain(KEY)
    expect(JSON.stringify(warn.mock.calls)).not.toContain(KEY)
    warn.mockRestore()
  })
  it('in production without the secret: routing stays off, nothing is sent', async () => {
    const fetchImpl = vi.fn()
    const r = await call(good, { env: { ...OSRM, VERCEL_ENV: 'production' }, fetchImpl })
    expect(r.body).toMatchObject({ available: false, reason: 'not_configured' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('a key the routing server refuses is a generic failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({}) })
    const r = await call(good, { env: { ...OSRM, ROUTING_SECRET: 'k'.repeat(64) }, fetchImpl })
    expect(r.body).toMatchObject({ available: false, reason: 'error' })
    expect(warn).toHaveBeenCalledWith('[maps/route] routing failed:', 'unauthorized')
    warn.mockRestore()
  })
  it('refuses a public demonstration server in production', async () => {
    const fetchImpl = vi.fn()
    const env = { ROUTING_PROVIDER: 'osrm', ROUTING_URL: 'https://router.project-osrm.org', VERCEL_ENV: 'production' }
    const r = await call(good, { env, fetchImpl })
    expect(r.body).toMatchObject({ available: false, reason: 'not_configured' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('says public transport is not calculated, without asking the engine', async () => {
    const fetchImpl = vi.fn()
    const r = await call({ ...good, mode: 'TRANSIT' }, { fetchImpl })
    expect(r.body).toMatchObject({ available: false, reason: 'unsupported' })
    expect(r.body.message).toMatch(/[Pp]ublic transport/)
    expect(r.body.external).toContain('travelmode=transit')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('says a mode the instance does not serve is unsupported', async () => {
    const fetchImpl = vi.fn()
    const r = await call({ ...good, mode: 'TWO_WHEELER' }, { fetchImpl }) // OSRM: no motorcycle profile
    expect(r.body).toMatchObject({ available: false, reason: 'unsupported' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('uses the Valhalla motorcycle costing when that instance serves it', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200,
      json: async () => ({ trip: { status: 0, summary: { length: 4.2, time: 600 }, legs: [{ shape: '' }] } }) })
    const r = await call({ ...good, mode: 'TWO_WHEELER' }, { env: VALHALLA, fetchImpl })
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).costing).toBe('motorcycle')
    expect(r.body).toMatchObject({ available: true, route: { distanceMeters: 4200, durationSeconds: 600, provider: 'valhalla' } })
  })
  it('says so when the engine finds no road route', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ code: 'NoRoute', message: 'Impossible route between points' }) })
    const r = await call(good, { fetchImpl })
    expect(r.body).toMatchObject({ available: false, reason: 'no_route' })
    expect(r.body.route).toBeUndefined()
  })
  it('handles an engine failure without leaking its text', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({ message: 'internal host db-7 failed' }) })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = await call(good, { fetchImpl })
    expect(r.body).toMatchObject({ available: false, reason: 'error' })
    expect(JSON.stringify(r.body)).not.toMatch(/db-7/)
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/6\.5095|3\.3711/) // the origin is never logged
    warn.mockRestore()
  })
  it('warns that walking directions may miss safe paths', async () => {
    const fetchImpl = osrmOk()
    const r = await call({ ...good, mode: 'WALK' }, { env: { ...OSRM, ROUTING_MODES: 'DRIVE,WALK' }, fetchImpl })
    expect(fetchImpl.mock.calls[0][0]).toContain('/route/v1/foot/')
    expect(r.body.caution).toMatch(/safe pedestrian/)
  })
  it('refuses without an origin, for a facility without a location, and for a hidden one', async () => {
    expect((await call({ ...good, origin: null })).statusCode).toBe(400)
    expect((await call(good, { row: { ...DEST, latitude: 0, longitude: 0 } })).body.code).toBe('no_destination')
    expect((await call(good, { row: { ...DEST, visible_on_carefind: false } })).statusCode).toBe(404)
  })
  it('limits bursts from one address', async () => {
    const fetchImpl = osrmOk()
    let last
    for (let i = 0; i < 21; i++) last = await call(good, { fetchImpl })
    expect(last.statusCode).toBe(429)
  })
  it('answers 404 for other map paths', async () => {
    expect((await call(good, { url: '/api/maps/geocode' })).statusCode).toBe(404)
  })
})

describe('thinGeometry', () => {
  it('keeps short lines and thins long ones, keeping both ends', () => {
    const short = [{ lat: 1, lng: 1 }, { lat: 2, lng: 2 }]
    expect(thinGeometry(short)).toBe(short)
    const long = Array.from({ length: 5000 }, (_, i) => ({ lat: i, lng: i }))
    const thin = thinGeometry(long)
    expect(thin.length).toBeLessThanOrEqual(1000)
    expect(thin[0]).toBe(long[0])
    expect(thin[thin.length - 1]).toBe(long[long.length - 1])
  })
})
