// HFR integration library. Everything here runs against TEST FIXTURES: TEST_SCHEMA below is a made-up response shape
// used to exercise the code, NOT the real HFR schema (which must be copied from the official documentation into
// api/_lib/hfr/schema.js). No request reaches the real registry in these tests.
import { describe, it, expect, vi } from 'vitest'
import { HFR_SCHEMA, validateSchema, readPath } from '../schema.js'
import { hfrConfig, publicStatus, DEFAULT_HFR_BASE_URL } from '../config.js'
import { createHfrClient, retryDelayMs, buildUrl, HfrRequestError } from '../client.js'
import { normalizeFacility, payloadHash, ownershipCategory } from '../normalize.js'
import { runHfrSync } from '../sync.js'
import { scoreMatch, rankCandidates, normalizePhone } from '../matching.js'

const TEST_SCHEMA = Object.freeze({
  verifiedAgainst: 'TEST FIXTURE ONLY - not the HFR documentation',
  facilitiesPath: '/test-facilities',
  query: {},
  pagination: { type: 'page', pageParam: 'p', pageSizeParam: 'n', pageSize: 2, firstPage: 1, itemsPath: 'data.items', totalPagesPath: 'data.pages' },
  fields: { externalId: 'uid', name: 'title', facilityType: 'kind', ownership: 'owner', state: 'geo.state', lga: 'geo.lga', latitude: 'geo.lat', longitude: 'geo.lng', phone: 'tel', email: 'mail', website: 'web', updatedAt: 'modified' },
  ownershipValues: { public: ['Government'], private: ['Private'] },
})
const ENV = { HFR_API_KEY: 'test-key-123' }
const fixture = (n, extra = {}) => ({ uid: `F${n}`, title: `Fixture Facility ${n}`, kind: 'Hospital', owner: 'Government', geo: { state: 'Kano', lga: 'Nassarawa', lat: 12 + n / 100, lng: 8.5 }, ...extra })

describe('schema', () => {
  it('ships unconfirmed, so nothing is called until the documentation is copied in', () => {
    expect(HFR_SCHEMA).toBeNull()
    expect(validateSchema(HFR_SCHEMA)).toMatchObject({ ok: false })
  })
  it('accepts a complete schema and refuses incomplete ones', () => {
    expect(validateSchema(TEST_SCHEMA)).toEqual({ ok: true })
    expect(validateSchema({ ...TEST_SCHEMA, verifiedAgainst: '' }).ok).toBe(false)
    expect(validateSchema({ ...TEST_SCHEMA, facilitiesPath: 'no-slash' }).ok).toBe(false)
    expect(validateSchema({ ...TEST_SCHEMA, fields: { name: 'x' } }).ok).toBe(false)
    expect(validateSchema({ ...TEST_SCHEMA, pagination: { ...TEST_SCHEMA.pagination, type: 'offset' } }).ok).toBe(false)
  })
  it('reads dot paths without reaching into the prototype', () => {
    expect(readPath({ a: { b: 1 } }, 'a.b')).toBe(1)
    expect(readPath({ a: {} }, 'a.constructor')).toBeUndefined()
  })
})

describe('config', () => {
  it('is not ready without a key, and never reports the key itself', () => {
    const c = hfrConfig({}, TEST_SCHEMA)
    expect(c.ready).toBe(false)
    const s = publicStatus(hfrConfig(ENV, TEST_SCHEMA))
    expect(s).toEqual({ configured: true, apiKeySet: true, schemaConfirmed: true, baseUrl: DEFAULT_HFR_BASE_URL, reasons: [] })
    expect(JSON.stringify(s)).not.toContain('test-key-123')
  })
  it('refuses a base URL that is not the official registry host over https', () => {
    expect(hfrConfig({ ...ENV, HFR_API_BASE_URL: 'https://evil.example/api/v1' }, TEST_SCHEMA).ready).toBe(false)
    expect(hfrConfig({ ...ENV, HFR_API_BASE_URL: 'http://backend.hfr.fmohconnect.gov.ng/api/v1' }, TEST_SCHEMA).ready).toBe(false)
  })
})

