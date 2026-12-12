import { describe, it, expect } from 'vitest'
import {
  emptyConsultation, prefillFromPatient, visibleSections, asksPregnancy, bmi, missingForSigning, chargeLines, linesTotal,
  toDraftPayload, fromRow, finalizeForSigning, consultationErrorMessage, CONSULTATION_TYPE_LABEL, signingProblem,
} from '../services/consultationForm.js'
import { SAVE_STATUS, isPending, classifySaveError, reconcileDraft, contentKey } from '../services/autosave.js'
import { createDeviceBackup, backupScope, clearAllConsultationBackups, hasUnsyncedConsultations, DRAFT_TTL_MS } from '../services/deviceBackup.js'
import { memoryStorage } from '../../../test/memoryStorage.js'

const client = { id: 'c1', full_name: 'Ada Obi', phone: '0803 111 2222', email: 'ada@example.com', address: '1 Road', date_of_birth: '1990-02-01', gender: 'Female' }
const profile = {
  patient_no: 'PT-00001', blood_group: 'O+', medical_conditions: ['Asthma'], medical_other: 'Migraine', surgical_history: 'C-section 2019',
  no_known_allergies: false, drug_allergies: 'Penicillin', food_allergies: '', other_allergies: '',
}

describe('consultation form model', () => {
  it('starts a consultation with every section present, the pharmacist named and today as the date', () => {
    const c = emptyConsultation({ staffName: 'Pharm. Ade', today: '2026-12-11' })
    expect(c.consultation_date).toBe('2026-12-11')
    expect(c.data.pharmacist).toEqual({ name: 'Pharm. Ade', license: '', signature: '' })
    expect(c.data.consent.date).toBe('2026-12-11')
    expect(Object.keys(c.data)).toEqual(expect.arrayContaining(['client_info', 'type_of_consultation', 'presenting_complaint', 'med_review', 'chronic_review', 'medical_history', 'allergies', 'female', 'vitals', 'assessment', 'charge', 'consent', 'pharmacist']))
  })

  it('fills a new consultation from the patient and their clinical profile without overwriting what was typed', () => {
    const typed = emptyConsultation({ today: '2026-12-11' })
    typed.data.client_info.phone = '0809 000 0000'
    const c = prefillFromPatient(typed, client, profile)
    expect(c.data.client_info.phone).toBe('0809 000 0000')
    expect(c.data.client_info.email).toBe('ada@example.com')
    expect(c.data.client_info.dob).toBe('1990-02-01')
    expect(c.data.client_info.blood_group).toBe('O+')
    expect(c.data.medical_history).toMatchObject({ selected: ['Asthma'], other: 'Migraine', surgical: 'C-section 2019' })
    expect(c.data.allergies).toMatchObject({ none_on_file: false, drug_allergies: 'Penicillin' })
    // An allergy typed in this consultation is kept, not replaced by the profile.
    const own = emptyConsultation()
    own.data.allergies.food_allergies = 'Peanuts'
    expect(prefillFromPatient(own, client, profile).data.allergies.food_allergies).toBe('Peanuts')
    expect(prefillFromPatient(own, client, profile).data.allergies.drug_allergies).toBe('')
    // No profile yet: the patient's contact details only.
    expect(prefillFromPatient(emptyConsultation(), client, null).data.medical_history.selected).toEqual([])
  })

  it('shows the sections the selected consultation types call for', () => {
    expect(visibleSections([])).toEqual({ presenting: false, redFlags: false, medicationReview: false, chronic: false, otherService: false })
    expect(visibleSections(['new_symptom_otc'])).toMatchObject({ presenting: true, redFlags: true, chronic: false })
    expect(visibleSections(['medication_review'])).toMatchObject({ medicationReview: true, chronic: false })
    expect(visibleSections(['chronic_disease'])).toMatchObject({ medicationReview: true, chronic: true })
    expect(visibleSections(['other'])).toMatchObject({ otherService: true })
  })

  it('asks about pregnancy unless the patient is recorded male', () => {
    expect(asksPregnancy('Female')).toBe(true)
    expect(asksPregnancy('')).toBe(true)
    expect(asksPregnancy('Male')).toBe(false)
    expect(asksPregnancy(' m ')).toBe(false)
  })

  it('works out BMI with its band, and nothing from missing or nonsense values', () => {
    expect(bmi('70', '170')).toEqual({ value: 24.2, band: 'Healthy weight' })
    expect(bmi(50, 170).band).toBe('Underweight')
    expect(bmi(95, 170).band).toBe('Obese')
    expect(bmi('', '170')).toBeNull()
    expect(bmi('70', '0')).toBeNull()
  })

  it('lists what signing still needs, as the database does', () => {
    const c = emptyConsultation()
    expect(missingForSigning(c, null)).toEqual(['patient', 'type of consultation', 'pharmacist name', 'licence number', 'patient consent'])
    c.data.type_of_consultation.selected = ['otc_request']
    c.data.pharmacist = { name: 'Ade', license: 'PCN/1', signature: '' }
    c.data.consent.agreed = true
    expect(missingForSigning(c, client)).toEqual([])
    c.data.pharmacist.license = '   '
    expect(missingForSigning(c, client)).toEqual(['licence number'])
    c.data.pharmacist.license = 'PCN/1'
    c.data.assessment.followup_yesno = 'yes'
    expect(missingForSigning(c, client)).toEqual(['follow-up date'])
    c.data.assessment.followup_date = '2026-12-20'
    expect(missingForSigning(c, client)).toEqual([])
  })

  it('charges the fee product and the dispensed products only when charging is on', () => {
    const services = [{ id: 'fee', name: 'Consultation Fee', price: 1500, cat: 'Services' }]
    const c = emptyConsultation()
    c.data.assessment.products = [{ id: 'p1', name: 'Paracetamol', price: 200, qty: 3 }]
    c.data.charge.fee_product_id = 'fee'
    expect(chargeLines(c, services)).toEqual([])
    c.data.charge.enabled = true
    const lines = chargeLines(c, services)
    expect(lines.map((l) => l.id)).toEqual(['fee', 'p1'])
    expect(linesTotal(lines)).toBe(2100)
  })

  it('saves the form as it is typed and reads a stored row back with keys added since', () => {
    const c = emptyConsultation({ staffName: 'Ade', today: '2026-12-11' })
    c.data.assessment.products = [{ id: 'p1', name: 'Paracetamol', price: 200, qty: 2 }]
    const payload = toDraftPayload(c)
    expect(payload).toMatchObject({ consultation_date: '2026-12-11', consultation_type: 'pharmacy', provider_name: 'Ade' })
    expect(payload.recommended_products).toEqual([{ id: 'p1', name: 'Paracetamol', price: 200, qty: 2, source: 'recommended' }])
    expect(payload.data).toBe(c.data)
    // A row saved before the upgrade: the new keys are filled, what it stored is kept.
    const old = fromRow({ consultation_date: '2026-08-01', data: { vitals: { bp: '120/80' }, female: { pregnant: 'no' } } })
    expect(old.data.vitals).toEqual({ bp: '120/80', bp_systolic: '', bp_diastolic: '', glucose: '', glucose_unit: '', glucose_context: '', temp: '', pulse: '', resp_rate: '', spo2: '' })
    expect(old.data.chronic_review.conditions).toEqual([])
    expect(old.consultation_date).toBe('2026-08-01')
  })

  it('writes the patient name and the charge summary into the record when it is signed', () => {
    const services = [{ id: 'fee', name: 'Consultation Fee', price: 1500, cat: 'Services' }]
    const c = emptyConsultation()
    c.data.charge = { enabled: true, fee_product_id: 'fee', dispense_ref: '', sale_id: null }
    const f = finalizeForSigning(c, client, services, 'sale-1')
    expect(f.data.client_info.full_name).toBe('Ada Obi')
    expect(f.data.charge).toMatchObject({ fee_product_name: 'Consultation Fee', fee_amount: 1500, sale_total: 1500, sale_id: 'sale-1' })
    expect(finalizeForSigning(c, client, services).data.charge.sale_id).toBeNull()
  })

  it('turns every database error code into words a pharmacist can act on', () => {
    const e = (m) => new Error('Supabase error (400): ' + m)
    expect(consultationErrorMessage(e('CONSULT_INCOMPLETE: licence number, patient consent'))).toBe('Before completing, add: licence number, patient consent.')
    expect(consultationErrorMessage(e('DRAFT_CONFLICT: changed'))).toMatch(/another tab or device/)
    expect(consultationErrorMessage(e('CONSULT_SIGNED: x'))).toMatch(/addendum or a correction/)
    expect(consultationErrorMessage(e('CONSULT_NOT_AUTHOR: x'))).toMatch(/Only the pharmacist who started/)
    expect(consultationErrorMessage(e('CONSULT_INVALID: "no known allergies" cannot be set'))).toMatch(/No known allergies/)
    expect(consultationErrorMessage(e('CONSULT_TOO_LARGE: x'))).toMatch(/signatures/)
    expect(consultationErrorMessage(e('CONSULT_INVALID: vital signs: Pulse: must be between 20 and 250 bpm'))).toBe('Correct the vital signs: Pulse: must be between 20 and 250 bpm.')
    expect(consultationErrorMessage(e('CONSULT_INVALID: the follow-up date must be on or after the consultation date'))).toMatch(/on or after the consultation date/)
    expect(consultationErrorMessage(e('something else'), 'Fallback.')).toBe('Fallback.')
  })

  it('labels the stored type keys, keeping the key older consultations used', () => {
    expect(CONSULTATION_TYPE_LABEL.new_symptom_otc).toBe('Acute symptoms / minor ailment')
    expect(CONSULTATION_TYPE_LABEL.chronic_disease).toBe('Chronic disease review')
  })
})

