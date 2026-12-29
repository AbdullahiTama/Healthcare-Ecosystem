// @vitest-environment node
// carehub_20270451_adr_regulatory_submissions on PGlite, on top of the real ADR migrations: what is recorded about NAFDAC is
// never more than what is known, only the server can record evidence, and neither the report nor its routing ever changes.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { pvHarness, as, ID, M, REGULATORY } from './pvHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 300000 })
let h
beforeAll(async () => { h = await pvHarness([REGULATORY]) }, 300000)
afterAll(async () => { await h?.db.close() })

const OPEN = 'select open_adr_regulatory_handoff($1,$2)'
const CONFIRM = 'select confirm_adr_regulatory_submission($1,$2)'
const ACK = 'select record_adr_regulatory_acknowledgement($1,$2,$3,$4,$5,$6,now(),$7,$8)'
const PORTAL = 'nafdac_public_ereporting'
const open = (who, rep, dest = PORTAL) => h.call(who, OPEN, [rep, dest])
const ack = (rep, status, event, { version = 1, ref = 'NG-001', code = null, detail = null } = {}) =>
  h.call({}, ACK, [rep, PORTAL, version, status, event, ref, code, detail], 'service_role')
const ackRefused = (rep, status, event, { version = 1, ref = 'NG-001', code = null, detail = null } = {}) =>
  h.refused({}, ACK, [rep, PORTAL, version, status, event, ref, code, detail], 'service_role')
const status = (who, ...reps) => h.act(who, (q) => q('select * from get_adr_regulatory_status($1)', [reps]))
const integration = async (fn) => { await h.flag('vigiflow_integration_enabled', true); try { return await fn() } finally { await h.flag('vigiflow_integration_enabled', false) } }

describe('the hand-off', () => {
  it('is recorded with who, when and where, and changes nothing in the report or its routes', async () => {
    const c = await h.submitted({ routedTo: ID.IMP })
    const before = await h.content(c.rep)
    expect(await status(as.facility, c.rep)).toEqual([])
    expect(await open(as.facility, c.rep)).toMatchObject({ status: 'handoff_opened', submission_version: 1, noop: false })
    const [s] = await status(as.facility, c.rep)
    expect(s).toMatchObject({ report_id: c.rep, destination: PORTAL, channel: 'external_portal', status: 'handoff_opened', transmitted_at: null, acknowledged_at: null, external_reference: null })
    expect(s.handoff_opened_at).toBeTruthy()
    expect(s.events).toHaveLength(1)
    expect(s.events[0]).toMatchObject({ previous_status: 'not_started', new_status: 'handoff_opened', actor_type: 'facility', source: 'carefindhub_app' })
    expect(await h.content(c.rep)).toEqual(before)
    expect((await h.one('select created_by from adr_regulatory_submissions where report_id=$1', [c.rep])).created_by).toBe(ID.FAC_MGR)
  })

  it('opening again is the same hand-off', async () => {
    const c = await h.submitted()
    const first = await open(as.facility, c.rep)
    expect(await open(as.facility, c.rep)).toMatchObject({ submission_id: first.submission_id, noop: true })
    expect((await status(as.facility, c.rep))[0].events).toHaveLength(1)
  })

  it('the CareFind reporter can record their own, a draft cannot be handed off, and an unknown destination is refused', async () => {
    const c = await h.publicReport()
    await open(as.reporter, c.rep, 'nafdac_med_safety')
    expect((await status(as.reporter, c.rep))[0]).toMatchObject({ channel: 'mobile_app', events: [{ actor_type: 'reporter' }] })
    const d = await h.publicReport({ submit: false })
    expect(await h.refused(as.reporter, OPEN, [d.rep, PORTAL])).toMatch(/Submit the report in CareFindHub first/)
    expect(await h.refused(as.reporter, OPEN, [c.rep, 'vigiflow'])).toMatch(/unknown reporting destination/)
  })

  it('switched off, it is refused and nothing is written', async () => {
    const c = await h.submitted()
    await h.flag('nafdac_external_handoff_enabled', false)
    expect(await h.refused(as.facility, OPEN, [c.rep, PORTAL])).toMatch(/nafdac_handoff_disabled/)
    await h.flag('nafdac_external_handoff_enabled', true)
    expect(await status(as.facility, c.rep)).toEqual([])
  })

  it('the reporter’s confirmation stays unverified, keeps their reference apart, and is recorded once', async () => {
    const c = await h.submitted()
    const { submission_id: id } = await open(as.facility, c.rep)
    expect(await h.call(as.facility, CONFIRM, [id, ' REF-9 '])).toMatchObject({ status: 'reporter_confirmed', noop: false })
    expect(await h.call(as.facility, CONFIRM, [id, 'OTHER'])).toMatchObject({ noop: true })
    const [s] = await status(as.facility, c.rep)
    expect(s).toMatchObject({ status: 'reporter_confirmed', reporter_reference: 'REF-9', external_reference: null, transmitted_at: null })
    expect(s.events.map((e) => e.new_status)).toEqual(['handoff_opened', 'reporter_confirmed'])
  })
})

