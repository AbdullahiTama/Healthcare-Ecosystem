import { sbFetch, sbUpload, sbSignUrl } from '../../../services/supabase'
import { ADR_MODULE_TYPES } from '../types'
import { EVIDENCE_BUCKET, EVIDENCE_LINK_SECONDS, evidencePath, newEvidencePath } from '../evidence'
import { buildIdempotencyKey } from '../routing'
import { isMissingObject } from '../../../lib/dbErrors'

// ── ADR report repository ────────────────────────────────────────────────────
// Owns the adr_reports aggregate: the report row plus its four child tables
// (products, concomitant meds, reactions, evidence photos). The children have
// no business_id of their own — their RLS derives tenancy through the parent
// report — so every child write is scoped by its primary key AND its report_id,
// which mirrors the live "… via parent report" policies the same way the stock
// repository mirrors the batch/warehouse boundary.
//
// Its only outside dependency is `request` (sbFetch's shape) plus `upload` for
// evidence photos (the adr-evidence storage bucket, a separate system reached
// through a different transport). Tests bind an in-memory adapter / a recording
// adapter; production binds the real PostgREST-backed sbFetch and sbUpload.
export function createAdrReportRepository({ request = sbFetch, upload = sbUpload, signUrl = sbSignUrl } = {}) {
  return {
    // ── Report reads ──────────────────────────────────────────────────────────
    async getReports(businessId, filters = {}) {
      let query = 'adr_reports?business_id=eq.' + businessId + '&order=created_at.desc&select=*'
      if (filters.moduleType) query += '&module_type=eq.' + filters.moduleType
      if (filters.status) query += '&status=eq.' + filters.status
      if (filters.search) {
        const q = encodeURIComponent(filters.search)
        query += '&or=(report_number.ilike.*' + q + '*,patient_identifier.ilike.*' + q + '*)'
      }
      if (filters.from) query += '&created_at=gte.' + filters.from
      if (filters.to) query += '&created_at=lte.' + filters.to
      return request(query)
    },

    // Platform-wide list for the admin console. No business filter: row security decides, and only platform admins
    // (is_platform_admin() in can_access_adr_report_row) see every business's and every public report. A business
    // user calling this gets only their own rows. List columns only; the full case is loaded on open.
    async getPlatformReports({ includeDrafts = false, status, source, moduleType, search, from, to, limit = 500 } = {}) {
      let query = 'adr_reports?order=created_at.desc&select=report_id,report_number,status,module_type,report_source,business_id,reporter_facility_name,created_at,updated_at,submission_deadline,follow_up_of_report_id'
      if (status) query += '&status=eq.' + encodeURIComponent(status)
      else if (!includeDrafts) query += '&status=neq.draft'
      if (source) query += '&report_source=eq.' + encodeURIComponent(source)
      if (moduleType) query += '&module_type=eq.' + encodeURIComponent(moduleType)
      if (search) {
        const q = encodeURIComponent(String(search).replace(/[*,()]/g, ' ').trim())
        if (q) query += '&or=(report_number.ilike.*' + q + '*,reporter_facility_name.ilike.*' + q + '*)'
      }
      if (from) query += '&created_at=gte.' + encodeURIComponent(from)
      if (to) query += '&created_at=lte.' + encodeURIComponent(to)
      query += '&limit=' + Math.max(1, Math.min(Number(limit) || 500, 1000))
      return request(query)
    },

    async getReport(reportId) {
      const rows = await request(`adr_reports?report_id=eq.${reportId}&select=*`)
      return (rows && rows[0]) || null
    },

    // Analytics projection (Phase 2, Item 3): report rows joined with the
    // aggregated is_serious flag, via the security_invoker adr_report_analytics
    // view so RLS still scopes what the caller may see.
    async getAnalytics(businessId) {
      return request(`adr_report_analytics?business_id=eq.${businessId}&select=*`)
    },

    // Loads the aggregate in one pass so the form never has to reassemble it.
    async getReportWithDetails(reportId) {
      const report = await this.getReport(reportId)
      if (!report) return null
      const [products, meds, reactions, photos] = await Promise.all([
        this.getProducts(reportId),
        this.getConcomitantMeds(reportId),
        this.getReactions(reportId),
        this.getEvidencePhotos(reportId),
      ])
      return {
        ...report,
        adr_products: products,
        adr_concomitant_meds: meds,
        adr_reactions: reactions,
        adr_evidence_photos: photos,
      }
    },

    // ── Report writes ─────────────────────────────────────────────────────────
    async createReport(businessId, reportData) {
      return request('adr_reports', {
        method: 'POST',
        // The channel is recorded at write time from the known submission
        // path — never inferred later from profession or organisation name.
        body: JSON.stringify({
          ...reportData,
          business_id: businessId,
          report_source: reportData.report_source || 'business_facility',
          origin_channel_detail: reportData.origin_channel_detail || 'carehub-web',
        }),
        prefer: 'return=representation',
      })
    },

    // Scoped by report_id only: adr_reports has business_id, but the report row
    // carries it and RLS checks it — the stock repo scopes by business_id because
    // that table's children hang off business_id; here the child boundary is the
    // report row, and the report row's own boundary is its report_id + RLS.
    async updateReport(reportId, updates) {
      return request(`adr_reports?report_id=eq.${reportId}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
        prefer: 'return=minimal',
      })
    },

    // Server-side submission gate (submit_adr_report RPC, SECURITY INVOKER).
    // Returns { valid, missing } when the gate fails, or
    // { valid: true, report_id, status, submission_deadline } on success.
    async submitReport(reportId) {
      const rows = await request('rpc/submit_adr_report', {
        method: 'POST',
        body: JSON.stringify({ p_report_id: reportId }),
      })
      return Array.isArray(rows) ? rows[0] : rows
    },

    // ── Products ──────────────────────────────────────────────────────────────
    async getProducts(reportId) {
      return request(`adr_report_products?report_id=eq.${reportId}&order=created_at.asc&select=*`)
    },

    async addProduct(reportId, product) {
      return request('adr_report_products', {
        method: 'POST',
        body: JSON.stringify({ ...product, report_id: reportId }),
        prefer: 'return=representation',
      })
    },

    async updateProduct(productId, reportId, updates) {
      return request(`adr_report_products?product_id=eq.${productId}&report_id=eq.${reportId}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
        prefer: 'return=minimal',
      })
    },

    async deleteProduct(productId, reportId) {
      return request(`adr_report_products?product_id=eq.${productId}&report_id=eq.${reportId}`, {
        method: 'DELETE',
        prefer: 'return=minimal',
      })
    },

    // ── Concomitant meds ──────────────────────────────────────────────────────
    async getConcomitantMeds(reportId) {
      return request(`adr_report_concomitant_meds?report_id=eq.${reportId}&order=created_at.asc&select=*`)
    },

    async addConcomitantMed(reportId, med) {
      return request('adr_report_concomitant_meds', {
        method: 'POST',
        body: JSON.stringify({ ...med, report_id: reportId }),
        prefer: 'return=representation',
      })
    },

    async updateConcomitantMed(medId, reportId, updates) {
      return request(`adr_report_concomitant_meds?med_id=eq.${medId}&report_id=eq.${reportId}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
        prefer: 'return=minimal',
      })
    },

    async deleteConcomitantMed(medId, reportId) {
      return request(`adr_report_concomitant_meds?med_id=eq.${medId}&report_id=eq.${reportId}`, {
        method: 'DELETE',
        prefer: 'return=minimal',
      })
    },

    // ── Reactions ─────────────────────────────────────────────────────────────
    async getReactions(reportId) {
      return request(`adr_report_reactions?report_id=eq.${reportId}&order=created_at.asc&select=*`)
    },

    async addReaction(reportId, reaction) {
      return request('adr_report_reactions', {
        method: 'POST',
        body: JSON.stringify({ ...reaction, report_id: reportId }),
        prefer: 'return=representation',
      })
    },

    async updateReaction(reactionId, reportId, updates) {
      return request(`adr_report_reactions?reaction_id=eq.${reactionId}&report_id=eq.${reportId}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
        prefer: 'return=minimal',
      })
    },

    async deleteReaction(reactionId, reportId) {
      return request(`adr_report_reactions?reaction_id=eq.${reactionId}&report_id=eq.${reportId}`, {
        method: 'DELETE',
        prefer: 'return=minimal',
      })
    },

    // ── Evidence photos ───────────────────────────────────────────────────────
    async getEvidencePhotos(reportId) {
      return request(`adr_report_evidence_photos?report_id=eq.${reportId}&order=created_at.asc&select=*`)
    },

    // Uploads a photo or attachment into the report's own folder and returns the name to keep on the report. The bucket
    // is private: the file is opened with signEvidence.
    async uploadEvidence(reportId, file) {
      const path = newEvidencePath(reportId, file)
      await upload(EVIDENCE_BUCKET, path, file, file.type || 'application/octet-stream', 'Attachment upload failed')
      return path
    },

    // A link that expires, for the stored value of a photo or attachment (a name, or an old public address).
    async signEvidence(value) {
      const path = evidencePath(value)
      if (!path) throw new Error('This file is not in the evidence store')
      return signUrl(EVIDENCE_BUCKET, path, EVIDENCE_LINK_SECONDS)
    },

    async addEvidencePhoto(reportId, photoData) {
      return request('adr_report_evidence_photos', {
        method: 'POST',
        body: JSON.stringify({ ...photoData, report_id: reportId }),
        prefer: 'return=representation',
      })
    },

    async deleteEvidencePhoto(photoId, reportId) {
      return request(`adr_report_evidence_photos?photo_id=eq.${photoId}&report_id=eq.${reportId}`, {
        method: 'DELETE',
        prefer: 'return=minimal',
      })
    },

    // ── Product-owner routing (Phase 1, Unified PV) ─────────────────────
    // Per-product responsible-company selections. Reads are scoped by the
    // routes RLS (submitter chain OR verified responsible org); writes go
    // through the idempotent create_adr_product_route RPC, which re-checks
    // report access, product membership and business eligibility server-side.
    async getProductRoutes(reportId) {
      return request(`adr_product_company_routes?report_id=eq.${reportId}&order=created_at.asc&select=*`)
    },

    async createProductRoute({ reportId, productId, kind, businessId = null, candidateName = null, idempotencyKey = null }) {
      const key =
        idempotencyKey ||
        buildIdempotencyKey({ reportId, productId, kind, businessId, candidateName })
      const rows = await request('rpc/create_adr_product_route', {
        method: 'POST',
        body: JSON.stringify({
          p_report_id: reportId,
          p_product_id: productId,
          p_selection_kind: kind,
          p_responsible_business_id: businessId,
          p_candidate_name: candidateName,
          p_idempotency_key: key,
        }),
      })
      return Array.isArray(rows) ? rows[0] : rows
    },

    // Type-ahead for "Company responsible for this medicine/product in your
    // country (if known)". Eligible businesses + approved aliases only; the
    // RPC returns non-confidential columns and never grants access.
    // A company found by name and by alias comes back once per match; it is
    // listed once, as the name match when there is one.
    async searchEligibleCompanies(query, limit = 20) {
      const rows = await request('rpc/search_eligible_product_companies', {
        method: 'POST',
        body: JSON.stringify({ p_query: query ?? null, p_limit: limit ?? 20 }),
      })
      const byId = new Map()
      for (const row of rows || []) {
        const seen = byId.get(row.business_id)
        if (!seen || (seen.matched_alias && !row.matched_alias)) byId.set(row.business_id, row)
      }
      return [...byId.values()]
    },

    // Names of the companies a report's routes point to: { businessId: name }.
    // Read by report, so a saved choice keeps its name however many companies are
    // registered, and after the company stops being selectable. Before
    // carehub_20270449 is applied, names come from the search list as before.
    async getRouteCompanyNames(reportId) {
      let rows
      try {
        rows = await request('rpc/get_adr_route_company_names', { method: 'POST', body: JSON.stringify({ p_report_id: reportId }) })
      } catch (e) {
        if (!isMissingObject(e)) throw e
        rows = await this.searchEligibleCompanies('', 50)
      }
      return Object.fromEntries((rows || []).map((r) => [r.business_id, r.business_name]))
    },

    // ── PV Tracker (Phase 4) ──────────────────────────────────────────
    // Responsible-company reads go through the masked adr_pv_case_view —
    // never the base report row (reporter identity/contact stay masked).
    // Workflow mutates only route columns via RPC; case rows are read-only.
    async getRoutedRoutes(businessId) {
      return request(
        `adr_product_company_routes?responsible_business_id=eq.${businessId}&status=in.(verified,routed)&order=created_at.desc&select=*`
      )
    },

    async getPvCase(reportId) {
      const [view, products, meds, reactions, photos, routes, assessments, followups, events] = await Promise.all([
        request(`adr_pv_case_view?report_id=eq.${reportId}&select=*`),
        this.getProducts(reportId),
        this.getConcomitantMeds(reportId),
        this.getReactions(reportId),
        this.getEvidencePhotos(reportId),
        this.getProductRoutes(reportId),
        request(`adr_route_assessments?report_id=eq.${reportId}&order=created_at.asc&select=*`),
        request(`adr_followup_requests?report_id=eq.${reportId}&order=created_at.asc&select=*`),
        this.getReportEvents(reportId),
      ])
      const kase = Array.isArray(view) ? view[0] : view
      if (!kase) return null
      return {
        ...kase,
        adr_products: products,
        adr_concomitant_meds: meds,
        adr_reactions: reactions,
        adr_evidence_photos: photos,
        routes,
        assessments,
        followups,
        events,
      }
    },

    async updateRouteWorkflow(routeId, status, note = null) {
      const rows = await request('rpc/update_adr_route_workflow', {
        method: 'POST',
        body: JSON.stringify({ p_route_id: routeId, p_status: status, p_note: note }),
      })
      return Array.isArray(rows) ? rows[0] : rows
    },

    async requestRouteFollowup(routeId, message, idempotencyKey = null) {
      const rows = await request('rpc/request_adr_followup', {
        method: 'POST',
        body: JSON.stringify({ p_route_id: routeId, p_message: message, p_idempotency_key: idempotencyKey }),
      })
      return Array.isArray(rows) ? rows[0] : rows
    },

    // Author identity is stamped server-side (trigger); the client sends only
    // the content, never the author.
    async addRouteAssessment({ routeId, reportId, assessment, actionTaken = null }) {
      return request('adr_route_assessments', {
        method: 'POST',
        body: JSON.stringify({ route_id: routeId, report_id: reportId, assessment, action_taken: actionTaken }),
        prefer: 'return=representation',
      })
    },

    // Admin-only audited source correction (correct_adr_report_source RPC).
    // Never inferred, never silent: requires a recorded reason server-side.
    async correctReportSource(reportId, source, reason) {
      const rows = await request('rpc/correct_adr_report_source', {
        method: 'POST',
        body: JSON.stringify({ p_report_id: reportId, p_source: source, p_reason: reason }),
      })
      return Array.isArray(rows) ? rows[0] : rows
    },

    // Cross-tenant party notifications (gap 7). The DEFINER RPC resolves
    // recipients from verified relationships; direct client inserts would
    // fail RLS outside the writer's own business. Best-effort at call sites.
    async notifyAdrParty({ reportId, kind, title, body = null, link = null }) {
      const rows = await request('rpc/notify_adr_party', {
        method: 'POST',
        body: JSON.stringify({ p_report_id: reportId, p_kind: kind, p_title: title, p_body: body, p_link: link }),
      })
      return Array.isArray(rows) ? rows[0] : rows
    },

    // ── Reviewer routing queue (platform reviewers only) ──────────────────
    // Every RPC re-checks is_platform_admin() server-side; an empty queue for
    // a non-reviewer is the database's answer, not a client filter.
    async getRouteReviewQueue(state = 'open') {
      const rows = await request('rpc/list_adr_route_review_queue', {
        method: 'POST',
        body: JSON.stringify({ p_state: state }),
      })
      return rows || []
    },

    // action: 'approve' | 'redirect' | 'hold'. A reason is mandatory; redirect
    // also needs the registered company to route to.
    async reviewRoute({ routeId, action, reason, businessId = null }) {
      const rows = await request('rpc/review_adr_product_route', {
        method: 'POST',
        body: JSON.stringify({ p_route_id: routeId, p_action: action, p_reason: reason, p_business_id: businessId }),
      })
      return Array.isArray(rows) ? rows[0] : rows
    },

    async getNotificationFailures() {
      const rows = await request('rpc/list_adr_notification_failures', { method: 'POST', body: '{}' })
      return rows || []
    },

    async retryRouteNotification(routeId) {
      const rows = await request('rpc/retry_adr_route_notification', {
        method: 'POST',
        body: JSON.stringify({ p_route_id: routeId }),
      })
      return Array.isArray(rows) ? rows[0] : rows
    },

    // ── Delivery status (carehub_20270422) ───────────────────────────────
    // Each route's delivery read from the alert log, answered only to people who
    // may open the report: { available, byRoute: { routeId: { delivery, sent,
    // failed, attempts, last_attempt_at, contact_provided } } }. `available:
    // false` until the migration is applied; the screen then claims only what the
    // route status proves.
    async getRouteDelivery(reportId) {
      try {
        const rows = await request('rpc/get_adr_route_delivery', { method: 'POST', body: JSON.stringify({ p_report_id: reportId }) })
        return { available: true, byRoute: Object.fromEntries((rows || []).map((r) => [r.route_id, r])) }
      } catch (e) {
        if (isMissingObject(e)) return { available: false, byRoute: {} }
        throw e
      }
    },

    // The optional contact for a company entered by hand (empty removes it).
    // Read by platform reviewers only; CareHub sends nothing to it.
    async setCandidateContact(routeId, email) {
      const rows = await request('rpc/set_adr_route_candidate_contact', {
        method: 'POST',
        body: JSON.stringify({ p_route_id: routeId, p_email: email || null }),
      })
      return Array.isArray(rows) ? rows[0] : rows
    },

    // Reviewers: routed cases with no alert written (failed or never attempted).
    // `available: false` before carehub_20270422: the screen falls back to the
    // failed-alert list.
    async getDeliveryIssues() {
      try {
        const rows = await request('rpc/list_adr_route_delivery_issues', { method: 'POST', body: '{}' })
        return { available: true, rows: rows || [] }
      } catch (e) {
        if (isMissingObject(e)) return { available: false, rows: [] }
        throw e
      }
    },

    // Reviewers: contacts given for companies entered by hand, by route.
    async getCandidateContacts() {
      try {
        const rows = await request('rpc/list_adr_candidate_contacts', { method: 'POST', body: '{}' })
        return Object.fromEntries((rows || []).map((r) => [r.route_id, r.contact_email]))
      } catch (e) {
        if (isMissingObject(e)) return {}
        throw e
      }
    },

    // Admin-owned versioned deadline intervals (Phase 8). Reads are
    // authenticated-wide; the row carries its own unverified/verified notes.
    async getActiveDeadlineRule() {
      const rows = await request(
        'adr_deadline_rules?is_active=eq.true&order=effective_from.desc&limit=1&select=*'
      )
      return Array.isArray(rows) ? rows[0] || null : rows
    },

    // ── Follow-up ─────────────────────────────────────────────────────────────
    async createFollowUp({ businessId, moduleType, followUpOfReportId, createdByUserId, followUpVersionNumber }) {
      return request('adr_reports', {
        method: 'POST',
        body: JSON.stringify({
          business_id: businessId,
          module_type: moduleType,
          status: 'draft',
          follow_up_of_report_id: followUpOfReportId,
          created_by_user_id: createdByUserId || null,
          follow_up_version_number: followUpVersionNumber || null,
          // Same recorded channel as the originating Hub flow (see createReport).
          report_source: 'business_facility',
          origin_channel_detail: 'carehub-web',
        }),
        prefer: 'return=representation',
      })
    },

    // ── Audit trail (Phase 2, Item 5) ─────────────────────────────────────────
    // Lifecycle events (created / status_changed) are written server-side by the
    // trigger on adr_reports; reads are scoped through the same can_access_adr_report
    // RLS the report itself uses, so a reporter sees only their own timeline.
    async getReportEvents(reportId) {
      return request(`adr_report_events?report_id=eq.${reportId}&order=created_at.asc&select=*`)
    },

    // App-initiated events (exported / note) go through the adr_log_event RPC,
    // which is SECURITY DEFINER and re-checks report visibility before writing —
    // the events table deliberately has no client INSERT policy (append-only).
    async logEvent(reportId, eventType, metadata = {}) {
      return request('rpc/adr_log_event', {
        method: 'POST',
        body: JSON.stringify({ p_report_id: reportId, p_event_type: eventType, p_metadata: metadata }),
      })
    },
  }
}