describe('autosave rules', () => {
  it('has a worded status for every state, and knows which mean unsaved work', () => {
    Object.values(SAVE_STATUS).forEach((s) => expect(s.label).toBeTruthy())
    expect(['unsaved', 'saving', 'offline', 'error', 'conflict'].every(isPending)).toBe(true)
    expect(['saved', 'draft', 'completed'].some(isPending)).toBe(false)
  })

  it('classifies a failed save so it is retried, resolved or shown, never ignored', () => {
    expect(classifySaveError(new Error('Supabase error (409): DRAFT_CONFLICT: x'))).toBe('conflict')
    expect(classifySaveError(new Error('Supabase error (400): CONSULT_SIGNED: x'))).toBe('completed')
    expect(classifySaveError(new TypeError('Failed to fetch'))).toBe('offline')
    expect(classifySaveError(new Error('anything'), false)).toBe('offline')
    expect(classifySaveError(new Error('Supabase error (503): busy'))).toBe('offline')
    expect(classifySaveError(new Error('Supabase error (429): slow down'))).toBe('offline')
    expect(classifySaveError(new Error('Supabase error (400): CONSULT_TOO_LARGE'))).toBe('error')
    expect(classifySaveError(new Error('Session expired'))).toBe('session')
  })

  describe('reconcileDraft: what to open, given the database draft and the device copy', () => {
    const server = { content: { v: 'server' }, revision: 4 }
    const same = (a, b) => a.content.v === b.content.v
    it('opens the database draft when the device holds nothing newer', () => {
      expect(reconcileDraft(server, null, same)).toMatchObject({ content: { v: 'server' }, revision: 4, pending: false, source: 'server' })
      expect(reconcileDraft(server, { content: { v: 'server' }, baseRevision: 3, synced: false }, same).source).toBe('server')
      expect(reconcileDraft(null, null, same)).toBeNull()
    })
    it('opens the device copy made on the current revision, to be saved now', () => {
      expect(reconcileDraft(server, { content: { v: 'mine' }, baseRevision: 4, synced: false }, same))
        .toMatchObject({ content: { v: 'mine' }, revision: 4, pending: true, conflict: false, source: 'device' })
    })
    it('opens a device copy made on an older revision as a conflict, keeping what was typed on screen', () => {
      expect(reconcileDraft(server, { content: { v: 'mine' }, baseRevision: 2, synced: false }, same))
        .toMatchObject({ content: { v: 'mine' }, revision: 2, pending: true, conflict: true, serverRevision: 4 })
    })
    it('opens a draft created offline (never saved) from the device', () => {
      expect(reconcileDraft(null, { content: { v: 'offline' }, baseRevision: 0, synced: false }, same))
        .toMatchObject({ content: { v: 'offline' }, revision: 0, pending: true, source: 'device' })
    })
  })

  it('tells a change from no change by what a save would send', () => {
    expect(contentKey('c1', { a: 1 })).toBe(contentKey('c1', { a: 1 }))
    expect(contentKey('c1', { a: 1 })).not.toBe(contentKey('c2', { a: 1 }))
    expect(contentKey('c1', { a: 1 })).not.toBe(contentKey('c1', { a: 2 }))
  })
})

