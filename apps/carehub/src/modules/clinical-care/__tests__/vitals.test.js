import { describe, it, expect } from 'vitest'
import {
  MEASURES, measureByKey, emptyEntry, parseNumber, readingError, readingsFromEntry, consultationVitalsErrors, inUnit, bmiValue,
  formatReading, flagFor, referenceLines, ageInYears, flattenSessions, seriesKey, seriesFor, latestBySeries, chartUnit, inPeriod,
  vitalsErrorMessage, consultationVitalsText, errorFieldFor, toDateTimeInput, dateTimeInputError, changeSince,
} from '../services/vitals.js'

// The ranges themselves are compared with the database at every boundary in
// apps/carefind/src/test/clinical-care/pharmacyVitalsFollowUps.db.test.js; these cover the client-side behaviour.

describe('the measure catalogue', () => {
  it('covers every measurement the requirement names, and BMI as a calculated one', () => {
    const keys = MEASURES.map((m) => m.key)
    ;['blood_pressure', 'blood_glucose', 'weight', 'height', 'pulse', 'temperature', 'respiratory_rate', 'oxygen_saturation'].forEach((k) => expect(keys).toContain(k))
    expect(measureByKey('bmi')).toMatchObject({ derived: true, unit: 'kg/m²' })
    expect(measureByKey('nope')).toBeNull()
  })

  it('starts the entry form blank for every field', () => {
    const e = emptyEntry()
    expect(Object.values(e).every((v) => v === '')).toBe(true)
    expect(Object.keys(e)).toEqual(expect.arrayContaining(['bp_systolic', 'bp_diastolic', 'glucose_unit', 'glucose_context', 'other_label']))
  })
})

describe('numbers as the database takes them', () => {
  it('accepts decimals of up to 7 digits and 3 places, and finite numbers', () => {
    expect(parseNumber(' 72.5 ')).toBe(72.5)
    expect(parseNumber('-3')).toBe(-3)
    expect(parseNumber(98)).toBe(98)
    expect(parseNumber('1234567.123')).toBe(1234567.123)
  })

  it('refuses everything else', () => {
    ;['', 'abc', '1e3', '1.2345', '12345678', '1,5', '.5', '5.', '0x10'].forEach((v) => expect(parseNumber(v)).toBeNull())
    expect(parseNumber(Infinity)).toBeNull()
    expect(parseNumber(null)).toBeNull()
  })
})

describe('one reading', () => {
  it('passes a valid reading of each kind', () => {
    expect(readingError({ measure: 'blood_pressure', value: '120', value2: '80' })).toBeNull()
    expect(readingError({ measure: 'blood_glucose', value: '5.4', unit: 'mmol/L', context: 'fasting' })).toBeNull()
    expect(readingError({ measure: 'cholesterol_total', value: '190', unit: 'mg/dL' })).toBeNull()
    expect(readingError({ measure: 'other', label: 'Peak flow', value: '420', unit: 'L/min' })).toBeNull()
  })

  it('says what is wrong with blood pressure, naming the systolic or diastolic', () => {
    expect(readingError({ measure: 'blood_pressure', value: '350', value2: '80' })).toBe('Systolic: must be between 40 and 300 mmHg.')
    expect(readingError({ measure: 'blood_pressure', value: '120.5', value2: '80' })).toBe('Systolic: enter a whole number.')
    expect(readingError({ measure: 'blood_pressure', value: '120', value2: '' })).toBe('Enter the diastolic pressure.')
    expect(readingError({ measure: 'blood_pressure', value: '120', value2: '10' })).toBe('Diastolic: must be between 20 and 200 mmHg.')
    expect(readingError({ measure: 'blood_pressure', value: '80', value2: '120' })).toBe('The systolic must be higher than the diastolic.')
    expect(readingError({ measure: 'blood_pressure', value: '90', value2: '90' })).toBe('The systolic must be higher than the diastolic.')
  })

  it('needs the glucose unit and context, and checks the range in that unit', () => {
    expect(readingError({ measure: 'blood_glucose', value: '5', context: 'random' })).toBe('Choose mmol/L or mg/dL.')
    expect(readingError({ measure: 'blood_glucose', value: '5', unit: 'mmol/L' })).toBe('Choose fasting, random or 2 hours after a meal.')
    expect(readingError({ measure: 'blood_glucose', value: '90', unit: 'mmol/L', context: 'random' })).toBe('Must be between 0.5 and 60 mmol/L.')
    expect(readingError({ measure: 'blood_glucose', value: '90', unit: 'mg/dL', context: 'random' })).toBeNull()
  })

  it('needs a name for any other measurement, and an unknown measure is refused', () => {
    expect(readingError({ measure: 'other', label: ' ', value: '1' })).toBe('Name the measurement (up to 60 characters).')
    expect(readingError({ measure: 'other', label: 'x'.repeat(61), value: '1' })).toBe('Name the measurement (up to 60 characters).')
    expect(readingError({ measure: 'other', label: 'Peak flow', value: '1', unit: 'u'.repeat(21) })).toBe('The unit is too long.')
    expect(readingError({ measure: 'other', label: 'Peak flow', value: 'lots' })).toBe('Enter a number.')
    expect(readingError({ measure: 'mood', value: '5' })).toBe('Unknown measurement.')
    expect(readingError(null)).toBe('Not a reading.')
  })
})

