// Demand records (Out of Stock, Customer Requests, Requisitions): which records can be edited or deleted, the fields a
// form saves, and what the database's refusals mean to the user. Pure, so the rules are pinned by demandRecords.test.js.
//
// A record can be edited or deleted only while it is open. Once fulfilled (out of stock, customer request) or sent to
// the supplier (requisition) it is kept as history. The database enforces the same rule
// (carehub_20270305_demand_edit_delete: guard_demand_record, delete_demand_record); EDITABLE_STATUSES must stay in step
// with it. Deleting needs the Owner or a role allowed to delete (perms.canDelete, member_can_delete() in the database).
// Docs: docs/architecture/Demand-Edit-and-Delete.md

// The kinds, as delete_demand_record names them.
export const OUT_OF_STOCK = 'out_of_stock'
export const CUSTOMER_REQUEST = 'customer_request'
export const REQUISITION = 'requisition'

// Live out-of-stock rows default to 'pending'; the tracked migration says 'open'. Both mean open.
export const EDITABLE_STATUSES = {
  [OUT_OF_STOCK]: ['open', 'pending'],
  [CUSTOMER_REQUEST]: ['open', 'pending'],
  [REQUISITION]: ['draft'],
}

export const isEditable = (kind, record) => (EDITABLE_STATUSES[kind] || []).includes(String(record?.status ?? ''))

// The same rule as the Delete buttons elsewhere in CareHub (Purchases, Expenses, Inventory).
export const canDeleteDemand = (role, perms) => role === 'Owner' || !!perms?.canDelete

// Why a processed record shows a lock instead of Edit / Delete.
export function lockedReason(kind, record) {
  const status = String(record?.status || 'processed')
  const what = kind === REQUISITION && status === 'sent' ? 'Sent to the supplier' : status.charAt(0).toUpperCase() + status.slice(1)
  return what + ': kept as history, so it can no longer be edited or deleted.'
}

// Refusals that mean the list on screen is out of date (someone fulfilled, sent or deleted the record meanwhile).
export const isStaleRefusal = (error) => /DEMAND_LOCKED|DEMAND_NOT_FOUND/.test(String(error?.message || ''))

export function demandErrorMessage(error, fallback) {
  const m = String(error?.message || '')
  if (/DEMAND_LOCKED/.test(m)) return 'This record has already been fulfilled or sent, so it is kept as history and cannot be changed or deleted. The list has been refreshed.'
  if (/DEMAND_NOT_FOUND/.test(m)) return 'That record was not found. It may already have been deleted. The list has been refreshed.'
  if (/DELETE_NOT_ALLOWED/.test(m)) return 'Only the owner, or a role allowed to delete, can delete demand records.'
  if (/DEMAND_SUPPLIER_REQUIRED/.test(m)) return 'Enter the supplier name.'
  if (/DEMAND_LINES_REQUIRED/.test(m)) return 'Add at least one item with a product name.'
  if (/DEMAND_FIXED/.test(m)) return 'Who logged a record, and when, cannot be changed.'
  if (/PGRST202|Could not find the function/.test(m)) return 'Editing and deleting demand records is not available yet. Please try again later.'
  return fallback
}

export const normName = (n) => String(n || '').trim().toLowerCase().replace(/\s+/g, ' ')

const text = (v) => (v == null ? '' : String(v))
const optionalNumber = (v) => {
  if (v == null || String(v).trim() === '') return null
  const n = parseFloat(String(v).replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

// ---- Out of stock ----

// The form for a record being edited.
export const outOfStockForm = (item) => ({
  product_name: text(item?.product_name),
  quantity_needed: text(item?.quantity_needed),
  target_price: text(item?.target_price),
  supplier_notes: text(item?.supplier_notes),
  notes: text(item?.notes),
})

// The fields a save writes (new or edited). The product link follows the name: kept when the name is unchanged (the
// product may have been renamed in Inventory since), otherwise the inventory product of that name, or none.
export function outOfStockFields(form, products, original = null) {
  const name = text(form?.product_name).trim()
  const keepLink = original && normName(original.product_name) === normName(name)
  const match = keepLink ? null : (products || []).find((p) => normName(p.name) === normName(name))
  return {
    product_id: keepLink ? (original.product_id || null) : (match?.id || null),
    product_name: name,
    quantity_needed: text(form?.quantity_needed),
    target_price: optionalNumber(form?.target_price),
    supplier_notes: text(form?.supplier_notes),
    notes: text(form?.notes),
  }
}

// ---- Customer requests ----

export const customerRequestForm = (r) => ({
  client_id: r?.client_id || null,
  client_name: text(r?.client_name),
  phone: text(r?.phone),
  product_name: text(r?.product_name),
  quantity: text(r?.quantity),
  notes: text(r?.notes),
})

export const customerRequestFields = (form) => ({
  client_id: form?.client_id || null,
  client_name: text(form?.client_name),
  phone: text(form?.phone),
  product_name: text(form?.product_name).trim(),
  quantity: text(form?.quantity),
  notes: text(form?.notes),
})

// ---- Requisitions ----

// The form for a draft being edited; `makeUid` gives each line a stable key.
export const requisitionForm = (r, lines, makeUid) => ({
  supplier: text(r?.supplier_name),
  notes: text(r?.note),
  items: (lines || []).map((l) => ({
    _uid: makeUid(),
    product_name: text(l.product_name),
    quantity: text(l.quantity),
    cost: text(l.cost),
    unit: text(l.unit) || 'unit',
  })),
})

// What a requisition's delete confirmation names.
export function deleteLabel(kind, record, lineCount = 0) {
  if (kind === REQUISITION) {
    return {
      title: 'Delete the requisition to ' + (record?.supplier_name || 'this supplier') + '?',
      consequence: 'This removes the draft requisition and its ' + lineCount + ' item' + (lineCount === 1 ? '' : 's') + '. A record of the deletion is kept. This cannot be undone.',
    }
  }
  const name = record?.product_name || 'this item'
  if (kind === CUSTOMER_REQUEST) {
    return {
      title: 'Delete the request for ' + name + '?',
      consequence: 'This removes ' + (record?.client_name ? record.client_name + '’s' : 'the') + ' request from the list. A record of the deletion is kept. This cannot be undone.',
    }
  }
  return {
    title: 'Delete ' + name + ' from the out-of-stock book?',
    consequence: 'This removes the entry from the book. A record of the deletion is kept. This cannot be undone.',
  }
}
