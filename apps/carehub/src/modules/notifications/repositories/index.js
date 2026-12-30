import { sbFetchAfterUpdate } from '../../../lib/databaseUpdate'
import { isMissingObject } from '../../../lib/dbErrors'
import { categoryForKind, CATEGORY_LABELS } from '../../../lib/notificationCategories'

// ── Notification repository ──────────────────────────────────────────────────
// A deep module over `staff_notifications` — the in-app alert system — and the staff notification permissions
// (carehub_20270225; docs/architecture/Staff-Notification-Permissions.md).
//
// Two kinds of row: personal (staff_id set: for that staff member) and business (is_owner: stock and expiry alerts,
// orders, ADR cases, appointments, CareFind leads). The owner sees the business rows; a staff member sees their
// personal rows plus the business rows of the categories the owner granted them, with their own read state.
//
// The database decides who sees what (my_notifications / mark_notifications_read). Until carehub_20270225 is applied
// those functions do not exist, and the earlier direct reads are used: the owner's business rows, a staff member's
// personal rows — exactly what each saw before.
//
// `notify` writes one row per recipient and never throws — a failed notification must not break the action that
// triggered it.
export function createNotificationRepository(request = sbFetchAfterUpdate) {
  const legacyWho = (staffId) => (staffId ? 'staff_id=eq.' + staffId : 'is_owner=eq.true')

  const PAGE = 50
  const post = (fn, body) => request('rpc/' + fn, { method: 'POST', body: JSON.stringify(body) })

  const repo = {
    // One tab of the bell: { rows, counts, more }. `category` null is every category; `counts` is the unread number of each
    // category over all the caller's notifications. Sorted into categories by the database (carehub_20270458). Before that
    // migration: the latest 50 of everything, sorted and counted here.
    async getFeed(businessId, staffId, category = null, offset = 0) {
      try {
        const [rows, counts] = await Promise.all([
          post('my_notification_feed', { p_business_id: businessId, p_category: category, p_limit: PAGE, p_offset: offset }),
          post('my_notification_counts', { p_business_id: businessId }),
        ])
        return { rows: rows || [], counts: counts || {}, more: (rows || []).length === PAGE }
      } catch (e) {
        if (!isMissingObject(e)) throw e
        const rows = (await repo.getMine(businessId, staffId)).map((n) => ({ ...n, category: categoryForKind(n.kind) }))
        const counts = {}
        for (const n of rows) if (!n.read_at) counts[n.category] = (counts[n.category] || 0) + 1
        return { rows: rows.filter((n) => !category || n.category === category), counts, more: false }
      }
    },

    // Every notification of one category read, for the caller only.
    async markCategoryRead(businessId, staffId, category) {
      try {
        return await post('mark_notification_category_read', { p_business_id: businessId, p_category: category })
      } catch (e) {
        if (!isMissingObject(e)) throw e
        const { rows } = await repo.getFeed(businessId, staffId, category)
        return Promise.all(rows.filter((n) => !n.read_at).map((n) => repo.markRead(n.id, businessId)))
      }
    },

    // The caller's notifications for the business, newest first, each with `scope`: 'personal' or 'business'.
    async getMine(businessId, staffId) {
      try {
        const rows = await request('rpc/my_notifications?p_business_id=' + businessId + '&p_limit=50')
        return rows || []
      } catch (e) {
        if (!isMissingObject(e)) throw e
        return ((await repo.getAll(businessId, staffId)) || []).map((n) => ({ ...n, scope: 'personal' }))
      }
    },

    // The earlier direct read (before carehub_20270225): the owner's business rows, or a staff member's own.
    async getAll(businessId, staffId) {
      return request('staff_notifications?business_id=eq.' + businessId + '&' + legacyWho(staffId) + '&order=created_at.desc&select=*&limit=50')
    },

    async notify(businessId, recipients, kind, title, body, link) {
      try {
        if (!recipients || recipients.length === 0) return
        const rows = recipients.map(function (r) {
          return {
            business_id: businessId,
            staff_id: r.staffId || null,
            is_owner: !r.staffId,
            kind: kind,
            title: title,
            body: body || null,
            link: link || null,
          }
        })
        await request('staff_notifications', { method: 'POST', body: JSON.stringify(rows), prefer: 'return=minimal' })
      } catch (e) {
        // Swallow — the order still went through, the message still sent.
      }
    },

    // One notification read, for the caller only: a staff member's mark on a business row never clears it for the
    // owner.
    async markRead(id, businessId) {
      if (businessId) {
        try {
          return await request('rpc/mark_notifications_read', { method: 'POST', body: JSON.stringify({ p_business_id: businessId, p_ids: [id] }) })
        } catch (e) {
          if (!isMissingObject(e)) throw e
        }
      }
      return request('staff_notifications?id=eq.' + id, {
        method: 'PATCH',
        body: JSON.stringify({ read_at: new Date().toISOString() }),
        prefer: 'return=minimal',
      })
    },

    async markAllRead(businessId, staffId) {
      try {
        return await request('rpc/mark_notifications_read', { method: 'POST', body: JSON.stringify({ p_business_id: businessId, p_ids: null }) })
      } catch (e) {
        if (!isMissingObject(e)) throw e
      }
      return request('staff_notifications?business_id=eq.' + businessId + '&' + legacyWho(staffId) + '&read_at=is.null', {
        method: 'PATCH',
        body: JSON.stringify({ read_at: new Date().toISOString() }),
        prefer: 'return=minimal',
      })
    },

    // ── Staff notification permissions ────────────────────────────────────────
    // { available, byStaff: { [staffId]: categories[] } }. `available: false` until carehub_20270225 is applied.
    // Rows the caller may read: their own, or everyone's when they manage staff (the table's policy).
    async getAccess(businessId) {
      try {
        const rows = await request('staff_notification_access?business_id=eq.' + businessId + '&select=staff_id,categories,updated_at,updated_by')
        // Before carehub_20270458, Inventory includes the expiry alerts: say so for everyone who has it.
        const together = (rows || []).length > 0 && await request('rpc/notification_category?p_kind=product_expired').then((c) => c === 'inventory', () => false)
        return { available: true, byStaff: Object.fromEntries((rows || []).map((r) => [r.staff_id, together && r.categories?.includes('inventory') ? [...r.categories, 'expiry'] : r.categories || []])) }
      } catch (e) {
        if (isMissingObject(e)) return { available: false, byStaff: {} }
        throw e
      }
    },

    // Sets the categories of business notifications a staff member may see; the database checks the caller manages
    // staff, is not changing their own, and only the owner level changes another staff manager. Returns the saved
    // categories (unique, sorted).
    async setAccess(staffId, categories) {
      const save = async (list) => (await post('set_staff_notification_access', { p_staff_id: staffId, p_categories: list }))?.categories || []
      try { return await save(categories) } catch (e) {
        // Before carehub_20270458 the two come together, under Inventory.
        if (!/Unknown notification category: expiry/.test(e?.message || '')) throw e
        if (!categories.includes('inventory')) throw new Error(`${CATEGORY_LABELS.expiry} can be chosen without ${CATEGORY_LABELS.inventory} once the latest database update is installed.`)
        return [...await save(categories.filter((c) => c !== 'expiry')), 'expiry']
      }
    },
  }
  return repo
}

export const notificationRepository = createNotificationRepository()
