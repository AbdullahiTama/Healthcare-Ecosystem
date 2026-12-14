import { sbFetch } from '../../../services/supabase'
import { pagedQuery } from '../../../lib/pagedQuery'

// ── Vital signs and follow-ups (carehub_20270309) ─────────────────────────────
// Read through PostgREST (members of the patient's business; RLS) and written only through the database functions,
// which check access, stamp who and when from the account, and audit. Tests bind a recording transport.

const PATIENT = 'client:clients(id,full_name,phone,gender,date_of_birth,profile:pharmacy_patient_profiles(patient_no))'

// The Patient ID of an embedded patient (PostgREST gives the one-to-one profile as an object, or a list of one).
export const embeddedPatientNo = (client) => (Array.isArray(client?.profile) ? client.profile[0] : client?.profile)?.patient_no || ''

export function createVitalsRepository({ request = sbFetch } = {}) {
  const rpc = (name, args) => request('rpc/' + name, { method: 'POST', body: JSON.stringify(args) })
  return {
    // Every session of the patient, newest first, each with its readings (entered-in-error ones included).
    async listForPatient(clientId, businessId) {
      return pagedQuery(request, `pharmacy_vital_sessions?client_id=eq.${clientId}&business_id=eq.${businessId}` +
        '&order=measured_at.desc,id.desc&select=*,readings:pharmacy_vital_readings(*)')
    },

    // The latest monitoring visits of the business, for the Vital Signs tab's starting list.
    async recent(businessId, limit = 20) {
      return request(`pharmacy_vital_sessions?business_id=eq.${businessId}&order=created_at.desc,id.desc&limit=${limit}` +
        `&select=id,client_id,measured_at,source,recorded_by_name,${PATIENT},readings:pharmacy_vital_readings(id,measure,label,value,value2,unit,context,voided_at)`)
    },

    // sessionId is chosen when the form opens, so a retried save never records twice.
    async record({ sessionId, clientId, measuredAt, readings, notes = '' }) {
      return rpc('record_vital_signs', { p_session_id: sessionId, p_client_id: clientId, p_measured_at: measuredAt, p_readings: readings, p_notes: notes || '' })
    },

    async voidReading(readingId, reason) {
      return rpc('void_vital_reading', { p_reading_id: readingId, p_reason: reason })
    },
  }
}

export function createFollowUpRepository({ request = sbFetch } = {}) {
  const rpc = (name, args) => request('rpc/' + name, { method: 'POST', body: JSON.stringify(args) })
  const SELECT = `select=*,${PATIENT},consultation:consultation_forms(id,consultation_date),programme:pharmacy_treatment_programmes(id,title,status)`
  return {
    // The business's follow-ups: every scheduled one, and those closed with a due date on or after closedSince
    // (YYYY-MM-DD), so the list stays bounded as years of history build up.
    async listForBusiness(businessId, { closedSince }) {
      const [open, closed] = await Promise.all([
        pagedQuery(request, `pharmacy_follow_ups?business_id=eq.${businessId}&status=eq.scheduled&order=due_date.asc,id.asc&${SELECT}`),
        pagedQuery(request, `pharmacy_follow_ups?business_id=eq.${businessId}&status=neq.scheduled&due_date=gte.${closedSince}&order=due_date.desc,id.asc&${SELECT}`),
      ])
      return [...(open || []), ...(closed || [])]
    },

    async listForPatient(clientId, businessId) {
      return pagedQuery(request, `pharmacy_follow_ups?client_id=eq.${clientId}&business_id=eq.${businessId}&order=due_date.desc,id.asc&${SELECT}`)
    },

    // id is chosen when the form opens, so a retried save never schedules twice.
    async schedule(id, clientId, details) {
      return rpc('schedule_pharmacy_follow_up', { p_id: id, p_client_id: clientId, p_details: details })
    },

    async reschedule(id, dueDate, dueTime = '') {
      return rpc('reschedule_pharmacy_follow_up', { p_id: id, p_due_date: dueDate, p_due_time: dueTime || '' })
    },

    // kind: 'attended' | 'missed'. readings (with sessionId) and next ({ id, due_date, due_time, reason, condition })
    // are optional and recorded in the same transaction.
    async recordOutcome(id, kind, details, { sessionId = null, readings = null, next = null } = {}) {
      return rpc('record_pharmacy_follow_up_outcome', {
        p_id: id, p_outcome: kind, p_details: details || {},
        p_session_id: readings && readings.length ? sessionId : null,
        p_readings: readings && readings.length ? readings : null,
        p_next: next || null,
      })
    },

    async cancel(id, reason) {
      return rpc('cancel_pharmacy_follow_up', { p_id: id, p_reason: reason })
    },
  }
}

