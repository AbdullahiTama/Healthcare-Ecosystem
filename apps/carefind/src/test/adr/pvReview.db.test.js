// @vitest-environment node
// carehub_20270453_adr_pv_review on PGlite: possible duplicates and their decisions, case reviews, licensed terminology, case facts.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { pvHarness, as, ID, M, REGULATORY, FOLLOW_UPS, PV_REVIEW } from './pvHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 300000 })
let h
beforeAll(async () => { h = await pvHarness([REGULATORY, FOLLOW_UPS, PV_REVIEW]) }, 300000)
afterAll(async () => { await h?.db.close() })

const FIND = 'select find_adr_duplicate_candidates($1,$2)'
const DECIDE = 'select review_adr_duplicate($1,$2,$3,$4,$5,$6)'
const REVIEW = 'select record_adr_case_review($1,$2,$3,$4,$5)'
const FACTS = 'select list_adr_pv_case_facts($1)'
const candidates = (who, rep, biz = null) => h.call(who, FIND, [rep, biz])
// Reports of one test never meet those of another: each uses its own medicine.
const pair = async (brand, a = {}, b = {}) => [await h.submitted({ brand, generic: brand, ...a }), await h.submitted({ brand, generic: brand, business: ID.FAC2, by: ID.FAC2_MGR, ...b })]

describe('possible duplicates', () => {
  it('finds the same event reported twice and says why, without repeating the patient', async () => {
    const [a, b] = await pair('Dupa', { patient: 'ZZ-SECRET-1' }, { patient: 'zz secret 1' })
    const found = await candidates(as.admin, a.rep)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ report_id: b.rep, likely: true, decision: null })
    expect(found[0].reasons).toEqual(['Same medicine', 'Same or similar reaction', 'Same patient identifier', 'Same age and sex', 'Reaction started on the same day', 'Same batch number'])
    expect(JSON.stringify(found)).not.toMatch(/secret/i)
  })
  it('the same medicine and reaction alone is never a duplicate', async () => {
    const [a] = await pair('Dupb', { patient: 'P1', age: 20, gender: 'female', onset: '2026-11-01', batch: 'X1' }, { patient: 'P2', age: 60, gender: 'male', onset: '2026-12-01', batch: 'X2' })
    expect(await candidates(as.admin, a.rep)).toEqual([])
  })
  it('nor is a different patient who happens to share the day and the batch', async () => {
    const [a] = await pair('Dupc', { patient: 'P1', age: 20 }, { patient: 'P2', age: 60 })
    expect(await candidates(as.admin, a.rep)).toEqual([])
  })
  it('versions of one case are not duplicates of each other', async () => {
    const a = await h.submitted({ brand: 'Dupd', generic: 'Dupd' })
    const f = await h.call(as.facility, `select start_adr_follow_up($1,'final_outcome')`, [a.rep])
    await h.call(as.facility, 'select submit_adr_report($1)', [f.report_id])
    expect(await candidates(as.admin, a.rep)).toEqual([])
    expect(await h.refused(as.admin, DECIDE, [a.rep, f.report_id, 'dismissed', 'x', null, null])).toMatch(/versions of the same case/)
  })
  it('a decision needs a reason, a confirmed one its primary; both reports and their routes stay', async () => {
    const [a, b] = await pair('Dupe', { routedTo: ID.IMP })
    const before = [await h.content(a.rep), await h.content(b.rep)]
    expect(await h.refused(as.admin, DECIDE, [a.rep, b.rep, 'confirmed', ' ', a.rep, null])).toMatch(/reason/)
    expect(await h.refused(as.admin, DECIDE, [a.rep, b.rep, 'confirmed', 'Same event', null, null])).toMatch(/primary case/)
    await h.call(as.admin, DECIDE, [a.rep, b.rep, 'investigate', 'Asking both', null, null])
    await h.call(as.admin, DECIDE, [b.rep, a.rep, 'confirmed', 'Same event', a.rep, null])
    expect((await candidates(as.admin, b.rep))[0]).toMatchObject({ decision: 'confirmed', primary_report_id: a.rep, decision_reason: 'Same event' })
    expect([await h.content(a.rep), await h.content(b.rep)]).toEqual(before)
    expect((await h.rows(`select 1 from adr_duplicate_reviews where report_id=least($1::uuid,$2::uuid) and other_report_id=greatest($1::uuid,$2::uuid)`, [a.rep, b.rep]))).toHaveLength(2)
    const facts = Object.fromEntries((await h.call(as.admin, FACTS, [null])).map((f) => [f.report_id, f]))
    expect(facts[b.rep]).toMatchObject({ primary_report_id: a.rep, duplicates: 0 })
    expect(facts[a.rep].primary_report_id).toBe(null)
  })
  it('a company compares only cases routed to it, and its decision is its own', async () => {
    const a = await h.submitted({ brand: 'Dupf', generic: 'Dupf', routedTo: ID.IMP })
    const b = await h.submitted({ brand: 'Dupf', generic: 'Dupf', routedTo: ID.IMP })
    const hidden = await h.submitted({ brand: 'Dupf', generic: 'Dupf' })
    expect((await candidates(as.company, a.rep, ID.IMP)).map((c) => c.report_id)).toEqual([b.rep])
    expect(await h.refused(as.company, DECIDE, [a.rep, hidden.rep, 'dismissed', 'x', null, ID.IMP])).toMatch(/Case not found/)
    await h.call(as.company, DECIDE, [a.rep, b.rep, 'dismissed', 'Two patients', null, ID.IMP])
    expect((await candidates(as.admin, a.rep)).every((c) => c.decision === null)).toBe(true)
  })
  it('nobody else finds or decides', async () => {
    const [a, b] = await pair('Dupg')
    for (const [who, biz] of [[as.facility, null], [as.facility, ID.FAC], [as.otherCompany, ID.WHOLE], [as.company, ID.IMP], [as.company, null], [as.reporter, null]]) {
      expect(await h.refused(who, FIND, [a.rep, biz])).toMatch(/Case not found/)
      expect(await h.refused(who, DECIDE, [a.rep, b.rep, 'dismissed', 'x', null, biz])).toMatch(/Case not found/)
    }
  })
})