describe('the entry form', () => {
  it('shows each problem beside the field to correct', () => {
    const at = (r) => errorFieldFor(r.measure, readingError(r))
    expect(at({ measure: 'blood_pressure', value: '350', value2: '80' })).toBe('bp_systolic')
    expect(at({ measure: 'blood_pressure', value: '120', value2: '' })).toBe('bp_diastolic')
    expect(at({ measure: 'blood_pressure', value: '120', value2: '10' })).toBe('bp_diastolic')
    expect(at({ measure: 'blood_pressure', value: '80', value2: '120' })).toBe('bp_systolic')
    expect(at({ measure: 'blood_glucose', value: '5' })).toBe('glucose_unit')
    expect(at({ measure: 'blood_glucose', value: '5', unit: 'mmol/L' })).toBe('glucose_context')
    expect(at({ measure: 'blood_glucose', value: '99', unit: 'mmol/L', context: 'random' })).toBe('glucose')
    expect(at({ measure: 'cholesterol_total', value: '5' })).toBe('cholesterol_unit')
    expect(at({ measure: 'other', label: '', value: '1' })).toBe('other_label')
    expect(at({ measure: 'other', label: 'x', value: '1', unit: 'u'.repeat(21) })).toBe('other_unit')
    expect(at({ measure: 'other', label: 'x', value: 'y' })).toBe('other_value')
    expect(at({ measure: 'temperature', value: '50' })).toBe('temp')
    expect(errorFieldFor('mood', 'x')).toBeNull()
  })

  it('saves only the measures with something typed, trimmed', () => {
    const e = { ...emptyEntry(), bp_systolic: ' 128 ', bp_diastolic: '84', weight: '70', glucose_unit: 'mmol/L' }
    expect(readingsFromEntry(e)).toEqual({
      readings: [{ measure: 'blood_pressure', value: '128', value2: '84' }, { measure: 'weight', value: '70' }],
      errors: {},
    })
  })

  it('reports problems by measure and leaves them out of the readings', () => {
    const e = { ...emptyEntry(), pulse: '400', temp: '36.8', other_value: '12' }
    const { readings, errors } = readingsFromEntry(e)
    expect(readings).toEqual([{ measure: 'temperature', value: '36.8' }])
    expect(errors).toEqual({ pulse: 'Must be between 20 and 250 bpm.', other: 'Name the measurement (up to 60 characters).' })
  })

  it('treats a diastolic alone as a blood pressure that needs its systolic', () => {
    expect(readingsFromEntry({ ...emptyEntry(), bp_diastolic: '80' }).errors.blood_pressure).toBe('Systolic: enter a number.')
  })

  it('only looks at the measures asked for', () => {
    const e = { ...emptyEntry(), pulse: '72', waist: '90' }
    expect(readingsFromEntry(e, ['pulse']).readings).toEqual([{ measure: 'pulse', value: '72' }])
  })
})

describe('a consultation’s vital signs', () => {
  it('checks the numbers, weight and height included, but never the old free-text blood pressure', () => {
    expect(consultationVitalsErrors({ vitals: { bp: 'First: 193/109, then 150/90' }, client_info: {} })).toEqual({})
    expect(consultationVitalsErrors({ vitals: { spo2: '101' }, client_info: { height: '900' } })).toEqual({
      oxygen_saturation: 'Must be between 50 and 100 %.',
      height: 'Must be between 30 and 250 cm.',
    })
  })

  it('treats glucose text without a unit as a problem, and a unit alone as nothing entered', () => {
    expect(consultationVitalsErrors({ vitals: { glucose: 'RBS 84' } })).toEqual({ blood_glucose: 'Choose mmol/L or mg/dL.' })
    expect(consultationVitalsErrors({ vitals: { glucose_unit: 'mmol/L' } })).toEqual({})
    expect(consultationVitalsErrors(undefined)).toEqual({})
  })
})

