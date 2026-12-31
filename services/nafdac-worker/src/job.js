// One claimed report, from its data to a recorded result. Exactly one result is always recorded.
import { issueSummary, mapToNafdac, safeIssues } from '@care-ecosystem/shared-pharmacovigilance'
import { checkForm, fillForm, openForm, submitForm } from './form.js'
import { browserProblem, forAPerson, passing } from './problem.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// Asks again while the database does not answer. A refusal is final.
export async function persistently(call, { tries = 5, waitMs = 1000 } = {}) {
  for (let i = 1; ; i += 1) {
    try { return await call() } catch (e) { if (!e?.passing || i >= tries) throw e }
    await sleep(waitMs * 2 ** (i - 1))
  }
}

export async function runJob(job, { database, launch, form, config, log, confirmMs, waitMs = 1000 }) {
  const id = job.attempt_id
  const l = log.child({ attempt: id, submission: job.submission_id, report_number: job.report_number })
  const again = { waitMs }
  let browser = null
  let pressed = false // from the moment Submit may have been recorded
  let late = false
  let result
  const watchdog = setTimeout(() => { late = true; browser?.close().catch(() => {}) }, config.jobTimeoutMs)
  try {
    const bundle = await persistently(() => database.payload(id), again)
    const mapping = mapToNafdac(bundle)
    if (!mapping.ready) {
      const kinds = new Set(safeIssues(mapping).map((i) => i.code))
      throw forAPerson(kinds.has('unmappable') || kinds.has('unverified') ? 'mapping' : 'validation', issueSummary(mapping))
    }
    await persistently(() => database.step(id, 'report_validated', `${mapping.mappingVersion}, ${mapping.formVersion}`), again)

    try { browser = await launch() } catch { throw passing('browser', 'launch') }
    // A new, empty profile for each report. No trace, video, screenshot or download is ever made: each would hold the report.
    const page = await (await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' })).newPage()
    await openForm(page, form, config.formUrl)
    await persistently(() => database.step(id, 'form_opened'), again)
    await fillForm(page, form, mapping)
    await persistently(() => database.step(id, 'fields_populated', `${mapping.reactions.length} reactions, ${mapping.medicines.length} medicines`), again)
    await checkForm(page, form)
    await persistently(() => database.step(id, 'validation_performed'), again)

    // Recorded before the click, once. Without that record there is no click: a report nobody knows was sent is worse than one
    // that was not. The database refuses here if the switch was turned off or the claim ran out.
    if (late) throw passing('timeout', 'before Submit')
    pressed = true
    try { await database.step(id, 'submission_attempted') } catch (e) {
      if (!e.passing) { pressed = false; throw passing('other', 'Submit was not allowed') }
      result = { outcome: 'unconfirmed', category: 'network', diagnostic: 'Submit was not pressed; its record may exist' }
    }
    if (!result) {
      result = await submitForm(page, form, { waitMs: confirmMs })
      if (result.outcome !== 'unconfirmed') await database.step(id, 'response_detected').catch((e) => l.warn({ err: e }, 'step not recorded'))
    }
  } catch (e) {
    if (e?.name === 'DatabaseError') l.error({ err: e }, 'the database refused')
    const p = e?.name === 'DatabaseError' ? passing('other', `database ${e.code || e.status}`) : late && !pressed ? passing('timeout', 'the report took too long') : browserProblem(e, 'run')
    result = pressed ? { outcome: 'unconfirmed', category: p.category, diagnostic: 'after Submit' } : { outcome: p.outcome, category: p.category, diagnostic: p.diagnostic }
  } finally {
    clearTimeout(watchdog)
    await browser?.close().catch(() => {})
  }

  try {
    const saved = await persistently(() => database.finish(id, { ...result, maxAttempts: config.maxAttempts }), again)
    l[result.outcome === 'submitted' ? 'info' : 'warn']({ outcome: result.outcome, category: result.category, diagnostic: result.diagnostic, status: saved?.status }, 'report finished')
  } catch (e) {
    // The claim runs out, and the database then settles it: back in the queue before Submit, unconfirmed after it.
    l.error({ err: e, outcome: result.outcome }, 'the result could not be recorded')
    return { ...result, recorded: false }
  }
  return { ...result, recorded: true }
}
