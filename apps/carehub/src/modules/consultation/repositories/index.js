import { sbFetch } from '../../../services/supabase'
import { pagedQuery } from '../../../lib/pagedQuery'

// ── Consultation repository ──────────────────────────────────────────────────
// A deep module over the `consultation_forms` table — the shared skincare &
// pharmacy consultation store.  Discriminated by `consultation_type`; the
// hospital module owns a separate `consultations` table (patient_id-linked) so
// the two workflows never share a table.
//
// Lifecycle (carehub_20270307): a consultation is a `draft` while it is being
// written (saved progressively, visible only to its author) and `signed` once
// completed (fixed; changed only by amendments). History reads ask for signed
// consultations only; drafts are read through listMyDrafts / getById.
//
// Server-side filters mirror the shapes the UI already emits:
//   clientId, type, query, from, to
// `query` matches the client-name snapshot via ilike.
//
// Two collaborators are injected so the aggregate is the test surface:
//   clientRepository — for per-client history reads (getByClient delegates to
//                      its getConsultations method).
//   saleRepository   — only needed by PharmacyForm when creating a linked
//                      dispense sale; injected here so the form constructor
//                      stays thin.
//
// Production binds the real PostgREST-backed sbFetch (the default) and the
// real client/sale singletons; tests bind in-memory adapters.
export function createConsultationRepository({
  request = sbFetch,
  clientRepository,
  saleRepository,
} = {}) {
  const rpc = (name, args) => request('rpc/' + name, { method: 'POST', body: JSON.stringify(args) })

  return {
    // Completed consultations of the business. Paged: a single request is capped at 1000 rows by the server, which
    // silently dropped the rest.
    async getAll(businessId, filters = {}) {
      let query = `consultation_forms?business_id=eq.${businessId}&status=eq.signed&order=consultation_date.desc,id.asc&select=*`
      if (filters.clientId) query += `&client_id=eq.${filters.clientId}`
      if (filters.type) query += `&consultation_type=eq.${filters.type}`
      // A pharmacy consultation type (data.type_of_consultation.selected contains it).
      if (filters.service) query += `&data->type_of_consultation->selected=cs.${encodeURIComponent(JSON.stringify([String(filters.service)]))}`
      if (filters.query) query += `&client_name=ilike.*${encodeURIComponent(filters.query)}*`
      if (filters.from) query += `&consultation_date=gte.${filters.from}`
      if (filters.to) query += `&consultation_date=lte.${filters.to}`
      return pagedQuery(request, query)
    },

    // Per-client consultations — delegates to the client repository's history
    // read, which scopes by both client_id and business_id.
    async getByClient(clientId, businessId) {
      if (clientRepository) {
        return clientRepository.getConsultations(clientId, businessId)
      }
      // Fallback: direct query scoped by client_id alone (legacy shape).
      // Used only when no client repository is injected — tests can verify
      // both paths.
      return request(`consultation_forms?client_id=eq.${clientId}&status=eq.signed&order=consultation_date.desc&select=*`)
    },

    // The product ids recommended on the client's latest completed consultation, for the till's 'recommended' tag
    // (consultation_recommended_product_ids). Any member of the business may read them; the record itself is for the
    // owner and Clinical Care roles (carehub_20270317, CODE_AUDIT A106).
    async getRecommendedProductIds(clientId) {
      const ids = await rpc('consultation_recommended_product_ids', { p_client_id: clientId })
      return Array.isArray(ids) ? ids.filter((id) => id !== null && id !== undefined).map(String) : []
    },

    // Latest completed consultation for a client (the whole record, so clinical staff only at a pharmacy). Returns the
    // most recent row or null.
    async getLatest(clientId, businessId) {
      const data = await this.getByClient(clientId, businessId)
      return Array.isArray(data) && data.length ? data[0] : null
    },

    // A patient's clinical record: their completed consultations and the caller's own drafts for them (the
    // database shows a draft to its author only).
    async getPatientConsultations(clientId, businessId) {
      return pagedQuery(request, `consultation_forms?client_id=eq.${clientId}&business_id=eq.${businessId}&order=consultation_date.desc,created_at.desc,id.asc&select=*`)
    },

    async getById(id) {
      const rows = await request(`consultation_forms?id=eq.${id}&select=*`)
      return Array.isArray(rows) && rows.length ? rows[0] : null
    },

    // The caller's drafts (the database returns only their own). Signatures stay out of the list.
    async listMyDrafts(businessId) {
      return request(`consultation_forms?business_id=eq.${businessId}&status=eq.draft&order=updated_at.desc&select=id,client_id,client_name,consultation_date,consultation_type,revision,updated_at,types:data->type_of_consultation`)
    },

    // Creates the draft with the id the app chose, or updates it. baseRevision: the revision the app last saw
    // (0 for a new draft); null overwrites deliberately ("keep my version"). Returns { id, revision, ... }.
    async saveDraft({ id, businessId, clientId, consultation_date, consultation_type, provider_name, recommended_products, data, baseRevision }) {
      return rpc('save_consultation_draft', {
        p_id: id, p_business_id: businessId, p_client_id: clientId, p_consultation_date: consultation_date || null,
        p_consultation_type: consultation_type || 'pharmacy', p_provider_name: provider_name || '',
        p_recommended_products: recommended_products || [], p_data: data || {},
        p_base_revision: baseRevision === null ? null : (baseRevision ?? 0),
      })
    },

    // Completes the author's draft at the revision on screen; links the dispense sale if there is one.
    async sign(id, revision, saleId = null) {
      return rpc('sign_consultation_form', { p_id: id, p_revision: revision, p_sale_id: saleId })
    },

    // Discards the caller's own draft. Throws when nothing was removed (already gone, or not theirs).
    async discardDraft(id) {
      const rows = await request(`consultation_forms?id=eq.${id}&status=eq.draft`, { method: 'DELETE', prefer: 'return=representation' })
      if (!Array.isArray(rows) || rows.length === 0) throw new Error('CONSULT_NOT_FOUND: that consultation draft was not found')
      return rows[0]
    },

    // kind: 'addendum' | 'correction' (a correction needs a reason).
    async amend(id, kind, body, reason = '') {
      return rpc('amend_consultation_form', { p_id: id, p_kind: kind, p_body: body, p_reason: reason || '' })
    },

    async getAmendments(consultationIds = []) {
      const ids = [...new Set(consultationIds.filter(Boolean))]
      if (!ids.length) return []
      return request(`consultation_form_amendments?consultation_id=in.(${ids.join(',')})&order=created_at.asc,id.asc&select=*`)
    },

    // Legacy write path, kept for the skincare form: a plain insert is a completed form (the database stamps the
    // signer from the account).
    async create(data) {
      return request('consultation_forms', { method: 'POST', body: JSON.stringify(data) })
    },
  }
}

export const consultationRepository = createConsultationRepository()
