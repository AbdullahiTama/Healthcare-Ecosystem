// The words CareFind uses for a service's availability, price, insurance listing and verification records
// (docs/carefind/HEALTHCARE_DISCOVERY_DATA_MODEL.md). One place, so the search card, the facility page and the
// comparison say the same thing. Every phrase says who said it and when; nothing becomes "available" or "verified"
// without the record behind it.

const fmtDate = (iso) => {
  const d = iso ? new Date(iso) : null
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : null
}

// The services patients ask for, by catalogue slug (carefind_20270413). Used when the catalogue cannot be read and by
// the home search. Names only: whether a facility offers one is never assumed from this list.
export const CARE_SERVICES = [
  { slug: 'general-outpatient', name: 'See a doctor (outpatient)', group: 'general' },
  { slug: 'emergency-department', name: 'Emergency department', group: 'general' },
  { slug: 'antenatal-care', name: 'Antenatal care', group: 'maternal_newborn' },
  { slug: 'delivery-services', name: 'Delivery services', group: 'maternal_newborn' },
  { slug: 'emergency-obstetric-care', name: 'Emergency obstetric care', group: 'maternal_newborn' },
  { slug: 'caesarean-section', name: 'Caesarean section', group: 'maternal_newborn' },
  { slug: 'postnatal-care', name: 'Postnatal care', group: 'maternal_newborn' },
  { slug: 'neonatal-care', name: 'Newborn care', group: 'maternal_newborn' },
  { slug: 'family-planning', name: 'Family planning', group: 'maternal_newborn' },
  { slug: 'laboratory-testing', name: 'Laboratory tests', group: 'diagnostics' },
  { slug: 'malaria-test', name: 'Malaria test', group: 'diagnostics' },
  { slug: 'full-blood-count', name: 'Full blood count', group: 'diagnostics' },
  { slug: 'blood-glucose', name: 'Blood sugar test', group: 'diagnostics' },
  { slug: 'pregnancy-test', name: 'Pregnancy test', group: 'diagnostics' },
  { slug: 'ultrasound', name: 'Ultrasound scan', group: 'diagnostics' },
  { slug: 'x-ray', name: 'X-ray', group: 'diagnostics' },
  { slug: 'ct-scan', name: 'CT scan', group: 'diagnostics' },
  { slug: 'mri', name: 'MRI', group: 'diagnostics' },
  { slug: 'dental', name: 'Dental care', group: 'specialist' },
  { slug: 'eye-care', name: 'Eye care', group: 'specialist' },
  { slug: 'paediatrics', name: "Children's doctor", group: 'specialist' },
  { slug: 'mental-health', name: 'Mental health', group: 'specialist' },
  { slug: 'physiotherapy', name: 'Physiotherapy', group: 'specialist' },
  { slug: 'hypertension-care', name: 'Blood pressure care', group: 'chronic' },
  { slug: 'diabetes-care', name: 'Diabetes care', group: 'chronic' },
  { slug: 'asthma-care', name: 'Asthma care', group: 'chronic' },
  { slug: 'blood-transfusion', name: 'Blood transfusion', group: 'general' },
  { slug: 'pharmacist-consultation', name: 'Talk to a pharmacist', group: 'pharmacy' },
]
const SERVICE_BY_SLUG = new Map(CARE_SERVICES.map((s) => [s.slug, s]))
export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/

export function serviceName(slug, catalogue) {
  return catalogue?.find?.((c) => c.slug === slug)?.name || SERVICE_BY_SLUG.get(slug)?.name || null
}

// A ?service= value from a URL is untrusted: only a well-formed slug passes (the server checks it again).
export function parseServiceSlug(value) {
  const s = String(value ?? '').trim().toLowerCase()
  return SLUG_RE.test(s) && s.length <= 60 ? s : ''
}

/**
 * Availability, as the provider stated it. `status` is the effective status from the server
 * (carefind_facility_services / search_care_facilities): expired confirmations arrive as 'confirmation_expired'.
 * -> { text, tone: 'confirmed' | 'paused' | 'unknown' | 'none' }
 */
export function availabilityLabel({ availability_status: status, availability_confirmed_at: at } = {}) {
  const when = fmtDate(at)
  switch (status) {
    case 'provider_confirmed':
      return { text: when ? `Available: confirmed by the provider on ${when}` : 'Available: confirmed by the provider', tone: 'confirmed' }
    case 'temporarily_unavailable':
      return { text: when ? `Temporarily unavailable (provider, ${when})` : 'Temporarily unavailable (provider)', tone: 'paused' }
    case 'not_offered':
      return { text: 'Not offered here', tone: 'none' }
    case 'confirmation_expired':
      return { text: when ? `Last confirmed ${when}: call to check it is still available` : 'Call to check it is still available', tone: 'unknown' }
    case 'patient_reported':
      return { text: 'Reported by a patient, not confirmed by the provider: call to check', tone: 'unknown' }
    default:
      return { text: 'Listed by the provider: call to confirm it is available', tone: 'unknown' }
  }
}

