import { describe, it, expect } from 'vitest'
import { E2B_PROFILE, e2bReadiness, validatedExportStatus } from './e2bReadiness'

describe('E2B(R3) readiness', () => {
  it('never calls a report conformant, however complete', () => {
    const r = e2bReadiness({
      report: { report_number: 'A', created_at: 'x', reporter_qualification: 'physician', patient_identifier: 'AB', patient_gender: 'female', case_narrative_summary: 'n' },
      products: [{ product_brand_name: 'X', dose: '1', route: 'Oral', indication: 'pain' }],
      reactions: [{ reaction_description: 'Rash', onset_date: '2026-01-01', outcome: 'recovered', seriousness_death: true }],
    })
    expect(r.conformant).toBe(false)
    expect(r.ready).toBeLessThan(r.total)
    const state = (id) => r.elements.find((e) => e.id === id).state
    expect(state('E.i.7')).toBe('ready')
    expect(state('E.i.1')).toBe('partial')
    expect(state('E.i.2.1')).toBe('blocked')
    expect(state('F.r')).toBe('not_collected')
  })
  it('says what a report lacks', () => {
    expect(e2bReadiness({}).elements.find((e) => e.id === 'H.1')).toMatchObject({ state: 'missing', needs: 'Add it to the report' })
  })
  it('the flag alone does not make a validated export available', () => {
    const s = validatedExportStatus({ flags: { e2b_r3_validated_export_enabled: true } })
    expect(s.available).toBe(false)
    expect(s.missing).toContain('No validator is installed')
    expect(E2B_PROFILE).toMatchObject({ schema: null, nationalProfile: null, receiverIdentifier: null })
  })
})
