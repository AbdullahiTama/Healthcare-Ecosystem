// Data access for the affiliate programme (carehub_20270401), its signed terms (carehub_20270417) and manual plan payments (carehub_20270402).
//
// Every call is a database function or a CareHub API endpoint: the browser never writes an affiliate table, computes a
// commission or decides an attribution. Amounts shown here are what the database recorded.

import { sbFetch } from '../../../services/supabase'
import { fetchWithSession } from '../../../lib/sessionFetch'

const rpc = (request, name, args = {}) => request(`rpc/${name}`, { method: 'POST', body: JSON.stringify(args) })

async function postJson(fetchImpl, url, body) {
  const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`)
    err.status = res.status
    err.data = data
    throw err
  }
  return data
}

export function createAffiliateRepository({ request = sbFetch, publicFetch = (...a) => fetch(...a), sessionFetch = fetchWithSession } = {}) {
  return {
    // ── public / applicant ──
    // resolves to { status, retryAfter? }: see api/_handlers/affiliate-signup.js
    signup: (email) => postJson(publicFetch, '/api/affiliate-signup', { email }),
    trackReferral: (code, path, referrer) => postJson(publicFetch, '/api/affiliate-referrals', { code, path, referrer }),
    myDashboard: () => rpc(request, 'affiliate_my_dashboard'),
    apply: (application) => rpc(request, 'affiliate_apply', { p_application: application }),
    updateProfile: (profile) => rpc(request, 'affiliate_update_profile', { p_profile: profile }),
    setPayoutDetails: (method, details) => rpc(request, 'affiliate_set_payout_details', { p_method: method, p_details: details }),
    signAgreement: ({ fingerprint, fullName, signatureType, signature }) =>
      rpc(request, 'affiliate_sign_agreement', { p_fingerprint: fingerprint, p_full_name: fullName, p_signature_type: signatureType, p_signature: signature }),
    // The signer's own agreement, or any agreement for a platform administrator.
    agreement: (id) => rpc(request, 'affiliate_agreement_document', { p_agreement_id: id }),

    // ── platform admin ──
    list: ({ status = null, search = null } = {}) => rpc(request, 'admin_affiliate_list', { p_status: status || null, p_search: search || null }),
    detail: (id) => rpc(request, 'admin_affiliate_detail', { p_affiliate_id: id }),
    review: (id, decision, note) => rpc(request, 'admin_affiliate_review', { p_affiliate_id: id, p_decision: decision, p_note: note || null }),
    setStatus: (id, status, reason) => rpc(request, 'admin_affiliate_set_status', { p_affiliate_id: id, p_status: status, p_reason: reason }),
    regenerateCode: (id, reason) => rpc(request, 'admin_affiliate_regenerate_code', { p_affiliate_id: id, p_reason: reason }),
    setRate: (id, rate, reason) => rpc(request, 'admin_affiliate_set_rate', { p_affiliate_id: id, p_rate: rate, p_reason: reason }),
    settings: () => rpc(request, 'admin_affiliate_settings'),
    updateSettings: (settings, reason) => rpc(request, 'admin_affiliate_update_settings', { p_settings: settings, p_reason: reason }),
    verifyPayoutDetails: (id) => rpc(request, 'admin_affiliate_verify_payout_details', { p_affiliate_id: id }),
    reviewReferral: (referralId, decision, reason) => rpc(request, 'admin_affiliate_review_referral', { p_referral_id: referralId, p_decision: decision, p_reason: reason }),
    setCommissionStatus: (ids, status, reason) => rpc(request, 'admin_affiliate_set_commission_status', { p_ids: ids, p_status: status, p_reason: reason || null }),
    createPayout: (affiliateId, entryIds, note) => rpc(request, 'admin_affiliate_create_payout', { p_affiliate_id: affiliateId, p_entry_ids: entryIds || null, p_note: note || null }),
    approvePayout: (id) => rpc(request, 'admin_affiliate_approve_payout', { p_payout_id: id }),
    markPayoutPaid: (id, { method, reference, paidOn, note }) =>
      rpc(request, 'admin_affiliate_mark_payout_paid', { p_payout_id: id, p_method: method, p_reference: reference, p_paid_on: paidOn, p_note: note || null }),
    cancelPayout: (id, reason) => rpc(request, 'admin_affiliate_cancel_payout', { p_payout_id: id, p_reason: reason }),
    commissions: ({ status, affiliateId, from, to, search, limit = 500 } = {}) => rpc(request, 'admin_affiliate_commissions', {
      p_status: status || null, p_affiliate_id: affiliateId || null, p_from: from || null, p_to: to || null, p_search: search || null, p_limit: limit,
    }),
    terms: () => rpc(request, 'admin_affiliate_terms'),
    publishTerms: ({ basedOn, title, body, requiresAcceptance, changeSummary }) => rpc(request, 'admin_affiliate_publish_terms', {
      p_based_on: basedOn, p_title: title, p_body: body, p_requires_acceptance: requiresAcceptance, p_change_summary: changeSummary,
    }),
    agreementsOf: (affiliateId) => rpc(request, 'admin_affiliate_agreements', { p_affiliate_id: affiliateId }),
    reconcile: () => rpc(request, 'reconcile_affiliate_commissions'),

    // ── manual bank-transfer payments ──
    manualPayments: ({ status = null, search = null } = {}) => rpc(request, 'admin_manual_payments', { p_status: status || null, p_search: search || null }),
    // Confirmation goes through the API: it verifies the admin's session and looks up the list price server-side.
    confirmManualPayment: (body) => sessionFetch('/api/manual-plan-payments', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(async (res) => {
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { const err = new Error(data.error || `Request failed (${res.status})`); err.status = res.status; err.data = data; throw err }
      return data
    }),
    rejectManualPayment: (id, reason) => rpc(request, 'reject_manual_payment_notice', { p_id: id, p_reason: reason }),
    reversePlanPayment: (paymentId, reason, refundReference) =>
      rpc(request, 'admin_reverse_plan_payment', { p_payment_id: paymentId, p_reason: reason, p_refund_reference: refundReference || null }),
    submitManualPaymentNotice: ({ businessId, months, amount, bankReference, paidOn, payerName, note }) =>
      rpc(request, 'submit_manual_payment_notice', {
        p_business_id: businessId, p_months: months, p_amount: amount, p_bank_reference: bankReference, p_paid_on: paidOn,
        p_payer_name: payerName || null, p_note: note || null,
      }),
  }
}

export const affiliateRepository = createAffiliateRepository()
