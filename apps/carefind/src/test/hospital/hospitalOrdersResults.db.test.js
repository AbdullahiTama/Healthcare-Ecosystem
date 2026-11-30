// @vitest-environment node
// carehub_20270216_hospital_orders_results (Hospital Model: catalogues, orders, results and review) on PGlite, after
// the earlier hospital migrations. The catalogue is the hospital's own (set up here as its owner); every case runs as a
// real signed-in role inside a rolled-back transaction. docs/architecture/Hospital-Orders-and-Results.md
//
// The limits in the test catalogue are arbitrary numbers chosen to exercise the flag logic. They are not clinical values.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createHospitalDb, BIZ, OWNER, LAB, LAB_OWNER, RECEPTION, NURSE, DOCTOR, LABTECH, PHARMACIST, RADIOGRAPHER, PT, USERS } from './hospitalFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 180000 })

const HOSP2 = 'e1000000-0000-4000-8000-000000000001'
const BRANCH = 'e2000000-0000-4000-8000-000000000001'
const DOCTOR2 = 'doctor@hosp2.ng', LAB_2 = 'lab@hosp2.ng', BRANCH_LAB = 'lab@branch.ng', LAB_B = 'lab2@hosp.ng', RADIO_B = 'radio2@hosp.ng'
const IDS = {
  ...USERS,
  [DOCTOR2]: '30000000-0000-4000-8000-000000000002', [LAB_2]: '30000000-0000-4000-8000-000000000004', [BRANCH_LAB]: '30000000-0000-4000-8000-000000000009',
  [LAB_B]: '30000000-0000-4000-8000-000000000010', [RADIO_B]: '30000000-0000-4000-8000-000000000011',
}
const LEGACY_LAB = 'c5000000-0000-4000-8000-000000000001' // seeded: tests [{ name: 'FBC' }], pending, PT(1)
const LEGACY_IMG = 'c6000000-0000-4000-8000-000000000001' // seeded: X-ray, pending, PT(1)

const GLUCOSE = { name: 'Glucose test', specimen: 'Blood', components: [
  { code: 'glucose', label: 'Glucose', kind: 'numeric', unit: 'u/L', ranges: [{ sex: 'any', low: 10, high: 20, critical_low: 5, critical_high: 40 }] },
] }
const PANEL = { name: 'Panel A', components: [
  { code: 'a', label: 'Analyte A', kind: 'numeric', unit: 'g', ranges: [{ sex: 'female', low: 1, high: 2 }, { sex: 'any', low: 10, high: 20 }] },
  { code: 'b', label: 'Screen B', kind: 'choice', choices: [{ value: 'Negative' }, { value: 'Positive', flag: 'abnormal' }, { value: 'Strongly positive', flag: 'critical' }] },
  { code: 'c', label: 'Comment', kind: 'text' },
] }
const CXR = { name: 'Chest X-ray', modality: 'X-ray', body_part: 'Chest', preparation: 'Remove metal objects' }

const j = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'`
let db

/** One statement as a user, committed (for the shared catalogue). */
async function commitAs(email, sql) {
  await db.exec('begin')
  await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: IDS[email], email, role: 'authenticated' })])
  await db.exec('set local role authenticated')
  const r = await db.query(sql)
  await db.exec('commit')
  return r.rows
}
const activateAs = async (email, type, key, def) => {
  const [{ id }] = await commitAs(email, `select (hospital_config_create_draft('${BIZ}', '${type}', '${key}', ${j(def)}, 'test') ->> 'id') id`)
  await commitAs(email, `select hospital_config_transition('${id}', 'approve')`)
  await commitAs(email, `select hospital_config_transition('${id}', 'activate')`)
}

beforeAll(async () => {
  db = await createHospitalDb({ upTo: 'orders' })
  await db.exec(`
    insert into businesses (id, name, email, owner_name, business_type) values ('${HOSP2}', 'Hosp Two', 'owner@hosp2.ng', 'Owen', 'hospital');
    insert into businesses (id, name, email, owner_name, business_type, parent_business_id) values ('${BRANCH}', 'Hosp Branch', null, 'Branch', 'hospital', '${BIZ}');
    insert into staff (business_id, full_name, email, role) values
      ('${HOSP2}', 'Dr Two', '${DOCTOR2}', 'Doctor'), ('${HOSP2}', 'Lab Two', '${LAB_2}', 'Lab Technician'),
      ('${BRANCH}', 'Branch Lab', '${BRANCH_LAB}', 'Lab Technician'),
      ('${BIZ}', 'Second Lab', '${LAB_B}', 'Lab Technician'), ('${BIZ}', 'Second Radio', '${RADIO_B}', 'Radiographer');
  `)
  await activateAs(OWNER, 'terminology', 'lab_test.glucose', GLUCOSE)
  await activateAs(OWNER, 'terminology', 'lab_test.panel_a', PANEL)
  await activateAs(OWNER, 'terminology', 'imaging.cxr', CXR)
  // This suite is about ordering and review: results are entered without a specimen step (the laboratory lifecycle,
  // specimens included, is hospitalLaboratory.db.test.js).
  await activateAs(OWNER, 'workflow', 'lab_lifecycle', { require_specimen: false })
})

/** Statements in one rolled-back transaction; each [email|null, sql] runs as that user (null: the database owner). */
async function steps(list) {
  const out = []
  await db.exec('begin')
  try {
    for (const [email, sql] of list) {
      await db.exec('savepoint s')
      try {
        if (email) {
          await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: IDS[email], email, role: 'authenticated' })])
          await db.exec(`set local role ${email === 'anon' ? 'anon' : 'authenticated'}`)
        }
        out.push({ rows: (await db.query(sql)).rows })
        await db.exec('reset role')
        await db.exec('release savepoint s')
      } catch (e) {
        await db.exec('rollback to savepoint s')
        await db.exec('reset role')
        out.push({ error: e.message })
      }
    }
  } finally { await db.exec('rollback') }
  return out
}

