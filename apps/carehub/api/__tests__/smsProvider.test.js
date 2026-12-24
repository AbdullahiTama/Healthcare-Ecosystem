// @vitest-environment node
// The Sendozi adapter against the answers shown in its API documentation (read 2026-12-24), not captured from its sandbox.
import { describe, it, expect, vi } from 'vitest'
import crypto from 'node:crypto'
import { sendozi, readSendResult } from '../_lib/sms/sendozi.js'
import { adapters } from '../_lib/sms/adapters.js'

const provider = { key: 'sendozi', status: 'sandbox', base_url: 'https://api.sendozi.com', secret_name: 'SMS_SENDOZI_API_KEY', webhook_secret_name: 'SMS_SENDOZI_WEBHOOK_SECRET' }
const env = { SMS_SENDOZI_API_KEY: 'sk_test_abc', SMS_SENDOZI_WEBHOOK_SECRET: 'whsec' }
const reply = (status, body) => ({ status, text: async () => JSON.stringify(body) })
const person = { id: 'r1', phone: '+2348030000001', body: 'Hi', segments: 1 }

describe('safety before any request', () => {
  it.each([[{ base_url: 'https://evil.test' }, env, 'wrong_address'], [{ base_url: 'https://sendozi.com.evil.test' }, env, 'wrong_address'], [{ base_url: 'http://api.sendozi.com' }, env, 'wrong_address'], [{}, {}, 'key_missing'],
    [{}, { SMS_SENDOZI_API_KEY: 'sk_live_x' }, 'live_key_in_test_mode'], [{ status: 'live' }, env, 'test_key_in_live_mode'], [{}, env, null]])('%o', async (over, e, expected) => {
    const p = { ...provider, ...over }, fetchImpl = vi.fn(async () => reply(202, { success: true, data: { message_id: 'm' } }))
    expect(sendozi.problem(p, e)).toBe(expected)
    const [r] = await sendozi.send({ provider: p, route: 'transactional', sender: 'Hope', recipients: [person], env: e, fetchImpl })
    expect(fetchImpl).toHaveBeenCalledTimes(expected ? 0 : 1); expect(r.outcome).toBe(expected ? 'retry' : 'accepted')
  })
  it('no fake or test provider can be reached', () => expect(Object.keys(adapters)).toEqual(['sendozi']))
})

describe('sending', () => {
  it('sends the documented request, with the same key and the same bytes whenever the same message is tried again', async () => {
    const calls = []; const fetchImpl = async (u, o) => { calls.push([String(u), o]); return reply(202, { success: true, data: { batch_id: 'bat_1', message_id: 'm1', accepted_count: 1, estimated_cost_kobo: 1400 } }) }
    const r = await sendozi.send({ provider, route: 'transactional', sender: 'Hope', recipients: [person], env, fetchImpl })
    await sendozi.send({ provider, route: 'transactional', sender: 'Hope', recipients: [person], env, fetchImpl }); expect(calls[1][1].body).toBe(calls[0][1].body); expect(calls[1][1].headers['Idempotency-Key']).toBe('r1')
    await sendozi.send({ provider, route: 'promotional', sender: 'Hope', recipients: [person], env, fetchImpl })
    expect(r).toEqual([{ recipient_id: 'r1', outcome: 'accepted', provider_message_id: 'm1' }])
    expect(calls[0][0]).toBe('https://api.sendozi.com/v1/sms/send'); expect(calls[0][1].headers).toMatchObject({ Authorization: 'Bearer sk_test_abc', 'Idempotency-Key': 'r1' })
    expect(JSON.parse(calls[0][1].body)).toEqual({ sender: 'Hope', message: 'Hi', route: 'transactional', recipient: '+2348030000001' })
    expect(JSON.parse(calls[2][1].body)).toEqual({ sender: 'Hope', message: 'Hi', route: 'promotional', recipient: '+2348030000001' }); expect(calls[2][1].headers['Idempotency-Key']).toBe('r1')
  })
  it.each([[202, { success: true, data: {} }, 'unknown'], [401, {}, 'retry'], [429, {}, 'retry'], [409, { error: { code: 'idempotency_conflict' } }, 'unknown'], [500, {}, 'unknown'], [503, null, 'unknown'], [302, null, 'unknown']])('%s %o is %s', (status, data, outcome) => expect(readSendResult({ status, data }).outcome).toBe(outcome))
  it.each([[400, 'recipient_dnd', 'rejected', 'dnd'], [400, 'recipient_suppressed', 'rejected', 'recipient_suppressed'], [400, 'message_policy_violation', 'rejected', 'message_policy_violation'], [403, 'sender_id_not_approved', 'rejected', 'sender_id_not_approved'],
    [403, 'insufficient_balance', 'retry', 'provider_balance'], [403, 'kyc_required', 'retry', 'provider_refused_account'], [429, 'rate_limit_exceeded', 'retry', 'rate_limited'], [503, 'queue_unavailable', 'retry', 'provider_busy'], [503, 'provider_not_configured', 'unknown', 'provider_not_configured'], [500, 'internal_error', 'unknown', 'internal_error']])(
    '%s %s is %s (%s)', (status, code, outcome, error) => expect(readSendResult({ status, data: { success: false, error: { code } } })).toEqual({ outcome, error }))
  it('a timeout or dropped connection is unknown; a connection never made may be tried again', async () => {
    const run = async (err) => (await sendozi.send({ provider, route: 'promotional', sender: 'H', recipients: [person], env, fetchImpl: async () => { throw err } }))[0].outcome
    expect(await run(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe('unknown'); expect(await run(Object.assign(new Error('x'), { cause: { code: 'ECONNRESET' } }))).toBe('unknown'); expect(await run(Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } }))).toBe('retry')
  })
})

