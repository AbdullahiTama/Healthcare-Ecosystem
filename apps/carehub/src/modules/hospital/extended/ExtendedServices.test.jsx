// Extended hospital services (carehub_20270220), the screens: Wards & Inpatients (lists by role, loading, error and
// empty states, a request, approval onto a ward and bed, a transfer that needs a reason), the medication chart
// (given only once supplied, a reason otherwise, entered in error), the discharge summary (what stops signing,
// signing, then addenda only), procedures (start needs consent or a written exception), referrals (reception records
// an external reply, a decline needs a reason), chronic care (reception sees gaps and recalls only; recording an
// entry) and Hospital Setup (switching a service, a blank example register). The repository is injected.
// docs/architecture/Hospital-Extended-Services.md
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn() }))
import InpatientWorkspace from './InpatientWorkspace.jsx'
import ProceduresWorkspace from './ProceduresWorkspace.jsx'
import ReferralsWorkspace from './ReferralsWorkspace.jsx'
import ChronicCareWorkspace from './ChronicCareWorkspace.jsx'
import ExtendedServicesSetup from './ExtendedServicesSetup.jsx'
import DischargeSummary from './DischargeSummary.jsx'
import MedicationChart from './MedicationChart.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const buttons = () => [...host.querySelectorAll('button')]
const button = (text) => buttons().find((b) => b.textContent.trim().startsWith(text))
const tab = (name) => [...host.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim().startsWith(name))
const byId = (id) => document.getElementById(id)
const text = () => host.textContent
async function type(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
const click = async (el) => { await act(async () => { el.click() }); await settle() }
const submit = async (form) => { await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) }); await settle() }
async function mount(el) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(el) })
  await settle()
}
afterEach(() => { act(() => root.unmount()); host.remove() })

const now = new Date().toISOString()
const ADMITTED = { id: 'a1', status: 'admitted', patient_name: 'Ada Obi', reg_no: 'IP-1', ward: 'Ward A', ward_unit_id: 'w1', bed: 'A1', bed_unit_id: 'b1', days: 1,
  admitted_at: now, requested_at: now, requested_by_name: 'Dr Dayo', urgency: 'routine', attending_name: 'Dr Dayo' }
const REQUESTED = { id: 'a2', status: 'requested', patient_name: 'Chi Eze', urgency: 'urgent', requested_at: now, requested_by_name: 'Dr Dayo', requested_ward_id: 'w1', requested_ward: 'Ward A' }
const BOARD = { wards: [{ id: 'w1', name: 'Ward A', counts: { total: 2, occupied: 1, available: 1, cleaning: 0, out_of_service: 0 },
  beds: [{ id: 'b1', name: 'A1', state: 'available', occupied: true, patient: { admission_id: 'a1', name: 'Ada Obi', reg_no: 'IP-1' } },
    { id: 'b2', name: 'A2', state: 'available', occupied: false, patient: null }] },
{ id: 'w2', name: 'Ward B', counts: { total: 1, occupied: 0, available: 1, cleaning: 0, out_of_service: 0 }, beds: [{ id: 'b3', name: 'B1', state: 'available', occupied: false, patient: null }] }],
beds_without_ward: 0 }

