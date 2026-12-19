// A product's reorder level (pharmacy feedback 2026-12, item 3).
//
// The level is the user's: whatever whole number they enter is kept, 0 included. Only when nothing was entered does
// the app use DEFAULT_REORDER_LEVEL (1), as the database does since carehub_20270222. Before this, every screen read
// `p.reorder_level || 5` and saved `parseInt(x) || 5`, so a typed 0 became 5 and a product with stock still on the
// shelf was shown as running low.
//
// Low stock: some stock left, and no more than the reorder level. With a level of 0 a product is never "low"; it is
// "out of stock" at 0. Services have no stock and are never low.

export const DEFAULT_REORDER_LEVEL = 1
export const MAX_REORDER_LEVEL = 1000000

const isWholeLevel = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_REORDER_LEVEL

// The level to use for a stored product.
export function reorderLevelOf(product) {
  const raw = product?.reorder_level
  if (raw === null || raw === undefined || raw === '') return DEFAULT_REORDER_LEVEL
  const n = Number(raw)
  return isWholeLevel(n) ? n : DEFAULT_REORDER_LEVEL
}

// The level to save from a form field: blank gives the default, a whole number 0 or more is kept as typed,
// anything else is null (invalid: the form says so instead of guessing).
export function parseReorderLevel(input) {
  const s = String(input ?? '').trim()
  if (s === '') return DEFAULT_REORDER_LEVEL
  if (!/^\d+$/.test(s)) return null
  const n = Number(s)
  return isWholeLevel(n) ? n : null
}

export const isService = (p) => (p?.cat || p?.category) === 'Services'

export function isLowStock(product) {
  if (isService(product)) return false
  const stock = Number(product?.stock) || 0
  return stock > 0 && stock <= reorderLevelOf(product)
}
