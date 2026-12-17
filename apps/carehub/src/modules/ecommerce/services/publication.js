// Product publication (carehub_20270325): where an online-store listing is published. One listing row serves every
// channel; the state is its CareFind status ('Active' = on the CareFind Shop) and its website flag, read here as exactly
// one of four values. The database's set_product_publication() is the only writer; this module only reads and explains.

export const PUBLICATION_CHANNELS = ['none', 'carefind', 'website', 'both']

export const PUBLICATION_OPTIONS = [
  { value: 'none', label: 'Not published', hint: 'Only your team sees it in CareHub.' },
  { value: 'carefind', label: 'CareFind only', hint: 'Sold on the CareFind Shop (MED Market).' },
  { value: 'website', label: 'Website only', hint: 'Sold on your business website.' },
  { value: 'both', label: 'CareFind and website', hint: 'Sold on both, from the same stock.' },
]

const LABELS = Object.fromEntries(PUBLICATION_OPTIONS.map((o) => [o.value, o.label]))

// The four states, from a listing row (null when the product has no listing yet: not published).
export function publicationOf(listing) {
  if (!listing) return 'none'
  const carefind = listing.status === 'Active'
  const website = !!listing.publish_website
  if (carefind && website) return 'both'
  if (carefind) return 'carefind'
  if (website) return 'website'
  return 'none'
}

export function publicationLabel(channels) {
  return LABELS[channels] || LABELS.none
}

export function isOnCareFind(channels) {
  return channels === 'carefind' || channels === 'both'
}

export function isOnWebsite(channels) {
  return channels === 'website' || channels === 'both'
}

// What still stops a listing from being published, in the order the database checks it, so the screen can say so
// before the request. The database checks again; this never decides on its own.
export function publicationBlockers({ approved, listing, imageCount }) {
  const out = []
  if (!approved) out.push('Apply for the online store first.')
  if (!listing) {
    out.push('Save the product details first.')
    return out
  }
  if (listing.is_restricted) out.push('This product is restricted.')
  if (!listing.description || String(listing.description).trim().length < 10) out.push('Add a description of at least 10 characters.')
  if (!listing.category || !String(listing.category).trim()) out.push('Choose a category.')
  if (!imageCount) out.push('Add at least one image.')
  return out
}

const WARNING_TEXT = {
  out_of_stock: 'It is out of stock, so customers see it as unavailable until you restock.',
  prescription_hidden: 'It needs a prescription, so it stays hidden from public channels.',
}

export function publicationWarningText(warnings) {
  return (Array.isArray(warnings) ? warnings : []).map((w) => WARNING_TEXT[w] || w)
}

// "Published on" filter for the product table.
export function matchesPublicationFilter(channels, filter) {
  if (!filter || filter === 'all') return true
  if (filter === 'carefind') return isOnCareFind(channels)
  if (filter === 'website') return isOnWebsite(channels)
  return channels === filter
}
