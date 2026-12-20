// The Settings service form <-> a business_services row. Pure, so the rules are tested without the page.
//
// Two shapes, decided by whether CareFind's care fields exist yet (carefind_20270413: the service catalogue,
// availability and price shape; docs/carefind/HEALTHCARE_DISCOVERY_DATA_MODEL.md):
//   * before: name, description, price_kobo, duration, active, exactly as before;
//   * after:  also which catalogue service it is, whether the provider confirms it is available now, and the price
//             in the shape the provider chooses (fixed, from, range, after assessment, or "contact us").
//
// price_kobo is also the booking price. A blank price is NOT free: CareFind books the service at the business's
// consultation fee (BusinessProfile.jsx, feeKobo). Only a fixed price sets price_kobo; for any other shape it is
// cleared, and the form says bookings will use the consultation fee.

export const PRICE_TYPES = [
  { value: 'fixed', label: 'Fixed price' },
  { value: 'starting_from', label: 'Starting from' },
  { value: 'range', label: 'Price range' },
  { value: 'requires_assessment', label: 'Price after assessment' },
  { value: 'contact_provider', label: 'Ask patients to contact us' },
]

// What the provider can say about availability. "Patient reported" is never set by the business (the database
// refuses it) and is shown read-only.
export const AVAILABILITY_CHOICES = [
  { value: 'awaiting_confirmation', label: 'Listed, not confirmed' },
  { value: 'provider_confirmed', label: 'Available now (I confirm)' },
  { value: 'temporarily_unavailable', label: 'Temporarily unavailable' },
  { value: 'not_offered', label: 'Not offered' },
]

export const EMPTY_SERVICE_FORM = Object.freeze({
  name: '', description: '', price: '', duration: '', is_active: true,
  catalogue_service_id: '', availability_status: 'awaiting_confirmation', reconfirm: false,
  price_type: 'contact_provider', price_min: '', price_max: '', price_conditions: '', price_includes_all_components: false,
})

const toNaira = (kobo) => (kobo != null && kobo !== '' ? String(Number(kobo) / 100) : '')

export function serviceFormFromRow(svc = {}) {
  return {
    ...EMPTY_SERVICE_FORM,
    name: svc.name || '',
    description: svc.description || '',
    price: toNaira(svc.price_kobo),
    duration: svc.duration_minutes ? String(svc.duration_minutes) : '',
    is_active: svc.is_active !== false,
    catalogue_service_id: svc.catalogue_service_id || '',
    availability_status: svc.availability_status || 'awaiting_confirmation',
    price_type: svc.price_type || (svc.price_kobo != null ? 'fixed' : 'contact_provider'),
    price_min: toNaira(svc.price_min_kobo),
    price_max: toNaira(svc.price_max_kobo),
    price_conditions: svc.price_conditions || '',
    price_includes_all_components: svc.price_includes_all_components === true,
  }
}

// Naira text -> kobo, or null for blank. Throws a message the form shows.
function kobo(value, what) {
  if (value === '' || value == null) return null
  const n = Number(String(value).replace(/,/g, '').trim())
  if (!Number.isFinite(n) || n < 0) throw new Error(`${what} must be an amount of 0 or more.`)
  if (n > 1e9) throw new Error(`${what} is too large.`)
  return Math.round(n * 100)
}

/**
 * The row to save. `careFields`: whether the care columns exist. `previous`: the row being edited, if any.
 * Throws Error(message) for anything the provider must fix.
 */
export function servicePayload(form, { careFields = false, previous = null } = {}) {
  const name = String(form.name || '').trim()
  if (!name) throw new Error('Service name is required.')
  let duration = null
  if (form.duration !== '' && form.duration != null) {
    duration = Number(form.duration)
    if (!Number.isInteger(duration) || duration <= 0) throw new Error('Duration must be a whole number of minutes.')
  }
  const base = { name, description: form.description ? String(form.description) : null, duration_minutes: duration, is_active: form.is_active !== false }

  if (!careFields) return { ...base, price_kobo: kobo(form.price, 'Price') }

  const type = PRICE_TYPES.some((t) => t.value === form.price_type) ? form.price_type : 'contact_provider'
  const price = { price_type: type, price_kobo: null, price_min_kobo: null, price_max_kobo: null }
  if (type === 'fixed') {
    price.price_kobo = kobo(form.price, 'Price')
    if (price.price_kobo == null) throw new Error('Enter the price, or choose another way to show it.')
  } else if (type === 'starting_from') {
    price.price_min_kobo = kobo(form.price_min, 'Starting price')
    if (price.price_min_kobo == null) throw new Error('Enter the starting price.')
  } else if (type === 'range') {
    price.price_min_kobo = kobo(form.price_min, 'Lowest price')
    price.price_max_kobo = kobo(form.price_max, 'Highest price')
    if (price.price_min_kobo == null || price.price_max_kobo == null) throw new Error('Enter the lowest and highest price.')
    if (price.price_min_kobo > price.price_max_kobo) throw new Error('The lowest price must not be more than the highest.')
  }
  const conditions = String(form.price_conditions || '').trim()
  if (conditions.length > 500) throw new Error('Price conditions must be 500 characters or fewer.')
  const priced = ['fixed', 'starting_from', 'range'].includes(type)

  const out = {
    ...base,
    ...price,
    price_conditions: priced && conditions ? conditions : null,
    price_includes_all_components: priced && form.price_includes_all_components === true,
    catalogue_service_id: form.catalogue_service_id || null,
  }
  // A patient report stays until the provider chooses a status of their own.
  const status = AVAILABILITY_CHOICES.some((c) => c.value === form.availability_status) ? form.availability_status : null
  if (status) out.availability_status = status
  // Confirming again: the database stamps the time itself; any new value tells it a confirmation happened.
  if (status === 'provider_confirmed' && previous?.availability_status === 'provider_confirmed' && form.reconfirm) {
    out.availability_confirmed_at = new Date().toISOString()
  }
  return out
}

/** The price a provider sees in their own list, in the same words patients see. */
export function servicePriceText(svc = {}) {
  const n = (k) => `₦${(Number(k) / 100).toLocaleString('en-NG')}`
  switch (svc.price_type || (svc.price_kobo != null ? 'fixed' : 'contact_provider')) {
    case 'fixed': return svc.price_kobo != null ? n(svc.price_kobo) : 'No price'
    case 'starting_from': return svc.price_min_kobo != null ? `From ${n(svc.price_min_kobo)}` : 'No price'
    case 'range': return svc.price_min_kobo != null && svc.price_max_kobo != null ? `${n(svc.price_min_kobo)} – ${n(svc.price_max_kobo)}` : 'No price'
    case 'requires_assessment': return 'Price after assessment'
    default: return 'Patients contact you for the price'
  }
}

/** Where the provider's availability statement stands, for their own list. null before the care fields exist. */
export function serviceAvailabilityText(svc = {}, now = Date.now()) {
  if (!('availability_status' in svc)) return null
  const due = svc.availability_review_due_at ? Date.parse(svc.availability_review_due_at) : NaN
  switch (svc.availability_status) {
    case 'provider_confirmed':
      return Number.isFinite(due) && due <= now
        ? 'Confirmation expired: confirm again so patients see it as available'
        : `Confirmed available${Number.isFinite(due) ? `, confirm again by ${new Date(due).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}`
    case 'temporarily_unavailable': return 'Marked temporarily unavailable'
    case 'not_offered': return 'Marked not offered'
    case 'patient_reported': return 'A patient reported this: confirm it or change it'
    default: return 'Not confirmed: patients are asked to call first'
  }
}
