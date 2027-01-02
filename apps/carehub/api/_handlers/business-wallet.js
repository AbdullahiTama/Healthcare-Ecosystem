// POST /api/business-wallet { action, ... }
//   state          {}                                                 any signed-in person: is the one wallet in use, limits, fee rate
//   move_earnings  { business_id, amount_kobo, request_id, pin }      the owner turns earnings into money for CareHub services
//   pay_plan       { months, request_id }                             the owner pays the CareHub plan from the wallet
//
// The database does the money work in one step and checks the owner, limits and balance again. Prices come from the plan table here,
// never from the browser. request_id makes a repeat after a lost answer return the first result.
import { checkWithdrawalPin, getTopupFeeRate, sendSecurityAlert } from '@care-ecosystem/shared-payments'
import { supabase as serviceClient } from '../_lib/supabase.js'
import { verifyBusiness } from '../_lib/verifyBusiness.js'
import { ownedBusiness } from '../_lib/ownedBusiness.js'
import { walletState } from '../_lib/walletState.js'
import { paymentLogger } from '../_lib/payments.js'
import { getSecurityMailer } from '../_lib/securityMailer.js'
import { runSettlementEffects } from '../_lib/settlementEffects.js'
import { PLAN_MONTHLY_NAIRA, PLAN_YEARLY_NAIRA } from '../../src/lib/planLimits.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const naira = (kobo) => `₦${(Number(kobo) / 100).toLocaleString('en-NG')}`
const REFUSALS = {
  not_open: () => 'This is not open for your business yet.',
  business_not_active: () => 'Your business account is not active. Contact support@carehub.ng.',
  suspended: () => 'CareHub has paused spending from this wallet. Contact support@carehub.ng.',
  insufficient: (r) => (r.movable_kobo != null ? `You can move up to ${naira(r.movable_kobo)} right now.` : `Your wallet has ${naira(r.spendable_kobo)} available. Add money and try again.`),
  daily_limit: (r) => (r.left_kobo > 0 ? `That is over the daily limit. You can still move ${naira(r.left_kobo)} today.` : 'You have reached the daily limit. Try again tomorrow.'),
}

class Refused extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code }
}

export function createBusinessWalletHandler({ service = serviceClient, verify = verifyBusiness, log = paymentLogger } = {}) {
  async function money(name, args) {
    const { data, error } = await service.rpc(name, args)
    if (error) {
      const status = { 42501: 403, 22023: 400, 55000: 409 }[error.code]
      throw status ? new Refused(status, error.message) : new Error(error.message)
    }
    if (!data.ok) throw new Refused(409, REFUSALS[data.reason]?.(data) || 'The payment could not be made.', data.reason)
    return data
  }
  const mustBeOpen = async () => { if (!(await walletState(service)).unified) throw new Refused(409, REFUSALS.not_open(), 'not_open') }

  const actions = {
    async move_earnings({ business, user, body }) {
      if (!UUID.test(String(body.request_id || ''))) throw new Refused(400, 'Missing request')
      if (!Number.isSafeInteger(body.amount_kobo) || body.amount_kobo < 10_000) throw new Refused(400, 'Enter an amount of at least ₦100.')
      const target = await ownedBusiness(service, business, body.business_id)
      if (!target) throw new Refused(403, 'That business is not yours.')
      await mustBeOpen()
      // The second factor against a stolen session, as for a withdrawal. Nothing below runs without it.
      const checked = await checkWithdrawalPin(service, user.id, body.pin, { onLocked: () => sendSecurityAlert('pin_locked', async () => (await getSecurityMailer()).sendPinLocked({ to: user.email })) })
      if (!checked.ok) throw new Refused(checked.status, checked.error, checked.code)
      const out = await money('business_wallet_move_earnings', { p_request: body.request_id, p_business: target.id, p_amount: body.amount_kobo, p_actor_id: user.id, p_actor_email: user.email })
      return { ok: true, available_kobo: out.spendable_kobo }
    },

    async pay_plan({ business, user, body }) {
      if (!UUID.test(String(body.request_id || '')) || ![1, 12].includes(body.months)) throw new Refused(400, 'Invalid request')
      const price = (body.months === 12 ? PLAN_YEARLY_NAIRA : PLAN_MONTHLY_NAIRA)[business.plan]
      if (!price) throw new Refused(400, 'Custom plan. Contact support@carehub.ng for a tailored quote')
      await mustBeOpen()
      const out = await money('pay_plan_from_business_wallet', { p_request: body.request_id, p_business: business.id, p_months: body.months, p_naira: price, p_actor_id: user.id, p_actor: user.email })
      // The same confirmation e-mail as a Paystack renewal; the money is already settled, so a failure here only costs the e-mail.
      if (!out.repeated) await runSettlementEffects(service, { outcome: 'settled', purpose: 'plan_renewal', intent: { business_id: business.id, reference: out.reference } }).catch((e) => log.error('wallet.plan_email_failed', { message: e.message }))
      return { ok: true, newExpiry: out.new_expiry, available_kobo: out.spendable_kobo }
    },
  }

  return async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
    const body = req.body || {}, action = String(body.action || '')
    try {
      if (action === 'state') {
        const token = /^Bearer\s+(\S+)$/i.exec(req.headers?.authorization || '')?.[1]
        const { data } = token ? await service.auth.getUser(token) : {}
        if (!data?.user?.id) return res.status(401).json({ error: 'not_logged_in' })
        return res.status(200).json({ ...(await walletState(service)), fee_rate: await getTopupFeeRate(service, { logger: log }) })
      }
      if (!Object.hasOwn(actions, action)) return res.status(400).json({ error: 'Unknown action' })
      const { business, user, error } = await verify(service, req)
      if (error) return res.status(401).json({ error })
      return res.status(200).json(await actions[action]({ business, user, body }))
    } catch (e) {
      if (e instanceof Refused) return res.status(e.status).json({ error: e.message, code: e.code, needsPin: e.code === 'pin_not_set' || undefined })
      log.error('wallet.failed', { action, message: e.message })
      return res.status(500).json({ error: 'Something went wrong. Please try again.' })
    }
  }
}

export default createBusinessWalletHandler()
