import { sbFetch } from '../../../services/supabase'
import { isMissingObject } from '../../../lib/dbErrors'

const key = (businessId) => `carehub_payment_methods_${businessId}`

// The business's payment methods (carehub_20270431). Rows are kept on the device so an offline till still offers them.
// { ready, rows }: ready false when the database update is not applied; the till then has the five built-in methods.
export function createPaymentMethodRepository({ request = sbFetch, storage = globalThis.localStorage } = {}) {
  const saved = (businessId) => {
    try { const v = JSON.parse(storage?.getItem(key(businessId)) || 'null'); return Array.isArray(v) ? v : null } catch (e) { return null }
  }
  const keep = (businessId, rows) => { try { storage?.setItem(key(businessId), JSON.stringify(rows)) } catch (e) { /* storage full or blocked */ } }
  // Only the missing column says no; a request that failed is the caller's.
  const hasMethodLink = async (table) => {
    try {
      await request(`${table}?select=method_id&limit=1`)
      return true
    } catch (e) {
      if (/method_id/.test(String(e?.message)) || isMissingObject(e)) return false
      throw e
    }
  }
  return {
    saved,
    async list(businessId) {
      try {
        const rows = (await request(`pos_payment_methods?business_id=eq.${businessId}&order=sort_order.asc&select=id,builtin,name,icon,is_active,show_on_main,show_in_more,sort_order`)) || []
        keep(businessId, rows)
        return { ready: true, rows }
      } catch (e) {
        if (isMissingObject(e)) return { ready: false, rows: [] }
        throw e
      }
    },
    // Whether a customer's later repayment (carehub_20270442), or money the business pays out (carehub_20270444: expenses,
    // suppliers, debts it owes, salaries), can name one of its own methods.
    takesRepayments: () => hasMethodLink('debt_payments'),
    takesPayouts: () => hasMethodLink('expense_payments'),
    // The business's own methods a refund can go back by: names, or [] until the database takes them (carehub_20270443).
    async refundMethods(businessId) {
      try {
        return (await request('rpc/refund_payment_methods', { method: 'POST', body: JSON.stringify({ p_business_id: businessId }) })) || []
      } catch (e) {
        if (isMissingObject(e)) return []
        throw e
      }
    },
    // The whole arrangement, in one transaction. Returns the saved rows.
    async save(businessId, methods) {
      const rows = (await request('rpc/save_pos_payment_methods', { method: 'POST', body: JSON.stringify({ p_business_id: businessId, p_methods: methods }) })) || []
      keep(businessId, rows)
      return rows
    },
  }
}
export const paymentMethodRepository = createPaymentMethodRepository()
