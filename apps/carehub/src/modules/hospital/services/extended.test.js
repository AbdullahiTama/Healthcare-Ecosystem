// Extended hospital services (carehub_20270220): the pure rules the screens use before asking the database.
import { describe, it, expect } from 'vitest'
import { renderDocumentHtml } from '../../../lib/documents/html'
import {
  inpatientTabs, admissionActions, admissionRequestProblem, transferProblem, freeBeds, chartableReason, administrationProblem,
  summaryProblems, summaryPayload, dischargeSummaryDocument, procedureActions, scheduleProblem, checklistProblem, referralActions, referralProblem,
  entryProblem, registerItems, registerKey, registerShapeProblem, registerDefinition, REGISTER_EXAMPLES, checklistShapeProblem, procedureRequestProblem,
} from './extended.js'

describe('admission and beds', () => {
  it('offers the screen to reception, nursing and doctors only', () => {
    expect(inpatientTabs(['lab'])).toEqual([])
    expect(inpatientTabs(['reception']).map((t) => t.key)).toEqual(['patients', 'beds'])
  })
  it('offers each action to the roles that may take it, by state', () => {
    const req = { status: 'requested' }
    expect(admissionActions(req, { modules: ['reception'] })).toEqual([])
    expect(admissionActions(req, { modules: ['doctor'] })).toEqual(['approve', 'decline', 'withdraw'])
    expect(admissionActions(req, { modules: ['triage'] })).toEqual(['approve', 'decline'])
    const adm = { status: 'admitted', bed_unit_id: null }
    expect(admissionActions(adm, { modules: ['reception'] })).toEqual(['allocate'])
    expect(admissionActions({ ...adm, bed_unit_id: 'b' }, { modules: ['reception'] })).toEqual(['transfer', 'release'])
    expect(admissionActions({ ...adm, bed_unit_id: 'b' }, { modules: ['rx_inbox'] })).toEqual(['chart'])
    expect(admissionActions({ ...adm, bed_unit_id: 'b', summary_status: 'draft' }, { modules: ['triage'] })).not.toContain('discharge')
    expect(admissionActions({ ...adm, bed_unit_id: 'b', summary_status: 'signed' }, { modules: ['triage'] })).toContain('discharge')
    expect(admissionActions({ status: 'discharged' }, { modules: ['doctor'] })).toEqual(['summary'])
  })
  it('checks a request and a transfer before sending', () => {
    expect(admissionRequestProblem({})).toMatch(/patient/)
    expect(admissionRequestProblem({ patient: { patientId: 'e' }, reason: ' ' })).toMatch(/reason/)
    expect(admissionRequestProblem({ patient: { patientId: 'e' }, reason: 'IV fluids' })).toBe('')
    expect(transferProblem({ toWardId: 'w1' }, 'w1')).toMatch(/another ward or another bed/)
    expect(transferProblem({ toWardId: 'w2', reason: 'Isolation' }, 'w1')).toMatch(/condition/)
    expect(transferProblem({ toWardId: 'w1', toBedId: 'b2', reason: 'Window bed' }, 'w1')).toBe('')
  })
  it('lists only empty, available beds of the ward', () => {
    const board = { wards: [{ id: 'w', beds: [{ id: 1, occupied: true, state: 'available' }, { id: 2, occupied: false, state: 'cleaning' }, { id: 3, occupied: false, state: 'available' }] }] }
    expect(freeBeds(board, 'w').map((b) => b.id)).toEqual([3])
    expect(freeBeds(board, 'x')).toEqual([])
  })
})

describe('medication administration', () => {
  it('charts only verified ward prescriptions; given only once supplied; other outcomes need a reason', () => {
    expect(chartableReason({ prescription_status: 'pending' })).toMatch(/verify/)
    expect(chartableReason({ prescription_status: 'cancelled' })).toMatch(/no longer active/)
    const verified = { prescription_status: 'verified' }
    expect(administrationProblem({ outcome: 'given' }, verified)).toMatch(/not supplied/)
    expect(administrationProblem({ outcome: 'held' }, verified)).toMatch(/reason/)
    expect(administrationProblem({ outcome: 'held', reason: 'NBM' }, verified)).toBe('')
    expect(administrationProblem({ outcome: 'given' }, { prescription_status: 'dispensed' })).toBe('')
    expect(administrationProblem({ outcome: 'x' }, { prescription_status: 'dispensed' })).toMatch(/what happened/)
  })
})

