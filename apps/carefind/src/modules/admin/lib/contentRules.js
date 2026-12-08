// What an admin may set on a platform story or a promotion, and how the two are checked. Pure: the screens
// (StoriesSection, PromotionsSection), the server (api/_handlers/admin-auth.js: create_/update_story,
// create_/update_promotion) and the tests share it, so the panel refuses exactly what the server refuses.
//
// Images are not checked here beyond "own bucket URL or nothing": the caller passes isOwnImage(url), which on the
// server is isOwnMediaUrl(url, bucket) (only files uploaded through the panel). Uploads happen before the save, and a
// failed upload stops the save (lib/adminUpload.js), so a story or promotion is never saved without the image chosen.

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const HOUR = 3600000
const DAY = 24 * HOUR
// Clock skew between the browser and the server: an "end now" sent a moment ago is still accepted.
const SKEW_MS = 2 * 60000

const parseTime = (v) => {
  if (v === null || v === undefined || v === '') return null
  if (typeof v !== 'string') return NaN
  const t = Date.parse(v)
  return Number.isNaN(t) ? NaN : t
}
const textOrNull = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)

// ── Stories ─────────────────────────────────────────────────────────────────

export const STORY_LIMITS = Object.freeze({ title: 140, body: 600, maxLifetimeMs: 7 * DAY })
export const STORY_COLUMNS = 'id, title, body, image_url, bg_color, created_at, expires_at, user_id, view_count, is_platform'
// The fields an edit may change, as the browser names them -> the column.
export const STORY_EDITABLE = Object.freeze({ title: 'title', body: 'body', imageUrl: 'image_url', bgColor: 'bg_color', expiresAt: 'expires_at' })
export const STORY_BACKGROUNDS = Object.freeze([
  { value: '#0f766e', label: 'Teal' }, { value: '#1e3a8a', label: 'Navy' }, { value: '#7c3aed', label: 'Purple' },
  { value: '#be123c', label: 'Rose' }, { value: '#b45309', label: 'Amber' }, { value: '#111827', label: 'Charcoal' },
])
const HEX = /^#[0-9a-f]{6}$/i
export const STORY_ENDS_IN = Object.freeze([
  { value: '1', label: '1 hour from now', hours: 1 }, { value: '6', label: '6 hours from now', hours: 6 },
  { value: '12', label: '12 hours from now', hours: 12 }, { value: '24', label: '24 hours from now', hours: 24 },
  { value: '48', label: '2 days from now', hours: 48 }, { value: '72', label: '3 days from now', hours: 72 },
  { value: '168', label: '7 days from now', hours: 168 },
])

export function storyStatus(s, now = Date.now()) {
  const end = parseTime(s?.expires_at)
  if (end !== null && !Number.isNaN(end) && end <= now) return { key: 'expired', label: 'Expired' }
  return { key: 'live', label: 'Showing now' }
}

