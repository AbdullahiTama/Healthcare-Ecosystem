// @vitest-environment node
// carehub_20270307_pharmacy_clinical_care on PGlite, with the live shapes read 2026-12-11: consultation_forms (one
// FOR ALL tenant policy, no triggers, every privilege to anon and authenticated), clients (FOR ALL tenant policy,
// merged_into_client_id), businesses (owner_name), staff, roles, sales, audit_log, deleted_clients, the live
// current_business_ids(), is_business_owner(), is_platform_admin(), can_delete_clients() and delete_clients().
//
// What it proves: consultations are saved as server-side drafts private to their author, a stale save never
// overwrites newer work, a replayed save is harmless, signing needs the required fields and stamps the signer from
// the account, a signed consultation cannot be changed or deleted by anyone through the API, amendments are kept
// append-only, each patient gets one profile with a readable Patient ID, and a patient with a profile is kept by
// delete_clients.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  migration, startDatabase, BIZ, OTHER, OWNER, PHARMACIST, CASHIER, STRANGER, ADMIN, UID, ADA, BAYO, FOREIGN, LEGACY, DRAFT, DRAFT2,
  SALE, FOREIGN_SALE, json, COMPLETE, save, sign,
} from './clinicalCareHarness'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATION = migration('carehub_20270307_pharmacy_clinical_care.sql')

let db, scenario, as, fails
beforeEach(async () => {
  ;({ db, scenario, as, fails } = await startDatabase([MIGRATION]))
})

describe('existing consultations', () => {
  it('become signed records, stamped from what was saved, and stay readable by members', async () => {
    const r = await scenario(CASHIER, `select status, revision, signed_at, signed_by_name, signed_by_user_id from consultation_forms where id = '${LEGACY}'`)
    expect(r.out[0]).toEqual([{ status: 'signed', revision: 1, signed_at: new Date('2026-11-01T10:00:00Z'), signed_by_name: 'Old Pharmacist', signed_by_user_id: null }])
  })

  it('can no longer be changed or deleted through the API, even by the owner', async () => {
    expect((await scenario(OWNER, `update consultation_forms set provider_name = 'x' where id = '${LEGACY}' returning id`)).out[0]).toEqual([])
    expect((await scenario(OWNER, `delete from consultation_forms where id = '${LEGACY}' returning id`)).out[0]).toEqual([])
    const r = await scenario(OWNER, [], [`select provider_name from consultation_forms where id = '${LEGACY}'`])
    expect(r.seen[0]).toEqual([{ provider_name: 'Old Pharmacist' }])
  })

  it('a plain insert without a status (the skincare form) is still a completed form, signed by the account', async () => {
    const r = await scenario(PHARMACIST,
      `insert into consultation_forms (business_id, client_id, client_name, consultation_type, created_by_name, signed_by_name)
       values ('${BIZ}', '${BAYO}', 'Bayo', 'skincare', 'Forged', 'Forged') returning status, created_by_name, signed_by_name, signed_by_user_id, signed_at is not null as stamped`)
    expect(r.out[0]).toEqual([{ status: 'signed', created_by_name: 'Amina Bello', signed_by_name: 'Amina Bello', signed_by_user_id: UID[PHARMACIST], stamped: true }])
  })

  it('refuses a consultation for a patient of another business', async () => {
    const r = await scenario(PHARMACIST, `insert into consultation_forms (business_id, client_id) values ('${BIZ}', '${FOREIGN}')`)
    expect(r.error).toMatch(/CONSULT_CLIENT/)
  })
})

