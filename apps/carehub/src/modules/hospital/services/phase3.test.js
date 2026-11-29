// Hospital Model Phase 3: the patient's earlier visits on the Doctor's chart.
import { describe, it, expect } from 'vitest'
import { chartHistory } from './index.js'

describe('chartHistory', () => {
  it('lists earlier visits (not the current one) with signed consultations and addenda', () => {
    const h = chartHistory({ history: [
      { id: 'now', current: true, consultations: [] },
      { id: 'v1', current: false, reg_no: 'R1', status: 'discharged', department: 'OPD', created_at: '2026-11-01T09:00:00+00:00',
        consultations: [{ id: 'c1', primary_diagnosis: 'Malaria', secondary_diagnosis: 'Anaemia', disposition: 'Discharge', signed_by_name: 'Dr A',
          signed_at: '2026-11-01T10:15:00+00:00', addenda: [{ id: 'a1', note: 'RDT positive', author_name: 'Dr A', created_at: '2026-11-02T08:00:00+00:00' }] }] },
    ] })
    expect(h).toHaveLength(1)
    expect(h[0]).toMatchObject({ id: 'v1', regNo: 'R1', date: '2026-11-01', status: 'discharged' })
    expect(h[0].consultations[0]).toMatchObject({ diagnosis: 'Malaria; Anaemia', signedBy: 'Dr A', signedAt: '2026-11-01 10:15' })
    expect(h[0].consultations[0].addenda).toEqual([{ id: 'a1', note: 'RDT positive', by: 'Dr A', at: '2026-11-02 08:00' }])
  })
  it('reads a summary without history (a nurse, or the old function) as none', () => {
    expect(chartHistory({ history: null })).toEqual([])
    expect(chartHistory(undefined)).toEqual([])
  })
})
