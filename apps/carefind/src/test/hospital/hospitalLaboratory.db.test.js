// @vitest-environment node
// The Hospital Model laboratory (carehub_20270216): the configurable lifecycle (requested → accepted → sample collected
// → processing → completed → validated → released → reviewed), specimens (collected, received, rejected with a reason),
// validation before release, what the doctor may see and when, critical-result alerts (notification, contact,
// escalation, acknowledgement, trail), the patient record, security and audit. PGlite, real roles, each case rolled back.
// docs/architecture/Hospital-Laboratory.md
//
// The limits in the test catalogue are arbitrary numbers chosen to exercise the logic. They are not clinical values.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createHospitalDb, BIZ, OWNER, RECEPTION, NURSE, DOCTOR, LABTECH, PHARMACIST, RADIOGRAPHER, PT, USERS } from './hospitalFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 180000 })

const HOSP2 = 'e1000000-0000-4000-8000-000000000001'
const DOCTOR2 = 'doctor@hosp2.ng', LAB_2 = 'lab@hosp2.ng', LAB_B = 'lab2@hosp.ng', LAB_SCI = 'scientist@hosp.ng'
const IDS = {
  ...USERS,
  [DOCTOR2]: '30000000-0000-4000-8000-000000000002', [LAB_2]: '30000000-0000-4000-8000-000000000004',
  [LAB_B]: '30000000-0000-4000-8000-000000000010', [LAB_SCI]: '30000000-0000-4000-8000-000000000012',
}
const GLUCOSE = { name: 'Glucose test', specimen: 'Blood', components: [
  { code: 'glucose', label: 'Glucose', kind: 'numeric', unit: 'u/L', ranges: [{ sex: 'any', low: 10, high: 20, critical_low: 5, critical_high: 40 }] },
] }
const URINE = { name: 'Urine screen', specimen: 'Urine', components: [{ code: 'u', label: 'Screen', kind: 'choice', choices: [{ value: 'Negative' }, { value: 'Positive', flag: 'abnormal' }] }] }
const j = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'`
let db

async function commitAs(email, sql) {
  await db.exec('begin')
  await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: IDS[email], email, role: 'authenticated' })])
  await db.exec('set local role authenticated')
  const r = await db.query(sql)
  await db.exec('commit')
  return r.rows
}
async function activateAs(email, type, key, def) {
  const [{ id }] = await commitAs(email, `select (hospital_config_create_draft('${BIZ}', '${type}', '${key}', ${j(def)}, 'test') ->> 'id') id`)
  await commitAs(email, `select hospital_config_transition('${id}', 'approve')`)
  await commitAs(email, `select hospital_config_transition('${id}', 'activate')`)
}

beforeAll(async () => {
  db = await createHospitalDb({ upTo: 'orders' })
  await db.exec(`
    insert into businesses (id, name, email, owner_name, business_type) values ('${HOSP2}', 'Hosp Two', 'owner@hosp2.ng', 'Owen', 'hospital');
    insert into roles (business_id, name, permissions) values ('${BIZ}', 'Lab Scientist', '{"nav": ["dashboard", "lab", "clients"]}');
    insert into staff (business_id, full_name, email, role) values
      ('${HOSP2}', 'Dr Two', '${DOCTOR2}', 'Doctor'), ('${HOSP2}', 'Lab Two', '${LAB_2}', 'Lab Technician'),
      ('${BIZ}', 'Second Lab', '${LAB_B}', 'Lab Technician'), ('${BIZ}', 'Sade Scientist', '${LAB_SCI}', 'Lab Scientist');
  `)
  await activateAs(OWNER, 'terminology', 'lab_test.glucose', GLUCOSE)
  await activateAs(OWNER, 'terminology', 'lab_test.urine', URINE)
})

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
const order = (tests = [{ key: 'lab_test.glucose' }, { key: 'lab_test.urine' }]) =>
  [DOCTOR, `select complete_hospital_consultation('${PT(1)}', ${j(CONSULT)}, '[]', ${j({ tests, priority: 'urgent' })}, '[]') ->> 'status' s`]