describe('client', () => {
  const okJson = (body) => ({ ok: true, status: 200, json: async () => body, headers: { get: () => null } })
  it('sends the documented X-API-Key header', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(okJson({ x: 1 }))
    const c = createHfrClient({ apiKey: 'k', baseUrl: DEFAULT_HFR_BASE_URL, fetchImpl, sleep: async () => {} })
    await c.getJson('/test-facilities', { p: 1 })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe(`${DEFAULT_HFR_BASE_URL}/test-facilities?p=1`)
    expect(init.headers['X-API-Key']).toBe('k')
  })
  it('retries rate limits and server errors with backoff, honouring Retry-After', async () => {
    const sleep = vi.fn(async () => {})
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 429, headers: { get: () => '2' }, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: false, status: 503, headers: { get: () => null }, json: async () => ({}) })
      .mockResolvedValueOnce(okJson({ done: true }))
    const c = createHfrClient({ apiKey: 'k', baseUrl: DEFAULT_HFR_BASE_URL, fetchImpl, sleep })
    expect(await c.getJson('/x')).toEqual({ done: true })
    expect(sleep).toHaveBeenNthCalledWith(1, 2000)
  })
  it('does not retry a refused key and explains it', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 401, headers: { get: () => null }, json: async () => ({ detail: 'echo' }) })
    const c = createHfrClient({ apiKey: 'k', baseUrl: DEFAULT_HFR_BASE_URL, fetchImpl, sleep: async () => {} })
    await expect(c.getJson('/x')).rejects.toThrow(/refused the API key/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
  it('never follows a next link to another host', () => {
    expect(() => buildUrl(DEFAULT_HFR_BASE_URL, 'https://evil.example/steal')).toThrow(HfrRequestError)
  })
  it('backs off exponentially within a cap', () => {
    expect(retryDelayMs(0, null, { random: () => 0 })).toBe(250)
    expect(retryDelayMs(3, null, { random: () => 1 })).toBe(4000)
    expect(retryDelayMs(20, null, { random: () => 1 })).toBe(30000)
  })
})

describe('normalize', () => {
  it('maps fields through the schema and hashes the payload stably', () => {
    const r = normalizeFacility(fixture(1, { mail: 'Info@Example.ng', web: 'example.ng', modified: '2026-01-02T00:00:00Z' }), TEST_SCHEMA)
    expect(r.ok).toBe(true)
    expect(r.row).toMatchObject({ external_id: 'F1', name: 'Fixture Facility 1', ownership_category: 'public', state: 'Kano',
      latitude: 12.01, longitude: 8.5, email: 'info@example.ng', website: 'https://example.ng/', source_updated_at: '2026-01-02T00:00:00.000Z' })
    expect(payloadHash({ b: 1, a: 2 })).toBe(payloadHash({ a: 2, b: 1 }))
  })
  it('rejects a record with no identifier or name, with a reason', () => {
    expect(normalizeFacility({ title: 'x' }, TEST_SCHEMA)).toMatchObject({ ok: false, reason: /identifier/ })
    expect(normalizeFacility({ uid: 'A' }, TEST_SCHEMA)).toMatchObject({ ok: false, externalId: 'A', reason: /name/ })
  })
  it('stores no location rather than a wrong one', () => {
    expect(normalizeFacility(fixture(2, { geo: { lat: 0, lng: 0 } }), TEST_SCHEMA).row.latitude).toBeNull()
    expect(normalizeFacility(fixture(2, { geo: { lat: '95', lng: '8' } }), TEST_SCHEMA).row.latitude).toBeNull()
    expect(normalizeFacility(fixture(2, { geo: { lat: '9.1' } }), TEST_SCHEMA).row.longitude).toBeNull()
  })
  it('classifies ownership only from documented values', () => {
    expect(ownershipCategory('Government', TEST_SCHEMA.ownershipValues)).toBe('public')
    expect(ownershipCategory('Mission', TEST_SCHEMA.ownershipValues)).toBe('unknown')
  })
})

