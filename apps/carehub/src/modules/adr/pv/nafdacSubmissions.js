import { NAFDAC_CHECKLIST, REGISTER_LABELS, latestSubmission, openChecks, regulatoryStatusInfo } from '@care-ecosystem/shared-pharmacovigilance'
import { QUALIFICATION_LABELS } from '../types'
import { fmtTime } from './ui'

// The words and rules of the NAFDAC submission screens, apart from their markup.

// The cards, in the order they are shown. '' is every report.
export const CARDS = [
  { status: '', label: 'Total received' }, { status: 'submitted', label: 'Submitted' }, { status: 'pending', label: 'Pending' }, { status: 'processing', label: 'Processing' },
  { status: 'failed', label: 'Failed' }, { status: 'requires_attention', label: 'Requires attention' }, { status: 'unconfirmed', label: 'Unconfirmed' }, { status: 'accepted', label: 'Acknowledged' },
]
export const STATUS_OPTIONS = Object.entries(REGISTER_LABELS).map(([value, label]) => ({ value, label }))
export const SERIOUSNESS = { serious: 'Serious', not_serious: 'Not serious', not_established: 'Not established' }
export const statusOf = (status) => ({ label: REGISTER_LABELS[status] || status, tone: regulatoryStatusInfo(status).tone })

// Why an attempt stopped. The worker records these categories, never what the report says.
export const PROBLEMS = {
  mapping: 'An answer has no verified place on NAFDAC’s form', validation: 'The report is not complete enough for NAFDAC’s form', form_changed: 'NAFDAC’s form is not the one that was checked',
  form_not_verified: 'NAFDAC’s form has not been verified yet', form_unavailable: 'NAFDAC’s form was not available', network: 'The connection failed', timeout: 'NAFDAC’s form took too long',
  browser: 'The worker’s browser failed', captcha: 'NAFDAC’s form asked for a person', access_denied: 'NAFDAC’s site refused the worker', rejected_by_form: 'NAFDAC’s form did not accept an answer',
  no_confirmation: 'No confirmation was seen after submitting', worker_lost: 'The worker stopped responding', other: 'Another problem',
}
// The register holds "category: diagnostic"; an attempt holds the category alone.
export const problemText = (problem) => (problem ? PROBLEMS[String(problem).split(':')[0]] || PROBLEMS.other : '')

const STEPS = {
  worker_started: 'Worker started', report_validated: 'Report checked', form_opened: 'NAFDAC’s form opened', fields_populated: 'Fields filled in', validation_performed: 'Form checked',
  submission_attempted: 'Submission attempted', response_detected: 'Response seen',
}
const BY = { platform: 'Platform administrator', integration: 'Worker', reporter: 'Reporter', facility: 'Reporting facility' }

// What happened to a report, oldest first: status and steps only, never patient or reporter details.
export function submissionTimeline(report, events) {
  const received = report.gate_validated_at || report.created_at
  return [
    ...(received ? [{ at: received, label: 'Report received', detail: report.report_number ? `Number given: ${report.report_number}` : '', by: '' }] : []),
    ...(events || []).map((e) => ({ at: e.created_at, by: BY[e.actor_type] || '', detail: e.detail || (e.reference ? `Reference ${e.reference}` : ''),
      label: e.step ? STEPS[e.step] || e.step : e.new_status === 'pending' ? 'Submission queued' : `Now: ${REGISTER_LABELS[e.new_status] || e.new_status}` })),
  ]
}

// What an administrator may do now. The database decides again.
export function submissionActions(submissions, flags) {
  const s = latestSubmission(submissions, 'nafdac_public_ereporting')
  const status = s?.status || 'not_started'
  const checks = openChecks().length
  const automation = !flags?.nafdac_automated_submission_enabled ? 'off' : checks ? 'unverified' : 'on'
  return {
    submission: s, status, automation, checks,
    canQueue: automation === 'on' && !['pending', 'processing', 'unconfirmed', 'submitted', 'accepted'].includes(status),
    canRecord: !['processing', 'submitted', 'accepted'].includes(status),
    canAcknowledge: status === 'submitted',
    canCheck: ['unconfirmed', 'pending', 'failed'].includes(status),
  }
}
export const checklistProgress = () => ({ verified: NAFDAC_CHECKLIST.length - openChecks().length, total: NAFDAC_CHECKLIST.length })

// The register as a file. Medicines, reactions and states: no patient and no reporter details.
export const REGISTER_COLUMNS = [
  { label: 'Report number', key: 'report_number' }, { label: 'Received', get: (r) => (r.received_at || '').slice(0, 10) }, { label: 'Reporter type', get: (r) => QUALIFICATION_LABELS[r.reporter_qualification] || r.reporter_qualification },
  { label: 'Suspected medicines', key: 'medicines' }, { label: 'Reactions', key: 'reactions' }, { label: 'Seriousness', get: (r) => SERIOUSNESS[r.seriousness] },
  { label: 'NAFDAC status', get: (r) => statusOf(r.status).label }, { label: 'NAFDAC reference', key: 'external_reference' }, { label: 'Reference typed by the reporter (not verified)', key: 'reporter_reference' },
  { label: 'Attempts', key: 'attempts' }, { label: 'Last attempt', get: (r) => (r.last_attempt_at ? fmtTime(r.last_attempt_at) : '') }, { label: 'Last problem', get: (r) => problemText(r.last_error) },
]
