import { describe, it, expect } from 'vitest'
import { assessIcsrQuality, assessSeriousness, SERIOUSNESS_CRITERIA, seriousnessLabel, ICSR_RULE_VERSION, isMeaningful } from '../src/index.js'

const no = Object.fromEntries(SERIOUSNESS_CRITERIA.map((c) => [c.column, false]))
const full = () => ({
  report: { patient_identifier: 'A.B.', patient_age: 34, patient_gender: 'female', reporter_name: 'Ada', reporter_qualification: 'pharmacist' },
  products: [{ product_brand_name: 'Ampiclox', product_generic_name: 'ampicillin', manufacturer: 'Acme', batch_lot_number: 'B1', dose: '500 mg', route: 'oral', indication: 'Sore throat', start_date: '2026-01-01' }],
  reactions: [{ reaction_description: 'Rash', onset_date: '2026-01-02', outcome: 'recovered', severity: 'mild', ...no, seriousness_unknown: [] }],
})
const missing = (b, opts) => assessIcsrQuality(b, opts).missingMinimum.map((m) => m.id)

describe('the four minimum elements', () => {
  it('a full report is complete and carries the rule version', () => {
    const q = assessIcsrQuality(full())
    expect(q).toMatchObject({ overall: 'complete', minimumMet: true, warnings: [], ruleVersion: ICSR_RULE_VERSION })
    expect(q.destination.ready).toBe(true)
  })
  it.each([
    ['patient', (b) => { b.report = { reporter_name: 'Ada' } }],
    ['reporter', (b) => { b.report = { patient_age: 3 } }],
    ['product', (b) => { b.products = [] }],
    ['reaction', (b) => { b.reactions = [] }],
  ])('without the %s it is not a valid case', (id, strip) => {
    const b = full(); strip(b)
    expect(missing(b)).toEqual([id])
    expect(assessIcsrQuality(b).overall).toBe('incomplete')
  })
  it('placeholders do not count', () => {
    const b = full()
    b.report = { patient_identifier: 'Unknown', patient_gender: 'unknown', reporter_name: 'N/A' }
    b.products = [{ product_brand_name: '(unspecified product)' }]
    b.reactions = [{ reaction_description: ' - ' }]
    expect(missing(b)).toEqual(['patient', 'reporter', 'reaction', 'product'])
  })
  it('age zero identifies a neonate, and a word containing "na" is not a placeholder', () => {
    const b = full(); b.report = { patient_age: 0, reporter_name: 'Nana' }
    expect(missing(b)).toEqual([])
    expect(isMeaningful('Naproxen')).toBe(true)
  })
  it('a masked reporter is judged by the server’s answer', () => {
    const b = full(); b.report = { patient_age: 3 }
    expect(missing(b, { reporterIdentifiable: true })).toEqual([])
    expect(missing(b, { reporterIdentifiable: false })).toEqual(['reporter'])
  })
  it('a valid case with gaps stays valid: gaps are named, not blocking', () => {
    const b = full(); b.products[0].batch_lot_number = ''; b.reactions[0].onset_date = null
    const q = assessIcsrQuality(b)
    expect(q).toMatchObject({ overall: 'minimum_met', minimumMet: true })
    expect(q.missingRegulatory.map((x) => x.field)).toEqual(['product_batch'])
    expect(q.missingClinical.map((x) => x.field)).toEqual(['reaction_onset'])
    expect(q.destination).toMatchObject({ ready: false })
  })
  it('keeps internal acceptance separate from minimum validity', () => {
    expect(assessIcsrQuality(full()).submission).toBeNull()
    expect(assessIcsrQuality(full(), { submissionMissing: ['Severity'] })).toMatchObject({ minimumMet: true, submission: { ready: false, missing: ['Severity'] } })
  })
  it('never changes what the reporter wrote', () => {
    const b = full(); const copy = structuredClone(b)
    assessIcsrQuality(b)
    expect(b).toEqual(copy)
  })
})

describe('seriousness', () => {
  it.each(SERIOUSNESS_CRITERIA.map((c) => [c.key, c.column]))('%s alone makes the case serious', (key, column) => {
    const s = assessSeriousness([{ ...no, [column]: true }])
    expect(s.serious).toBe(true)
    expect(s.met.map((c) => c.key)).toEqual([key])
  })
  it.each(SERIOUSNESS_CRITERIA.map((c) => [c.key]))('"not sure" about %s is never read as no', (key) => {
    const s = assessSeriousness([{ ...no, seriousness_unknown: [key] }])
    expect(s.serious).toBeNull()
    expect(s.criteria.find((c) => c.key === key).answer).toBe('not_sure')
    expect(seriousnessLabel(s.serious)).toBe('Seriousness not established')
  })
  it('six clear answers of no are not serious; unanswered is not known', () => {
    expect(assessSeriousness([no]).serious).toBe(false)
    expect(assessSeriousness([{}]).serious).toBeNull()
    expect(assessSeriousness([]).serious).toBeNull()
  })
  it('one serious reaction makes the case serious whatever the others say', () => {
    expect(assessSeriousness([no, { ...no, seriousness_disability: true }]).serious).toBe(true)
  })
  it('severity never decides seriousness; it only asks for a check', () => {
    const b = full(); b.reactions[0].severity = 'severe'
    const q = assessIcsrQuality(b)
    expect(q.seriousness.serious).toBe(false)
    expect(q.warnings.map((w) => w.code)).toEqual(['severe_not_serious'])
  })
  it('a fatal outcome does not set the death criterion, it raises a warning', () => {
    const b = full(); b.reactions[0].outcome = 'fatal'
    const q = assessIcsrQuality(b)
    expect(q.seriousness.serious).toBe(false)
    expect(q.warnings.map((w) => w.code)).toContain('fatal_without_death')
  })
  it('dates that contradict each other are flagged', () => {
    const b = full(); b.reactions[0].onset_date = '2025-12-01'; b.products[0].stop_date = '2025-11-01'
    expect(assessIcsrQuality(b).warnings.map((w) => w.code)).toEqual(['onset_before_start', 'stop_before_start'])
  })
})