const REQ = `(select id from lab_requests where patient_id = '${PT(1)}' and tests::text like '%lab_test.%' order by created_at desc limit 1)`
const ITEM = (name) => `(select id from lab_order_items where lab_request_id = ${REQ} and test_name = '${name}')`
const IDS_OF = (...names) => `array[${names.map(ITEM).join(', ')}]::uuid[]`
const SPEC = (name) => `(select specimen_id from lab_order_items where id = ${ITEM(name)})`
const collect = (names, type = null) => `select collect_specimen(${IDS_OF(...names)}, ${type ? `'${type}'` : 'null'}) r`
// A nurse cannot read lab lines; the tests to collect come from the collection list (no results in it).
const TO_COLLECT = (...names) => `array(select (x ->> 'id')::uuid from jsonb_array_elements(hospital_specimens_to_collect('${BIZ}')) q, jsonb_array_elements(q -> 'items') x
                                        where x ->> 'name' in (${names.map((n) => `'${n}'`).join(', ')}) order by x ->> 'name')`
const nurseCollect = (names, type = null, at = 'null') => `select collect_specimen(${TO_COLLECT(...names)}, ${type ? `'${type}'` : 'null'}, ${at}) r`
const status = (name) => [null, `select status from lab_order_items where id = ${ITEM(name)}`]
const lifecycle = (def) => [
  [OWNER, `select hospital_config_transition((hospital_config_create_draft('${BIZ}', 'workflow', 'lab_lifecycle', ${j(def)}, 't') ->> 'id')::uuid, 'approve') ->> 'id' id`],
  [OWNER, `select hospital_config_transition((select id from hospital_config_versions where config_key = 'lab_lifecycle' and status = 'approved'), 'activate') ->> 'status' s`],
]
const released = (name) => [LABTECH, `select release_lab_results(${IDS_OF(name)}) r from (select validate_lab_results(${IDS_OF(name)})) v`]
const doctorSees = (name) => [DOCTOR, `select l ->> 'status' status, jsonb_array_length(l -> 'entries') entries, (l -> 'specimen' ->> 'status') specimen
                                        from jsonb_array_elements(hospital_visit_results('${PT(1)}') -> 'lab') l where l ->> 'test_name' = '${name}'`]

