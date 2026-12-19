import { describe, it, expect } from 'vitest'
import {
  CONDITIONS, conditionByKey, conditionName, intervalLabel, TARGET_FIELDS, targetErrors, targetsFromForm, targetsToForm, targetsText, targetLines,
  targetCheck, EMPTY_CONDITION, conditionErrors, conditionDetails, planToForm, planDetails, planErrors, statusErrors, changeText, EMPTY_REVIEW,
  defaultNextReview, reviewErrors, reviewDetails, sortReviews, reviewState, splitConditions, dueList, chronicErrorMessage, addDays,
  CONDITION_TERMS, conditionTerms, mentionsCondition, linkedRecords,
} from '../services/chronic.js'

const TODAY = '2026-12-14'
const HTN = { id: 'k1', condition: 'hypertension', condition_label: '', diagnosed_date: '2024-03-01', diagnosed_by: 'Dr Okafor', monitoring: 'BP every visit',
  goals: 'Below 140/90', review_interval_days: 30, next_review_date: '2027-01-13', targets: { bp_systolic_max: 140, bp_diastolic_max: 90 },
  status: 'active', revision: 1 }
const form = (over = {}) => ({ ...EMPTY_CONDITION, condition: 'diabetes', ...over })
const review = (over = {}) => ({ ...EMPTY_REVIEW, control: 'well', ...over })

describe('conditions', () => {
  it('names a condition by its short name and detail, and an other condition by its own name', () => {
    expect(conditionName(HTN)).toBe('Hypertension')
    expect(conditionName({ condition: 'diabetes', condition_label: ' Type 2 ' })).toBe('Diabetes: Type 2')
    expect(conditionName({ condition: 'other', condition_label: 'Gout' })).toBe('Gout')
    expect(conditionName({ condition: 'other', condition_label: '' })).toBe('Other condition')
    expect(conditionByKey('unknown').key).toBe('other')
    expect(CONDITIONS.map((c) => c.key)).toEqual(['hypertension', 'diabetes', 'asthma', 'heart_disease', 'sickle_cell', 'epilepsy', 'thyroid', 'kidney', 'other'])
  })

  it('offers the targets of each condition, blood pressure as the pair', () => {
    expect(TARGET_FIELDS('hypertension')).toEqual(['bp_systolic_max', 'bp_diastolic_max', 'weight_kg'])
    expect(TARGET_FIELDS('asthma')).toEqual(['peak_flow_min'])
    expect(intervalLabel(90)).toBe('Every 3 months')
    expect(intervalLabel(21)).toBe('Every 21 days')
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02')
  })
})

