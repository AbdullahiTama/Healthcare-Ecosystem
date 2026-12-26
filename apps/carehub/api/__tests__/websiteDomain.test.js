// @vitest-environment node
// /api/website-domain: the user proves they may manage the website (as themselves), the hosting provider (Vercel REST,
// faked here at the fetch level) decides whether a domain is verified, and the server records only its answer.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createWebsiteDomainHandler, reservedDomain } from '../_handlers/website-domain.js'
import { createVercelDomains, pointingRecords } from '../_lib/vercelDomains.js'

const BIZ = 'a0000000-0000-4000-8000-000000000001'
const USER = { id: 'u0000000-0000-4000-8000-000000000001', email: 'owner@pharm.ng' }
const ENV = { VERCEL_TOKEN: 'tok_secret', VERCEL_PROJECT_ID: 'prj_sites', VERCEL_TEAM_ID: 'team_1', WEBSITE_BASE_DOMAIN: 'sites.carefind.app', SITE_URL: 'https://carefind.app' }

function createRes() {
  const res = { statusCode: 200, body: undefined }
  res.status = (c) => { res.statusCode = c; return res }
  res.json = (b) => { res.body = b; return res }
  return res
}

// The database, reduced to what the handler relies on (the real rules are tested in websiteDomainHosting.db.test.js).
function createDb({ canManage = true } = {}) {
  const site = { id: 'w1', business_id: BIZ, slug: 'kemi', status: 'published', custom_domain: null, custom_domain_status: 'none', custom_domain_check: null, custom_domain_checked_at: null, custom_domain_verified_at: null, custom_domain_attached_at: null }
  const recorded = []
  const service = {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...site }, error: null }) }) }) }),
    rpc: async (name, args) => {
      expect(name).toBe('website_domain_record')
      recorded.push(args)
      const r = args.p_result
      if (r.detached) { site.custom_domain_attached_at = null; site.custom_domain_check = null; if (site.custom_domain_status === 'verified') site.custom_domain_status = 'pending'; return { data: {}, error: null } }
      site.custom_domain_check = { ...r, error: r.error || null }
      site.custom_domain_checked_at = new Date().toISOString()
      site.custom_domain_attached_at = r.attached ? (site.custom_domain_attached_at || 'now') : null
      site.custom_domain_status = r.error ? 'failed' : r.attached && r.verified && !r.misconfigured ? 'verified' : 'pending'
      return { data: {}, error: null }
    },
  }
  const userCalls = []
  const userClient = vi.fn(() => ({
    auth: { getUser: async (t) => (t === 'good' ? { data: { user: USER }, error: null } : { data: null, error: { message: 'bad jwt' } }) },
    rpc: async (name, args) => {
      userCalls.push([name, args])
      if (!canManage) return { data: name === 'website_can_manage' ? false : null, error: name === 'website_can_manage' ? null : { code: '42501', message: 'You are not allowed to manage this business\'s website' } }
      if (name === 'website_can_manage') return { data: true, error: null }
      if (name === 'request_website_domain') {
        if (site.custom_domain_attached_at && site.custom_domain !== (args.p_domain || null)) return { data: null, error: { code: '55000', message: `Disconnect ${site.custom_domain} first` } }
        site.custom_domain = args.p_domain || null
        site.custom_domain_status = args.p_domain ? 'pending' : 'none'
        return { data: {}, error: null }
      }
      throw new Error('unexpected ' + name)
    },
  }))
  return { site, recorded, service, userClient, userCalls }
}

// Vercel's REST API at the fetch level, so the real client (paths, team id, token header) is exercised.
function createVercelApi() {
  const state = { domains: new Map(), config: { misconfigured: true, configuredBy: null, recommendedIPv4: [{ rank: 1, value: ['76.76.21.21'] }], recommendedCNAME: [{ rank: 2, value: 'old.vercel-dns.com.' }, { rank: 1, value: 'abc123.vercel-dns-017.com.' }] }, fail: null, calls: [] }
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body })
  const fetchImpl = vi.fn(async (url, init) => {
    const u = new URL(url)
    state.calls.push({ method: init.method, path: u.pathname, teamId: u.searchParams.get('teamId'), auth: init.headers.Authorization, query: Object.fromEntries(u.searchParams) })
    if (state.fail) return reply(state.fail.status, { error: { code: state.fail.code, message: state.fail.message } })
    let m
    if (init.method === 'POST' && u.pathname === '/v10/projects/prj_sites/domains') {
      const { name } = JSON.parse(init.body)
      if (state.domains.has(name) || state.taken?.includes(name)) return reply(409, { error: { code: 'domain_already_in_use', message: 'in use' } })
      const apexName = name.split('.').slice(-2).join('.')
      state.domains.set(name, { name, apexName, verified: !!state.autoVerify, verification: state.autoVerify ? [] : [{ type: 'TXT', domain: `_vercel.${apexName}`, value: `vc-domain-verify=${name},xyz`, reason: 'pending_domain_verification' }] })
      return reply(200, state.domains.get(name))
    }
    if ((m = u.pathname.match(/^\/v9\/projects\/prj_sites\/domains\/([^/]+)(\/verify)?$/))) {
      const d = state.domains.get(decodeURIComponent(m[1]))
      if (init.method === 'DELETE') { if (!d) return reply(404, { error: { code: 'not_found' } }); state.domains.delete(d.name); return reply(200, {}) }
      if (!d) return reply(404, { error: { code: 'not_found', message: 'nope' } })
      if (m[2]) { if (state.ownershipDone) { d.verified = true; d.verification = [] } return d.verified ? reply(200, d) : reply(400, { error: { code: 'missing_txt_record', message: 'TXT missing' } }) }
      return reply(200, d)
    }
    if ((m = u.pathname.match(/^\/v6\/domains\/([^/]+)\/config$/))) return reply(200, state.config)
    return reply(404, { error: { code: 'unknown' } })
  })
  return { state, fetchImpl }
}

