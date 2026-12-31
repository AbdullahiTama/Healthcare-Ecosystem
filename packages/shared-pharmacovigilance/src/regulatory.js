// Regulatory submission: destinations, states and the words shown for them.
//
// Three things that must never be mixed up:
//   1. the report's own status (draft, submitted, ...): saved in CareFindHub;
//   2. company routing: sent to the company responsible for the product;
//   3. regulatory submission (this file): what is known about NAFDAC receiving it.
//
// The database (carehub_20270451) enforces the transitions. This copy only decides what a screen offers and says.

import { NAFDAC_FORM_URL } from './nafdac/checklist.js'

export const NAFDAC_PORTAL_URL = NAFDAC_FORM_URL
export const NAFDAC_GUIDANCE_URL = 'https://nafdac.gov.ng/about-nafdac/nafdac-organisation/directorates/pharmacovigilance-pv-directorate/pharmacovigilance-faqs/'
export const NAFDAC_HOME_URL = 'https://nafdac.gov.ng/'
export const VIGIACCESS_PUBLIC_URL = 'https://www.vigiaccess.org/'

export const DESTINATIONS = {
  nafdac_public_ereporting: { label: 'NAFDAC public e-Reporting', channel: 'external_portal' },
  nafdac_med_safety: { label: 'Med Safety App', channel: 'mobile_app' },
  nafdac_industry_ereporting: { label: 'NAFDAC Industry e-Reporting', channel: 'external_portal' },
}
export const DEFAULT_DESTINATION = 'nafdac_public_ereporting'

export const REGULATORY_STATUS = {
  NOT_STARTED: 'not_started',
  HANDOFF_OPENED: 'handoff_opened',
  REPORTER_CONFIRMED: 'reporter_confirmed',
  SUBMITTED: 'submitted',
  ACCEPTED: 'accepted',
  REJECTED: 'rejected',
  FOLLOW_UP_REQUIRED: 'follow_up_required',
  PENDING: 'pending',
  PROCESSING: 'processing',
  FAILED: 'failed',
  REQUIRES_ATTENTION: 'requires_attention',
  UNCONFIRMED: 'unconfirmed',
}

// verified: the state rests on evidence from the destination, recorded by the trusted backend only.
export const REGULATORY_STATUS_INFO = {
  not_started: { label: 'Not reported to NAFDAC yet', tone: 'gray', verified: false, text: 'This report is saved in CareFindHub. It has not been sent to NAFDAC from here.' },
  handoff_opened: { label: 'NAFDAC reporting opened', tone: 'amber', verified: false, text: 'NAFDAC’s reporting channel, or its guidance, was opened from here. We do not know whether a report was submitted.' },
  reporter_confirmed: { label: 'Reporter says it was submitted (not verified)', tone: 'amber', verified: false, text: 'The reporter told us they submitted a report to NAFDAC. NAFDAC has not confirmed this to CareFindHub.' },
  submitted: { label: 'Submitted (verified)', tone: 'blue', verified: true, text: 'A confirmation from NAFDAC’s form was seen and recorded for this report.' },
  accepted: { label: 'Accepted (acknowledged)', tone: 'green', verified: true, text: 'The receiving organisation returned an acknowledgement for this report.' },
  rejected: { label: 'Rejected by the destination', tone: 'red', verified: true, text: 'The receiving organisation returned a rejection. Correct the report and submit it again.' },
  follow_up_required: { label: 'Follow-up required', tone: 'amber', verified: false, text: 'More information is needed for the regulator before this report is complete.' },
  // Set while CareFindHub submits the report itself (carehub_20270460).
  pending: { label: 'Waiting to be sent to NAFDAC', tone: 'amber', verified: false, text: 'CareFindHub will send this report to NAFDAC. You do not need to report it again.' },
  processing: { label: 'Being sent to NAFDAC', tone: 'amber', verified: false, text: 'CareFindHub is sending this report to NAFDAC now. You do not need to report it again.' },
  failed: { label: 'Not sent: the attempt failed', tone: 'red', verified: false, text: 'This report did not reach NAFDAC. CareFindHub will look into it. You do not need to report it again.' },
  requires_attention: { label: 'Being checked before it is sent', tone: 'amber', verified: false, text: 'Somebody at CareFindHub has to check this report before it goes to NAFDAC. You do not need to report it again.' },
  unconfirmed: { label: 'Sent, not confirmed', tone: 'amber', verified: false, text: 'We tried to send this report and saw no confirmation. CareFindHub is checking with NAFDAC. Please do not report it again.' },
}

