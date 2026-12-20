// One HFR synchronisation run: start (one at a time), read pages, validate and normalise each record, store each page
// in one transaction (registry_apply_page: insert new, update changed, never duplicate), log every rejected record or
// failed page, and finish with an honest status.
//
//   succeeded  the pass reached the last page and every page of it was stored
//   partial    stopped early (time budget or page limit) or some pages failed; nothing is marked missing. A run that
//              stopped cleanly can be continued (resume: true): the next run picks up after the last stored page and
//              belongs to the same pass, so records are marked missing only when the whole pass is done.
//   failed     no page could be stored
//   not_configured  no request was made (no key, or the endpoint is not confirmed); recorded as such
//
// The registry is only ever read. Linking a record to a CareHub business is a separate admin action.
import { hfrConfig } from './config.js'
import { createHfrClient } from './client.js'
import { normalizeFacility } from './normalize.js'
import { readPath } from './schema.js'

export const SOURCE = 'hfr'
// Below the function's maximum duration, so the run always closes itself. The router function runs with the
// project's default limit; HFR_SYNC_TIME_BUDGET_MS raises this where the deployment allows longer functions.
const DEFAULT_TIME_BUDGET_MS = 8000
export function syncTimeBudget(env = process.env) {
  const n = parseInt(env.HFR_SYNC_TIME_BUDGET_MS, 10)
  return Number.isFinite(n) ? Math.min(Math.max(n, 3000), 280000) : DEFAULT_TIME_BUDGET_MS
}
const DEFAULT_MAX_PAGES = 200

function errMessage(err) {
  return (err && err.message) ? String(err.message).slice(0, 900) : 'Unknown error'
}

async function rpc(db, fn, args) {
  const { data, error } = await db.rpc(fn, args)
  if (error) {
    const e = new Error(error.message || `${fn} failed`)
    e.code = error.code
    throw e
  }
  return data
}

// Yields { items, pageLabel } for each page, following the confirmed pagination scheme.
async function* pages(client, schema, { maxPages, resumeFrom }) {
  const p = schema.pagination
  if (p.type === 'page') {
    let page = resumeFrom != null && Number.isInteger(Number(resumeFrom)) ? Number(resumeFrom) + 1 : (p.firstPage ?? 1)
    for (let n = 0; n < maxPages; n++, page++) {
      const query = { ...(schema.query || {}), [p.pageParam]: page }
      if (p.pageSizeParam) query[p.pageSizeParam] = p.pageSize
      const body = await client.getJson(schema.facilitiesPath, query)
      const items = readPath(body, p.itemsPath)
      if (!Array.isArray(items)) throw new Error(`Page ${page}: the response has no list at "${p.itemsPath}".`)
      yield { items, pageLabel: String(page) }
      const total = p.totalPagesPath ? Number(readPath(body, p.totalPagesPath)) : null
      if (Number.isFinite(total) ? page >= total : items.length < p.pageSize) return
    }
    yield { exhausted: true }
    return
  }
  let next = resumeFrom || null
  for (let n = 0; n < maxPages; n++) {
    const query = next ? {} : { ...(schema.query || {}), ...(p.pageSizeParam ? { [p.pageSizeParam]: p.pageSize } : {}) }
    const body = await client.getJson(next || schema.facilitiesPath, query)
    const items = readPath(body, p.itemsPath)
    if (!Array.isArray(items)) throw new Error(`The response has no list at "${p.itemsPath}".`)
    const following = readPath(body, p.nextPath)
    yield { items, pageLabel: next || 'first', nextLabel: following || null }
    if (!following) return
    next = String(following)
  }
  yield { exhausted: true }
}

/**
 * @param {object} opts
 * @param {object} opts.db           Supabase client with the service role
 * @param {'admin'|'cron'} opts.trigger
 * @param {string|null} opts.adminId
 * @returns {Promise<{ status, runId, counts, reasons? , error? }>}
 */
