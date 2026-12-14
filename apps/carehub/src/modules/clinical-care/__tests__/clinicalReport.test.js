// The patient clinical report (phase A5.1): what a report holds for each part of the record, in date order with who
// recorded or signed each record; what a date range keeps; that drafts are never in it; and that only the chosen parts
// are read.
import { describe, it, expect, vi } from 'vitest'
import { ALL_SECTIONS, reportChoiceErrors, inRange, rangeText, loadReportData, buildClinicalReport, reportErrorMessage } from '../services/clinicalReport'
import { renderDocumentHtml } from '../../../lib/documents/html'
import { pharmacyConsultationBlocks, pharmacyConsultationDocument } from '../../consultation/consultationDocument'

const BRAND = { id: 'biz', name: 'Pharm Tama', address: '1 Main St', city: 'Kano', phone: '0803' }
const PATIENT = { id: 'c1', full_name: 'Ada Obi', phone: '08031112222', gender: 'Female', date_of_birth: '1990-02-01', next_of_kin_name: 'Obi', next_of_kin_phone: '0805' }
const PROFILE = { client_id: 'c1', patient_no: 'PT-00012', blood_group: 'O+', medical_conditions: ['High Blood Pressure', 'None'], surgical_history: 'Appendectomy 2019',
  drug_allergies: 'Penicillin: rash', updated_by_name: 'Pharm. Ade', updated_at: '2026-03-01T09:00:00Z' }

const consultation = (id, date, extra = {}) => ({
  id, client_id: 'c1', client_name: 'Ada Obi', consultation_date: date, status: 'signed', provider_name: 'Amina Bello', signed_by_name: 'Amina Bello',
  signed_at: date + 'T10:00:00Z', consultation_type: 'pharmacy',
  data: { type_of_consultation: { selected: ['new_symptom_otc'] }, presenting_complaint: { symptom: 'Headache ' + id }, pharmacist: { name: 'Amina Bello' }, consent: { agreed: true } },
  ...extra,
})

