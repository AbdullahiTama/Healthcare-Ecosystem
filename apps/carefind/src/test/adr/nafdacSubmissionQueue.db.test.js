// @vitest-environment node
// carehub_20270460_adr_nafdac_submission_queue on PGlite: whatever a worker says, a report is never given to NAFDAC twice by
// accident and never called submitted without evidence.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { pvHarness, as, REGULATORY, FOLLOW_UPS, PV_REVIEW, NAFDAC_FIELDS, NAFDAC_QUEUE } from './pvHarness.js'
import { createDatabase } from '../../../../../services/nafdac-worker/src/database.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 300000 })
const FLAG = 'nafdac_automated_submission_enabled'
let h
beforeAll(async () => { h = await pvHarness([REGULATORY, FOLLOW_UPS, PV_REVIEW, NAFDAC_FIELDS, NAFDAC_QUEUE]) }, 300000)
afterAll(async () => { await h?.db.close() })
beforeEach(async () => {
  await h.flag(FLAG, true)
  await h.db.exec(`update adr_regulatory_submissions set status='requires_attention' where status='pending'`) // one test's queue is not the next one's
})

const worker = (sql, p) => h.call({}, sql, p, 'service_role')
const workerRefused = (sql, p) => h.refused({}, sql, p, 'service_role')
const queue = (rep, reason = null, who = as.admin) => h.call(who, 'select queue_adr_submission($1,$2)', [rep, reason])
const claim = (name = 'w1') => worker('select claim_adr_submission($1)', [name])
const STEP = 'select record_adr_submission_step($1,$2)'
const pressSubmit = (a) => worker(STEP, [a, 'submission_attempted'])
const FINISH = 'select finish_adr_submission_attempt($1,$2,$3,$4,$5,$6,$7)'
const finish = (a, outcome, { category = null, diagnostic = null, ref = null, evidence = null, max = 3 } = {}) => worker(FINISH, [a, outcome, category, diagnostic, ref, evidence, max])
const finishRefused = (a, outcome, { category = null, evidence = null } = {}) => workerRefused(FINISH, [a, outcome, category, null, null, evidence, 3])
const row = (rep) => h.one('select * from adr_regulatory_submissions where report_id=$1 order by submission_version desc limit 1', [rep])
const due = (rep) => h.db.query(`update adr_regulatory_submissions set next_attempt_at=now() where report_id=$1`, [rep])
const loseWorker = (a) => h.db.query(`update adr_submission_attempts set lease_expires_at=now()-interval '1 minute' where attempt_id=$1`, [a])
async function claimed() { const c = await h.submitted(); await queue(c.rep); return { ...c, a: (await claim()).attempt_id } }

describe('queuing', () => {
  it('is off until it is switched on, and is for a platform administrator only', async () => {
    const c = await h.submitted()
    await h.flag(FLAG, false)
    expect(await h.refused(as.admin, 'select queue_adr_submission($1)', [c.rep])).toMatch(/switched off/)
    await h.flag(FLAG, true)
    for (const who of [as.facility, as.reporter, as.company]) expect(await h.refused(who, 'select queue_adr_submission($1)', [c.rep])).toMatch(/admin only/)
    expect(await queue(c.rep)).toMatchObject({ status: 'pending', noop: false })
    expect(await queue(c.rep)).toMatchObject({ status: 'pending', noop: true })
    expect(await h.rows('select 1 from adr_regulatory_submissions where report_id=$1', [c.rep])).toHaveLength(1)
  })
  it('refuses a draft, and wants a reason for a case that may be with NAFDAC already', async () => {
    const d = await h.facilityDraft()
    expect(await h.refused(as.admin, 'select queue_adr_submission($1)', [d.rep])).toMatch(/Only a submitted report/)
    const c = await h.submitted()
    await h.call(as.facility, 'select open_adr_regulatory_handoff($1)', [c.rep])
    expect(await h.refused(as.admin, 'select queue_adr_submission($1)', [c.rep])).toMatch(/may already be with NAFDAC/)
    expect(await queue(c.rep, 'The facility says it closed the page')).toMatchObject({ status: 'pending' })
  })
  it('nothing is claimed while the switch is off', async () => {
    const c = await h.submitted(); await queue(c.rep)
    await h.flag(FLAG, false)
    expect(await claim()).toBeNull()
    expect((await row(c.rep)).status).toBe('pending')
  })
})

