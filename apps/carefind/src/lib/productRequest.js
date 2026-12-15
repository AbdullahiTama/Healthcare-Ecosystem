// "Request this product" (Part E, item 15; docs/architecture/CareFind-Product-Requests.md): the one validation rule for
// the form (modules/product-requests) and the server (api/_handlers/product-request.js). The database checks the same
// limits again (carefind_20270312_product_requests). Pure: no browser or server APIs.

export const LIMITS = Object.freeze({
  productName: { min: 2, max: 120 },
  details: { max: 1000 },
  searchQuery: { max: 200 },
  requesterName: { min: 2, max: 120 },
  email: { max: 254 },
  location: { max: 120 },
})

// Photo: checked by its first bytes on the server, not its name or the type the browser claims.
export const PHOTO_MAX_BYTES = 3 * 1024 * 1024
export const PHOTO_TYPES = Object.freeze({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' })

const text = (v) => (typeof v === 'string' ? v.trim() : '')
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Digits with an optional leading +, 7 to 15 digits; spaces, dashes, dots and brackets are dropped. '' when empty,
// null when not a phone number.
export function normalizePhone(value) {
  const raw = text(value)
  if (!raw) return ''
  const cleaned = raw.replace(/[\s\-().]/g, '')
  return /^\+?[0-9]{7,15}$/.test(cleaned) ? cleaned : null
}

// Returns { values, errors }. errors maps a field to a sentence; empty when valid. values are tidy and ready to store
// ('' fields become null).
export function validateProductRequest(input = {}) {
  const errors = {}
  const productName = text(input.productName)
  const details = text(input.details)
  const searchQuery = text(input.searchQuery).slice(0, LIMITS.searchQuery.max)
  const requesterName = text(input.requesterName)
  const email = text(input.email).toLowerCase()
  const location = text(input.location)
  const phone = normalizePhone(input.phone)

  if (productName.length < LIMITS.productName.min) errors.productName = 'Enter the name of the product you are looking for.'
  else if (productName.length > LIMITS.productName.max) errors.productName = `Keep the product name under ${LIMITS.productName.max} characters.`
  if (details.length > LIMITS.details.max) errors.details = `Keep the details under ${LIMITS.details.max} characters.`
  if (requesterName.length < LIMITS.requesterName.min) errors.requesterName = 'Enter your name.'
  else if (requesterName.length > LIMITS.requesterName.max) errors.requesterName = `Keep your name under ${LIMITS.requesterName.max} characters.`
  if (phone === null) errors.phone = 'Enter a phone number with 7 to 15 digits, for example 08031234567.'
  if (email && (email.length > LIMITS.email.max || !EMAIL_RE.test(email))) errors.email = 'Enter a valid email address, for example name@example.com.'
  if (!phone && !email && !errors.phone && !errors.email) errors.phone = 'Give a phone number or an email address so the team can reach you.'
  if (location.length > LIMITS.location.max) errors.location = `Keep the area under ${LIMITS.location.max} characters.`

  return {
    errors,
    values: {
      productName,
      details: details || null,
      searchQuery: searchQuery || null,
      requesterName,
      phone: phone || null,
      email: email || null,
      location: location || null,
    },
  }
}

// The image type from the file's first bytes, or null. JPEG FF D8 FF; PNG 89 50 4E 47 0D 0A 1A 0A; WebP RIFF....WEBP.
export function sniffImageType(bytes) {
  if (!bytes || bytes.length < 12) return null
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return 'image/png'
  const ascii = (from, to) => String.fromCharCode(...bytes.slice(from, to))
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  return null
}

export const STATUS_LABELS = Object.freeze({
  new: 'New',
  in_progress: 'In progress',
  found: 'Found',
  not_available: 'Not available',
  closed: 'Closed',
})

// The short reference a shopper is shown and an admin can quote back: PR- and the first 8 hex digits of the id.
export const referenceFor = (id) => `PR-${String(id || '').replace(/-/g, '').slice(0, 8).toUpperCase()}`
