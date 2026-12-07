import { describe, it, expect } from 'vitest'
import {
  OUT_OF_STOCK, CUSTOMER_REQUEST, REQUISITION, EDITABLE_STATUSES, isEditable, canDeleteDemand, lockedReason, isStaleRefusal,
  demandErrorMessage, outOfStockForm, outOfStockFields, customerRequestForm, customerRequestFields, requisitionForm, deleteLabel,
} from './demandRecords'

describe('which Demand records can be edited or deleted', () => {
  it('open records only: pending/open out of stock and requests, draft requisitions', () => {
    expect(isEditable(OUT_OF_STOCK, { status: 'pending' })).toBe(true)
    expect(isEditable(OUT_OF_STOCK, { status: 'open' })).toBe(true)
    expect(isEditable(OUT_OF_STOCK, { status: 'fulfilled' })).toBe(false)
    expect(isEditable(CUSTOMER_REQUEST, { status: 'open' })).toBe(true)
    expect(isEditable(CUSTOMER_REQUEST, { status: 'fulfilled' })).toBe(false)
    expect(isEditable(REQUISITION, { status: 'draft' })).toBe(true)
    expect(isEditable(REQUISITION, { status: 'sent' })).toBe(false)
  })

  it('an unknown or missing status is not open (the database reads it the same way)', () => {
    expect(isEditable(OUT_OF_STOCK, { status: 'resolved' })).toBe(false)
    expect(isEditable(REQUISITION, {})).toBe(false)
    expect(isEditable('purchases', { status: 'draft' })).toBe(false)
  })

  it('matches the statuses written in carehub_20270305_demand_edit_delete', () => {
    expect(EDITABLE_STATUSES).toEqual({ out_of_stock: ['open', 'pending'], customer_request: ['open', 'pending'], requisition: ['draft'] })
  })

  it('deleting needs the Owner or a role allowed to delete', () => {
    expect(canDeleteDemand('Owner', {})).toBe(true)
    expect(canDeleteDemand('Manager', { canDelete: true })).toBe(true)
    expect(canDeleteDemand('Manager', { canDelete: false })).toBe(false)
    expect(canDeleteDemand('Cashier', undefined)).toBe(false)
  })

  it('says why a processed record is locked', () => {
    expect(lockedReason(REQUISITION, { status: 'sent' })).toBe('Sent to the supplier: kept as history, so it can no longer be edited or deleted.')
    expect(lockedReason(OUT_OF_STOCK, { status: 'fulfilled' })).toBe('Fulfilled: kept as history, so it can no longer be edited or deleted.')
  })
})

describe('what the database refusals mean', () => {
  const err = (m) => new Error('Supabase error (400): ' + m)
  it('turns each refusal into a sentence, and keeps the fallback for anything else', () => {
    expect(demandErrorMessage(err('DEMAND_LOCKED: this record is fulfilled'), 'x')).toMatch(/kept as history/)
    expect(demandErrorMessage(err('DEMAND_NOT_FOUND: that record'), 'x')).toMatch(/may already have been deleted/)
    expect(demandErrorMessage(err('DELETE_NOT_ALLOWED: only the owner'), 'x')).toBe('Only the owner, or a role allowed to delete, can delete demand records.')
    expect(demandErrorMessage(err('DEMAND_SUPPLIER_REQUIRED: enter'), 'x')).toBe('Enter the supplier name.')
    expect(demandErrorMessage(err('DEMAND_LINES_REQUIRED: add'), 'x')).toBe('Add at least one item with a product name.')
    expect(demandErrorMessage(err('PGRST202 Could not find the function public.delete_demand_record'), 'x')).toMatch(/not available yet/)
    expect(demandErrorMessage(err('timeout'), 'Could not delete.')).toBe('Could not delete.')
  })

  it('a locked or vanished record means the list is out of date', () => {
    expect(isStaleRefusal(err('DEMAND_LOCKED'))).toBe(true)
    expect(isStaleRefusal(err('DEMAND_NOT_FOUND'))).toBe(true)
    expect(isStaleRefusal(err('DELETE_NOT_ALLOWED'))).toBe(false)
    expect(isStaleRefusal(null)).toBe(false)
  })
})