describe('the worker', () => {
  it('claims one report once, reads it, and records a confirmed submission', async () => {
    const c = await h.submitted(); await queue(c.rep)
    const before = await h.content(c.rep)
    const job = await claim('w1')
    expect(job).toMatchObject({ attempt_number: 1 })
    expect(await claim('w2')).toBeNull()
    const p = await worker('select get_adr_submission_payload($1)', [job.attempt_id])
    expect(p.report).toMatchObject({ report_id: c.rep, patient_age: 45, patient_age_unit: 'year' })
    expect(p.report).not.toHaveProperty('business_id')
    expect([p.products.length, p.meds.length, p.reactions.length]).toEqual([1, 0, 1])
    await worker(STEP, [job.attempt_id, 'form_opened'])
    await pressSubmit(job.attempt_id)
    expect(await finish(job.attempt_id, 'submitted', { ref: 'NG-77', evidence: 'confirmation page seen' })).toMatchObject({ status: 'submitted' })
    expect(await row(c.rep)).toMatchObject({ status: 'submitted', external_reference: 'NG-77', attempt_count: 1, last_error: null })
    expect((await row(c.rep)).transmitted_at).toBeTruthy()
    expect(await h.content(c.rep)).toEqual(before)
    expect(await workerRefused('select get_adr_submission_payload($1)', [job.attempt_id])).toMatch(/not open/)
    expect(await workerRefused(FINISH, [job.attempt_id, 'unconfirmed', 'timeout', null, null, null, 3])).toMatch(/not open/)
    expect(await h.refused(as.admin, 'select queue_adr_submission($1)', [c.rep])).toMatch(/already with NAFDAC/)
  })
  it('cannot call it submitted without pressing Submit and seeing a confirmation', async () => {
    const { a } = await claimed()
    expect(await finishRefused(a, 'submitted', { evidence: 'seen' })).toMatch(/needs a recorded Submit/)
    await pressSubmit(a)
    expect(await finishRefused(a, 'submitted')).toMatch(/needs a recorded Submit/)
  })
  it('after Submit an unclear end is unconfirmed: never queued again by itself, only after a check', async () => {
    const { a, rep } = await claimed()
    await pressSubmit(a)
    expect(await workerRefused(STEP, [a, 'submission_attempted'])).toMatch(/already pressed/)
    for (const o of ['retry', 'failed', 'requires_attention']) expect(await finishRefused(a, o, { category: 'timeout' })).toMatch(/only be unconfirmed/)
    await finish(a, 'unconfirmed', { category: 'timeout' })
    expect(await claim()).toBeNull()
    expect(await h.refused(as.admin, 'select queue_adr_submission($1,$2)', [rep, 'again'])).toMatch(/Check with NAFDAC first/)
    const { submission_id: s } = await row(rep)
    expect(await h.refused(as.facility, 'select record_adr_submission_check($1,$2)', [s, 'x'])).toMatch(/admin only/)
    expect(await h.refused(as.admin, 'select record_adr_submission_check($1,$2)', [s, ' '])).toMatch(/Say what was checked/)
    await h.call(as.admin, 'select record_adr_submission_check($1,$2)', [s, 'NAFDAC has no such report'])
    expect(await h.refused(as.admin, 'select queue_adr_submission($1)', [rep])).toMatch(/may already be with NAFDAC/)
    expect(await queue(rep, 'NAFDAC confirmed by phone it has none')).toMatchObject({ status: 'pending' })
    expect((await claim()).attempt_number).toBe(2)
  })
  it('a problem before Submit is tried again with a wait, and fails at the limit', async () => {
    const { a, rep } = await claimed()
    expect(await finishRefused(a, 'unconfirmed', { category: 'timeout' })).toMatch(/Submit was not pressed/)
    expect(await finish(a, 'retry', { category: 'network', max: 2 })).toMatchObject({ status: 'pending' })
    expect(await claim()).toBeNull() // waiting
    await due(rep)
    const second = await claim()
    expect(await finish(second.attempt_id, 'retry', { category: 'network', max: 2 })).toMatchObject({ status: 'failed' })
    expect(await claim()).toBeNull()
    expect(await queue(rep)).toMatchObject({ status: 'pending' }) // Submit was never pressed: no reason needed
  })
  it('a worker that disappears: queued again before Submit, unconfirmed after it, even with the switch off', async () => {
    const one = await claimed()
    await loseWorker(one.a)
    const again = await claim('w2')
    expect(again.attempt_number).toBe(2)
    await pressSubmit(again.attempt_id)
    await loseWorker(again.attempt_id)
    await h.flag(FLAG, false)
    expect(await claim('w3')).toBeNull()
    expect((await row(one.rep)).status).toBe('unconfirmed')
  })
  it('a lost lease or a switch turned off stops Submit', async () => {
    const { a } = await claimed()
    await h.flag(FLAG, false)
    expect(await workerRefused(STEP, [a, 'submission_attempted'])).toMatch(/switched off/)
    await h.flag(FLAG, true)
    await loseWorker(a)
    expect(await workerRefused(STEP, [a, 'submission_attempted'])).toMatch(/lease/)
  })
  it('a form that refuses the report leaves it to a person', async () => {
    const { a } = await claimed()
    await pressSubmit(a)
    expect(await finish(a, 'requires_attention', { category: 'rejected_by_form', diagnostic: 'patient.weight' })).toMatchObject({ status: 'requires_attention' })
  })
  it('its functions and tables are closed to everybody else', async () => {
    const { a } = await claimed()
    for (const [sql, p] of [['select claim_adr_submission($1)', ['x']], ['select get_adr_submission_payload($1)', [a]], [STEP, [a, 'form_opened']], ['select get_adr_queue_health()', []]]) {
      for (const who of [as.admin, as.facility]) expect(await h.refused(who, sql, p)).toMatch(/permission denied/)
    }
    expect(await h.refused(as.admin, 'select * from adr_submission_attempts', [])).toMatch(/permission denied/)
    expect(await workerRefused(`update adr_submission_attempts set outcome='submitted'`, [])).toMatch(/permission denied/)
    await expect(h.db.query('delete from adr_submission_attempts where attempt_id=$1', [a])).rejects.toThrow(/cannot be deleted/)
  })
})

