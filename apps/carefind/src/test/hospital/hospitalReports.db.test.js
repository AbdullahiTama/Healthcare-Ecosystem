// @vitest-environment node
// Clinical report templates and issued reports (carehub_20270217), on PGlite with the real migrations and roles.
// The first describe is the mandatory historical-immutability proof:
//   1. template V1 creates report A; 2. template V2 is activated; 3. report A remains unchanged;
//   4. report B uses V2; 5. reprinting A still reproduces V1's output (even after the renderer itself changes).
// Then: the template workflow (review, four-eyes, frozen definitions, upload, audit), the approved-field mapping and
// escaping, department templates, preview with sample data, laboratory reports issued on release, and access.
// docs/architecture/Hospital-Radiology-and-Reports.md
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { BIZ, OWNER, DOCTOR, LABTECH, NURSE, RADIOGRAPHER, PT } from './hospitalFixture'
import { createReportsDb, actor, activateTemplate, radiologyTemplate, laboratoryTemplate, j, RADIO2, ADMIN2, ADMIN3, RADIO_H2 } from './reportsFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 180000 })

const CONSULT = { presenting_complaint: 'Cough', primary_diagnosis: 'Cough under investigation', management_plan: 'Imaging', disposition: 'Discharge' }
const SCANS = [{ scan_type: 'Chest X-ray', body_part: 'Chest', clinical_info: 'Cough for two weeks' }, { scan_type: 'Abdomen ultrasound', body_part: 'Abdomen' }]
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`
const scanId = (name) => `(select id from imaging_requests where scan_type = '${name}' order by created_at desc limit 1)`

async function orderScans(act, scans = SCANS, lab = {}) {
  const r = await act(DOCTOR, `select complete_hospital_consultation('${PT(1)}', ${j(CONSULT)}, '[]', ${j(lab)}, ${j(scans)}) ->> 'status' s`)
  if (r.error) throw new Error(r.error)
}

// Performed by the radiographer, reported and submitted, verified by a second radiographer. Returns the verify result.
async function reportAndVerify(act, name, findings = 'No focal lung lesion.', impression = 'Normal chest.') {
  for (const sql of [`select perform_imaging(${scanId(name)})`,
    `select save_imaging_draft(${scanId(name)}, 'PA view', ${lit(findings)}, ${lit(impression)})`,
    `select submit_imaging_report(${scanId(name)})`]) {
    const r = await act(RADIOGRAPHER, sql)
    if (r.error) throw new Error(r.error)
  }
  const v = await act(RADIO2, `select verify_imaging_report(${scanId(name)}) r`)
  if (v.error) throw new Error(v.error)
  return v.rows[0].r
}

const row = async (act, id) => (await act(null, `select to_jsonb(x) r from issued_reports x where id = '${id}'`)).rows[0].r

describe('historical immutability (mandatory): a template change never alters an issued report', () => {
  let db, act, v1, v2, A, aRow, B
  beforeAll(async () => {
    db = await createReportsDb()
    act = actor(db)
  })

  it('1. template V1 creates report A', async () => {
    v1 = await activateTemplate(act, 'report.radiology', radiologyTemplate('V1'), { author: OWNER, approver: ADMIN2 })
    await orderScans(act)
    const res = await reportAndVerify(act, 'Chest X-ray')
    A = res.issued_report_id
    expect(A).toBeTruthy()
    aRow = await row(act, A)
    expect(aRow.template_version_id).toBe(v1)
    expect(aRow.template_version).toBe(1)
    expect(aRow.report_type).toBe('radiology')
    expect(aRow.rendered_html).toContain('Radiology report V1')
    expect(aRow.rendered_html).toContain('V1 footer')
    expect(aRow.rendered_html).toContain('V1 impression')
    expect(aRow.rendered_html).toContain('No focal lung lesion.')
    expect(aRow.rendered_html).toContain('Ada Obi')
    expect(aRow.data_snapshot.values['report.findings']).toBe('No focal lung lesion.')
    expect(aRow.data_snapshot.values['report.verified_by']).toBe('Rita Radio')
    expect(aRow.author_name).toBe('Remi Radio')
    expect(aRow.verifier_name).toBe('Rita Radio')
    expect(aRow.released_at).toBeTruthy()
    expect(aRow.template_definition.title).toBe('Radiology report V1')
    const hash = (await act(null, `select encode(sha256(convert_to(rendered_html, 'UTF8')), 'hex') h from issued_reports where id = '${A}'`)).rows[0].h
    expect(aRow.content_hash).toBe(hash)
  })

  it('2. template V2 is activated (V1 retired)', async () => {
    v2 = await activateTemplate(act, 'report.radiology', radiologyTemplate('V2', { letterhead: { name: 'Renamed Letterhead', lines: [], accent: '#123456' } }),
      { author: ADMIN2, approver: ADMIN3 })
    const s = (await act(null, `select id, status, version from hospital_config_versions where config_key = 'report.radiology' order by version`)).rows
    expect(s).toEqual([{ id: v1, status: 'retired', version: 1 }, { id: v2, status: 'active', version: 2 }])
  })

  it('3. report A remains unchanged: content, hash, template version, definition and clinical data', async () => {
    // The patient's record changes after A was issued; A keeps what was true when it was issued.
    await act(null, `update clients set full_name = 'Ada Obi-Renamed' where id = (select client_id from encounters where id = '${PT(1)}')`)
    expect(await row(act, A)).toEqual(aRow)
    const upd = await act(null, `update issued_reports set rendered_html = 'tampered' where id = '${A}'`)
    expect(upd.error).toMatch(/cannot be changed/)
    const del = await act(null, `delete from issued_reports where id = '${A}'`)
    expect(del.error).toMatch(/cannot be deleted/)
    expect(await row(act, A)).toEqual(aRow)
  })

  it('4. report B uses V2', async () => {
    B = (await reportAndVerify(act, 'Abdomen ultrasound', 'Normal liver.', 'Normal abdomen.')).issued_report_id
    const bRow = await row(act, B)
    expect(bRow.template_version_id).toBe(v2)
    expect(bRow.template_version).toBe(2)
    expect(bRow.rendered_html).toContain('Radiology report V2')
    expect(bRow.rendered_html).toContain('V2 footer')
    expect(bRow.rendered_html).toContain('Renamed Letterhead')
    expect(bRow.rendered_html).toContain('#123456')
    expect(bRow.rendered_html).toContain('Ada Obi-Renamed')
    expect(bRow.rendered_html).not.toContain('V1')
    expect(aRow.rendered_html).not.toContain('V2')
    expect(aRow.rendered_html).not.toContain('Ada Obi-Renamed')
  })

  it('5. reprinting A reproduces V1 output byte for byte, even after the renderer itself changes', async () => {
    const p1 = await act(DOCTOR, `select record_report_print('${A}') r`)
    expect(p1.rows[0].r.event).toBe('print')
    expect(p1.rows[0].r.html).toBe(aRow.rendered_html)
    expect(p1.rows[0].r.content_hash).toBe(aRow.content_hash)
    const p2 = await act(RADIOGRAPHER, `select record_report_print('${A}') r`)
    expect(p2.rows[0].r.event).toBe('reprint')
    expect(p2.rows[0].r.print_no).toBe(2)
    expect(p2.rows[0].r.html).toBe(aRow.rendered_html)
    const view = await act(DOCTOR, `select hospital_issued_report('${A}') r`)
    expect(view.rows[0].r.html).toBe(aRow.rendered_html)
    expect(view.rows[0].r.template_version).toBe(1)

    // A later renderer (a code change) cannot reach A either: reprints return the stored document.
    await act(null, `create or replace function public.hospital_render_report(p_def jsonb, p_data jsonb) returns text language sql immutable as $$ select 'NEW RENDERER' $$`)
    const p3 = await act(DOCTOR, `select record_report_print('${A}') r`)
    expect(p3.rows[0].r.event).toBe('reprint')
    expect(p3.rows[0].r.html).toBe(aRow.rendered_html)
    expect(await row(act, A)).toEqual(aRow)
    const audit = (await act(null, `select string_agg(event, ',' order by id) e from hospital_audit_events where subject_type = 'issued_report' and subject_id = '${A}'`)).rows[0].e
    expect(audit).toBe('generate,print,reprint,view,reprint')
  })
})

describe('an amended result issues a new document that supersedes the earlier one, which stays as issued', () => {
  it('the amendment uses the active template; the original keeps its own', async () => {
    const db = await createReportsDb()
    const act = actor(db)
    await activateTemplate(act, 'report.radiology', radiologyTemplate('V1'), { author: OWNER, approver: ADMIN2 })
    await orderScans(act, [SCANS[0]])
    const A = (await reportAndVerify(act, 'Chest X-ray')).issued_report_id
    const aRow = await row(act, A)
    await activateTemplate(act, 'report.radiology', radiologyTemplate('V2'), { author: ADMIN2, approver: ADMIN3 })
    expect((await act(RADIOGRAPHER, `select save_imaging_draft(${scanId('Chest X-ray')}, 'PA view', 'Small left effusion.', 'Effusion.', 'Second look')`)).error).toBeUndefined()
    expect((await act(RADIOGRAPHER, `select submit_imaging_report(${scanId('Chest X-ray')})`)).error).toBeUndefined()
    const A2 = (await act(RADIO2, `select verify_imaging_report(${scanId('Chest X-ray')}) r`)).rows[0].r.issued_report_id
    const a2 = await row(act, A2)
    expect(a2.supersedes_id).toBe(A)
    expect(a2.subject_version).toBe(2)
    expect(a2.rendered_html).toContain('Radiology report V2')
    expect(a2.rendered_html).toContain('Small left effusion.')
    expect(a2.data_snapshot.values['report.status']).toBe('Amended')
    expect(a2.data_snapshot.values['report.amendment_reason']).toBe('Second look')
    expect(await row(act, A)).toEqual(aRow)
    const list = (await act(DOCTOR, `select hospital_issued_reports('${PT(1)}') r`)).rows[0].r
    expect(list.map((x) => [x.id, x.superseded])).toEqual([[A2, false], [A, true]])
    expect((await act(DOCTOR, `select record_report_print('${A}') r`)).rows[0].r.html).toBe(aRow.rendered_html)
  })
})

describe('the report template workflow: draft, review, four-eyes approval, activation', () => {
  let db, act
  const key = 'report.radiology'
  beforeAll(async () => {
    db = await createReportsDb()
    act = actor(db)
  })

  it('only configurers write templates; review is required; an author never approves; the definition is frozen in review', async () => {
    expect((await act(DOCTOR, `select hospital_config_create_draft('${BIZ}', 'report_layout', '${key}', ${j(radiologyTemplate('X'))}, '')`)).error)
      .toMatch(/Only the owner or a hospital administrator/)
    const id = (await act(OWNER, `select hospital_config_create_draft('${BIZ}', 'report_layout', '${key}', ${j(radiologyTemplate('X'))}, 'first') ->> 'id' id`)).rows[0].id
    expect((await act(ADMIN2, `select hospital_config_transition('${id}', 'approve')`)).error).toMatch(/Submit the report template for review/)
    // A second administrator edits the draft: now both are authors.
    expect((await act(ADMIN2, `select hospital_config_update_draft('${id}', ${j(radiologyTemplate('X2'))}, 'tidied')`)).error).toBeUndefined()
    expect((await act(OWNER, `select hospital_config_transition('${id}', 'submit') ->> 'status' s`)).rows).toEqual([{ s: 'in_review' }])
    expect((await act(OWNER, `select hospital_config_update_draft('${id}', ${j(radiologyTemplate('X3'))}, 'late')`)).error).toMatch(/cannot be edited/)
    expect((await act(OWNER, `select hospital_config_transition('${id}', 'approve')`)).error).toMatch(/someone who did not write or change it/)
    expect((await act(ADMIN2, `select hospital_config_transition('${id}', 'approve')`)).error).toMatch(/someone who did not write or change it/)
    expect((await act(ADMIN3, `select hospital_config_transition('${id}', 'return')`)).error).toMatch(/Say what needs to change/)
    expect((await act(ADMIN3, `select hospital_config_transition('${id}', 'return', 'Add the department') ->> 'status' s`)).rows).toEqual([{ s: 'draft' }])
    expect((await act(null, `select review_note, authors = array['${'10000000-0000-4000-8000-000000000001'}', '40000000-0000-4000-8000-000000000003']::uuid[] a from hospital_config_versions where id = '${id}'`)).rows)
      .toEqual([{ review_note: 'Add the department', a: true }])
    expect((await act(OWNER, `select hospital_config_transition('${id}', 'submit')`)).error).toBeUndefined()
    expect((await act(RADIOGRAPHER, `select hospital_config_transition('${id}', 'approve')`)).error).toMatch(/Only the owner or a hospital administrator/)
    expect((await act(ADMIN3, `select hospital_config_transition('${id}', 'approve') ->> 'status' s`)).rows).toEqual([{ s: 'approved' }])
    expect((await act(RADIOGRAPHER, `select hospital_config_transition('${id}', 'activate')`)).error).toMatch(/Only the owner or a hospital administrator/)
    expect((await act(OWNER, `select hospital_config_transition('${id}', 'activate') ->> 'status' s`)).rows).toEqual([{ s: 'active' }])
    expect((await act(null, `update hospital_config_versions set definition = definition || '{"title": "Changed"}' where id = '${id}'`)).error).toMatch(/cannot be edited/)
    const audit = (await act(null, `select string_agg(event, ',' order by id) e from hospital_audit_events where subject_type = 'config_version' and subject_id = '${id}'`)).rows[0].e
    expect(audit).toBe('config_change,config_change,submit,return,submit,approve,activate')
  })

  it('the templates list says whether the signed-in member is an author; only configurers read it', async () => {
    const list = async (who) => (await act(who, `select hospital_report_templates('${BIZ}') r`))
    const mineOf = async (who) => Object.fromEntries((await list(who)).rows[0].r.map((v) => [v.version, v.mine]))
    expect(await mineOf(OWNER)).toEqual({ 1: true })
    expect(await mineOf(ADMIN2)).toEqual({ 1: true })
    expect(await mineOf(ADMIN3)).toEqual({ 1: false })
    expect((await list(DOCTOR)).error).toMatch(/Only the owner or a hospital administrator/)
    expect((await list(RADIO_H2)).error).toMatch(/Only the owner or a hospital administrator/)
  })

  it('an upload is a new draft, audited as an upload; other configuration types keep draft -> approved', async () => {
    const up = await act(ADMIN2, `select upload_report_template('${BIZ}', 'report.laboratory', ${j(laboratoryTemplate('UP'))}, '') r`)
    expect(up.rows[0].r.status).toBe('draft')
    expect((await act(null, `select event from hospital_audit_events where subject_id = '${up.rows[0].r.id}' order by id`)).rows.map((x) => x.event))
      .toEqual(['config_change', 'upload'])
    expect((await act(ADMIN2, `select upload_report_template('${BIZ}', 'report.laboratory', '[1]', '')`)).error).toMatch(/not a report template/)
    const wf = (await act(OWNER, `select hospital_config_create_draft('${BIZ}', 'workflow', 'imaging_lifecycle', '{"require_scheduling": true}', 't') ->> 'id' id`)).rows[0].id
    expect((await act(OWNER, `select hospital_config_transition('${wf}', 'approve') ->> 'status' s`)).rows).toEqual([{ s: 'approved' }])
  })

  it('only approved fields, the required content and safe settings pass review', async () => {
    const tryDef = async (def, k = key) => {
      const id = (await act(OWNER, `select hospital_config_create_draft('${BIZ}', 'report_layout', '${k}', ${j(def)}, '') ->> 'id' id`)).rows[0].id
      return (await act(OWNER, `select hospital_config_transition('${id}', 'submit')`)).error
    }
    const base = radiologyTemplate('S')
    const withBlocks = (blocks) => ({ ...base, blocks })
    expect(await tryDef({ ...base, blocks: [...base.blocks, { type: 'fields', fields: [{ field: 'clients.phone' }] }] })).toMatch(/"clients.phone" is not an approved field/)
    expect(await tryDef({ ...base, blocks: [...base.blocks, { type: 'fields', fields: [{ field: "patient.full_name'); drop table clients; --" }] }] })).toMatch(/is not an approved field/)
    expect(await tryDef({ ...base, blocks: [...base.blocks, { type: 'text', field: 'patient.full_name' }] })).toMatch(/not an approved text field/)
    expect(await tryDef({ ...base, blocks: [...base.blocks, { type: 'results_table', columns: [{ field: 'result.test' }, { field: 'result.value' }] }] }))
      .toMatch(/only for laboratory reports/)
    expect(await tryDef({ ...base, blocks: [...base.blocks, { type: 'html', text: '<b>x</b>' }] })).toMatch(/Each block is/)
    expect(await tryDef(withBlocks(base.blocks.filter((b) => b.field !== 'report.impression')))).toMatch(/findings and the impression/)
    expect(await tryDef(withBlocks(base.blocks.filter((b) => b.title !== 'Patient')))).toMatch(/patient's name/)
    expect(await tryDef(withBlocks(base.blocks.map((b) => (b.type === 'signatures' ? { ...b, fields: [{ field: 'report.released_at' }] } : b))))).toMatch(/who verified/)
    expect(await tryDef(withBlocks(base.blocks.map((b) => (b.type === 'signatures' ? { ...b, fields: [{ field: 'report.verified_by' }] } : b))))).toMatch(/when the report was released/)
    expect(await tryDef({ ...base, letterhead: { logo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' } })).toMatch(/PNG or JPEG/)
    expect(await tryDef({ ...base, letterhead: { logo: 'https://evil.example/logo.png' } })).toMatch(/PNG or JPEG/)
    expect(await tryDef({ ...base, letterhead: { accent: 'red;}body{display:none' } })).toMatch(/hex colour/)
    expect(await tryDef({ ...base, page: { ...base.page, margins_mm: { ...base.page.margins_mm, top: 2 } } })).toMatch(/5 to 40 mm/)
    expect(await tryDef({ ...base, page: { ...base.page, size: 'A3' } })).toMatch(/A4, A5, Letter or Legal/)
    expect(await tryDef({ ...base, report_type: 'laboratory' })).toMatch(/must be a radiology report template/)
    expect(await tryDef(laboratoryTemplate('L', { blocks: laboratoryTemplate('L').blocks.filter((b) => b.type !== 'results_table') }), 'report.laboratory'))
      .toMatch(/results table showing the test and the result/)
    expect((await act(OWNER, `select hospital_config_create_draft('${BIZ}', 'report_layout', 'report.billing', '{}', '')`)).error).toMatch(/laboratory or radiology/)
    expect((await act(OWNER, `select hospital_config_create_draft('${BIZ}', 'report_layout', 'report.radiology.unit.00000000-0000-4000-8000-000000000000', '{}', '')`)).error)
      .toMatch(/not part of this hospital/)
    expect(await tryDef({ ...base, letterhead: { logo: 'data:image/png;base64,iVBORw0KGgo=' } })).toBeUndefined()
  })
})

describe('rendering: every value escaped, safe CSS, sample-data preview, department templates', () => {
  let db, act
  beforeAll(async () => {
    db = await createReportsDb()
    act = actor(db)
  })

  it('patient data, findings and template text can never become markup', async () => {
    await activateTemplate(act, 'report.radiology', radiologyTemplate('E', { header: 'Head </style><script>alert(1)</script>', footer: 'Foot "quoted" \\ back' }),
      { author: OWNER, approver: ADMIN2 })
    await act(null, `update clients set full_name = '<script>alert(1)</script>' where id = (select client_id from encounters where id = '${PT(1)}')`)
    await orderScans(act, [SCANS[0]])
    const id = (await reportAndVerify(act, 'Chest X-ray', '</style><img src=x onerror=alert(1)> & "more"', 'Normal.')).issued_report_id
    const html = (await row(act, id)).rendered_html
    expect(html).not.toMatch(/<script/i)
    expect(html).not.toMatch(/<img src=x/i)
    expect(html.match(/<\/style>/g).length).toBe(1)
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;/style&gt;&lt;img src=x onerror=alert(1)&gt; &amp; &quot;more&quot;')
    expect(html).toContain("Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'\"")
    expect(html).toContain('@top-center { content: "Head \\3c /style\\3e \\3c script\\3e alert(1)\\3c /script\\3e "')
    expect(html).toContain('@page { size: A4 portrait; margin: 18mm 15mm 18mm 15mm;')
    expect(html).toContain('counter(page)')
  })

  it('preview renders sample data only, for configurers, with the problems listed', async () => {
    const p = (await act(ADMIN2, `select preview_report_template('${BIZ}', 'report.radiology', ${j(radiologyTemplate('P'))}) r`)).rows[0].r
    expect(p.problem).toBeNull()
    expect(p.html).toContain('PREVIEW WITH SAMPLE DATA. NOT A CLINICAL REPORT.')
    expect(p.html).toContain('SAMPLE PATIENT')
    expect(p.html).not.toContain('Ada Obi')
    expect(p.fields.some((f) => f.key === 'report.findings' && f.kind === 'text')).toBe(true)
    const bad = (await act(ADMIN2, `select preview_report_template('${BIZ}', 'report.radiology', ${j({ ...radiologyTemplate('P'), blocks: [{ type: 'text', field: 'report.findings' }] })}) r`)).rows[0].r
    expect(bad.problem).toMatch(/patient's name/)
    expect(bad.html).toContain('Sample findings text.')
    expect((await act(DOCTOR, `select preview_report_template('${BIZ}', 'report.radiology', ${j(radiologyTemplate('P'))})`)).error).toMatch(/Only the owner or a hospital administrator/)
  })

  it("a department's own template is used for its visits; the hospital's general one otherwise", async () => {
    const unit = (await act(OWNER, `insert into hospital_units (business_id, kind, name) values ('${BIZ}', 'department', 'Chest Clinic') returning id`)).rows[0].id
    await activateTemplate(act, `report.radiology.unit.${unit}`, radiologyTemplate('DEPT'), { author: OWNER, approver: ADMIN2 })
    await act(null, `update encounters set status = 'at_doctor', unit_id = '${unit}' where id = '${PT(1)}'`)
    await orderScans(act, [SCANS[1]])
    const id = (await reportAndVerify(act, 'Abdomen ultrasound')).issued_report_id
    const r = await row(act, id)
    expect(r.template_key).toBe(`report.radiology.unit.${unit}`)
    expect(r.rendered_html).toContain('Radiology report DEPT')
  })
})

describe('laboratory reports: issued on release with the laboratory template; never blocking a release', () => {
  const GLUCOSE = { name: 'Glucose test', specimen: 'Blood', components: [
    { code: 'glucose', label: 'Glucose', kind: 'numeric', unit: 'u/L', ranges: [{ sex: 'any', low: 10, high: 20 }] }] }
  const URINE = { name: 'Urine screen', specimen: 'Urine', components: [{ code: 'u', label: 'Screen', kind: 'choice', choices: [{ value: 'Negative' }, { value: 'Positive', flag: 'abnormal' }] }] }
  const item = (name) => `(select id from lab_order_items where test_name = '${name}' order by created_at desc limit 1)`
  async function resultAndRelease(act, name, values) {
    for (const sql of [`select collect_specimen(array[${item(name)}])`, `select receive_specimen((select specimen_id from lab_order_items where id = ${item(name)}))`,
      `select record_lab_results(${item(name)}, '${JSON.stringify(values)}')`, `select validate_lab_results(array[${item(name)}])`,
      `select release_lab_results(array[${item(name)}])`]) {
      const r = await act(LABTECH, sql)
      if (r.error) throw new Error(`${sql}: ${r.error}`)
    }
  }
  const docs = async (act) => (await act(null, `select id, data_snapshot -> 'values' ->> 'report.status' st, supersedes_id, rendered_html h from issued_reports where report_type = 'laboratory' order by issued_at`)).rows

  it('no template: the release succeeds without a document; the laboratory issues it once a template is active', async () => {
    const db = await createReportsDb()
    const act = actor(db)
    for (const [k, d] of [['lab_test.glucose', GLUCOSE], ['lab_test.urine', URINE]]) {
      await activateTemplate(act, k, d, { author: OWNER, approver: OWNER, configType: 'terminology' })
    }
    await orderScans(act, [], { tests: [{ key: 'lab_test.glucose' }, { key: 'lab_test.urine' }] })
    await resultAndRelease(act, 'Glucose test', { glucose: 25 })
    expect(await docs(act)).toEqual([])
    const reqId = (await act(null, `select lab_request_id id from lab_order_items where id = ${item('Glucose test')}`)).rows[0].id
    expect((await act(LABTECH, `select issue_clinical_report('lab_request', '${reqId}')`)).error).toMatch(/no active laboratory report template/)
    expect((await act(DOCTOR, `select issue_clinical_report('lab_request', '${reqId}')`)).error).toMatch(/Only the department that produced these results/)
    expect((await act(RADIOGRAPHER, `select issue_clinical_report('lab_request', '${reqId}')`)).error).toMatch(/Only the department/)
    await activateTemplate(act, 'report.laboratory', laboratoryTemplate('LAB1'), { author: OWNER, approver: ADMIN2 })
    const issued = (await act(LABTECH, `select issue_clinical_report('lab_request', '${reqId}') r`)).rows[0].r
    expect(issued.new).toBe(true)
    expect((await act(LABTECH, `select issue_clinical_report('lab_request', '${reqId}') r`)).rows[0].r).toEqual({ ...issued, new: false })
    let d = await docs(act)
    expect(d).toHaveLength(1)
    expect(d[0].st).toBe('Partial: 1 test(s) still pending')
    expect(d[0].h).toContain('Glucose test')
    expect(d[0].h).toContain('<td>25</td>')
    expect(d[0].h).toContain('<td>10 – 20</td>')
    expect(d[0].h).toContain('<tr class="abnormal">')
    expect(d[0].h).toContain('<td class="flag">High</td>')
    expect(d[0].h).not.toContain('Urine screen')

    // The second test's release issues the complete report, which supersedes the partial one (kept as issued).
    await resultAndRelease(act, 'Urine screen', { u: 'Negative' })
    d = await docs(act)
    expect(d).toHaveLength(2)
    expect(d[1].st).toBe('Final')
    expect(d[1].supersedes_id).toBe(d[0].id)
    expect(d[1].h).toContain('Urine screen')
    expect(d[1].h).toContain('Negative')
    const nurse = await act(NURSE, `select hospital_issued_report('${d[1].id}')`)
    expect(nurse.error).toMatch(/do not have access/)
    expect((await act(RADIOGRAPHER, `select hospital_issued_report('${d[1].id}')`)).error).toMatch(/do not have access/)
    expect((await act(DOCTOR, `select hospital_issued_report('${d[1].id}') ->> 'report_type' t`)).rows).toEqual([{ t: 'laboratory' }])
    expect((await act(LABTECH, `select hospital_issued_reports('${PT(1)}') r`)).rows[0].r).toHaveLength(2)
  })

  it('an issuing failure is audited and never blocks the release', async () => {
    const db = await createReportsDb()
    const act = actor(db)
    await activateTemplate(act, 'lab_test.glucose', GLUCOSE, { author: OWNER, approver: OWNER, configType: 'terminology' })
    await activateTemplate(act, 'report.laboratory', laboratoryTemplate('LAB1'), { author: OWNER, approver: ADMIN2 })
    await act(null, `create or replace function public.hospital_render_report(p_def jsonb, p_data jsonb) returns text language plpgsql immutable as $$ begin raise exception 'renderer down'; end $$`)
    await orderScans(act, [], { tests: [{ key: 'lab_test.glucose' }] })
    await resultAndRelease(act, 'Glucose test', { glucose: 12 })
    expect((await act(null, `select status from lab_order_items where id = ${item('Glucose test')}`)).rows).toEqual([{ status: 'released' }])
    expect(await docs(act)).toEqual([])
    expect((await act(null, `select event, subject_type, detail ->> 'failed' f from hospital_audit_events where event = 'generate'`)).rows)
      .toEqual([{ event: 'generate', subject_type: 'lab_request', f: 'true' }])
  })
})

describe('access to issued reports', () => {
  it('the table is closed to signed-in users; another hospital sees nothing; retrieval is audited', async () => {
    const db = await createReportsDb()
    const act = actor(db)
    await activateTemplate(act, 'report.radiology', radiologyTemplate('V1'), { author: OWNER, approver: ADMIN2 })
    await orderScans(act, [SCANS[0]])
    const A = (await reportAndVerify(act, 'Chest X-ray')).issued_report_id
    expect((await act(DOCTOR, 'select count(*) from issued_reports')).error).toMatch(/permission denied/)
    expect((await act(RADIO_H2, `select hospital_issued_report('${A}')`)).error).toMatch(/do not have access/)
    expect((await act(RADIO_H2, `select record_report_print('${A}')`)).error).toMatch(/do not have access/)
    expect((await act(RADIO_H2, `select hospital_issued_reports('${PT(1)}')`)).error).toMatch(/do not have access/)
    expect((await act(LABTECH, `select hospital_issued_report('${A}')`)).error).toMatch(/do not have access/)
    expect((await act(null, `select count(*)::int n from hospital_audit_events where event = 'view' and subject_id = '${A}'`)).rows).toEqual([{ n: 0 }])
    expect((await act(RADIO2, `select hospital_issued_report('${A}') ->> 'report_no' n`)).rows[0].n).toMatch(/^RAD-\d{6}-[0-9A-F]{6}$/)
    expect((await act(null, `select count(*)::int n from hospital_audit_events where event = 'view' and subject_id = '${A}'`)).rows).toEqual([{ n: 1 }])
  })
})