describe('Wards & Inpatients', () => {
  const repo = (over = {}) => ({
    inpatients: vi.fn(async () => ({ requests: [REQUESTED], admitted: [{ ...ADMITTED, reason: 'Pneumonia', reviewed_today: false, summary_status: null }] })),
    bedBoard: vi.fn(async () => BOARD),
    admission: vi.fn(async (id) => (id === 'a2' ? { ...REQUESTED, clinical: true, reason: 'Asthma', beds: [], transfers: [] }
      : { ...ADMITTED, clinical: true, reason: 'Pneumonia', beds: [{ ward: 'Ward A', bed: 'A1', allocated_at: now, allocated_by_name: 'Rita' }], transfers: [] })),
    decideAdmission: vi.fn(async () => ({})),
    transferPatient: vi.fn(async () => ({})),
    requestAdmission: vi.fn(async () => ({})),
    searchPatients: vi.fn(async () => [{ client_id: 'c1', full_name: 'Bayo Ade', phone: '0803' }]),
    patientEncounters: vi.fn(async () => [{ id: 'e1', reg_no: 'REG-1', created_at: now }]),
    setBedState: vi.fn(async () => ({})),
    ...over,
  })

  it('reception sees requests and inpatients without clinical flags; nothing for other roles', async () => {
    const r = repo({ inpatients: vi.fn(async () => ({ requests: [REQUESTED], admitted: [ADMITTED] })) })
    await mount(<InpatientWorkspace businessId='b1' modules={['reception']} repository={r} />)
    expect(text()).toMatch(/Waiting for a decision \(1\)/)
    expect(text()).toMatch(/Ada Obi/)
    expect(text()).not.toMatch(/No doctor review today/)
    expect(button('Request admission')).toBeUndefined()
    act(() => root.unmount()); host.remove()
    await mount(<InpatientWorkspace businessId='b1' modules={['lab']} repository={r} />)
    expect(text()).toMatch(/for reception, nursing and doctors/)
  })

  it('shows loading failures with a retry, and the empty state', async () => {
    let fail = true
    const r = repo({ inpatients: vi.fn(async () => { if (fail) throw new Error('offline'); return { requests: [], admitted: [] } }) })
    await mount(<InpatientWorkspace businessId='b1' modules={['triage']} repository={r} />)
    expect(host.querySelector('[role="alert"], [role="status"]') || text()).toBeTruthy()
    fail = false
    await click(button('Try again') || button('Retry'))
    expect(text()).toMatch(/No patients are admitted/)
  })

  it('a doctor requests an admission (the form checks the reason first)', async () => {
    const r = repo()
    await mount(<InpatientWorkspace businessId='b1' modules={['doctor']} repository={r} />)
    await click(button('Request admission'))
    await type(byId('adm-q'), 'Bayo')
    await submit(byId('adm-q').closest('form'))
    await click(button('Bayo Ade'))
    await submit(host.querySelector('form[aria-label="Request admission"]'))
    expect(text()).toMatch(/Give the reason for admission/)
    expect(r.requestAdmission).not.toHaveBeenCalled()
    await type(byId('adm-reason'), 'Severe dehydration')
    await type(byId('adm-urgency'), 'urgent')
    await submit(host.querySelector('form[aria-label="Request admission"]'))
    expect(r.requestAdmission).toHaveBeenCalledWith({ patientId: 'e1', details: { reason: 'Severe dehydration', urgency: 'urgent', requested_ward_id: null, requested_ward_note: null } })
  })

  it('a doctor approves onto a ward and a free bed', async () => {
    const r = repo()
    await mount(<InpatientWorkspace businessId='b1' modules={['doctor']} repository={r} />)
    await click(button('Chi Eze'))
    expect(text()).toMatch(/Reason: Asthma/)
    await click(button('Approve'))
    const bedOptions = [...byId('ipa-bed').options].map((o) => o.textContent)
    expect(bedOptions).toContain('A2')
    expect(bedOptions).not.toContain('A1')
    await type(byId('ipa-bed'), 'b2')
    await submit(host.querySelector('form[aria-label="Approve admission"]'))
    expect(r.decideAdmission).toHaveBeenCalledWith({ admissionId: 'a2', decision: 'approve', details: { ward_unit_id: 'w1', bed_unit_id: 'b2', note: null } })
  })

  it('a transfer to another ward needs the reason and the condition at transfer', async () => {
    const r = repo()
    await mount(<InpatientWorkspace businessId='b1' modules={['triage']} repository={r} />)
    await click(button('Ada Obi'))
    await click(button('Transfer'))
    await type(byId('ipa-ward'), 'w2')
    await submit(host.querySelector('form[aria-label="Transfer"]'))
    expect(text()).toMatch(/Give the reason for the transfer/)
    await type(byId('ipa-reason'), 'Isolation')
    await submit(host.querySelector('form[aria-label="Transfer"]'))
    expect(text()).toMatch(/condition at transfer/)
    await type(byId('ipa-condition'), 'Stable on oxygen')
    await type(byId('ipa-bed'), 'b3')
    await submit(host.querySelector('form[aria-label="Transfer"]'))
    expect(r.transferPatient).toHaveBeenCalledWith({ admissionId: 'a1', details: { to_ward_unit_id: 'w2', to_bed_unit_id: 'b3', reason: 'Isolation',
      condition_summary: 'Stable on oxygen', outstanding_actions: null } })
  })

  it('the bed board asks why a bed is out of service', async () => {
    const r = repo()
    await mount(<InpatientWorkspace businessId='b1' modules={['reception']} repository={r} />)
    await click(tab('Bed board'))
    expect(text()).toMatch(/1 occupied · 1 free/)
    await type(byId('bed-state-b2'), 'out_of_service')
    expect(r.setBedState).not.toHaveBeenCalled()
    await type(byId('bed-note-b2'), 'Broken rail')
    await submit(byId('bed-note-b2').closest('form'))
    expect(r.setBedState).toHaveBeenCalledWith({ bedId: 'b2', state: 'out_of_service', note: 'Broken rail' })
  })
})