describe('discharge summary', () => {
  const ok = {
    items: [{ kind: 'diagnosis', role: 'principal', description: 'Pneumonia' }, { kind: 'follow_up', description: 'Clinic' }],
    instructions: 'Rest', medications: [{ medicine_name: 'Amoxicillin', decision: 'continue' }],
  }
  it('lists what stops signing', () => {
    expect(summaryProblems(ok)).toEqual([])
    expect(summaryProblems({ ...ok, items: [] }).join(' ')).toMatch(/at least one diagnosis.*follow-up/)
    expect(summaryProblems({ ...ok, items: [{ kind: 'diagnosis', role: 'secondary', description: 'x' }, ok.items[1]] })).toEqual(['Mark exactly one diagnosis as principal.'])
    expect(summaryProblems({ ...ok, instructions: '' })).toEqual(['Write the discharge instructions.'])
    expect(summaryProblems({ ...ok, medications: [{ medicine_name: 'A' }, { medicine_name: 'B', decision: 'stop' }] }))
      .toEqual(['Decide each medicine (continue, change, stop or new): A.', 'Give the reason for each change or stop: B.'])
    expect(summaryProblems({ ...ok, items: [ok.items[0]], follow_up_plan: 'None needed' })).toEqual([])
  })
  it('sends clean lines and drops blank ones', () => {
    const p = summaryPayload({ instructions: ' Rest ', items: [{ kind: 'procedure', description: 'Drain', role: 'principal' }, { kind: 'diagnosis', description: ' ' }],
      medications: [{ source: 'ward', prescription_item_id: 'i', medicine_name: 'X', decision: 'stop', reason: 'done' }, { source: 'new', medicine_name: '' }] })
    expect(p.instructions).toBe('Rest')
    expect(p.hospital_course).toBeNull()
    expect(p.items).toEqual([{ kind: 'procedure', role: null, description: 'Drain', detail: null, source_id: null }])
    expect(p.medications).toHaveLength(1)
    expect(p.medications[0]).toMatchObject({ prescription_item_id: 'i', decision: 'stop', reason: 'done' })
  })

  const SIGNED = { id: 's1', status: 'signed', signed_at: '2026-12-10T09:00:00Z', signed_by_name: 'Dr Dayo', hospital_course: 'Improved', instructions: 'Rest', follow_up_plan: 'None needed',
    items: [{ id: 'i1', kind: 'diagnosis', role: 'principal', description: 'Pneumonia' }, { id: 'i2', kind: 'procedure', description: 'Chest drain', detail: 'Left' }],
    medications: [{ id: 'm1', source: 'ward', medicine_name: 'Ceftriaxone', decision: 'stop', reason: 'Course complete' }],
    addenda: [{ id: 'x1', kind: 'correction', created_at: '2026-12-11T09:00:00Z', author_name: 'Dr Dayo', body: 'Follow-up in 1 week', reason: 'Clinic asked' }] }
  const ADMISSION = { patient_name: 'Ada <Obi>', reg_no: 'IP-1', ward: 'Ward A', bed: 'A1', admitted_at: '2026-12-01T09:00:00Z', discharged_at: '2026-12-10T12:00:00Z', discharge_destination: 'home', attending_name: 'Dr Dayo' }

  it('the summary document names the patient and stay, and carries every part of the summary', () => {
    const doc = dischargeSummaryDocument(SIGNED, { admission: ADMISSION, brand: { name: 'St Luke' }, generatedAt: '2026-12-14T10:00:00Z' })
    expect(doc.fileName).toBe('discharge-summary-ada-obi-ip-1-2026-12-10.pdf')
    expect(doc.subject).toEqual([['Patient', 'Ada <Obi>'], ['Visit', 'IP-1'], ['Ward', 'Ward A · A1']])
    const html = renderDocumentHtml(doc)
    for (const t of ['Ada &lt;Obi&gt;', 'Pneumonia (principal)', 'Chest drain · Left', 'Improved', 'Ceftriaxone', 'Reason: Course complete', 'Correction', 'Reason: Clinic asked', 'Signed by']) expect(html).toContain(t)
    expect(html).not.toContain('has not been signed')
  })

  it('a summary that is not signed says so and carries no signature', () => {
    const html = renderDocumentHtml(dischargeSummaryDocument({ ...SIGNED, status: 'draft', addenda: [], medications: [] }, { admission: ADMISSION }))
    expect(html).toContain('This summary has not been signed by a doctor.')
    expect(html).toContain('No medicines were reconciled.')
    expect(html).not.toContain('class="sigs"')
  })
})

describe('procedures', () => {
  it('offers steps by status and role', () => {
    expect(procedureActions({ status: 'requested' }, { modules: ['reception'] })).toEqual(['schedule', 'cancel'])
    expect(procedureActions({ status: 'scheduled' }, { modules: ['doctor'] })).toEqual(['schedule', 'assess', 'consent', 'start', 'cancel'])
    expect(procedureActions({ status: 'scheduled' }, { modules: ['triage'] })).toEqual(['assess'])
    expect(procedureActions({ status: 'in_progress' }, { modules: ['triage'] })).toEqual(['observe'])
    expect(procedureActions({ status: 'in_progress' }, { modules: ['doctor'] })).toEqual(['complete', 'cancel', 'observe'])
    expect(procedureActions({ status: 'cancelled' }, { modules: ['doctor'] })).toEqual([])
  })
  it('checks a request, a schedule and the checklist answers', () => {
    expect(procedureRequestProblem({ patient: { patientId: 'e' }, name: 'Drain' })).toMatch(/indication/)
    const now = new Date('2026-12-01T10:00:00Z')
    expect(scheduleProblem({ startsAt: '2026-12-01T08:00:00Z', performerStaffId: 's' }, { now })).toMatch(/past/)
    expect(scheduleProblem({ startsAt: '2026-12-01T12:00:00Z', durationMinutes: 2, performerStaffId: 's' }, { now })).toMatch(/5 to 1440/)
    expect(scheduleProblem({ startsAt: '2026-12-01T12:00:00Z' }, { now })).toMatch(/doctor/)
    expect(scheduleProblem({ startsAt: '2026-12-01T12:00:00Z', performerStaffId: 's' }, { now, rescheduling: true })).toMatch(/moved/)
    expect(scheduleProblem({ startsAt: '2026-12-01T12:00:00Z', performerStaffId: 's' }, { now })).toBe('')
    const items = [{ code: 'fasted', label: 'Fasted', kind: 'yes_no', required: true }, { code: 'site', label: 'Site', kind: 'text' }]
    expect(checklistProblem(items, {})).toMatch(/Fasted/)
    expect(checklistProblem(items, { fasted: 'yes' })).toMatch(/yes or no/)
    expect(checklistProblem(items, { fasted: false })).toBe('')
  })
})