const DATA = {
  patient: PATIENT,
  profile: PROFILE,
  consultations: [consultation('k2', '2026-05-10'), consultation('k1', '2026-01-15')],
  amendments: [{ id: 'a1', consultation_id: 'k1', kind: 'correction', body: 'BP was 150/95', reason: 'Typed wrongly', author_name: 'Amina Bello', created_at: '2026-01-16T09:00:00Z' }],
  vitals: [
    { id: 's2', measured_at: '2026-05-10T10:00:00Z', source: 'consultation', recorded_by_name: 'Amina Bello', notes: '',
      readings: [{ id: 'r3', measure: 'blood_pressure', value: 150, value2: 95, unit: 'mmHg' }] },
    { id: 's1', measured_at: '2026-01-15T10:00:00Z', source: 'reading', recorded_by_name: 'Pharm. Ade', notes: 'Monthly check',
      readings: [{ id: 'r1', measure: 'blood_pressure', value: 162, value2: 98, unit: 'mmHg' },
        { id: 'r2', measure: 'pulse', value: 300, unit: 'bpm', voided_at: '2026-01-15T11:00:00Z', void_reason: 'Typed wrongly', voided_by_name: 'Pharm. Ade' }] },
  ],
  followUps: [
    { id: 'f1', due_date: '2026-02-15', status: 'attended', reason: 'BP review', condition: 'Hypertension', findings: 'BP better', progress: 'improved', outcome: 'Continue',
      created_by_name: 'Amina Bello', created_at: '2026-01-15T10:00:00Z', closed_by_name: 'Pharm. Ade', attended_at: '2026-02-15T10:00:00Z', consultation: { consultation_date: '2026-01-15' } },
    { id: 'f2', due_date: '2026-06-01', status: 'scheduled', reason: 'Next check', created_by_name: 'Amina Bello', created_at: '2026-05-10T10:00:00Z' },
  ],
  treatments: [
    { id: 'p1', kind: 'treatment', title: 'Wound dressing', status: 'completed', start_date: '2026-03-01', schedule: 'interval', interval_days: 2, times: [], total_sessions: 2,
      created_by_name: 'Amina Bello', created_at: '2026-03-01T09:00:00Z', closed_by_name: 'Amina Bello', closed_at: '2026-03-03T12:00:00Z', outcome: 'Healed',
      sessions: [
        { id: 'x2', sequence: 2, planned_date: '2026-03-03', status: 'completed', treatment_performed: 'Dressing changed', attending_name: 'Bisi Ade', attending_designation: 'Nurse',
          recorded_by_name: 'Amina Bello', recorded_at: '2026-03-03T10:00:00Z', performed_at: '2026-03-03T10:00:00Z', observations: 'Clean' },
        { id: 'x1', sequence: 1, planned_date: '2026-03-01', status: 'missed', reason: 'Patient travelled', recorded_by_name: 'Amina Bello', recorded_at: '2026-03-01T18:00:00Z' },
      ],
      changes: [{ id: 'pc1', action: 'created', revision: 1 }, { id: 'pc2', action: 'completed', revision: 2, reason: 'All sessions done', author_name: 'Amina Bello', created_at: '2026-03-03T12:00:00Z' }],
      notes: [{ id: 'n1', session_id: 'x2', kind: 'addendum', body: 'Patient tolerated well', author_name: 'Bisi Ade', created_at: '2026-03-03T11:00:00Z' }] },
  ],
  medications: {
    medications: [
      { id: 'm1', drug_name: 'Amlodipine', strength: '5 mg', dose: '1 tablet', frequency: 'Once daily', route: 'Oral', start_date: '2026-01-15', status: 'active', source: 'consultation',
        indication: 'Hypertension', created_by_name: 'Amina Bello',
        changes: [{ id: 'mc1', action: 'started' }, { id: 'mc2', action: 'modified', effective_date: '2026-05-10', before: { dose: '1 tablet' }, after: { dose: '2 tablets' }, reason: 'BP high', author_name: 'Amina Bello', created_at: '2026-05-10T10:00:00Z' }] },
      { id: 'm0', drug_name: 'Ibuprofen', start_date: '2025-11-01', stop_date: '2025-12-01', status: 'stopped', stop_reason: 'Course finished', stopped_by_name: 'Pharm. Ade', source: 'reported', changes: [] },
    ],
    entries: [
      { id: 'e1', kind: 'intervention', entry_date: '2026-05-10', summary: 'Dose increase advised', details: { type: 'dose_change', recipient: 'prescriber' }, status: 'closed',
        outcome: 'accepted', outcome_by_name: 'Pharm. Ade', outcome_at: '2026-05-12T10:00:00Z', author_name: 'Amina Bello', created_at: '2026-05-10T10:00:00Z', notes: [] },
      { id: 'e0', kind: 'adr', entry_date: '2026-01-20', summary: 'Ankle swelling', details: { reaction: 'Oedema', severity: 'mild', action: 'none' }, medication_ids: ['m1'],
        status: 'recorded', author_name: 'Amina Bello', created_at: '2026-01-20T10:00:00Z', notes: [{ id: 'en1', kind: 'addendum', body: 'Resolved', author_name: 'Pharm. Ade', created_at: '2026-01-25T10:00:00Z' }] },
    ],
  },
  chronic: [
    { id: 'h1', condition: 'hypertension', condition_label: '', status: 'active', diagnosed_date: '2024-03-01', diagnosed_by: 'Dr Okafor', baseline_notes: 'On amlodipine',
      targets: { bp_systolic_max: 140, bp_diastolic_max: 90 }, monitoring: 'BP every visit', review_interval_days: 30, next_review_date: '2026-06-10', goals: 'Below 140/90',
      last_review_date: '2026-05-10', last_control: 'partly', created_by_name: 'Amina Bello', created_at: '2026-01-15T10:00:00Z', updated_at: '2026-05-10T10:00:00Z',
      changes: [{ id: 'hc1', action: 'created', revision: 1 }, { id: 'hc2', action: 'plan_changed', revision: 2, before: { review_interval_days: 60 }, after: { review_interval_days: 30 },
        reason: 'Closer follow-up', author_name: 'Amina Bello', created_at: '2026-02-01T10:00:00Z' }],
      reviews: [
        { id: 'rv2', review_date: '2026-05-10', control: 'partly', adherence: 'Sometimes Misses', education: 'Salt intake', medication_entry_ids: ['e1'], next_review_date: '2026-06-10',
          referral_to: 'General Hospital', referral_reason: 'Persistent high BP', author_name: 'Amina Bello', created_at: '2026-05-10T10:00:00Z', notes: [] },
        { id: 'rv1', review_date: '2026-02-15', control: 'well', next_review_date: '2026-03-15', author_name: 'Pharm. Ade', created_at: '2026-02-15T10:00:00Z',
          notes: [{ id: 'rn1', kind: 'correction', body: 'Control was partly', reason: 'Misread', author_name: 'Pharm. Ade', created_at: '2026-02-16T10:00:00Z' }] },
      ] },
  ],
}

