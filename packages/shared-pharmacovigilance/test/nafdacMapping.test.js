import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  mapToNafdac, entrySheet, issueSummary, safeIssues, openChecks, NAFDAC_CHECKLIST, COUNTRIES, ageText, durationText, withStored, ROUTES, PROFESSIONS, MEDICINE_ACTIONS,
  AGE_UNITS, REACTION_OUTCOMES, REGULATORY_TRANSITIONS, REGULATORY_STATUS_INFO, REGISTER_LABELS, answersForChoice, seriousnessChoice,
} from '../src/index.js'

const no = { seriousness_death: false, seriousness_life_threatening: false, seriousness_hospitalization: false, seriousness_disability: false, seriousness_congenital_anomaly: false, seriousness_other_medically_important: false, seriousness_unknown: [] }
const bundle = (over = {}) => ({
  report: { patient_identifier: 'S.T.', patient_gender: 'female', patient_age: 6, patient_age_unit: 'month', patient_weight_kg: 7.4, case_narrative_summary: '  Rash, then\nfever ', reporter_qualification: 'pharmacist', reporter_given_name: 'Synthetic', reporter_family_name: 'Tester', reporter_email: 'synthetic@example.org', reporter_phone: '+234 800 000 0000', reporter_email_receipt: true, reaction_country: 'NG', patient_medical_history: 'Asthma', comorbidities: 'Smoker', additional_comments: 'None', ...over.report },
  products: over.products || [{ product_brand_name: 'Testcillin', manufacturer: 'Test Labs', batch_lot_number: 'B1', dose: '5 ml', frequency: 'twice daily', route: 'Oral', start_date: '2026-01-01', stop_date: '2026-01-05', duration_value: 4, duration_unit: 'day', indication: 'Fever', action_taken: 'stopped' }],
  meds: over.meds || [],
  reactions: over.reactions || [{ reaction_description: 'Rash', onset_date: '2026-01-02', end_date: '2026-01-04', duration_value: 2, duration_unit: 'day', ...no }],
})
const map = (over) => mapToNafdac(bundle(over), { today: '2026-02-01' })
const codes = (m) => safeIssues(m).map((i) => `${i.code}:${i.section}${i.index ?? ''}.${i.field}`)

