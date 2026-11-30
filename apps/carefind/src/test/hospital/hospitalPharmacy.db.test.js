// @vitest-environment node
// carehub_20270214_hospital_pharmacy (Hospital Model: prescription and hospital pharmacy) on PGlite, after the earlier
// hospital migrations, with the live stock ledger (apply_stock_change). Every case runs as a real signed-in role inside a
// rolled-back transaction. docs/architecture/Hospital-Pharmacy.md
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createHospitalDb, BIZ, OWNER, STRANGER, RECEPTION, NURSE, DOCTOR, PHARMACIST, PT, USERS, PRODUCT } from './hospitalFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const HOSP2 = 'e1000000-0000-4000-8000-000000000001'
const BRANCH = 'e2000000-0000-4000-8000-000000000001'
const DOCTOR2 = 'doctor@hosp2.ng', PHARM2 = 'pharm@hosp2.ng', BRANCH_PHARM = 'pharm@branch.ng'
const IDS = {
  ...USERS,
  [DOCTOR2]: '30000000-0000-4000-8000-000000000002', [PHARM2]: '30000000-0000-4000-8000-000000000007', [BRANCH_PHARM]: '30000000-0000-4000-8000-000000000008',
}
const BATCH = 'd2000000-0000-4000-8000-000000000001'
const LEGACY_RX = 'c4000000-0000-4000-8000-000000000001' // seeded: medicines [{ name: 'Artemether' }]

