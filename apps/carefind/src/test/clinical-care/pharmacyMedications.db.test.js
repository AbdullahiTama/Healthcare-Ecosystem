// @vitest-environment node
// carehub_20270311_pharmacy_medications on PGlite, applied on top of carehub_20270307, 20270309 and 20270310 with the
// live shapes (clinicalCareHarness.js).
//
// What it proves: a patient's medicines are started, modified and stopped only through their functions, by members of
// the patient's business, with every change kept (what it was and what it became, the date and the reason) and stale
// revisions refused; a consultation's medication row is added once and linked; the clinical medication records of
// every kind are validated, linked only to the same patient's medicines, consultation and programme (or the same
// business's ADR report), and never change except that an open problem or intervention gains its outcome once; direct
// writes are refused for every role; other businesses and signed-out callers see nothing; a patient with medication
// records is kept by delete_clients; audit rows carry no clinical text.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  migration, startDatabase, BIZ, OWNER, PHARMACIST, STRANGER, ADA, BAYO, FOREIGN, DRAFT, ADR_REPORT, FOREIGN_ADR_REPORT,
  COMPLETE, json, save, sign,
} from './clinicalCareHarness'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const A1 = migration('carehub_20270307_pharmacy_clinical_care.sql')
const A2 = migration('carehub_20270309_pharmacy_vitals_follow_ups.sql')
const A3 = migration('carehub_20270310_pharmacy_treatment_programmes.sql')
const A41 = migration('carehub_20270311_pharmacy_medications.sql')

const M1 = '91000000-0000-4000-8000-000000000001'
const M2 = '91000000-0000-4000-8000-000000000002'
const M3 = '91000000-0000-4000-8000-000000000003'
const MB = '91000000-0000-4000-8000-0000000000b0' // Bayo's
const E1 = '92000000-0000-4000-8000-000000000001'
const E2 = '92000000-0000-4000-8000-000000000002'
const N1 = '93000000-0000-4000-8000-000000000001'
const PROG = '81000000-0000-4000-8000-000000000001'

const day = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const start = (id, client, details) => `select start_medication('${id}', '${client}', ${json(details)}) r`
const change = (id, rev, action, details, reason) => `select change_medication('${id}', ${rev}, '${action}', ${json(details)}, '${reason}') r`
const entry = (id, client, kind, details) => `select record_medication_entry('${id}', '${client}', '${kind}', ${json(details)}) r`
const close = (id, outcome, detail = '') => `select close_medication_entry('${id}', '${outcome}', '${detail}') r`
const note = (id, e, kind, text, reason = '') => `select add_medication_entry_note('${id}', '${e}', '${kind}', '${text}', '${reason}') r`

const AMLO = { drug_name: 'Amlodipine', strength: '5 mg', dose: '1 tablet', frequency: 'Once daily', route: 'Oral',
  prescriber: 'Dr Obi', indication: 'Hypertension', start_date: day(-60), source: 'prescription' }
const METF = { drug_name: 'Metformin', strength: '500 mg', dose: '1 tablet', frequency: 'Twice daily', route: 'Oral', start_date: day(-30) }

let db, as, fails
const med = async (id) => (await db.query(`select to_jsonb(m) j from pharmacy_medications m where id = '${id}'`)).rows[0].j
const count = async (table) => (await db.query(`select count(*)::int n from ${table}`)).rows[0].n

beforeEach(async () => {
  ;({ db, as, fails } = await startDatabase([A1, A2, A3, A41]))
})

