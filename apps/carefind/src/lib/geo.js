// Locations and distance for CareFind (Part C, item 12; docs/architecture/CareFind-Location-and-Distance.md).
// Dependency-free so the server-rendered pages (lib/seo/pages.js) use the same rule as the screens; re-exported from
// modules/utils/marketplace.js for the screens.
//
// One rule everywhere, the same as the database's valid_coordinates (carefind_20270209): a location is usable only
// when both values are finite numbers (or numeric strings, as Postgres numeric arrives), in range, and not (0, 0),
// which CareHub registration used to save as a placeholder.
export function validCoords(lat, lng) {
  if (lat == null || lng == null || lat === '' || lng === '') return null
  const la = Number(lat)
  const lo = Number(lng)
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return null
  if (Math.abs(la) > 90 || Math.abs(lo) > 180) return null
  if (la === 0 && lo === 0) return null
  return { lat: la, lng: lo }
}

// A row's location from either naming convention (latitude/longitude, then lat/lng), or null. Since
// carefind_20270209 the database keeps both pairs identical; reading either keeps older rows working.
export function coordsFrom(row) {
  if (!row) return null
  return validCoords(row.latitude, row.longitude) || validCoords(row.lat, row.lng)
}

// A business's saved location, or null.
export function businessCoords(biz) {
  return coordsFrom(biz)
}

// A product's location: a business product is where its business is (the owner's saved location, never a copy on
// the product); only a listing with no business (a personal seller) uses its own. The search function applies the
// same rule (carefind_20270209).
export function productCoords(product) {
  if (!product) return null
  if (product.business_id || product.businesses) return coordsFrom(product.businesses)
  return coordsFrom(product)
}

// Great-circle (haversine) distance in metres on a sphere of the mean Earth radius. The database uses the same
// formula and radius, so the browser and the server agree; checked against PostGIS's ellipsoid distance (within 0.6%).
export function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000
  const toRad = (d) => (d * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)))
}

// Metres between two locations, or null when either is not a usable location. Never a default or a guess.
export function distanceMeters(from, to) {
  const a = from && validCoords(from.lat, from.lng)
  const b = to && validCoords(to.lat, to.lng)
  if (!a || !b) return null
  const d = haversineMeters(a.lat, a.lng, b.lat, b.lng)
  return Number.isFinite(d) ? d : null
}

// Kilometres: "Under 0.1 km away", one decimal under 10 km ("3.4 km away"), whole kilometres beyond ("24 km away").
export function formatDistance(meters) {
  if (meters == null || typeof meters !== 'number' || !Number.isFinite(meters) || meters < 0) return null
  const km = meters / 1000
  if (km < 0.1) return 'Under 0.1 km away'
  if (km < 10) {
    const one = Math.round(km * 10) / 10
    return one < 10 ? `${one.toFixed(1)} km away` : '10 km away'
  }
  return `${Math.round(km).toLocaleString('en-NG')} km away`
}

export function distanceLabel(product, userCoords) {
  return formatDistance(distanceMeters(userCoords, productCoords(product)))
}
