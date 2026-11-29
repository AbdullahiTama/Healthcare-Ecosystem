// Hospital Model Phase 2: the attending-doctor options and the chart's results.
import { describe, it, expect } from 'vitest'
import { clinicianOptions, chartResults } from './index.js'

describe('clinicianOptions', () => {
  it('maps hospital_clinicians rows to options and drops incomplete rows', () => {
    expect(clinicianOptions([{ staff_id: 's1', full_name: 'Dr A' }, { staff_id: '', full_name: 'X' }, null])).toEqual([{ value: 's1', label: 'Dr A' }])
    expect(clinicianOptions(undefined)).toEqual([])
  })
})

describe('chartResults', () => {
  it('reads lab results and imaging reports, counts pending orders, and keeps only https links', () => {
    const r = chartResults({
      lab: [{ id: 'l1', tests: ['FBC', { name: 'MP' }], status: 'completed', result: { results: [{ test_name: 'MP', result: 'Positive', unit: '' }], summary: 's', performed_by: 'Lab' } },
            { id: 'l2', tests: '["ESR"]', status: 'pending', result: null }],
      imaging: [{ id: 'i1', scan_type: 'X-ray', body_part: 'Chest', status: 'completed', report: 'Normal', report_url: 'JaVaScRiPt:alert(1)' }],
    })
    expect(r.pending).toBe(1)
    expect(r.lab[0]).toMatchObject({ tests: ['FBC', 'MP'], lines: [{ test: 'MP', result: 'Positive', unit: '' }], summary: 's', by: 'Lab' })
    expect(r.lab[1]).toMatchObject({ tests: ['ESR'], lines: [], status: 'pending' })
    expect(r.imaging[0]).toMatchObject({ scan: 'X-ray · Chest', report: 'Normal', href: '' })
  })
  it('reads a summary without results (a nurse\'s view, or the old function) as none', () => {
    expect(chartResults({ lab: null, imaging: undefined })).toEqual({ lab: [], imaging: [], pending: 0 })
    expect(chartResults(null)).toEqual({ lab: [], imaging: [], pending: 0 })
  })
})