describe('medication chart', () => {
  const chart = { can_chart: true, items: [
    { item_id: 'i1', medicine_name: 'Metronidazole', prescription_status: 'verified', dose: '500 mg', route: 'IV', supplied: 0, prescriber: 'Dr Dayo', administrations: [] },
    { item_id: 'i2', medicine_name: 'Heparin', prescription_status: 'pending', supplied: 0, prescriber: 'Dr Dayo', administrations: [] },
    { item_id: 'i3', medicine_name: 'Ceftriaxone', prescription_status: 'dispensed', dose: '1 g', supplied: 5, prescriber: 'Dr Dayo',
      administrations: [{ id: 'm1', outcome: 'given', administered_at: now, by: 'Nkem', voided: false }] }] }

  it('given only once supplied, a reason otherwise; a wrong dose is marked entered in error', async () => {
    const r = { medicationChart: vi.fn(async () => chart), recordAdministration: vi.fn(async () => ({})), voidAdministration: vi.fn(async () => ({})) }
    await mount(<MedicationChart admissionId='a1' repository={r} notify={() => {}} />)
    expect(text()).toMatch(/Waiting for the pharmacy to verify it/)
    await click(button('Chart a dose'))
    await submit(host.querySelector('form[aria-label="Chart a dose of Metronidazole"]'))
    expect(text()).toMatch(/has not supplied this medicine yet/)
    await type(byId('mar-outcome-i1'), 'not_available')
    await submit(host.querySelector('form[aria-label="Chart a dose of Metronidazole"]'))
    expect(text()).toMatch(/Give the reason/)
    await type(byId('mar-reason-i1'), 'Awaiting pharmacy')
    await submit(host.querySelector('form[aria-label="Chart a dose of Metronidazole"]'))
    expect(r.recordAdministration).toHaveBeenCalledWith({ itemId: 'i1', details: expect.objectContaining({ outcome: 'not_available', reason: 'Awaiting pharmacy' }) })
    await click(button('Entered in error'))
    await type(byId('void-m1'), 'Wrong time')
    await submit(byId('void-m1').closest('form'))
    expect(r.voidAdministration).toHaveBeenCalledWith({ administrationId: 'm1', reason: 'Wrong time' })
  })
})

