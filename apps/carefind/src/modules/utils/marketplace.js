// Shared marketplace helpers: price visibility, sale-type tagging and
// distance calculation. Single definitions so every buyer view (Search,
// product detail, featured rails, seller dashboards) renders the same way.

// Sale types, their labels and the allowed unit-per-sale-type matrix come
// from the shared package so CareHub and CareFind are always in agreement.
export {
  SALE_TYPES,
  SALE_TYPE_LABELS,
  UNITS_BY_SALE_TYPE,
  ALL_UNITS,
  UNIT_LABELS,
  unitsForSaleType,
  isUnitValidForSaleType,
  unitLabel,
  saleUnitError,
} from '@care-ecosystem/shared-marketplace'

// Contact deep links (WhatsApp / tel) also live in the shared package — the
// CareHub CareFind module preview builds the same links, so the Nigerian
// number normalisation stays in one place. Re-exported here so existing buyer
// views keep their `whatsappLink`/`telLink` import paths.
export { whatsappLink, telLink } from '@care-ecosystem/shared-marketplace'

// Price visibility: one rule for the screens and the pages served to search engines (src/lib/priceVisibility.js).
export { isRxRestricted, canShowPrice, shopPriceKobo, noPriceLabel } from '../../lib/priceVisibility.js'

// Locations and distance: one rule for the screens and the server-rendered pages (src/lib/geo.js).
export {
  validCoords, coordsFrom, businessCoords, productCoords, haversineMeters, distanceMeters, formatDistance, distanceLabel,
} from '../../lib/geo.js'

export function saleTypeColor(type) {
  if (type === 'wholesale' || type === 'distributor') return '#7c3aed'
  return '#0E6F5A'
}
