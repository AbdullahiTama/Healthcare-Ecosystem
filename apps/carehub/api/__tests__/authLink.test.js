import { describe, it, expect, beforeEach, vi } from 'vitest'
const rpc = vi.hoisted(() => vi.fn())
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc }) }))
import handler from '../_handlers/auth-link.js'

const TOKEN = 'a1'.repeat(28)
const post = async (body, method = 'POST') => {
  const res = { statusCode: 0, body: null }
  res.status = (c) => { res.statusCode = c; return res }
  res.json = (v) => { res.body = v; return res }
  await handler({ method, headers: { 'x-forwarded-for': '10.1.1.1' }, body }, res)
  return res
}
beforeEach(() => { rpc.mockReset(); vi.stubEnv('SUPABASE_URL', 'https://s.test'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'k') })

describe('POST /api/auth-link', () => {
  it('returns why a link does not work and nothing about the account', async () => {
    rpc.mockResolvedValue({ data: { status: 'superseded', expires_at: 'e', newer_issued_at: 'n', user_id: 'u', email: 'x' }, error: null })
    const res = await post({ token_hash: TOKEN })
    expect(rpc).toHaveBeenCalledWith('auth_link_status', { p_token_hash: TOKEN })
    expect(res.body).toEqual({ status: 'superseded', expiresAt: 'e', newerIssuedAt: 'n' })
  })
  it('does not query for a malformed token', async () => {
    for (const t of [undefined, '', '<script>', ['x'], 'short']) expect((await post({ token_hash: t })).body).toEqual({ status: 'unknown' })
    expect(rpc).not.toHaveBeenCalled()
  })
  it('a database failure is not reported as a bad link', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202' } })
    expect((await post({ token_hash: TOKEN })).statusCode).toBe(503)
  })
  it('POST only', async () => { expect((await post({}, 'GET')).statusCode).toBe(405) })
})