describe('device copies of drafts', () => {
  const entry = (draftId, extra = {}) => ({ draftId, clientId: 'c1', clientName: 'Ada', content: { v: draftId }, baseRevision: 1, synced: false, ...extra })

  it("keeps each person's copies apart on a shared device", () => {
    const backup = createDeviceBackup(memoryStorage())
    const amina = backupScope('biz', 'staff-1')
    const owner = backupScope('biz', null)
    expect(owner).toBe('biz:owner')
    backup.save(amina, entry('d1'))
    expect(backup.load(amina, 'd1').content).toEqual({ v: 'd1' })
    expect(backup.load(owner, 'd1')).toBeNull()
    expect(backup.list(owner)).toEqual([])
    expect(backup.list(amina).map((e) => e.draftId)).toEqual(['d1'])
  })

  it('lists newest first, expires copies after the TTL and removes one on request', () => {
    const backup = createDeviceBackup(memoryStorage())
    backup.save('s', entry('old'), 1000)
    backup.save('s', entry('new'), 2000)
    expect(backup.list('s', 3000).map((e) => e.draftId)).toEqual(['new', 'old'])
    backup.remove('s', 'new')
    expect(backup.list('s', 3000).map((e) => e.draftId)).toEqual(['old'])
    // Past its TTL a copy is not offered, and reading it deletes it.
    expect(backup.load('s', 'old', 1000 + DRAFT_TTL_MS + 1)).toBeNull()
    expect(backup.list('s', 3000)).toEqual([])
  })

  it('remembers the draft left open, per person', () => {
    const backup = createDeviceBackup(memoryStorage())
    backup.setOpen('a', 'd1')
    expect(backup.getOpen('a')).toBe('d1')
    expect(backup.getOpen('b')).toBeNull()
    backup.setOpen('a', null)
    expect(backup.getOpen('a')).toBeNull()
  })

  it('knows when a change exists only on this device, and a deliberate sign-out clears every copy', () => {
    const storage = memoryStorage()
    const backup = createDeviceBackup(storage)
    storage.setItem('carehub_other_key', 'kept')
    expect(hasUnsyncedConsultations(storage)).toBe(false)
    backup.save('a', entry('d1'))
    backup.setOpen('a', 'd1')
    expect(hasUnsyncedConsultations(storage)).toBe(true)
    clearAllConsultationBackups(storage)
    expect(hasUnsyncedConsultations(storage)).toBe(false)
    expect(backup.getOpen('a')).toBeNull()
    expect(storage.getItem('carehub_other_key')).toBe('kept')
  })

  it('never breaks the form when storage refuses writes or holds garbage', () => {
    const full = createDeviceBackup(memoryStorage({ failWrites: true }))
    expect(full.save('a', entry('d1'))).toBe(false)
    expect(() => full.setOpen('a', 'd1')).not.toThrow()
    const storage = memoryStorage()
    storage.setItem('carehub_consult_draft_a:bad', '{not json')
    expect(createDeviceBackup(storage).list('a')).toEqual([])
  })
})

