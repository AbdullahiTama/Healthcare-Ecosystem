import { sbFetch } from '../../../services/supabase'

// ── Hospital Setup repository ─────────────────────────────────────────────────
// Facility configuration for the Hospital Model (carehub_20270208_hospital_foundation): the clinical services the
// facility provides, its departments / units / rooms / wards / beds / service points, which staff work in which unit,
// the unit-scope setting, and the audit trail. The database decides who may read and change each
// (hospital_member / hospital_can_configure); every request here is also scoped by business_id.
// docs/architecture/Hospital-Phase-1-Foundation.md
//
// `request` has sbFetch's shape: (path, options) => Promise<rows>. Tests bind a recording transport.
export function createHospitalSetupRepository(request = sbFetch) {
  const json = (body) => JSON.stringify(body)
  const upsert = (table, conflict, body) => request(`${table}?on_conflict=${conflict}`, {
    method: 'POST', body: json(body), prefer: 'resolution=merge-duplicates,return=minimal',
  })

  return {
    services(businessId) {
      return request(`hospital_services?business_id=eq.${businessId}&select=service,enabled,updated_at`)
    },
    setService(businessId, service, enabled) {
      return upsert('hospital_services', 'business_id,service', { business_id: businessId, service, enabled: !!enabled })
    },

    async settings(businessId) {
      const rows = await request(`hospital_facility_settings?business_id=eq.${businessId}&select=restrict_to_assigned_units`)
      return { restrictToAssignedUnits: !!(rows && rows[0] && rows[0].restrict_to_assigned_units) }
    },
    setRestrictToAssignedUnits(businessId, value) {
      return upsert('hospital_facility_settings', 'business_id', { business_id: businessId, restrict_to_assigned_units: !!value })
    },

    units(businessId) {
      return request(`hospital_units?business_id=eq.${businessId}&select=id,parent_id,kind,name,code,active&order=name.asc`)
    },
    addUnit(businessId, { kind, name, code = '', parentId = null }) {
      return request('hospital_units', {
        method: 'POST',
        body: json({ business_id: businessId, kind, name: String(name || '').trim(), code: String(code || '').trim() || null, parent_id: parentId || null }),
      })
    },
    updateUnit(businessId, unitId, changes) {
      const body = {}
      if ('name' in changes) body.name = String(changes.name || '').trim()
      if ('code' in changes) body.code = String(changes.code || '').trim() || null
      if ('active' in changes) body.active = !!changes.active
      return request(`hospital_units?id=eq.${unitId}&business_id=eq.${businessId}`, { method: 'PATCH', body: json(body), prefer: 'return=minimal' })
    },

    staff(businessId) {
      return request(`staff?business_id=eq.${businessId}&status=eq.active&select=id,full_name,role&order=full_name.asc`)
    },
    assignments(businessId) {
      return request(`hospital_staff_assignments?business_id=eq.${businessId}&select=id,staff_id,unit_id,is_lead,created_at&order=created_at.asc`)
    },
    addAssignment(businessId, { staffId, unitId, isLead = false }) {
      return request('hospital_staff_assignments', {
        method: 'POST', body: json({ business_id: businessId, staff_id: staffId, unit_id: unitId, is_lead: !!isLead }), prefer: 'return=minimal',
      })
    },
    setLead(businessId, assignmentId, isLead) {
      return request(`hospital_staff_assignments?id=eq.${assignmentId}&business_id=eq.${businessId}`, {
        method: 'PATCH', body: json({ is_lead: !!isLead }), prefer: 'return=minimal',
      })
    },
    removeAssignment(businessId, assignmentId) {
      return request(`hospital_staff_assignments?id=eq.${assignmentId}&business_id=eq.${businessId}`, { method: 'DELETE', prefer: 'return=minimal' })
    },

    /** Clinical record changes (table, action, who, when, column names), for the Owner (Phase 3). */
    clinicalChanges(businessId, limit = 100) {
      return request('rpc/hospital_clinical_changes', { method: 'POST', body: json({ p_business_id: businessId, p_limit: limit }) })
    },

    auditEvents(businessId, limit = 100) {
      const n = Math.max(1, Math.min(500, Number(limit) || 100))
      return request(`hospital_audit_events?business_id=eq.${businessId}&select=id,event,subject_type,subject_id,actor_name,detail,at&order=at.desc,id.desc&limit=${n}`)
    },
  }
}

export const hospitalSetupRepository = createHospitalSetupRepository()
