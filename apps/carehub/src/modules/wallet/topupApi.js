import { postWithSession } from './walletRequest'

// Bounds mirrored from api/_lib/walletState.js (an administrator can change them once the one wallet is in use,
// see fetchWalletState). The server is authoritative — these only shape the form's validation before we ask it for
// a checkout session.
export const MIN_TOPUP_KOBO = 10_000 // ₦100
export const MAX_TOPUP_KOBO = 10_000_000 // ₦100,000

// Starts a wallet top-up and hands back Paystack's hosted-checkout URL.
// The amount goes as whole kobo; the callback is where Paystack sends the
// owner back with an opaque reference to verify.
// `branchId`: a branch has a wallet of its own; left out, the money is for the owner's main business.
// -> { ok, data, sessionExpired?, networkError? }
export function initiateWalletTopup({ amountKobo, callbackUrl, branchId }) {
  return postWithSession('/api/initiate-wallet-topup', { amount: amountKobo, callback_url: callbackUrl, ...(branchId ? { business_id: branchId } : {}) })
}

// Confirms the reference Paystack sent the owner back with. Only the opaque
// reference crosses the wire — the amount and the credit are decided
// server-side after Paystack is asked, so an edited address bar cannot
// change what lands in the wallet.
// -> { ok, data, sessionExpired?, networkError? }
export function verifyWalletTopup(reference, branchId) {
  return postWithSession('/api/verify-wallet-topup', { reference, ...(branchId ? { business_id: branchId } : {}) })
}

// Whether the one business wallet is in use, with the limits for adding money. A server without the endpoint (404) is an older one: it is not.
// -> { unified, min_kobo, max_kobo }; throws when it cannot be known, because the two pages show different balances.
export async function fetchWalletState() {
  const out = await postWithSession('/api/business-wallet', { action: 'state' })
  if (out.status === 404) return { unified: false }
  if (!out.ok) throw new Error(out.data?.error || 'The wallet could not be loaded.')
  return out.data
}

export const moveEarnings = ({ businessId, amountKobo, requestId, pin }) => postWithSession('/api/business-wallet', { action: 'move_earnings', business_id: businessId, amount_kobo: amountKobo, request_id: requestId, pin })
export const payPlanFromWallet = ({ months, requestId }) => postWithSession('/api/business-wallet', { action: 'pay_plan', months, request_id: requestId })

// The processing fee rate the server will add to a top-up (a ratio, 0.1 = 10%). Nothing is created; the server still
// decides the charge. -> { ok, data: { fee_rate }, sessionExpired?, networkError? }
export function fetchTopupFeeRate() {
  return postWithSession('/api/initiate-wallet-topup', { quote: true })
}

// Leaves the SPA for Paystack's hosted checkout. Its own seam so tests can
// assert the hand-off without jsdom attempting a real navigation.
export function goToPaystack(authorizationUrl) {
  window.location.href = authorizationUrl
}
