// @vitest-environment node
// carehub_20270452_adr_follow_up_versions on PGlite: a submitted report cannot be edited, a follow-up starts from it and
// leaves it as it was, and each reader sees only the versions they are entitled to.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { pvHarness, as, ID, M, REGULATORY, FOLLOW_UPS } from './pvHarness.js'
import { diffVersions } from '../../../../../packages/shared-pharmacovigilance/src/index.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 300000 })
let h
beforeAll(async () => { h = await pvHarness([REGULATORY, FOLLOW_UPS]) }, 300000)
afterAll(async () => { await h?.db.close() })

const START = 'select start_adr_follow_up($1,$2,$3)'
const start = (who, rep, kind = 'additional_information', reason = null) => h.call(who, START, [rep, kind, reason])
const history = (who, rep) => h.call(who, 'select get_adr_case_history($1)', [rep])
const submit = (rep) => h.call(as.facility, 'select submit_adr_report($1)', [rep])

describe('a submitted report is fixed', () => {
  it('no field, product, medicine, reaction or photo can be changed or added by the API, admin included', async () => {
    const c = await h.submitted()
    const before = await h.content(c.rep)
    for (const who of [as.facility, as.admin]) {
      for (const sql of [
        `update adr_reports set patient_age=1 where report_id='${c.rep}'`,
        `update adr_reports set status='draft' where report_id='${c.rep}'`,
        `update adr_reports set gate_validated_at=null where report_id='${c.rep}'`,
        `update adr_report_products set product_brand_name='X' where report_id='${c.rep}'`,
        `insert into adr_report_products (report_id,product_brand_name) values ('${c.rep}','X')`,
        `update adr_report_reactions set outcome='recovered' where report_id='${c.rep}'`,
        `insert into adr_report_concomitant_meds (report_id,name) values ('${c.rep}','X')`,
        `insert into adr_report_evidence_photos (report_id,evidence_photo_file,evidence_photo_type) values ('${c.rep}','x','other')`,
      ]) expect(await h.refused(who, sql), sql).toMatch(/add follow-up information instead/)
    }
    expect(await h.content(c.rep)).toEqual(before)
  })
  it('archiving still works, and an archived submitted report stays fixed', async () => {
    const c = await h.submitted()
    await h.act(as.facility, (q) => q(`update adr_reports set status='follow_up_required' where report_id='${c.rep}'`))
    expect(await h.refused(as.facility, `update adr_reports set patient_age=1 where report_id='${c.rep}'`)).toMatch(/follow-up/)
    expect(await h.refused(as.facility, `update adr_report_products set dose='1' where report_id='${c.rep}'`)).toMatch(/follow-up/)
  })
  it('a draft can be edited as before, and an archived draft too', async () => {
    const c = await h.facilityDraft()
    await h.act(as.facility, async (q) => {
      await q(`update adr_reports set patient_age=2, status='follow_up_required' where report_id='${c.rep}'`)
      await q(`update adr_reports set patient_age=3 where report_id='${c.rep}'`)
      await q(`update adr_report_products set dose='1' where report_id='${c.rep}'`)
    })
    expect((await h.content(c.rep)).report.j.patient_age).toBe(3)
  })
  it('the gate cannot be walked around by updating or inserting the status', async () => {
    const c = await h.facilityDraft()
    await h.db.query(`update adr_reports set reporter_qualification=null where report_id='${c.rep}'`)
    expect(await h.refused(as.facility, `update adr_reports set status='submitted' where report_id='${c.rep}'`)).toMatch(/not complete: Reporter qualification/)
    expect(await h.refused(as.facility, `update adr_reports set status='submitted', reporter_qualification='x' where report_id='${c.rep}'`)).toMatch(/save the report before/)
    expect(await h.refused(as.facility, `update adr_reports set gate_validated_at=now() where report_id='${c.rep}'`)).toMatch(/recorded when the report is submitted/)
    expect(await h.refused(as.facility, `insert into adr_reports (business_id,module_type,status) values ('${ID.FAC}','community_pharmacy','submitted')`)).toMatch(/starts as a draft/)
  })
  it('a correction of the source by a platform reviewer still works', async () => {
    const c = await h.submitted()
    await h.call(as.admin, `select correct_adr_report_source($1,'health_facility','wrong channel')`, [c.rep])
    expect((await h.content(c.rep)).report.j.report_source).toBe('health_facility')
  })
})

