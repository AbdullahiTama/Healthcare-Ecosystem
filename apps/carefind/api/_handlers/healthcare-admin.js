// The CareFind admin's healthcare data actions, reached through POST /api/admin-auth (which delegates here) (docs/carefind/HFR_INTEGRATION.md,
// docs/carefind/HEALTHCARE_DISCOVERY_DATA_MODEL.md).
//
// Same security model as /api/admin-auth: the bearer token must belong to an active admin (requireAdmin), and the
// action must be allowed by the admin's permissions on the server (authorizeAdminAction, deny by default, fail closed).
// Every write runs with the service role through database functions that validate and audit it. The actor is taken
// from the verified session, never from the request body. Errors never echo database text to the browser.
import { createClient } from '@supabase/supabase-js'
import { requireAdmin } from '../_lib/requireAdmin.js'
import { authorizeAdminAction } from '../_lib/adminAuthorization.js'
import { runHfrSync, SOURCE } from '../_lib/hfr/sync.js'
import { hfrConfig, publicStatus } from '../_lib/hfr/config.js'
import { rankCandidates } from '../_lib/hfr/matching.js'

export const HEALTHCARE_ADMIN_ACTIONS = Object.freeze([
  'hfr_status', 'hfr_run_sync', 'list_registry_facilities', 'list_sync_errors', 'suggest_registry_matches',
  'list_match_candidates', 'link_registry_business', 'unlink_registry_business', 'reject_match_candidate',
  'correct_registry_coordinates', 'list_insurance_schemes', 'create_insurance_scheme', 'record_insurance_listing',
  'end_insurance_listing', 'list_facility_verifications', 'record_facility_verification', 'revoke_facility_verification',
  'get_healthcare_access_metrics',
])

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v)
const clean = (v, max = 300) => (typeof v === 'string' ? v.replace(/\p{Cc}+/gu, ' ').trim().slice(0, max) : '')
// Text that goes into a PostgREST filter: letters, digits, spaces and a few name characters only.
const filterText = (v) => clean(v, 80).replace(/[^\p{L}\p{N} '-]/gu, '').trim()

const VERIFICATION_KINDS = ['facility_identity', 'professional_credential', 'professional_licence', 'pharmacy_premises',
  'nhia_network_listing', 'service_availability', 'provider_claim_approved']
const LISTING_SOURCES = ['official_list', 'insurer_confirmed', 'provider_reported']
const SCHEME_KINDS = ['national', 'state', 'hmo', 'community', 'other']

function pageParams(body, size = 25) {
  const pageSize = Math.min(Math.max(parseInt(body.pageSize, 10) || size, 1), 100)
  const page = Math.max(parseInt(body.page, 10) || 1, 1)
  return { page, pageSize, from: (page - 1) * pageSize, to: page * pageSize - 1 }
}

// Database error -> HTTP status and a message the admin can act on (never the database's own text).
function dbFailure(res, err, context) {
  const code = err?.code
  const message = String(err?.message || '')
  console.error(`[healthcare-admin] ${context} failed:`, code || '', message.slice(0, 200))
  if (message.includes('nothing_to_resume')) return res.status(409).json({ error: 'There is no stopped sync to continue. Start a full sync.', code: 'nothing_to_resume' })
  if (message.includes('sync_already_running')) return res.status(409).json({ error: 'A registry sync is already running. Wait for it to finish.', code: 'sync_running' })
  if (code === '23505') return res.status(409).json({ error: 'That record is already linked to another one. Unlink it first.', code: 'conflict' })
  if (code === 'P0002') return res.status(404).json({ error: 'The record was not found or is no longer pending.' })
  if (code === '22023') return res.status(400).json({ error: 'Check the values: a reason is required and coordinates must be a real place.' })
  if (code === '42501') return res.status(403).json({ error: 'This action is not allowed.' })
  return res.status(500).json({ error: 'The change could not be saved. Try again.' })
}

export default async function handler(req, res, deps = {}) {
  try {
    return await handle(req, res, deps)
  } catch (err) {
    console.error('[healthcare-admin] unhandled:', err?.message || err)
    if (!res.headersSent) return res.status(500).json({ error: 'Internal server error. Try again.' })
  }
}

async function handle(req, res, { createDb = () => createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY),
  sync = runHfrSync, env = process.env } = {}) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const action = body.action
  if (!HEALTHCARE_ADMIN_ACTIONS.includes(action)) return res.status(400).json({ error: 'Unknown action' })
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return res.status(500).json({ error: 'Server misconfigured.' })

  const db = createDb()
  const { admin, status, error } = await requireAdmin(req, db)
  if (status) return res.status(status).json({ error })
  const decision = await authorizeAdminAction(db, admin, action)
  if (!decision.ok) return res.status(decision.status).json({ error: decision.error })

  async function audit(what, table, id, after) {
    const { error: e } = await db.from('admin_audit_log').insert({ actor_admin_id: admin.id, action: what, target_table: table,
      target_id: String(id), before: null, after })
    if (e) console.error(`[healthcare-admin] audit ${what} failed:`, e.message)
  }

  switch (action) {
    // ── Registry sync ──────────────────────────────────────────────────────────────────────────────────────────
    case 'hfr_status': {
      const [runs, total, linked, missingCoords, missing, pending] = await Promise.all([
        db.from('registry_sync_runs').select('id, status, trigger, started_at, finished_at, pages_fetched, records_seen, inserted, updated, unchanged, rejected, complete, error, resume_from, resumed_from, pass_started_at')
          .eq('source', SOURCE).order('started_at', { ascending: false }).limit(10),
        db.from('registry_facilities').select('id', { count: 'exact', head: true }).eq('listing_status', 'active'),
        db.from('registry_facilities').select('id', { count: 'exact', head: true }).not('business_id', 'is', null),
        db.from('registry_facilities').select('id', { count: 'exact', head: true }).eq('listing_status', 'active').is('latitude', null),
        db.from('registry_facilities').select('id', { count: 'exact', head: true }).eq('listing_status', 'missing_from_source'),
        db.from('registry_match_candidates').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
      ])
      const failed = [runs, total, linked, missingCoords, missing, pending].find((r) => r.error)
      if (failed) return dbFailure(res, failed.error, 'hfr_status')
      const lastSuccess = (runs.data || []).find((r) => r.status === 'succeeded') || null
      const lastFinished = (runs.data || []).find((r) => ['succeeded', 'partial', 'failed'].includes(r.status))
      const canResume = Boolean(lastFinished && lastFinished.status === 'partial' && lastFinished.resume_from)
      return res.status(200).json({
        integration: publicStatus(hfrConfig(env)),
        runs: runs.data || [],
        lastSuccessfulRun: lastSuccess,
        canResume,
        counts: { active: total.count || 0, linked: linked.count || 0, missingCoordinates: missingCoords.count || 0,
          missingFromSource: missing.count || 0, pendingMatches: pending.count || 0 },
      })
    }

    case 'hfr_run_sync': {
      try {
        const result = await sync({ db, trigger: 'admin', adminId: admin.id, env, resume: body.resume === true })
        await audit('registry.sync', 'registry_sync_runs', result.runId, { status: result.status })
        // not_configured is a 200 with that status: the request was understood; the screen shows what is missing.
        return res.status(200).json(result)
      } catch (err) {
        return dbFailure(res, err, 'hfr_run_sync')
      }
    }

    case 'list_sync_errors': {
      if (!isUuid(body.runId)) return res.status(400).json({ error: 'runId is required.' })
      const { data, error: e } = await db.from('registry_sync_errors').select('id, stage, external_id, page, message, created_at')
        .eq('run_id', body.runId).order('id', { ascending: true }).limit(500)
      if (e) return dbFailure(res, e, 'list_sync_errors')
      return res.status(200).json({ errors: data || [] })
    }

    case 'list_registry_facilities': {
      const { page, pageSize, from, to } = pageParams(body)
      let query = db.from('registry_facilities').select('id, external_id, name, facility_type, facility_category, ownership_category, state, lga, city, address, latitude, longitude, coordinates_source, phone, listing_status, business_id, last_synced_at, businesses(name)', { count: 'exact' })
      const filter = body.filter
      if (filter === 'unlinked') query = query.is('business_id', null).eq('listing_status', 'active')
      else if (filter === 'linked') query = query.not('business_id', 'is', null)
      else if (filter === 'missing_coordinates') query = query.is('latitude', null).eq('listing_status', 'active')
      else if (filter === 'incomplete') query = query.eq('listing_status', 'active').or('state.is.null,lga.is.null,address.is.null,facility_type.is.null')
      else if (filter === 'missing_from_source') query = query.eq('listing_status', 'missing_from_source')
      const term = filterText(body.search)
      if (term) query = query.ilike('name', `%${term}%`)
      const state = filterText(body.state)
      if (state) query = query.ilike('state', `%${state}%`)
      const { data, count, error: e } = await query.order('name', { ascending: true }).range(from, to)
      if (e) return dbFailure(res, e, 'list_registry_facilities')
      return res.status(200).json({ facilities: data || [], total: count || 0, page, pageSize })
    }

    // ── Matching ───────────────────────────────────────────────────────────────────────────────────────────────
    case 'suggest_registry_matches': {
      if (!isUuid(body.registryId)) return res.status(400).json({ error: 'registryId is required.' })
      const { data: rec, error: e1 } = await db.from('registry_facilities').select('id, name, state, lga, city, latitude, longitude, phone, business_id')
        .eq('id', body.registryId).maybeSingle()
      if (e1) return dbFailure(res, e1, 'suggest_registry_matches')
      if (!rec) return res.status(404).json({ error: 'Registry record not found.' })
      if (rec.business_id) return res.status(200).json({ candidates: [], linked: true })
      let bq = db.from('businesses').select('id, name, state, lga, city, latitude, longitude, phone, whatsapp').limit(1000)
      const state = filterText(rec.state)
      if (state) bq = bq.ilike('state', `%${state}%`)
      const { data: businesses, error: e2 } = await bq
      if (e2) return dbFailure(res, e2, 'suggest_registry_matches')
      const ranked = rankCandidates(rec, businesses || [])
      if (ranked.length) {
        const rows = ranked.map((c) => ({ registry_facility_id: rec.id, business_id: c.business.id, score: c.score, reasons: c.reasons }))
        const { error: e3 } = await db.from('registry_match_candidates').upsert(rows, { onConflict: 'registry_facility_id,business_id', ignoreDuplicates: true })
        if (e3) return dbFailure(res, e3, 'suggest_registry_matches')
      }
      return res.status(200).json({ candidates: ranked.map((c) => ({ businessId: c.business.id, name: c.business.name, score: c.score, reasons: c.reasons })) })
    }

    case 'list_match_candidates': {
      const { page, pageSize, from, to } = pageParams(body)
      const { data, count, error: e } = await db.from('registry_match_candidates')
        .select('id, score, reasons, status, created_at, registry_facility_id, business_id, registry_facilities(name, state, lga, address), businesses(name, state, city, address)', { count: 'exact' })
        .eq('status', 'pending').order('score', { ascending: false }).range(from, to)
      if (e) return dbFailure(res, e, 'list_match_candidates')
      return res.status(200).json({ candidates: data || [], total: count || 0, page, pageSize })
    }

    case 'link_registry_business': {
      if (!isUuid(body.registryId) || !isUuid(body.businessId)) return res.status(400).json({ error: 'registryId and businessId are required.' })
      const { error: e } = await db.rpc('registry_link_business', { p_registry_id: body.registryId, p_business_id: body.businessId,
        p_admin_id: admin.id, p_note: clean(body.note, 500) || null })
      if (e) return dbFailure(res, e, 'link_registry_business')
      return res.status(200).json({ ok: true })
    }

    case 'unlink_registry_business': {
      if (!isUuid(body.registryId)) return res.status(400).json({ error: 'registryId is required.' })
      const note = clean(body.note, 500)
      if (!note) return res.status(400).json({ error: 'Say why the link is wrong.' })
      const { error: e } = await db.rpc('registry_unlink_business', { p_registry_id: body.registryId, p_admin_id: admin.id, p_note: note })
      if (e) return dbFailure(res, e, 'unlink_registry_business')
      return res.status(200).json({ ok: true })
    }

    case 'reject_match_candidate': {
      if (!isUuid(body.candidateId)) return res.status(400).json({ error: 'candidateId is required.' })
      const { error: e } = await db.rpc('registry_reject_candidate', { p_candidate_id: body.candidateId, p_admin_id: admin.id, p_note: clean(body.note, 500) || null })
      if (e) return dbFailure(res, e, 'reject_match_candidate')
      return res.status(200).json({ ok: true })
    }

    case 'correct_registry_coordinates': {
      if (!isUuid(body.registryId)) return res.status(400).json({ error: 'registryId is required.' })
      const lat = Number(body.latitude)
      const lng = Number(body.longitude)
      const note = clean(body.note, 500)
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !note) return res.status(400).json({ error: 'Latitude, longitude and the reason are required.' })
      const { error: e } = await db.rpc('registry_correct_coordinates', { p_registry_id: body.registryId, p_lat: lat, p_lng: lng, p_admin_id: admin.id, p_note: note })
      if (e) return dbFailure(res, e, 'correct_registry_coordinates')
      return res.status(200).json({ ok: true })
    }

    // ── Insurance ──────────────────────────────────────────────────────────────────────────────────────────────
    case 'list_insurance_schemes': {
      const { data, error: e } = await db.from('insurance_schemes').select('id, slug, name, kind, website, is_active').order('name')
      if (e) return dbFailure(res, e, 'list_insurance_schemes')
      return res.status(200).json({ schemes: data || [] })
    }

    case 'create_insurance_scheme': {
      const name = clean(body.name, 200)
      const slug = clean(body.slug, 60).toLowerCase()
      const website = clean(body.website, 300)
      if (name.length < 2 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || !SCHEME_KINDS.includes(body.kind)) {
        return res.status(400).json({ error: 'A name, a short id (letters, digits and dashes) and a scheme type are required.' })
      }
      if (website && !/^https:\/\/[^\s]+$/i.test(website)) return res.status(400).json({ error: 'The website must start with https://.' })
      const { data, error: e } = await db.from('insurance_schemes').insert({ name, slug, kind: body.kind, website: website || null }).select('id').single()
      if (e) return dbFailure(res, e, 'create_insurance_scheme')
      await audit('insurance.scheme_create', 'insurance_schemes', data.id, { name, slug, kind: body.kind })
      return res.status(201).json({ id: data.id })
    }

    case 'record_insurance_listing': {
      const subject = isUuid(body.businessId) ? { business_id: body.businessId } : isUuid(body.registryId) ? { registry_facility_id: body.registryId } : null
      if (!subject || !isUuid(body.schemeId) || !LISTING_SOURCES.includes(body.source)) {
        return res.status(400).json({ error: 'A facility, a scheme and the source of the listing are required.' })
      }
      const reference = clean(body.sourceReference, 500)
      if (body.source !== 'provider_reported' && !reference) {
        return res.status(400).json({ error: 'Name the official list or the insurer confirmation this comes from.' })
      }
      const row = {
        ...subject, scheme_id: body.schemeId, plan_name: clean(body.planName, 200) || null,
        listing_status: body.source === 'provider_reported' ? 'provider_reported' : 'listed_in_network',
        source: body.source, source_reference: reference || null,
        verified_at: body.source === 'provider_reported' ? null : new Date().toISOString(),
        verified_by_admin_id: body.source === 'provider_reported' ? null : admin.id,
        review_due_at: body.reviewDueAt ? new Date(body.reviewDueAt).toISOString() : null, note: clean(body.note, 500) || null,
      }
      const { data, error: e } = await db.from('facility_insurance_listings').insert(row).select('id').single()
      if (e) return dbFailure(res, e, 'record_insurance_listing')
      await audit('insurance.listing_record', 'facility_insurance_listings', data.id, { ...subject, scheme_id: body.schemeId, source: body.source })
      return res.status(201).json({ id: data.id })
    }

    case 'end_insurance_listing': {
      if (!isUuid(body.listingId)) return res.status(400).json({ error: 'listingId is required.' })
      const note = clean(body.note, 500)
      if (!note) return res.status(400).json({ error: 'Say why the listing ended.' })
      const { error: e } = await db.from('facility_insurance_listings').update({ listing_status: 'listing_ended', note }).eq('id', body.listingId)
      if (e) return dbFailure(res, e, 'end_insurance_listing')
      await audit('insurance.listing_end', 'facility_insurance_listings', body.listingId, { note })
      return res.status(200).json({ ok: true })
    }

    // ── Verification records ───────────────────────────────────────────────────────────────────────────────────
    case 'list_facility_verifications': {
      let q = db.from('facility_verifications').select('id, business_id, registry_facility_id, profile_id, kind, status, source, evidence_reference, verified_at, expires_at, note')
      if (isUuid(body.businessId)) q = q.eq('business_id', body.businessId)
      else if (isUuid(body.registryId)) q = q.eq('registry_facility_id', body.registryId)
      else return res.status(400).json({ error: 'businessId or registryId is required.' })
      const { data, error: e } = await q.order('verified_at', { ascending: false }).limit(100)
      if (e) return dbFailure(res, e, 'list_facility_verifications')
      return res.status(200).json({ verifications: data || [] })
    }

    case 'record_facility_verification': {
      const subject = {}
      if (isUuid(body.businessId)) subject.business_id = body.businessId
      if (isUuid(body.registryId)) subject.registry_facility_id = body.registryId
      if (isUuid(body.profileId)) subject.profile_id = body.profileId
      const source = clean(body.source, 200)
      const evidence = clean(body.evidenceReference, 500)
      if (!Object.keys(subject).length || !VERIFICATION_KINDS.includes(body.kind) || source.length < 2 || !evidence) {
        return res.status(400).json({ error: 'A subject, the kind of check, its source and the evidence reference are required.' })
      }
      const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null
      if (expiresAt && (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date())) return res.status(400).json({ error: 'The expiry date must be in the future.' })
      const { data, error: e } = await db.from('facility_verifications').insert({ ...subject, kind: body.kind, source,
        evidence_reference: evidence, verified_by_admin_id: admin.id, expires_at: expiresAt ? expiresAt.toISOString() : null,
        note: clean(body.note, 500) || null }).select('id').single()
      if (e) return dbFailure(res, e, 'record_facility_verification')
      await audit('verification.record', 'facility_verifications', data.id, { ...subject, kind: body.kind, source })
      return res.status(201).json({ id: data.id })
    }

    case 'revoke_facility_verification': {
      if (!isUuid(body.verificationId)) return res.status(400).json({ error: 'verificationId is required.' })
      const note = clean(body.note, 500)
      if (!note) return res.status(400).json({ error: 'Say why the verification is revoked.' })
      const { error: e } = await db.from('facility_verifications').update({ status: 'revoked', note }).eq('id', body.verificationId)
      if (e) return dbFailure(res, e, 'revoke_facility_verification')
      await audit('verification.revoke', 'facility_verifications', body.verificationId, { note })
      return res.status(200).json({ ok: true })
    }

    case 'get_healthcare_access_metrics': {
      const days = Math.min(Math.max(parseInt(body.days, 10) || 30, 1), 365)
      const { data, error: e } = await db.rpc('healthcare_access_metrics', { p_days: days })
      // Before carefind_20270413 is applied the function does not exist: say so instead of failing.
      if (e && ['PGRST202', '42883'].includes(String(e.code))) return res.status(200).json({ days, metrics: null, unavailable: true })
      if (e) return dbFailure(res, e, 'get_healthcare_access_metrics')
      return res.status(200).json({ days, metrics: data })
    }

    default:
      return res.status(400).json({ error: 'Unknown action' })
  }
}
