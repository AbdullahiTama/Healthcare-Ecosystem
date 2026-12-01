// @vitest-environment node
// Extended hospital services (carehub_20270220), on PGlite with the real migrations and roles: service activation;
// admission (request, approval into an inpatient visit, decline); bed conflicts and transfers; medication
// administration kept apart from prescribing and dispensing; discharge (incomplete, reconciliation, signed summary
// fixed); the procedure and referral lifecycles; chronic disease registers with gaps and recalls; unauthorized access
// and tenant / facility isolation.
// docs/architecture/Hospital-Extended-Services.md
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createHospitalDb, BIZ, OWNER, STRANGER, RECEPTION, NURSE, DOCTOR, LABTECH, PHARMACIST, USERS } from './hospitalFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 240000 })

const HOSP2 = 'e2000000-0000-4000-8000-000000000001'
const DOC2 = 'doctor2@hosp.ng', NURSE2 = 'nurse2@hosp.ng', DOC_H2 = 'doctor@hosp2.ng', ADMIN_H = 'hadmin@hosp.ng'
const IDS = {
  ...USERS,
  [DOC2]: '50000000-0000-4000-8000-000000000001', [NURSE2]: '50000000-0000-4000-8000-000000000002',
  [DOC_H2]: '50000000-0000-4000-8000-000000000003', [ADMIN_H]: '50000000-0000-4000-8000-000000000004',
}
const j = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'`
const inHours = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString()

let db

