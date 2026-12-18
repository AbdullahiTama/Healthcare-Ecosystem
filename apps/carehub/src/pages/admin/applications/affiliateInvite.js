// CareHub no longer recruits territory referral agents; it recruits through the affiliate programme. An agent
// application nobody reviewed is closed by inviting the applicant to the affiliate programme instead.
//
// Order matters: the email is queued first and the status changes only once it is, so an application is never
// marked invited when nobody was told. The server sends this email at most once per address (a fixed idempotency
// key on email_outbox), so retrying after a failed status update, a double click or a second admin cannot mail the
// applicant twice. The email carries only the applicant's name and promises no approval, rate or earnings: the
// affiliate programme's own sign-up and review decide that.

import { emailAgentAffiliateInvite } from '../../../lib/email'

export const INVITED = 'invited_to_affiliate'
export const INVITED_LABEL = 'invited to affiliates'

// Normalised application (see applicationRecords.js): only pending agent applications with an address qualify.
export const canInviteToAffiliates = (app) =>
  !!app && app.type === 'agent' && app.reviewable && app.status === 'pending' && !!app.email

export async function inviteToAffiliates(app, note, { service, email = emailAgentAffiliateInvite } = {}) {
  if (!canInviteToAffiliates(app)) return { ok: false, stage: 'eligibility', error: 'Only pending agent applications with an email address can be invited.' }
  let sent
  try {
    sent = await email({ agentName: app.name || 'there', agentEmail: app.email })
  } catch (e) {
    sent = { success: false, error: e?.message }
  }
  if (!sent?.success) return { ok: false, stage: 'email', error: sent?.error || 'The invitation email could not be queued.' }

  const patch = {
    status: INVITED,
    reviewed_at: new Date().toISOString(),
    review_notes: ['Invited to the affiliate programme.', note].filter(Boolean).join(' '),
  }
  try {
    if (app.source === 'agent_applications') await service.reviewAgentApplication(app.id, patch)
    else await service.reviewApplication(app.id, patch)
  } catch (e) {
    return { ok: false, stage: 'status', error: e?.message || 'The status could not be saved.' }
  }
  return { ok: true }
}
