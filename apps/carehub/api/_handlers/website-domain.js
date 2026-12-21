// POST /api/website-domain  { action, business_id, domain? }   Authorization: Bearer <session token>
//   status      where the domain stands, and whether custom domains are configured on this platform
//   connect     save the domain (request_website_domain, as the user) and attach it to the hosting project
//   check       ask the hosting provider again (verify ownership, read the DNS configuration) and record the answer
//   disconnect  detach it from the hosting project, then remove it from the website (as the user)
//
// AUTHORISATION. Every action first proves, AS THE USER (their own JWT on a publishable-key client), that they may manage
// this business's website: website_can_manage, or request_website_domain itself, which checks it. The service-role client
// then only reads the website row and records the provider's answer (website_domain_record, service_role only). A hidden
// button is never the only gate, and no client can mark a domain verified.
//
// SAFETY. Only a domain this website requested is ever attached, and only a domain this integration attached
// (custom_domain_attached_at) is ever removed. A domain that is already on the hosting project without having been
// attached by this flow, or that belongs to the platform itself, is refused: an existing production domain is never
// adopted or removed. The provider's token stays in api/_lib/vercelDomains.js.
import { createClient } from '@supabase/supabase-js'
import { supabase as serviceClient } from '../_lib/supabase.js'
import { createVercelDomains, pointingRecords, VercelError } from '../_lib/vercelDomains.js'
import { domainState, DOMAIN_PATTERN, normaliseDomain } from '../../src/modules/website/services/domainState.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ACTIONS = new Set(['status', 'connect', 'check', 'disconnect'])
const CHECK_INTERVAL_MS = 15000
const WEBSITE_COLUMNS = 'id, business_id, slug, status, custom_domain, custom_domain_status, custom_domain_check, custom_domain_checked_at, custom_domain_verified_at, custom_domain_attached_at'

// The platform's own hosts can never be a business's domain.
export function reservedDomain(domain, env = process.env) {
  const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase() } catch { return '' } }
  const own = [
    env.WEBSITE_BASE_DOMAIN, env.VITE_WEBSITE_BASE_DOMAIN, hostOf(env.SITE_URL || ''), hostOf(env.VITE_CAREFIND_URL || ''),
    hostOf(env.APP_URL || ''), ...String(env.WEBSITE_RESERVED_DOMAINS || '').split(','),
  ].map((d) => String(d || '').trim().toLowerCase().replace(/^\.+|\.+$/g, '')).filter(Boolean)
  const apex = (d) => d.replace(/^www\./, '')
  return own.some((o) => domain === o || domain.endsWith(`.${o}`) || apex(domain) === apex(o)) ||
    /(^|\.)(carefind|carehub)\.[a-z.]+$|(^|\.)vercel\.(app|com)$/.test(domain)
}

function userClientFor(token, env = process.env) {
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL
  const key = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY
  if (!url || !key) throw new Error('SUPABASE_ANON_KEY (or VITE_SUPABASE_ANON_KEY) must be set')
  return createClient(url, key, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } })
}

// A database refusal the owner can read; the status code the client acts on.
function dbError(error) {
  const msg = String(error?.message || '')
  if (error?.code === '42501' || /not allowed/i.test(msg)) return { status: 403, error: 'You are not allowed to manage this business\'s website.' }
  if (error?.code === '23505' || /already used/i.test(msg)) return { status: 409, error: 'That domain is already used by another website.' }
  if (error?.code === '22023' || /domain you own/i.test(msg)) return { status: 400, error: 'Enter a domain you own, such as www.example.com.' }
  if (error?.code === '55000' || /Disconnect/i.test(msg)) return { status: 409, error: msg }
  if (error?.code === 'P0002' || /Save the website first/i.test(msg)) return { status: 404, error: 'Save your website first.' }
  return null
}

export function view(website, configured) {
  if (!website) return { configured, domain: null, state: 'not_configured' }
  return {
    configured,
    state: domainState(website),
    domain: website.custom_domain ? {
      name: website.custom_domain,
      status: website.custom_domain_status,
      check: website.custom_domain_check || null,
      checked_at: website.custom_domain_checked_at || null,
      verified_at: website.custom_domain_verified_at || null,
      attached: !!website.custom_domain_attached_at,
    } : null,
  }
}