let db
beforeAll(async () => {
  db = await createHospitalDb({ upTo: 'pharmacyTightened' })
  await db.exec(`
    insert into businesses (id, name, email, owner_name, business_type) values ('${HOSP2}', 'Hosp Two', 'owner@hosp2.ng', 'Owen', 'hospital');
    insert into businesses (id, name, email, owner_name, business_type, parent_business_id) values ('${BRANCH}', 'Hosp Branch', null, 'Branch', 'hospital', '${BIZ}');
    insert into staff (business_id, full_name, email, role) values
      ('${HOSP2}', 'Dr Two', '${DOCTOR2}', 'Doctor'), ('${HOSP2}', 'Pat Two', '${PHARM2}', 'Pharmacist'), ('${BRANCH}', 'Branch Pharm', '${BRANCH_PHARM}', 'Pharmacist');
  `)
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
const j = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'`
const CONSULT = { presenting_complaint: 'Fever', primary_diagnosis: 'Malaria', management_plan: 'Treat', disposition: 'Discharge' }
const LINES = [
  { product_id: PRODUCT(1), name: 'Artemether-Lumefantrine', strength: '20/120mg', dosage_form: 'Tablet', dose: '4 tablets', route: 'Oral', frequency: 'Twice daily', duration: '3 days', quantity: 24, instructions: 'After food' },
  { product_id: PRODUCT(2), name: 'Paracetamol', strength: '500mg', dosage_form: 'Tablet', dose: '2 tablets', route: 'Oral', frequency: 'Three times daily', duration: '3 days', quantity: 10 },
  { name: 'Oral rehydration salts', dosage_form: 'Sachet', dose: '1 sachet', route: 'Oral', frequency: 'After each stool', quantity: 4 },
]
const prescribe = (lines = LINES, c = CONSULT) => [DOCTOR, `select complete_hospital_consultation('${PT(1)}', ${j(c)}, ${j(lines)}, '{}', '[]') ->> 'prescription_id' rx`]
const RX = `(select id from prescriptions where patient_id = '${PT(1)}' and id <> '${LEGACY_RX}' order by created_at desc limit 1)`
const ITEM = (line) => `(select id from prescription_items where prescription_id = ${RX} and line_no = ${line})`
const review = (action, note = null) => `select review_prescription(${RX}, '${action}', ${note == null ? 'null' : `'${note}'`}) ->> 'status' s`
const dispense = (lines) => `select dispense_prescription_items(${RX}, ${lines}) d`
const line = (n, o) => `jsonb_build_object('item_id', ${ITEM(n)}) || ${j(o)}::jsonb`
const arr = (...xs) => `jsonb_build_array(${xs.join(', ')})`
const stockOf = (n) => `(select stock from products where id = '${PRODUCT(n)}')`

describe('traceable workflow: patient → encounter → prescriber → prescription → pharmacy → dispensing event', () => {
  it('prescribed, verified, dispensed in part from stock, the rest unavailable; every step kept and traceable', async () => {
    const r = await steps([
      prescribe(),
      [PHARMACIST, `select status, items, items_open, patient_name, prescriber from hospital_pharmacy_queue('${BIZ}') where prescription_id = ${RX}`],
      [PHARMACIST, dispense(arr(line(1, { quantity: 24 })))],
      [PHARMACIST, review('verify')],
      [PHARMACIST, dispense(arr(line(1, { quantity: 24 }), line(2, { quantity: 10 })))],
      [PHARMACIST, dispense(arr(line(1, { quantity: 24 }), line(2, { quantity: 5 })))],
      [null, `select ${stockOf(1)} a, ${stockOf(2)} p, (select status from prescriptions where id = ${RX}) s`],
      [PHARMACIST, dispense(arr(line(3, { unavailable: true })))],
      [PHARMACIST, dispense(arr(line(3, { unavailable: true, reason: 'Out of stock; patient to buy outside' }), line(2, { unavailable: true, reason: 'Only 5 in stock' })))],
      [PHARMACIST, dispense(arr(line(1, { quantity: 1 })))],
      [null, `select status, dispensed_by, closed_at is not null closed from prescriptions where id = ${RX}`],
      [null, `select movement_type, quantity, qty_before, qty_after, source_type, source_id = ${RX}::text src, actor_id = '${USERS[PHARMACIST]}' who,
                     idempotency_key like 'dispense:%' keyed from stock_movements where movement_type = 'dispense' order by quantity`],
      [DOCTOR, `select d -> 'patient' ->> 'full_name' patient, d -> 'encounter' ->> 'reg_no' reg, d -> 'prescription' ->> 'prescriber' prescriber,
                       d -> 'prescription' ->> 'consultation_id' is not null consult, d -> 'reviews' -> 0 ->> 'by_name' reviewer,
                       jsonb_array_length(d -> 'dispensing') events,
                       (select e -> 'movement' ->> 'qty_after' from jsonb_array_elements(d -> 'dispensing') e
                         where e ->> 'medicine_name' like 'Artemether%' and e ->> 'kind' = 'dispensed') after,
                       d -> 'items' -> 1 ->> 'dispensed' para_dispensed, d -> 'items' -> 1 ->> 'unavailable' para_unavail
                  from hospital_prescription_detail(${RX}) d`],
      [null, `select string_agg(event || ':' || coalesce(detail ->> 'op', '-'), ',' order by id) from hospital_audit_events where subject_type = 'prescription'`],
      [null, `select status from encounters where id = '${PT(1)}'`],
    ])
    expect(r[0].error).toBeUndefined()
    expect(r[1].rows).toEqual([{ status: 'pending', items: 3, items_open: 3, patient_name: 'Ada Obi', prescriber: 'Dr Dayo' }])
    expect(r[2].error).toMatch(/dispensed once a pharmacist has verified it/)
    expect(r[3].rows).toEqual([{ s: 'verified' }])
    expect(r[4].error).toMatch(/Only 5 of Paracetamol 500mg tablets in stock/)
    expect(r[5].rows[0].d).toMatchObject({ status: 'partially_dispensed' })
    expect(r[6].rows).toEqual([{ a: 6, p: 0, s: 'partially_dispensed' }])
    expect(r[7].error).toMatch(/Enter why Oral rehydration salts cannot be supplied/)
    expect(r[8].rows[0].d).toMatchObject({ status: 'dispensed' })
    expect(r[9].error).toMatch(/not dispensed once a pharmacist|is dispensed/)
    expect(r[10].rows).toEqual([{ status: 'dispensed', dispensed_by: 'Phebe Pharm', closed: true }])
    expect(r[11].rows).toEqual([
      { movement_type: 'dispense', quantity: -24, qty_before: 30, qty_after: 6, source_type: 'hospital_dispense', src: true, who: true, keyed: true },
      { movement_type: 'dispense', quantity: -5, qty_before: 5, qty_after: 0, source_type: 'hospital_dispense', src: true, who: true, keyed: true },
    ].sort((a, b) => a.quantity - b.quantity))
    expect(r[12].rows).toEqual([{ patient: 'Ada Obi', reg: 'REG-1', prescriber: 'Dr Dayo', consult: true, reviewer: 'Phebe Pharm', events: 4, after: '6',
      para_dispensed: '5', para_unavail: 'true' }])
    expect(r[13].rows[0].string_agg).toBe('sign:prescribe,approve:verified,release:dispense,release:dispense,view:-')
    expect(r[14].rows).toEqual([{ status: 'at_pharmacy' }]) // the seeded lab and imaging requests are still open
  })

  it('a batch-tracked product is dispensed from a named batch; another hospital\'s product is not in stock here', async () => {
    const r = await steps([
      prescribe([{ product_id: PRODUCT(3), name: 'Amoxicillin', dose: '500mg', frequency: 'Three times daily', quantity: 15 }]),
      [PHARMACIST, review('verify')],
      [PHARMACIST, dispense(arr(line(1, { quantity: 15 })))],
      [PHARMACIST, dispense(arr(line(1, { quantity: 15, product_id: PRODUCT(9) })))],
      [PHARMACIST, dispense(arr(line(1, { quantity: 15, batch_id: BATCH })))],
      [null, `select (select quantity from stock_batches where id = '${BATCH}') b, ${stockOf(3)} s, (select batch_id = '${BATCH}' from dispensing_events) named`],
    ])
    expect(r[2].error).toMatch(/Choose the batch of Amoxicillin 500mg capsules/)
    expect(r[3].error).toMatch(/not in this hospital's stock/)
    expect(r[4].error).toBeUndefined()
    expect(r[5].rows).toEqual([{ b: 25, s: 25, named: true }])
  })

  it('the patient\'s medication record and timeline show what was prescribed and dispensed; a ward prescription is marked', async () => {
    const r = await steps([
      prescribe(LINES.slice(0, 1)),
      [PHARMACIST, review('verify')],
      [PHARMACIST, dispense(arr(line(1, { quantity: 10 })))],
      [DOCTOR, `select m ->> 'medicine_name' med, m ->> 'quantity' q, m ->> 'dispensed' d, m ->> 'outstanding' o, m ->> 'prescriber' by
                  from jsonb_array_elements(hospital_patient_medications((select client_id from encounters where id = '${PT(1)}'))) m where m ->> 'strength' = '20/120mg'`],
      [DOCTOR, `select title from hospital_patient_timeline((select client_id from encounters where id = '${PT(1)}')) where kind = 'dispense'`],
      [NURSE, `select hospital_patient_medications((select client_id from encounters where id = '${PT(2)}'))`],
      [null, `update encounters set status = 'at_doctor' where id = '${PT(2)}'`],
      [DOCTOR, `select complete_hospital_consultation('${PT(2)}', ${j({ ...CONSULT, disposition: 'Admit', ward: 'Ward A' })}, ${j(LINES.slice(1, 2))}, '{}', '[]') ->> 'status' s`],
      [null, `select setting from prescriptions where patient_id = '${PT(2)}'`],
    ])
    expect(r[3].rows).toEqual([{ med: 'Artemether-Lumefantrine', q: '24', d: '10', o: '14', by: 'Dr Dayo' }])
    expect(r[4].rows).toEqual([{ title: 'Dispensed: Artemether-Lumefantrine × 10' }])
    expect(r[5].error).toMatch(/do not have access to this patient's medicines/)
    expect(r[7].rows).toEqual([{ s: 'admitted' }])
    expect(r[8].rows).toEqual([{ setting: 'ward' }])
  })
})

describe('clarification, rejection, cancellation and replacement', () => {
  it('the pharmacist asks; only a doctor answers; it goes back for review', async () => {
    const r = await steps([
      prescribe(),
      [PHARMACIST, review('clarify')],
      [PHARMACIST, review('clarify', 'Confirm the paracetamol dose for a 50kg patient')],
      [PHARMACIST, dispense(arr(line(1, { quantity: 1 })))],
      [DOCTOR, `select status, note, noted_by, mine from hospital_prescription_queries('${BIZ}')`],
      [NURSE, `select respond_prescription_review(${RX}, 'answer', 'x')`],
      [PHARMACIST, `select respond_prescription_review(${RX}, 'answer', 'x')`],
      [DOCTOR, `select respond_prescription_review(${RX}, 'answer', '') `],
      [DOCTOR, `select respond_prescription_review(${RX}, 'answer', 'Dose confirmed') ->> 'status' s`],
      [PHARMACIST, review('verify')],
      [null, `select string_agg(action || ':' || by_name, ',' order by created_at) from prescription_reviews where prescription_id = ${RX}`],
    ])
    expect(r[1].error).toMatch(/the question for the prescriber/)
    expect(r[2].rows).toEqual([{ s: 'clarification_requested' }])
    expect(r[3].error).toMatch(/verified/)
    expect(r[4].rows).toEqual([{ status: 'clarification_requested', note: 'Confirm the paracetamol dose for a 50kg patient', noted_by: 'Phebe Pharm', mine: true }])
    expect(r[5].error).toMatch(/Only a doctor/)
    expect(r[6].error).toMatch(/Only a doctor/)
    expect(r[7].error).toMatch(/Enter the answer/)
    expect(r[8].rows).toEqual([{ s: 'pending' }])
    expect(r[9].rows).toEqual([{ s: 'verified' }])
    expect(r[10].rows[0].string_agg).toBe('clarification_requested:Phebe Pharm,clarification_answered:Dr Dayo,verified:Phebe Pharm')
  })

  it('a rejected prescription is replaced by the doctor; the old one is cancelled and linked; a dispensed-from one cannot be replaced', async () => {
    const OLD = `(select id from prescriptions where patient_id = '${PT(1)}' and status = 'rejected')`
    const r = await steps([
      prescribe(),
      [PHARMACIST, review('reject', 'Duplicate antimalarial')],
      [DOCTOR, `select issue_prescription('${PT(1)}', ${j(LINES.slice(1))}, 'Antimalarial removed', ${OLD}) ->> 'prescription_id' is not null ok`],
      [null, `select status from prescriptions where replaces_prescription_id is not null`],
      [null, `select (select status from prescriptions p where p.id = r.replaces_prescription_id) old_status from prescriptions r where r.replaces_prescription_id is not null`],
      [PHARMACIST, `select review_prescription((select id from prescriptions where status = 'pending' and patient_id = '${PT(1)}' and id <> '${LEGACY_RX}'), 'verify') ->> 's'`],
      [PHARMACIST, `select dispense_prescription_items((select id from prescriptions where status = 'verified' and patient_id = '${PT(1)}'),
                     jsonb_build_array(jsonb_build_object('item_id', (select i.id from prescription_items i join prescriptions p on p.id = i.prescription_id
                       where p.status = 'verified' and i.line_no = 1), 'quantity', 2)))`],
      [DOCTOR, `select issue_prescription('${PT(1)}', ${j(LINES.slice(0, 1))}, '', (select id from prescriptions where status = 'partially_dispensed'))`],
      [DOCTOR, `select respond_prescription_review((select id from prescriptions where status = 'partially_dispensed'), 'cancel', 'Stop')`],
      [PHARMACIST, `select dispense_prescription_items(${OLD.replace("'rejected'", "'cancelled'")}, '[]')`],
    ])
    expect(r[2].rows).toEqual([{ ok: true }])
    expect(r[3].rows).toEqual([{ status: 'pending' }])
    expect(r[4].rows).toEqual([{ old_status: 'cancelled' }])
    expect(r[6].error).toBeUndefined()
    expect(r[7].error).toMatch(/already been dispensed from or closed/)
    expect(r[8].error).toMatch(/cannot be cancelled/)
    expect(r[9].error).toMatch(/cancelled/)
  })

  it('a doctor\'s cancellation closes the visit when nothing else is open', async () => {
    const r = await steps([
      [null, `update lab_requests set status = 'completed' where patient_id = '${PT(1)}'`],
      [null, `update imaging_requests set status = 'completed' where patient_id = '${PT(1)}'`],
      [null, `update prescriptions set status = 'dispensed' where id = '${LEGACY_RX}'`],
      prescribe(),
      [DOCTOR, `select respond_prescription_review(${RX}, 'cancel', 'Patient declined') ->> 'discharged' d`],
      [null, `select status from encounters where id = '${PT(1)}'`],
    ])
    expect(r[4].rows).toEqual([{ d: 'true' }])
    expect(r[5].rows).toEqual([{ status: 'discharged' }])
  })
})

describe('prescriber and pharmacist permissions', () => {
  it('only doctors prescribe and answer; only the pharmacy reviews and dispenses; a structured line is complete', async () => {
    const r = await steps([
      [PHARMACIST, `select complete_hospital_consultation('${PT(1)}', ${j(CONSULT)}, ${j(LINES)}, '{}', '[]')`],
      [PHARMACIST, `select issue_prescription('${PT(1)}', ${j(LINES)})`],
      [NURSE, `select issue_prescription('${PT(1)}', ${j(LINES)})`],
      [RECEPTION, `select issue_prescription('${PT(1)}', ${j(LINES)})`],
      prescribe(),
      [DOCTOR, review('verify')],
      [DOCTOR, `select dispense_prescription_items(${RX}, '[]')`],
      [NURSE, review('verify')],
      [RECEPTION, `select count(*)::int n from hospital_pharmacy_queue('${BIZ}')`],
      [NURSE, `select count(*)::int n from prescription_items`],
      [DOCTOR, `select issue_prescription('${PT(1)}', ${j([{ ...LINES[0], quantity: undefined }, LINES[1]])})`],
      [DOCTOR, `select issue_prescription('${PT(1)}', ${j([{ ...LINES[1], dose: '' }])})`],
      [DOCTOR, `select issue_prescription('${PT(1)}', ${j([{ ...LINES[1], product_id: PRODUCT(9) }])})`],
      [DOCTOR, `select issue_prescription('${PT(1)}', '[]')`],
      [DOCTOR, `select issue_prescription('${PT(2)}', ${j(LINES)})`], // at triage: not yet seen
    ])
    expect(r[0].error).toMatch(/Only a doctor/)
    expect(r[1].error).toMatch(/Only a doctor/)
    expect(r[2].error).toMatch(/Only a doctor/)
    expect(r[3].error).toMatch(/Only a doctor/)
    expect(r[5].error).toMatch(/Only the pharmacy/)
    expect(r[6].error).toMatch(/Only the pharmacy/)
    expect(r[7].error).toMatch(/Only the pharmacy/)
    expect(r[8].rows).toEqual([{ n: 0 }])
    expect(r[9].rows).toEqual([{ n: 0 }])
    expect(r[10].error).toMatch(/Enter the quantity to supply for Artemether-Lumefantrine/)
    expect(r[11].error).toMatch(/Enter the dose and frequency for Paracetamol/)
    expect(r[12].error).toMatch(/not a product of this hospital/)
    expect(r[13].error).toMatch(/1 to 30 medicines/)
    expect(r[14].error).toMatch(/open and has been seen by a doctor/)
  })
})

describe('signed prescription integrity and unauthorized modification', () => {
  it('nobody changes what was prescribed, an item, a review or a dispensing event; the status moves only through the functions', async () => {
    const r = await steps([
      prescribe(),
      [PHARMACIST, review('verify')],
      [PHARMACIST, dispense(arr(line(1, { quantity: 2 })))],
      [DOCTOR, `update prescriptions set medicines = '[]' where id = ${RX}`],
      [PHARMACIST, `update prescriptions set status = 'dispensed' where id = ${RX}`],
      [DOCTOR, `insert into prescriptions (patient_id, business_id, status) values ('${PT(1)}', '${BIZ}', 'pending')`],
      [null, `update prescriptions set medicines = '[]' where id = ${RX}`],
      [null, `update prescriptions set doctor_name = 'Someone else' where id = ${RX}`],
      [null, `update prescription_items set quantity = 99 where prescription_id = ${RX}`],
      [null, `delete from prescription_items where prescription_id = ${RX}`],
      [null, `update dispensing_events set quantity = 99`],
      [null, `delete from prescriptions where id = ${RX}`],
      [null, `update prescription_reviews set note = 'x'`],
      [PHARMACIST, `insert into dispensing_events (prescription_id, item_id, patient_id, business_id, kind, quantity) select ${RX}, ${ITEM(1)}, '${PT(1)}', '${BIZ}', 'dispensed', 1`],
      [PHARMACIST, `select apply_stock_change('${BIZ}', '${PRODUCT(1)}', -1, 'dispense')`],
      [null, `select quantity, medicine_name, dose from prescription_items where prescription_id = ${RX} and line_no = 1`],
    ])
    expect(r[3].error).toMatch(/permission denied/)
    expect(r[4].error).toMatch(/permission denied/)
    expect(r[5].error).toMatch(/permission denied/)
    expect(r[6].error).toMatch(/signed prescription cannot be changed/)
    expect(r[7].error).toMatch(/signed prescription cannot be changed/)
    expect(r[8].error).toMatch(/cannot be changed/)
    expect(r[9].error).toMatch(/cannot be deleted/)
    expect(r[10].error).toMatch(/cannot be changed/)
    expect(r[11].error).toMatch(/cannot be deleted/)
    expect(r[12].error).toMatch(/cannot be changed/)
    expect(r[13].error).toMatch(/permission denied/)
    // The ledger is invoker: a direct call is the same as editing stock, governed by the products policy (the
    // pharmacist is a member); it is not a dispensing event and does not touch the prescription.
    expect(r[15].rows).toEqual([{ quantity: 24, medicine_name: 'Artemether-Lumefantrine', dose: '4 tablets' }])
  })

  it('a closed prescription cannot be reopened, even by the database owner; medication administration has no write path yet', async () => {
    const r = await steps([
      [null, `update prescriptions set status = 'dispensed' where id = '${LEGACY_RX}'`],
      [null, `update prescriptions set status = 'pending' where id = '${LEGACY_RX}'`],
      [NURSE, `insert into medication_administrations (item_id, prescription_id, patient_id, business_id, outcome)
                 select id, prescription_id, patient_id, business_id, 'given' from prescription_items limit 1`],
      [NURSE, `select count(*)::int n from medication_administrations`],
    ])
    expect(r[1].error).toMatch(/closed/)
    expect(r[2].error).toMatch(/permission denied/)
    expect(r[3].rows).toEqual([{ n: 0 }])
  })

  it('the one-step dispense is withdrawn (carehub_20270215): no member can bypass review and stock with it', async () => {
    const r = await steps([
      [PHARMACIST, `select dispense_prescription('${LEGACY_RX}')`],
      [OWNER, `select dispense_prescription('${LEGACY_RX}')`],
      [DOCTOR, `select dispense_prescription('${LEGACY_RX}')`],
      [null, `select count(*)::int n from dispensing_events where prescription_id = '${LEGACY_RX}'`],
      [null, `select status from prescriptions where id = '${LEGACY_RX}'`],
      [null, `select has_function_privilege('authenticated', 'public.dispense_prescription(uuid)', 'execute') a,
                     has_function_privilege('service_role', 'public.dispense_prescription(uuid)', 'execute') s`],
    ])
    for (const i of [0, 1, 2]) expect(r[i].error).toMatch(/permission denied/)
    expect(r[3].rows).toEqual([{ n: 0 }])
    expect(r[4].rows).toEqual([{ status: 'pending' }])
    expect(r[5].rows).toEqual([{ a: false, s: true }])
  })
})

describe('tenant and facility isolation', () => {
  it('another hospital, a branch, a pharmacy business and anon see and change nothing here', async () => {
    const r = await steps([
      prescribe(),
      [PHARM2, `select count(*)::int n from hospital_pharmacy_queue('${BIZ}')`],
      [BRANCH_PHARM, `select count(*)::int n from hospital_pharmacy_queue('${BIZ}')`],
      [PHARM2, `select hospital_prescription_detail(${RX})`],
      [BRANCH_PHARM, review('verify')],
      [PHARM2, `select dispense_prescription_items(${RX}, '[]')`],
      [DOCTOR2, `select issue_prescription('${PT(1)}', ${j(LINES)})`],
      [DOCTOR2, `select count(*)::int n from hospital_prescription_queries('${BIZ}')`],
      [STRANGER, `select count(*)::int n from prescription_items`],
      [STRANGER, `select count(*)::int n from dispensing_events`],
      [PHARM2, `select hospital_patient_medications((select client_id from encounters where id = '${PT(1)}'))`],
      ['anon', `select * from hospital_pharmacy_queue('${BIZ}')`],
      [OWNER, `select count(*)::int n from hospital_pharmacy_queue('${BIZ}')`],
    ])
    expect(r[1].rows).toEqual([{ n: 0 }])
    expect(r[2].rows).toEqual([{ n: 0 }])
    expect(r[3].error).toMatch(/do not have access/)
    expect(r[4].error).toMatch(/Only the pharmacy/)
    expect(r[5].error).toMatch(/Only the pharmacy/)
    expect(r[6].error).toMatch(/Only a doctor/)
    expect(r[7].rows).toEqual([{ n: 0 }])
    expect(r[8].rows).toEqual([{ n: 0 }])
    expect(r[9].rows).toEqual([{ n: 0 }])
    expect(r[10].error).toMatch(/do not have access/)
    expect(r[11].error).toMatch(/permission denied/)
    expect(r[12].rows[0].n).toBeGreaterThan(0)
  })
})
