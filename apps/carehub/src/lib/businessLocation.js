// A business's saved location, as the owner types it at registration and in Settings (Part C, item 12;
// docs/architecture/CareFind-Location-and-Distance.md, C-e). CareFind measures every distance to a business from this
// pair, so only a real location is saved; the database applies the same rule (valid_coordinates, carefind_20270209).
//
// checkBusinessLocation(latInput, lngInput) -> { value: { lat, lng } | null, error: string | null }
//   value null and error null: no location (both empty), which is allowed.

// Nigeria's extent, generously rounded: used only to catch a pair typed the wrong way round.
const NIGERIA = { latMin: 4, latMax: 14, lngMin: 2.6, lngMax: 14.7 }
const inNigeria = (lat, lng) => lat >= NIGERIA.latMin && lat <= NIGERIA.latMax && lng >= NIGERIA.lngMin && lng <= NIGERIA.lngMax

const blank = (v) => v == null || String(v).trim() === ''
const toNumber = (v) => (typeof v === 'number' ? v : Number(String(v).trim()))

export const LOCATION_ERRORS = {
  half: 'Enter both latitude and longitude, or leave both empty.',
  number: 'Latitude and longitude must be numbers, for example 6.4474 and 3.4359.',
  range: 'Latitude must be between -90 and 90, and longitude between -180 and 180.',
  zero: '0, 0 is not a real location. Enter your business’s coordinates, or leave both empty.',
  swapped: 'These look swapped. Latitude comes first (about 4 to 14 in Nigeria), then longitude (about 3 to 15).',
}

export function checkBusinessLocation(latInput, lngInput) {
  if (blank(latInput) && blank(lngInput)) return { value: null, error: null }
  if (blank(latInput) || blank(lngInput)) return { value: null, error: LOCATION_ERRORS.half }
  const lat = toNumber(latInput)
  const lng = toNumber(lngInput)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { value: null, error: LOCATION_ERRORS.number }
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return { value: null, error: LOCATION_ERRORS.range }
  if (lat === 0 && lng === 0) return { value: null, error: LOCATION_ERRORS.zero }
  if (!inNigeria(lat, lng) && inNigeria(lng, lat)) return { value: null, error: LOCATION_ERRORS.swapped }
  return { value: { lat, lng }, error: null }
}

// The saved pair as form text: latitude/longitude, else lat/lng; '' for none or the old (0, 0) placeholder. A pair
// that looks swapped is still shown, so the owner sees the warning when saving instead of it vanishing.
export function savedLocationText(row) {
  for (const [a, b] of [[row?.latitude, row?.longitude], [row?.lat, row?.lng]]) {
    const { error } = checkBusinessLocation(a, b)
    if (!blank(a) && !blank(b) && (!error || error === LOCATION_ERRORS.swapped)) {
      return { latitude: String(toNumber(a)), longitude: String(toNumber(b)) }
    }
  }
  return { latitude: '', longitude: '' }
}
