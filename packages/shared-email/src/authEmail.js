// Auth-flow emails (password reset / email verification / welcome) delivered
// through the templated outbox instead of Supabase's built-in auth emails.
// Server-side-only: link generation requires the service-role client, which
// must never be exposed to the browser.

import { APP_SENDERS } from './branding.js'

let _createClient = null
async function deps() {
  if (!_createClient) {
    const mod = await import('@supabase/supabase-js')
    _createClient = mod.createClient
  }
  return _createClient
}

// An injected client is strongly preferred and is what both apps do. A bare
// '@supabase/supabase-js' specifier only resolves by walking up from this file,
// and on Vercel the workspace package is deployed without its own node_modules,
// so the lookup misses and dispatch dies with "Cannot find package
// '@supabase/supabase-js'" — the same trap EmailService documents. The fallback
// exists for local/dev use only.
async function getAdminClient(supabase) {
  if (supabase) return supabase
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set')
  }
  const createClient = await deps()
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
}

const APP_BRANDING = {
  carefind: {
    app: 'carefind',
    label: 'CareFind',
    fromEmail: APP_SENDERS.carefind,
    defaultRedirect: process.env.APP_URL || 'https://carefind.app',
  },
  carehub: {
    app: 'carehub',
    label: 'CareHub',
    fromEmail: APP_SENDERS.carehub,
    defaultRedirect: process.env.APP_URL || 'https://carefindhub.com',
    // CareHub's browser client uses the PKCE flow, which rejects the session Supabase's own verify link returns in
    // the URL hash ("Not a valid PKCE flow url"), so every reset link looked expired. CareHub links instead carry the
    // one-time token hash to the app's own page, which verifies it (verifyOtp) only when the person submits a new
    // password: a mail scanner that opens the link cannot use the token up.
    tokenHashLinks: true,
  },
}

// <redirect>?token_hash=…&type=… — the redirect's own query (e.g. ?welcome=1) is kept. A bare origin (the fallback
// when the caller passed no redirect) goes to the page that can use the token.
export function tokenHashLink(redirect, properties, fallbackPath = '/reset-password') {
  const hash = properties?.hashed_token
  const type = properties?.verification_type
  if (!redirect || !hash || !type) return ''
  const url = new URL(redirect)
  if (url.pathname === '/' || url.pathname === '') url.pathname = fallbackPath
  url.searchParams.set('token_hash', hash)
  url.searchParams.set('type', type)
  return url.toString()
}

// Where a token-hash link may point. These links carry the account's one-time token themselves and never pass through
// Supabase's /verify, so Supabase's redirect allow-list does not protect them: without this check a public caller could
// have CareHub mail someone a genuine reset link that hands the token to another site. Only origins this deployment is
// configured with are allowed (plus localhost outside production); anything else goes to the canonical app instead.
const CAREHUB_ORIGINS = ['https://carefindhub.com', 'https://www.carefindhub.com']
export function trustedRedirect(redirect, env = process.env) {
  const origins = new Set(CAREHUB_ORIGINS)
  for (const value of [env.CAREHUB_APP_URL, env.APP_URL, env.VERCEL_URL, env.VERCEL_BRANCH_URL]) {
    if (!value) continue
    try { origins.add(new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).origin) } catch { /* not a URL */ }
  }
  let canonical = CAREHUB_ORIGINS[0]
  try { if (env.CAREHUB_APP_URL) canonical = new URL(env.CAREHUB_APP_URL).origin } catch { /* keep the default */ }
  try {
    const url = new URL(redirect)
    const production = env.VERCEL_ENV === 'production' || (!env.VERCEL_ENV && env.NODE_ENV === 'production')
    if (origins.has(url.origin)) return url.toString()
    if (!production && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)) return url.toString()
    console.warn('[auth-email] redirect to an origin that is not CareHub was replaced')
  } catch { /* not an absolute URL */ }
  return `${canonical}/reset-password`
}

// How long an emailed link works. Must match Supabase → Auth → Email → "Email OTP expiration" (3600 seconds), which is
// what actually enforces it.
export const LINK_LIFETIME_MINUTES = 60
// A repeat request inside this window is not sent: every new link kills the one the person may be about to open.
export const LINK_COOLDOWN_SECONDS = 60