// ── Treatment and procedure programmes (carehub_20270310) ──────────────────────
// Read through PostgREST (members of the patient's business; RLS) and written only through the database functions,
// which check access, take the attending staff member's name from the staff list, keep every change and audit.
const PROGRAMME_SELECT = `select=*,${PATIENT},sessions:pharmacy_treatment_sessions(*),changes:pharmacy_treatment_programme_changes(*),notes:pharmacy_treatment_session_notes(*)`

export function createTreatmentRepository({ request = sbFetch } = {}) {
  const rpc = (name, args) => request('rpc/' + name, { method: 'POST', body: JSON.stringify(args) })
  return {
    // The business's programmes: every active one, and those closed on or after closedSince (YYYY-MM-DD), so the list
    // stays bounded as years of history build up. Each with its sessions, changes and notes.
    async listForBusiness(businessId, { closedSince }) {
      const [open, closed] = await Promise.all([
        pagedQuery(request, `pharmacy_treatment_programmes?business_id=eq.${businessId}&status=eq.active&order=start_date.desc,id.asc&${PROGRAMME_SELECT}`),
        pagedQuery(request, `pharmacy_treatment_programmes?business_id=eq.${businessId}&status=neq.active&closed_at=gte.${closedSince}&order=closed_at.desc,id.asc&${PROGRAMME_SELECT}`),
      ])
      return [...(open || []), ...(closed || [])]
    },

    async listForPatient(clientId, businessId) {
      return pagedQuery(request, `pharmacy_treatment_programmes?client_id=eq.${clientId}&business_id=eq.${businessId}&order=start_date.desc,id.asc&${PROGRAMME_SELECT}`)
    },

    // Who can be recorded as attending: the active staff of the business (RLS lets members read their staff).
    async listStaff(businessId) {
      return request(`staff?business_id=eq.${businessId}&status=eq.active&order=full_name.asc&select=id,full_name,role,status`)
    },

    // id is chosen when the form opens, so a retried save never starts the programme twice.
    async create(id, clientId, details) {
      return rpc('create_treatment_programme', { p_id: id, p_client_id: clientId, p_details: details })
    },

    // status: completed | missed | delayed | withheld | cancelled (services/treatments sessionDetails builds details).
    async recordSession(sessionId, status, details) {
      return rpc('record_treatment_session', { p_session_id: sessionId, p_status: status, p_details: details })
    },

    async scheduleSession(id, programmeId, date, time = '') {
      return rpc('schedule_treatment_session', { p_id: id, p_programme_id: programmeId, p_date: date, p_time: time || '' })
    },

    // action: modify | extend | discontinue | complete; revision: the one the screen shows (a stale one is refused).
    async change(programmeId, revision, action, details, reason) {
      return rpc('change_treatment_programme', { p_programme_id: programmeId, p_revision: revision, p_action: action, p_details: details || {}, p_reason: reason })
    },

    async addNote(id, sessionId, kind, text, reason = '') {
      return rpc('add_treatment_session_note', { p_id: id, p_session_id: sessionId, p_kind: kind, p_text: text, p_reason: reason || '' })
    },
  }
}

