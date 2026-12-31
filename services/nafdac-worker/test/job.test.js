import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Writable } from 'node:stream'
import { chromium } from 'playwright'
import { mapToNafdac } from '@care-ecosystem/shared-pharmacovigilance'
import { DatabaseError } from '../src/database.js'
import { fillForm, openForm } from '../src/form.js'
import { runJob } from '../src/job.js'
import { createLog } from '../src/log.js'
import { FORM, REPORT, serveForm } from './fixture/form.js'

const JOB = { attempt_id: 'a1', submission_id: 's1', attempt_number: 1, report_number: 'ADR-2026-000001' }
let site, lines, log
beforeAll(async () => { site = await serveForm() })
afterAll(async () => { await site.close() })
beforeEach(() => { site.seen.pressed = 0; lines = ''; log = createLog({ level: 'debug' }, new Writable({ write(c, _e, done) { lines += c; done() } })) })

const launch = () => chromium.launch()
const config = (over = {}) => ({ formUrl: site.url(), maxAttempts: 3, jobTimeoutMs: 60000, workerName: 'w', pollMs: 5, mode: 'live', ...over })
const database = (over = {}) => ({ payload: vi.fn(async () => structuredClone(REPORT)), step: vi.fn(async () => null), finish: vi.fn(async () => ({ status: 'x' })), ...over })
const run = (mode, { db = database(), cfg = {}, ...over } = {}) => runJob(JOB, { database: db, launch, form: FORM, config: config({ formUrl: site.url(mode), ...cfg }), log, confirmMs: 1500, waitMs: 1, ...over })
const steps = (db) => db.step.mock.calls.map((c) => c[1])
const finished = (db) => db.finish.mock.calls.map((c) => c[1])

