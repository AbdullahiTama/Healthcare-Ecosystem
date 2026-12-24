// Sendozi adapter. Built from Sendozi's API documentation (sendozi.com/docs, read 2026-12-24: sms-api, transactional-sms, idempotency,
// messages-and-batches, webhooks, errors); it has NOT been run against Sendozi's sandbox or network. Anything the documents leave open is treated as "unknown", never as sent.
//
// Every adapter offers:
//   problem(provider, env)                      null, or why it cannot be used (missing key, wrong kind of key, wrong address)
//   send({ provider, route, sender, recipients, env, fetchImpl }) -> [{ recipient_id, outcome, provider_message_id, billed_units, error }]
//        outcome: accepted (with the provider's message id) | rejected (will never be sent) | retry (certainly not taken) | unknown (may have been taken)
//   status({ provider, messageId, env, fetchImpl }) -> { raw, status, reason } | null
//   webhook({ rawBody, headers, provider, env, now }) -> { ok, events: [{ eventId, messageId, raw, status, reason, at }] }
//   measure(text)                               how the provider counts billable parts
import crypto from 'node:crypto'
import { measure } from '../../../src/modules/bulk-sms/services/segments.js'

const TIMEOUT_MS = 8000
const CONCURRENCY = 10
const FINAL = { delivered: 'delivered', failed: 'failed', expired: 'failed', cancelled: 'failed' }
// Refusals that say something about the account, not the message: nothing was taken, and it may work once the account is put right.
const ACCOUNT = { insufficient_balance: 'provider_balance', wallet_frozen: 'provider_balance', rate_limit_exceeded: 'rate_limited', queue_unavailable: 'provider_busy', wallet_unavailable: 'provider_busy' }

const keyOf = (provider, env) => String(env[provider.secret_name] || '').trim()

function problem(provider, env = process.env) {
  let host = ''
  try { const u = new URL(provider.base_url); if (u.protocol === 'https:' && !u.port && !u.username) host = u.hostname } catch { /* reported below */ }
  // The key goes only to the provider itself, whatever address someone types into the settings.
  if (host !== 'sendozi.com' && !host.endsWith('.sendozi.com')) return 'wrong_address'
  const key = keyOf(provider, env)
  if (!key) return 'key_missing'
  // Test mode with a live key would spend money; live mode with a test key would charge businesses for nothing.
  if (provider.status === 'sandbox' && !key.startsWith('sk_test_')) return 'live_key_in_test_mode'
  if (provider.status === 'live' && key.startsWith('sk_test_')) return 'test_key_in_live_mode'
  return null
}