describe('what an administrator records', () => {
  const RESULT = 'select record_adr_submission_result($1,$2,$3,$4)'
  it('a manual submission needs what was seen; its acknowledgement comes after it', async () => {
    const c = await h.submitted()
    expect(await h.refused(as.facility, RESULT, [c.rep, 'submitted', 'X', 'seen'])).toMatch(/admin only/)
    expect(await h.refused(as.admin, RESULT, [c.rep, 'submitted', 'X', ''])).toMatch(/Describe the confirmation/)
    expect(await h.refused(as.admin, RESULT, [c.rep, 'acknowledged', 'X', 'letter'])).toMatch(/before its acknowledgement/)
    await h.call(as.admin, RESULT, [c.rep, 'submitted', null, 'Thank-you page, no number shown'])
    expect(await row(c.rep)).toMatchObject({ status: 'submitted', external_reference: null, channel: 'external_portal' })
    await h.call(as.admin, RESULT, [c.rep, 'acknowledged', 'NG-9', 'E-mail from NAFDAC'])
    expect(await row(c.rep)).toMatchObject({ status: 'accepted', external_reference: 'NG-9' })
    expect(await h.refused(as.admin, RESULT, [c.rep, 'submitted', null, 'again'])).toMatch(/already recorded/)
  })
  it('not while the worker has it; and an unconfirmed one found at NAFDAC becomes submitted', async () => {
    const { a, rep } = await claimed()
    expect(await h.refused(as.admin, RESULT, [rep, 'submitted', null, 'seen'])).toMatch(/being submitted now/)
    await pressSubmit(a)
    await finish(a, 'unconfirmed', { category: 'no_confirmation' })
    await h.call(as.admin, RESULT, [rep, 'submitted', 'NG-5', 'NAFDAC found it'])
    expect((await row(rep)).status).toBe('submitted')
    const hist = await h.call(as.admin, 'select get_adr_submission_history($1)', [rep])
    expect(hist.attempts.map((x) => [x.method, x.outcome])).toEqual([['manual', 'submitted'], ['worker', 'unconfirmed']])
    expect(hist.events.map((e) => e.step).filter(Boolean)).toEqual(['worker_started', 'submission_attempted'])
    expect(await h.refused(as.facility, 'select get_adr_submission_history($1)', [rep])).toMatch(/admin only/)
    // The facility sees the states, not the worker's steps or its diagnostics.
    const [mine] = await h.act(as.facility, (q) => q('select * from get_adr_regulatory_status($1)', [[rep]]))
    expect(mine.events.map((e) => e.new_status)).toEqual(['pending', 'unconfirmed', 'submitted'])
    expect(JSON.stringify(mine)).not.toContain('no_confirmation')
  })
})

