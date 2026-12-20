// POST /api/maps/route. Google's Routes API is replaced by a recorded stand-in (TEST FIXTURE): these tests prove the
// request we build and how answers are handled, not that a live key works.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import handler, { buildRouteRequest, fieldMask, parseRouteResponse, durationSeconds, resetRateLimitForTests, ROUTES_ENDPOINT } from '../maps.js'

const ID = '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c'
const ORIGIN = { lat: 6.5095, lng: 3.3711 }
const DEST = { latitude: 6.6018, longitude: 3.3515, status: 'active', visible_on_carefind: true }
const res = () => { const r = { statusCode: null, body: null }; r.status = (c) => { r.statusCode = c; return r }; r.json = (b) => { r.body = b; return r }; return r }
const dbWith = (row) => () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }) })
const call = async (body, { env = { GOOGLE_MAPS_ROUTES_API_KEY: 'server-key' }, fetchImpl, row = DEST, url = '/api/maps/route' } = {}) => {
  const r = res()
  await handler({ method: 'POST', url, headers: { 'x-real-ip': '1.2.3.4' }, body }, r, { env, fetchImpl, createDb: dbWith(row) })
  return r
}
const good = { origin: ORIGIN, facility: { kind: 'business', id: ID }, mode: 'DRIVE' }
const googleOk = () => vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ routes: [{ distanceMeters: 12345, duration: '1260s', polyline: { encodedPolyline: 'abc' } }] }) })

beforeEach(() => resetRateLimitForTests())

describe('route request', () => {
  it('uses an explicit field mask, never a wildcard', () => {
    expect(fieldMask()).toBe('routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.warnings')
    expect(fieldMask({ steps: true })).toContain('routes.legs.steps.navigationInstruction.instructions')
    expect(fieldMask({ steps: true })).not.toContain('*')
  })
  it('asks for traffic-aware routing only for road vehicles', () => {
    expect(buildRouteRequest(ORIGIN, ORIGIN, 'DRIVE').routingPreference).toBe('TRAFFIC_AWARE')
    expect(buildRouteRequest(ORIGIN, ORIGIN, 'WALK').routingPreference).toBeUndefined()
    expect(buildRouteRequest(ORIGIN, ORIGIN, 'WALK').origin).toEqual({ location: { latLng: { latitude: 6.5095, longitude: 3.3711 } } })
  })
  it('reads durations and refuses a route without numbers', () => {
    expect(durationSeconds('1260s')).toBe(1260)
    expect(durationSeconds('abc')).toBeNull()
    expect(parseRouteResponse({})).toBeNull()
    expect(parseRouteResponse({ routes: [{ duration: '5s' }] })).toBeNull()
  })
})

describe('POST /api/maps/route', () => {
  it('calls the Routes API on the server with the key in a header and returns the real distance and time', async () => {
    const fetchImpl = googleOk()
    const r = await call(good, { fetchImpl })
    expect(r.body).toMatchObject({ available: true, route: { distanceMeters: 12345, durationSeconds: 1260, polyline: 'abc' } })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe(ROUTES_ENDPOINT)
    expect(init.headers['X-Goog-Api-Key']).toBe('server-key')
    expect(init.headers['X-Goog-FieldMask']).toBe(fieldMask())
    expect(JSON.stringify(r.body)).not.toContain('server-key')
  })
  it('routes only to the facility\'s stored location, whatever the browser sends', async () => {
    const fetchImpl = googleOk()
    await call({ ...good, destination: { lat: 1, lng: 1 } }, { fetchImpl })
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).destination.location.latLng).toEqual({ latitude: 6.6018, longitude: 3.3515 })
  })
  it('without a server key: no invented route, the Google Maps link instead', async () => {
    const fetchImpl = vi.fn()
    const r = await call(good, { env: {}, fetchImpl })
    expect(r.body).toMatchObject({ available: false, reason: 'not_configured' })
    expect(r.body.external).toMatch(/^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=6\.6018%2C3\.3515/)
    expect(r.body.route).toBeUndefined()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('says so when Google finds no route for that way of travelling', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })
    const r = await call({ ...good, mode: 'TRANSIT' }, { fetchImpl })
    expect(r.body).toMatchObject({ available: false, reason: 'no_route' })
    expect(r.body.message).toMatch(/public transport/)
  })
  it('warns that walking directions may miss safe paths', async () => {
    const r = await call({ ...good, mode: 'WALK' }, { fetchImpl: googleOk() })
    expect(r.body.caution).toMatch(/safe pedestrian/)
  })
  it('refuses without an origin, for a facility without a location, and for a hidden one', async () => {
    expect((await call({ ...good, origin: null })).statusCode).toBe(400)
    expect((await call(good, { row: { ...DEST, latitude: 0, longitude: 0 } })).body.code).toBe('no_destination')
    expect((await call(good, { row: { ...DEST, visible_on_carefind: false } })).statusCode).toBe(404)
  })
  it('handles an API error without leaking its text', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: { status: 'PERMISSION_DENIED', message: 'key restricted to referer x' } }) })
    const r = await call(good, { fetchImpl })
    expect(r.body).toMatchObject({ available: false, reason: 'error' })
    expect(JSON.stringify(r.body)).not.toMatch(/referer/)
  })
  it('limits bursts from one address', async () => {
    const fetchImpl = googleOk()
    let last
    for (let i = 0; i < 21; i++) last = await call(good, { fetchImpl })
    expect(last.statusCode).toBe(429)
  })
  it('answers 404 for other map paths', async () => {
    expect((await call(good, { url: '/api/maps/geocode' })).statusCode).toBe(404)
  })
})