describe('targets', () => {
  it('checks each target against the database’s ranges, and blood pressure as a pair', () => {
    expect(targetErrors({ bp_systolic_max: '140' })).toEqual({ bp_diastolic_max: 'Give both the systolic and the diastolic target.' })
    expect(targetErrors({ bp_diastolic_max: '90' })).toEqual({ bp_systolic_max: 'Give both the systolic and the diastolic target.' })
    expect(targetErrors({ bp_systolic_max: '90', bp_diastolic_max: '90' })).toEqual({ bp_systolic_max: 'The systolic target must be higher than the diastolic.' })
    expect(targetErrors({ bp_systolic_max: '140.5', bp_diastolic_max: '90' })).toEqual({ bp_systolic_max: 'Enter a whole number.' })
    expect(targetErrors({ hba1c_max: '15' })).toEqual({ hba1c_max: 'Between 4 and 14 %.' })
    expect(targetErrors({ glucose_fasting_max: 'seven' })).toEqual({ glucose_fasting_max: 'Enter a number.' })
    expect(targetErrors({ other_target: 'x'.repeat(501) })).toEqual({ other_target: 'At most 500 characters.' })
    expect(targetErrors({ bp_systolic_max: '140', bp_diastolic_max: '90', glucose_fasting_max: '7,5' })).toEqual({})
  })

  it('sends only the targets filled in, as numbers, and reads them back into the form', () => {
    expect(targetsFromForm({ ...targetsToForm(), bp_systolic_max: '140', bp_diastolic_max: '90', glucose_fasting_max: '7,5', other_target: ' Walk daily ' }))
      .toEqual({ bp_systolic_max: 140, bp_diastolic_max: 90, glucose_fasting_max: 7.5, other: 'Walk daily' })
    expect(targetsToForm({ hba1c_max: 7, other: 'x' })).toMatchObject({ hba1c_max: '7', other_target: 'x', bp_systolic_max: '' })
  })

  it('reads the targets in words and draws them on the matching charts, in the chart’s unit', () => {
    expect(targetsText({ bp_systolic_max: 140, bp_diastolic_max: 90, glucose_fasting_max: 7, other: 'Walk daily' }))
      .toBe('Blood pressure below 140/90 mmHg · Fasting glucose up to 7 mmol/L · Walk daily')
    expect(targetsText({})).toBe('')
    expect(targetLines('blood_pressure', HTN.targets)).toEqual([{ value: 140, label: 'Target 140' }, { value: 90, label: 'Target 90' }])
    expect(targetLines('blood_glucose', { glucose_fasting_max: 7 }, 'mg/dL')).toEqual([{ value: 126, label: 'Fasting target 126' }])
    expect(targetLines('other:peak flow', { peak_flow_min: 350 })).toEqual([{ value: 350, label: 'Target 350' }])
    expect(targetLines('pulse', HTN.targets)).toEqual([])
  })

  it('says whether a reading meets the plan’s target, and nothing without one', () => {
    expect(targetCheck({ measure: 'blood_pressure', value: 138, value2: 88 }, HTN.targets)).toEqual({ met: true, text: 'Within target' })
    expect(targetCheck({ measure: 'blood_pressure', value: 140, value2: 80 }, HTN.targets)).toEqual({ met: false, text: 'Above target' })
    expect(targetCheck({ measure: 'blood_glucose', value: 126, unit: 'mg/dL', context: 'fasting' }, { glucose_fasting_max: 7 })).toEqual({ met: true, text: 'Within target' })
    expect(targetCheck({ measure: 'blood_glucose', value: 9, unit: 'mmol/L', context: 'random' }, { glucose_fasting_max: 7 })).toBe(null)
    expect(targetCheck({ measure: 'other', label: 'Peak flow', value: 300 }, { peak_flow_min: 350 })).toEqual({ met: false, text: 'Below target' })
    expect(targetCheck({ measure: 'pulse', value: 80 }, HTN.targets)).toBe(null)
    expect(targetCheck(null, HTN.targets)).toBe(null)
  })
})

describe('recording a condition', () => {
  it('needs the condition, a name for an other one, and an interval of 7 to 365 days', () => {
    expect(conditionErrors({ ...EMPTY_CONDITION, review_interval_days: '' }, TODAY)).toEqual({
      condition: 'Choose the condition.', review_interval_days: 'Choose a review interval of 7 to 365 days.' })
    expect(conditionErrors(form({ condition: 'other' }), TODAY)).toEqual({ condition_label: 'Name the condition.' })
    expect(conditionErrors(form({ review_interval_days: '6' }), TODAY).review_interval_days).toBeTruthy()
    expect(conditionErrors(form({ review_interval_days: '30.5' }), TODAY).review_interval_days).toBeTruthy()
    expect(conditionErrors(form({ diagnosed_date: '2026-12-15' }), TODAY)).toEqual({ diagnosed_date: 'Choose a date up to today.' })
    expect(conditionErrors(form({ next_review_date: '2026-12-13' }), TODAY)).toEqual({ next_review_date: 'Choose a date from today, within a year.' })
    expect(conditionErrors(form({ next_review_date: addDays(TODAY, 367) }), TODAY).next_review_date).toBeTruthy()
    expect(conditionErrors(form(), TODAY)).toEqual({})
  })

  it('refuses a second open record of the same condition and detail, as the database does', () => {
    const existing = [{ condition: 'diabetes', condition_label: 'Type 2', status: 'active' }, { condition: 'asthma', condition_label: '', status: 'resolved' }]
    expect(conditionErrors(form({ condition_label: 'type 2' }), TODAY, existing).condition).toMatch(/already on the patient’s list/)
    expect(conditionErrors(form({ condition: 'asthma' }), TODAY, existing)).toEqual({})
    expect(conditionErrors(form(), TODAY, existing)).toEqual({})
  })

  it('sends what was filled in, with the readings under the session id', () => {
    expect(conditionDetails(form({ condition_label: ' Type 2 ', review_interval_days: '90', hba1c_max: '7', goals: ' ' }))).toEqual({
      condition: 'diabetes', condition_label: 'Type 2', review_interval_days: 90, targets: { hba1c_max: 7 } })
    const bp = { measure: 'blood_pressure', value: 150, value2: 95 }
    expect(conditionDetails(form(), [bp], 's1')).toMatchObject({ readings: [bp], vital_session_id: 's1' })
    expect(conditionDetails(form(), [], 's1')).not.toHaveProperty('vital_session_id')
  })
})

