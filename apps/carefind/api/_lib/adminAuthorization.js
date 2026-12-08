// Server-side authorisation for CareFind admin actions.
//
// requireAdmin() answers "who is this and are they an active admin". This module answers "may they do this action":
// it loads the admin's effective permissions from the database and checks them against the shared action map
// (src/modules/admin/lib/adminAccess.js). It fails closed: if the permissions cannot be read, or come back in a shape
// that is not a permission map, no protected action is allowed.
import {
  ADMIN_ACTIONS,
  SUPER_ADMIN_ROLE,
  isKnownAction,
  authorizeAction,
  fullAccess,
  normalizePermissions,
} from '../../src/modules/admin/lib/adminAccess.js'
import { requireAdmin } from './requireAdmin.js'

export class PermissionLookupError extends Error {
  constructor(message = 'Could not check your permissions.') {
    super(message)
    this.name = 'PermissionLookupError'
  }
}

// -> normalised permission map ({ key: true, ... }). Throws PermissionLookupError when access cannot be determined.
export async function loadEffectivePermissions(supabase, admin) {
  if (!admin?.id) throw new PermissionLookupError('No admin identity.')
  if (admin.role === SUPER_ADMIN_ROLE) return fullAccess()

  let result
  try {
    result = await supabase.rpc('get_admin_permissions', { p_admin_id: admin.id })
  } catch (err) {
    console.error('[adminAuthorization] permission lookup threw:', err?.message || err)
    throw new PermissionLookupError()
  }
  if (result?.error) {
    console.error('[adminAuthorization] permission lookup failed:', result.error.message)
    throw new PermissionLookupError()
  }
  try {
    return normalizePermissions(result?.data)
  } catch {
    console.error('[adminAuthorization] permission lookup returned an invalid map')
    throw new PermissionLookupError()
  }
}

// -> { ok: true, permissions } | { ok: false, status, error }
export async function authorizeAdminAction(supabase, admin, action) {
  // Unknown actions are refused, and session-only actions (verify, logout) allowed, without a permission read.
  if (!isKnownAction(action)) return { ok: false, status: 400, error: 'Unknown action' }
  if (ADMIN_ACTIONS[action].session) return { ok: true, permissions: null }

  let permissions
  try {
    permissions = await loadEffectivePermissions(supabase, admin)
  } catch {
    return { ok: false, status: 500, error: 'Could not check your permissions. Try again.' }
  }
  const decision = authorizeAction(action, { role: admin?.role, permissions })
  return decision.ok ? { ok: true, permissions } : decision
}

// For admin endpoints outside admin-auth.js (email templates, email send, outbox): an active admin who holds `key`.
// -> { admin, permissions } | { status, error }
export async function requireAdminPermission(req, supabase, key) {
  const result = await requireAdmin(req, supabase)
  if (result.status) return { status: result.status, error: result.error }
  let permissions
  try {
    permissions = await loadEffectivePermissions(supabase, result.admin)
  } catch {
    return { status: 500, error: 'Could not check your permissions. Try again.' }
  }
  if (permissions[key] !== true) return { status: 403, error: 'Your admin role does not allow this action.' }
  return { admin: result.admin, permissions }
}
