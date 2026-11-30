// The nursing workspace (carehub_20270213): the queue from the database, the initial assessment (refused when
// incomplete, saved through record_triage_assessment), reassessment, escalation, amendment and the care plan. The
// repository is injected, so nothing here reaches the network.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import NursingWorkspace from './NursingWorkspace.jsx'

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

const FORMS = {
  triage_scale: { configured: true, levels: [{ code: 'red', label: 'Red', rank: 1, reassess_minutes: 15 }, { code: 'green', label: 'Green', rank: 3 }] },
  observations: { items: [{ code: 'gcs', label: 'GCS', kind: 'number', min: 3, max: 15 }] },
}
const WAITING = { patient_id: 'p1', client_id: 'c1', full_name: 'Ada Obi', reg_no: 'R1', encounter_type: 'emergency', status: 'at_triage', triage_status: 'waiting', arrived_at: '2026-11-30T09:00:00Z' }
const UNDER_CARE = { patient_id: 'p2', client_id: 'c2', full_name: 'Bayo Ade', reg_no: 'R2', status: 'at_doctor', triage_status: 'triaged', priority_label: 'Green', priority_rank: 3,
  assigned_nurse: 'Nkem', reassess_due_at: '2000-01-01T00:00:00Z', reassessment_overdue: true, open_escalations: 1, escalation_urgency: 'urgent' }