describe('who may do and see what', () => {
  it('another tenant, an unrouted company and another reporter get nothing', async () => {
    const c = await h.submitted({ routedTo: ID.IMP })
    const { submission_id: id } = await open(as.facility, c.rep)
    for (const who of [as.otherFacility, as.otherCompany, as.otherReporter, as.reporter]) {
      expect(await status(who, c.rep)).toEqual([])
      expect(await h.refused(who, OPEN, [c.rep, PORTAL])).toMatch(/Report not found/)
      expect(await h.refused(who, CONFIRM, [id, null])).toMatch(/Submission not found/)
    }
    const p = await h.publicReport()
    expect(await h.refused(as.otherReporter, OPEN, [p.rep, PORTAL])).toMatch(/Report not found/)
  })

  it('the routed company sees the state only, and cannot change it', async () => {
    const c = await h.submitted({ routedTo: ID.IMP })
    const { submission_id: id } = await open(as.facility, c.rep)
    await h.call(as.facility, CONFIRM, [id, 'REF-9'])
    const [s] = await status(as.company, c.rep)
    expect(s).toMatchObject({ status: 'reporter_confirmed', reporter_reference: null, events: null })
    expect(await h.refused(as.company, OPEN, [c.rep, PORTAL])).toMatch(/Report not found/)
  })

  it('no API role can read or write the tables, and nobody signed in can record evidence', async () => {
    const c = await h.submitted()
    await open(as.facility, c.rep)
    for (const who of [as.facility, as.admin]) {
      expect(await h.refused(who, `select * from adr_regulatory_submissions`)).toMatch(/permission denied/)
      expect(await h.refused(who, `update adr_regulatory_submissions set status='accepted'`)).toMatch(/permission denied/)
      expect(await h.refused(who, `insert into adr_submission_events (submission_id) values (gen_random_uuid())`)).toMatch(/permission denied/)
      expect(await h.refused(who, ACK, [c.rep, PORTAL, 1, 'accepted', 'e', 'r', null, null])).toMatch(/permission denied/)
    }
    expect(await h.refused({}, `update adr_regulatory_submissions set status='accepted'`, [], 'service_role')).toMatch(/permission denied/)
    expect(await h.refused({}, `select get_adr_regulatory_status(array[]::uuid[])`, [], 'anon')).toMatch(/permission denied/)
  })

  it('switches: seven booleans for anyone signed in, with only the hand-off on', async () => {
    expect(await h.call(as.reporter, 'select get_pv_feature_flags()')).toEqual({
      nafdac_external_handoff_enabled: true, vigimobile_integration_enabled: false, vigiflow_integration_enabled: false,
      e2b_r3_validated_export_enabled: false, vigiaccess_api_enabled: false, meddra_terminology_enabled: false, whodrug_terminology_enabled: false })
    expect(await h.refused({}, 'select get_pv_feature_flags()', [], 'anon')).toMatch(/permission denied/)
    expect(await h.act(as.facility, (q) => q('select * from feature_flags'))).toEqual([])
  })
})

