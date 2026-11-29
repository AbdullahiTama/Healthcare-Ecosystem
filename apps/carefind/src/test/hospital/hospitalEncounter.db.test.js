// @vitest-environment node
// carehub_20270209_hospital_encounters and carehub_20270210_drop_patients_view (Hospital Model Phase 2) on PGlite,
// after the Phase 0 and Phase 1 migrations. docs/architecture/Hospital-Phase-2-Encounter.md
import { describe, it, expect, beforeAll, vi } from 'vitest'
import {
  createHospitalDb, MIGRATIONS, BIZ, OTHER, OWNER, CASHIER, STRANGER, RECEPTION, NURSE, DOCTOR, LABTECH, RADIOGRAPHER, PT, USERS,
} from './hospitalFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const HOSP2 = 'e1000000-0000-4000-8000-000000000001'
const OTHER_DOC = 'doctor@hosp2.ng'
const IDS = { ...USERS, [OTHER_DOC]: '30000000-0000-4000-8000-000000000002' }
const TABLES = ['encounters', 'triage', 'consultations', 'prescriptions', 'lab_requests', 'lab_results', 'imaging_requests', 'patient_messages', 'follow_ups']

let db
beforeAll(async () => {
  db = await createHospitalDb({ upTo: 'encounters' })
  await db.exec(`
    insert into businesses (id, name, email, owner_name, business_type) values ('${HOSP2}', 'Hosp Two', 'owner@hosp2.ng', 'Owen', 'hospital');
    insert into staff (business_id, full_name, email, role) values ('${HOSP2}', 'Dr Two', '${OTHER_DOC}', 'Doctor');
  `)
})

async function as(email, sql) {
  await db.exec('begin')
  try {
    if (email) await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: IDS[email], email, role: 'authenticated' })])
    await db.exec(`set local role ${email ? 'authenticated' : 'anon'}`)
    const out = []
    for (const s of [].concat(sql)) out.push((await db.query(s)).rows)
    return { out }
  } catch (e) {
    return { error: e.message }
  } finally {
    await db.exec('rollback')
  }
}
async function steps(list, target = db) {
  const out = []
  await target.exec('begin')
  try {
    for (const [email, sql] of list) {
      await target.exec('savepoint s')
      try {
        if (email) {
          await target.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: IDS[email], email, role: 'authenticated' })])
          await target.exec('set local role authenticated')
        }
        out.push({ rows: (await target.query(sql)).rows })
        await target.exec('reset role')
        await target.exec('release savepoint s')
      } catch (e) {
        await target.exec('rollback to savepoint s')
        await target.exec('reset role')
        out.push({ error: e.message })
      }
    }
  } finally { await target.exec('rollback') }
  return out
}
const rows = (r) => { if (r.error) throw new Error(r.error); return r.out[r.out.length - 1] }
const staffId = (email) => `(select id from staff where email = '${email}')`

describe('the rename', () => {
  it('visits live in encounters; patients is a read-only view that keeps the caller\'s access', async () => {
    const kinds = rows(await as(null === null ? OWNER : OWNER, `select relname, relkind::text k from pg_class where relname in ('encounters', 'patients') order by 1`))
    expect(kinds).toEqual([{ relname: 'encounters', k: 'r' }, { relname: 'patients', k: 'v' }])
    const viaView = rows(await as(RECEPTION, `select id from patients order by id`))
    const viaTable = rows(await as(RECEPTION, `select id from encounters order by id`))
    expect(viaView).toEqual(viaTable)
    expect(viaView.length).toBe(2)
    expect(rows(await as(STRANGER, `select count(*)::int n from patients`))).toEqual([{ n: 0 }])
    expect(rows(await as(CASHIER, `select count(*)::int n from patients`))).toEqual([{ n: 0 }])
    expect((await as(null, `select * from patients`)).error).toMatch(/permission denied/)
    expect((await as(RECEPTION, `insert into patients (business_id, reg_no, full_name) values ('${BIZ}', 'X', 'X')`)).error).toMatch(/permission denied/)
  })

  it('clinical times are time-zone aware', async () => {
    const r = rows(await as(OWNER, `select table_name, data_type from information_schema.columns
      where table_schema = 'public' and ((column_name = 'created_at' and table_name in (${TABLES.map((t) => `'${t}'`).join(',')}))
        or (table_name = 'prescriptions' and column_name = 'dispensed_at')) order by 1, 2`))
    expect(r.length).toBe(TABLES.length + 1)
    for (const c of r) expect(c.data_type, c.table_name).toBe('timestamp with time zone')
  })

  it('the Phase 1 guards and policies follow the table', async () => {
    expect((await as(LABTECH, `update encounters set status = 'discharged' where id = '${PT(1)}'`)).error).toMatch(/moves along only through/)
    expect(rows(await as(NURSE, `update encounters set status = 'at_doctor' where id = '${PT(2)}' returning status`))).toEqual([{ status: 'at_doctor' }])
    expect(rows(await as(STRANGER, `select count(*)::int n from encounters`))).toEqual([{ n: 0 }])
  })

  it('a client edit still refreshes the visit copy; a client with visits is still kept by delete_clients', async () => {
    const r = await steps([
      [RECEPTION, `update clients set full_name = 'Ada Renamed' where id = (select client_id from encounters where id = '${PT(1)}')`],
      [null, `select full_name from encounters where id = '${PT(1)}'`],
      [OWNER, `select delete_clients('${BIZ}', array[(select client_id from encounters where id = '${PT(1)}')]) r`],
    ])
    expect(r[1].rows).toEqual([{ full_name: 'Ada Renamed' }])
    expect(r[2].rows[0].r.kept[0].reasons).toEqual(['hospital'])
  })
})