describe('the default lifecycle: requested → sample collected → completed → validated → released → reviewed', () => {
  it('needs a received specimen, validation and release; the doctor sees each status, and values only once released', async () => {
    const r = await steps([
      order(),                                                                                         // 0
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 4}')`],              // 1 no specimen
      [NURSE, nurseCollect(['Glucose test', 'Urine screen'])],                                         // 2 two specimen types: name it
      [NURSE, `select collect_specimen(${TO_COLLECT('Glucose test')}) ->> 'specimen_type' r`],        // 3 type from the catalogue
      status('Glucose test'),                                                                          // 4
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 4}')`],              // 5 not received
      [NURSE, `select receive_specimen(${SPEC('Glucose test')})`],                                     // 6 nurse cannot receive
      [LABTECH, `select receive_specimen(${SPEC('Glucose test')}) ->> 'status' s`],                    // 7
      doctorSees('Glucose test'),                                                                       // 8 status, no values
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 4}', null, 'Repeated on a second analyser', '{"glucose": "Checked"}') -> 'flags' f`], // 9
      [LABTECH, `select release_lab_results(${IDS_OF('Glucose test')})`],                              // 10 not validated
      doctorSees('Glucose test'),                                                                       // 11 completed, still no values
      [DOCTOR, `select count(*)::int n from lab_result_values where item_id = ${ITEM('Glucose test')}`], // 12 table: nothing
      [LABTECH, `select validate_lab_results(${IDS_OF('Glucose test')}, 'Checked against QC') ->> 'released' rel`], // 13
      doctorSees('Glucose test'),                                                                       // 14 validated, still no values
      [LABTECH, `select release_lab_results(${IDS_OF('Glucose test')}) ->> 'critical' c`],             // 15
      doctorSees('Glucose test'),                                                                       // 16 released, values
      [DOCTOR, `select count(*)::int n from lab_result_values where item_id = ${ITEM('Glucose test')}`], // 17
      [DOCTOR, `select l -> 'entries' -> 0 ->> 'comment' c, l -> 'entries' -> 0 -> 'values' -> 0 ->> 'comment' vc, l -> 'entries' -> 0 -> 'values' -> 0 ->> 'flag' f
                from jsonb_array_elements(hospital_visit_results('${PT(1)}') -> 'lab') l where l ->> 'test_name' = 'Glucose test'`], // 18
      [DOCTOR, `select status, notify_name, (select count(*) from critical_result_events x where x.alert_id = a.id)::int events from critical_result_alerts a where item_id = ${ITEM('Glucose test')}`], // 19
      [DOCTOR, `select acknowledge_results(jsonb_build_array(jsonb_build_object('type', 'lab_item', 'id', ${ITEM('Glucose test')})), 'Repeat sample; treated') ->> 'acknowledged' n`], // 20
      status('Glucose test'),                                                                          // 21
      [null, `select string_agg(coalesce(from_status, '-') || '>' || to_status, ',' order by created_at) t from lab_order_events where item_id = ${ITEM('Glucose test')} and event = 'status'`], // 22
      [null, `select string_agg(event, ',' order by created_at) e from lab_order_events where lab_request_id = ${REQ} and event <> 'status'`], // 23
      [null, `select string_agg(event, ',' order by created_at) e from critical_result_events where alert_id = (select id from critical_result_alerts where item_id = ${ITEM('Glucose test')})`], // 24
      [null, `select status from critical_result_alerts where item_id = ${ITEM('Glucose test')}`], // 25
      [null, `select collected_by_name, received_by_name, specimen_type, accession_no ~ '^S[0-9]{6}-[0-9A-F]{6}$' acc from lab_specimens where id = ${SPEC('Glucose test')}`], // 26
    ])
    expect(r[0].rows).toEqual([{ s: 'at_lab' }])
    expect(r[1].error).toMatch(/Receive the specimen for Glucose test before entering results/)
    expect(r[2].error).toMatch(/Enter the specimen type/)
    expect(r[3].rows).toEqual([{ r: 'Blood' }])
    expect(r[4].rows).toEqual([{ status: 'collected' }])
    expect(r[5].error).toMatch(/Receive the specimen/)
    expect(r[6].error).toMatch(/Only the laboratory/)
    expect(r[7].rows).toEqual([{ s: 'received' }])
    expect(r[8].rows).toEqual([{ status: 'collected', entries: 0, specimen: 'received' }])
    expect(r[9].rows[0].f).toEqual({ glucose: 'critical_low' })
    expect(r[10].error).toMatch(/cannot be released; results are released once validated/)
    expect(r[11].rows).toEqual([{ status: 'completed', entries: 0, specimen: 'received' }])
    expect(r[12].rows).toEqual([{ n: 0 }])
    expect(r[13].rows).toEqual([{ rel: 'false' }])
    expect(r[14].rows).toEqual([{ status: 'validated', entries: 0, specimen: 'received' }])
    expect(r[15].rows).toEqual([{ c: 'true' }])
    expect(r[16].rows).toEqual([{ status: 'released', entries: 1, specimen: 'received' }])
    expect(r[17].rows).toEqual([{ n: 1 }])
    expect(r[18].rows).toEqual([{ c: 'Repeated on a second analyser', vc: 'Checked', f: 'critical_low' }])
    expect(r[19].rows).toEqual([{ status: 'open', notify_name: 'Dr Dayo', events: 2 }]) // notified, viewed (the doctor opened the visit)
    expect(r[20].rows).toEqual([{ n: '1' }])
    expect(r[21].rows).toEqual([{ status: 'reviewed' }])
    expect(r[22].rows[0].t).toBe('->requested,requested>collected,collected>completed,completed>validated,validated>released,released>reviewed')
    expect(r[23].rows[0].e).toBe('specimen_collected,specimen_received,validation_note')
    expect(r[24].rows[0].e).toBe('notified,viewed,acknowledged')
    expect(r[25].rows).toEqual([{ status: 'acknowledged' }])
    expect(r[26].rows).toEqual([{ collected_by_name: 'Nkem Nurse', received_by_name: 'Lanre Lab', specimen_type: 'Blood', acc: true }])
  })
})