/** One statement as `who` (an email, or null for the database owner); committed, or rolled back on error. */
async function act(who, sql) {
  await db.exec('begin')
  try {
    if (who) {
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
const ok = async (who, sql) => {
  const r = await act(who, sql)
  if (r.error) throw new Error(`${who}: ${r.error}`)
  return r.rows[0] ? Object.values(r.rows[0])[0] : undefined
}
const owner = (sql) => ok(null, sql)

const U = {}
const unit = async (key, kind, name, parent = null, biz = BIZ) => {
  U[key] = await owner(`insert into hospital_units (business_id, parent_id, kind, name) values ('${biz}', ${parent ? `'${U[parent]}'` : 'null'}, '${kind}', '${name}') returning id`)
}
/** A patient with an open visit at the doctor's: returns { client, visit }. */
const patient = async (name, phone) => {
  const r = await ok(RECEPTION, `select register_hospital_visit('${BIZ}', null, ${j({ full_name: name, phone })}, '{}') r`)
  const visit = r.patient_id ?? r.id ?? r.encounter_id
  await owner(`update encounters set status = 'at_doctor' where id = '${visit}'`)
  const client = await owner(`select client_id from encounters where id = '${visit}'`)
  return { client, visit }
}
const request = (who, visit, d = {}) => act(who, `select hospital_request_admission('${visit}', ${j({ reason: 'Needs IV antibiotics', ...d })}) r`)
const decide = (who, adm, decision, d = {}) => act(who, `select hospital_decide_admission('${adm}', '${decision}', ${j(d)}) r`)
/** A ward prescription (as the database owner) with one item; returns { rx, item }. */
const wardRx = async (visit, status, setting = 'ward', name = 'Ceftriaxone') => {
  const rx = await owner(`insert into prescriptions (patient_id, business_id, patient_name, medicines, status, setting, signed_at)
                          values ('${visit}', '${BIZ}', 'x', '[]', '${status}', '${setting}', now()) returning id`)
  const item = await owner(`insert into prescription_items (prescription_id, patient_id, business_id, line_no, medicine_name, dose, route, frequency)
                            values ('${rx}', '${visit}', '${BIZ}', 1, '${name}', '1 g', 'IV', 'daily') returning id`)
  return { rx, item }
}

let ada, bayo, chi, admAda, ipAda, admChi

beforeAll(async () => {
  db = await createHospitalDb({ upTo: 'extended' })
  await db.exec(`
    insert into businesses (id, name, email, owner_name, business_type) values ('${HOSP2}', 'Hosp Two', 'owner@hosp2.ng', 'Sam', 'hospital');
    insert into staff (business_id, full_name, email, role) values
      ('${BIZ}', 'Dr Dele', '${DOC2}', 'Doctor'), ('${BIZ}', 'Nora Nurse', '${NURSE2}', 'Nurse'), ('${BIZ}', 'Hana Admin', '${ADMIN_H}', 'Hospital Administrator'),
      ('${HOSP2}', 'Dr Two', '${DOC_H2}', 'Doctor');
    insert into auth.users (id, email) values ('${IDS[DOC2]}', '${DOC2}'), ('${IDS[NURSE2]}', '${NURSE2}'), ('${IDS[DOC_H2]}', '${DOC_H2}'), ('${IDS[ADMIN_H]}', '${ADMIN_H}')
      on conflict do nothing;
  `)
  await unit('medicine', 'department', 'Medicine')
  await unit('wardA', 'ward', 'Ward A', 'medicine')
  await unit('roomA1', 'room', 'Room A1', 'wardA')
  await unit('bedA1', 'bed', 'A1', 'roomA1')
  await unit('bedA2', 'bed', 'A2', 'roomA1')
  await unit('bedA3', 'bed', 'A3', 'wardA')
  await unit('wardB', 'ward', 'Ward B')
  await unit('bedB1', 'bed', 'B1', 'wardB')
  await unit('theatre', 'room', 'Theatre 1', 'medicine')
  await unit('cardio', 'department', 'Cardiology')
  await unit('wardH2', 'ward', 'H2 Ward', null, HOSP2)
  ada = await patient('Ada Inpatient', '08011100001')
  bayo = await patient('Bayo Second', '08011100002')
  chi = await patient('Chi Third', '08011100003')
})

describe('service activation', () => {
  it('the extended services are off until a configurer turns them on', async () => {
    expect((await request(DOCTOR, ada.visit)).error).toMatch(/inpatient services on/)
    expect(await ok(DOCTOR, `select hospital_my_access('${BIZ}') -> 'services'`)).toEqual([])
    // A signed consultation that admits does nothing while the service is off.
    await owner(`insert into consultations (patient_id, business_id, disposition, primary_diagnosis, status, signed_at, signed_by_name)
                 values ('${bayo.visit}', '${BIZ}', 'Admit', 'Pneumonia', 'completed', now(), 'Dr Dayo')`)
    expect(await owner(`select count(*)::int from hospital_admissions`)).toBe(0)
    expect((await act(DOCTOR, `select hospital_set_extended_service('${BIZ}', 'inpatient', true)`)).error).toMatch(/Only the Owner or a Hospital Administrator/)
    expect((await act(OWNER, `select hospital_set_extended_service('${BIZ}', 'outpatient', false)`)).error).toMatch(/Choose inpatient/)
    for (const s of ['inpatient', 'procedures', 'referrals', 'chronic_care']) await ok(OWNER, `select hospital_set_extended_service('${BIZ}', '${s}', true)`)
    expect(await ok(NURSE, `select hospital_my_access('${BIZ}') -> 'services'`)).toEqual(['inpatient', 'procedures', 'referrals', 'chronic_care'])
    // The original services still default on.
    expect(await ok(DOCTOR, `select hospital_my_access('${BIZ}') -> 'modules'`)).toContain('doctor')
  })
})

describe('admission: request, approval into an inpatient visit, decline', () => {
  it('only a doctor requests, once per patient, from an open non-inpatient visit', async () => {
    expect((await request(NURSE, ada.visit)).error).toMatch(/Only a doctor/)
    expect((await request(RECEPTION, ada.visit)).error).toMatch(/Only a doctor/)
    expect((await request(DOCTOR, ada.visit, { reason: '' })).error).toMatch(/reason for admission is required/)
    expect((await request(DOCTOR, ada.visit, { requested_ward_id: U.wardH2 })).error).toMatch(/active ward of this hospital/)
    const r = (await request(DOCTOR, ada.visit, { urgency: 'urgent', requested_ward_id: U.wardA })).rows[0].r
    expect(r).toMatchObject({ status: 'requested', urgency: 'urgent', requested_ward: 'Ward A', reason: 'Needs IV antibiotics' })
    admAda = r.id
    expect((await request(DOCTOR2(), ada.visit)).error).toMatch(/already has an admission/)
  })

  it('a signed consultation that admits creates the request when the service is on', async () => {
    await owner(`insert into consultations (patient_id, business_id, disposition, primary_diagnosis, assessment, ward, status, signed_at, signed_by_name)
                 values ('${chi.visit}', '${BIZ}', 'Admit', 'Asthma', 'Acute asthma', 'Ward A please', 'completed', now(), 'Dr Dayo')`)
    const a = (await act(null, `select * from hospital_admissions where client_id = '${chi.client}'`)).rows[0]
    expect(a).toMatchObject({ status: 'requested', reason: 'Acute asthma', requested_ward_note: 'Ward A please' })
    expect(a.consultation_id).toBeTruthy()
    admChi = a.id
  })

  it('reception and other nurses cannot decide; the ward lead nurse or a doctor can', async () => {
    expect((await decide(RECEPTION, admAda, 'approve', { ward_unit_id: U.wardA })).error).toMatch(/Only a doctor, the Owner or the ward's lead nurse/)
    expect((await decide(NURSE, admAda, 'approve', { ward_unit_id: U.wardA })).error).toMatch(/Only a doctor, the Owner or the ward's lead nurse/)
    expect((await decide(DOCTOR, admChi, 'approve', {})).error).toMatch(/Choose an active ward/)
    // The ward's lead nurse approves Chi onto Ward A.
    const nurseStaff = await owner(`select id from staff where email = '${NURSE}'`)
    await owner(`insert into hospital_staff_assignments (business_id, staff_id, unit_id, is_lead) values ('${BIZ}', '${nurseStaff}', '${U.wardA}', true)`)
    const c = (await decide(NURSE, admChi, 'approve', { ward_unit_id: U.wardA })).rows[0].r
    expect(c).toMatchObject({ status: 'admitted', ward: 'Ward A', decided_by_name: 'Nkem Nurse' })
  })

  it('approval opens the inpatient visit on the ward and closes the earlier one as admitted to ward', async () => {
    const r = (await decide(DOCTOR, admAda, 'approve', { ward_unit_id: U.wardA, bed_unit_id: U.bedA1 })).rows[0].r
    expect(r).toMatchObject({ status: 'admitted', ward: 'Ward A', bed: 'A1' })
    ipAda = r.encounter_id
    const enc = (await act(null, `select encounter_type, source, status, unit_id, previous_encounter_id, closed_at is null open, reg_no like 'IP-%' ip
                                  from encounters where id = '${ipAda}'`)).rows[0]
    expect(enc).toEqual({ encounter_type: 'inpatient', source: 'admission', status: 'admitted', unit_id: U.wardA, previous_encounter_id: ada.visit, open: true, ip: true })
    const src = (await act(null, `select status, closed_at is not null closed from encounters where id = '${ada.visit}'`)).rows[0]
    expect(src).toEqual({ status: 'admitted_to_ward', closed: true })
    expect((await decide(DOCTOR, admAda, 'decline', { note: 'x' })).error).toMatch(/already been admitted/)
  })

  it('a decline needs a reason and sends a consultation-admitted visit back to the doctor', async () => {
    const adm = await owner(`select id from hospital_admissions where client_id = '${bayo.client}'`)
    expect(adm).toBeUndefined()
    await owner(`update encounters set status = 'admitted' where id = '${bayo.visit}'`)
    const id = (await request(DOCTOR, bayo.visit)).rows[0].r.id
    expect((await decide(DOCTOR, id, 'decline', {})).error).toMatch(/The note is required/)
    expect((await decide(DOCTOR, id, 'decline', { note: 'No beds; manage as outpatient' })).rows[0].r.status).toBe('declined')
    expect(await owner(`select status from encounters where id = '${bayo.visit}'`)).toBe('at_doctor')
  })
})

describe('beds: no double allocation', () => {
  it('a bed is taken once, a patient has one bed, and the bed must be on the ward', async () => {
    const chiAdm = admChi
    expect((await act(RECEPTION, `select hospital_allocate_bed('${chiAdm}', '${U.bedA1}')`)).error).toMatch(/already occupied/)
    expect((await act(RECEPTION, `select hospital_allocate_bed('${chiAdm}', '${U.bedB1}')`)).error).toMatch(/not on the patient's ward/)
    expect((await act(LABTECH, `select hospital_allocate_bed('${chiAdm}', '${U.bedA2}')`)).error).toMatch(/Only reception, nursing or a doctor/)
    await ok(NURSE, `select hospital_set_bed_state('${U.bedA2}', 'cleaning', null)`)
    expect((await act(RECEPTION, `select hospital_allocate_bed('${chiAdm}', '${U.bedA2}')`)).error).toMatch(/not available \(cleaning\)/)
    await ok(NURSE, `select hospital_set_bed_state('${U.bedA2}', 'available', null)`)
    expect((await ok(RECEPTION, `select hospital_allocate_bed('${chiAdm}', '${U.bedA2}')`)).bed).toBe('A2')
    expect((await act(RECEPTION, `select hospital_allocate_bed('${chiAdm}', '${U.bedA3}')`)).error).toMatch(/already has a bed/)
    expect((await act(NURSE, `select hospital_set_bed_state('${U.bedA2}', 'out_of_service', 'Broken rail')`)).error).toMatch(/occupied/)
    expect((await act(NURSE, `select hospital_set_bed_state('${U.bedA3}', 'out_of_service', '')`)).error).toMatch(/note is required/)
  })

  it('the database refuses a second open allocation of a bed even from its owner, and the API cannot write', async () => {
    const e = await act(null, `insert into hospital_bed_allocations (business_id, admission_id, patient_id, bed_unit_id, ward_unit_id, allocated_by_name)
                               select business_id, id, encounter_id, '${U.bedA1}', ward_unit_id, 'x' from hospital_admissions where id = '${admChi}'`)
    expect(e.error).toMatch(/duplicate key|unique/)
    expect((await act(NURSE, `update hospital_bed_allocations set released_at = now() where admission_id = '${admChi}'`)).error).toMatch(/permission denied/)
    expect((await act(NURSE, `insert into hospital_admissions (business_id, client_id, source_encounter_id, reason, requested_by_name) values ('${BIZ}', '${ada.client}', '${ada.visit}', 'x', 'x')`)).error)
      .toMatch(/permission denied/)
    expect((await act(null, `update hospital_bed_allocations set bed_unit_id = '${U.bedA3}' where admission_id = '${admChi}' and released_at is null`)).error)
      .toMatch(/only ever released/)
  })

  it('the bed board shows occupancy; reception sees names, not clinical fields', async () => {
    const b = await ok(RECEPTION, `select hospital_bed_board('${BIZ}')`)
    const wardA = b.wards.find((w) => w.name === 'Ward A')
    expect(wardA.counts).toMatchObject({ total: 3, occupied: 2, available: 1 })
    expect(wardA.beds.find((x) => x.name === 'A1').patient.name).toBe('Ada Inpatient')
    const list = await ok(RECEPTION, `select hospital_inpatients('${BIZ}')`)
    expect(list.admitted.map((a) => a.patient_name).sort()).toEqual(['Ada Inpatient', 'Chi Third'])
    expect(list.admitted[0].reason).toBeUndefined()
    expect((await ok(NURSE, `select hospital_inpatients('${BIZ}')`)).admitted[0].reason).toBeTruthy()
    expect((await act(RECEPTION, `select * from hospital_admissions`)).rows).toEqual([])
  })
})

describe('transfer', () => {
  it('needs a reason, and a condition summary when the ward changes; moves bed, ward and scope together', async () => {
    expect((await act(NURSE, `select hospital_transfer_patient('${admAda}', ${j({ to_ward_unit_id: U.wardB })})`)).error).toMatch(/reason for the transfer is required/)
    expect((await act(NURSE, `select hospital_transfer_patient('${admAda}', ${j({ to_ward_unit_id: U.wardB, reason: 'Isolation' })})`)).error)
      .toMatch(/condition at transfer is required/)
    expect((await act(NURSE, `select hospital_transfer_patient('${admAda}', ${j({ reason: 'x' })})`)).error).toMatch(/another ward or another bed/)
    const r = await ok(NURSE, `select hospital_transfer_patient('${admAda}', ${j({ to_ward_unit_id: U.wardB, to_bed_unit_id: U.bedB1, reason: 'Isolation',
      condition_summary: 'Stable, on IV antibiotics', outstanding_actions: 'Blood culture due' })})`)
    expect(r).toMatchObject({ ward: 'Ward B', bed: 'B1' })
    expect(await owner(`select unit_id from encounters where id = '${ipAda}'`)).toBe(U.wardB)
    const beds = (await act(null, `select bed_unit_id, release_reason from hospital_bed_allocations where admission_id = '${admAda}' order by allocated_at`)).rows
    expect(beds).toEqual([{ bed_unit_id: U.bedA1, release_reason: 'transfer' }, { bed_unit_id: U.bedB1, release_reason: null }])
    const d = await ok(DOCTOR, `select hospital_admission('${admAda}')`)
    expect(d.transfers[0]).toMatchObject({ from_ward: 'Ward A', to_ward: 'Ward B', condition_summary: 'Stable, on IV antibiotics' })
    expect((await ok(RECEPTION, `select hospital_admission('${admAda}')`)).transfers[0].condition_summary).toBeUndefined()
  })

  it('with unit restriction, the scope follows the ward', async () => {
    const nurse2 = await owner(`select id from staff where email = '${NURSE2}'`)
    await owner(`insert into hospital_staff_assignments (business_id, staff_id, unit_id) values ('${BIZ}', '${nurse2}', '${U.wardB}')`)
    await owner(`insert into hospital_facility_settings (business_id, restrict_to_assigned_units) values ('${BIZ}', true)
                 on conflict (business_id) do update set restrict_to_assigned_units = true`)
    try {
      expect((await act(NURSE, `select hospital_admission('${admAda}')`)).error).toMatch(/cannot see this admission/)
      expect((await ok(NURSE2, `select hospital_admission('${admAda}')`)).ward).toBe('Ward B')
      expect((await act(NURSE, `select * from hospital_transfers where admission_id = '${admAda}'`)).rows).toEqual([])
      const board = await ok(NURSE, `select hospital_bed_board('${BIZ}')`)
      expect(board.wards.find((w) => w.name === 'Ward B').beds[0]).toMatchObject({ occupied: true, patient: null })
    } finally {
      await owner(`update hospital_facility_settings set restrict_to_assigned_units = false where business_id = '${BIZ}'`)
    }
  })
})

describe('medication administration: apart from prescribing and dispensing', () => {
  let take, pending, verified, dispensed
  beforeAll(async () => {
    take = await wardRx(ipAda, 'dispensed', 'take_home', 'Paracetamol')
    pending = await wardRx(ipAda, 'pending', 'ward', 'Heparin')
    verified = await wardRx(ipAda, 'verified', 'ward', 'Metronidazole')
    dispensed = await wardRx(ipAda, 'dispensed', 'ward', 'Ceftriaxone')
  })
  const chart = (who, item, d) => act(who, `select hospital_record_administration('${item}', ${j(d)}) r`)

  it('only nursing or a doctor charts, only ward prescriptions the pharmacy has verified', async () => {
    expect((await chart(PHARMACIST, dispensed.item, { outcome: 'given' })).error).toMatch(/Only nursing or a doctor/)
    expect((await chart(RECEPTION, dispensed.item, { outcome: 'given' })).error).toMatch(/Only nursing or a doctor/)
    expect((await chart(NURSE, take.item, { outcome: 'given' })).error).toMatch(/take-home prescription/)
    expect((await chart(NURSE, pending.item, { outcome: 'held', reason: 'x' })).error).toMatch(/pending; a dose is charted once the pharmacy has verified/)
    expect((await chart(NURSE, verified.item, { outcome: 'given' })).error).toMatch(/pharmacy has not supplied/)
    expect((await chart(NURSE, verified.item, { outcome: 'held' })).error).toMatch(/reason is required/)
    expect((await chart(NURSE, verified.item, { outcome: 'not_available', reason: 'Awaiting pharmacy' })).rows[0].r.outcome).toBe('not_available')
    expect((await chart(NURSE, dispensed.item, { outcome: 'given', administered_at: inHours(2) })).error).toMatch(/in the future/)
  })

  it('a scheduled dose is charted given once; a wrong entry is voided with a reason, never changed', async () => {
    const at = new Date(Date.now() - 600000).toISOString()
    const g = (await chart(NURSE, dispensed.item, { outcome: 'given', scheduled_for: at, dose_given: '1 g', route: 'IV' })).rows[0].r
    expect((await chart(NURSE2, dispensed.item, { outcome: 'given', scheduled_for: at })).error).toMatch(/already been charted as given/)
    expect((await act(null, `update medication_administrations set outcome = 'held' where id = '${g.id}'`)).error).toMatch(/cannot be changed/)
    expect((await act(NURSE2, `select hospital_void_administration('${g.id}', 'Wrong patient')`)).error).toMatch(/Only the person who charted this dose/)
    expect((await act(NURSE, `select hospital_void_administration('${g.id}', '')`)).error).toMatch(/reason is required/)
    await ok(NURSE, `select hospital_void_administration('${g.id}', 'Charted against wrong time')`)
    expect((await chart(NURSE, dispensed.item, { outcome: 'given', scheduled_for: at })).error).toBeUndefined()
    const c = await ok(PHARMACIST, `select hospital_medication_chart('${admAda}')`)
    const row = c.items.find((i) => i.medicine_name === 'Ceftriaxone')
    expect(row.administrations.map((a) => a.voided)).toEqual([false, true])
    expect(c.items.map((i) => i.medicine_name)).not.toContain('Paracetamol')
    expect(c.can_chart).toBe(false)
  })

  it('charting changes neither the prescription nor dispensing; the nurse cannot prescribe or dispense', async () => {
    expect(await owner(`select status from prescriptions where id = '${verified.rx}'`)).toBe('verified')
    expect(await owner(`select count(*)::int from dispensing_events where prescription_id = '${verified.rx}'`)).toBe(0)
    expect((await act(NURSE, `select issue_prescription('${ipAda}', ${j([{ medicine_name: 'X', dose: '1' }])})`)).error).toBeTruthy()
    expect((await act(NURSE, `select dispense_prescription_items('${verified.rx}', ${j([{ item_id: verified.item, quantity: 1 }])})`)).error)
      .toMatch(/Only the pharmacy/)
  })
})

describe('discharge and medication reconciliation', () => {
  let summary
  it('discharge is refused without a signed summary; only a doctor writes one', async () => {
    expect((await act(NURSE, `select hospital_discharge_patient('${admAda}', ${j({ destination: 'home' })})`)).error).toMatch(/incomplete: a doctor must sign/)
    expect((await act(NURSE, `select hospital_start_discharge_summary('${admAda}')`)).error).toMatch(/Only a doctor/)
    const s = await ok(DOCTOR, `select hospital_start_discharge_summary('${admAda}')`)
    summary = s.summary
    expect(summary.status).toBe('draft')
    // Every prescription item of the stay that is not rejected or cancelled is there to be decided.
    expect(summary.medications.map((m) => [m.medicine_name, m.source, m.decision]).sort()).toEqual([
      ['Ceftriaxone', 'ward', null], ['Heparin', 'ward', null], ['Metronidazole', 'ward', null], ['Paracetamol', 'take_home', null]])
    expect(summary.problems.join(' ')).toMatch(/Add at least one diagnosis.*Write the discharge instructions.*Decide each medicine/)
    expect((await ok(DOCTOR, `select hospital_start_discharge_summary('${admAda}')`)).summary.id).toBe(summary.id)
  })

  it('signing is refused while anything is missing, including a medicine left out of the reconciliation', async () => {
    const meds = summary.medications.map((m) => ({ ...m, decision: 'continue' }))
    const items = [{ kind: 'diagnosis', role: 'principal', description: 'Community-acquired pneumonia' }]
    await ok(DOCTOR, `select hospital_save_discharge_summary('${summary.id}', ${j({ items, medications: meds.slice(1) })})`)
    let e = (await act(DOCTOR, `select hospital_sign_discharge_summary('${summary.id}')`)).error
    expect(e).toMatch(/incomplete/)
    expect(e).toMatch(/Write the discharge instructions/)
    expect(e).toMatch(/Add the follow-up/)
    expect(e).toMatch(new RegExp(`missing: ${meds[0].medicine_name}`))
    const stop = meds.map((m) => (m.medicine_name === 'Heparin' ? { ...m, decision: 'stop' } : m))
    stop.push({ source: 'pre_admission', medicine_name: 'Amlodipine', dose: '5 mg', decision: 'continue' })
    await ok(DOCTOR, `select hospital_save_discharge_summary('${summary.id}', ${j({ items, medications: stop, instructions: 'Complete oral antibiotics.', follow_up_plan: 'Clinic in 2 weeks' })})`)
    e = (await act(DOCTOR, `select hospital_sign_discharge_summary('${summary.id}')`)).error
    expect(e).toMatch(/reason for each change or stop: Heparin/)
    expect((await act(DOCTOR, `select hospital_save_discharge_summary('${summary.id}', ${j({ medications: [{ source: 'ward', prescription_item_id: '00000000-0000-4000-8000-000000000000', medicine_name: 'X' }] })})`)).error)
      .toMatch(/prescribed during this stay/)
    const fixed = stop.map((m) => (m.medicine_name === 'Heparin' ? { ...m, reason: 'Mobile; no longer needed' } : m))
    await ok(DOCTOR, `select hospital_save_discharge_summary('${summary.id}', ${j({ medications: fixed })})`)
    const signed = await ok(DOCTOR, `select hospital_sign_discharge_summary('${summary.id}')`)
    expect(signed.summary).toMatchObject({ status: 'signed', signed_by_name: 'Dr Dayo' })
    expect(signed.summary.medications).toHaveLength(5)
  })

  it('a signed summary never changes, even for the database owner; corrections are addenda with a reason', async () => {
    expect((await act(null, `update hospital_discharge_summaries set instructions = 'changed' where id = '${summary.id}'`)).error).toMatch(/signed discharge summary cannot be changed/)
    expect((await act(null, `update hospital_discharge_medications set decision = 'stop' where summary_id = '${summary.id}'`)).error).toMatch(/signed discharge summary cannot be changed/)
    expect((await act(null, `delete from hospital_discharge_items where summary_id = '${summary.id}'`)).error).toMatch(/signed discharge summary cannot be changed/)
    expect((await act(null, `delete from hospital_discharge_summaries where id = '${summary.id}'`)).error).toMatch(/cannot be deleted/)
    expect((await act(DOCTOR, `select hospital_save_discharge_summary('${summary.id}', ${j({ instructions: 'x' })})`)).error).toMatch(/add an addendum/)
    expect((await act(DOCTOR, `select hospital_add_discharge_addendum('${summary.id}', 'correction', 'Follow-up in 1 week', null)`)).error).toMatch(/reason for the correction is required/)
    const r = await ok(DOCTOR, `select hospital_add_discharge_addendum('${summary.id}', 'correction', 'Follow-up in 1 week', 'Clinic asked')`)
    expect(r.summary.instructions).toBe('Complete oral antibiotics.')
    expect(r.summary.addenda[0]).toMatchObject({ kind: 'correction', body: 'Follow-up in 1 week' })
  })

  it('a procedure in progress blocks discharge; then discharge releases the bed and closes the visit', async () => {
    await owner(`insert into hospital_procedures (business_id, client_id, patient_id, name, indication, status, requested_by_name, started_at, scheduled_start)
                 values ('${BIZ}', '${ada.client}', '${ipAda}', 'Chest drain', 'Effusion', 'in_progress', 'x', now(), now())`)
    expect((await act(NURSE2, `select hospital_discharge_patient('${admAda}', ${j({ destination: 'home' })})`)).error).toMatch(/procedure is still in progress/)
    await owner(`update hospital_procedures set status = 'cancelled', cancel_reason = 'Not needed' where patient_id = '${ipAda}' and status = 'in_progress'`)
    expect((await act(NURSE2, `select hospital_discharge_patient('${admAda}', ${j({ destination: 'mars' })})`)).error).toMatch(/Say where the patient is going/)
    const r = await ok(NURSE2, `select hospital_discharge_patient('${admAda}', ${j({ destination: 'home', note: 'With family' })})`)
    expect(r).toMatchObject({ status: 'discharged', discharge_destination: 'home', bed: null })
    expect((await act(null, `select status, closed_at is not null closed from encounters where id = '${ipAda}'`)).rows[0]).toEqual({ status: 'discharged', closed: true })
    expect(await owner(`select release_reason from hospital_bed_allocations where admission_id = '${admAda}' and bed_unit_id = '${U.bedB1}'`)).toBe('discharge')
    expect((await act(NURSE, `select hospital_record_administration('${(await owner(`select id from prescription_items where medicine_name = 'Ceftriaxone' limit 1`))}', ${j({ outcome: 'given' })})`)).error)
      .toMatch(/admitted patient/)
  })
})

describe('procedures: request, schedule, assessment, consent, note, observations', () => {
  let proc
  const p = (who, fn, args) => act(who, `select ${fn}('${proc}', ${args}) r`)
  it('runs the whole lifecycle with its checks', async () => {
    expect((await act(NURSE, `select hospital_request_procedure('${chi.visit}', ${j({ name: 'Bronchoscopy', indication: 'x' })})`)).error).toMatch(/Only a doctor/)
    const ip = await owner(`select encounter_id from hospital_admissions where id = '${admChi}'`)
    proc = (await ok(DOCTOR, `select hospital_request_procedure('${ip}', ${j({ name: 'Bronchoscopy', indication: 'Persistent collapse', urgency: 'urgent', unit_id: U.theatre })})`)).id
    const docStaff = await owner(`select id from staff where email = '${DOCTOR}'`)
    const nurseStaff = await owner(`select id from staff where email = '${NURSE}'`)
    expect((await p(RECEPTION, 'hospital_schedule_procedure', j({ starts_at: inHours(2), performer_staff_id: nurseStaff }))).error).toMatch(/Choose a doctor/)
    await ok(RECEPTION, `select hospital_schedule_procedure('${proc}', ${j({ starts_at: inHours(2), duration_minutes: 60, performer_staff_id: docStaff })})`)
    // Another procedure for the same performer at an overlapping time is refused.
    const other = (await ok(DOCTOR, `select hospital_request_procedure('${ip}', ${j({ name: 'Line insertion', indication: 'Access' })})`)).id
    expect((await act(RECEPTION, `select hospital_schedule_procedure('${other}', ${j({ starts_at: inHours(2.5), performer_staff_id: docStaff })})`)).error)
      .toMatch(/already has a procedure at that time/)
    expect((await p(RECEPTION, 'hospital_schedule_procedure', j({ starts_at: inHours(3), performer_staff_id: docStaff }))).error).toMatch(/reason for moving it is required/)
    expect((await p(RECEPTION, 'hospital_schedule_procedure', j({ starts_at: inHours(3), performer_staff_id: docStaff, reason: 'Theatre delay' }))).rows[0].r.reschedule_count).toBe(1)

    expect((await p(DOCTOR, 'hospital_start_procedure', `'{}'`)).error).toMatch(/assessment first/)
    await ok(NURSE, `select hospital_assess_procedure('${proc}', ${j({ fit_to_proceed: false, summary: 'Wheezy' })})`)
    expect((await p(DOCTOR, 'hospital_start_procedure', `'{}'`)).error).toMatch(/not fit to proceed/)
    expect((await p(NURSE, 'hospital_assess_procedure', j({ fit_to_proceed: true, summary: 'Settled', answers: { fasted: true } }))).error).toMatch(/no approved checklist/)
    await ok(NURSE, `select hospital_assess_procedure('${proc}', ${j({ fit_to_proceed: true, summary: 'Settled after nebuliser' })})`)
    expect((await p(DOCTOR, 'hospital_start_procedure', `'{}'`)).error).toMatch(/consent first/)
    expect((await p(NURSE, 'hospital_record_procedure_consent', j({ given_by: 'patient', method: 'written', risks_discussed: 'Bleeding' }))).error).toMatch(/Only a doctor/)
    expect((await p(DOCTOR, 'hospital_record_procedure_consent', j({ given_by: 'guardian', method: 'written', risks_discussed: 'Bleeding' }))).error)
      .toMatch(/name of who gave consent is required/)
    const k = (await p(DOCTOR, 'hospital_record_procedure_consent', j({ given_by: 'patient', method: 'written', risks_discussed: 'Bleeding, infection', document_ref: 'CF-12' }))).rows[0].r
    expect(k.consent_in_force).toBe(true)
    expect((await p(NURSE, 'hospital_record_procedure_observations', j({ items: [{ code: 'spo2', label: 'SpO2', value: '95' }] }))).error).toMatch(/once the procedure has started/)
    expect((await p(DOCTOR, 'hospital_start_procedure', `'{}'`)).rows[0].r.status).toBe('in_progress')
    await ok(NURSE, `select hospital_record_procedure_observations('${proc}', ${j({ items: [{ code: 'spo2', label: 'SpO2', value: '95', unit: '%' }, { code: 'pulse', label: 'Pulse', value: '88' }] })})`)
    expect((await p(DOCTOR, 'hospital_complete_procedure', j({ note_body: '' }))).error).toMatch(/procedure note is required/)
    const done = (await p(DOCTOR, 'hospital_complete_procedure', j({ note_body: 'Airways inspected; mucus plug removed.', outcome: 'Lobe re-expanded' }))).rows[0].r
    expect(done).toMatchObject({ status: 'completed', outcome: 'Lobe re-expanded' })
    expect(done.note).toMatchObject({ body: 'Airways inspected; mucus plug removed.', signed_by_name: 'Dr Dayo' })
    expect(await owner(`select status from clinical_documents where id = '${done.note_document_id}'`)).toBe('signed')
    expect(done.observations).toHaveLength(2)
    expect(done.events.map((x) => x.event)).toEqual(['requested', 'scheduled', 'rescheduled', 'assessed', 'assessed', 'consented', 'started', 'observed', 'completed'])
    expect((await p(DOCTOR, 'hospital_cancel_procedure', `'too late'`)).error).toMatch(/already completed/)
    expect((await act(null, `update hospital_procedure_events set note = 'x'`)).error).toMatch(/cannot be changed/)
    // Reception sees the schedule but not the clinical parts.
    const list = await ok(RECEPTION, `select hospital_procedures_list('${BIZ}', '{"status":"completed"}')`)
    expect(list[0].name).toBe('Bronchoscopy')
    expect(list[0].indication).toBeUndefined()
    expect((await act(RECEPTION, `select * from hospital_procedures`)).rows).toEqual([])
  })

  it('a consent exception is written and recorded; a configured checklist is enforced', async () => {
    const ip = await owner(`select encounter_id from hospital_admissions where id = '${admChi}'`)
    const docStaff = await owner(`select id from staff where email = '${DOCTOR}'`)
    await ok(OWNER, `select hospital_config_create_draft('${BIZ}', 'form', 'procedure_checklist', ${j({ items: [{ code: 'fasted', label: 'Fasted', kind: 'yes_no', required: true }] })}, 'test')`)
    await ok(ADMIN_H, `select hospital_config_transition((select id from hospital_config_versions where config_key = 'procedure_checklist' and status = 'draft'), 'approve')`)
    await ok(ADMIN_H, `select hospital_config_transition((select id from hospital_config_versions where config_key = 'procedure_checklist' and status = 'approved'), 'activate')`)
    const id = (await ok(DOCTOR, `select hospital_request_procedure('${ip}', ${j({ name: 'Cannula', indication: 'Access', urgency: 'emergency' })})`)).id
    await ok(DOCTOR, `select hospital_schedule_procedure('${id}', ${j({ starts_at: inHours(6), performer_staff_id: docStaff })})`)
    expect((await act(NURSE, `select hospital_assess_procedure('${id}', ${j({ fit_to_proceed: true, summary: 'ok' })})`)).error).toMatch(/Answer the checklist item "Fasted"/)
    expect((await act(NURSE, `select hospital_assess_procedure('${id}', ${j({ fit_to_proceed: true, summary: 'ok', answers: { fasted: 'yes' } })})`)).error).toMatch(/answer yes or no/)
    await ok(NURSE, `select hospital_assess_procedure('${id}', ${j({ fit_to_proceed: true, summary: 'ok', answers: { fasted: true } })})`)
    const r = await ok(DOCTOR, `select hospital_start_procedure('${id}', ${j({ consent_exception_reason: 'Unconscious, no relative present' })})`)
    expect(r).toMatchObject({ status: 'in_progress', consent_exception_reason: 'Unconscious, no relative present' })
    expect(r.events.at(-1).note).toMatch(/Started without recorded consent/)
    expect(await owner(`select count(*)::int from hospital_audit_events where event = 'start' and subject_type = 'procedure' and subject_id = '${id}'`)).toBe(1)
  })
})

describe('referrals: reason, summary, destination, urgency, status, acknowledgement, outcome', () => {
  it('internal referral: the destination unit answers; the lifecycle moves only forward', async () => {
    const ip = await owner(`select encounter_id from hospital_admissions where id = '${admChi}'`)
    expect((await act(DOCTOR, `select hospital_create_referral('${ip}', ${j({ destination_kind: 'internal', destination_unit_id: U.cardio, reason: 'Murmur' })})`)).error)
      .toMatch(/clinical summary is required/)
    const r = await ok(DOCTOR, `select hospital_create_referral('${ip}', ${j({ destination_kind: 'internal', destination_unit_id: U.cardio, reason: 'New murmur',
      clinical_summary: 'Asthma admission; systolic murmur', urgency: 'urgent' })})`)
    expect(r).toMatchObject({ status: 'sent', destination: 'Cardiology', urgency: 'urgent' })
    expect((await act(DOCTOR, `select hospital_referral_action('${r.id}', 'complete', 'x')`)).error).toMatch(/it cannot be completed/)
    // With unit restriction, only a doctor assigned to Cardiology answers.
    const doc2 = await owner(`select id from staff where email = '${DOC2}'`)
    await owner(`insert into hospital_staff_assignments (business_id, staff_id, unit_id) values ('${BIZ}', '${doc2}', '${U.cardio}')`)
    await owner(`update hospital_facility_settings set restrict_to_assigned_units = true where business_id = '${BIZ}'`)
    try {
      expect((await act(DOCTOR, `select hospital_referral_action('${r.id}', 'acknowledge', null)`)).error).toMatch(/receiving unit/)
      expect((await ok(DOC2, `select hospital_referral_action('${r.id}', 'acknowledge', 'Seen the request')`)).status).toBe('acknowledged')
      expect((await act(DOC2, `select hospital_referral_action('${r.id}', 'decline', '')`)).error).toMatch(/reason is required/)
      expect((await ok(DOC2, `select hospital_referral_action('${r.id}', 'accept', 'Will review today')`)).status).toBe('accepted')
      expect((await act(DOC2, `select hospital_referral_action('${r.id}', 'complete', '')`)).error).toMatch(/outcome is required/)
      const c = await ok(DOC2, `select hospital_referral_action('${r.id}', 'complete', 'Innocent flow murmur; no follow-up')`)
      expect(c).toMatchObject({ status: 'completed', outcome: 'Innocent flow murmur; no follow-up' })
      expect(c.events.map((e) => e.event)).toEqual(['sent', 'acknowledged', 'accepted', 'completed'])
      const inbox = await ok(DOC2, `select hospital_referrals_list('${BIZ}', '{"box":"incoming"}')`)
      expect(inbox.map((x) => x.id)).toContain(r.id)
    } finally {
      await owner(`update hospital_facility_settings set restrict_to_assigned_units = false where business_id = '${BIZ}'`)
    }
    expect((await act(DOCTOR, `select hospital_referral_action('${r.id}', 'cancel', 'x')`)).error).toMatch(/completed; it cannot be cancelled/)
    expect((await act(null, `update hospital_referrals set reason = 'x' where id = '${r.id}'`)).error).toMatch(/cannot be changed/)
  })

  it('a referring consultation creates an external referral; reception records the reply without seeing clinical detail', async () => {
    const dee = await patient('Dee Referred', '08011100004')
    await owner(`insert into consultations (patient_id, business_id, disposition, referral_dest, referral_reason, assessment, status, signed_at, signed_by_name)
                 values ('${dee.visit}', '${BIZ}', 'Refer to Specialist', 'City Teaching Hospital', 'Renal review', 'Rising creatinine', 'completed', now(), 'Dr Dayo')`)
    const id = await owner(`select id from hospital_referrals where patient_id = '${dee.visit}'`)
    const list = await ok(RECEPTION, `select hospital_referrals_list('${BIZ}', '{"box":"outgoing"}')`)
    const mine = list.find((x) => x.id === id)
    expect(mine).toMatchObject({ destination: 'City Teaching Hospital', status: 'sent', from_consultation: true })
    expect(mine.reason).toBeUndefined()
    expect((await ok(RECEPTION, `select hospital_referral_action('${id}', 'acknowledge', 'Phoned')`)).status).toBe('acknowledged')
    expect((await act(RECEPTION, `select hospital_referral_action('${id}', 'decline', 'Not their area')`)).rows).toBeTruthy()
    expect(await owner(`select status from hospital_referrals where id = '${id}'`)).toBe('declined')
    expect((await act(RECEPTION, `select * from hospital_referrals`)).rows).toEqual([])
    expect((await act(PHARMACIST, `select hospital_referrals_list('${BIZ}', '{}')`)).error).toMatch(/Only reception or a doctor/)
  })
})

describe('chronic disease registers: configurable, with gaps and recalls', () => {
  let enrol
  const REG = { name: 'Hypertension', review_interval_days: 90, measures: [{ code: 'bp', label: 'Blood pressure', unit: 'mmHg', interval_days: 30 }, { code: 'weight', label: 'Weight', unit: 'kg' }],
    education: [{ code: 'salt', label: 'Salt reduction' }] }
  it('a register is approved configuration; its shape is checked, its content is the hospital\'s', async () => {
    expect((await act(OWNER, `select hospital_config_create_draft('${BIZ}', 'template', 'register.bad', ${j({ name: 'Bad', measures: [{ code: 'BP', label: 'x' }] })}, 't')`)).error).toBeUndefined()
    expect((await act(ADMIN_H, `select hospital_config_transition((select id from hospital_config_versions where config_key = 'register.bad'), 'approve')`)).error)
      .toMatch(/code \(a-z, 0-9, _\)/)
    // A blank example (no intervals) is valid and reports nothing as a gap.
    await ok(OWNER, `select hospital_config_create_draft('${BIZ}', 'template', 'register.hypertension', ${j(REG)}, 't')`)
    await ok(ADMIN_H, `select hospital_config_transition((select id from hospital_config_versions where config_key = 'register.hypertension' and status = 'draft'), 'approve')`)
    await ok(ADMIN_H, `select hospital_config_transition((select id from hospital_config_versions where config_key = 'register.hypertension' and status = 'approved'), 'activate')`)
    expect((await ok(RECEPTION, `select hospital_registers('${BIZ}')`))[0]).toMatchObject({ key: 'register.hypertension', name: 'Hypertension' })
  })

  it('enrolment, entries, gaps and recalls', async () => {
    expect((await act(RECEPTION, `select hospital_register_enrol('${BIZ}', '${bayo.client}', 'register.hypertension', '{}')`)).error).toMatch(/Only nursing or a doctor/)
    expect((await act(DOCTOR, `select hospital_register_enrol('${BIZ}', '${bayo.client}', 'register.diabetes', '{}')`)).error).toMatch(/active register/)
    const p = await ok(DOCTOR, `select hospital_register_enrol('${BIZ}', '${bayo.client}', 'register.hypertension', ${j({ unit_id: U.medicine })})`)
    enrol = p.enrolments[0]
    // Never reviewed or measured: review, blood pressure and education are due; weight has no interval, so never a gap.
    expect(enrol.gaps.map((g) => g.item_label).sort()).toEqual(['Blood pressure', 'Review', 'Salt reduction'])
    expect((await act(DOCTOR, `select hospital_register_enrol('${BIZ}', '${bayo.client}', 'register.hypertension', '{}')`)).error).toMatch(/already on this register/)
    const gaps = await ok(RECEPTION, `select hospital_register_gaps('${BIZ}', null)`)
    expect(gaps).toHaveLength(3)
    expect(JSON.stringify(gaps)).not.toMatch(/mmHg|value/)
    expect((await ok(RECEPTION, `select hospital_create_recalls('${BIZ}', null)`)).created).toBe(3)
    expect((await ok(RECEPTION, `select hospital_create_recalls('${BIZ}', null)`)).created).toBe(0)
    expect((await act(RECEPTION, `select hospital_register_patient('${BIZ}', '${bayo.client}')`)).error).toMatch(/Only nursing or a doctor/)
    expect((await act(NURSE, `select hospital_register_record('${enrol.id}', ${j({ kind: 'measure', item_code: 'hba1c', value: '7' })})`)).error).toMatch(/not an item of this register/)
    expect((await act(NURSE, `select hospital_register_record('${enrol.id}', ${j({ kind: 'measure', item_code: 'bp' })})`)).error).toMatch(/value is required/)
    const after = await ok(NURSE, `select hospital_register_record('${enrol.id}', ${j({ kind: 'measure', item_code: 'bp', value: '150/95' })})`)
    expect(after.enrolments[0].gaps.map((g) => g.item_label).sort()).toEqual(['Review', 'Salt reduction'])
    const recalls = await ok(RECEPTION, `select hospital_recalls_list('${BIZ}', 'all')`)
    expect(recalls.find((r) => r.item_label === 'Blood pressure').status).toBe('done')
    const review = recalls.find((r) => r.item_label === 'Review')
    expect((await act(RECEPTION, `select hospital_recall_action('${review.id}', 'cancel', '{}')`)).error).toMatch(/reason is required/)
    expect((await act(RECEPTION, `select hospital_recall_action('${review.id}', 'book', '{}')`)).error).toMatch(/upcoming appointment/)
    expect((await ok(RECEPTION, `select hospital_recall_action('${review.id}', 'cancel', ${j({ note: 'Moved away' })})`)).status).toBe('cancelled')
    // A wrong entry is voided, so the gap returns.
    const entry = after.enrolments[0].entries[0]
    await ok(DOCTOR, `select hospital_register_void_entry('${entry.id}', 'Wrong patient')`)
    const again = await ok(DOCTOR, `select hospital_register_patient('${BIZ}', '${bayo.client}')`)
    expect(again.enrolments[0].gaps.map((g) => g.item_label)).toContain('Blood pressure')
    expect((await act(null, `update hospital_register_entries set value = '120/80' where id = '${entry.id}'`)).error).toMatch(/cannot be changed/)
    expect((await act(DOCTOR, `select hospital_register_end('${enrol.id}', '')`)).error).toMatch(/reason is required/)
  })
})

describe('unauthorized access and tenant / facility isolation', () => {
  it('another hospital, anon and non-clinical members see and do nothing', async () => {
    for (const t of ['hospital_admissions', 'hospital_bed_allocations', 'hospital_transfers', 'hospital_discharge_summaries', 'hospital_discharge_medications',
      'hospital_procedures', 'hospital_referrals', 'hospital_register_enrolments', 'hospital_register_entries', 'hospital_recalls', 'medication_administration_voids']) {
      const r1 = await act(DOC_H2, `select count(*)::int n from ${t}`); if (r1.error) throw new Error(t + ': ' + r1.error); expect(r1.rows[0].n).toBe(0)
      const r2 = await act(STRANGER, `select count(*)::int n from ${t}`); if (r2.error) throw new Error(t + ': ' + r2.error); expect(r2.rows[0].n).toBe(0)
    }
    expect((await act(DOC_H2, `select hospital_inpatients('${BIZ}')`)).error).toMatch(/Only reception, nursing or a doctor/)
    expect((await act(DOC_H2, `select hospital_admission('${admChi}')`)).error).toMatch(/cannot see this admission/)
    expect((await act(DOC_H2, `select hospital_bed_board('${BIZ}')`)).error).toMatch(/Only reception, nursing, a doctor or a configurer/)
    expect((await act(DOC_H2, `select hospital_transfer_patient('${admChi}', ${j({ to_ward_unit_id: U.wardH2, reason: 'x', condition_summary: 'x' })})`)).error)
      .toMatch(/Only reception, nursing or a doctor/)
    // A ward of another hospital cannot be used even by this hospital's staff.
    expect((await act(NURSE, `select hospital_transfer_patient('${admChi}', ${j({ to_ward_unit_id: U.wardH2, reason: 'x', condition_summary: 'x' })})`)).error)
      .toMatch(/active ward of this hospital/)
    expect((await act(DOC_H2, `select hospital_register_gaps('${BIZ}', null)`)).error).toMatch(/Only reception, nursing or a doctor/)
    expect((await act(DOC_H2, `select hospital_set_bed_state('${U.bedA3}', 'cleaning', null)`)).error).toMatch(/Only reception, nursing/)
    expect((await act(null, `select 1`)).error).toBeUndefined()
    // Anon: no execute on the functions, no rows.
    await db.exec('begin')
    try {
      await db.exec('set local role anon')
      await expect(db.query(`select hospital_inpatients('${BIZ}')`)).rejects.toThrow(/permission denied/)
    } finally { await db.exec('rollback') }
    // The lab technician has no part in any of it.
    expect((await act(LABTECH, `select hospital_procedures_list('${BIZ}', '{}')`)).error).toMatch(/Only reception, nursing or a doctor/)
    expect((await act(LABTECH, `select hospital_registers('${BIZ}')`)).error).toMatch(/Only reception, nursing or a doctor/)
    // Turning inpatient off is refused while patients are admitted.
    expect((await act(OWNER, `select hospital_set_extended_service('${BIZ}', 'inpatient', false)`)).error).toMatch(/while patients are admitted/)
  })

  it('a visit closed as admitted to ward gets no post-consultation message from the continuity job', async () => {
    const src = (await owner(`select prosrc from pg_proc where proname = 'hospital_job_generate'`))
    expect(src).toMatch(/'admitted', 'admitted_to_ward'\)/)
  })
})

function DOCTOR2() { return DOC2 }
