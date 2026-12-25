// POST /api/affiliate-referrals and the attribution step of POST /api/register-business.
import { describe, it, expect, beforeEach, vi } from 'vitest'

const h = vi.hoisted(() => ({ rpc: vi.fn(), sendAuthEmail: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc: (...a) => h.rpc(...a) }) }))
vi.mock('@care-ecosystem/shared-email', () => ({ sendAuthEmail: (...a) => h.sendAuthEmail(...a) }))

import trackHandler from '../_handlers/affiliate-referrals.js'
import registerHandler from '../_handlers/register-business.js'
import {
  readAffiliateToken, affiliateCookie, clearAffiliateCookie, visitorHash, referrerHost, landingPath, isReferralCode,
} from '../_lib/affiliateAttribution.js'

const TOKEN = 'a'.repeat(64)
const response = () => {
  const res = { statusCode: 0, body: null, headers: {} }
  res.status = (c) => { res.statusCode = c; return res }
  res.json = (v) => { res.body = v; return res }
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
  return res
}
let ipCounter = 0
const track = async (body, headers = {}) => {
  const res = response()
  await trackHandler({ method: 'POST', headers: { 'x-forwarded-for': `10.0.0.${++ipCounter}`, 'user-agent': 'UA', ...headers }, body }, res)
  return res
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('SUPABASE_URL', 'https://supabase.test')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key')
  vi.stubEnv('AFFILIATE_HASH_SALT', 'salt')
  vi.stubEnv('CAREHUB_APP_URL', 'https://carefindhub.com')
  h.sendAuthEmail.mockResolvedValue({ ok: true, sent: true })
})

describe('attribution helpers', () => {
  it('reads only a well-formed token from the cookie header', () => {
    expect(readAffiliateToken({ headers: { cookie: `x=1; ch_aff=${TOKEN}; y=2` } })).toBe(TOKEN)
    expect(readAffiliateToken({ headers: { cookie: 'ch_aff=forged-value' } })).toBeNull()
    expect(readAffiliateToken({ headers: {} })).toBeNull()
  })

  it('the cookie is HttpOnly, Secure, SameSite=Lax and scoped to /api', () => {
    const c = affiliateCookie(TOKEN, 2592000)
    expect(c).toBe(`ch_aff=${TOKEN}; Max-Age=2592000; Path=/api; HttpOnly; Secure; SameSite=Lax`)
    expect(clearAffiliateCookie()).toContain('Max-Age=0')
  })

  it('hashes visitors with a server secret and never returns the raw value', () => {
    const a = visitorHash('1.2.3.4')
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(a).not.toContain('1.2.3.4')
    vi.stubEnv('AFFILIATE_HASH_SALT', 'other')
    expect(visitorHash('1.2.3.4')).not.toBe(a)
    expect(visitorHash(null)).toBeNull()
  })

  it('keeps only the referrer host and a same-site path without its query', () => {
    expect(referrerHost('https://www.youtube.com/watch?v=abc&email=me@x.com')).toBe('www.youtube.com')
    expect(referrerHost('not a url')).toBeNull()
    expect(landingPath('/register?ref=AFABC12345&email=me@x.com')).toBe('/register')
    expect(landingPath('//evil.test/x')).toBeNull()
    expect(landingPath('https://evil.test')).toBeNull()
  })

  it('accepts only 6–20 letters and digits as a code', () => {
    expect(isReferralCode('AFABC12345')).toBe(true)
    expect(isReferralCode("AF' or 1=1")).toBe(false)
    expect(isReferralCode('abc')).toBe(false)
    expect(isReferralCode(42)).toBe(false)
  })
})

