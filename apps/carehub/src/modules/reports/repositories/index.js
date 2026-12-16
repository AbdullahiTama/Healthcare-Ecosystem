import { sbFetch } from '../../../services/supabase'
import { pagedQuery } from '../../../lib/pagedQuery'
import { isMissingObject } from '../../../lib/dbErrors'
import { fetchProductCosts } from '../../inventory/productColumns'

// ── Profit sources (docs/architecture/Total-Profit.md) ───────────────────────
// The cost of each product when it was sold (sale_costs, carehub_20270226), and the current costs for lines the record
// does not cover. Both answer only to people allowed to see cost prices (can_view_cost_price): everyone else gets
// nothing, and the Reports page does not ask.
const RETURN_BATCH = 80

export function createProfitRepository(request = sbFetch) {
  return {
    // { available, bySale: { saleId: { line_costs, estimated_ids } } } for sales made in [fromIso, toIso).
    // `available: false` until carehub_20270226 is applied.
    async getSaleCosts(businessId, fromIso, toIso) {
      const range = (fromIso ? `&sale_created_at=gte.${fromIso}` : '') + (toIso ? `&sale_created_at=lt.${toIso}` : '')
      try {
        const rows = await pagedQuery(request, `sale_costs?business_id=eq.${businessId}${range}&order=sale_created_at.asc,sale_id.asc&select=sale_id,line_costs,estimated_ids`)
        return { available: true, bySale: Object.fromEntries((rows || []).map((r) => [r.sale_id, { line_costs: r.line_costs || {}, estimated_ids: r.estimated_ids || [] }])) }
      } catch (e) {
        if (isMissingObject(e)) return { available: false, bySale: {} }
        throw e
      }
    },

    // What came back on refunded sales (sale_return_lines, carehub_20270319): { available, rows: [{ sale_id,
    // product_id, qty, condition }] }. Only the columns members may read (never unit_cost). Asked in batches of sale
    // ids to keep each URL short. `available: false` until the migration is applied: profit then keeps every refund
    // as money only, as before.
    async getReturnLines(businessId, saleIds) {
      const ids = [...new Set((saleIds || []).filter((id) => id != null).map(String))]
      if (!ids.length) return { available: true, rows: [] }
      const rows = []
      try {
        for (let i = 0; i < ids.length; i += RETURN_BATCH) {
          const list = ids.slice(i, i + RETURN_BATCH).map(encodeURIComponent).join(',')
          const page = await pagedQuery(request, `sale_return_lines?business_id=eq.${businessId}&sale_id=in.(${list})&order=created_at.asc,id.asc&select=sale_id,product_id,qty,condition`)
          rows.push(...(page || []))
        }
      } catch (e) {
        if (isMissingObject(e)) return { available: false, rows: [] }
        throw e
      }
      return { available: true, rows }
    },

    // { productId: cost } now, for the given products ({} for people who may not see costs, or on failure).
    async getCurrentCosts(businessId, productIds) {
      return fetchProductCosts(request, businessId, productIds)
    },
  }
}

export const profitRepository = createProfitRepository()
