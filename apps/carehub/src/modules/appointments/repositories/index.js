import { sbFetch } from '../../../services/supabase'
import { pagedQuery } from '../../../lib/pagedQuery'

// ── Appointment repository ────────────────────────────────────────────────────
// A deep module over the `appointments` table. The interface is small
// (getAll/create/update/delete); the implementation owns the PostgREST query
// shape and tenant scoping — every read and write is filtered by business_id so
// one organisation can never touch another's rows.
//
// Its only outside dependency is `request`, a function with sbFetch's shape:
// (path, options) => Promise<rows>. Production binds the real PostgREST-backed
// sbFetch (the default); tests bind an in-memory adapter. That injected
// transport is the seam — one interface, two adapters.
//
// Worth knowing: this table is written by both apps. CareFind books into it
// with `source: 'carefind'`, so rows here did not necessarily originate in
// CareHub — which is exactly why the tenant filter belongs in one place.
export function createAppointmentRepository(request = sbFetch) {
  return {
    // Ordered by date ascending — the page shows a forward-looking schedule,
    // not a newest-first log like the other aggregates.
    // Paged: a single request is capped at 1000 rows by the server, which
    // silently dropped the newest appointments (the list is oldest first).
    async getAll(businessId) {
      return pagedQuery(request, `appointments?business_id=eq.${businessId}&order=date.asc,id.asc&select=*`)
    },

    async create(businessId, appointment) {
      return request('appointments', {
        method: 'POST',
        body: JSON.stringify({ ...appointment, business_id: businessId }),
      })
    },

    // Previously an id-only PATCH in services/supabase.js. Used for Cancel; the
    // database refuses a direct change to confirmed or completed (those go through
    // confirm / complete below).
    async update(appointmentId, businessId, updates) {
      return request(`appointments?id=eq.${appointmentId}&business_id=eq.${businessId}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
        prefer: 'return=minimal',
      })
    },

    // Confirm, Complete and the two manual payment confirmations are database functions: each checks that the booking
    // belongs to the caller's business and that it is in the right state, and answers with one word ('ok', or why not:
    // 'not_pending', 'not_confirmed', 'forbidden', 'hospital', 'not_found', ...). They return that word; they never fall
    // back to a direct PATCH. The old fallbacks wrote columns that did not exist and, had they existed, would have skipped
    // every check in the functions (CODE_AUDIT A108).
    async confirm(appointmentId) {
      return callStep(request, 'confirm_appointment', { p_appointment_id: appointmentId })
    },

    // Completing releases a paid booking's held money to the available balance, once (the database does the release).
    async complete(appointmentId) {
      return callStep(request, 'complete_appointment_and_release', { p_appointment_id: appointmentId })
    },

    // Manual POS/Transfer confirmation: single channel, no split, staff attest.
    async confirmPos(appointmentId, _businessId, posReference) {
      return callStep(request, 'confirm_pos_payment', { p_appointment_id: appointmentId, p_pos_reference: posReference || null })
    },

    async confirmTransfer(appointmentId, _businessId, proofUrl) {
      return callStep(request, 'confirm_transfer_payment', { p_appointment_id: appointmentId, p_proof_url: proofUrl || null })
    },

    async initiatePaystack(appointmentId, businessId) {
      // Proxies to /api/initiate-appointment-payment (service-role Paystack init)
      // The repository seam is PostgREST-only; this helper is for symmetry — the
      // page calls fetch() directly to the Vercel function so the paystack secret stays server-side.
      // Kept here so tests can mock it if needed.
      return request(`rpc/initiate_appointment_paystack`, {
        method: 'POST',
        body: JSON.stringify({ p_appointment_id: appointmentId }),
      })
    },

    // Previously an id-only DELETE with no business filter — the same unscoped
    // class as the PATCHes this rollout keeps finding, but destructive rather
    // than corrective, and the page offers it behind a permission check and a
    // confirm dialog that calls it permanent. Scoped to the tenant here.
    async delete(appointmentId, businessId) {
      return request(`appointments?id=eq.${appointmentId}&business_id=eq.${businessId}`, {
        method: 'DELETE',
        prefer: 'return=minimal',
      })
    },
  }
}

// A step function returns a text word. PostgREST sends a scalar as a JSON string; some adapters wrap it in an array.
async function callStep(request, name, args) {
  const result = await request(`rpc/${name}`, { method: 'POST', body: JSON.stringify(args) })
  const word = Array.isArray(result) ? result[0] : result
  return typeof word === 'string' && word ? word : 'unknown'
}

export const appointmentRepository = createAppointmentRepository()