describe('starting a follow-up', () => {
  it('copies the report into a linked draft and leaves the original exactly as it was', async () => {
    const c = await h.submitted({ routedTo: ID.IMP })
    const before = await h.content(c.rep)
    const f = await start(as.facility, c.rep, 'final_outcome')
    expect(f).toMatchObject({ version: 1, noop: false, report_number: `${before.report.j.report_number}-F1` })
    expect(await h.content(c.rep)).toEqual(before)
    const copy = await h.content(f.report_id)
    expect(copy.report.j).toMatchObject({ status: 'draft', follow_up_of_report_id: c.rep, follow_up_version_number: 1, follow_up_kind: 'final_outcome', follow_up_created_by: ID.FAC_MGR, gate_validated_at: null, patient_identifier: 'CD-PATIENT', report_source: 'business_facility' })
    expect(copy.products[0].j).toMatchObject({ product_brand_name: 'Ampiclox', source_row_id: c.prod })
    expect(copy.reactions).toHaveLength(1)
    expect(copy.routes).toEqual([]) // the case keeps its one route: no second case at the company
  })
  it('a second start returns the open draft; the next one after submission is F2 and starts from F1', async () => {
    const c = await h.submitted()
    const a = await start(as.facility, c.rep)
    expect(await start(as.facility, c.rep, 'final_outcome')).toMatchObject({ report_id: a.report_id, noop: true })
    await h.act(as.facility, (q) => q(`update adr_report_reactions set outcome='recovered' where report_id='${a.report_id}'`))
    expect(await submit(a.report_id)).toMatchObject({ valid: true })
    const b = await start(as.facility, a.report_id)
    expect(b).toMatchObject({ version: 2, noop: false })
    expect(b.report_number).toMatch(/^ADR-\d{4}-\d{6}-F2$/)
    const copy = await h.content(b.report_id)
    expect(copy.report.j.follow_up_of_report_id).toBe(c.rep)
    expect(copy.reactions[0].j.outcome).toBe('recovered')
  })
  it('the gate applies to a follow-up as to any report', async () => {
    const c = await h.submitted()
    const f = await start(as.facility, c.rep)
    await h.act(as.facility, (q) => q(`update adr_reports set patient_identifier='' where report_id='${f.report_id}'`))
    expect(await submit(f.report_id)).toMatchObject({ valid: false, missing: ['Patient identifier'] })
  })
  it('needs a submitted report, a known kind, and a reason for a correction', async () => {
    const d = await h.facilityDraft()
    expect(await h.refused(as.facility, START, [d.rep, 'additional_information', null])).toMatch(/Submit the report before/)
    const c = await h.submitted()
    expect(await h.refused(as.facility, START, [c.rep, 'rewrite', null])).toMatch(/kind of follow-up/)
    expect(await h.refused(as.facility, START, [c.rep, 'corrected_information', ' '])).toMatch(/Say why/)
  })
  it('is refused to other tenants, to the routed company and to other reporters', async () => {
    const c = await h.submitted({ routedTo: ID.IMP })
    const p = await h.publicReport()
    for (const who of [as.otherFacility, as.company, as.otherCompany, as.reporter]) expect(await h.refused(who, START, [c.rep, 'additional_information', null])).toMatch(/Report not found/)
    expect(await h.refused(as.otherReporter, START, [p.rep, 'additional_information', null])).toMatch(/Report not found/)
  })
  it('the CareFind reporter can add to their own, and submit it', async () => {
    const p = await h.publicReport()
    const f = await start(as.reporter, p.rep)
    await h.act(as.reporter, (q) => q(`update adr_report_reactions set outcome='recovered' where report_id='${f.report_id}'`))
    expect(await h.call(as.reporter, 'select submit_adr_public_report($1)', [f.report_id])).toMatchObject({ valid: true })
    expect((await h.content(p.rep)).reactions[0].j.outcome).toBe('unknown')
  })
  it('the link between versions cannot be made or changed by the API', async () => {
    const c = await h.submitted(); const d = await h.facilityDraft()
    expect(await h.refused(as.facility, `update adr_reports set follow_up_of_report_id='${c.rep}' where report_id='${d.rep}'`)).toMatch(/identity and version/)
    expect(await h.refused(as.facility, `insert into adr_reports (business_id,module_type,follow_up_of_report_id) values ('${ID.FAC}','community_pharmacy','${c.rep}')`)).toMatch(/start a follow-up/)
  })
  it('a follow-up of a case already handed off points at that submission, which keeps its own state', async () => {
    const c = await h.submitted()
    const first = await h.call(as.facility, 'select open_adr_regulatory_handoff($1)', [c.rep])
    await h.call(as.facility, `select confirm_adr_regulatory_submission($1,'REF-1')`, [first.submission_id])
    const f = await start(as.facility, c.rep); await submit(f.report_id)
    const second = await h.call(as.facility, 'select open_adr_regulatory_handoff($1)', [f.report_id])
    expect((await h.one('select previous_submission_id p from adr_regulatory_submissions where submission_id=$1', [second.submission_id])).p).toBe(first.submission_id)
    expect(await h.one('select status, reporter_reference from adr_regulatory_submissions where submission_id=$1', [first.submission_id])).toEqual({ status: 'reporter_confirmed', reporter_reference: 'REF-1' })
  })
})