describe('POST /api/affiliate-referrals', () => {
  it('rejects other methods', async () => {
    const res = response()
    await trackHandler({ method: 'GET', headers: {} }, res)
    expect(res.statusCode).toBe(405)
  })

  it('does not call the database for a malformed code', async () => {
    const res = await track({ code: '<script>' })
    expect(res.body).toEqual({ tracked: false })
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('records a click with hashed visitor data and sets the cookie the database issued', async () => {
    h.rpc.mockResolvedValueOnce({ data: { valid: true, token: TOKEN, kept_existing: false, expires_at: '2027-01-01T00:00:00Z', max_age_seconds: 2592000 }, error: null })
    const res = await track({ code: 'afabc12345', path: '/register?ref=afabc12345', referrer: 'https://youtube.com/watch?v=1' })
    expect(res.body).toEqual({ tracked: true, keptExisting: false, expiresAt: '2027-01-01T00:00:00Z' })
    expect(res.headers['set-cookie']).toBe(affiliateCookie(TOKEN, 2592000))
    const [fn, args] = h.rpc.mock.calls[0]
    expect(fn).toBe('affiliate_track_click')
    expect(args).toMatchObject({ p_code: 'AFABC12345', p_existing_token: null, p_landing_path: '/register', p_referrer_host: 'youtube.com' })
    expect(args.p_ip_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(args)).not.toContain('10.0.0.')
    // the response never names the affiliate
    expect(JSON.stringify(res.body)).not.toMatch(/affiliate|name|email/i)
  })

  it('passes the existing cookie so the first click is kept, and sets no new cookie', async () => {
    h.rpc.mockResolvedValueOnce({ data: { valid: true, token: null, kept_existing: true, expires_at: null }, error: null })
    const res = await track({ code: 'AFOTHER123' }, { cookie: `ch_aff=${TOKEN}` })
    expect(h.rpc.mock.calls[0][1].p_existing_token).toBe(TOKEN)
    expect(res.body.keptExisting).toBe(true)
    expect(res.headers['set-cookie']).toBeUndefined()
  })

  it('an unknown code or a database error is silent for the visitor', async () => {
    h.rpc.mockResolvedValueOnce({ data: { valid: false }, error: null })
    expect((await track({ code: 'AFZZZZZZZZ' })).body).toEqual({ tracked: false })
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: '57014', message: 'timeout' } })
    const res = await track({ code: 'AFZZZZZZZZ' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ tracked: false })
  })

  it('rate limits one visitor', async () => {
    h.rpc.mockResolvedValue({ data: { valid: false }, error: null })
    const headers = { 'x-forwarded-for': '203.0.113.9' }
    const codes = []
    for (let i = 0; i < 21; i++) {
      const res = response()
      await trackHandler({ method: 'POST', headers, body: { code: 'AFABC12345' } }, res)
      codes.push(res.statusCode)
    }
    expect(codes.slice(0, 20).every((c) => c === 200)).toBe(true)
    expect(codes[20]).toBe(429)
  })
})

describe('POST /api/register-business affiliate attribution', () => {
  const valid = { name: 'Lifeline Pharmacy', owner: 'Ada Eze', email: 'Ada@Lifeline.test', state: 'Lagos' }
  const register = async (body, headers = {}) => {
    const res = response()
    await registerHandler({ method: 'POST', headers, body }, res)
    return res
  }

  it('makes no attribution call without a cookie or typed code', async () => {
    h.rpc.mockResolvedValue({ data: 'biz-1', error: null })
    await register(valid)
    expect(h.rpc.mock.calls.map((c) => c[0])).toEqual(['register_business_unconfirmed'])
  })

  it('sends the cookie token and the typed code to the database, and clears the cookie once used', async () => {
    h.rpc.mockResolvedValueOnce({ data: 'biz-1', error: null })
      .mockResolvedValueOnce({ data: { attributed: true, source: 'link' }, error: null })
    const res = await register({ ...valid, referral_code_used: ' afabc12345 ' }, { cookie: `ch_aff=${TOKEN}` })
    expect(res.statusCode).toBe(200)
    const call = h.rpc.mock.calls.find((c) => c[0] === 'affiliate_attribute_registration')
    expect(call[1]).toEqual({ p_business_email: 'ada@lifeline.test', p_token: TOKEN, p_typed_code: 'afabc12345' })
    expect(res.headers['set-cookie']).toBe(clearAffiliateCookie())
  })

  it('a failed attribution never fails the registration', async () => {
    h.rpc.mockResolvedValueOnce({ data: 'biz-1', error: null })
      .mockResolvedValueOnce({ data: null, error: { code: '57014', message: 'timeout' } })
    const res = await register(valid, { cookie: `ch_aff=${TOKEN}` })
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ ok: true })
    expect(res.headers['set-cookie']).toBeUndefined()
  })

  it('the client cannot choose the affiliate, rate or commission', async () => {
    h.rpc.mockResolvedValue({ data: 'biz-1', error: null })
    await register({ ...valid, affiliate_id: 'x', commission_rate: 99, referring_affiliate: 'me' })
    expect(Object.keys(h.rpc.mock.calls[0][1].p_business).sort()).toEqual(['email', 'name', 'owner', 'state'])
  })
})

