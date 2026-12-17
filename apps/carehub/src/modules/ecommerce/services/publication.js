// Product publication on the live model (product_publications, carehub_20270332; the website channel opened by
// carehub_20270334). A listing has a lifecycle, ecommerce_products.status (Active, Paused, ...), and one publication row
// per channel. It is on a channel when it is Active, not restricted, and that channel's row is published. The
// database's set_product_publication(listing, channel, on) is the only writer, one channel per call; status changes
// through Activate and Pause. This module only reads and explains: the database checks everything again.

// The relation to embed when reading listings, so each carries its own publication rows.
export const PUBLICATION_EMBED = 'product_publications(channel,is_published,published_at)'

export const CHANNELS = [
  { key: 'carefind', label: 'CareFind Shop', hint: 'Sold on the CareFind Shop (MED Market).' },
  { key: 'website', label: 'Your website', hint: 'Sold on your business website.' },
]
export const CHANNEL_KEYS = CHANNELS.map((c) => c.key)
const CHANNEL_LABEL = Object.fromEntries(CHANNELS.map((c) => [c.key, c.label]))

// The four combinations, for the "Published on" filter and labels.
export const PUBLICATION_OPTIONS = [
  { value: 'none', label: 'Not published' },
  { value: 'carefind', label: 'CareFind only' },
  { value: 'website', label: 'Website only' },
  { value: 'both', label: 'CareFind and website' },
]
const LABELS = Object.fromEntries(PUBLICATION_OPTIONS.map((o) => [o.value, o.label]))

// The channels a listing is published on (the owner's choice), whether or not it is Active now.
export function channelsOf(listing) {
  const rows = Array.isArray(listing?.product_publications) ? listing.product_publications : []
  const on = (key) => rows.some((r) => r.channel === key && r.is_published === true)
  return { carefind: on('carefind'), website: on('website') }
}

// Whether the listing's lifecycle lets it be seen anywhere: Active and not restricted.
export function isLive(listing) {
  return !!listing && listing.status === 'Active' && !listing.is_restricted
}

function combine({ carefind, website }) {
  if (carefind && website) return 'both'
  if (carefind) return 'carefind'
  if (website) return 'website'
  return 'none'
}

// Where customers can find the listing now: its published channels while it is live, else none.
export function publicationOf(listing) {
  return isLive(listing) ? combine(channelsOf(listing)) : 'none'
}

export function publicationLabel(value) {
  return LABELS[value] || LABELS.none
}

export function channelLabel(key) {
  return CHANNEL_LABEL[key] || key
}

export function isOnCareFind(value) {
  return value === 'carefind' || value === 'both'
}

export function isOnWebsite(value) {
  return value === 'website' || value === 'both'
}

// What stops a channel from being switched on, in the order the database checks it (set_product_publication and
// the publication guard), so the screen can say so before the request. Switching a channel off is always allowed.
export function publicationBlockers({ approved, listing, imageCount }) {
  const out = []
  if (!approved) out.push('Apply for the online store first.')
  if (!listing) {
    out.push('Save the product details first.')
    return out
  }
  if (listing.status !== 'Active') out.push('Activate this product first.')
  if (listing.is_restricted) out.push('This product is restricted.')
  if (!listing.description || String(listing.description).trim().length < 10) out.push('Add a description of at least 10 characters.')
  if (!listing.category || !String(listing.category).trim()) out.push('Choose a category.')
  if (!imageCount) out.push('Add at least one image.')
  return out
}

// Facts the owner should know about a published listing that the channels hide on their own (the database keeps
// the choice; each channel's public read decides).
export function publicationWarnings({ listing, product }) {
  const out = []
  if (!listing) return out
  if (product && Number(product.stock ?? 0) <= 0) out.push('out_of_stock')
  const rx = ['prescription_only', 'controlled'].includes(product?.rx_status)
  if (listing.prescription_required || rx) out.push('prescription_hidden')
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
export function matchesPublicationFilter(value, filter) {
  if (!filter || filter === 'all') return true
  if (filter === 'carefind') return isOnCareFind(value)
  if (filter === 'website') return isOnWebsite(value)
  return value === filter
}

const ACTOR = { owner: 'the owner', staff: 'a team member', platform: 'CareHub support' }

// One line of the publication history, from the audit_log row set_product_publication writes.
export function historyEntry(row) {
  const m = row?.metadata || {}
  const published = row?.action === 'product.publication.published'
  return {
    id: row?.id,
    at: row?.created_at,
    text: `${published ? 'Published on' : 'Taken off'} ${channelLabel(m.channel)}`,
    by: ACTOR[row?.actor_type] || 'someone in your business',
  }
}
