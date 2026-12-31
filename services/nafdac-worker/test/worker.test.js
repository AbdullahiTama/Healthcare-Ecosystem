import { describe, expect, it, vi } from 'vitest'
import { readConfig } from '../src/config.js'
import { createDatabase, DatabaseError } from '../src/database.js'
import { NAFDAC_FORM } from '../src/formDefinition.js'
import { createLog } from '../src/log.js'
import { whyNotReady } from '../src/readiness.js'
import { createWorker } from '../src/worker.js'
import { createAlerts } from '../src/alerts.js'
import { startHealthServer } from '../src/health.js'
import { FORM } from './fixture/form.js'

const log = createLog({ level: 'silent' })
const JOB = { attempt_id: 'a1' }
const config = () => ({ workerName: 'w', pollMs: 5 })

describe('the locks', () => {
  const official = 'https://vigiflow-eforms.who-umc.org/ng/adr'
  it('the form as delivered is not verified, so nothing is submitted even in live mode', () => {
    expect(whyNotReady({ config: { mode: 'live', formUrl: official }, form: NAFDAC_FORM })).toEqual(expect.arrayContaining(['form_not_verified', 'no_confirmation_known', expect.stringMatching(/^open_checks:.*automation_permitted/)]))
  })
  it('each lock holds alone', () => {
    const all = { config: { mode: 'live', formUrl: official }, form: { ...FORM, version: 'v' }, checks: [], formVersion: 'v' }
    expect(whyNotReady(all)).toEqual([])
    expect(whyNotReady({ ...all, config: { ...all.config, mode: 'disabled' } })).toEqual(['submission_mode_disabled'])
    expect(whyNotReady({ ...all, form: { ...all.form, verified: false } })).toEqual(['form_not_verified'])
    expect(whyNotReady({ ...all, formVersion: 'other' })).toEqual(['mapping_is_for_another_form'])
    expect(whyNotReady({ ...all, checks: [{ id: 'automation_permitted' }] })).toEqual(['open_checks:automation_permitted'])
    expect(whyNotReady({ ...all, config: { ...all.config, formUrl: 'https://elsewhere.example/ng/adr' } })).toEqual(['not_the_official_form'])
  })
})

describe('the loop', () => {
  const HEALTH = { enabled: true, pending: 0, processing: 0, failed: 0, requires_attention: 0, unconfirmed: 0, oldest_pending_at: null }
  const make = (over = {}) => {
    const db = { health: vi.fn(async () => HEALTH), claim: vi.fn(async () => null), ...over.db }
    const alerts = { watch: vi.fn(async () => {}), send: vi.fn(async () => {}) }
    return { db, alerts, worker: createWorker({ config: config(), database: db, form: FORM, log, alerts, ready: () => [], ...over.with }) }
  }
  it('claims nothing while a lock is closed', async () => {
    const { db, worker } = make({ with: { ready: () => ['form_not_verified'] } })
    expect(await worker.look()).toBe(false)
    expect(db.claim).not.toHaveBeenCalled()
    expect(worker.healthy()).toBe(true)
  })
  it('one report at a time, and it finishes the one in hand when told to stop', async () => {
    let now = 0; let most = 0; let left = 3; const ref = {}
    const { db, worker } = make({ db: { claim: vi.fn(async () => (left-- > 0 ? JOB : null)) }, with: { run: async () => { now += 1; most = Math.max(most, now); await new Promise((r) => setTimeout(r, 10)); now -= 1; if (left === 0) ref.worker.stop() } } })
    ref.worker = worker
    await worker.start()
    expect(most).toBe(1); expect(now).toBe(0)
    expect(db.claim).toHaveBeenCalledTimes(3)
    expect(db.claim).toHaveBeenCalledWith('w', 600)
  })
  it('goes on after the database fails, and tells somebody once', async () => {
    let n = 0; const ref = {}
    const { alerts, worker } = make({ db: { health: async () => { n += 1; if (n === 7) ref.worker.stop(); if (n < 7) throw new DatabaseError('h', 503); return HEALTH } } })
    ref.worker = worker
    await worker.start()
    expect(alerts.send).toHaveBeenCalledTimes(1)
    expect(worker.state.failures).toBe(0)
  })
  it('waits long when the database has no queue yet', async () => {
    const health = vi.fn(async () => { throw new DatabaseError('h', 404, 'PGRST202') }); const ref = {}
    const { worker } = make({ db: { health }, with: { notInstalledMs: 200 } })
    ref.worker = worker
    const done = worker.start()
    await new Promise((r) => setTimeout(r, 80)) // several looks at the usual 5 ms
    expect(health).toHaveBeenCalledTimes(1)
    worker.stop(); await done
  })
  it('the health check answers with counts and no case', async () => {
    const { worker } = make()
    await worker.look()
    const server = await startHealthServer({ port: 0, worker, log })
    const at = `http://127.0.0.1:${server.address().port}`
    const res = await fetch(`${at}/healthz`)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, busy: false, queue: { pending: 0 } })
    expect((await fetch(`${at}/other`)).status).toBe(404)
    server.close()
  })
})

