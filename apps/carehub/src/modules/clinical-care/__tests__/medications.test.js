import { describe, it, expect } from 'vitest'
import {
  medicationLine, splitMedications, EMPTY_MEDICATION, medicationErrors, medicationDetails, formFromConsultationRow, consultationRowsToAdd,
  modifyDetails, changeErrors, changeText, EMPTY_ENTRY, entryErrors, entryDetails, entryLine, outcomeLabel, openEntries, adverseReactions,
  medicationErrorMessage,
} from '../services/medications.js'

const TODAY = '2026-12-13'
const med = (over = {}) => ({ id: 'm1', drug_name: 'Amlodipine', strength: '5 mg', dose: '1 tablet', frequency: 'Once daily', route: 'Oral', duration: '',
  prescriber: '', indication: 'Hypertension', start_date: '2026-11-01', status: 'active', revision: 1, ...over })
const form = (over = {}) => ({ ...EMPTY_MEDICATION, drug_name: 'Amlodipine', start_date: '2026-12-01', ...over })
const entry = (kind, over = {}) => ({ ...EMPTY_ENTRY, summary: 'Checked', ...over, kind })

describe('the medication list', () => {
  it('reads a medicine as one line, leaving out what is blank', () => {
    expect(medicationLine(med())).toBe('Amlodipine 5 mg · 1 tablet · Once daily · Oral')
    expect(medicationLine(med({ strength: '', dose: ' ', route: null }))).toBe('Amlodipine · Once daily')
    expect(medicationLine(null)).toBe('')
  })

  it('puts current medicines first, newest started, and previous ones most recently stopped first', () => {
    const list = [med({ id: 'a', drug_name: 'B', start_date: '2026-01-01' }), med({ id: 'b', drug_name: 'A', start_date: '2026-06-01' }),
      med({ id: 'c', status: 'stopped', stop_date: '2026-03-01' }), med({ id: 'd', status: 'stopped', stop_date: '2026-09-01' })]
    const { current, previous } = splitMedications(list)
    expect(current.map((m) => m.id)).toEqual(['b', 'a'])
    expect(previous.map((m) => m.id)).toEqual(['d', 'c'])
    expect(splitMedications()).toEqual({ current: [], previous: [] })
  })

  it('needs the medicine and a start date up to today, and keeps each detail within its limit', () => {
    expect(medicationErrors({ ...EMPTY_MEDICATION }, TODAY)).toEqual({ drug_name: 'Enter the medicine.', start_date: 'Choose when it was started.' })
    expect(medicationErrors(form({ start_date: '2026-12-14' }), TODAY).start_date).toBe('The start date cannot be in the future.')
    expect(medicationErrors(form({ start_date: '2026-02-30' }), TODAY).start_date).toBe('Enter a valid date.')
    expect(medicationErrors(form({ dose: 'x'.repeat(101) }), TODAY)).toEqual({ dose: 'At most 100 characters.' })
    expect(medicationErrors(form({ start_date: TODAY }), TODAY)).toEqual({})
  })

  it('sends only what was filled in, trimmed', () => {
    expect(medicationDetails(form({ drug_name: ' Amlodipine ', dose: ' 1 tablet', route: '' }))).toEqual({ drug_name: 'Amlodipine', start_date: '2026-12-01', source: 'reported', dose: '1 tablet' })
    expect(medicationDetails(form({ source: 'consultation', consultation_id: 'k1', consultation_row_id: '3' }))).toMatchObject({ consultation_id: 'k1', consultation_row_id: '3' })
  })

  it('offers each medication row of a signed consultation once, prefilling the form and linking the row', () => {
    const signed = { id: 'k1', status: 'signed', consultation_date: '2026-12-10', data: { med_review: { rows: [
      { id: 1, drug: 'Metformin', dose: '500 mg', frequency: 'Twice daily', start_date: '2026-10-01' }, { id: 2, drug: '' }, { id: 3, drug: 'Aspirin', start_date: '2027-01-01' }] } } }
    const draft = { id: 'k2', status: 'draft', data: { med_review: { rows: [{ id: 1, drug: 'Ibuprofen' }] } } }
    const rows = consultationRowsToAdd([signed, draft], [med({ consultation_id: 'k1', consultation_row_id: '1' })])
    expect(rows.map((r) => r.row.drug)).toEqual(['Aspirin'])
    expect(consultationRowsToAdd([signed], []).map((r) => r.row.id)).toEqual([1, 3])
    expect(formFromConsultationRow(signed, signed.data.med_review.rows[0], TODAY)).toMatchObject({
      drug_name: 'Metformin', dose: '500 mg', frequency: 'Twice daily', start_date: '2026-10-01', source: 'consultation', consultation_id: 'k1', consultation_row_id: '1' })
    // A start date in the future is not taken: the consultation's date is.
    expect(formFromConsultationRow(signed, signed.data.med_review.rows[2], TODAY).start_date).toBe('2026-12-10')
  })
})