export function createWebsiteDomainHandler({
  service = serviceClient,
  userClient = userClientFor,
  vercel = createVercelDomains(),
  env = process.env,
  now = () => Date.now(),
  log = console,
} = {}) {
  async function loadWebsite(businessId) {
    const { data, error } = await service.from('business_websites').select(WEBSITE_COLUMNS).eq('business_id', businessId).maybeSingle()
    if (error) throw error
    return data
  }

  async function record(website, result, user) {
    const { data, error } = await service.rpc('website_domain_record', {
      p_website_id: website.id, p_domain: website.custom_domain, p_result: result, p_actor_id: user.id, p_actor_email: user.email,
    })
    if (error) throw error
    return data
  }

  // Ask the provider where the domain stands and turn the answer into website_domain_record's input.
  async function inspect(domain) {
    let pd
    try {
      pd = await vercel.getDomain(domain)
    } catch (e) {
      if (e instanceof VercelError && e.status === 404) return { attached: false, verified: false, misconfigured: true }
      throw e
    }
    if (!pd.verified) {
      try { pd = await vercel.verifyDomain(domain) } catch (e) {
        // Not verifiable yet: the provider answers 4xx; keep the challenge it listed on the domain.
        if (!(e instanceof VercelError) || e.status >= 500 || e.status === 0) throw e
      }
    }
    const config = await vercel.getConfig(domain)
    return {
      attached: true,
      verified: !!pd.verified,
      misconfigured: config?.misconfigured !== false,
      configured_by: config?.configuredBy ?? null,
      verification: (pd.verification || []).map((v) => ({ type: v.type, domain: v.domain, value: v.value, reason: v.reason })),
      records: pointingRecords(domain, pd.apexName, config),
    }
  }

  // Attach the website's domain to the hosting project. A domain already on the project that this flow did not attach
  // is refused (it may be one of the platform's own production domains).
  async function attach(website, user) {
    const domain = website.custom_domain
    let added
    try {
      added = await vercel.addDomain(domain)
    } catch (e) {
      if (!(e instanceof VercelError)) throw e
      if (e.status === 409) return { attached: false, error: { code: 'domain_in_use', message: 'This domain is already connected to another website or account. If you own it, contact support.' } }
      if (e.status === 400) return { attached: false, error: { code: 'invalid_domain', message: e.message || 'The hosting provider refused this domain.' } }
      throw e
    }
    // Recorded at once, so a failure while reading the details below cannot leave a domain on the project that the
    // database does not know it attached (a retry would then see it as someone else's).
    await record(website, { attached: true, verified: !!added?.verified, misconfigured: true,
      verification: (added?.verification || []).map((v) => ({ type: v.type, domain: v.domain, value: v.value, reason: v.reason })) }, user)
    return inspect(domain)
  }

  // Provider failures that are not about the domain itself (limits, plan, outage, timeout) are reported, not recorded:
  // the domain stays as it was and the owner can try again.
  function providerFailure(res, e, domain) {
    const limit = e.status === 402 || e.status === 403 || e.status === 429 || /limit/i.test(e.code)
    log.error?.('[website-domain] hosting provider error', { domain, status: e.status, code: e.code })
    if (e.code === 'not_configured') return res.status(503).json({ error: e.message, configured: false })
    return res.status(limit ? 503 : 502).json({
      error: limit
        ? 'The platform cannot add more custom domains right now. Your domain is saved; please contact support.'
        : 'The hosting provider could not be reached. Your domain is saved; try Check now again in a minute.',
    })
  }

  return async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
    const auth = req.headers?.authorization || ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
    if (!token) return res.status(401).json({ error: 'not_logged_in' })
    const { action, business_id: businessId } = req.body || {}
    if (!ACTIONS.has(action)) return res.status(400).json({ error: 'Unknown action' })
    if (!UUID.test(String(businessId || ''))) return res.status(400).json({ error: 'Missing business' })

    let asUser
    try { asUser = userClient(token, env) } catch (e) {
      log.error?.('[website-domain] misconfigured', e.message)
      return res.status(500).json({ error: 'The server is not configured for this action.' })
    }
    const { data: userData, error: userErr } = await asUser.auth.getUser(token)
    if (userErr || !userData?.user?.id) return res.status(401).json({ error: 'not_logged_in' })
    const user = { id: userData.user.id, email: userData.user.email || null }

    try {
      if (action === 'connect') {
        const domain = normaliseDomain(req.body.domain)
        if (!DOMAIN_PATTERN.test(domain) || reservedDomain(domain, env)) {
          return res.status(400).json({ error: 'Enter a domain you own, such as www.example.com.' })
        }
        const { error } = await asUser.rpc('request_website_domain', { p_business_id: businessId, p_domain: domain })
        if (error) {
          const mapped = dbError(error)
          if (mapped) return res.status(mapped.status).json({ error: mapped.error })
          throw error
        }
        const website = await loadWebsite(businessId)
        if (!vercel.configured) return res.status(200).json(view(website, false))
        try {
          const result = website.custom_domain_attached_at ? await inspect(domain) : await attach(website, user)
          await record(website, result, user)
        } catch (e) {
          if (e instanceof VercelError) return providerFailure(res, e, domain)
          throw e
        }
        log.info?.('[website-domain] connect', { business: businessId, domain })
        return res.status(200).json(view(await loadWebsite(businessId), true))
      }

      // Every other action: the user must be able to manage this website (checked by the database, as the user).
      const { data: allowed, error: canErr } = await asUser.rpc('website_can_manage', { p_business_id: businessId })
      if (canErr) throw canErr
      if (allowed !== true) return res.status(403).json({ error: 'You are not allowed to manage this business\'s website.' })
      let website = await loadWebsite(businessId)

      if (action === 'status') return res.status(200).json(view(website, vercel.configured))
      if (!website?.custom_domain) return res.status(404).json({ error: 'No custom domain to ' + (action === 'check' ? 'check.' : 'remove.') })

      if (action === 'check') {
        if (!vercel.configured) return res.status(503).json({ ...view(website, false), error: 'Custom domains are not configured on this platform yet. The platform team verifies your domain.' })
        const last = website.custom_domain_checked_at ? Date.parse(website.custom_domain_checked_at) : 0
        if (last && now() - last < CHECK_INTERVAL_MS) return res.status(200).json({ ...view(website, true), throttled: true })
        try {
          const result = website.custom_domain_attached_at ? await inspect(website.custom_domain) : await attach(website, user)
          await record(website, result, user)
        } catch (e) {
          if (e instanceof VercelError) return providerFailure(res, e, website.custom_domain)
          throw e
        }
        log.info?.('[website-domain] check', { business: businessId, domain: website.custom_domain })
        return res.status(200).json(view(await loadWebsite(businessId), true))
      }

      // disconnect
      const domain = website.custom_domain
      if (website.custom_domain_attached_at) {
        if (!vercel.configured) return res.status(503).json({ error: 'This domain cannot be disconnected until custom domains are configured again. Contact support.' })
        try {
          await vercel.removeDomain(domain)
        } catch (e) {
          if (!(e instanceof VercelError)) throw e
          if (e.status !== 404) return providerFailure(res, e, domain)   // already gone from the project: carry on
        }
        await record(website, { detached: true }, user)
      }
      const { error } = await asUser.rpc('request_website_domain', { p_business_id: businessId, p_domain: '' })
      if (error) {
        const mapped = dbError(error)
        if (mapped) return res.status(mapped.status).json({ error: mapped.error })
        throw error
      }
      website = await loadWebsite(businessId)
      log.info?.('[website-domain] disconnect', { business: businessId, domain })
      return res.status(200).json({ ...view(website, vercel.configured), state: 'removed', removed: domain })
    } catch (e) {
      log.error?.('[website-domain] failed', { action, business: businessId, error: e?.message })
      return res.status(500).json({ error: 'Something went wrong. Please try again.' })
    }
  }
}

export default createWebsiteDomainHandler()
