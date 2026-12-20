// CareFind admin access policy: the one place that says which permission each admin action needs.
//
// The server (api/_lib/adminAuthorization.js) enforces this map before an action touches the database; the client reads
// the same map so the screens it offers match what the server will allow. The client is never the authority: hiding a
// section is presentation, the 403 from the server is the control.
//
// Rules (docs: apps/carefind/docs/ADMIN_PRODUCT_AUDIT.md §5):
//   - deny by default: an action that is not listed here is refused; a permission key that is missing or not exactly
//     `true` is "no";
//   - `super_admin` is granted every key explicitly (fullAccess); every other role gets only what its stored map says;
//   - a permission map that cannot be read or is not an object is an error, never an empty grant that the caller might
//     mistake for "unrestricted".
//
// This module is pure (no browser or server APIs) so both sides import it.

// Every section key the admin understands, in navigation order. Keys removed from the product (notifications, drugs,
// tasks, errors) are deliberately absent: a stored map that still contains them grants nothing.
export const PERMISSION_KEYS = Object.freeze([
  'overview',
  'moderation',
  'reports',
  'verifications',
  'claims',
  'users',
  'posts',
  'stories',
  'news',
  'golive',
  'promotions',
  'businesses',
  'shop',
  'orders',
  'product_requests',
  'revenue',
  'withdrawals',
  'reconciliation',
  'searches',
  'teams',
  'audit_log',
  'email_templates',
  'feed_ranking',
  'healthcare_data',
])

const KEY_SET = new Set(PERMISSION_KEYS)

export const SUPER_ADMIN_ROLE = 'super_admin'

export function isPermissionKey(key) {
  return KEY_SET.has(key)
}

// Explicit full access for the super administrator: every known key, nothing implied.
export function fullAccess() {
  return Object.fromEntries(PERMISSION_KEYS.map((k) => [k, true]))
}

export class InvalidPermissionsError extends Error {
  constructor(message = 'The permission data is not valid.') {
    super(message)
    this.name = 'InvalidPermissionsError'
  }
}

// Reduce a stored permission map to known keys whose value is exactly `true`. Anything that is not a plain object
// (null, an array, a string, a number) is invalid and throws: the caller must treat that as "could not determine
// access", not as "no restrictions".
// Own properties only: a value inherited through the prototype (e.g. a JSON body carrying "__proto__") grants nothing.
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)
function grantedKeys(raw) {
  const out = {}
  for (const key of PERMISSION_KEYS) {
    if (hasOwn(raw, key) && raw[key] === true) out[key] = true
  }
  return out
}

export function normalizePermissions(raw) {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidPermissionsError()
  }
  return grantedKeys(raw)
}

// Same reduction for a map an administrator submits in the role editor. Unknown keys are dropped; values other than
// `true` are dropped. Returns null for a payload that is not an object so the handler can answer 400.
export function sanitizePermissionInput(raw) {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) return null
  return grantedKeys(raw)
}

export function canAccess(permissions, key) {
  return Boolean(permissions) && typeof permissions === 'object' && hasOwn(permissions, key) && permissions[key] === true
}

export function canAccessAny(permissions, keys) {
  return keys.some((k) => canAccess(permissions, k))
}

// action -> { anyOf: [keys], superAdmin?: true, session?: true }
//   anyOf      the admin needs at least one of these keys
//   superAdmin the admin must also have the super_admin role
//   session    only a verified, active admin session is needed (verify, logout)
const A = (anyOf, extra = {}) => Object.freeze({ anyOf: Object.freeze(anyOf), ...extra })

