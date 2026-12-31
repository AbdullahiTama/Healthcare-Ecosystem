import { sbFetchAfterUpdate } from '../../lib/databaseUpdate'
import { isMissingObject } from '../../lib/dbErrors'

// Default markups, price origins, price history and the bulk price update (carehub_20270456). The database decides who
// may read or change each one. Reads answer { available: false } on a database without the migration.
export function createPricingRepository(request = sbFetchAfterUpdate) {
  const call = async (fn, body) => {
    const r = await request('rpc/' + fn, { method: 'POST', body: JSON.stringify(body) })
    return Array.isArray(r) && fn !== 'get_bulk_price_updates' ? r[0] : r
  }
  const read = async (fn, body, missing) => {
    try { return await call(fn, body) } catch (e) { if (isMissingObject(e)) return missing; throw e }
  }
  const scopeArgs = ({ tier, pct, scope, purchaseId = null, excludeManual }) => ({
    p_tier: tier, p_pct: Number(pct), p_scope: scope, p_purchase_id: scope === 'purchase' ? purchaseId : null, p_exclude_manual: !!excludeManual,
  })
  return {
    async getDefaults(businessId) {
      const r = await read('get_markup_defaults', { p_business_id: businessId }, null)
      const pct = (v) => (v == null ? null : Number(v))
      return { available: !!r, retail: pct(r?.retail_pct), wholesale: pct(r?.wholesale_pct), canEdit: !!r?.can_edit }
    },
    setDefaults: (businessId, { retail, wholesale }) => call('set_markup_defaults', { p_business_id: businessId, p_retail_pct: retail, p_wholesale_pct: wholesale }),
    getOrigins: (businessId, productIds) => read('product_price_origins', { p_business_id: businessId, p_product_ids: productIds }, {}),
    previewBulk: (businessId, choice) => call('preview_bulk_price_update', { p_business_id: businessId, ...scopeArgs(choice) }),
    applyBulk: (businessId, choice, { fingerprint, requestKey }) =>
      call('apply_bulk_price_update', { p_business_id: businessId, p_request_key: requestKey, ...scopeArgs(choice), p_fingerprint: fingerprint }),
    getHistory: (businessId, productId, { limit = 20, offset = 0 } = {}) =>
      read('get_product_price_history', { p_business_id: businessId, p_product_id: productId, p_limit: limit, p_offset: offset }, { available: false, rows: [], total: 0 }),
  }
}

export const pricingRepository = createPricingRepository()
