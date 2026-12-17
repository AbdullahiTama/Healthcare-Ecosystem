// POST /api/support-staff-invite   { email, role, display_name? }
//
// A platform administrator adds someone to the support team, whether or not they already have a CareHub login:
//   1. verifies the caller's session and platform-admin status (requirePlatformAdmin);
//   2. creates the account if the address has none: UNCONFIRMED and with no password, the affiliate-signup pattern;
//   3. grants the role through support_invite_staff (service role), which re-checks the actor in the database;
//   4. if the account is not yet confirmed, e-mails a single-use support_setup link. Opening it confirms the address
//      and sets the password, then lands on /support-desk. Until then nobody can sign in to the account, so the role
//      cannot be used by anyone who does not control the mailbox.
// An existing confirmed user (a business owner, say) gets no e-mail: they sign in at /support-desk with their password.
// Inviting again re-sends the link and updates the role.

import { supabase } from '../_lib/supabase.js'
import { requirePlatformAdmin } from '../_lib/requirePlatformAdmin.js'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const ROLES = ['support_admin', 'support_agent', 'support_supervisor']

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const { user, status, error: authError } = await requirePlatformAdmin(req, supabase)
  if (authError) return res.status(status).json({ error: authError })

  const appUrl = (process.env.CAREHUB_APP_URL || process.env.APP_URL || '').replace(/\/+$/, '')
  if (!appUrl) return res.status(500).json({ error: 'Server misconfigured' })

  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' })
  if (!ROLES.includes(body.role)) return res.status(400).json({ error: 'Choose a support role.' })
  const displayName = typeof body.display_name === 'string' ? body.display_name.trim().slice(0, 80) : ''

  const { error: createError } = await supabase.auth.admin.createUser({
    email, email_confirm: false, user_metadata: { signup_source: 'support_invite' },
  })
  if (createError && !/already|exists|registered/i.test(createError.message || '')) {
    console.error('[support-staff-invite] createUser failed:', createError.status || createError.code)
    return res.status(500).json({ error: 'Could not create the account. Nothing was changed; try again.' })
  }

  const { data, error } = await supabase.rpc('support_invite_staff', {
    p_actor_user_id: user.id, p_actor_email: user.email, p_email: email, p_role: body.role, p_display_name: displayName || null,
  })
  if (error) {
    if (error.code === '42501') return res.status(403).json({ error: 'Platform admin access required' })
    if (error.code === 'P0001') return res.status(400).json({ error: error.message })
    console.error('[support-staff-invite] grant failed:', error.code)
    return res.status(500).json({ error: 'Could not add the team member. Try again.' })
  }

  let emailSent = false
  if (!data?.confirmed) {
    try {
      const { sendAuthEmail } = await import('@care-ecosystem/shared-email')
      const result = await sendAuthEmail({
        action: 'support_setup', email, app: 'carehub', supabase,
        redirectTo: `${appUrl}/reset-password?welcome=1&portal=support-desk`,
      })
      emailSent = !!result?.sent
    } catch (err) {
      console.error('[support-staff-invite] setup e-mail failed:', err?.message)
    }
  }
  console.info('[support-staff-invite] granted', { role: data?.role, confirmed: !!data?.confirmed, emailSent })
  return res.status(200).json({ ok: true, role: data?.role, confirmed: !!data?.confirmed, emailSent })
}
