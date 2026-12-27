import { sbFetch } from '../../../services/supabase'
import { pagedQuery } from '../../../lib/pagedQuery'
import { isMissingObject } from '../../../lib/dbErrors'

// Packaging units of a business's products (carehub_20270432). Reads follow the tables' visibility rules; changes go
// through save_product_units, which checks the permission and the whole packaging in one transaction.
export function createProductUnitRepository(request = sbFetch) {
  return {
    // { available, units, names }. `available` is false in a database without the migration: units are then not offered.
    async list(businessId) {
      try {
        const [units, names] = await Promise.all([
          pagedQuery(request, `product_units?business_id=eq.${businessId}&is_active=is.true&order=product_id.asc,factor.asc,id.asc&select=*`),
          request(`business_units?business_id=eq.${businessId}&order=name.asc&select=name`),
        ])
        return { available: true, units: units || [], names: (names || []).map((n) => n.name) }
      } catch (e) {
        if (isMissingObject(e)) return { available: false, units: [], names: [] }
        throw e
      }
    },

    // Whether a unit can be entered in parts (carehub_20270445). Only the missing column says no.
    async takesParts() {
      try {
        await request('product_units?select=allow_part&limit=1')
        return true
      } catch (e) {
        if (/allow_part/.test(String(e?.message)) || isMissingObject(e)) return false
        throw e
      }
    },

    // `expected`: the ids of the units the screen loaded; a change made elsewhere since is refused, not overwritten.
    async save(productId, rows, { confirmBase = false, expected = null } = {}) {
      return (await request('rpc/save_product_units', {
        method: 'POST',
        body: JSON.stringify({ p_product_id: productId, p_units: rows, p_confirm_base: confirmBase, p_expected: expected }),
      })) || []
    },
  }
}

export const productUnitRepository = createProductUnitRepository()