describe('values and units', () => {
  it('converts glucose and cholesterol for the chart, leaving others alone', () => {
    expect(inUnit({ measure: 'blood_glucose', value: 5.5, unit: 'mmol/L' }, 'mg/dL')).toBe(99)
    expect(inUnit({ measure: 'blood_glucose', value: 99, unit: 'mg/dL' }, 'mmol/L')).toBe(5.5)
    expect(inUnit({ measure: 'cholesterol_total', value: 200, unit: 'mg/dL' }, 'mmol/L')).toBe(5.2)
    expect(inUnit({ measure: 'pulse', value: 72, unit: 'bpm' }, 'mg/dL')).toBe(72)
  })

  it('calculates the BMI to one decimal, or nothing without both values', () => {
    expect(bmiValue(70, 175)).toBe(22.9)
    expect(bmiValue('', 175)).toBeNull()
    expect(bmiValue(70, 0)).toBeNull()
  })

  it('formats a reading with its unit and glucose context', () => {
    expect(formatReading({ measure: 'blood_pressure', value: 128, value2: 84, unit: 'mmHg' })).toBe('128/84 mmHg')
    expect(formatReading({ measure: 'blood_glucose', value: 5.4, unit: 'mmol/L', context: 'post_meal' })).toBe('5.4 mmol/L (2 hours after a meal)')
    expect(formatReading({ measure: 'temperature', value: 36.8, unit: '°C' })).toBe('36.8°C')
    expect(formatReading({ measure: 'oxygen_saturation', value: 97 })).toBe('97%')
    expect(formatReading({ measure: 'bmi', value: 22.9 })).toBe('22.9 kg/m²')
    expect(formatReading({ measure: 'other', label: 'Peak flow', value: 420, unit: '' })).toBe('420')
    expect(formatReading(null)).toBe('')
  })
})

