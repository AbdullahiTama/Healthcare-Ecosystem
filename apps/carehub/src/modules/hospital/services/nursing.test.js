// Nursing and consultation workflows (carehub_20270213): the workspaces' pure rules, mirroring the database.
import { describe, it, expect } from 'vitest'
import {
  clinicalForms, assessmentProblem, assessmentPayload, nursingQueueRows, carePlanItemProblem, carePlanEventProblem, clinicalContext,
  structuredConsultation, structuredConsultationProblem, definitionProblem, configGroups, codeFrom, doctorQueueRows,
} from './nursing.js'

const FORMS = clinicalForms({
  triage_scale: { configured: true, levels: [{ code: 'green', label: 'Green', rank: 3 }, { code: 'red', label: 'Red', rank: 1, reassess_minutes: 15 }] },
  observations: { items: [{ code: 'gcs', label: 'GCS', kind: 'number', min: 3, max: 15 }, { code: 'avpu', label: 'AVPU', kind: 'text' }] },
  templates: [{ key: 'consultation.paeds', name: 'Paeds', specialty: 'Paediatrics', sections: [{ key: 'birth', label: 'Birth', required: true }, { key: 'x' }] }],
})

describe('clinical forms in use', () => {
  it('orders levels most urgent first and reads observations and templates; bad input reads as empty', () => {
    expect(FORMS.levels.map((l) => l.code)).toEqual(['red', 'green'])
    expect(FORMS.levels[0].reassessMinutes).toBe(15)
    expect(FORMS.observations[0]).toMatchObject({ code: 'gcs', kind: 'number', min: 3, max: 15 })
    expect(FORMS.templates[0].sections).toEqual([{ key: 'birth', label: 'Birth', hint: '', required: true }, { key: 'x', label: '', hint: '', required: false }])
    expect(clinicalForms(null)).toEqual({ configured: false, levels: [], observations: [], templates: [] })
  })
})