describe('optional steps the hospital turns on', () => {
  it('acceptance and processing become required; release can happen on validation', async () => {
    const r = await steps([
      ...lifecycle({ require_acceptance: true, processing_step: true, release_on_validation: true }),
      order([{ key: 'lab_test.glucose' }]),
      [NURSE, nurseCollect(['Glucose test'])],                                                        // 3 not accepted
      [NURSE, `select accept_lab_items(${TO_COLLECT('Glucose test')})`],                              // 4 nurse cannot accept
      [LABTECH, `select accept_lab_items(${IDS_OF('Glucose test')}) ->> 'accepted' n`],              // 5
      [LABTECH, collect(['Glucose test'])],                                                           // 6
      [LABTECH, `select receive_specimen(${SPEC('Glucose test')})`],
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 15}')`],             // 8 not processing
      [LABTECH, `select start_lab_processing(${IDS_OF('Glucose test')}) ->> 'processing' n`],       // 9
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 15}') ->> 'status' s`], // 10
      [LABTECH, `select validate_lab_results(${IDS_OF('Glucose test')}) ->> 'released' rel`],         // 11
      status('Glucose test'),                                                                          // 12
      [null, `select string_agg(to_status, ',' order by created_at) t from lab_order_events where item_id = ${ITEM('Glucose test')} and event = 'status'`],
    ])
    expect(r[3].error).toMatch(/not yet accepted/)
    expect(r[4].error).toMatch(/Only the laboratory/)
    expect(r[5].rows).toEqual([{ n: '1' }])
    expect(r[8].error).toMatch(/Start processing Glucose test/)
    expect(r[9].rows).toEqual([{ n: '1' }])
    expect(r[10].rows).toEqual([{ s: 'completed' }])
    expect(r[11].rows).toEqual([{ rel: 'true' }])
    expect(r[12].rows).toEqual([{ status: 'released' }])
    expect(r[13].rows[0].t).toBe('requested,accepted,collected,processing,completed,validated,released')
  })

  it('the hospital names who validates; others in the laboratory cannot; the workflow shape is checked at approval', async () => {
    const r = await steps([
      ...lifecycle({ validator_roles: ['Lab Scientist'] }),
      order([{ key: 'lab_test.glucose' }]),
      [LABTECH, collect(['Glucose test'])],
      [LABTECH, `select receive_specimen(${SPEC('Glucose test')})`],
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 15}')`],
      [LABTECH, `select validate_lab_results(${IDS_OF('Glucose test')})`],
      [LAB_SCI, `select validate_lab_results(${IDS_OF('Glucose test')}) ->> 'validated' n`],
      [OWNER, `select hospital_config_transition((hospital_config_create_draft('${BIZ}', 'workflow', 'lab_lifecycle', '{"critical_ack_minutes": 2}', 't') ->> 'id')::uuid, 'approve')`],
      [OWNER, `select hospital_config_transition((hospital_config_create_draft('${BIZ}', 'workflow', 'lab_lifecycle', '{"require_specimen": "yes"}', 't') ->> 'id')::uuid, 'approve')`],
    ])
    expect(r[6].error).toMatch(/Your role cannot validate results/)
    expect(r[7].rows).toEqual([{ n: '1' }])
    expect(r[8].error).toMatch(/5 to 1440 minutes/)
    expect(r[9].error).toMatch(/on or off/)
  })
})

describe('specimens', () => {
  it('a rejected specimen needs a reason, frees its tests for a new collection, and cannot be rejected once results exist', async () => {
    const r = await steps([
      order(),
      [LABTECH, collect(['Glucose test'])],
      [LABTECH, `select receive_specimen(${SPEC('Glucose test')})`],
      [LABTECH, `select reject_specimen(${SPEC('Glucose test')}, ' ')`],                               // 3
      [LABTECH, `select reject_specimen(${SPEC('Glucose test')}, 'Haemolysed') ->> 'status' s`],       // 4
      status('Glucose test'),                                                                          // 5
      [null, `select status, rejection_reason, rejected_by_name from lab_specimens where lab_request_id = ${REQ}`], // 6
      [null, `select message from patient_messages where patient_id = '${PT(1)}' and message like 'Specimen rejected%'`], // 7
      [LABTECH, collect(['Glucose test'])],                                                            // 8 recollected
      [null, `select count(*)::int n, count(distinct accession_no)::int a from lab_specimens where lab_request_id = ${REQ}`], // 9
      [LABTECH, `select receive_specimen(${SPEC('Glucose test')})`],
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 15}')`],
      [LABTECH, `select reject_specimen(${SPEC('Glucose test')}, 'Late')`],                            // 12
      [null, `update lab_specimens set specimen_type = 'Serum' where id = ${SPEC('Glucose test')}`],   // 13
      [null, `update lab_specimens set status = 'collected' where status = 'rejected'`],               // 14
      [LABTECH, `select collect_specimen(array[${ITEM('Glucose test')}, (select id from lab_order_items where lab_request_id <> ${REQ} limit 1)]::uuid[], 'Blood')`], // 15
      [NURSE, nurseCollect(['Urine screen'], null, "now() + interval '1 day'")],                       // 16
    ])
    expect(r[3].error).toMatch(/reason for rejecting/)
    expect(r[4].rows).toEqual([{ s: 'rejected' }])
    expect(r[5].rows).toEqual([{ status: 'requested' }])
    expect(r[6].rows).toEqual([{ status: 'rejected', rejection_reason: 'Haemolysed', rejected_by_name: 'Lanre Lab' }])
    expect(r[7].rows).toEqual([{ message: 'Specimen rejected (Blood): Haemolysed. A new sample is needed for: Glucose test.' }])
    expect(r[9].rows).toEqual([{ n: 2, a: 2 }])
    expect(r[12].error).toMatch(/Results were entered from this specimen/)
    expect(r[13].error).toMatch(/recorded specimen cannot be changed/)
    expect(r[14].error).toMatch(/recorded specimen cannot be changed/)
    expect(r[15].error).toMatch(/one order/)
    expect(r[16].error).toMatch(/not in the future/)
  })
})

