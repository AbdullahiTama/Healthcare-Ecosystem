// Possible matches between an official registry record and an internal CareHub/CareFind business, for an admin to
// review. Nothing here links anything: a similar name alone never merges two records.
//
// Signals (each recorded as a reason so the reviewer sees why a pair was suggested):
//   name      token overlap of the normalised names (generic words such as "hospital" or "ltd" ignored)
//   location  within 150 m (strong) or 1 km (weak), from valid coordinates on both sides only
//   phone     the same Nigerian number in any of its written forms
//   area      same state, and same LGA or city
import { distanceMeters, validCoords } from '../../../src/lib/geo.js'

const GENERIC = new Set(['the', 'and', 'of', 'ltd', 'limited', 'nig', 'nigeria', 'plc', 'enterprises', 'ent', 'co',
  'hospital', 'hospitals', 'clinic', 'clinics', 'pharmacy', 'pharmacies', 'pharmaceutical', 'pharmaceuticals', 'medical',
  'centre', 'center', 'health', 'healthcare', 'laboratory', 'laboratories', 'lab', 'diagnostic', 'diagnostics', 'specialist',
  'general', 'primary', 'care', 'services', 'store', 'stores', 'chemist', 'phc'])

export function nameTokens(name) {
  return new Set(String(name || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((t) => t.length > 1 && !GENERIC.has(t)))
}

export function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D+/g, '')
  if (!digits) return null
  if (digits.startsWith('234') && digits.length === 13) return '0' + digits.slice(3)
  if (digits.length === 10 && !digits.startsWith('0')) return '0' + digits
  return digits.length >= 10 ? digits : null
}

const same = (a, b) => Boolean(a) && Boolean(b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase()

// -> { score: 0..1, reasons: string[] }
export function scoreMatch(registry, business) {
  const reasons = []
  let score = 0

  const a = nameTokens(registry.name)
  const b = nameTokens(business.name)
  if (a.size && b.size) {
    let common = 0
    a.forEach((t) => { if (b.has(t)) common++ })
    const jaccard = common / (a.size + b.size - common)
    if (jaccard >= 0.99) { score += 0.45; reasons.push('same name') } else if (jaccard >= 0.5) { score += 0.3; reasons.push('similar name') } else if (jaccard > 0) { score += 0.1; reasons.push('shares a name word') }
  }

  const ra = validCoords(registry.latitude, registry.longitude)
  const ba = validCoords(business.latitude, business.longitude)
  const d = ra && ba ? distanceMeters(ra, ba) : null
  if (d != null && d <= 150) { score += 0.3; reasons.push(`${Math.round(d)} m apart`) } else if (d != null && d <= 1000) { score += 0.1; reasons.push(`${(d / 1000).toFixed(1)} km apart`) }

  const rp = normalizePhone(registry.phone)
  if (rp && (rp === normalizePhone(business.phone) || rp === normalizePhone(business.whatsapp))) { score += 0.2; reasons.push('same phone') }

  if (same(registry.state, business.state)) {
    if (same(registry.lga, business.lga) || same(registry.city, business.city) || same(registry.lga, business.city)) { score += 0.05; reasons.push('same LGA or city') }
  }

  return { score: Math.min(1, Math.round(score * 1000) / 1000), reasons }
}

export const CANDIDATE_THRESHOLD = 0.35

// The candidates worth showing for one registry record, best first (at most `limit`).
export function rankCandidates(registry, businesses, { threshold = CANDIDATE_THRESHOLD, limit = 5 } = {}) {
  return (businesses || [])
    .map((business) => ({ business, ...scoreMatch(registry, business) }))
    .filter((c) => c.score >= threshold && c.reasons.some((r) => r !== 'same LGA or city'))
    .sort((x, y) => y.score - x.score)
    .slice(0, limit)
}
