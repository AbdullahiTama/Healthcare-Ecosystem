import { createClient } from '@supabase/supabase-js'
import { processBatch as flushOutbox } from '../_lib/emailService.js'
import { requireAdmin } from '../_lib/requireAdmin.js'
import healthcareAdminHandler, { HEALTHCARE_ADMIN_ACTIONS } from './healthcare-admin.js'
import { authorizeAdminAction, loadEffectivePermissions } from '../_lib/adminAuthorization.js'
import { runFinanceReconciliation } from '../_lib/financeReconcile.js'
import { decideAdminReject } from '../_lib/withdrawalAdmin.js'
import { settleWithdrawal } from '@care-ecosystem/shared-payments'
import { applyWithdrawalResult } from '../_lib/withdrawalEffects.js'
import { isKnownAction, sanitizePermissionInput, SUPER_ADMIN_ROLE } from '../../src/modules/admin/lib/adminAccess.js'
import { canAdvanceOrder, FULFILMENT_RANK } from '../../src/modules/admin/lib/orderFulfilment.js'
import { POST_EDIT_COLUMNS, sameVersion, validatePostEdit } from '../../src/modules/admin/lib/postEdit.js'
import { effectiveConfig, REASON_RANGE, validateExperimentUpdate, validateRankingConfig } from '../../src/modules/admin/lib/feedRankingRules.js'
import {
  STORY_COLUMNS, STORY_EDITABLE, PROMOTION_EDITABLE, PROMOTION_LIMITS,
  changedSince, diffRow, mergeEdit, validatePromotion, validateStory,
} from '../../src/modules/admin/lib/contentRules.js'