describe('delivery reports', () => {
  const now = Date.parse('2027-01-05T08:00:00Z')
  const signed = (body, { stamp = String(now / 1000), secret = 'whsec' } = {}) => { const rawBody = Buffer.from(JSON.stringify(body)); return { rawBody, provider, env, now, headers: { 'x-sendozi-timestamp': stamp, 'x-sendozi-signature': crypto.createHmac('sha256', secret).update(`${stamp}.`).update(rawBody).digest('hex') } } }
  it('accepts only a fresh, correctly signed body', () => {
    const body = { id: 'evt_msg_m1_delivered', event: 'message.delivered', created_at: '2027-01-05T07:59:59.870Z', data: { message_id: 'm1', status: 'delivered', delivered_at: '2027-01-05T07:59:58.000Z', error: null } }
    expect(sendozi.webhook(signed(body))).toMatchObject({ ok: true, events: [{ eventId: 'm1:delivered', messageId: 'm1', status: 'delivered', reason: null, at: '2027-01-05T07:59:58.000Z' }] })
    expect(sendozi.webhook(signed(body, { secret: 'other' })).ok).toBe(false); expect(sendozi.webhook(signed(body, { stamp: String(now / 1000 - 301) })).ok).toBe(false)
    const tampered = signed(body); tampered.rawBody = Buffer.from('{"event":"message.delivered","data":{"message_id":"m2"}}'); expect(sendozi.webhook(tampered).ok).toBe(false)
    expect(sendozi.webhook({ ...signed(body), env: {} }).ok).toBe(false); expect(sendozi.webhook({ ...signed(body), headers: {} }).ok).toBe(false)
  })
  it.each([['RECIPIENT_DND', 'dnd'], ['recipient_dnd', 'dnd_skipped'], ['DELIVERY_UNCONFIRMED', 'delivery_unconfirmed'], ['delivery_expired', 'delivery_expired']])('a failure says why: %s', (code, reason) =>
    expect(sendozi.webhook(signed({ event: 'message.failed', data: { message_id: 'm1', status: 'failed', delivered_at: null, error: { code, message: 'x' } } })).events[0]).toMatchObject({ raw: 'failed', status: 'failed', reason }))
  it('handed to the network is never called delivered', () => expect(sendozi.webhook(signed({ event: 'message.sent', data: { message_id: 'm1', status: 'accepted' } })).events[0]).toMatchObject({ raw: 'sent', status: null }))
  it.each([['test.ping', { message: 'x' }], ['batch.completed', { batch_id: 'b' }], ['wallet.low_balance', { balance_kobo: 1 }]])('%s is accepted and changes nothing', (event, data) => expect(sendozi.webhook(signed({ event, data }))).toEqual({ ok: true, events: [] }))
  it('asks for one message', async () => {
    expect(await sendozi.status({ provider, messageId: 'm/1', env, fetchImpl: async (u) => { expect(String(u)).toBe('https://api.sendozi.com/v1/messages/m%2F1'); return reply(200, { success: true, data: { status: 'expired', error: { code: 'delivery_expired' } } }) } })).toEqual({ raw: 'expired', status: 'failed', reason: 'delivery_expired' })
    expect(await sendozi.status({ provider, messageId: 'x', env, fetchImpl: async () => reply(404, {}) })).toBe(null)
  })
})
