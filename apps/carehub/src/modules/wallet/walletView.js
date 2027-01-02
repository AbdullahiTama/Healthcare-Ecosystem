// Words and small rules for the one business wallet (docs/architecture/Unified-Business-Wallet.md).
export const CATEGORIES = {
  funding: 'Money added', sms: 'Bulk SMS', subscription: 'CareHub plan', advertising: 'Advertising', premium: 'Premium features', other_service: 'Other services',
  transfer: 'Moved from earnings', adjustment: 'Adjustment', migration: 'Brought over', earnings: 'Customer payments', withdrawal: 'Withdrawals', customer_refund: 'Customer refunds',
}
export const DIRECTIONS = { credit: 'Money in', debit: 'Money out', moved: 'Held or moved' }
export const STATUSES = { successful: ['Successful', 'green'], pending: ['Pending', 'amber'], failed: ['Failed', 'red'], reversed: ['Reversed', 'gray'], checking: ['Being checked', 'amber'] }
export const PAYMENTS = {
  created: ['Not completed', 'gray'], pending: ['Waiting for payment', 'amber'], verified: ['Being added', 'blue'], settled: ['Added', 'green'], failed: ['Failed', 'red'], expired: ['Expired', 'gray'],
  needs_refund: ['Being checked', 'amber'], refunded: ['Refunded', 'gray'],
}
export const canCheck = (status) => ['created', 'pending', 'verified', 'expired'].includes(status)

// Optional shortcuts inside the limits, with the amount a message is short of first.
export function suggestedAmounts({ min, max, need = 0 }) {
  const wanted = need > 0 ? Math.max(min, Math.ceil(need / 10_000) * 10_000) : 0
  return [...new Set([wanted, 100_000, 500_000, 1_000_000, 2_000_000, 5_000_000])].filter((a) => a >= min && a <= max).slice(0, 5)
}

// Where to go after adding money: a page of this dashboard, never an address from elsewhere.
export function safeNext(path, origin = window.location.origin) {
  if (typeof path !== 'string' || path.length > 300) return null
  try {
    const u = new URL(path, origin)
    return u.origin === origin && u.pathname.startsWith('/dashboard/') ? u.pathname + u.search : null
  } catch { return null }
}

/** The address that opens Add Money and comes back to `next`. */
export const addMoneyUrl = ({ next, needKobo } = {}) => `/dashboard/wallet?${new URLSearchParams({ add: '1', ...(next ? { next } : {}), ...(needKobo > 0 ? { need: String(needKobo) } : {}) })}`
