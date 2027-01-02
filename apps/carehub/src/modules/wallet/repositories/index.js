import { sbFetch } from '../../../services/supabase'

export function createWalletRepository({ request = sbFetch } = {}) {
  const rpc = (name, body) => request(`rpc/${name}`, { method: 'POST', body: JSON.stringify(body) })
  return {
    async getWallet(businessId) {
      return request(`business_wallets?business_id=eq.${businessId}`)
    },

    async getTransactions(businessId) {
      return request(`business_wallet_transactions?business_id=eq.${businessId}&order=created_at.desc&limit=100`)
    },

    // `columns`: a narrower select for screens that must not carry bank account details (Commerce > Payments).
    async getWithdrawals(businessId, { columns } = {}) {
      return request(`business_withdrawal_requests?business_id=eq.${businessId}&order=created_at.desc&limit=50${columns ? `&select=${columns}` : ''}`)
    },

    // The one business wallet (carehub_20270465). Call these only after fetchWalletState() or sms_compose_options said it is in use:
    // a call to a function the database does not have yet is slow for everyone (CODE_AUDIT A179).
    async overview(businessId) {
      return rpc('business_wallet_overview', { p_business: businessId })
    },
    async history(businessId, { category, direction, status, from, to, search } = {}, limit = 25, offset = 0) {
      return rpc('business_wallet_history', { p_business: businessId, p_category: category || null, p_direction: direction || null, p_status: status || null, p_from: from || null, p_to: to || null, p_search: search || null, p_limit: limit, p_offset: offset })
    },
    adminOverview: (from, to, search = '', limit = 50, offset = 0) => rpc('business_wallet_admin_overview', { p_from: from, p_to: to, p_search: search || null, p_limit: limit, p_offset: offset }),
    adminAdjust: (request, businessId, amountKobo, reason) => rpc('business_wallet_admin_adjust', { p_request: request, p_business: businessId, p_amount_kobo: amountKobo, p_reason: reason }),
    adminSuspend: (businessId, suspend, reason) => rpc('business_wallet_admin_suspend', { p_business: businessId, p_suspend: suspend, p_reason: reason }),
    adminSaveSettings: (min, max, moveCap, reason) => rpc('business_wallet_admin_save_settings', { p_min: min, p_max: max, p_move_cap: moveCap, p_reason: reason }),
  }
}

export const walletRepository = createWalletRepository()