// A search term is interpolated into a PostgREST `.or(...)` filter string, whose grammar treats `,` `(` `)` and `.`
// as structure. A raw term could therefore append an OR branch (or a whole extra condition) and read past the
// intended filter. Keep only characters that can appear in a reference or a person's name; drop the rest.
function sanitiseOrderSearch(search) {
  const raw = String(search == null ? '' : search).trim()
  if (!raw) return ''
  return raw.replace(/[^A-Za-z0-9 _.\-+#@]/g, '').replace(/[%]/g, '').trim().slice(0, 80)
}

// Search inside an `.or(...)` or `.ilike` filter: letters, digits, spaces and a few name characters only. Dots are
// dropped too because `.or()` uses them as operators.
function sanitiseNameSearch(search) {
  return String(search == null ? '' : search).replace(/[^\p{L}\p{N} '\-@]/gu, '').trim().slice(0, 80)
}

// The statuses product_requests.status allows (carefind_20270312_product_requests.sql).
const PRODUCT_REQUEST_STATUSES = ['new', 'in_progress', 'found', 'not_available', 'closed']

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v)

function pageParams(body, { defaultSize = 25, maxSize = 100 } = {}) {
  const pageSize = Math.min(Math.max(parseInt(body.pageSize ?? body.limit, 10) || defaultSize, 1), maxSize)
  const page = Math.max(parseInt(body.page, 10) || 1, 1)
  const from = body.offset != null && body.page == null ? Math.max(parseInt(body.offset, 10) || 0, 0) : (page - 1) * pageSize
  return { pageSize, page, from, to: from + pageSize - 1 }
}

export default async function handler(req, res) {
  try {
    return await handleRequest(req, res)
  } catch (err) {
    console.error('[admin-auth] Unhandled error:', err)
    return res.status(500).json({ error: 'Internal server error. Try again.' })
  }
}

async function handleRequest(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(500).json({ error: 'Server misconfigured: missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY' })
  }

  const action = req.body?.action
  // Deny by default: an action outside the access map is refused before any database read.
  if (!isKnownAction(action)) return res.status(400).json({ error: 'Unknown action' })
  // Healthcare data actions (registry sync, matching, insurance listings, verification records) live in their own
  // module. It applies the same requireAdmin + authorizeAdminAction checks before doing anything.
  if (HEALTHCARE_ADMIN_ACTIONS.includes(action)) return healthcareAdminHandler(req, res)

  const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
  )

  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7).trim()
    : ''
  const { admin, status: adminStatus, error: authError } = await requireAdmin(req, supabase)
  if (adminStatus) return res.status(adminStatus).json({ error: authError })

  // The server is the authority: every action's permission (ADMIN_ACTIONS) is checked here, before the action reads
  // or writes anything. A failed permission lookup is a 500 and allows nothing.
  const decision = await authorizeAdminAction(supabase, admin, action)
  if (!decision.ok) return res.status(decision.status).json({ error: decision.error })
  const permissions = decision.permissions

  // requireAdmin() has already validated the bearer token against Supabase Auth and loaded the active admin row; the
  // per-action code below reads the caller from here instead of asking Auth again.
  async function verifyToken() {
    return admin ? { adminId: admin.id, role: admin.role } : null
  }

  // Sensitive operations are audited here, with the actor taken from the verified session, never from the browser.
  // An audit failure is logged; the change it describes has already happened, so the response still reports it.
  // Returns whether the entry was written, so an action can tell the admin when its trail is missing.
  async function audit(auditAction, targetTable, targetId, { before = null, after = null } = {}) {
    try {
      const { error } = await supabase.from('admin_audit_log').insert({
        actor_admin_id: admin.id,
        action: auditAction,
        target_table: targetTable,
        target_id: String(targetId),
        before,
        after,
      })
      if (error) {
        console.error(`[admin-auth] audit ${auditAction} failed:`, error.message)
        return false
      }
      return true
    } catch (err) {
      console.error(`[admin-auth] audit ${auditAction} threw:`, err?.message || err)
      return false
    }
  }

  const body = req.body || {}

  // A database or storage failure is logged here and answered with a plain message. Raw database errors can name
  // tables, columns and constraints, so they are never sent to the browser.
  function serviceFailure(err, status = 500) {
    console.error(`[admin-auth] ${action} failed:`, err?.code || '', err?.message || err)
    return res.status(status).json({ error: 'This could not be completed. Try again, and if it keeps failing, contact an operator.' })
  }

  if (action === 'verify') {
    let perms
    try {
      perms = await loadEffectivePermissions(supabase, admin)
    } catch {
      // Fail closed: no permission map means no sections, and the panel says why instead of opening anything.
      return res.status(500).json({ error: 'Could not load your admin permissions. Try again.' })
    }
    const { id, email, full_name, role, role_id, auth_user_id } = admin
    return res.status(200).json({ admin: { id, email, full_name, role, role_id, auth_user_id }, permissions: perms })
  }

  if (action === 'logout') {
    try {
      // Revokes this session's refresh token on Supabase Auth. Best effort: the client signs out locally either way.
      if (token) await supabase.auth.admin.signOut(token, 'local')
    } catch {
      // the session also expires on its own
    }
    return res.status(200).json({ ok: true })
  }

  // ---- Staff, teams and roles (super admin for every write) ----

  async function roleByName(name) {
    const { data, error } = await supabase.from('admin_roles').select('id, name, is_system').eq('name', name).maybeSingle()
    if (error) throw new Error('Could not read admin roles.')
    return data
  }

  async function activeSuperAdminCount() {
    const { count, error } = await supabase.from('admin_users').select('id', { count: 'exact', head: true }).eq('role', SUPER_ADMIN_ROLE).eq('is_active', true)
    if (error) throw new Error('Could not count super admins.')
    return count || 0
  }

  if (action === 'create_staff') {
    const newEmail = String(body.newEmail || '').trim().toLowerCase()
    const newPassword = String(body.newPassword || '')
    const newName = String(body.newName || '').trim()
    const newRole = String(body.newRole || '').trim()
    const teamId = body.teamId || null
    if (!newEmail || !newPassword || !newName || !newRole) return res.status(400).json({ error: 'Name, email, password and role are required.' })
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) return res.status(400).json({ error: 'Enter a valid email address.' })
    if (newPassword.length < 10) return res.status(400).json({ error: 'The password must be at least 10 characters.' })
    if (newName.length > 120) return res.status(400).json({ error: 'The name is too long.' })
    if (newRole === SUPER_ADMIN_ROLE) return res.status(400).json({ error: 'Create the account with another role, then grant super admin from the staff list.' })
    if (teamId !== null && !isUuid(teamId)) return res.status(400).json({ error: 'The team could not be found.' })

    // The role is resolved here, so the stored role_id is always the real id of the named role (custom roles included).
    let role
    try { role = await roleByName(newRole) } catch (err) { return res.status(500).json({ error: err.message }) }
    if (!role) return res.status(400).json({ error: 'That role does not exist.' })
    if (teamId) {
      const { data: team, error: teamError } = await supabase.from('admin_teams').select('id').eq('id', teamId).maybeSingle()
      if (teamError) return res.status(500).json({ error: 'Could not check the team.' })
      if (!team) return res.status(400).json({ error: 'The team could not be found.' })
    }

    const { data: createdUser, error: authCreateError } = await supabase.auth.admin.createUser({
      email: newEmail,
      password: newPassword,
      email_confirm: true,
    })
    if (authCreateError || !createdUser?.user) {
      const exists = /already (been )?registered|already exists/i.test(authCreateError?.message || '')
      if (exists) return res.status(409).json({ error: 'An account with that email already exists.' })
      return serviceFailure(authCreateError || new Error('createUser returned no user'), 502)
    }
    const insertData = {
      auth_user_id: createdUser.user.id,
      email: newEmail,
      full_name: newName,
      role: role.name,
      role_id: role.id,
      team_id: teamId,
      created_by: admin.id,
    }
    const { data: inserted, error } = await supabase.from('admin_users').insert(insertData).select('id').maybeSingle()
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
      // Database messages are not shown to the user: they can name constraints and columns.
      const duplicate = error.code === '23505'
      if (!duplicate) console.error('[admin-auth] create_staff insert failed:', error.message)
      return res.status(duplicate ? 409 : 400).json({
        error: duplicate ? 'An admin with that email already exists.' : 'Could not save the admin record. Nothing was created.',
      })
    }
    await audit('staff.create', 'admin_users', inserted?.id || createdUser.user.id, { after: { email: newEmail, role: role.name, team_id: teamId } })
    return res.status(200).json({ success: true })
  }

  if (action === 'list_staff') {
    const { data, error } = await supabase
      .from('admin_users')
      .select('id, email, full_name, role, role_id, team_id, is_active, last_login, created_at')
      .order('created_at')
    if (error) return res.status(500).json({ error: 'Could not load staff.' })
    return res.status(200).json({ staff: data || [] })
  }

  if (action === 'list_teams') {
    const { data, error } = await supabase.from('admin_teams').select('id, name, description, created_at').order('created_at')
    if (error) return res.status(500).json({ error: 'Could not load teams.' })
    return res.status(200).json({ teams: data || [] })
  }

  if (action === 'create_team') {
    const name = String(body.name || '').trim()
    if (!name) return res.status(400).json({ error: 'Team name required' })
    if (name.length > 80) return res.status(400).json({ error: 'The team name is too long.' })
    const { data, error } = await supabase.from('admin_teams').insert({ name, created_by: admin.id }).select('id').maybeSingle()
    if (error) return serviceFailure(error)
    await audit('team.create', 'admin_teams', data?.id || name, { after: { name } })
    return res.status(200).json({ success: true })
  }

  // Activate or deactivate a staff account. Refuses the caller's own account and the last active super admin, and
  // reports a failure if no row changed.
  if (action === 'toggle_staff') {
    const { staffId, isActive } = body
    if (!isUuid(staffId) || typeof isActive !== 'boolean') return res.status(400).json({ error: 'staffId and isActive (true or false) are required.' })
    if (staffId === admin.id) return res.status(400).json({ error: 'You cannot change your own account status.' })
    const { data: target, error: readError } = await supabase.from('admin_users').select('id, role, is_active').eq('id', staffId).maybeSingle()
    if (readError) return res.status(500).json({ error: 'Could not read the staff account.' })
    if (!target) return res.status(404).json({ error: 'Staff account not found.' })
    if (!isActive && target.role === SUPER_ADMIN_ROLE && target.is_active) {
      let supers
      try { supers = await activeSuperAdminCount() } catch (err) { return res.status(500).json({ error: err.message }) }
      if (supers <= 1) return res.status(409).json({ error: 'This is the last active super admin and cannot be deactivated.' })
    }
    const { data: updated, error } = await supabase.from('admin_users').update({ is_active: isActive }).eq('id', staffId).select('id, is_active')
    if (error) return res.status(500).json({ error: 'Could not update the staff account.' })
    if (!updated?.length) return res.status(404).json({ error: 'Staff account not found.' })
    await audit(isActive ? 'staff.activate' : 'staff.deactivate', 'admin_users', staffId, { before: { is_active: target.is_active }, after: { is_active: isActive } })
    return res.status(200).json({ success: true })
  }

  // Move a staff member to a team (or no team).
  if (action === 'update_staff') {
    const { staffId } = body
    const teamId = body.teamId === '' ? null : (body.teamId ?? null)
    if (!isUuid(staffId)) return res.status(400).json({ error: 'staffId is required.' })
    if (teamId !== null && !isUuid(teamId)) return res.status(400).json({ error: 'The team could not be found.' })
    if (teamId) {
      const { data: team, error: teamError } = await supabase.from('admin_teams').select('id').eq('id', teamId).maybeSingle()
      if (teamError) return res.status(500).json({ error: 'Could not check the team.' })
      if (!team) return res.status(400).json({ error: 'The team could not be found.' })
    }
    const { data: before, error: readError } = await supabase.from('admin_users').select('id, team_id').eq('id', staffId).maybeSingle()
    if (readError) return res.status(500).json({ error: 'Could not read the staff account.' })
    if (!before) return res.status(404).json({ error: 'Staff account not found.' })
    const { data: updated, error } = await supabase.from('admin_users').update({ team_id: teamId }).eq('id', staffId).select('id')
    if (error) return res.status(500).json({ error: 'Could not update the staff account.' })
    if (!updated?.length) return res.status(404).json({ error: 'Staff account not found.' })
    await audit('staff.team', 'admin_users', staffId, { before: { team_id: before.team_id }, after: { team_id: teamId } })
    return res.status(200).json({ success: true })
  }

  // ---- Business claims ----
  // The business is read from the claim, never taken from the browser, and only a pending claim can be decided.

  async function pendingClaim(claimId) {
    if (!isUuid(claimId)) return { status: 400, error: 'claimId is required.' }
    const { data, error } = await supabase.from('business_claims').select('id, status, business_id, user_id').eq('id', claimId).maybeSingle()
    if (error) return { status: 500, error: 'Could not read the claim.' }
    if (!data) return { status: 404, error: 'Claim not found.' }
    if (data.status !== 'pending') return { status: 409, error: `This claim was already ${data.status}.` }
    return { claim: data }
  }

  if (action === 'approve_claim') {
    const found = await pendingClaim(body.claimId)
    if (!found.claim) return res.status(found.status).json({ error: found.error })
    const { claim } = found
    if (!claim.business_id) return res.status(409).json({ error: 'This claim has no business attached.' })
    const { error: bizError } = await supabase.from('businesses').update({ visible_on_carefind: true }).eq('id', claim.business_id)
    if (bizError) return res.status(400).json({ error: `Could not update the business: ${bizError.message}` })
    const { error: claimError } = await supabase.from('business_claims').update({ status: 'approved' }).eq('id', claim.id).eq('status', 'pending')
    if (claimError) return res.status(400).json({ error: `Could not update the claim: ${claimError.message}` })
    await audit('claim.approve', 'business_claims', claim.id, { before: { status: 'pending' }, after: { status: 'approved', business_id: claim.business_id } })
    return res.status(200).json({ success: true })
  }

  if (action === 'reject_claim') {
    const found = await pendingClaim(body.claimId)
    if (!found.claim) return res.status(found.status).json({ error: found.error })
    const { error } = await supabase.from('business_claims').update({ status: 'rejected' }).eq('id', found.claim.id).eq('status', 'pending')
    if (error) return serviceFailure(error)
    await audit('claim.reject', 'business_claims', found.claim.id, { before: { status: 'pending' }, after: { status: 'rejected' } })
    return res.status(200).json({ success: true })
  }

  // ---- Professional verification ----
  // The user and profession come from the request row. The profile is updated first, so a failure leaves the request
  // pending (and retryable) rather than approved with an unverified profile.

  async function pendingVerification(id) {
    if (!isUuid(id)) return { status: 400, error: 'id is required' }
    const { data, error } = await supabase.from('verification_requests').select('id, status, user_id, profession, full_name').eq('id', id).maybeSingle()
    if (error) return { status: 500, error: 'Could not read the verification request.' }
    if (!data) return { status: 404, error: 'Verification request not found.' }
    if (data.status !== 'pending') return { status: 409, error: `This request was already ${data.status}.` }
    return { request: data }
  }

  if (action === 'approve_verification') {
    const found = await pendingVerification(body.id)
    if (!found.request) return res.status(found.status).json({ error: found.error })
    const { request } = found
    // The reviewer may correct the profession label; otherwise the one the professional submitted is used.
    const profession = String(body.profession || request.profession || '').trim().slice(0, 120)
    if (!request.user_id) return res.status(409).json({ error: 'This request is not linked to a user account.' })
    if (!profession) return res.status(400).json({ error: 'A profession is required' })
    const { data: profileRows, error: e2 } = await supabase.from('profiles').update({ is_verified: true, verification_label: profession, specialty: profession }).eq('id', request.user_id).select('id')
    if (e2) return res.status(400).json({ error: `Failed to update profile: ${e2.message}` })
    if (!profileRows?.length) return res.status(409).json({ error: 'The user profile for this request no longer exists.' })
    const { error: e1 } = await supabase.from('verification_requests').update({ status: 'approved' }).eq('id', request.id).eq('status', 'pending')
    if (e1) return res.status(400).json({ error: `Failed to update verification request: ${e1.message}` })
    await audit('verification.approve', 'verification_requests', request.id, { before: { status: 'pending' }, after: { status: 'approved', user_id: request.user_id, profession } })
    return res.status(200).json({ success: true })
  }

  if (action === 'reject_verification') {
    const found = await pendingVerification(body.id)
    if (!found.request) return res.status(found.status).json({ error: found.error })
    const { error } = await supabase.from('verification_requests').update({ status: 'rejected' }).eq('id', found.request.id).eq('status', 'pending')
    if (error) return serviceFailure(error)
    await audit('verification.reject', 'verification_requests', found.request.id, { before: { status: 'pending' }, after: { status: 'rejected', user_id: found.request.user_id } })
    return res.status(200).json({ success: true })
  }

  if (action === 'manual_verify') {
    const { userId } = body
    const specialty = String(body.specialty || '').trim().slice(0, 120)
    if (!isUuid(userId) || !specialty) return res.status(400).json({ error: 'userId and specialty required' })
    const { data: rows, error } = await supabase.from('profiles').update({ is_verified: true, verification_label: specialty, specialty }).eq('id', userId).select('id')
    if (error) return serviceFailure(error)
    if (!rows?.length) return res.status(404).json({ error: 'User not found.' })
    await audit('user.manual_verify', 'profiles', userId, { after: { is_verified: true, specialty } })
    return res.status(200).json({ success: true })
  }

  // ---- User accounts ----
  // Suspension is a Supabase Auth ban: it stops sign-in and token refresh for the period (an access token already
  // issued stays valid until it expires, at most an hour). Profiles have no suspension column.

  // -> null when the account may be suspended or deleted, else { status, error }.
  async function protectedAccountReason(userId) {
    if (admin.auth_user_id && userId === admin.auth_user_id) return { status: 409, error: 'You cannot do this to your own account.' }
    const { data, error } = await supabase.from('admin_users').select('id').eq('auth_user_id', userId).maybeSingle()
    if (error) return { status: 500, error: 'Could not check whether this is a staff account. Nothing was changed.' }
    if (data) return { status: 409, error: 'This is a staff account. Manage it from Teams & roles.' }
    return null
  }

  if (action === 'suspend_user') {
    const { userId } = body
    const days = parseInt(body.days, 10)
    if (!isUuid(userId)) return res.status(400).json({ error: 'userId is required.' })
    if (!Number.isInteger(days) || days < 1 || days > 365) return res.status(400).json({ error: 'Choose a suspension of 1 to 365 days.' })
    const refusal = await protectedAccountReason(userId)
    if (refusal) return res.status(refusal.status).json({ error: refusal.error })
    const { data, error } = await supabase.auth.admin.updateUserById(userId, { ban_duration: `${days * 24}h` })
    if (error) {
      console.error('[admin-auth] suspend_user failed:', error.message)
      return res.status(502).json({ error: 'Could not suspend the account. Try again.' })
    }
    await audit('user.suspend', 'auth.users', userId, { after: { days, banned_until: data?.user?.banned_until || null } })
    return res.status(200).json({ success: true, bannedUntil: data?.user?.banned_until || null })
  }

  if (action === 'unsuspend_user') {
    const { userId } = body
    if (!isUuid(userId)) return res.status(400).json({ error: 'userId is required.' })
    const { error } = await supabase.auth.admin.updateUserById(userId, { ban_duration: 'none' })
    if (error) {
      console.error('[admin-auth] unsuspend_user failed:', error.message)
      return res.status(502).json({ error: 'Could not lift the suspension. Try again.' })
    }
    await audit('user.unsuspend', 'auth.users', userId)
    return res.status(200).json({ success: true })
  }

  // Deleting an account deletes its Supabase Auth identity; the database cascades the profile, posts, follows and the
  // rest. Because that cascade would also erase wallets, transactions, withdrawals and orders, an account with any
  // money history is refused and must be suspended instead. Staff accounts and the caller's own are refused too.
  if (action === 'delete_user') {
    const { userId } = body
    if (!isUuid(userId)) return res.status(400).json({ error: 'userId required' })
    const refusal = await protectedAccountReason(userId)
    if (refusal) return res.status(refusal.status).json({ error: refusal.error })

    const checks = await Promise.all([
      supabase.from('wallets').select('balance').eq('user_id', userId),
      supabase.from('transactions').select('id', { count: 'exact', head: true }).eq('user_id', userId),
      supabase.from('withdrawal_requests').select('id', { count: 'exact', head: true }).eq('user_id', userId),
      supabase.from('shop_orders').select('id', { count: 'exact', head: true }).eq('customer_id', userId),
    ])
    if (checks.some((c) => c.error)) return res.status(500).json({ error: 'Could not check this account\'s records. Nothing was deleted.' })
    const [walletRes, txRes, wdRes, orderRes] = checks
    const balance = (walletRes.data || []).reduce((s, w) => s + (Number(w.balance) || 0), 0)
    const history = []
    if (balance > 0) history.push(`a wallet balance of ${balance} coins`)
    if (txRes.count) history.push(`${txRes.count} wallet transaction${txRes.count === 1 ? '' : 's'}`)
    if (wdRes.count) history.push(`${wdRes.count} withdrawal${wdRes.count === 1 ? '' : 's'}`)
    if (orderRes.count) history.push(`${orderRes.count} shop order${orderRes.count === 1 ? '' : 's'}`)
    if (history.length) {
      return res.status(409).json({
        error: `This account has ${history.join(', ')}. Deleting it would erase financial records, so suspend it instead.`,
        code: 'has_financial_history',
      })
    }

    const { data: profile } = await supabase.from('profiles').select('full_name, display_name').eq('id', userId).maybeSingle()
    const { error } = await supabase.auth.admin.deleteUser(userId)
    if (error) {
      console.error('[admin-auth] delete_user Auth deletion failed:', error.message)
      return res.status(502).json({ error: 'Could not delete the account. Nothing was deleted; try again.' })
    }
    await audit('user.delete', 'auth.users', userId, { before: { name: profile?.full_name || profile?.display_name || null } })
    return res.status(200).json({ success: true })
  }

  // ---- Posts and reports ----

  if (action === 'delete_post') {
    const { id } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'id required' })
    const { data: deleted, error } = await supabase.from('posts').delete().eq('id', id).select('id, user_id, post_type')
    if (error) return res.status(500).json({ error: 'Could not remove the post. Try again.' })
    if (!deleted?.length) return res.status(404).json({ error: 'This post no longer exists.' })
    // Open reports about the removed post are closed with the outcome that the content was removed.
    const { error: reportError } = await supabase.from('reports').update({ status: 'content_removed' }).eq('post_id', id).eq('status', 'pending')
    if (reportError) console.error('[admin-auth] closing reports for a deleted post failed:', reportError.message)
    await audit('post.delete', 'posts', id, { before: { user_id: deleted[0].user_id, post_type: deleted[0].post_type } })
    return res.status(200).json({ success: true })
  }

  // One post in full for the detail drawer: the post, its author's public profile, engagement counts, every report
  // about it and its admin history. Each part that fails is returned as null and named in `unavailable`, so the
  // drawer says what it could not load instead of showing an empty list or a zero.
  if (action === 'get_post_detail') {
    const { id } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'A valid post id is required.' })
    const { data: post, error } = await supabase.from('posts')
      .select('id, user_id, content, post_type, created_at, updated_at, image_url, image_urls, video_url, audio_url, theme, rating, view_count, repost_count, subscriber_only, is_premium, repost_of, repost_of_news, posted_as_type, posted_as_name, posted_as_title')
      .eq('id', id).maybeSingle()
    if (error) return serviceFailure(error)
    if (!post) return res.status(404).json({ error: 'This post no longer exists.' })

    const unavailable = []
    const part = async (name, run) => {
      try {
        const out = await run()
        if (out?.error) throw out.error
        return out
      } catch (err) {
        console.error(`[admin-auth] get_post_detail ${name} failed:`, err?.message || err)
        unavailable.push(name)
        return null
      }
    }
    const [author, reactions, comments, reports, history] = await Promise.all([
      post.user_id ? part('author', () => supabase.from('profiles').select('id, full_name, display_name, avatar_url, is_verified, verification_label, specialty').eq('id', post.user_id).maybeSingle()) : null,
      part('reactions', () => supabase.from('post_reactions').select('id', { count: 'exact', head: true }).eq('post_id', id)),
      part('comments', () => supabase.from('post_comments').select('id', { count: 'exact', head: true }).eq('post_id', id)),
      part('reports', () => supabase.from('reports').select('id, reporter_id, reason, status, created_at').eq('post_id', id).order('created_at', { ascending: false }).limit(50)),
      part('history', () => supabase.from('admin_audit_log').select('id, actor_admin_id, action, before, after, created_at').eq('target_table', 'posts').eq('target_id', id).order('created_at', { ascending: false }).limit(50)),
    ])
    let actorNames = {}
    if (history?.data?.length) {
      const ids = [...new Set(history.data.map((h) => h.actor_admin_id).filter(Boolean))]
      const names = await part('history_actors', () => supabase.from('admin_users').select('id, full_name, email').in('id', ids))
      actorNames = Object.fromEntries((names?.data || []).map((a) => [a.id, a.full_name || a.email]))
    }
    return res.status(200).json({
      data: {
        post,
        author: author?.data || null,
        engagement: {
          views: post.view_count ?? 0,
          reposts: post.repost_count ?? 0,
          reactions: reactions ? (reactions.count ?? 0) : null,
          comments: comments ? (comments.count ?? 0) : null,
        },
        reports: reports ? reports.data || [] : null,
        history: history ? (history.data || []).map((h) => ({ ...h, actor_name: actorNames[h.actor_admin_id] || 'Admin' })) : null,
        unavailable,
      },
    })
  }

  // Edit a member's post: text, and removing images. The editable fields and their checks are shared with the editor
  // (src/modules/admin/lib/postEdit.js); everything else on the post is refused.
  //
  // Stale edits: the editor sends the post's updated_at as it loaded it (null when the post has never been edited).
  // The server refuses with 409 when the stored value differs, and the UPDATE itself is conditional on the value it
  // read, so an edit that lands between this read and the write is not overwritten either. posts.updated_at is moved
  // by the seo_touch_updated_at trigger whenever the content or images change.
  if (action === 'update_post') {
    const { id, changes } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'A valid post id is required.' })
    if (!Object.prototype.hasOwnProperty.call(body, 'expectedUpdatedAt') || (body.expectedUpdatedAt !== null && typeof body.expectedUpdatedAt !== 'string')) {
      return res.status(400).json({ error: 'Reload the post before editing it.' })
    }
    const { data: current, error: readError } = await supabase.from('posts').select(POST_EDIT_COLUMNS).eq('id', id).maybeSingle()
    if (readError) return serviceFailure(readError)
    if (!current) return res.status(404).json({ error: 'This post no longer exists.' })
    if (!sameVersion(current.updated_at, body.expectedUpdatedAt)) {
      return res.status(409).json({ error: 'This post was changed after you opened it. Reload it to see the latest version, then make your edit again.', current })
    }
    const checked = validatePostEdit(current, changes, { logger: console })
    if (!checked.ok) return res.status(checked.status).json({ error: checked.error })

    let update = supabase.from('posts').update(checked.patch).eq('id', id)
    update = current.updated_at == null ? update.is('updated_at', null) : update.eq('updated_at', current.updated_at)
    const { data: saved, error: writeError } = await update.select(POST_EDIT_COLUMNS)
    if (writeError) return serviceFailure(writeError)
    if (!saved?.length) {
      return res.status(409).json({ error: 'This post was changed while you were saving. Reload it to see the latest version, then make your edit again.' })
    }
    const audited = await audit('post.update', 'posts', id, {
      before: { ...checked.before, updated_at: current.updated_at },
      after: { ...checked.after, updated_at: saved[0].updated_at },
    })
    // The author is told that staff changed their post, and where to see it. Best effort: the edit stands either way.
    if (current.user_id) {
      const { error: notifyError } = await supabase.from('notifications').insert({
        recipient_id: current.user_id,
        type: 'post_edited_by_admin',
        message: 'A CareFind moderator edited your post. Open it to see the current version.',
        link: `/post/${id}`,
      })
      if (notifyError) console.error('[admin-auth] post edit notification failed:', notifyError.message)
    }
    return res.status(200).json({ data: saved[0], audited })
  }

  // A report is closed with an outcome: `dismissed` (the content stays) or `content_removed` (use delete_post, which
  // closes it this way). The legacy value `resolved` is still read as closed.
  if (action === 'resolve_report') {
    const { id } = body
    const outcome = body.outcome || 'dismissed'
    if (!isUuid(id)) return res.status(400).json({ error: 'id required' })
    if (!['dismissed', 'content_removed'].includes(outcome)) return res.status(400).json({ error: 'outcome must be dismissed or content_removed' })
    const { data: rows, error } = await supabase.from('reports').update({ status: outcome }).eq('id', id).eq('status', 'pending').select('*')
    if (error) return res.status(500).json({ error: 'Could not update the report. Try again.' })
    if (!rows?.length) return res.status(409).json({ error: 'This report is no longer pending.' })
    await audit(`report.${outcome}`, 'reports', id, { before: { status: 'pending' }, after: { status: outcome, post_id: rows[0].post_id, news_id: rows[0].news_id ?? null } })
    return res.status(200).json({ success: true })
  }

  // ---- Reconciliation (Phase 11): what the money checks found, and what a person decided about it ----
  if (action === 'admin_list_reconciliation') {
    const status = body.status
    if (status !== undefined && !['open', 'acknowledged', 'resolved', 'dismissed'].includes(status)) return res.status(400).json({ error: 'invalid status' })
    const { data, error } = await supabase.rpc('list_reconciliation_findings', { p_status: status ?? null, p_limit: 200 })
    if (error) return res.status(500).json({ error: 'Could not load findings' })
    return res.status(200).json({ data: data || [] })
  }
  if (action === 'admin_update_reconciliation_finding') {
    const { id, op, note } = body
    if (!id || !['acknowledge', 'dismiss', 'reopen'].includes(op)) return res.status(400).json({ error: 'id and op (acknowledge | dismiss | reopen) required' })
    if (op === 'dismiss' && String(note || '').trim().length < 5) return res.status(400).json({ error: 'A dismissal needs a note explaining why' })
    const { data, error } = await supabase.rpc('update_reconciliation_finding', { p_id: id, p_action: op, p_note: note ? String(note).slice(0, 500) : null, p_by: admin.id })
    if (error) return serviceFailure(error)
    if (data === 'not_found') return res.status(404).json({ error: 'Finding not found' })
    return res.status(200).json({ success: true, result: data })
  }
  if (action === 'admin_run_reconciliation') {
    const report = await runFinanceReconciliation(supabase, { force: true })
    return res.status(report.failed?.length ? 207 : 200).json({ report })
  }

  // ---- Withdrawals ----
  // Withdrawals are paid out automatically by Paystack. An admin can only reject one that Paystack confirms did not
  // (and will not) pay: decideAdminReject asks Paystack first and blocks while a transfer may still be completing.
  // What an admin may do about an open withdrawal, decided exactly as reject_withdrawal decides it but changing nothing.
  // -> { decision: 'refund' | 'complete' | 'block', message }. The screen offers "Refund coins" only for 'refund';
  // reject_withdrawal asks Paystack again when it runs, so a stale answer here cannot cause a refund.
  if (action === 'check_withdrawal') {
    const { id } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'id required' })
    const { data: row, error: readError } = await supabase
      .from('withdrawal_requests')
      .select('id, status, paystack_reference, paystack_transfer_code, created_at, updated_at')
      .eq('id', id)
      .maybeSingle()
    if (readError) return res.status(500).json({ error: 'Could not read the withdrawal.' })
    if (!row) return res.status(404).json({ error: 'Withdrawal request not found' })
    if (!['reserved', 'processing'].includes(row.status)) return res.status(200).json({ decision: 'block', message: `This withdrawal is already ${row.status}.` })
    const d = await decideAdminReject(row)
    const message = d.action === 'refund'
      ? 'Paystack confirms this transfer did not and will not pay out. Refunding returns the coins to the member.'
      : d.message
    return res.status(200).json({ decision: d.action, message })
  }

  if (action === 'reject_withdrawal') {
    const { id } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'id required' })

    const { data: wdRow, error: readError } = await supabase
      .from('withdrawal_requests')
      .select('id, status, paystack_reference, paystack_transfer_code, created_at, updated_at')
      .eq('id', id)
      .maybeSingle()
    if (readError) return res.status(500).json({ error: 'Could not read the withdrawal.' })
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
      if (settled.result === 'completed') {
        await applyWithdrawalResult(supabase, 'success', settled)
        await audit('withdrawal.confirmed_paid', 'withdrawal_requests', id, { before: { status: wdRow.status }, after: { status: 'completed' } })
      }
      return res.status(409).json({ error: rejectDecision.message })
    }
    if (settled.result !== 'refunded') {
      return res.status(400).json({ error: settled.result === 'not_found' ? 'Withdrawal request not found' : `Already ${String(settled.result).replace('already_', '')}` })
    }
    await applyWithdrawalResult(supabase, 'failed', settled)
    await audit('withdrawal.reject', 'withdrawal_requests', id, { before: { status: wdRow.status }, after: { status: 'refunded' } })
    return res.status(200).json({ success: true })
  }

  // ---- Live broadcasts ----

  // Media posted by the admin panel is uploaded to the app's own public buckets first; only those URLs are accepted.
  // A public object in one of this project's own buckets: the bucket the panel uploads that kind of media to. Any
  // other bucket (for example a member's avatar or post media) is refused, so a story or promotion can only show a
  // file uploaded for it.
  function isOwnMediaUrl(url, bucket) {
    if (typeof url !== 'string' || url.length > 2048 || !bucket) return false
    try {
      const u = new URL(url)
      const base = new URL(process.env.SUPABASE_URL)
      const prefix = `/storage/v1/object/public/${bucket}/`
      return u.protocol === 'https:' && u.host === base.host && u.pathname.startsWith(prefix) && u.pathname.length > prefix.length && !u.pathname.includes('..')
    } catch {
      return false
    }
  }

  // Invites each guest; reports the guests whose invitation could not be recorded instead of claiming success.
  async function inviteGuests(showId, title, guestIds, inviteMessage) {
    const failed = []
    for (const guestId of (guestIds || [])) {
      if (!isUuid(guestId)) { failed.push(guestId); continue }
      const { error: pErr } = await supabase.from('live_participants').insert({ show_id: showId, user_id: guestId, role: 'guest' })
      const { error: nErr } = await supabase.from('notifications').insert({
        recipient_id: guestId, type: 'live_invite',
        message: inviteMessage(title),
        link: `/live-dashboard/${showId}`,
      })
      if (pErr || nErr) failed.push(guestId)
    }
    return failed
  }

  function parseGuestIds(value) {
    if (value == null) return []
    if (!Array.isArray(value) || value.length > 20 || !value.every(isUuid)) return null
    return [...new Set(value)]
  }

  if (action === 'list_live_shows') {
    const [activeRes, schedRes] = await Promise.all([
      supabase.from('live_shows').select('id, title, status, started_at, host_id, is_platform').eq('status', 'live').order('started_at', { ascending: false }),
      supabase.from('live_shows').select('id, title, status, scheduled_at, trailer_url, host_id, is_platform').eq('status', 'scheduled').order('scheduled_at', { ascending: true }),
    ])
    if (activeRes.error || schedRes.error) return res.status(500).json({ error: 'Could not load live shows.' })
    return res.status(200).json({ active: activeRes.data || [], scheduled: schedRes.data || [] })
  }

  // One show's control room: its items, comments and statistics, all filtered by that show id.
  if (action === 'get_live_control') {
    const { showId } = body
    if (!isUuid(showId)) return res.status(400).json({ error: 'showId required' })
    const [itemsRes, commentsRes, likeRes, shareRes, viewRes, giftRes] = await Promise.all([
      supabase.from('live_items').select('id, kind, content, created_at').eq('show_id', showId).order('created_at', { ascending: false }).limit(100),
      supabase.from('live_comments').select('id, content, hidden, created_at, user_id').eq('show_id', showId).order('created_at', { ascending: false }).limit(60),
      supabase.from('live_reactions').select('id', { count: 'exact', head: true }).eq('show_id', showId),
      supabase.from('live_shares').select('id', { count: 'exact', head: true }).eq('show_id', showId),
      supabase.from('live_views').select('id', { count: 'exact', head: true }).eq('show_id', showId),
      // gifts.live_show_id arrives with carefind_20270307_live_show_gifts (not applied yet); until then no gift can
      // reach a show, so a missing column means none, exactly as the public show page reads it (showRepository).
      supabase.from('gifts').select('coins').eq('live_show_id', showId),
    ])
    if (itemsRes.error || commentsRes.error) return res.status(500).json({ error: 'Could not load this show\'s control room.' })
    const names = await (async () => {
      const ids = [...new Set((commentsRes.data || []).map((c) => c.user_id).filter(Boolean))]
      if (!ids.length) return {}
      const { data } = await supabase.from('profiles').select('id, full_name, display_name').in('id', ids)
      return Object.fromEntries((data || []).map((p) => [p.id, p.full_name || p.display_name || null]))
    })()
    // A statistic that could not be read is null (shown as unavailable), never 0.
    const countOf = (r) => (r.error ? null : (r.count || 0))
    return res.status(200).json({
      showId,
      items: itemsRes.data || [],
      comments: (commentsRes.data || []).map((c) => ({ ...c, author_name: names[c.user_id] || null })),
      stats: {
        likes: countOf(likeRes),
        shares: countOf(shareRes),
        views: countOf(viewRes),
        gifts: giftRes.error
          ? (giftRes.error.code === '42703' ? 0 : null)
          : (giftRes.data || []).reduce((sum, g) => sum + (Number(g.coins) || 0), 0),
      },
    })
  }

  if (action === 'schedule_show') {
    const title = String(body.title || '').trim().slice(0, 140)
    const { scheduledAt, trailerUrl } = body
    const guestIds = parseGuestIds(body.guestIds)
    if (!title || !scheduledAt) return res.status(400).json({ error: 'title and scheduledAt required' })
    if (guestIds === null) return res.status(400).json({ error: 'Guests must be a list of up to 20 members.' })
    const when = new Date(scheduledAt)
    if (Number.isNaN(when.getTime()) || when.getTime() < Date.now() - 60_000) return res.status(400).json({ error: 'Choose a time in the future.' })
    if (trailerUrl && !isOwnMediaUrl(trailerUrl, 'live-media')) return res.status(400).json({ error: 'The trailer must be uploaded through the panel.' })
    const { data: show, error } = await supabase.from('live_shows').insert({
      title, status: 'scheduled', host_id: null, is_platform: true,
      scheduled_at: when.toISOString(), trailer_url: trailerUrl || null,
    }).select().maybeSingle()
    if (error || !show) return serviceFailure(error || new Error('no row returned'))
    const failedGuests = await inviteGuests(show.id, title, guestIds, t => `invited you to co-host an upcoming live: "${t}"`)
    await audit('live.schedule', 'live_shows', show.id, { after: { title, scheduled_at: show.scheduled_at } })
    return res.status(200).json({ success: true, show, failedGuests })
  }

  if (action === 'start_live_show') {
    const title = String(body.title || '').trim().slice(0, 140)
    const guestIds = parseGuestIds(body.guestIds)
    if (!title) return res.status(400).json({ error: 'title required' })
    if (guestIds === null) return res.status(400).json({ error: 'Guests must be a list of up to 20 members.' })
    const { data: show, error } = await supabase.from('live_shows').insert({
      title, status: 'live', host_id: null, is_platform: true, started_at: new Date().toISOString(),
    }).select().maybeSingle()
    if (error || !show) return serviceFailure(error || new Error('no row returned'))
    const failedGuests = await inviteGuests(show.id, title, guestIds, t => `invited you to co-host a live show: "${t}"`)
    await audit('live.start', 'live_shows', show.id, { after: { title } })
    return res.status(200).json({ success: true, show, failedGuests })
  }

  // Status changes only apply from the expected state, and report when nothing changed.
  async function moveShow(showId, fromStatus, patch, auditAction) {
    if (!isUuid(showId)) return res.status(400).json({ error: 'showId required' })
    const { data: rows, error } = await supabase.from('live_shows').update(patch).eq('id', showId).eq('status', fromStatus).select('id')
    if (error) return serviceFailure(error)
    if (!rows?.length) return res.status(409).json({ error: `This show is no longer ${fromStatus}.` })
    await audit(auditAction, 'live_shows', showId, { before: { status: fromStatus }, after: { status: patch.status } })
    return res.status(200).json({ success: true })
  }

  if (action === 'start_scheduled_show') {
    return moveShow(body.showId, 'scheduled', { status: 'live', started_at: new Date().toISOString() }, 'live.start_scheduled')
  }

  if (action === 'cancel_scheduled_show') {
    return moveShow(body.showId, 'scheduled', { status: 'ended', ended_at: new Date().toISOString() }, 'live.cancel')
  }

  if (action === 'end_live_show') {
    return moveShow(body.showId, 'live', { status: 'ended', ended_at: new Date().toISOString() }, 'live.end')
  }

  if (action === 'post_live_item') {
    const { showId, kind } = body
    const content = typeof body.content === 'string' ? body.content.trim() : ''
    const KINDS = ['text', 'image', 'voice', 'video', 'slide']
    if (!isUuid(showId) || !KINDS.includes(kind) || !content) return res.status(400).json({ error: 'showId, kind and content required' })
    if (kind === 'text' && content.length > 2000) return res.status(400).json({ error: 'The message is too long.' })
    if (kind !== 'text') {
      const url = kind === 'slide' ? content.split('|||')[0] : content
      if (!isOwnMediaUrl(url, 'live-media')) return res.status(400).json({ error: 'Media must be uploaded through the panel.' })
    }
    const { data: show, error: showError } = await supabase.from('live_shows').select('id, status').eq('id', showId).maybeSingle()
    if (showError) return res.status(500).json({ error: 'Could not read the show.' })
    if (!show || show.status !== 'live') return res.status(409).json({ error: 'This show is not live.' })
    const { error } = await supabase.from('live_items').insert({ show_id: showId, sender_id: null, kind, content })
    if (error) return serviceFailure(error)
    return res.status(200).json({ success: true })
  }

  if (action === 'hide_live_comment') {
    const { id } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'id required' })
    const { data: rows, error } = await supabase.from('live_comments').update({ hidden: true }).eq('id', id).select('id, show_id')
    if (error) return serviceFailure(error)
    if (!rows?.length) return res.status(404).json({ error: 'Comment not found.' })
    await audit('live.hide_comment', 'live_comments', id, { after: { hidden: true, show_id: rows[0].show_id } })
    return res.status(200).json({ success: true })
  }

  // ---- Promotions ----

  // --- Promotions ---
  // Rules: src/modules/admin/lib/contentRules.js (validatePromotion). Scheduling a start needs the starts_at column from
  // supabase/migrations/carefind_20270311_stories_promotions_hardening.sql; until it is applied a start is refused, not
  // dropped, and the list says scheduling is unavailable.
  const PROMOTION_BASE_COLUMNS = 'id, title, image_url, link_url, created_at, expires_at'
  const isMissingColumn = (e) => e?.code === '42703' || e?.code === 'PGRST204'
  let promotionScheduling = null
  async function hasPromotionScheduling() {
    if (promotionScheduling !== null) return promotionScheduling
    const { error } = await supabase.from('promotions').select('id, starts_at').limit(1)
    if (error && !isMissingColumn(error)) throw error
    promotionScheduling = !error
    return promotionScheduling
  }
  const promotionColumns = (scheduling) => (scheduling ? `${PROMOTION_BASE_COLUMNS}, starts_at` : PROMOTION_BASE_COLUMNS)
  const isOwnPromoImage = (u) => isOwnMediaUrl(u, 'promo-images')

  if (action === 'list_promotions') {
    let scheduling
    try { scheduling = await hasPromotionScheduling() } catch (err) { return serviceFailure(err) }
    const { data, error } = await supabase.from('promotions').select(promotionColumns(scheduling)).order('created_at', { ascending: false }).limit(200)
    if (error) return res.status(500).json({ error: 'Could not load promotions.' })
    return res.status(200).json({ data: data || [], scheduling })
  }

  if (action === 'create_promotion') {
    let scheduling
    try { scheduling = await hasPromotionScheduling() } catch (err) { return serviceFailure(err) }
    // A run length in days (1-90, default 7) from the start, unless an end time is given.
    let expiresAt = body.expiresAt ?? null
    if (expiresAt === null) {
      const days = body.days === undefined || body.days === null ? 7 : Number(body.days)
      if (!Number.isInteger(days) || days < PROMOTION_LIMITS.minDays || days > PROMOTION_LIMITS.maxDays) return res.status(400).json({ error: 'Choose between 1 and 90 days.' })
      const from = typeof body.startsAt === 'string' && !Number.isNaN(Date.parse(body.startsAt)) ? Math.max(Date.parse(body.startsAt), Date.now()) : Date.now()
      expiresAt = new Date(from + days * 86400000).toISOString()
    }
    const check = validatePromotion({ title: body.title ?? null, linkUrl: body.linkUrl ?? null, imageUrl: body.imageUrl ?? null, startsAt: body.startsAt ?? null, expiresAt }, { isOwnImage: isOwnPromoImage, scheduling })
    if (!check.ok) return res.status(400).json({ error: check.error, field: check.field })
    const { data, error } = await supabase.from('promotions').insert(check.row).select('id').maybeSingle()
    if (error) return serviceFailure(error)
    const audited = await audit('promotion.create', 'promotions', data?.id || check.row.title, { after: check.row })
    return res.status(200).json({ success: true, id: data?.id || null, audited })
  }

  // update_promotion: title, link, image (replace or remove), start (when scheduling exists) and end. The browser sends
  // the values it showed (`expected`); if anyone changed the promotion since, nothing is written and the current values
  // come back with a 409. The update itself is conditional on those values, so two saves cannot both win.
  if (action === 'update_promotion') {
    const { id, changes, expected } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'A valid promotion id is required.' })
    let scheduling
    try { scheduling = await hasPromotionScheduling() } catch (err) { return serviceFailure(err) }
    const editable = scheduling ? PROMOTION_EDITABLE : Object.fromEntries(Object.entries(PROMOTION_EDITABLE).filter(([k]) => k !== 'startsAt'))
    const columns = promotionColumns(scheduling)
    const { data: current, error: readError } = await supabase.from('promotions').select(columns).eq('id', id).maybeSingle()
    if (readError) return serviceFailure(readError)
    if (!current) return res.status(404).json({ error: 'This promotion could not be found. It may have been deleted.' })
    const tracked = Object.values(editable)
    if (changedSince(current, expected, tracked).length) {
      return res.status(409).json({ error: 'Someone changed this promotion after you opened it.', code: 'stale', current })
    }
    if (changes && Object.prototype.hasOwnProperty.call(changes, 'startsAt') && !scheduling) {
      return res.status(503).json({ error: 'Scheduling a start needs a database update that has not been applied yet.', code: 'migration_pending' })
    }
    const merged = mergeEdit(current, changes, editable)
    if (!merged.ok) return res.status(merged.status).json({ error: merged.error })
    const datesChanged = ['startsAt', 'expiresAt'].some((k) => Object.prototype.hasOwnProperty.call(changes, k))
    const check = validatePromotion(merged.merged, { isOwnImage: isOwnPromoImage, scheduling, checkDates: datesChanged })
    if (!check.ok) return res.status(400).json({ error: check.error, field: check.field })
    const patch = diffRow(current, check.row)
    if (!Object.keys(patch).length) return res.status(200).json({ success: true, data: current, unchanged: true })
    let q = supabase.from('promotions').update(patch).eq('id', id)
    for (const c of tracked) q = current[c] === null || current[c] === undefined ? q.is(c, null) : q.eq(c, current[c])
    const { data: rows, error } = await q.select(columns)
    if (error) return serviceFailure(error)
    if (!rows?.length) return res.status(409).json({ error: 'Someone changed this promotion after you opened it.', code: 'stale' })
    const before = Object.fromEntries(Object.keys(patch).map((c) => [c, current[c] ?? null]))
    const audited = await audit('promotion.update', 'promotions', id, { before, after: patch })
    return res.status(200).json({ success: true, data: rows[0], audited })
  }

  if (action === 'delete_promotion') {
    const { id } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'id required' })
    const { data: rows, error } = await supabase.from('promotions').delete().eq('id', id).select('id, title')
    if (error) return serviceFailure(error)
    if (!rows?.length) return res.status(404).json({ error: 'Promotion not found.' })
    await audit('promotion.delete', 'promotions', id, { before: { title: rows[0].title } })
    return res.status(200).json({ success: true })
  }

  // --- News ---
  // Every News action needs the `news` permission (get_admin_permissions), not just any admin session. Review writes go
  // through public.news_admin_review (service role only), which re-checks the permission, validates the content with
  // the same rules authors face, records the revision and the audit row, and notifies the author. See
  // supabase/migrations/carefind_20270303_news_editorial_workflow.sql and docs/carefind/CAREFIND_TECHNICAL_DECISIONS.md.

  // The central check above has already required `news` (ADMIN_ACTIONS); this keeps the News actions' own guard and
  // its message without a second permission read.
  async function requireNewsEditor() {
    if (permissions?.news !== true) return { status: 403, error: 'Your admin role does not include News.' }
    return { payload: { adminId: admin.id, role: admin.role } }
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

  // ---- Health content labels (Phase 11.3; carefind_20270414_referrals_and_health_content.sql) ----
  // list_news_reviewers: the professionals CareFind has verified, who may be named as an article's clinical reviewer.
  if (action === 'list_news_reviewers') {
    const gate = await requireNewsEditor()
    if (gate.status) return res.status(gate.status).json({ error: gate.error })
    const { data, error } = await supabase.from('profiles')
      .select('id, display_name, full_name, verification_label, specialty')
      .eq('is_verified', true).order('full_name', { ascending: true }).limit(500)
    if (error) return res.status(500).json({ error: 'Could not load verified professionals.' })
    return res.status(200).json({ data: data || [] })
  }

  // set_news_label: news | official_public_health (source + https link) | clinician_reviewed (a verified reviewer;
  // the review is dated now) | sponsored (sponsor's name). The database checks everything again and records the label;
  // the audit row records who set what.
  if (action === 'set_news_label') {
    const gate = await requireNewsEditor()
    if (gate.status) return res.status(gate.status).json({ error: gate.error })
    const { id, label } = body
    if (!NEWS_UUID_RE.test(String(id || ''))) return res.status(400).json({ error: 'A valid story id is required' })
    if (!['news', 'official_public_health', 'clinician_reviewed', 'sponsored'].includes(label)) {
      return res.status(400).json({ error: 'Choose a content label.' })
    }
    const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
    const reviewerId = label === 'clinician_reviewed' ? String(body.reviewerId || '') : ''
    if (label === 'clinician_reviewed' && !NEWS_UUID_RE.test(reviewerId)) return res.status(400).json({ error: 'Choose the reviewer.' })
    const { data: before } = await supabase.from('news')
      .select('content_label, label_source_name, sponsor_name, clinical_reviewer_id').eq('id', id).maybeSingle()
    const { data, error } = await supabase.rpc('news_set_content_label', {
      p_admin_id: gate.payload.adminId,
      p_id: id,
      p_label: label,
      p_source_name: label === 'official_public_health' ? text(body.sourceName, 200) : null,
      p_source_url: label === 'official_public_health' ? text(body.sourceUrl, 500) : null,
      p_sponsor_name: label === 'sponsored' ? text(body.sponsorName, 200) : null,
      p_reviewer_id: label === 'clinician_reviewed' ? reviewerId : null,
    })
    if (error) {
      if (['PGRST202', '42883'].includes(error.code)) {
        return res.status(503).json({ error: 'Content labels are not available yet: the database update for them has not been applied.' })
      }
      const mapped = newsReviewError(error)
      return res.status(mapped.status).json({ error: mapped.error })
    }
    await audit('news.label', 'news', id, { before: before || null, after: data })
    return res.status(200).json({ success: true, label: data })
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

  // ---- Stories ----

  if (action === 'list_stories') {
    const { data, error } = await supabase
      .from('stories')
      .select(STORY_COLUMNS)
      .eq('is_platform', true)
      .order('created_at', { ascending: false })
      .limit(100)
    if (error) return res.status(500).json({ error: 'Could not load stories.' })
    return res.status(200).json({ data: data || [] })
  }

  // create_story / update_story. Rules: src/modules/admin/lib/contentRules.js (validateStory). Only platform stories are
  // managed here; members' own stories are theirs.
  const isOwnStoryImage = (u) => isOwnMediaUrl(u, 'story-images')

  if (action === 'create_story') {
    const check = validateStory({ title: body.title ?? null, body: body.body ?? null, imageUrl: body.imageUrl ?? null, bgColor: body.bgColor ?? null, expiresAt: body.expiresAt ?? null }, { isOwnImage: isOwnStoryImage })
    if (!check.ok) return res.status(400).json({ error: check.error, field: check.field })
    const { data, error } = await supabase.from('stories').insert({ ...check.row, is_platform: true }).select('id').maybeSingle()
    if (error) return serviceFailure(error)
    const audited = await audit('story.create', 'stories', data?.id || 'story', { after: { title: check.row.title, has_image: Boolean(check.row.image_url), expires_at: check.row.expires_at } })
    return res.status(200).json({ success: true, id: data?.id || null, audited })
  }

  // update_story: title, text, background, image (keep, replace or remove) and end time, on a platform story. Same
  // concurrency rule as update_promotion: `expected` must match what is stored, and the write is conditional on it.
  if (action === 'update_story') {
    const { id, changes, expected } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'A valid story id is required.' })
    const { data: current, error: readError } = await supabase.from('stories').select(STORY_COLUMNS).eq('id', id).eq('is_platform', true).maybeSingle()
    if (readError) return serviceFailure(readError)
    if (!current) return res.status(404).json({ error: 'This story could not be found. It may have been deleted.' })
    const tracked = Object.values(STORY_EDITABLE)
    if (changedSince(current, expected, tracked).length) {
      return res.status(409).json({ error: 'Someone changed this story after you opened it.', code: 'stale', current })
    }
    const merged = mergeEdit(current, changes, STORY_EDITABLE)
    if (!merged.ok) return res.status(merged.status).json({ error: merged.error })
    const check = validateStory(merged.merged, { isOwnImage: isOwnStoryImage, checkDates: Object.prototype.hasOwnProperty.call(changes, 'expiresAt') })
    if (!check.ok) return res.status(400).json({ error: check.error, field: check.field })
    const patch = diffRow(current, check.row)
    if (!Object.keys(patch).length) return res.status(200).json({ success: true, data: current, unchanged: true })
    let q = supabase.from('stories').update(patch).eq('id', id).eq('is_platform', true)
    for (const c of tracked) q = current[c] === null || current[c] === undefined ? q.is(c, null) : q.eq(c, current[c])
    const { data: rows, error } = await q.select(STORY_COLUMNS)
    if (error) return serviceFailure(error)
    if (!rows?.length) return res.status(409).json({ error: 'Someone changed this story after you opened it.', code: 'stale' })
    const before = Object.fromEntries(Object.keys(patch).map((c) => [c, current[c] ?? null]))
    const audited = await audit('story.update', 'stories', id, { before, after: patch })
    return res.status(200).json({ success: true, data: rows[0], audited })
  }

  if (action === 'delete_story') {
    const { id } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'id required' })
    const { data: rows, error } = await supabase.from('stories').delete().eq('id', id).select('id, title, is_platform')
    if (error) return serviceFailure(error)
    if (!rows?.length) return res.status(404).json({ error: 'Story not found.' })
    await audit('story.delete', 'stories', id, { before: { title: rows[0].title, is_platform: rows[0].is_platform } })
    return res.status(200).json({ success: true })
  }

  // ---- Lists read with the service role (RLS would hide most rows from the admin's own session) ----
  // Every list reports a database error as an error, never as an empty list, and returns the total count so the
  // panel can say "showing 25 of 340".

  if (action === 'list_posts') {
    const { type, dateFrom, dateTo } = body
    const search = sanitiseNameSearch(body.search)
    const { from, to } = pageParams(body, { defaultSize: 25, maxSize: 100 })
    let query = supabase
      .from('posts')
      .select('id, content, post_type, created_at, updated_at, user_id, image_url, image_urls, video_url, audio_url, theme, rating, view_count, repost_count, subscriber_only, posted_as_name', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, to)
    if (type && type !== 'all') query = query.eq('post_type', String(type).slice(0, 40))
    if (dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) query = query.gte('created_at', dateFrom)
    if (dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo)) query = query.lte('created_at', dateTo + 'T23:59:59')
    if (search) query = query.ilike('content', `%${search}%`)
    const { data, error, count } = await query
    if (error) return res.status(500).json({ error: 'Could not load posts.' })
    // Authors' public names for the page, in one read. If it fails the posts are still listed and the panel says the
    // names are missing, rather than showing every post as anonymous.
    const authorIds = [...new Set((data || []).map((p) => p.user_id).filter(Boolean))]
    let authors = {}
    let authorsUnavailable = false
    if (authorIds.length) {
      const { data: profiles, error: authorError } = await supabase.from('profiles').select('id, full_name, display_name, is_verified').in('id', authorIds)
      if (authorError) {
        console.error('[admin-auth] list_posts author lookup failed:', authorError.message)
        authorsUnavailable = true
      } else {
        authors = Object.fromEntries((profiles || []).map((p) => [p.id, { id: p.id, name: p.full_name || p.display_name || null, is_verified: Boolean(p.is_verified) }]))
      }
    }
    const rows = (data || []).map((p) => ({ ...p, author: authors[p.user_id] || null }))
    return res.status(200).json({ data: rows, count: count ?? null, authorsUnavailable })
  }

  if (action === 'list_user_profiles') {
    const { verified } = body
    const search = sanitiseNameSearch(body.search)
    const specialty = sanitiseNameSearch(body.specialty)
    const { from, to } = pageParams(body, { defaultSize: 25, maxSize: 100 })
    let query = supabase
      .from('profiles')
      .select('id, full_name, display_name, is_verified, verification_label, specialty, location, website, created_at, avatar_url', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, to)
    if (verified === 'verified') query = query.eq('is_verified', true)
    else if (verified === 'unverified') query = query.or('is_verified.is.null,is_verified.eq.false')
    if (specialty) query = query.ilike('specialty', `%${specialty}%`)
    if (search) query = query.or(`full_name.ilike.%${search}%,display_name.ilike.%${search}%`)
    const { data, error, count } = await query
    if (error) return res.status(500).json({ error: 'Could not load users.' })
    return res.status(200).json({ data: data || [], count: count ?? null })
  }

  // A user's profile plus their account state from Supabase Auth (email, last sign-in, suspension). Admins with only
  // the `posts` permission (looking up a post's author) get the public profile fields, not the account details.
  if (action === 'get_user_profile') {
    const { userId } = body
    if (!isUuid(userId)) return res.status(400).json({ error: 'Missing userId' })
    const { data, error } = await supabase
      .from('profiles')
      .select('id, full_name, display_name, is_verified, verification_label, specialty, location, website, created_at, avatar_url')
      .eq('id', userId)
      .maybeSingle()
    if (error) return res.status(500).json({ error: 'Could not load the profile.' })
    if (!data) return res.status(404).json({ error: 'User not found.' })
    if (permissions?.users !== true) return res.status(200).json({ data })

    let account = null
    try {
      const { data: authData, error: authErr } = await supabase.auth.admin.getUserById(userId)
      if (!authErr && authData?.user) {
        const u = authData.user
        account = {
          email: u.email || null,
          created_at: u.created_at || null,
          last_sign_in_at: u.last_sign_in_at || null,
          banned_until: u.banned_until && new Date(u.banned_until).getTime() > Date.now() ? u.banned_until : null,
        }
      }
    } catch {
      account = null
    }
    const [{ data: request }, { data: staffRow }] = await Promise.all([
      supabase.from('verification_requests').select('id, status, profession, phone, created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
      supabase.from('admin_users').select('id').eq('auth_user_id', userId).maybeSingle(),
    ])
    return res.status(200).json({
      data: {
        ...data,
        account,
        accountUnavailable: account === null,
        verificationRequest: request || null,
        isStaff: Boolean(staffRow),
        isSelf: Boolean(admin.auth_user_id && admin.auth_user_id === userId),
      },
    })
  }

  if (action === 'get_user_posts') {
    const { userId } = body
    const lim = Math.min(Math.max(parseInt(body.limit, 10) || 10, 1), 50)
    if (!isUuid(userId)) return res.status(400).json({ error: 'Missing userId' })
    const { data, error, count } = await supabase
      .from('posts')
      .select('id, content, post_type, created_at', { count: 'exact' })
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(lim)
    if (error) return res.status(500).json({ error: 'Could not load this user\'s posts.' })
    return res.status(200).json({ data: data || [], count: count ?? null })
  }

  if (action === 'list_verification_requests') {
    const status = ['pending', 'approved', 'rejected'].includes(body.status) ? body.status : null
    let query = supabase.from('verification_requests').select('*').order('created_at', { ascending: false }).limit(200)
    if (status) query = query.eq('status', status)
    const { data, error } = await query
    if (error) return res.status(500).json({ error: 'Could not load verification requests.' })
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'list_reports') {
    const status = body.status === 'all' ? null : (['pending', 'dismissed', 'content_removed', 'resolved'].includes(body.status) ? body.status : 'pending')
    // Reports about news articles and their category arrive with carefind_20270414; before it the older columns are read.
    const COLS = ['id, reporter_id, post_id, reason, status, created_at, posts(content, post_type, user_id), news_id, category, news(headline, status)',
      'id, reporter_id, post_id, reason, status, created_at, posts(content, post_type, user_id)']
    let result
    for (const cols of COLS) {
      let query = supabase.from('reports').select(cols, { count: 'exact' }).order('created_at', { ascending: false }).limit(200)
      if (status) query = query.eq('status', status)
      result = await query
      if (!result.error || !['42703', 'PGRST200', 'PGRST204'].includes(String(result.error.code))) break
    }
    const { data, error, count } = result
    if (error) return res.status(500).json({ error: 'Could not load reports.' })
    return res.status(200).json({ data: data || [], count: count ?? null })
  }

  if (action === 'list_transactions') {
    const { data, error } = await supabase.from('transactions').select('*').order('created_at', { ascending: false }).limit(50)
    // A database error used to be dropped on the floor and answered with 200 + [], which the UI renders as an empty
    // list. An operator cannot tell "no orders yet" from "the query is broken", so say which it is.
    if (error) return serviceFailure(error)
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'list_withdrawal_requests') {
    let query = supabase
      .from('withdrawal_requests')
      .select('id, user_id, amount, payout_kobo, bank_name, account_number, account_name, status, failure_reason, paystack_reference, created_at, updated_at, completed_at, refunded_at, profiles(full_name, display_name)')
      .order('created_at', { ascending: false })
      .limit(200)
    // 'open' = the payout has not settled yet (coins reserved, transfer pending or in flight).
    const WD_FILTERS = { open: ['reserved', 'processing'], completed: ['completed'], refunded: ['refunded'], failed: ['failed', 'reversed'] }
    if (body.status !== undefined && body.status !== 'all') {
      if (!WD_FILTERS[body.status]) return res.status(400).json({ error: 'Unknown status filter.' })
      query = query.in('status', WD_FILTERS[body.status])
    }
    const { data, error } = await query
    if (error) return res.status(500).json({ error: 'Could not load withdrawals.' })
    // Only the last four digits of an account number leave the server.
    const masked = (data || []).map((w) => ({ ...w, account_number: w.account_number ? `•••• ${String(w.account_number).slice(-4)}` : null }))
    return res.status(200).json({ data: masked })
  }

  if (action === 'list_business_claims') {
    const { data, error } = await supabase.from('business_claims').select('id, user_id, business_id, status, created_at, businesses(name, city, state, business_type)').order('created_at', { ascending: false }).limit(200)
    if (error) return res.status(500).json({ error: 'Could not load claims.' })
    const ids = [...new Set((data || []).map((c) => c.user_id).filter(Boolean))]
    const { data: people } = ids.length ? await supabase.from('profiles').select('id, full_name, display_name').in('id', ids) : { data: [] }
    const nameOf = Object.fromEntries((people || []).map((p) => [p.id, p.full_name || p.display_name || null]))
    return res.status(200).json({ data: (data || []).map((c) => ({ ...c, claimant_name: nameOf[c.user_id] || null })) })
  }

  if (action === 'list_search_logs') {
    const { data, error } = await supabase.from('search_logs').select('id, query, category, results_count, found, user_id, created_at, profiles(full_name, display_name)').order('created_at', { ascending: false }).limit(300)
    if (error) return res.status(500).json({ error: 'Could not load search logs.' })
    return res.status(200).json({ data: data || [] })
  }

  // ---- Product requests (docs/architecture/CareFind-Product-Requests.md) ----
  // What shoppers asked for when a CareFind product search found nothing. Requests are kept: there is no delete
  // action, and the database refuses one. The photo is in a private bucket and is reached through a link that expires
  // in five minutes; each view and each status change is written to the audit log with the acting admin.
  if (action === 'list_product_requests') {
    const status = body.status == null || body.status === 'all' ? null : String(body.status)
    if (status && !PRODUCT_REQUEST_STATUSES.includes(status)) return res.status(400).json({ error: 'Unknown status' })
    const search = sanitiseNameSearch(body.search)
    const { from, to } = pageParams(body, { defaultSize: 25, maxSize: 100 })
    let query = supabase
      .from('product_requests')
      .select('id, product_name, details, search_query, requester_name, phone, email, location, photo_path, user_id, status, admin_note, handled_at, created_at, handler:admin_users(full_name)', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, to)
    if (status) query = query.eq('status', status)
    if (search) query = query.or(`product_name.ilike.%${search}%,requester_name.ilike.%${search}%,phone.ilike.%${search}%,email.ilike.%${search}%`)
    const [listRes, newRes] = await Promise.all([
      query,
      supabase.from('product_requests').select('id', { count: 'exact', head: true }).eq('status', 'new'),
    ])
    if (listRes.error) return serviceFailure(listRes.error)
    // The storage path is not sent: the page only needs to know a photo exists, and asks for a signed link to see it.
    const data = (listRes.data || []).map(({ photo_path: photoPath, handler, ...row }) => ({
      ...row,
      has_photo: Boolean(photoPath),
      handled_by_name: handler?.full_name || null,
    }))
    return res.status(200).json({ data, count: listRes.count ?? null, newCount: newRes.error ? null : (newRes.count || 0) })
  }

  if (action === 'product_request_photo_url') {
    const { id } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'id required' })
    const { data: row, error: readError } = await supabase.from('product_requests').select('id, photo_path').eq('id', id).maybeSingle()
    if (readError) return serviceFailure(readError)
    if (!row) return res.status(404).json({ error: 'Request not found.' })
    if (!row.photo_path) return res.status(404).json({ error: 'This request has no photo.' })
    // The database only stores `<request id>/photo.<ext>`; check again so a stored value can never leave that folder.
    if (!/^[0-9a-f-]{36}\/photo\.(jpg|png|webp)$/.test(row.photo_path) || !row.photo_path.startsWith(`${row.id}/`)) {
      return res.status(400).json({ error: 'Stored photo path is not usable.' })
    }
    const { data: signed, error: signError } = await supabase.storage.from('product-request-photos').createSignedUrl(row.photo_path, 300)
    if (signError) return serviceFailure(signError, 502)
    await audit('product_request.view_photo', 'product_requests', id)
    return res.status(200).json({ url: signed.signedUrl, expiresIn: 300 })
  }

  if (action === 'update_product_request') {
    const { id } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'id required' })
    const status = String(body.status || '')
    if (!PRODUCT_REQUEST_STATUSES.includes(status)) return res.status(400).json({ error: 'Choose a valid status.' })
    if (body.note != null && typeof body.note !== 'string') return res.status(400).json({ error: 'The note must be text.' })
    const note = body.note == null ? undefined : body.note.trim()
    if (note && note.length > 2000) return res.status(400).json({ error: 'Keep the note under 2,000 characters.' })
    const { data: before, error: readError } = await supabase.from('product_requests').select('id, status, admin_note').eq('id', id).maybeSingle()
    if (readError) return serviceFailure(readError)
    if (!before) return res.status(404).json({ error: 'Request not found.' })
    const patch = { status, handled_by: admin.id, handled_at: new Date().toISOString() }
    if (note !== undefined) patch.admin_note = note || null
    const { data: saved, error: updateError } = await supabase.from('product_requests').update(patch).eq('id', id).select('id, status, admin_note, handled_at').maybeSingle()
    if (updateError) return serviceFailure(updateError)
    if (!saved) return res.status(404).json({ error: 'Request not found.' })
    const audited = await audit('product_request.update', 'product_requests', id, {
      before: { status: before.status, admin_note: before.admin_note },
      after: { status: saved.status, admin_note: saved.admin_note },
    })
    return res.status(200).json({ data: saved, audited })
  }

  // ---- Businesses ----
  // Search covers name and city; state and city filter independently and together; visibility and type are exact.
  // Soft-deleted businesses are excluded.
  if (action === 'list_businesses') {
    const search = sanitiseNameSearch(body.search)
    const state = sanitiseNameSearch(body.state)
    const city = sanitiseNameSearch(body.city)
    const { type, visibility } = body
    const { from, to } = pageParams(body, { defaultSize: 25, maxSize: 500 })
    let query = supabase
      .from('businesses')
      .select('id, name, business_type, city, state, lga, status, visible_on_carefind, whatsapp, phone, email, created_at, parent_business_id', { count: 'exact' })
      .is('deleted_at', null)
      .order('name', { ascending: true })
      .range(from, to)
    if (type && type !== 'all') query = query.eq('business_type', String(type).slice(0, 40))
    if (state) query = query.ilike('state', `%${state}%`)
    if (city) query = query.ilike('city', `%${city}%`)
    if (visibility === 'visible') query = query.eq('visible_on_carefind', true)
    else if (visibility === 'hidden') query = query.or('visible_on_carefind.is.null,visible_on_carefind.eq.false')
    if (search) query = query.or(`name.ilike.%${search}%,city.ilike.%${search}%`)
    const { data, error, count } = await query
    if (error) return res.status(500).json({ error: 'Could not load businesses.' })
    return res.status(200).json({ data: data || [], count: count ?? null })
  }

  if (action === 'get_business_detail') {
    const { businessId } = body
    if (!isUuid(businessId)) return res.status(400).json({ error: 'businessId required' })
    const [bizRes, reviewsRes, productsRes, claimsRes] = await Promise.all([
      supabase.from('businesses').select('id, name, business_type, city, state, lga, address, status, visible_on_carefind, phone, whatsapp, email, website, created_at').eq('id', businessId).maybeSingle(),
      supabase.from('reviews').select('id, rating, comment, created_at').eq('business_id', businessId).order('created_at', { ascending: false }).limit(50),
      supabase.from('products').select('id', { count: 'exact', head: true }).eq('business_id', businessId),
      supabase.from('business_claims').select('id, status, created_at').eq('business_id', businessId).order('created_at', { ascending: false }).limit(10),
    ])
    if (bizRes.error) return res.status(500).json({ error: 'Could not load the business.' })
    if (!bizRes.data) return res.status(404).json({ error: 'Business not found.' })
    return res.status(200).json({
      data: {
        business: bizRes.data,
        reviews: reviewsRes.error ? null : (reviewsRes.data || []),
        productCount: productsRes.error ? null : (productsRes.count || 0),
        claims: claimsRes.error ? null : (claimsRes.data || []),
      },
    })
  }

  // ---- Dashboard summary ----
  // One call for the dashboard and the top-bar bell. Each metric is computed only if the admin holds that metric's
  // permission, and each reports its own failure: { value } or { error } — a failed source is never shown as 0.
  if (action === 'get_dashboard_summary') {
    const head = (table) => supabase.from(table).select('id', { count: 'exact', head: true })
    // "Last 7 days" counts are rows created in that window that still exist: a plain count from created_at, never a
    // projected trend. Rows deleted since are not counted, and the labels say "added", not "growth".
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600000).toISOString()
    const defs = [
      ['users_total', 'users', () => head('profiles')],
      ['verified_professionals', 'users', () => head('profiles').eq('is_verified', true)],
      ['pending_verifications', 'verifications', () => head('verification_requests').eq('status', 'pending')],
      ['businesses_total', 'businesses', () => head('businesses').is('deleted_at', null)],
      ['businesses_visible', 'businesses', () => head('businesses').is('deleted_at', null).eq('visible_on_carefind', true)],
      ['pending_claims', 'claims', () => head('business_claims').eq('status', 'pending')],
      ['new_product_requests', 'product_requests', () => head('product_requests').eq('status', 'new')],
      ['posts_total', 'posts', () => head('posts')],
      ['pending_reports', 'reports', () => head('reports').eq('status', 'pending')],
      ['pending_news', 'news', () => head('news').eq('status', 'pending')],
      ['live_now', 'golive', () => head('live_shows').eq('status', 'live')],
      ['scheduled_shows', 'golive', () => head('live_shows').eq('status', 'scheduled')],
      ['orders_awaiting_fulfilment', 'orders', () => head('shop_orders').in('status', ['paid', 'accepted', 'processing', 'packed'])],
      ['orders_disputed', 'orders', () => head('shop_orders').in('status', ['disputed', 'refund_requested'])],
      ['pending_shop_applications', 'shop', () => head('ecommerce_applications').in('status', ['Submitted', 'Under Review'])],
      ['withdrawals_in_flight', 'withdrawals', () => head('withdrawal_requests').in('status', ['reserved', 'processing'])],
      ['withdrawals_stuck', 'withdrawals', () => head('withdrawal_requests').in('status', ['reserved', 'processing']).lt('created_at', new Date(Date.now() - 24 * 3600000).toISOString())],
      ['open_reconciliation_findings', 'reconciliation', () => head('reconciliation_findings').eq('status', 'open')],
      ['users_joined_7d', 'users', () => head('profiles').gte('created_at', weekAgo)],
      ['posts_7d', 'posts', () => head('posts').gte('created_at', weekAgo)],
      ['businesses_added_7d', 'businesses', () => head('businesses').is('deleted_at', null).gte('created_at', weekAgo)],
    ]
    const allowed = defs.filter(([, key]) => permissions?.[key] === true)
    const results = await Promise.all(allowed.map(async ([metric, , run]) => {
      try {
        const { count, error } = await run()
        if (error) {
          console.error(`[admin-auth] dashboard metric ${metric} failed:`, error.message)
          return [metric, { error: 'unavailable' }]
        }
        return [metric, { value: count || 0 }]
      } catch (err) {
        console.error(`[admin-auth] dashboard metric ${metric} threw:`, err?.message || err)
        return [metric, { error: 'unavailable' }]
      }
    }))
    return res.status(200).json({ metrics: Object.fromEntries(results), generatedAt: new Date().toISOString(), windowStart: weekAgo })
  }

  // --------------------------------------------------------------------
  // Credential review (issue #5). The `credentials` bucket holds professional
  // licences, MDCN/PCN certificates and work IDs — identity documents — and
  // is PRIVATE (20260822_credentials_bucket_hardening.sql). Reviewers reach a
  // document through here: this handler holds the service-role key, and it
  // hands back a URL that expires in five minutes. Needs `verifications`.
  // --------------------------------------------------------------------
  if (action === 'credential_url') {
    const { requestId } = body
    if (!isUuid(requestId)) return res.status(400).json({ error: 'requestId required' })

    const { data: request, error: readError } = await supabase
      .from('verification_requests')
      .select('id, credential_url')
      .eq('id', requestId)
      .maybeSingle()
    if (readError) return res.status(500).json({ error: 'Could not read the request.' })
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
    if (signError) return serviceFailure(signError, 502)

    await audit('verification.view_credential', 'verification_requests', requestId)
    return res.status(200).json({ url: signed.signedUrl, expiresIn: 300 })
  }

  // --------------------------------------------------------------------
  // Shop / E-commerce admin (Spec A18)
  // --------------------------------------------------------------------
  if (action === 'list_ecommerce_applications') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    // Explicit columns: the bank account number is masked to its last four digits, as in the withdrawals list.
    const { data, error } = await supabase
      .from('ecommerce_applications')
      .select('id, business_id, status, seller_info, rejection_reason, submitted_at, reviewed_at, created_at, segment, accepted_commission_rate, account_number, businesses(name, business_type, city, state)')
      .order('created_at', { ascending: false })
      .limit(100)
    if (error) return res.status(500).json({ error: 'Could not load shop applications.' })
    const masked = (data || []).map(({ account_number: acct, ...rest }) => ({ ...rest, account_last4: acct ? String(acct).slice(-4) : null }))
    return res.status(200).json({ data: masked })
  }
  if (action === 'update_ecommerce_application') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { id, status } = req.body
    const rejection_reason = String(req.body.rejection_reason || '').trim().slice(0, 500)
    if (!isUuid(id) || !status) return res.status(400).json({ error: 'id and status required' })
    const allowed = ['Approved','Rejected','Suspended','Under Review']
    if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid status' })
    // The seller sees why: a rejection or suspension without a reason leaves them unable to fix it.
    if ((status === 'Rejected' || status === 'Suspended') && rejection_reason.length < 5) return res.status(400).json({ error: 'Give the seller a reason (at least 5 characters).' })
    const patch = { status, updated_at: new Date().toISOString(), reviewed_at: new Date().toISOString(), reviewer_id: payload.adminId }
    if (rejection_reason) patch.rejection_reason = rejection_reason
    const { data: rows, error } = await supabase.from('ecommerce_applications').update(patch).eq('id', id).select('id')
    if (error) {
      console.error('[admin-auth] update_ecommerce_application failed:', error.message)
      return res.status(400).json({ error: 'The application could not be updated.' })
    }
    if (!rows?.length) return res.status(404).json({ error: 'Application not found.' })
    await audit('shop.application_status', 'ecommerce_applications', id, { after: { status, rejection_reason: rejection_reason || null } })
    return res.status(200).json({ success: true })
  }
  if (action === 'list_ecommerce_products_admin') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data, error } = await supabase.from('ecommerce_products').select('id,status,category,prescription_required,is_restricted,active_at,business_id,product_id, businesses(name), products(name,price,stock)').order('created_at', { ascending: false }).limit(100)
    if (error) return res.status(500).json({ error: 'Could not load shop listings.' })
    return res.status(200).json({ data: data || [] })
  }
  if (action === 'moderate_ecommerce_product') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { id, is_restricted, status } = req.body
    if (!isUuid(id)) return res.status(400).json({ error: 'id required' })
    // The statuses ecommerce_products allows (carehub_20260830_ecommerce_foundation).
    const PRODUCT_STATUSES = ['Not Activated', 'Incomplete', 'Active', 'Paused', 'Out of Stock', 'Restricted']
    if (status !== undefined && !PRODUCT_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' })
    if (is_restricted !== undefined && typeof is_restricted !== 'boolean') return res.status(400).json({ error: 'is_restricted must be true or false' })
    const patch = {}
    if (typeof is_restricted === 'boolean') patch.is_restricted = is_restricted
    if (status) patch.status = status
    if (!Object.keys(patch).length) return res.status(400).json({ error: 'Nothing to change' })
    patch.updated_at = new Date().toISOString()
    const { data: rows, error } = await supabase.from('ecommerce_products').update(patch).eq('id', id).select('id')
    if (error) return serviceFailure(error)
    if (!rows?.length) return res.status(404).json({ error: 'Listing not found.' })
    await audit('shop.moderate_listing', 'ecommerce_products', id, { after: patch })
    return res.status(200).json({ success: true })
  }
  if (action === 'list_shop_orders_admin') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { data, error } = await supabase.from('shop_orders').select('*, shop_order_items(*)').order('created_at', { ascending: false }).limit(50)
    if (error) return serviceFailure(error)
    return res.status(200).json({ data: data || [] })
  }
  if (action === 'admin_update_shop_order_status') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { orderId, status, note } = req.body
    if (!isUuid(orderId) || typeof status !== 'string') return res.status(400).json({ error: 'orderId and status required' })
    // The RPC lets the service role set any status, including paid, refunded and cancelled. Here an admin may only move
    // a paid order forward through fulfilment (lib/orderFulfilment.js); money states belong to the payment flows.
    if (!FULFILMENT_RANK[status] || status === 'paid') return res.status(400).json({ error: 'An admin can only move an order forward through fulfilment.' })
    const { data: current, error: readError } = await supabase.from('shop_orders').select('status, payment_status').eq('id', orderId).maybeSingle()
    if (readError) return res.status(500).json({ error: 'Could not read the order.' })
    if (!current) return res.status(404).json({ error: 'Order not found.' })
    if (!canAdvanceOrder(current, status)) {
      return res.status(409).json({ error: `This order cannot move from ${String(current.status).replace(/_/g, ' ')} to ${status.replace(/_/g, ' ')}.` })
    }
    const { error } = await supabase.rpc('update_shop_order_status', { p_order_id: orderId, p_to_status: status, p_changed_by: null, p_note: note ? String(note).slice(0, 500) : null })
    if (error) {
      console.error('[admin-auth] update_shop_order_status failed:', error.message)
      return res.status(400).json({ error: 'The order status could not be changed. Reload the order and try again.' })
    }
    await audit('order.status', 'shop_orders', orderId, { before: { status: current.status }, after: { status, note: note ? String(note).slice(0, 500) : null } })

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
        }) } catch (err) { console.error('[admin-auth] order notification failed:', err?.message || err) }
      }
    }
    if (status === 'delivered') {
      const { data: order } = await supabase.from('shop_orders').select('customer_id').eq('id', orderId).maybeSingle()
      if (order?.customer_id) {
        try { await supabase.rpc('record_shop_notification', {
          p_order_id: orderId, p_notification_type: 'review_request',
          p_message: 'How was your order? Leave a review to help other customers.',
          p_recipient_id: order.customer_id,
        }) } catch (err) { console.error('[admin-auth] review request notification failed:', err?.message || err) }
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
    if (error) return serviceFailure(error)
    if (!order) return res.status(404).json({ error: 'Order not found' })
    const { data: tracking } = await supabase.from('shop_order_tracking_events').select('*').eq('order_id', orderId).order('created_at')
    let notifications = []
    try { const r = await supabase.rpc('get_order_notification_history', { p_order_id: orderId }); notifications = r.data || [] } catch (err) { console.error('[admin-auth] notification history failed:', err?.message || err) }
    // shop_order_messages.sender_id references auth.users, not profiles, so profiles cannot be embedded in this select
    // (it failed with "Could not find a relationship ...", the error was ignored, and every order showed no messages).
    // Names are looked up separately and supplied as sender_name, the field the admin screen reads.
    const { data: rawMessages, error: messagesError } = await supabase.from('shop_order_messages').select('*').eq('order_id', orderId).order('created_at')
    if (messagesError) return serviceFailure(messagesError)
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
    if (error) return serviceFailure(error)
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
    if (error) return serviceFailure(error)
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
    if (error) return serviceFailure(error)
    let summary = {}
    try { const r = await supabase.rpc('get_customer_purchase_summary', { p_customer_id: customerId }); summary = r.data || {} } catch (err) { console.error('[admin-auth] purchase summary failed:', err?.message || err) }
    const { data: profile } = await supabase.from('profiles').select('id, full_name, display_name, email, phone').eq('id', customerId).maybeSingle()
    return res.status(200).json({ orders: orders || [], summary: summary || {}, profile: profile || {} })
  }

  if (action === 'list_shop_customers') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { search } = req.body
    const { data: orders, error: ordersError } = await supabase
      .from('shop_orders')
      .select('customer_id, customer_name, total_kobo, status, created_at, vendor_business_id')
      .order('created_at', { ascending: false })
      .limit(1000)
    if (ordersError) return res.status(500).json({ error: 'Could not load customers.' })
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
    const { data, error: stationsError } = await supabase.from('shop_pickup_stations').select('*').order('name')
    if (stationsError) return res.status(500).json({ error: 'Could not load pickup stations.' })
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
    if (error) return serviceFailure(error)
    return res.status(200).json({ data: data || [] })
  }

  // --- Shop Admin: Reports & History ---

  if (action === 'get_shop_reports') {
    if (!token) return res.status(401).json({ error: 'Unauthorized' })
    const payload = await verifyToken(token)
    if (!payload) return res.status(401).json({ error: 'Invalid or expired token' })
    const { dateFrom, dateTo } = req.body
    const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
    if ((dateFrom && !isDay(dateFrom)) || (dateTo && !isDay(dateTo))) return res.status(400).json({ error: 'Dates must be YYYY-MM-DD.' })
    // The date range is applied in the queries, so the row limits apply to the chosen period rather than to the
    // newest orders overall.
    const inRange = (q, column) => {
      let out = q
      if (dateFrom) out = out.gte(column, dateFrom)
      if (dateTo) out = out.lte(column, `${dateTo}T23:59:59`)
      return out
    }
    const [completedRes, itemsRes, allRes] = await Promise.all([
      inRange(supabase
        .from('shop_orders').select('id, order_ref, total_kobo, commission_kobo, created_at, customer_name, businesses!shop_orders_vendor_business_id_fkey(name)')
        .eq('status', 'delivered'), 'created_at').order('created_at', { ascending: false }).limit(200),
      inRange(supabase
        .from('shop_order_items').select('product_name, quantity, line_total_kobo, shop_orders!inner(status, created_at)')
        .eq('shop_orders.status', 'delivered'), 'shop_orders.created_at').order('line_total_kobo', { ascending: false }).limit(500),
      inRange(supabase
        .from('shop_orders').select('customer_id, customer_name, total_kobo, status, created_at')
        .neq('status', 'cancelled'), 'created_at').order('created_at', { ascending: false }).limit(2000),
    ])
    if (completedRes.error || itemsRes.error || allRes.error) return res.status(500).json({ error: 'Could not load shop reports.' })
    const completedFiltered = completedRes.data || []

    const productAgg = {}
    ;(itemsRes.data || []).forEach(item => {
      if (!productAgg[item.product_name]) productAgg[item.product_name] = { product_name: item.product_name, total_qty: 0, total_revenue_kobo: 0, order_count: 0 }
      productAgg[item.product_name].total_qty += item.quantity
      productAgg[item.product_name].total_revenue_kobo += item.line_total_kobo
      productAgg[item.product_name].order_count++
    })
    const topProductsList = Object.values(productAgg).sort((a, b) => b.total_revenue_kobo - a.total_revenue_kobo).slice(0, 20)

    const customerAgg = {}
    ;(allRes.data || []).forEach(o => {
      if (!customerAgg[o.customer_id]) customerAgg[o.customer_id] = { customer_id: o.customer_id, customer_name: o.customer_name, total_orders: 0, total_spent_kobo: 0 }
      customerAgg[o.customer_id].total_orders++
      customerAgg[o.customer_id].total_spent_kobo += (o.total_kobo || 0)
    })
    const topCustomersList = Object.values(customerAgg).sort((a, b) => b.total_spent_kobo - a.total_spent_kobo).slice(0, 20)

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

  // ---- Roles and permissions ----
  // A role's CareFind permissions live in admin_role_permissions.permissions, the map get_admin_permissions() reads.
  // (admin_roles.carefind_tabs is kept in step for older readers; admin_roles.permissions belongs to CareHub and is
  // never written here.) Super admin is not stored as a map: it is full access by role.

  if (action === 'list_admin_roles') {
    const [rolesRes, permsRes, staffRes] = await Promise.all([
      supabase.from('admin_roles').select('id, name, description, is_system, created_at').order('created_at'),
      supabase.from('admin_role_permissions').select('role_id, permissions'),
      supabase.from('admin_users').select('role_id'),
    ])
    if (rolesRes.error || permsRes.error || staffRes.error) return res.status(500).json({ error: 'Could not load roles.' })
    const permsByRole = Object.fromEntries((permsRes.data || []).map((p) => [p.role_id, p.permissions]))
    const staffByRole = {}
    for (const s of staffRes.data || []) if (s.role_id) staffByRole[s.role_id] = (staffByRole[s.role_id] || 0) + 1
    const data = (rolesRes.data || []).map((r) => ({
      ...r,
      permissions: r.name === SUPER_ADMIN_ROLE ? null : (sanitizePermissionInput(permsByRole[r.id] || {}) || {}),
      fullAccess: r.name === SUPER_ADMIN_ROLE,
      staffCount: staffByRole[r.id] || 0,
    }))
    return res.status(200).json({ data })
  }

  async function writeRolePermissions(roleId, perms) {
    const { error } = await supabase.from('admin_role_permissions').upsert({ role_id: roleId, permissions: perms, updated_at: new Date().toISOString() }, { onConflict: 'role_id' })
    if (error) return error
    const { error: tabsError } = await supabase.from('admin_roles').update({ carefind_tabs: perms, updated_at: new Date().toISOString() }).eq('id', roleId)
    return tabsError || null
  }

  if (action === 'create_admin_role') {
    const name = String(body.name || '').trim().toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '').slice(0, 40)
    const description = String(body.description || '').trim().slice(0, 200)
    const perms = sanitizePermissionInput(body.permissions ?? body.carefindTabs)
    if (!name) return res.status(400).json({ error: 'Role name required' })
    if (perms === null) return res.status(400).json({ error: 'Choose the sections this role can open.' })
    if (!Object.keys(perms).length) return res.status(400).json({ error: 'Give the role at least one section.' })
    let existing
    try { existing = await roleByName(name) } catch (err) { return res.status(500).json({ error: err.message }) }
    if (existing) return res.status(409).json({ error: 'A role with this name already exists.' })
    const { data, error } = await supabase.from('admin_roles').insert({
      name,
      description,
      is_system: false,
      carefind_tabs: perms,
      created_by: admin.id,
    }).select('id, name').maybeSingle()
    if (error || !data) return serviceFailure(error || new Error('no row returned'))
    const permError = await writeRolePermissions(data.id, perms)
    if (permError) {
      // Without its permission map the role would grant nothing; remove it rather than leave a half-made role.
      await supabase.from('admin_roles').delete().eq('id', data.id)
      return res.status(500).json({ error: 'Could not save the role\'s permissions. The role was not created.' })
    }
    await audit('role.create', 'admin_roles', data.id, { after: { name, permissions: perms } })
    return res.status(200).json({ data })
  }

  if (action === 'update_admin_role') {
    const { roleId } = body
    if (!isUuid(roleId)) return res.status(400).json({ error: 'roleId required' })
    const { data: role, error: readError } = await supabase.from('admin_roles').select('id, name, is_system').eq('id', roleId).maybeSingle()
    if (readError) return res.status(500).json({ error: 'Could not read the role.' })
    if (!role) return res.status(404).json({ error: 'Role not found.' })
    if (role.is_system || role.name === SUPER_ADMIN_ROLE) return res.status(409).json({ error: 'System roles cannot be changed.' })
    const rawPerms = body.permissions ?? body.carefindTabs
    const before = (await supabase.from('admin_role_permissions').select('permissions').eq('role_id', roleId).maybeSingle()).data?.permissions || null
    if (rawPerms !== undefined) {
      const perms = sanitizePermissionInput(rawPerms)
      if (perms === null) return res.status(400).json({ error: 'Choose the sections this role can open.' })
      if (!Object.keys(perms).length) return res.status(400).json({ error: 'Give the role at least one section.' })
      const permError = await writeRolePermissions(roleId, perms)
      if (permError) return res.status(500).json({ error: 'Could not save the role\'s permissions.' })
      await audit('role.permissions', 'admin_roles', roleId, { before: { permissions: before }, after: { permissions: perms } })
    }
    if (body.description !== undefined) {
      const { error } = await supabase.from('admin_roles').update({ description: String(body.description || '').trim().slice(0, 200), updated_at: new Date().toISOString() }).eq('id', roleId)
      if (error) return serviceFailure(error)
    }
    return res.status(200).json({ success: true })
  }

  if (action === 'delete_admin_role') {
    const { roleId } = body
    if (!isUuid(roleId)) return res.status(400).json({ error: 'roleId required' })
    const { data: role, error: readError } = await supabase.from('admin_roles').select('id, name, is_system').eq('id', roleId).maybeSingle()
    if (readError) return res.status(500).json({ error: 'Could not read the role.' })
    if (!role) return res.status(404).json({ error: 'Role not found.' })
    if (role.is_system) return res.status(400).json({ error: 'Cannot delete system roles' })
    const { count, error: countError } = await supabase.from('admin_users').select('id', { count: 'exact', head: true }).eq('role_id', roleId)
    if (countError) return res.status(500).json({ error: 'Could not check who has this role.' })
    if (count) return res.status(409).json({ error: `${count} staff member${count === 1 ? ' has' : 's have'} this role. Give them another role first.` })
    const { error } = await supabase.from('admin_roles').delete().eq('id', roleId)
    if (error) return serviceFailure(error)
    await audit('role.delete', 'admin_roles', roleId, { before: { name: role.name } })
    return res.status(200).json({ success: true })
  }

  // Give a staff member a role by its id. Super admin can only be granted with an explicit confirmation, the caller
  // cannot change their own role, and the last active super admin cannot be moved to another role.
  if (action === 'assign_admin_role') {
    const { staffId, roleId, confirmSuperAdmin } = body
    if (!isUuid(staffId) || !isUuid(roleId)) return res.status(400).json({ error: 'staffId and roleId required' })
    if (staffId === admin.id) return res.status(400).json({ error: 'You cannot change your own role.' })
    const [{ data: role, error: roleError }, { data: target, error: targetError }] = await Promise.all([
      supabase.from('admin_roles').select('id, name').eq('id', roleId).maybeSingle(),
      supabase.from('admin_users').select('id, role, role_id, is_active').eq('id', staffId).maybeSingle(),
    ])
    if (roleError || targetError) return res.status(500).json({ error: 'Could not read the role or the staff account.' })
    if (!role) return res.status(404).json({ error: 'Role not found.' })
    if (!target) return res.status(404).json({ error: 'Staff account not found.' })
    if (role.name === SUPER_ADMIN_ROLE && confirmSuperAdmin !== true) {
      return res.status(400).json({ error: 'Granting super admin needs confirmation.', code: 'confirm_super_admin' })
    }
    if (target.role === SUPER_ADMIN_ROLE && role.name !== SUPER_ADMIN_ROLE && target.is_active) {
      let supers
      try { supers = await activeSuperAdminCount() } catch (err) { return res.status(500).json({ error: err.message }) }
      if (supers <= 1) return res.status(409).json({ error: 'This is the last active super admin. Make someone else super admin first.' })
    }
    const { data: rows, error } = await supabase.from('admin_users').update({ role_id: role.id, role: role.name }).eq('id', staffId).select('id')
    if (error) return serviceFailure(error)
    if (!rows?.length) return res.status(404).json({ error: 'Staff account not found.' })
    await audit('staff.role', 'admin_users', staffId, { before: { role: target.role, role_id: target.role_id }, after: { role: role.name, role_id: role.id } })
    return res.status(200).json({ success: true })
  }

  // ---- Audit log ----

  // --- Feed ranking ---
  // Needs `feed_ranking` (ADMIN_ACTIONS). Reads use the service role; every write goes through a database function that
  // only the service role can call and that re-checks `feed_ranking` against admin_users + role permissions, validates,
  // saves weights, diversity and pools in one transaction, records a version and writes the audit row. The rules (keys,
  // ranges) come from the feed engine via src/modules/admin/lib/feedRankingRules.js and are checked here first.
  // supabase/migrations/carefind_20270310_feed_ranking_admin.sql. profiles.is_admin plays no part.
  const FEED_MIGRATION_PENDING = 'Feed ranking changes need a database update that has not been applied yet. The settings are read-only until it is.'
  const isMissingRelation = (e) => e?.code === '42P01' || e?.code === 'PGRST205'
  const isMissingFunction = (e) => e?.code === '42883' || e?.code === 'PGRST202'
  const EXPERIMENT_KEY_RE = /^[A-Za-z0-9_-]{1,80}$/
  const isVersionId = (v) => Number.isSafeInteger(v) && v > 0

  // Messages raised by those functions are written for the admin (see the migration); anything else is logged and
  // replaced with a generic message.
  function sendFeedRankingError(error, what) {
    const code = error?.code || ''
    const message = error?.message || ''
    let out
    if (isMissingFunction(error)) out = { status: 503, error: FEED_MIGRATION_PENDING, code: 'migration_pending' }
    else if (code === '42501') out = { status: 403, error: 'Your admin role does not allow changing the feed ranking.' }
    else if (code === 'P0002') out = { status: 404, error: message || 'Not found.' }
    else if (code === 'P0001' && /changed since you opened it/i.test(message)) out = { status: 409, error: message, code: 'stale' }
    else if (code === 'P0001' || code === '22023') out = { status: 400, error: message }
    else {
      console.error(`[admin-auth] ${what} failed:`, code, message)
      out = { status: 500, error: 'This could not be completed. Try again, and if it keeps failing, contact an operator.' }
    }
    return res.status(out.status).json(out.code ? { error: out.error, code: out.code } : { error: out.error })
  }

  async function readFeedRankingRows() {
    const [cfg, pools] = await Promise.all([
      supabase.from('feed_ranking_config').select('key, label, description, value, updated_at'),
      supabase.from('candidate_generation_pools').select('pool, label, enabled, priority, limit_count, description, updated_at'),
    ])
    if (cfg.error || pools.error) return { error: cfg.error || pools.error }
    return { configRows: cfg.data || [], poolRows: pools.data || [] }
  }

  if (action === 'get_feed_ranking') {
    const [rows, experiments, versions] = await Promise.all([
      readFeedRankingRows(),
      supabase.from('content_distribution_experiments')
        .select('key, label, description, enabled, rollout_pct, variant, config, start_at, end_at, updated_at').order('key'),
      supabase.from('feed_ranking_config_versions')
        .select('id, saved_by, reason, restored_from, created_at').order('id', { ascending: false }).limit(20),
    ])
    if (rows.error) return serviceFailure(rows.error)

    // The version history exists once the migration is applied. Before that the screen is read-only; if the history
    // cannot be read for another reason, saving is blocked too (the current version would be unknown).
    let migrationPending = false
    let historyUnavailable = false
    let history = []
    if (versions.error) {
      if (isMissingRelation(versions.error)) migrationPending = true
      else {
        console.error('[admin-auth] get_feed_ranking history failed:', versions.error.code || '', versions.error.message)
        historyUnavailable = true
      }
    } else history = versions.data || []
    const saverIds = [...new Set(history.map((v) => v.saved_by).filter(Boolean))]
    if (saverIds.length) {
      const { data: admins, error: namesError } = await supabase.from('admin_users').select('id, full_name, email').in('id', saverIds)
      if (namesError) console.error('[admin-auth] get_feed_ranking names failed:', namesError.message)
      const names = Object.fromEntries((admins || []).map((a) => [a.id, a.full_name || a.email]))
      history = history.map((v) => ({ ...v, saved_by_name: v.saved_by ? names[v.saved_by] || null : null }))
    }

    const effective = effectiveConfig(rows)
    const stamps = [...rows.configRows, ...rows.poolRows].map((r) => r.updated_at).filter(Boolean).sort()
    return res.status(200).json({
      data: {
        weights: effective.weights,
        diversity: effective.diversity,
        pools: effective.pools,
        ignored: effective.ignored,
        lastChangedAt: stamps.length ? stamps[stamps.length - 1] : null,
        currentVersion: history.length ? history[0].id : null,
        history,
        historyUnavailable,
        migrationPending,
        experiments: experiments.error ? null : experiments.data || [],
        experimentsUnavailable: Boolean(experiments.error),
      },
    })
  }

  if (action === 'save_feed_ranking') {
    const { config, expectedVersion, reason } = body
    if (!Object.prototype.hasOwnProperty.call(body, 'expectedVersion') || (expectedVersion !== null && !isVersionId(expectedVersion))) {
      return res.status(400).json({ error: 'expectedVersion is required (null before the first save).' })
    }
    const checked = validateRankingConfig(config)
    if (!checked.ok) return res.status(400).json({ error: 'Some settings are not valid.', fields: checked.errors })
    const why = typeof reason === 'string' ? reason.trim() : ''
    if (why.length < REASON_RANGE.min || why.length > REASON_RANGE.max) {
      return res.status(400).json({ error: `Say why you are changing the ranking (${REASON_RANGE.min} to ${REASON_RANGE.max} characters).` })
    }
    // Before the first save, record the configuration the feed runs with now, so the first save can be undone.
    let baseline = null
    if (expectedVersion === null) {
      const rows = await readFeedRankingRows()
      if (rows.error) return serviceFailure(rows.error)
      const e = effectiveConfig(rows)
      baseline = { weights: e.weights, diversity: e.diversity, pools: e.pools }
    }
    const { data, error } = await supabase.rpc('admin_save_feed_ranking', {
      p_admin_id: admin.id,
      p_weights: checked.value.weights,
      p_diversity: checked.value.diversity,
      p_pools: checked.value.pools,
      p_expected_version: expectedVersion,
      p_reason: why,
      p_baseline: baseline,
    })
    if (error) return sendFeedRankingError(error, 'save_feed_ranking')
    return res.status(200).json({ success: true, data })
  }

  if (action === 'restore_feed_ranking') {
    const { versionId, expectedVersion, reason } = body
    if (!isVersionId(versionId) || !isVersionId(expectedVersion)) return res.status(400).json({ error: 'versionId and expectedVersion are required.' })
    const why = typeof reason === 'string' ? reason.trim() : ''
    if (why.length < REASON_RANGE.min || why.length > REASON_RANGE.max) {
      return res.status(400).json({ error: `Say why you are restoring this version (${REASON_RANGE.min} to ${REASON_RANGE.max} characters).` })
    }
    const { data, error } = await supabase.rpc('admin_restore_feed_ranking', {
      p_admin_id: admin.id, p_version_id: versionId, p_expected_version: expectedVersion, p_reason: why,
    })
    if (error) return sendFeedRankingError(error, 'restore_feed_ranking')
    return res.status(200).json({ success: true, data })
  }

  if (action === 'update_distribution_experiment') {
    const { key, enabled, rolloutPct, expectedUpdatedAt } = body
    if (typeof key !== 'string' || !EXPERIMENT_KEY_RE.test(key)) return res.status(400).json({ error: 'A valid experiment key is required.' })
    if (typeof expectedUpdatedAt !== 'string' || Number.isNaN(Date.parse(expectedUpdatedAt))) {
      return res.status(400).json({ error: 'expectedUpdatedAt is required.' })
    }
    const checked = validateExperimentUpdate({ enabled, rolloutPct })
    if (!checked.ok) return res.status(400).json({ error: checked.error })
    const { data, error } = await supabase.rpc('admin_set_distribution_experiment', {
      p_admin_id: admin.id, p_key: key, p_enabled: checked.value.enabled, p_rollout_pct: checked.value.rolloutPct,
      p_expected_updated_at: expectedUpdatedAt,
    })
    if (error) return sendFeedRankingError(error, 'update_distribution_experiment')
    return res.status(200).json({ success: true, data })
  }

  if (action === 'get_distribution_experiment_stats') {
    const { key } = body
    if (typeof key !== 'string' || !EXPERIMENT_KEY_RE.test(key)) return res.status(400).json({ error: 'A valid experiment key is required.' })
    const { data, error } = await supabase.rpc('admin_distribution_experiment_stats', { p_admin_id: admin.id, p_key: key })
    if (error) return sendFeedRankingError(error, 'get_distribution_experiment_stats')
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'list_audit_logs') {
    const { target_type: filterTarget, dateFrom, dateTo } = body
    const filterAction = body.filterAction ?? body.auditAction
    const lim = Math.min(Math.max(parseInt(body.limit, 10) || 100, 1), 500)
    let query = supabase.from('admin_audit_log').select('id, actor_admin_id, action, target_table, target_id, before, after, created_at').order('created_at', { ascending: false }).limit(lim)
    if (filterAction && filterAction !== 'all') query = query.eq('action', String(filterAction).slice(0, 80))
    // An area is the part of the action before the dot (user.delete -> user); letters and underscores only, so it
    // cannot carry a LIKE wildcard of its own.
    if (typeof body.area === 'string' && /^[a-z_]{1,30}$/.test(body.area)) query = query.like('action', `${body.area}.%`)
    if (filterTarget && filterTarget !== 'all') query = query.eq('target_table', String(filterTarget).slice(0, 80))
    if (dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) query = query.gte('created_at', dateFrom)
    if (dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo)) query = query.lte('created_at', dateTo + 'T23:59:59')
    const { data, error } = await query
    if (error) return res.status(500).json({ error: 'Could not load the audit log.' })
    const actorIds = [...new Set((data || []).map(l => l.actor_admin_id).filter(Boolean))]
    const actorNames = {}
    if (actorIds.length) {
      const { data: admins } = await supabase.from('admin_users').select('id, full_name, email').in('id', actorIds)
      ;(admins || []).forEach(a => { actorNames[a.id] = a.full_name || a.email })
    }
    const enriched = (data || []).map(l => ({
      ...l,
      actor_name: actorNames[l.actor_admin_id] || 'Admin',
      target_type: l.target_table,
      metadata: l.after,
    }))
    return res.status(200).json({ data: enriched })
  }

  // Every action in ADMIN_ACTIONS is handled above; reaching here means the map and the handler disagree.
  console.error(`[admin-auth] action "${action}" is in the access map but has no handler`)
  return res.status(400).json({ error: 'Unknown action' })
}
