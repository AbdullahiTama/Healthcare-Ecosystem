// @vitest-environment node
// Default report templates (carehub_20270218), on PGlite with the real migrations and roles: every hospital without a
// template of a type gets CareHub's default waiting in review; a hospital that already has one keeps it; other
// business types get none; running the seed again adds nothing; the owner (who did not write it) can approve and
// activate it, a radiographer cannot; once active, released results issue report documents from it.
// docs/architecture/Hospital-Radiology-and-Reports.md (§ Default templates)
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { BIZ, OTHER, OWNER, DOCTOR, RADIOGRAPHER, PT, MIGRATIONS } from './hospitalFixture'
import { createReportsDb, actor, j, HOSP2, ADMIN2, RADIO2 } from './reportsFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 180000 })

const versions = async (act, biz) => (await act(null, `
  select config_key k, version, status, authors = '{}' no_authors, created_by is null sys, submitted_by is null sys_submit,
         created_by_name, submitted_by_name, hospital_report_layout_problem(config_key, definition) problem
    from hospital_config_versions where business_id = '${biz}' and config_type = 'report_layout' order by config_key, version`)).rows

describe('default report templates: seeded in review for every hospital that has none', () => {
  let db, act
  beforeAll(async () => {
    db = await createReportsDb()
    act = actor(db)
    // BIZ already has a laboratory template (a draft by an administrator): the seed must leave that key alone.
    const d = await act(ADMIN2, `select hospital_config_create_draft('${BIZ}', 'report_layout', 'report.laboratory', '{"report_type":"laboratory"}', 'own')`)
    if (d.error) throw new Error(d.error)
    await db.exec(MIGRATIONS.reportDefaults)
  })

  it('seeds the missing types as version 1 in review, written by CareHub, each passing the layout check', async () => {
    const biz = await versions(act, BIZ)
    expect(biz.map((v) => [v.k, v.version, v.status])).toEqual([['report.laboratory', 1, 'draft'], ['report.radiology', 1, 'in_review']])
    expect(biz[1]).toMatchObject({ no_authors: true, sys: true, sys_submit: true, created_by_name: 'CareHub (default)', submitted_by_name: 'CareHub (default)', problem: null })
    const h2 = await versions(act, HOSP2)
    expect(h2.map((v) => [v.k, v.version, v.status, v.problem])).toEqual([['report.laboratory', 1, 'in_review', null], ['report.radiology', 1, 'in_review', null]])
    expect(await versions(act, OTHER)).toEqual([])
  })

  it('records one system "submit" audit event per seeded version', async () => {
    const r = await act(null, `select count(*)::int n, bool_and(actor_id is null) sys, bool_and((detail ->> 'seeded')::boolean) seeded
                                 from hospital_audit_events where event = 'submit' and subject_type = 'config_version'`)
    expect(r.rows).toEqual([{ n: 3, sys: true, seeded: true }])
  })

  it('is idempotent: running it again adds nothing', async () => {
    await db.exec(MIGRATIONS.reportDefaults)
    expect((await act(null, `select count(*)::int n from hospital_config_versions where config_type = 'report_layout'`)).rows).toEqual([{ n: 4 }])
  })

  it('shows the owner the default as not theirs, so the owner may approve and activate it; a radiographer may not', async () => {
    const list = (await act(OWNER, `select hospital_report_templates('${BIZ}') r`)).rows[0].r
    const seeded = list.find((v) => v.config_key === 'report.radiology')
    expect(seeded).toMatchObject({ status: 'in_review', mine: false, created_by_name: 'CareHub (default)' })
    expect((await act(RADIOGRAPHER, `select hospital_config_transition('${seeded.id}', 'approve')`)).error).toMatch(/Only the owner or a hospital administrator/)
    expect((await act(OWNER, `select hospital_config_transition('${seeded.id}', 'approve') ->> 'status' s`)).rows).toEqual([{ s: 'approved' }])
    expect((await act(OWNER, `select hospital_config_transition('${seeded.id}', 'activate') ->> 'status' s`)).rows).toEqual([{ s: 'active' }])
  })

  it('once active, a verified radiology report is issued from the default layout', async () => {
    const scan = `(select id from imaging_requests where scan_type = 'Default chest X-ray' order by created_at desc limit 1)`
    const c = await act(DOCTOR, `select complete_hospital_consultation('${PT(1)}', ${j({ presenting_complaint: 'Cough', primary_diagnosis: 'Cough', disposition: 'Discharge' })},
                                   '[]', '{}', ${j([{ scan_type: 'Default chest X-ray', body_part: 'Chest' }])})`)
    expect(c.error).toBeUndefined()
    for (const sql of [`select perform_imaging(${scan})`, `select save_imaging_draft(${scan}, 'PA view', 'Clear lungs.', 'Normal chest.')`, `select submit_imaging_report(${scan})`]) {
      expect((await act(RADIOGRAPHER, sql)).error).toBeUndefined()
    }
    expect((await act(RADIO2, `select verify_imaging_report(${scan}) ->> 'exam_status' s`)).rows).toEqual([{ s: 'released' }])
    const rep = (await act(null, `select template_key, template_version, template_definition ->> 'title' title, rendered_html html
                                     from issued_reports where subject_id = ${scan}`)).rows
    expect(rep).toHaveLength(1)
    expect(rep[0]).toMatchObject({ template_key: 'report.radiology', template_version: 1, title: 'Radiology report' })
    expect(rep[0].html).toContain('Clear lungs.')
    expect(rep[0].html).toContain('This report was issued electronically.')
  })
})
