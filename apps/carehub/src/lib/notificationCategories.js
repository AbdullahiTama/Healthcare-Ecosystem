// Notification tab categories (issue #4). Pure mapping so the bell's tabs, the staff notification permissions
// (owner review 2026-12-01, item 3) and the database share one source of truth for which kind lands where.
// The database mirrors KIND_TO_CATEGORY in notification_category() (carehub_20270458); notificationCategories.test.js
// fails when the two differ.

export const NOTIFICATION_CATEGORIES = ['inventory', 'expiry', 'appointments', 'orders', 'safety', 'social', 'general']

// Tab label, and what granting the category lets a staff member see (Staff › Notifications).
export const CATEGORY_LABELS = {
  appointments: 'Appointments',
  inventory: 'Inventory',
  expiry: 'Expiring Products',
  orders: 'Orders & Payments',
  safety: 'Safety Reports',
  social: 'CareFind Social',
  general: 'General',
}
export const CATEGORY_DESCRIPTIONS = {
  appointments: 'Bookings made, confirmed, paid or completed, and booking requests from CareFind.',
  inventory: 'Low and out-of-stock alerts, stock arriving on a transfer, and the sales velocity digest.',
  expiry: 'Products close to their expiry date and products already expired.',
  orders: 'CareFind shop orders: placed, paid, and status changes.',
  safety: 'Adverse drug reaction (ADR) cases routed to the business or needing routing review.',
  social: 'Contact requests and reviews from CareFind.',
  general: 'Everything else sent to the business, such as operating model changes and new patients.',
}

const KIND_TO_CATEGORY = {
  // Appointments
  booking_created: 'appointments',
  booking_confirmed: 'appointments',
  booking_paid: 'appointments',
  booking_completed: 'appointments',
  booking_interest: 'appointments',
  // Expiring products
  product_expiring_soon: 'expiry',
  product_expired: 'expiry',
  // Inventory
  low_stock: 'inventory',
  out_of_stock: 'inventory',
  sales_velocity: 'inventory',
  stock_transfer_sent: 'inventory',
  stock_transfer_short: 'inventory',
  external_transfer_received: 'inventory',
  // Orders & payments (CareFind shop)
  shop_order: 'orders',
  shop_order_paid: 'orders',
  shop_order_status: 'orders',
  // Safety reports (ADR)
  adr_case_routed: 'safety',
  adr_routing_review_needed: 'safety',
  // CareFind social
  contact_lead: 'social',
  review_created: 'social',
  facility_review: 'social',
}

// Every kind with a category of its own (for the database parity test).
export const CATEGORISED_KINDS = Object.freeze({ ...KIND_TO_CATEGORY })

/**
 * Maps a staff_notifications.kind to its tab category. Unknown kinds —
 * including anything added server-side later — fall back to 'general' so a
 * new kind can never strand its notifications outside every tab.
 */
export function categoryForKind(kind) {
  return KIND_TO_CATEGORY[kind] || 'general'
}

/**
 * The in-app path a notification opens. Links come in two shapes: a dashboard
 * section ('inventory', 'orders') written by CareHub itself, and a full path
 * ('/dashboard/ecommerce/orders/<id>') written by the database functions and
 * the payment effects. Prefixing the full ones again produced
 * '/dashboard//dashboard/...', which matched no route and dropped the vendor
 * on the dashboard home instead of the order.
 */
export function notificationPath(link) {
  const value = String(link || '').trim()
  if (!value) return null
  if (value.startsWith('/') && !value.startsWith('//')) return value
  return '/dashboard/' + value.replace(/^\/+/, '')
}

// Where each owner stock alert opens: its own breakdown in Stock Management (the products, quantities and dates
// behind the notification), whatever link an older copy of the notification was stored with (sales velocity used to
// open the general Reports page).
export const ALERT_PATHS = {
  sales_velocity: '/dashboard/inventory?tab=velocity',
  product_expiring_soon: '/dashboard/inventory?tab=expiry&expiry=expiring',
  product_expired: '/dashboard/inventory?tab=expiry&expiry=expired',
}

/** The in-app path a notification opens: its kind's breakdown when it has one, else its stored link. */
export function notificationTarget(n) {
  return ALERT_PATHS[n?.kind] || notificationPath(n?.link)
}
