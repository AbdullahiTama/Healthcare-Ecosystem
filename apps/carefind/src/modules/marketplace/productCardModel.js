// Presentation rules for a marketplace product card, kept out of the component so they can be tested on their own.

// Stock wording lives in lib/stockAvailability.js (one rule for every screen, CODE_AUDIT A147).

// 'medical_supplier' -> 'Medical supplier'
export function businessTypeLabel(type) {
  const t = String(type ?? '').trim().replace(/_/g, ' ').toLowerCase()
  if (!t) return null
  return t.charAt(0).toUpperCase() + t.slice(1)
}

// Second line under the seller name: "Pharmacy • 1.2km away", with whichever parts exist.
export function sellerLine(type, distance) {
  const parts = [businessTypeLabel(type), distance].filter(Boolean)
  return parts.length ? parts.join(' • ') : null
}
