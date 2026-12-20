// Turns one registry facility (as the HFR API returns it) into the row registry_apply_page stores, or a reason it was
// rejected. Pure: no network, no database. Uses the field paths from the confirmed schema, never guessed names.
import { createHash } from 'node:crypto'
import { readPath } from './schema.js'

const MAX = { id: 128, name: 300, text: 300, address: 500, phone: 60, email: 200, website: 300 }

function text(value, max = MAX.text) {
  if (value == null) return null
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const s = String(value).replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim()
  return s ? s.slice(0, max) : null
}

function coordinate(value, min, max) {
  if (value == null || value === '') return null
  const n = typeof value === 'number' ? value : Number(String(value).trim())
  return Number.isFinite(n) && n >= min && n <= max ? n : null
}

function email(value) {
  const s = text(value, MAX.email)
  return s && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s.toLowerCase() : null
}

function website(value) {
  const s = text(value, MAX.website)
  if (!s) return null
  const withScheme = /^https?:\/\//i.test(s) ? s : `https://${s}`
  try {
    const u = new URL(withScheme)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null
  } catch {
    return null
  }
}

function timestamp(value) {
  if (value == null || value === '') return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

export function ownershipCategory(raw, ownershipValues = {}) {
  const v = (raw == null ? '' : String(raw)).trim().toLowerCase()
  if (!v) return 'unknown'
  const has = (list) => Array.isArray(list) && list.some((x) => String(x).trim().toLowerCase() === v)
  if (has(ownershipValues.public)) return 'public'
  if (has(ownershipValues.private)) return 'private'
  return 'unknown'
}

// Stable JSON (keys sorted) so the same record always hashes the same, whatever order the API sends keys in.
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
}

export function payloadHash(raw) {
  return createHash('sha256').update(stableStringify(raw)).digest('hex')
}

// -> { ok: true, row } | { ok: false, externalId, reason }
export function normalizeFacility(raw, schema) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, externalId: null, reason: 'Not a facility object.' }
  const f = schema.fields
  const get = (key) => (f[key] ? readPath(raw, f[key]) : undefined)
  const externalId = text(get('externalId'), MAX.id)
  if (!externalId) return { ok: false, externalId: null, reason: 'Missing registry identifier.' }
  const name = text(get('name'), MAX.name)
  if (!name) return { ok: false, externalId, reason: 'Missing facility name.' }

  let latitude = coordinate(get('latitude'), -90, 90)
  let longitude = coordinate(get('longitude'), -180, 180)
  // Half a pair, or the (0, 0) placeholder, is no location (never an invented one).
  if (latitude == null || longitude == null || (latitude === 0 && longitude === 0)) { latitude = null; longitude = null }

  const ownership = text(get('ownership'))
  return {
    ok: true,
    row: {
      external_id: externalId,
      facility_code: text(get('facilityCode'), MAX.id),
      name,
      facility_type: text(get('facilityType')),
      ownership,
      ownership_category: ownershipCategory(ownership, schema.ownershipValues),
      level_of_care: text(get('levelOfCare')),
      registry_status: text(get('registryStatus')),
      address: text(get('address'), MAX.address),
      state: text(get('state')),
      lga: text(get('lga')),
      ward: text(get('ward')),
      city: text(get('city')),
      latitude,
      longitude,
      phone: text(get('phone'), MAX.phone),
      email: email(get('email')),
      website: website(get('website')),
      source_updated_at: timestamp(get('updatedAt')),
      payload_hash: payloadHash(raw),
      payload: raw,
    },
  }
}