describe('triage assessment', () => {
  const ok = { presenting_concern: 'Fever', priority_code: 'red', pulse: '90' }
  it('mirrors record_triage_assessment', () => {
    const p = (f, initial = true) => assessmentProblem(f, { initial, forms: FORMS })
    expect(p(ok)).toBe('')
    expect(p({ ...ok, presenting_concern: '' })).toMatch(/presenting concern/)
    expect(p({ ...ok, presenting_concern: '' }, false)).toBe('')
    expect(p({ ...ok, priority_code: '' })).toMatch(/Choose the priority/)
    expect(p({ ...ok, priority_code: 'urgent' })).toMatch(/not on this hospital's triage scale/)
    expect(p({ ...ok, pulse: '' })).toMatch(/at least one vital sign/)
    expect(p({ ...ok, pulse: '', observations: { avpu: 'A' } })).toBe('')
    expect(p({ ...ok, observations: { gcs: '2' } })).toMatch(/GCS must be between 3 and 15/)
    expect(p({ ...ok, observations: { gcs: 'x' } })).toMatch(/number for GCS/)
    expect(p({ ...ok, pain_score: '11' })).toMatch(/0 to 10/)
    expect(p({ ...ok, reassess_in_minutes: '2' })).toMatch(/5 minutes and 24 hours/)
    expect(p({ ...ok, escalate: true })).toMatch(/reason for escalating/)
  })

  it('sends only what was filled', () => {
    expect(assessmentPayload({ ...ok, bp: ' ', pain_score: '4', observations: { gcs: '14', avpu: '' }, escalate: true, escalation_urgency: 'emergency', escalation_reason: 'Falling' }, { forms: FORMS }))
      .toEqual({ presenting_concern: 'Fever', priority_code: 'red', pulse: '90', pain_score: 4, observations: [{ code: 'gcs', value: '14' }], escalation: { urgency: 'emergency', reason: 'Falling' } })
  })
})

describe('queues', () => {
  it('says when reassessment is due or overdue', () => {
    const now = new Date('2026-11-30T10:00:00Z')
    const [a, b] = nursingQueueRows([
      { patient_id: 'p1', triage_status: 'waiting', reassess_due_at: '2026-11-30T10:20:00Z' },
      { patient_id: 'p2', triage_status: 'triaged', reassess_due_at: '2026-11-30T09:50:00Z', reassessment_overdue: true, open_escalations: 2 },
    ], now)
    expect(a).toMatchObject({ triageStatusLabel: 'Waiting for triage', reassessText: 'Reassess in 20 min', reassessOverdue: false })
    expect(b).toMatchObject({ reassessText: 'Reassessment overdue by 10 min', reassessOverdue: true, escalations: 2 })
    expect(doctorQueueRows([{ patient_id: 'p1', encounter_type: 'emergency', presenting_concern: 'Chest pain' }])[0]).toMatchObject({ emergency: true, concern: 'Chest pain' })
  })
})

describe('care plan', () => {
  it('needs need, goal and intervention; reasons for delayed, omitted and discontinued; text for an evaluation', () => {
    expect(carePlanItemProblem({ need: 'a', goal: 'b', intervention: 'c' })).toBe('')
    expect(carePlanItemProblem({ need: 'a', goal: '', intervention: 'c' })).toMatch(/need, the goal and the intervention/)
    expect(carePlanItemProblem({ need: 'a', goal: 'b', intervention: 'c', review_date: '2000-01-01' })).toMatch(/past/)
    expect(carePlanEventProblem({ kind: 'done' })).toBe('')
    expect(carePlanEventProblem({ kind: 'omitted' })).toMatch(/reason it was omitted/)
    expect(carePlanEventProblem({ kind: 'evaluation', note: ' ' })).toMatch(/evaluation/)
  })
})

describe('doctor', () => {
  it('builds only the relevant context: active allergies, current medicines, latest and previous assessment, open escalations', () => {
    const ctx = clinicalContext({
      allergies: [{ id: 'a', substance: 'Penicillin', reaction: 'Rash' }],
      medicines: [{ id: 'r1', status: 'dispensed', current_visit: false, medicines: [{ name: 'Old' }] }, { id: 'r2', status: 'pending', medicines: [{ name: 'New', dose: '1g' }] }],
      assessments: [{ id: 't2', assessment_kind: 'reassessment', pulse: '120', pain_score: 5 }, { id: 't1', pulse: '90' }],
      escalations: [{ id: 'e1', status: 'resolved' }, { id: 'e2', status: 'open', urgency: 'urgent' }],
      care_plan: [{ id: 'i1', status: 'completed' }, { id: 'i2', status: 'active', need: 'Falls', intervention: 'Rails' }],
    })
    expect(ctx.allergies).toEqual([{ id: 'a', substance: 'Penicillin', detail: 'Rash' }])
    expect(ctx.medicines.map((m) => m.name)).toEqual(['New'])
    expect(ctx.latest).toMatchObject({ kind: 'Reassessment', pain: '5/10' })
    expect(ctx.previous.vitals).toEqual([{ label: 'Pulse', value: '90' }])
    expect(ctx.escalations.map((x) => x.id)).toEqual(['e2'])
    expect(ctx.carePlan).toEqual([{ id: 'i2', need: 'Falls', intervention: 'Rails' }])
    expect(clinicalContext(undefined)).toMatchObject({ allergies: [], medicines: [], latest: null })
  })

  it('checks and builds the structured consultation', () => {
    const t = FORMS.templates[0]
    const c = { pc: 'Fever', plan: 'Treat', fuDate: '2099-01-01', fuClinic: 'OPD', templateKey: t.key, sections: { birth: 'Term', other: 'x' } }
    expect(structuredConsultationProblem(c, { template: t })).toBe('')
    expect(structuredConsultationProblem({ ...c, pc: '' }, { template: t })).toMatch(/presenting complaint/)
    expect(structuredConsultationProblem({ ...c, pc: '' }, { template: t, triageComplaint: 'Fever' })).toBe('')
    expect(structuredConsultationProblem({ ...c, plan: '' })).toMatch(/management plan/)
    expect(structuredConsultationProblem({ ...c, disposition: 'Refer to Specialist' })).toMatch(/referred/)
    expect(structuredConsultationProblem({ ...c, sections: {} }, { template: t })).toMatch(/"Birth"/)
    expect(structuredConsultationProblem({ ...c, fuDate: '2000-01-01' })).toMatch(/past/)
    expect(structuredConsultation(c, t)).toEqual({ presenting_complaint: 'Fever', review_of_systems: '', assessment: '', management_plan: 'Treat',
      follow_up_date: '2099-01-01', follow_up_clinic: 'OPD', follow_up_reason: '', template_key: 'consultation.paeds', sections: { birth: 'Term' } })
  })
})

describe('configuration shapes (mirror hospital_config_shape_problem)', () => {
  it('triage scale, observations and templates', () => {
    expect(definitionProblem('form', 'triage_scale', { levels: [] })).toMatch(/1 to 10 levels/)
    expect(definitionProblem('form', 'triage_scale', { levels: [{ code: 'a', label: 'A', rank: 1 }, { code: 'b', label: 'B', rank: 1 }] })).toMatch(/own code and its own rank/)
    expect(definitionProblem('form', 'triage_scale', { levels: [{ code: 'a', label: 'A', rank: 1, reassess_minutes: 2 }] })).toMatch(/5 to 1440/)
    expect(definitionProblem('form', 'triage_scale', { levels: [{ code: 'a', label: 'A', rank: 1 }] })).toBe('')
    expect(definitionProblem('form', 'nursing_observations', { items: [{ code: 'x', label: 'X', kind: 'colour' }] })).toMatch(/number or text/)
    expect(definitionProblem('template', 'consultation.p', { name: 'P', specialty: 'S', sections: [] })).toMatch(/1 to 30 sections/)
    expect(definitionProblem('template', 'consultation.p', { name: 'P', specialty: 'S', sections: [{ key: 'a', label: 'A' }] })).toBe('')
  })

  it('groups versions by key and makes codes from labels', () => {
    const g = configGroups([{ config_key: 'triage_scale', config_type: 'form', status: 'active', version: 1 }, { config_key: 'triage_scale', config_type: 'form', status: 'draft', version: 2 }])
    expect(g).toHaveLength(1)
    expect(g[0].active.version).toBe(1)
    expect(g[0].draft.version).toBe(2)
    expect(codeFrom('Very urgent!')).toBe('very_urgent')
  })
})