describe('starting a medicine', () => {
  it('records it with who started it, its first history entry, the profile and an audit row without clinical text', async () => {
    const [{ r }] = await as(PHARMACIST, start(M1, ADA, AMLO))
    expect(r).toMatchObject({ replayed: false, status: 'active', revision: 1, drug_name: 'Amlodipine', strength: '5 mg',
      start_date: day(-60), source: 'prescription', created_by_name: 'Amina Bello' })
    expect(r.changes).toHaveLength(1)
    expect(r.changes[0]).toMatchObject({ action: 'started', revision: 1, effective_date: day(-60), reason: '' })
    expect((await db.query(`select 1 from pharmacy_patient_profiles where client_id = '${ADA}'`)).rows).toHaveLength(1)
    const audit = (await db.query(`select action, metadata from audit_log where target_id = '${M1}'`)).rows
    expect(audit.map((a) => a.action)).toEqual(['medication.started'])
    expect(JSON.stringify(audit[0].metadata)).not.toMatch(/Amlodipine|Hypertension|Obi/)
  })

  it('refuses what is not a medicine', async () => {
    const bad = [
      [{ ...AMLO, drug_name: ' ' }, /drug name is required/],
      [{ ...AMLO, start_date: '' }, /start date is required/],
      [{ ...AMLO, start_date: '2026-02-30' }, /does not exist/],
      [{ ...AMLO, start_date: day(5) }, /cannot be in the future/],
      [{ ...AMLO, source: 'friend' }, /the source is/],
      [{ ...AMLO, colour: 'blue' }, /only drug_name/],
      [{ ...AMLO, dose: 'x'.repeat(101) }, /limited to 100/],
      [{ ...AMLO, dose: 5 }, /dose must be text/],
      [{ ...AMLO, consultation_id: DRAFT }, /MEDICATION_LINK: that consultation/],
      [{ ...AMLO, programme_id: PROG }, /MEDICATION_LINK: that treatment programme/],
      [{ ...AMLO, consultation_row_id: 'row-1' }, /needs its consultation/],
      [{ ...AMLO, consultation_id: 'nonsense' }, /linked record id is not valid/],
    ]
    for (const [details, why] of bad) expect(await fails(PHARMACIST, start(M1, ADA, details))).toMatch(why)
    expect(await count('pharmacy_medications')).toBe(0)
  })

  it('is for members of the patient’s business only, and a replay is answered as it stands', async () => {
    expect(await fails(STRANGER, start(M1, ADA, AMLO))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(PHARMACIST, start(M1, FOREIGN, AMLO))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(null, start(M1, ADA, AMLO))).toMatch(/permission denied/)
    await as(OWNER, start(M1, ADA, AMLO))
    const [{ r }] = await as(OWNER, start(M1, ADA, AMLO))
    expect(r.replayed).toBe(true)
    expect(r.changes).toHaveLength(1)
    expect(await fails(OWNER, start(M1, ADA, { ...AMLO, drug_name: 'Lisinopril' }))).toMatch(/MEDICATION_CONFLICT/)
    expect(await fails(PHARMACIST, start(M1, ADA, AMLO))).toMatch(/MEDICATION_CONFLICT/) // another person's id
    // Every detail of the first start counts, not only the name and date.
    expect(await fails(OWNER, start(M1, ADA, { ...AMLO, dose: '2 tablets' }))).toMatch(/MEDICATION_CONFLICT/)
    expect(await fails(OWNER, start(M1, ADA, { ...AMLO, source: 'dispensed' }))).toMatch(/MEDICATION_CONFLICT/)
    // A late replay of the first start, after a change, is still recognised (compared with the start, not the medicine).
    await as(OWNER, change(M1, 1, 'modify', { dose: '2 tablets' }, 'Not controlled'))
    const [{ r: late }] = await as(OWNER, start(M1, ADA, AMLO))
    expect(late).toMatchObject({ replayed: true, dose: '2 tablets', revision: 2 })
  })

  it('adds a signed consultation’s medication row once, linked to the consultation and to a programme', async () => {
    const data = { ...COMPLETE, med_review: { rows: [{ id: 'row-1', drug: 'Amlodipine 5 mg', dose: '1', frequency: 'od' }], issues: [], interactions: '' } }
    await as(PHARMACIST, save(DRAFT, ADA, data, null))
    expect(await fails(PHARMACIST, start(M1, ADA, { ...AMLO, source: 'consultation', consultation_id: DRAFT, consultation_row_id: 'row-1' })))
      .toMatch(/not a completed consultation/) // still a draft
    await as(PHARMACIST, sign(DRAFT, 1))
    await as(PHARMACIST, `select create_treatment_programme('${PROG}', '${ADA}', ${json({ title: 'Dressing', interval_days: 2, start_date: day(0), total_sessions: 3 })})`)
    expect(await fails(PHARMACIST, start(M1, ADA, { ...AMLO, consultation_id: DRAFT, consultation_row_id: 'row-9' }))).toMatch(/row is not in the consultation/)
    expect(await fails(PHARMACIST, start(M1, BAYO, { ...AMLO, consultation_id: DRAFT }))).toMatch(/not a completed consultation of this patient/)
    expect(await fails(PHARMACIST, start(M1, BAYO, { ...AMLO, programme_id: PROG }))).toMatch(/not one of this patient/)
    const [{ r }] = await as(PHARMACIST, start(M1, ADA, { ...AMLO, source: 'consultation', consultation_id: DRAFT, consultation_row_id: 'row-1', programme_id: PROG }))
    expect(r).toMatchObject({ consultation_id: DRAFT, consultation_row_id: 'row-1', programme_id: PROG })
    expect(await fails(PHARMACIST, start(M2, ADA, { ...AMLO, consultation_id: DRAFT, consultation_row_id: 'row-1' }))).toMatch(/already on the list/)
    await as(PHARMACIST, start(M3, ADA, { ...METF, consultation_id: DRAFT })) // linked to the consultation without a row
  })
})

