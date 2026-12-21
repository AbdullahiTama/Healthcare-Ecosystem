// Patient-facing facility categories for discovery, and the stored `businesses.business_type` values each one covers.
//
// One place for the mapping so the home page, the search screen and the repository agree. Only values the schema
// actually stores are listed (directory CHECK in carehub_20261027_directory_field_link: pharmacy, hospital, clinic,
// laboratory, distributor, retail, other; plus the live CareHub types). There is no separate imaging or diagnostic-centre
// type today, so "Laboratories" is the only diagnostics entry until one exists: we do not invent a category that no
// business can belong to.

import { t } from '../../i18n/index.js'

// `label` and `singular` are the English; screens show the reader's language from ui.facility.<key>(.singular).
export const FACILITY_TYPES = [
  { key: 'pharmacy', label: 'Pharmacies', singular: 'pharmacy', values: ['pharmacy'] },
  { key: 'hospital', label: 'Hospitals & clinics', singular: 'hospital or clinic', values: ['hospital', 'clinic'] },
  { key: 'laboratory', label: 'Laboratories', singular: 'laboratory', values: ['laboratory'] },
]

const BY_KEY = new Map(FACILITY_TYPES.map((t) => [t.key, t]))

// A ?type= value from a URL is untrusted: anything that is not a known key means "all facilities".
export function parseFacilityType(value) {
  const key = String(value ?? '').trim().toLowerCase()
  return BY_KEY.has(key) ? key : ''
}

export function facilityTypeValues(key) {
  return BY_KEY.get(key)?.values ?? null
}

export function facilityTypeLabel(key) {
  return BY_KEY.get(key)?.label ?? 'All facilities'
}

// The empty-state sentence for a facility search that found nothing, worded for what was actually asked.
// `text` is the i18n lookup for the reader's language (useText()); English by default.
export function noFacilitiesMessage({ type, location, bookableOnly }, text = (key, vars) => t(key, 'en', vars)) {
  const what = type && BY_KEY.has(type)
    ? text('ui.search.noneOfType', { type: text(`ui.facility.${type}.singular`) })
    : text('ui.search.noneAny')
  return text('ui.search.noneFound', {
    what,
    booking: bookableOnly ? ` ${text('ui.search.acceptBooking')}` : '',
    where: location ? ` ${text('ui.care.inPlace', { place: location })}` : '',
  })
}

// Search text is placed inside a PostgREST or() filter, where , ( ) " \ * % : have meaning. Drop them so a query such as
// "St. Mary's (Ikeja)" searches for its words instead of breaking or changing the filter.
export function filterSafe(q) {
  return String(q ?? '').replace(/[,()"\\*%:]/g, ' ').replace(/\s+/g, ' ').trim()
}

export const FACILITY_PAGE_SIZE = 20