describe('flags against adult reference ranges', () => {
  const level = (r, who) => flagFor(r, who)?.level ?? null
  const bp = (s, d) => level({ measure: 'blood_pressure', value: s, value2: d })

  it('grades blood pressure by the higher of the two (ISH 2020)', () => {
    expect(bp(129, 84)).toBe('normal')
    expect(bp(130, 70)).toBe('raised')
    expect(bp(120, 85)).toBe('raised')
    expect(bp(139, 89)).toBe('raised')
    expect(bp(140, 70)).toBe('high')
    expect(bp(120, 90)).toBe('high')
    expect(bp(180, 90)).toBe('very_high')
    expect(bp(150, 110)).toBe('very_high')
    expect(bp(89, 70)).toBe('low')
    expect(bp(110, 59)).toBe('low')
  })

  it('grades glucose by its context, in either unit', () => {
    const g = (value, context, unit = 'mmol/L') => level({ measure: 'blood_glucose', value, unit, context })
    expect(g(6.0, 'fasting')).toBe('normal')
    expect(g(6.1, 'fasting')).toBe('raised')
    expect(g(7.0, 'fasting')).toBe('high')
    expect(g(7.0, 'random')).toBe('normal')
    expect(g(7.8, 'post_meal')).toBe('raised')
    expect(g(11.1, 'random')).toBe('high')
    expect(g(16.7, 'fasting')).toBe('very_high')
    expect(g(3.8, 'random')).toBe('low')
    expect(g(2.9, 'random')).toBe('very_low')
    expect(g(126, 'fasting', 'mg/dL')).toBe('high')
    expect(g(99, 'fasting', 'mg/dL')).toBe('normal')
  })

  it('grades the other measures at their boundaries', () => {
    const at = (measure, value, who) => level({ measure, value }, who)
    expect([at('bmi', 18.4), at('bmi', 18.5), at('bmi', 25), at('bmi', 30)]).toEqual(['low', 'normal', 'raised', 'high'])
    expect([at('pulse', 49), at('pulse', 59), at('pulse', 100), at('pulse', 101), at('pulse', 131)]).toEqual(['very_low', 'low', 'normal', 'high', 'very_high'])
    expect([at('temperature', 34.9), at('temperature', 37.4), at('temperature', 37.5), at('temperature', 38), at('temperature', 40)]).toEqual(['low', 'normal', 'raised', 'high', 'very_high'])
    expect([at('respiratory_rate', 8), at('respiratory_rate', 11), at('respiratory_rate', 20), at('respiratory_rate', 24), at('respiratory_rate', 25)]).toEqual(['very_low', 'low', 'normal', 'raised', 'high'])
    expect([at('oxygen_saturation', 91), at('oxygen_saturation', 94), at('oxygen_saturation', 95)]).toEqual(['very_low', 'low', 'normal'])
    expect([at('hba1c', 5.6), at('hba1c', 5.7), at('hba1c', 6.5)]).toEqual(['normal', 'raised', 'high'])
    expect(level({ measure: 'cholesterol_total', value: 240, unit: 'mg/dL' })).toBe('high')
    expect(level({ measure: 'cholesterol_total', value: 5.2, unit: 'mmol/L' })).toBe('raised')
  })

  it('grades waist by sex, and not at all when the sex is not recorded', () => {
    expect(level({ measure: 'waist', value: 95 }, { sex: 'Male' })).toBe('raised')
    expect(level({ measure: 'waist', value: 95 }, { sex: 'female' })).toBe('high')
    expect(level({ measure: 'waist', value: 79 }, { sex: 'F' })).toBe('normal')
    expect(level({ measure: 'waist', value: 95 }, { sex: '' })).toBeNull()
  })

  it('does not apply adult ranges to children, and labels every flag in words', () => {
    expect(flagFor({ measure: 'pulse', value: 120 }, { ageYears: 6 })).toBeNull()
    expect(flagFor({ measure: 'blood_pressure', value: 100, value2: 60 }, { ageYears: 17 })).toBeNull()
    expect(flagFor({ measure: 'temperature', value: 38.5 }, { ageYears: 6 })).toEqual({ level: 'high', label: 'Fever' })
    expect(flagFor({ measure: 'pulse', value: 120 }, { ageYears: 18 })).toEqual({ level: 'high', label: 'High' })
    expect(flagFor({ measure: 'weight', value: 70 })).toBeNull()
    expect(flagFor({ measure: 'other', label: 'x', value: 1 })).toBeNull()
  })
})

describe('reference lines on a chart', () => {
  it('names each threshold with its number, in the chart’s unit', () => {
    expect(referenceLines('blood_pressure')).toEqual([{ value: 140, label: 'High systolic 140' }, { value: 90, label: 'High diastolic 90' }])
    expect(referenceLines('blood_glucose', { unit: 'mg/dL' })).toEqual([{ value: 70, label: 'Low 70' }, { value: 200, label: 'High 200' }])
    expect(referenceLines('blood_glucose', { unit: 'mmol/L' })[1]).toEqual({ value: 11.1, label: 'High 11.1' })
  })

  it('draws the glucose thresholds of the contexts in the series, so a line never disagrees with a flag', () => {
    expect(referenceLines('blood_glucose', { unit: 'mmol/L', contexts: ['fasting'] })).toEqual([{ value: 3.9, label: 'Low 3.9' }, { value: 7, label: 'High 7' }])
    expect(referenceLines('blood_glucose', { unit: 'mmol/L', contexts: ['random', 'post_meal'] }).map((l) => l.label)).toEqual(['Low 3.9', 'High 11.1'])
    expect(referenceLines('blood_glucose', { unit: 'mg/dL', contexts: ['fasting', 'random'] }).map((l) => l.label)).toEqual(['Low 70', 'Fasting high 126', 'Random high 200'])
    expect(referenceLines('blood_glucose', { unit: 'mmol/L', contexts: [] }).map((l) => l.label)).toEqual(['Low 3.9', 'High 11.1'])
    expect(referenceLines('waist', { sex: 'male' })).toEqual([{ value: 94, label: 'Raised 94' }])
  })

  it('draws none where no adult range applies', () => {
    expect(referenceLines('pulse', { ageYears: 10 })).toEqual([])
    expect(referenceLines('weight')).toEqual([])
    expect(referenceLines('waist')).toEqual([])
  })
})

describe('age', () => {
  it('counts whole years, before and after the birthday', () => {
    const today = new Date(2026, 11, 12)
    expect(ageInYears('2008-12-12', today)).toBe(18)
    expect(ageInYears('2008-12-13', today)).toBe(17)
    expect(ageInYears('', today)).toBeNull()
    expect(ageInYears('not a date', today)).toBeNull()
    expect(ageInYears('2030-01-01', today)).toBeNull()
  })
})

