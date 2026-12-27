// POST /api/sms { action, ... }
//   quote            { campaign_id }                                     render, measure and price a draft
//   confirm          { campaign_id, version, cost_kobo, recipients, scheduled_at? }   do it again, then reserve and queue
//   recharge_quote   { business_id }                                     the processing fee rate
//   recharge         { business_id, package_id | amount_kobo, callback_url }   start a Paystack payment
//   verify_recharge  { business_id, reference }                          the person came back from Paystack
//   pay_wallet       { business_id, package_id | amount_kobo, request_id, pin }   the owner buys credit with business wallet money
//   admin_health     {}                                                  platform admin: is the server ready (never a key)
//   opt_out          { token, scope? }                                   public: the customer's own opt-out page
//
// AUTHORISATION. Every action but opt_out first asks the database AS THE SIGNED-IN USER (sms_quote_rows, sms_can). The service-role
// client is used only after that, and never with an id the user has not just proved they may use. The browser never sends message
// text, prices or recipients to confirm: it sends what it was shown (cost, count, version) and the server recomputes all of it.
import { createPaymentIntent, markIntentPending, markIntentFailed, newReference, resolveCallbackUrl, getTopupFeeRate, checkWithdrawalPin, sendSecurityAlert } from '@care-ecosystem/shared-payments'
import { supabase as serviceClient } from '../_lib/supabase.js'
import { userClientFor } from '../_lib/userClient.js'
import { getPaystackProvider, paymentLogger } from '../_lib/payments.js'
import { settleIntentForRequest } from '../_lib/intentSettlement.js'
import { runSettlementEffects } from '../_lib/settlementEffects.js'
import { getSecurityMailer } from '../_lib/securityMailer.js'
import { requirePlatformAdmin } from '../_lib/requirePlatformAdmin.js'
import { adapters, liveSendingAllowed } from '../_lib/sms/adapters.js'
import { report } from '../_lib/sms/worker.js'
import { buildMessages, examples, templateProblems } from '../../src/modules/bulk-sms/services/compose.js'
import { REASONS } from '../../src/modules/bulk-sms/services/labels.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RECHARGE_ERRORS = { SM010: 'SMS recharges are not open yet.', SM011: 'That package is no longer available. Refresh and choose again.', SM012: 'Choose an amount within the limits shown.' }
const naira = (kobo) => `₦${(Number(kobo) / 100).toLocaleString('en-NG')}`
const WALLET_PAY_REFUSALS = {
  not_open: () => 'Paying from the business wallet is not open for your business yet.',
  insufficient: (r) => `Your business wallet can pay up to ${naira(r.spendable_kobo)} right now.`,
  daily_limit: (r) => (r.left_kobo > 0 ? `That is over the daily limit. You can still pay ${naira(r.left_kobo)} today.` : 'You have reached the daily limit for paying from the business wallet. Try again tomorrow.'),
}

class Refused extends Error {
  constructor(status, message, code, extra) { super(message); this.status = status; this.code = code; this.extra = extra }
}

// A database refusal in words the person can act on; anything unexpected stays a 500 without its details.
function databaseRefusal(error) {
  const status = { 42501: 403, P0002: 404, 22023: 400, 55000: 409 }[error.code]
  return status ? new Refused(status, error.message) : new Error(error.message)
}

export function linkOrigin(req, env = process.env) {
  const configured = String(env.SMS_LINK_ORIGIN || env.APP_URL || '').trim().replace(/\/+$/, '')
  return /^https?:\/\/[^/]+$/.test(configured) ? configured : `https://${req.headers['x-forwarded-host'] || req.headers.host}`
}