const CONSULT = { presenting_complaint: 'Fever', primary_diagnosis: 'Fever under investigation', management_plan: 'Investigate', disposition: 'Discharge' }
const LAB_ORDER = { tests: [{ key: 'lab_test.glucose' }, { key: 'lab_test.panel_a' }, 'Malaria smear'], priority: 'urgent', notes: 'Fasting' }
const consult = (lab = LAB_ORDER, imaging = [{ key: 'imaging.cxr', clinical_info: 'Cough' }], visit = PT(1)) =>
  [DOCTOR, `select complete_hospital_consultation('${visit}', ${j(CONSULT)}, '[]', ${j(lab)}, ${j(imaging)}) r`]
const REQ = `(select id from lab_requests where patient_id = '${PT(1)}' and id <> '${LEGACY_LAB}' order by created_at desc limit 1)`
const ITEM = (name) => `(select id from lab_order_items where lab_request_id = ${REQ} and test_name = '${name}')`
const SCAN = `(select id from imaging_requests where patient_id = '${PT(1)}' and imaging_key = 'imaging.cxr' order by created_at desc limit 1)`
const record = (name, values, reason = null) => `select record_lab_results(${ITEM(name)}, ${j(values)}, ${reason == null ? 'null' : `'${reason}'`}) r`
// Validation, then release (results are never released straight from entry).
const ids = (names) => `array[${names.map(ITEM).join(', ')}]::uuid[]`
const release = (...names) => `select release_lab_results(${ids(names)}) r from (select validate_lab_results(${ids(names)})) v`
const report = (reason = null) => `select report_imaging(${SCAN}, 'Clear lung fields', 'Normal study', 'PA view', 'https://pacs.example/1', ${reason == null ? 'null' : `'${reason}'`}) r`
const visitStatus = [null, `select status from encounters where id = '${PT(1)}'`]
const flags = (name) => `select component_code c, flag from lab_result_values where item_id = ${ITEM(name)}
                          and entry_no = (select max(entry_no) from lab_result_values where item_id = ${ITEM(name)}) order by component_code`
const ack = (type, idSql, note = null) => `select acknowledge_results(jsonb_build_array(jsonb_build_object('type', '${type}', 'id', ${idSql})), ${note == null ? 'null' : `'${note}'`}) r`

describe('catalogue: the hospital\'s own, versioned, checked at approval', () => {
  it('a draft may be incomplete; approval refuses a malformed test; only the owner or an administrator configures', async () => {
    const draft = (key, def, who = OWNER) => [who, `select (hospital_config_create_draft('${BIZ}', 'terminology', '${key}', ${j(def)}, 't') ->> 'id') id`]
    const approve = (key) => [OWNER, `select hospital_config_transition((select id from hospital_config_versions where config_key = '${key}' and status = 'draft'), 'approve')`]
    const r = await steps([
      draft('lab_test.bad_order', { name: 'Bad', components: [{ code: 'x', label: 'X', kind: 'numeric', ranges: [{ low: 5, high: 1 }] }] }),
      approve('lab_test.bad_order'),
      draft('lab_test.bad_critical', { name: 'Bad', components: [{ code: 'x', label: 'X', kind: 'numeric', ranges: [{ low: 1, high: 5, critical_low: 2 }] }] }),
      approve('lab_test.bad_critical'),
      draft('lab_test.no_answers', { name: 'Bad', components: [{ code: 'x', label: 'X', kind: 'choice', choices: [] }] }),
      approve('lab_test.no_answers'),
      draft('lab_test.bad_sex', { name: 'Bad', components: [{ code: 'x', label: 'X', kind: 'numeric', ranges: [{ sex: 'other', low: 1 }] }] }),
      approve('lab_test.bad_sex'),
      draft('lab_test.dup', { name: 'Bad', components: [{ code: 'x', label: 'X', kind: 'text' }, { code: 'x', label: 'Y', kind: 'text' }] }),
      approve('lab_test.dup'),
      draft('imaging.nomod', { name: 'Scan' }),
      approve('imaging.nomod'),
      [OWNER, `select (hospital_config_create_draft('${BIZ}', 'workflow', 'results_release', '{"two_person_release": "yes"}', 't') ->> 'id') id`],
      approve('results_release'),
      draft('lab_test.ok', { name: 'Fine', components: [{ code: 'x', label: 'X', kind: 'text' }] }, DOCTOR),
      draft('lab_test.ok', { name: 'Fine', components: [{ code: 'x', label: 'X', kind: 'text' }] }, LABTECH),
    ])
    expect(r[0].rows[0].id).toBeTruthy()
    expect(r[1].error).toMatch(/limits must be in order/)
    expect(r[3].error).toMatch(/limits must be in order/)
    expect(r[5].error).toMatch(/1 to 20 answers/)
    expect(r[7].error).toMatch(/sex \(any, male or female\)/)
    expect(r[9].error).toMatch(/own code/)
    expect(r[11].error).toMatch(/name and a modality/)
    expect(r[13].error).toMatch(/second person/)
    expect(r[14].error).toMatch(/owner or a hospital administrator/)
    expect(r[15].error).toMatch(/owner or a hospital administrator/)
  })

  it('the active catalogue is read by doctors, lab and imaging; not by the nurse, reception, pharmacy or another hospital', async () => {
    const cat = (who, biz = BIZ) => [who, `select jsonb_array_length(hospital_catalogue('${biz}')) n`]
    const r = await steps([cat(DOCTOR), cat(LABTECH), cat(RADIOGRAPHER), cat(NURSE), cat(RECEPTION), cat(PHARMACIST), cat(DOCTOR2)])
    expect(r.map((x) => x.rows[0].n)).toEqual([3, 3, 3, 0, 0, 0, 0])
  })
})

