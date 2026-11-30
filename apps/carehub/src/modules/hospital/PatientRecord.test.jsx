// Patient Records (carehub_20270212): find → confirm identity → record; each part only for the modules that may read
// it; sign then amend (the signed text stays). The repository is injected, so nothing here reaches the network.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import PatientRecord from './PatientRecord.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 350)) })
const button = (text) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text))
const tabs = () => [...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent.trim())
const tab = (name) => [...host.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim() === name)
const byId = (id) => document.getElementById(id)
async function type(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
const click = async (el) => { await act(async () => { el.click() }); await settle() }

const ADA = { client_id: 'c1', full_name: 'Ada Obi', phone: '0801 111 1111', date_of_birth: '1990-01-02', gender: 'Female', last_reg_no: 'REG-1', visits: 1, open_status: 'at_doctor', last_visit: '2026-11-29T09:00:00Z' }
const VISIT = { id: 'e1', reg_no: 'REG-1', status: 'at_doctor', encounter_type: 'outpatient', source: 'walk_in', department: 'Medicine', assigned_doctor: 'Dr Dayo', created_at: '2026-11-29T09:00:00Z', closed_at: null, routes: [] }
const SIGNED = { id: 'd1', patient_id: 'e1', note_type: 'progress_note', title: 'Ward round', body: 'Febrile, alert.', status: 'signed', author_name: 'Dr Dayo', author_role: 'Doctor', signed_by_name: 'Dr Dayo', signed_at: '2026-11-29T10:00:00Z', mine: true, amendments: [] }

function fakeRepo(over = {}) {
  return {
    searchPatients: vi.fn(async () => [ADA]),
    patientEncounters: vi.fn(async () => [VISIT]),
    patientAllergies: vi.fn(async () => [{ id: 'a1', substance: 'Penicillin', severity: 'moderate', status: 'active' }]),
    patientTimeline: vi.fn(async () => [
      { at: '2026-11-29T10:00:00Z', kind: 'note', title: 'Ward round', detail: 'progress note · signed', author: 'Dr Dayo', ref_id: 'd1' },
      { at: '2026-11-29T09:00:00Z', kind: 'encounter', title: 'Outpatient visit REG-1', ref_id: 'e1' },
    ]),
    patientDocuments: vi.fn(async () => [SIGNED]),
    possibleDuplicates: vi.fn(async () => []),
    patientMedications: vi.fn(async () => [{ item_id: 'm1', medicine_name: 'Paracetamol', strength: '500mg', dosage_form: 'Tablet', dose: '2 tablets', frequency: 'TDS',
      quantity: 18, dispensed: 10, outstanding: 8, prescriber: 'Dr Dayo', signed_at: '2026-11-30T09:00:00Z', prescription_status: 'partially_dispensed', reg_no: 'REG-1' }]),
    patientResults: vi.fn(async () => ({
      lab: [{ id: 'l1', test_name: 'Glucose test', status: 'reviewed', critical: true, result_version: 1, released_at: '2026-11-30T10:00:00Z', released_by_name: 'Lanre Lab',
        validated_by_name: 'Sade Scientist', reviewed_by_name: 'Dr Dayo', reg_no: 'REG-1',
        entries: [{ entry_no: 1, values: [{ code: 'g', label: 'Glucose', kind: 'numeric', value_numeric: 4, unit: 'u/L', flag: 'critical_low', range: { low: 10, high: 20 } }] }] }],
      imaging: [{ id: 'x1', scan_type: 'Chest X-ray', status: 'completed', result_version: 1, reports: [{ entry_no: 1, findings: 'Clear', impression: 'Normal' }] }],
    })),
    saveDocument: vi.fn(async () => ({})), amendDocument: vi.fn(async () => ({})), recordAllergy: vi.fn(async () => ({})),
    setAllergyStatus: vi.fn(async () => {}), routeEncounter: vi.fn(async () => ({})), resolveDuplicate: vi.fn(async () => ({})),
    visitUnits: vi.fn(async () => [{ id: 'u2', name: 'Cardiology', kind: 'department' }]), clinicians: vi.fn(async () => []),
    ...over,
  }
}
async function mount(repository, { modules = ['doctor'], role = 'Doctor' } = {}) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<PatientRecord brand={{ id: 'biz-1' }} role={role} modules={modules} repository={repository} />) })
  await settle()
}
async function openAda() {
  await type(byId('record-search'), 'Ada')
  await settle()
  await click(button('Ada Obi'))
  await click(button('Identity confirmed'))
}
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('PatientRecord', () => {
  it('finds a patient, asks for identity confirmation before opening, then shows the context panel and timeline', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await type(byId('record-search'), 'Ada')
    await settle()
    expect(repo.searchPatients).toHaveBeenCalledWith('biz-1', 'Ada')
    await click(button('Ada Obi'))
    expect(host.textContent).toContain('Confirm the patient’s identity')
    expect(repo.patientTimeline).not.toHaveBeenCalled() // nothing of the record before confirmation
    await click(button('Identity confirmed'))
    expect(host.textContent).toContain('Allergies: Penicillin (moderate)')
    expect(host.textContent).toContain('Outpatient: Waiting for the doctor')
    expect(repo.patientTimeline).toHaveBeenCalledWith('c1')
    expect(host.querySelector('[aria-label="Patient timeline"]').textContent).toContain('Ward round')
    expect(tabs()).toEqual(['Timeline', 'Visits', 'Documents', 'Allergies', 'Medicines', 'Results'])
  })

  it('reception sees the timeline, visits and duplicates, but not documents or allergies', async () => {
    const repo = fakeRepo()
    await mount(repo, { modules: ['reception'], role: 'Receptionist' })
    await openAda()
    expect(tabs()).toEqual(['Timeline', 'Visits', 'Possible duplicates'])
    expect(repo.patientAllergies).not.toHaveBeenCalled()
    expect(host.textContent).not.toContain('Allergies:')
  })

  it('someone without a clinical module is told the screen is for clinical staff', async () => {
    await mount(fakeRepo(), { modules: [], role: 'Cashier' })
    expect(host.textContent).toContain('for the hospital’s clinical staff')
  })

  it('a signed document offers no edit, only an addendum or a correction; a correction needs a reason', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await openAda()
    await click(tab('Documents'))
    expect(host.textContent).toContain('Signed by Dr Dayo 2026-11-29 10:00')
    expect(button('Edit draft')).toBeUndefined()
    await click(button('Add correction'))
    await type(byId('amend-body-d1'), 'Febrile, drowsy.')
    await click(button('Add and sign'))
    expect(repo.amendDocument).not.toHaveBeenCalled() // the reason is missing
    await type(byId('amend-reason-d1'), 'Wrong word')
    await click(button('Add and sign'))
    expect(repo.amendDocument).toHaveBeenCalledWith({ documentId: 'd1', kind: 'correction', body: 'Febrile, drowsy.', reason: 'Wrong word' })
    expect(repo.patientDocuments).toHaveBeenCalledTimes(2)
  })

  it('writes and signs a new document on the open visit', async () => {
    const repo = fakeRepo({ patientDocuments: vi.fn(async () => []) })
    await mount(repo)
    await openAda()
    await click(tab('Documents'))
    expect(host.textContent).toContain('No clinical documents yet.')
    await click(button('New document'))
    await type(byId('doc-title'), 'Admission note')
    await type(byId('doc-body'), 'History and examination.')
    await click(button('Sign'))
    expect(repo.saveDocument).toHaveBeenCalledWith({ patientId: 'e1', documentId: null, noteType: 'clinical_note', title: 'Admission note', body: 'History and examination.', sign: true })
  })

  it('routes an open visit with a reason and shows the database\'s refusal as it is', async () => {
    const repo = fakeRepo({ routeEncounter: vi.fn().mockRejectedValueOnce(new Error('Supabase error (400): This visit is closed; register a new visit instead.')) })
    await mount(repo, { modules: ['reception'], role: 'Receptionist' })
    await openAda()
    await click(tab('Visits'))
    await click(button('Outpatient · REG-1'))
    await type(byId('route-unit'), 'u2')
    await type(byId('route-reason'), 'Chest pain')
    await click(button('Route visit'))
    expect(repo.routeEncounter).toHaveBeenCalledWith({ patientId: 'e1', unitId: 'u2', attendingStaffId: null, reason: 'Chest pain' })
    expect(document.body.textContent).toContain('This visit is closed')
  })

  it('shows load failures with a retry, and an empty timeline', async () => {
    const repo = fakeRepo({ patientTimeline: vi.fn().mockRejectedValueOnce(new Error('Supabase error (500): x')).mockResolvedValue([]) })
    await mount(repo)
    await openAda()
    expect(host.textContent).toContain('Could not load this part of the record')
    await click(button('Try again') || button('Retry'))
    expect(host.textContent).toContain('Nothing recorded for this patient yet.')
  })

  it('reception records two records as different people with a reason; only the owner is offered a merge', async () => {
    const dup = [{ client_id: 'c2', full_name: 'OBI, Ada', phone: '0701 111 1111', date_of_birth: '1990-01-02', reasons: ['same_name_and_birth_date'], exact: false }]
    const repo = fakeRepo({ possibleDuplicates: vi.fn(async () => dup) })
    await mount(repo, { modules: ['reception'], role: 'Receptionist' })
    await openAda()
    await click(tab('Possible duplicates'))
    expect(host.textContent).toContain('same name and date of birth')
    expect(button('Same person')).toBeUndefined()
    await click(button('Different people'))
    await type(byId('dup-reason-c2'), 'Different mothers')
    await click(button('Record as different'))
    expect(repo.resolveDuplicate).toHaveBeenCalledWith({ businessId: 'biz-1', keepClientId: 'c1', otherClientId: 'c2', decision: 'distinct', reason: 'Different mothers' })
  })

  it('doctors and the pharmacy see the medication record: what was prescribed, by whom, and what was supplied', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await openAda()
    await click(tab('Medicines'))
    const list = host.querySelector('[aria-label="Medicines"]').textContent
    expect(list).toContain('Paracetamol 500mg Tablet')
    expect(list).toContain('prescribed 18 · dispensed 10 · 8 to supply')
    expect(list).toContain('Partly dispensed')
    expect(repo.patientMedications).toHaveBeenCalledWith('c1')
  })

  it('doctors see released results across the patient\'s visits (carehub_20270216)', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await openAda()
    await click(tab('Results'))
    const lab = host.querySelector('[aria-label="Lab results"]').textContent
    expect(lab).toContain('Glucose test')
    expect(lab).toContain('Critically low')
    expect(lab).toContain('validated by Sade Scientist · reviewed by Dr Dayo')
    expect(host.querySelector('[aria-label="Imaging reports"]').textContent).toContain('Findings: Clear')
    expect(repo.patientResults).toHaveBeenCalledWith('c1')
  })
})
