/** What is wrong with a typed markup, or undefined. The database applies the same limits. */
export function markupError(value, optional = false) {
  const v = String(value ?? '').trim()
  if (!v) return optional ? undefined : 'Enter the markup'
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 && n <= 1000 ? undefined : 'From 0 to 1000'
}

export const TIER_LABEL = { retail: 'Retail', wholesale: 'Wholesale', cost: 'Cost' }
export const ORIGIN_LABEL = { manual: 'Set by hand', auto: 'Automatic', bulk: 'Bulk update' }
export const originLabel = (o) => ORIGIN_LABEL[o] || 'Not recorded'

// Why a product is left out of a bulk update.
export const SKIP_LABEL = {
  missing_cost: 'No valid cost price',
  manual: 'Set by hand',
  unknown: 'Set before CareHub recorded how',
  unchanged: 'Already this price',
}