describe('the loop: order → result → release → back to the doctor → acknowledged', () => {
  it('orders lines from the catalogue and by name, results them with computed flags, releases, and the doctor reviews', async () => {
    const r = await steps([
      consult(),                                                                                               // 0
      visitStatus,                                                                                             // 1
      [null, `select test_name, test_key is not null catalogued, status from lab_order_items where lab_request_id = ${REQ} order by line_no`], // 2
      [null, `select priority, notes from lab_requests where id = ${REQ}`],                                    // 3
      [null, `select scan_type, modality, body_part, clinical_info, status from imaging_requests where id = ${SCAN}`], // 4
      [LABTECH, `select jsonb_array_length(l -> 'items') n from jsonb_array_elements(hospital_lab_worklist('${BIZ}')) l where (l ->> 'id')::uuid = ${REQ}`], // 5
      [LABTECH, record('Glucose test', { glucose: '4' })],                                                     // 6
      [LABTECH, record('Panel A', { a: 1.5, b: 'positive', c: 'Slightly lipaemic' })],                       // 7
      [LABTECH, record('Malaria smear', { result: 'No parasites seen' })],                                     // 8
      [null, flags('Glucose test')], [null, flags('Panel A')], [null, flags('Malaria smear')],                 // 9 10 11
      [null, `select range_applied from lab_result_values where item_id = ${ITEM('Panel A')} and component_code = 'a'`], // 12
      [LABTECH, release('Glucose test', 'Panel A', 'Malaria smear')],                                          // 13
      [null, `select status from lab_requests where id = ${REQ}`],                                             // 14
      visitStatus,                                                                                             // 15 (imaging still pending)
      [RADIOGRAPHER, report()],                                                                                // 16
      [RADIOGRAPHER, `select release_imaging(${SCAN}) ->> 'status' s`],                                       // 17
      visitStatus,                                                                                             // 18 legacy seeded orders still open
      [null, `select status from imaging_requests where id = ${SCAN}`],                                       // 19
      [DOCTOR, `select subject_type, name, critical, abnormal from hospital_results_inbox('${BIZ}') where patient_id = '${PT(1)}' and name <> 'FBC'`], // 20
      [DOCTOR, ack('lab_item', ITEM('Glucose test'))],                                                         // 21 critical without a note
      [DOCTOR, ack('lab_item', ITEM('Glucose test'), 'Called patient back; repeated and treated')],            // 22
      [DOCTOR, `select acknowledge_results(jsonb_build_array(jsonb_build_object('type', 'lab_item', 'id', ${ITEM('Panel A')}),
                  jsonb_build_object('type', 'lab_item', 'id', ${ITEM('Malaria smear')}), jsonb_build_object('type', 'imaging', 'id', ${SCAN})), null) r`], // 23
      [DOCTOR, `select count(*)::int n from hospital_results_inbox('${BIZ}') where patient_id = '${PT(1)}' and name <> 'FBC' and name <> 'X-ray'`], // 24
      [DOCTOR, ack('lab_item', ITEM('Panel A'))],                                                              // 25 again: no-op
      [DOCTOR, `select jsonb_array_length(hospital_visit_results('${PT(1)}') -> 'lab') n`],                   // 26
      [null, `select string_agg(event || ':' || subject_type, ',' order by at) e from hospital_audit_events where subject_type in ('lab_request', 'lab_result', 'imaging_report', 'result_acknowledgement')`], // 27
    ])
    expect(r[0].rows[0].r).toMatchObject({ status: 'at_lab', sent: ['lab', 'imaging'] })
    expect(r[1].rows).toEqual([{ status: 'at_lab' }])
    expect(r[2].rows).toEqual([
      { test_name: 'Glucose test', catalogued: true, status: 'requested' },
      { test_name: 'Panel A', catalogued: true, status: 'requested' },
      { test_name: 'Malaria smear', catalogued: false, status: 'requested' },
    ])
    expect(r[3].rows).toEqual([{ priority: 'urgent', notes: 'Fasting' }])
    expect(r[4].rows).toEqual([{ scan_type: 'Chest X-ray', modality: 'X-ray', body_part: 'Chest', clinical_info: 'Cough', status: 'pending' }])
    expect(r[5].rows).toEqual([{ n: 3 }])
    expect(r[6].rows[0].r).toMatchObject({ status: 'completed', flags: { glucose: 'critical_low' } })
    expect(r[9].rows).toEqual([{ c: 'glucose', flag: 'critical_low' }])
    expect(r[10].rows).toEqual([{ c: 'a', flag: 'normal' }, { c: 'b', flag: 'abnormal' }, { c: 'c', flag: null }]) // female range applied
    expect(r[11].rows).toEqual([{ c: 'result', flag: null }])
    expect(r[12].rows[0].range_applied).toEqual({ sex: 'female', low: 1, high: 2 })
    expect(r[13].rows[0].r).toMatchObject({ critical: true })
    expect(r[14].rows).toEqual([{ status: 'completed' }])
    expect(r[15].rows).toEqual([{ status: 'at_lab' }])
    expect(r[16].rows[0].r).toMatchObject({ status: 'reported' })
    expect(r[17].rows).toEqual([{ s: 'completed' }])
    expect(r[18].rows).toEqual([{ status: 'at_lab' }]) // the seeded FBC and X-ray are still open
    expect(r[19].rows).toEqual([{ status: 'completed' }])
    expect(r[20].rows).toEqual([
      { subject_type: 'lab_item', name: 'Glucose test', critical: true, abnormal: true },
      { subject_type: 'lab_item', name: 'Panel A', critical: false, abnormal: true },
      { subject_type: 'lab_item', name: 'Malaria smear', critical: false, abnormal: false },
      { subject_type: 'imaging', name: 'Chest X-ray · Chest', critical: false, abnormal: false },
    ])
    expect(r[21].error).toMatch(/critical result needs a note/)
    expect(r[22].rows[0].r).toEqual({ acknowledged: 1 })
    expect(r[23].rows[0].r).toEqual({ acknowledged: 3 })
    expect(r[24].rows).toEqual([{ n: 0 }])
    expect(r[25].rows[0].r).toEqual({ acknowledged: 0 })
    expect(r[26].rows).toEqual([{ n: 4 }]) // three new lines and the seeded FBC
    expect(r[27].rows[0].e).toBe('edit:lab_result,edit:lab_result,edit:lab_result,approve:lab_result,approve:lab_result,approve:lab_result,release:lab_request,edit:imaging_report,release:imaging_report,sign:result_acknowledgement,sign:result_acknowledgement,sign:result_acknowledgement,sign:result_acknowledgement')
  })

  it('when the last order is done the visit returns to the doctor, with a note that says so (no values in it)', async () => {
    const r = await steps([
      consult({ tests: [{ key: 'lab_test.glucose' }] }, []),
      [DOCTOR, `select cancel_lab_item((select id from lab_order_items where lab_request_id = '${LEGACY_LAB}'), 'Not needed now') ->> 'status' s`],
      [DOCTOR, `select cancel_imaging('${LEGACY_IMG}', 'Not needed now') ->> 'status' s`],
      visitStatus,
      [LABTECH, record('Glucose test', { glucose: 15 })],
      [LABTECH, release('Glucose test')],
      visitStatus,
      [null, `select message from patient_messages where patient_id = '${PT(1)}' and message_type in ('results_ready', 'lab_result') order by message`],
      [null, `select status from lab_requests where id = '${LEGACY_LAB}'`],
    ])
    expect(r[1].rows).toEqual([{ s: 'cancelled' }])
    expect(r[2].rows).toEqual([{ s: 'cancelled' }])
    expect(r[3].rows).toEqual([{ status: 'at_lab' }])
    expect(r[6].rows).toEqual([{ status: 'at_doctor' }])
    expect(r[7].rows.map((x) => x.message)).toEqual(['All results are in. The patient is back in the doctor\'s queue for review.', 'Lab results released for the doctor.'])
    expect(r[7].rows.some((x) => /[0-9]/.test(x.message))).toBe(false)
    expect(r[8].rows).toEqual([{ status: 'cancelled' }])
  })
})