describe('changing the plan or the status', () => {
  it('sends only what changed, and the targets whole when any changed', () => {
    const f = planToForm(HTN)
    expect(planDetails(HTN, f)).toEqual({})
    expect(planDetails(HTN, { ...f, goals: 'Below 130/80', review_interval_days: '14' })).toEqual({ goals: 'Below 130/80', review_interval_days: 14 })
    expect(planDetails(HTN, { ...f, bp_systolic_max: '130', bp_diastolic_max: '80' })).toEqual({ targets: { bp_systolic_max: 130, bp_diastolic_max: 80 } })
    expect(planDetails(HTN, { ...f, weight_kg: '80' })).toEqual({ targets: { bp_systolic_max: 140, bp_diastolic_max: 90, weight_kg: 80 } })
    expect(planDetails(HTN, { ...f, diagnosed_date: '' })).toEqual({ diagnosed_date: null })
  })

  it('needs the reason and at least one change', () => {
    const f = planToForm(HTN)
    expect(planErrors(HTN, f, TODAY)).toEqual({ reason: 'Give the reason for the change.' })
    expect(planErrors(HTN, { ...f, reason: 'Review' }, TODAY)).toEqual({ form: 'Change at least one detail of the plan.' })
    expect(planErrors(HTN, { ...f, goals: 'x', reason: 'Review' }, TODAY)).toEqual({})
    expect(planErrors({ ...HTN, condition: 'other', condition_label: 'Gout' }, { ...f, condition_label: '', reason: 'x' }, TODAY)).toEqual({ condition_label: 'Name the condition.' })
    expect(statusErrors(HTN, { status: 'active', reason: '' })).toEqual({ status: 'Choose the new status.', reason: 'Give the reason for the change.' })
    expect(statusErrors(HTN, { status: 'resolved', reason: 'Normal off treatment' })).toEqual({})
  })

  it('reads each change in words', () => {
    expect(changeText({ action: 'created' })).toBe('Recorded')
    expect(changeText({ action: 'status_changed', before: { status: 'active' }, after: { status: 'in_remission' } })).toBe('Status: Active → In remission')
    expect(changeText({ action: 'plan_changed', before: { review_interval_days: 30, targets: { bp_systolic_max: 140, bp_diastolic_max: 90 } },
      after: { review_interval_days: 14, targets: {} } })).toBe('Review: monthly → every 2 weeks; Targets: Blood pressure below 140/90 mmHg → (none)')
  })
})

