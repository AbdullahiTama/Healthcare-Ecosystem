// Where a plain-language search from the home page should open.
//
// The home page offers one box ("What do you need?") instead of asking people to choose between Products, Facilities
// and Professionals first. This reads words for a kind of place or a kind of professional and opens the matching
// discovery tab; anything else is treated as a medicine or product name. It is a keyword rule, deliberately simple and
// predictable: the discovery screen still shows its tabs, so a wrong guess is one tap from the right one.
//
// It never interprets symptoms or suggests a medicine: "headache" opens a product search for that word, nothing more.

import { parseFacilityType } from './facilityTypes.js'

// Sources only; each use builds its own RegExp so no `lastIndex` state is shared between calls.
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

  const where = squash(String(place))
  if (where) params.set('state', where)
  return `/search?${params.toString()}`
}