describe('flags come only from the hospital\'s ranges', () => {
  it('limits are inside the range; sex- and age-specific ranges need the patient\'s sex and age; no range, no flag', async () => {
    const flag = (v, range) => `hospital_numeric_flag(${v}, ${range == null ? 'null' : j(range)}::jsonb)`
    const R = { low: 10, high: 20, critical_low: 5, critical_high: 40 }
    const pick = (ranges, sex, age) => `hospital_pick_range(${j(ranges)}::jsonb, ${sex == null ? 'null' : `'${sex}'`}, ${age == null ? 'null' : age})`
    const RANGES = [{ sex: 'male', low: 1 }, { sex: 'any', age_min: 0, age_max: 12, low: 2 }, { sex: 'any', low: 3 }]
    const r = await steps([[null, `select ${flag(10, R)} a, ${flag(20, R)} b, ${flag(5, R)} c, ${flag(40, R)} d, ${flag(4.99, R)} e, ${flag(40.01, R)} f,
                                          ${flag(9, R)} g, ${flag(21, R)} h, ${flag(15, null)} i, ${flag(15, {})} k, ${flag(15, { high: 20 })} l`],
                            [null, `select ${pick(RANGES, 'male', 30)} ->> 'low' m, ${pick(RANGES, null, 5)} ->> 'low' child_unknown_sex,
                                           ${pick(RANGES, null, null)} ->> 'low' unknown, ${pick(RANGES, 'female', 12)} ->> 'low' twelve`]])
    expect(r[0].rows[0]).toEqual({ a: 'normal', b: 'normal', c: 'low', d: 'high', e: 'critical_low', f: 'critical_high', g: 'low', h: 'high', i: null, k: null, l: 'normal' })
    expect(r[1].rows[0]).toEqual({ m: '1', child_unknown_sex: '2', unknown: '3', twelve: '3' })
  })

  it('a male patient without a date of birth gets the "any" range; a later catalogue version does not change an ordered test', async () => {
    const r = await steps([
      [null, `update encounters set status = 'at_doctor' where id = '${PT(2)}'`],
      consult({ tests: [{ key: 'lab_test.panel_a' }] }, [], PT(2)),
      [OWNER, `select hospital_config_transition((hospital_config_create_draft('${BIZ}', 'terminology', 'lab_test.panel_a', ${j({ ...PANEL, components: [{ ...PANEL.components[0], ranges: [{ sex: 'any', low: 100, high: 200 }] }, PANEL.components[1], PANEL.components[2]] })}, 'v2') ->> 'id')::uuid, 'approve') ->> 'id' id`],
      [OWNER, `select hospital_config_transition((select id from hospital_config_versions where config_key = 'lab_test.panel_a' and status = 'approved'), 'activate') ->> 'status' s`],
      [LABTECH, `select record_lab_results((select i.id from lab_order_items i join lab_requests l on l.id = i.lab_request_id where l.patient_id = '${PT(2)}'), '{"a": 15}', null) -> 'flags' f`],
      [null, `select range_applied from lab_result_values v join lab_order_items i on i.id = v.item_id join lab_requests l on l.id = i.lab_request_id where l.patient_id = '${PT(2)}'`],
    ])
    expect(r[3].rows).toEqual([{ s: 'active' }])
    expect(r[4].rows[0].f).toEqual({ a: 'normal' })
    expect(r[5].rows[0].range_applied).toEqual({ sex: 'any', low: 10, high: 20 })
  })
})