export async function runHfrSync({ db, trigger, adminId = null, env = process.env, schema, fetchImpl, sleep,
  timeBudgetMs, maxPages = DEFAULT_MAX_PAGES, resume = false, now = () => Date.now(), log = console } = {}) {
  const budget = timeBudgetMs ?? syncTimeBudget(env)
  const config = schema === undefined ? hfrConfig(env) : hfrConfig(env, schema)
  if (!config.ready) {
    const runId = await rpc(db, 'registry_record_unconfigured', {
      p_source: SOURCE, p_trigger: trigger, p_admin_id: adminId, p_reason: config.reasons.join(' '),
    })
    return { status: 'not_configured', runId, reasons: config.reasons }
  }

  const runId = await rpc(db, 'registry_begin_sync', { p_source: SOURCE, p_trigger: trigger, p_admin_id: adminId, p_resume: Boolean(resume) })
  // Where a continuing run picks up is decided by the database (the previous run's last stored page), not the caller.
  let resumeFrom = null
  if (resume) {
    const { data, error } = await db.from('registry_sync_runs').select('resumed_from').eq('id', runId).maybeSingle()
    if (error || !data?.resumed_from) {
      await rpc(db, 'registry_finish_sync', { p_run_id: runId, p_status: 'failed', p_complete: false, p_error: 'Could not read where to continue from.', p_resumable: false })
      return { status: 'failed', runId, counts: null, error: 'Could not read where to continue from.' }
    }
    resumeFrom = data.resumed_from
  }
  const startedAt = now()
  const minIntervalMs = config.schema.maxRequestsPerMinute ? Math.ceil(60000 / config.schema.maxRequestsPerMinute) : 0
  const client = createHfrClient({ apiKey: config.apiKey, baseUrl: config.baseUrl, fetchImpl, sleep, minIntervalMs, now })
  const counts = { pages: 0, inserted: 0, updated: 0, unchanged: 0, rejected: 0, failedPages: 0 }
  let complete = false
  let stoppedEarly = null
  let fatal = null

  try {
    for await (const page of pages(client, config.schema, { maxPages, resumeFrom })) {
      if (page.exhausted) { stoppedEarly = `Stopped after ${maxPages} pages.`; break }
      const rows = []
      for (const raw of page.items) {
        const result = normalizeFacility(raw, config.schema)
        if (result.ok) rows.push(result.row)
        else {
          counts.rejected++
          await rpc(db, 'registry_record_error', { p_run_id: runId, p_stage: 'validate', p_external_id: result.externalId,
            p_page: page.pageLabel, p_message: result.reason })
        }
      }
      try {
        // The page is stored as one transaction; resume_from records the last page fully stored.
        const applied = await rpc(db, 'registry_apply_page', { p_run_id: runId, p_source: SOURCE, p_rows: rows,
          p_page: page.nextLabel ?? page.pageLabel })
        counts.pages++
        counts.inserted += applied?.inserted || 0
        counts.updated += applied?.updated || 0
        counts.unchanged += applied?.unchanged || 0
      } catch (err) {
        counts.failedPages++
        await rpc(db, 'registry_record_error', { p_run_id: runId, p_stage: 'store', p_external_id: null,
          p_page: page.pageLabel, p_message: errMessage(err) })
      }
      if (now() - startedAt > budget) { stoppedEarly = 'Stopped to stay within the time limit; run it again to continue.'; break }
    }
    if (!stoppedEarly) complete = true
  } catch (err) {
    fatal = err
    try {
      await rpc(db, 'registry_record_error', { p_run_id: runId, p_stage: 'fetch', p_external_id: null, p_page: null, p_message: errMessage(err) })
    } catch (logErr) {
      log.error('[hfr-sync] could not record the fetch error', errMessage(logErr))
    }
  }

  const stored = counts.pages > 0
  const status = fatal
    ? (stored ? 'partial' : 'failed')
    : (complete && counts.failedPages === 0 ? 'succeeded' : (stored ? 'partial' : 'failed'))
  const error = fatal ? errMessage(fatal) : (stoppedEarly || (counts.failedPages ? `${counts.failedPages} page(s) could not be stored.` : null))
  // Continuable only when every page read was stored: a skipped page must be read again by a new pass.
  const resumable = status === 'partial' && counts.failedPages === 0
  await rpc(db, 'registry_finish_sync', { p_run_id: runId, p_status: status, p_complete: complete && counts.failedPages === 0 && !fatal,
    p_error: error, p_resumable: resumable })
  log.info?.(`[hfr-sync] run ${runId}: ${status}`, counts)
  return { status, runId, counts, error, resumable }
}
