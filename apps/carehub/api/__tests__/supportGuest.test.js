// POST /api/support-guest: the only door for visitor chats. The database behaviour is covered by
// apps/carefind/src/test/support/customerSupport.db.test.js.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createHash } from 'node:crypto'

const h = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), signUpload: vi.fn(), sign: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({
  rpc: (...a) => h.rpc(...a),
  storage: { from: (bucket) => { h.from(bucket); return { createSignedUploadUrl: (...a) => h.signUpload(...a), createSignedUrl: (...a) => h.sign(...a) } } },
}) }))

import handler, { hashToken, newToken, cleanFiles } from '../_handlers/support-guest.js'

const response = () => {
  const res = { statusCode: 0, body: null, headers: {} }
  res.status = (c) => { res.statusCode = c; return res }
  res.json = (v) => { res.body = v; return res }
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
  return res
}
let ip = 0
const call = async (body, { method = 'POST', sameIp } = {}) => {
  const res = response()
  await handler({ method, headers: { 'x-forwarded-for': sameIp || `10.1.0.${++ip}` }, body }, res)
  return res
}
const START = { action: 'start', name: 'Ada', email: 'ada@x.test', category: 'payments', message: 'Charged twice' }

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('SUPABASE_URL', 'https://supabase.test')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key')
  vi.stubEnv('AFFILIATE_HASH_SALT', 'salt')
})

