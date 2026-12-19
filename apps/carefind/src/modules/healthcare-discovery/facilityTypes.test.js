import { describe, it, expect } from 'vitest'
import { FACILITY_TYPES, parseFacilityType, facilityTypeValues, noFacilitiesMessage, filterSafe } from './facilityTypes.js'

describe('facility types', () => {
  it('maps each patient-facing category to stored business types only', () => {
    const stored = new Set(['pharmacy', 'hospital', 'clinic', 'laboratory', 'distributor', 'retail', 'other', 'skincare', 'manufacturer_importer', 'wholesale'])
    for (const t of FACILITY_TYPES) for (const v of t.values) expect(stored.has(v)).toBe(true)
  })

  it('treats an unknown or hostile ?type= as all facilities', () => {
    expect(parseFacilityType('Pharmacy')).toBe('pharmacy')
    expect(parseFacilityType('hospital')).toBe('hospital')
    expect(parseFacilityType('imaging')).toBe('')
    expect(parseFacilityType('pharmacy),name.eq.x')).toBe('')
    expect(parseFacilityType(null)).toBe('')
    expect(facilityTypeValues('')).toBeNull()
    expect(facilityTypeValues('hospital')).toEqual(['hospital', 'clinic'])
  })

  it('words the empty state for what was asked, and never claims there are none at all', () => {
    expect(noFacilitiesMessage({ type: 'laboratory', location: 'Kano', bookableOnly: false }))
      .toBe('No laboratory listings found in Kano yet.')
    expect(noFacilitiesMessage({ type: '', location: '', bookableOnly: true }))
      .toBe('No health facilities that accept online bookings found yet.')
  })

  it('drops characters that would change a PostgREST or() filter', () => {
    expect(filterSafe("St. Mary's (Ikeja), 24*7")).toBe("St. Mary's Ikeja 24 7")
    expect(filterSafe('a%b:c"d\\e')).toBe('a b c d e')
    expect(filterSafe(undefined)).toBe('')
  })
})
