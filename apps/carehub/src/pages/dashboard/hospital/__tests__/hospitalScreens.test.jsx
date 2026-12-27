// Hospital Model Phase 1: the clinical screens on the foundation (docs/architecture/Hospital-Phase-1-Foundation.md).
// Reception keeps registering patients (built-in departments until the hospital configures its own, then the unit);
// Triage saves through record_hospital_triage and only triages patients waiting for it; the Doctor's chart shows a
// failed load instead of hiding the allergy banner.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const repo = vi.hoisted(() => ({
  visitUnits: vi.fn(), registerVisit: vi.fn(), searchClients: vi.fn(async () => []), recordTriage: vi.fn(), encounterSummary: vi.fn(),
  completeConsultation: vi.fn(), clinicians: vi.fn(), addAddendum: vi.fn(), possibleDuplicates: vi.fn(), patientEncounters: vi.fn(),
  doctorQueue: vi.fn(), clinicalForms: vi.fn(), nursingQueue: vi.fn(), respondEscalation: vi.fn(), saveDocument: vi.fn(),
  prescriptionQueries: vi.fn(), pharmacyQueue: vi.fn(),
  catalogue: vi.fn(), visitResults: vi.fn(), resultsInbox: vi.fn(), acknowledgeResults: vi.fn(), cancelLabItem: vi.fn(), cancelImaging: vi.fn(),
  criticalAlerts: vi.fn(), escalateCriticalAlerts: vi.fn(), recordCriticalContact: vi.fn(),
}))
const sb = vi.hoisted(() => ({ getEncounters: vi.fn() }))
vi.mock('../../../../modules/hospital/repositories', () => ({ hospitalRepository: repo }))
vi.mock('../../../../services/supabase', () => ({ getEncounters: sb.getEncounters, sbFetch: vi.fn() }))
vi.mock('../../../../providers/AuthProvider', () => ({ useAuth: () => ({ auth: { staff: { full_name: 'Dr Dayo' } } }) }))

import Reception from '../Reception.jsx'
import Triage from '../Triage.jsx'
import Doctor from '../Doctor.jsx'

let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 360)) })
const button = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text))
const field = (labelStart) => {
  const label = [...document.querySelectorAll('label')].find((l) => l.textContent.trim().startsWith(labelStart))
  return label && document.getElementById(label.htmlFor)
}
async function type(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
const click = (el) => act(async () => { el.click() })
async function mount(element) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(element) })
  await settle()
}