// -> { ok: true, row } with the columns to store, or { ok: false, error, field }.
// `checkDates: false` (an edit that leaves the end time alone) keeps a stored end time as it is, even one in the past.
export function validateStory({ title, body, imageUrl, bgColor, expiresAt } = {}, { now = Date.now(), isOwnImage = () => true, checkDates = true } = {}) {
  for (const [field, v] of [['title', title], ['body', body], ['imageUrl', imageUrl], ['bgColor', bgColor], ['expiresAt', expiresAt]]) {
    if (v !== undefined && v !== null && typeof v !== 'string') return { ok: false, field, error: 'Send text for each field.' }
  }
  const t = textOrNull(title)
  const b = textOrNull(body)
  const img = textOrNull(imageUrl)
  if (t && t.length > STORY_LIMITS.title) return { ok: false, field: 'title', error: `Keep the title under ${STORY_LIMITS.title} characters.` }
  if (b && b.length > STORY_LIMITS.body) return { ok: false, field: 'body', error: `Keep the text under ${STORY_LIMITS.body} characters.` }
  if (!t && !b && !img) return { ok: false, field: 'form', error: 'A story needs a title, text or an image.' }
  if (img && !isOwnImage(img)) return { ok: false, field: 'imageUrl', error: 'The image must be uploaded through the panel.' }
  if (bgColor !== undefined && bgColor !== null && !HEX.test(bgColor)) return { ok: false, field: 'bgColor', error: 'Choose one of the background colours.' }
  const end = parseTime(expiresAt)
  if (Number.isNaN(end)) return { ok: false, field: 'expiresAt', error: 'The end time is not a valid date.' }
  if (checkDates && end !== null && (end < now - SKEW_MS || end > now + STORY_LIMITS.maxLifetimeMs)) {
    return { ok: false, field: 'expiresAt', error: 'A story can end now or up to 7 days from now.' }
  }
  return {
    ok: true,
    row: {
      title: t, body: b, image_url: img, bg_color: bgColor || '#0f766e',
      expires_at: end === null ? new Date(now + DAY).toISOString() : new Date(checkDates ? Math.max(end, now - SKEW_MS) : end).toISOString(),
    },
  }
}

// ── Promotions ──────────────────────────────────────────────────────────────

export const PROMOTION_LIMITS = Object.freeze({ title: 140, link: 2048, minDays: 1, maxDays: 90, maxAheadMs: 365 * DAY })
export const PROMOTION_EDITABLE = Object.freeze({ title: 'title', linkUrl: 'link_url', imageUrl: 'image_url', startsAt: 'starts_at', expiresAt: 'expires_at' })

// A web address a member can open: http(s), no credentials, no spaces. -> null when fine, otherwise the problem.
export function linkProblem(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string' || value.length > PROMOTION_LIMITS.link) return 'The link is too long.'
  let u
  try { u = new URL(value) } catch { return 'Enter a full web address starting with https://' }
  if (!['https:', 'http:'].includes(u.protocol)) return 'Enter a full web address starting with https://'
  if (u.username || u.password) return 'The link must not contain a user name or password.'
  if (!u.hostname.includes('.')) return 'Enter a full web address, for example https://carefind.app/offers'
  return null
}

// scheduled / active / expired, from the optional start and end. Mirrors the public read policy.
export function promotionStatus(p, now = Date.now()) {
  const start = parseTime(p?.starts_at)
  const end = parseTime(p?.expires_at)
  if (start && !Number.isNaN(start) && start > now) return { key: 'scheduled', label: 'Scheduled' }
  if (end && !Number.isNaN(end) && end <= now) return { key: 'expired', label: 'Ended' }
  return { key: 'active', label: end ? 'Running' : 'Running, no end date' }
}