let db, api, handler, log
function build({ env = ENV, canManage = true, now = () => Date.now() } = {}) {
  db = createDb({ canManage })
  api = createVercelApi()
  log = { info: vi.fn(), error: vi.fn() }
  handler = createWebsiteDomainHandler({ service: db.service, userClient: db.userClient, vercel: createVercelDomains({ env, fetchImpl: api.fetchImpl }), env, now, log })
}
const call = async (body, token = 'good') => {
  const res = createRes()
  await handler({ method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: { business_id: BIZ, ...body } }, res)
  return res
}

beforeEach(() => build())

describe('authorisation', () => {
  it('needs a valid session', async () => {
    expect((await call({ action: 'status' }, null)).statusCode).toBe(401)
    expect((await call({ action: 'status' }, 'bad')).statusCode).toBe(401)
  })
  it('a user who cannot manage the website is refused every action, and nothing reaches the provider', async () => {
    build({ canManage: false })
    for (const action of ['status', 'check', 'disconnect']) expect((await call({ action })).statusCode).toBe(403)
    expect((await call({ action: 'connect', domain: 'www.kemi.ng' })).statusCode).toBe(403)
    expect(api.fetchImpl).not.toHaveBeenCalled()
  })
  it('the user client is built from the caller\'s own token (the database checks website_can_manage as them)', async () => {
    await call({ action: 'status' })
    expect(db.userClient).toHaveBeenCalledWith('good', ENV)
    expect(db.userCalls[0]).toEqual(['website_can_manage', { p_business_id: BIZ }])
  })
  it('rejects unknown actions and bad business ids', async () => {
    expect((await call({ action: 'verify_now' })).statusCode).toBe(400)
    expect((await call({ action: 'status', business_id: 'x' })).statusCode).toBe(400)
  })
})

describe('connect and check', () => {
  it('attaches the domain with the token server-side, shows the TXT challenge from the API, stays pending', async () => {
    const res = await call({ action: 'connect', domain: 'https://WWW.Kemi.ng/' })
    expect(res.statusCode).toBe(200)
    expect(db.site.custom_domain).toBe('www.kemi.ng')
    expect(res.body).toMatchObject({ configured: true, state: 'pending_verification', domain: { name: 'www.kemi.ng', status: 'pending', attached: true } })
    expect(res.body.domain.check.verification[0]).toMatchObject({ type: 'TXT', domain: '_vercel.kemi.ng', value: 'vc-domain-verify=www.kemi.ng,xyz' })
    expect(res.body.domain.check.records).toEqual([{ type: 'CNAME', name: 'www', value: 'abc123.vercel-dns-017.com' }])
    const add = api.state.calls[0]
    expect(add).toMatchObject({ method: 'POST', path: '/v10/projects/prj_sites/domains', teamId: 'team_1', auth: 'Bearer tok_secret' })
    expect(JSON.stringify(res.body)).not.toContain('tok_secret')
    expect(JSON.stringify(log.info.mock.calls)).not.toContain('tok_secret')
  })

  it('records the attachment before reading the details, so a provider failure mid-way cannot orphan it', async () => {
    const orig = api.fetchImpl.getMockImplementation()
    let n = 0
    api.fetchImpl.mockImplementation(async (url, init) => (++n === 2 ? Promise.reject(new Error('reset')) : orig(url, init)))
    const res = await call({ action: 'connect', domain: 'www.kemi.ng' })
    expect(res.statusCode).toBe(502)
    expect(db.site.custom_domain_attached_at).not.toBeNull()
  })

  it('becomes active only when the provider reports verified and configured', async () => {
    let t = 0
    build({ now: () => Date.now() + (t += 60000) })
    await call({ action: 'connect', domain: 'www.kemi.ng' })
    api.state.ownershipDone = true
    let res = await call({ action: 'check' })
    expect(res.body.state).toBe('dns_required')
    expect(db.site.custom_domain_status).toBe('pending')
    api.state.config = { ...api.state.config, misconfigured: false, configuredBy: 'CNAME' }
    res = await call({ action: 'check' })
    expect(res.body.state).toBe('active')
    expect(db.site.custom_domain_status).toBe('verified')
    const verify = api.state.calls.find((c) => c.path.endsWith('/verify'))
    expect(verify.method).toBe('POST')
    const cfg = api.state.calls.find((c) => c.path === '/v6/domains/www.kemi.ng/config')
    expect(cfg.query).toMatchObject({ projectIdOrName: 'prj_sites', teamId: 'team_1' })
  })

  it('an apex domain gets the A record the API recommends', async () => {
    const res = await call({ action: 'connect', domain: 'kemi.ng' })
    expect(res.body.domain.check.records).toEqual([{ type: 'A', name: '@', value: '76.76.21.21' }])
  })

  it('a domain already on the hosting project (not attached by this website) is refused, never adopted', async () => {
    api.state.taken = ['www.kemi.ng']
    const res = await call({ action: 'connect', domain: 'www.kemi.ng' })
    expect(res.body.state).toBe('failed')
    expect(db.site.custom_domain_attached_at).toBeNull()
    expect(api.state.calls.some((c) => c.method === 'DELETE')).toBe(false)
  })

  it('refuses the platform\'s own domains before touching the database or the provider', async () => {
    for (const d of ['carefind.app', 'www.carefind.app', 'kemi.sites.carefind.app', 'x.vercel.app', 'carehub.ng']) {
      expect((await call({ action: 'connect', domain: d })).statusCode).toBe(400)
    }
    expect(db.userCalls).toHaveLength(0)
    expect(api.fetchImpl).not.toHaveBeenCalled()
  })

  it('a plan or rate limit is reported and nothing is recorded as failed', async () => {
    api.state.fail = { status: 402, code: 'domain_limit_reached', message: 'limit' }
    const res = await call({ action: 'connect', domain: 'www.kemi.ng' })
    expect(res.statusCode).toBe(503)
    expect(res.body.error).toMatch(/cannot add more custom domains/)
    expect(db.site.custom_domain_status).toBe('pending')
    expect(db.recorded).toHaveLength(0)
  })

  it('checks are throttled', async () => {
    await call({ action: 'connect', domain: 'www.kemi.ng' })
    const before = api.state.calls.length
    const res = await call({ action: 'check' })
    expect(res.body.throttled).toBe(true)
    expect(api.state.calls.length).toBe(before)
  })
})