describe('amendments and what the doctor sees', () => {
  it('while an amendment waits, the doctor keeps the released result; the amended one is acknowledged again', async () => {
    const r = await steps([
      order([{ key: 'lab_test.glucose' }]),
      [LABTECH, collect(['Glucose test'])],
      [LABTECH, `select receive_specimen(${SPEC('Glucose test')})`],
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 4}')`],
      released('Glucose test'),                                                                         // 4 critical
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 14}')`],              // 5 no reason
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 14}', 'Wrong sample run') ->> 'amended' a`], // 6
      [DOCTOR, `select l ->> 'status' s, (l ->> 'pending_amendment')::boolean p, l -> 'entries' -> 0 -> 'values' -> 0 ->> 'value_numeric' v
                from jsonb_array_elements(hospital_visit_results('${PT(1)}') -> 'lab') l where l ->> 'test_name' = 'Glucose test'`], // 7
      [DOCTOR, `select count(*)::int n from hospital_results_inbox('${BIZ}') where name = 'Glucose test'`], // 8 v1 still to review
      released('Glucose test'),                                                                         // 9
      [DOCTOR, `select l -> 'entries' -> 0 -> 'values' -> 0 ->> 'value_numeric' v, jsonb_array_length(l -> 'entries') n
                from jsonb_array_elements(hospital_visit_results('${PT(1)}') -> 'lab') l where l ->> 'test_name' = 'Glucose test'`], // 10
      [DOCTOR, `select critical, amended, result_version from hospital_results_inbox('${BIZ}') where name = 'Glucose test'`], // 11
      [null, `select string_agg(status, ',' order by created_at) s from critical_result_alerts where item_id = ${ITEM('Glucose test')}`], // 12
      [LABTECH, `select cancel_lab_item(${ITEM('Glucose test')}, 'x')`],                               // 13
    ])
    expect(r[4].rows[0].r).toMatchObject({ critical: true })
    expect(r[5].error).toMatch(/reason for amending a released result/)
    expect(r[6].rows).toEqual([{ a: 'true' }])
    expect(r[7].rows).toEqual([{ s: 'completed', p: true, v: '4' }])
    expect(r[8].rows).toEqual([{ n: 1 }])
    expect(r[10].rows).toEqual([{ v: '14', n: 2 }])
    expect(r[11].rows).toEqual([{ critical: false, amended: true, result_version: 2 }])
    expect(r[12].rows).toEqual([{ s: 'superseded' }])
    expect(r[13].error).toMatch(/cannot be cancelled/)
  })
})