describe('series for the charts', () => {
  const sessions = [
    { id: 's2', measured_at: '2026-06-01T10:00:00Z', source: 'follow_up', follow_up_id: 'f1', notes: '', recorded_by_name: 'Pharm B', readings: [
      { id: 'r4', measure: 'weight', value: 80, unit: 'kg' },
      { id: 'r5', measure: 'pulse', value: 72, unit: 'bpm', voided_at: '2026-06-01T11:00:00Z', void_reason: 'Wrong patient' },
      { id: 'r6', measure: 'other', label: 'Peak flow', value: 400, unit: 'L/min' },
    ] },
    { id: 's1', measured_at: '2026-01-10T09:00:00Z', source: 'consultation', consultation_id: 'k1', notes: 'After walking', recorded_by_name: 'Pharm A', readings: [
      { id: 'r1', measure: 'weight', value: 70, unit: 'kg' },
      { id: 'r2', measure: 'height', value: 175, unit: 'cm' },
      { id: 'r3', measure: 'pulse', value: 80, unit: 'bpm' },
      { id: 'r7', measure: 'other', label: ' peak FLOW', value: 380, unit: 'L/min' },
    ] },
  ]
  const readings = flattenSessions(sessions)

  it('carries each session’s time, source, notes and author onto its readings', () => {
    expect(readings.find((r) => r.id === 'r4')).toMatchObject({ measured_at: '2026-06-01T10:00:00Z', source: 'follow_up', follow_up_id: 'f1', recorded_by_name: 'Pharm B' })
    expect(readings.find((r) => r.id === 'r1')).toMatchObject({ consultation_id: 'k1', notes: 'After walking' })
    expect(flattenSessions()).toEqual([])
  })

  it('orders a series oldest first and leaves out readings entered in error', () => {
    expect(seriesFor(readings, 'weight').map((r) => r.id)).toEqual(['r1', 'r4'])
    expect(seriesFor(readings, 'pulse').map((r) => r.id)).toEqual(['r3'])
  })

  it('groups named measurements whatever their case and spacing', () => {
    expect(seriesKey({ measure: 'other', label: ' Peak Flow ' })).toBe('other:peak flow')
    expect(seriesFor(readings, 'other:peak flow').map((r) => r.id)).toEqual(['r7', 'r6'])
  })

  it('calculates BMI from each weight with the latest height before it', () => {
    expect(seriesFor(readings, 'bmi').map((r) => [r.value, r.height_cm])).toEqual([[22.9, 175], [26.1, 175]])
  })

  it('uses the first height when the weight came before any height', () => {
    const early = [
      { id: 'w', measure: 'weight', value: 70, measured_at: '2026-01-01T00:00:00Z' },
      { id: 'h', measure: 'height', value: 175, measured_at: '2026-02-01T00:00:00Z' },
    ]
    expect(seriesFor(early, 'bmi').map((r) => r.value)).toEqual([22.9])
    expect(seriesFor([early[0]], 'bmi')).toEqual([])
  })

  it('lists the latest of each series in catalogue order, BMI after height, named ones last', () => {
    const latest = latestBySeries(readings)
    expect(latest.map((s) => s.key)).toEqual(['weight', 'height', 'bmi', 'pulse', 'other:peak flow'])
    expect(latest.find((s) => s.key === 'weight')).toMatchObject({ count: 2, latest: { id: 'r4' }, previous: { id: 'r1' } })
    expect(latest.find((s) => s.key === 'pulse')).toMatchObject({ count: 1, previous: null })
    expect(latest.find((s) => s.key === 'other:peak flow').label).toBe('Peak flow')
  })

  it('says how much a reading changed since the previous one, in the latest unit', () => {
    expect(changeSince({ measure: 'pulse', value: 78 }, { measure: 'pulse', value: 72 })).toBe('+6')
    expect(changeSince({ measure: 'weight', value: 70.1 }, { measure: 'weight', value: 70.5 })).toBe('−0.4')
    expect(changeSince({ measure: 'blood_pressure', value: 128, value2: 80 }, { measure: 'blood_pressure', value: 122, value2: 82 })).toBe('+6/−2')
    expect(changeSince({ measure: 'blood_pressure', value: 128, value2: 80 }, { measure: 'blood_pressure', value: 128, value2: 80 })).toBe('No change')
    expect(changeSince({ measure: 'blood_glucose', value: 6.0, unit: 'mmol/L' }, { measure: 'blood_glucose', value: 90, unit: 'mg/dL' })).toBe('+1')
    expect(changeSince({ measure: 'pulse', value: 78 }, null)).toBe('')
  })

  it('draws glucose in the unit of the latest reading', () => {
    expect(chartUnit([{ unit: 'mg/dL' }, { unit: 'mmol/L' }])).toBe('mmol/L')
    expect(chartUnit([])).toBe('')
  })

  it('keeps readings within the chosen period', () => {
    const now = new Date('2026-12-12T12:00:00Z')
    const s = [{ measured_at: '2025-11-01T00:00:00Z' }, { measured_at: '2026-03-01T00:00:00Z' }, { measured_at: '2026-10-01T00:00:00Z' }]
    expect(inPeriod(s, 'all', now)).toHaveLength(3)
    expect(inPeriod(s, '12m', now)).toHaveLength(2)
    expect(inPeriod(s, '3m', now)).toHaveLength(1)
  })
})