describe('evidence from the destination', () => {
  it('is refused while no integration is switched on', async () => {
    const c = await h.submitted()
    expect(await ackRefused(c.rep, 'submitted', 'evt-off')).toMatch(/regulatory_integration_disabled/)
  })

  it('submitted, then accepted: recorded once each, on the right report and version', () => integration(async () => {
    const c = await h.submitted(); const other = await h.submitted()
    await open(as.facility, c.rep)
    const before = await h.content(c.rep)
    expect(await ack(c.rep, 'submitted', 'evt-1')).toMatchObject({ status: 'submitted', duplicate: false })
    expect(await ack(c.rep, 'submitted', 'evt-1')).toMatchObject({ duplicate: true })
    expect(await ack(c.rep, 'accepted', 'evt-2')).toMatchObject({ status: 'accepted', duplicate: false })
    expect(await ackRefused(other.rep, 'accepted', 'evt-2')).toMatch(/already recorded for another/)
    expect(await ackRefused(c.rep, 'accepted', 'evt-3', { version: 2 })).toMatch(/no such submission version/)
    const [s] = await status(as.facility, c.rep)
    expect(s).toMatchObject({ status: 'accepted', external_reference: 'NG-001' })
    expect(s.events.map((e) => [e.previous_status, e.new_status, e.actor_type])).toEqual([
      ['not_started', 'handoff_opened', 'facility'], ['handoff_opened', 'submitted', 'integration'], ['submitted', 'accepted', 'integration']])
    expect(await status(as.facility, other.rep)).toEqual([])
    expect(await h.content(c.rep)).toEqual(before)
  }))

  it('invalid jumps are refused: accepted without a submission, or after a rejection', () => integration(async () => {
    const c = await h.submitted()
    expect(await ackRefused(c.rep, 'accepted', 'j-1')).toMatch(/cannot change from not_started to accepted/)
    await open(as.facility, c.rep)
    expect(await ackRefused(c.rep, 'accepted', 'j-2')).toMatch(/cannot change from handoff_opened to accepted/)
    await ack(c.rep, 'rejected', 'j-3', { code: 'E12', detail: 'Missing onset' })
    expect(await ackRefused(c.rep, 'accepted', 'j-4')).toMatch(/cannot change from rejected to accepted/)
    expect(await ackRefused(c.rep, 'reporter_confirmed', 'j-5')).toMatch(/can only record/)
  }))

  it('evidence is required, and a rejection leaves the report and its routing alone', () => integration(async () => {
    const c = await h.submitted({ routedTo: ID.IMP })
    const before = await h.content(c.rep)
    expect(await ackRefused(c.rep, 'submitted', 'v-1', { ref: null })).toMatch(/evidence_check/)
    expect(await ackRefused(c.rep, 'submitted', ' ')).toMatch(/needs the identifier/)
    expect(await ackRefused(c.rep, 'rejected', 'v-2')).toMatch(/evidence_check/)
    expect(await status(as.facility, c.rep)).toEqual([])
    await ack(c.rep, 'submitted', 'v-3')
    await ack(c.rep, 'rejected', 'v-4', { code: 'E1' })
    expect(await h.content(c.rep)).toEqual(before)
    expect(await ackRefused(c.rep, 'submitted', 'v-5', { ref: 'OTHER' })).toMatch(/different external reference/)
  }))

  it('after a rejection, a new hand-off is a new version and the rejected one is kept', () => integration(async () => {
    const c = await h.submitted()
    await ack(c.rep, 'submitted', 'r-1'); await ack(c.rep, 'rejected', 'r-2', { code: 'E1' })
    expect(await open(as.facility, c.rep)).toMatchObject({ submission_version: 2, noop: false })
    const all = await status(as.facility, c.rep)
    expect(all.map((s) => [s.submission_version, s.status, s.external_reference])).toEqual([[1, 'rejected', 'NG-001'], [2, 'handoff_opened', null]])
    const [v2] = await h.rows('select previous_submission_id from adr_regulatory_submissions where report_id=$1 and submission_version=2', [c.rep])
    expect(v2.previous_submission_id).toBe(all[0].submission_id)
  }))

  it('a verified record cannot be rewritten or deleted, even by the database owner, and events are append-only', () => integration(async () => {
    const c = await h.submitted()
    await ack(c.rep, 'submitted', 'h-1')
    const fails = async (sql) => { try { await h.db.query(sql, [c.rep]) } catch (e) { return e.message } throw new Error('allowed') }
    expect(await fails(`update adr_regulatory_submissions set external_reference='X' where report_id=$1`)).toMatch(/history of a regulatory submission/)
    expect(await fails(`update adr_regulatory_submissions set transmitted_at=now()+interval '1 hour' where report_id=$1`)).toMatch(/history/)
    expect(await fails(`delete from adr_regulatory_submissions where report_id=$1`)).toMatch(/cannot be deleted/)
    expect(await fails(`delete from adr_submission_events where submission_id in (select submission_id from adr_regulatory_submissions where report_id=$1)`)).toMatch(/append-only/)
    expect(await fails(`update adr_submission_events set detail='x' where submission_id in (select submission_id from adr_regulatory_submissions where report_id=$1)`)).toMatch(/append-only/)
    const u = await h.submitted(); await open(as.facility, u.rep)
    await h.db.query(`select set_config('request.jwt.claim.email','admin@x.com',false)`)
    await h.db.query('delete from adr_reports where report_id=$1', [u.rep]) // an unverified hand-off goes with its report
    expect((await h.one('select count(*)::int n from adr_regulatory_submissions where report_id=$1', [u.rep])).n).toBe(0)
  }))
})

describe('follow-up requested by a reviewer', () => {
  it('needs a platform reviewer and a reason, and is recorded', async () => {
    const c = await h.submitted()
    const { submission_id: id } = await open(as.facility, c.rep)
    const sql = 'select request_adr_regulatory_follow_up($1,$2)'
    expect(await h.refused(as.facility, sql, [id, 'x'])).toMatch(/admin only/)
    expect(await h.refused(as.admin, sql, [id, ' '])).toMatch(/Give a reason/)
    expect(await h.call(as.admin, sql, [id, 'Onset date missing'])).toMatchObject({ status: 'follow_up_required' })
    expect(await h.call(as.admin, sql, [id, 'again'])).toMatchObject({ noop: true })
    expect((await status(as.facility, c.rep))[0]).toMatchObject({ follow_up_reason: 'Onset date missing' })
    expect(await open(as.facility, c.rep)).toMatchObject({ submission_version: 2 })
  })
  it('applies again without harm', async () => { await h.db.exec(M(REGULATORY)); expect((await h.one(`select count(*)::int n from feature_flags`)).n).toBe(11) })
})
