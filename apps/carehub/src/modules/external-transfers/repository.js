import { sbFetchAfterUpdate } from '../../lib/databaseUpdate'
import { isMissingObject } from '../../lib/dbErrors'

// External stock transfers / consignment (carehub_20270457). Every call is a database function that checks the business and the
// permission; the tables cannot be read directly. A write carries a request key, so a retry is never applied twice.
export function createExternalTransferRepository(request = sbFetchAfterUpdate) {
  const call = (fn, body) => request('rpc/' + fn, { method: 'POST', body: JSON.stringify(body) })
  const at = (b, id, key) => ({ p_business_id: b, p_id: id, p_request_key: key })
  return {
    // { available: false } on a database without the migration.
    async overview(b) {
      try { return { available: true, summary: await call('external_transfer_summary', { p_business_id: b }) } } catch (e) {
        if (isMissingObject(e)) return { available: false, summary: null }
        throw e
      }
    },
    list: (b, filters, { limit = 20, offset = 0 } = {}) => call('get_external_transfers', { p_business_id: b, p_filters: filters, p_limit: limit, p_offset: offset }),
    get: (b, id) => call('get_external_transfer', { p_business_id: b, p_id: id }),
    businesses: (b) => call('get_external_businesses', { p_business_id: b }),
    incoming: (b) => call('get_incoming_external_transfers', { p_business_id: b }),
    batches: (b, productId) => request(`stock_batches?business_id=eq.${b}&product_id=eq.${productId}&quantity=gt.0&status=eq.available&order=expiry_date.asc.nullslast,id.asc&select=id,batch_number,quantity,expiry_date`),
    save: (b, id, data, key) => call('save_external_transfer', { ...at(b, id, key), p_data: data }),
    move: (b, id, action, note, key) => call('move_external_transfer', { ...at(b, id, key), p_action: action, p_note: note || null }),
    acknowledge: (b, id, data, key) => call('acknowledge_external_transfer', { ...at(b, id, key), p_data: data }),
    recordSales: (b, id, { lines, date, note }, key) => call('record_external_sales', { ...at(b, id, key), p_lines: lines, p_date: date, p_note: note || null }),
    correct: (b, id, { line_id, from, to, qty, reason }, key) => call('correct_external_quantity', { ...at(b, id, key), p_line_id: line_id, p_from: from, p_to: to, p_qty: qty, p_reason: reason }),
    requestReturn: (b, id, data, key) => call('request_external_return', { ...at(b, id, key), p_data: data }),
    checkInReturn: (b, returnId, { restocked, writtenOff, note }, key) => call('check_in_external_return', { p_business_id: b, p_return_id: returnId, p_restocked: restocked, p_written_off: writtenOff, p_note: note || null, p_request_key: key }),
    recordPayment: (b, id, data, key) => call('record_external_payment', { ...at(b, id, key), p_data: data }),
    voidPayment: (b, paymentId, reason) => call('void_external_payment', { p_business_id: b, p_payment_id: paymentId, p_reason: reason }),
    adjustAmount: (b, id, { amount, reason }, key) => call('adjust_external_amount', { ...at(b, id, key), p_amount: amount, p_reason: reason }),
    invite: (b, id) => call('invite_external_receiver', { p_business_id: b, p_id: id }),
    unlink: (b, id) => call('unlink_external_receiver', { p_business_id: b, p_id: id }),
    claim: (b, code) => call('claim_external_transfer', { p_business_id: b, p_code: code }),
  }
}
export const externalTransferRepository = createExternalTransferRepository()