export const ADMIN_ACTIONS = Object.freeze({
  // Session
  verify: Object.freeze({ session: true }),
  logout: Object.freeze({ session: true }),

  // Overview
  // Every metric inside is gated by its own section (see the handler), so any admin with any section may ask: a
  // restricted role gets only its own counts, which also feed the top-bar attention bell.
  get_dashboard_summary: A([...PERMISSION_KEYS]),

  // Users
  list_user_profiles: A(['users', 'golive']),
  get_user_profile: A(['users', 'posts']),
  get_user_posts: A(['users']),
  suspend_user: A(['users']),
  unsuspend_user: A(['users']),
  delete_user: A(['users']),

  // Professional verification
  list_verification_requests: A(['verifications', 'moderation']),
  approve_verification: A(['verifications']),
  reject_verification: A(['verifications']),
  credential_url: A(['verifications']),
  manual_verify: A(['verifications']),

  // Business claims
  list_business_claims: A(['claims']),
  approve_claim: A(['claims']),
  reject_claim: A(['claims']),

  // Reports and posts
  list_reports: A(['reports', 'moderation']),
  resolve_report: A(['reports']),
  list_posts: A(['posts', 'moderation']),
  get_post_detail: A(['posts', 'moderation']),
  // Editing a member's post is a Posts decision only: Reports and Moderation may keep or remove, not rewrite.
  update_post: A(['posts']),
  delete_post: A(['posts', 'reports']),

  // Stories
  list_stories: A(['stories']),
  create_story: A(['stories']),
  update_story: A(['stories']),
  delete_story: A(['stories']),

  // News (the database re-checks `news` inside news_admin_review)
  list_news: A(['news']),
  get_news: A(['news']),
  update_news: A(['news']),
  approve_news: A(['news']),
  reject_news: A(['news']),
  delete_news: A(['news']),
  list_news_comments: A(['news']),
  moderate_news_comment: A(['news']),
  // Health content labels (carefind_20270414): the database re-checks `news` inside news_set_content_label
  set_news_label: A(['news']),
  list_news_reviewers: A(['news']),

  // Live broadcasts
  list_live_shows: A(['golive']),
  get_live_control: A(['golive']),
  schedule_show: A(['golive']),
  start_live_show: A(['golive']),
  start_scheduled_show: A(['golive']),
  cancel_scheduled_show: A(['golive']),
  end_live_show: A(['golive']),
  post_live_item: A(['golive']),
  hide_live_comment: A(['golive']),

  // Promotions
  list_promotions: A(['promotions']),
  create_promotion: A(['promotions']),
  update_promotion: A(['promotions']),
  delete_promotion: A(['promotions']),

  // Businesses
  list_businesses: A(['businesses', 'orders', 'shop']),
  get_business_detail: A(['businesses']),

  // Shop
  list_ecommerce_applications: A(['shop']),
  update_ecommerce_application: A(['shop']),
  list_ecommerce_products_admin: A(['shop']),
  moderate_ecommerce_product: A(['shop']),
  get_admin_shop_overview: A(['shop']),
  get_shop_reports: A(['shop']),
  get_shop_product_views: A(['shop']),
  list_pickup_stations_admin: A(['shop']),

  // Orders
  list_shop_orders_filtered: A(['orders']),
  list_shop_orders_admin: A(['orders']),
  get_shop_order_detail: A(['orders']),
  admin_update_shop_order_status: A(['orders']),
  get_customer_purchase_history: A(['orders']),
  list_shop_customers: A(['orders']),
  get_vendor_order_summary: A(['orders']),
  get_fulfilment_orders: A(['orders']),

  // Finance
  list_transactions: A(['revenue']),
  list_withdrawal_requests: A(['withdrawals']),
  reject_withdrawal: A(['withdrawals']),
  // Read-only: asks Paystack what became of the transfer, so the screen offers a refund only when it is safe.
  check_withdrawal: A(['withdrawals']),
  admin_list_reconciliation: A(['reconciliation']),
  admin_update_reconciliation_finding: A(['reconciliation']),
  admin_run_reconciliation: A(['reconciliation']),

  // Insights
  list_search_logs: A(['searches']),
  // Product requests from CareFind shoppers (docs/architecture/CareFind-Product-Requests.md). The photo link is
  // signed for five minutes and audited; an update records who handled the request.
  list_product_requests: A(['product_requests']),
  product_request_photo_url: A(['product_requests']),
  update_product_request: A(['product_requests']),

  // Feed ranking (writes go through service-role database functions that re-check the permission)
  get_feed_ranking: A(['feed_ranking']),
  save_feed_ranking: A(['feed_ranking']),
  restore_feed_ranking: A(['feed_ranking']),
  update_distribution_experiment: A(['feed_ranking']),
  get_distribution_experiment_stats: A(['feed_ranking']),

  // Healthcare data (api/_handlers/healthcare-admin.js; docs/carefind/HFR_INTEGRATION.md): the official registry sync,
  // matching registry records to businesses, insurance listings and verification records. Every write is audited.
  hfr_status: A(['healthcare_data']),
  hfr_run_sync: A(['healthcare_data']),
  list_registry_facilities: A(['healthcare_data']),
  list_sync_errors: A(['healthcare_data']),
  suggest_registry_matches: A(['healthcare_data']),
  list_match_candidates: A(['healthcare_data']),
  link_registry_business: A(['healthcare_data']),
  unlink_registry_business: A(['healthcare_data']),
  reject_match_candidate: A(['healthcare_data']),
  correct_registry_coordinates: A(['healthcare_data']),
  list_insurance_schemes: A(['healthcare_data']),
  create_insurance_scheme: A(['healthcare_data']),
  record_insurance_listing: A(['healthcare_data']),
  end_insurance_listing: A(['healthcare_data']),
  list_facility_verifications: A(['healthcare_data']),
  record_facility_verification: A(['healthcare_data']),
  revoke_facility_verification: A(['healthcare_data']),
  get_healthcare_access_metrics: A(['healthcare_data', 'overview']),

  // Administration
  list_audit_logs: A(['audit_log']),
  list_staff: A(['teams']),
  list_teams: A(['teams']),
  list_admin_roles: A(['teams']),
  create_staff: A(['teams'], { superAdmin: true }),
  toggle_staff: A(['teams'], { superAdmin: true }),
  update_staff: A(['teams'], { superAdmin: true }),
  create_team: A(['teams'], { superAdmin: true }),
  create_admin_role: A(['teams'], { superAdmin: true }),
  update_admin_role: A(['teams'], { superAdmin: true }),
  delete_admin_role: A(['teams'], { superAdmin: true }),
  assign_admin_role: A(['teams'], { superAdmin: true }),
})

export function isKnownAction(action) {
  return typeof action === 'string' && Object.prototype.hasOwnProperty.call(ADMIN_ACTIONS, action)
}

// Decide one action for one admin. `permissions` must already be normalised (or fullAccess for a super admin).
// Returns { ok: true } or { ok: false, status, error }.
export function authorizeAction(action, { role, permissions } = {}) {
  if (!isKnownAction(action)) return { ok: false, status: 400, error: 'Unknown action' }
  const rule = ADMIN_ACTIONS[action]
  if (rule.session) return { ok: true }
  if (rule.superAdmin && role !== SUPER_ADMIN_ROLE) {
    return { ok: false, status: 403, error: 'Only a super admin can do this.' }
  }
  if (!canAccessAny(permissions, rule.anyOf)) {
    return { ok: false, status: 403, error: 'Your admin role does not allow this action.' }
  }
  return { ok: true }
}

// The section permissions an action needs, for the client (e.g. to hide a button the server would refuse).
export function clientCan(action, { role, permissions } = {}) {
  return authorizeAction(action, { role, permissions }).ok
}