describe('reviews', () => {
  it('needs the control, and a next review after it, from today, within a year', () => {
    expect(reviewErrors(HTN, { ...EMPTY_REVIEW }, TODAY)).toEqual({ control: 'Choose how well the condition is controlled.' })
    expect(reviewErrors(HTN, review({ review_date: '2026-12-15' }), TODAY).review_date).toBeTruthy()
    expect(reviewErrors(HTN, review({ review_date: addDays(TODAY, -367) }), TODAY).review_date).toBeTruthy()
    expect(reviewErrors(HTN, review({ next_review_date: TODAY }), TODAY).next_review_date).toBeTruthy()
    expect(reviewErrors(HTN, review({ adherence: 'Never' }), TODAY).adherence).toBeTruthy()
    // Back-dated past the interval, the usual next review has passed: another must be chosen.
    expect(reviewErrors(HTN, review({ review_date: addDays(TODAY, -40) }), TODAY).next_review_date).toMatch(/usual interval/)
    expect(reviewErrors(HTN, review({ review_date: addDays(TODAY, -40), next_review_date: addDays(TODAY, 5) }), TODAY)).toEqual({})
    expect(reviewErrors(HTN, review({ referral_to: 'Dr Okafor' }), TODAY)).toEqual({ referral_reason: 'Give the reason for the referral.' })
    expect(reviewErrors(HTN, review({ referral_reason: 'High' }), TODAY)).toEqual({ referral_to: 'Say who the patient is referred to.' })
    expect(reviewErrors(HTN, review(), TODAY)).toEqual({})
    expect(defaultNextReview(HTN, TODAY)).toBe('2027-01-13')
  })

  it('sends what was filled in, with the linked records and the readings', () => {
    expect(reviewDetails(review({ adherence: 'Always', education: ' Diet ', medication_entry_ids: ['e1'] }), [{ measure: 'pulse', value: 70 }], 's2')).toEqual({
      control: 'well', adherence: 'Always', education: 'Diet', medication_entry_ids: ['e1'], readings: [{ measure: 'pulse', value: 70 }], vital_session_id: 's2' })
    expect(reviewDetails(review())).toEqual({ control: 'well' })
  })

  it('lists reviews newest first', () => {
    expect(sortReviews([{ id: 'a', review_date: '2026-11-01', created_at: '1' }, { id: 'b', review_date: '2026-12-01', created_at: '1' },
      { id: 'c', review_date: '2026-12-01', created_at: '2' }]).map((r) => r.id)).toEqual(['c', 'b', 'a'])
  })
})

describe('lists', () => {
  it('says when the next review is', () => {
    expect(reviewState({ ...HTN, next_review_date: '2026-12-13' }, TODAY)).toBe('overdue')
    expect(reviewState({ ...HTN, next_review_date: '2026-12-21' }, TODAY)).toBe('due')
    expect(reviewState({ ...HTN, next_review_date: '2026-12-22' }, TODAY)).toBe('later')
    expect(reviewState({ ...HTN, status: 'resolved' }, TODAY)).toBe(null)
  })

  it('puts active conditions first, then in remission, then resolved; due reviews oldest first', () => {
    const list = [{ id: 'r', condition: 'asthma', status: 'resolved', next_review_date: '2026-01-01' }, { id: 'm', condition: 'diabetes', status: 'in_remission', next_review_date: '2026-12-01' },
      { id: 'h', condition: 'hypertension', status: 'active', next_review_date: '2026-12-20' }, { id: 'a', condition: 'asthma', status: 'active', next_review_date: '2026-12-01' }]
    const { open, resolved } = splitConditions(list)
    expect(open.map((c) => c.id)).toEqual(['a', 'h', 'm'])
    expect(resolved.map((c) => c.id)).toEqual(['r'])
    expect(dueList(list).map((c) => c.id)).toEqual(['a', 'm', 'h'])
  })

  it('explains the database’s refusals in words', () => {
    expect(chronicErrorMessage(new Error('CHRONIC_INVALID: reviews are every 7 to 365 days'))).toBe('Reviews are every 7 to 365 days.')
    expect(chronicErrorMessage(new Error('VITALS_INVALID: blood pressure is 40 to 300'))).toBe('Blood pressure is 40 to 300.')
    expect(chronicErrorMessage(new Error('CHRONIC_STALE: x'))).toMatch(/changed by someone else/)
    expect(chronicErrorMessage(new Error('CHRONIC_DUPLICATE: x'))).toMatch(/already on the patient’s list/)
    expect(chronicErrorMessage(new Error('CHRONIC_RESOLVED: x'))).toMatch(/Make it active again/)
    expect(chronicErrorMessage(new Error('CHRONIC_LINK: x'))).toMatch(/not this patient’s/)
    expect(chronicErrorMessage(new Error('VITALS_CONFLICT: x'))).toMatch(/already saved/)
    expect(chronicErrorMessage(new Error('CLINICAL_PATIENT: x'))).toMatch(/not found in this business/)
    expect(chronicErrorMessage(new Error('Failed to fetch'))).toMatch(/Check your connection/)
  })
})