// ── Medication Management (carehub_20270311) ─────────────────────────────────
export function createMedicationRepository({ request = sbFetch } = {}) {
  const rpc = (name, args) => request('rpc/' + name, { method: 'POST', body: JSON.stringify(args) })
  return {
    // The patient's medicines (each with its changes) and clinical medication records (each with its notes).
    async listForPatient(clientId, businessId) {
      const [medications, entries] = await Promise.all([
        pagedQuery(request, `pharmacy_medications?client_id=eq.${clientId}&business_id=eq.${businessId}&order=start_date.desc,id.asc&select=*,changes:pharmacy_medication_changes(*)`),
        pagedQuery(request, `pharmacy_medication_entries?client_id=eq.${clientId}&business_id=eq.${businessId}&order=entry_date.desc,created_at.desc,id.asc&select=*,notes:pharmacy_medication_entry_notes(*)`),
      ])
      return { medications: medications || [], entries: entries || [] }
    },

    // Drug-related problems and interventions still waiting for their outcome, across the business's patients.
    async listOpenEntries(businessId) {
      return pagedQuery(request, `pharmacy_medication_entries?business_id=eq.${businessId}&status=eq.open&order=created_at.asc,id.asc&select=*,${PATIENT}`)
    },

    // The business's Pharmacovigilance reports an adverse reaction can be linked to (the ADR module's own rules decide
    // which the user may read; an empty list just means none can be linked here).
    async listAdrReports(businessId) {
      return request(`adr_reports?business_id=eq.${businessId}&order=created_at.desc&limit=200&select=report_id,report_number,status,created_at`)
    },

    // ids are chosen when the form opens, so a retried save never records twice.
    async start(id, clientId, details) {
      return rpc('start_medication', { p_id: id, p_client_id: clientId, p_details: details })
    },

    // action: modify | stop; revision: the one the screen shows (a stale one is refused).
    async change(id, revision, action, details, reason) {
      return rpc('change_medication', { p_id: id, p_revision: revision, p_action: action, p_details: details || {}, p_reason: reason })
    },

    async record(id, clientId, kind, details) {
      return rpc('record_medication_entry', { p_id: id, p_client_id: clientId, p_kind: kind, p_details: details })
    },

    async close(entryId, outcome, detail = '') {
      return rpc('close_medication_entry', { p_entry_id: entryId, p_outcome: outcome, p_detail: detail || '' })
    },

    async addNote(id, entryId, kind, text, reason = '') {
      return rpc('add_medication_entry_note', { p_id: id, p_entry_id: entryId, p_kind: kind, p_text: text, p_reason: reason || '' })
    },
  }
}

// ── Chronic disease management (carehub_20270312) ────────────────────────────
const CHRONIC_SELECT = 'select=*,changes:pharmacy_chronic_condition_changes(*),reviews:pharmacy_chronic_reviews(*,notes:pharmacy_chronic_review_notes(*))'

export function createChronicRepository({ request = sbFetch } = {}) {
  const rpc = (name, args) => request('rpc/' + name, { method: 'POST', body: JSON.stringify(args) })
  return {
    // The patient's conditions, resolved ones included, each with its changes and its reviews (each with its notes).
    async listForPatient(clientId, businessId) {
      return pagedQuery(request, `pharmacy_chronic_conditions?client_id=eq.${clientId}&business_id=eq.${businessId}&order=created_at.asc,id.asc&${CHRONIC_SELECT}`)
    },

    // The business's open conditions whose next review is on or before `until` (YYYY-MM-DD), overdue first.
    async listDue(businessId, until) {
      return pagedQuery(request, `pharmacy_chronic_conditions?business_id=eq.${businessId}&status=neq.resolved&next_review_date=lte.${until}` +
        `&order=next_review_date.asc,id.asc&select=id,client_id,condition,condition_label,status,next_review_date,last_review_date,last_control,review_interval_days,${PATIENT}`)
    },

    // ids are chosen when the form opens, so a retried save never records twice.
    async record(id, clientId, details) {
      return rpc('record_chronic_condition', { p_id: id, p_client_id: clientId, p_details: details })
    },

    // action: plan | status; revision: the one the screen shows (a stale one is refused).
    async change(id, revision, action, details, reason) {
      return rpc('change_chronic_condition', { p_id: id, p_revision: revision, p_action: action, p_details: details || {}, p_reason: reason })
    },

    async review(id, conditionId, details) {
      return rpc('record_chronic_review', { p_id: id, p_condition_id: conditionId, p_details: details })
    },

    async addNote(id, reviewId, kind, text, reason = '') {
      return rpc('add_chronic_review_note', { p_id: id, p_review_id: reviewId, p_kind: kind, p_text: text, p_reason: reason || '' })
    },
  }
}

// ── Clinical reports (carehub_20270313) ──────────────────────────────────────
// The report is built from the reads above; producing it and saving, printing or sharing it are recorded through
// log_clinical_report (an audit row with the report's scope, never clinical text).
export function createClinicalReportRepository({ request = sbFetch } = {}) {
  const rpc = (name, args) => request('rpc/' + name, { method: 'POST', body: JSON.stringify(args) })
  return {
    // action: generated | saved | printed | shared. scope: { kind, sections, from, to, consultation_id, records }.
    async log(clientId, action, scope) {
      return rpc('log_clinical_report', { p_client_id: clientId, p_action: action, p_scope: scope })
    },
  }
}

export const vitalsRepository = createVitalsRepository()
export const followUpRepository = createFollowUpRepository()
export const treatmentRepository = createTreatmentRepository()
export const medicationRepository = createMedicationRepository()
export const chronicRepository = createChronicRepository()
export const clinicalReportRepository = createClinicalReportRepository()
