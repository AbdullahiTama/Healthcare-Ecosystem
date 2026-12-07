import { sbFetch } from '../../../services/supabase'

// An update that matched no row (deleted meanwhile, or not the caller's) reads as not found, the same refusal the
// database functions give, rather than a silent success.
async function oneRow(promise) {
  const rows = await promise
  if (Array.isArray(rows) && rows.length === 0) throw new Error('DEMAND_NOT_FOUND: that record was not found')
  return rows
}

// Edits and deletes follow carehub_20270305_demand_edit_delete: open records only; deleting goes through
// delete_demand_record (owner or a delete role, audited), plain DELETE is closed. See demandRecords.js.
export function createDemandRepository({ request = sbFetch } = {}) {
  return {
    async getOutOfStock(businessId) {
      return request(`out_of_stock?business_id=eq.${businessId}&order=created_at.desc&select=*`)
    },

    async addOutOfStock(data) {
      return request('out_of_stock', {
        method: 'POST',
        body: JSON.stringify(data),
      })
    },

    async updateOutOfStock(id, data) {
      return oneRow(request(`out_of_stock?id=eq.${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
        prefer: 'return=representation',
      }))
    },

    async getCustomerRequests(businessId) {
      return request(`customer_requests?business_id=eq.${businessId}&order=created_at.desc&select=*`)
    },

    async addCustomerRequest(data) {
      return request('customer_requests', {
        method: 'POST',
        body: JSON.stringify(data),
      })
    },

    async updateCustomerRequest(id, data) {
      return oneRow(request(`customer_requests?id=eq.${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
        prefer: 'return=representation',
      }))
    },

    async getRequisitions(businessId) {
      const reqs = await request(`requisitions?business_id=eq.${businessId}&order=created_at.desc&select=*`)
      const list = reqs || []
      const ids = list.map(r => r.id)
      if (ids.length === 0) return list
      const items = await request(`requisition_items?requisition_id=in.(${ids.join(',')})&select=*`)
      const byReq = {}
      ;(items || []).forEach(it => { (byReq[it.requisition_id] = byReq[it.requisition_id] || []).push(it) })
      return list.map(r => ({ ...r, items: byReq[r.id] || [] }))
    },

    async addRequisition({ business_id, supplier_name, note, items }) {
      return request('rpc/create_requisition', {
        method: 'POST',
        body: JSON.stringify({ p_business_id: business_id, p_supplier_name: supplier_name, p_note: note || null, p_items: items || [] }),
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
      })
    },

    // A draft requisition's supplier, note and lines, replaced in one transaction.
    async editRequisition({ id, supplier_name, note, items }) {
      return request('rpc/update_requisition', {
        method: 'POST',
        body: JSON.stringify({ p_requisition_id: id, p_supplier_name: supplier_name, p_note: note || null, p_items: items || [] }),
      })
    },

    // kind: 'out_of_stock' | 'customer_request' | 'requisition' (demandRecords.js).
    async deleteRecord(kind, id) {
      return request('rpc/delete_demand_record', {
        method: 'POST',
        body: JSON.stringify({ p_kind: kind, p_id: id }),
      })
    },

    async updateRequisition(id, data) {
      return oneRow(request(`requisitions?id=eq.${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
        prefer: 'return=representation',
      }))
    },
  }
}

export const demandRepository = createDemandRepository()