describe('readings taken with a condition', () => {
  it('names the peak flow for asthma, and a name with no value is not a reading', async () => {
    const { startEntry, effectiveEntry } = await import('../services/chronic.js')
    const empty = { other_label: '', other_value: '', other_unit: '', pulse: '' }
    expect(startEntry('asthma', empty)).toEqual({ ...empty, other_label: 'Peak flow', other_unit: 'L/min' })
    expect(startEntry('diabetes', empty)).toBe(empty)
    expect(effectiveEntry({ ...empty, other_label: 'Peak flow', other_unit: 'L/min' })).toEqual(empty)
    expect(effectiveEntry({ ...empty, other_label: 'Peak flow', other_value: '320', other_unit: 'L/min' })).toMatchObject({ other_label: 'Peak flow' })
    expect(effectiveEntry({ ...empty, other_label: 'FEV1' })).toMatchObject({ other_label: 'FEV1' })
  })
})

describe('a condition’s trends', () => {
  it('draws the condition’s series that have readings, with the plan’s targets and the latest against them', async () => {
    const { conditionTrends } = await import('../services/chronic.js')
    const readings = [
      { id: 'a', measure: 'blood_pressure', value: 150, value2: 95, unit: 'mmHg', measured_at: '2026-11-01T09:00:00Z' },
      { id: 'b', measure: 'blood_pressure', value: 136, value2: 86, unit: 'mmHg', measured_at: '2026-12-01T09:00:00Z' },
      { id: 'c', measure: 'blood_pressure', value: 190, value2: 120, unit: 'mmHg', measured_at: '2026-12-02T09:00:00Z', voided_at: '2026-12-02T10:00:00Z' },
      { id: 'd', measure: 'temperature', value: 37, unit: '°C', measured_at: '2026-12-01T09:00:00Z' },
    ]
    const [bp, ...rest] = conditionTrends(HTN, readings)
    expect(rest).toEqual([])
    expect(bp).toMatchObject({ key: 'blood_pressure', label: 'Blood pressure', unit: '', latest: { id: 'b' }, check: { met: true } })
    expect(bp.series.map((r) => r.id)).toEqual(['a', 'b'])
    expect(bp.targets).toHaveLength(2)
    const glucose = conditionTrends({ condition: 'diabetes', targets: { glucose_fasting_max: 7 } },
      [{ id: 'g', measure: 'blood_glucose', value: 140, unit: 'mg/dL', context: 'fasting', measured_at: '2026-12-01T09:00:00Z' }])
    expect(glucose[0]).toMatchObject({ unit: 'mg/dL', targets: [{ value: 126 }], check: { met: false, text: 'Above target' } })
    const asthma = conditionTrends({ condition: 'asthma', targets: { peak_flow_min: 350 } },
      [{ id: 'p', measure: 'other', label: 'Peak flow', value: 380, unit: 'L/min', measured_at: '2026-12-01T09:00:00Z' }])
    expect(asthma[0]).toMatchObject({ key: 'other:peak flow', measure: 'other', label: 'Peak flow', check: { met: true } })
    expect(conditionTrends(HTN, [])).toEqual([])
  })
})