export function createSmsHandler({ service = serviceClient, userClient = userClientFor, env = process.env, paystack = getPaystackProvider, log = console } = {}) {
  const serviceRpc = async (name, args) => { const { data, error } = await service.rpc(name, args); if (error) throw Object.assign(new Error(error.message), { code: error.code }); return data }

  async function prepare(asUser, req, campaignId) {
    if (!UUID.test(String(campaignId || ''))) throw new Refused(400, 'Missing campaign')
    const { data: quote, error } = await asUser.rpc('sms_quote_rows', { p_campaign: campaignId })
    if (error) throw databaseRefusal(error)
    const measure = adapters[quote.provider]?.measure
    const built = buildMessages(quote, { origin: linkOrigin(req, env), measure })
    const problems = templateProblems(quote.campaign.body, { purpose: quote.campaign.purpose, segmentType: quote.campaign.segment_type })
    const reason = problems.length ? 'template' : !quote.rows.length ? 'no_recipients' : quote.rows.length > quote.max_recipients ? 'too_many_recipients'
      : built.needsCorrection.length ? 'needs_correction' : built.priceMissing ? 'price_missing' : quote.problem || (built.cost_kobo > quote.available_kobo ? 'insufficient_balance' : null)
    return { quote, built, problems, reason }
  }

  const actions = {
    async quote({ asUser, req }) {
      const { quote, built, problems, reason } = await prepare(asUser, req, req.body.campaign_id)
      return {
        version: quote.campaign.version, counts: quote.counts, recipients: built.messages.length, segments: built.segments, cost_kobo: built.priceMissing ? null : built.cost_kobo,
        available_kobo: quote.available_kobo, encodings: { gsm7: built.messages.filter((m) => m.encoding === 'gsm7').length, ucs2: built.messages.filter((m) => m.encoding === 'ucs2').length },
        examples: examples(built.messages), needs_correction: built.needsCorrection.slice(0, 50), needs_correction_count: built.needsCorrection.length,
        template_problems: problems, blocked: reason, blocked_text: reason ? problems[0] || REASONS[reason] : null,
      }
    },

    async confirm({ asUser, user, req }) {
      const { version, cost_kobo: cost, recipients, scheduled_at: at } = req.body
      if (at != null && Number.isNaN(Date.parse(at))) throw new Refused(400, REASONS.invalid_schedule, 'invalid_schedule')
      let prepared
      try { prepared = await prepare(asUser, req, req.body.campaign_id) } catch (e) {
        // A repeat of a confirmation whose answer was lost: say so instead of reporting a failure. The user was authorised by the
        // same function, which only gets this far for someone allowed to send for that business.
        if (e.status === 409) throw new Refused(409, e.message, 'already_confirmed')
        throw e
      }
      const { quote, built, problems, reason } = prepared
      if (reason) throw new Refused(409, problems[0] || REASONS[reason], reason)
      if (quote.campaign.version !== version || built.cost_kobo !== cost || built.messages.length !== recipients) throw new Refused(409, REASONS.quote_changed, 'quote_changed')
      const out = await serviceRpc('sms_confirm_campaign', {
        p_campaign: quote.campaign.id, p_version: version, p_actor_id: user.id, p_actor: quote.actor, p_expected_kobo: cost, p_scheduled_at: at || null,
        p_rows: built.messages.map((m) => ({ phone: m.phone, body: m.body, encoding: m.encoding, segments: m.segments })),
      }).catch(async (e) => {
        // The database rolled everything back, but holding the money should never fail in a way it does not explain.
        if (!['42501', 'P0002', '22023', '55000'].includes(e.code)) await report(service, 'sms_count_problem', { p_kind: 'wallet_failure', p_provider: null, p_detail: e.message })
        throw e
      })
      if (!out.ok) throw new Refused(409, REASONS[out.reason] || 'This campaign cannot be sent now.', out.reason)
      log.info?.('[sms] confirmed', { campaign: quote.campaign.id, recipients: out.recipients, segments: out.segments })
      return out
    },

    async recharge_quote({ asUser, req }) {
      await mustManageWallet(asUser, req.body.business_id)
      return { fee_rate: await getTopupFeeRate(service, { logger: paymentLogger }) }
    },

    async recharge({ asUser, user, req }) {
      const { business_id: businessId, package_id: packageId, amount_kobo: amount, callback_url: requested } = req.body
      await mustManageWallet(asUser, businessId)
      if (!user.email) throw new Refused(400, 'Your account needs an email address to pay online.')
      if (packageId ? !UUID.test(packageId) : !Number.isSafeInteger(amount)) throw new Refused(400, 'Choose a package or an amount.')
      const callback = resolveCallbackUrl({ requested, req })
      if (!callback.ok) throw new Refused(400, 'Invalid return address', 'invalid_callback_url')
      const rate = await getTopupFeeRate(service, { logger: paymentLogger })
      const reference = newReference('ch_sms', businessId)
      let r
      try {
        r = await serviceRpc('sms_start_recharge', { p_business: businessId, p_reference: reference, p_package: packageId || null, p_amount: packageId ? null : amount, p_fee_rate: rate, p_actor: user.email })
      } catch (e) {
        if (RECHARGE_ERRORS[e.code]) throw new Refused(409, RECHARGE_ERRORS[e.code], e.code)
        throw e
      }
      const intent = await createPaymentIntent(service, {
        reference, application: 'carehub', purpose: 'sms_wallet_recharge', businessId, entityType: 'sms_recharge', entityId: r.id, expectedAmountKobo: r.amount_kobo + r.fee_kobo,
        metadata: { base_amount_kobo: r.amount_kobo, fee_kobo: r.fee_kobo, fee_rate: rate },
      })
      try {
        const init = await paystack().initializePayment({ reference, amountKobo: intent.expected_amount, email: user.email, callbackUrl: callback.url, metadata: { intent_id: intent.id, purpose: 'sms_wallet_recharge' } })
        await markIntentPending(service, intent.id)
        return { authorization_url: init.authorizationUrl, reference, amount_kobo: r.amount_kobo, fee_kobo: r.fee_kobo, total_kobo: r.amount_kobo + r.fee_kobo, credit_kobo: r.credit_kobo }
      } catch (e) {
        if (!e.ambiguous) await markIntentFailed(service, intent.id).catch(() => {})
        log.error?.('[sms] recharge not started', { reference, message: e.message })
        throw new Refused(502, 'The payment could not be started. Please try again.')
      }
    },

    async verify_recharge({ asUser, req }) {
      const { business_id: businessId, reference } = req.body
      await mustManageWallet(asUser, businessId)
      const out = await settleIntentForRequest({ supabase: service, reference, purpose: 'sms_wallet_recharge', business: { id: businessId }, provider: paystack() })
      if (out.outcome === 'already_settled') return { credited: true, repeated: true }
      if (out.outcome !== 'settled') throw new Refused(out.http, out.body?.error || 'The payment is not confirmed yet.', out.outcome, out.body)
      await runSettlementEffects(service, out.result)
      return { credited: true, credited_kobo: out.result.credited_kobo, available_kobo: out.result.new_available }
    },

    // Business wallet money. The database takes it and adds the credit in one step, and checks the owner, limits and balance again.
    async pay_wallet({ asUser, user, req }) {
      const { business_id: businessId, package_id: packageId, amount_kobo: amount, request_id: requestId, pin } = req.body
      await mustManageWallet(asUser, businessId)
      if (!UUID.test(String(requestId || ''))) throw new Refused(400, 'Missing request')
      if (packageId ? !UUID.test(packageId) : !Number.isSafeInteger(amount)) throw new Refused(400, 'Choose a package or an amount.')
      const { data: view, error } = await asUser.rpc('sms_wallet_view', { p_business: businessId, p_limit: 1 })
      if (error) throw databaseRefusal(error)
      if (view.recharge.wallet?.allowed !== true) throw new Refused(403, 'Only the account owner can pay from the business wallet.', 'owner_only')
      // The second factor against a stolen session, as for a withdrawal. Nothing below runs without it.
      const checked = await checkWithdrawalPin(service, user.id, pin, { onLocked: () => sendSecurityAlert('pin_locked', async () => (await getSecurityMailer()).sendPinLocked({ to: user.email })) })
      if (!checked.ok) throw new Refused(checked.status, checked.error, checked.code)
      let out
      try {
        out = await serviceRpc('sms_pay_from_business_wallet', { p_request: requestId, p_business: businessId, p_package: packageId || null, p_amount: packageId ? null : amount, p_actor_id: user.id, p_actor_email: user.email })
      } catch (e) {
        if (RECHARGE_ERRORS[e.code]) throw new Refused(409, RECHARGE_ERRORS[e.code], e.code)
        const known = databaseRefusal(e)
        if (!(known instanceof Refused)) await report(service, 'sms_count_problem', { p_kind: 'wallet_failure', p_provider: null, p_detail: e.message })
        throw known
      }
      if (!out.ok) throw new Refused(409, WALLET_PAY_REFUSALS[out.reason]?.(out) || 'The payment could not be made.', out.reason)
      log.info?.('[sms] credit bought from the business wallet', { reference: out.reference, repeated: out.repeated })
      return out
    },
  }

  async function mustManageWallet(asUser, businessId) {
    if (!UUID.test(String(businessId || ''))) throw new Refused(400, 'Missing business')
    const { data, error } = await asUser.rpc('sms_can', { p_business: businessId, p_perm: 'canManageSmsWallet' })
    if (error) throw databaseRefusal(error)
    if (data !== true) throw new Refused(403, 'Your role does not allow this in Bulk SMS.')
  }

  async function optOut(req) {
    const { token, scope = null } = req.body
    if (!/^[A-Za-z0-9]{10,32}$/.test(String(token || '')) || ![null, 'all', 'marketing'].includes(scope)) return { found: false }
    return serviceRpc('sms_opt_out', { p_token: token, p_scope: scope })
  }

  // What the server has, never the values.
  async function adminHealth() {
    const { data, error } = await service.from('sms_providers').select('key, status, base_url, secret_name, webhook_secret_name')
    if (error) throw new Error(error.message)
    return {
      live_sending: liveSendingAllowed(env), worker_secret: !!env.CRON_SECRET,
      providers: data.map((p) => ({ key: p.key, adapter: !!adapters[p.key], key_present: !!env[p.secret_name], webhook_secret_present: !!env[p.webhook_secret_name], problem: adapters[p.key]?.problem(p, env) ?? 'no_adapter' })),
    }
  }

  return async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
    const action = String(req.body?.action || '')
    try {
      if (action === 'opt_out') return res.status(200).json(await optOut(req))
      if (action === 'admin_health') {
        const admin = await requirePlatformAdmin(req, service)
        if (admin.error) return res.status(admin.status).json({ error: admin.error })
        return res.status(200).json(await adminHealth())
      }
      if (!Object.hasOwn(actions, action)) return res.status(400).json({ error: 'Unknown action' })
      const token = /^Bearer\s+(\S+)$/i.exec(req.headers?.authorization || '')?.[1]
      if (!token) return res.status(401).json({ error: 'not_logged_in' })
      const asUser = userClient(token, env)
      const { data, error } = await asUser.auth.getUser(token)
      if (error || !data?.user?.id) return res.status(401).json({ error: 'not_logged_in' })
      return res.status(200).json(await actions[action]({ asUser, user: data.user, req }))
    } catch (e) {
      if (e instanceof Refused) return res.status(e.status).json({ ...(e.extra || {}), error: e.message, code: e.code })
      log.error?.('[sms] failed', { action, message: e.message })
      return res.status(500).json({ error: 'Something went wrong. Please try again.' })
    }
  }
}

export default createSmsHandler()
