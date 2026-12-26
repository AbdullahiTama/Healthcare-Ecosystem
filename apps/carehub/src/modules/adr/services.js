import { ADR_MODULE_TYPES, REPORT_STATUS } from './types'
import { adrReportRepository, getModuleTypeFromBusinessType } from './repositories'
import { validateRouteInput, contactEmailProblem } from './routing'
import { isMissingObject } from '../../lib/dbErrors'

// Data access lives in ./repositories — these named exports keep the older
// callers (AdrReportsList, Reports) working without changing their import path.
// The repository is the single source of truth for query shape and tenant
// scoping; this module only re-exports it and holds the pure helpers below.
export const createAdrReport = (reportData) => {
  // Back-compat: the previous signature took reportData WITH business_id baked
  // in. The repository stamps business_id itself, so pull it out here.
  const { business_id, ...rest } = reportData || {}
  return adrReportRepository.createReport(business_id, rest)
}

export const getAdrReports = (businessId, filters = {}) =>
  adrReportRepository.getReports(businessId, filters)

export const getAdrReport = async (reportId) => adrReportRepository.getReport(reportId)

export const updateAdrReport = (reportId, data) =>
  adrReportRepository.updateReport(reportId, data)

export const submitAdrReport = (reportId) => adrReportRepository.submitReport(reportId)

export const createAdrProduct = (productData) => {
  const { report_id, ...rest } = productData || {}
  return adrReportRepository.addProduct(report_id, rest)
}

export const getAdrProducts = (reportId) => adrReportRepository.getProducts(reportId)

export const updateAdrProduct = (productId, data) => {
  const { report_id, ...rest } = data || {}
  return adrReportRepository.updateProduct(productId, report_id, rest)
}

export const deleteAdrProduct = (productId, reportId) =>
  adrReportRepository.deleteProduct(productId, reportId)

export const createAdrConcomitantMeds = (medsData) => {
  const { report_id, ...rest } = medsData || {}
  return adrReportRepository.addConcomitantMed(report_id, rest)
}

export const getAdrConcomitantMeds = (reportId) =>
  adrReportRepository.getConcomitantMeds(reportId)

export const createAdrReaction = (reactionData) => {
  const { report_id, ...rest } = reactionData || {}
  return adrReportRepository.addReaction(report_id, rest)
}

export const getAdrReactions = (reportId) => adrReportRepository.getReactions(reportId)

export const updateAdrReaction = (reactionId, data) => {
  const { report_id, ...rest } = data || {}
  return adrReportRepository.updateReaction(reactionId, report_id, rest)
}

export const uploadAdrPhoto = (bucket, path, file, contentType) =>
  adrReportRepository.uploadEvidencePhoto(file)

export const createAdrEvidencePhoto = (photoData) => {
  const { report_id, ...rest } = photoData || {}
  return adrReportRepository.addEvidencePhoto(report_id, rest)
}

// Saves a product's company selection: checked, then created (on a draft the server
// replaces the product's earlier pending selection, carehub_20270130), then, for a
// company entered by hand, its optional contact for the reviewer (carehub_20270422).
// A contact is sent only when one is typed: it is never read back, so an empty field
// keeps the one given before. Returns { ok: false, error } when nothing was saved, or
// { ok: true, created, message, type } with the toast to show; type 'warning' when the
// selection was saved but its contact was not.
export async function saveCompanySelection({ repository = adrReportRepository, reportId, productId, selection }) {
  const businessId = selection.kind === 'verified' ? selection.businessId || null : null
  const candidateName = selection.kind === 'unverified_candidate' ? selection.candidateName || null : null
  const check = validateRouteInput({ reportId, productId, kind: selection.kind, businessId, candidateName })
  if (!check.ok) return { ok: false, error: check.error || 'Invalid company selection' }
  const email = selection.kind === 'unverified_candidate' ? String(selection.candidateEmail || '').trim() : ''
  const contactProblem = contactEmailProblem(email)
  if (contactProblem) return { ok: false, error: contactProblem }

  let created
  try {
    created = await repository.createProductRoute({ reportId, productId, kind: selection.kind, businessId, candidateName })
  } catch (e) {
    console.warn('[adr] company selection not saved', e?.message || e)
    return { ok: false, error: 'Could not save the company selection. Check the values and try again' }
  }

  let contactNote = ''
  if (email && created?.route_id) {
    try {
      await repository.setCandidateContact(created.route_id, email)
    } catch (e) {
      console.warn('[adr] contact not saved', e?.message || e)
      contactNote = isMissingObject(e) ? ' The contact e-mail is not kept yet on this system.' : ' The contact e-mail could not be saved; try again.'
    }
  }
  const message = selection.kind === 'verified' && created?.status === 'pending'
    ? `Company saved. The report goes to ${selection.businessName || 'this company'} when you submit it`
    : selection.kind === 'unverified_candidate'
      ? `Company saved. A CareHub reviewer confirms the company before anyone receives the report.${contactNote}`
      : 'Company selection saved'
  return { ok: true, created, message, type: contactNote ? 'warning' : 'success' }
}