const build = (choice = {}) => buildClinicalReport(DATA, { brand: BRAND, today: '2026-05-20', preparedBy: 'Amina Bello', generatedAt: '2026-05-20T12:00:00Z',
  choice: { sections: ALL_SECTIONS, from: '', to: '', ...choice } })
const html = (doc) => renderDocumentHtml(doc)
const pos = (text, s) => { const i = text.indexOf(s); if (i < 0) throw new Error('missing: ' + s); return i }

describe('choosing', () => {
  it('needs a part of the record and a valid period', () => {
    expect(reportChoiceErrors({ sections: [] }, '2026-05-20')).toEqual({ sections: 'Choose at least one part of the record.' })
    expect(reportChoiceErrors({ sections: ['billing'] }, '2026-05-20').sections).toBeTruthy()
    expect(reportChoiceErrors({ sections: ['vitals'], from: '2026-02-30' }, '2026-05-20').from).toBe('Choose a valid date.')
    expect(reportChoiceErrors({ sections: ['vitals'], from: '2026-05-01', to: '2026-04-01' }, '2026-05-20').to).toBe('The end date is before the start date.')
    expect(reportChoiceErrors({ sections: ['vitals'], from: '2026-06-01' }, '2026-05-20').from).toBe('Choose a date up to today.')
    expect(reportChoiceErrors({ sections: ['vitals'], from: '2026-01-01', to: '2026-12-31' }, '2026-05-20')).toEqual({})
  })

  it('keeps a record by its own date, both ends included', () => {
    expect(inRange('2026-03-01T23:00:00Z', { from: '2026-03-01', to: '2026-03-01' })).toBe(true)
    expect(inRange('2026-02-28', { from: '2026-03-01' })).toBe(false)
    expect(inRange('2026-03-02', { to: '2026-03-01' })).toBe(false)
    expect(inRange('', {})).toBe(true)
    expect(inRange('', { from: '2026-01-01' })).toBe(false)
    expect(rangeText({})).toBe('The whole clinical history.')
    expect(rangeText({ from: '2026-01-01', to: '2026-03-31' })).toMatch(/^Records dated .*2026 to .*2026\.$/)
  })
})

describe('the whole history', () => {
  const { document, records, sections } = build()
  const text = html(document)

  it('names the patient, the business, the period, who prepared it, and is marked confidential', () => {
    expect(sections).toEqual(ALL_SECTIONS)
    expect(document.title).toBe('Patient Clinical Report')
    expect(document.subject).toEqual([['Patient', 'Ada Obi'], ['Patient ID', 'PT-00012'], ['Date of birth', expect.stringContaining('1990')]])
    expect(document.fileName).toBe('clinical-report-pt-00012-2026-05-20.pdf')
    expect(document.intro).toContain('The whole clinical history. All parts of the record. Prepared by Amina Bello.')
    expect(document.footer).toContain('Confidential clinical record')
    expect(document.brand).toEqual({ name: 'Pharm Tama', details: '1 Main St · Kano · 0803', logoUrl: '' })
    // 2 consultations, 2 vital signs visits, 2 follow-ups, 1 programme + 2 sessions, 2 medicines + 2 records, 1 condition + 2 reviews.
    expect(records).toBe(16)
  })

  it('puts the parts in order, with allergies first in the summary', () => {
    const order = ['Patient summary', 'Consultations', 'Vital signs', 'Follow-ups and appointments', 'Treatment and procedures', 'Medication management', 'Chronic disease management']
    order.reduce((last, h) => { const i = pos(text, '<h2>' + h + '</h2>'); expect(i).toBeGreaterThan(last); return i }, -1)
    expect(pos(text, 'Drugs: Penicillin: rash')).toBeLessThan(pos(text, 'Appendectomy 2019'))
    expect(text).toContain('High Blood Pressure')
    expect(text).not.toContain('>None<')
  })

  it('lists each part oldest first, with who recorded or signed each record', () => {
    expect(pos(text, 'Headache k1')).toBeLessThan(pos(text, 'Headache k2'))
    expect(text).toContain('Signed by Amina Bello')
    // The correction follows its consultation, before the next one.
    expect(pos(text, 'Headache k1')).toBeLessThan(pos(text, 'BP was 150/95 (Reason: Typed wrongly)'))
    expect(pos(text, 'BP was 150/95')).toBeLessThan(pos(text, 'Headache k2'))
    expect(pos(text, '162/98 mmHg')).toBeLessThan(pos(text, '150/95 mmHg'))
    expect(text).toContain('Monitoring visit: Monthly check')
    expect(pos(text, 'BP review')).toBeLessThan(pos(text, 'Next check'))
    expect(text).toContain('Scheduled by Amina Bello')
    expect(text).toContain('Recorded by Pharm. Ade')
    expect(pos(text, 'Patient travelled')).toBeLessThan(pos(text, 'Dressing changed'))
    expect(text).toContain('Bisi Ade, Nurse')
    expect(text).toContain('Patient tolerated well')
    expect(text).toContain('All sessions done')
    expect(pos(text, 'Ibuprofen')).toBeLessThan(pos(text, 'Amlodipine'))
    expect(text).toContain('Stopped')
    expect(text).toContain('Course finished')
    expect(text).toContain('Dose: 1 tablet → 2 tablets')
    expect(pos(text, 'Ankle swelling')).toBeLessThan(pos(text, 'Dose increase advised'))
    expect(text).toContain('Accepted · recorded by Pharm. Ade')
    expect(pos(text, 'Review of Hypertension · Well controlled')).toBeLessThan(pos(text, 'Review of Hypertension · Partly controlled'))
    expect(text).toContain('Blood pressure below 140/90 mmHg')
    expect(text).toContain('Closer follow-up')
    expect(text).toContain('General Hospital: Persistent high BP')
    expect(text).toContain('Pharmacist intervention of')
    expect(text).toContain('Control was partly (Reason: Misread)')
  })

  it('shows a reading entered in error as such, never hides it', () => {
    expect(text).toContain('Pulse 300 bpm [entered in error: Typed wrongly, by Pharm. Ade]')
  })
})