describe('referrals', () => {
  it('lets the receiving unit answer internal referrals and the referring side record external ones', () => {
    expect(referralActions({ destination_kind: 'internal', status: 'sent', receiving: true })).toEqual(['acknowledge', 'accept', 'decline'])
    expect(referralActions({ destination_kind: 'internal', status: 'sent', referring: true })).toEqual(['cancel'])
    expect(referralActions({ destination_kind: 'external', status: 'accepted', referring: true })).toEqual(['complete', 'cancel'])
    expect(referralActions({ destination_kind: 'external', status: 'completed', referring: true })).toEqual([])
  })
  it('checks the form', () => {
    const base = { patient: { patientId: 'e' }, reason: 'r', clinicalSummary: 's' }
    expect(referralProblem({ ...base, destinationKind: 'internal' })).toMatch(/department/)
    expect(referralProblem({ ...base, destinationKind: 'external' })).toMatch(/facility/)
    expect(referralProblem({ ...base, destinationKind: 'external', destinationName: 'City', clinicalSummary: '' })).toMatch(/summary/)
    expect(referralProblem({ ...base, destinationKind: 'internal', destinationUnitId: 'u' })).toBe('')
  })
})

describe('registers', () => {
  const def = { name: 'HTN', measures: [{ code: 'bp', label: 'BP' }], education: [{ code: 'salt', label: 'Salt' }] }
  it('records only items of the register', () => {
    expect(registerItems(def, 'measure').map((i) => i.code)).toEqual(['bp'])
    expect(registerItems(def, 'review')).toEqual([])
    expect(entryProblem({ kind: 'measure', itemCode: 'hba1c', value: '7' }, def)).toMatch(/item of this register/)
    expect(entryProblem({ kind: 'measure', itemCode: 'bp' }, def)).toMatch(/value/)
    expect(entryProblem({ kind: 'review' }, def)).toMatch(/review note/)
    expect(entryProblem({ kind: 'education', itemCode: 'salt', note: 'Leaflet given' }, def)).toBe('')
  })
  it('checks only the shape, never clinical content', () => {
    expect(registerKey('Chronic Kidney Disease!')).toBe('register.chronic_kidney_disease')
    expect(registerShapeProblem({ name: 'X' })).toMatch(/at least one item/)
    expect(registerShapeProblem({ name: 'X', review_interval_days: 90 })).toBe('')
    expect(registerShapeProblem({ name: 'X', measures: [{ code: 'BP', label: 'x' }] })).toMatch(/code/)
    expect(registerShapeProblem({ name: 'X', education: [{ code: 'a', label: 'A', interval_days: 30 }] })).toMatch(/no interval/)
    expect(registerShapeProblem({ name: 'X', measures: [{ code: 'a', label: 'A', interval_days: 0 }] })).toMatch(/1 to 3650/)
    expect(registerDefinition({ name: ' X ', review_interval_days: '', measures: [{ code: 'a', label: 'A', interval_days: '30', unit: '' }] }))
      .toEqual({ name: 'X', measures: [{ code: 'a', label: 'A', interval_days: 30 }], screenings: [], immunisations: [], education: [] })
  })
  it('offers blank examples: items to track, no intervals or targets', () => {
    for (const x of REGISTER_EXAMPLES) {
      expect(registerShapeProblem(x.definition)).toBe('')
      expect(JSON.stringify(x.definition)).not.toMatch(/interval_days|target/)
    }
  })
  it('checks the procedure checklist shape', () => {
    expect(checklistShapeProblem({ items: [] })).toMatch(/1 to 40/)
    expect(checklistShapeProblem({ items: [{ code: 'a', label: 'A', kind: 'maybe' }] })).toMatch(/kind/)
    expect(checklistShapeProblem({ items: [{ code: 'a', label: 'A', kind: 'yes_no' }, { code: 'a', label: 'B', kind: 'text' }] })).toMatch(/own code/)
    expect(checklistShapeProblem({ items: [{ code: 'a', label: 'A', kind: 'yes_no' }] })).toBe('')
  })
})