export const getAdrEvidencePhotos = (reportId) =>
  adrReportRepository.getEvidencePhotos(reportId)

// ── Deadline calculation (pure) ───────────────────────────────────────────────
// Section 6 rule table. `reactionExpected` is the report row's boolean
// `reaction_expected`; `newSafetySignal` is the industry `new_safety_signal`.
// Phase 8: the brief numbers below are UNVERIFIED vs current NAFDAC rules.
// They survive only as DEFAULT_BRIEF_RULE (labeled) for draft projections;
// submitted deadlines come from the versioned adr_deadline_rules table via
// adr_compute_deadline, and calculateDeadlineWithRule lets callers compute
// against any explicit rule set.
export const DEFAULT_BRIEF_RULE = {
  serious_unexpected_hours: 72,
  serious_expected_days: 15,
  non_serious_unexpected_days: 15,
  non_serious_expected_days: 90,
  safety_signal_days: 3,
  __unverified: true,
}

export function calculateDeadlineWithRule(reportCreatedAt, isSerious, reactionExpected, newSafetySignal, rule) {
  const from = new Date(reportCreatedAt).getTime()
  const HOUR = 60 * 60 * 1000
  const DAY = 24 * HOUR
  const r = rule || DEFAULT_BRIEF_RULE

  if (newSafetySignal) return new Date(from + r.safety_signal_days * DAY)
  if (isSerious && !reactionExpected) return new Date(from + r.serious_unexpected_hours * HOUR)
  if (isSerious && reactionExpected) return new Date(from + r.serious_expected_days * DAY)
  if (!isSerious && !reactionExpected) return new Date(from + r.non_serious_unexpected_days * DAY)
  return new Date(from + r.non_serious_expected_days * DAY)
}
export function calculateDeadline(reportCreatedAt, isSerious, reactionExpected, newSafetySignal) {
  return calculateDeadlineWithRule(reportCreatedAt, isSerious, reactionExpected, newSafetySignal, DEFAULT_BRIEF_RULE)
}

// Read-computed status: on_track / due_soon / overdue.
// Uses the percentage of the reporting window remaining (Section 4.3 industry
// thresholds applied uniformly): green > 50% remaining, amber 20–50%, red
// < 20% or overdue.
export function getDeadlineStatus(deadline, createdAt) {
  const now = new Date().getTime()
  const deadlineMs = new Date(deadline).getTime()
  const createdMs = new Date(createdAt).getTime()

  if (deadlineMs - now <= 0) return 'overdue'

  const windowMs = deadlineMs - createdMs
  if (windowMs <= 0) return 'overdue'

  const remaining = (deadlineMs - now) / windowMs
  if (remaining < 0.2) return 'overdue'
  if (remaining < 0.5) return 'due_soon'
  return 'on_track'
}

// Status validation helpers
export function isValidStatus(status) {
  return Object.values(REPORT_STATUS).includes(status)
}

export function isDraftStatus(status) {
  return status === REPORT_STATUS.DRAFT
}

export function isSubmittedStatus(status) {
  return status === REPORT_STATUS.SUBMITTED
}

export { getModuleTypeFromBusinessType }
export { ADR_MODULE_TYPES }