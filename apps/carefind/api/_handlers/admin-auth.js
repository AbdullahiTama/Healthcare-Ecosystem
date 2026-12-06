import { createClient } from '@supabase/supabase-js'
import { processBatch as flushOutbox } from '../_lib/emailService.js'
import { requireAdmin } from '../_lib/requireAdmin.js'
import { runFinanceReconciliation } from '../_lib/financeReconcile.js'
import { decideAdminApprove, decideAdminReject } from '../_lib/withdrawalAdmin.js'
import { settleWithdrawal } from '@care-ecosystem/shared-payments'
import { applyWithdrawalResult } from '../_lib/withdrawalEffects.js'

// A search term is interpolated into a PostgREST `.or(...)` filter string, whose grammar treats `,` `(` `)` and `.`
// as structure. A raw term could therefore append an OR branch (or a whole extra condition) and read past the
// intended filter. Keep only characters that can appear in a reference or a person's name; drop the rest.
function sanitiseOrderSearch(search) {
  const raw = String(search == null ? '' : search).trim()
  if (!raw) return ''
  return raw.replace(/[^A-Za-z0-9 _.\-+#@]/g, '').replace(/[%]/g, '').trim().slice(0, 80)
}

export default async function handler(req, res) {
  try {
    return await handleRequest(req, res)
  } catch (err) {
    console.error('[admin-auth] Unhandled error:', err)
    return res.status(500).json({ error: 'Internal server error: ' + (err.message || 'Unknown error') })
  }
}

async function handleRequest(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(500).json({ error: 'Server misconfigured: missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY' })
  }

  const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
  )

  const { action } = req.body
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7).trim()
    : ''
  const { admin, status: adminStatus, error: authError } = await requireAdmin(req, supabase)
  if (adminStatus) return res.status(adminStatus).json({ error: authError })

  /**
   * Verifies the bearer token is a valid, unexpired Supabase JWT.
   * Unlike the previous stub, this actually validates the token
   * against Supabase Auth and checks expiration.
   *
   * @param {string} token - The raw Bearer token string
   * @returns {{ adminId: string, role: string, exp: number } | null}
   */
  async function verifyToken(token) {
    if (!token) return null
    try {
      const { data: { user }, error } = await supabase.auth.getUser(token)
      if (error || !user) return null
      // Check expiration from the JWT claims (Supabase stores exp in user.app_metadata or the JWT itself)
      const now = Math.floor(Date.now() / 1000)
      const exp = user?.user_metadata?.exp || (user && typeof user === 'object' && 'exp' in user ? user.exp : null)
      if (exp && exp < now) return null
      return { adminId: admin.id, role: admin.role, exp: exp || Infinity }
    } catch {
      return null
    }
  }

  /**
   * Server-side logout: revoke the session on Supabase Auth.
   */
  async function logoutUser(token) {
    try {
      const { data: { user } } = await supabase.auth.getUser(token)
      if (user?.id) {
        await supabase.auth.admin.signOut(user.id)
      }
    } catch {
      // Best-effort logout; the session will also expire naturally
    }
  }

  if (action === 'verify') {
    try {
      if (!token) return res.status(401).json({ error: 'No token' })
      const payload = await verifyToken(token)
      if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
      const { data: admin, error: queryErr } = await supabase.from('admin_users').select('id, email, full_name, role, is_active, role_id').eq('id', payload.adminId).eq('is_active', true).maybeSingle()
      if (queryErr) return res.status(500).json({ error: 'Database error: ' + queryErr.message })
      if (!admin) return res.status(401).json({ error: 'Admin not found' })
      let perms = {}
      try { const r = await supabase.rpc('get_admin_permissions', { p_admin_id: admin.id }); perms = r.data || {} } catch {}
      return res.status(200).json({ admin, permissions: perms || {} })
    } catch (err) {
      return res.status(500).json({ error: 'Verification failed: ' + (err.message || 'Unknown error') })
    }
  }

  if (action === 'logout') {
    try {
      await logoutUser(token)
      return res.status(200).json({ ok: true })
    } catch (err) {
      return res.status(500).json({ error: 'Logout failed: ' + (err.message || 'Unknown error') })
    }
  }

  if (action === 'create_staff') {
    const payload = await verifyToken(token)
    if (!payload || payload.role !== 'super_admin') return res.status(403).json({ error: 'Only super admin can create staff' })
    const { newEmail, newPassword, newName, newRole, teamId, roleId } = req.body
    if (!newEmail || !newPassword || !newName || !newRole) return res.status(400).json({ error: 'All fields required' })
    const normalizedEmail = newEmail.trim().toLowerCase()
    const { data: createdUser, error: authCreateError } = await supabase.auth.admin.createUser({
      email: normalizedEmail,
      password: newPassword,
      email_confirm: true,
    })
    if (authCreateError || !createdUser?.user) {
      return res.status(400).json({ error: authCreateError?.message || 'Could not create staff Auth identity' })
    }
    const insertData = {
      auth_user_id: createdUser.user.id,
      email: normalizedEmail,
      full_name: newName,
      role: newRole,
      team_id: teamId || null,
      created_by: payload.adminId,
    }
    if (roleId) insertData.role_id = roleId
    const { error } = await supabase.from('admin_users').insert(insertData)
    if (error) {
      let cleanupError
      try {
        const cleanup = await supabase.auth.admin.deleteUser(createdUser.user.id)
        cleanupError = cleanup?.error
      } catch {
        cleanupError = new Error('Auth cleanup failed')
      }
      if (cleanupError) {
        return res.status(500).json({
          error: 'Could not save the admin record or clean up its Auth identity. Contact an operator.',
        })
      }
      return res.status(400).json({ error: error.message })
    }
    return res.status(200).json({ success: true })
  }

  if (action === 'list_staff') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload || payload.role !== 'super_admin') return res.status(403).json({ error: 'Only super admin can view staff' })
    const { data } = await supabase.from('admin_users').select('id, email, full_name, role, is_active, last_login, created_at').order('created_at')
    return res.status(200).json({ staff: data || [] })
  }

  if (action === 'list_teams') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data } = await supabase.from('admin_teams').select('*').order('created_at')
    return res.status(200).json({ teams: data || [] })
  }

  if (action === 'create_team') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload || payload.role !== 'super_admin') return res.status(403).json({ error: 'Only super admin can create teams' })
    const { name } = req.body
    if (!name) return res.status(400).json({ error: 'Team name required' })
    const { error } = await supabase.from('admin_teams').insert({ name })
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'toggle_staff') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload || payload.role !== 'super_admin') return res.status(403).json({ error: 'Unauthorized' })
    const { staffId, isActive } = req.body
    await supabase.from('admin_users').update({ is_active: isActive }).eq('id', staffId)
    return res.status(200).json({ success: true })
  }

  if (action === 'approve_claim') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { claimId, businessId } = req.body
    if (!claimId || !businessId) return res.status(400).json({ error: 'claimId and businessId required' })
    const { error: claimError } = await supabase.from('business_claims').update({ status: 'approved' }).eq('id', claimId)
    if (claimError) return res.status(400).json({ error: claimError.message })
    const { error: bizError } = await supabase.from('businesses').update({ visible_on_carefind: true }).eq('id', businessId)
    if (bizError) return res.status(400).json({ error: bizError.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'reject_claim') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { claimId } = req.body
    if (!claimId) return res.status(400).json({ error: 'claimId required' })
    const { error } = await supabase.from('business_claims').update({ status: 'rejected' }).eq('id', claimId)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  // --------------------------------------------------------------------
  // Content moderation / user-account actions. These all previously wrote
  // directly to their tables from the browser with the anon key ΓÇö same
  // class of gap as approve_claim/reject_claim above (C14 in
  // Technical-Debt.md). No role restriction beyond a valid admin session,
  // matching every action above except the explicit super_admin-only ones.
  // --------------------------------------------------------------------

  if (action === 'approve_verification') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { id, userId, profession } = req.body
    if (!id) return res.status(400).json({ error: 'id is required' })
    if (!userId) return res.status(400).json({ error: 'userId is required' })
    if (!profession || typeof profession !== 'string' || !profession.trim()) return res.status(400).json({ error: 'A profession is required' })
    const { error: e1 } = await supabase.from('verification_requests').update({ status: 'approved' }).eq('id', id)
    if (e1) return res.status(400).json({ error: `Failed to update verification request: ${e1.message}` })
    const { error: e2 } = await supabase.from('profiles').update({ is_verified: true, verification_label: profession.trim(), specialty: profession.trim() }).eq('id', userId)
    if (e2) return res.status(400).json({ error: `Failed to update profile: ${e2.message}` })
    return res.status(200).json({ success: true })
  }

  if (action === 'reject_verification') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { id } = req.body
    if (!id) return res.status(400).json({ error: 'id required' })
    const { error } = await supabase.from('verification_requests').update({ status: 'rejected' }).eq('id', id)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'manual_verify') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { userId, specialty } = req.body
    if (!userId || !specialty) return res.status(400).json({ error: 'userId and specialty required' })
    const { error } = await supabase.from('profiles').update({ is_verified: true, verification_label: specialty, specialty }).eq('id', userId)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'suspend_user') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { userId, days } = req.body
    if (!userId || !days) return res.status(400).json({ error: 'userId and days required' })
    const suspendedUntil = new Date(Date.now() + parseInt(days) * 86400000).toISOString()
    const { error } = await supabase.from('profiles').update({ suspended_until: suspendedUntil, is_verified: false }).eq('id', userId)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'delete_user') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { userId } = req.body
    if (!userId) return res.status(400).json({ error: 'userId required' })
    await supabase.from('post_reactions').delete().eq('user_id', userId)
    await supabase.from('post_comments').delete().eq('user_id', userId)
    await supabase.from('saved_posts').delete().eq('user_id', userId)
    await supabase.from('follows').delete().eq('follower_id', userId)
    await supabase.from('follows').delete().eq('following_id', userId)
    await supabase.from('posts').delete().eq('user_id', userId)
    const { error } = await supabase.from('profiles').delete().eq('id', userId)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'delete_post') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { id } = req.body
    if (!id) return res.status(400).json({ error: 'id required' })
    const { error } = await supabase.from('posts').delete().eq('id', id)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'resolve_report') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { id } = req.body
    if (!id) return res.status(400).json({ error: 'id required' })
    const { error } = await supabase.from('reports').update({ status: 'resolved' }).eq('id', id)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'create_task') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { title, description, compensation, specialty } = req.body
    if (!title || !description || !compensation) return res.status(400).json({ error: 'title, description and compensation required' })
    const { error } = await supabase.from('tasks').insert({ title, description, compensation: parseInt(compensation), specialty: specialty || null })
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'approve_withdrawal') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { id } = req.body
    if (!id) return res.status(400).json({ error: 'id required' })
    // Every withdrawal is reserved and paid out by the withdrawal engine (create_withdrawal -> Paystack ->
    // settle_withdrawal); there is no approval state any more, so approving would only park a request where the
    // completion webhook cannot settle it.
    const { data: wdRow } = await supabase.from('withdrawal_requests').select('id, status, paystack_reference').eq('id', id).maybeSingle()
    if (!wdRow) return res.status(400).json({ error: 'Withdrawal request not found' })
    return res.status(409).json({ error: decideAdminApprove(wdRow).message })
  }

  // ---- Reconciliation (Phase 11): what the money checks found, and what a person decided about it ----
  if (action === 'admin_list_reconciliation') {
    const status = req.body.status
    if (status !== undefined && !['open', 'acknowledged', 'resolved', 'dismissed'].includes(status)) return res.status(400).json({ error: 'invalid status' })
    const { data, error } = await supabase.rpc('list_reconciliation_findings', { p_status: status ?? null, p_limit: 200 })
    if (error) return res.status(500).json({ error: 'Could not load findings' })
    return res.status(200).json({ data: data || [] })
  }
  if (action === 'admin_update_reconciliation_finding') {
    const { id, op, note } = req.body
    if (!id || !['acknowledge', 'dismiss', 'reopen'].includes(op)) return res.status(400).json({ error: 'id and op (acknowledge | dismiss | reopen) required' })
    if (op === 'dismiss' && String(note || '').trim().length < 5) return res.status(400).json({ error: 'A dismissal needs a note explaining why' })
    const { data, error } = await supabase.rpc('update_reconciliation_finding', { p_id: id, p_action: op, p_note: note ? String(note).slice(0, 500) : null, p_by: admin.id })
    if (error) return res.status(400).json({ error: error.message })
    if (data === 'not_found') return res.status(404).json({ error: 'Finding not found' })
    return res.status(200).json({ success: true, result: data })
  }
  if (action === 'admin_run_reconciliation') {
    const report = await runFinanceReconciliation(supabase, { force: true })
    return res.status(report.failed?.length ? 207 : 200).json({ report })
  }

  if (action === 'reject_withdrawal') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { id } = req.body
    if (!id) return res.status(400).json({ error: 'id required' })

    const { data: wdRow } = await supabase
      .from('withdrawal_requests')
      .select('id, status, paystack_reference, paystack_transfer_code, created_at, updated_at')
      .eq('id', id)
      .maybeSingle()
    if (!wdRow) return res.status(400).json({ error: 'Withdrawal request not found' })
    if (!['reserved', 'processing'].includes(wdRow.status)) {
      return res.status(400).json({ error: `Already ${wdRow.status}` })
    }

    // For an automated withdrawal the transfer may already be paying the user's bank. Refunding the coins while
    // it pays is a double payout, so ask Paystack first.
    const rejectDecision = await decideAdminReject(wdRow)
    if (rejectDecision.action === 'block') return res.status(409).json({ error: rejectDecision.message })

    // The database does the status check, the refund and the status change as one atomic, replay-safe unit.
    const outcome = rejectDecision.action === 'complete' ? 'success' : 'failed'
    let settled
    try {
      settled = await settleWithdrawal(supabase, 'carefind', { outcome, requestId: id, detail: outcome === 'failed' ? 'admin_rejected' : 'admin_confirmed_paid' })
    } catch (err) {
      return res.status(400).json({ error: err.message })
    }
    if (rejectDecision.action === 'complete') {
      if (settled.result === 'completed') await applyWithdrawalResult(supabase, 'success', settled)
      return res.status(409).json({ error: rejectDecision.message })
    }
    if (settled.result !== 'refunded') {
      return res.status(400).json({ error: settled.result === 'not_found' ? 'Withdrawal request not found' : `Already ${String(settled.result).replace('already_', '')}` })
    }
    await applyWithdrawalResult(supabase, 'failed', settled)
    return res.status(200).json({ success: true })
  }

  // --- Live shows ---

  async function inviteGuests(showId, title, guestIds, inviteMessage) {
    for (const guestId of (guestIds || [])) {
      await supabase.from('live_participants').insert({ show_id: showId, user_id: guestId, role: 'guest' })
      await supabase.from('notifications').insert({
        recipient_id: guestId, type: 'live_invite',
        message: inviteMessage(title),
        link: `/live-dashboard/${showId}`,
      })
    }
  }

  if (action === 'schedule_show') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { title, scheduledAt, trailerUrl, guestIds } = req.body
    if (!title || !scheduledAt) return res.status(400).json({ error: 'title and scheduledAt required' })
    const { data: show, error } = await supabase.from('live_shows').insert({
      title, status: 'scheduled', host_id: null, is_platform: true,
      scheduled_at: new Date(scheduledAt).toISOString(), trailer_url: trailerUrl || null,
    }).select().maybeSingle()
    if (error || !show) return res.status(400).json({ error: error?.message || 'Could not schedule show' })
    await inviteGuests(show.id, title, guestIds, t => `invited you to co-host an upcoming live: "${t}"`)
    return res.status(200).json({ success: true, show })
  }

  if (action === 'start_live_show') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { title, guestIds } = req.body
    if (!title) return res.status(400).json({ error: 'title required' })
    const { data: show, error } = await supabase.from('live_shows').insert({
      title, status: 'live', host_id: null, is_platform: true,
    }).select().maybeSingle()
    if (error || !show) return res.status(400).json({ error: error?.message || 'Could not start show' })
    await inviteGuests(show.id, title, guestIds, t => `invited you to co-host a live show: "${t}"`)
    return res.status(200).json({ success: true, show })
  }

  if (action === 'start_scheduled_show') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { showId } = req.body
    if (!showId) return res.status(400).json({ error: 'showId required' })
    const { error } = await supabase.from('live_shows').update({ status: 'live', started_at: new Date().toISOString() }).eq('id', showId)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'cancel_scheduled_show') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { showId } = req.body
    if (!showId) return res.status(400).json({ error: 'showId required' })
    const { error } = await supabase.from('live_shows').update({ status: 'ended' }).eq('id', showId)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'end_live_show') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { showId } = req.body
    if (!showId) return res.status(400).json({ error: 'showId required' })
    const { error } = await supabase.from('live_shows').update({ status: 'ended', ended_at: new Date().toISOString() }).eq('id', showId)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'post_live_item') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { showId, kind, content } = req.body
    if (!showId || !kind || !content) return res.status(400).json({ error: 'showId, kind and content required' })
    const { error } = await supabase.from('live_items').insert({ show_id: showId, sender_id: null, kind, content })
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'hide_live_comment') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { id } = req.body
    if (!id) return res.status(400).json({ error: 'id required' })
    const { error } = await supabase.from('live_comments').update({ hidden: true }).eq('id', id)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  // --- Promotions ---

  if (action === 'create_promotion') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { title, linkUrl, imageUrl, days } = req.body
    if (!title) return res.status(400).json({ error: 'title required' })
    const expiresAt = new Date(Date.now() + parseInt(days || '7') * 86400000).toISOString()
    const { error } = await supabase.from('promotions').insert({ title, link_url: linkUrl || null, image_url: imageUrl || null, expires_at: expiresAt })
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'delete_promotion') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { id } = req.body
    if (!id) return res.status(400).json({ error: 'id required' })
    const { error } = await supabase.from('promotions').delete().eq('id', id)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  // --- News ---
  // Every News action needs the `news` permission (get_admin_permissions), not just any admin session. Review writes go
  // through public.news_admin_review (service role only), which re-checks the permission, validates the content with
  // the same rules authors face, records the revision and the audit row, and notifies the author. See
  // supabase/migrations/carefind_20270303_news_editorial_workflow.sql and docs/carefind/CAREFIND_TECHNICAL_DECISIONS.md.

  async function requireNewsEditor() {
    if (!token) return { status: 401, error: 'Unauthorized' }
    const payload = await verifyToken(token)
    if (!payload) return { status: 401, error: 'Invalid or expired token' }
    const { data: perms, error } = await supabase.rpc('get_admin_permissions', { p_admin_id: payload.adminId })
    if (error) {
      console.error('[admin-auth] news permission check failed:', error.message)
      return { status: 500, error: 'Could not check your permissions. Try again.' }
    }
    if (!perms || perms.news !== true) return { status: 403, error: 'Your admin role does not include News.' }
    return { payload }
  }

  // Database errors from the review function carry a message written for the editor; anything else is logged and
  // replaced with a generic message so internals are not shown in the panel.
  function newsReviewError(error) {
    const code = error?.code || ''
    const message = error?.message || ''
    if (code === '42501') return { status: 403, error: message || 'Your admin role does not include News.' }
    if (code === 'P0002') return { status: 404, error: 'This story could not be found. It may have been deleted.' }
    if (code === 'P0001' && /changed since you opened it/i.test(message)) return { status: 409, error: message }
    // The search and social fields before carefind_20270306_news_seo is applied.
    if (code === '22023' && /cannot be changed here: seo_/.test(message)) {
      return { status: 400, error: 'Search and social settings are not available yet: the database update for them has not been applied.' }
    }
    // The main image's description before carefind_20270308_news_hero_alt is applied.
    if (code === '22023' && /cannot be changed here: hero_image_alt/.test(message)) {
      return { status: 400, error: 'Image descriptions are not available yet: the database update for them has not been applied.' }
    }
    if (code === 'P0001' || code === '22023') return { status: 400, error: message }
    if (code === '23514') return { status: 400, error: 'One of the fields is too long or empty. Check the headline, summary and article.' }
    console.error('[admin-auth] news review failed:', code, message)
    return { status: 500, error: 'The story could not be saved. Try again.' }
  }

  const NEWS_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const NEWS_STATUSES = ['pending', 'approved', 'rejected']
  const NEWS_LIST_COLUMNS = 'id, headline, subtitle, hero_image_url, author_id, status, created_at, submitted_at, published_at, reviewed_at, reviewed_by, rejection_reason, content_version, view_count, updated_at'

  async function authorProfiles(ids) {
    const unique = [...new Set(ids.filter(Boolean))]
    if (!unique.length) return {}
    const { data, error } = await supabase.from('profiles').select('id, full_name, display_name, avatar_url, is_verified, verification_label, specialty').in('id', unique)
    if (error) console.error('[admin-auth] news author lookup failed:', error.message)
    return Object.fromEntries((data || []).map((p) => [p.id, p]))
  }

  async function adminNames(ids) {
    const unique = [...new Set(ids.filter(Boolean))]
    if (!unique.length) return {}
    const { data, error } = await supabase.from('admin_users').select('id, full_name, email').in('id', unique)
    if (error) console.error('[admin-auth] news reviewer lookup failed:', error.message)
    return Object.fromEntries((data || []).map((a) => [a.id, a.full_name || a.email || 'Admin']))
  }

  // Co-authors of the given stories (news_contributors, carefind_20270304), in byline order, keyed by story. A failed
  // read is logged and gives none, so the review queue still opens (e.g. before that migration is applied).
  async function newsCredits(newsIds) {
    const unique = [...new Set(newsIds.filter(Boolean))]
    if (!unique.length) return {}
    const { data, error } = await supabase.from('news_contributors')
      .select('news_id, user_id, position, display_name, added_by_user, added_by_admin, created_at')
      .in('news_id', unique).order('position', { ascending: true })
    if (error) {
      console.error('[admin-auth] news co-author lookup failed:', error.message)
      return {}
    }
    const byStory = {}
    for (const c of data || []) (byStory[c.news_id] ||= []).push(c)
    return byStory
  }
  const memberName = (p) => p?.full_name || p?.display_name || null

  // Co-author ids from the panel: a list of distinct member ids, 10 at most. The database checks them again
  // (existing members, not the lead writer) and records the change.
  function parseContributors(value) {
    if (!Array.isArray(value)) return { error: 'Co-authors must be a list of members.' }
    if (value.length > 10) return { error: 'A story can have 10 co-authors at most.' }
    if (!value.every((v) => typeof v === 'string' && NEWS_UUID_RE.test(v))) return { error: 'A co-author could not be found.' }
    if (new Set(value.map((v) => v.toLowerCase())).size !== value.length) return { error: 'Each co-author can be added once.' }
    return { ids: value }
  }

  // list_news: one page of stories in one status, with a headline/summary search and the count in every status.
  // Pending stories read oldest first (the review queue); the others newest first. The author's profile is looked up
  // separately: news has two foreign keys to profiles on author_id, which makes an embedded `profiles(...)` ambiguous.
  if (action === 'list_news') {
    const gate = await requireNewsEditor()
    if (gate.status) return res.status(gate.status).json({ error: gate.error })
    const status = NEWS_STATUSES.includes(req.body.status) ? req.body.status : (req.body.status === 'all' ? 'all' : 'pending')
    const search = sanitiseOrderSearch(req.body.search)
    const pageSize = Math.min(Math.max(parseInt(req.body.pageSize, 10) || 25, 1), 50)
    const page = Math.max(parseInt(req.body.page, 10) || 1, 1)
    const from = (page - 1) * pageSize

    let query = supabase.from('news').select(NEWS_LIST_COLUMNS, { count: 'exact' })
    if (status !== 'all') query = query.eq('status', status)
    if (search) query = query.or(`headline.ilike.%${search}%,subtitle.ilike.%${search}%`)
    query = status === 'pending'
      ? query.order('submitted_at', { ascending: true }).order('id', { ascending: true })
      : query.order('submitted_at', { ascending: false }).order('id', { ascending: false })
    const { data, count, error } = await query.range(from, from + pageSize - 1)
    if (error) {
      console.error('[admin-auth] list_news failed:', error.message)
      return res.status(500).json({ error: 'Could not load news. Try again.' })
    }

    const countOf = async (s) => {
      const { count: n, error: e } = await supabase.from('news').select('id', { count: 'exact', head: true }).eq('status', s)
      if (e) console.error('[admin-auth] list_news count failed:', e.message)
      return n || 0
    }
    const [pending, approved, rejected] = await Promise.all(NEWS_STATUSES.map(countOf))
    const credits = await newsCredits((data || []).map((n) => n.id))
    const profiles = await authorProfiles([
      ...(data || []).map((n) => n.author_id),
      ...Object.values(credits).flat().map((c) => c.user_id),
    ])
    const items = (data || []).map((n) => ({
      ...n,
      profiles: profiles[n.author_id] || null,
      contributors: (credits[n.id] || []).map((c) => ({ user_id: c.user_id, name: memberName(profiles[c.user_id]) || c.display_name })),
    }))
    return res.status(200).json({
      data: items,
      total: count || 0,
      page,
      pageSize,
      counts: { pending, approved, rejected },
    })
  }

  // get_news: everything an editor needs to review one story — the full row (including the contact details authors
  // give for the team only), the author, the co-authors (with the name recorded when each was credited and who added
  // them), the verified phone on file, and the revision history with the co-author list at each version.
  if (action === 'get_news') {
    const gate = await requireNewsEditor()
    if (gate.status) return res.status(gate.status).json({ error: gate.error })
    const { id } = req.body
    if (!NEWS_UUID_RE.test(String(id || ''))) return res.status(400).json({ error: 'A valid story id is required' })
    const { data: story, error } = await supabase.from('news').select('*').eq('id', id).maybeSingle()
    if (error) {
      console.error('[admin-auth] get_news failed:', error.message)
      return res.status(500).json({ error: 'Could not load this story. Try again.' })
    }
    if (!story) return res.status(404).json({ error: 'This story could not be found. It may have been deleted.' })

    const [{ data: revisions, error: revError }, credits, verification] = await Promise.all([
      supabase.from('news_revisions')
        .select('id, version, kind, actor_user_id, actor_admin_id, status, headline, note, contributors, created_at')
        .eq('news_id', id).order('id', { ascending: false }).limit(50),
      newsCredits([id]),
      story.author_id
        ? supabase.from('verification_requests').select('phone').eq('user_id', story.author_id).not('phone', 'is', null).limit(1)
        : Promise.resolve({ data: [] }),
    ])
    if (revError) console.error('[admin-auth] get_news revisions failed:', revError.message)
    const storyCredits = credits[id] || []
    const profiles = await authorProfiles([story.author_id, ...storyCredits.map((c) => c.user_id), ...(revisions || []).map((r) => r.actor_user_id)])
    const names = await adminNames([story.reviewed_by, ...(revisions || []).map((r) => r.actor_admin_id), ...storyCredits.map((c) => c.added_by_admin)])
    return res.status(200).json({
      story: { ...story, reviewed_by_name: story.reviewed_by ? names[story.reviewed_by] || 'Admin' : null },
      author: profiles[story.author_id] || null,
      contributors: storyCredits.map((c) => {
        const p = profiles[c.user_id]
        return {
          user_id: c.user_id,
          position: c.position,
          name: memberName(p) || c.display_name,
          recorded_name: c.display_name,
          avatar_url: p?.avatar_url || null,
          is_verified: !!p?.is_verified,
          verification_label: p?.verification_label || null,
          specialty: p?.specialty || null,
          added_by: c.added_by_admin ? `${names[c.added_by_admin] || 'Admin'} (editor)` : (c.added_by_user && c.added_by_user === story.author_id ? 'the lead writer' : null),
          created_at: c.created_at,
        }
      }),
      verifiedPhone: verification?.data?.[0]?.phone || null,
      revisions: (revisions || []).map((r) => ({
        ...r,
        actor_admin_name: r.actor_admin_id ? names[r.actor_admin_id] || 'Admin' : null,
        actor_user_name: r.actor_user_id ? memberName(profiles[r.actor_user_id]) || 'A member' : null,
      })),
    })
  }

  // update_news / approve_news / reject_news: one review step. `fields` may hold headline, subtitle, body,
  // hero_image_url, hero_image_alt (the main image's description, text or null), contributors (co-author ids in
  // byline order) and the search and social fields seo_title, seo_description (text or null) and seo_keywords (a list
  // of text, or null) only; `expectedVersion` refuses the write if the author changed the story (or its co-authors) in
  // the meantime. The database normalises and checks these values (news_seo_problem, carefind_20270306_news_seo.sql;
  // news_hero_alt_problem, carefind_20270308_news_hero_alt.sql); only their types are checked here.
  if (action === 'update_news' || action === 'approve_news' || action === 'reject_news') {
    const gate = await requireNewsEditor()
    if (gate.status) return res.status(gate.status).json({ error: gate.error })
    const { id, fields, reason, expectedVersion } = req.body
    if (!NEWS_UUID_RE.test(String(id || ''))) return res.status(400).json({ error: 'A valid story id is required' })
    const allowed = ['headline', 'subtitle', 'body', 'hero_image_url']
    const given = fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {}
    const SEO_TEXT = ['seo_title', 'seo_description', 'hero_image_alt']
    const extra = Object.keys(given).filter((k) => !allowed.includes(k) && k !== 'contributors' && !SEO_TEXT.includes(k) && k !== 'seo_keywords')
    if (extra.length) return res.status(400).json({ error: `This field cannot be changed here: ${extra[0]}` })
    const p_fields = {}
    if ('contributors' in given) {
      const parsed = parseContributors(given.contributors)
      if (parsed.error) return res.status(400).json({ error: parsed.error })
      p_fields.contributors = parsed.ids
    }
    for (const k of allowed) {
      if (k in given) {
        if (given[k] !== null && typeof given[k] !== 'string') return res.status(400).json({ error: `${k} must be text` })
        p_fields[k] = given[k] ?? ''
      }
    }
    for (const k of SEO_TEXT) {
      if (k in given) {
        if (given[k] !== null && (typeof given[k] !== 'string' || given[k].length > 1000)) return res.status(400).json({ error: `${k} must be text` })
        p_fields[k] = given[k]
      }
    }
    if ('seo_keywords' in given) {
      const k = given.seo_keywords
      if (k !== null && !(Array.isArray(k) && k.length <= 50 && k.every((w) => typeof w === 'string' && w.length <= 200))) {
        return res.status(400).json({ error: 'seo_keywords must be a list of words' })
      }
      p_fields.seo_keywords = k
    }
    if (action === 'update_news' && !Object.keys(p_fields).length) return res.status(400).json({ error: 'Nothing to save' })
    const version = expectedVersion == null ? null : parseInt(expectedVersion, 10)
    if (expectedVersion != null && !Number.isInteger(version)) return res.status(400).json({ error: 'expectedVersion must be a number' })

    const { data, error } = await supabase.rpc('news_admin_review', {
      p_admin_id: gate.payload.adminId,
      p_id: id,
      p_action: action === 'update_news' ? 'save' : action === 'approve_news' ? 'approve' : 'reject',
      p_fields,
      p_reason: action === 'reject_news' ? String(reason ?? '') : null,
      p_expected_version: version,
    })
    if (error) {
      const mapped = newsReviewError(error)
      return res.status(mapped.status).json({ error: mapped.error })
    }
    return res.status(200).json({ success: true, story: data })
  }

  // delete_news: permanent removal. The audit row is written first, with what is about to be lost, so the action is
  // on record even though the story and its revisions go with it. Rejecting (taking down) keeps the history and is
  // the panel's suggested alternative.
  if (action === 'delete_news') {
    const gate = await requireNewsEditor()
    if (gate.status) return res.status(gate.status).json({ error: gate.error })
    const { id } = req.body
    if (!NEWS_UUID_RE.test(String(id || ''))) return res.status(400).json({ error: 'A valid story id is required' })
    const [{ data: story, error: readError }, credits] = await Promise.all([
      supabase.from('news').select('id, headline, status, author_id, content_version, published_at').eq('id', id).maybeSingle(),
      newsCredits([id]),
    ])
    if (readError) {
      console.error('[admin-auth] delete_news read failed:', readError.message)
      return res.status(500).json({ error: 'Could not delete this story. Try again.' })
    }
    if (!story) return res.status(404).json({ error: 'This story could not be found. It may have been deleted.' })
    const { error: auditError } = await supabase.from('admin_audit_log').insert({
      actor_admin_id: gate.payload.adminId,
      action: 'news.delete',
      target_table: 'news',
      target_id: String(id),
      before: {
        headline: story.headline, status: story.status, author_id: story.author_id, content_version: story.content_version, published_at: story.published_at,
        contributors: (credits[id] || []).map((c) => ({ user_id: c.user_id, name: c.display_name })),
      },
      after: null,
    })
    if (auditError) {
      console.error('[admin-auth] delete_news audit failed:', auditError.message)
      return res.status(500).json({ error: 'Could not record the deletion, so the story was kept. Try again.' })
    }
    const { error } = await supabase.from('news').delete().eq('id', id)
    if (error) {
      console.error('[admin-auth] delete_news failed:', error.message)
      return res.status(500).json({ error: 'Could not delete this story. Try again.' })
    }
    return res.status(200).json({ success: true })
  }

  // list_news_comments: comments for moderation, newest first, 50 a page. `newsId` narrows to one story; `filter` is
  // visible (default), hidden or all. Editors see hidden comments and why they were hidden; readers never do (the
  // read policy and column grants of carefind_20270305 keep them from clients). Authors are looked up separately
  // (news_comments has two foreign keys to profiles).
  if (action === 'list_news_comments') {
    const gate = await requireNewsEditor()
    if (gate.status) return res.status(gate.status).json({ error: gate.error })
    const { newsId, filter = 'visible', page = 1 } = req.body
    if (newsId != null && !NEWS_UUID_RE.test(String(newsId))) return res.status(400).json({ error: 'A valid story id is required' })
    if (!['visible', 'hidden', 'all'].includes(filter)) return res.status(400).json({ error: 'Unknown filter' })
    const pageNo = Math.max(1, Math.min(1000, parseInt(page, 10) || 1))
    const from = (pageNo - 1) * 50
    let query = supabase.from('news_comments')
      .select('id, news_id, user_id, parent_id, content, created_at, deleted_at, hidden_at, hidden_by, hidden_reason', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, from + 49)
    if (newsId) query = query.eq('news_id', newsId)
    if (filter === 'visible') query = query.is('hidden_at', null)
    if (filter === 'hidden') query = query.not('hidden_at', 'is', null)
    const { data, error, count } = await query
    if (error) {
      console.error('[admin-auth] list_news_comments failed:', error.message)
      return res.status(500).json({ error: 'Could not load comments. Try again.' })
    }
    const rows = data || []
    const [profiles, hiders, storiesRes] = await Promise.all([
      authorProfiles(rows.map((c) => c.user_id)),
      adminNames(rows.map((c) => c.hidden_by)),
      rows.length
        ? supabase.from('news').select('id, headline, status').in('id', [...new Set(rows.map((c) => c.news_id))])
        : Promise.resolve({ data: [] }),
    ])
    if (storiesRes.error) console.error('[admin-auth] list_news_comments story lookup failed:', storiesRes.error.message)
    const stories = Object.fromEntries((storiesRes.data || []).map((n) => [n.id, n]))
    return res.status(200).json({
      comments: rows.map((c) => ({
        ...c,
        author_name: memberName(profiles[c.user_id]) || 'CareFind member',
        hidden_by_name: c.hidden_by ? hiders[c.hidden_by] || 'Admin' : null,
        story: stories[c.news_id] ? { id: c.news_id, headline: stories[c.news_id].headline, status: stories[c.news_id].status } : null,
      })),
      total: count || 0,
      page: pageNo,
      pageSize: 50,
    })
  }

  // moderate_news_comment: hide (with a reason the commenter is told) or restore a comment. public.news_admin_comment
  // re-checks the News permission, hides or restores the thread's replies with it, notifies, and writes the audit row.
  if (action === 'moderate_news_comment') {
    const gate = await requireNewsEditor()
    if (gate.status) return res.status(gate.status).json({ error: gate.error })
    const { id, decision, reason } = req.body
    if (!NEWS_UUID_RE.test(String(id || ''))) return res.status(400).json({ error: 'A valid comment id is required' })
    if (decision !== 'hide' && decision !== 'restore') return res.status(400).json({ error: 'Choose hide or restore' })
    if (decision === 'hide') {
      const r = typeof reason === 'string' ? reason.trim() : ''
      if (r.length < 3 || r.length > 500) return res.status(400).json({ error: 'Give a reason (3 to 500 characters).' })
    }
    const { data, error } = await supabase.rpc('news_admin_comment', {
      p_admin_id: gate.payload.adminId,
      p_comment: id,
      p_action: decision,
      p_reason: decision === 'hide' ? String(reason).trim() : null,
    })
    if (error) {
      if (error.code === 'P0002') return res.status(404).json({ error: 'This comment could not be found. It may have been deleted.' })
      const mapped = newsReviewError(error)
      return res.status(mapped.status).json({ error: mapped.status === 500 ? 'The comment could not be updated. Try again.' : mapped.error })
    }
    return res.status(200).json({ success: true, result: data })
  }

  // --- Stories ---

  if (action === 'create_story') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { title, body, imageUrl, bgColor } = req.body
    if (!title && !body && !imageUrl) return res.status(400).json({ error: 'title, body or imageUrl required' })
    const expiresAt = new Date(Date.now() + 24 * 3600000).toISOString()
    const { error } = await supabase.from('stories').insert({
      title: title || null, body: body || null, image_url: imageUrl || null,
      bg_color: bgColor || '#0f766e', is_platform: true, expires_at: expiresAt,
    })
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  // --------------------------------------------------------------------
  // Admin-only reads (moderation queues). These previously read directly
  // from the browser with the anon key too ΓÇö once RLS actually restricts
  // these tables to self-only/approved-only access (C14), these plain
  // reads would return nothing for an admin session, which has no real
  // Supabase Auth session behind it. Same fix as the writes above: read
  // via the service-role client instead.
  // --------------------------------------------------------------------

  if (action === 'list_posts') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { search, type, dateFrom, dateTo, limit: lim, offset } = req.body
    let query = supabase
      .from('posts')
      .select('id, content, post_type, created_at, user_id, image_url, image_urls, video_url, audio_url, theme, rating, view_count, subscriber_only')
      .order('created_at', { ascending: false })
      .limit(lim || 50)
    if (offset) query = query.range(offset, offset + (lim || 50) - 1)
    if (type && type !== 'all') query = query.eq('post_type', type)
    if (dateFrom) query = query.gte('created_at', dateFrom)
    if (dateTo) query = query.lte('created_at', dateTo + 'T23:59:59')
    if (search) query = query.ilike('content', `%${search}%`)
    const { data, error } = await query
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'list_user_profiles') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { search, verified, specialty, limit: lim, offset } = req.body
    let query = supabase
      .from('profiles')
      .select('id, full_name, display_name, is_verified, verification_label, specialty, location, website, created_at, cover_url')
      .order('created_at', { ascending: false })
      .limit(lim || 100)
    if (offset) query = query.range(offset, offset + (lim || 100) - 1)
    if (verified === 'verified') query = query.eq('is_verified', true)
    else if (verified === 'unverified') query = query.neq('is_verified', true)
    if (specialty) query = query.ilike('specialty', `%${specialty}%`)
    if (search) query = query.or(`full_name.ilike.%${search}%,display_name.ilike.%${search}%`)
    const { data, error } = await query
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'get_user_profile') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { userId } = req.body
    if (!userId) return res.status(400).json({ error: 'Missing userId' })
    const { data, error } = await supabase
      .from('profiles')
      .select('id, full_name, display_name, is_verified, verification_label, cover_url')
      .eq('id', userId)
      .single()
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ data: data || null })
  }

  if (action === 'get_user_posts') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { userId, limit: lim } = req.body
    if (!userId) return res.status(400).json({ error: 'Missing userId' })
    const { data, error } = await supabase
      .from('posts')
      .select('id, content, post_type, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(lim || 10)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'list_verification_requests') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    try {
      const { data, error } = await supabase.from('verification_requests').select('*').order('created_at', { ascending: false })
      if (error) return res.status(500).json({ error: `Failed to list verification requests: ${error.message}` })
      return res.status(200).json({ data: data || [] })
    } catch (err) {
      console.error('[admin-auth] list_verification_requests:', err)
      return res.status(500).json({ error: 'Internal server error while listing verification requests' })
    }
  }

  if (action === 'list_reports') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data } = await supabase.from('reports').select('*, posts(content)').order('created_at', { ascending: false }).limit(30)
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'list_transactions') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data, error } = await supabase.from('transactions').select('*').order('created_at', { ascending: false }).limit(50)
    // A database error used to be dropped on the floor and answered with 200 + [], which the UI renders as an empty
    // list. An operator cannot tell "no orders yet" from "the query is broken", so say which it is.
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'list_withdrawal_requests') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data } = await supabase.from('withdrawal_requests').select('*, profiles(full_name, display_name)').order('created_at', { ascending: false })
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'list_task_submissions') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data } = await supabase.from('task_submissions').select('*, tasks(title), profiles(full_name, display_name)').order('created_at', { ascending: false }).limit(20)
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'list_business_claims') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data } = await supabase.from('business_claims').select('*, businesses(name)').order('created_at', { ascending: false })
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'list_search_logs') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data } = await supabase.from('search_logs').select('id, query, category, results_count, found, user_id, created_at, profiles(full_name, display_name)').order('created_at', { ascending: false }).limit(300)
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'delete_story') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { id } = req.body
    if (!id) return res.status(400).json({ error: 'id required' })
    const { error } = await supabase.from('stories').delete().eq('id', id)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  // --------------------------------------------------------------------
  // Credential review (issue #5). The `credentials` bucket holds professional
  // licences, MDCN/PCN certificates and work IDs — identity documents — and
  // is now PRIVATE (20260822_credentials_bucket_hardening.sql). It used to be
  // a public bucket, so AdminPanel could link straight at credential_url and
  // so could anyone else who had or guessed that URL.
  //
  // Reviewers reach a document through here instead: this handler holds the
  // service-role key, so it is the one caller that can read another user's
  // object, and it hands back a URL that expires. Requires a valid admin
  // session, same as every other action above.
  // --------------------------------------------------------------------
  if (action === 'credential_url') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })

    const { requestId } = req.body
    if (!requestId) return res.status(400).json({ error: 'requestId required' })

    const { data: request, error: readError } = await supabase
      .from('verification_requests')
      .select('id, credential_url')
      .eq('id', requestId)
      .maybeSingle()
    if (readError) return res.status(400).json({ error: readError.message })
    if (!request || !request.credential_url) {
      return res.status(404).json({ error: 'This request has no credential document attached.' })
    }

    // Rows written before this change stored a full public URL; rows written
    // after store the bare object path. Accept both, and never let a stored
    // value walk out of the bucket.
    const stored = String(request.credential_url)
    const marker = '/credentials/'
    const idx = stored.indexOf(marker)
    const objectPath = (idx >= 0 ? stored.slice(idx + marker.length) : stored).replace(/^\/+/, '')
    if (!objectPath || objectPath.includes('..')) {
      return res.status(400).json({ error: 'Stored credential path is not usable.' })
    }

    const { data: signed, error: signError } = await supabase.storage
      .from('credentials')
      .createSignedUrl(objectPath, 300) // five minutes is long enough to review
    if (signError) return res.status(400).json({ error: signError.message })

    return res.status(200).json({ url: signed.signedUrl, expiresIn: 300 })
  }

  // --------------------------------------------------------------------
  // Shop / E-commerce admin (Spec A18)
  // --------------------------------------------------------------------
  if (action === 'list_ecommerce_applications') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data } = await supabase.from('ecommerce_applications').select('*, businesses(name, business_type, city, state)').order('created_at', { ascending: false }).limit(100)
    return res.status(200).json({ data: data || [] })
  }
  if (action === 'update_ecommerce_application') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { id, status, rejection_reason } = req.body
    if (!id || !status) return res.status(400).json({ error: 'id and status required' })
    const allowed = ['Approved','Rejected','Suspended','Under Review']
    if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid status' })
    const patch = { status, updated_at: new Date().toISOString(), reviewed_at: new Date().toISOString(), reviewer_id: payload.adminId }
    if (rejection_reason) patch.rejection_reason = rejection_reason
    const { error } = await supabase.from('ecommerce_applications').update(patch).eq('id', id)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }
  if (action === 'list_ecommerce_products_admin') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data } = await supabase.from('ecommerce_products').select('id,status,category,prescription_required,is_restricted,active_at,business_id,product_id, businesses(name), products(name,price,stock)').order('created_at', { ascending: false }).limit(100)
    return res.status(200).json({ data: data || [] })
  }
  if (action === 'moderate_ecommerce_product') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { id, is_restricted, status } = req.body
    if (!id) return res.status(400).json({ error: 'id required' })
    const patch = {}
    if (typeof is_restricted === 'boolean') patch.is_restricted = is_restricted
    if (status) patch.status = status
    patch.updated_at = new Date().toISOString()
    const { error } = await supabase.from('ecommerce_products').update(patch).eq('id', id)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }
  if (action === 'list_shop_orders_admin') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data, error } = await supabase.from('shop_orders').select('*, shop_order_items(*)').order('created_at', { ascending: false }).limit(50)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ data: data || [] })
  }
  if (action === 'admin_update_shop_order_status') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { orderId, status, note } = req.body
    if (!orderId || !status) return res.status(400).json({ error: 'orderId and status required' })
    const { error } = await supabase.rpc('update_shop_order_status', { p_order_id: orderId, p_to_status: status, p_changed_by: null, p_note: note || null })
    if (error) return res.status(400).json({ error: error.message })

    const NOTIF_MAP = {
      paid: 'payment_confirmed', accepted: 'order_processing', processing: 'order_processing',
      packed: 'order_packed', at_pickup_station: 'at_pickup_station',
      ready_for_pickup: 'ready_for_pickup', in_transit: 'out_for_delivery', delivered: 'order_delivered',
    }
    const NOTIF_MESSAGES = {
      payment_confirmed: 'Your payment has been confirmed.',
      order_processing: 'Your order is being processed.',
      order_packed: 'Your order has been packed.',
      at_pickup_station: 'Your order is now at the pickup station.',
      ready_for_pickup: 'Your order is ready for pickup.',
      out_for_delivery: 'Your order is out for delivery.',
      order_delivered: 'Your order has been delivered.',
    }
    const notifType = NOTIF_MAP[status]
    if (notifType) {
      const { data: order } = await supabase.from('shop_orders').select('customer_id').eq('id', orderId).maybeSingle()
      if (order?.customer_id) {
        try { await supabase.rpc('record_shop_notification', {
          p_order_id: orderId, p_notification_type: notifType,
          p_message: NOTIF_MESSAGES[notifType] || 'Order status updated.',
          p_recipient_id: order.customer_id,
        }) } catch {}
      }
    }
    if (status === 'delivered') {
      const { data: order } = await supabase.from('shop_orders').select('customer_id').eq('id', orderId).maybeSingle()
      if (order?.customer_id) {
        try { await supabase.rpc('record_shop_notification', {
          p_order_id: orderId, p_notification_type: 'review_request',
          p_message: 'How was your order? Leave a review to help other customers.',
          p_recipient_id: order.customer_id,
        }) } catch {}
      }
    }

    // Order status email: enqueued by DB trigger on shop_orders status change.
    // Trigger covers the admin handler AND CareHub vendor-side RPC calls.
    flushOutbox().catch((err) => {
      console.error('[admin-auth] outbox flush error:', err)
    })
    return res.status(200).json({ success: true })
  }

  // --- Shop Admin: Enhanced Order Management ---

  if (action === 'get_shop_order_detail') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { orderId } = req.body
    if (!orderId) return res.status(400).json({ error: 'orderId required' })
    const { data: order, error } = await supabase
      .from('shop_orders')
      .select('*, shop_order_items(*), shop_order_status_history(*), shop_payments(*), shop_pickup_stations(*), businesses!shop_orders_vendor_business_id_fkey(id, name, business_type, city, state, whatsapp, address)')
      .eq('id', orderId)
      .maybeSingle()
    if (error) return res.status(400).json({ error: error.message })
    if (!order) return res.status(404).json({ error: 'Order not found' })
    const { data: tracking } = await supabase.from('shop_order_tracking_events').select('*').eq('order_id', orderId).order('created_at')
    let notifications = []
    try { const r = await supabase.rpc('get_order_notification_history', { p_order_id: orderId }); notifications = r.data || [] } catch {}
    // shop_order_messages.sender_id references auth.users, not profiles, so profiles cannot be embedded in this select
    // (it failed with "Could not find a relationship ...", the error was ignored, and every order showed no messages).
    // Names are looked up separately and supplied as sender_name, the field the admin screen reads.
    const { data: rawMessages, error: messagesError } = await supabase.from('shop_order_messages').select('*').eq('order_id', orderId).order('created_at')
    if (messagesError) return res.status(400).json({ error: messagesError.message })
    const senderIds = [...new Set((rawMessages || []).map(m => m.sender_id).filter(Boolean))]
    const { data: senders } = senderIds.length ? await supabase.from('profiles').select('id, full_name, display_name').in('id', senderIds) : { data: [] }
    const senderById = new Map((senders || []).map(p => [p.id, p]))
    const messages = (rawMessages || []).map(m => { const p = senderById.get(m.sender_id); return { ...m, sender_name: p?.full_name || p?.display_name || null } })
    // customer_id points at auth.users, so the profile is fetched separately (an embedded `profiles!...` select here
    // fails outright and would take the whole detail view with it).
    let customer = null
    if (order.customer_id) {
      try {
        const { data: profileRow } = await supabase.from('profiles').select('id, full_name, display_name, email').eq('id', order.customer_id).maybeSingle()
        customer = profileRow || null
      } catch {
        // the order still renders with the name stored on the order itself
      }
    }
    return res.status(200).json({ data: { ...order, customer, tracking_events: tracking || [], notifications: notifications || [], messages: messages || [] } })
  }

  if (action === 'list_shop_orders_filtered') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { status, paymentStatus, vendorId, customerId, dateFrom, dateTo, search, limit: lim, offset = 0 } = req.body
    const pageSize = Math.min(200, Math.max(1, Number(lim) || 25))
    const pageOffset = Math.max(0, Number(offset) || 0)
    // `shop_orders.customer_id` is a FOREIGN KEY to auth.users, NOT to profiles — there is no relationship PostgREST
    // can use to embed `profiles` here. Naming one anyway makes the whole query fail with "Could not find a
    // relationship between 'shop_orders' and 'profiles'", which blanks the entire order list. (The same trap is
    // documented at get_shop_order_detail for shop_order_messages.sender_id.) The order already stores the customer's
    // name, and profiles are resolved separately below for the rows where it is missing.
    let query = supabase.from('shop_orders').select('*, shop_order_items(*), businesses!shop_orders_vendor_business_id_fkey(id, name, business_type, city)', { count: 'exact' }).order('created_at', { ascending: false }).order('id', { ascending: false }).range(pageOffset, pageOffset + pageSize - 1)
    if (status) query = query.eq('status', status)
    if (paymentStatus) query = query.eq('payment_status', paymentStatus)
    if (vendorId) query = query.eq('vendor_business_id', vendorId)
    if (customerId) query = query.eq('customer_id', customerId)
    if (dateFrom) query = query.gte('created_at', dateFrom)
    if (dateTo) query = query.lte('created_at', dateTo + 'T23:59:59')
    // Search covers order number, receipt/payment reference, customer name AND vendor name, which is what an operator
    // actually has when a customer calls. The vendor name lives on the embedded `businesses` row, so it needs its own
    // `businesses!inner(...)` clause to be filterable.
    const term = sanitiseOrderSearch(search)
    if (term) {
      query = query.or(
        `order_ref.ilike.%${term}%,payment_reference.ilike.%${term}%,paystack_reference.ilike.%${term}%,customer_name.ilike.%${term}%,businesses.name.ilike.%${term}%`
      )
    }
    const { data, count, error } = await query
    if (error) return res.status(400).json({ error: error.message })
    const rows = data || []
    // Fill in the customer's name only for the rows that lack one, by looking profiles up separately. A failure here is
    // cosmetic and must never cost the operator the order list.
    const missing = [...new Set(rows.filter((o) => !o.customer_name).map((o) => o.customer_id).filter(Boolean))]
    if (missing.length) {
      try {
        const { data: profiles } = await supabase.from('profiles').select('id, full_name, display_name').in('id', missing)
        const byId = new Map((profiles || []).map((p) => [p.id, p]))
        for (const o of rows) {
          if (!o.customer_name && o.customer_id) {
            const p = byId.get(o.customer_id)
            o.customer_name = p?.full_name || p?.display_name || null
          }
        }
      } catch {
        // leave the stored name as-is
      }
    }
    return res.status(200).json({ data: rows, count: count || 0, limit: pageSize, offset: pageOffset })
  }

  if (action === 'get_admin_shop_overview') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data, error } = await supabase.rpc('get_admin_shop_overview')
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ data: data || {} })
  }

  // --- Shop Admin: Customer Intelligence ---

  if (action === 'get_customer_purchase_history') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { customerId } = req.body
    if (!customerId) return res.status(400).json({ error: 'customerId required' })
    const { data: orders, error } = await supabase
      .from('shop_orders')
      .select('*, shop_order_items(*), businesses!shop_orders_vendor_business_id_fkey(id, name, business_type, city)')
      .eq('customer_id', customerId)
      .order('created_at', { ascending: false })
      .limit(200)
    if (error) return res.status(400).json({ error: error.message })
    let summary = {}
    try { const r = await supabase.rpc('get_customer_purchase_summary', { p_customer_id: customerId }); summary = r.data || {} } catch {}
    const { data: profile } = await supabase.from('profiles').select('id, full_name, display_name, email, phone').eq('id', customerId).maybeSingle()
    return res.status(200).json({ orders: orders || [], summary: summary || {}, profile: profile || {} })
  }

  if (action === 'list_shop_customers') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { search } = req.body
    const query = supabase.rpc('get_admin_shop_overview').then(() => null)
    const { data: orders } = await supabase
      .from('shop_orders')
      .select('customer_id, customer_name, total_kobo, status, created_at, vendor_business_id')
      .order('created_at', { ascending: false })
      .limit(1000)
    const customerMap = {}
    ;(orders || []).forEach(o => {
      if (!customerMap[o.customer_id]) {
        customerMap[o.customer_id] = { customer_id: o.customer_id, customer_name: o.customer_name, total_orders: 0, total_spent_kobo: 0, completed_orders: 0, last_order_at: null }
      }
      const c = customerMap[o.customer_id]
      if (o.status !== 'cancelled') { c.total_orders++; c.total_spent_kobo += (o.total_kobo || 0) }
      if (o.status === 'delivered') c.completed_orders++
      if (!c.last_order_at || o.created_at > c.last_order_at) c.last_order_at = o.created_at
      if (o.customer_name && !c.customer_name) c.customer_name = o.customer_name
    })
    let customers = Object.values(customerMap).sort((a, b) => b.total_spent_kobo - a.total_spent_kobo)
    if (search) {
      const q = search.toLowerCase()
      customers = customers.filter(c => (c.customer_name || '').toLowerCase().includes(q) || (c.customer_id || '').includes(q))
    }
    return res.status(200).json({ data: customers.slice(0, 100) })
  }

  // --- Shop Admin: Vendor & Fulfilment ---

  if (action === 'get_vendor_order_summary') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { vendorId } = req.body
    if (!vendorId) return res.status(400).json({ error: 'vendorId required' })
    const { data: biz } = await supabase.from('businesses').select('id, name, business_type, city, state, whatsapp, address').eq('id', vendorId).maybeSingle()
    const { data: orders } = await supabase.from('shop_orders').select('*, shop_order_items(*)').eq('vendor_business_id', vendorId).order('created_at', { ascending: false }).limit(200)
    const stats = { total_orders: 0, pending: 0, processing: 0, delivered: 0, cancelled: 0, revenue_kobo: 0 }
    ;(orders || []).forEach(o => {
      stats.total_orders++
      if (['pending_payment', 'paid'].includes(o.status)) stats.pending++
      else if (['accepted', 'processing', 'ready_for_pickup', 'in_transit'].includes(o.status)) stats.processing++
      else if (o.status === 'delivered') { stats.delivered++; stats.revenue_kobo += (o.total_kobo || 0) }
      else if (o.status === 'cancelled') stats.cancelled++
    })
    return res.status(200).json({ vendor: biz || {}, orders: orders || [], stats })
  }

  if (action === 'list_pickup_stations_admin') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data } = await supabase.from('shop_pickup_stations').select('*').order('name')
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'get_fulfilment_orders') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { status: filterStatus } = req.body
    const activeStatuses = ['paid', 'accepted', 'processing', 'packed', 'at_pickup_station', 'ready_for_pickup', 'in_transit']
    const query = supabase.from('shop_orders').select('*, shop_order_items(*), businesses!shop_orders_vendor_business_id_fkey(id, name, city), shop_pickup_stations(id, name, address, city), profiles!shop_orders_customer_id_fkey(id, full_name, display_name)').in('status', filterStatus ? [filterStatus] : activeStatuses).order('created_at', { ascending: false }).limit(200)
    const { data, error } = await query
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ data: data || [] })
  }

  // --- Shop Admin: Reports & History ---

  if (action === 'get_shop_reports') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { dateFrom, dateTo } = req.body
    let dateFilter = ''
    if (dateFrom && dateTo) dateFilter = `AND created_at >= '${dateFrom}' AND created_at <= '${dateTo}T23:59:59'`
    else if (dateFrom) dateFilter = `AND created_at >= '${dateFrom}'`
    else if (dateTo) dateFilter = `AND created_at <= '${dateTo}T23:59:59'`

    const { data: revenueByDay } = await supabase.rpc('get_admin_shop_overview').then(() => null)
    const { data: completedOrders } = await supabase
      .from('shop_orders').select('id, order_ref, total_kobo, commission_kobo, created_at, customer_name, businesses!shop_orders_vendor_business_id_fkey(name)')
      .eq('status', 'delivered').order('created_at', { ascending: false }).limit(200)
    const { data: topProducts } = await supabase
      .from('shop_order_items').select('product_name, quantity, line_total_kobo, shop_orders!inner(status, created_at)')
      .eq('shop_orders.status', 'delivered').order('line_total_kobo', { ascending: false }).limit(50)
    const productAgg = {}
    ;(topProducts || []).forEach(item => {
      if (dateFrom && item.shop_orders?.created_at < dateFrom) return
      if (dateTo && item.shop_orders?.created_at > dateTo + 'T23:59:59') return
      if (!productAgg[item.product_name]) productAgg[item.product_name] = { product_name: item.product_name, total_qty: 0, total_revenue_kobo: 0, order_count: 0 }
      productAgg[item.product_name].total_qty += item.quantity
      productAgg[item.product_name].total_revenue_kobo += item.line_total_kobo
      productAgg[item.product_name].order_count++
    })
    const topProductsList = Object.values(productAgg).sort((a, b) => b.total_revenue_kobo - a.total_revenue_kobo).slice(0, 20)

    const { data: allOrders } = await supabase
      .from('shop_orders').select('customer_id, customer_name, total_kobo, status, created_at')
      .order('created_at', { ascending: false }).limit(2000)
    const customerAgg = {}
    ;(allOrders || []).forEach(o => {
      if (o.status === 'cancelled') return
      if (dateFrom && o.created_at < dateFrom) return
      if (dateTo && o.created_at > dateTo + 'T23:59:59') return
      if (!customerAgg[o.customer_id]) customerAgg[o.customer_id] = { customer_id: o.customer_id, customer_name: o.customer_name, total_orders: 0, total_spent_kobo: 0 }
      customerAgg[o.customer_id].total_orders++
      customerAgg[o.customer_id].total_spent_kobo += (o.total_kobo || 0)
    })
    const topCustomersList = Object.values(customerAgg).sort((a, b) => b.total_spent_kobo - a.total_spent_kobo).slice(0, 20)

    const completedFiltered = (completedOrders || []).filter(o => {
      if (dateFrom && o.created_at < dateFrom) return false
      if (dateTo && o.created_at > dateTo + 'T23:59:59') return false
      return true
    })
    const totalRevenue = completedFiltered.reduce((s, o) => s + (o.total_kobo || 0), 0)
    const totalCommission = completedFiltered.reduce((s, o) => s + (o.commission_kobo || 0), 0)

    return res.status(200).json({
      summary: { total_completed: completedFiltered.length, total_revenue_kobo: totalRevenue, total_commission_kobo: totalCommission },
      completed_orders: completedFiltered,
      top_products: topProductsList,
      top_customers: topCustomersList,
    })
  }

  if (action === 'get_shop_product_views') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data } = await supabase
      .from('shop_product_views')
      .select('*, ecommerce_products(id, business_id, status, businesses(name))')
      .order('viewed_at', { ascending: false })
      .limit(200)
    const viewAgg = {}
    ;(data || []).forEach(v => {
      const pid = v.product_id
      if (!viewAgg[pid]) viewAgg[pid] = { product_id: pid, product_name: v.ecommerce_products?.id?.slice(0, 8) || pid.slice(0, 8), vendor_name: v.ecommerce_products?.businesses?.name || 'Unknown', view_count: 0, unique_users: new Set(), latest_view: null }
      viewAgg[pid].view_count++
      if (v.user_id) viewAgg[pid].unique_users.add(v.user_id)
      if (!viewAgg[pid].latest_view || v.viewed_at > viewAgg[pid].latest_view) viewAgg[pid].latest_view = v.viewed_at
    })
    const products = Object.values(viewAgg).map(p => ({ ...p, unique_users: p.unique_users.size })).sort((a, b) => b.view_count - a.view_count)
    return res.status(200).json({ data: products.slice(0, 50), raw_views: data || [] })
  }

  // --- Role & Permission Management ---

  if (action === 'list_admin_roles') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data } = await supabase.from('admin_roles').select('*').order('created_at')
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'create_admin_role') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload || payload.role !== 'super_admin') return res.status(403).json({ error: 'Only super admin can create roles' })
    const { name, description, carefindTabs } = req.body
    if (!name) return res.status(400).json({ error: 'Role name required' })
    const { data, error } = await supabase.from('admin_roles').insert({
      name: name.toLowerCase().replace(/\s+/g, '_'),
      description: description || '',
      is_system: false,
      carefind_tabs: carefindTabs || {},
      created_by: payload.adminId,
    }).select().maybeSingle()
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ data })
  }

  if (action === 'update_admin_role') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload || payload.role !== 'super_admin') return res.status(403).json({ error: 'Only super admin can update roles' })
    const { roleId, description, carefindTabs } = req.body
    if (!roleId) return res.status(400).json({ error: 'roleId required' })
    const patch = { updated_at: new Date().toISOString() }
    if (description !== undefined) patch.description = description
    if (carefindTabs !== undefined) patch.carefind_tabs = carefindTabs
    const { error } = await supabase.from('admin_roles').update(patch).eq('id', roleId)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'delete_admin_role') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload || payload.role !== 'super_admin') return res.status(403).json({ error: 'Only super admin can delete roles' })
    const { roleId } = req.body
    if (!roleId) return res.status(400).json({ error: 'roleId required' })
    const { data: roleCheck } = await supabase.from('admin_roles').select('is_system').eq('id', roleId).maybeSingle()
    if (roleCheck?.is_system) return res.status(400).json({ error: 'Cannot delete system roles' })
    const { error } = await supabase.from('admin_roles').delete().eq('id', roleId)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'assign_admin_role') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload || payload.role !== 'super_admin') return res.status(403).json({ error: 'Only super admin can assign roles' })
    const { staffId, roleId } = req.body
    if (!staffId || !roleId) return res.status(400).json({ error: 'staffId and roleId required' })
    const { data: roleData } = await supabase.from('admin_roles').select('name').eq('id', roleId).maybeSingle()
    const patch = { role_id: roleId, updated_at: new Date().toISOString() }
    if (roleData) patch.role = roleData.name
    const { error } = await supabase.from('admin_users').update(patch).eq('id', staffId)
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'get_admin_permissions') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data, error } = await supabase.rpc('get_admin_permissions', { p_admin_id: payload.adminId })
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ permissions: data || {} })
  }

  // --------------------------------------------------------------------
  // Audit Logging & Bulk Operations (Phase 3)
  // --------------------------------------------------------------------

  if (action === 'log_audit_action') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { auditAction, targetType, targetId, metadata } = req.body
    if (!auditAction || !targetType || !targetId) return res.status(400).json({ error: 'auditAction, targetType and targetId required' })
    const { error } = await supabase.from('admin_audit_log').insert({
      actor_admin_id: payload.adminId,
      action: auditAction,
      target_table: targetType,
      target_id: String(targetId),
      after: metadata || null,
    })
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  if (action === 'list_audit_logs') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { limit: lim, action: filterAction, target_type: filterTarget, dateFrom, dateTo } = req.body
    let query = supabase.from('admin_audit_log').select('id, actor_admin_id, action, target_table, target_id, after, created_at').order('created_at', { ascending: false }).limit(lim || 100)
    if (filterAction && filterAction !== 'all') query = query.eq('action', filterAction)
    if (filterTarget && filterTarget !== 'all') query = query.eq('target_table', filterTarget)
    if (dateFrom) query = query.gte('created_at', dateFrom)
    if (dateTo) query = query.lte('created_at', dateTo + 'T23:59:59')
    const { data, error } = await query
    if (error) return res.status(400).json({ error: error.message })
    // Resolve actor names from admin_users
    const actorIds = [...new Set((data || []).map(l => l.actor_admin_id).filter(Boolean))]
    const actorNames = {}
    if (actorIds.length) {
      const { data: admins } = await supabase.from('admin_users').select('id, full_name').in('id', actorIds)
      ;(admins || []).forEach(a => { actorNames[a.id] = a.full_name })
    }
    const enriched = (data || []).map(l => ({
      ...l,
      actor_name: actorNames[l.actor_admin_id] || 'Admin',
      target_type: l.target_table,
      metadata: l.after,
    }))
    return res.status(200).json({ data: enriched })
  }

  if (action === 'bulk_action') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { bulkAction, items } = req.body
    if (!bulkAction || !items?.length) return res.status(400).json({ error: 'bulkAction and items required' })

    const results = []
    let allSucceeded = true

    for (const item of items) {
      try {
        if (bulkAction === 'delete') {
          if (item.target_type === 'post') {
            const { error } = await supabase.from('posts').delete().eq('id', item.target_id)
            if (error) throw error
          } else if (item.target_type === 'user') {
            await supabase.from('post_reactions').delete().eq('user_id', item.target_id)
            await supabase.from('post_comments').delete().eq('user_id', item.target_id)
            await supabase.from('posts').delete().eq('user_id', item.target_id)
            const { error } = await supabase.from('profiles').delete().eq('id', item.target_id)
            if (error) throw error
          }
        } else if (bulkAction === 'approve') {
          if (item.target_type === 'verification') {
            const { error: e1 } = await supabase.from('verification_requests').update({ status: 'approved' }).eq('id', item.target_id)
            if (e1) throw e1
            const { error: e2 } = await supabase.from('profiles').update({ is_verified: true }).eq('id', item.target_id)
            if (e2) throw e2
          } else if (item.target_type === 'report') {
            const { error } = await supabase.from('reports').update({ status: 'resolved' }).eq('id', item.target_id)
            if (error) throw error
          }
        } else if (bulkAction === 'reject') {
          if (item.target_type === 'verification') {
            const { error } = await supabase.from('verification_requests').update({ status: 'rejected' }).eq('id', item.target_id)
            if (error) throw error
          }
        }

        await supabase.from('admin_audit_log').insert({
          actor_admin_id: payload.adminId,
          action: `bulk_${bulkAction}`,
          target_table: item.target_type,
          target_id: String(item.target_id),
          after: item.metadata || null,
        })
        results.push({ id: item.target_id, success: true })
      } catch (err) {
        allSucceeded = false
        results.push({ id: item.target_id, success: false, error: err.message })
      }
    }

    if (!allSucceeded) {
      return res.status(207).json({ success: false, results, message: 'Some operations failed. No further rollback was attempted. Individual results are in the results array.' })
    }
    return res.status(200).json({ success: true, results })
  }

  // --------------------------------------------------------------------
  // AI Copilot Intelligence (Phase 4)
  // --------------------------------------------------------------------

  if (action === 'analyze_sentiment') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { text } = req.body
    if (!text) return res.status(400).json({ error: 'text required' })
    const result = analyzeSentiment(text)
    await supabase.from('admin_audit_log').insert({
      actor_admin_id: payload.adminId,
      action: 'copilot_sentiment_analysis',
      target_table: 'copilot',
      target_id: 'sentiment',
      after: { text_preview: text.slice(0, 120), score: result.score, category: result.category },
    }).then(() => null).catch(() => null)
    return res.status(200).json(result)
  }

  if (action === 'get_recommendations') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { currentTab, recentActions } = req.body
    const recommendations = generateRecommendations(currentTab, recentActions || [])
    return res.status(200).json({ recommendations })
  }

  if (action === 'log_copilot_feedback') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { suggestionId, accepted, reasoning } = req.body
    if (suggestionId === undefined || accepted === undefined) return res.status(400).json({ error: 'suggestionId and accepted required' })
    const { error } = await supabase.from('admin_audit_log').insert({
      actor_admin_id: payload.adminId,
      action: accepted ? 'copilot_feedback_accept' : 'copilot_feedback_reject',
      target_table: 'copilot',
      target_id: String(suggestionId),
      after: { accepted, reasoning: reasoning || null, timestamp: new Date().toISOString() },
    })
    if (error) return res.status(400).json({ error: error.message })
    return res.status(200).json({ success: true })
  }

  return res.status(400).json({ error: 'Unknown action' })
}