// The time a link was asked for, in Nigerian time. In the subject it also stops mail apps folding several requests into
// one conversation, where an older (dead) link is easily opened by mistake.
const requestedTime = (now = new Date()) =>
  now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' })

// carehub_20270428. Supabase decides whether a link works; this only records when each was issued. Every call is best
// effort: if the functions are missing or fail, the e-mail is still sent.
async function linkLedger(db, name, args) {
  if (typeof db?.rpc !== 'function') return null
  try {
    const { data, error } = await db.rpc(name, args)
    if (error) { console.warn(`[auth-email] ${name} unavailable:`, error.code || 'error'); return null }
    return data ?? null
  } catch (err) {
    console.warn(`[auth-email] ${name} unavailable:`, err?.message)
    return null
  }
}

// What became of one queued e-mail after the flush: 'sent' (the provider accepted it), 'queued' (a retry is scheduled),
// 'failed', or 'unknown' when it cannot be read.
async function deliveryOf(db, id) {
  if (typeof db?.from !== 'function' || !id) return 'unknown'
  try {
    const { data, error } = await db.from('email_outbox').select('status').eq('id', id).maybeSingle()
    if (error || !data?.status) return 'unknown'
    if (data.status === 'sent') return 'sent'
    return ['pending', 'processing', 'retrying'].includes(data.status) ? 'queued' : 'failed'
  } catch {
    return 'unknown'
  }
}

// An older e-mail still waiting for a retry would arrive after the new one with a link that no longer works.
async function cancelUndelivered(db, toEmail, templateKey) {
  if (typeof db?.from !== 'function') return
  try {
    await db.from('email_outbox')
      .update({ status: 'cancelled', last_error: 'superseded_by_newer_link' })
      .eq('app', 'carehub').eq('to_email', toEmail).eq('template_key', templateKey).in('status', ['pending', 'retrying'])
  } catch { /* best effort */ }
}

// Per-recipient ceilings, emails per hour, counted from the outbox itself (no extra table). These actions sit behind
// unauthenticated endpoints, so without a ceiling anyone can flood an address, and - because minting a recovery link
// invalidates the previous one - keep a victim's own reset link permanently dead.
// Keyed by the template_key the outbox stores (staff invitations are stored as staff_welcome).
export const RATE_LIMIT_PER_HOUR = { password_reset: 3, email_verification: 5, staff_welcome: 5, owner_setup: 5, affiliate_setup: 5, support_setup: 5 }
const RATE_WINDOW_MS = 60 * 60 * 1000
const MAX_NAME_LENGTH = 80

// Anything shown in the greeting is reduced to a short single line: no control characters, no runs of whitespace.
// (HTML escaping is still the template's job; this bounds length and removes line breaks and control codes.)
function cleanName(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .trim()
}

// True when this address already received its quota of this email in the last hour. Fails OPEN: if the count cannot be
// read (error, or a client without .from) the request proceeds, because blocking a real person's password reset on a
// database hiccup is worse than a missed throttle.
async function isRateLimited(db, { toEmail, templateKey }) {
  const limit = RATE_LIMIT_PER_HOUR[templateKey]
  if (!limit) return false
  try {
    const since = new Date(Date.now() - RATE_WINDOW_MS).toISOString()
    const { count, error } = await db
      .from('email_outbox')
      .select('id', { count: 'exact', head: true })
      .eq('to_email', toEmail)
      .eq('template_key', templateKey)
      .gte('created_at', since)
    if (error) return false
    return (count || 0) >= limit
  } catch {
    return false
  }
}

