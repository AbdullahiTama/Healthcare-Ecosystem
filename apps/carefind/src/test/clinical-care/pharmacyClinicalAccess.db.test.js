// @vitest-environment node
// carehub_20270317_pharmacy_clinical_access (CODE_AUDIT A106) on PGlite, applied on top of carehub_20270307 to 20270313 with
// the live shapes (clinicalCareHarness.js).
//
// What it proves: before, a pharmacy cashier read every clinical record and could write to it; after, at a pharmacy only the
// owner and staff whose role's menu includes Clinical Care ('consultation') read or write clinical records, resolved as the
// app resolves roles (custom role by its menu, otherwise the preset); other business types keep membership; platform admin
// still reads signed consultations; the till still gets the recommended product ids; the migration re-applies cleanly.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { migration, startDatabase, BIZ, OTHER, OWNER, PHARMACIST, CASHIER, STRANGER, ADMIN, ADA, COMPLETE, json, save, sign } from './clinicalCareHarness'

vi.setConfig({ testTimeout: 60000, hookTimeout: 180000 })
const CHAIN = ['carehub_20270307_pharmacy_clinical_care.sql', 'carehub_20270309_pharmacy_vitals_follow_ups.sql',
  'carehub_20270310_pharmacy_treatment_programmes.sql', 'carehub_20270311_pharmacy_medications.sql',
  'carehub_20270312_pharmacy_chronic_care.sql', 'carehub_20270313_pharmacy_clinical_reports.sql'].map(migration)
const A106 = migration('carehub_20270317_pharmacy_clinical_access.sql')

const TABLES = ['consultation_forms', 'consultation_form_amendments', 'pharmacy_patient_profiles', 'pharmacy_vital_sessions', 'pharmacy_vital_readings',
  'pharmacy_follow_ups', 'pharmacy_treatment_programmes', 'pharmacy_treatment_programme_changes', 'pharmacy_treatment_sessions',
  'pharmacy_treatment_session_notes', 'pharmacy_medications', 'pharmacy_medication_changes', 'pharmacy_medication_entries',
  'pharmacy_medication_entry_notes', 'pharmacy_chronic_conditions', 'pharmacy_chronic_condition_changes', 'pharmacy_chronic_reviews',
  'pharmacy_chronic_review_notes']
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
const CONSULT = 'e7000000-0000-4000-8000-000000000001'
const PROD = '7a000000-0000-4000-8000-000000000001'

let db, as, fails
const counts = async (email) => {
  const out = {}
  for (const t of TABLES) out[t] = Number((await as(email, `select count(*) n from ${t}`))[0].n)
  return out
}
const access = async (email, business = BIZ) => (await as(email, `select pharmacy_clinical_access('${business}') a`))[0].a
const setRole = (email, role) => db.query('update staff set role = $2 where email = $1', [email, role])
const setNav = (role, nav) => db.query('update roles set permissions = $2 where business_id = $1 and name = $3', [BIZ, JSON.stringify({ nav }), role])

