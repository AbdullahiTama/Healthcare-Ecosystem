// Prescription and hospital pharmacy (carehub_20270214): the repository's requests.
import { describe, it, expect } from 'vitest'
import { createHospitalRepository } from './index.js'

describe('hospitalRepository (pharmacy)', () => {
  it('calls the database functions with their parameters', async () => {
    const calls = []
    const repo = createHospitalRepository(async (path, o = {}) => { calls.push([path, o.body ? JSON.parse(o.body) : undefined]); return {} })
    await repo.pharmacyQueue('b')
    await repo.prescriptionDetail('rx')
    await repo.reviewPrescription({ prescriptionId: 'rx', action: 'clarify', note: 'q' })
    await repo.dispenseItems({ prescriptionId: 'rx', lines: [{ item_id: 'i', quantity: 2 }] })
    await repo.prescriptionQueries('b')
    await repo.respondPrescriptionReview({ prescriptionId: 'rx', action: 'answer', note: 'a' })
    await repo.issuePrescription({ patientId: 'p', items: [{ name: 'x' }], replaces: 'rx' })
    await repo.patientMedications('c')
    expect(calls).toEqual([
      ['rpc/hospital_pharmacy_queue', { p_business_id: 'b', p_closed_days: 2 }],
      ['rpc/hospital_prescription_detail', { p_prescription_id: 'rx' }],
      ['rpc/review_prescription', { p_prescription_id: 'rx', p_action: 'clarify', p_note: 'q' }],
      ['rpc/dispense_prescription_items', { p_prescription_id: 'rx', p_lines: [{ item_id: 'i', quantity: 2 }] }],
      ['rpc/hospital_prescription_queries', { p_business_id: 'b' }],
      ['rpc/respond_prescription_review', { p_prescription_id: 'rx', p_action: 'answer', p_note: 'a' }],
      ['rpc/issue_prescription', { p_patient_id: 'p', p_items: [{ name: 'x' }], p_notes: '', p_replaces: 'rx' }],
      ['rpc/hospital_patient_medications', { p_client_id: 'c' }],
    ])
  })
})