describe('mapping a report to NAFDAC’s form', () => {
  it('uses the exact options, keeps the wording, and is ready when everything is known', () => {
    const m = map()
    expect(codes(m)).toEqual([])
    expect(m.ready).toBe(true)
    expect(m.patient).toMatchObject({ initials: 'S.T.', sex: 'Female', country: 'Nigeria', age: 6, ageUnit: 'Month', weightKg: 7.4, dateOfBirth: null })
    expect(m.description).toBe('  Rash, then\nfever ')
    expect(m.history).toBe('Asthma\nSmoker')
    expect(m.medicines[0]).toMatchObject({ suspected: true, dosage: '5 ml, twice daily', route: 'Oral', durationUnit: 'Day', actionTaken: 'Stopped taking the medicine' })
    expect(m.reporter).toMatchObject({ profession: 'Pharmacist', telephone: '+234 800 000 0000', emailReceipt: true })
  })
  it('needs a date of birth or an age with its unit, and never assumes years', () => {
    expect(codes(map({ report: { patient_age_unit: null } }))).toEqual(['missing:patient.patient_age_unit'])
    expect(codes(map({ report: { patient_age: null, patient_age_unit: null, patient_age_group: 'adult' } }))).toEqual(['missing:patient.patient_age'])
    expect(map({ report: { patient_age: null, patient_age_unit: null, patient_dob: '1990-02-28' } }).ready).toBe(true)
    expect(map({ report: { patient_age: 0 } }).patient.age).toBe(0)
  })
  it('refuses dates that are incomplete, impossible, in the future or in the wrong order', () => {
    const dob = (patient_dob) => codes(map({ report: { patient_dob } }))
    for (const d of ['1990', '1990-02', '1990-02-30', '2026-02-02', '28/02/1990']) expect(dob(d)).toEqual(['invalid:patient.patient_dob'])
    expect(codes(map({ reactions: [{ reaction_description: 'Rash', onset_date: '2026-01-05', end_date: '2026-01-02', ...no }] }))).toEqual(['invalid:reactions0.end_date'])
  })
  it('several reactions: criteria only for a serious one, in the form’s words; not established is not No', () => {
    const m = map({ reactions: [
      { reaction_description: 'Rash', onset_date: '2026-01-02', ...no },
      { reaction_description: 'Collapse', onset_date: '2026-01-02', ...no, seriousness_life_threatening: true, seriousness_hospitalization: true },
      { reaction_description: 'Fever', onset_date: '2026-01-02', ...no, seriousness_unknown: ['death'] },
    ] })
    expect(m.reactions.map((x) => [x.serious, x.criteria])).toEqual([['No', []], ['Yes', ['Life threatening', 'Caused/prolonged hospitalisation']], [null, []]])
    expect(codes(m)).toEqual(['missing:reactions2.seriousness'])
  })
  it('several medicines: suspected or not is kept for each, and an ongoing one needs no end', () => {
    const m = map({ products: [{ product_brand_name: 'A' }, { product_brand_name: 'B', start_date: '2026-01-01' }], meds: [{ name: 'Herbal tea', route: 'Oral', action_taken: 'not_applicable' }] })
    expect(m.medicines.map((x) => [x.name, x.suspected, x.endDate])).toEqual([['A', true, null], ['B', true, null], ['Herbal tea', false, null]])
    expect(m.ready).toBe(true)
  })
  it('never translates what it does not know', () => {
    const one = (p) => codes(map({ products: [{ product_brand_name: 'A', ...p }] }))
    expect(one({ route: 'by mouth' })).toEqual(['unmappable:medicines0.route'])
    expect(one({ route: 'Topical' })).toEqual(['unverified:medicines0.route'])
    expect(one({ route: 'IV' })).toEqual([])
    expect(map({ products: [{ product_brand_name: 'A', route: 'Subcutaneous' }] }).medicines[0].route).toBe('Injection under skin (Subcutaneous)')
    expect(one({ action_taken: 'withdrawn' })).toEqual(['unmappable:medicines0.action_taken'])
    expect(one({ duration_value: 3, duration_unit: 'minute' })).toEqual([])
    expect(one({ duration_value: 3, duration_unit: 'fortnight' })).toEqual(['unmappable:medicines0.duration_unit'])
    expect(one({ duration_value: 3 })).toEqual(['missing:medicines0.duration_unit'])
    const reaction = (x) => codes(map({ reactions: [{ reaction_description: 'Rash', onset_date: '2026-01-02', ...no, ...x }] }))
    expect(reaction({ duration: 'about 3 days' })).toEqual(['unmappable:reactions0.duration_value'])
    expect(reaction({ outcome: 'better' })).toEqual(['unmappable:reactions0.outcome'])
    expect(REACTION_OUTCOMES.map((o) => o.nafdac)).toEqual(['Recovered/Resolved', 'Recovering/Resolving', 'Not Recovered/Not Resolved', 'Recovered with some lasting effects', 'Fatal', 'Unknown'])
    expect(codes(map({ report: { reaction_country: 'XX' } }))).toEqual(['unmappable:patient.reaction_country'])
    expect(codes(map({ report: { reporter_qualification: 'wizard' } }))).toEqual(['unmappable:reporter.reporter_qualification'])
  })
  it('earlier professions belong to one of the form’s four', () => {
    const p = (q) => map({ report: { reporter_qualification: q } }).reporter.profession
    expect(['nurse', 'caregiver'].map(p)).toEqual(['Other Health Professional', 'Consumer or other Non-Health Professional'])
    expect(PROFESSIONS.map((x) => x.nafdac)).toEqual(['Physician', 'Pharmacist', 'Other Health Professional', 'Consumer or other Non-Health Professional'])
    expect(MEDICINE_ACTIONS.map((x) => x.nafdac)).toEqual(['Stopped taking the medicine', 'Dose reduced', 'Dose increased', 'Dose not changed', 'Unknown', 'Not applicable'])
    expect(AGE_UNITS.map((x) => x.nafdac)).toEqual(['Year', 'Month', 'Week', 'Day', 'Hour'])
  })
  it('reports what is missing or wrong about the reporter and an empty report', () => {
    expect(codes(map({ report: { reporter_given_name: null, reporter_family_name: null, reporter_name: 'Synthetic Tester' } }))).toEqual(['unmappable:reporter.reporter_name'])
    expect(codes(map({ report: { reporter_email: 'nope' } }))).toEqual(['invalid:reporter.reporter_email'])
    expect(codes(map({ report: { reporter_email: '' } }))).toEqual(['missing:reporter.reporter_email'])
    expect(codes(map({ report: { patient_gender: 'male', patient_pregnant: true } }))).toEqual(['invalid:patient.patient_pregnant'])
    expect(codes(map({ report: { patient_gender: 'unknown', patient_lactating: true } }))).toEqual(['invalid:patient.patient_pregnant'])
    expect(codes(map({ report: { reporter_email: '', reporter_phone: '', reporter_email_receipt: false } }))).toEqual(['missing:reporter.reporter_phone'])
    expect(codes(mapToNafdac({ report: {} }))).toEqual(['missing:patient.patient_identifier', 'missing:patient.patient_gender', 'missing:patient.patient_age', 'missing:patient.reaction_country', 'missing:description.case_narrative_summary', 'missing:reactions.reaction_description', 'missing:medicines.medicines', 'missing:reporter.reporter_qualification', 'missing:reporter.reporter_phone'])
  })
  it('what the form requires and would otherwise fill in by itself is asked for', () => {
    expect(codes(map({ report: { reaction_country: null } }))).toEqual(['missing:patient.reaction_country'])
    expect(codes(map({ report: { case_narrative_summary: ' ' } }))).toEqual(['missing:description.case_narrative_summary'])
    expect(codes(map({ reactions: [{ reaction_description: 'Rash', ...no }] }))).toEqual(['missing:reactions0.onset_date'])
  })
  it('the other medically important condition keeps its description, only while it is chosen', () => {
    const one = (x) => map({ reactions: [{ reaction_description: 'Rash', onset_date: '2026-01-02', ...no, seriousness_other_detail: 'Seizure', ...x }] }).reactions[0].otherDetail
    expect([one({ seriousness_other_medically_important: true }), one({})]).toEqual(['Seizure', null])
  })
  it('the summary for logs names fields and never what the report says', () => {
    const m = map({ report: { patient_dob: 'SECRET-1', reporter_email: 'SECRET-2' }, products: Array.from({ length: 30 }, () => ({ product_brand_name: 'A', route: 'SECRET-3' })) })
    expect(JSON.stringify(safeIssues(m)) + issueSummary(m)).not.toMatch(/SECRET/)
    expect(issueSummary(m).length).toBeLessThanOrEqual(300)
    expect(issueSummary(m)).toMatch(/32 in all/)
  })
  it('the sheet for entry by hand shows what is recorded, and says where a person decides', () => {
    const sheet = entrySheet(map({ products: [{ product_brand_name: 'A', route: 'by mouth' }] }))
    const route = sheet.find((x) => x.title === 'Medicine 1').rows.find((x) => x.label === 'Route')
    expect(route.value).toBe('by mouth')
    expect(route.note).toMatch(/not one of the options/)
    expect(sheet.map((x) => x.title)).toEqual(['Patient', 'What happened', 'Reaction 1', 'Medicine 1', 'Other information', 'Reporter'])
  })
})