describe('the register', () => {
  const list = (args = {}, who = as.admin) => {
    const keys = Object.keys(args)
    return h.call(who, `select list_adr_submissions(${keys.map((k, i) => `${k} => $${i + 1}`).join(',')})`, Object.values(args))
  }
  it('counts, searches, filters and pages; it is for a platform administrator only', async () => {
    expect(await h.refused(as.facility, 'select list_adr_submissions()', [])).toMatch(/admin only/)
    const c = await h.submitted({ brand: 'Zyx_100%', serious: 'death' }); await queue(c.rep)
    await h.submitted({ brand: 'ZyxA100B' })
    const hit = await list({ p_search: 'zyx_100%' })
    expect(hit).toMatchObject({ total: 1, received: 1, counts: { pending: 1 } })
    expect(hit.rows[0]).toMatchObject({ report_id: c.rep, status: 'pending', seriousness: 'serious', medicines: 'Zyx_100%', reactions: 'Rash' })
    expect(JSON.stringify(hit)).not.toMatch(/CD-PATIENT|Pharm A/)
    expect((await list({ p_medicine: 'zyx' })).total).toBe(2)
    expect(await list({ p_medicine: 'zyx', p_status: 'not_started' })).toMatchObject({ total: 1, received: 2 })
    expect((await list({ p_medicine: 'zyx', p_seriousness: 'not_serious' })).total).toBe(1)
    expect((await list({ p_medicine: 'zyx', p_to: '2020-01-01' })).total).toBe(0)
    const numbers = async (offset, desc) => (await list({ p_medicine: 'zyx', p_sort: 'number', p_desc: desc, p_limit: 1, p_offset: offset })).rows.map((r) => r.report_number)
    expect([...(await numbers(0, false)), ...(await numbers(1, false))]).toEqual([...(await numbers(1, true)), ...(await numbers(0, true))])
    expect(await h.refused(as.admin, 'select list_adr_submissions(p_sort => $1)', ['x; drop'])).toMatch(/unknown sort/)
  })
  it('gives the worker counts without case details', async () => {
    const health = await worker('select get_adr_queue_health()')
    expect(health).toMatchObject({ enabled: true })
    expect(Object.keys(health).sort()).toEqual(['enabled', 'failed', 'oldest_pending_at', 'pending', 'processing', 'requires_attention', 'unconfirmed'])
  })
})

describe('the worker’s own client (services/nafdac-worker/src/database.js)', () => {
  // Answers like PostgREST: named arguments, as service_role, the error's code in the body.
  const db = createDatabase({ supabaseUrl: 'https://db', serviceKey: 'k' }, { fetch: async (url, { body }) => {
    const args = Object.entries(JSON.parse(body))
    try {
      const out = await worker(`select ${url.split('/').pop()}(${args.map(([k], i) => `${k} := $${i + 1}`).join(',')})`, args.map(([, v]) => v))
      return new Response(JSON.stringify(out ?? null))
    } catch (e) { return new Response(JSON.stringify({ code: e.code, message: e.message }), { status: e.code === '55000' ? 500 : 400 }) }
  } })
  it('names every function and argument as the database does', async () => {
    const c = await h.submitted(); await queue(c.rep)
    expect((await db.health()).pending).toBe(1)
    const job = await db.claim('w1', 600)
    expect((await db.payload(job.attempt_id)).report.report_id).toBe(c.rep)
    for (const step of ['report_validated', 'form_opened', 'fields_populated', 'validation_performed', 'submission_attempted', 'response_detected']) await db.step(job.attempt_id, step)
    expect(await db.finish(job.attempt_id, { outcome: 'submitted', reference: 'NG-1', evidence: 'seen', maxAttempts: 3 })).toMatchObject({ status: 'submitted' })
    await expect(db.step(job.attempt_id, 'form_opened')).rejects.toMatchObject({ code: '55000', passing: false })
  })
})
