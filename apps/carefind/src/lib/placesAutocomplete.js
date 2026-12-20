// Place suggestions for the care search (prompt 3.5): Places API (New) through the Maps JavaScript API.
//
// * AutocompleteSuggestion.fetchAutocompleteSuggestions with an AutocompleteSessionToken. The chosen prediction's
//   toPlace() carries that token into the Place Details (New) call (fetchFields) that ends the session; a new token
//   then starts the next one. Google bills the session as one unit only when the token is used this way.
// * Nigeria only (includedRegionCodes), biased to the patient's position when they chose to share it.
// * Place Details asks for three fields only: location, formattedAddress, addressComponents.
// * Nothing from Google is stored: the chosen state and rounded coordinates go into the page address (the patient's
//   own browser) and into the search request, and are not saved. Suggestions never create or import a facility.
// * The browser key (VITE_GOOGLE_MAPS_BROWSER_KEY) must have "Places API (New)" enabled. Without it, or without a
//   key, the field stays a plain text box.
import { loadGoogleMaps } from '@care-ecosystem/design-system/components/maps/mapEngine'
import { GOOGLE_MAPS_KEY } from '../components/maps/mapProvider.js'

export const MIN_CHARS = 3
export const DEBOUNCE_MS = 300
export const DETAIL_FIELDS = ['location', 'formattedAddress', 'addressComponents']
const BIAS_RADIUS_M = 50000

/** The Places library, or null when Google Maps is not configured or cannot load. */
export async function loadPlacesLibrary({ apiKey = GOOGLE_MAPS_KEY, load = loadGoogleMaps } = {}) {
  if (!apiKey) return null
  try {
    const gm = await load(apiKey)
    if (typeof gm.importLibrary !== 'function') return null
    const lib = await gm.importLibrary('places')
    return lib?.AutocompleteSuggestion && lib?.AutocompleteSessionToken ? lib : null
  } catch (e) {
    console.warn('[places] autocomplete unavailable:', e?.message)
    return null
  }
}

/** Google's state name in the form CareFind stores ("Lagos State" -> "Lagos", the FCT as "FCT"). */
export function normaliseState(name) {
  const s = String(name || '').trim()
  if (!s) return ''
  if (/federal capital territory|^abuja$|^fct$/i.test(s)) return 'FCT'
  return s.replace(/\s+state$/i, '')
}

/** The search filters for a chosen place: its state, its rounded position (about 100 m), and a label to show. */
export function placeSelection(place) {
  const comps = place?.addressComponents || []
  const of = (type) => comps.find((c) => (c.types || []).includes(type))
  const state = normaliseState(of('administrative_area_level_1')?.longText)
  const lat = typeof place?.location?.lat === 'function' ? place.location.lat() : place?.location?.lat
  const lng = typeof place?.location?.lng === 'function' ? place.location.lng() : place?.location?.lng
  const ok = Number.isFinite(lat) && Number.isFinite(lng)
  return {
    state,
    coords: ok ? { lat: Math.round(lat * 1000) / 1000, lng: Math.round(lng * 1000) / 1000 } : null,
    label: place?.formattedAddress || state,
  }
}

/** A session of suggestion requests ending in one details request. */
export function createPlacesSession(lib, { coords = null } = {}) {
  let token = new lib.AutocompleteSessionToken()
  return {
    async suggest(input) {
      const text = String(input || '').trim()
      if (text.length < MIN_CHARS) return []
      const request = { input: text, sessionToken: token, includedRegionCodes: ['ng'], language: 'en' }
      if (coords) request.locationBias = { center: { lat: coords.lat, lng: coords.lng }, radius: BIAS_RADIUS_M }
      const { suggestions } = await lib.AutocompleteSuggestion.fetchAutocompleteSuggestions(request)
      return (suggestions || []).map((s) => s.placePrediction).filter(Boolean).slice(0, 5).map((p) => ({
        id: p.placeId,
        main: p.mainText?.toString() || p.text?.toString() || '',
        secondary: p.secondaryText?.toString() || '',
        prediction: p,
      }))
    },
    async choose(suggestion) {
      const place = suggestion.prediction.toPlace()
      try {
        await place.fetchFields({ fields: DETAIL_FIELDS })
      } finally {
        token = new lib.AutocompleteSessionToken() // the session ends with the details call, whatever its outcome
      }
      return placeSelection(place)
    },
  }
}
