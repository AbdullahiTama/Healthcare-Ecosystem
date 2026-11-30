// Patient and encounter foundation (carehub_20270212): the Patient Records screen's pure rules.
import { describe, it, expect } from 'vitest'
import {
  encounterProblem, encounterFields, timelineEntries, timelineKinds, encounterRows, documentRows, documentProblem, amendmentProblem,
  allergyRows, duplicateRows, recordSections, ENCOUNTER_TYPES,
} from './record.js'
import { hospitalErrorMessage } from './index.js'

describe('encounter details', () => {
  it('mirrors the database: no inpatient at registration, a referral names its source, a follow-up names its earlier visit', () => {
    expect(ENCOUNTER_TYPES.map((t) => t.value)).not.toContain('inpatient')
    expect(encounterProblem({})).toBe('')
    expect(encounterProblem({ encounterType: 'inpatient' })).toMatch(/kind of visit/)
    expect(encounterProblem({ source: 'web' })).toMatch(/arrived/)
    expect(encounterProblem({ source: 'referral' })).toMatch(/referred/)
    expect(encounterProblem({ encounterType: 'follow_up' })).toMatch(/earlier visit/)
    expect(encounterProblem({ encounterType: 'follow_up', previousEncounterId: 'e1' })).toBe('')
  })

  it('sends only the fields that apply', () => {
    expect(encounterFields({ encounterType: 'emergency', source: 'walk_in', referralSource: 'x', previousEncounterId: 'e1' }))
      .toEqual({ encounter_type: 'emergency', source: 'walk_in' })
    expect(encounterFields({ encounterType: 'follow_up', source: 'referral', referralSource: ' GH Ikeja ', previousEncounterId: 'e1' }))
      .toEqual({ encounter_type: 'follow_up', source: 'referral', referral_source: 'GH Ikeja', previous_encounter_id: 'e1' })
  })
})

describe('timeline and visits', () => {
  it('labels each kind, keeps unknown kinds, and lists the kinds present in a stable order', () => {
    const rows = timelineEntries([
      { at: '2026-11-29T10:05:00Z', kind: 'result', title: 'Lab results', ref_id: 'r1' },
      { at: '2026-11-29T09:00:00Z', kind: 'encounter', title: 'Outpatient visit REG-1', ref_id: 'e1', encounter_id: 'e1' },
      { kind: 'new_kind', title: 'x' }, null,
    ])
    expect(rows[0]).toMatchObject({ label: 'Result', pill: 'green', at: '2026-11-29 10:05', title: 'Lab results' })
    expect(rows[2]).toMatchObject({ label: 'new_kind', pill: 'gray' })
    expect(timelineKinds(rows)).toEqual(['encounter', 'result'])
    expect(timelineEntries('not a list')).toEqual([])
  })

  it('reads visits with their type, source and routes', () => {
    const [v] = encounterRows([{ id: 'e1', reg_no: 'REG-1', status: 'at_doctor', encounter_type: 'emergency', source: 'referral', referral_source: 'GH',
      created_at: '2026-11-29T09:00:00Z', closed_at: null, routes: [{ from_department: 'OPD', to_department: 'Cardiology', reason: 'Chest pain', routed_by_name: 'Rita' }] }])
    expect(v).toMatchObject({ open: true, type: 'Emergency', source: 'Referral', referralSource: 'GH', routes: [{ from: 'OPD', to: 'Cardiology', reason: 'Chest pain', by: 'Rita' }] })
  })
})

describe('documents', () => {
  it('keeps the signed text as signed with its amendments, and authorship with role', () => {
    const [d] = documentRows([{ id: 'd1', note_type: 'progress_note', title: 'Ward round', body: 'Original', status: 'signed', author_name: 'Dr Dayo',
      author_role: 'Doctor', signed_by_name: 'Dr Dayo', signed_at: '2026-11-29T10:00:00Z', mine: true,
      amendments: [{ id: 'a1', kind: 'correction', body: 'Fixed', reason: 'Typo', author_name: 'Dr Dayo', author_role: 'Doctor' }] }])
    expect(d).toMatchObject({ signed: true, body: 'Original', typeLabel: 'Progress note', author: 'Dr Dayo, Doctor', signedAt: '2026-11-29 10:00',
      amendments: [{ kind: 'correction', body: 'Fixed', reason: 'Typo', author: 'Dr Dayo, Doctor' }] })
  })

  it('checks a document and an amendment before sending; a correction needs a reason', () => {
    expect(documentProblem({ title: '', body: 'x' })).toMatch(/title/)
    expect(documentProblem({ title: 't', body: ' ' })).toMatch(/text/)
    expect(documentProblem({ title: 't', body: 'x' })).toBe('')
    expect(amendmentProblem({ kind: 'addendum', body: 'x' })).toBe('')
    expect(amendmentProblem({ kind: 'correction', body: 'x', reason: '' })).toMatch(/reason/)
  })
})

describe('allergies, duplicates and sections', () => {
  it('lists active allergies first', () => {
    expect(allergyRows([{ id: 1, substance: 'A', status: 'entered_in_error' }, { id: 2, substance: 'B', status: 'active' }]).map((a) => a.substance)).toEqual(['B', 'A'])
  })

  it('explains why a record may be a duplicate', () => {
    expect(duplicateRows([{ client_id: 'c1', full_name: 'Ada', reasons: ['same_phone', 'same_name_and_birth_date'], exact: true }])[0])
      .toMatchObject({ exact: true, reasons: ['same phone number', 'same name and date of birth'] })
  })

  it('offers each part of the record to the modules that may read it; only the owner merges', () => {
    expect(recordSections(['reception'])).toMatchObject({ timeline: true, documents: false, allergies: false, duplicates: true, merge: false, route: true })
    expect(recordSections(['rx_inbox'])).toMatchObject({ timeline: true, documents: false, allergies: true, writeAllergies: false, route: false })
    expect(recordSections(['triage'])).toMatchObject({ documents: true, writeDocuments: true, writeAllergies: true, duplicates: false })
    expect(recordSections([])).toMatchObject({ timeline: false })
    expect(recordSections([], { isOwner: true })).toMatchObject({ timeline: true, documents: true, merge: true })
  })

  it('shows the database\'s staff messages for the new functions, and hides anything else', () => {
    expect(hospitalErrorMessage(new Error('Supabase error (400): A signed document cannot be edited; add an addendum or a correction.'), 'x')).toMatch(/signed document/)
    expect(hospitalErrorMessage(new Error('Supabase error (400): This record is also used for sales outside the hospital, so it cannot be merged here.'), 'x')).toMatch(/sales/)
    expect(hospitalErrorMessage(new Error('Supabase error (500): syntax error at or near'), 'fallback')).toBe('fallback')
  })
})
