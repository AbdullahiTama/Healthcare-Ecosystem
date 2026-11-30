// The hospital pharmacy (carehub_20270214): the queue from the database; review (verify, ask, reject with a reason);
// dispensing (partial, batch, unavailable with a reason); the record of every event. The repository is injected.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import PharmacyWorkspace from './PharmacyWorkspace.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const button = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text))
const tab = (name) => [...host.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim().startsWith(name))
const byId = (id) => document.getElementById(id)
async function type(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
const click = async (el) => { await act(async () => { el.click() }); await settle() }

const QUEUE = [
  { prescription_id: 'rx1', patient_id: 'p1', patient_name: 'Ada Obi', reg_no: 'R1', prescriber: 'Dr Dayo', signed_at: '2026-11-30T09:00:00Z', status: 'pending', items: 2, items_open: 2, allergies: 1 },
  { prescription_id: 'rx2', patient_id: 'p2', patient_name: 'Bayo Ade', reg_no: 'R2', prescriber: 'Dr Dayo', signed_at: '2026-11-30T09:10:00Z', status: 'verified', items: 1, items_open: 1, allergies: 0, setting: 'ward' },
  { prescription_id: 'rx3', patient_id: 'p3', patient_name: 'Chi Eze', reg_no: 'R3', prescriber: 'Dr Bola', status: 'clarification_requested', items: 1, items_open: 1, last_review_note: 'Dose?' },
]
const detail = (status, over = {}) => ({
  prescription: { id: 'rx1', status, prescriber: 'Dr Dayo', prescriber_role: 'Doctor', signed_at: '2026-11-30T09:00:00Z', notes: 'Review in 3 days' },
  patient: { client_id: 'c1', full_name: 'Ada Obi', gender: 'Female' }, encounter: { id: 'p1', reg_no: 'R1', status: 'at_pharmacy' },
  allergies: [{ substance: 'Penicillin', severity: 'severe' }],
  items: [
    { id: 'i1', line_no: 1, medicine_name: 'Paracetamol', strength: '500mg', dosage_form: 'Tablet', dose: '2 tablets', frequency: 'TDS', quantity: 18, dispensed: 0, outstanding: 18,
      product: { id: 'prod1', name: 'Paracetamol 500mg', stock: 10, tracking_mode: 'none', batches: [] } },
    { id: 'i2', line_no: 2, medicine_name: 'Amoxicillin', quantity: 15, dispensed: 0, outstanding: 15,
      product: { id: 'prod2', name: 'Amoxicillin 500mg', stock: 40, tracking_mode: 'batch_expiry', batches: [{ id: 'b1', batch_number: 'AMX-1', quantity: 40, expiry_date: '2099-01-01' }] } },
  ],
  reviews: status === 'pending' ? [] : [{ id: 'v1', action: 'verified', by_name: 'Phebe', by_role: 'Pharmacist', created_at: '2026-11-30T09:30:00Z' }],
  dispensing: [],
  ...over,
})
function fakeRepo(over = {}) {
  return {
    pharmacyQueue: vi.fn(async () => QUEUE),
    prescriptionDetail: vi.fn(async () => detail('pending')),
    reviewPrescription: vi.fn(async () => ({ status: 'verified' })),
    dispenseItems: vi.fn(async () => ({ status: 'partially_dispensed' })),
    ...over,
  }
}
async function mount(repository) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<PharmacyWorkspace brand={{ id: 'biz-1' }} repository={repository} />) })
  await settle()
}
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('PharmacyWorkspace', () => {
  it('shows the queue by view: to review, to dispense (ward marked), waiting for the prescriber with the note', async () => {
    await mount(fakeRepo())
    expect(host.textContent).toContain('Ada Obi')
    expect(host.textContent).toContain('1 allergy')
    expect(host.textContent).not.toContain('Bayo Ade')
    await click(tab('To dispense'))
    expect(host.textContent).toContain('Bayo Ade')
    expect(host.textContent).toContain('Ward')
    await click(tab('Waiting'))
    expect(host.textContent).toContain('Note: Dose?')
  })

  it('a pending prescription shows the allergies and is verified, or rejected only with a reason; it cannot be dispensed yet', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await click(button('Open'))
    expect(host.querySelector('[role="alert"]').textContent).toContain('Allergies: Penicillin · severe')
    expect(host.textContent).toContain('Prescriber\'s notes: Review in 3 days')
    expect(byId('qty-i1')).toBeNull()
    await click(button('Reject'))
    await click(button('Reject prescription'))
    expect(repo.reviewPrescription).not.toHaveBeenCalled()
    await type(byId('rx-review-note'), 'Allergic to penicillins')
    await click(button('Reject prescription'))
    expect(repo.reviewPrescription).toHaveBeenCalledWith({ prescriptionId: 'rx1', action: 'reject', note: 'Allergic to penicillins' })
    await click(button('Verify'))
    expect(repo.reviewPrescription).toHaveBeenLastCalledWith({ prescriptionId: 'rx1', action: 'verify' })
  })

  it('dispenses part from stock, needs a batch for a tracked product, and records an unavailable medicine with its reason', async () => {
    const repo = fakeRepo({ prescriptionDetail: vi.fn(async () => detail('verified')) })
    await mount(repo)
    await click(button('Open'))
    await type(byId('qty-i1'), '20')
    await click(button('Record dispensing'))
    expect(document.body.textContent).toContain('Only 18 of Paracetamol is still to be dispensed.')
    await type(byId('qty-i1'), '10')
    await type(byId('qty-i2'), '15')
    await click(button('Record dispensing'))
    expect(document.body.textContent).toContain('Choose the batch of Amoxicillin 500mg to dispense from.')
    expect(repo.dispenseItems).not.toHaveBeenCalled()
    await click(byId('unavail-i2'))
    await click(button('Record dispensing'))
    expect(document.body.textContent).toContain('Enter why Amoxicillin cannot be supplied.')
    await type(byId('reason-i2'), 'Out of stock')
    await click(button('Record dispensing'))
    expect(repo.dispenseItems).toHaveBeenCalledWith({ prescriptionId: 'rx1', lines: [
      { item_id: 'i1', quantity: 10 }, { item_id: 'i2', unavailable: true, reason: 'Out of stock' }] })
  })

  it('dispenses a batch-tracked medicine from the chosen batch, and shows the database\'s stock refusal as it is', async () => {
    const repo = fakeRepo({ prescriptionDetail: vi.fn(async () => detail('verified')),
      dispenseItems: vi.fn().mockRejectedValueOnce(new Error('Supabase error (400): Only 10 of Paracetamol 500mg in stock. Dispense what is in stock now, or record it as unavailable.')) })
    await mount(repo)
    await click(button('Open'))
    await type(byId('qty-i2'), '15')
    await type(byId('batch-i2'), 'b1')
    await click(button('Record dispensing'))
    expect(repo.dispenseItems).toHaveBeenCalledWith({ prescriptionId: 'rx1', lines: [{ item_id: 'i2', quantity: 15, batch_id: 'b1' }] })
    expect(document.body.textContent).toContain('Only 10 of Paracetamol 500mg in stock.')
  })

  it('shows the full record: prescribed and signed, reviewed, dispensed with the stock movement, unavailable with the reason', async () => {
    const repo = fakeRepo({ prescriptionDetail: vi.fn(async () => detail('dispensed', { dispensing: [
      { id: 'e1', kind: 'dispensed', medicine_name: 'Paracetamol', quantity: 10, dispensed_by_name: 'Phebe', dispensed_role: 'Pharmacist', created_at: '2026-11-30T09:40:00Z',
        movement: { qty_before: 10, qty_after: 0 } },
      { id: 'e2', kind: 'unavailable', medicine_name: 'Amoxicillin', reason: 'Out of stock', dispensed_by_name: 'Phebe', created_at: '2026-11-30T09:41:00Z' },
    ] })) })
    await mount(repo)
    await click(tab('Recently closed'))
    await click(tab('To review'))
    await click(button('Open'))
    const record = host.querySelector('[aria-label="Prescription record"]').textContent
    expect(record).toContain('Prescribed and signed by Dr Dayo, Doctor')
    expect(record).toContain('Verified by Phebe, Pharmacist')
    expect(record).toContain('Paracetamol: 10 dispensed by Phebe, Pharmacist · stock 10 → 0')
    expect(record).toContain('Amoxicillin: recorded unavailable by Phebe (Out of stock)')
    expect(button('Record dispensing')).toBeUndefined()
    expect(button('Verify')).toBeUndefined()
  })

  it('shows a load failure with a retry', async () => {
    await mount(fakeRepo({ pharmacyQueue: vi.fn().mockRejectedValueOnce(new Error('Supabase error (500): x')).mockResolvedValue([]) }))
    expect(host.textContent).toContain('Could not load this')
    await click(button('Retry'))
    expect(host.textContent).toContain('No prescriptions here right now.')
  })
})
