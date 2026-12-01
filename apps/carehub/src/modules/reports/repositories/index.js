import { sbFetch } from '../../../services/supabase'
import { pagedQuery } from '../../../lib/pagedQuery'
import { isMissingObject } from '../../../lib/dbErrors'
import { fetchProductCosts } from '../../inventory/productColumns'

// ── Profit sources (docs/architecture/Total-Profit.md) ───────────────────────
// The cost of each product when it was sold (sale_costs, carehub_20270222), and the current costs for lines the record
// does not cover. Both answer only to people allowed to see cost prices (can_view_cost_price): everyone else gets
// nothing, and the Reports page does not ask.
export function createProfitRepository(request = sbFetch) {
  return {
    // { available, bySale: { saleId: { line_costs, estimated_ids } } } for sales made in [fromIso, toIso).
    // `available: false` until carehub_20270222 is applied.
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

    // { productId: cost } now, for the given products ({} for people who may not see costs, or on failure).
    async getCurrentCosts(businessId, productIds) {
      return fetchProductCosts(request, businessId, productIds)
    },
  }
}

export const profitRepository = createProfitRepository()
