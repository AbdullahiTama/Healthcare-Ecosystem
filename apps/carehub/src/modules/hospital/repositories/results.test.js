// Catalogues, orders, results and review (carehub_20270216): the repository's requests.
import { describe, it, expect } from 'vitest'
import { createHospitalRepository } from './index.js'

describe('hospitalRepository (orders and results)', () => {
  it('calls the database functions with their parameters', async () => {
    const calls = []
    const repo = createHospitalRepository(async (path, o = {}) => { calls.push([path, o.body ? JSON.parse(o.body) : undefined]); return {} })
    await repo.catalogue('b')
    await repo.placeOrders({ patientId: 'p', lab: { tests: [{ key: 'lab_test.g' }] }, imaging: [] })
    await repo.labWorklist('b')
    await repo.labRequestDetail('r')
    await repo.recordLabResults({ itemId: 'i', values: { g: 4 } })
    await repo.recordLabResults({ itemId: 'i', values: { g: 5 }, reason: 'Repeat' })
    await repo.releaseLabResults(['i', 'j'])
    await repo.cancelLabItem({ itemId: 'i', reason: 'x' })
    await repo.imagingWorklist('b', 5)
    await repo.imagingDetail('s')
    await repo.reportImaging({ requestId: 's', findings: 'F', impression: 'I' })
    await repo.releaseImaging('s')
    await repo.cancelImaging({ requestId: 's', reason: 'x' })
    await repo.visitResults('p')
    await repo.resultsInbox('b')
    await repo.acknowledgeResults({ items: [{ type: 'lab_item', id: 'i' }], note: 'Treated' })
    expect(calls).toEqual([
      ['rpc/hospital_catalogue', { p_business_id: 'b' }],
      ['rpc/place_orders', { p_patient_id: 'p', p_lab: { tests: [{ key: 'lab_test.g' }] }, p_imaging: [] }],
      ['rpc/hospital_lab_worklist', { p_business_id: 'b', p_days: 2 }],
      ['rpc/hospital_lab_request_detail', { p_request_id: 'r' }],
      ['rpc/record_lab_results', { p_item_id: 'i', p_values: { g: 4 }, p_reason: null }],
      ['rpc/record_lab_results', { p_item_id: 'i', p_values: { g: 5 }, p_reason: 'Repeat' }],
      ['rpc/release_lab_results', { p_item_ids: ['i', 'j'] }],
      ['rpc/cancel_lab_item', { p_item_id: 'i', p_reason: 'x' }],
      ['rpc/hospital_imaging_worklist', { p_business_id: 'b', p_days: 5 }],
      ['rpc/hospital_imaging_detail', { p_request_id: 's' }],
      ['rpc/report_imaging', { p_request_id: 's', p_findings: 'F', p_impression: 'I', p_technique: '', p_report_url: '', p_reason: null }],
      ['rpc/release_imaging', { p_request_id: 's' }],
      ['rpc/cancel_imaging', { p_request_id: 's', p_reason: 'x' }],
      ['rpc/hospital_visit_results', { p_patient_id: 'p' }],
      ['rpc/hospital_results_inbox', { p_business_id: 'b' }],
      ['rpc/acknowledge_results', { p_items: [{ type: 'lab_item', id: 'i' }], p_note: 'Treated' }],
    ])
  })
})