/**
 * Where to look for other providers when this one cannot deliver a service (not offered, or paused by the provider):
 * a CareFind search for the same catalogue service, or for its name. null when the service is available or unknown,
 * so the profile never suggests leaving a provider that may well offer it. -> string | null
 */
export function alternativesPath(s = {}) {
  if (!['not_offered', 'temporarily_unavailable'].includes(s.availability_status)) return null
  if (s.service_slug) return `/care?service=${encodeURIComponent(s.service_slug)}`
  const name = typeof s.name === 'string' ? s.name.trim() : ''
  return name ? `/care?q=${encodeURIComponent(name)}` : '/care'
}

const naira = (kobo) => `₦${Math.round(Number(kobo) / 100).toLocaleString('en-NG')}`

/** A price in the shape the provider gave it. Never computes or guesses a figure. -> string */
export function priceLabel(s = {}) {
  const min = Number.isFinite(Number(s.price_min_kobo)) && s.price_min_kobo !== null ? Number(s.price_min_kobo) : null
  const max = Number.isFinite(Number(s.price_max_kobo)) && s.price_max_kobo !== null ? Number(s.price_max_kobo) : null
  switch (s.price_type) {
    case 'fixed': {
      // A fixed price is the existing business_services.price_kobo column.
      const fixed = s.price_kobo !== null && Number.isFinite(Number(s.price_kobo)) ? Number(s.price_kobo) : null
      return fixed != null ? naira(fixed) : 'Contact the provider for the price'
    }
    case 'starting_from': return min != null ? `From ${naira(min)}` : 'Contact the provider for the price'
    case 'range': return min != null && max != null ? `${naira(min)} – ${naira(max)}` : 'Contact the provider for the price'
    case 'requires_assessment': return 'Price after assessment'
    case 'unavailable': return 'Price not available'
    default: return 'Contact the provider for the price'
  }
}

/** The small print that goes with a price, or null. */
export function priceNote(s = {}) {
  const parts = []
  if (s.price_type && !['contact_provider', 'requires_assessment', 'unavailable'].includes(s.price_type)) {
    if (s.price_includes_all_components === false) parts.push('May not include every part of the service')
    const when = fmtDate(s.price_updated_at)
    if (when) parts.push(`price updated ${when}`)
  }
  if (s.price_conditions) parts.push(String(s.price_conditions))
  return parts.length ? parts.join(' · ') : null
}

/** How a search result relates to the service asked for (search_care_facilities.service_match). */
export function serviceMatchLabel(row = {}, serviceLabel = 'this service') {
  if (row.kind === 'registry') return `Official registry record: services are not listed. Call to ask about ${serviceLabel}.`
  if (row.service_match === 'listed') return null // the service's own availability line says it
  if (row.service_match === 'facility_type_only') return `Not listed by this provider. Facilities of this type often offer ${serviceLabel}: call to check.`
  return null
}

/** Insurance, in the words of the listing's source. listing: facility_insurance_listings row with scheme_name. */
export function insuranceLabel({ listing_status: status, scheme_name: scheme = 'the scheme', verified_at: at } = {}) {
  const when = fmtDate(at)
  if (status === 'listed_in_network') return `Listed in the ${scheme} network${when ? ` (checked ${when})` : ''}. Ask your scheme what your plan covers.`
  if (status === 'provider_reported') return `The provider says they accept ${scheme}: check with your scheme before you go.`
  return null
}

// Accessibility features (facility_accessibility_features.feature), in plain words. Always shown as the provider's
// statement: CareFind does not inspect premises.
export const ACCESS_TEXT = {
  wheelchair_access: 'wheelchair access', ramp: 'ramp', accessible_toilet: 'accessible toilet',
  accessible_consultation_room: 'accessible consultation room', lift: 'lift', accessible_parking: 'accessible parking',
  sign_language: 'sign language', communication_assistance: 'communication help',
}

const VERIFICATION_TEXT = {
  facility_identity: 'Facility identity checked',
  registry_record_matched: 'Matches an official Federal registry record',
  professional_credential: 'Professional credential checked',
  professional_licence: 'Professional licence checked',
  pharmacy_premises: 'Pharmacy premises licence checked',
  nhia_network_listing: 'NHIA network listing checked',
  service_availability: 'Service availability checked',
  provider_claim_approved: 'Ownership of this listing confirmed',
}

/** One verification record in words: what was checked, against what, when. Expired records say so. */
export function verificationLabel({ kind, source, verified_at: at, expired } = {}) {
  const what = VERIFICATION_TEXT[kind]
  if (!what) return null
  const when = fmtDate(at)
  const against = source ? ` against ${source}` : ''
  return `${what}${against}${when ? `, ${when}` : ''}${expired ? ' (expired: may no longer apply)' : ''}`
}