describe('discharge summary', () => {
  const draft = { id: 's1', status: 'draft', author_name: 'Dr Dayo', updated_at: now, instructions: null, follow_up_plan: null, hospital_course: null, addenda: [],
    items: [{ kind: 'diagnosis', role: 'principal', description: 'Pneumonia' }],
    medications: [{ prescription_item_id: 'i3', source: 'ward', medicine_name: 'Ceftriaxone', decision: null }] }

  it('shows what stops signing, then saves and signs', async () => {
    let current = draft
    const r = { dischargeSummary: vi.fn(async () => ({ summary: current })), saveDischargeSummary: vi.fn(async () => ({})),
      signDischargeSummary: vi.fn(async () => { current = { ...current, status: 'signed', signed_at: now, signed_by_name: 'Dr Dayo', instructions: 'Rest' }; return {} }) }
    await mount(<DischargeSummary admissionId='a1' modules={['doctor']} repository={r} notify={() => {}} />)
    expect(text()).toMatch(/Write the discharge instructions/)
    expect(text()).toMatch(/Decide each medicine .*Ceftriaxone/)
    expect(button('Sign').disabled).toBe(true)
    await type(byId('ds-instructions'), 'Rest')
    await type(byId('ds-followup'), 'Clinic in 2 weeks')
    await type(byId('dsm-dec-0'), 'stop')
    expect(text()).toMatch(/reason for each change or stop: Ceftriaxone/)
    await type(byId('dsm-reason-0'), 'Course complete')
    expect(button('Sign').disabled).toBe(false)
    await click(button('Sign'))
    expect(r.saveDischargeSummary.mock.calls[0][0].payload.medications[0]).toMatchObject({ prescription_item_id: 'i3', decision: 'stop', reason: 'Course complete' })
    expect(r.signDischargeSummary).toHaveBeenCalledWith('s1')
    expect(text()).toMatch(/Signed .* by Dr Dayo/)
    expect(byId('ds-instructions')).toBeNull()
  })

  it('a signed summary is read-only; a correction needs its reason; nurses only read', async () => {
    const signed = { ...draft, status: 'signed', signed_at: now, signed_by_name: 'Dr Dayo', instructions: 'Rest',
      medications: [{ ...draft.medications[0], decision: 'continue', id: 'x' }], items: [{ ...draft.items[0], id: 'y' }] }
    const r = { dischargeSummary: vi.fn(async () => ({ summary: signed })), addDischargeAddendum: vi.fn(async () => ({})) }
    await mount(<DischargeSummary admissionId='a1' modules={['doctor']} repository={r} notify={() => {}} />)
    await click(button('Add an addendum or correction'))
    await type(byId('dsa-kind'), 'correction')
    await type(byId('dsa-body'), 'Follow-up in 1 week')
    await submit(host.querySelector('form[aria-label="Add to the signed summary"]'))
    expect(text()).toMatch(/Write the correction and its reason/)
    await type(byId('dsa-reason'), 'Clinic asked')
    await submit(host.querySelector('form[aria-label="Add to the signed summary"]'))
    expect(r.addDischargeAddendum).toHaveBeenCalledWith({ summaryId: 's1', kind: 'correction', body: 'Follow-up in 1 week', reason: 'Clinic asked' })
    act(() => root.unmount()); host.remove()
    await mount(<DischargeSummary admissionId='a1' modules={['triage']} repository={r} notify={() => {}} />)
    expect(button('Add an addendum')).toBeUndefined()
    expect(text()).toMatch(/Ceftriaxone/)
  })

  it('a signed summary is shown as a document naming the patient first; nothing prints until chosen', async () => {
    const signed = { ...draft, status: 'signed', signed_at: now, signed_by_name: 'Dr Dayo', instructions: 'Rest <at home>',
      medications: [{ ...draft.medications[0], decision: 'continue', id: 'x' }], items: [{ ...draft.items[0], id: 'y' }] }
    const r = { dischargeSummary: vi.fn(async () => ({ summary: signed })) }
    const actions = { createPdf: vi.fn(async () => new Blob(['%PDF'])), save: vi.fn(), share: vi.fn(), print: vi.fn(), canShare: () => false }
    const print = vi.spyOn(window, 'print').mockImplementation(() => {})
    await mount(<DischargeSummary admissionId='a1' admission={ADMITTED} brand={{ name: 'St Luke Hospital' }} modules={['triage']} repository={r} notify={() => {}} documentActions={actions} />)
    await click(button('Print, save or share'))
    const html = document.body.querySelector('iframe[title="Preview of Discharge Summary"]').getAttribute('srcdoc')
    for (const t of ['St Luke Hospital', 'Ada Obi', 'IP-1', 'Pneumonia (principal)', 'Rest &lt;at home&gt;', 'Ceftriaxone', 'Signed by']) expect(html).toContain(t)
    expect(print).not.toHaveBeenCalled()
    expect(actions.print).not.toHaveBeenCalled()
    await act(async () => { [...document.body.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save PDF').click() })
    await settle()
    expect(actions.save).toHaveBeenCalledWith(expect.any(Blob), expect.stringMatching(/^discharge-summary-ada-obi-ip-1-\d{4}-\d{2}-\d{2}\.pdf$/))
    print.mockRestore()
  })
})

describe('procedures', () => {
  const P = { id: 'p1', name: 'Bronchoscopy', patient_name: 'Ada Obi', status: 'scheduled', urgency: 'routine', reg_no: 'IP-1', requested_at: now, requested_by_name: 'Dr Dayo',
    scheduled_start: now, duration_minutes: 60, unit: 'Theatre 1', performer_name: 'Dr Dayo', indication: 'Collapse', fit_to_proceed: true, consent_in_force: false,
    assessments: [], consents: [], observations: [], events: [{ event: 'requested', at: now, by: 'Dr Dayo' }] }
  it('reception sees the schedule without clinical content; a doctor starts only with consent or a written exception', async () => {
    const r = { procedures: vi.fn(async () => [{ ...P, indication: undefined }]), procedure: vi.fn(async () => P), startProcedure: vi.fn(async () => ({})) }
    await mount(<ProceduresWorkspace businessId='b1' modules={['reception']} repository={r} />)
    expect(text()).toMatch(/Bronchoscopy · Ada Obi/)
    expect(button('Request a procedure')).toBeUndefined()
    act(() => root.unmount()); host.remove()
    await mount(<ProceduresWorkspace businessId='b1' modules={['doctor']} repository={r} />)
    await click(button('Bronchoscopy'))
    expect(text()).toMatch(/Indication: Collapse/)
    expect(text()).toMatch(/No consent recorded/)
    await click(button('Start'))
    await submit(host.querySelector('form[aria-label="Start the procedure"]'))
    expect(text()).toMatch(/Record consent first, or write why/)
    expect(r.startProcedure).not.toHaveBeenCalled()
    await type(byId('pst-exc'), 'Unconscious, no relative')
    await submit(host.querySelector('form[aria-label="Start the procedure"]'))
    expect(r.startProcedure).toHaveBeenCalledWith({ procedureId: 'p1', consentExceptionReason: 'Unconscious, no relative' })
  })
})

describe('referrals', () => {
  it('reception records an external reply; a decline needs a reason', async () => {
    const R = { id: 'r1', status: 'sent', destination_kind: 'external', destination: 'City Hospital', patient_name: 'Dee', reg_no: 'REG-4', urgency: 'routine',
      created_at: now, created_by_name: 'Dr Dayo', referring: true, receiving: false, events: [{ event: 'sent', at: now, by: 'Dr Dayo' }] }
    const r = { referrals: vi.fn(async () => [R]), referralAction: vi.fn(async () => ({})) }
    await mount(<ReferralsWorkspace businessId='b1' modules={['reception']} repository={r} />)
    expect(text()).toMatch(/Dee → City Hospital/)
    expect(text()).not.toMatch(/Reason:/)
    await click(button('Decline'))
    await submit(host.querySelector('form[aria-label="Decline"]'))
    expect(text()).toMatch(/Reason is required/)
    await type(byId('ref-note-r1'), 'Not their speciality')
    await submit(host.querySelector('form[aria-label="Decline"]'))
    expect(r.referralAction).toHaveBeenCalledWith({ referralId: 'r1', action: 'decline', note: 'Not their speciality' })
  })
})

describe('chronic care', () => {
  const REG = [{ key: 'register.hypertension', name: 'Hypertension', definition: { name: 'Hypertension', measures: [{ code: 'bp', label: 'Blood pressure', unit: 'mmHg' }] } }]
  it('reception sees care gaps and recalls only, and creates recalls', async () => {
    const r = { registers: vi.fn(async () => REG), careGaps: vi.fn(async () => [{ patient_name: 'Bayo', register_name: 'Hypertension', item_label: 'Blood pressure', due_on: '2026-12-01', recall: null }]),
      createRecalls: vi.fn(async () => ({ created: 1 })), recalls: vi.fn(async () => []) }
    await mount(<ChronicCareWorkspace businessId='b1' modules={['reception']} repository={r} />)
    expect(tab('Patient')).toBeUndefined()
    expect(text()).toMatch(/Bayo.*Blood pressure/)
    await click(button('Create recalls'))
    expect(r.createRecalls).toHaveBeenCalledWith({ businessId: 'b1', registerKey: null })
  })
  it('says when no register is active', async () => {
    await mount(<ChronicCareWorkspace businessId='b1' modules={['doctor']} repository={{ registers: vi.fn(async () => []) }} />)
    expect(text()).toMatch(/No register is active yet/)
  })
  it('a nurse records a measure of the register', async () => {
    const enrol = { id: 'en1', register_key: 'register.hypertension', register_name: 'Hypertension', status: 'active', enrolled_at: now, definition: REG[0].definition,
      entries: [], gaps: [{ kind: 'measure', item_code: 'bp', item_label: 'Blood pressure', due_on: '2026-12-01' }], recalls: [] }
    const r = { registers: vi.fn(async () => REG), searchPatients: vi.fn(async () => [{ client_id: 'c1', full_name: 'Bayo Ade' }]),
      registerPatient: vi.fn(async () => ({ enrolments: [enrol] })), recordRegisterEntry: vi.fn(async () => ({})) }
    await mount(<ChronicCareWorkspace businessId='b1' modules={['triage']} repository={r} />)
    await type(byId('cc-pp-q'), 'Bayo')
    await submit(byId('cc-pp-q').closest('form'))
    await click(button('Bayo Ade'))
    expect(text()).toMatch(/Blood pressure: due 2026-12-01/)
    await click(button('Record'))
    await submit(host.querySelector('form[aria-label="Record for Hypertension"]'))
    expect(text()).toMatch(/Choose an item of this register/)
    await type(byId('cc-item-en1'), 'bp')
    await type(byId('cc-value-en1'), '150/95')
    await submit(host.querySelector('form[aria-label="Record for Hypertension"]'))
    expect(r.recordRegisterEntry).toHaveBeenCalledWith({ enrolmentId: 'en1', details: { kind: 'measure', item_code: 'bp', value: '150/95', note: null, performed_at: null } })
  })
})

describe('Hospital Setup › Extended services', () => {
  it('switches a service on and drafts a blank example register', async () => {
    const r = { services: vi.fn(async () => []), extendedConfigVersions: vi.fn(async () => []), setExtendedService: vi.fn(async () => ({})),
      createConfigDraft: vi.fn(async () => ({})) }
    await mount(<ExtendedServicesSetup businessId='b1' repository={r} toast={() => {}} />)
    const switches = [...host.querySelectorAll('[role="switch"]')]
    expect(switches.map((s) => s.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false', 'false'])
    await click(switches[0])
    expect(r.setExtendedService).toHaveBeenCalledWith('b1', 'inpatient', true)
    await click(button('Diabetes'))
    const call = r.createConfigDraft.mock.calls[0]
    expect(call[0]).toBe('b1')
    expect(call[1]).toMatchObject({ type: 'template', key: 'register.diabetes' })
    expect(JSON.stringify(call[1].definition)).not.toMatch(/interval_days/)
  })
})
