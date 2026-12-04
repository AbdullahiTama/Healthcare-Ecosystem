// Pure product-search rules for the POS counter. Kept out of POS.jsx so the
// matching the cashier relies on (grid filtering and Enter-to-add) is one
// tested definition instead of ad-hoc inline filters.

// Services are always sellable; stock goods only while stock > 0.
export const isService = p => (p?.cat || p?.category) === 'Services'
export const isSellable = p => isService(p) || Number(p?.stock) > 0

// True when the product's brand name, generic name or barcode contains the
// query (case-insensitive). An empty query matches everything.
export function matchesQuery(p, query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return true
  const name = String(p?.name || '').toLowerCase()
  const generic = String(p?.generic_name || p?.genericName || '').toLowerCase()
  const barcode = String(p?.barcode || '').toLowerCase()
  return name.includes(q) || generic.includes(q) || (barcode !== '' && barcode.includes(q))
}

// Products visible in the POS grid for the active category pill + search box.
export function filterProducts(products, { category = 'All', query = '' } = {}) {
  return (products || []).filter(p => (category === 'All' || p.cat === category) && matchesQuery(p, query))
}

// The product the cashier means when they press Enter in the search box
// (also what a USB/keyboard-wedge barcode scanner triggers: it types the code
// and sends Enter). Priority:
//   1. exact barcode, then exact name, across ALL products — a scanned code
//      must resolve even while a category pill is narrowing the grid;
//   2. otherwise the first sellable product in the grid as filtered by the
//      active category + query (what the cashier sees first).
// Returns { product } to add, { outOfStock } when the best match is
// unavailable, or {} when nothing matches.
export function pickQuickAddMatch(products, { category = 'All', query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return {}
  const all = products || []
  const exact = all.find(p => p.barcode && String(p.barcode).toLowerCase() === q)
    || all.find(p => String(p.name || '').toLowerCase() === q)
  if (exact) return isSellable(exact) ? { product: exact } : { outOfStock: exact }
  const visible = filterProducts(all, { category, query: q })
  const first = visible.find(isSellable)
  if (first) return { product: first }
  return visible.length ? { outOfStock: visible[0] } : {}
}
