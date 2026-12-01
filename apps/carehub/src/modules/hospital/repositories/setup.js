import { sbFetch } from '../../../services/supabase'

// ── Hospital Setup repository ─────────────────────────────────────────────────
// Facility configuration for the Hospital Model (carehub_20270208_hospital_foundation): the clinical services the
// facility provides, its departments / units / rooms / wards / beds / service points, which staff work in which unit,
// the unit-scope setting, and the audit trail. The database decides who may read and change each
// (hospital_member / hospital_can_configure); every request here is also scoped by business_id.
// docs/architecture/Hospital-Phase-1-Foundation.md
//
// `request` has sbFetch's shape: (path, options) => Promise<rows>. Tests bind a recording transport.
// The configuration rows of Hospital Setup › Clinical forms, as a PostgREST or() filter.
export const CLINICAL_FORMS = [
  'and(config_type.eq.form,config_key.in.(triage_scale,nursing_observations))',
  'and(config_type.eq.template,config_key.like.consultation.*)',
  'and(config_type.eq.terminology,or(config_key.like.lab_test.*,config_key.like.imaging.*))',
  'and(config_type.eq.workflow,config_key.in.(lab_lifecycle,imaging_lifecycle,imaging_integration,continuity))',
].join(',')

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

    // Clinical forms (carehub_20270213): versioned definitions in hospital_config_versions (Phase 1). Drafts are written,
    // approved and activated through the database functions; the database checks who may and the definition's shape.
    // Every type the Clinical forms tab shows: forms, consultation templates, the lab test and imaging catalogue
    // (terminology) and the laboratory and radiology workflows. (Before carehub_20270217 only forms and templates were
    // loaded, so catalogue entries and workflow settings never appeared once created.)
    configVersions(businessId) {
      return request(`hospital_config_versions?business_id=eq.${businessId}&or=(${CLINICAL_FORMS})` +
        `&select=id,config_type,config_key,version,status,definition,change_note,created_by_name,created_at,approved_by_name,approved_at,activated_at&order=config_key.asc,version.desc`)
    },
    createConfigDraft(businessId, { type, key, definition, note = '' }) {
      return request('rpc/hospital_config_create_draft', { method: 'POST', body: json({ p_business_id: businessId, p_config_type: type, p_config_key: key, p_definition: definition, p_change_note: note }) })
    },
    updateConfigDraft(versionId, { definition, note = null }) {
      return request('rpc/hospital_config_update_draft', { method: 'POST', body: json({ p_version_id: versionId, p_definition: definition, p_change_note: note }) })
    },
    /** submit, return (with a note), approve, activate or retire; the note is sent only when given. */
    transitionConfig(versionId, action, note = null) {
      return request('rpc/hospital_config_transition', { method: 'POST',
        body: json({ p_version_id: versionId, p_action: action, ...(note != null ? { p_note: note } : {}) }) })
    },

    // Extended services (carehub_20270220; docs/architecture/Hospital-Extended-Services.md): switched on and off through
    // the database function (they are off by default), and their configuration: the procedure checklist and the
    // chronic disease registers.
    setExtendedService(businessId, service, enabled) {
      return request('rpc/hospital_set_extended_service', { method: 'POST', body: json({ p_business_id: businessId, p_service: service, p_enabled: !!enabled }) })
    },
    extendedConfigVersions(businessId) {
      return request(`hospital_config_versions?business_id=eq.${businessId}` +
        '&or=(and(config_type.eq.form,config_key.eq.procedure_checklist),and(config_type.eq.template,config_key.like.register.*))' +
        '&select=id,config_type,config_key,version,status,definition,change_note,created_by_name,created_at,approved_by_name,approved_at,activated_at&order=config_key.asc,version.desc')
    },

    // Report templates (carehub_20270217; docs/architecture/Hospital-Radiology-and-Reports.md): report_layout versions,
    // with the review state and whether the signed-in member is an author (four-eyes), from the database.
    reportTemplates(businessId) {
      return request('rpc/hospital_report_templates', { method: 'POST', body: json({ p_business_id: businessId }) })
    },
    /** The approved fields a template may map to, for a report type. */
    reportFields(type) {
      return request('rpc/hospital_report_fields', { method: 'POST', body: json({ p_type: type }) })
    },
    /** What is wrong with a definition (null when it can be submitted) and its rendering with sample data. */
    previewReportTemplate(businessId, key, definition) {
      return request('rpc/preview_report_template', { method: 'POST', body: json({ p_business_id: businessId, p_config_key: key, p_definition: definition }) })
    },
    /** A template imported from a file, as a new draft (audited as an upload). */
    uploadReportTemplate(businessId, key, definition, note = '') {
      return request('rpc/upload_report_template', { method: 'POST', body: json({ p_business_id: businessId, p_config_key: key, p_definition: definition, p_change_note: note }) })
    },
  }
}

export const hospitalSetupRepository = createHospitalSetupRepository()
