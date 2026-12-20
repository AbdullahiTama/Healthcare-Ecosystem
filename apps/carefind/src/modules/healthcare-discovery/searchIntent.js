// Where a plain-language search from the home page should open.
//
// The home page offers one box ("What do you need?") instead of asking people to choose between Products, Facilities
// and Professionals first. This reads words for a kind of place or a kind of professional and opens the matching
// discovery tab; anything else is treated as a medicine or product name. It is a keyword rule, deliberately simple and
// predictable: the discovery screen still shows its tabs, so a wrong guess is one tap from the right one.
//
// It never interprets symptoms or suggests a medicine: "headache" opens a product search for that word, nothing more.
//
// Named services (a scan, antenatal care, a malaria test...) open Find a service (/care) for that service: that screen
// shows who lists it and how sure that is. Only names of services are matched, never symptoms.

import { parseFacilityType } from './facilityTypes.js'

// Sources only; each use builds its own RegExp so no `lastIndex` state is shared between calls.
// Specific before general: "CT scan" must not be read as an ultrasound "scan". Words that are also product searches
// ("delivery", "dental" floss) need a service word with them.
const SERVICE_WORDS = [
  { slug: 'ct-scan', source: String.raw`\b(?:ct scans?|cat scans?)\b` },
  { slug: 'mri', source: String.raw`\b(?:mri(?: scans?)?)\b` },
  { slug: 'x-ray', source: String.raw`\b(?:x-?rays?)\b` },
  { slug: 'ultrasound', source: String.raw`\b(?:ultra-?sound|(?:baby |pregnancy |abdominal )?scans?|sonograph(?:y|er))\b` },
  { slug: 'antenatal-care', source: String.raw`\b(?:ante-?natal|anc|pregnancy check-?ups?|prenatal)\b` },
  { slug: 'delivery-services', source: String.raw`\b(?:delivery services?|give birth|labou?r ward|birth(?:ing)? cent(?:re|er)s?)\b` },
  { slug: 'family-planning', source: String.raw`\b(?:family planning|contraception)\b` },
  { slug: 'postnatal-care', source: String.raw`\b(?:post-?natal)\b` },
  { slug: 'malaria-test', source: String.raw`\b(?:malaria (?:test|rdt)|mp test)\b` },
  { slug: 'full-blood-count', source: String.raw`\b(?:full blood count|fbc)\b` },
  { slug: 'blood-glucose', source: String.raw`\b(?:blood (?:sugar|glucose) (?:test|check))\b` },
  { slug: 'pregnancy-test', source: String.raw`\b(?:pregnancy test)\b` },
  { slug: 'dental', source: String.raw`\b(?:dental (?:care|clinic|check-?ups?|treatment)|dentistry)\b` },
  { slug: 'eye-care', source: String.raw`\b(?:eye (?:test|care|clinic|check-?ups?))\b` },
  { slug: 'physiotherapy', source: String.raw`\b(?:physio(?:therapy)?)\b` },
  { slug: 'blood-transfusion', source: String.raw`\b(?:blood transfusion|blood bank)\b` },
]
// Emergency words open the emergency help page (call 112 first), not a list.
const EMERGENCY = String.raw`\b(?:emergency|a ?& ?e|casualty|ambulance)\b`

const FACILITY_WORDS = [
  { type: 'pharmacy', source: String.raw`\b(?:pharmac(?:y|ies)|chemists?|drug ?stores?|patent medicine stores?)\b` },
  { type: 'hospital', source: String.raw`\b(?:hospitals?|clinics?|medical cent(?:re|er)s?|health cent(?:re|er)s?|maternity)\b` },
  { type: 'laboratory', source: String.raw`\b(?:labs?|laborator(?:y|ies)|diagnostics?(?: cent(?:re|er)s?)?|test cent(?:re|er)s?)\b` },
]
const PROFESSION = String.raw`\b(?:doctors?|physicians?|nurses?|midwi(?:fe|ves)|dentists?|pharmacists?|specialists?|surgeons?|physiotherapists?|optometrists?|paediatricians?|pediatricians?|gyn(?:a)?ecologists?|cardiologists?|dermatologists?|psychiatrists?|psychologists?|dietitians?|nutritionists?)\b`
const TITLE = String.raw`^\s*(?:dr|pharm)\b\.?`
// Location phrases are dropped everywhere: the place has its own field, and "near me" is not a product name.
const NEAR = String.raw`\b(?:near me|nearby|close to me|around me)\b`
// Request phrasing is dropped only from place and professional searches. A product name is left exactly as typed
// (apart from NEAR), because short words are part of names: "Vitamin A", "Get Well tea".
const REQUEST = String.raw`\b(?:i need|looking for|find|a|an|the|in|at|for)\b`

const re = (source, flags = 'i') => new RegExp(source, flags)
const squash = (text) => text.replace(/\s+/g, ' ').trim()

/**
 * @param {{ q?: string, place?: string }} input  what the visitor typed, and an optional state, city or area
 * @returns {string} a /search URL with tab, q, type and state as needed
 */
export function searchIntentUrl({ q = '', place = '' } = {}) {
  const text = squash(String(q).replace(re(NEAR, 'gi'), ' '))
  const params = new URLSearchParams()

  const where = squash(String(place))
  if (re(EMERGENCY).test(text)) return '/emergency'
  const service = SERVICE_WORDS.find(({ source }) => re(source).test(text))
  if (service) {
    const care = new URLSearchParams({ service: service.slug })
    if (where) care.set('place', where)
    return `/care?${care.toString()}`
  }

  const facility = FACILITY_WORDS.find(({ source }) => re(source).test(text))
  if (facility) {
    params.set('tab', 'businesses')
    params.set('type', parseFacilityType(facility.type))
    const rest = squash(text.replace(re(facility.source, 'gi'), ' ').replace(re(REQUEST, 'gi'), ' '))
    if (rest) params.set('q', rest)
  } else if (re(PROFESSION).test(text) || re(TITLE).test(text)) {
    params.set('tab', 'professionals')
    const rest = squash(text.replace(re(PROFESSION, 'gi'), ' ').replace(re(TITLE), ' ').replace(re(REQUEST, 'gi'), ' '))
    if (rest) params.set('q', rest)
  } else {
    params.set('tab', 'products')
    if (text) params.set('q', text)
  }

  if (where) params.set('state', where)
  return `/search?${params.toString()}`
}
