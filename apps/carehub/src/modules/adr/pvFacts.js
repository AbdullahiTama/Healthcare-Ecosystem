import { assessSeriousness, latestSubmission, regulatoryStatusInfo } from '@care-ecosystem/shared-pharmacovigilance'
import { SMALL_GROUP_THRESHOLD } from './analytics'

// The review queues and figures of the PV workspace, worked out from one list (list_adr_pv_case_facts), so a queue, its
// count and the figures cannot disagree. A case is its first report with what its newest submitted version says.

const DAY = 86400000
const days = (from, to) => (from && to ? (new Date(to) - new Date(from)) / DAY : null)
const localDay = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)

export function readCaseFact(f) {
  return { ...f, serious: assessSeriousness(f.reactions).serious, regulatoryStatus: latestSubmission((f.regulatory || []).map((r) => ({ ...r, submission_version: r.version, updated_at: r.acknowledged_at || r.transmitted_at || r.handoff_opened_at })))?.status || 'not_started' }
}

const openQuestion = (f) => (f.questions || []).some((q) => q.open)

// Order matters: this is the order the filters are shown in.
export const QUEUES = [
  { id: 'all', label: 'All cases', test: () => true },
  { id: 'new', label: 'New', hint: 'Submitted in the last 7 days.', test: (f, now) => days(f.submitted_at || f.created_at, now) <= 7 },
  { id: 'serious_review', label: 'Serious events to review', hint: 'Serious, or seriousness not established, and not reviewed yet.', test: (f) => f.serious !== false && !f.first_review_at },
  { id: 'awaiting_review', label: 'Awaiting PV review', test: (f) => !f.first_review_at },
  { id: 'reminders', label: 'Reminders due', test: (f, now) => !!f.review?.remind_on && f.review.remind_on <= localDay(now) },
  { id: 'serious', label: 'Potentially serious', hint: 'At least one seriousness criterion was reported.', test: (f) => f.serious === true },
  { id: 'incomplete', label: 'Incomplete', hint: 'Required information is missing.', test: (f) => (f.missing || []).length > 0 },
  { id: 'follow_up', label: 'Follow-up required', test: (f) => f.status === 'follow_up_required' || f.regulatoryStatus === 'follow_up_required' || openQuestion(f) },
  { id: 'duplicates', label: 'Possible duplicates', test: (f) => f.duplicates > 0 },
  { id: 'unmatched', label: 'Unmatched companies', platformOnly: true, hint: 'No registered company is identified for a medicine.', test: (f) => (f.routes?.unmatched || 0) > 0 },
  { id: 'not_reported', label: 'Not yet externally reported', hint: 'No NAFDAC channel was opened from CareFindHub.', test: (f) => f.regulatoryStatus === 'not_started' },
  { id: 'rejected', label: 'Submission rejected', test: (f) => f.regulatoryStatus === 'rejected' },
  { id: 'verified', label: 'Submitted or accepted (verified)', test: (f) => ['submitted', 'accepted'].includes(f.regulatoryStatus) },
]

export function queueCases(facts, id, now = new Date()) {
  const q = QUEUES.find((x) => x.id === id) || QUEUES[0]
  return (facts || []).filter((f) => q.test(f, now))
}

const tally = (values) => Object.entries(values.reduce((m, v) => { const k = v || 'Not recorded'; m[k] = (m[k] || 0) + 1; return m }, {})).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
const average = (list) => { const v = list.filter((x) => x !== null && x >= 0); return v.length ? { value: v.reduce((a, b) => a + b, 0) / v.length, n: v.length } : null }
const once = (list) => [...new Set((list || []).map((x) => String(x || '').trim()).filter(Boolean))]

// The last twelve months with a report, oldest first. A report belongs to the month it was submitted in.
const byMonth = (list) => {
  const months = Object.entries(list.reduce((m, f) => { const k = String(f.submitted_at || f.created_at || '').slice(0, 7); if (k) m[k] = (m[k] || 0) + 1; return m }, {}))
  return months.sort((a, b) => a[0].localeCompare(b[0])).slice(-12)
}

// Counts of reports, never of patients at risk. A case a reviewer confirmed as a duplicate is counted with its primary.
export function pvFigures(facts, { suppressSmall = false } = {}) {
  const all = facts || []
  const list = all.filter((f) => !f.primary_report_id)
  const count = (test) => list.filter(test).length
  const regs = list.flatMap((f) => (f.regulatory || []).map((r) => ({ ...r, sentAgain: f.regulatory.some((o) => o.destination === r.destination && o.version > r.version) })))
  const answered = regs.filter((r) => r.acknowledged_at || r.transmitted_at)
  const rejected = regs.filter((r) => r.status === 'rejected')
  // A group small enough to point at someone keeps its name and loses its number.
  const group = (rows, most = 10) => rows.slice(0, most).map(([label, n]) => ({ label, count: suppressSmall && n < SMALL_GROUP_THRESHOLD ? null : n }))
  // What came of the reports CareFindHub tried to submit, or an administrator recorded as submitted.
  const at = (...states) => count((f) => states.includes(f.regulatoryStatus))
  const confirmed = at('submitted', 'accepted')
  const notConfirmed = at('failed', 'requires_attention', 'unconfirmed')
  return {
    confirmed, notConfirmed, waiting: at('pending', 'processing'),
    confirmedRate: confirmed + notConfirmed ? { value: confirmed / (confirmed + notConfirmed), n: confirmed + notConfirmed } : null,
    total: list.length,
    duplicatesLeftOut: all.length - list.length,
    serious: count((f) => f.serious === true),
    notSerious: count((f) => f.serious === false),
    notEstablished: count((f) => f.serious === null),
    followUpRequired: count(QUEUES.find((q) => q.id === 'follow_up').test),
    incomplete: count((f) => (f.missing || []).length > 0),
    possibleDuplicates: count((f) => f.duplicates > 0),
    routed: count((f) => (f.routes?.routed || 0) > 0),
    handoffOpened: count((f) => (f.regulatory || []).some((r) => r.handoff_opened_at)),
    acknowledged: count((f) => (f.regulatory || []).some((r) => r.acknowledged_at && r.status !== 'rejected')),
    daysToReview: average(list.map((f) => days(f.submitted_at || f.created_at, f.first_review_at))),
    daysToFollowUp: average(list.flatMap((f) => (f.questions || []).map((q) => days(q.asked_at, q.answered_at)))),
    rejectionRate: answered.length ? { value: rejected.length / answered.length, n: answered.length } : null,
    resubmissionRate: rejected.length ? { value: rejected.filter((r) => r.sentAgain).length / rejected.length, n: rejected.length } : null,
    bySource: group(tally(list.map((f) => f.report_source))),
    byQualification: group(tally(list.map((f) => f.reporter_qualification))),
    byFacility: list.some((f) => f.facility) ? group(tally(list.map((f) => f.facility))) : [],
    byMedicine: group(tally(list.flatMap((f) => once(f.products)))),
    byMonth: group(byMonth(list), 12),
    byOutcome: group(tally(list.flatMap((f) => (f.reactions || []).map((r) => r.outcome)))),
    byReaction: group(tally(list.flatMap((f) => once((f.reactions || []).map((r) => r.reaction_description))))),
  }
}

export const caseRegulatoryLabel = (f) => regulatoryStatusInfo(f.regulatoryStatus).label
