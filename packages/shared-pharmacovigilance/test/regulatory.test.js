import { describe, it, expect } from 'vitest'
import { REGULATORY_STATUS_INFO, REGULATORY_TRANSITIONS, BACKEND_ONLY_STATUSES, canTransitionRegulatory, regulatoryStatusInfo, latestSubmission, NAFDAC_PORTAL_URL, NAFDAC_HANDOFF_COPY, readPvFlags, PV_FLAGS, diffVersions, versionLabel } from '../src/index.js'

describe('regulatory states', () => {
  it('opening the portal or the reporter’s word is never verified', () => {
    for (const s of ['not_started', 'handoff_opened', 'reporter_confirmed']) expect(regulatoryStatusInfo(s).verified).toBe(false)
    for (const s of BACKEND_ONLY_STATUSES) expect(regulatoryStatusInfo(s).verified).toBe(true)
    expect(REGULATORY_STATUS_INFO.reporter_confirmed.label).toMatch(/not verified/)
  })
  it('acceptance needs a submission or a follow-up first, and is not undone', () => {
    for (const from of ['not_started', 'handoff_opened', 'reporter_confirmed', 'rejected']) expect(canTransitionRegulatory(from, 'accepted')).toBe(false)
    expect(REGULATORY_TRANSITIONS.accepted).toEqual(['follow_up_required'])
    expect(canTransitionRegulatory(null, 'handoff_opened')).toBe(true)
    expect(canTransitionRegulatory('nonsense', 'accepted')).toBe(false)
  })
  it('the newest version speaks for a destination', () => {
    expect(latestSubmission([])).toBeNull()
    expect(latestSubmission([{ destination: 'a', submission_version: 1, status: 'rejected' }, { destination: 'a', submission_version: 2, status: 'handoff_opened' }]).status).toBe('handoff_opened')
  })
  it('looking at another channel does not hide a confirmation', () => {
    const list = [{ destination: 'a', submission_version: 1, status: 'reporter_confirmed', updated_at: '2026-01-01' }, { destination: 'b', submission_version: 1, status: 'handoff_opened', updated_at: '2026-02-01' }]
    expect(latestSubmission(list).status).toBe('reporter_confirmed')
    expect(latestSubmission(list, 'b').status).toBe('handoff_opened')
    expect(latestSubmission([...list, { destination: 'b', submission_version: 2, status: 'accepted' }]).status).toBe('accepted')
  })
  it('the portal link carries no case data, and the wording never says it was sent', () => {
    expect(NAFDAC_PORTAL_URL).toBe('https://primaryreporting.who-umc.org/Reporting/Reporter?OrganizationID=NG')
    expect(NAFDAC_HANDOFF_COPY.notSent).toMatch(/does not send/)
  })
})

describe('flags', () => {
  it('are off unless they are exactly true', () => {
    expect(Object.values(readPvFlags(null)).every((v) => v === false)).toBe(true)
    expect(readPvFlags({ [PV_FLAGS.VIGIACCESS_API_ENABLED]: 'true' }).vigiaccess_api_enabled).toBe(false)
    expect(readPvFlags({ [PV_FLAGS.VIGIACCESS_API_ENABLED]: true }).vigiaccess_api_enabled).toBe(true)
  })
})

describe('version differences', () => {
  const v0 = { report: { patient_age: 30 }, products: [{ product_id: 'p1', product_brand_name: 'Ampiclox', dose: '250 mg' }, { product_id: 'p2', product_brand_name: 'Coartem' }], meds: [], reactions: [{ reaction_id: 'r1', reaction_description: 'Rash', outcome: 'recovering' }] }
  const v1 = { report: { patient_age: 31 }, products: [{ product_id: 'n1', source_row_id: 'p1', product_brand_name: 'Ampiclox', dose: '500 mg' }, { product_id: 'n3', product_brand_name: 'Panadol' }], meds: [], reactions: [{ reaction_id: 'x1', source_row_id: 'r1', reaction_description: 'Rash', outcome: 'recovered' }] }
  it('names each change with its earlier value', () => {
    expect(diffVersions(v0, v1).map((d) => [d.title, d.label, d.before, d.after])).toEqual([
      ['Report', 'Patient age', 30, 31], ['Ampiclox', 'Dose', '250 mg', '500 mg'], ['Panadol', 'Added', null, 'Panadol'], ['Coartem', 'Removed', 'Coartem', null], ['Rash', 'Outcome', 'recovering', 'recovered'],
    ])
  })
  it('an untouched copy has no differences', () => {
    const copy = { ...v0, products: v0.products.map((p) => ({ ...p, source_row_id: p.product_id, product_id: `c${p.product_id}` })), reactions: [{ ...v0.reactions[0], source_row_id: 'r1', reaction_id: 'c' }] }
    expect(diffVersions(v0, copy)).toEqual([])
    expect([versionLabel(null), versionLabel(2)]).toEqual(['Initial report', 'Follow-up 2'])
  })
})
