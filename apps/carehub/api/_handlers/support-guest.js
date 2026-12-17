// POST /api/support-guest   { action: 'start' | 'conversation' | 'reply', ... }
//
// Public. The Help chat for visitors who are not signed in (carehub_20270405). The browser never talks to the guest
// database functions directly: they are service-role only, and this handler is the one door.
//
//   start         { name, email, category, message, website }  -> { token, id, reference, subject, live_key }
//   conversation  { token }                                     -> the customer view of that one conversation
//   reply         { token, message }                            -> { status }
//
// The token is 32 random bytes (base64url) created here; the database stores only its SHA-256, so a database read
// cannot recover it. It is the visitor's only key to the conversation and is returned once, to the browser that
// started the chat. `website` is a honeypot: people never fill it in.
//
// Abuse controls: per-visitor rate limits here (per serverless instance) on top of the database's per-IP (hashed),
// per-address and global limits; strict input shapes; generic errors for anything unexpected.

import { createHash, randomBytes } from 'node:crypto'
import { createRateLimiter } from '@care-ecosystem/shared-payments'
import { supabase } from '../_lib/supabase.js'
import { visitorHash, clientIp } from '../_lib/affiliateAttribution.js'

const limits = {
  start: createRateLimiter({ windowMs: 10 * 60_000, max: 5 }),
  conversation: createRateLimiter({ windowMs: 60_000, max: 120 }),
  reply: createRateLimiter({ windowMs: 60_000, max: 20 }),
}
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
const MAX_MESSAGE = 5000

export const hashToken = (token) => createHash('sha256').update(token).digest('hex')
export const newToken = () => randomBytes(32).toString('base64url')

const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')

// Messages the database raises for people (validation, limits, closed) are safe to show; anything else is not.
function fail(res, error, where) {
  if (error?.code === '42501') return res.status(404).json({ error: 'Conversation not found.' })
  if (error?.code === 'P0001' && error.message) return res.status(400).json({ error: error.message })
  console.error(`[support-guest] ${where} failed:`, error?.code || error?.message)
  return res.status(500).json({ error: 'Support chat is unavailable right now. Please try again.' })
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
  const action = body.action
  if (!Object.hasOwn(limits, action)) return res.status(400).json({ error: 'Unknown action' })
  const ipHash = visitorHash(clientIp(req))
  if (!limits[action](ipHash || 'unknown')) return res.status(429).json({ error: 'Too many requests. Please wait a moment.' })

  if (action === 'start') {
    // A filled honeypot gets the same shape of failure as a real validation error, and nothing is stored.
    if (text(body.website, 200).trim()) return res.status(400).json({ error: 'Please check the form and try again.' })
    const token = newToken()
    const { data, error } = await supabase.rpc('support_guest_start', {
      p_token_hash: hashToken(token),
      p_ip_hash: ipHash,
      p_name: text(body.name, 200),
      p_email: text(body.email, 320),
      p_category: text(body.category, 60),
      p_message: text(body.message, MAX_MESSAGE + 100),
    })
    if (error) return fail(res, error, 'start')
    return res.status(200).json({ token, id: data.id, reference: data.reference, subject: data.subject, live_key: data.live_key, created_at: data.created_at })
  }

  if (typeof body.token !== 'string' || !TOKEN_RE.test(body.token)) return res.status(404).json({ error: 'Conversation not found.' })
  const tokenHash = hashToken(body.token)

  if (action === 'conversation') {
    const { data, error } = await supabase.rpc('support_guest_conversation', { p_token_hash: tokenHash })
    if (error) return fail(res, error, 'conversation')
    res.setHeader('Cache-Control', 'no-store')
    return res.status(200).json(data)
  }

  const { data, error } = await supabase.rpc('support_guest_reply', { p_token_hash: tokenHash, p_message: text(body.message, MAX_MESSAGE + 100) })
  if (error) return fail(res, error, 'reply')
  return res.status(200).json({ status: data.status, message_id: data.message_id })
}