// Send an auth-flow email. Resolves to { ok: true, sent: boolean, status, retryAfter? }.
// status: 'sent' | 'queued' | 'failed' | 'unknown' (delivery could not be read) | 'limited' | 'cooldown' | 'no_account'.
// `sent` is false when the address has no account — that is a normal outcome,
// not an error, so it must not throw: callers answer every pre-session
// request with a generic 200 to avoid leaking which addresses are registered.
//
// action: 'password_reset' | 'email_verification' | 'customer_registration' | 'staff_setup' | 'owner_setup' | 'affiliate_setup'
//   | 'support_setup'
//   support_setup is server-initiated by a platform admin (POST /api/support-staff-invite): the same link-only recovery
//   e-mail, landing on the support desk.
//   affiliate_setup is server-initiated (POST /api/affiliate-signup): a recovery link that confirms the address and lets
//   a new affiliate choose a password. It is reachable from a public endpoint, so it carries NO caller-typed text.
//   owner_setup is server-initiated only (the CareHub registration handler): it mints a recovery link so a new
//   business owner verifies their email and sets their own password in one step. Like staff_setup it trusts the
//   caller-supplied fullName/businessName, so it must never be reachable from a public endpoint.
// supabase: optional pre-built service-role client. Callers should pass one —
//   see getAdminClient for why resolving supabase-js from here is unsafe.
// resolveDisplayName: optional async (authUser) => string. Called with the user
//   record that generateLink returns, so each app can resolve a name from its
//   own schema without this module knowing about profiles or businesses.
export async function sendAuthEmail({
  action,
  email,
  fullName = '',
  redirectTo,
  app = 'carefind',
  supabase,
  resolveDisplayName,
  businessName,
  role,
}) {
  if (!email) throw new Error('email is required')

  const allowed = ['password_reset', 'email_verification', 'customer_registration', 'staff_setup', 'owner_setup', 'affiliate_setup', 'support_setup']
  if (!allowed.includes(action)) throw new Error(`Unsupported auth action: ${action}`)

  const branding = APP_BRANDING[app] || APP_BRANDING.carefind
  const { EmailService } = await import('./EmailService.js')
  // Reuses the caller's client so the outbox flush does not build a second one.
  const emailService = new EmailService({ supabase })

  const toEmail = email.trim().toLowerCase()
  const baseRedirect = branding.tokenHashLinks
    ? trustedRedirect(redirectTo || branding.defaultRedirect)
    : redirectTo || branding.defaultRedirect
  let db = supabase
  let issuanceId = null
  let queued = null

  // For reset / verify we must mint a real action link via the admin API;
  // the client-facing app only swaps in the template. Plaintext links are
  // never passed from browser → server.
  if (action === 'password_reset' || action === 'email_verification' || action === 'staff_setup' || action === 'owner_setup' || action === 'affiliate_setup' || action === 'support_setup') {
    const admin = await getAdminClient(supabase)
    db = admin
    const templateKey = action === 'password_reset' ? 'password_reset' : action === 'staff_setup' ? 'staff_welcome' : action === 'owner_setup' ? 'owner_setup' : action === 'affiliate_setup' ? 'affiliate_setup' : action === 'support_setup' ? 'support_setup' : 'email_verification'
    // Checked before generateLink: every minted link invalidates the previous one.
    if (await isRateLimited(admin, { toEmail, templateKey })) {
      return { ok: true, sent: false, limited: true, status: 'limited' }
    }
    // staff_setup uses the same recovery-type action link Supabase already
    // honors: the account owner (the Auth user being set up) lands on the
    // same /reset-password page and picks their own password there. No
    // custom or separate reset mechanism is introduced.
    const type = action === 'email_verification' ? 'signup' : 'recovery'
    // Only what a person can trigger repeatedly waits out the cooldown; an owner's, staff member's or administrator's
    // action is always carried out.
    if (type === 'recovery') {
      const cooled = branding.tokenHashLinks && (action === 'affiliate_setup' || action === 'password_reset')
      const begun = await linkLedger(admin, 'auth_link_begin', {
        p_email: toEmail, p_purpose: action, p_cooldown_seconds: cooled ? LINK_COOLDOWN_SECONDS : 0,
      })
      if (begun?.status === 'cooldown') {
        return { ok: true, sent: false, status: 'cooldown', retryAfter: begun.retry_after }
      }
      if (begun?.status === 'ok') issuanceId = begun.id
    }
    // generateLink both resolves the account and mints the link, so it is also
    // the existence check — the admin API has no getUserByEmail to call.
    const { data, error } = await admin.auth.admin.generateLink({
      type,
      email: toEmail,
      options: { redirectTo: baseRedirect },
    })
    if (error || !data) {
      if (issuanceId) await linkLedger(admin, 'auth_link_delivered', { p_id: issuanceId, p_sent: false })
      return { ok: true, sent: false, status: error && error.status && error.status !== 404 && error.status !== 422 ? 'failed' : 'no_account' }
    }
    if (issuanceId && data.properties?.hashed_token) {
      await linkLedger(admin, 'auth_link_attach', { p_id: issuanceId, p_token_hash: data.properties.hashed_token })
    }

    const actionLink = branding.tokenHashLinks
      ? tokenHashLink(baseRedirect, data?.properties)
      : data?.properties?.action_link || data?.properties?.email_otp || ''
    if (!actionLink) throw new Error('Could not generate auth link')

    const resolved = cleanName(resolveDisplayName ? await resolveDisplayName(data.user) : '')
    // Public actions (reset / verification) never use a name the caller typed: it would let a stranger choose text in
    // another person's email. They use the name resolved from the account, then the name stored on the auth user.
    // staff_setup is authorised and its name comes from the staff record, so the caller-supplied one is trusted there;
    // owner_setup is server-initiated and its names come from the registration the server just validated.
    const accountName = cleanName(data.user?.user_metadata?.full_name || data.user?.user_metadata?.name)
    const displayName = (action === 'staff_setup' || action === 'owner_setup'
      ? resolved || cleanName(fullName)
      : resolved || accountName) || toEmail.split('@')[0]

    const payload = action === 'affiliate_setup' || action === 'support_setup'
      ? { setupLink: actionLink, ...(action === 'affiliate_setup' ? { requestedAt: requestedTime() } : {}) }
      : action === 'password_reset'
      ? { fullName: displayName, resetLink: actionLink }
      : action === 'staff_setup'
        ? { fullName: displayName, businessName: cleanName(businessName), role: cleanName(role), setupLink: actionLink }
        : action === 'owner_setup'
          ? { fullName: displayName, businessName: cleanName(businessName), setupLink: actionLink }
          : { fullName: displayName, verifyLink: actionLink }

    if (branding.tokenHashLinks) await cancelUndelivered(admin, toEmail, templateKey)
    queued = await emailService.enqueue({
      templateKey,
      toEmail: toEmail,
      fromEmail: branding.fromEmail,
      app: branding.app,
      eventKey: templateKey,
      payload,
      subject: action === 'affiliate_setup'
        ? `CareHub: verify your email to join the affiliate programme (${payload.requestedAt})`
        : action === 'support_setup'
        ? 'CareHub: set up your support desk account'
        : action === 'password_reset'
        ? 'Reset your password'
        : action === 'staff_setup'
          ? 'CareHub: you have been invited'
          : action === 'owner_setup'
            ? 'CareHub: verify your email and set your password'
            : 'Verify your email address',
    })
  } else {
    // Welcome email — no link required, and no auth record to resolve a
    // name from, so the caller-supplied name is the only signal available.
    const displayName = cleanName(fullName) || toEmail.split('@')[0]
    await emailService.enqueue({
      templateKey: 'customer_registration',
      toEmail: toEmail,
      fromEmail: branding.fromEmail,
      app: branding.app,
      eventKey: 'customer_registration',
      // One welcome email per address, ever: this action is reachable without a session, so it must not be a way to
      // mail an arbitrary address repeatedly. A repeat resolves to the existing row (see EmailService.enqueue).
      idempotencyKey: `customer_registration:${toEmail}`,
      payload: { fullName: displayName, email: toEmail },
      subject: `Welcome to ${branding.label}!`,
    })
  }

  // Awaited deliberately. A fire-and-forget flush gets frozen the moment the
  // serverless invocation returns its response, so the email would sit in the
  // outbox until the next cron — and the cron runs once a day, not per minute.
  // A delivery failure is logged but not rethrown: the row is enqueued and
  // retryable, and the caller must still return a generic 200.
  try {
    await emailService.processBatch()
  } catch (err) {
    console.error(`[auth-email] outbox flush error (${action}):`, err)
  }

  const status = await deliveryOf(db, queued?.id)
  // A link nobody received must not hold back the next request.
  if (issuanceId) await linkLedger(db, 'auth_link_delivered', { p_id: issuanceId, p_sent: status !== 'failed' })
  return { ok: true, sent: true, status }
}