describe('case reviews', () => {
  it('records the decision, the note and the reminder, for the reviewer\'s side only', async () => {
    const a = await h.submitted({ routedTo: ID.IMP, serious: 'hospitalization' })
    await h.call(as.admin, REVIEW, [a.rep, 'escalated', 'Called the hospital', '2099-01-01', null])
    await h.call(as.company, REVIEW, [a.rep, 'reviewed', 'Medical review done', null, ID.IMP])
    const list = (who, biz) => h.call(who, 'select get_adr_case_reviews($1,$2)', [a.rep, biz])
    expect((await list(as.admin, null)).map((r) => [r.action, r.note, r.remind_on])).toEqual([['escalated', 'Called the hospital', '2099-01-01']])
    expect((await list(as.company, ID.IMP)).map((r) => [r.action, r.reviewer_name])).toEqual([['reviewed', 'Importer Manager']])
    const facts = (await h.call(as.admin, FACTS, [null])).find((f) => f.report_id === a.rep)
    expect(facts.review).toMatchObject({ action: 'escalated', remind_on: '2099-01-01' })
    expect(facts.first_review_at).toBeTruthy()
  })
  it('needs a note and a date to come, and changes nothing in the report or in any other status', async () => {
    const a = await h.submitted({ routedTo: ID.IMP })
    const before = await h.content(a.rep)
    expect(await h.refused(as.admin, REVIEW, [a.rep, 'reviewed', '', null, null])).toMatch(/note/)
    expect(await h.refused(as.admin, REVIEW, [a.rep, 'reviewed', 'x', '2001-01-01', null])).toMatch(/passed/)
    await h.call(as.admin, REVIEW, [a.rep, 'no_further_action', 'Expected reaction', null, null])
    expect(await h.content(a.rep)).toEqual(before)
    expect(await h.rows('select 1 from adr_regulatory_submissions where report_id=$1', [a.rep])).toEqual([])
  })
  it('is refused to reporters, facilities and unrouted companies', async () => {
    const a = await h.submitted({ routedTo: ID.IMP })
    for (const [who, biz] of [[as.facility, null], [as.facility, ID.FAC], [as.otherCompany, ID.WHOLE], [as.otherCompany, ID.IMP], [as.reporter, null]]) {
      expect(await h.refused(who, REVIEW, [a.rep, 'reviewed', 'x', null, biz])).toMatch(/Case not found/)
    }
  })
})