// --- Sentiment Analysis Engine (regex-based, deterministic) ---

const TOXIC_WORDS = [
  'fuck', 'shit', 'damn', 'hell', 'ass', 'bitch', 'bastard', 'crap', 'piss',
  'stupid', 'idiot', 'moron', 'dumb', 'loser', 'pathetic', 'worthless', 'trash',
  'ugly', 'disgusting', 'hate', 'kill', 'die', 'murder', 'destroy', 'burn',
  'attack', 'fight', 'beat', 'punch', 'slap', 'kick', 'threat', 'warning',
  'rip', 'end you', 'shut up', 'go away', 'get lost', 'drop dead',
]

const HARASSMENT_WORDS = [
  'ugly', 'fat', 'skinny', 'short', 'tall', 'weak', ' pathetic', 'failure',
  'loser', 'nobody', 'nothing', 'waste', 'burden', 'annoying', 'stupid',
  'dumb', 'retard', 'slow', 'special needs', 'handicapped', 'cripple',
  'gay', 'fag', 'queer', 'dyke', 'tranny', 'slut', 'whore', 'ho',
  'nigger', 'nigga', 'spic', 'chink', 'kike', 'wetback', 'towelhead',
]

const SPAM_SIGNALS = [
  'buy now', 'limited time', 'act fast', 'click here', 'free money',
  'make money fast', 'work from home', 'no experience needed', 'join now',
  'earn cash', 'get rich', 'double your money', 'investment opportunity',
  'whatsapp me', 'dm me', 'follow me', 'check my profile', 'link in bio',
  'discount code', 'promo code', 'use code', 'shop now', 'order now',
]

