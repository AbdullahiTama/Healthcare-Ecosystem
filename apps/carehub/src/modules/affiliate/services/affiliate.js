// Presentation rules for the affiliate programme. Labels, formatting and quick client-side checks only: the database
// validates everything again and is the only place money and attribution are decided.

export const AFFILIATE_STATUS = {
  pending: { label: 'Pending review', tone: 'amber' },
  active: { label: 'Active', tone: 'green' },
  suspended: { label: 'Suspended', tone: 'red' },
  deactivated: { label: 'Deactivated', tone: 'gray' },
  rejected: { label: 'Not approved', tone: 'red' },
}
export const COMMISSION_STATUS = {
  pending: { label: 'Pending', tone: 'amber' },
  approved: { label: 'Approved', tone: 'blue' },
  paid: { label: 'Paid', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'red' },
  reversed: { label: 'Reversed', tone: 'gray' },
}
export const PAYOUT_STATUS = {
  pending_approval: { label: 'Awaiting approval', tone: 'amber' },
  approved: { label: 'Approved', tone: 'blue' },
  paid: { label: 'Paid', tone: 'green' },
  cancelled: { label: 'Cancelled', tone: 'gray' },
}
export const ATTRIBUTION_STATUS = {
  active: { label: 'Active', tone: 'green' },
  expired: { label: 'Window ended', tone: 'gray' },
  rejected: { label: 'Rejected', tone: 'red' },
}
export const REASON_LABELS = {
  affiliate_suspended: 'Held: affiliate suspended',
  attribution_flagged: 'Held: referral under review',
  attribution_rejected: 'Referral rejected',
}
export const CHANNELS = [
  ['youtube', 'YouTube'], ['instagram', 'Instagram'], ['tiktok', 'TikTok'], ['facebook', 'Facebook'], ['x', 'X (Twitter)'],
  ['linkedin', 'LinkedIn'], ['whatsapp', 'WhatsApp'], ['telegram', 'Telegram'], ['blog', 'Blog or website'], ['podcast', 'Podcast'],
  ['community', 'Community or association'], ['events', 'Events'], ['other', 'Other'],
].map(([value, label]) => ({ value, label }))

export const meta = (table, key) => table[key] || { label: key ? String(key).replace(/_/g, ' ') : 'Unknown', tone: 'gray' }

const naira = new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 2 })
export const formatNaira = (value) => naira.format(Number(value) || 0)
export const formatDate = (value) => (value ? new Date(value).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : '—')
export const formatRate = (value) => `${Number(value).toLocaleString('en-NG', { maximumFractionDigits: 2 })}%`

// The public CareHub address. VITE_CAREHUB_APP_URL is preferred so links are right on preview deployments too;
// otherwise the address the page is served from. Never a hard-coded preview domain.
export function appOrigin(env = import.meta.env, location = typeof window !== 'undefined' ? window.location : null) {
  const configured = String(env?.VITE_CAREHUB_APP_URL || '').trim().replace(/\/+$/, '')
  if (/^https?:\/\/[^\s/]+$/.test(configured)) return configured
  return location?.origin || ''
}
export const referralLink = (code, origin = appOrigin()) => (code ? `${origin}/register?ref=${encodeURIComponent(code)}` : '')

// Errors from sbFetch read "Supabase error (400): <message>"; the database writes its messages for people.
export function readableError(error) {
  const message = String(error?.message || error || '')
  const stripped = message.replace(/^Supabase error \(\d+\):\s*/, '')
  if (/Could not find the function/i.test(stripped)) return 'This feature is not available yet. The database update has not been applied.'
  if (/permission denied/i.test(stripped)) return 'You do not have permission to do this.'
  return stripped || 'Something went wrong. Please try again.'
}

// Quick checks before a round trip. The database applies the same rules.
export function validateApplication(form) {
  const errors = {}
  if (!form.full_name || form.full_name.trim().length < 2) errors.full_name = 'Enter your full name.'
  if (form.full_name && form.full_name.length > 120) errors.full_name = 'Use 120 characters or fewer.'
  if (!form.promotional_channels?.length) errors.promotional_channels = 'Choose at least one way you will promote CareHub.'
  const urls = (form.profile_urls || []).filter(Boolean)
  if (urls.length > 10) errors.profile_urls = 'Add up to 10 links.'
  if (urls.some((u) => !/^https?:\/\/\S+$/i.test(u))) errors.profile_urls = 'Links must start with http:// or https://.'
  if (form.audience_description && form.audience_description.length > 1000) errors.audience_description = 'Use 1000 characters or fewer.'
  return errors
}

export function validatePayoutDetails(method, details) {
  if (!method) return 'Choose a payout method.'
  if (method === 'bank_transfer' && !(details.bank_name && details.account_name && details.account_number)) {
    return 'Bank transfer needs the bank name, account name and account number.'
  }
  if (method === 'bank_transfer' && !/^\d{10}$/.test(details.account_number)) return 'Enter the 10-digit account (NUBAN) number.'
  if (method === 'mobile_money' && !(details.provider && details.phone)) return 'Mobile money needs the provider and phone number.'
  return null
}

// Accept a referral code from the URL only in the shape the server issues.
export const isReferralCode = (value) => typeof value === 'string' && /^[A-Za-z0-9]{6,20}$/.test(value.trim())