beforeAll(async () => {
  ;({ db, as, fails } = await startDatabase(CHAIN))
  // live shape: businesses.business_type; the pharmacist's role has Clinical Care in its menu, the cashier's does not
  await db.exec(`alter table businesses add column business_type text; update businesses set business_type = 'pharmacy' where id = '${BIZ}';
    update businesses set business_type = 'pharmacy' where id = '${OTHER}';`)
  await setNav('Pharmacist', ['dashboard', 'pos', 'clients', 'consultation'])
  await setNav('Cashier', ['dashboard', 'pos', 'clients'])

  // A record in every clinical table, written by the pharmacist.
  await as(PHARMACIST, save(CONSULT, ADA, COMPLETE, null))
  await as(PHARMACIST, sign(CONSULT, 1))
  await db.query(`update consultation_forms set recommended_products = $1 where id = $2`, [JSON.stringify([{ id: PROD, name: 'Salbutamol inhaler' }, { name: 'no id' }]), CONSULT])
  await as(PHARMACIST, `select amend_consultation_form('${CONSULT}', 'addendum', 'Reviewed inhaler technique', '')`)
  await as(PHARMACIST, `select update_pharmacy_patient_profile('${ADA}', ${json({ blood_group: 'A+' })})`)
  await as(PHARMACIST, `select record_vital_signs('71000000-0000-4000-8000-000000000001', '${ADA}', now(), ${json([{ measure: 'pulse', value: 72 }])}, 'Rested')`)
  await as(PHARMACIST, `select schedule_pharmacy_follow_up('72000000-0000-4000-8000-000000000001', '${ADA}', ${json({ due_date: day(7), reason: 'Review' })})`)
  await as(PHARMACIST, `select create_treatment_programme('73000000-0000-4000-8000-000000000001', '${ADA}', ${json({ title: 'Dressing', interval_days: 2, start_date: day(0), total_sessions: 2 })})`)
  const session = (await db.query(`select id from pharmacy_treatment_sessions order by created_at limit 1`)).rows[0].id
  await as(PHARMACIST, `select record_treatment_session('${session}', 'completed', ${json({ confirmed_performed: true, performed_at: new Date().toISOString(), treatment_performed: 'Dressing changed', attending: { owner: true } })})`)
  await as(PHARMACIST, `select add_treatment_session_note('74000000-0000-4000-8000-000000000001', '${session}', 'addendum', 'Clean wound', '')`)
  await as(PHARMACIST, `select start_medication('75000000-0000-4000-8000-000000000001', '${ADA}', ${json({ drug_name: 'Amlodipine', dose: '5 mg', start_date: day(-3) })})`)
  await as(PHARMACIST, `select record_medication_entry('76000000-0000-4000-8000-000000000001', '${ADA}', 'adherence', ${json({ summary: 'Good', rating: 'Always' })})`)
  const entry = '76000000-0000-4000-8000-000000000001'
  await as(PHARMACIST, `select add_medication_entry_note('77000000-0000-4000-8000-000000000001', '${entry}', 'addendum', 'Takes it at night', '')`)
  await as(PHARMACIST, `select record_chronic_condition('78000000-0000-4000-8000-000000000001', '${ADA}', ${json({ condition: 'hypertension', review_interval_days: 30, targets: { bp_systolic_max: 140, bp_diastolic_max: 90 } })})`)
  await as(PHARMACIST, `select record_chronic_review('79000000-0000-4000-8000-000000000001', '78000000-0000-4000-8000-000000000001', ${json({ control: 'well' })})`)
  await as(PHARMACIST, `select add_chronic_review_note('7b000000-0000-4000-8000-000000000001', '79000000-0000-4000-8000-000000000001', 'addendum', 'Home BP log good', '')`)
})

describe('before: every member of the pharmacy reads and writes clinical records (the A106 finding)', () => {
  it('a cashier reads a row of every clinical table', async () => {
    const seen = await counts(CASHIER)
    for (const t of TABLES) expect(seen[t], t).toBeGreaterThan(0)
  })

  it('a cashier records vital signs', async () => {
    await as(CASHIER, `select record_vital_signs('71000000-0000-4000-8000-0000000000c1', '${ADA}', now(), ${json([{ measure: 'pulse', value: 80 }])}, 'By the till')`)
    expect((await db.query(`select count(*)::int n from pharmacy_vital_sessions where id = '71000000-0000-4000-8000-0000000000c1'`)).rows[0].n).toBe(1)
    // (vital signs cannot be deleted, so this record stays: it is the cashier's, written before the migration)
  })
})