describe('one report', { timeout: 60000 }, () => {
  it('is filled in, submitted once and recorded with the confirmation that was seen', async () => {
    const db = database()
    const out = await run('ok', { db })
    expect(out).toMatchObject({ outcome: 'submitted', reference: 'SYN-42', recorded: true })
    expect(steps(db)).toEqual(['report_validated', 'form_opened', 'fields_populated', 'validation_performed', 'submission_attempted', 'response_detected'])
    expect(finished(db)).toHaveLength(1)
    expect(finished(db)[0].evidence).toBe('The form showed: “Your report was received”') // not the rest of the page
    expect(site.seen.pressed).toBe(1)
  })
  it('every answer lands where it belongs', async () => {
    const browser = await launch()
    const page = await browser.newPage()
    await openForm(page, FORM, site.url())
    await fillForm(page, FORM, mapToNafdac(REPORT))
    const v = (sel, n = 0) => page.locator(sel).nth(n).inputValue()
    expect([await v('#initials'), await v('#sex'), await v('#dob'), await v('#age'), await v('#ageUnit'), await v('#story')]).toEqual(['SECRET_INITIALS', 'Female', '01/07/2025', '6', 'Month', 'SECRET_STORY\nsecond line'])
    expect(await page.locator('#preg').isChecked()).toBe(false)
    expect([await v('#country'), await v('.outcome')]).toEqual(['Ghana', 'Recovered/Resolved'])
    expect(await page.locator('#receipt').isChecked()).toBe(true)
    expect(await page.locator('.reaction').count()).toBe(2)
    expect([await page.locator('.death').isChecked(), await page.locator('.life').isChecked()]).toEqual([true, false])
    expect(await page.locator('.reaction').nth(1).locator('.no').isChecked()).toBe(true)
    expect(await page.locator('.reaction').nth(1).locator('.death').count()).toBe(0)
    expect([await v('.medicine .name'), await v('.medicine .name', 1)]).toEqual(['Testcillin', 'Othermol'])
    expect([await page.locator('.cause').nth(0).isChecked(), await page.locator('.cause').nth(1).isChecked()]).toEqual([true, false])
    await browser.close()
  })

  it.each([
    ['captcha', 'requires_attention', 'captcha'], ['denied', 'requires_attention', 'access_denied'], ['down', 'retry', 'form_unavailable'],
    ['changed', 'requires_attention', 'form_changed'], ['short', 'requires_attention', 'form_changed'],
  ])('%s: stops before Submit', async (mode, outcome, category) => {
    const db = database()
    expect(await run(mode, { db })).toMatchObject({ outcome, category })
    expect(steps(db)).not.toContain('submission_attempted')
    expect(site.seen.pressed).toBe(0)
    expect(finished(db)).toHaveLength(1)
  })
  it.each([['silent'], ['loading']])('%s: pressed without a confirmation is unconfirmed, never submitted', async (mode) => {
    expect(await run(mode)).toMatchObject({ outcome: 'unconfirmed', category: 'no_confirmation' })
    expect(site.seen.pressed).toBe(1)
  })
  it('an answer the form refuses goes to a person', async () => {
    expect(await run('refused')).toMatchObject({ outcome: 'requires_attention', category: 'rejected_by_form' })
  })
  it('a form that never answers is given up in time, and tried again', async () => {
    expect(await run('hangs', { cfg: { jobTimeoutMs: 1500 } })).toMatchObject({ outcome: 'retry', category: 'timeout' })
  })
  it('a browser that closes: tried again before Submit, unconfirmed after it', async () => {
    expect(await run('ok', { launch: async () => { throw new Error('no browser') } })).toMatchObject({ outcome: 'retry', category: 'browser' })
    expect(await run('silent', { cfg: { jobTimeoutMs: 3000 }, confirmMs: 30000 })).toMatchObject({ outcome: 'unconfirmed' })
  })
  it('an answer without a verified place stops it before a browser is opened', async () => {
    const open = vi.fn()
    const db = database({ payload: async () => ({ ...REPORT, products: [{ ...REPORT.products[0], route: 'Topical' }] }) })
    expect(await run('ok', { db, launch: open })).toMatchObject({ outcome: 'requires_attention', category: 'mapping', diagnostic: 'unverified:medicines[0].route' })
    expect(open).not.toHaveBeenCalled()
    const lacking = database({ payload: async () => ({ ...REPORT, report: { ...REPORT.report, patient_age_unit: null } }) })
    expect(await run('ok', { db: lacking })).toMatchObject({ outcome: 'requires_attention', category: 'validation' })
  })
  it('does not press Submit when the database will not record it', async () => {
    const refuse = (e) => database({ step: vi.fn(async (_id, step) => { if (step === 'submission_attempted') throw e }) })
    expect(await run('ok', { db: refuse(new DatabaseError('record', 500, '55000')) })).toMatchObject({ outcome: 'retry', category: 'other' })
    // No answer: the record may exist, so the database accepts nothing but unconfirmed.
    expect(await run('ok', { db: refuse(new DatabaseError('record', 0, 'no_answer')) })).toMatchObject({ outcome: 'unconfirmed', category: 'network' })
    expect(site.seen.pressed).toBe(0)
  })
  it('keeps trying to record a result, and says so when it cannot', async () => {
    let n = 0
    const db = database({ finish: vi.fn(async () => { n += 1; if (n < 3) throw new DatabaseError('finish', 503); return { status: 'submitted' } }) })
    expect(await run('ok', { db })).toMatchObject({ outcome: 'submitted', recorded: true })
    expect(await run('ok', { db: database({ finish: async () => { throw new DatabaseError('finish', 503) } }) })).toMatchObject({ outcome: 'submitted', recorded: false })
  })
  it('nothing the report says reaches a log or a stored diagnostic', async () => {
    const stored = []
    for (const mode of ['ok', 'silent', 'captcha', 'changed', 'short', 'refused', 'denied']) { const db = database(); await run(mode, { db }); stored.push(db.step.mock.calls, db.finish.mock.calls) }
    log.error({ err: new Error('fill("SECRET_STORY")'), report: REPORT, payload: REPORT }, 'x')
    expect(lines).toContain('report finished')
    for (const text of [lines, JSON.stringify(stored)]) expect(text).not.toMatch(/SECRET|secret@|Testcillin|Rash/)
  })
})