describe('changing a medicine', () => {
  it('sends only the details that changed, with the date it took effect', () => {
    expect(modifyDetails(med(), { ...med(), dose: '2 tablets', effective_date: '2026-12-12' })).toEqual({ dose: '2 tablets', effective_date: '2026-12-12' })
    expect(modifyDetails(med(), { ...med(), indication: '' })).toEqual({ indication: '' })
  })

  it('needs a reason, a date within the medicine’s life, and for a modification at least one change', () => {
    expect(changeErrors('modify', med(), { ...med(), reason: '' }, TODAY)).toEqual({ reason: 'Give the reason for the change.', form: 'Change at least one detail.' })
    expect(changeErrors('stop', med(), { reason: '' }, TODAY)).toEqual({ reason: 'Give the reason it was stopped.' })
    expect(changeErrors('stop', med(), { reason: 'Cough', stop_date: '2026-10-31' }, TODAY).stop_date).toBe('Choose a date from the start of the medicine up to today.')
    expect(changeErrors('stop', med(), { reason: 'Cough', stop_date: '2026-12-14' }, TODAY).stop_date).toBe('Choose a date from the start of the medicine up to today.')
    expect(changeErrors('modify', med(), { ...med(), dose: '2 tablets', reason: 'Not controlled', effective_date: TODAY }, TODAY)).toEqual({})
  })

  it('reads a change in words', () => {
    expect(changeText({ action: 'started' })).toBe('Started')
    expect(changeText({ action: 'stopped' })).toBe('Stopped')
    expect(changeText({ action: 'modified', before: { dose: '1 tablet', route: '' }, after: { dose: '2 tablets', route: 'Oral' } })).toBe('Dose: 1 tablet → 2 tablets; Route: (none) → Oral')
  })
})