// -> { ok: true, row } or { ok: false, error, field }. `scheduling` says whether the starts_at column exists; without it a
// start time is refused rather than silently dropped.
// `checkDates: false` (an edit that changes neither date) keeps the stored dates as they are, even past ones.
export function validatePromotion({ title, linkUrl, imageUrl, startsAt, expiresAt } = {}, { now = Date.now(), isOwnImage = () => true, scheduling = false, checkDates = true } = {}) {
  for (const [field, v] of [['title', title], ['linkUrl', linkUrl], ['imageUrl', imageUrl], ['startsAt', startsAt], ['expiresAt', expiresAt]]) {
    if (v !== undefined && v !== null && typeof v !== 'string') return { ok: false, field, error: 'Send text for each field.' }
  }
  const t = textOrNull(title)
  if (!t) return { ok: false, field: 'title', error: 'Give the promotion a title.' }
  if (t.length > PROMOTION_LIMITS.title) return { ok: false, field: 'title', error: `Keep the title under ${PROMOTION_LIMITS.title} characters.` }
  const link = textOrNull(linkUrl)
  const lp = linkProblem(link)
  if (lp) return { ok: false, field: 'linkUrl', error: lp }
  const img = textOrNull(imageUrl)
  if (img && !isOwnImage(img)) return { ok: false, field: 'imageUrl', error: 'The image must be uploaded through the panel.' }
  const start = parseTime(startsAt)
  const end = parseTime(expiresAt)
  if (Number.isNaN(start)) return { ok: false, field: 'startsAt', error: 'The start is not a valid date.' }
  if (Number.isNaN(end)) return { ok: false, field: 'expiresAt', error: 'The end is not a valid date.' }
  if (start !== null && !scheduling) return { ok: false, field: 'startsAt', error: 'Scheduling a start needs a database update that has not been applied yet.' }
  if (!checkDates) {
    const kept = { title: t, link_url: link, image_url: img, expires_at: end === null ? null : new Date(end).toISOString() }
    if (scheduling) kept.starts_at = start === null ? null : new Date(start).toISOString()
    return { ok: true, row: kept }
  }
  if (start !== null && start > now + PROMOTION_LIMITS.maxAheadMs) return { ok: false, field: 'startsAt', error: 'Start it within a year.' }
  if (end === null) return { ok: false, field: 'expiresAt', error: 'Choose when the promotion ends.' }
  if (end < now - SKEW_MS) return { ok: false, field: 'expiresAt', error: 'The end must be now or later.' }
  if (end > now + PROMOTION_LIMITS.maxAheadMs) return { ok: false, field: 'expiresAt', error: 'End it within a year.' }
  if (start !== null && end <= start) return { ok: false, field: 'expiresAt', error: 'The end must be after the start.' }
  if (end - Math.max(start ?? now, now) > PROMOTION_LIMITS.maxDays * DAY + SKEW_MS) {
    return { ok: false, field: 'expiresAt', error: `A promotion runs for at most ${PROMOTION_LIMITS.maxDays} days.` }
  }
  const row = { title: t, link_url: link, image_url: img, expires_at: new Date(Math.max(end, now - SKEW_MS)).toISOString() }
  if (scheduling) row.starts_at = start === null ? null : new Date(start).toISOString()
  return { ok: true, row }
}

// ── Edits ───────────────────────────────────────────────────────────────────

// For an edit: the browser sends `changes` (only fields from `editable`) and `expected` (the values it showed, as
// columns). -> { ok: true, merged } (browser-named fields: current values with the changes applied) or
// { ok: false, status, error }.
export function mergeEdit(current, changes, editable) {
  if (!isObject(changes) || !Object.keys(changes).length) return { ok: false, status: 400, error: 'Nothing to change.' }
  const extra = Object.keys(changes).filter((k) => !Object.prototype.hasOwnProperty.call(editable, k))
  if (extra.length) return { ok: false, status: 400, error: `These fields cannot be changed here: ${extra.slice(0, 5).join(', ')}.` }
  const merged = {}
  for (const [field, column] of Object.entries(editable)) merged[field] = Object.prototype.hasOwnProperty.call(changes, field) ? changes[field] : current[column] ?? null
  return { ok: true, merged }
}

const sameValue = (a, b) => {
  if ((a === null || a === undefined || a === '') && (b === null || b === undefined || b === '')) return true
  const ta = typeof a === 'string' ? Date.parse(a) : NaN
  const tb = typeof b === 'string' ? Date.parse(b) : NaN
  if (/\d{4}-\d{2}-\d{2}T/.test(String(a)) && !Number.isNaN(ta) && !Number.isNaN(tb)) return ta === tb
  return a === b
}

// Did someone change any of these columns since the browser read them?
export function changedSince(current, expected, columns) {
  if (!isObject(expected)) return columns
  return columns.filter((c) => !Object.prototype.hasOwnProperty.call(expected, c) || !sameValue(current[c], expected[c]))
}

// The columns whose stored value differs from the validated row: what the update writes.
export function diffRow(current, row) {
  return Object.fromEntries(Object.entries(row).filter(([c, v]) => !sameValue(current[c], v)))
}