describe('modifying and stopping a medicine', () => {
  beforeEach(async () => { await as(PHARMACIST, start(M1, ADA, AMLO)) })

  it('keeps what changed, with the date and the reason, and refuses a stale revision', async () => {
    const [{ r }] = await as(PHARMACIST, change(M1, 1, 'modify', { strength: '10 mg', dose: '1 tablet', effective_date: day(-1) }, 'BP above target'))
    expect(r).toMatchObject({ revision: 2, strength: '10 mg', status: 'active' })
    expect(r.changes[1]).toMatchObject({ action: 'modified', revision: 2, effective_date: day(-1), reason: 'BP above target',
      before: { strength: '5 mg' }, after: { strength: '10 mg' }, author_name: 'Amina Bello' })
    expect(await fails(OWNER, change(M1, 1, 'modify', { dose: '2 tablets' }, 'Other'))).toMatch(/MEDICATION_STALE/)
    expect((await med(M1)).dose).toBe('1 tablet')
    const [{ r: today }] = await as(OWNER, change(M1, 2, 'modify', { frequency: 'Twice daily' }, 'Evening readings high'))
    expect(today.changes[2]).toMatchObject({ effective_date: day(0), before: { frequency: 'Once daily' }, after: { frequency: 'Twice daily' } })
    const audit = (await db.query(`select action, metadata from audit_log where target_id = '${M1}' order by created_at`)).rows
    expect(audit.map((a) => a.action)).toEqual(['medication.started', 'medication.modified', 'medication.modified'])
    expect(JSON.stringify(audit)).not.toMatch(/BP above|Evening|10 mg/)
  })

  it('refuses a change without its reason, with nothing changed, before the start, or of something else', async () => {
    const bad = [
      [change(M1, 1, 'modify', { dose: '2' }, ''), /give the reason/],
      [change(M1, 1, 'modify', { dose: '1 tablet' }, 'Same'), /nothing was changed/],
      [change(M1, 1, 'modify', { dose: '2', effective_date: day(-61) }, 'Early'), /from the start of the medicine/],
      [change(M1, 1, 'modify', { dose: '2', effective_date: day(3) }, 'Later'), /from the start of the medicine/],
      [change(M1, 1, 'modify', { drug_name: 'Other' }, 'Rename'), /only strength/],
      [change(M1, 1, 'pause', {}, 'Why'), /modify or stop/],
      [change(M1, 1, 'stop', { stop_date: day(-90) }, 'Old'), /from the start of the medicine/],
    ]
    for (const [sql, why] of bad) expect(await fails(PHARMACIST, sql)).toMatch(why)
    expect(await fails(STRANGER, change(M1, 1, 'stop', {}, 'x'))).toMatch(/MEDICATION_NOT_FOUND/)
    expect((await med(M1)).revision).toBe(1)
  })

  it('stops it for good, with the date, the reason and who stopped it', async () => {
    const [{ r }] = await as(PHARMACIST, change(M1, 1, 'stop', { stop_date: day(-2) }, 'Ankle swelling'))
    expect(r).toMatchObject({ status: 'stopped', stop_date: day(-2), stop_reason: 'Ankle swelling', stopped_by_name: 'Amina Bello', revision: 2 })
    expect(r.changes[1]).toMatchObject({ action: 'stopped', effective_date: day(-2), after: { status: 'stopped', stop_date: day(-2) } })
    expect(await fails(PHARMACIST, change(M1, 2, 'modify', { dose: '2' }, 'Again'))).toMatch(/MEDICATION_STOPPED/)
    expect(await fails(PHARMACIST, change(M1, 2, 'stop', {}, 'Again'))).toMatch(/MEDICATION_STOPPED/)
  })

  it('guards the rows against direct writes, for every role', async () => {
    expect(await fails(PHARMACIST, `update pharmacy_medications set dose = 'x' where id = '${M1}'`)).toMatch(/permission denied/)
    expect(await fails(PHARMACIST, `insert into pharmacy_medications (id, business_id, client_id, drug_name, start_date) values ('${M2}', '${BIZ}', '${ADA}', 'x', current_date)`)).toMatch(/permission denied/)
    expect(await fails(PHARMACIST, `delete from pharmacy_medication_changes`)).toMatch(/permission denied/)
    // The table owner, too:
    await expect(db.query(`update pharmacy_medications set dose = 'x' where id = '${M1}'`)).rejects.toThrow(/new revision/)
    await expect(db.query(`update pharmacy_medications set client_id = '${BAYO}', revision = 2 where id = '${M1}'`)).rejects.toThrow(/cannot be changed/)
    await expect(db.query(`delete from pharmacy_medications where id = '${M1}'`)).rejects.toThrow(/cannot be deleted/)
    await expect(db.query(`update pharmacy_medication_changes set reason = 'x'`)).rejects.toThrow(/MEDICATION_FIXED/)
    await expect(db.query(`delete from pharmacy_medication_changes`)).rejects.toThrow(/MEDICATION_FIXED/)
    await as(PHARMACIST, change(M1, 1, 'stop', {}, 'Done'))
    await expect(db.query(`update pharmacy_medications set dose = 'x', revision = 3 where id = '${M1}'`)).rejects.toThrow(/MEDICATION_STOPPED/)
  })
})