describe('drafts', () => {
  it('are created with the id the app chose and saved progressively, revision by revision', async () => {
    expect((await as(PHARMACIST, save(DRAFT, ADA, { step: 1 }, 0)))[0].r).toMatchObject({ id: DRAFT, revision: 1, status: 'draft', created: true })
    expect((await as(PHARMACIST, save(DRAFT, ADA, { step: 2 }, 1)))[0].r).toMatchObject({ revision: 2, created: false })
    const row = (await db.query(`select status, data, client_name, created_by_user_id, created_by_name from consultation_forms where id = '${DRAFT}'`)).rows[0]
    expect(row).toEqual({ status: 'draft', data: { step: 2 }, client_name: 'Ada Obi', created_by_user_id: UID[PHARMACIST], created_by_name: 'Amina Bello' })
  })

  it('are private to their author: other staff and the owner neither see nor overwrite them', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { mine: true }, 0))
    expect(await as(CASHIER, `select id from consultation_forms where id = '${DRAFT}'`)).toEqual([])
    expect(await as(OWNER, `select id from consultation_forms where id = '${DRAFT}'`)).toEqual([])
    expect(await fails(CASHIER, save(DRAFT, ADA, { theirs: true }, null))).toMatch(/CONSULT_NOT_FOUND/)
    expect(await as(CASHIER, `update consultation_forms set data = '{}' where id = '${DRAFT}' returning id`)).toEqual([])
    expect(await as(OWNER, `delete from consultation_forms where id = '${DRAFT}' returning id`)).toEqual([])
    expect((await db.query(`select data from consultation_forms where id = '${DRAFT}'`)).rows[0].data).toEqual({ mine: true })
  })

  it('a stale save is refused as a conflict and never overwrites newer work', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { v: 1 }, 0))
    await as(PHARMACIST, save(DRAFT, ADA, { v: 2, from: 'tablet' }, 1))
    expect(await fails(PHARMACIST, save(DRAFT, ADA, { v: 2, from: 'phone' }, 1))).toMatch(/DRAFT_CONFLICT.*revision 2/)
    expect((await db.query(`select data from consultation_forms where id = '${DRAFT}'`)).rows[0].data).toEqual({ v: 2, from: 'tablet' })
  })

  it('a replayed save whose first answer was lost is answered as success, not a conflict', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { v: 1 }, 0))
    await as(PHARMACIST, save(DRAFT, ADA, { v: 2 }, 1))
    expect((await as(PHARMACIST, save(DRAFT, ADA, { v: 2 }, 1)))[0].r).toMatchObject({ revision: 2 })
    // and a replay of the very first save (base 0) after it landed
    expect((await as(PHARMACIST, save(DRAFT2, BAYO, { first: true }, 0)))[0].r).toMatchObject({ revision: 1, created: true })
    expect((await as(PHARMACIST, save(DRAFT2, BAYO, { first: true }, 0)))[0].r).toMatchObject({ revision: 1, created: false })
  })

  it('"keep mine" (no base revision) overwrites deliberately', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { v: 1 }, 0))
    await as(PHARMACIST, save(DRAFT, ADA, { v: 2 }, 1))
    expect((await as(PHARMACIST, save(DRAFT, ADA, { v: 'mine' }, null)))[0].r).toMatchObject({ revision: 3 })
  })

  it('refuse a patient of another business, a missing patient, a bad shape and anon', async () => {
    expect(await fails(PHARMACIST, save(DRAFT, FOREIGN, {}, 0))).toMatch(/CONSULT_CLIENT/)
    expect(await fails(STRANGER, save(DRAFT, ADA, {}, 0))).toMatch(/CONSULT_CLIENT/)
    expect(await fails(PHARMACIST, `select save_consultation_draft('${DRAFT}', '${BIZ}', '${ADA}', null, 'pharmacy', '', '[]', '[]'::jsonb, 0)`)).toMatch(/CONSULT_INVALID/)
    expect(await fails(null, save(DRAFT, ADA, {}, 0))).toMatch(/permission denied/)
  })

  it('refuse a draft id that belongs to another business or another author', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { mine: true }, 0))
    expect(await fails(STRANGER, save(DRAFT, FOREIGN, {}, 0, { business: OTHER }))).toMatch(/CONSULT_NOT_FOUND/)
    expect(await fails(OWNER, save(DRAFT, ADA, {}, 0))).toMatch(/CONSULT_NOT_FOUND/)
  })

  it('cannot be marked signed, stamped or moved to another business by a direct update', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    expect(await fails(PHARMACIST, `update consultation_forms set status = 'signed' where id = '${DRAFT}'`)).toMatch(/CONSULT_SIGN_PATH/)
    expect(await fails(PHARMACIST, `update consultation_forms set signed_by_name = 'Dr X' where id = '${DRAFT}'`)).toMatch(/CONSULT_SIGN_PATH/)
    expect(await fails(PHARMACIST, `update consultation_forms set created_by_name = 'Someone' where id = '${DRAFT}'`)).toMatch(/CONSULT_FIXED/)
    expect(await fails(PHARMACIST, `update consultation_forms set client_id = '${FOREIGN}' where id = '${DRAFT}'`)).toMatch(/CONSULT_CLIENT/)
  })

  it('can be discarded by their author only', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { v: 1 }, 0))
    expect(await as(CASHIER, `delete from consultation_forms where id = '${DRAFT}' returning id`)).toEqual([])
    expect(await as(PHARMACIST, `delete from consultation_forms where id = '${DRAFT}' returning id`)).toEqual([{ id: DRAFT }])
  })

  it('cannot be saved over once signed', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    await as(PHARMACIST, sign(DRAFT, 1))
    expect(await fails(PHARMACIST, save(DRAFT, ADA, { v: 'late' }, 2))).toMatch(/CONSULT_SIGNED/)
  })

  it('refuse more than 2 MB', async () => {
    const big = { notes: 'x'.repeat(2100000) }
    expect(await fails(PHARMACIST, save(DRAFT, ADA, big, 0))).toMatch(/CONSULT_TOO_LARGE/)
  })
})