function fakeDb({ applyFails = new Set(), beginError = null } = {}) {
  const calls = []
  return {
    calls,
    rpc: vi.fn(async (fn, args) => {
      calls.push([fn, args])
      if (fn === 'registry_begin_sync') return beginError ? { data: null, error: beginError } : { data: 'run-1', error: null }
      if (fn === 'registry_record_unconfigured') return { data: 'run-0', error: null }
      if (fn === 'registry_apply_page') {
        if (applyFails.has(args.p_page)) return { data: null, error: { message: 'boom' } }
        return { data: { inserted: args.p_rows.length, updated: 0, unchanged: 0 }, error: null }
      }
      return { data: null, error: null }
    }),
  }
}
const pageFetch = (pages) => vi.fn(async (url) => {
  const p = Number(new URL(url).searchParams.get('p'))
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ data: { items: pages[p - 1] || [], pages: pages.length } }) }
})
const quiet = { info() {}, error() {} }

describe('sync', () => {
  it('makes no request and records "not configured" when the schema is not confirmed', async () => {
    const db = fakeDb()
    const fetchImpl = vi.fn()
    const r = await runHfrSync({ db, trigger: 'admin', env: ENV, schema: null, fetchImpl, log: quiet })
    expect(r.status).toBe('not_configured')
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(db.calls.map((c) => c[0])).toEqual(['registry_record_unconfigured'])
  })
  it('reads every page, logs rejected records and succeeds', async () => {
    const db = fakeDb()
    const r = await runHfrSync({ db, trigger: 'admin', env: ENV, schema: TEST_SCHEMA, log: quiet, sleep: async () => {},
      fetchImpl: pageFetch([[fixture(1), fixture(2)], [{ title: 'no id' }]]) })
    expect(r.status).toBe('succeeded')
    expect(r.counts).toMatchObject({ pages: 2, inserted: 2, rejected: 1 })
    expect(db.calls.find((c) => c[0] === 'registry_record_error')[1]).toMatchObject({ p_stage: 'validate', p_page: '2' })
    expect(db.calls.at(-1)).toEqual(['registry_finish_sync', expect.objectContaining({ p_status: 'succeeded', p_complete: true })])
  })
  it('a page that cannot be stored makes the run partial (nothing is marked missing)', async () => {
    const db = fakeDb({ applyFails: new Set(['2']) })
    const r = await runHfrSync({ db, trigger: 'cron', env: ENV, schema: TEST_SCHEMA, log: quiet, sleep: async () => {},
      fetchImpl: pageFetch([[fixture(1), fixture(2)], [fixture(3)]]) })
    expect(r.status).toBe('partial')
    expect(db.calls.at(-1)[1]).toMatchObject({ p_status: 'partial', p_complete: false })
  })
  it('a registry that cannot be reached fails the run and records why', async () => {
    const db = fakeDb()
    const fetchImpl = vi.fn().mockRejectedValue(new Error('ECONNRESET'))
    const r = await runHfrSync({ db, trigger: 'admin', env: ENV, schema: TEST_SCHEMA, fetchImpl, log: quiet, sleep: async () => {} })
    expect(r.status).toBe('failed')
    expect(db.calls.find((c) => c[0] === 'registry_record_error')[1]).toMatchObject({ p_stage: 'fetch' })
  })
  it('stops within its time budget as partial, recording where to resume', async () => {
    const db = fakeDb()
    let t = 0
    const r = await runHfrSync({ db, trigger: 'admin', env: ENV, schema: TEST_SCHEMA, log: quiet, sleep: async () => {},
      now: () => (t += 30000), timeBudgetMs: 45000, fetchImpl: pageFetch([[fixture(1), fixture(2)], [fixture(3), fixture(4)], [fixture(5)]]) })
    expect(r.status).toBe('partial')
    expect(r.error).toMatch(/time limit/)
  })
  it('a clean early stop is continuable; a continuing run starts after the page the database recorded', async () => {
    const db = fakeDb()
    let t = 0
    const r = await runHfrSync({ db, trigger: 'admin', env: ENV, schema: TEST_SCHEMA, log: quiet, sleep: async () => {},
      now: () => (t += 30000), timeBudgetMs: 45000, fetchImpl: pageFetch([[fixture(1), fixture(2)], [fixture(3), fixture(4)], [fixture(5)]]) })
    expect(r.resumable).toBe(true)
    expect(db.calls.at(-1)[1]).toMatchObject({ p_resumable: true })

    const db2 = fakeDb()
    db2.from = () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { resumed_from: '2' }, error: null }) }) }) })
    const fetchImpl = pageFetch([[fixture(1)], [fixture(2)], [fixture(3)]])
    const r2 = await runHfrSync({ db: db2, trigger: 'admin', env: ENV, schema: TEST_SCHEMA, log: quiet, sleep: async () => {}, resume: true, fetchImpl })
    expect(db2.calls[0]).toEqual(['registry_begin_sync', expect.objectContaining({ p_resume: true })])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(new URL(fetchImpl.mock.calls[0][0]).searchParams.get('p')).toBe('3')
    expect(r2.status).toBe('succeeded')
  })
  it('a run with an unstored page is not continuable', async () => {
    const db = fakeDb({ applyFails: new Set(['1']) })
    const r = await runHfrSync({ db, trigger: 'admin', env: ENV, schema: TEST_SCHEMA, log: quiet, sleep: async () => {},
      fetchImpl: pageFetch([[fixture(1), fixture(2)], [fixture(3)]]) })
    expect(r).toMatchObject({ status: 'partial', resumable: false })
  })
  it('reads its time budget from the server setting, within bounds', async () => {
    const { syncTimeBudget } = await import('../sync.js')
    expect(syncTimeBudget({})).toBe(8000)
    expect(syncTimeBudget({ HFR_SYNC_TIME_BUDGET_MS: '50000' })).toBe(50000)
    expect(syncTimeBudget({ HFR_SYNC_TIME_BUDGET_MS: '1' })).toBe(3000)
    expect(syncTimeBudget({ HFR_SYNC_TIME_BUDGET_MS: '99999999' })).toBe(280000)
  })
  it('refuses to overlap a running sync', async () => {
    const db = fakeDb({ beginError: { message: 'sync_already_running', code: 'P0001' } })
    await expect(runHfrSync({ db, trigger: 'admin', env: ENV, schema: TEST_SCHEMA, fetchImpl: vi.fn(), log: quiet })).rejects.toThrow(/sync_already_running/)
  })
})

describe('matching', () => {
  const reg = { name: 'St. Mary Hospital Ltd', state: 'Lagos', lga: 'Ikeja', latitude: 6.6, longitude: 3.35, phone: '+234 803 123 4567' }
  it('scores name, location and phone, and says why', () => {
    const m = scoreMatch(reg, { name: 'St Mary Hospital', state: 'Lagos', lga: 'Ikeja', latitude: 6.6005, longitude: 3.3502, phone: '08031234567' })
    expect(m.score).toBeGreaterThan(0.9)
    expect(m.reasons).toEqual(expect.arrayContaining(['same name', 'same phone', 'same LGA or city']))
  })
  it('never suggests a pair on area alone or on generic words', () => {
    expect(rankCandidates(reg, [{ name: 'General Hospital', state: 'Lagos', lga: 'Ikeja' }])).toEqual([])
  })
  it('normalises Nigerian phone numbers', () => {
    expect(normalizePhone('+234 (803) 123-4567')).toBe('08031234567')
    expect(normalizePhone('8031234567')).toBe('08031234567')
    expect(normalizePhone('123')).toBeNull()
  })
})
