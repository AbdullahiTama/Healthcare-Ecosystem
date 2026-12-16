// Product Movement History (CAREHUB_PRODUCT_MOVEMENT_HISTORY.md): the words and groupings the screen uses for the
// stock ledger. Pure: no React, no network. The ledger itself (stock_movements) is written by the database only, once
// per stock change; this module never makes up a row, a name, a date or a cost.

// What a person can filter on, and the ledger types each covers (stock_movements.movement_type).
export const MOVEMENT_FILTERS = [
  { key: 'all', label: 'All movements', types: [] },
  { key: 'received', label: 'Received', types: ['purchase_receipt', 'opening'] },
  { key: 'sold', label: 'Sold', types: ['sale', 'sale_reversal'] },
  { key: 'returned', label: 'Returned to stock', types: ['return_restock'] },
  { key: 'adjustments', label: 'Adjustments', types: ['adjustment', 'correction', 'tracking_change'] },
  { key: 'written_off', label: 'Damaged, expired or written off', types: ['write_off', 'return_writeoff'] },
  { key: 'transfers', label: 'Transfers', types: ['transfer'] },
  { key: 'dispensed', label: 'Dispensed', types: ['dispense'] },
]

export function filterTypes(key) {
  return (MOVEMENT_FILTERS.find((f) => f.key === key) || MOVEMENT_FILTERS[0]).types
}

const TYPE_LABELS = {
  opening: 'Opening stock',
  purchase_receipt: 'Received',
  sale: 'Sale',
  sale_reversal: 'Sale corrected',
  return_restock: 'Returned to stock',
  return_writeoff: 'Return written off',
  adjustment: 'Adjustment',
  write_off: 'Written off',
  transfer: 'Transfer',
  tracking_change: 'Tracking changed',
  correction: 'Correction',
  dispense: 'Dispensed',
}

// The movement type in words. An unknown type is shown as written, never hidden.
export function movementTypeLabel(type) {
  if (TYPE_LABELS[type]) return TYPE_LABELS[type]
  const t = String(type || '').replace(/_/g, ' ').trim()
  return t ? t[0].toUpperCase() + t.slice(1) : 'Movement'
}

const qty = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

// The summary's figures as labelled tiles, in reading order. Figures the ledger cannot know are null, never 0.
export function summaryTiles(summary) {
  if (!summary) return []
  const tiles = [
    { key: 'current', label: 'Current stock', value: summary.current_stock == null ? null : qty(summary.current_stock) },
    { key: 'opening', label: 'Opening stock', value: summary.opening_stock == null ? null : qty(summary.opening_stock), hint: 'Stock at the start of the period, from the ledger' },
    { key: 'received', label: 'Received', value: qty(summary.received) },
    { key: 'sold', label: 'Sold', value: qty(summary.sold) },
    { key: 'returned', label: 'Returned to stock', value: qty(summary.returned) },
    { key: 'adjustments', label: 'Adjustments', value: qty(summary.adjustments), signed: true },
    { key: 'written_off', label: 'Written off', value: qty(summary.written_off) },
    { key: 'damaged', label: 'Damaged returns', value: qty(summary.returned_damaged), hint: 'Returned by customers damaged: not put back in stock' },
    { key: 'expired', label: 'Expired returns', value: qty(summary.returned_expired), hint: 'Returned by customers expired: not put back in stock' },
  ]
  if (qty(summary.transfer_in) || qty(summary.transfer_out)) {
    tiles.push({ key: 'transfer_in', label: 'Transferred in', value: qty(summary.transfer_in) })
    tiles.push({ key: 'transfer_out', label: 'Transferred out', value: qty(summary.transfer_out) })
  }
  if (qty(summary.dispensed)) tiles.push({ key: 'dispensed', label: 'Dispensed', value: qty(summary.dispensed) })
  tiles.push({ key: 'closing', label: 'Closing stock', value: summary.closing_stock == null ? null : qty(summary.closing_stock), hint: 'Stock at the end of the period, from the ledger' })
  return tiles
}

// "Showing 51–100 of 230" for a page of the ledger.
export function pageRange({ offset, limit, total, shown }) {
  if (!total) return 'No movements'
  const first = offset + 1
  const last = Math.min(offset + (shown ?? limit), total)
  return `Showing ${first}–${last} of ${total}`
}

// Movements older than the ledger: a product whose first ledger row is after it was created (or that has stock but no
// row at all) had stock changes before CareHub kept a ledger. Those are not shown, and not invented.
export function ledgerStartNote(summary) {
  if (!summary) return ''
  if (!summary.first_movement_at) {
    return qty(summary.current_stock) !== 0
      ? 'No stock movements are recorded for this product yet. Its current stock was set before CareHub kept a stock history.'
      : ''
  }
  return ''
}