describe('clinical medication records', () => {
  beforeEach(async () => {
    await as(PHARMACIST, start(M1, ADA, AMLO))
    await as(PHARMACIST, start(M2, ADA, METF))
    await as(PHARMACIST, start(MB, BAYO, METF))
  })

  it('records every kind with its own details', async () => {
    const kinds = [
      ['reconciliation', { summary: 'Checked against the discharge letter', sources: ['patient', 'discharge', 'patient'],
        items: [{ medication_id: M1, status: 'confirmed' }, { medication_id: M2, status: 'discrepancy', note: 'Letter says 850 mg' }] },
        { sources: ['discharge', 'patient'], items: [{ medication_id: M1, status: 'confirmed', note: '' }, { medication_id: M2, status: 'discrepancy', note: 'Letter says 850 mg' }] }],
      ['adherence', { summary: 'Misses evening doses', rating: 'Sometimes Misses', barriers: 'Forgets', plan: 'Phone alarm', medication_ids: [M2] },
        { rating: 'Sometimes Misses', barriers: 'Forgets', plan: 'Phone alarm' }],
      ['adr', { summary: 'Ankle oedema on amlodipine', reaction: 'Ankle swelling', onset_date: day(-3), severity: 'moderate', action: 'stopped',
        reaction_outcome: 'recovering', medication_ids: [M1], adr_report_id: ADR_REPORT },
        { reaction: 'Ankle swelling', onset_date: day(-3), severity: 'moderate', action: 'stopped', reaction_outcome: 'recovering', suspected_drug: '' }],
      ['interaction', { summary: 'Possible additive effect', severity: 'minor', medication_ids: [M1], other_drug: 'Ibuprofen', management: 'Paracetamol instead' },
        { severity: 'minor', other_drug: 'Ibuprofen', management: 'Paracetamol instead' }],
      ['therapy_review', { summary: 'Annual review', findings: 'Stable', recommendations: 'Continue', next_review_date: day(90), medication_ids: [M1, M2] },
        { findings: 'Stable', recommendations: 'Continue', next_review_date: day(90) }],
      ['drp', { summary: 'Metformin dose not adjusted for kidneys', category: 'safety', recommendation: 'Check eGFR', medication_ids: [M2] },
        { category: 'safety', recommendation: 'Check eGFR' }],
      ['intervention', { summary: 'Asked the prescriber to review the dose', type: 'prescriber_contact', recipient: 'prescriber', medication_ids: [M2] },
        { type: 'prescriber_contact', recipient: 'prescriber' }],
    ]
    let i = 0
    for (const [kind, details, stored] of kinds) {
      const id = `92000000-0000-4000-8000-00000000010${i++}`
      const [{ r }] = await as(PHARMACIST, entry(id, ADA, kind, details))
      expect(r).toMatchObject({ kind, status: ['drp', 'intervention'].includes(kind) ? 'open' : 'recorded', entry_date: day(0),
        summary: details.summary, author_name: 'Amina Bello', replayed: false })
      expect(r.details).toEqual(stored)
    }
    // A replay with the same details is answered; the same id with any other detail is a conflict.
    i = 0
    for (const [kind, details] of kinds) {
      const id = `92000000-0000-4000-8000-00000000010${i++}`
      expect((await as(PHARMACIST, entry(id, ADA, kind, details)))[0].r.replayed).toBe(true)
      expect(await fails(PHARMACIST, entry(id, ADA, kind, { ...details, entry_date: day(-1) }))).toMatch(/MEDICATION_CONFLICT/)
    }
    const d = kinds.findIndex(([k]) => k === 'drp')
    const drpId = `92000000-0000-4000-8000-00000000010${d}`
    expect(await fails(PHARMACIST, entry(drpId, ADA, 'drp', { ...kinds[d][1], category: 'indication' }))).toMatch(/MEDICATION_CONFLICT/)
    expect(await fails(PHARMACIST, entry(drpId, ADA, 'drp', { ...kinds[d][1], medication_ids: [M1] }))).toMatch(/MEDICATION_CONFLICT/)
    const rec = (await db.query(`select medication_ids from pharmacy_medication_entries where kind = 'reconciliation'`)).rows[0]
    expect([...rec.medication_ids].sort()).toEqual([M1, M2])
    expect((await db.query(`select adr_report_id from pharmacy_medication_entries where kind = 'adr'`)).rows[0].adr_report_id).toBe(ADR_REPORT)
    const audit = (await db.query(`select action, metadata from audit_log where action like 'medication.entry%' order by action`)).rows
    expect(audit.map((a) => a.action)).toEqual(['medication.entry_adherence', 'medication.entry_adr', 'medication.entry_drp',
      'medication.entry_interaction', 'medication.entry_intervention', 'medication.entry_reconciliation', 'medication.entry_therapy_review'])
    expect(JSON.stringify(audit)).not.toMatch(/swelling|Forgets|eGFR|discharge letter|Ibuprofen/i)
  })

  it('refuses what a record of its kind cannot be', async () => {
    const bad = [
      ['adr', { reaction: 'Rash', severity: 'mild', action: 'none', medication_ids: [M1] }, /summary is required/],
      ['adr', { summary: 'x', reaction: 'Rash', severity: 'mild', action: 'none' }, /name the suspected medicine/],
      ['adr', { summary: 'x', reaction: 'Rash', severity: 'fatal', action: 'none', medication_ids: [M1] }, /the severity is mild/],
      ['adr', { summary: 'x', severity: 'mild', action: 'none', medication_ids: [M1] }, /reaction is required/],
      ['adr', { summary: 'x', reaction: 'Rash', severity: 'mild', action: 'none', medication_ids: [M1], adr_report_id: FOREIGN_ADR_REPORT }, /not one of this business/],
      ['adr', { summary: 'x', reaction: 'Rash', severity: 'mild', action: 'none', medication_ids: [M1], onset_date: day(9) }, /onset date cannot be in the future/],
      ['drp', { summary: 'x', category: 'safety', adr_report_id: ADR_REPORT }, /only summary, entry_date, medication_ids, consultation_id, programme_id, category/],
      ['drp', { summary: 'x', category: 'cost' }, /the category is/],
      ['interaction', { summary: 'x', severity: 'major', medication_ids: [M1] }, /two medicines at least/],
      ['interaction', { summary: 'x', severity: 'major', medication_ids: [M1, MB] }, /not on this patient/],
      ['adherence', { summary: 'x', rating: 'Never' }, /Always, Sometimes Misses or Often Misses/],
      ['intervention', { summary: 'x', type: 'counselling', recipient: 'pharmacist' }, /patient, a carer, the prescriber/],
      ['reconciliation', { summary: 'x', sources: [] }, /choose the sources/],
      ['reconciliation', { summary: 'x', sources: ['patient'], items: [{ medication_id: M1, status: 'discrepancy' }] }, /note is required/],
      ['reconciliation', { summary: 'x', sources: ['patient'], items: [{ medication_id: MB, status: 'confirmed' }] }, /current list/],
      ['reconciliation', { summary: 'x', sources: ['patient'], items: [{ medication_id: M1, status: 'confirmed' }, { medication_id: M1, status: 'confirmed' }] }, /reconciled once/],
      ['therapy_review', { summary: 'x', next_review_date: day(-1) }, /from today on/],
      ['therapy_review', { summary: 'x', entry_date: day(4) }, /cannot be in the future/],
      ['therapy_review', { summary: 'x', medication_ids: 'M1' }, /must be a list/],
      ['therapy_review', { summary: 'x', rating: 'Always' }, /only summary/],
      ['surgery', { summary: 'x' }, /unknown kind/],
    ]
    for (const [kind, details, why] of bad) expect(await fails(PHARMACIST, entry(E1, ADA, kind, details))).toMatch(why)
    expect(await fails(STRANGER, entry(E1, ADA, 'adherence', { summary: 'x', rating: 'Always' }))).toMatch(/CLINICAL_PATIENT/)
    expect(await count('pharmacy_medication_entries')).toBe(0)
    // A stopped medicine is no longer reconciled.
    await as(PHARMACIST, change(M1, 1, 'stop', {}, 'Stopped'))
    expect(await fails(PHARMACIST, entry(E1, ADA, 'reconciliation', { summary: 'x', sources: ['patient'], items: [{ medication_id: M1, status: 'confirmed' }] }))).toMatch(/current list/)
  })

  it('gives an open problem or intervention its outcome once, and keeps every record otherwise as it was', async () => {
    await as(PHARMACIST, entry(E1, ADA, 'drp', { summary: 'Dose too high', category: 'safety', medication_ids: [M2] }))
    await as(PHARMACIST, entry(E2, ADA, 'adherence', { summary: 'Good', rating: 'Always' }))
    expect(await fails(PHARMACIST, close(E1, 'accepted'))).toMatch(/not an outcome of this record/)
    expect(await fails(PHARMACIST, close(E2, 'resolved'))).toMatch(/only a drug-related problem or an intervention/)
    expect(await fails(STRANGER, close(E1, 'resolved'))).toMatch(/MEDICATION_NOT_FOUND/)
    const [{ r }] = await as(OWNER, close(E1, 'resolved', 'Dose halved by prescriber'))
    expect(r).toMatchObject({ status: 'closed', outcome: 'resolved', outcome_detail: 'Dose halved by prescriber', outcome_by_name: 'Pharm. Kemi Ade', replayed: false })
    expect((await as(OWNER, close(E1, 'resolved', 'Dose halved by prescriber')))[0].r.replayed).toBe(true)
    expect(await fails(PHARMACIST, close(E1, 'not_resolved'))).toMatch(/MEDICATION_ENTRY_CLOSED/)
    // Direct writes: refused for the API roles; the table owner cannot change a recorded or closed entry either.
    expect(await fails(PHARMACIST, `update pharmacy_medication_entries set summary = 'x'`)).toMatch(/permission denied/)
    await expect(db.query(`update pharmacy_medication_entries set summary = 'x' where id = '${E2}'`)).rejects.toThrow(/MEDICATION_ENTRY_CLOSED/)
    await expect(db.query(`update pharmacy_medication_entries set outcome_detail = 'x' where id = '${E1}'`)).rejects.toThrow(/MEDICATION_ENTRY_CLOSED/)
    await expect(db.query(`delete from pharmacy_medication_entries where id = '${E2}'`)).rejects.toThrow(/cannot be deleted/)
    await as(PHARMACIST, entry('92000000-0000-4000-8000-000000000003', ADA, 'intervention', { summary: 'Counselled', type: 'counselling', recipient: 'patient' }))
    await expect(db.query(`update pharmacy_medication_entries set summary = 'x', status = 'closed', outcome = 'accepted', outcome_at = now()
      where id = '92000000-0000-4000-8000-000000000003'`)).rejects.toThrow(/MEDICATION_ENTRY_CLOSED/)
  })

  it('takes addenda and corrections beside a record, never changed afterwards', async () => {
    await as(PHARMACIST, entry(E1, ADA, 'adherence', { summary: 'Good', rating: 'Always' }))
    expect(await fails(PHARMACIST, note(N1, E1, 'correction', 'Actually misses some'))).toMatch(/needs the reason/)
    const [{ r }] = await as(PHARMACIST, note(N1, E1, 'correction', 'Actually misses some', 'Daughter reports'))
    expect(r).toMatchObject({ kind: 'correction', author_name: 'Amina Bello', replayed: false })
    expect((await as(PHARMACIST, note(N1, E1, 'correction', 'Actually misses some', 'Daughter reports')))[0].r.replayed).toBe(true)
    expect(await fails(PHARMACIST, note(N1, E1, 'addendum', 'Other words'))).toMatch(/MEDICATION_CONFLICT/)
    expect(await fails(STRANGER, note('93000000-0000-4000-8000-000000000002', E1, 'addendum', 'x'))).toMatch(/MEDICATION_NOT_FOUND/)
    await expect(db.query(`update pharmacy_medication_entry_notes set body = 'x'`)).rejects.toThrow(/MEDICATION_FIXED/)
    await expect(db.query(`delete from pharmacy_medication_entry_notes`)).rejects.toThrow(/MEDICATION_FIXED/)
    expect((await db.query(`select action from audit_log where action = 'medication.entry_note'`)).rows).toHaveLength(1)
  })
})