describe('entry rules, corrections and amendments', () => {
  it('values are checked against the test; a change before release or an amendment after it needs a reason', async () => {
    const r = await steps([
      consult(),
      [LABTECH, record('Glucose test', { glucose: 'high' })],
      [LABTECH, record('Panel A', { b: 'Maybe' })],
      [LABTECH, record('Panel A', { z: 1 })],
      [LABTECH, record('Panel A', {})],
      [LABTECH, record('Malaria smear', { result: '  ' })],
      [LABTECH, record('Glucose test', { glucose: 12 })],
      [LABTECH, record('Glucose test', { glucose: 13 })],                         // 7 no reason
      [LABTECH, record('Glucose test', { glucose: 13 }, 'Transcription error')],  // 8
      [LABTECH, release('Glucose test')],                                         // 9
      [LABTECH, record('Glucose test', { glucose: 45 })],                         // 10 amend without a reason
      [LABTECH, record('Glucose test', { glucose: 45 }, 'Repeat analysis')],      // 11
      [null, `select status, result_version from lab_order_items where id = ${ITEM('Glucose test')}`], // 12
      [DOCTOR, `select count(*)::int n from hospital_results_inbox('${BIZ}') where name = 'Glucose test'`], // 13 the released version still waits for review
      [LABTECH, release('Glucose test')],                                         // 14
      [DOCTOR, `select critical, amended, result_version from hospital_results_inbox('${BIZ}') where name = 'Glucose test'`], // 15
      [null, `select v.entry_no, v.value_numeric::text v, e.reason from lab_result_values v join lab_result_entries e on e.item_id = v.item_id and e.entry_no = v.entry_no
              where v.item_id = ${ITEM('Glucose test')} order by v.entry_no`], // 16
      [LABTECH, `select release_lab_results(${ids(['Glucose test'])})`],          // 17 nothing validated
    ])
    expect(r[1].error).toMatch(/Enter Glucose as a number/)
    expect(r[2].error).toMatch(/Choose one of the answers for Screen B/)
    expect(r[3].error).toMatch(/"z" is not part of Panel A/)
    expect(r[4].error).toMatch(/at least one result/)
    expect(r[5].error).toMatch(/at least one result/)
    expect(r[7].error).toMatch(/reason for changing the results/)
    expect(r[8].rows[0].r).toMatchObject({ entry_no: 2 })
    expect(r[10].error).toMatch(/reason for amending a released result/)
    expect(r[11].rows[0].r).toMatchObject({ entry_no: 3, amended: true })
    expect(r[12].rows).toEqual([{ status: 'completed', result_version: 1 }])
    expect(r[13].rows).toEqual([{ n: 1 }])
    expect(r[15].rows).toEqual([{ critical: true, amended: true, result_version: 2 }])
    expect(r[16].rows).toEqual([
      { entry_no: 1, v: '12', reason: null }, { entry_no: 2, v: '13', reason: 'Transcription error' }, { entry_no: 3, v: '45', reason: 'Repeat analysis' },
    ])
    expect(r[17].error).toMatch(/cannot be released; results are released once validated/)
  })

  it('an amended report is released again and needs acknowledging again', async () => {
    const r = await steps([
      consult({}, [{ key: 'imaging.cxr' }]),
      [RADIOGRAPHER, `select report_imaging(${SCAN}, 'x', '  ', null, null, null)`],
      [RADIOGRAPHER, `select report_imaging(${SCAN}, 'x', 'y', null, 'http://insecure', null)`],
      [RADIOGRAPHER, report()],
      [RADIOGRAPHER, `select release_imaging(${SCAN})`],
      [DOCTOR, ack('imaging', SCAN)],
      [RADIOGRAPHER, report()],
      [RADIOGRAPHER, report('Missed rib fracture')],
      [RADIOGRAPHER, `select release_imaging(${SCAN}) ->> 'version' v`],
      [DOCTOR, `select amended, result_version from hospital_results_inbox('${BIZ}') where subject_id = ${SCAN}`],
      [null, `select report from imaging_requests where id = ${SCAN}`],
    ])
    expect(r[1].error).toMatch(/findings and the impression/)
    expect(r[2].error).toMatch(/https/)
    expect(r[6].error).toMatch(/reason for amending a released report/)
    expect(r[8].rows).toEqual([{ v: '2' }])
    expect(r[9].rows).toEqual([{ amended: true, result_version: 2 }])
    expect(r[10].rows[0].report).toBe('Technique: PA view\n\nFindings: Clear lung fields\n\nImpression: Normal study')
  })
})

