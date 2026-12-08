import { supabase } from '../../config/supabaseClient'

// An admin API failure that keeps what the screen needs to react correctly: the HTTP status (401 = signed out,
// 403 = not allowed, 409 = conflict the person can act on, 5xx = try again) and the server's machine code, if any.
export class AdminApiError extends Error {
  constructor(message, { status = 0, code = null, action = null } = {}) {
    super(message)
    this.name = 'AdminApiError'
    this.status = status
    this.code = code
    this.action = action
  }
}

export const isSessionError = (err) => err?.status === 401
export const isForbiddenError = (err) => err?.status === 403

export async function getAdminAuthorizationHeader() {
  const { data: { session }, error } = await supabase.auth.getSession()
  if (error || !session?.access_token) {
    throw new AdminApiError('Your admin session has expired. Please sign in again.', { status: 401 })
  }
  return { Authorization: `Bearer ${session.access_token}` }
}

// The bearer token is the only credential sent. A `token` field in the payload (left over from the old client-side
// token scheme) is stripped, and the server ignores any role or permission the body claims.
export async function callAdminAuth(action, payload = {}) {
  const safePayload = { ...payload }
  delete safePayload.token
  const headers = { 'Content-Type': 'application/json', ...await getAdminAuthorizationHeader() }

  let res
  try {
    res = await fetch('/api/admin-auth', { method: 'POST', headers, body: JSON.stringify({ ...safePayload, action }) })
  } catch {
    throw new AdminApiError('Could not reach the admin service. Check your connection and try again.', { action })
  }

  let data = null
  try { data = await res.json() } catch { data = null }
  if (!res.ok) {
    const err = new AdminApiError(data?.error || `Request failed (${res.status})`, { status: res.status, code: data?.code || null, action })
    // Logged without the payload: it can hold personal data.
    console.error(`[callAdminAuth] ${action} failed (${res.status}):`, err.message)
    throw err
  }
  return data ?? {}
}