describe('the review records', () => {
  it('cannot be read directly, changed or deleted', async () => {
    const [a, b] = await pair('Duph')
    await h.call(as.admin, DECIDE, [a.rep, b.rep, 'dismissed', 'x', null, null])
    await h.call(as.admin, REVIEW, [a.rep, 'reviewed', 'x', null, null])
    for (const t of ['adr_duplicate_reviews', 'adr_case_reviews', 'adr_term_codings', 'adr_terminology_terms', 'adr_terminology_releases']) {
      expect(await h.refused(as.admin, `select * from ${t}`)).toMatch(/permission denied/)
    }
    await expect(h.db.query(`update adr_duplicate_reviews set reason='y'`)).rejects.toThrow(/append-only/)
    await expect(h.db.query(`delete from adr_case_reviews`)).rejects.toThrow(/append-only/)
    await expect(h.db.query(`update adr_case_reviews set note='y'`)).rejects.toThrow(/append-only/)
  })
})

describe('terminology', () => {
  const CODE = 'select code_adr_term($1,$2,$3,$4)'
  it('without a licence nothing is searched or coded, and reports work as before', async () => {
    const a = await h.submitted()
    const row = (await h.one('select reaction_id from adr_report_reactions where report_id=$1', [a.rep])).reaction_id
    expect(await h.call(as.admin, 'select get_adr_terminology_status()')).toEqual({ meddra: { enabled: false, version: null }, whodrug: { enabled: false, version: null } })
    expect(await h.call(as.admin, `select search_adr_terms('meddra','rash')`)).toEqual({ available: false, terms: [] })
    expect(await h.refused(as.admin, CODE, ['reaction', row, 'meddra', '1'])).toMatch(/terminology_not_licensed/)
    await h.flag('meddra_terminology_enabled', true) // the flag alone does not make a licence
    expect(await h.refused(as.admin, CODE, ['reaction', row, 'meddra', '1'])).toMatch(/terminology_not_licensed/)
    await h.flag('meddra_terminology_enabled', false)
  })
  it('with a release loaded, accepts only its codes and keeps the reporter\'s words and the version', async () => {
    // Invented for this test: not MedDRA content.
    const rel = (await h.one(`insert into adr_terminology_releases (dictionary,version,licence_reference,is_active) values ('meddra','TEST-1','TEST',true) returning release_id`)).release_id
    await h.db.query(`insert into adr_terminology_terms values ($1,'TEST-CODE','Test rash term','PT')`, [rel])
    const a = await h.submitted({ reaction: 'Red spots all over' })
    const row = (await h.one('select reaction_id from adr_report_reactions where report_id=$1', [a.rep])).reaction_id
    expect((await h.call(as.admin, `select search_adr_terms('meddra','rash')`)).available).toBe(false) // the licence alone does not turn it on
    await h.flag('meddra_terminology_enabled', true)
    expect((await h.call(as.admin, `select search_adr_terms('meddra','rash')`)).terms).toEqual([{ code: 'TEST-CODE', term: 'Test rash term', level: 'PT' }])
    expect(await h.refused(as.admin, CODE, ['reaction', row, 'meddra', '10037844'])).toMatch(/not in the active release/)
    expect(await h.refused(as.admin, CODE, ['product', a.prod, 'meddra', 'TEST-CODE'])).toMatch(/does not code/)
    await h.call(as.admin, CODE, ['reaction', row, 'meddra', 'TEST-CODE'])
    expect((await h.call(as.admin, 'select get_adr_term_codings($1)', [a.rep]))[0]).toMatchObject({ code: 'TEST-CODE', term: 'Test rash term', dictionary_version: 'TEST-1', verbatim: 'Red spots all over' })
    expect((await h.content(a.rep)).reactions[0].j.reaction_description).toBe('Red spots all over')
    for (const who of [as.facility, as.company, as.reporter]) {
      expect(await h.refused(who, `select search_adr_terms('meddra','rash')`)).toMatch(/admin only/)
      expect(await h.refused(who, CODE, ['reaction', row, 'meddra', 'TEST-CODE'])).toMatch(/admin only/)
      expect(await h.call(who, 'select get_adr_term_codings($1)', [a.rep])).toEqual([])
    }
    await h.flag('meddra_terminology_enabled', false)
  })
})

