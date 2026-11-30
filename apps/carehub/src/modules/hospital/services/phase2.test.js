// Hospital Model Phase 2: the attending-doctor options. (The chart's results moved to services/results.js, carehub_20270216.)
import { describe, it, expect } from 'vitest'
import { clinicianOptions } from './index.js'

describe('clinicianOptions', () => {
  it('maps hospital_clinicians rows to options and drops incomplete rows', () => {
    expect(clinicianOptions([{ staff_id: 's1', full_name: 'Dr A' }, { staff_id: '', full_name: 'X' }, null])).toEqual([{ value: 's1', label: 'Dr A' }])
    expect(clinicianOptions(undefined)).toEqual([])
  })
})
