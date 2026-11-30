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
}))
const sb = vi.hoisted(() => ({ getEncounters: vi.fn() }))
vi.mock('../../../../modules/hospital/repositories', () => ({ hospitalRepository: repo }))
vi.mock('../../../../services/supabase', () => ({ getEncounters: sb.getEncounters }))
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
  const queue = [
    { id: 'p1', full_name: 'Ada Obi', reg_no: 'R1', phone: '0801', status: 'at_triage' },
    { id: 'p2', full_name: 'Bayo Ade', reg_no: 'R2', phone: '0803', status: 'discharged' },
  ]

  it('offers triage only to patients waiting for it, and saves through record_hospital_triage without a typed nurse name', async () => {
    sb.getEncounters.mockResolvedValue(queue)
    repo.recordTriage.mockResolvedValue({ status: 'at_doctor' })
    await mount(<Triage brand={brand} />)
    expect([...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Start Triage')).toHaveLength(1)
    expect(host.textContent).toContain('Not waiting for triage')
    await click(button('Start Triage'))
    expect(field('Nurse Name')).toBeFalsy()
    await type(field('Temperature'), '37.2')
    await type(field('Allergies'), 'Penicillin')
    await click(button('Save Vitals'))
    await settle()
    expect(repo.recordTriage).toHaveBeenCalledWith({ patientId: 'p1', vitals: expect.objectContaining({ temperature: '37.2', allergies: 'Penicillin' }) })
    expect(host.textContent).toContain('Triage Complete!')
  })

  it('shows the database\'s reason when the patient is no longer waiting', async () => {
    sb.getEncounters.mockResolvedValue(queue)
    repo.recordTriage.mockRejectedValue(new Error('Supabase error (400): This patient is not waiting for triage (at doctor).'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await mount(<Triage brand={brand} />)
    await click(button('Start Triage'))
    await click(button('Save Vitals'))
    await settle()
    expect(host.textContent).toContain('This patient is not waiting for triage (at doctor).')
    expect(host.textContent).not.toContain('Triage Complete!')
  })
})

describe('Doctor results (Phase 2)', () => {
  it('shows the encounter\'s lab results and imaging reports, with only https links', async () => {
    sb.getEncounters.mockResolvedValue([{ id: 'p1', full_name: 'Ada', reg_no: 'R1', status: 'at_doctor' }])
    repo.encounterSummary.mockResolvedValue({
      patient: { full_name: 'Ada Obi' }, triage: null, messages: [],
      lab: [{ id: 'l1', tests: [{ name: 'MP' }], status: 'completed', result: { results: [{ test_name: 'MP', result: 'Positive' }], summary: 'malaria', performed_by: 'Lanre' } }],
      imaging: [
        { id: 'i1', scan_type: 'X-ray', body_part: 'Chest', status: 'completed', report: 'Normal chest', report_url: 'https://pacs.example/1' },
        { id: 'i2', scan_type: 'USS', status: 'pending', report: '', report_url: 'javascript:alert(1)' },
      ],
    })
    await mount(<Doctor brand={brand} products={[]} />)
    await click(button('Open File'))
    await settle()
    const results = host.querySelector('section[aria-labelledby="doctor-results-title"]')
    expect(results.textContent).toContain('Results (1 still pending)')
    expect(results.textContent).toContain('MP: Positive')
    expect(results.textContent).toContain('Summary: malaria')
    expect(results.textContent).toContain('Normal chest')
    expect([...results.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['https://pacs.example/1'])
  })
})

describe('Doctor patient record (Phase 3)', () => {
  it('shows earlier visits with signed consultations and addenda, and signs a new addendum', async () => {
    sb.getEncounters.mockResolvedValue([{ id: 'p1', full_name: 'Ada', reg_no: 'R2', status: 'at_doctor' }])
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
    sb.getEncounters.mockResolvedValue([{ id: 'p1', full_name: 'Old Copy', reg_no: 'R1', status: 'at_doctor' }])
    repo.encounterSummary
      .mockRejectedValueOnce(new Error('Supabase error (500): boom'))
      .mockResolvedValueOnce({ patient: { full_name: 'Ada Obi', insurance: 'NHIS' }, triage: { allergies: 'Penicillin', bp: '120/80' }, messages: [] })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await mount(<Doctor brand={brand} products={[]} />)
    await click(button('Open File'))
    await settle()
    const alert = host.querySelector('[role="alert"]')
    expect(alert.textContent).toContain('do not assume there are none')
    expect(host.textContent).not.toContain('ALLERGY')
    await click(button('Try again'))
    await settle()
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.textContent).toContain('ALLERGY: Penicillin')
    expect(host.textContent).toContain('Ada Obi')
    expect(host.textContent).toContain('Saved under your name: Dr Dayo')
    expect(field('Doctor Name')).toBeFalsy()
  })
})