describe('signing', () => {
  it('lists what is missing', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { type_of_consultation: { selected: [] } }, 0))
    expect(await fails(PHARMACIST, sign(DRAFT, 1))).toMatch(/CONSULT_INCOMPLETE: type of consultation, pharmacist name, licence number, patient consent/)
  })

  it('needs the revision on screen: what is signed is what was seen', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    await as(PHARMACIST, save(DRAFT, ADA, { ...COMPLETE, extra: 1 }, 1))
    expect(await fails(PHARMACIST, sign(DRAFT, 1))).toMatch(/DRAFT_CONFLICT/)
  })

  it('stamps the signer from the account, links the sale, creates the profile and writes the audit trail', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    const r = (await as(PHARMACIST, sign(DRAFT, 1, SALE)))[0].r
    expect(r).toMatchObject({ status: 'signed', revision: 2, signed_by_name: 'Amina Bello', sale_id: SALE, patient_no: 'PT-00001' })
    const row = (await db.query(`select status, signed_by_user_id, sale_id from consultation_forms where id = '${DRAFT}'`)).rows[0]
    expect(row).toEqual({ status: 'signed', signed_by_user_id: UID[PHARMACIST], sale_id: SALE })
    const profile = (await db.query(`select patient_no, blood_group, medical_conditions, surgical_history, drug_allergies, no_known_allergies from pharmacy_patient_profiles where client_id = '${ADA}'`)).rows[0]
    expect(profile).toEqual({ patient_no: 'PT-00001', blood_group: 'O+', medical_conditions: ['Asthma'], surgical_history: 'Appendectomy 2019', drug_allergies: 'Penicillin: rash', no_known_allergies: false })
    const audit = (await db.query(`select action, actor_id, actor_type, target_id from audit_log`)).rows
    expect(audit).toEqual([{ action: 'consultation.signed', actor_id: UID[PHARMACIST], actor_type: 'staff', target_id: DRAFT }])
    // now every member can read it
    expect(await as(CASHIER, `select id from consultation_forms where id = '${DRAFT}'`)).toEqual([{ id: DRAFT }])
  })

  it('the owner (no staff row) is stamped with the owner name', async () => {
    await as(OWNER, save(DRAFT, ADA, COMPLETE, 0))
    expect((await as(OWNER, sign(DRAFT, 1)))[0].r).toMatchObject({ signed_by_name: 'Pharm. Kemi Ade' })
  })

  it('refuses another member signing my draft, a sale of another business, and a second signature', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    expect(await fails(CASHIER, sign(DRAFT, 1))).toMatch(/CONSULT_NOT_FOUND/)
    expect(await fails(STRANGER, sign(DRAFT, 1))).toMatch(/CONSULT_NOT_FOUND/)
    expect(await fails(PHARMACIST, sign(DRAFT, 1, FOREIGN_SALE))).toMatch(/CONSULT_SALE/)
    await as(PHARMACIST, sign(DRAFT, 1))
    expect(await fails(PHARMACIST, sign(DRAFT, 2))).toMatch(/CONSULT_SIGNED/)
  })

  it('makes the consultation fixed for everyone through the API', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    await as(PHARMACIST, sign(DRAFT, 1))
    expect(await as(PHARMACIST, `update consultation_forms set data = '{}' where id = '${DRAFT}' returning id`)).toEqual([])
    expect(await as(PHARMACIST, `delete from consultation_forms where id = '${DRAFT}' returning id`)).toEqual([])
    expect(await as(OWNER, `update consultation_forms set provider_name = 'x' where id = '${DRAFT}' returning id`)).toEqual([])
    expect((await db.query(`select data->'pharmacist'->>'name' n from consultation_forms where id = '${DRAFT}'`)).rows[0].n).toBe('Amina Bello')
  })

  it('a later consultation updates the baseline it filled in, and never erases a recorded allergy', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    await as(PHARMACIST, sign(DRAFT, 1))
    const later = { ...COMPLETE, client_info: { blood_group: '' }, medical_history: { selected: [] }, allergies: { none_on_file: true } }
    await as(PHARMACIST, save(DRAFT2, ADA, later, 0))
    await as(PHARMACIST, sign(DRAFT2, 1))
    const profile = (await db.query(`select patient_no, blood_group, medical_conditions, drug_allergies, no_known_allergies from pharmacy_patient_profiles where client_id = '${ADA}'`)).rows[0]
    expect(profile).toEqual({ patient_no: 'PT-00001', blood_group: 'O+', medical_conditions: ['Asthma'], drug_allergies: 'Penicillin: rash', no_known_allergies: false })
  })

  it('"no known allergies" is recorded when nothing is on file', async () => {
    await as(PHARMACIST, save(DRAFT, BAYO, { ...COMPLETE, allergies: { none_on_file: true, drug_allergies: 'stale text' } }, 0))
    await as(PHARMACIST, sign(DRAFT, 1))
    const profile = (await db.query(`select no_known_allergies, drug_allergies from pharmacy_patient_profiles where client_id = '${BAYO}'`)).rows[0]
    expect(profile).toEqual({ no_known_allergies: true, drug_allergies: '' })
  })
})