describe('values that stop signing (mirrors CONSULT_INVALID, carehub_20270309)', () => {
  const content = (vitals = {}, assessment = {}, clientInfo = {}) => {
    const c = emptyConsultation({ today: '2026-12-10' })
    Object.assign(c.data.vitals, vitals)
    Object.assign(c.data.assessment, assessment)
    Object.assign(c.data.client_info, clientInfo)
    return c
  }

  it('is empty for nothing typed, valid numbers, and old free-text blood pressure', () => {
    expect(signingProblem(content())).toBe('')
    expect(signingProblem(content({ bp_systolic: '128', bp_diastolic: '84', pulse: '76', glucose: '5.4', glucose_unit: 'mmol/L', glucose_context: 'fasting' }, {}, { weight: '70', height: '170' }))).toBe('')
    expect(signingProblem(content({ bp: 'First: Before Quantum: 193/109' }))).toBe('')
    expect(signingProblem(content({ glucose_unit: 'mg/dL' }))).toBe('')
  })

  it('names each impossible value, including old glucose text that has no unit', () => {
    expect(signingProblem(content({ pulse: '760', bp_systolic: '120' }))).toBe('Correct the vital signs: Blood pressure: Enter the diastolic pressure; Pulse: Must be between 20 and 250 bpm.')
    expect(signingProblem(content({ glucose: 'RBS: 84' }))).toMatch(/Blood glucose: Choose mmol\/L or mg\/dL/)
    expect(signingProblem(content({}, {}, { weight: '0' }))).toMatch(/Weight: Must be between 0.5 and 350 kg/)
  })

  it('refuses a follow-up date before the consultation', () => {
    expect(signingProblem(content({}, { followup_yesno: 'yes', followup_date: '2026-12-01' }))).toMatch(/before the consultation date/)
    expect(signingProblem(content({}, { followup_yesno: 'yes', followup_date: '2026-12-10' }))).toBe('')
  })
})