describe('errors in words', () => {
  const e = (message) => ({ message })

  it('passes the database’s own explanation of an invalid reading through', () => {
    expect(vitalsErrorMessage(e('VITALS_INVALID: Pulse: must be between 20 and 250 bpm'))).toBe('Pulse: must be between 20 and 250 bpm.')
    expect(vitalsErrorMessage(e('VITALS_INVALID: the time measured cannot be in the future'))).toBe('The time measured cannot be in the future.')
  })

  it('explains every other refusal, and falls back for anything unknown', () => {
    expect(vitalsErrorMessage(e('VITALS_CONFLICT: x'))).toMatch(/already saved with other values/)
    expect(vitalsErrorMessage(e('VITALS_NOT_FOUND'))).toBe('That reading was not found.')
    expect(vitalsErrorMessage(e('VITALS_VOIDED'))).toMatch(/already marked as entered in error/)
    expect(vitalsErrorMessage(e('VITALS_REASON'))).toBe('Say why the reading is wrong.')
    expect(vitalsErrorMessage(e('CLINICAL_PATIENT'))).toMatch(/not found in this business/)
    expect(vitalsErrorMessage(e('CLINICAL_AUTH'))).toMatch(/Sign in again/)
    expect(vitalsErrorMessage(e('Failed to fetch'), 'Fallback.')).toBe('Fallback.')
    expect(vitalsErrorMessage(null)).toMatch(/could not be saved/)
  })
})

describe('a consultation’s blood pressure and glucose as shown and printed', () => {
  it('shows the numbers when they were entered as numbers', () => {
    expect(consultationVitalsText({ bp_systolic: '128', bp_diastolic: '84', glucose: '5.4', glucose_unit: 'mmol/L', glucose_context: 'fasting' }))
      .toEqual({ bp: '128/84 mmHg', glucose: '5.4 mmol/L (fasting)' })
  })

  it('shows text written before phase A2 exactly as written', () => {
    expect(consultationVitalsText({ bp: 'First: 193/109', glucose: 'RBS: 84' })).toEqual({ bp: 'First: 193/109', glucose: 'RBS: 84' })
    expect(consultationVitalsText(null)).toEqual({ bp: '', glucose: '' })
  })
})

describe('times typed on the device', () => {
  it('fills a datetime-local input in local time', () => {
    expect(toDateTimeInput(new Date(2026, 11, 12, 9, 5))).toBe('2026-12-12T09:05')
    expect(toDateTimeInput('not a date')).toBe('')
  })

  it('refuses a missing time, the future beyond 10 minutes, and before the earliest', () => {
    const now = new Date(2026, 11, 12, 9, 0)
    expect(dateTimeInputError('2026-12-12T09:00', { now })).toBeNull()
    expect(dateTimeInputError('2026-12-12T09:10', { now })).toBeNull()
    expect(dateTimeInputError('2026-12-12T09:11', { now })).toBe('The time cannot be in the future.')
    expect(dateTimeInputError('', { now })).toBe('Choose the date and time.')
    expect(dateTimeInputError('1999-12-30T10:00', { now })).toBe('Choose a later date.')
    expect(dateTimeInputError('2026-12-01T10:00', { now, earliest: new Date(2026, 11, 2), earliestMessage: 'Too early.' })).toBe('Too early.')
  })
})