describe('a second person, when the hospital requires one', () => {
  it('the person who entered cannot validate lab results (lab_lifecycle) or release an imaging report (results_release)', async () => {
    const r = await steps([
      [OWNER, `select hospital_config_transition((hospital_config_create_draft('${BIZ}', 'workflow', 'lab_lifecycle', '{"require_specimen": false, "validator_must_differ": true}', 't') ->> 'id')::uuid, 'approve') ->> 'id' id`],
      [OWNER, `select hospital_config_transition((select id from hospital_config_versions where config_key = 'lab_lifecycle' and status = 'approved'), 'activate') ->> 'status' s`],
      [OWNER, `select hospital_config_transition((hospital_config_create_draft('${BIZ}', 'workflow', 'results_release', '{"two_person_release": true}', 't') ->> 'id')::uuid, 'approve') ->> 'id' id`],
      [OWNER, `select hospital_config_transition((select id from hospital_config_versions where config_key = 'results_release' and status = 'approved'), 'activate') ->> 'status' s`],
      consult(),
      [LABTECH, record('Malaria smear', { result: 'Seen' })],
      [LABTECH, `select validate_lab_results(${ids(['Malaria smear'])})`],
      [LAB_B, `select validate_lab_results(${ids(['Malaria smear'])}) ->> 'validated' n`],
      [LABTECH, `select release_lab_results(${ids(['Malaria smear'])}) ->> 'critical' c`],
      [RADIOGRAPHER, report()],
      [RADIOGRAPHER, `select release_imaging(${SCAN})`],
      [RADIO_B, `select release_imaging(${SCAN}) ->> 'status' s`],
      [null, `select resulted_by_name, validated_by_name, released_by_name from lab_order_items where id = ${ITEM('Malaria smear')}`],
    ])
    expect(r[1].rows).toEqual([{ s: 'active' }])
    expect(r[6].error).toMatch(/Another member of the laboratory must validate/)
    expect(r[7].rows).toEqual([{ n: '1' }])
    expect(r[8].rows).toEqual([{ c: 'false' }])
    expect(r[10].error).toMatch(/Another member of imaging must release/)
    expect(r[11].rows).toEqual([{ s: 'completed' }])
    expect(r[12].rows).toEqual([{ resulted_by_name: 'Lanre Lab', validated_by_name: 'Second Lab', released_by_name: 'Lanre Lab' }])
  })
})

const GL = `(select id from lab_order_items where patient_id = '${PT(1)}' and test_key = 'lab_test.glucose' order by created_at, line_no limit 1)`