describe('POST /api/support-guest', () => {
  it('starts a chat: a fresh random token goes to the browser, only its hash and a hashed IP go to the database', async () => {
    h.rpc.mockResolvedValue({ data: { id: 't1', reference: 'SUP-2026-000001', subject: 'Charged twice', live_key: 'k1', created_at: 'now' }, error: null })
    const res = await call(START)
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ id: 't1', reference: 'SUP-2026-000001', live_key: 'k1' })
    expect(res.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const [fn, args] = h.rpc.mock.calls[0]
    expect(fn).toBe('support_guest_start')
    expect(args.p_token_hash).toBe(createHash('sha256').update(res.body.token).digest('hex'))
    expect(JSON.stringify(args)).not.toContain(res.body.token)
    expect(args.p_ip_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(args)).not.toContain('10.1.0.')
    expect(args).toMatchObject({ p_name: 'Ada', p_email: 'ada@x.test', p_category: 'payments', p_message: 'Charged twice' })
  })

  it('tokens are unique and hashed consistently', () => {
    const a = newToken(); const b = newToken()
    expect(a).not.toBe(b)
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('a filled honeypot stores nothing', async () => {
    const res = await call({ ...START, website: 'http://spam.test' })
    expect(res.statusCode).toBe(400)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('shows database validation messages and hides anything unexpected', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'Enter a valid email address.' } })
    expect((await call(START)).body).toEqual({ error: 'Enter a valid email address.' })
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "support_guest_access_token_hash_key"' } })
    const res = await call(START)
    expect(res.statusCode).toBe(500)
    expect(res.body.error).not.toMatch(/duplicate|constraint/)
  })

  it('reads and replies only with a well-formed token, sent as a hash', async () => {
    expect((await call({ action: 'conversation', token: 'short' })).statusCode).toBe(404)
    expect(h.rpc).not.toHaveBeenCalled()
    const token = newToken()
    h.rpc.mockResolvedValueOnce({ data: { ticket: { id: 't1' }, messages: [] }, error: null })
    const read = await call({ action: 'conversation', token })
    expect(read.statusCode).toBe(200)
    expect(read.headers['cache-control']).toBe('no-store')
    expect(h.rpc).toHaveBeenLastCalledWith('support_guest_conversation', { p_token_hash: hashToken(token) })
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'Conversation not found.' } })
    expect((await call({ action: 'conversation', token })).statusCode).toBe(404)
    h.rpc.mockResolvedValueOnce({ data: { status: 'awaiting_support', message_id: 'm1' }, error: null })
    const reply = await call({ action: 'reply', token, message: 'Thanks' })
    expect(reply.body).toEqual({ status: 'awaiting_support', message_id: 'm1' })
    expect(h.rpc).toHaveBeenLastCalledWith('support_guest_reply', { p_token_hash: hashToken(token), p_message: 'Thanks' })
  })

  it('files: an upload slot from the database, a one-time signed upload URL, only allowed types', async () => {
    const token = newToken()
    const path = 'a0000000-0000-4000-8000-000000000001/b0000000-0000-4000-8000-000000000002.png'
    expect((await call({ action: 'upload', token, type: 'image/svg+xml' })).statusCode).toBe(400)
    expect(h.rpc).not.toHaveBeenCalled()
    h.rpc.mockResolvedValueOnce({ data: path, error: null })
    h.signUpload.mockResolvedValueOnce({ data: { signedUrl: 'https://supabase.test/storage/v1/object/upload/sign/support-files/x?token=t' }, error: null })
    const res = await call({ action: 'upload', token, type: 'image/png' })
    expect(res.body).toEqual({ path, signed_url: expect.stringContaining('/upload/sign/') })
    expect(h.rpc).toHaveBeenLastCalledWith('support_guest_file_slot', { p_token_hash: hashToken(token), p_ext: 'png' })
    expect(h.from).toHaveBeenLastCalledWith('support-files')
    expect(h.signUpload).toHaveBeenLastCalledWith(path)
    // a closed conversation or a limit: the database's message
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'This conversation is closed.' } })
    expect((await call({ action: 'upload', token, type: 'image/png' })).body).toEqual({ error: 'This conversation is closed.' })
  })

  it('files: a 5-minute link to one attachment of this conversation only', async () => {
    const token = newToken()
    expect((await call({ action: 'file', token, id: '../etc' })).statusCode).toBe(404)
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'File not found.' } })
    expect((await call({ action: 'file', token, id: 'c0000000-0000-4000-8000-000000000003' })).statusCode).toBe(404)
    expect(h.sign).not.toHaveBeenCalled()
    h.rpc.mockResolvedValueOnce({ data: { path: 'p/q.png', name: 'error.png', type: 'image/png' }, error: null })
    h.sign.mockResolvedValueOnce({ data: { signedUrl: 'https://supabase.test/storage/v1/object/sign/support-files/p/q.png?token=s' }, error: null })
    const res = await call({ action: 'file', token, id: 'c0000000-0000-4000-8000-000000000003' })
    expect(res.body).toEqual({ url: expect.stringContaining('/object/sign/'), name: 'error.png', type: 'image/png' })
    expect(res.headers['cache-control']).toBe('no-store')
    expect(h.sign).toHaveBeenLastCalledWith('p/q.png', 300)
  })

  it('replies carry files only in the right shape; text-only replies keep the two-argument call', async () => {
    const token = newToken()
    const good = { path: 'a0000000-0000-4000-8000-000000000001/b0000000-0000-4000-8000-000000000002.pdf', name: 'invoice.pdf' }
    expect(cleanFiles([good, { path: '../../x' }, 'nope', { path: good.path.replace('.pdf', '.exe') }])).toEqual([good])
    expect(cleanFiles('x')).toEqual([])
    h.rpc.mockResolvedValueOnce({ data: { status: 'open', message_id: 'm2' }, error: null })
    await call({ action: 'reply', token, message: '', files: [good] })
    expect(h.rpc).toHaveBeenLastCalledWith('support_guest_reply', { p_token_hash: hashToken(token), p_message: '', p_files: [good] })
    h.rpc.mockResolvedValueOnce({ data: { status: 'open', message_id: 'm3' }, error: null })
    await call({ action: 'reply', token, message: 'Hi', files: [{ path: 'bad' }] })
    expect(h.rpc).toHaveBeenLastCalledWith('support_guest_reply', { p_token_hash: hashToken(token), p_message: 'Hi' })
  })

  it('rejects other methods and actions, and rate limits new chats per visitor', async () => {
    expect((await call(START, { method: 'GET' })).statusCode).toBe(405)
    expect((await call({ action: 'delete' })).statusCode).toBe(400)
    h.rpc.mockResolvedValue({ data: { id: 't', reference: 'r', subject: 's', live_key: 'k' }, error: null })
    const codes = []
    for (let i = 0; i < 7; i++) codes.push((await call(START, { sameIp: '10.9.9.9' })).statusCode)
    expect(codes.slice(0, 5)).toEqual([200, 200, 200, 200, 200])
    expect(codes.slice(5)).toEqual([429, 429])
  })
})