function analyzeSentiment(text) {
  if (!text || typeof text !== 'string') {
    return { score: 0, category: 'neutral', confidence: 0, reason: 'No content to analyze' }
  }

  const lower = text.toLowerCase()
  const words = lower.split(/\s+/)
  const wordCount = words.length

  let toxicHits = 0
  let harassmentHits = 0
  let spamHits = 0
  const matchedPatterns = []

  for (const word of TOXIC_WORDS) {
    if (lower.includes(word)) {
      toxicHits++
      matchedPatterns.push(`toxic:${word}`)
    }
  }
  for (const word of HARASSMENT_WORDS) {
    if (lower.includes(word)) {
      harassmentHits++
      matchedPatterns.push(`harassment:${word}`)
    }
  }
  for (const phrase of SPAM_SIGNALS) {
    if (lower.includes(phrase)) {
      spamHits++
      matchedPatterns.push(`spam:${phrase}`)
    }
  }

  const toxicDensity = Math.min(toxicHits / Math.max(wordCount, 1) * 10, 1)
  const harassmentDensity = Math.min(harassmentHits / Math.max(wordCount, 1) * 10, 1)
  const spamDensity = Math.min(spamHits / Math.max(wordCount, 1) * 5, 1)

  const capsRatio = (text.replace(/[^A-Z]/g, '').length / Math.max(text.replace(/[^a-zA-Z]/g, '').length, 1))
  const exclamationCount = (text.match(/!/g) || []).length
  const capsBoost = capsRatio > 0.5 ? 0.2 : 0
  const exclamationBoost = Math.min(exclamationCount * 0.05, 0.15)

  const toxicScore = Math.min(toxicDensity + capsBoost + exclamationBoost, 1)
  const harassmentScore = Math.min(harassmentDensity + capsBoost, 1)
  const spamScore = Math.min(spamDensity + exclamationBoost, 1)

  const scores = [
    { category: 'toxic', score: toxicScore },
    { category: 'harassment', score: harassmentScore },
    { category: 'spam', score: spamScore },
  ]

  const top = scores.sort((a, b) => b.score - a.score)[0]
  const overallScore = Math.min(Math.max(toxicScore, harassmentScore, spamScore), 1)
  const confidence = Math.min(0.3 + (toxicHits + harassmentHits + spamHits) * 0.1, 0.95)

  let category = 'neutral'
  if (overallScore > 0.1) {
    category = top.category
  }

  const CATEGORY_LABELS = {
    toxic: 'Toxic content detected: contains aggressive or abusive language',
    harassment: 'Harassment detected: targets or attacks individuals',
    spam: 'Spam detected: promotional or unsolicited content',
    neutral: 'No significant issues detected',
  }

  return {
    score: Math.round(overallScore * 100) / 100,
    category,
    confidence: Math.round(confidence * 100) / 100,
    reason: CATEGORY_LABELS[category],
    matchedPatterns: matchedPatterns.slice(0, 5),
    breakdown: { toxic: Math.round(toxicScore * 100) / 100, harassment: Math.round(harassmentScore * 100) / 100, spam: Math.round(spamScore * 100) / 100 },
  }
}

