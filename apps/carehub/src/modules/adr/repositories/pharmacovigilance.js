import { sbFetch } from '../../../services/supabase'
import { isMissingObject } from '../../../lib/dbErrors'
import { readPvFlags } from '@care-ecosystem/shared-pharmacovigilance'

// Regulatory submissions, case versions and pharmacovigilance review (carehub_20270451 to 453).
// The database decides who may do what: every call is a function that checks the caller again. A read answers null when
// its function is not there yet, so a screen can say so (or stay as it was) instead of failing.
export function createPvRepository({ request = sbFetch } = {}) {
  const rpc = (name, params = {}) => request(`rpc/${name}`, { method: 'POST', body: JSON.stringify(params) })
  const read = async (name, params) => {
    try { return await rpc(name, params) } catch (e) {
      if (isMissingObject(e)) return null
      throw e
    }
  }
  // Asked first, because a call to a function that is not there is slow for everyone on this database (CODE_AUDIT A179):
  // get_pv_feature_flags names the new switch once carehub_20270460 is applied.
  let queueInstalled = false
  const readQueue = async (name, params) => {
    if (!queueInstalled) queueInstalled = 'nafdac_automated_submission_enabled' in ((await read('get_pv_feature_flags')) || {})
    return queueInstalled ? read(name, params) : null
  }
  return {
    // null: not deployed. A flag that is absent reads as off.
    getFlags: async () => { const raw = await read('get_pv_feature_flags'); return raw && readPvFlags(raw) },

    getRegulatoryStatus: (reportIds) => read('get_adr_regulatory_status', { p_report_ids: reportIds }),
    openHandoff: (reportId, destination) => rpc('open_adr_regulatory_handoff', { p_report_id: reportId, p_destination: destination }),
    confirmSubmission: (submissionId, reference) => rpc('confirm_adr_regulatory_submission', { p_submission_id: submissionId, p_reference: reference || null }),
    requestRegulatoryFollowUp: (submissionId, reason) => rpc('request_adr_regulatory_follow_up', { p_submission_id: submissionId, p_reason: reason }),

    // Platform administrators only (carehub_20270460). The worker's own functions are not callable from a browser.
    listSubmissions: ({ status, search, qualification, seriousness, medicine, from, to, sort = 'received', desc = true, limit = 25, offset = 0 } = {}) => readQueue('list_adr_submissions', {
      p_status: status || null, p_search: search || null, p_qualification: qualification || null, p_seriousness: seriousness || null, p_medicine: medicine || null,
      p_from: from || null, p_to: to || null, p_sort: sort, p_desc: desc, p_limit: limit, p_offset: offset,
    }),
    getSubmissionHistory: (reportId) => readQueue('get_adr_submission_history', { p_report_id: reportId }),
    queueSubmission: (reportId, reason) => rpc('queue_adr_submission', { p_report_id: reportId, p_reason: reason || null }),
    recordSubmissionCheck: (submissionId, note) => rpc('record_adr_submission_check', { p_submission_id: submissionId, p_note: note }),
    recordSubmissionResult: ({ reportId, result, reference, evidence, occurredAt }) => rpc('record_adr_submission_result', {
      p_report_id: reportId, p_result: result, p_reference: reference || null, p_evidence: evidence, p_occurred_at: occurredAt,
    }),

    startFollowUp: (reportId, kind, reason) => rpc('start_adr_follow_up', { p_report_id: reportId, p_kind: kind, p_reason: reason || null }),
    getCaseHistory: (reportId) => read('get_adr_case_history', { p_report_id: reportId }),

    // businessId: the reviewing company, or null for the platform.
    getCaseFacts: (businessId = null) => read('list_adr_pv_case_facts', { p_business_id: businessId }),
    findDuplicates: (reportId, businessId = null) => read('find_adr_duplicate_candidates', { p_report_id: reportId, p_business_id: businessId }),
    reviewDuplicate: ({ reportId, otherReportId, decision, reason, primaryReportId = null, businessId = null }) => rpc('review_adr_duplicate', {
      p_report_id: reportId, p_other_report_id: otherReportId, p_decision: decision, p_reason: reason, p_primary_report_id: primaryReportId, p_business_id: businessId,
    }),
    getCaseReviews: (reportId, businessId = null) => read('get_adr_case_reviews', { p_report_id: reportId, p_business_id: businessId }),
    recordCaseReview: ({ reportId, action, note, remindOn = null, businessId = null }) => rpc('record_adr_case_review', {
      p_report_id: reportId, p_action: action, p_note: note, p_remind_on: remindOn || null, p_business_id: businessId,
    }),

    // Whether products can hold active ingredients, strength, dosage form and country (columns of carehub_20270453).
    supportsProductDetails: () => request('adr_report_products?select=active_ingredients&limit=1').then(() => true, () => false),

    getTerminologyStatus: () => read('get_adr_terminology_status'),
    searchTerms: (dictionary, query) => rpc('search_adr_terms', { p_dictionary: dictionary, p_query: query }),
    codeTerm: ({ target, rowId, dictionary, code }) => rpc('code_adr_term', { p_target: target, p_row_id: rowId, p_dictionary: dictionary, p_code: code }),
    getCodings: (reportId) => read('get_adr_term_codings', { p_report_id: reportId }),
  }
}

export const pvRepository = createPvRepository()