describe('critical results: notification, contact, escalation, acknowledgement', () => {
  it('escalates when not acknowledged in the hospital\'s time, to the roles it names, with a trail', async () => {
    const r = await steps([
      ...lifecycle({ critical_ack_minutes: 15, escalate_to_roles: ['Consultant'] }),
      order([{ key: 'lab_test.glucose' }]),
      [LABTECH, collect(['Glucose test'])],
      [LABTECH, `select receive_specimen(${SPEC('Glucose test')})`],
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 45}')`],
      released('Glucose test'),                                                                         // 6
      [LABTECH, `select jsonb_array_length(hospital_critical_alerts('${BIZ}')) n`],                    // 7
      [DOCTOR, `select a ->> 'mine' mine, a ->> 'overdue' overdue from jsonb_array_elements(hospital_critical_alerts('${BIZ}')) a`], // 8
      [LABTECH, `select record_critical_contact((select id from critical_result_alerts where item_id = ${ITEM('Glucose test')}), '')`], // 9
      [LABTECH, `select record_critical_contact((select id from critical_result_alerts where item_id = ${ITEM('Glucose test')}), 'Phoned Dr Dayo 10:05') ->> 'status' s`], // 10
      [DOCTOR, `select hospital_escalate_critical_alerts('${BIZ}') n`],                                 // 11 not yet due
      [null, `update critical_result_alerts set due_at = now() - interval '1 minute' where item_id = ${ITEM('Glucose test')}`],
      [NURSE, `select hospital_escalate_critical_alerts('${BIZ}') n`],                                  // 13 a nurse does nothing
      [DOCTOR, `select hospital_escalate_critical_alerts('${BIZ}') n`],                                 // 14
      [null, `select status, escalation_level, due_at > now() later from critical_result_alerts where item_id = ${ITEM('Glucose test')}`], // 15
      [null, `select note from critical_result_events where event = 'escalated'`],                      // 16
      [DOCTOR, `select acknowledge_results(jsonb_build_array(jsonb_build_object('type', 'lab_item', 'id', ${ITEM('Glucose test')})), null)`], // 17
      [DOCTOR, `select acknowledge_results(jsonb_build_array(jsonb_build_object('type', 'lab_item', 'id', ${ITEM('Glucose test')})), 'Admitted for treatment') ->> 'acknowledged' n`], // 18
      [null, `select string_agg(event, ',' order by created_at) e from critical_result_events`],          // 19
      [LABTECH, `select jsonb_array_length(hospital_critical_alerts('${BIZ}')) n`],                    // 20
      [null, `update critical_result_alerts set status = 'open'`],                                       // 21
      [null, `delete from critical_result_events`],                                                       // 22
      [null, `select count(*)::int n from patient_messages where message ~ '[0-9]' and message_type = 'critical_result'`], // 23
    ])
    expect(r[7].rows).toEqual([{ n: 1 }])
    expect(r[8].rows).toEqual([{ mine: 'true', overdue: 'false' }])
    expect(r[9].error).toMatch(/who was contacted/)
    expect(r[10].rows).toEqual([{ s: 'open' }])
    expect(r[11].rows).toEqual([{ n: 0 }])
    expect(r[13].rows).toEqual([{ n: 0 }])
    expect(r[14].rows).toEqual([{ n: 1 }])
    expect(r[15].rows).toEqual([{ status: 'escalated', escalation_level: 1, later: true }])
    expect(r[16].rows[0].note).toBe('Not acknowledged in time; escalated (level 1) to Consultant.')
    expect(r[17].error).toMatch(/needs a note of the action taken/)
    expect(r[18].rows).toEqual([{ n: '1' }])
    expect(r[19].rows[0].e).toBe('notified,contacted,escalated,acknowledged')
    expect(r[20].rows).toEqual([{ n: 0 }])
    expect(r[21].error).toMatch(/cannot be changed once closed/)
    expect(r[22].error).toMatch(/cannot be deleted/)
    expect(r[23].rows).toEqual([{ n: 0 }])
  })

  it('without a time set by the hospital, nothing escalates', async () => {
    const r = await steps([
      order([{ key: 'lab_test.glucose' }]),
      [LABTECH, collect(['Glucose test'])],
      [LABTECH, `select receive_specimen(${SPEC('Glucose test')})`],
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 45}')`],
      released('Glucose test'),
      [null, `select due_at from critical_result_alerts`],
      [DOCTOR, `select hospital_escalate_critical_alerts('${BIZ}') n`],
    ])
    expect(r[5].rows).toEqual([{ due_at: null }])
    expect(r[6].rows).toEqual([{ n: 0 }])
  })
})

describe('patient record', () => {
  it('released results appear in the longitudinal record and the timeline; unreleased ones do not', async () => {
    const r = await steps([
      order(),
      [LABTECH, collect(['Glucose test'])],
      [LABTECH, `select receive_specimen(${SPEC('Glucose test')})`],
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 15}')`],
      released('Glucose test'),
      [LABTECH, collect(['Urine screen'])],
      [LABTECH, `select receive_specimen(${SPEC('Urine screen')})`],
      [LABTECH, `select record_lab_results(${ITEM('Urine screen')}, '{"u": "Positive"}')`],          // completed, not released
      [DOCTOR, `select l ->> 'test_name' t, l ->> 'reg_no' reg, l -> 'entries' -> 0 -> 'values' -> 0 ->> 'flag' f
                from jsonb_array_elements(hospital_patient_results((select client_id from encounters where id = '${PT(1)}')) -> 'lab') l`], // 8
      [NURSE, `select hospital_patient_results((select client_id from encounters where id = '${PT(1)}'))`], // 9
      [DOCTOR, `select title from hospital_patient_timeline((select client_id from encounters where id = '${PT(1)}')) where title like 'Lab result:%'`], // 10
    ])
    expect(r[8].rows).toEqual([{ t: 'Glucose test', reg: 'REG-1', f: 'normal' }])
    expect(r[9].error).toMatch(/do not have access/)
    expect(r[10].rows).toEqual([{ title: 'Lab result: Glucose test' }])
  })
})

