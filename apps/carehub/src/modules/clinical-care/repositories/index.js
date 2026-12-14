import { sbFetch } from '../../../services/supabase'

// ── Clinical Care patient repository ─────────────────────────────────────────
// The patient is the business's client (one identity per business, as in the hospital model); their clinical profile
// is pharmacy_patient_profiles (carehub_20270307): one row per client, with the readable Patient ID (PT-00001).
// Profiles are read here and written only through the database functions, which check access and audit.
//
// Production binds the PostgREST-backed sbFetch; tests bind an in-memory or recording transport.

const PATIENT_COLUMNS = 'id,full_name,phone,email,address,gender,date_of_birth,next_of_kin_name,next_of_kin_phone,created_at'

// Characters that carry meaning in a PostgREST filter (or=(), ilike wildcards, quoting) are dropped from a search
// term, so a name like "Obi (Jr)" can never change the query's structure.
export const cleanSearchTerm = (q) => String(q || '').replace(/[(),*"\\:%]/g, ' ').replace(/\s+/g, ' ').trim()

// "PT-00012", "pt12", "00012" → the digits a Patient ID search should match; null when the term is not one.
export function patientNoDigits(q) {
  const m = /^(?:pt[-\s]?)?0*(\d{1,9})$/i.exec(String(q || '').trim())
  return m ? m[1] : null
}

export function createPatientRepository({ request = sbFetch } = {}) {
  const rpc = (name, args) => request('rpc/' + name, { method: 'POST', body: JSON.stringify(args) })

  return {
    // Name, phone or Patient ID. Merged-away duplicates (merged_into_client_id) are never offered.
    async search(businessId, query, limit = 25) {
      const term = cleanSearchTerm(query)
      if (term.length < 2 && !patientNoDigits(term)) return []
      const q = encodeURIComponent(term)
      const byNameOrPhone = request(
        `clients?business_id=eq.${businessId}&merged_into_client_id=is.null` +
        `&or=(full_name.ilike.*${q}*,phone.ilike.*${q}*)&order=full_name.asc,id.asc&limit=${limit}` +
        `&select=${PATIENT_COLUMNS},profile:pharmacy_patient_profiles(patient_no)`,
      )
      const digits = patientNoDigits(term)
      const byPatientNo = digits
        ? request(`pharmacy_patient_profiles?business_id=eq.${businessId}&patient_no=ilike.*${digits}*&order=patient_no.asc&limit=${limit}` +
            `&select=patient_no,client:clients(${PATIENT_COLUMNS},merged_into_client_id)`)
        : Promise.resolve([])
      const [people, numbered] = await Promise.all([byNameOrPhone, byPatientNo])
      const seen = new Map()
      ;(numbered || []).forEach((p) => {
        if (p.client && !p.client.merged_into_client_id) {
          const { merged_into_client_id: _merged, ...client } = p.client
          seen.set(client.id, { ...client, patient_no: p.patient_no })
        }
      })
      ;(people || []).forEach((c) => {
        if (seen.has(c.id)) return
        const { profile, ...client } = c
        const no = Array.isArray(profile) ? profile[0]?.patient_no : profile?.patient_no
        seen.set(c.id, { ...client, patient_no: no || null })
      })
      return [...seen.values()].slice(0, limit)
    },

    async getPatient(clientId, businessId) {
      const rows = await request(`clients?id=eq.${clientId}&business_id=eq.${businessId}&select=${PATIENT_COLUMNS},merged_into_client_id`)
      return Array.isArray(rows) && rows.length ? rows[0] : null
    },

    // The profile, or null when the patient has none yet (no Patient ID assigned).
    async getProfile(clientId) {
      const rows = await request(`pharmacy_patient_profiles?client_id=eq.${clientId}&select=*`)
      return Array.isArray(rows) && rows.length ? rows[0] : null
    },

    // Creates the profile with the next Patient ID if the patient has none. Returns the profile.
    async ensureProfile(clientId) {
      return rpc('ensure_pharmacy_patient_profile', { p_client_id: clientId })
    },

    // Only the given baseline fields change (blood group, conditions, surgical history, allergies, notes).
    async updateProfile(clientId, fields) {
      return rpc('update_pharmacy_patient_profile', { p_client_id: clientId, p_profile: fields })
    },
  }
}

export const patientRepository = createPatientRepository()

export {
  createVitalsRepository, createFollowUpRepository, createTreatmentRepository, createMedicationRepository, createChronicRepository,
  createClinicalReportRepository,
  vitalsRepository, followUpRepository, treatmentRepository, medicationRepository, chronicRepository, clinicalReportRepository,
  embeddedPatientNo,
} from './clinicalRecords'