export const REGULATORY_TRANSITIONS = {
  not_started: ['handoff_opened', 'pending', 'submitted', 'rejected'],
  handoff_opened: ['reporter_confirmed', 'pending', 'submitted', 'rejected', 'follow_up_required'],
  reporter_confirmed: ['pending', 'submitted', 'rejected', 'follow_up_required'],
  pending: ['processing', 'requires_attention', 'submitted'],
  processing: ['pending', 'submitted', 'failed', 'requires_attention', 'unconfirmed'],
  failed: ['pending', 'requires_attention', 'submitted'],
  requires_attention: ['pending', 'submitted'],
  unconfirmed: ['requires_attention', 'submitted'],
  submitted: ['accepted', 'rejected', 'follow_up_required'],
  accepted: ['follow_up_required'],
  rejected: ['follow_up_required'],
  follow_up_required: ['submitted', 'accepted', 'rejected'],
}

// States only the trusted backend may set, from evidence.
export const BACKEND_ONLY_STATUSES = ['submitted', 'accepted', 'rejected']

// How the register and its cards name each state.
export const REGISTER_LABELS = {
  not_started: 'Received', handoff_opened: 'NAFDAC opened', reporter_confirmed: 'Reporter says sent', pending: 'Pending', processing: 'Processing', submitted: 'Submitted successfully',
  accepted: 'Acknowledged', failed: 'Failed', requires_attention: 'Requires attention', unconfirmed: 'Unconfirmed', rejected: 'Rejected', follow_up_required: 'Follow-up required',
}

// CareFindHub has the report in hand, or NAFDAC has it: reporting it again would make a second case.
export const IN_HAND_STATUSES = ['pending', 'processing', 'failed', 'requires_attention', 'unconfirmed', 'submitted', 'accepted']
export const isInHand = (status) => IN_HAND_STATUSES.includes(status)

export function canTransitionRegulatory(from, to) {
  return (REGULATORY_TRANSITIONS[from || 'not_started'] || []).includes(to)
}

export function regulatoryStatusInfo(status) {
  return REGULATORY_STATUS_INFO[status] || REGULATORY_STATUS_INFO.not_started
}

// The latest submission version speaks for a destination; with no record, nothing has started. Between destinations the
// one that says most wins, then the newest: looking at another channel's page does not hide a confirmation or an answer.
const WEIGHT = { handoff_opened: 1, reporter_confirmed: 2 }
const weight = (s) => WEIGHT[s.status] || 3
export function latestSubmission(submissions, destination = null) {
  const newest = new Map()
  for (const s of submissions || []) {
    if (destination && s.destination !== destination) continue
    const held = newest.get(s.destination)
    if (!held || s.submission_version > held.submission_version) newest.set(s.destination, s)
  }
  return [...newest.values()].sort((a, b) => weight(b) - weight(a) || new Date(b.updated_at || 0) - new Date(a.updated_at || 0))[0] || null
}

export const NAFDAC_HANDOFF_COPY = {
  title: 'Report this to NAFDAC',
  why: 'Your report is saved in CareFindHub. For NAFDAC to monitor the safety of this medicine across Nigeria, the case also needs to reach NAFDAC through one of its own reporting channels.',
  notSent: 'CareFindHub has not sent this report to NAFDAC.',
  leaving: 'You are about to leave CareFindHub. The NAFDAC reporting form opens in a new tab, on a website we do not run. Nothing from this report is filled in or sent for you, so keep your summary at hand.',
  medSafety: 'You can also report with the Med Safety App, NAFDAC’s mobile reporting app. NAFDAC’s guidance page explains its reporting channels.',
  confirmHint: 'Only tell us this if you finished the form on the NAFDAC website or app. We record it as your own confirmation, not as proof from NAFDAC.',
}