describe('out-of-stock form', () => {
  const products = [{ id: 'p1', name: 'Amoxil 500mg' }, { id: 'p2', name: 'Panadol' }]
  const item = { id: 'o1', product_id: 'p-old', product_name: 'Amoxil  500MG', quantity_needed: '20 packs', target_price: 1200, supplier_notes: null, notes: 'ran out' }

  it('fills the edit form from the record', () => {
    expect(outOfStockForm(item)).toEqual({ product_name: 'Amoxil  500MG', quantity_needed: '20 packs', target_price: '1200', supplier_notes: '', notes: 'ran out' })
  })

  it('keeps the product link when the name is unchanged (ignoring case and spacing)', () => {
    expect(outOfStockFields({ ...outOfStockForm(item), product_name: 'amoxil 500mg ' }, products, item).product_id).toBe('p-old')
  })

  it('follows a changed name to the inventory product of that name, or none', () => {
    expect(outOfStockFields({ product_name: 'panadol' }, products, item).product_id).toBe('p2')
    expect(outOfStockFields({ product_name: 'Something new' }, products, item).product_id).toBeNull()
    expect(outOfStockFields({ product_name: 'Panadol' }, products).product_id).toBe('p2')
  })

  it('a blank or unreadable target price is saved as none; the name is trimmed', () => {
    expect(outOfStockFields({ product_name: ' Zinc ', target_price: '' }, products)).toEqual({
      product_id: null, product_name: 'Zinc', quantity_needed: '', target_price: null, supplier_notes: '', notes: '',
    })
    expect(outOfStockFields({ product_name: 'Zinc', target_price: '1,500' }, products).target_price).toBe(1500)
    expect(outOfStockFields({ product_name: 'Zinc', target_price: 'abc' }, products).target_price).toBeNull()
  })
})

describe('customer request form', () => {
  it('round-trips a request, keeping the client link', () => {
    const r = { id: 'r1', client_id: 'c1', client_name: 'Ada', phone: null, product_name: 'Vitamin C ', quantity: '1', notes: '' }
    expect(customerRequestFields(customerRequestForm(r))).toEqual({ client_id: 'c1', client_name: 'Ada', phone: '', product_name: 'Vitamin C', quantity: '1', notes: '' })
  })
})

describe('requisition form', () => {
  it('fills supplier, note and lines; a line without a cost stays blank', () => {
    let n = 0
    const form = requisitionForm({ supplier_name: 'MedSupply', note: null }, [
      { product_name: 'Panadol', quantity: '10', cost: 500, unit: 'pack' },
      { product_name: 'Brufen', quantity: null, cost: null, unit: null },
    ], () => 'u' + (++n))
    expect(form).toEqual({
      supplier: 'MedSupply', notes: '',
      items: [
        { _uid: 'u1', product_name: 'Panadol', quantity: '10', cost: '500', unit: 'pack' },
        { _uid: 'u2', product_name: 'Brufen', quantity: '', cost: '', unit: 'unit' },
      ],
    })
  })
})

describe('delete confirmation', () => {
  it('names what is deleted and says it cannot be undone', () => {
    expect(deleteLabel(OUT_OF_STOCK, { product_name: 'Zinc' })).toEqual({
      title: 'Delete Zinc from the out-of-stock book?',
      consequence: 'This removes the entry from the book. A record of the deletion is kept. This cannot be undone.',
    })
    expect(deleteLabel(CUSTOMER_REQUEST, { product_name: 'Iron', client_name: 'Ada' }).consequence).toMatch(/^This removes Ada’s request/)
    expect(deleteLabel(REQUISITION, { supplier_name: 'MedSupply' }, 1)).toEqual({
      title: 'Delete the requisition to MedSupply?',
      consequence: 'This removes the draft requisition and its 1 item. A record of the deletion is kept. This cannot be undone.',
    })
  })
})