describe('clinical medication records', () => {
  it('needs what each kind of record must have', () => {
    expect(entryErrors('reconciliation', entry('reconciliation', { summary: '' }), TODAY)).toEqual({ summary: 'Write the outcome of the reconciliation.', sources: 'Choose the sources checked.' })
    expect(entryErrors('reconciliation', entry('reconciliation', { sources: ['patient'], items: { m1: { status: 'discrepancy', note: '' } } }), TODAY)).toEqual({ item_m1: 'Describe the discrepancy.' })
    expect(entryErrors('adherence', entry('adherence', { rating: 'Rarely' }), TODAY)).toEqual({ rating: 'Choose how well the patient takes the medicines.' })
    expect(Object.keys(entryErrors('adr', entry('adr'), TODAY))).toEqual(['reaction', 'severity', 'action', 'suspected_drug'])
    expect(entryErrors('adr', entry('adr', { reaction: 'Rash', severity: 'mild', action: 'stopped', medication_ids: ['m1'], onset_date: '2026-12-20' }), TODAY)).toEqual({ onset_date: 'Choose a date up to today.' })
    expect(entryErrors('drp', entry('drp'), TODAY)).toEqual({ category: 'Choose the category.' })
    expect(entryErrors('interaction', entry('interaction', { severity: 'major', medication_ids: ['m1'] }), TODAY)).toEqual({ medication_ids: 'Choose two medicines, or one and name the other.' })
    expect(entryErrors('interaction', entry('interaction', { severity: 'major', medication_ids: ['m1'], other_drug: 'Alcohol' }), TODAY)).toEqual({})
    expect(entryErrors('intervention', entry('intervention'), TODAY)).toEqual({ type: 'Choose what the intervention was.', recipient: 'Choose who it was made to.' })
    expect(entryErrors('therapy_review', entry('therapy_review', { next_review_date: '2026-12-12' }), TODAY)).toEqual({ next_review_date: 'Choose a date from today on.' })
    expect(entryErrors('drp', entry('drp', { category: 'safety', entry_date: '2026-12-14' }), TODAY)).toEqual({ entry_date: 'Choose a date up to today.' })
  })

  it('sends only the keys the kind allows, and the reconciled medicines that were checked', () => {
    const f = entry('reconciliation', { sources: ['patient', 'prescription'], items: { m1: { status: 'confirmed', note: ' ' }, m2: { status: 'discrepancy', note: 'Takes 2' }, m3: { status: '' } },
      rating: 'Always', medication_ids: [] })
    expect(entryDetails('reconciliation', f)).toEqual({ summary: 'Checked', sources: ['patient', 'prescription'],
      items: [{ medication_id: 'm1', status: 'confirmed' }, { medication_id: 'm2', status: 'discrepancy', note: 'Takes 2' }] })
    expect(entryDetails('drp', entry('drp', { category: 'safety', reaction: 'ignored', medication_ids: ['m1'], programme_id: 'p1' }))).toEqual({
      summary: 'Checked', medication_ids: ['m1'], programme_id: 'p1', category: 'safety' })
  })

  it('reads a saved record in a line, naming the medicines', () => {
    const byId = { m1: med(), m2: med({ id: 'm2', drug_name: 'Simvastatin' }) }
    expect(entryLine({ kind: 'reconciliation', details: { items: [{ status: 'confirmed' }, { status: 'discrepancy' }] } })).toBe('2 medicines checked · 1 discrepancy')
    expect(entryLine({ kind: 'reconciliation', details: { items: [{ status: 'confirmed' }] } })).toBe('1 medicine checked · no discrepancy')
    expect(entryLine({ kind: 'adr', medication_ids: ['m1'], details: { reaction: 'Ankle swelling', severity: 'moderate' } }, byId)).toBe('Ankle swelling · Moderate · Amlodipine')
    expect(entryLine({ kind: 'interaction', medication_ids: ['m1', 'm2'], details: { severity: 'major' } }, byId)).toBe('Amlodipine + Simvastatin · Major')
    expect(entryLine({ kind: 'intervention', details: { type: 'referral', recipient: 'prescriber' } })).toBe('Referral · to the prescriber')
    expect(entryLine({ kind: 'drp', medication_ids: ['gone'], details: { category: 'safety' } }, byId)).toBe('Safety')
    expect(outcomeLabel({ kind: 'drp', outcome: 'not_accepted' })).toBe('Recommendation not accepted')
  })

  it('lists open records oldest first and adverse reactions newest first', () => {
    const list = [{ id: 'a', kind: 'drp', status: 'open', created_at: '2026-12-02' }, { id: 'b', kind: 'intervention', status: 'open', created_at: '2026-12-01' },
      { id: 'c', kind: 'drp', status: 'closed', created_at: '2026-11-01' }, { id: 'd', kind: 'adr', status: 'recorded', entry_date: '2026-10-01' }, { id: 'e', kind: 'adr', status: 'recorded', entry_date: '2026-12-01' }]
    expect(openEntries(list).map((e) => e.id)).toEqual(['b', 'a'])
    expect(adverseReactions(list).map((e) => e.id)).toEqual(['e', 'd'])
  })

  it('says what went wrong in words, and passes the database’s own explanation through', () => {
    expect(medicationErrorMessage(new Error('Supabase error (400): MEDICATION_INVALID: the start date cannot be in the future'))).toBe('The start date cannot be in the future.')
    expect(medicationErrorMessage(new Error('Supabase error (400): MEDICATION_LINK: that consultation is not signed.'))).toBe('That consultation is not signed.')
    expect(medicationErrorMessage(new Error('Supabase error (409): MEDICATION_STALE: x'))).toMatch(/changed by someone else/)
    expect(medicationErrorMessage(new Error('MEDICATION_STOPPED: x'))).toMatch(/add it as a new medicine/)
    expect(medicationErrorMessage(new Error('MEDICATION_ENTRY_CLOSED: x'))).toMatch(/already recorded/)
    expect(medicationErrorMessage(new Error('CLINICAL_PATIENT: x'))).toBe('That patient was not found in this business.')
    expect(medicationErrorMessage(new Error('Failed to fetch'))).toMatch(/Check your connection/)
  })
})