async function call(url, { method = 'GET', key, body, idempotencyKey, fetchImpl = fetch }) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS)
  try {
    const res = await fetchImpl(url, {
      method, signal: ctl.signal, redirect: 'error',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let data = null
    try { data = JSON.parse(text) } catch { /* not JSON: judged by the status code */ }
    return { status: res.status, data }
  } finally { clearTimeout(timer) }
}

// Why a message did not arrive. RECIPIENT_DND met the block on the network and is charged; recipient_dnd was skipped beforehand and is not.
const failureOf = (d) => {
  const code = d?.error?.code
  if (!code) return null
  return code === 'RECIPIENT_DND' ? 'dnd' : code === 'recipient_dnd' ? 'dnd_skipped' : String(code).toLowerCase().slice(0, 80)
}
const codeOf = (d, status) => String(d?.error?.code ?? `http_${status}`).toLowerCase().replace(/[^a-z0-9_.-]+/g, '_').slice(0, 80)

export function readSendResult({ status, data }) {
  const code = codeOf(data, status)
  if (status >= 200 && status < 300 && data?.success !== false) {
    // message_id is present when exactly one recipient was accepted, which is what every request here asks for.
    const id = String(data?.data?.message_id ?? '')
    return id ? { outcome: 'accepted', provider_message_id: id } : { outcome: 'unknown', error: 'no_message_id' }
  }
  if (code === 'recipient_dnd') return { outcome: 'rejected', error: 'dnd' }
  if (ACCOUNT[code] || status === 429) return { outcome: 'retry', error: ACCOUNT[code] || 'rate_limited' }
  if (code.startsWith('sender_id_')) return { outcome: 'rejected', error: code }
  if ([401, 403].includes(status)) return { outcome: 'retry', error: 'provider_refused_account' }
  if ([400, 404, 413, 422].includes(status)) return { outcome: 'rejected', error: code }
  return { outcome: 'unknown', error: code } // 5xx, 408, 409 (the first request is still running) or anything unexpected: it may have been taken
}

async function sendOne({ provider, route, sender, r, key, fetchImpl }) {
  // A repeat must be the same request byte for byte, so nothing that changes between attempts may be added here.
  const body = { sender, message: r.body, route, recipient: r.phone }
  try {
    // The key is the recipient's own id: the same message, tried again, is the same request.
    const answer = await call(new URL('/v1/sms/send', provider.base_url), { method: 'POST', key, body, idempotencyKey: r.id, fetchImpl })
    return { recipient_id: r.id, ...readSendResult(answer) }
  } catch (e) {
    const code = e?.cause?.code || e?.code || ''
    // Only a connection that was never made proves nothing was taken.
    if (['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN'].includes(code)) return { recipient_id: r.id, outcome: 'retry', error: 'no_connection' }
    return { recipient_id: r.id, outcome: 'unknown', error: e?.name === 'AbortError' ? 'timeout' : 'connection_lost' }
  }
}

export const sendozi = {
  measure,
  problem,
  async send({ provider, route, sender, recipients, env = process.env, fetchImpl }) {
    const bad = problem(provider, env)
    if (bad) return recipients.map((r) => ({ recipient_id: r.id, outcome: 'retry', error: bad }))
    const key = keyOf(provider, env)
    const out = [], queue = [...recipients]
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      for (let r = queue.shift(); r; r = queue.shift()) out.push(await sendOne({ provider, route, sender, r, key, fetchImpl }))
    }))
    return out
  },
  async status({ provider, messageId, env = process.env, fetchImpl }) {
    if (problem(provider, env)) return null
    const { status, data } = await call(new URL(`/v1/messages/${encodeURIComponent(messageId)}`, provider.base_url), { key: keyOf(provider, env), fetchImpl })
    const raw = status === 200 ? String(data?.data?.status || '').toLowerCase() : ''
    return raw ? { raw, status: FINAL[raw] || null, reason: failureOf(data.data) } : null
  },
  webhook({ rawBody, headers, provider, env = process.env, now = Date.now() }) {
    const secret = String(env[provider.webhook_secret_name] || '')
    const stamp = String(headers['x-sendozi-timestamp'] || ''), given = String(headers['x-sendozi-signature'] || '').toLowerCase()
    if (!secret || !/^\d{10,13}$/.test(stamp) || !/^[0-9a-f]{64}$/.test(given)) return { ok: false, events: [] }
    const at = Number(stamp) * (stamp.length > 11 ? 1 : 1000)
    if (Math.abs(now - at) > 5 * 60_000) return { ok: false, events: [] }
    const expected = crypto.createHmac('sha256', secret).update(`${stamp}.`).update(rawBody).digest('hex')
    if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given))) return { ok: false, events: [] }
    let e
    try { e = JSON.parse(rawBody.toString('utf8')) } catch { return { ok: false, events: [] } }
    const type = String(e?.event ?? ''), d = e?.data, messageId = String(d?.message_id ?? '')
    const raw = type.replace(/^message\./, '').toLowerCase()
    if (!messageId || !raw) return { ok: true, events: [] } // batch, wallet, sender ID and test events
    const when = new Date(d.delivered_at ?? e.created_at ?? at)
    return { ok: true, events: [{ eventId: `${messageId}:${raw}`, messageId, raw, status: FINAL[raw] || null, reason: failureOf(d), at: (Number.isNaN(when.getTime()) ? new Date(at) : when).toISOString() }] }
  },
}
