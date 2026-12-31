// @vitest-environment node
// carehub_20270459_adr_nafdac_form_fields on PGlite: the new answers are kept, required and locked like the old ones, and a
// routed company still never sees who reported.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { pvHarness, as, ID, M, REGULATORY, FOLLOW_UPS, PV_REVIEW, NAFDAC_FIELDS } from './pvHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 300000 })
let h
beforeAll(async () => { h = await pvHarness([REGULATORY, FOLLOW_UPS, PV_REVIEW, NAFDAC_FIELDS]) }, 300000)
afterAll(async () => { await h?.db.close() })
const missing = async (rep) => (await h.one('select missing from adr_icsr_missing($1)', [rep])).missing

describe('the completeness gate', () => {
  it('takes a date of birth or an age with its unit, and nothing less', async () => {
    const { rep } = await h.facilityDraft()
    const set = (sql) => h.db.query(`update adr_reports set ${sql} where report_id=$1`, [rep])
    expect(await missing(rep)).toEqual([])
    await set('patient_age_unit=null')
    expect(await missing(rep)).toEqual(['Age unit'])
    await set(`patient_age=null, patient_age_group='adult'`)
    expect(await missing(rep)).toEqual(['Patient age or date of birth'])
    await set(`patient_dob='1990-01-01'`)
    expect(await missing(rep)).toEqual([])
    await set(`patient_dob=null, patient_age=700, patient_age_unit='day'`)
    expect(await missing(rep)).toEqual([])
  })
  it('refuses a value that is not one of the form’s', async () => {
    const { rep, prod } = await h.facilityDraft()
    await expect(h.db.query(`update adr_reports set patient_age_unit='decade' where report_id=$1`, [rep])).rejects.toThrow(/check/)
    await expect(h.db.query(`update adr_reports set reaction_country='Nigeria' where report_id=$1`, [rep])).rejects.toThrow(/check/)
    await expect(h.db.query(`update adr_report_products set action_taken='withdrawn' where product_id=$1`, [prod])).rejects.toThrow(/check/)
    await expect(h.db.query(`update adr_report_reactions set duration_value=-1 where report_id=$1`, [rep])).rejects.toThrow(/check/)
  })
})

describe('a submitted report', () => {
  it('keeps the new answers fixed, and a follow-up carries them', async () => {
    const { rep, prod } = await h.facilityDraft()
    await h.db.query(`update adr_reports set reporter_given_name='Pat', reporter_family_name='Agent', reaction_country='NG', additional_comments='as written' where report_id=$1`, [rep])
    await h.db.query(`update adr_report_products set action_taken='stopped', duration_value=3, duration_unit='day' where product_id=$1`, [prod])
    await h.db.query(`insert into adr_report_concomitant_meds (report_id,name,route,action_taken) values ($1,'Herbal tea','Oral','unknown')`, [rep])
    expect((await h.call(as.facility, 'select submit_adr_report($1)', [rep])).valid).toBe(true)
    expect(await h.refused(as.facility, `update adr_reports set patient_age_unit='day' where report_id=$1`, [rep])).toMatch(/follow-up/)
    expect(await h.refused(as.facility, `update adr_report_products set action_taken='unknown' where product_id=$1`, [prod])).toMatch(/follow-up/)

    const out = await h.call(as.facility, `select start_adr_follow_up($1,'additional_information','More detail')`, [rep])
    const next = out.report_id ?? out
    expect(await h.one('select reporter_given_name g, reaction_country c, additional_comments a, patient_age_unit u from adr_reports where report_id=$1', [next]))
      .toEqual({ g: 'Pat', c: 'NG', a: 'as written', u: 'year' })
    expect(await h.one('select action_taken a, duration_unit u from adr_report_products where report_id=$1', [next])).toEqual({ a: 'stopped', u: 'day' })
    expect(await h.one('select name n, action_taken a from adr_report_concomitant_meds where report_id=$1', [next])).toEqual({ n: 'Herbal tea', a: 'unknown' })
  })

  it('is shown to its company without the reporter’s names, and the company cannot write through the view', async () => {
    const { rep, prod } = await h.facilityDraft()
    await h.db.query(`update adr_reports set reporter_given_name='Pat', reporter_family_name='Agent' where report_id=$1`, [rep])
    await h.call(as.facility, `select create_adr_product_route($1,$2,'verified',$3,NULL,NULL)`, [rep, prod, ID.IMP])
    await h.call(as.facility, 'select submit_adr_report($1)', [rep])
    const view = (who) => h.act(who, (q) => q('select patient_age_unit, reporter_given_name, reporter_family_name, reporter_name from adr_pv_case_view where report_id=$1', [rep]))
    expect((await view(as.company))[0]).toEqual({ patient_age_unit: 'year', reporter_given_name: null, reporter_family_name: null, reporter_name: null })
    expect((await view(as.admin))[0]).toMatchObject({ reporter_given_name: 'Pat', reporter_family_name: 'Agent' })
    expect(await view(as.otherCompany)).toEqual([])
    expect(await h.refused(as.company, `update adr_pv_case_view set patient_age_unit='day' where report_id=$1`, [rep])).toMatch(/permission denied/)
    expect(JSON.stringify(await h.call(as.company, 'select get_adr_case_history($1)', [rep]))).not.toMatch(/Pat"|Agent/)
  })
})

it('ages in different units are not taken for the same age', async () => {
  const a = await h.submitted({ patient: 'DU', age: 6 })
  const b = await h.facilityDraft({ patient: 'DU', age: 6, business: ID.FAC2, by: ID.FAC2_MGR })
  const facts = async () => JSON.stringify(await h.rows('select * from adr_duplicate_matches($1,$2)', [[a.rep], [b.rep]]))
  await h.call(as.otherFacility, 'select submit_adr_report($1)', [b.rep])
  const same = await facts()
  const c = await h.facilityDraft({ patient: 'DU', age: 6, business: ID.FAC2, by: ID.FAC2_MGR })
  await h.db.query(`update adr_reports set patient_age_unit='month' where report_id=$1`, [c.rep])
  await h.call(as.otherFacility, 'select submit_adr_report($1)', [c.rep])
  const other = JSON.stringify(await h.rows('select * from adr_duplicate_matches($1,$2)', [[a.rep], [c.rep]]))
  expect(other.replaceAll(c.rep, b.rep)).not.toBe(same)
})

it('can be applied twice only as far as it is safe: it stops instead of patching a function again', async () => {
  await expect(h.db.exec(M(NAFDAC_FIELDS))).rejects.toThrow(/not the version this migration expects/)
  await h.db.exec('rollback').catch(() => {})
})

describe('a draft medicine that moves to the other list', () => {
  // CareFind takes it out of the suspected medicines and adds it to the others. A company choice made for it goes with it.
  it('its reporter can delete it, with the company choice saved for it', async () => {
    const { rep, prod } = await h.publicReport({ submit: false })
    await h.call(as.reporter, `select create_adr_product_route($1,$2,'unknown',NULL,NULL,NULL)`, [rep, prod])
    await h.act(as.reporter, (q) => q(`delete from adr_report_products where product_id=$1`, [prod]))
    expect(await h.rows(`select 1 from adr_report_products where product_id=$1`, [prod])).toEqual([])
    expect(await h.rows(`select 1 from adr_product_company_routes where report_id=$1`, [rep])).toEqual([])
  })
})
