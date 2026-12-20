import { sbFetch } from '../../../services/supabase'

// Everything the Settings page is allowed to change about the business record
// itself. This list is the whitelist: `saveBusinessProfile` copies these keys
// and nothing else, so a field added to the form for display cannot reach the
// database by accident (CODE_AUDIT, Refactoring).
//
// This is a code-quality guard, NOT the security boundary. The real one is
// server-side: `guard_business_privileged_columns` (C18,
// 20260805_guard_business_privileged_columns.sql) rejects any change to
// is_platform_admin / status / plan / plan_expires_at / parent_business_id /
// referring_agent_id from a non-platform-admin. A client-side list stops
// nothing on its own — the attack that motivated the trigger never went
// through this page.
const BUSINESS_PROFILE_FIELDS = [
  'name', 'phone', 'whatsapp', 'address', 'state', 'city',
  'hours', 'website', 'logo_url', 'cover_url', 'description',
  'visible_on_carefind', 'show_prices', 'latitude', 'longitude',
]

// ── Settings repository ───────────────────────────────────────────────────────
// A deep module over `business_settings` — the per-business receipt/currency/tax
// configuration — plus the narrow slice of the `businesses` record that the
// Settings page owns.
//
// Its only outside dependency is `request`, a function with sbFetch's shape:
// (path, options) => Promise<rows>. Production binds the real PostgREST-backed
// sbFetch (the default); tests bind an in-memory adapter. That injected
// transport is the seam — one interface, two adapters.
//
// On the `businesses` boundary: that table has no owning module. It is the
// tenant record, written by this page (profile and booking config) and by
// AdminDashboard (approval status), which is a different concern and keeps its
// own path through `services/supabase.updateBusiness`. What lives here is only
// what the Settings *page* may change, expressed as an explicit field list
// rather than "whatever is in the form object".
export function createSettingsRepository(request = sbFetch) {
  return {
    // Where the business stands with its plan (business_plan_status, carehub_20261214): state, dates and limits.
    async getPlanStatus(businessId) {
      return request('rpc/business_plan_status', { method: 'POST', body: JSON.stringify({ p_business_id: businessId }) })
    },

    // The Owner's subscription history (business_billing_overview, carehub_20261218): plan, usage against limits,
    // receipts and attempts that produced no payment. Returns null for anyone but the Owner or a platform admin.
    async getBillingOverview(businessId) {
      return request('rpc/business_billing_overview', { method: 'POST', body: JSON.stringify({ p_business_id: businessId }) })
    },

    async get(businessId) {
      const rows = await request(`business_settings?business_id=eq.${businessId}&select=*`)
      return rows[0] || null
    },

    // A true upsert, resolved by the database on business_settings' UNIQUE
    // (business_id) constraint.
    //
    // This replaces a read-then-PATCH-or-POST in services/supabase.js: it read
    // the row, then branched to PATCH if present and POST if not. Two users
    // saving settings for the first time simultaneously could both see "no
    // row" and both POST — the unique constraint means the loser got a 409
    // rather than a duplicate, so no data was ever corrupted, but one of them
    // saw a save fail for no reason they could act on. One round-trip now, and
    // the branch belongs to the database.
    async save(businessId, settings) {
      return request('business_settings', {
        method: 'POST',
        body: JSON.stringify({ ...settings, business_id: businessId }),
        prefer: 'resolution=merge-duplicates,return=representation',
      })
    },

    // The Settings page's business-profile form. Only BUSINESS_PROFILE_FIELDS
    // are sent, whatever else the caller passes.
    async saveBusinessProfile(businessId, form) {
      const updates = {}
      for (const key of BUSINESS_PROFILE_FIELDS) {
        if (form[key] !== undefined) updates[key] = form[key]
      }
      await request(`businesses?id=eq.${businessId}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
        prefer: 'return=minimal',
      })
      // The fields written, so the caller can update the business it holds without reading it back.
      return updates
    },

    // Online booking configuration, surfaced on the business's CareFind
    // profile. Kept separate from the profile save because it is its own form
    // with its own button, and because `booking_slots` needs parsing the
    // profile fields do not.
    //
    // Fees are stored in kobo (integer). NULL means "free" — a business can
    // charge for one appointment type and make the other free. The consultation
    // medium (ADR-005) is the default channel online consultations happen on;
    // it is snapshotted onto each appointment at booking time.
    async saveBookingConfig(businessId, { enabled, type, slots, onlineFee, physicalFee, consultationMedium, consultationMediumLink }) {
      return request(`businesses?id=eq.${businessId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          booking_enabled: !!enabled,
          booking_type: type,
          booking_slots: slots,
          online_consultation_fee: onlineFee,
          physical_consultation_fee: physicalFee,
          consultation_medium: consultationMedium || null,
          consultation_medium_link: consultationMediumLink || null,
        }),
        prefer: 'return=minimal',
      })
    },

    // ── Services — per-business service catalog for professional booking ─────
    async getServices(businessId) {
      try {
        return await request(`business_services?business_id=eq.${businessId}&order=name.asc&select=*`)
      } catch (e) {
        if (String(e.message).includes('business_services')) return []
        throw e
      }
    },

    async getActiveServices(businessId) {
      try {
        return await request(`business_services?business_id=eq.${businessId}&is_active=eq.true&order=name.asc&select=*`)
      } catch (e) {
        if (String(e.message).includes('business_services')) return []
        throw e
      }
    },

    // CareFind's service catalogue (carefind_20270413), or null while that migration is not applied. Its presence is
    // also how the form knows the availability and price-shape columns exist.
    async getServiceCatalogue() {
      try {
        return await request('healthcare_service_catalogue?is_active=eq.true&order=sort_order.asc&select=id,slug,name,category')
      } catch (e) {
        if (String(e.message).includes('healthcare_service_catalogue')) return null
        throw e
      }
    },

    _validateService(service) {
      if (!service.name || !String(service.name).trim()) throw new Error('Service name is required')
      if (service.price_kobo != null && (typeof service.price_kobo !== 'number' || service.price_kobo < 0)) throw new Error('Price must be a non-negative integer in kobo')
      if (service.duration_minutes != null && (typeof service.duration_minutes !== 'number' || service.duration_minutes <= 0)) throw new Error('Duration must be a positive number of minutes')
    },

    async createService(businessId, service) {
      this._validateService(service)
      return request('business_services', {
        method: 'POST',
        body: JSON.stringify({ ...service, business_id: businessId }),
      })
    },

    async updateService(serviceId, businessId, updates) {
      if (updates.name !== undefined && (!updates.name || !String(updates.name).trim())) throw new Error('Service name is required')
      if (updates.price_kobo !== undefined && updates.price_kobo != null && updates.price_kobo < 0) throw new Error('Price must be non-negative')
      if (updates.duration_minutes !== undefined && updates.duration_minutes != null && updates.duration_minutes <= 0) throw new Error('Duration must be positive')
      return request(`business_services?id=eq.${serviceId}&business_id=eq.${businessId}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
        prefer: 'return=minimal',
      })
    },

    // Soft-delete: deactivate instead of hard delete to preserve historical appointments per spec §3.2
    async deleteService(serviceId, businessId) {
      return request(`business_services?id=eq.${serviceId}&business_id=eq.${businessId}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: false }),
        prefer: 'return=minimal',
      })
    },

    async hardDeleteService(serviceId, businessId) {
      return request(`business_services?id=eq.${serviceId}&business_id=eq.${businessId}`, {
        method: 'DELETE',
        prefer: 'return=minimal',
      })
    },

    // Date-specific availability per service (optional override over daily slots)
    async getAvailability(businessId, serviceId) {
      try {
        const q = serviceId ? `&service_id=eq.${serviceId}` : ''
        return await request(`service_availability?business_id=eq.${businessId}${q}&order=date.asc,time.asc&select=*`)
      } catch (e) {
        if (String(e.message).includes('service_availability')) return []
        throw e
      }
    },

    async getAvailableSlots(businessId, serviceId) {
      try {
        const today = new Date().toLocaleDateString('en-CA')
        const svcFilter = serviceId ? `&service_id=eq.${serviceId}` : ''
        return await request(`service_availability?business_id=eq.${businessId}${svcFilter}&status=eq.available&is_booked=eq.false&date=gte.${today}&order=date.asc,time.asc&select=*`)
      } catch (e) {
        if (String(e.message).includes('service_availability')) return []
        throw e
      }
    },

    async saveAvailability(businessId, rows) {
      if (!rows || rows.length === 0) return
      const today = new Date().toLocaleDateString('en-CA')
      for (const r of rows) {
        if (!r.date || !/^\d{4}-\d{2}-\d{2}$/.test(r.date) || isNaN(Date.parse(r.date))) throw new Error('Invalid date format (YYYY-MM-DD required)')
        if (r.date < today) throw new Error('Cannot create slots in the past')
        if (!r.time && !r.start_time) throw new Error('Time is required')
        if (r.start_time && r.end_time && r.start_time >= r.end_time) throw new Error('End time must be after start time')
        const t = r.time || r.start_time
        if (t) {
          if (!/^\d{2}:\d{2}$/.test(t)) throw new Error('Time must be HH:MM')
          const [hh, mm] = t.split(':').map(Number)
          if (hh < 0 || hh > 23 || mm < 0 || mm > 59) throw new Error('Time must be valid HH:MM (00:00-23:59)')
        }
        if (r.end_time && !/^\d{2}:\d{2}$/.test(r.end_time)) throw new Error('End time must be HH:MM')
        if (r.end_time) {
          const [eh, em] = r.end_time.split(':').map(Number)
          if (eh < 0 || eh > 23 || em < 0 || em > 59) throw new Error('End time must be valid HH:MM (00:00-23:59)')
        }
      }
      // Check for duplicates in payload itself
      const seen = new Set()
      for (const r of rows) {
        const key = `${r.service_id || 'general'}|${r.date}|${r.time || r.start_time}`
        if (seen.has(key)) throw new Error('Duplicate slot in request')
        seen.add(key)
      }
      return request('service_availability', {
        method: 'POST',
        body: JSON.stringify(rows.map(r => ({
          business_id: businessId,
          service_id: r.service_id || null,
          date: r.date,
          time: r.time || r.start_time,
          start_time: r.start_time || r.time || null,
          end_time: r.end_time || null,
          status: 'available',
          is_booked: false,
        }))),
        prefer: 'return=minimal',
      })
    },

    async deleteAvailability(id, businessId) {
      // Prevent deleting booked slots
      try {
        const rows = await request(`service_availability?id=eq.${id}&business_id=eq.${businessId}&select=is_booked,status,appointment_id`)
        const row = rows && rows[0]
        if (row && (row.is_booked || row.status === 'booked' || row.appointment_id)) throw new Error('Cannot delete a booked slot')
      } catch (e) {
        if (e.message.includes('Cannot delete a booked slot')) throw e
        // If check fails due to missing table, fall through to delete attempt
      }
      return request(`service_availability?id=eq.${id}&business_id=eq.${businessId}`, {
        method: 'DELETE',
        prefer: 'return=minimal',
      })
    },
  }
}

export const settingsRepository = createSettingsRepository()
export { BUSINESS_PROFILE_FIELDS }
