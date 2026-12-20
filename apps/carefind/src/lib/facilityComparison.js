// Comparing healthcare providers (prompt 6.2). Up to three CareFind listings side by side on the facts a patient
// weighs: the service they need and whether it is available, distance, consultation fee, the service's price, opening
// hours, insurance, what has been checked, and accessibility.
//
// Deliberately NOT a score or a ranking: the information is incomplete and uneven (most listings state no fee, few
// services are confirmed), and a number built from it would mislead. Each cell says what the provider or a record
// states, in the same words as the facility page, or "Not stated". Columns keep the order the patient chose.
import { ACCESS_TEXT, availabilityLabel, insuranceLabel, priceLabel, verificationLabel } from './careLabels.js'
import { distanceMeters, formatDistance, businessCoords } from './geo.js'

export const MAX_COMPARE = 3
export const NOT_STATED = 'Not stated'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The listing ids in a ?ids= value: valid UUIDs, no repeats, at most three, in the order given. */
export function parseCompareIds(value) {
  const out = []
  for (const raw of String(value || '').split(',')) {
    const id = raw.trim().toLowerCase()
    if (UUID_RE.test(id) && !out.includes(id)) out.push(id)
    if (out.length === MAX_COMPARE) break
  }
  return out
}

export function comparePath(ids, serviceSlug) {
  const p = new URLSearchParams({ ids: ids.join(',') })
  if (serviceSlug) p.set('service', serviceSlug)
  return `/care/compare?${p.toString()}`
}

const naira = (kobo) => `₦${Math.round(Number(kobo) / 100).toLocaleString('en-NG')}`

/** A consultation fee as the provider stated it. 0 is the provider's statement of no fee; null is not stated. */
export function feeText(kobo, showPrices) {
  if (showPrices === false) return 'Ask the provider (prices not shown)'
  if (kobo === null || kobo === undefined || kobo === '' || !Number.isFinite(Number(kobo))) return NOT_STATED
  return Number(kobo) === 0 ? 'No fee (provider says)' : `${naira(kobo)} (provider says)`
}

function serviceCell(services, serviceSlug) {
  if (!serviceSlug) return null
  if (services === null) return { text: NOT_STATED }
  const s = (services || []).find((x) => x.service_slug === serviceSlug)
  // Not listing a service is not the same as not offering it: say so rather than "No".
  if (!s) return { text: 'Not listed by this provider: call to ask', tone: 'unknown' }
  const a = availabilityLabel(s)
  return { text: a.text, tone: a.tone, price: priceLabel(s) }
}

/**
 * The comparison table: one entry per facility (in the order chosen), each with the same rows.
 * facility: { business, services (array|null), records ({ verifications, insurance, accessibility }|null), error }
 */
export function buildComparison(facilities, { serviceSlug = null, serviceName = null, coords = null } = {}) {
  return facilities.map((f) => {
    if (f.error || !f.business) {
      return { id: f.id, missing: true, name: f.error ? 'Could not be loaded' : 'No longer listed on CareFind' }
    }
    const b = f.business
    const rec = f.records || {}
    const at = businessCoords(b)
    const meters = coords && at ? distanceMeters(coords, at) : null
    const checks = rec.verifications ? rec.verifications.map(verificationLabel).filter(Boolean) : null
    const plans = rec.insurance
      ? rec.insurance.map((l) => {
          const text = insuranceLabel({ ...l, scheme_name: l.insurance_schemes?.name })
          return text && l.plan_name ? `${text} Plan: ${l.plan_name}.` : text
        }).filter(Boolean)
      : null
    const access = rec.accessibility
      ? rec.accessibility.filter((a) => a.status === 'available').map((a) => ACCESS_TEXT[a.feature] || a.feature)
      : null
    return {
      id: b.id,
      business: b,
      name: b.name,
      place: [b.business_type, [b.city, b.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || NOT_STATED,
      distance: meters !== null ? `${formatDistance(meters)} in a straight line` : null,
      service: serviceSlug ? { name: serviceName || 'The service', ...serviceCell(f.services, serviceSlug) } : null,
      feeInPerson: feeText(b.physical_consultation_fee, b.show_prices),
      feeOnline: feeText(b.online_consultation_fee, b.show_prices),
      hours: typeof b.hours === 'string' && b.hours.trim() ? b.hours.trim() : NOT_STATED,
      insurance: plans === null ? NOT_STATED : (plans.length ? plans : ['No insurance listing on CareFind']),
      checks: checks === null ? NOT_STATED : (checks.length ? checks : ['No checks recorded yet: the details come from the provider']),
      accessibility: access === null ? NOT_STATED : (access.length ? [`Provider says: ${access.join(', ')}`] : [NOT_STATED]),
      phone: b.phone || null,
      bookable: Boolean(b.booking_enabled),
    }
  })
}

// ── The patient's selection: kept for this browser tab only (sessionStorage), never sent anywhere. ──────────────────
const KEY = 'carefind_compare_ids'
const listeners = new Set()
let cache = null

function read() {
  if (cache) return cache
  try { cache = parseCompareIds((typeof sessionStorage !== 'undefined' && sessionStorage.getItem(KEY)) || '') } catch { cache = [] }
  return cache
}
function write(ids) {
  cache = ids
  try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(KEY, ids.join(',')) } catch { /* private mode: in memory only */ }
  listeners.forEach((l) => l())
}

export const compareSelection = {
  get: read,
  subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
  /** -> 'added' | 'removed' | 'full' */
  toggle(id) {
    const ids = read()
    if (ids.includes(id)) { write(ids.filter((x) => x !== id)); return 'removed' }
    if (ids.length >= MAX_COMPARE) return 'full'
    write([...ids, id])
    return 'added'
  },
  clear() { write([]) },
  /** Tests only. */
  _reset() { cache = null; listeners.clear() },
}
