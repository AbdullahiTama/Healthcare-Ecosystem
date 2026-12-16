// The dashboard summary's metrics (server: get_dashboard_summary), how each is labelled, which section it opens, and
// whether a non-zero value needs someone's attention. The dashboard cards, the top-bar bell and the sidebar badges
// all read this, so they cannot disagree.
//
// A metric arrives as { value } or { error }. A metric the admin's role does not include is absent. An unavailable
// metric is never treated as 0.

export const METRICS = {
  pending_reports: { label: 'Reports to review', section: 'reports', attention: true },
  pending_verifications: { label: 'Verifications waiting', section: 'verifications', attention: true },
  pending_claims: { label: 'Business claims waiting', section: 'claims', attention: true },
  pending_news: { label: 'News articles to review', section: 'news', attention: true },
  pending_shop_applications: { label: 'Seller applications', section: 'shop', attention: true },
  orders_disputed: { label: 'Disputed orders', section: 'orders', attention: true, tone: 'danger' },
  withdrawals_stuck: { label: 'Payouts in progress over 24h', section: 'withdrawals', attention: true, tone: 'danger' },
  open_reconciliation_findings: { label: 'Open money findings', section: 'reconciliation', attention: true, tone: 'danger' },
  new_product_requests: { label: 'New product requests', section: 'product_requests', attention: true },
  orders_awaiting_fulfilment: { label: 'Orders to fulfil', section: 'orders' },
  withdrawals_in_flight: { label: 'Payouts in progress', section: 'withdrawals' },
  live_now: { label: 'Live now', section: 'golive' },
  scheduled_shows: { label: 'Scheduled shows', section: 'golive' },
  users_total: { label: 'Members', section: 'users' },
  verified_professionals: { label: 'Verified professionals', section: 'users' },
  businesses_total: { label: 'Businesses', section: 'businesses' },
  businesses_visible: { label: 'Visible on CareFind', section: 'businesses' },
  posts_total: { label: 'Posts', section: 'posts' },
  users_joined_7d: { label: 'Members joined', section: 'users' },
  posts_7d: { label: 'Posts published', section: 'posts' },
  businesses_added_7d: { label: 'Businesses added', section: 'businesses' },
}

export const DASHBOARD_GROUPS = [
  { id: 'attention', title: 'Needs attention', metrics: ['pending_reports', 'pending_verifications', 'pending_claims', 'pending_news', 'pending_shop_applications', 'orders_disputed', 'withdrawals_stuck', 'open_reconciliation_findings', 'new_product_requests'] },
  { id: 'operations', title: 'In progress', metrics: ['orders_awaiting_fulfilment', 'withdrawals_in_flight', 'live_now', 'scheduled_shows'] },
  { id: 'platform', title: 'Platform', metrics: ['users_total', 'verified_professionals', 'businesses_total', 'businesses_visible', 'posts_total'] },
  // Rows created in the last 7 days that still exist, counted by the server from created_at. No earlier period is
  // stored, so no change or growth rate is shown.
  { id: 'recent', title: 'Last 7 days', metrics: ['users_joined_7d', 'posts_7d', 'businesses_added_7d'] },
]

// Every metric the admin may see that could not be read, for the dashboard's partial-failure notice.
export function unavailableMetrics(metrics) {
  if (!metrics) return []
  return Object.keys(METRICS).filter((key) => metrics[key]?.error)
}

const valueOf = (metric) => (metric && typeof metric.value === 'number' ? metric.value : null)

// Attention items with a known, non-zero count, highest first.
export function attentionItems(metrics) {
  if (!metrics) return []
  return Object.entries(METRICS)
    .filter(([key, def]) => def.attention && valueOf(metrics[key]) > 0)
    .map(([key, def]) => ({ key, label: def.label, section: def.section, count: valueOf(metrics[key]), tone: def.tone || 'warning' }))
    .sort((a, b) => b.count - a.count)
}

// Sidebar badges: the sum of a section's attention counts.
export function sectionBadges(metrics) {
  const out = {}
  for (const item of attentionItems(metrics)) out[item.section] = (out[item.section] || 0) + item.count
  return out
}

// Sources the admin may see that could not be read, so the bell can say its count is incomplete.
export function unavailableAttention(metrics) {
  if (!metrics) return []
  return Object.entries(METRICS).filter(([key, def]) => def.attention && metrics[key]?.error).map(([key]) => key)
}