describe('the history', () => {
  it('shows every version with who, when and what kind, and the differences read correctly', async () => {
    const c = await h.submitted({ routedTo: ID.IMP })
    const f = await start(as.facility, c.rep, 'corrected_information', 'Age was wrong')
    await h.act(as.facility, (q) => q(`update adr_reports set patient_age=54 where report_id='${f.report_id}'`))
    await submit(f.report_id)
    const all = await history(as.facility, f.report_id)
    expect(all.map((v) => [v.is_original, v.version, v.kind, v.reason, v.recorded_by])).toEqual([
      [true, null, null, null, 'Manager A'], [false, 1, 'corrected_information', 'Age was wrong', 'Manager A']])
    expect(diffVersions(all[0], all[1]).map((d) => [d.label, d.before, d.after])).toEqual([['Patient age', 45, 54]])
    expect(JSON.stringify(all)).not.toMatch(/reporter_auth_user_id|created_by_user_id/)
  })
  it('the routed company reads submitted versions without the reporter, and is alerted once with the reference only', async () => {
    const c = await h.submitted({ routedTo: ID.IMP })
    const f = await start(as.facility, c.rep, 'corrected_information', 'Pharm A mistyped')
    expect(await history(as.company, c.rep)).toHaveLength(1) // not the draft
    await submit(f.report_id)
    const seen = await history(as.company, c.rep)
    expect(seen).toHaveLength(2)
    expect(JSON.stringify(seen)).not.toMatch(/Pharm A|08010000001|Manager A/)
    const alerts = await h.rows(`select * from staff_notifications where kind='adr_followup_version_created' and link like '%'||$1`, [c.rep])
    expect(alerts.map((a) => a.staff_id).sort()).toEqual([ID.IMP_MGR, null].sort())
    expect(JSON.stringify(alerts)).not.toMatch(/CD-PATIENT|Pharm A|Rash|Ampiclox/)
  })
  it('nobody else can read it', async () => {
    const c = await h.submitted({ routedTo: ID.IMP })
    for (const who of [as.otherFacility, as.otherCompany, as.reporter]) expect(await h.refused(who, 'select get_adr_case_history($1)', [c.rep])).toMatch(/Report not found/)
  })
  it('follow-ups made before this migration read as part of the case', async () => {
    const c = await h.submitted()
    const old = await h.facilityDraft()
    await h.db.query(`update adr_reports set follow_up_of_report_id='${c.rep}' where report_id='${old.rep}'`)
    await submit(old.rep)
    expect(await history(as.facility, c.rep)).toHaveLength(2)
    expect(await start(as.facility, old.rep)).toMatchObject({ version: 2, noop: false })
  })
  it('applies again without harm', async () => { await h.db.exec(M(FOLLOW_UPS)) })
})