describe('POST /api/affiliate-signup', () => {
  const s = { createUser: vi.fn() }
  let signup
  beforeEach(async () => {
    vi.stubEnv('AUTH_EMAIL_MIN_RESPONSE_MS', '0')
    s.createUser.mockReset().mockResolvedValue({ data: { user: { id: 'u1' } }, error: null })
    h.sendAuthEmail.mockReset().mockResolvedValue({ ok: true, sent: true, status: 'sent' })
    vi.doMock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc: (...a) => h.rpc(...a), auth: { admin: { createUser: (...a) => s.createUser(...a) } } }) }))
    vi.resetModules()
    signup = (await import('../_handlers/affiliate-signup.js')).default
  })
  const post = async (body, ip = `198.51.100.${++ipCounter}`) => {
    const res = response()
    await signup({ method: 'POST', headers: { 'x-forwarded-for': ip }, body }, res)
    return res
  }

  it('creates an unconfirmed account with no password and sends the affiliate_setup link', async () => {
    const res = await post({ email: ' Promoter@Example.com ', password: 'hunter2', full_name: '<b>x</b>' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ ok: true, status: 'sent' })
    expect(s.createUser).toHaveBeenCalledWith({ email: 'promoter@example.com', email_confirm: false, user_metadata: { signup_source: 'affiliate' } })
    expect(JSON.stringify(s.createUser.mock.calls)).not.toContain('hunter2')
    const sent = h.sendAuthEmail.mock.calls[0][0]
    expect(sent).toMatchObject({ action: 'affiliate_setup', email: 'promoter@example.com', app: 'carehub',
      redirectTo: 'https://carefindhub.com/reset-password?welcome=1&portal=affiliate' })
    expect(sent).not.toHaveProperty('fullName')
  })

  it('answers the same for a new and an existing account (no enumeration)', async () => {
    s.createUser.mockResolvedValueOnce({ data: null, error: { message: 'A user with this email address has already been registered' } })
    const existing = await post({ email: 'owner@shop.test' })
    expect(existing.body).toEqual((await post({ email: 'new@shop.test' })).body)
  })

  it('never says "sent" when nothing was sent', async () => {
    const said = async (result) => { h.sendAuthEmail.mockResolvedValueOnce(result); return (await post({ email: 'x@shop.test' })).body }
    expect(await said({ ok: true, sent: true, status: 'failed' })).toEqual({ ok: true, status: 'failed' })
    expect(await said({ ok: true, sent: false, limited: true, status: 'limited' })).toEqual({ ok: true, status: 'limited' })
    expect(await said({ ok: true, sent: false, status: 'cooldown', retryAfter: 36 })).toEqual({ ok: true, status: 'cooldown', retryAfter: 36 })
    expect(await said({ ok: true, sent: true, status: 'queued' })).toEqual({ ok: true, status: 'queued' })
    h.sendAuthEmail.mockRejectedValueOnce(new Error('outbox down'))
    expect((await post({ email: 'x@shop.test' })).body).toEqual({ ok: true, status: 'failed' })
  })

  it('resends from an old link to its own address, creating no account and never echoing the address', async () => {
    h.rpc.mockResolvedValueOnce({ data: 'Promoter@x.test', error: null })
    const token = 'b'.repeat(56)
    const res = await post({ token_hash: token })
    expect(h.rpc).toHaveBeenCalledWith('auth_link_recipient', { p_token_hash: token })
    expect(h.sendAuthEmail.mock.calls[0][0]).toMatchObject({ action: 'affiliate_setup', email: 'promoter@x.test' })
    expect(s.createUser).not.toHaveBeenCalled()
    expect(res.body).toEqual({ ok: true, status: 'sent' })
    h.rpc.mockResolvedValueOnce({ data: null, error: null })
    expect((await post({ token_hash: 'c'.repeat(56) })).body).toEqual({ ok: true, status: 'unknown_link' })
    expect(h.sendAuthEmail).toHaveBeenCalledTimes(1)
    expect((await post({ token_hash: '<x>' })).statusCode).toBe(400)
  })

  it('validates the address and rate limits one visitor', async () => {
    expect((await post({ email: 'nope' })).statusCode).toBe(400)
    expect((await post({ email: ['a@b.co'] })).statusCode).toBe(400)
    const codes = []
    for (let i = 0; i < 6; i++) codes.push((await post({ email: `p${i}@x.test` }, '203.0.113.77')).statusCode)
    expect(codes).toEqual([200, 200, 200, 200, 200, 429])
  })
})
