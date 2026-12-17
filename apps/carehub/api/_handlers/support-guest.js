// POST /api/support-guest   { action: 'start' | 'conversation' | 'reply' | 'upload' | 'file', ... }
//
// Public. The Help chat for visitors who are not signed in (carehub_20270405). The browser never talks to the guest
// database functions directly: they are service-role only, and this handler is the one door.
//
//   start         { name, email, category, message, website }  -> { token, id, reference, subject, live_key }
//   conversation  { token }                                     -> the customer view of that one conversation
//   reply         { token, message, files? }                    -> { status, message_id }
//   upload        { token, type }                               -> { path, signed_url }  (carehub_20270406)
//   file          { token, id }                                 -> { url, name, type }    (carehub_20270406)
//
// Files: `upload` asks the database for a fresh path in this conversation's folder of the private bucket
// `support-files` and returns a one-time signed upload URL; the browser PUTs the file there directly (it never passes
// through this function). Sending `reply` with `files: [{ path, name }]` attaches them; the database checks each object
// exists, was uploaded for this conversation by the server (no owner), and reads its size and type from storage.
// `file` returns a 5-minute signed link to one attachment of this conversation (never an internal note's).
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
  upload: createRateLimiter({ windowMs: 60_000, max: 20 }),
  file: createRateLimiter({ windowMs: 60_000, max: 120 }),
}
export const SUPPORT_FILES_BUCKET = 'support-files'
// The types the bucket accepts, with the extension the database expects for each.
export const FILE_EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf' }
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PATH_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|gif|pdf)$/

// At most 5 { path, name } pairs of the right shape; anything else is dropped (the database re-checks everything).
export function cleanFiles(files) {
  if (!Array.isArray(files)) return []
  return files.slice(0, 6)
    .filter((f) => f && typeof f === 'object' && typeof f.path === 'string' && PATH_RE.test(f.path))
    .map((f) => ({ path: f.path, name: text(f.name, 200) }))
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

  if (action === 'upload') {
    const ext = FILE_EXTENSIONS[body.type]
    if (!ext) return res.status(400).json({ error: 'Only pictures (JPEG, PNG, WebP, GIF) and PDF files can be sent.' })
    const { data: path, error } = await supabase.rpc('support_guest_file_slot', { p_token_hash: tokenHash, p_ext: ext })
    if (error) return fail(res, error, 'upload')
    const { data, error: signError } = await supabase.storage.from(SUPPORT_FILES_BUCKET).createSignedUploadUrl(path)
    if (signError || !data?.signedUrl) return fail(res, signError || {}, 'upload signing')
    return res.status(200).json({ path, signed_url: data.signedUrl })
  }

  if (action === 'file') {
    if (typeof body.id !== 'string' || !UUID_RE.test(body.id)) return res.status(404).json({ error: 'File not found.' })
    const { data: file, error } = await supabase.rpc('support_guest_file', { p_token_hash: tokenHash, p_attachment_id: body.id })
    if (error) return error.code === '42501' ? res.status(404).json({ error: 'File not found.' }) : fail(res, error, 'file')
    const { data, error: signError } = await supabase.storage.from(SUPPORT_FILES_BUCKET).createSignedUrl(file.path, 300)
    if (signError || !data?.signedUrl) return fail(res, signError || {}, 'file signing')
    res.setHeader('Cache-Control', 'no-store')
    return res.status(200).json({ url: data.signedUrl, name: file.name, type: file.type })
  }

  // reply: the three-argument form only when there are files, so this works before carehub_20270406 is applied
  const files = cleanFiles(body.files)
  const args = { p_token_hash: tokenHash, p_message: text(body.message, MAX_MESSAGE + 100) }
  if (files.length) args.p_files = files
  const { data, error } = await supabase.rpc('support_guest_reply', args)
  if (error) return fail(res, error, 'reply')
  return res.status(200).json({ status: data.status, message_id: data.message_id })
}