describe('not configured', () => {
  beforeEach(() => build({ env: { ...ENV, VERCEL_TOKEN: '' } }))
  it('saves the domain as pending and says custom domains are not configured; never verified', async () => {
    const res = await call({ action: 'connect', domain: 'www.kemi.ng' })
    expect(res.body).toMatchObject({ configured: false, state: 'pending_verification' })
    expect(db.site.custom_domain_status).toBe('pending')
    expect(api.fetchImpl).not.toHaveBeenCalled()
    expect((await call({ action: 'check' })).statusCode).toBe(503)
    expect((await call({ action: 'status' })).body.configured).toBe(false)
  })
  it('an unattached domain can still be removed', async () => {
    await call({ action: 'connect', domain: 'www.kemi.ng' })
    const res = await call({ action: 'disconnect' })
    expect(res.body.state).toBe('removed')
    expect(db.site.custom_domain).toBeNull()
  })
})

describe('disconnect', () => {
  it('detaches from the hosting project first, then removes it from the website', async () => {
    await call({ action: 'connect', domain: 'www.kemi.ng' })
    const res = await call({ action: 'disconnect' })
    expect(res.body).toMatchObject({ state: 'removed', removed: 'www.kemi.ng' })
    expect(api.state.calls.at(-1)).toMatchObject({ method: 'DELETE', path: '/v9/projects/prj_sites/domains/www.kemi.ng' })
    expect(db.site.custom_domain).toBeNull()
  })
  it('a provider failure keeps the domain (attached and recorded) so nothing is forgotten', async () => {
    await call({ action: 'connect', domain: 'www.kemi.ng' })
    api.state.fail = { status: 500, code: 'internal', message: 'boom' }
    const res = await call({ action: 'disconnect' })
    expect(res.statusCode).toBe(502)
    expect(db.site.custom_domain).toBe('www.kemi.ng')
    expect(db.site.custom_domain_attached_at).not.toBeNull()
  })
  it('changing to another domain while one is attached is refused', async () => {
    await call({ action: 'connect', domain: 'www.kemi.ng' })
    const res = await call({ action: 'connect', domain: 'www.other.ng' })
    expect(res.statusCode).toBe(409)
    expect(res.body.error).toMatch(/Disconnect www.kemi.ng first/)
  })
})

describe('helpers', () => {
  it('reservedDomain', () => {
    expect(reservedDomain('shop.example.ng', ENV)).toBe(false)
    expect(reservedDomain('www.carefind.app', {})).toBe(true)
    expect(reservedDomain('a.b.example.ng', { WEBSITE_RESERVED_DOMAINS: 'example.ng' })).toBe(true)
  })
  it('pointingRecords uses only what the API returned', () => {
    expect(pointingRecords('www.x.ng', 'x.ng', {})).toEqual([])
    expect(pointingRecords('x.ng', 'x.ng', { recommendedIPv4: [{ rank: 1, value: ['1.2.3.4', '5.6.7.8'] }] })).toEqual([{ type: 'A', name: '@', value: '1.2.3.4' }])
  })
})