describe('options and checks', () => {
  it('every ISO country once with the form’s spelling, and twelve things to verify', () => {
    expect(new Set(COUNTRIES.map((c) => c.value)).size).toBe(249)
    expect(COUNTRIES.find((c) => c.value === 'NG').nafdac).toBe('Nigeria')
    expect(COUNTRIES.find((c) => c.value === 'GB')).toMatchObject({ label: 'United Kingdom', nafdac: 'United Kingdom of Great Britain and Northern Ireland (the)' })
    expect(COUNTRIES.every((c) => c.nafdac)).toBe(true)
    expect(NAFDAC_CHECKLIST).toHaveLength(12)
    expect(openChecks().map((c) => c.id)).toEqual(['confirmation', 'reference_format', 'acknowledgement', 'automation_permitted'])
  })
  it('keeps a stored value selectable and says when a unit is not recorded', () => {
    expect(withStored(ROUTES, 'by mouth').at(-1)).toMatchObject({ value: 'by mouth', label: 'by mouth' })
    expect(withStored(ROUTES, 'Oral')).toBe(ROUTES)
    expect([ageText({ patient_age: 34 }), ageText({ patient_age: 1, patient_age_unit: 'day' }), ageText({})]).toEqual(['34 (unit not recorded)', '1 day', ''])
    expect([durationText({ duration_value: 3, duration_unit: 'day' }), durationText({ duration: 'a while' })]).toEqual(['3 days', 'a while'])
  })
  it('“Was it serious?” is read from the six answers and never turns not sure into no', () => {
    for (const c of ['no', 'not_sure', '']) expect(seriousnessChoice(answersForChoice(c))).toBe(c)
    expect(Object.values(answersForChoice('yes'))).not.toContain('yes')
    expect(answersForChoice('yes', { ...answersForChoice('no'), death: 'yes' }).death).toBe('yes')
  })
  it('the states and their transitions are the database’s', () => {
    const sql = readFileSync(new URL('../../../supabase/migrations/carehub_20270460_adr_nafdac_submission_queue.sql', import.meta.url), 'utf8')
    const guard = {}
    for (const [, from, list, one] of sql.matchAll(/v_from = '(\w+)'\s+AND NEW\.status (?:IN \(([^)]*)\)|= '(\w+)')/g)) guard[from] = one ? [one] : list.replace(/'/g, '').split(',')
    expect(REGULATORY_TRANSITIONS).toEqual(guard)
    expect(Object.keys(REGISTER_LABELS).sort()).toEqual(Object.keys(REGULATORY_STATUS_INFO).sort())
  })
})