describe('attending clinician', () => {
  it('Reception lists the hospital\'s doctors only, to clinical staff only', async () => {
    expect(rows(await as(RECEPTION, `select full_name, role from hospital_clinicians('${BIZ}')`))).toEqual([{ full_name: 'Dr Dayo', role: 'Doctor' }])
    expect(rows(await as(CASHIER, `select count(*)::int n from hospital_clinicians('${BIZ}')`))).toEqual([{ n: 0 }])
    expect(rows(await as(STRANGER, `select count(*)::int n from hospital_clinicians('${BIZ}')`))).toEqual([{ n: 0 }])
  })

  it('registration records the attending doctor, whose name the database keeps; another hospital\'s doctor is refused', async () => {
    const r = await steps([
      [RECEPTION, `select register_hospital_visit('${BIZ}', null, '{"full_name": "Chidi Eze", "phone": "08123456789"}',
        jsonb_build_object('attending_staff_id', ${staffId(DOCTOR)}, 'assigned_doctor', 'typed name')) r`],
      [null, `select e.assigned_doctor, e.attending_staff_id = ${staffId(DOCTOR)} ok from encounters e join clients c on c.id = e.client_id where c.full_name = 'Chidi Eze'`],
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[1].rows).toEqual([{ assigned_doctor: 'Dr Dayo', ok: true }])
    expect((await as(RECEPTION, `select register_hospital_visit('${BIZ}', null, '{"full_name": "B", "phone": "08123456780"}',
      jsonb_build_object('attending_staff_id', ${staffId(OTHER_DOC)}))`)).error).toMatch(/clinician of this hospital/)
    expect((await as(RECEPTION, `select register_hospital_visit('${BIZ}', null, '{"full_name": "B", "phone": "08123456780"}', '{"attending_staff_id": "nope"}')`)).error)
      .toMatch(/clinician of this hospital/)
  })
})

describe('results go back to the doctor (owner decision Q16)', () => {
  it('the visit returns to the doctor only when its last lab and imaging order is done; the doctor sees the results; the visit can then close and the patient register again', async () => {
    const pending = (table) => `(select id from ${table} where patient_id = '${PT(1)}' and status = 'pending' order by created_at, id limit 1)`
    const r = await steps([
      [DOCTOR, `select complete_hospital_consultation('${PT(1)}', '{"primary_diagnosis": "Fever"}', '[]', '{"tests": ["MP"]}', '[{"scan_type": "USS"}]') r`],
      [LABTECH, `select complete_lab_request(${pending('lab_requests')}, '[{"test_name": "FBC", "result": "12"}]', '')`],
      [LABTECH, `select complete_lab_request(${pending('lab_requests')}, '[{"test_name": "MP", "result": "Positive"}]', 'malaria')`],
      [null, `select status from encounters where id = '${PT(1)}'`], // 3: imaging still pending
      [RADIOGRAPHER, `select complete_imaging_request(${pending('imaging_requests')}, 'Normal chest', '')`],
      [RADIOGRAPHER, `select complete_imaging_request(${pending('imaging_requests')}, 'Normal abdomen', 'https://pacs.example/1')`],
      [null, `select status from encounters where id = '${PT(1)}'`], // 6: all done
      [null, `select count(*)::int n from patient_messages where patient_id = '${PT(1)}' and message_type = 'results_ready'`],
      [DOCTOR, `select hospital_encounter_summary('${PT(1)}') s`], // 8
      [NURSE, `select hospital_encounter_summary('${PT(1)}') s`], // 9: not the nurse's to see
      [DOCTOR, `select complete_hospital_consultation('${PT(1)}', '{"primary_diagnosis": "Malaria, treated"}', '[]', '{}', '[]') r`],
      [RECEPTION, `select register_hospital_visit('${BIZ}', (select client_id from encounters where id = '${PT(1)}'), '{}', '{}') r`],
    ])
    expect(r[0].rows[0].r.status).toBe('at_lab')
    expect(r[3].rows).toEqual([{ status: 'at_lab' }])
    expect(r[6].rows).toEqual([{ status: 'at_doctor' }])
    expect(r[7].rows).toEqual([{ n: 1 }])
    const s = r[8].rows[0].s
    expect(s.lab.map((l) => [l.status, l.result && l.result.summary])).toEqual([['completed', ''], ['completed', 'malaria']])
    expect(s.imaging.map((i) => [i.report, i.report_url])).toEqual([['Normal chest', ''], ['Normal abdomen', 'https://pacs.example/1']])
    expect(r[9].rows[0].s.lab).toBeNull()
    expect(r[9].rows[0].s.triage).not.toBeNull()
    expect(r[10].rows[0].r.status).toBe('discharged')
    expect(r[11].error).toBeUndefined()
    expect(r[11].rows[0].r.status).toBe('at_triage')
  })

  it('a lab-only visit returns to the doctor; a visit admitted meanwhile does not move', async () => {
    const r = await steps([
      [null, `update imaging_requests set status = 'completed' where patient_id = '${PT(1)}'`],
      [null, `update encounters set status = 'at_lab' where id = '${PT(1)}'`],
      [LABTECH, `select complete_lab_request('c5000000-0000-4000-8000-000000000001', '[{"test_name": "FBC", "result": "12"}]', '')`],
      [null, `select status from encounters where id = '${PT(1)}'`],
    ])
    expect(r[3].rows).toEqual([{ status: 'at_doctor' }])
    const a = await steps([
      [null, `update imaging_requests set status = 'completed' where patient_id = '${PT(1)}'`],
      [null, `update encounters set status = 'admitted' where id = '${PT(1)}'`],
      [LABTECH, `select complete_lab_request('c5000000-0000-4000-8000-000000000001', '[{"test_name": "FBC", "result": "12"}]', '')`],
      [null, `select status from encounters where id = '${PT(1)}'`],
    ])
    expect(a[3].rows).toEqual([{ status: 'admitted' }])
  })

  it('the migration moves visits already waiting at the lab with nothing pending', async () => {
    const fresh = await createHospitalDb({ upTo: 'foundation' })
    await fresh.exec(`
      update lab_requests set status = 'completed' where patient_id = '${PT(1)}';
      update imaging_requests set status = 'completed' where patient_id = '${PT(1)}';
      update patients set status = 'at_lab' where id = '${PT(1)}';
    `)
    await fresh.exec(MIGRATIONS.encounters)
    const r = (await fresh.query(`select status, (select count(*)::int from patient_messages where patient_id = '${PT(1)}' and message_type = 'results_ready') n
      from encounters where id = '${PT(1)}'`)).rows
    expect(r).toEqual([{ status: 'at_doctor', n: 1 }])
  })
})

describe('follow_ups under the clinical controls', () => {
  it('the doctor records, reception reads, nobody else; no deletes; anon nothing; same-visit rule', async () => {
    const r = await steps([
      [DOCTOR, `insert into follow_ups (patient_id, business_id, follow_up_date, reason) values ('${PT(1)}', '${BIZ}', '2026-12-10', 'review') returning reason`],
      [RECEPTION, `select count(*)::int n from follow_ups`],
      [CASHIER, `select count(*)::int n from follow_ups`],
      [STRANGER, `select count(*)::int n from follow_ups`],
      [DOCTOR, `delete from follow_ups`],
      [NURSE, `insert into follow_ups (patient_id, business_id, reason) values ('${PT(1)}', '${BIZ}', 'x')`],
      [DOCTOR, `insert into follow_ups (patient_id, business_id, reason) values ('${PT(9)}', '${BIZ}', 'x')`],
      [null, `select count(*)::int n from clinical_audit_log where table_name = 'follow_ups'`],
    ])
    expect(r[0].rows).toEqual([{ reason: 'review' }])
    expect(r[1].rows).toEqual([{ n: 1 }])
    expect(r[2].rows).toEqual([{ n: 0 }])
    expect(r[3].rows).toEqual([{ n: 0 }])
    expect(r[4].error).toMatch(/permission denied/)
    expect(r[5].error).toMatch(/row-level security/)
    expect(r[6].error).toMatch(/not a patient of this business/)
    expect(r[7].rows).toEqual([{ n: 1 }])
    expect((await as(null, `select * from follow_ups`)).error).toMatch(/permission denied/)
  })
})

describe('after the deploy (carehub_20270210)', () => {
  it('the compatibility view is gone and encounters keep working', async () => {
    const fin = await createHospitalDb({ upTo: 'final' })
    expect((await fin.query(`select count(*)::int n from pg_class where relname = 'patients'`)).rows).toEqual([{ n: 0 }])
    expect((await fin.query(`select count(*)::int n from encounters`)).rows).toEqual([{ n: 3 }])
  })
})