function generateRecommendations(currentTab, recentActions) {
  const recommendations = []

  if (currentTab === 'reports' || currentTab === 'moderation') {
    recommendations.push({
      id: 'show_pending_reports',
      text: 'Show pending reports',
      reasoning: 'You\'re on the reports tab. Reviewing pending reports is the most common next action.',
      priority: 'high',
    })
    recommendations.push({
      id: 'analyze_top_report',
      text: 'Analyze top reported post for sentiment',
      reasoning: 'Sentiment analysis can help prioritize which reports to handle first.',
      priority: 'medium',
    })
  }

  if (currentTab === 'users') {
    recommendations.push({
      id: 'show_pending_verifications',
      text: 'Show pending verifications',
      reasoning: 'User management is often paired with verification review.',
      priority: 'medium',
    })
  }

  if (currentTab === 'news') {
    recommendations.push({
      id: 'show_pending_news',
      text: 'Show pending news submissions',
      reasoning: 'You\'re on the news tab. Reviewing submissions is the primary workflow.',
      priority: 'high',
    })
  }

  if (recentActions.length >= 3) {
    const lastThree = recentActions.slice(-3)
    const allApproved = lastThree.every(a => a.action === 'approve')
    const allRejected = lastThree.every(a => a.action === 'reject')

    if (allApproved) {
      recommendations.push({
        id: 'continue_approving',
        text: 'You might want to approve the next item. You have been approving recent ones.',
        reasoning: 'Pattern detected: you\'ve approved the last 3 items. This suggestion is based on your recent behavior.',
        priority: 'low',
      })
    }
    if (allRejected) {
      recommendations.push({
        id: 'consider_approving',
        text: 'Consider reviewing criteria. You have rejected the last 3 items.',
        reasoning: 'Pattern detected: you\'ve rejected the last 3 items. You may want to check if the criteria need adjustment.',
        priority: 'low',
      })
    }
  }

  if (recommendations.length === 0) {
    recommendations.push({
      id: 'generic_stats',
      text: 'Ask me about users, reports, or revenue',
      reasoning: 'No specific pattern detected. Here are some general things I can help with.',
      priority: 'info',
    })
  }

  return recommendations.sort((a, b) => {
    const order = { high: 0, medium: 1, low: 2, info: 3 }
    return (order[a.priority] ?? 3) - (order[b.priority] ?? 3)
  })
}