describe('who sees and keeps the records', () => {
  beforeEach(async () => {
    await as(PHARMACIST, start(M1, ADA, AMLO))
    await as(PHARMACIST, entry(E1, ADA, 'adherence', { summary: 'Good', rating: 'Always', medication_ids: [M1] }))
  })

  it('shows them to members of the business only', async () => {
    for (const t of ['pharmacy_medications', 'pharmacy_medication_changes', 'pharmacy_medication_entries']) {
      expect((await as(PHARMACIST, `select count(*)::int n from ${t}`))[0].n).toBeGreaterThan(0)
      expect((await as(STRANGER, `select count(*)::int n from ${t}`))[0].n).toBe(0)
      expect(await fails(null, `select count(*) from ${t}`)).toMatch(/permission denied/)
    }
    expect(await fails(PHARMACIST, `select pharmacy_medication_json('${M1}')`)).toMatch(/permission denied/)
    expect(await fails(PHARMACIST, `select pharmacy_clinical_text('{}'::jsonb, 'x', 1, false, 'X')`)).toMatch(/permission denied/)
  })

  it('keeps a patient with medication records from deletion, and refuses a merged-away patient', async () => {
    const [{ r }] = await as(OWNER, `select delete_clients('${BIZ}', array['${ADA}']::uuid[]) r`)
    expect(r.deleted).toBe(0)
    expect(r.kept[0].reasons).toContain('clinical')
    await db.query(`update clients set merged_into_client_id = '${BAYO}' where id = '${ADA}'`)
    expect(await fails(PHARMACIST, start(M2, ADA, METF))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(PHARMACIST, change(M1, 1, 'stop', {}, 'x'))).toMatch(/CLINICAL_PATIENT/)
    expect(await fails(PHARMACIST, note(N1, E1, 'addendum', 'x'))).toMatch(/MEDICATION_NOT_FOUND/)
  })
})
