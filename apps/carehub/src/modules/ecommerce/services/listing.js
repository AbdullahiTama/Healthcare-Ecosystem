// The online listing of a product (ecommerce_products): its fields, the rules a listing must meet before it can be
// activated (the same ones the repository's activate() and set_product_publication enforce), and the row sent on save.
// Shared by the listing editor in the product drawer and by Add product, so both say the same thing. Why a listing
// cannot be published yet is services/publication.js (publicationBlockers / publicationWarnings), not repeated here.

export const LISTING_CATEGORIES = [
  { value: 'medicine', label: 'Medicine' },
  { value: 'device', label: 'Medical device' },
  { value: 'cosmetics', label: 'Cosmetics' },
  { value: 'wellness', label: 'Wellness' },
  { value: 'other', label: 'Other' },
]

export const MIN_DESCRIPTION = 10

export const emptyListingForm = (product) => ({
  description: '',
  category: '',
  ecommerce_price: product?.price != null ? String(product.price) : '',
  prescription_required: false,
  warnings: '',
  restrictions: '',
  is_restricted: false,
})

export function listingFormOf(listing, product) {
  if (!listing) return emptyListingForm(product)
  return {
    description: listing.description || '',
    category: listing.category || '',
    ecommerce_price: listing.ecommerce_price_kobo != null ? String(listing.ecommerce_price_kobo / 100) : (product?.price != null ? String(product.price) : ''),
    prescription_required: !!listing.prescription_required,
    warnings: listing.warnings || '',
    restrictions: listing.restrictions || '',
    is_restricted: !!listing.is_restricted,
  }
}

// Field errors for a listing form, keyed by field; empty when it can be saved.
export function listingProblems(form) {
  const problems = {}
  if (!form.description || form.description.trim().length < MIN_DESCRIPTION) problems.description = `Write at least ${MIN_DESCRIPTION} characters.`
  if (!form.category) problems.category = 'Choose a category.'
  if (form.ecommerce_price !== '' && form.ecommerce_price != null) {
    const n = Number(form.ecommerce_price)
    if (!Number.isFinite(n) || n < 0) problems.ecommerce_price = 'Enter a price of 0 or more, or leave it blank to use the inventory price.'
  }
  return problems
}

// The row for upsertEcommerceProduct. A blank online price means "use the inventory price" (null).
export function listingPayload(form) {
  const price = form.ecommerce_price === '' || form.ecommerce_price == null ? null : Math.round(Number(form.ecommerce_price) * 100)
  return {
    description: form.description.trim(),
    category: form.category,
    ecommerce_price_kobo: price,
    prescription_required: !!form.prescription_required,
    warnings: form.warnings?.trim() || null,
    restrictions: form.restrictions?.trim() || null,
    is_restricted: !!form.is_restricted,
  }
}