describe('alerts', () => {
  it('once for each rise, and when a report waits too long', async () => {
    const fetch = vi.fn(async () => ({ ok: true }))
    const a = createAlerts({ url: 'https://hook', fetch, log })
    const h = (over) => ({ enabled: true, failed: 0, requires_attention: 0, unconfirmed: 0, oldest_pending_at: null, ...over })
    await a.watch(h({ unconfirmed: 1 })); await a.watch(h({ unconfirmed: 1 }))
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetch.mock.calls[0][1].body).text).toBe('CareFindHub NAFDAC worker: submissions: 1 unconfirmed')
    await a.watch(h({ unconfirmed: 1, oldest_pending_at: '2020-01-01' })); await a.watch(h({ unconfirmed: 1, oldest_pending_at: '2020-01-01' }))
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

describe('settings and database', () => {
  const env = { SUPABASE_URL: 'https://x.supabase.co/', SUPABASE_SERVICE_ROLE_KEY: 'KEY_VALUE' }
  it('off by default; a bad setting is named without its value', () => {
    expect(readConfig(env)).toMatchObject({ mode: 'disabled', headless: true, pollMs: 30000, maxAttempts: 3, supabaseUrl: 'https://x.supabase.co' })
    expect(() => readConfig({})).toThrow(/SUPABASE_URL is not set; SUPABASE_SERVICE_ROLE_KEY is not set/)
    expect(() => readConfig({ ...env, NAFDAC_SUBMISSION_MODE: 'yes' })).toThrow(/NAFDAC_SUBMISSION_MODE/)
    expect(() => readConfig({ ...env, SUPABASE_URL: 'http://KEY_VALUE.example' })).toThrow(/^(?!.*KEY_VALUE).*https/)
    expect(() => readConfig({ ...env, WORKER_JOB_TIMEOUT: '900' })).toThrow(/WORKER_JOB_TIMEOUT/)
  })
  it('a refusal keeps its code and leaves its words behind; no answer may be asked again', async () => {
    const at = (res) => createDatabase({ supabaseUrl: 'https://x', serviceKey: 'k' }, { fetch: async () => res })
    const e = await at(new Response(JSON.stringify({ code: '22023', message: 'Failing row contains (SECRET)' }), { status: 400 })).health().catch((x) => x)
    expect(e).toMatchObject({ code: '22023', passing: false }); expect(e.message).not.toContain('SECRET')
    expect((await at(new Response('gone', { status: 502 })).health().catch((x) => x)).passing).toBe(true)
    expect((await at(new Response(JSON.stringify({ code: '55000' }), { status: 500 })).health().catch((x) => x)).passing).toBe(false)
    expect((await createDatabase({ supabaseUrl: 'https://x', serviceKey: 'k' }, { fetch: async () => { throw new Error('down') } }).health().catch((x) => x)).passing).toBe(true)
  })
})