describe('ordering on an open visit, and cancellation', () => {
  it('place_orders needs a doctor, an open visit and at least one order; cancellation needs a reason and stops before release', async () => {
    const r = await steps([
      [DOCTOR, `select place_orders('${PT(1)}', ${j({ tests: [{ key: 'lab_test.glucose' }] })}, '[]') ->> 'status' s`],
      [NURSE, `select place_orders('${PT(1)}', ${j({ tests: ['X'] })}, '[]')`],
      [DOCTOR, `select place_orders('${PT(1)}', '{}', '[]')`],
      [DOCTOR, `select place_orders('${PT(1)}', ${j({ tests: [{ key: 'lab_test.unknown' }] })}, '[]')`],
      [DOCTOR, `select place_orders('${PT(1)}', ${j({ tests: [{ key: 'imaging.cxr' }] })}, '[]')`],
      [DOCTOR, `select place_orders('${PT(1)}', ${j({ tests: ['Glucose TEST'] })}, '[]') r`],
      [null, `select count(*)::int n from lab_order_items where test_key = 'lab_test.glucose' and patient_id = '${PT(1)}'`],
      [DOCTOR, `select cancel_lab_item(${GL}, '')`],
      [NURSE, `select cancel_lab_item(${GL}, 'x')`],
      [LABTECH, `select cancel_lab_item(${GL}, 'Sample haemolysed; recollect') ->> 'status' s`],
      [LABTECH, `select record_lab_results(${GL}, '{"glucose": 12}', null)`],
      [LABTECH, `select release_lab_results(array[${GL}]::uuid[])`],
      [null, `update encounters set status = 'discharged', closed_at = now() where id = '${PT(1)}'`],
      [DOCTOR, `select place_orders('${PT(1)}', ${j({ tests: ['X'] })}, '[]')`],
    ])
    expect(r[0].rows).toEqual([{ s: 'at_lab' }])
    expect(r[1].error).toMatch(/Only a doctor/)
    expect(r[2].error).toMatch(/at least one test or scan/)
    expect(r[3].error).toMatch(/no longer in this hospital's catalogue/)
    expect(r[4].error).toMatch(/not a lab test/)
    expect(r[6].rows).toEqual([{ n: 2 }]) // a name that matches an active entry is linked to it
    expect(r[7].error).toMatch(/reason for cancelling/)
    expect(r[8].error).toMatch(/Only a doctor or the laboratory/)
    expect(r[9].rows).toEqual([{ s: 'cancelled' }])
    expect(r[10].error).toMatch(/cancelled/)
    expect(r[11].error).toMatch(/cannot be released/)
    expect(r[13].error).toMatch(/open and has been seen/)
  })
})

describe('permissions', () => {
  it('each role does only its part; direct writes to the order tables are withdrawn', async () => {
    const r = await steps([
      consult(),
      [DOCTOR, record('Malaria smear', { result: 'x' })],
      [LABTECH, record('Malaria smear', { result: 'x' })],
      [DOCTOR, release('Malaria smear')],
      [RADIOGRAPHER, release('Malaria smear')],
      [LABTECH, release('Malaria smear')],
      [LABTECH, ack('lab_item', ITEM('Malaria smear'))],
      [RADIOGRAPHER, ack('lab_item', ITEM('Malaria smear'))],
      [LABTECH, report()],
      [DOCTOR, report()],
      [RADIOGRAPHER, record('Glucose test', { glucose: 1 })],
      [LABTECH, `select place_orders('${PT(1)}', ${j({ tests: ['X'] })}, '[]')`],
      ...[NURSE, RECEPTION, PHARMACIST].map((w) => [w, `select (select count(*) from lab_order_items) + (select count(*) from lab_result_values) + (select count(*) from imaging_reports) + (select count(*) from result_acknowledgements) n`]),
      ...[NURSE, RECEPTION, PHARMACIST].map((w) => [w, `select jsonb_array_length(hospital_lab_worklist('${BIZ}')) + jsonb_array_length(hospital_imaging_worklist('${BIZ}')) + (select count(*) from hospital_results_inbox('${BIZ}')) n`]),
      [NURSE, `select hospital_visit_results('${PT(1)}')`],
      [LABTECH, `select hospital_visit_results('${PT(1)}')`],
      [DOCTOR, `insert into lab_requests (patient_id, business_id, tests) values ('${PT(1)}', '${BIZ}', '[]')`],
      [LABTECH, `update lab_requests set status = 'completed' where id = ${REQ}`],
      [LABTECH, `insert into lab_results (lab_request_id, patient_id, business_id, results) values (${REQ}, '${PT(1)}', '${BIZ}', '[]')`],
      [RADIOGRAPHER, `update imaging_requests set status = 'completed' where id = ${SCAN}`],
      [LABTECH, `insert into lab_result_values (item_id, patient_id, business_id, entry_no, component_code, label, kind, value_text) values (${ITEM('Malaria smear')}, '${PT(1)}', '${BIZ}', 9, 'x', 'x', 'text', 'x')`],
      [DOCTOR, `insert into result_acknowledgements (patient_id, business_id, subject_type, subject_id, result_version) values ('${PT(1)}', '${BIZ}', 'lab_item', ${ITEM('Malaria smear')}, 1)`],
    ])
    expect(r[1].error).toMatch(/Only the laboratory/)
    expect(r[3].error).toMatch(/Only the laboratory/)
    expect(r[4].error).toMatch(/Only the laboratory|not found/) // imaging cannot read lab lines at all
    expect(r[5].rows[0].r).toBeTruthy()
    expect(r[6].error).toMatch(/Only a doctor/)
    expect(r[7].error).toMatch(/Only a doctor/)
    expect(r[8].error).toMatch(/Only imaging/)
    expect(r[9].error).toMatch(/Only imaging/)
    expect(r[10].error).toMatch(/Only the laboratory/)
    expect(r[11].error).toMatch(/Only a doctor/)
    for (const i of [12, 13, 14, 15, 16, 17]) expect(Number(r[i].rows[0].n)).toBe(0)
    expect(r[18].error).toMatch(/do not have access/)
    expect(r[19].error).toMatch(/do not have access/)
    for (const i of [20, 21, 22, 23, 24, 25]) expect(r[i].error).toMatch(/permission denied/)
  })
})

describe('integrity: recorded results never change', () => {
  it('values, reports and acknowledgements are fixed, even for the database owner; a line changes only its status', async () => {
    const r = await steps([
      consult(),
      [LABTECH, record('Malaria smear', { result: 'Seen' })],
      [LABTECH, release('Malaria smear')],
      [RADIOGRAPHER, report()],
      [RADIOGRAPHER, `select release_imaging(${SCAN})`],
      [DOCTOR, ack('imaging', SCAN)],
      [null, `update lab_result_values set value_text = 'Not seen' where item_id = ${ITEM('Malaria smear')}`],
      [null, `delete from lab_result_values where item_id = ${ITEM('Malaria smear')}`],
      [null, `update imaging_reports set impression = 'x' where imaging_request_id = ${SCAN}`],
      [null, `delete from result_acknowledgements`],
      [null, `update lab_order_items set test_name = 'Other' where id = ${ITEM('Malaria smear')}`],
      [null, `delete from lab_order_items where id = ${ITEM('Malaria smear')}`],
      [null, `update lab_order_items set result_version = 0 where id = ${ITEM('Malaria smear')}`],
      [null, `update lab_order_items set status = 'requested' where id = ${ITEM('Glucose test')}`],
      [LABTECH, `select cancel_lab_item(${ITEM('Glucose test')}, 'x')`],
      [null, `update lab_order_items set status = 'requested' where id = ${ITEM('Glucose test')}`],
    ])
    expect(r[6].error).toMatch(/cannot be changed/)
    expect(r[7].error).toMatch(/cannot be deleted/)
    expect(r[8].error).toMatch(/cannot be changed/)
    expect(r[9].error).toMatch(/cannot be deleted/)
    expect(r[10].error).toMatch(/ordered test cannot be changed/)
    expect(r[11].error).toMatch(/cannot be deleted/)
    expect(r[12].error).toMatch(/cannot be withdrawn/)
    expect(r[13].rows).toEqual([])
    expect(r[15].error).toMatch(/was cancelled/)
  })
})

describe('tenant and facility isolation', () => {
  it('another hospital, a branch and anon see and change nothing here', async () => {
    const r = await steps([
      consult(),
      [LABTECH, record('Malaria smear', { result: 'Seen' })],
      ...[DOCTOR2, LAB_2, BRANCH_LAB].map((w) => [w, `select (select count(*) from lab_order_items) + (select count(*) from lab_result_values) n`]),
      [LAB_2, `select jsonb_array_length(hospital_lab_worklist('${BIZ}')) n`],
      [LAB_2, release('Malaria smear')],
      [LAB_2, record('Glucose test', { glucose: 1 })],
      [DOCTOR2, `select count(*)::int n from hospital_results_inbox('${BIZ}')`],
      [DOCTOR2, `select hospital_visit_results('${PT(1)}')`],
      [DOCTOR2, `select hospital_lab_request_detail(${REQ})`],
      [DOCTOR2, `select place_orders('${PT(1)}', ${j({ tests: ['X'] })}, '[]')`],
      ['anon', `select count(*) from lab_order_items`],
    ])
    for (const i of [2, 3, 4, 5]) expect(Number(r[i].rows[0].n)).toBe(0)
    expect(r[6].error).toMatch(/Only the laboratory|not found/) // another hospital cannot read the line at all
    expect(r[7].error).toMatch(/Only the laboratory/)
    expect(r[8].rows).toEqual([{ n: 0 }])
    expect(r[9].error).toMatch(/do not have access/)
    expect(r[10].error).toMatch(/do not have access/)
    expect(r[11].error).toMatch(/Only a doctor/)
    expect(r[12].error).toMatch(/permission denied/)
  })
})

describe('compatibility with the deployed screens, and stand-alone laboratories', () => {
  it('existing requests got lines; the one-step lab and imaging calls still work and settle the new lines', async () => {
    const r = await steps([
      [null, `select test_name, status from lab_order_items where lab_request_id = '${LEGACY_LAB}'`],
      [LABTECH, `select complete_lab_request('${LEGACY_LAB}', '[{"test_name": "FBC", "result": "Normal"}]', 'Fine') ->> 'status' s`],
      [null, `select i.status, v.value_text, i.result_version from lab_order_items i join lab_result_values v on v.item_id = i.id where i.lab_request_id = '${LEGACY_LAB}'`],
      [RADIOGRAPHER, `select complete_imaging_request('${LEGACY_IMG}', 'No acute findings', '') ->> 'status' s`],
      [null, `select findings, reason from imaging_reports where imaging_request_id = '${LEGACY_IMG}'`],
      [DOCTOR, `select name from hospital_results_inbox('${BIZ}') where patient_id = '${PT(1)}' order by name`],
      [DOCTOR, `select complete_hospital_consultation('${PT(1)}', ${j(CONSULT)}, '[]', '{"tests": ["FBC", "Glucose test"]}', '[{"scan_type": "Ultrasound (USS)", "body_part": "Abdomen"}]') ->> 'status' s`],
      [null, `select test_name, test_key from lab_order_items where lab_request_id = ${REQ} order by line_no`],
      [null, `select scan_type, body_part, imaging_key from imaging_requests where patient_id = '${PT(1)}' and scan_type like 'Ultra%'`],
    ])
    expect(r[0].rows).toEqual([{ test_name: 'FBC', status: 'requested' }])
    expect(r[1].rows).toEqual([{ s: 'completed' }])
    expect(r[2].rows).toEqual([{ status: 'released', value_text: 'Normal', result_version: 1 }])
    expect(r[3].rows).toEqual([{ s: 'completed' }])
    expect(r[4].rows).toEqual([{ findings: 'No acute findings', reason: 'Recorded by the earlier Imaging screen.' }])
    expect(r[5].rows).toEqual([{ name: 'FBC' }, { name: 'X-ray' }])
    expect(r[6].rows).toEqual([{ s: 'at_lab' }])
    expect(r[7].rows).toEqual([{ test_name: 'FBC', test_key: null }, { test_name: 'Glucose test', test_key: 'lab_test.glucose' }])
    expect(r[8].rows).toEqual([{ scan_type: 'Ultrasound (USS)', body_part: 'Abdomen', imaging_key: null }])
  })

  it('a stand-alone laboratory still completes a request with the one-step call, unchanged', async () => {
    const r = await steps([
      [null, `insert into clients (id, business_id, full_name, phone) values ('c9000000-0000-4000-8000-000000000009', '${LAB}', 'Lab Client', '0700000009')`],
      [null, `insert into encounters (id, business_id, client_id, reg_no, full_name, status) values ('a9000000-0000-4000-8000-000000000009', '${LAB}', 'c9000000-0000-4000-8000-000000000009', 'L-1', 'Lab Client', 'at_lab')`],
      [null, `insert into lab_requests (id, patient_id, business_id, tests) values ('c5000000-0000-4000-8000-000000000009', 'a9000000-0000-4000-8000-000000000009', '${LAB}', '[{"name": "Urinalysis"}]')`],
      [LAB_OWNER, `select complete_lab_request('c5000000-0000-4000-8000-000000000009', '[{"test_name": "Urinalysis", "result": "Clear"}]', '') ->> 'status' s`],
      [LAB_OWNER, `select results from lab_results where lab_request_id = 'c5000000-0000-4000-8000-000000000009'`],
    ])
    for (const i of [0, 1, 2]) expect(r[i].error).toBeUndefined()
    expect(r[3].rows).toEqual([{ s: 'completed' }])
    expect(r[4].rows[0].results).toEqual([{ test_name: 'Urinalysis', result: 'Clear' }])
  })
})

describe('timeline', () => {
  it('shows a released lab line, marked critical, with who released it', async () => {
    const r = await steps([
      consult(),
      [LABTECH, record('Glucose test', { glucose: 50 })],
      [LABTECH, release('Glucose test')],
      [DOCTOR, `select title, detail, author from hospital_patient_timeline((select client_id from encounters where id = '${PT(1)}')) where kind = 'result' and title like 'Lab result:%'`],
    ])
    expect(r[3].rows).toEqual([{ title: 'Lab result: Glucose test', detail: 'critical', author: 'Lanre Lab' }])
  })
})