describe('amendments', () => {
  beforeEach(async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    await as(PHARMACIST, sign(DRAFT, 1))
  })

  it('a correction needs a reason; an addendum does not; both are kept with author and audited', async () => {
    expect(await fails(CASHIER, `select amend_consultation_form('${DRAFT}', 'correction', 'Dose was 500mg', '')`)).toMatch(/CONSULT_REASON/)
    await as(CASHIER, `select amend_consultation_form('${DRAFT}', 'correction', 'Dose was 500mg', 'Typo in dose')`)
    await as(OWNER, `select amend_consultation_form('${DRAFT}', 'addendum', 'Patient called back: better', '')`)
    const rows = await as(PHARMACIST, `select kind, body, reason, author_name, author_user_id from consultation_form_amendments order by created_at, kind desc`)
    expect(rows).toEqual([
      { kind: 'correction', body: 'Dose was 500mg', reason: 'Typo in dose', author_name: 'Bisi', author_user_id: UID[CASHIER] },
      { kind: 'addendum', body: 'Patient called back: better', reason: '', author_name: 'Pharm. Kemi Ade', author_user_id: UID[OWNER] },
    ])
    const audit = (await db.query(`select action from audit_log where action = 'consultation.amended'`)).rows
    expect(audit).toHaveLength(2)
  })

  it('are append-only for everyone, the table owner included', async () => {
    await as(PHARMACIST, `select amend_consultation_form('${DRAFT}', 'addendum', 'Note', '')`)
    expect(await fails(PHARMACIST, `update consultation_form_amendments set body = 'changed'`)).toMatch(/permission denied/)
    expect(await fails(PHARMACIST, `insert into consultation_form_amendments (consultation_id, business_id, kind, body) values ('${DRAFT}', '${BIZ}', 'addendum', 'x')`)).toMatch(/permission denied/)
    await expect(db.query(`update consultation_form_amendments set body = 'changed'`)).rejects.toThrow(/AMENDMENT_FIXED/)
    await expect(db.query(`delete from consultation_form_amendments`)).rejects.toThrow(/AMENDMENT_FIXED/)
  })

  it('refuse a draft, another business, a bad kind and anon', async () => {
    await as(PHARMACIST, save(DRAFT2, BAYO, { v: 1 }, 0))
    expect(await fails(PHARMACIST, `select amend_consultation_form('${DRAFT2}', 'addendum', 'x', '')`)).toMatch(/CONSULT_NOT_SIGNED/)
    expect(await fails(STRANGER, `select amend_consultation_form('${DRAFT}', 'addendum', 'x', '')`)).toMatch(/CONSULT_NOT_FOUND/)
    expect(await fails(PHARMACIST, `select amend_consultation_form('${DRAFT}', 'rewrite', 'x', 'y')`)).toMatch(/CONSULT_INVALID/)
    expect(await fails(null, `select amend_consultation_form('${DRAFT}', 'addendum', 'x', '')`)).toMatch(/permission denied/)
    expect(await as(STRANGER, `select id from consultation_form_amendments`)).toEqual([])
  })
})