describe('the migration', () => {
  it('applies, and again (idempotent)', async () => {
    await db.exec(A106)
    await db.exec(A106)
  })

  it('leaves no clinical function checking membership alone', async () => {
    const rows = (await db.query(`select proname, prosrc from pg_proc where pronamespace = 'public'::regnamespace and proname in
      ('pharmacy_clinical_member_client', 'pharmacy_chronic_for_update', 'pharmacy_follow_up_for_update', 'pharmacy_medication_for_update',
       'pharmacy_treatment_for_update', 'add_chronic_review_note', 'add_medication_entry_note', 'add_treatment_session_note', 'amend_consultation_form',
       'close_medication_entry', 'record_treatment_session', 'sign_consultation_form', 'update_pharmacy_patient_profile', 'void_vital_reading')`)).rows
    expect(rows).toHaveLength(14)
    for (const r of rows) {
      expect(r.prosrc, r.proname).not.toMatch(/current_business_ids/)
      expect(r.prosrc, r.proname).toMatch(/pharmacy_clinical_access\(/)
    }
  })

  it('stops, changing nothing, if a clinical function no longer has the membership check it expects', async () => {
    await db.exec('begin')
    try {
      await db.exec(`create or replace function public.void_vital_reading(p_reading_id uuid, p_reason text) returns jsonb language sql as $$ select '{}'::jsonb $$`)
      await expect(db.exec(A106)).rejects.toThrow(/void_vital_reading has no membership check/)
    } finally {
      await db.exec('rollback')
    }
  })
})

describe('after: who may read and write clinical records at a pharmacy', () => {
  it('the owner, and staff whose role menu has Clinical Care; not the cashier, another business or anon', async () => {
    expect(await access(OWNER)).toBe(true)
    expect(await access(PHARMACIST)).toBe(true)
    expect(await access(CASHIER)).toBe(false)
    expect(await access(STRANGER)).toBe(false)
    expect(await access(ADMIN)).toBe(false)                       // platform admin is not a member; reads signed consultations by its own policy
    expect(await fails(null, `select pharmacy_clinical_access('${BIZ}')`)).toMatch(/permission denied/)
  })

  it('resolves roles as the app does: preset by name without a roles row, custom role by its menu, Owner always, inactive never', async () => {
    try {
      await setRole(CASHIER, 'Manager')                           // preset Manager (no roles row of that name): has Clinical Care
      expect(await access(CASHIER)).toBe(true)
      await setRole(CASHIER, 'Receptionist')                      // preset without it
      expect(await access(CASHIER)).toBe(false)
      await setRole(CASHIER, 'Some new role')                     // unknown, no row: the default menu has no Clinical Care
      expect(await access(CASHIER)).toBe(false)
      await db.query(`insert into roles (business_id, name, permissions) values ($1, 'Manager', $2)`, [BIZ, JSON.stringify({ nav: ['pos'] })])
      await setRole(CASHIER, 'Manager')                           // a custom role named Manager without Clinical Care overrides the preset
      expect(await access(CASHIER)).toBe(false)
      await db.query(`update roles set permissions = '{"label":"no menu"}' where business_id = $1 and name = 'Manager'`, [BIZ])
      expect(await access(CASHIER)).toBe(false)                   // custom role with no menu: the default, without Clinical Care
      await setRole(CASHIER, 'Owner')                             // staff with role Owner always
      expect(await access(CASHIER)).toBe(true)
      await setRole(CASHIER, 'Cashier')
      await db.query(`update staff set status = 'inactive' where email = $1`, [PHARMACIST])
      expect(await access(PHARMACIST)).toBe(false)
    } finally {
      await setRole(CASHIER, 'Cashier')
      await db.query(`delete from roles where business_id = $1 and name = 'Manager'`, [BIZ])
      await db.query(`update staff set status = 'active' where email = $1`, [PHARMACIST])
    }
  })

  it('the cashier reads no clinical table; the pharmacist and the owner read them all', async () => {
    const cashier = await counts(CASHIER)
    for (const t of TABLES) expect(cashier[t], t).toBe(0)
    for (const who of [PHARMACIST, OWNER]) {
      const seen = await counts(who)
      for (const t of TABLES) expect(seen[t], `${who} ${t}`).toBeGreaterThan(0)
    }
  })

  it('the cashier can write nothing clinical: every entry point refuses and nothing is written', async () => {
    const before = await counts(OWNER)
    const refused = [
      `select record_vital_signs('71000000-0000-4000-8000-0000000000c2', '${ADA}', now(), ${json([{ measure: 'pulse', value: 80 }])}, 'x')`,
      `select schedule_pharmacy_follow_up('72000000-0000-4000-8000-0000000000c2', '${ADA}', ${json({ due_date: day(7), reason: 'x' })})`,
      `select update_pharmacy_patient_profile('${ADA}', ${json({ blood_group: 'B+' })})`,
      `select start_medication('75000000-0000-4000-8000-0000000000c2', '${ADA}', ${json({ drug_name: 'X', start_date: day(0) })})`,
      `select create_treatment_programme('73000000-0000-4000-8000-0000000000c2', '${ADA}', ${json({ title: 'X', interval_days: 1, start_date: day(0), total_sessions: 1 })})`,
      `select record_chronic_condition('78000000-0000-4000-8000-0000000000c2', '${ADA}', ${json({ condition: 'asthma' })})`,
      `select amend_consultation_form('${CONSULT}', 'addendum', 'x', '')`,
      `select add_chronic_review_note('7b000000-0000-4000-8000-0000000000c2', '79000000-0000-4000-8000-000000000001', 'addendum', 'x', '')`,
      `select add_medication_entry_note('77000000-0000-4000-8000-0000000000c2', '76000000-0000-4000-8000-000000000001', 'addendum', 'x', '')`,
      `select change_medication('75000000-0000-4000-8000-000000000001', 1, 'stop', ${json({ reason: 'x' })}, 'x')`,
      `select cancel_pharmacy_follow_up('72000000-0000-4000-8000-000000000001', 'x')`,
      `select log_clinical_report('${ADA}', 'printed', ${json({ kind: 'patient', sections: ['profile'] })})`,
      save('e7000000-0000-4000-8000-0000000000c2', ADA, COMPLETE, null),
    ]
    for (const sql of refused) expect(await fails(CASHIER, sql), sql).toBeTruthy()
    expect(await counts(OWNER)).toEqual(before)
  })

  it('the pharmacist still writes, and another pharmacy\'s owner still cannot', async () => {
    await as(PHARMACIST, `select record_vital_signs('71000000-0000-4000-8000-0000000000a1', '${ADA}', now(), ${json([{ measure: 'pulse', value: 70 }])}, 'Ok')`)
    expect((await db.query(`select count(*)::int n from pharmacy_vital_sessions where id = '71000000-0000-4000-8000-0000000000a1'`)).rows[0].n).toBe(1)
    expect(await fails(STRANGER, `select record_vital_signs('71000000-0000-4000-8000-0000000000a2', '${ADA}', now(), ${json([{ measure: 'pulse', value: 70 }])}, 'x')`)).toMatch(/CLINICAL_PATIENT/)
  })

  it('platform admin still reads signed consultations and their amendments', async () => {
    expect(Number((await as(ADMIN, `select count(*) n from consultation_forms where id = '${CONSULT}'`))[0].n)).toBe(1)
    expect(Number((await as(ADMIN, `select count(*) n from consultation_form_amendments`))[0].n)).toBeGreaterThan(0)
  })

  it('another business type keeps membership: a cashier at a skincare business reads its consultations', async () => {
    try {
      await db.query(`update businesses set business_type = 'skincare' where id = $1`, [BIZ])
      expect(await access(CASHIER)).toBe(true)
      expect(Number((await as(CASHIER, `select count(*) n from consultation_forms where id = '${CONSULT}'`))[0].n)).toBe(1)
    } finally {
      await db.query(`update businesses set business_type = 'pharmacy' where id = $1`, [BIZ])
    }
  })
})

describe('the till: recommended products without the record', () => {
  it('any member gets the product ids of the latest signed consultation, and nothing else', async () => {
    for (const who of [CASHIER, PHARMACIST]) {
      expect((await as(who, `select consultation_recommended_product_ids('${ADA}') ids`))[0].ids).toEqual([PROD])
    }
  })

  it('another business gets nothing, anon is refused, a client with no consultation gets an empty list', async () => {
    expect((await as(STRANGER, `select consultation_recommended_product_ids('${ADA}') ids`))[0].ids).toEqual([])
    expect((await as(CASHIER, `select consultation_recommended_product_ids('c0000000-0000-4000-8000-000000000002') ids`))[0].ids).toEqual([])
    expect(await fails(null, `select consultation_recommended_product_ids('${ADA}')`)).toMatch(/permission denied/)
  })
})

describe('carehub_20270430: Other Healthcare follows the pharmacy rule', () => {
  const CLINIC_30 = migration('carehub_20270430_clinical_access_other_healthcare.sql')
  it('before: a cashier at an Other Healthcare business reads its clinical records; after: refused, clinicians and owner keep access', async () => {
    await db.query(`update businesses set business_type = 'other' where id = $1`, [BIZ])
    try {
      expect(await access(CASHIER)).toBe(true)
      await db.exec(CLINIC_30)
      await db.exec(CLINIC_30)
      expect(await access(CASHIER)).toBe(false)
      expect(await access(PHARMACIST)).toBe(true)
      expect(await access(OWNER)).toBe(true)
      expect(await access(STRANGER)).toBe(false)
      expect((await counts(CASHIER)).consultation_forms).toBe(0)
      await db.query(`update businesses set business_type = 'skincare' where id = $1`, [BIZ])
      expect(await access(CASHIER)).toBe(true)
    } finally {
      await db.query(`update businesses set business_type = 'pharmacy' where id = $1`, [BIZ])
    }
    expect(await access(CASHIER)).toBe(false)
  })
})
