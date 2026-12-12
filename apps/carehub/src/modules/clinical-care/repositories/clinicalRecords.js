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
  const SELECT = `select=*,${PATIENT},consultation:consultation_forms(id,consultation_date)`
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

export const vitalsRepository = createVitalsRepository()
export const followUpRepository = createFollowUpRepository()
