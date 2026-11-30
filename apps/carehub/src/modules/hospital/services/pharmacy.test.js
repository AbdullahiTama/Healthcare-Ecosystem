// Prescription and hospital pharmacy (carehub_20270214): the pharmacy's pure rules.
import { describe, it, expect } from 'vitest'
import { pharmacyQueueRows, PHARMACY_VIEWS, prescriptionDetail, dispenseLines, medicationRows, rxStatusLabel } from './pharmacy.js'
import { prescriptionLineProblem, hospitalErrorMessage } from './index.js'

const DETAIL = prescriptionDetail({
  prescription: { id: 'rx', status: 'verified', setting: 'ward', prescriber: 'Dr Dayo', prescriber_role: 'Doctor' },
  items: [
    { id: 'a', medicine_name: 'Paracetamol', quantity: 10, dispensed: 4, outstanding: 6, product: { id: 'p', name: 'Para', stock: 6, tracking_mode: 'none', batches: [] } },
    { id: 'b', medicine_name: 'Amoxicillin', quantity: 15, outstanding: 15, product: { id: 'q', name: 'Amox', stock: 40, tracking_mode: 'batch_expiry', batches: [{ id: 'b1', quantity: 40 }] } },
    { id: 'c', medicine_name: 'ORS', quantity: null, outstanding: null },
    { id: 'd', medicine_name: 'Done', quantity: 2, outstanding: 0, dispensed: 2 },
  ],
})

describe('pharmacy rules', () => {
  it('reads the queue and sorts it into views', () => {
    const rows = pharmacyQueueRows([{ prescription_id: 'r', status: 'clarification_requested', setting: 'ward', items: 2, items_open: 1 }, null])
    expect(rows[0]).toMatchObject({ statusLabel: 'Waiting for the prescriber', ward: true, itemsOpen: 1 })
    expect(PHARMACY_VIEWS.find((v) => v.key === 'waiting').test(rows[0])).toBe(true)
    expect(rxStatusLabel('partially_dispensed')).toBe('Partly dispensed')
  })

  it('reads a prescription: open items, ward supply, tracked products', () => {
    expect(DETAIL).toMatchObject({ ward: true, prescriber: 'Dr Dayo, Doctor', statusLabel: 'Verified: to dispense' })
    expect(DETAIL.items.map((i) => i.open)).toEqual([true, true, true, false])
    expect(DETAIL.items[1].product.tracked).toBe(true)
    expect(prescriptionDetail(null).items).toEqual([])
  })

  it('builds only the filled, valid dispensing lines (mirrors dispense_prescription_items)', () => {
    expect(dispenseLines(DETAIL, {})).toEqual({ problem: 'Enter a quantity to dispense, or record a medicine as unavailable.', lines: [] })
    expect(dispenseLines(DETAIL, { a: { quantity: '7' } }).problem).toMatch(/Only 6 of Paracetamol/)
    expect(dispenseLines(DETAIL, { a: { quantity: '1.5' } }).problem).toMatch(/whole number/)
    expect(dispenseLines(DETAIL, { b: { quantity: '5' } }).problem).toMatch(/Choose the batch of Amox/)
    expect(dispenseLines(DETAIL, { c: { unavailable: true } }).problem).toMatch(/why ORS cannot be supplied/)
    expect(dispenseLines(DETAIL, { a: { quantity: '6', note: ' Counselled ' }, b: { quantity: '5', batchId: 'b1' }, c: { unavailable: true, reason: 'None' }, d: { quantity: '1' } }))
      .toEqual({ problem: '', lines: [{ item_id: 'a', quantity: 6, note: 'Counselled' }, { item_id: 'b', quantity: 5, batch_id: 'b1' }, { item_id: 'c', unavailable: true, reason: 'None' }] })
  })

  it('reads the medication record', () => {
    expect(medicationRows([{ item_id: 'i', medicine_name: 'Para', strength: '500mg', dosage_form: 'Tablet', dose: '2', frequency: 'TDS', duration: '3 days',
      quantity: 18, dispensed: 10, outstanding: 8, prescription_status: 'partially_dispensed' }])[0])
      .toMatchObject({ detail: '500mg Tablet', sig: '2 · TDS · for 3 days', dispensed: 10, outstanding: 8, status: 'Partly dispensed' })
  })

  it('a prescription line needs a name, dose, frequency and a whole quantity', () => {
    expect(prescriptionLineProblem({ name: 'Para', dose: '2', freq: 'TDS', quantity: '10' })).toBe('')
    expect(prescriptionLineProblem({ name: '', dose: '2', freq: 'TDS', quantity: '10' })).toMatch(/Name every medicine/)
    expect(prescriptionLineProblem({ name: 'Para', dose: '2', frequency: '', quantity: '10' })).toMatch(/dose and frequency for Para/)
    expect(prescriptionLineProblem({ name: 'Para', dose: '2', freq: 'TDS', quantity: '0' })).toMatch(/quantity to supply for Para/)
  })

  it('shows the pharmacy functions\' messages, nothing else', () => {
    expect(hospitalErrorMessage(new Error('Supabase error (400): Only 5 of Paracetamol 500mg tablets in stock. Dispense what is in stock now, or record it as unavailable.'), 'x')).toMatch(/^Only 5/)
    expect(hospitalErrorMessage(new Error('Supabase error (400): A signed prescription cannot be changed; the doctor cancels it and writes a new one.'), 'x')).toMatch(/signed prescription/)
    expect(hospitalErrorMessage(new Error('Supabase error (500): INVENTORY_INCONSISTENT: x'), 'fallback')).toBe('fallback')
  })
})
