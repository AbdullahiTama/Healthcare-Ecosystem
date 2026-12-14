import { authClient } from '../../../lib/authClient'
import { createSessionFetch } from '../../../lib/sessionFetch'
import { pdfFileName } from '../../../lib/documents/model'
import { PLAN_LABELS } from '../../../lib/planLimits'

// ── Subscription billing ──────────────────────────────────────────────────────
// The client half of business_billing_overview (supabase/migrations/carehub_20261218_subscription_billing.sql):
// wording for payments and attempts, usage meters, the printable receipt, and asking the server to confirm a
// payment with Paystack. Pure apart from confirmPlanPayment.

const DATE = { day: 'numeric', month: 'short', year: 'numeric' }
const DATE_TIME = { ...DATE, hour: 'numeric', minute: '2-digit' }

export const formatNaira = (n) => '₦' + Number(n || 0).toLocaleString('en-NG')
export const formatDate = (d) => (d ? new Date(d).toLocaleDateString('en-NG', DATE) : '—')
export const formatDateTime = (d) => (d ? new Date(d).toLocaleString('en-NG', DATE_TIME) : '—')
export const planLabel = (plan) => PLAN_LABELS[plan] || (plan ? plan[0].toUpperCase() + plan.slice(1) : 'Plan')
export const periodLabel = (months) => (months === 12 ? '12 months' : months === 1 ? '1 month' : `${months} months`)

export function methodLabel(method) {
  if (method === 'wallet') return 'CareHub wallet'
  if (method === 'paystack') return 'Paystack (card / bank)'
  if (method === 'manual') return 'Recorded by CareHub'
  return method || '—'
}

// payment_intents.status → what the Owner is told, the pill colour, and whether "Check payment" can help.
// settle_payment_intent asks Paystack whatever the intent's status, except settled / needs_refund / refunded, so a
// payment marked failed or expired here can still be confirmed if the customer was in fact charged.
export function attemptStatus(attempt) {
  const paystack = attempt?.purpose === 'plan_renewal'
  switch (attempt?.status) {
    case 'needs_refund':
      return { label: 'Under review', tone: 'amber', note: 'We received this payment but could not apply it. Our team will refund or apply it. No action is needed.', canCheck: false }
    case 'refunded':
      return { label: 'Refunded', tone: 'gray', note: 'This payment was refunded.', canCheck: false }
    case 'failed':
      return { label: 'Not completed', tone: 'red', note: 'Paystack did not confirm this payment. If you were charged, check it below.', canCheck: paystack }
    case 'expired':
      return { label: 'Abandoned', tone: 'gray', note: 'Checkout was started but not finished.', canCheck: paystack }
    default:
      return { label: 'Awaiting confirmation', tone: 'amber', note: 'If you completed payment, confirm it with Paystack.', canCheck: paystack }
  }
}

// One meter per plan limit. `limit` null = unlimited (the database's convention).
export function usageMeters(overview) {
  const usage = overview?.usage || {}
  const limits = overview?.limits || {}
  return [['staff', 'Staff'], ['locations', 'Locations'], ['products', 'Products']].map(([key, label]) => {
    const used = Number(usage[key] || 0)
    const limit = limits[key] === null || limits[key] === undefined ? null : Number(limits[key])
    const ratio = limit ? Math.min(used / limit, 1) : 0
    return { key, label, used, limit, ratio, tone: limit === null ? 'ok' : used >= limit ? 'full' : ratio >= 0.8 ? 'near' : 'ok' }
  })
}

// POST /api/verify-plan-payment: the server asks Paystack and, if it was paid, renews the plan (idempotent — the
// webhook may already have done it). Used on return from checkout and by "Check payment".
// → { credited: true, newExpiry } | { alreadyProcessed: true }; throws with the server's reason otherwise.
// Same renew-on-401 path as sbFetch (lib/sessionFetch.js), so a payment confirmed from a tab left open past the token's
// expiry still goes through. The handler answers 401 before it asks Paystack, so the retry never asks twice.
export async function confirmPlanPayment(reference, { fetchImpl = (...a) => fetch(...a), auth = authClient.auth } = {}) {
  const { fetchWithSession } = createSessionFetch({ auth, fetchImpl })
  const res = await fetchWithSession('/api/verify-plan-payment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reference }),
  })
  let body = {}
  try { body = await res.json() } catch (e) {}
  if (!res.ok) throw new Error(body.error || 'Could not confirm this payment.')
  return body
}

// The receipt for one subscription payment, as a printable document (lib/documents/model.js): shown in full first,
// then printed, saved as a PDF or shared only when chosen (Part D). CareHub issues it; the business is billed. Every
// value is data, escaped by the HTML and PDF renderers (the business name and address are owner-typed).
export function subscriptionReceiptDocument(payment, business) {
  const place = [business?.city, business?.state].filter(Boolean).join(', ')
  const currency = payment.currency && payment.currency !== 'NGN' ? ' ' + payment.currency : ''
  return {
    title: 'Subscription receipt',
    fileName: pdfFileName('carehub-receipt', payment.receipt_number),
    brand: { name: 'CareHub', details: 'Subscription receipt', logoUrl: '' },
    subject: [['Receipt number', payment.receipt_number], ['Paid on', formatDateTime(payment.paid_at)]],
    generatedAt: new Date().toISOString(),
    footer: 'Generated by CareHub',
    blocks: [
      { type: 'fields', title: 'Billed to', rows: [['Business', business?.name], ['Address', [business?.address, place].filter(Boolean).join(' · ')],
        ['Email', business?.email], ['Phone', business?.phone]] },
      { type: 'fields', title: 'Payment', rows: [
        ['Status', 'PAID'],
        ['Description', `CareHub ${planLabel(payment.plan)} plan — ${periodLabel(payment.months)}`],
        ['Service period', `${formatDate(payment.period_start)} to ${formatDate(payment.period_end)}`],
        ['Payment method', methodLabel(payment.payment_method)],
        ['Payment reference', payment.reference],
        ['Paystack transaction ID', payment.provider_transaction_id],
        ['Amount paid', formatNaira(payment.amount) + currency],
      ] },
      { type: 'text', tone: 'muted', text: `Thank you for using CareHub. Keep this receipt for your records. Questions about this payment? Contact support@carehub.ng and quote ${payment.receipt_number}.` },
    ],
  }
}