export const adrReportRepository = createAdrReportRepository()

// Maps a CareHub business_type to the ADR module type that drives presentation.
// Enterprise businesses (manufacturer_importer / wholesale) report as `industry` —
// previously the fallback collapsed them to community_pharmacy. The signup
// taxonomy reports as the clinical (clinic, laboratory) or cosmetic (aesthetic,
// spa, haircare, cosmetics) presentation. This is the single business_type →
// module_type map: AdrNav and formEngine consume it rather than duplicating it.
export function getModuleTypeFromBusinessType(businessType) {
  const typeMap = {
    pharmacy: ADR_MODULE_TYPES.COMMUNITY_PHARMACY,
    hospital: ADR_MODULE_TYPES.HOSPITAL,
    industry: ADR_MODULE_TYPES.INDUSTRY,
    manufacturer_importer: ADR_MODULE_TYPES.INDUSTRY,
    wholesale: ADR_MODULE_TYPES.INDUSTRY,
    skincare: ADR_MODULE_TYPES.SKINCARE,
    clinic: ADR_MODULE_TYPES.HOSPITAL,
    laboratory: ADR_MODULE_TYPES.HOSPITAL,
    aesthetic: ADR_MODULE_TYPES.SKINCARE,
    spa: ADR_MODULE_TYPES.SKINCARE,
    haircare: ADR_MODULE_TYPES.SKINCARE,
    cosmetics: ADR_MODULE_TYPES.SKINCARE,
  }
  return typeMap[businessType] || ADR_MODULE_TYPES.COMMUNITY_PHARMACY
}