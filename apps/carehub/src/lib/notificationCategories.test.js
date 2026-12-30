import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { categoryForKind, notificationPath, NOTIFICATION_CATEGORIES, CATEGORY_LABELS, CATEGORY_DESCRIPTIONS, CATEGORISED_KINDS } from './notificationCategories.js'

describe('categoryForKind', () => {
  it('routes appointment kinds to appointments', () => {
    expect(categoryForKind('booking_confirmed')).toBe('appointments')
    expect(categoryForKind('booking_created')).toBe('appointments')
    expect(categoryForKind('booking_paid')).toBe('appointments')
  })

  it('routes stock kinds to inventory and expiry kinds to expiry', () => {
    for (const kind of ['low_stock', 'out_of_stock', 'stock_transfer_sent', 'external_transfer_received']) expect(categoryForKind(kind)).toBe('inventory')
    for (const kind of ['product_expiring_soon', 'product_expired']) expect(categoryForKind(kind)).toBe('expiry')
  })

  it('routes CareFind social kinds to social', () => {
    expect(categoryForKind('contact_lead')).toBe('social')
    expect(categoryForKind('review_created')).toBe('social')
  })

  it('keeps operational kinds in general', () => {
    for (const kind of ['activity', 'activity_comment', 'order_approval', 'order_copy', 'order_update', 'message']) {
      expect(categoryForKind(kind)).toBe('general')
    }
  })

  it('falls back to general for unknown and missing kinds', () => {
    expect(categoryForKind('something_new')).toBe('general')
    expect(categoryForKind('')).toBe('general')
    expect(categoryForKind(null)).toBe('general')
    expect(categoryForKind(undefined)).toBe('general')
  })

  // Owner review 2026-12-01, item 3: orders and ADR cases are their own categories, so an owner can grant stock
  // alerts without payments or safety reports.
  it('exposes the seven categories, each with a label and a description', () => {
    expect(NOTIFICATION_CATEGORIES).toEqual(['inventory', 'expiry', 'appointments', 'orders', 'safety', 'social', 'general'])
    for (const c of NOTIFICATION_CATEGORIES) {
      expect(CATEGORY_LABELS[c]).toMatch(/\w/)
      expect(CATEGORY_DESCRIPTIONS[c]).toMatch(/\w/)
    }
  })

  it('routes shop orders to orders and ADR cases to safety (they were in general)', () => {
    for (const kind of ['shop_order', 'shop_order_paid', 'shop_order_status']) expect(categoryForKind(kind)).toBe('orders')
    for (const kind of ['adr_case_routed', 'adr_routing_review_needed']) expect(categoryForKind(kind)).toBe('safety')
  })

  it('routes kinds that used to fall into general by mistake', () => {
    expect(categoryForKind('booking_completed')).toBe('appointments')
    expect(categoryForKind('booking_interest')).toBe('appointments')
    expect(categoryForKind('facility_review')).toBe('social')
  })
})

describe('notificationPath', () => {
  it('opens a dashboard section by name', () => {
    expect(notificationPath('inventory')).toBe('/dashboard/inventory')
  })

  it('keeps a full path as it is, so shop order links reach the order', () => {
    expect(notificationPath('/dashboard/ecommerce/orders/abc')).toBe('/dashboard/ecommerce/orders/abc')
    expect(notificationPath('/dashboard/inventory?stock=low')).toBe('/dashboard/inventory?stock=low')
  })

  it('never builds a protocol-relative URL', () => {
    expect(notificationPath('//evil.example/x')).toBe('/dashboard/evil.example/x')
  })

  it('opens nothing for an empty link', () => {
    expect(notificationPath(null)).toBeNull()
    expect(notificationPath('  ')).toBeNull()
  })
})

// The database decides what a staff member may read with notification_category() (carehub_20270458). If it and
// KIND_TO_CATEGORY drift apart, the bell would file a notification under a category the staff member was not given.
describe('the database mapping matches', () => {
  const sql = readFileSync(resolve(__dirname, '../../../../supabase/migrations/carehub_20270458_expiry_notifications.sql'), 'utf8')
  const fn = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.notification_category'), sql.indexOf('COMMENT ON FUNCTION public.notification_category'))
  const fromSql = {}
  for (const m of fn.matchAll(/WHEN p_kind IN \(([^)]*)\) THEN '(\w+)'/g)) {
    for (const k of m[1].matchAll(/'(\w+)'/g)) fromSql[k[1]] = m[2]
  }

  it('every kind maps to the same category in SQL and in the app', () => {
    expect(Object.keys(fromSql).length).toBeGreaterThan(10)
    expect(fromSql).toEqual(CATEGORISED_KINDS)
  })

  it('the SQL falls back to general and allows exactly the app categories', () => {
    expect(fn).toMatch(/ELSE 'general'/)
    const allowed = sql.match(/categories <@ ARRAY\[([^\]]*)\]/)[1].match(/'(\w+)'/g).map((x) => x.slice(1, -1))
    expect(allowed).toEqual(NOTIFICATION_CATEGORIES)
  })
})
