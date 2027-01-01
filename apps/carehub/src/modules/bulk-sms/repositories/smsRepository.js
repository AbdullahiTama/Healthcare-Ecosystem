import { sbFetch } from '../../../services/supabase'
import { postWithSession } from '../../wallet/walletRequest'

// Bulk SMS (carehub_20270423 to 20270463). The tables are closed to the browser: every read and write is a database function that
// checks this person's switches for this business, or the /api/sms endpoint for what needs the server (pricing a campaign,
// confirming it, Paystack). `request` and `post` are injected so tests run without a network.
export function createSmsRepository({ request = sbFetch, post = postWithSession } = {}) {
  const rpc = (name, body = {}) => request(`rpc/${name}`, { method: 'POST', body: JSON.stringify(body) })
  const api = async (action, body) => {
    const r = await post('/api/sms', { action, ...body })
    if (!r.ok) throw Object.assign(new Error(r.data?.error || 'Something went wrong. Please try again.'), { code: r.data?.code, data: r.data })
    return r.data
  }
  return {
    dashboard: (b, from = null, to = null) => rpc('sms_dashboard', { p_business: b, p_from: from, p_to: to }),
    options: (b) => rpc('sms_compose_options', { p_business: b }),
    audience: (b, segment, purpose, search = null, limit = 50, offset = 0) => rpc('sms_audience_preview', { p_business: b, p_segment: segment, p_purpose: purpose, p_search: search, p_limit: limit, p_offset: offset }),
    contacts: (b) => rpc('sms_contacts_overview', { p_business: b }),
    recordConsent: (b, { clientIds = [], contactIds = [], purpose, status, method, source, obtainedOn = null }) => rpc('sms_record_consent', { p_business: b, p_client_ids: clientIds, p_contact_ids: contactIds, p_purpose: purpose, p_status: status, p_method: method, p_source: source, p_obtained_on: obtainedOn }),
    recordConsentFor: (b, { segment, purpose, method, source, obtainedOn = null }) => rpc('sms_record_consent_for', { p_business: b, p_segment: segment, p_purpose: purpose, p_method: method, p_source: source, p_obtained_on: obtainedOn }),
    peopleByPhone: (b, phones) => rpc('sms_people_by_phone', { p_business: b, p_phones: phones }),
    saveTemplate: (b, id, name, body) => rpc('sms_save_template', { p_business: b, p_id: id, p_name: name, p_body: body }),
    deleteTemplate: (b, id) => rpc('sms_delete_template', { p_business: b, p_id: id }),
    suppress: (b, phone, scope, reason) => rpc('sms_suppress', { p_business: b, p_phone: phone, p_scope: scope, p_reason: reason }),
    liftSuppression: (b, id, reason) => rpc('sms_lift_suppression', { p_business: b, p_id: id, p_reason: reason }),
    saveGroup: (b, id, name) => rpc('sms_save_group', { p_business: b, p_id: id, p_name: name }),
    deleteGroup: (b, id) => rpc('sms_delete_group', { p_business: b, p_id: id }),
    setGroupMembers: (b, group, ids, add) => rpc('sms_set_group_members', { p_business: b, p_group: group, p_client_ids: ids, p_add: add }),
    setRefillDate: (b, ids, due) => rpc('sms_set_refill_date', { p_business: b, p_client_ids: ids, p_due: due }),
    removeContacts: (b, ids) => rpc('sms_remove_contacts', { p_business: b, p_ids: ids }),
    importContacts: (b, id, { fileName, source, method, rows }) => rpc('sms_import_contacts', { p_business: b, p_import_id: id, p_file_name: fileName, p_source: source, p_consent_method: method || null, p_rows: rows }),
    saveSettings: (b, p) => rpc('sms_save_settings', { p_business: b, p }),
    wordings: (b) => rpc('sms_consent_wording_versions', { p_business: b }),
    consentRecords: (b, search = '', limit = 25, offset = 0) => rpc('sms_consent_records', { p_business: b, p_search: search || null, p_limit: limit, p_offset: offset }),
    senders: (b) => rpc('sms_sender_list', { p_business: b }),
    requestSender: (b, { sender, route, useCase, submit }) => rpc('sms_request_sender', { p_business: b, p_sender: sender, p_route: route, p_use_case: useCase, p_submit: submit }),
    submitSender: (b, id) => rpc('sms_submit_sender', { p_business: b, p_id: id }),
    saveDraft: (b, id, p) => rpc('sms_save_draft', { p_business: b, p_id: id, p }),
    deleteDraft: (b, id) => rpc('sms_delete_draft', { p_business: b, p_id: id }),
    campaigns: (b, filters = {}, limit = 20, offset = 0) => rpc('sms_campaign_list', { p_business: b, p_filters: filters, p_limit: limit, p_offset: offset }),
    campaign: (b, id, status = null, limit = 50, offset = 0) => rpc('sms_campaign_detail', { p_business: b, p_id: id, p_status: status, p_limit: limit, p_offset: offset }),
    campaignAction: (b, id, action) => rpc('sms_campaign_action', { p_business: b, p_id: id, p_action: action }),
    exportCampaign: (b, id) => rpc('sms_campaign_export', { p_business: b, p_id: id }),
    wallet: (b, before = null) => rpc('sms_wallet_view', { p_business: b, p_before: before }),
    quote: (id) => api('quote', { campaign_id: id }),
    confirm: (id, { version, cost_kobo, recipients, scheduledAt = null }) => api('confirm', { campaign_id: id, version, cost_kobo, recipients, scheduled_at: scheduledAt }),
    feeRate: (b) => api('recharge_quote', { business_id: b }),
    recharge: (b, { packageId = null, amountKobo = null, callbackUrl }) => api('recharge', { business_id: b, package_id: packageId, amount_kobo: amountKobo, callback_url: callbackUrl }),
    payFromWallet: (b, { packageId = null, amountKobo = null, requestId, pin }) => api('pay_wallet', { business_id: b, package_id: packageId, amount_kobo: amountKobo, request_id: requestId, pin }),
    verifyRecharge: (b, reference) => api('verify_recharge', { business_id: b, reference }),
    admin: {
      overview: () => rpc('sms_admin_overview'),
      health: () => api('admin_health', {}),
      saveSettings: (p, reason) => rpc('sms_admin_save_settings', { p, p_reason: reason }),
      saveProvider: (key, p, reason) => rpc('sms_admin_save_provider', { p_key: key, p, p_reason: reason }),
      addPrice: (p, reason) => rpc('sms_admin_add_price', { p, p_reason: reason }),
      endPrice: (id, reason) => rpc('sms_admin_end_price', { p_id: id, p_reason: reason }),
      savePackage: (id, p, reason) => rpc('sms_admin_save_package', { p_id: id, p, p_reason: reason }),
      decideSender: (id, p, reason) => rpc('sms_admin_decide_sender', { p_id: id, p, p_reason: reason }),
      usage: (from, to) => rpc('sms_admin_usage', { p_from: from, p_to: to }),
      restrict: (b, on, reason) => rpc('sms_admin_restrict_business', { p_business: b, p_restrict: on, p_reason: reason }),
      review: (id, release, reason) => rpc('sms_admin_review_campaign', { p_id: id, p_release: release, p_reason: reason }),
      wallets: (search = '') => rpc('sms_admin_wallets', { p_search: search }),
      adjust: (request, b, amount, reason) => rpc('sms_admin_adjust_wallet', { p_request: request, p_business: b, p_amount_kobo: amount, p_reason: reason }),
      resolveUnknown: (campaign, sent, reason) => rpc('sms_admin_resolve_unknown', { p_campaign: campaign, p_sent: sent, p_reason: reason }),
      alerts: (offset = 0, limit = 25) => rpc('sms_admin_alerts', { p_limit: limit, p_offset: offset }),
      checkNow: () => rpc('sms_admin_check_now'),
      alertAction: (id, action, reason) => rpc('sms_admin_alert_action', { p_id: id, p_action: action, p_reason: reason }),
      campaign: (id) => rpc('sms_admin_campaign', { p_id: id }),
      finance: (from, to) => rpc('sms_admin_finance', { p_from: from, p_to: to }),
    },
  }
}
export const smsRepository = createSmsRepository()
