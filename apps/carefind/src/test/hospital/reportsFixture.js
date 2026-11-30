// Shared by hospitalReports.db.test.js and hospitalRadiology.db.test.js (carehub_20270217):
// - the extra people the radiology and report tests need: a second radiographer, a "Radiologist" custom role, two
//   more Hospital Administrators (four-eyes), and a second hospital with its own imaging member;
// - act(): one statement as a signed-in member (or the service role), committed on success and rolled back on error,
//   so a workflow can run step by step;
// - report template definitions for the immutability tests. Their texts are markers, not clinical content.
// docs/architecture/Hospital-Radiology-and-Reports.md
import { createHospitalDb, BIZ, USERS } from './hospitalFixture'

export const HOSP2 = 'e1000000-0000-4000-8000-000000000001'
export const RADIO2 = 'radio2@hosp.ng', RADIOLOGIST = 'radiologist@hosp.ng', ADMIN2 = 'admin2@hosp.ng', ADMIN3 = 'admin3@hosp.ng'
export const RADIO_H2 = 'radio@hosp2.ng'
export const IDS = {
  ...USERS,
  [RADIO2]: '40000000-0000-4000-8000-000000000001', [RADIOLOGIST]: '40000000-0000-4000-8000-000000000002',
  [ADMIN2]: '40000000-0000-4000-8000-000000000003', [ADMIN3]: '40000000-0000-4000-8000-000000000004',
  [RADIO_H2]: '40000000-0000-4000-8000-000000000005',
}
export const SERVICE = 'service_role'

export const j = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'`

export async function createReportsDb() {
  const db = await createHospitalDb({ upTo: 'radiology' })
  await db.exec(`
    insert into businesses (id, name, email, owner_name, business_type) values ('${HOSP2}', 'Hosp Two', 'owner@hosp2.ng', 'Owen', 'hospital');
    insert into roles (business_id, name, permissions) values ('${BIZ}', 'Radiologist', '{"nav": ["dashboard", "imaging", "clients"]}'),
                                                            ('${HOSP2}', 'Radiographer', '{"nav": ["dashboard", "imaging", "clients"]}');
    insert into staff (business_id, full_name, email, role) values
      ('${BIZ}', 'Rita Radio', '${RADIO2}', 'Radiographer'), ('${BIZ}', 'Dr Ray Radiologist', '${RADIOLOGIST}', 'Radiologist'),
      ('${BIZ}', 'Ada Admin', '${ADMIN2}', 'Hospital Administrator'), ('${BIZ}', 'Ike Admin', '${ADMIN3}', 'Hospital Administrator'),
      ('${HOSP2}', 'Hosp Two Radio', '${RADIO_H2}', 'Radiographer');
  `)
  return db
}

/** One statement as `who` (an email, SERVICE, or null for the database owner); committed, or rolled back on error. */
export function actor(db) {
  return async function act(who, sql) {
    await db.exec('begin')
    try {
      if (who === SERVICE) {
        await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ role: 'service_role' })])
        await db.exec('set local role service_role')
      } else if (who) {
        await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: IDS[who], email: who, role: 'authenticated' })])
        await db.exec('set local role authenticated')
      }
      const rows = (await db.query(sql)).rows
      await db.exec('reset role')
      await db.exec('commit')
      return { rows }
    } catch (e) {
      await db.exec('rollback')
      return { error: e.message }
    }
  }
}

/** Create, submit (by the author), approve (by a second administrator) and activate a version; returns its id. */
export async function activateTemplate(act, key, def, { author, approver, configType = 'report_layout' }) {
  const c = await act(author, `select (hospital_config_create_draft('${BIZ}', '${configType}', '${key}', ${j(def)}, 'test') ->> 'id') id`)
  if (c.error) throw new Error(c.error)
  const id = c.rows[0].id
  for (const [who, sql] of [[author, `select hospital_config_transition('${id}', 'submit')`], [approver, `select hospital_config_transition('${id}', 'approve')`],
    [author, `select hospital_config_transition('${id}', 'activate')`]]) {
    const r = await act(who, sql)
    if (r.error) throw new Error(r.error)
  }
  return id
}

const PAGE = { size: 'A4', orientation: 'portrait', margins_mm: { top: 18, right: 15, bottom: 18, left: 15 }, numbering: true }

export function radiologyTemplate(marker, extra = {}) {
  return {
    report_type: 'radiology', title: `Radiology report ${marker}`, page: PAGE,
    letterhead: { name: '', lines: [`${marker} letterhead line`], accent: '#0f766e' },
    header: `${marker} header`, footer: `${marker} footer`,
    blocks: [
      { type: 'fields', title: 'Patient', columns: 2, fields: [{ field: 'patient.full_name' }, { field: 'patient.patient_id' }, { field: 'encounter.reg_no' }] },
      { type: 'fields', title: 'Examination', columns: 3, fields: [{ field: 'exam.name' }, { field: 'exam.modality' }, { field: 'exam.accession_no' }] },
      { type: 'text', field: 'exam.indication' },
      { type: 'text', field: 'report.findings' },
      { type: 'text', field: 'report.impression', label: `${marker} impression` },
      { type: 'signatures', fields: [{ field: 'report.reported_by' }, { field: 'report.verified_by' }, { field: 'report.signature' }, { field: 'report.released_at' }] },
    ],
    ...extra,
  }
}

export function laboratoryTemplate(marker, extra = {}) {
  return {
    report_type: 'laboratory', title: `Laboratory report ${marker}`, page: PAGE, footer: `${marker} footer`,
    blocks: [
      { type: 'fields', title: 'Patient', fields: [{ field: 'patient.full_name' }, { field: 'encounter.reg_no' }, { field: 'report.status' }] },
      { type: 'results_table', title: 'Results', columns: [{ field: 'result.test' }, { field: 'result.component' }, { field: 'result.value' },
        { field: 'result.unit' }, { field: 'result.range' }, { field: 'result.flag' }] },
      { type: 'signatures', fields: [{ field: 'report.validated_by' }, { field: 'report.released_at' }] },
    ],
    ...extra,
  }
}