describe('a period or chosen parts', () => {
  it('keeps only records dated within the range, and says when a part has none', () => {
    const { document, records } = build({ from: '2026-05-01', to: '2026-05-31' })
    const text = html(document)
    expect(document.intro).toMatch(/^Records dated .* to .*\./)
    expect(document.fileName).toBe('clinical-report-pt-00012-2026-05-01-to-2026-05-31-2026-05-20.pdf')
    expect(text).toContain('Headache k2')
    expect(text).not.toContain('Headache k1')
    expect(text).toContain('150/95 mmHg')
    expect(text).not.toContain('162/98')
    expect(text).not.toContain('BP review')
    // The programme ended in March: the part says nothing was recorded in the period.
    expect(text).not.toContain('Wound dressing')
    expect(text).toContain('Nothing recorded in this period.')
    // Amlodipine was taken through May (still current); Ibuprofen was not.
    expect(text).toContain('Amlodipine')
    expect(text).not.toContain('Ibuprofen')
    expect(text).not.toContain('Ankle swelling')
    // The condition is open; only May's review is in the period.
    expect(text).toContain('Review of Hypertension · Partly controlled')
    expect(text).not.toContain('Review of Hypertension · Well controlled')
    // The summary always describes the patient now.
    expect(text).toContain('Penicillin')
    // May: 1 consultation, 1 vital signs visit, no follow-up (June's is outside), 1 medicine + 1 record, the condition + 1 review.
    expect(text).not.toContain('Next check')
    expect(records).toBe(6)
  })

  it('holds only the chosen parts', () => {
    const { document, sections } = build({ sections: ['chronic', 'profile'] })
    expect(sections).toEqual(['profile', 'chronic'])
    const text = html(document)
    expect(text).toContain('<h2>Chronic disease management</h2>')
    expect(text).not.toContain('<h2>Consultations</h2>')
    expect(document.intro).toContain('Includes: Patient summary, Chronic disease management.')
  })

  it('says a part has nothing recorded rather than leaving it out', () => {
    const empty = buildClinicalReport({ ...DATA, consultations: [], amendments: [] }, { brand: BRAND, today: '2026-05-20', choice: { sections: ['consultations'] } })
    expect(html(empty.document)).toContain('<h2>Consultations</h2><p class="text muted">Nothing recorded.</p>')
    expect(empty.records).toBe(0)
  })
})