beforeEach(() => {
  Object.values(repo).forEach((f) => f.mockReset())
  repo.searchClients.mockResolvedValue([])
  repo.clinicians.mockResolvedValue([])
  repo.possibleDuplicates.mockResolvedValue([])
  repo.patientEncounters.mockResolvedValue([])
  repo.clinicalForms.mockResolvedValue({})
  repo.nursingQueue.mockResolvedValue([])
  repo.doctorQueue.mockResolvedValue([])
  repo.prescriptionQueries.mockResolvedValue([])
  repo.pharmacyQueue.mockResolvedValue([])
  repo.catalogue.mockResolvedValue([])
  repo.visitResults.mockResolvedValue({ lab: [], imaging: [] })
  repo.resultsInbox.mockResolvedValue([])
  repo.criticalAlerts.mockResolvedValue([])
  repo.escalateCriticalAlerts.mockResolvedValue(0)
  sb.getEncounters.mockReset().mockResolvedValue([])
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const brand = { id: 'biz-1', business_type: 'hospital' }

describe('Reception (regression of patient registration)', () => {
  async function registerAda() {
    await click(button('+ Register'))
    await type(field('Full Name'), 'Ada Obi')
    await type(field('Phone Number'), '08011111111')
  }

  it('without configured departments, registers with the built-in department name, as before', async () => {
    repo.visitUnits.mockResolvedValue([])
    repo.registerVisit.mockResolvedValue({ reg_no: 'REG-1', status: 'at_triage' })
    await mount(<Reception brand={brand} />)
    await registerAda()
    await type(field('Department'), 'Cardiology')
    await click(button('Register Patient'))
    await settle()
    expect(repo.registerVisit).toHaveBeenCalledTimes(1)
    const arg = repo.registerVisit.mock.calls[0][0]
    expect(arg).toMatchObject({ businessId: 'biz-1', clientId: null, client: { full_name: 'Ada Obi', phone: '08011111111' } })
    expect(arg.visit).toMatchObject({ department: 'Cardiology', pay_status: 'Pending' })
    expect(arg.visit).not.toHaveProperty('unit_id')
    expect(host.textContent).toContain('Patient Registered!')
  })

  it('with configured departments, offers them and records the visit\'s unit', async () => {
    repo.visitUnits.mockResolvedValue([{ id: 'u1', name: 'Medicine', kind: 'department' }, { id: 'u2', name: 'Front desk', kind: 'service_point' }])
    repo.registerVisit.mockResolvedValue({ reg_no: 'REG-2' })
    await mount(<Reception brand={brand} />)
    await registerAda()
    const dept = field('Department')
    expect([...dept.options].map((o) => o.textContent)).toEqual(['Select...', 'Medicine', 'Front desk (service point)'])
    await type(dept, 'u1')
    await click(button('Register Patient'))
    await settle()
    const visit = repo.registerVisit.mock.calls[0][0].visit
    expect(visit).toMatchObject({ unit_id: 'u1' })
    expect(visit).not.toHaveProperty('department')
  })

  it('shows the database\'s reason when registration is refused, and nothing is reported as saved', async () => {
    repo.visitUnits.mockResolvedValue([])
    repo.registerVisit.mockRejectedValue(new Error('Supabase error (400): That registration number is already in use. Clear it to have one made, or enter another.'))
    await mount(<Reception brand={brand} />)
    await registerAda()
    await click(button('Register Patient'))
    await settle()
    expect(host.textContent).toContain('That registration number is already in use')
    expect(host.textContent).not.toContain('Patient Registered!')
  })

  it('keeps the built-in departments when the hospital\'s units cannot be read', async () => {
    repo.visitUnits.mockRejectedValue(new Error('offline'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await mount(<Reception brand={brand} />)
    await click(button('+ Register'))
    expect([...field('Department').options].map((o) => o.textContent)).toContain('General OPD')
  })
})

describe('Reception: possible duplicates and the kind of visit (patient and encounter foundation)', () => {
  async function fillAda() {
    await click(button('+ Register'))
    await type(field('Full Name'), 'Ada Obi')
    await type(field('Phone Number'), '07011111111')
  }
  const dup = { client_id: 'c1', full_name: 'Ada Obi', phone: '0801 111 1111', date_of_birth: '1990-01-02', reasons: ['same_name_similar_phone'], exact: false }

  it('warns of a possible existing record before registering a new one; registers only once confirmed as a different person', async () => {
    repo.visitUnits.mockResolvedValue([])
    repo.possibleDuplicates.mockResolvedValue([dup])
    repo.registerVisit.mockResolvedValue({ reg_no: 'REG-9' })
    await mount(<Reception brand={brand} />)
    await fillAda()
    await click(button('Register Patient'))
    await settle()
    expect(repo.possibleDuplicates).toHaveBeenCalledWith({ businessId: 'biz-1', fullName: 'Ada Obi', dateOfBirth: undefined, phone: '07011111111' })
    expect(repo.registerVisit).not.toHaveBeenCalled()
    expect(host.textContent).toContain('This may be a patient we already have')
    expect(host.textContent).toContain('same name, phone ending the same')
    await click(button('It is a different person'))
    await click(button('Register New Patient'))
    await settle()
    expect(repo.registerVisit).toHaveBeenCalledTimes(1)
    expect(repo.registerVisit.mock.calls[0][0]).toMatchObject({ clientId: null, visit: { encounter_type: 'outpatient', source: 'walk_in' } })
  })

  it('an exact match cannot be registered as new: Reception uses the existing record', async () => {
    repo.visitUnits.mockResolvedValue([])
    repo.possibleDuplicates.mockResolvedValue([{ ...dup, exact: true, reasons: ['same_phone'] }])
    repo.searchClients.mockResolvedValue([{ id: 'c1', full_name: 'Ada Obi', phone: '0801 111 1111' }])
    repo.registerVisit.mockResolvedValue({ reg_no: 'REG-10' })
    await mount(<Reception brand={brand} />)
    await fillAda()
    await click(button('Register Patient'))
    await settle()
    expect(button('It is a different person')).toBeUndefined()
    await click(button('Use this record'))
    await settle()
    expect(host.textContent).toContain('Existing patient: Ada Obi')
    await click(button('Register Patient'))
    await settle()
    expect(repo.registerVisit.mock.calls[0][0]).toMatchObject({ clientId: 'c1' })
  })

  it('records the kind of visit and a referral source; a referral without its source is not sent', async () => {
    repo.visitUnits.mockResolvedValue([])
    repo.registerVisit.mockResolvedValue({ reg_no: 'REG-11' })
    await mount(<Reception brand={brand} />)
    await fillAda()
    await type(field('Kind of visit'), 'emergency')
    await type(field('Arrived by'), 'referral')
    await click(button('Register Patient'))
    await settle()
    expect(repo.registerVisit).not.toHaveBeenCalled()
    await type(field('Referred by'), 'General Hospital Ikeja')
    await click(button('Register Patient'))
    await settle()
    expect(repo.registerVisit.mock.calls[0][0].visit).toMatchObject({ encounter_type: 'emergency', source: 'referral', referral_source: 'General Hospital Ikeja' })
  })
})

describe('Reception: attending doctor (Phase 2)', () => {
  it('offers the hospital\'s doctors and records the chosen one as the attending clinician', async () => {
    repo.visitUnits.mockResolvedValue([])
    repo.clinicians.mockResolvedValue([{ staff_id: 's-1', full_name: 'Dr Dayo', role: 'Doctor' }])
    repo.registerVisit.mockResolvedValue({ reg_no: 'REG-3' })
    await mount(<Reception brand={brand} />)
    await click(button('+ Register'))
    await type(field('Full Name'), 'Ada Obi')
    await type(field('Phone Number'), '08011111111')
    expect(field('Assigned Doctor')).toBeFalsy()
    await type(field('Attending Doctor'), 's-1')
    await click(button('Register Patient'))
    await settle()
    const visit = repo.registerVisit.mock.calls[0][0].visit
    expect(visit).toMatchObject({ attending_staff_id: 's-1' })
    expect(visit).not.toHaveProperty('assigned_doctor')
  })

  it('keeps the free-text doctor field when no doctor is listed', async () => {
    repo.visitUnits.mockResolvedValue([])
    repo.registerVisit.mockResolvedValue({ reg_no: 'REG-4' })
    await mount(<Reception brand={brand} />)
    await click(button('+ Register'))
    await type(field('Full Name'), 'Ada Obi')
    await type(field('Phone Number'), '08011111111')
    await type(field('Assigned Doctor'), 'Dr Visiting')
    await click(button('Register Patient'))
    await settle()
    expect(repo.registerVisit.mock.calls[0][0].visit).toMatchObject({ assigned_doctor: 'Dr Visiting' })
  })
})

describe('Triage', () => {
  it('is the nursing workspace, reading the nursing queue from the database', async () => {
    repo.nursingQueue.mockResolvedValue([{ patient_id: 'p1', full_name: 'Ada Obi', reg_no: 'R1', status: 'at_triage', triage_status: 'waiting' }])
    await mount(<Triage brand={brand} />)
    expect(repo.nursingQueue).toHaveBeenCalledWith('biz-1')
    expect(host.textContent).toContain('Nursing & Triage')
    expect(host.textContent).toContain('Ada Obi')
    expect(sb.getEncounters).not.toHaveBeenCalled()
  })
})

describe('Doctor results (carehub_20270216)', () => {
  const released = (over = {}) => ({ id: 'li1', test_name: 'Glucose test', status: 'released', critical: true, result_version: 1, catalogued: true, released_by_name: 'Lanre',
    entries: [{ entry_no: 1, by: 'Lanre', values: [{ code: 'glucose', label: 'Glucose', kind: 'numeric', value_numeric: 4, unit: 'u/L', flag: 'critical_low', range: { low: 10, high: 20, critical_low: 5 } }] }],
    acknowledgements: [], ...over })

  it('shows the visit\'s results with flags and ranges, reports with only https links, and pending orders', async () => {
    repo.doctorQueue.mockResolvedValue([{ patient_id: 'p1', full_name: 'Ada', reg_no: 'R1' }])
    repo.encounterSummary.mockResolvedValue({ patient: { full_name: 'Ada Obi' }, triage: null, messages: [] })
    repo.visitResults.mockResolvedValue({
      lab: [released(), { id: 'li2', test_name: 'Malaria smear', status: 'ordered', result_version: 0, entries: [] }],
      imaging: [
        { id: 'i1', scan_type: 'Chest X-ray', status: 'completed', result_version: 1, released_by_name: 'Remi', reports: [{ entry_no: 1, findings: 'Clear', impression: 'Normal', report_url: 'https://pacs.example/1', by: 'Remi' }] },
        { id: 'i2', scan_type: 'USS', status: 'pending', result_version: 0, reports: [{ entry_no: 1, findings: 'x', report_url: 'javascript:alert(1)' }] },
      ],
    })
    await mount(<Doctor brand={brand} products={[]} />)
    await click(button('Open File'))
    await settle()
    expect(repo.visitResults).toHaveBeenCalledWith('p1')
    const results = host.querySelector('section[aria-labelledby="doctor-results-title"]')
    expect(results.textContent).toContain('Results (2 still pending)')
    expect(results.textContent).toContain('Glucose test')
    expect(results.textContent).toContain('4 u/L')
    expect(results.textContent).toContain('Critically low')
    expect(results.textContent).toContain('10–20 u/L')
    expect(results.textContent).toContain('Findings: Clear')
    expect([...results.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['https://pacs.example/1'])
  })

  it('a critical result is acknowledged only with the action taken', async () => {
    repo.doctorQueue.mockResolvedValue([{ patient_id: 'p1', full_name: 'Ada', reg_no: 'R1' }])
    repo.encounterSummary.mockResolvedValue({ patient: { full_name: 'Ada Obi' }, triage: null, messages: [] })
    repo.visitResults.mockResolvedValue({ lab: [released()], imaging: [] })
    repo.acknowledgeResults.mockResolvedValue({ acknowledged: 1 })
    await mount(<Doctor brand={brand} products={[]} />)
    await click(button('Open File'))
    await settle()
    await click(button('Acknowledge'))
    expect(repo.acknowledgeResults).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('A critical result needs a note of the action taken.')
    await type(document.getElementById('note-li1'), 'Called back; treated')
    await click(button('Acknowledge'))
    await settle()
    expect(repo.acknowledgeResults).toHaveBeenCalledWith({ items: [{ type: 'lab_item', id: 'li1' }], note: 'Called back; treated' })
  })

  it('lists results to review across the hospital, critical first', async () => {
    repo.resultsInbox.mockResolvedValue([
      { subject_type: 'lab_item', subject_id: 'a', patient_id: 'p2', patient_name: 'Bayo', reg_no: 'R2', name: 'Panel', critical: false, abnormal: true },
      { subject_type: 'lab_item', subject_id: 'b', patient_id: 'p1', patient_name: 'Ada', reg_no: 'R1', name: 'Glucose test', critical: true, abnormal: true },
    ])
    await mount(<Doctor brand={brand} products={[]} />)
    const inbox = host.querySelector('[aria-label="Results to review"]')
    expect(inbox.textContent).toContain('Results to review (2)')
    expect(inbox.textContent.indexOf('Ada')).toBeLessThan(inbox.textContent.indexOf('Bayo'))
    expect(inbox.textContent).toContain('Glucose test · critical')
  })
})

describe('Doctor patient record (Phase 3)', () => {
  it('shows earlier visits with signed consultations and addenda, and signs a new addendum', async () => {
    repo.doctorQueue.mockResolvedValue([{ patient_id: 'p1', full_name: 'Ada', reg_no: 'R2' }])
    const summary = (addenda) => ({ patient: { full_name: 'Ada Obi' }, triage: null, messages: [], lab: [], imaging: [], history: [
      { id: 'p1', current: true, consultations: [] },
      { id: 'v0', current: false, reg_no: 'R1', status: 'discharged', created_at: '2026-11-01T09:00:00Z',
        consultations: [{ id: 'c1', primary_diagnosis: 'Malaria', disposition: 'Discharge', signed_by_name: 'Dr Dayo', signed_at: '2026-11-01T10:00:00Z', addenda }] },
    ] })
    repo.encounterSummary.mockResolvedValueOnce(summary([])).mockResolvedValueOnce(summary([{ id: 'a1', note: 'RDT positive', author_name: 'Dr Dayo' }]))
    repo.addAddendum.mockResolvedValue({ addendum_id: 'a1' })
    await mount(<Doctor brand={brand} products={[]} />)
    await click(button('Open File'))
    await settle()
    const record = host.querySelector('section[aria-labelledby="doctor-history-title"]')
    expect(record.textContent).toContain('earlier visits (1)')
    expect(record.textContent).toContain('Malaria')
    expect(record.textContent).toContain('Signed by Dr Dayo')
    await type(document.getElementById('addendum-c1'), 'RDT positive')
    await click(button('Add addendum'))
    await settle()
    expect(repo.addAddendum).toHaveBeenCalledWith({ consultationId: 'c1', note: 'RDT positive' })
    expect(host.querySelector('section[aria-labelledby="doctor-history-title"]').textContent).toContain('Addendum: RDT positive')
  })
})

describe('Doctor chart', () => {
  it('a failed chart load is shown, not hidden; retrying shows the allergy and the patient from the client record', async () => {
    repo.doctorQueue.mockResolvedValue([{ patient_id: 'p1', full_name: 'Old Copy', reg_no: 'R1' }])
    repo.encounterSummary
      .mockRejectedValueOnce(new Error('Supabase error (500): boom'))
      .mockResolvedValueOnce({ patient: { full_name: 'Ada Obi', insurance: 'NHIS' }, triage: { allergies: 'Penicillin', bp: '120/80' }, messages: [] })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await mount(<Doctor brand={brand} products={[]} />)
    await click(button('Open File'))
    await settle()
    const alert = host.querySelector('[role="alert"]')
    expect(alert.textContent).toContain('do not assume there are none')
    expect(host.textContent).not.toContain('Penicillin')
    await click(button('Try again'))
    await settle()
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector('section[aria-label="Clinical context"]').textContent).toContain('Penicillin (noted at triage)')
    expect(host.textContent).toContain('Ada Obi')
    expect(host.textContent).toContain('Signed under your name (Dr Dayo)')
    expect(field('Doctor Name')).toBeFalsy()
  })
})

describe('Doctor: structured consultation (nursing and consultation workflows)', () => {
  const summary = {
    patient: { full_name: 'Ada Obi' }, messages: [], lab: [], imaging: [],
    triage: { chief_complaint: 'Fever for 3 days', bp: '130/85' },
    assessments: [
      { id: 't2', assessment_kind: 'reassessment', assessed_at: '2026-11-30T10:00:00Z', nurse_name: 'Nkem', priority_label: 'Urgent', pulse: '120', observations: [{ label: 'GCS', value: '14' }], amendments: [] },
      { id: 't1', assessment_kind: 'initial', assessed_at: '2026-11-30T09:00:00Z', nurse_name: 'Nkem', priority_label: 'Standard', pulse: '90', chief_complaint: 'Fever for 3 days', observations: [], amendments: [] },
    ],
    allergies: [{ id: 'a1', substance: 'Penicillin', severity: 'moderate' }],
    medicines: [{ id: 'rx1', status: 'pending', medicines: [{ name: 'Artemether', dose: '80mg' }], created_at: '2026-11-30T09:30:00Z' }],
    escalations: [{ id: 'e1', urgency: 'urgent', reason: 'Drowsy', status: 'open', raised_by_name: 'Nkem', raised_at: '2026-11-30T10:01:00Z' }],
    care_plan: [], visit: { encounter_type: 'outpatient' },
  }
  const TEMPLATE = { key: 'consultation.paeds', name: 'Paediatric review', specialty: 'Paediatrics', sections: [{ key: 'birth_history', label: 'Birth history', required: true }] }
  async function open() {
    repo.doctorQueue.mockResolvedValue([{ patient_id: 'p1', full_name: 'Ada Obi', reg_no: 'R1', priority_label: 'Urgent', priority_rank: 2, open_escalations: 1, escalation_urgency: 'urgent', presenting_concern: 'Fever for 3 days' }])
    repo.encounterSummary.mockResolvedValue(summary)
    repo.clinicalForms.mockResolvedValue({ templates: [TEMPLATE] })
    repo.catalogue.mockResolvedValue([{ key: 'lab_test.fbc', version_id: 'v1', kind: 'lab', name: 'Full blood count', definition: { name: 'Full blood count', components: [] } }])
    await mount(<Doctor brand={brand} products={[]} />)
    expect(host.textContent).toContain('Escalated (urgent)')
    expect(host.textContent).toContain('Concern: Fever for 3 days')
    await click(button('Open File'))
    await settle()
  }

  it('shows only the relevant context: allergies, current medicines, latest observations against the previous, the escalation', async () => {
    await open()
    const ctx = host.querySelector('section[aria-label="Clinical context"]').textContent
    expect(ctx).toContain('Penicillin (moderate)')
    expect(ctx).toContain('Artemether · 80mg')
    expect(ctx).toContain('Pulse 120 (was 90)')
    expect(ctx).toContain('GCS 14')
    expect(ctx).toContain('Escalated (urgent): Drowsy')
    repo.respondEscalation.mockResolvedValue({ status: 'acknowledged' })
    await click(button('Acknowledge'))
    await settle()
    expect(repo.respondEscalation).toHaveBeenCalledWith({ escalationId: 'e1', action: 'acknowledge', resolution: null })
  })

  it('an incomplete consultation is not sent; a complete one sends the structured fields, the template sections and the follow-up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await open()
    expect(field('Presenting Complaint').value).toBe('Fever for 3 days')
    await type(field('Specialty template'), 'consultation.paeds')
    await type(field('Primary Diagnosis'), 'Malaria')
    const labBox = [...document.querySelectorAll('input[type="checkbox"]')].find((b) => b.closest('label')?.textContent.includes('Laboratory'))
    await click(labBox)
    await type(field('Find a test'), 'blood')
    await click(button('Full blood count'))
    await click(button('Save & Send'))
    expect(repo.completeConsultation).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Enter the management plan.')
    await type(field('Management Plan'), 'Treat and review')
    await click(button('Save & Send'))
    expect(repo.completeConsultation).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Complete the template section "Birth history".')
    await type(field('Birth history'), 'Term')
    await type(field('Review of Systems'), 'No cough')
    await type(field('Follow-up Date'), '2099-01-01')
    await type(field('Follow-up Clinic'), 'General OPD')
    repo.completeConsultation.mockResolvedValue({ status: 'at_lab', sent: ['lab'] })
    await click(button('Save & Send'))
    await settle()
    expect(repo.completeConsultation).toHaveBeenCalledTimes(1)
    const arg = repo.completeConsultation.mock.calls[0][0]
    expect(arg.consultation).toMatchObject({ presenting_complaint: 'Fever for 3 days', review_of_systems: 'No cough', management_plan: 'Treat and review',
      primary_diagnosis: 'Malaria', template_key: 'consultation.paeds', sections: { birth_history: 'Term' }, follow_up_date: '2099-01-01', follow_up_clinic: 'General OPD' })
    expect(arg.lab.tests).toEqual([{ key: 'lab_test.fbc' }])
    expect(host.textContent).toContain('Consultation Saved!')
  })

  it('signs a progress note on the visit', async () => {
    await open()
    repo.saveDocument.mockResolvedValue({ status: 'signed' })
    await type(field('Title'), 'Review of results')
    await type(field('Note'), 'Improving')
    await click(button('Sign progress note'))
    await settle()
    expect(repo.saveDocument).toHaveBeenCalledWith({ patientId: 'p1', noteType: 'progress_note', title: 'Review of results', body: 'Improving', sign: true })
  })
})

describe('Doctor: structured prescription lines (hospital pharmacy)', () => {
  it('a medicine line needs dose, frequency and quantity; the line sends strength, form, quantity and the product by id only', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    repo.doctorQueue.mockResolvedValue([{ patient_id: 'p1', full_name: 'Ada Obi', reg_no: 'R1' }])
    repo.encounterSummary.mockResolvedValue({ patient: { full_name: 'Ada Obi' }, triage: { chief_complaint: 'Fever' }, messages: [] })
    repo.completeConsultation.mockResolvedValue({ status: 'at_pharmacy', sent: ['pharmacy'] })
    const products = [{ id: 'prod-1', name: 'Paracetamol 500mg', category: 'Medicines', stock: 10, cost_price: 5, generic_name: 'paracetamol' }]
    await mount(<Doctor brand={brand} products={products} />)
    await click(button('Open File'))
    await settle()
    await type(field('Primary Diagnosis'), 'Malaria')
    await type(field('Management Plan'), 'Treat')
    await type(document.querySelector('input[placeholder="Search medicines from inventory..."]'), 'para')
    await click(button('Paracetamol 500mg'))
    const pharmacyBox = [...document.querySelectorAll('input[type="checkbox"]')].find((b) => b.closest('label')?.textContent.includes('Pharmacy'))
    await click(pharmacyBox)
    await type(field('Dose'), '2 tablets')
    await type(field('Frequency'), 'Three times daily')
    await click(button('Save & Send'))
    expect(repo.completeConsultation).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Enter the quantity to supply for Paracetamol 500mg')
    await type(field('Strength'), '500mg')
    await type(field('Dosage form'), 'Tablet')
    await type(field('Quantity to supply'), '18')
    await click(button('Save & Send'))
    await settle()
    expect(repo.completeConsultation.mock.calls[0][0].medicines).toEqual([{ product_id: 'prod-1', name: 'Paracetamol 500mg', generic_name: 'paracetamol',
      strength: '500mg', dosage_form: 'Tablet', dose: '2 tablets', route: 'Oral', frequency: 'Three times daily', duration: '', quantity: 18, instructions: '' }])
  })

  it('shows the pharmacy\'s question and sends the doctor\'s answer', async () => {
    repo.prescriptionQueries.mockResolvedValue([{ prescription_id: 'rx1', patient_id: 'p1', patient_name: 'Ada Obi', reg_no: 'R1', status: 'clarification_requested',
      prescriber: 'Dr Dayo', note: 'Confirm the dose', noted_by: 'Phebe Pharm', mine: true }])
    repo.respondPrescriptionReview = vi.fn(async () => ({ status: 'pending' }))
    await mount(<Doctor brand={brand} products={[]} />)
    const panel = host.querySelector('[aria-label="Pharmacy queries"]')
    expect(panel.textContent).toContain('Phebe Pharm: Confirm the dose')
    await click(button('Answer'))
    await type(document.getElementById('q-note-rx1'), 'Dose confirmed')
    await click(button('Send answer'))
    await settle()
    expect(repo.respondPrescriptionReview).toHaveBeenCalledWith({ prescriptionId: 'rx1', action: 'answer', note: 'Dose confirmed' })
  })
})