describe('records linked to a condition', () => {
  const DM = { id: 'k2', condition: 'diabetes', condition_label: 'Type 2', status: 'active', reviews: [] }
  const GOUT = { id: 'k3', condition: 'other', condition_label: 'Gout', status: 'active', reviews: [] }

  it('names every condition, and a named other condition by its name only', () => {
    expect(Object.keys(CONDITION_TERMS)).toEqual(CONDITIONS.map((c) => c.key))
    expect(conditionTerms(GOUT)).toEqual([' gout '])
    expect(conditionTerms({ condition: 'other', condition_label: '  ' })).toEqual([])
    // A detail of a named condition ("Type 2") is not a term: it would match unrelated records.
    expect(conditionTerms(DM)).not.toContain(' type 2 ')
  })

  it('matches whole words in any of the texts, whatever the case and punctuation', () => {
    expect(mentionsCondition(HTN, 'High Blood Pressure')).toBe(true)
    expect(mentionsCondition(HTN, '', 'HTN (stage 2)')).toBe(true)
    expect(mentionsCondition(HTN, 'BP control')).toBe(true)
    expect(mentionsCondition(DM, 'T2DM')).toBe(true)
    expect(mentionsCondition(DM, 'DM, newly diagnosed')).toBe(true)
    expect(mentionsCondition(DM, 'admitted for malaria')).toBe(false)
    expect(mentionsCondition(HTN, 'bphx')).toBe(false)
    expect(mentionsCondition(GOUT, 'acute gout flare')).toBe(true)
    expect(mentionsCondition(GOUT, 'gouty')).toBe(false)
    expect(mentionsCondition(HTN, '', null, undefined)).toBe(false)
    expect(mentionsCondition({ condition: 'other', condition_label: '' }, 'anything')).toBe(false)
  })

  it('finds the medicines, follow-ups and programmes of the condition, each in its screen\'s order', () => {
    const c = { ...HTN, reviews: [{ id: 'r1', medication_entry_ids: ['e1'] }] }
    const r = linkedRecords(c, {
      medications: [
        { id: 'm1', drug_name: 'Amlodipine', status: 'active', start_date: '2026-01-01', indication: 'Hypertension' },
        { id: 'm2', drug_name: 'Metformin', status: 'active', start_date: '2026-02-01', indication: 'Diabetes' },
        { id: 'm3', drug_name: 'Lisinopril', status: 'stopped', start_date: '2025-01-01', stop_date: '2026-01-01', indication: '' },
        { id: 'm4', drug_name: 'Losartan', status: 'active', start_date: '2026-03-01', indication: 'high BP' },
        { id: 'm5', drug_name: 'Diclofenac', status: 'active', start_date: '2026-03-02', indication: '', programme_id: 'p1' },
      ],
      entries: [{ id: 'e1', medication_ids: ['m3'] }, { id: 'e2', medication_ids: ['m2'] }],
      followUps: [
        { id: 'f1', status: 'scheduled', due_date: '2026-12-20', reason: 'BP check', condition: '' },
        { id: 'f2', status: 'scheduled', due_date: '2026-12-01', reason: 'Review', condition: 'Hypertension' },
        { id: 'f3', status: 'scheduled', due_date: '2026-12-02', reason: 'Sugar check', condition: 'Diabetes' },
        { id: 'f4', status: 'attended', due_date: '2026-11-01', reason: 'Dressing', condition: '', programme_id: 'p1' },
      ],
      programmes: [
        { id: 'p1', status: 'active', title: 'Wound dressing', condition: 'Hypertensive ulcer', sessions: [] },
        { id: 'p2', status: 'active', title: 'Insulin start', condition: 'Diabetes', sessions: [] },
      ],
    }, TODAY)
    // m3 through the review's linked medication record, m5 through the programme, m1 and m4 by indication.
    expect(r.medications.map((m) => m.id)).toEqual(['m5', 'm4', 'm1', 'm3'])
    expect(r.followUps.map((f) => f.id)).toEqual(['f2', 'f1', 'f4'])
    expect(r.programmes.map((p) => p.id)).toEqual(['p1'])
    expect(linkedRecords(HTN, undefined, TODAY)).toEqual({ medications: [], followUps: [], programmes: [] })
  })
})
