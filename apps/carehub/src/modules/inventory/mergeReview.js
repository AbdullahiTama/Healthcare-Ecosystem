// Reviewing duplicate groups before a merge, and the merge history that can be undone (CODE_AUDIT A93,
// docs/architecture/Inventory-Duplicate-Merge.md). Pure: the screen (Inventory.jsx, RecentlyMergedModal.jsx) only
// renders what these return.
//
// The database refuses a merge of products with different barcodes (merge_duplicate_products, MERGE_BARCODE_CONFLICT,
// carehub_20270302): a barcode identifies one product, so two barcodes are two products. The dialog shows the same
// conflict before anyone ticks the group, so the owner is not offered a merge that will be refused.
import { productIdentity } from '../../lib/productMatches'

const cleanBarcode = (b) => String(b ?? '').trim()

/** The distinct barcodes of a group's products, in first-seen order (blanks left out). */
export function groupBarcodes(group) {
  return [...new Set((group || []).map((p) => cleanBarcode(p.barcode)).filter(Boolean))]
}

/** True when the group's products carry more than one barcode: they are different products and cannot be merged. */
export function hasBarcodeConflict(group) {
  return groupBarcodes(group).length > 1
}

/** What the dialog shows for one product of a group: its strength (as the rule reads it) and its barcode. */
export function describeForReview(product) {
  const { strength } = productIdentity(product)
  return { strength: strength || null, barcode: cleanBarcode(product.barcode) || null }
}

/**
 * Rows of merged_products (newest first) → one entry per merge:
 * { merge_id, merged_at, by, keeper_name, count, restored, products: [{ name, barcode, units_moved, restored }] }.
 */
export function groupMerges(rows) {
  const byMerge = new Map()
  for (const r of rows || []) {
    if (!byMerge.has(r.merge_id)) {
      byMerge.set(r.merge_id, { merge_id: r.merge_id, merged_at: r.merged_at, by: r.merged_by_name || '', keeper_name: r.keeper_name || '', count: 0, restored: 0, products: [] })
    }
    const m = byMerge.get(r.merge_id)
    m.count += 1
    if (r.restored_at) m.restored += 1
    m.products.push({ name: r.product_name || '', barcode: r.product_barcode || null, units_moved: r.units_moved || 0, restored: !!r.restored_at })
  }
  return [...byMerge.values()]
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

/** The sentence after an undo: what came back, and what the owner must count because the kept product sold it. */
export function describeRestore(result) {
  const r = result || {}
  const parts = [`${plural(r.restored || 0, 'product')} restored`]
  if (r.units_returned) parts.push(`${plural(r.units_returned, 'unit')} of stock moved back`)
  let text = parts.join(', ') + '.'
  if (r.units_not_returned) {
    text += ` ${plural(r.units_not_returned, 'unit')} had already been sold from the product kept, so ${r.units_not_returned === 1 ? 'it was' : 'they were'} not moved back: count the restored products in Stock Validation.`
  }
  if (r.units_unpriced) {
    text += ` ${plural(r.units_unpriced, 'unit')} stayed on the product kept because a restored product has no selling price yet: set its price, then count it in Stock Validation.`
  }
  if (r.skipped_plan_limit) text += ` ${plural(r.skipped_plan_limit, 'product')} not restored because your plan's product limit is reached.`
  if (r.skipped_already_back) text += ` ${plural(r.skipped_already_back, 'product')} ${r.skipped_already_back === 1 ? 'was' : 'were'} already back.`
  return text
}