describe('patient profiles', () => {
  it('give each patient one Patient ID, numbered per business and never reassigned', async () => {
    const a = (await as(CASHIER, `select ensure_pharmacy_patient_profile('${ADA}') p`))[0].p
    const again = (await as(PHARMACIST, `select ensure_pharmacy_patient_profile('${ADA}') p`))[0].p
    const b = (await as(PHARMACIST, `select ensure_pharmacy_patient_profile('${BAYO}') p`))[0].p
    const other = (await as(STRANGER, `select ensure_pharmacy_patient_profile('${FOREIGN}') p`))[0].p
    expect([a.patient_no, again.patient_no, b.patient_no, other.patient_no]).toEqual(['PT-00001', 'PT-00001', 'PT-00002', 'PT-00001'])
    expect(await fails(STRANGER, `select ensure_pharmacy_patient_profile('${ADA}')`)).toMatch(/CONSULT_CLIENT/)
    expect(await as(STRANGER, `select client_id from pharmacy_patient_profiles where client_id = '${ADA}'`)).toEqual([])
  })

  it('update only the baseline fields given, audit field names (not values), and refuse anything else', async () => {
    const p = (await as(PHARMACIST, `select update_pharmacy_patient_profile('${ADA}', ${json({ blood_group: 'A+', medical_conditions: ['Diabetes', ' '], notes: 'Lives alone' })}) p`))[0].p
    expect(p).toMatchObject({ patient_no: 'PT-00001', blood_group: 'A+', medical_conditions: ['Diabetes'], notes: 'Lives alone', updated_by_name: 'Amina Bello' })
    expect((await db.query(`select metadata from audit_log where action = 'patient_profile.updated'`)).rows).toEqual([{ metadata: { fields: ['blood_group', 'medical_conditions', 'notes'] } }])
    expect(await fails(PHARMACIST, `select update_pharmacy_patient_profile('${ADA}', ${json({ patient_no: 'PT-99999' })})`)).toMatch(/CONSULT_INVALID/)
    expect(await fails(PHARMACIST, `select update_pharmacy_patient_profile('${ADA}', ${json({ drug_allergies: 'Sulfa', no_known_allergies: true })})`)).toMatch(/no known allergies/)
    expect(await fails(PHARMACIST, `update pharmacy_patient_profiles set blood_group = 'B+'`)).toMatch(/permission denied/)
    expect(await fails(PHARMACIST, `insert into pharmacy_patient_profiles (client_id, business_id, patient_no) values ('${BAYO}', '${BIZ}', 'PT-00009')`)).toMatch(/permission denied/)
  })

  it('are invisible to anon', async () => {
    await as(PHARMACIST, `select ensure_pharmacy_patient_profile('${ADA}')`)
    expect(await fails(null, `select * from pharmacy_patient_profiles`)).toMatch(/permission denied/)
    expect(await fails(null, `select * from consultation_forms`)).toMatch(/permission denied/)
  })

  it('keep the patient when the client list is cleaned up (delete_clients reason "clinical")', async () => {
    await as(PHARMACIST, `select ensure_pharmacy_patient_profile('${BAYO}')`)
    const r = (await as(OWNER, `select delete_clients('${BIZ}', array['${BAYO}']::uuid[]) r`))[0].r
    expect(r).toMatchObject({ deleted: 0, kept: [{ id: BAYO, name: 'Bayo', reasons: ['clinical'] }] })
  })
})

describe('platform admin and grants', () => {
  it('a platform admin reads signed consultations only, and cannot write', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    expect(await as(ADMIN, `select id from consultation_forms order by id`)).toEqual([{ id: LEGACY }])
    expect(await as(ADMIN, `update consultation_forms set provider_name = 'x' returning id`)).toEqual([])
  })

  it('applying the migration twice changes nothing', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    await db.exec(MIGRATION)
    expect((await db.query(`select status, revision from consultation_forms where id = '${DRAFT}'`)).rows[0]).toEqual({ status: 'draft', revision: 1 })
    expect((await db.query(`select count(*)::int n from pg_policies where tablename = 'consultation_forms'`)).rows[0].n).toBe(4)
  })
})