describe('case facts', () => {
  it('one row per case, with the latest version\'s facts and the statuses side by side', async () => {
    const a = await h.submitted({ brand: 'Facta', routedTo: ID.IMP, unknown: ['disability'] })
    await h.call(as.facility, 'select open_adr_regulatory_handoff($1)', [a.rep])
    const f = await h.call(as.facility, `select start_adr_follow_up($1,'final_outcome')`, [a.rep])
    await h.act(as.facility, (q) => q(`update adr_report_reactions set outcome='recovered' where report_id='${f.report_id}'`))
    await h.call(as.facility, 'select submit_adr_report($1)', [f.report_id])
    const all = await h.call(as.admin, FACTS, [null])
    expect(all.filter((x) => x.products.includes('Facta'))).toHaveLength(1)
    const row = all.find((x) => x.report_id === a.rep)
    expect(row).toMatchObject({ status: 'submitted', facility: 'Pharmacy A', follow_ups: 1, missing: [], routes: { total: 1, routed: 1, unmatched: 0, pending: 0 } })
    expect(row.reactions[0]).toMatchObject({ outcome: 'recovered', seriousness_unknown: ['disability'] })
    expect(row.regulatory).toEqual([expect.objectContaining({ status: 'handoff_opened', transmitted_at: null, acknowledged_at: null })])
  })
  it('a company gets its own cases, with no facility and no reporter', async () => {
    const a = await h.submitted({ brand: 'Factb', routedTo: ID.IMP }); const b = await h.submitted({ brand: 'Factb' })
    const mine = await h.call(as.company, FACTS, [ID.IMP])
    expect(mine.map((x) => x.report_id)).toContain(a.rep)
    expect(mine.map((x) => x.report_id)).not.toContain(b.rep)
    expect(JSON.stringify(mine)).not.toMatch(/Pharmacy A|Pharm A|08010000001|CD-PATIENT/)
  })
  it('is refused to anyone asking for another view than theirs', async () => {
    for (const [who, biz] of [[as.facility, null], [as.company, null], [as.otherCompany, ID.IMP], [as.reporter, null], [as.reporter, ID.IMP]]) {
      expect(await h.refused(who, FACTS, [biz])).toMatch(/Not allowed/)
    }
  })
  it('drafts are not cases, and the migration applies again without harm', async () => {
    const d = await h.facilityDraft({ brand: 'Factc' })
    expect((await h.call(as.admin, FACTS, [null])).map((x) => x.report_id)).not.toContain(d.rep)
    await h.db.exec(M(PV_REVIEW))
  })
})
