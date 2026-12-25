// One live link per account: the cooldown, the issuance ledger, honest delivery status and where a link may point.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { EmailService } from '../EmailService.js'
import { sendAuthEmail, trustedRedirect } from '../authEmail.js'
import { affiliateSetup } from '../templates/CareHub/index.js'

const generateLink = vi.fn()
let rpc, rowStatus, updates, enqueue

function client() {
  const q = (result) => {
    const o = {}
    for (const m of ['select', 'eq', 'gte', 'in']) o[m] = () => o
    o.maybeSingle = async () => ({ data: { status: rowStatus }, error: null })
    o.then = (res) => Promise.resolve(result).then(res)
    return o
  }
  return {
    auth: { admin: { generateLink } },
    rpc: (...a) => rpc(...a),
    from: () => ({ select: () => q({ count: 0, error: null }), update: (patch) => { updates.push(patch); return q({ error: null }) } }),
  }
}
const send = (extra = {}) => sendAuthEmail({
  action: 'affiliate_setup', email: 'P@x.test', app: 'carehub', supabase: client(),
  redirectTo: 'https://carefindhub.com/reset-password?welcome=1&portal=affiliate', ...extra,
})

beforeEach(() => {
  rowStatus = 'sent'; updates = []
  rpc = vi.fn(async (name) => ({ data: name === 'auth_link_begin' ? { status: 'ok', id: 'iss-1' } : null, error: null }))
  generateLink.mockReset()
  generateLink.mockResolvedValue({ data: { properties: { hashed_token: 'h1', verification_type: 'recovery' }, user: { id: 'u1' } }, error: null })
  enqueue = vi.spyOn(EmailService.prototype, 'enqueue').mockResolvedValue({ id: 'row-1' })
  vi.spyOn(EmailService.prototype, 'processBatch').mockResolvedValue({})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('issuing a link', () => {
  it('records the link and reports it sent only when the provider accepted it', async () => {
    expect(await send()).toEqual({ ok: true, sent: true, status: 'sent' })
    expect(rpc.mock.calls).toEqual([
      ['auth_link_begin', { p_email: 'p@x.test', p_purpose: 'affiliate_setup', p_cooldown_seconds: 60 }],
      ['auth_link_attach', { p_id: 'iss-1', p_token_hash: 'h1' }],
      ['auth_link_delivered', { p_id: 'iss-1', p_sent: true }],
    ])
  })

  it('a rejected e-mail is reported failed and does not start a cooldown', async () => {
    rowStatus = 'failed'
    expect((await send()).status).toBe('failed')
    expect(rpc).toHaveBeenLastCalledWith('auth_link_delivered', { p_id: 'iss-1', p_sent: false })
  })

  it('an e-mail waiting for a retry is reported queued', async () => {
    rowStatus = 'retrying'
    expect((await send()).status).toBe('queued')
  })

  it('inside the cooldown no link is minted, so the one already sent keeps working', async () => {
    rpc = vi.fn(async () => ({ data: { status: 'cooldown', retry_after: 36 }, error: null }))
    expect(await send()).toEqual({ ok: true, sent: false, status: 'cooldown', retryAfter: 36 })
    expect(generateLink).not.toHaveBeenCalled()
    expect(enqueue).not.toHaveBeenCalled()
  })

  it('an administrator- or system-initiated link never waits', async () => {
    await send({ action: 'support_setup' })
    expect(rpc.mock.calls[0][1].p_cooldown_seconds).toBe(0)
  })

  it('cancels an older e-mail still waiting to be sent, whose link is now dead', async () => {
    await send()
    expect(updates).toEqual([{ status: 'cancelled', last_error: 'superseded_by_newer_link' }])
  })

  it('still sends when the ledger is not installed', async () => {
    rpc = vi.fn(async () => ({ data: null, error: { code: 'PGRST202' } }))
    expect((await send()).status).toBe('sent')
    expect(enqueue).toHaveBeenCalledTimes(1)
  })
})

describe('trustedRedirect', () => {
  const prod = { VERCEL_ENV: 'production', CAREHUB_APP_URL: 'https://carefindhub.com' }
  it('keeps CareHub links and their query', () => {
    expect(trustedRedirect('https://carefindhub.com/reset-password?portal=affiliate', prod)).toBe('https://carefindhub.com/reset-password?portal=affiliate')
  })
  it.each(['https://evil.example/reset-password', 'https://carefindhub.com.evil.example/x', 'https://carefindhub.com@evil.example/', 'javascript:alert(1)', 'http://localhost:5173/x', ''])(
    'never lets a token leave for %s', (url) => {
      expect(trustedRedirect(url, prod)).toBe('https://carefindhub.com/reset-password')
    })
  it('allows localhost and the preview deployment outside production', () => {
    expect(trustedRedirect('http://localhost:5173/reset-password', { VERCEL_ENV: 'preview' })).toBe('http://localhost:5173/reset-password')
    expect(trustedRedirect('https://x-git.vercel.app/reset-password', { VERCEL_ENV: 'preview', VERCEL_URL: 'x-git.vercel.app' })).toBe('https://x-git.vercel.app/reset-password')
  })
  it('a public reset request cannot send the token to another site', async () => {
    await send({ action: 'password_reset', redirectTo: 'https://evil.example/steal' })
    expect(enqueue.mock.calls[0][0].payload.resetLink).toMatch(/^https:\/\/carefindhub\.com\/reset-password\?token_hash=h1/)
  })
})

it('the affiliate e-mail carries the whole link, the time asked and the 60-minute rule', () => {
  const link = 'https://carefindhub.com/reset-password?welcome=1&portal=affiliate&token_hash=abcdef&type=recovery'
  const out = affiliateSetup({ setupLink: link, requestedAt: '23:04' })
  expect(out.replaceAll('&amp;', '&')).toContain(`href="${link}"`)
  expect(out).toContain('23:04')
  expect(out).toMatch(/60 minutes/)
  expect(out).toMatch(/newest email/)
})
