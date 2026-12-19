// The Products table of the Commerce centre: its filters, and the bulk actions that are safe to run on many listings.
//
// Bulk actions are only the ones whose server side checks each listing on its own and cannot leave a listing half
// changed: pause (ecommerce_products.status, which the publication guard reads), and publish or take off one channel
// (set_product_publication, which refuses an incomplete, restricted or paused listing and says why). Activation is not
// a bulk action: it needs each listing's photos and details checked first. Each listing is one request, run one after
// another, and the result names every listing that was refused and why.
import { stockState } from './commerceStatus'
import { channelsOf, channelLabel, matchesPublicationFilter } from './publication'

export function filterProductRows(rows = [], { search = '', status = 'all', channel = 'all', stock = 'all', category = 'all' } = {}) {
  const q = search.trim().toLowerCase()
  return rows.filter((r) => {
    const p = r.product || {}
    if (q && !(String(p.name || '').toLowerCase().includes(q) || String(p.generic_name || '').toLowerCase().includes(q) || String(p.barcode || '') === search.trim())) return false
    if (status === 'listed' ? !r.ecommerce : status === 'unlisted' ? !!r.ecommerce : status !== 'all' && r.status !== status) return false
    if (!matchesPublicationFilter(r.publication, channel)) return false
    if (stock !== 'all' && stockState(p).key !== stock) return false
    if (category !== 'all' && (r.ecommerce?.category || '') !== category) return false
    return true
  })
}

export const BULK_ACTIONS = [
  { key: 'pause', label: 'Pause' },
  { key: 'publish:carefind', label: 'Publish on CareFind Shop' },
  { key: 'publish:website', label: 'Publish on your website' },
  { key: 'unpublish:carefind', label: 'Take off CareFind Shop' },
  { key: 'unpublish:website', label: 'Take off your website' },
]

// Why a selected row is left out of an action, or null when it is sent to the server (which may still refuse it).
export function bulkSkipReason(row, action) {
  const listing = row.ecommerce
  if (!listing) return 'It has no online listing yet.'
  if (action === 'pause') return listing.status === 'Active' ? null : 'It is not active.'
  const [verb, channel] = action.split(':')
  const on = !!channelsOf(listing)[channel]
  if (verb === 'unpublish') return on ? null : `It is not published on ${channelLabel(channel)}.`
  if (on) return `It is already published on ${channelLabel(channel)}.`
  if (listing.is_restricted) return 'It is restricted.'
  if (listing.status !== 'Active') return 'Activate it first.'
  return null
}

// Runs one action on each selected row: { done: [names], skipped: [{ name, reason }], failed: [{ name, reason }] }.
export async function runBulkAction(rows, action, { repo, businessId, log = console } = {}) {
  const result = { done: [], skipped: [], failed: [] }
  for (const row of rows) {
    const name = row.product?.name || 'A product'
    const skip = bulkSkipReason(row, action)
    if (skip) { result.skipped.push({ name, reason: skip }); continue }
    try {
      if (action === 'pause') await repo.setStatus(businessId, row.product.id, 'Paused')
      else {
        const [verb, channel] = action.split(':')
        await repo.setPublication(row.ecommerce.id, channel, verb === 'publish')
      }
      result.done.push(name)
    } catch (e) {
      log.warn?.('[commerce] bulk action refused', { action, product: row.product?.id, reason: e?.message })
      result.failed.push({ name, reason: e?.message || 'Refused' })
    }
  }
  return result
}

export function bulkSummary(action, { done, skipped, failed }) {
  const label = BULK_ACTIONS.find((a) => a.key === action)?.label || action
  const parts = [`${label}: ${done.length} done`]
  if (skipped.length) parts.push(`${skipped.length} left out`)
  if (failed.length) parts.push(`${failed.length} refused`)
  return parts.join(', ') + '.'
}