describe('security', () => {
  it('laboratory permissions: each role does only its part', async () => {
    const r = await steps([
      order(),
      [DOCTOR, collect(['Glucose test'])],
      [RADIOGRAPHER, collect(['Glucose test'])],
      [RECEPTION, collect(['Glucose test'])],
      [LABTECH, collect(['Glucose test'])],
      [DOCTOR, `select receive_specimen(${SPEC('Glucose test')})`],
      [LABTECH, `select receive_specimen(${SPEC('Glucose test')})`],
      [NURSE, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 15}')`],
      [DOCTOR, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 15}')`],
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 15}')`],
      [DOCTOR, `select validate_lab_results(${IDS_OF('Glucose test')})`],                              // 10
      [PHARMACIST, `select validate_lab_results(${IDS_OF('Glucose test')})`],                          // 11
      [LABTECH, `select validate_lab_results(${IDS_OF('Glucose test')})`],
      [DOCTOR, `select release_lab_results(${IDS_OF('Glucose test')})`],                               // 13
      [LABTECH, `select acknowledge_results(jsonb_build_array(jsonb_build_object('type', 'lab_item', 'id', ${ITEM('Glucose test')})), 'x')`], // 14
      [DOCTOR, `select hospital_lab_request_detail(${REQ})`],                                           // 15
      [DOCTOR, `select jsonb_array_length(hospital_lab_worklist('${BIZ}')) n`],                       // 16
      [DOCTOR, `select start_lab_processing(${IDS_OF('Urine screen')})`],                               // 17
      [DOCTOR, `select accept_lab_items(${IDS_OF('Urine screen')})`],                                   // 18
    ])
    for (const i of [1, 2, 3]) expect(r[i].error).toMatch(/Only the laboratory or a nurse/)
    expect(r[5].error).toMatch(/Only the laboratory/)
    expect(r[7].error).toMatch(/Only the laboratory/)
    expect(r[8].error).toMatch(/Only the laboratory/)
    expect(r[10].error).toMatch(/Only the laboratory|not found/)
    expect(r[11].error).toMatch(/Only the laboratory|not found/)
    expect(r[13].error).toMatch(/Only the laboratory/)
    expect(r[14].error).toMatch(/Only a doctor/)
    expect(r[15].error).toMatch(/do not have access/)
    expect(r[16].rows).toEqual([{ n: 0 }])
    expect(r[17].error).toMatch(/Only the laboratory/)
    expect(r[18].error).toMatch(/Only the laboratory/)
  })

  it('unauthorised viewing: unreleased values are the laboratory\'s only; other roles, hospitals and anon see nothing', async () => {
    const counts = `select (select count(*) from lab_result_values) + (select count(*) from lab_result_entries) + (select count(*) from critical_result_alerts)
                         + (select count(*) from critical_result_events) + (select count(*) from lab_order_events) n`
    const r = await steps([
      order([{ key: 'lab_test.glucose' }]),
      [LABTECH, collect(['Glucose test'])],
      [LABTECH, `select receive_specimen(${SPEC('Glucose test')})`],
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 45}')`],
      [LABTECH, `select count(*)::int n from lab_result_values`],                                       // 4
      [DOCTOR, `select (select count(*) from lab_result_values) + (select count(*) from lab_result_entries) n`], // 5
      ...[NURSE, RECEPTION, PHARMACIST, RADIOGRAPHER, DOCTOR2, LAB_2].map((w) => [w, counts]),         // 6-11
      [NURSE, `select count(*)::int n from lab_specimens`],                                             // 12 the nurse sees the specimen (to collect)
      [RECEPTION, `select count(*)::int n from lab_specimens`],                                         // 13
      [LAB_2, `select hospital_lab_request_detail(${REQ})`],                                            // 14
      [DOCTOR2, `select jsonb_array_length(hospital_critical_alerts('${BIZ}')) n`],                    // 15
      [LAB_2, `select receive_specimen((select id from lab_specimens limit 1))`],                        // 16
      ['anon', `select count(*) from lab_specimens`],                                                    // 17
    ])
    expect(r[4].rows).toEqual([{ n: 1 }])
    expect(Number(r[5].rows[0].n)).toBe(0)
    for (const i of [6, 7, 8, 9, 10, 11]) expect(Number(r[i].rows[0].n)).toBe(0)
    expect(r[12].rows).toEqual([{ n: 1 }])
    expect(r[13].rows).toEqual([{ n: 0 }])
    expect(r[14].error).toMatch(/do not have access/)
    expect(r[15].rows).toEqual([{ n: 0 }])
    expect(r[16].error).toMatch(/Only the laboratory/)
    expect(r[17].error).toMatch(/permission denied/)
  })

  it('result modification: entries, values, events and alerts never change, even for the database owner; direct writes are withdrawn', async () => {
    const r = await steps([
      order([{ key: 'lab_test.glucose' }]),
      [LABTECH, collect(['Glucose test'])],
      [LABTECH, `select receive_specimen(${SPEC('Glucose test')})`],
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 45}', null, 'note')`],
      released('Glucose test'),
      [null, `update lab_result_values set value_numeric = 15`],                                         // 5
      [null, `update lab_result_entries set comment = 'changed'`],                                       // 6
      [null, `delete from lab_order_events`],                                                            // 7
      [null, `update lab_order_items set released_entry_no = null where id = ${ITEM('Glucose test')}`], // 8
      [null, `update lab_order_items set status = 'requested', specimen_id = null where id = ${ITEM('Glucose test')}`], // 9 the db owner may move status (functions do); the trail records it
      [LABTECH, `insert into lab_result_values (item_id, patient_id, business_id, entry_no, component_code, label, kind, value_text) values (${ITEM('Glucose test')}, '${PT(1)}', '${BIZ}', 9, 'x', 'x', 'text', 'x')`], // 10
      [LABTECH, `insert into lab_specimens (lab_request_id, patient_id, business_id, accession_no, specimen_type, collected_at) values (${REQ}, '${PT(1)}', '${BIZ}', 'X', 'Blood', now())`], // 11
      [LABTECH, `update lab_order_items set status = 'released'`],                                      // 12
      [DOCTOR, `insert into critical_result_events (alert_id, patient_id, business_id, event) values ((select id from critical_result_alerts limit 1), '${PT(1)}', '${BIZ}', 'acknowledged')`], // 13
    ])
    expect(r[5].error).toMatch(/cannot be changed/)
    expect(r[6].error).toMatch(/cannot be changed/)
    expect(r[7].error).toMatch(/cannot be deleted/)
    expect(r[8].error).toMatch(/cannot be withdrawn/)
    for (const i of [10, 11, 12, 13]) expect(r[i].error).toMatch(/permission denied/)
  })

  it('audit logs: every step is in the hospital audit trail and the clinical audit log', async () => {
    const r = await steps([
      order([{ key: 'lab_test.glucose' }]),
      [LABTECH, collect(['Glucose test'])],
      [LABTECH, `select receive_specimen(${SPEC('Glucose test')})`],
      [LABTECH, `select hospital_lab_request_detail(${REQ}) is not null x`],
      [LABTECH, `select record_lab_results(${ITEM('Glucose test')}, '{"glucose": 15}')`],
      released('Glucose test'),
      [DOCTOR, `select acknowledge_results(jsonb_build_array(jsonb_build_object('type', 'lab_item', 'id', ${ITEM('Glucose test')})), null)`],
      [DOCTOR, `select hospital_patient_results((select client_id from encounters where id = '${PT(1)}')) is not null x`],
      [null, `select string_agg(event || ':' || subject_type, ',' order by at) e from hospital_audit_events
               where subject_type in ('lab_specimen', 'lab_request', 'lab_result', 'result_acknowledgement', 'patient_results')`],
      [null, `select string_agg(distinct table_name, ',' order by table_name) t from clinical_audit_log
               where table_name in ('lab_order_items', 'lab_specimens', 'lab_result_entries', 'lab_result_values', 'result_acknowledgements')`],
      [null, `select actor_name from hospital_audit_events where event = 'approve' and subject_type = 'lab_result'`],
    ])
    expect(r[8].rows[0].e).toBe('create:lab_specimen,view:lab_request,edit:lab_result,approve:lab_result,release:lab_request,sign:result_acknowledgement,view:patient_results')
    expect(r[9].rows[0].t).toBe('lab_order_items,lab_result_entries,lab_result_values,lab_specimens,result_acknowledgements')
    expect(r[10].rows).toEqual([{ actor_name: 'Lanre Lab' }])
  })
})