describe('reading', () => {
  const repos = (extra = {}) => ({
    patients: { getPatient: vi.fn(async () => PATIENT), getProfile: vi.fn(async () => PROFILE) },
    consultations: {
      getPatientConsultations: vi.fn(async () => [consultation('k1', '2026-01-15'), { ...consultation('d1', '2026-05-01'), status: 'draft' }]),
      getAmendments: vi.fn(async (ids) => ids.map((id) => ({ id: 'a-' + id, consultation_id: id }))),
    },
    vitals: { listForPatient: vi.fn(async () => []) },
    followUps: { listForPatient: vi.fn(async () => []) },
    treatments: { listForPatient: vi.fn(async () => []) },
    medications: { listForPatient: vi.fn(async () => ({ medications: [], entries: [] })) },
    chronic: { listForPatient: vi.fn(async () => []) },
    ...extra,
  })

  it('reads only the chosen parts, and never drafts', async () => {
    const r = repos()
    const data = await loadReportData({ clientId: 'c1', businessId: 'biz', sections: ['consultations'] }, r)
    expect(data.consultations.map((c) => c.id)).toEqual(['k1'])
    expect(r.consultations.getAmendments).toHaveBeenCalledWith(['k1'])
    expect(r.vitals.listForPatient).not.toHaveBeenCalled()
    expect(r.medications.listForPatient).not.toHaveBeenCalled()
    expect(r.patients.getPatient).toHaveBeenCalledWith('c1', 'biz')
    // Chronic reviews name their linked medication records, so the medicines are read with them.
    await loadReportData({ clientId: 'c1', businessId: 'biz', sections: ['chronic'] }, r)
    expect(r.medications.listForPatient).toHaveBeenCalledWith('c1', 'biz')
  })

  it('reads addenda in batches so a long history stays within one request each', async () => {
    const many = Array.from({ length: 230 }, (_, i) => consultation('k' + i, '2026-01-01'))
    const r = repos({ consultations: { getPatientConsultations: vi.fn(async () => many), getAmendments: vi.fn(async () => []) } })
    await loadReportData({ clientId: 'c1', businessId: 'biz', sections: ['consultations'] }, r)
    expect(r.consultations.getAmendments.mock.calls.map(([ids]) => ids.length)).toEqual([100, 100, 30])
  })

  it('refuses a patient merged into another record or not found', async () => {
    const merged = repos({ patients: { getPatient: async () => ({ ...PATIENT, merged_into_client_id: 'c2' }), getProfile: async () => PROFILE } })
    await expect(loadReportData({ clientId: 'c1', businessId: 'biz', sections: ['profile'] }, merged)).rejects.toMatchObject({ code: 'REPORT_PATIENT_NOT_FOUND' })
    const missing = repos({ patients: { getPatient: async () => null, getProfile: async () => null } })
    const err = await loadReportData({ clientId: 'c1', businessId: 'biz', sections: ['profile'] }, missing).catch((e) => e)
    expect(reportErrorMessage(err)).toBe('This patient was not found. They may have been merged into another record.')
    expect(reportErrorMessage(new Error('Supabase error (401): JWT expired'))).toMatch(/Sign in again/)
    expect(reportErrorMessage(new Error('network'))).toMatch(/Check your connection/)
  })
})

describe('one consultation as a document', () => {
  it('draws the record as the form holds it, signatures only as drawn images', () => {
    const c = consultation('k1', '2026-01-15', { data: {
      client_info: { weight: '70', height: '170' }, type_of_consultation: { selected: ['chronic_disease'] }, vitals: { spo2: '97' },
      assessment: { referral_yesno: 'yes', referral_to: 'General Hospital', referral_reason: 'HbA1c' },
      consent: { agreed: true, signature: 'x" onerror="alert(1)' }, pharmacist: { name: 'Amina Bello', license: 'PCN/1', signature: 'javascript:alert(1)' },
      charge: { enabled: true, fee_product_name: 'Consultation Fee', fee_amount: 1500 },
    } })
    const doc = pharmacyConsultationDocument(c, BRAND, { patientNo: 'PT-00012', amendments: DATA.amendments })
    const text = html(doc)
    expect(doc.fileName).toBe('consultation-pt-00012-2026-01-15.pdf')
    expect(text).toContain('24.2 (Healthy weight)')
    expect(text).toContain('97%')
    expect(text).toContain('Yes: to General Hospital: HbA1c')
    expect(text).toContain('NGN 1,500')
    expect(text).toContain('PCN/1')
    expect(text).not.toContain('onerror')
    expect(text).not.toContain('javascript:')
    expect(pos(text, 'Completed and signed by Amina Bello')).toBeLessThan(pos(text, 'Addenda and corrections after signing'))
    expect(text).toContain('Products recommended / dispensed: none recorded.')
    expect(pharmacyConsultationBlocks({ data: '{bad json' }).length).toBeGreaterThan(0)
  })
})
