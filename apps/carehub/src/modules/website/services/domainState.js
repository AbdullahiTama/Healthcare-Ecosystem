// Where a business website's custom domain stands, from what the database recorded (carehub_20270416). Pure, and free
// of Vite-only code, so the CareHub API (api/_handlers/website-domain.js) and the Website page say the same thing.
//
// The database is the authority: custom_domain_status 'verified' is set only by the server, after the hosting provider
// (Vercel) reported the domain attached to the project, verified and correctly configured. Nothing here can make a domain
// look connected that the provider has not confirmed.

export const DOMAIN_STATES = {
  not_configured: { label: 'Not configured', tone: 'gray', help: 'Connect a domain you own, such as www.yourpharmacy.ng.' },
  pending_verification: { label: 'Pending verification', tone: 'warning', help: 'Add the DNS records below at your domain provider, then select Check now.' },
  dns_required: { label: 'DNS configuration required', tone: 'warning', help: 'The domain is yours, but it does not point at your website yet. Add the records below, then select Check now.' },
  verifying: { label: 'Verifying', tone: 'info', help: 'Checking with the hosting provider…' },
  verified: { label: 'Verified', tone: 'success', help: 'The domain is connected. It shows your website once the website is published.' },
  active: { label: 'Active', tone: 'success', help: 'Your website is live on this domain.' },
  misconfigured: { label: 'Misconfigured', tone: 'danger', help: 'The DNS records changed and the domain may stop working. Restore the records below, then select Check now.' },
  failed: { label: 'Could not be connected', tone: 'danger', help: 'The hosting provider refused this domain. Remove it, or contact support if you own it.' },
  removed: { label: 'Removed', tone: 'gray', help: 'The domain was disconnected from your website.' },
}

// -> one of the DOMAIN_STATES keys. `website` is a business_websites row (or the API's view of one).
export function domainState(website) {
  const domain = website?.custom_domain
  if (!domain) return 'not_configured'
  const status = website.custom_domain_status
  const check = website.custom_domain_check || null
  if (status === 'failed') return 'failed'
  if (status === 'verified') {
    if (check?.misconfigured) return 'misconfigured'
    return website.status === 'published' ? 'active' : 'verified'
  }
  // pending: what the provider still needs
  if (check?.attached && check.verified && check.misconfigured) return 'dns_required'
  return 'pending_verification'
}

// The DNS records to show the owner: the provider's ownership challenges first (TXT), then the records that point the
// domain at the hosting. Values always come from the provider's last answer; none are written here.
export function domainRecords(website) {
  const check = website?.custom_domain_check
  if (!check) return []
  const out = []
  for (const v of check.verification || []) {
    out.push({ purpose: 'Ownership', type: v.type, name: v.domain, value: v.value })
  }
  if (check.misconfigured !== false || website.custom_domain_status !== 'verified') {
    for (const r of check.records || []) out.push({ purpose: 'Points to your website', type: r.type, name: r.name, value: r.value })
  }
  return out
}

// What the owner may type. The database checks again (request_website_domain) and the server checks the platform's own
// domains (reservedDomain in the API).
export const DOMAIN_PATTERN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
export function normaliseDomain(value) {
  return String(value || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '')
}