function fakeRepo(over = {}) {
  return {
    clinicalForms: vi.fn(async () => FORMS),
    nursingQueue: vi.fn(async () => [WAITING, UNDER_CARE]),
    assignNurse: vi.fn(async () => ({})),
    encounterSummary: vi.fn(async () => ({ allergies: [{ id: 'a1', substance: 'Penicillin' }], assessments: [], escalations: [], care_plan: [] })),
    recordAssessment: vi.fn(async () => ({ priority_label: 'Red', status: 'at_doctor' })),
    amendAssessment: vi.fn(async () => ({})),
    raiseEscalation: vi.fn(async () => ({})),
    patientDocuments: vi.fn(async () => []),
    saveDocument: vi.fn(async () => ({})),
    carePlan: vi.fn(async () => []),
    addCarePlanItem: vi.fn(async () => ({})),
    recordCarePlanEvent: vi.fn(async () => ({})),
    nurses: vi.fn(async () => [{ staff_id: 's1', full_name: 'Nkem', role: 'Nurse' }]),
    clinicians: vi.fn(async () => [{ staff_id: 's2', full_name: 'Dr Dayo', role: 'Doctor' }]),
    ...over,
  }
}
async function mount(repository) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<NursingWorkspace brand={{ id: 'biz-1' }} repository={repository} />) })
  await settle()
}
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('NursingWorkspace', () => {
  it('shows waiting patients with priority, nurse and status; views for reassessment due and escalations; takes a patient', async () => {
    const repo = fakeRepo()
    await mount(repo)
    expect(host.textContent).toContain('Ada Obi')
    expect(host.textContent).toContain('Emergency')
    expect(host.textContent).toContain('Waiting for triage')
    expect(host.textContent).not.toContain('Bayo Ade')
    await click(tab('Reassessment due'))
    expect(host.textContent).toContain('Bayo Ade')
    expect(host.textContent).toContain('Reassessment overdue')
    expect(host.textContent).toContain('Nurse: Nkem')
    await click(tab('Escalated'))
    expect(host.textContent).toContain('Escalated (urgent)')
    await click(tab('Waiting'))
    await click(button('Take'))
    expect(repo.assignNurse).toHaveBeenCalledWith({ patientId: 'p1' })
    expect(repo.nursingQueue).toHaveBeenCalledTimes(2)
  })

  it('an incomplete triage is not sent; a complete one is, with the scale, pain, observations and escalation', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await click(button('Triage'))
    expect(host.textContent).toContain('Allergies: Penicillin')
    await click(button('Record triage'))
    expect(repo.recordAssessment).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Enter the presenting concern.')
    await type(byId('ta-concern'), 'Fitting')
    await click([...host.querySelectorAll('input[type="radio"]')].find((r) => r.value === 'red'))
    await click(button('Record triage'))
    expect(document.body.textContent).toContain('Record at least one vital sign')
    await type(byId('ta-obs-gcs'), '16')
    await click(button('Record triage'))
    expect(document.body.textContent).toContain('GCS must be between 3 and 15.')
    await type(byId('ta-obs-gcs'), '12')
    await type(byId('ta-pulse'), '130')
    await type(byId('ta-pain'), '7')
    expect(byId('ta-reassess').value).toBe('15') // from the level
    await click(byId('ta-escalate'))
    await type(byId('ta-esc-reason'), 'Ongoing seizure')
    await click(button('Record triage'))
    expect(repo.recordAssessment).toHaveBeenCalledTimes(1)
    const { patientId, assessment } = repo.recordAssessment.mock.calls[0][0]
    expect(patientId).toBe('p1')
    expect(assessment).toMatchObject({ presenting_concern: 'Fitting', priority_code: 'red', pulse: '130', pain_score: 7, reassess_in_minutes: 15,
      observations: [{ code: 'gcs', value: '12' }], escalation: { urgency: 'urgent', reason: 'Ongoing seizure' } })
    expect(typeof assessment.assessed_at).toBe('string')
  })

  it('reassesses a patient under care without asking again for the presenting concern; shows the database\'s refusal', async () => {
    const repo = fakeRepo({ recordAssessment: vi.fn().mockRejectedValueOnce(new Error('Supabase error (400): This visit is closed.')).mockResolvedValue({}) })
    await mount(repo)
    await click(tab('All under care'))
    await click(button('Open'))
    expect(byId('ta-concern')).toBeNull()
    await type(byId('ta-pulse'), '88')
    await click([...host.querySelectorAll('input[type="radio"]')].find((r) => r.value === 'green'))
    await click(button('Record reassessment'))
    expect(document.body.textContent).toContain('This visit is closed.')
  })

  it('a correction to a recorded assessment needs a reason; the assessment itself is never edited', async () => {
    const repo = fakeRepo({ encounterSummary: vi.fn(async () => ({ allergies: [], escalations: [], care_plan: [],
      assessments: [{ id: 't1', assessment_kind: 'initial', assessed_at: '2026-11-30T09:00:00Z', nurse_name: 'Nkem', priority_label: 'Red', bp: '120/80', observations: [], amendments: [] }] })) })
    await mount(repo)
    await click(button('Triage'))
    await click(tab('Assessments'))
    expect(host.textContent).toContain('BP 120/80')
    expect(button('Edit')).toBeUndefined()
    await click(button('Add correction'))
    await type(byId('amend-t1'), 'BP was 130/85')
    await click(button('Add and sign'))
    expect(repo.amendAssessment).not.toHaveBeenCalled()
    await type(byId('amend-reason-t1'), 'Misread')
    await click(button('Add and sign'))
    expect(repo.amendAssessment).toHaveBeenCalledWith({ triageId: 't1', kind: 'correction', body: 'BP was 130/85', reason: 'Misread' })
  })

  it('escalates to the doctor with a reason', async () => {
    const repo = fakeRepo()
    await mount(repo)
    await click(button('Triage'))
    await click(tab('Escalation'))
    await click(button('Escalate'))
    expect(repo.raiseEscalation).not.toHaveBeenCalled()
    await type(byId('esc-reason'), 'SpO2 falling')
    await type(byId('esc-urgency'), 'emergency')
    await click(button('Escalate'))
    expect(repo.raiseEscalation).toHaveBeenCalledWith({ patientId: 'p1', urgency: 'emergency', reason: 'SpO2 falling' })
  })

  it('care plan: adds an item with its responsible nurse; delayed needs a reason; evaluation is recorded', async () => {
    const item = { id: 'i1', need: 'Risk of falls', goal: 'No falls', intervention: 'Bed rails', status: 'active', events: [], review_due: true }
    const repo = fakeRepo({ carePlan: vi.fn(async () => [item]) })
    await mount(repo)
    await click(button('Triage'))
    await click(tab('Care plan'))
    expect(host.textContent).toContain('Risk of falls')
    expect(host.textContent).toContain('Review due')
    await click(button('Add care plan item'))
    await type(byId('cp-need'), 'Hydration')
    await click(button('Add item'))
    expect(repo.addCarePlanItem).not.toHaveBeenCalled()
    await type(byId('cp-goal'), 'Oral intake 2L')
    await type(byId('cp-intervention'), 'Encourage fluids')
    await type(byId('cp-responsible'), 's1')
    await click(button('Add item'))
    expect(repo.addCarePlanItem).toHaveBeenCalledWith({ patientId: 'p1', item: { need: 'Hydration', goal: 'Oral intake 2L', intervention: 'Encourage fluids', responsible_staff_id: 's1' } })
    await click(button('Delayed'))
    await click(button('Record'))
    expect(repo.recordCarePlanEvent).not.toHaveBeenCalled()
    await type(byId('ev-reason-i1'), 'In X-ray')
    await click(button('Record'))
    expect(repo.recordCarePlanEvent).toHaveBeenCalledWith({ itemId: 'i1', kind: 'delayed', note: null, reason: 'In X-ray' })
  })

  it('says when the triage scale is not configured, and shows load failures with a retry', async () => {
    const repo = fakeRepo({ clinicalForms: vi.fn(async () => ({ triage_scale: { configured: false, levels: [{ code: 'urgent', label: 'Urgent', rank: 2 }] } })),
      nursingQueue: vi.fn().mockRejectedValueOnce(new Error('Supabase error (500): x')).mockResolvedValue([]) })
    await mount(repo)
    expect(host.textContent).toContain('has not set up its triage scale')
    expect(host.textContent).toContain('Could not load this')
    await click(button('Retry'))
    expect(host.textContent).toContain('No patients waiting for triage.')
  })
})
