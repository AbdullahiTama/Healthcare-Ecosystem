// Clinical Care, as the pharmacist uses it: the sections, starting a consultation that saves itself, coming back to
// it after leaving or losing the connection, a version saved elsewhere, completing and signing (with and without a
// sale), discarding, the patient's record with its history and addenda, vital signs monitoring and follow-ups.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { memoryStorage } from '../../../test/memoryStorage.js'
import { byLabel } from '../../../test/dom'
import { fakeConsultations, fakePatients, fakeVitals, fakeFollowUps, fakeTreatments, fakeMedications, fakeChronic, completeData, fakeReports, fakePreviewActions } from './fakes.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ saleCreate: vi.fn(), location: null, props: null }))
vi.mock('../../pos/repositories', () => ({ saleRepository: { create: h.saleCreate } }))

import ClinicalCare from '../ClinicalCare.jsx'
import { createDeviceBackup, backupScope } from '../services/deviceBackup'
import { emptyConsultation } from '../services/consultationForm'
import { formatSlot } from '../services/treatments'

const BRAND = { id: 'biz', name: 'Pharm Tama', business_type: 'pharmacy' }
const ADA = { id: 'c1', full_name: 'Ada Obi', phone: '08031112222', gender: 'Female', date_of_birth: '1990-02-01' }
const SCOPE = backupScope('biz', 'staff-1')
const FEE = { id: 'fee', name: 'Consultation Fee', price: 1500, cat: 'Services' }

let host, root, backup, storage
const q = (sel) => document.body.querySelector(sel)
const all = (sel) => [...document.body.querySelectorAll(sel)]
const button = (text) => all('button').find((b) => b.textContent.trim() === text)
const buttonStarting = (text) => all('button').find((b) => b.textContent.trim().startsWith(text))
// The last button with this text: a dialog's own, after a row's button of the same name.
const lastButton = (text) => all('button').filter((b) => b.textContent.trim() === text).pop()
const hasText = (t) => document.body.textContent.includes(t)
const advance = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
async function click(el) {
  if (!el) throw new Error('element not found')
  await act(async () => { el.click() })
  await advance(0)
}
// Fields whose id the shared field generates are found by their label (CODE_AUDIT A140).
const ASSESSMENT = /^pharmacist['’]s assessment$/i
const FOLLOW_UP_DATE = /^follow-up date$/i
async function typeInto(el, value) {
  if (!el) throw new Error('field not found')
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function Probe() {
  h.location = useLocation()
  return null
}

async function renderAt(path, props = {}) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const pageProps = { brand: BRAND, products: [], staffName: 'Pharm. Ade', staffId: 'staff-1', showToast: vi.fn(), backup, vitals: fakeVitals(), followUps: fakeFollowUps(), treatments: fakeTreatments(), medications: fakeMedications(), chronic: fakeChronic(), ...props }
  h.props = pageProps
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path='/dashboard/consultation' element={<ClinicalCare {...pageProps} />} />
            <Route path='/dashboard/consultation/:section' element={<ClinicalCare {...pageProps} />} />
          </Routes>
          <Probe />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  })
  await advance(0)
}

const draftRow = (extra = {}) => ({
  id: 'd1', status: 'draft', revision: 1, business_id: 'biz', client_id: 'c1', client_name: 'Ada Obi', consultation_date: '2026-12-11',
  consultation_type: 'pharmacy', provider_name: 'Pharm. Ade', recommended_products: [], updated_at: '2026-12-11T09:00:00Z',
  data: completeData(), ...extra,
})

describe('Clinical Care', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    storage = memoryStorage()
    backup = createDeviceBackup(storage)
    h.saleCreate.mockReset()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  })
  afterEach(async () => {
    if (root) await act(async () => root.unmount())
    host?.remove()
    root = null
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('shows its eight sections as tabs that arrow keys move between', async () => {
    await renderAt('/dashboard/consultation/patients', { repository: fakeConsultations(), patients: fakePatients() })
    const tabs = all('[role="tab"]')
    expect(tabs.map((t) => t.textContent)).toEqual(['Patient Records', 'New Consultation', 'Vital Signs Monitoring', 'Follow-ups and Appointments', 'Treatment and Procedures', 'Medication Management', 'Chronic Disease Management', 'Clinical Reports'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    expect(q('[role="tabpanel"]').getAttribute('aria-labelledby')).toBe('clinical-tab-patients')
    await act(async () => { q('[role="tablist"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    expect(h.location.pathname).toBe('/dashboard/consultation/new')
    await act(async () => { q('[role="tablist"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
    expect(h.location.pathname).toBe('/dashboard/consultation/reports')
  })

  it('starts a consultation for the client a link names, and the draft is in the database before anything is pressed', async () => {
    const repository = fakeConsultations()
    await renderAt('/dashboard/consultation?client=c1', { repository, patients: fakePatients({ patients: [ADA] }) })
    expect(h.location.pathname).toBe('/dashboard/consultation/new')
    const draftId = new URLSearchParams(h.location.search).get('draft')
    expect(draftId).toMatch(/^[0-9a-f-]{36}$/)
    expect(hasText('Ada Obi')).toBe(true)
    await advance(1300)
    expect(repository.saveDraft).toHaveBeenCalledTimes(1)
    expect(repository.saveDraft.mock.calls[0][0]).toMatchObject({ id: draftId, businessId: 'biz', clientId: 'c1', baseRevision: 0 })
    // Filled from the patient's record, signed in as the pharmacist.
    expect(repository.db.rows[0].data.client_info.phone).toBe('08031112222')
    expect(repository.db.rows[0].data.pharmacist.name).toBe('Pharm. Ade')
    expect(q('[data-status]').getAttribute('data-status')).toBe('saved')
  })

  it('saves what is typed by itself, and Close keeps the draft under Your drafts', async () => {
    const repository = fakeConsultations()
    await renderAt('/dashboard/consultation/new', { repository, patients: fakePatients({ patients: [ADA] }) })
    await typeInto(q('input[placeholder^="Name, phone number"]'), 'Ada')
    await advance(400)
    await click(q('button[aria-label^="Start consultation for Ada Obi"]'))
    await typeInto(byLabel(document.body, ASSESSMENT), 'Tension headache')
    expect(q('[data-status]').getAttribute('data-status')).toBe('unsaved')
    await advance(1300)
    expect(repository.db.rows[0].data.assessment.problem).toBe('Tension headache')
    expect(q('[data-status]').getAttribute('data-status')).toBe('saved')
    await click(buttonStarting('Close'))
    expect(h.location.search).toBe('')
    expect(hasText('Draft saved. Resume it any time from Your drafts.')).toBe(true)
    expect(all('ul[aria-label="Your drafts"] li')).toHaveLength(1)
    expect(backup.getOpen(SCOPE)).toBeNull()
  })

  it('reopens the draft left open, restoring changes kept on this device and saving them', async () => {
    const repository = fakeConsultations({ rows: [draftRow({ revision: 2, data: completeData({ assessment: { problem: 'saved version', products: [] } }) })] })
    const local = emptyConsultation({ today: '2026-12-11' })
    local.data = { ...local.data, ...completeData({ assessment: { ...local.data.assessment, problem: 'typed while offline' } }) }
    backup.save(SCOPE, { draftId: 'd1', clientId: 'c1', clientName: 'Ada Obi', content: local, baseRevision: 2, synced: false })
    backup.setOpen(SCOPE, 'd1')
    // Coming back through the tab (a forward navigation), as after visiting another screen.
    await renderAt('/dashboard/consultation/patients', { repository, patients: fakePatients({ patients: [ADA] }) })
    await click(all('[role="tab"]').find((t) => t.textContent === 'New Consultation'))
    expect(new URLSearchParams(h.location.search).get('draft')).toBe('d1')
    expect(hasText('Picked up where you left off.')).toBe(true)
    expect(hasText('Changes kept on this device were restored')).toBe(true)
    expect(byLabel(document.body, ASSESSMENT).value).toBe('typed while offline')
    await advance(1300)
    expect(repository.saveDraft.mock.calls[0][0].baseRevision).toBe(2)
    expect(repository.db.rows[0].data.assessment.problem).toBe('typed while offline')
    expect(backup.load(SCOPE, 'd1')).toBeNull()
  })

  it('never overwrites a version saved elsewhere: it asks, and "Load the saved version" shows it', async () => {
    const repository = fakeConsultations({ rows: [draftRow({ revision: 3, data: completeData({ assessment: { problem: 'from the other tab', products: [] } }) })] })
    const local = emptyConsultation({ today: '2026-12-11' })
    local.data.assessment.problem = 'mine, older'
    backup.save(SCOPE, { draftId: 'd1', clientId: 'c1', clientName: 'Ada Obi', content: local, baseRevision: 2, synced: false })
    await renderAt('/dashboard/consultation/new?draft=d1', { repository, patients: fakePatients({ patients: [ADA] }) })
    expect(hasText('This draft was changed on another tab or device.')).toBe(true)
    expect(byLabel(document.body, ASSESSMENT).value).toBe('mine, older')
    await advance(3000)
    expect(repository.saveDraft).not.toHaveBeenCalled()
    expect(button('Complete and sign').disabled).toBe(true)
    await click(button('Load the saved version'))
    await advance(0)
    expect(byLabel(document.body, ASSESSMENT).value).toBe('from the other tab')
    expect(backup.load(SCOPE, 'd1')).toBeNull()
    expect(repository.db.rows[0].data.assessment.problem).toBe('from the other tab')
  })

  it('says what is missing before signing, and signs nothing until it is there', async () => {
    const repository = fakeConsultations({ rows: [draftRow({ data: completeData({ consent: { agreed: false, date: '', signature: '' }, pharmacist: { name: 'Pharm. Ade', license: '', signature: '' } }) })] })
    await renderAt('/dashboard/consultation/new?draft=d1', { repository, patients: fakePatients({ patients: [ADA] }) })
    await click(all('button').find((b) => b.textContent.includes('Complete and sign')))
    expect(q('[role="alert"]').textContent).toContain('Before completing, add: licence number, patient consent.')
    expect(repository.sign).not.toHaveBeenCalled()
  })

  it('will not complete with an impossible vital sign or a follow-up dated before the visit, and charges nothing', async () => {
    const data = completeData({ charge: { enabled: true, fee_product_id: 'fee', dispense_ref: '', sale_id: null }, vitals: { pulse: '760' } })
    const repository = fakeConsultations({ rows: [draftRow({ data })] })
    await renderAt('/dashboard/consultation/new?draft=d1', { repository, patients: fakePatients({ patients: [ADA] }), products: [FEE] })
    await click(all('button').find((b) => b.textContent.includes('Complete and sign')))
    expect(q('[role="alert"]').textContent).toContain('Correct the vital signs: Pulse: Must be between 20 and 250 bpm.')
    await typeInto(document.getElementById('consult-vitals-pulse'), '76')
    const followUpYes = all('div').find((d) => d.textContent === 'Follow-up?').nextElementSibling.querySelector('button')
    expect(followUpYes.textContent).toBe('Yes')
    await click(followUpYes)
    await click(all('button').find((b) => b.textContent.includes('Complete and sign')))
    expect(q('[role="alert"]').textContent).toContain('Before completing, add: follow-up date.')
    await typeInto(byLabel(document.body, FOLLOW_UP_DATE), '2026-12-01')
    await click(all('button').find((b) => b.textContent.includes('Complete and sign')))
    expect(q('[role="alert"]').textContent).toContain('The follow-up date is before the consultation date.')
    expect(h.saleCreate).not.toHaveBeenCalled()
    expect(repository.sign).not.toHaveBeenCalled()
  })

  it('enters blood pressure as two numbers in the consultation, and says where the follow-up went once signed', async () => {
    const data = completeData({ assessment: { problem: 'BP check', products: [], followup_yesno: 'yes', followup_date: '2026-12-25', followup_plan: 'Recheck BP' } })
    const repository = fakeConsultations({ rows: [draftRow({ data })] })
    await renderAt('/dashboard/consultation/new?draft=d1', { repository, patients: fakePatients({ patients: [ADA] }) })
    await typeInto(document.getElementById('consult-vitals-bp_systolic'), '150')
    await act(async () => { document.getElementById('consult-vitals-bp_systolic').dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    expect(hasText('Enter the diastolic pressure.')).toBe(true)
    await typeInto(document.getElementById('consult-vitals-bp_diastolic'), '95')
    expect(hasText('Enter the diastolic pressure.')).toBe(false)
    await click(all('button').find((b) => b.textContent.includes('Complete and sign')))
    await click(all('button').filter((b) => b.textContent.trim() === 'Complete and sign').pop())
    await advance(0)
    expect(repository.db.rows[0].data.vitals).toMatchObject({ bp_systolic: '150', bp_diastolic: '95' })
    expect(h.props.showToast.mock.calls.flat().join(' ') + document.body.textContent).toMatch(/Follow-up due (25 Dec 2026|Dec 25, 2026)\./)
  })

  it('completes and signs at the current revision, then opens the signed record in the patient file', async () => {
    const repository = fakeConsultations({ rows: [draftRow()] })
    const patients = fakePatients({ patients: [ADA] })
    await renderAt('/dashboard/consultation/new?draft=d1', { repository, patients })
    await click(all('button').find((b) => b.textContent.includes('Complete and sign')))
    expect(hasText('Complete and sign this consultation?')).toBe(true)
    await click(all('button').filter((b) => b.textContent.trim() === 'Complete and sign').pop())
    await advance(0)
    expect(h.saleCreate).not.toHaveBeenCalled()
    expect(repository.sign).toHaveBeenCalledWith('d1', 2, null)
    expect(repository.db.rows[0].status).toBe('signed')
    expect(repository.db.rows[0].data.client_info.full_name).toBe('Ada Obi')
    expect(h.location.pathname).toBe('/dashboard/consultation/patients')
    expect(h.location.search).toBe('?patient=c1&consultation=d1')
    expect(hasText('Consultation completed and signed. Patient ID PT-00001.')).toBe(true)
    expect(hasText('Signed by Pharm. Ade')).toBe(true)
    expect(backup.getOpen(SCOPE)).toBeNull()
  })

  it('charges once: one sale referenced by the consultation, kept and reused if signing has to be retried', async () => {
    const repository = fakeConsultations({ rows: [draftRow({ data: completeData({ charge: { enabled: true, fee_product_id: 'fee', dispense_ref: '', sale_id: null } }) })] })
    h.saleCreate.mockResolvedValue({ queued: false, sale: { id: 's1' } })
    const realSign = repository.sign.getMockImplementation()
    repository.sign.mockImplementationOnce(async () => { throw new TypeError('Failed to fetch') })
    await renderAt('/dashboard/consultation/new?draft=d1', { repository, patients: fakePatients({ patients: [ADA] }), products: [FEE] })
    await click(all('button').find((b) => b.textContent.includes('Complete and sign')))
    expect(hasText('A sale of ₦1,500 (1 item) is recorded and linked to it.')).toBe(true)
    await click(all('button').filter((b) => b.textContent.trim() === 'Complete and sign').pop())
    await advance(0)
    expect(h.saleCreate).toHaveBeenCalledTimes(1)
    expect(h.saleCreate.mock.calls[0][0]).toBe('biz')
    expect(h.saleCreate.mock.calls[0][1]).toMatchObject({ dispense_ref: 'CONSULT-d1', client_id: 'c1', total: 1500, is_on_hold: false })
    expect(h.saleCreate.mock.calls[0][2]).toEqual({ queueOffline: false })
    // The sale is recorded on the draft before signing, so the failed signing loses nothing.
    expect(repository.db.rows[0].data.charge).toMatchObject({ sale_id: 's1', fee_product_name: 'Consultation Fee', sale_total: 1500 })
    expect(repository.db.rows[0].status).toBe('draft')
    expect(q('[role="alert"]')).not.toBeNull()
    expect(hasText('A sale of ₦1,500 has been recorded for this consultation.')).toBe(true)

    repository.sign.mockImplementation(realSign)
    await click(all('button').find((b) => b.textContent.includes('Complete and sign')))
    await click(all('button').filter((b) => b.textContent.trim() === 'Complete and sign').pop())
    await advance(0)
    expect(h.saleCreate).toHaveBeenCalledTimes(1)
    expect(repository.sign).toHaveBeenLastCalledWith('d1', repository.db.rows[0].revision - 1, 's1')
    expect(repository.db.rows[0].status).toBe('signed')
  })

  it('discards a draft only after asking, and says so', async () => {
    const repository = fakeConsultations({ rows: [draftRow()] })
    await renderAt('/dashboard/consultation/new?draft=d1', { repository, patients: fakePatients({ patients: [ADA] }) })
    await click(buttonStarting('Discard'))
    expect(hasText('Discard this draft?')).toBe(true)
    expect(repository.discardDraft).not.toHaveBeenCalled()
    await click(button('Discard draft'))
    await advance(0)
    expect(repository.discardDraft).toHaveBeenCalledWith('d1')
    expect(repository.db.rows).toHaveLength(0)
    expect(h.location.search).toBe('')
    expect(hasText('Draft discarded.')).toBe(true)
  })

  it('does not bounce browser Back into the draft that was open', async () => {
    const repository = fakeConsultations({ rows: [draftRow()] })
    backup.setOpen(SCOPE, 'd1')
    await renderAt('/dashboard/consultation/new', { repository, patients: fakePatients({ patients: [ADA] }) })
    expect(h.location.search).toBe('')
    expect(all('ul[aria-label="Your drafts"] li')).toHaveLength(1)
  })

  it('lists drafts saved to the account and drafts only on this device, and resumes one', async () => {
    const repository = fakeConsultations({ rows: [draftRow()] })
    const local = emptyConsultation({ today: '2026-12-11' })
    backup.save(SCOPE, { draftId: 'offline-1', clientId: 'c2', clientName: 'Bola Ade', content: local, baseRevision: 0, synced: false })
    await renderAt('/dashboard/consultation/new', { repository, patients: fakePatients({ patients: [ADA] }) })
    const items = all('ul[aria-label="Your drafts"] li')
    expect(items).toHaveLength(2)
    expect(document.body.textContent).toContain('Only on this device')
    await click(q('button[aria-label="Resume the draft for Ada Obi"]'))
    expect(new URLSearchParams(h.location.search).get('draft')).toBe('d1')
  })

  describe('Patient Records', () => {
    const signed = draftRow({ id: 's1', status: 'signed', revision: 3, consultation_date: '2026-12-01', signed_by_name: 'Pharm. Ade', signed_at: '2026-12-01T10:00:00Z',
      data: completeData({ type_of_consultation: { selected: ['medication_review'] }, assessment: { problem: 'Missed doses', products: [] } }) })
    const ownDraft = draftRow({ id: 'd2', consultation_date: '2026-12-10' })

    it('finds a patient by Patient ID and shows allergies first and the history with drafts marked', async () => {
      const patients = fakePatients({ patients: [ADA], profiles: { c1: { client_id: 'c1', patient_no: 'PT-00001', drug_allergies: 'Penicillin', medical_conditions: ['Asthma'] } } })
      await renderAt('/dashboard/consultation/patients', { repository: fakeConsultations({ rows: [signed, ownDraft] }), patients })
      await typeInto(q('input[placeholder^="Name, phone number"]'), 'pt-00001')
      await advance(400)
      await click(q('button[aria-label^="Open the record of Ada Obi"]'))
      expect(h.location.search).toBe('?patient=c1')
      expect(hasText('Patient ID PT-00001')).toBe(true)
      expect(q('[role="note"][aria-label="Allergies"]').textContent).toContain('Drugs: Penicillin')
      const history = all('ol[aria-label="Consultations, newest first"] li')
      expect(history).toHaveLength(2)
      expect(history[0].textContent).toContain('Signed')
      expect(history[1].textContent).toContain('Your draft')
      await click(history[1].querySelector('button'))
      expect(h.location.pathname).toBe('/dashboard/consultation/new')
      expect(new URLSearchParams(h.location.search).get('draft')).toBe('d2')
    })

    it('a signed record cannot be edited; an addendum is added after it with the author', async () => {
      const repository = fakeConsultations({ rows: [signed] })
      await renderAt('/dashboard/consultation/patients?patient=c1&consultation=s1', { repository, patients: fakePatients({ patients: [ADA] }) })
      expect(hasText('A signed consultation cannot be changed')).toBe(true)
      expect(hasText('None. The record stands as signed.')).toBe(true)
      await click(buttonStarting('Addendum or correction'))
      await typeInto(document.getElementById('amendment-body'), 'Patient called: headache resolved.')
      await click(button('Save'))
      expect(repository.amend).toHaveBeenCalledWith('s1', 'addendum', 'Patient called: headache resolved.', '')
      expect(hasText('Patient called: headache resolved.')).toBe(true)
      expect(hasText('Addendum')).toBe(true)
    })

    it('a correction needs a reason', async () => {
      const repository = fakeConsultations({ rows: [signed] })
      await renderAt('/dashboard/consultation/patients?patient=c1&consultation=s1', { repository, patients: fakePatients({ patients: [ADA] }) })
      await click(buttonStarting('Addendum or correction'))
      const type = all('select').find((s) => [...s.options].some((o) => o.value === 'correction'))
      await act(async () => { type.value = 'correction'; type.dispatchEvent(new Event('change', { bubbles: true })) })
      await typeInto(document.getElementById('amendment-body'), 'BP was 150/95')
      await click(button('Save'))
      expect(hasText('A correction needs a reason.')).toBe(true)
      expect(repository.amend).not.toHaveBeenCalled()
    })

    it('gives a patient without one a Patient ID on request', async () => {
      const patients = fakePatients({ patients: [ADA] })
      await renderAt('/dashboard/consultation/patients?patient=c1', { repository: fakeConsultations(), patients })
      expect(hasText('No Patient ID yet')).toBe(true)
      expect(hasText('No consultations yet')).toBe(true)
      await click(buttonStarting('Assign Patient ID'))
      expect(patients.ensureProfile).toHaveBeenCalledWith('c1')
      expect(hasText('Patient ID PT-00001')).toBe(true)
    })

    it('refuses "no known allergies" beside a recorded allergy before anything is sent', async () => {
      const patients = fakePatients({ patients: [ADA] })
      await renderAt('/dashboard/consultation/patients?patient=c1', { repository: fakeConsultations(), patients })
      await click(buttonStarting('Edit'))
      await typeInto(document.getElementById('profile-drug-allergies'), 'Sulfa')
      await click(q('button[role="switch"][aria-label="No known allergies"]'))
      await click(button('Save profile'))
      expect(hasText('"No known allergies" cannot be ticked while an allergy is recorded.')).toBe(true)
      expect(patients.updateProfile).not.toHaveBeenCalled()
    })
  })

  describe('Vital Signs Monitoring', () => {
    beforeEach(() => { vi.setSystemTime(new Date('2026-12-12T10:00:00Z')) })
    const session = (id, at, readings, extra = {}) => ({ id, client_id: 'c1', measured_at: at, source: 'reading', notes: '', recorded_by_name: 'Pharm. Bola', readings, ...extra })
    const reading = (id, measure, value, extra = {}) => ({ id, measure, value, value2: null, unit: '', label: '', context: '', voided_at: null, ...extra })

    it('records readings for a patient who came only to check them, then shows the latest with its flag and the trend', async () => {
      const vitals = fakeVitals()
      const showToast = vi.fn()
      await renderAt('/dashboard/consultation/vitals?patient=c1', { patients: fakePatients({ patients: [ADA] }), vitals, showToast })
      expect(hasText('No readings yet')).toBe(true)
      await click(buttonStarting('Record readings'))
      expect(hasText('Record readings: Ada Obi')).toBe(true)
      await typeInto(document.getElementById('record-vitals-bp_systolic'), '150')
      await typeInto(document.getElementById('record-vitals-bp_diastolic'), '95')
      await typeInto(document.getElementById('record-vitals-pulse'), '72')
      await typeInto(document.getElementById('record-vitals-weight'), '80')
      await typeInto(document.getElementById('record-vitals-height'), '175')
      expect(hasText('BMI 26.1 kg/m²')).toBe(true)
      await click(button('Save readings'))
      expect(vitals.record).toHaveBeenCalledTimes(1)
      const sent = vitals.record.mock.calls[0][0]
      expect(sent).toMatchObject({ clientId: 'c1', notes: '' })
      expect(sent.sessionId).toMatch(/^[0-9a-f-]{36}$/)
      expect(sent.readings).toEqual([
        { measure: 'blood_pressure', value: '150', value2: '95' }, { measure: 'weight', value: '80' }, { measure: 'height', value: '175' }, { measure: 'pulse', value: '72' },
      ])
      expect(showToast).toHaveBeenCalledWith('Readings saved.', { type: 'success' })
      const tiles = all('section[aria-label="Latest readings"] button')
      expect(tiles.map((t) => t.querySelector('span').textContent)).toEqual(['Blood pressure', 'Weight', 'Height', 'BMI', 'Pulse'])
      expect(tiles[0].textContent).toContain('150/95 mmHg')
      expect(tiles[0].textContent).toContain('High')
      expect(tiles[0].getAttribute('aria-pressed')).toBe('true')
      expect(q('[role="group"][aria-label^="Blood pressure over time, 1 reading"]')).not.toBeNull()
      expect(hasText('High systolic 140')).toBe(true)
    })

    it('refuses impossible values and an empty form before anything is sent', async () => {
      const vitals = fakeVitals()
      await renderAt('/dashboard/consultation/vitals?patient=c1', { patients: fakePatients({ patients: [ADA] }), vitals })
      await click(buttonStarting('Record readings'))
      await click(button('Save readings'))
      expect(q('[role="alert"]').textContent).toBe('Enter at least one reading.')
      await typeInto(document.getElementById('record-vitals-pulse'), '400')
      await click(button('Save readings'))
      expect(q('[role="alert"]').textContent).toBe('Correct the readings marked below.')
      expect(document.getElementById('record-vitals-pulse').getAttribute('aria-invalid')).toBe('true')
      expect(hasText('Must be between 20 and 250 bpm.')).toBe(true)
      expect(vitals.record).not.toHaveBeenCalled()
    })

    it('marks a wrong reading entered in error with a reason; it stays in the history and leaves the trend', async () => {
      const vitals = fakeVitals({ sessions: [
        session('s1', '2026-11-01T09:00:00Z', [reading('r1', 'pulse', 72, { unit: 'bpm' })]),
        session('s2', '2026-12-10T09:00:00Z', [reading('r2', 'pulse', 110, { unit: 'bpm' })]),
      ] })
      await renderAt('/dashboard/consultation/vitals?patient=c1', { patients: fakePatients({ patients: [ADA] }), vitals })
      expect(all('section[aria-label="Latest readings"] button')[0].textContent).toContain('110 bpm')
      await click(q('button[aria-label^="Mark Pulse 110 bpm"]'))
      await click(button('Mark as entered in error'))
      expect(hasText('Say why the reading is wrong.')).toBe(true)
      expect(vitals.voidReading).not.toHaveBeenCalled()
      await typeInto(document.getElementById('void-reason'), 'Typing error, 110 was 70')
      await click(button('Mark as entered in error'))
      expect(vitals.voidReading).toHaveBeenCalledWith('r2', 'Typing error, 110 was 70')
      expect(hasText('Entered in error: Typing error, 110 was 70')).toBe(true)
      expect(all('section[aria-label="Latest readings"] button')[0].textContent).toContain('72 bpm')
    })

    it('reads each value from the chart with the arrow keys', async () => {
      const vitals = fakeVitals({ sessions: [
        session('s1', '2026-11-01T09:00:00Z', [reading('r1', 'pulse', 72, { unit: 'bpm' })]),
        session('s2', '2026-12-10T09:00:00Z', [reading('r2', 'pulse', 110, { unit: 'bpm' })]),
      ] })
      await renderAt('/dashboard/consultation/vitals?patient=c1', { patients: fakePatients({ patients: [ADA] }), vitals })
      const chart = q('[role="group"][aria-label^="Pulse over time, 2 readings"]')
      await act(async () => { chart.focus() })
      const live = document.getElementById(chart.getAttribute('aria-describedby'))
      expect(live.textContent).toContain('110 bpm, High')
      await act(async () => { chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
      expect(live.textContent).toContain('72 bpm, Normal')
      expect(hasText('Show the readings as a table')).toBe(true)
    })

    it('lists recent visits to open, and says when there are none', async () => {
      await renderAt('/dashboard/consultation/vitals', { patients: fakePatients({ patients: [ADA] }), vitals: fakeVitals() })
      expect(hasText('No readings recorded yet')).toBe(true)
      if (root) await act(async () => root.unmount())
      host.remove()
      const vitals = fakeVitals({ patients: [ADA], sessions: [session('s1', '2026-12-10T09:00:00Z', [reading('r1', 'blood_pressure', 128, { value2: 84, unit: 'mmHg' })])] })
      await renderAt('/dashboard/consultation/vitals', { patients: fakePatients({ patients: [ADA] }), vitals })
      const visit = q('ul[aria-label="Recent visits, newest first"] button')
      expect(visit.textContent).toContain('128/84 mmHg')
      await click(visit)
      expect(h.location.search).toBe('?patient=c1')
    })
  })

  describe('Follow-ups and Appointments', () => {
    beforeEach(() => { vi.setSystemTime(new Date('2026-12-12T10:00:00Z')) })
    const fu = (id, due_date, extra = {}) => ({ id, client_id: 'c1', business_id: 'biz', due_date, status: 'scheduled', reason: 'Recheck BP', ...extra })

    it('shows what is due today and overdue, and records attendance with findings, readings and the next follow-up in one step', async () => {
      const followUps = fakeFollowUps({ patients: [ADA], rows: [fu('f1', '2026-12-12'), fu('f2', '2026-12-05', { reason: 'Review cough' }), fu('f3', '2026-11-01', { status: 'attended', attended_at: '2026-11-01T10:00:00Z', findings: 'Better' })] })
      const showToast = vi.fn()
      await renderAt('/dashboard/consultation/follow-ups', { followUps, showToast })
      expect(q('[role="status"]').textContent).toMatch(/1 due today.*1 overdue/)
      expect(all('[aria-pressed]').map((b) => b.textContent).filter((t) => /\(\d+\)$/.test(t))).toEqual(['Upcoming (1)', 'Overdue (1)', 'Missed (0)', 'Completed (1)', 'Cancelled (0)'])
      expect(q('ul[aria-label="Upcoming follow-ups"]').textContent).toContain('Today')
      expect(q('a[aria-label="Call Ada Obi"]').getAttribute('href')).toBe('tel:08031112222')
      await click(q('button[aria-label="Record the outcome for Ada Obi"]'))
      await click(button('Save outcome'))
      expect(hasText('Record the findings or the outcome.')).toBe(true)
      await typeInto(document.getElementById('outcome-findings'), 'BP 138/86, taking amlodipine daily')
      await click(button('Improved'))
      await click(q('button[role="switch"][aria-label="Readings taken at this visit"]'))
      await typeInto(document.getElementById('outcome-vitals-pulse'), '70')
      await click(q('button[role="switch"][aria-label="Schedule the next follow-up"]'))
      await click(button('In 3 months'))
      await click(button('Save outcome'))
      expect(followUps.recordOutcome).toHaveBeenCalledTimes(1)
      const [id, kind, details, extra] = followUps.recordOutcome.mock.calls[0]
      expect([id, kind]).toEqual(['f1', 'attended'])
      expect(details).toMatchObject({ findings: 'BP 138/86, taking amlodipine daily', progress: 'improved', outcome: '' })
      expect(new Date(details.attended_at).toISOString()).toBe(details.attended_at)
      expect(extra.readings).toEqual([{ measure: 'pulse', value: '70' }])
      expect(extra.sessionId).toMatch(/^[0-9a-f-]{36}$/)
      expect(extra.next).toMatchObject({ due_date: '2027-03-12', reason: 'Recheck BP' })
      expect(showToast).toHaveBeenCalledWith('Attendance and outcome recorded. Next follow-up scheduled.', { type: 'success' })
      expect(button('Completed (2)')).toBeTruthy()
      expect(followUps.db.rows.find((r) => r.previous_follow_up_id === 'f1')).toMatchObject({ due_date: '2027-03-12', status: 'scheduled' })
    })

    it('marks missed only once due, and a missed follow-up can still be recorded as attended', async () => {
      const followUps = fakeFollowUps({ patients: [ADA], rows: [fu('f1', '2026-12-20'), fu('f2', '2026-12-05')] })
      await renderAt('/dashboard/consultation/follow-ups', { followUps })
      await click(q('button[aria-label="Record the outcome for Ada Obi"]'))
      expect(button('Did not attend')).toBeUndefined()
      expect(hasText('It can be recorded as missed from its due date.')).toBe(true)
      await click(lastButton('Cancel'))
      expect(hasText('Cancel the follow-up:')).toBe(false)
      await click(button('Overdue (1)'))
      expect(h.location.search).toBe('?view=overdue')
      await click(q('button[aria-label="Record the outcome for Ada Obi"]'))
      await click(button('Did not attend'))
      await typeInto(document.getElementById('outcome-note'), 'Phoned twice, no answer')
      await click(button('Save outcome'))
      expect(followUps.recordOutcome).toHaveBeenCalledWith('f2', 'missed', { note: 'Phoned twice, no answer' }, expect.objectContaining({ readings: null, next: null }))
      await click(button('Missed (1)'))
      expect(hasText('Phoned twice, no answer')).toBe(true)
      await click(q('button[aria-label="Record as attended for Ada Obi"]'))
      expect(hasText('Recorded as missed. Record it as attended if the patient came later.')).toBe(true)
    })

    it('reschedules, counting the move, and cancels only with a reason', async () => {
      const followUps = fakeFollowUps({ patients: [ADA], rows: [fu('f1', '2026-12-14')] })
      await renderAt('/dashboard/consultation/follow-ups', { followUps })
      await click(q('button[aria-label="Reschedule the follow-up for Ada Obi"]'))
      await click(lastButton('Reschedule'))
      expect(hasText('Choose a different date or time.')).toBe(true)
      await click(button('In 1 week'))
      await click(lastButton('Reschedule'))
      expect(followUps.reschedule).toHaveBeenCalledWith('f1', '2026-12-19', '')
      expect(hasText('rescheduled 1 time')).toBe(true)
      await click(q('button[aria-label="Cancel the follow-up for Ada Obi"]'))
      await click(button('Cancel the follow-up'))
      expect(hasText('Say why it is cancelled.')).toBe(true)
      expect(followUps.cancel).not.toHaveBeenCalled()
      await typeInto(document.getElementById('cancel-fu-reason'), 'Moved to another city')
      await click(button('Cancel the follow-up'))
      expect(followUps.cancel).toHaveBeenCalledWith('f1', 'Moved to another city')
      expect(button('Cancelled (1)')).toBeTruthy()
    })

    it('schedules a follow-up for a patient found by search, linked to one of their consultations', async () => {
      const followUps = fakeFollowUps({ patients: [ADA] })
      const signed = draftRow({ id: 's1', status: 'signed', consultation_date: '2026-12-01' })
      await renderAt('/dashboard/consultation/follow-ups', { followUps, patients: fakePatients({ patients: [ADA] }), repository: fakeConsultations({ rows: [signed] }) })
      expect(hasText('No upcoming follow-ups')).toBe(true)
      await click(buttonStarting('Schedule a follow-up'))
      await typeInto(q('[role="dialog"] input[placeholder^="Name, phone number"], input[placeholder^="Name, phone number"]'), 'Ada')
      await advance(400)
      await click(q('button[aria-label^="Schedule a follow-up for Ada Obi"]'))
      await click(button('In 2 weeks'))
      await click(button('Schedule'))
      expect(hasText('Give the reason.')).toBe(true)
      await typeInto(document.getElementById('schedule-fu-reason'), 'Review cough')
      const link = document.getElementById('schedule-fu-consultation')
      await act(async () => { link.value = 's1'; link.dispatchEvent(new Event('change', { bubbles: true })) })
      await click(button('Schedule'))
      expect(followUps.schedule).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f-]{36}$/), 'c1', { due_date: '2026-12-26', reason: 'Review cough', consultation_id: 's1' })
      expect(button('Upcoming (1)')).toBeTruthy()
    })

    it('says when the list cannot be loaded, and loads it on retry', async () => {
      const followUps = fakeFollowUps({ patients: [ADA], rows: [fu('f1', '2026-12-14')] })
      followUps.listForBusiness.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await renderAt('/dashboard/consultation/follow-ups', { followUps })
      expect(hasText('Follow-ups could not be loaded.')).toBe(true)
      await click(buttonStarting('Try again') || buttonStarting('Retry'))
      expect(button('Upcoming (1)')).toBeTruthy()
    })
  })

  describe('Treatment and Procedures', () => {
    beforeEach(() => { vi.setSystemTime(new Date('2026-12-12T10:00:00Z')) })
    const STAFF = [{ id: 'staff-1', full_name: 'Amina Bello', role: 'Pharmacist', status: 'active' }, { id: 'staff-2', full_name: 'Bisi Nurse', role: 'Nurse', status: 'active' }]
    const select = async (id, value) => {
      const el = document.getElementById(id)
      await act(async () => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })) })
    }
    const course = (over = {}) => ({ id: 'p1', client_id: 'c1', title: 'Ceftriaxone injection', dose: '1 g', route: 'IM', schedule: 'interval', interval_days: 1, times: ['09:00'],
      start_date: '2026-12-11', total_sessions: 5, expected_end_date: '2026-12-15', created_by_name: 'Pharm. Ade',
      changes: [{ id: 'c1', action: 'created', revision: 1, created_at: '2026-12-11T09:00:00Z' }],
      sessions: [['2026-12-11', 'completed'], ['2026-12-12', 'scheduled'], ['2026-12-13', 'scheduled'], ['2026-12-14', 'scheduled'], ['2026-12-15', 'scheduled']]
        .map(([d, st], i) => ({ id: 's' + (i + 1), sequence: i + 1, origin: 'plan', status: st, planned_date: d, planned_time: '09:00:00',
          ...(st === 'completed' ? { attending_name: 'Bisi Nurse', attending_designation: 'Nurse', treatment_performed: 'Ceftriaxone 1 g IM', performed_at: '2026-12-11T09:05:00Z', recorded_at: '2026-12-11T09:10:00Z', recorded_by_name: 'Pharm. Ade' } : {}) })),
      ...over })

    it('starts a programme of any length for a patient, showing the plan before it is saved', async () => {
      const treatments = fakeTreatments({ patients: [ADA], staff: STAFF })
      const showToast = vi.fn()
      await renderAt('/dashboard/consultation/treatments', { treatments, patients: fakePatients({ patients: [ADA] }), repository: fakeConsultations(), showToast })
      expect(hasText('No sessions due')).toBe(true)
      await click(buttonStarting('Start a programme'))
      await typeInto(q('input[placeholder^="Name, phone number"]'), 'Ada')
      await advance(400)
      await click(q('button[aria-label^="Start a programme for Ada Obi"]'))
      await click(button('Start programme'))
      expect(hasText('Name the treatment or procedure.')).toBe(true)
      expect(treatments.create).not.toHaveBeenCalled()
      await typeInto(document.getElementById('start-tx-title'), 'Dressing change')
      await click(button('Alternate days'))
      await typeInto(document.getElementById('start-tx-time-0'), '08:00')
      await typeInto(document.getElementById('start-tx-total'), '7')
      expect(q('[role="dialog"] [role="status"]').textContent).toBe('7 sessions · first ' + ['2026-12-12', '2026-12-14', '2026-12-16'].map((d) => formatSlot({ planned_date: d, planned_time: '08:00' })).join('; ') +
        ' · last ' + formatSlot({ planned_date: '2026-12-24', planned_time: '08:00' }))
      await click(button('Start programme'))
      expect(treatments.create).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f-]{36}$/), 'c1', expect.objectContaining({
        title: 'Dressing change', schedule: 'interval', interval_days: 2, times: ['08:00'], start_date: '2026-12-12', total_sessions: 7 }))
      expect(treatments.create.mock.calls[0][2]).not.toHaveProperty('ongoing')
      expect(showToast).toHaveBeenCalledWith('Programme started: 7 sessions planned.', { type: 'success' })
      expect(h.location.search).toMatch(/^\?programme=/)
      expect(hasText('Sessions (7)')).toBe(true)
      expect(hasText('Alternate days at 08:00')).toBe(true)
    })

    it('records a due session as completed only when confirmed, with who attended chosen from the staff', async () => {
      const treatments = fakeTreatments({ patients: [ADA], staff: STAFF, rows: [course()] })
      const showToast = vi.fn()
      await renderAt('/dashboard/consultation/treatments', { treatments, showToast })
      expect(q('[role="status"]').textContent).toMatch(/1 session due.*1 active programme/)
      await click(q('button[aria-label="Record session 2 for Ada Obi"]'))
      // The signed-in staff member is the default; someone else can be chosen.
      expect(document.getElementById('tx-session-attending').value).toBe('staff-1')
      expect(document.getElementById('tx-session-designation').value).toBe('Pharmacist')
      await select('tx-session-attending', 'staff-2')
      expect(document.getElementById('tx-session-designation').value).toBe('Nurse')
      await click(button('Record as completed'))
      expect(hasText('Confirm that the treatment was actually performed.')).toBe(true)
      expect(treatments.recordSession).not.toHaveBeenCalled()
      await click(q('[role="dialog"] input[type="checkbox"]'))
      await typeInto(document.getElementById('tx-session-site'), 'Left gluteal')
      await click(button('Record as completed'))
      const [id, status, details] = treatments.recordSession.mock.calls[0]
      expect([id, status]).toEqual(['s2', 'completed'])
      expect(details).toMatchObject({ confirmed_performed: true, attending: { staff_id: 'staff-2' }, designation: 'Nurse', treatment_performed: 'Ceftriaxone injection',
        dose_administered: '1 g', site: 'Left gluteal', adverse_reaction: false })
      expect(details).not.toHaveProperty('attending_name')
      expect(showToast).toHaveBeenCalledWith('Session recorded as completed.', { type: 'success' })
      expect(hasText('No sessions due')).toBe(true)
    })

    it('records a missed session with a make-up, never a missed future one, and a delay needs its date', async () => {
      const treatments = fakeTreatments({ patients: [ADA], staff: STAFF, rows: [course()] })
      await renderAt('/dashboard/consultation/treatments?programme=p1', { treatments })
      expect(hasText('Ceftriaxone injection')).toBe(true)
      expect(all('dd').map((d) => d.textContent).slice(0, 6)).toEqual(['5', '1', '4', '0', '0', '0'])
      expect(q('button[aria-label="Record session 4 as missed"]')).toBeNull()
      await click(q('button[aria-label="Delay session 4"]'))
      await typeInto(document.getElementById('tx-session-reason'), 'Stock arrives Monday')
      await click(button('Record as delayed'))
      expect(hasText('Choose the date it is delayed to.')).toBe(true)
      await click(lastButton('Cancel'))
      await click(q('button[aria-label="Record session 2 as missed"]'))
      await typeInto(document.getElementById('tx-session-reason'), 'Did not come')
      await click(q('button[role="switch"][aria-label="Plan a make-up session"]'))
      await typeInto(document.getElementById('tx-session-new-date'), '2026-12-16')
      await click(button('Record as missed'))
      const [, status, details] = treatments.recordSession.mock.calls[0]
      expect(status).toBe('missed')
      expect(details).toMatchObject({ reason: 'Did not come', new_date: '2026-12-16' })
      expect(details.replacement_id).toMatch(/^[0-9a-f-]{36}$/)
      expect(hasText('Sessions (6)')).toBe(true)
      expect(hasText('Rescheduled')).toBe(true)
    })

    it('discontinues with the reason, keeping recorded sessions and the history, and adds a note to a recorded session', async () => {
      const treatments = fakeTreatments({ patients: [ADA], staff: STAFF, rows: [course()] })
      await renderAt('/dashboard/consultation/treatments?programme=p1', { treatments })
      await click(q('button[aria-label="Add a note to session 1"]'))
      await click(button('Correction'))
      await typeInto(document.getElementById('tx-note-text'), 'Site was the right gluteal')
      await click(lastButton('Add note'))
      expect(hasText('Give the reason for the correction.')).toBe(true)
      await typeInto(document.getElementById('tx-note-reason'), 'Wrong side entered')
      await click(lastButton('Add note'))
      expect(treatments.addNote).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f-]{36}$/), 's1', 'correction', 'Site was the right gluteal', 'Wrong side entered')
      await click(button('Discontinue'))
      expect(hasText('The 4 planned sessions will be cancelled.')).toBe(true)
      await click(lastButton('Discontinue'))
      expect(hasText('Give the reason.')).toBe(true)
      await typeInto(document.getElementById('tx-change-reason'), 'Rash after second dose')
      await click(lastButton('Discontinue'))
      expect(treatments.change).toHaveBeenCalledWith('p1', 1, 'discontinue', {}, 'Rash after second dose')
      expect(hasText('Discontinued')).toBe(true)
      expect(hasText('Bisi Nurse, Nurse')).toBe(true)
      expect(button('Record session')).toBeUndefined()
      expect(button('Modify')).toBeUndefined()
    })

    it('says when the programmes cannot be loaded, and loads them on retry', async () => {
      const treatments = fakeTreatments({ patients: [ADA] })
      treatments.listForBusiness.mockRejectedValueOnce(new Error('Failed to fetch'))
      await renderAt('/dashboard/consultation/treatments', { treatments })
      expect(hasText('Treatment programmes could not be loaded.')).toBe(true)
      await click(button('Try again') || buttonStarting('Retry'))
      expect(hasText('No sessions due')).toBe(true)
    })

    it('shows the patient’s programmes on their record, opens one in place, and a follow-up can be part of one', async () => {
      const treatments = fakeTreatments({ patients: [ADA], staff: STAFF, rows: [course(), course({ id: 'p0', title: 'Wound care', status: 'completed', outcome: 'Healed', closed_at: '2026-11-01T10:00:00Z', closed_by_name: 'Pharm. Ade', sessions: [] })] })
      const followUps = fakeFollowUps({ patients: [ADA] })
      await renderAt('/dashboard/consultation/patients?patient=c1', { repository: fakeConsultations(), patients: fakePatients({ patients: [ADA] }), treatments, followUps })
      const list = q('ul[aria-label="Treatment programmes, active first"]')
      expect([...list.querySelectorAll('li')].map((li) => li.textContent.includes('Ceftriaxone'))).toEqual([true, false])
      await click(q('button[aria-label="Open the programme Ceftriaxone injection"]'))
      expect(hasText('Sessions (5)')).toBe(true)
      await click(button('Back to programmes'))
      await click(buttonStarting('Schedule a follow-up'))
      await advance(0)
      await select('schedule-fu-programme', 'p1')
      await click(button('In 2 weeks'))
      await typeInto(document.getElementById('schedule-fu-reason'), 'Review after the course')
      await click(button('Schedule'))
      expect(followUps.schedule).toHaveBeenCalledWith(expect.any(String), 'c1', expect.objectContaining({ programme_id: 'p1' }))
    })

    it('the programme page lists the programme’s own follow-ups, open first, and schedules one already part of it', async () => {
      const treatments = fakeTreatments({ patients: [ADA], staff: STAFF, rows: [course({ condition: 'Pneumonia' })] })
      const followUps = fakeFollowUps({ patients: [ADA], rows: [
        { id: 'f1', client_id: 'c1', status: 'attended', due_date: '2026-12-05', reason: 'Chest check', programme_id: 'p1', outcome: 'Improving' },
        { id: 'f2', client_id: 'c1', status: 'scheduled', due_date: '2026-12-16', reason: 'Review after the course', programme_id: 'p1' },
        { id: 'f3', client_id: 'c1', status: 'scheduled', due_date: '2026-12-15', reason: 'BP check', programme_id: null },
      ] })
      await renderAt('/dashboard/consultation/treatments?programme=p1', { treatments, followUps, patients: fakePatients({ patients: [ADA] }), repository: fakeConsultations() })
      expect(followUps.listForPatient).toHaveBeenCalledWith('c1', 'biz')
      const list = () => q('ul[aria-label="Follow-ups of the programme Ceftriaxone injection, open first"]')
      expect(hasText('Follow-ups (2)')).toBe(true)
      expect([...list().querySelectorAll('li')].map((li) => li.textContent.includes('Review after the course'))).toEqual([true, false])
      expect(list().textContent).toContain('Improving')
      expect(list().textContent).not.toContain('BP check')
      // Scheduled from the programme: linked to it, with its condition, without choosing it again.
      await click(q('button[aria-label="Schedule a follow-up as part of the programme Ceftriaxone injection"]'))
      expect(document.getElementById('schedule-fu-reason').value).toBe('Ceftriaxone injection')
      await click(button('In 2 weeks'))
      await click(button('Schedule'))
      expect(followUps.schedule).toHaveBeenCalledWith(expect.any(String), 'c1', expect.objectContaining({ programme_id: 'p1', condition: 'Pneumonia', reason: 'Ceftriaxone injection' }))
      expect(hasText('Follow-ups (3)')).toBe(true)
    })

    it('says when the programme’s follow-ups cannot be loaded, keeps the programme usable, and loads them on retry', async () => {
      const treatments = fakeTreatments({ patients: [ADA], staff: STAFF, rows: [course()] })
      const followUps = fakeFollowUps({ patients: [ADA], rows: [{ id: 'f2', client_id: 'c1', status: 'scheduled', due_date: '2026-12-16', reason: 'Review after the course', programme_id: 'p1' }] })
      followUps.listForPatient.mockRejectedValueOnce(new Error('Failed to fetch'))
      await renderAt('/dashboard/consultation/treatments?programme=p1', { treatments, followUps, patients: fakePatients({ patients: [ADA] }), repository: fakeConsultations() })
      expect(hasText('The follow-ups could not be loaded.')).toBe(true)
      expect(hasText('Sessions (5)')).toBe(true)
      await click(button('Try again') || buttonStarting('Retry'))
      expect(hasText('Follow-ups (1)')).toBe(true)
    })

    it('on the patient record, a follow-up scheduled from a programme also appears in the Follow-ups card', async () => {
      const treatments = fakeTreatments({ patients: [ADA], staff: STAFF, rows: [course()] })
      const followUps = fakeFollowUps({ patients: [ADA] })
      await renderAt('/dashboard/consultation/patients?patient=c1', { repository: fakeConsultations(), patients: fakePatients({ patients: [ADA] }), treatments, followUps })
      expect(hasText('No follow-ups yet')).toBe(true)
      await click(q('button[aria-label="Open the programme Ceftriaxone injection"]'))
      expect(hasText('No follow-up is part of this programme.')).toBe(true)
      await click(q('button[aria-label="Schedule a follow-up as part of the programme Ceftriaxone injection"]'))
      await click(button('In 2 weeks'))
      await click(button('Schedule'))
      await advance(0)
      expect(q('ul[aria-label="Scheduled follow-ups"]').textContent).toContain('Ceftriaxone injection')
      expect(hasText('No follow-ups yet')).toBe(false)
    })
  })

  describe('Medication Management', () => {
    beforeEach(() => { vi.setSystemTime(new Date('2026-12-12T10:00:00Z')) })
    const select = async (id, value) => {
      const el = document.getElementById(id)
      await act(async () => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })) })
    }
    const amlo = (over = {}) => ({ id: 'm1', client_id: 'c1', drug_name: 'Amlodipine', strength: '5 mg', dose: '1 tablet', frequency: 'Once daily', route: 'Oral',
      indication: 'Hypertension', start_date: '2026-11-01', source: 'reported', changes: [{ id: 'm1-c1', action: 'started', revision: 1, effective_date: '2026-11-01', author_name: 'Pharm. Ade', created_at: '2026-11-01T09:00:00Z' }], ...over })
    const page = (props) => renderAt('/dashboard/consultation/medications?patient=c1', { patients: fakePatients({ patients: [ADA] }), repository: fakeConsultations(), ...props })

    it('adds a medicine to the patient’s list, refusing it without the medicine or a future start, and keeps it in the database', async () => {
      const medications = fakeMedications({ patients: [ADA] })
      const showToast = vi.fn()
      await page({ medications, showToast })
      expect(hasText('Medications: Ada Obi')).toBe(true)
      expect(hasText('No current medicines')).toBe(true)
      expect(hasText('No medication records')).toBe(true)
      await click(buttonStarting('Add a medicine'))
      await typeInto(document.getElementById('med-start'), '2026-12-13')
      await click(button('Add medicine'))
      expect(hasText('Enter the medicine.')).toBe(true)
      expect(hasText('The start date cannot be in the future.')).toBe(true)
      expect(medications.start).not.toHaveBeenCalled()
      await typeInto(document.getElementById('med-drug'), 'Amlodipine')
      await typeInto(document.getElementById('med-strength'), '5 mg')
      await typeInto(document.getElementById('med-frequency'), 'Once daily')
      await typeInto(document.getElementById('med-start'), '2026-12-01')
      await click(button('Prescription'))
      // The connection drops: the form says so and keeps what was entered; the retry is the same save (same id).
      medications.start.mockRejectedValueOnce(new Error('Failed to fetch'))
      await click(button('Add medicine'))
      expect(hasText('The medication record could not be saved. Check your connection and try again.')).toBe(true)
      expect(document.getElementById('med-drug').value).toBe('Amlodipine')
      await click(button('Add medicine'))
      expect(medications.start.mock.calls[1][0]).toBe(medications.start.mock.calls[0][0])
      expect(medications.start).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f-]{36}$/), 'c1',
        { drug_name: 'Amlodipine', strength: '5 mg', frequency: 'Once daily', start_date: '2026-12-01', source: 'prescription' })
      expect(showToast).toHaveBeenCalledWith('Medicine added.', { type: 'success' })
      expect(medications.db.medications).toHaveLength(1)
      expect(q('section[aria-label="Current medicines"]').textContent).toContain('Amlodipine 5 mg · Once daily')
      expect(hasText('Current medicines (1)')).toBe(true)
    })

    it('offers a signed consultation’s medicines once, prefilled and linked to the row', async () => {
      const repository = fakeConsultations({ rows: [{ id: 'k1', client_id: 'c1', status: 'signed', consultation_date: '2026-12-10',
        data: { med_review: { rows: [{ id: 7, drug: 'Metformin', dose: '500 mg', frequency: 'Twice daily' }] } } },
      { id: 'k2', client_id: 'c1', status: 'draft', data: { med_review: { rows: [{ id: 1, drug: 'Ibuprofen' }] } } }] })
      const medications = fakeMedications({ patients: [ADA] })
      await page({ medications, repository })
      const offered = q('section[aria-label="Medicines in consultations, not on the list"]')
      expect(offered.textContent).toContain('Metformin · 500 mg · Twice daily')
      expect(offered.textContent).not.toContain('Ibuprofen')
      await click(q('button[aria-label="Add Metformin to the list"]'))
      expect(document.getElementById('med-drug').value).toBe('Metformin')
      expect(document.getElementById('med-start').value).toBe('2026-12-10')
      expect(hasText('From the consultation of 2026-12-10')).toBe(true)
      await click(button('Add medicine'))
      expect(medications.start.mock.calls[0][2]).toMatchObject({ drug_name: 'Metformin', source: 'consultation', consultation_id: 'k1', consultation_row_id: '7' })
      expect(q('section[aria-label="Medicines in consultations, not on the list"]')).toBeNull()
    })

    it('modifies with the reason and only what changed, keeps the history, and says when someone else changed it first', async () => {
      const medications = fakeMedications({ patients: [ADA], medications: [amlo()] })
      await page({ medications })
      await click(q('button[aria-label="Modify Amlodipine"]'))
      await click(button('Save change'))
      expect(hasText('Change at least one detail.')).toBe(true)
      expect(hasText('Give the reason for the change.')).toBe(true)
      await typeInto(document.getElementById('med-mod-strength'), '10 mg')
      await typeInto(document.getElementById('med-change-reason'), 'BP not controlled')
      // Someone else changed it after this page loaded.
      medications.db.medications[0].revision = 2
      await click(button('Save change'))
      expect(hasText('This medicine was changed by someone else since you opened it.')).toBe(true)
      medications.db.medications[0].revision = 1
      await click(button('Save change'))
      expect(medications.change).toHaveBeenLastCalledWith('m1', 1, 'modify', { strength: '10 mg', effective_date: '2026-12-12' }, 'BP not controlled')
      expect(hasText('Amlodipine 10 mg · 1 tablet')).toBe(true)
      expect(hasText('changed 1 time')).toBe(true)
      await click(q('button[aria-label="History of Amlodipine"]'))
      const history = q('ol[aria-label="History of Amlodipine"]').textContent
      expect(history).toContain('Started')
      expect(history).toContain('Strength: 5 mg → 10 mg (BP not controlled)')
    })

    it('stops a medicine with the reason, moving it to previous medicines with no further changes', async () => {
      const medications = fakeMedications({ patients: [ADA], medications: [amlo()] })
      const showToast = vi.fn()
      await page({ medications, showToast })
      await click(q('button[aria-label="Stop Amlodipine"]'))
      await typeInto(document.getElementById('med-stop-date'), '2026-10-01')
      await click(button('Stop medicine'))
      expect(hasText('Choose a date from the start of the medicine up to today.')).toBe(true)
      expect(hasText('Give the reason it was stopped.')).toBe(true)
      await typeInto(document.getElementById('med-stop-date'), '2026-12-11')
      await typeInto(document.getElementById('med-change-reason'), 'Ankle swelling')
      await click(button('Stop medicine'))
      expect(medications.change).toHaveBeenCalledWith('m1', 1, 'stop', { stop_date: '2026-12-11' }, 'Ankle swelling')
      expect(showToast).toHaveBeenCalledWith('Medicine stopped.', { type: 'success' })
      expect(hasText('No current medicines')).toBe(true)
      const previous = q('section[aria-label="Previous medicines"]').textContent
      expect(previous).toContain('stopped: Ankle swelling')
      expect(q('button[aria-label="Modify Amlodipine"]')).toBeNull()
      expect(q('button[aria-label="Stop Amlodipine"]')).toBeNull()
    })

    it('records a reconciliation, needing the sources and a note for each discrepancy', async () => {
      const medications = fakeMedications({ patients: [ADA], medications: [amlo(), amlo({ id: 'm2', drug_name: 'Simvastatin', strength: '20 mg', dose: '', frequency: 'At night', route: '', changes: [] })] })
      await page({ medications })
      await click(buttonStarting('Reconciliation'))
      expect(hasText('Medication reconciliation: Ada Obi')).toBe(true)
      await click(all('[role="dialog"] li').find((li) => li.textContent.startsWith('Simvastatin')).querySelector('button'))
      await click(all('[role="dialog"] li').find((li) => li.textContent.startsWith('Amlodipine')).querySelectorAll('button')[1])
      await click(button('Save record'))
      expect(hasText('Choose the sources checked.')).toBe(true)
      expect(hasText('Describe the discrepancy.')).toBe(true)
      expect(hasText('Write the outcome of the reconciliation.')).toBe(true)
      await click(button('Patient'))
      await click(button('Prescription'))
      await typeInto(q('[role="dialog"] input[id^="rec-note-"]'), 'Takes it at night')
      await typeInto(document.getElementById('entry-summary'), 'List matches apart from timing')
      await click(button('Save record'))
      const [, clientId, kind, details] = medications.record.mock.calls[0]
      expect([clientId, kind]).toEqual(['c1', 'reconciliation'])
      expect(details).toEqual({ summary: 'List matches apart from timing', entry_date: '2026-12-12', sources: ['patient', 'prescription'],
        items: [{ medication_id: 'm2', status: 'confirmed' }, { medication_id: 'm1', status: 'discrepancy', note: 'Takes it at night' }] })
      expect(hasText('2 medicines checked · 1 discrepancy')).toBe(true)
      expect(hasText('Discrepancy, Amlodipine: Takes it at night')).toBe(true)
    })

    it('records an adverse reaction against a medicine, linking a Pharmacovigilance report, and shows it with the allergies', async () => {
      const medications = fakeMedications({ patients: [ADA], medications: [amlo()], adrReports: [{ report_id: 'r1', report_number: 'ADR-0007', status: 'submitted', created_at: '2026-12-11T10:00:00Z' }] })
      await page({ medications })
      await click(buttonStarting('Adverse reaction'))
      await click(button('Save record'))
      expect(hasText('Choose the suspected medicine, or name it.')).toBe(true)
      await click(button('Amlodipine 5 mg · 1 tablet · Once daily · Oral'))
      await typeInto(document.getElementById('adr-reaction'), 'Ankle swelling')
      await select('adr-severity', 'moderate')
      await select('adr-action', 'stopped')
      await select('adr-report', 'r1')
      await typeInto(document.getElementById('entry-summary'), 'Swelling of both ankles after two weeks')
      await click(button('Save record'))
      expect(medications.record.mock.calls[0][3]).toEqual({ summary: 'Swelling of both ankles after two weeks', entry_date: '2026-12-12', medication_ids: ['m1'],
        reaction: 'Ankle swelling', severity: 'moderate', action: 'stopped', adr_report_id: 'r1' })
      expect(q('section[aria-label="Adverse drug reactions"]').textContent).toContain('Ankle swelling · Moderate · Amlodipine')
      expect(q('section[aria-label="Adverse drug reactions"]').textContent).toContain('reported to Pharmacovigilance')
    })

    it('a drug-related problem stays open until its outcome is recorded, once, and a note can follow', async () => {
      const medications = fakeMedications({ patients: [ADA], medications: [amlo()] })
      await page({ medications })
      await click(buttonStarting('Drug-related problem'))
      await select('drp-category', 'safety')
      await typeInto(document.getElementById('entry-summary'), 'Dose too high for age')
      await click(button('Save record'))
      expect(medications.record.mock.calls[0][2]).toBe('drp')
      expect(hasText('Open')).toBe(true)
      await click(button('Record outcome'))
      await click(button('Save outcome'))
      expect(hasText('Choose the outcome.')).toBe(true)
      await select('outcome', 'resolved')
      await typeInto(document.getElementById('outcome-detail'), 'Prescriber reduced the dose')
      await click(button('Save outcome'))
      expect(medications.close).toHaveBeenCalledWith(medications.db.entries[0].id, 'resolved', 'Prescriber reduced the dose')
      expect(hasText('Outcome: Prescriber reduced the dose')).toBe(true)
      expect(button('Record outcome')).toBeUndefined()
      await click(button('Add note'))
      await click(button('Correction'))
      await typeInto(document.getElementById('med-note-body'), 'Problem was the frequency')
      await click(lastButton('Add note'))
      expect(hasText('Give the reason for the correction.')).toBe(true)
      await typeInto(document.getElementById('med-note-reason'), 'Wrong detail entered')
      await click(lastButton('Add note'))
      expect(medications.addNote).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f-]{36}$/), medications.db.entries[0].id, 'correction', 'Problem was the frequency', 'Wrong detail entered')
      expect(hasText('Correction: Problem was the frequency (reason: Wrong detail entered)')).toBe(true)
    })

    it('the tab lists the problems and interventions waiting for an outcome, and records one there', async () => {
      const medications = fakeMedications({ patients: [ADA], entries: [{ id: 'e1', client_id: 'c1', kind: 'intervention', summary: 'Advised dose reduction', details: { type: 'dose_change', recipient: 'prescriber' } }] })
      const showToast = vi.fn()
      await renderAt('/dashboard/consultation/medications', { medications, patients: fakePatients({ patients: [ADA] }), showToast })
      const list = q('ul[aria-label="Problems and interventions waiting for an outcome, oldest first"]')
      expect(list.textContent).toContain('Ada Obi')
      expect(list.textContent).toContain('Pharmacist intervention')
      await click(q('button[aria-label="Record the outcome for Ada Obi"]'))
      await select('outcome', 'accepted')
      await click(button('Save outcome'))
      expect(medications.close).toHaveBeenCalledWith('e1', 'accepted', '')
      expect(showToast).toHaveBeenCalledWith('Outcome recorded.', { type: 'success' })
      expect(hasText('Nothing waiting')).toBe(true)
    })

    it('says when the medicines or the patient cannot be loaded, loads them on retry, and a merged patient is not found', async () => {
      const medications = fakeMedications({ patients: [ADA] })
      medications.listForPatient.mockRejectedValueOnce(new Error('Failed to fetch'))
      await page({ medications })
      expect(hasText('The medicines could not be loaded.')).toBe(true)
      await click(button('Try again') || buttonStarting('Retry'))
      expect(hasText('No current medicines')).toBe(true)
      await act(async () => root.unmount())
      host.remove()
      await page({ medications, patients: fakePatients({ patients: [{ ...ADA, merged_into_client_id: 'c9' }] }) })
      expect(hasText('Patient not found')).toBe(true)
      await act(async () => root.unmount())
      host.remove()
      const patients = fakePatients({ patients: [ADA] })
      patients.getPatient.mockRejectedValueOnce(new Error('Failed to fetch'))
      await page({ medications, patients })
      expect(hasText('The patient could not be loaded.')).toBe(true)
      await click(button('Try again') || buttonStarting('Retry'))
      expect(hasText('Medications: Ada Obi')).toBe(true)
    })

    it('the patient record shows the medicines in place', async () => {
      const medications = fakeMedications({ patients: [ADA], medications: [amlo()] })
      await renderAt('/dashboard/consultation/patients?patient=c1', { repository: fakeConsultations(), patients: fakePatients({ patients: [ADA] }), medications })
      expect(q('section[aria-label="Current medicines"]').textContent).toContain('Amlodipine 5 mg')
      expect(q('button[aria-label="Stop Amlodipine"]')).not.toBeNull()
    })
  })

  describe('Chronic Disease Management', () => {
    beforeEach(() => { vi.setSystemTime(new Date('2026-12-14T10:00:00Z')) })
    const select = async (id, value) => {
      const el = document.getElementById(id)
      if (!el) throw new Error('select not found: ' + id)
      await act(async () => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })) })
    }
    const htn = (over = {}) => ({ id: 'k1', client_id: 'c1', condition: 'hypertension', diagnosed_date: '2024-03-01', review_interval_days: 30,
      next_review_date: '2027-01-13', targets: { bp_systolic_max: 140, bp_diastolic_max: 90 }, monitoring: 'BP at every visit', goals: 'Below 140/90', ...over })
    const page = (props) => renderAt('/dashboard/consultation/chronic?patient=c1', { patients: fakePatients({ patients: [ADA] }), repository: fakeConsultations(), ...props })

    it('adds a condition with its baseline readings and plan, refusing what the database would refuse, and keeps it in the database', async () => {
      const vitals = fakeVitals()
      const chronic = fakeChronic({ patients: [ADA], vitals })
      const showToast = vi.fn()
      await page({ chronic, vitals, showToast })
      expect(hasText('Chronic care: Ada Obi')).toBe(true)
      expect(hasText('No chronic conditions')).toBe(true)
      await click(buttonStarting('Add a chronic condition'))
      await click(button('Add condition'))
      expect(hasText('Choose the condition.')).toBe(true)
      expect(chronic.record).not.toHaveBeenCalled()
      await select('chronic-condition', 'hypertension')
      await typeInto(document.getElementById('chronic-baseline-bp_systolic'), '162')
      await typeInto(document.getElementById('chronic-baseline-bp_diastolic'), '98')
      await typeInto(document.getElementById('chronic-plan-bp_systolic_max'), '140')
      await click(button('Add condition'))
      expect(hasText('Give both the systolic and the diastolic target.')).toBe(true)
      expect(chronic.record).not.toHaveBeenCalled()
      await typeInto(document.getElementById('chronic-plan-bp_diastolic_max'), '90')
      await typeInto(document.getElementById('chronic-baseline'), 'On amlodipine since diagnosis')
      await select('chronic-plan-interval', '90')
      // The connection drops: the form says so and keeps what was entered; the retry is the same save (same ids).
      chronic.record.mockRejectedValueOnce(new Error('Failed to fetch'))
      await click(button('Add condition'))
      expect(hasText('The chronic care record could not be saved. Check your connection and try again.')).toBe(true)
      await click(button('Add condition'))
      const [first, second] = chronic.record.mock.calls
      expect(second[0]).toBe(first[0])
      expect(second[2].vital_session_id).toBe(first[2].vital_session_id)
      expect(second[2]).toMatchObject({ condition: 'hypertension', review_interval_days: 90, baseline_notes: 'On amlodipine since diagnosis',
        targets: { bp_systolic_max: 140, bp_diastolic_max: 90 }, readings: [{ measure: 'blood_pressure' }], vital_session_id: expect.stringMatching(/^[0-9a-f-]{36}$/) })
      expect(showToast).toHaveBeenCalledWith('Condition added.', { type: 'success' })
      expect(chronic.db.conditions).toHaveLength(1)
      expect(vitals.db.sessions).toHaveLength(1)
      const card = q('section[aria-label="Chronic conditions"]').textContent
      expect(card).toContain('Hypertension')
      expect(card).toContain('Blood pressure below 140/90 mmHg')
      expect(card).toContain('every 3 months reviews')
      expect(q('[aria-label="Latest readings for Hypertension"]').textContent).toContain('162/98 mmHg · Above target')
      // A second open record of the same condition is refused here, as in the database.
      await click(buttonStarting('Add a chronic condition'))
      await select('chronic-condition', 'hypertension')
      await click(button('Add condition'))
      expect(hasText('This condition is already on the patient’s list.')).toBe(true)
      expect(chronic.record).toHaveBeenCalledTimes(2)
    })

    it('records a review with readings, adherence, counselling, a linked medication record and a referral, and the condition follows it', async () => {
      const vitals = fakeVitals()
      const chronic = fakeChronic({ patients: [ADA], vitals, conditions: [htn()] })
      const medications = fakeMedications({ patients: [ADA], entries: [{ id: 'e1', client_id: 'c1', kind: 'adherence', summary: 'Misses evening doses', entry_date: '2026-12-10' }] })
      await page({ chronic, vitals, medications })
      await click(q('button[aria-label="Record a review of Hypertension"]'))
      await click(button('Save review'))
      expect(hasText('Choose how well the condition is controlled.')).toBe(true)
      await select('review-control', 'partly')
      await click(button('Sometimes Misses'))
      await typeInto(document.getElementById('review-bp_systolic'), '148')
      await typeInto(document.getElementById('review-bp_diastolic'), '92')
      await typeInto(document.getElementById('review-education'), 'Explained why doses matter')
      await typeInto(document.getElementById('review-referral-to'), 'Dr Okafor')
      await click(button('Save review'))
      expect(hasText('Give the reason for the referral.')).toBe(true)
      expect(chronic.review).not.toHaveBeenCalled()
      await typeInto(document.getElementById('review-referral-reason'), 'Above target for three months')
      await click(buttonStarting('Adherence assessment, '))
      await click(button('Save review'))
      expect(chronic.review).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f-]{36}$/), 'k1', expect.objectContaining({
        control: 'partly', adherence: 'Sometimes Misses', review_date: '2026-12-14', education: 'Explained why doses matter', medication_entry_ids: ['e1'],
        referral_to: 'Dr Okafor', referral_reason: 'Above target for three months', readings: [expect.objectContaining({ measure: 'blood_pressure' })] }))
      const card = q('section[aria-label="Chronic conditions"]').textContent
      expect(card).toContain('Partly controlled')
      expect(card).toContain('last reviewed')
      expect(q('[aria-label="Latest readings for Hypertension"]').textContent).toContain('148/92 mmHg · Above target')
      await click(q('button[aria-label="Show the details of Hypertension"]'))
      // The condition's own targets are drawn on its chart, in place of the general 140/90 lines.
      const chart = q('section[aria-label="Blood pressure trend"]').textContent
      expect(chart).toContain('Target 140')
      expect(chart).toContain('Target 90')
      expect(chart).not.toContain('High systolic 140')
      expect(hasText('Linked: Adherence assessment of')).toBe(true)
      expect(hasText('Referred to: Dr Okafor: Above target for three months')).toBe(true)
      await click(q('button[aria-label^="Add a note to the review of"]'))
      await typeInto(document.getElementById('chronic-note-body'), 'Daughter will remind her')
      await click(lastButton('Add note'))
      expect(chronic.addNote).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f-]{36}$/), chronic.db.conditions[0].reviews[0].id, 'addendum', 'Daughter will remind her', '')
      expect(hasText('Addendum: Daughter will remind her')).toBe(true)
    })

    it('changes the plan with the reason and only what changed, says when someone else changed it first, and keeps the history', async () => {
      const chronic = fakeChronic({ patients: [ADA], conditions: [htn()] })
      await page({ chronic })
      await click(q('button[aria-label="Show the details of Hypertension"]'))
      await click(q('button[aria-label="Change the plan of Hypertension"]'))
      await click(button('Save change'))
      expect(hasText('Give the reason for the change.')).toBe(true)
      await select('plan-interval', '14')
      await typeInto(document.getElementById('plan-reason'), 'Not at target')
      chronic.db.conditions[0].revision = 2
      await click(button('Save change'))
      expect(hasText('This condition was changed by someone else since you opened it.')).toBe(true)
      chronic.db.conditions[0].revision = 1
      await click(button('Save change'))
      expect(chronic.change).toHaveBeenLastCalledWith('k1', 1, 'plan', { review_interval_days: 14 }, 'Not at target')
      expect(q('ol[aria-label="History of Hypertension"]').textContent).toContain('Review: monthly → every 2 weeks (Not at target)')
    })

    it('resolves a condition with the reason; a resolved condition takes no reviews or plan changes', async () => {
      const chronic = fakeChronic({ patients: [ADA], conditions: [htn()] })
      await page({ chronic })
      await click(q('button[aria-label="Show the details of Hypertension"]'))
      await click(q('button[aria-label="Change the status of Hypertension"]'))
      await select('status-new', 'resolved')
      await click(button('Save status'))
      expect(hasText('Give the reason for the change.')).toBe(true)
      await typeInto(document.getElementById('status-reason'), 'Normal off treatment for a year')
      await click(button('Save status'))
      expect(chronic.change).toHaveBeenCalledWith('k1', 1, 'status', { status: 'resolved' }, 'Normal off treatment for a year')
      expect(hasText('No chronic conditions')).toBe(true)
      expect(q('section[aria-label="Resolved conditions"]').textContent).toContain('Hypertension')
      expect(q('button[aria-label="Record a review of Hypertension"]')).toBeNull()
      expect(q('button[aria-label="Change the plan of Hypertension"]')).toBeNull()
    })

    it('opens on the reviews overdue or due soon across patients, and opens the condition from there', async () => {
      const chronic = fakeChronic({ patients: [ADA], conditions: [htn({ next_review_date: '2026-12-01' }),
        htn({ id: 'k2', condition: 'diabetes', next_review_date: '2026-12-20', targets: {} }), htn({ id: 'k3', condition: 'asthma', next_review_date: '2027-03-01' })] })
      await renderAt('/dashboard/consultation/chronic', { chronic, patients: fakePatients({ patients: [ADA] }) })
      expect(chronic.listDue).toHaveBeenCalledWith('biz', '2026-12-28')
      const list = q('ul[aria-label="Chronic care reviews due, overdue first"]').textContent
      expect(list.indexOf('Hypertension')).toBeLessThan(list.indexOf('Diabetes'))
      expect(list).toContain('Overdue since')
      expect(list).not.toContain('Asthma')
      await click(q('button[aria-label="Open Diabetes of Ada Obi"]'))
      expect(h.location.search).toBe('?patient=c1&condition=k2')
      expect(q('button[aria-label="Hide the details of Diabetes"]')).not.toBeNull()
      expect(hasText('Care plan')).toBe(true)
    })

    it('the condition’s page lists the medicines, follow-ups and programmes for it, and opens a programme', async () => {
      const chronic = fakeChronic({ patients: [ADA], conditions: [htn()] })
      const medications = fakeMedications({ patients: [ADA], medications: [
        { id: 'm1', client_id: 'c1', drug_name: 'Amlodipine', strength: '5 mg', frequency: 'Once daily', indication: 'High blood pressure', start_date: '2026-11-01', status: 'active', changes: [] },
        { id: 'm2', client_id: 'c1', drug_name: 'Metformin', strength: '500 mg', indication: 'Diabetes', start_date: '2026-11-01', status: 'active', changes: [] },
      ] })
      const followUps = fakeFollowUps({ patients: [ADA], rows: [
        { id: 'f1', client_id: 'c1', status: 'scheduled', due_date: '2026-12-20', reason: 'BP check', condition: '' },
        { id: 'f2', client_id: 'c1', status: 'scheduled', due_date: '2026-12-21', reason: 'Sugar check', condition: 'Diabetes' },
      ] })
      const treatments = fakeTreatments({ patients: [ADA], rows: [
        { id: 'p1', client_id: 'c1', title: 'Home BP monitoring', condition: 'HTN', schedule: 'manual', start_date: '2026-12-01', total_sessions: 4, sessions: [] },
        { id: 'p2', client_id: 'c1', title: 'Insulin start', condition: 'Diabetes', schedule: 'manual', start_date: '2026-12-01', total_sessions: 2, sessions: [] },
      ] })
      await page({ chronic, medications, followUps, treatments })
      await click(q('button[aria-label="Show the details of Hypertension"]'))
      const linked = q('section[aria-label="Records linked to Hypertension"]')
      expect(linked.textContent).toContain('Medicines (1)')
      expect(q('ul[aria-label="Medicines for Hypertension"]').textContent).toContain('Amlodipine 5 mg')
      expect(linked.textContent).not.toContain('Metformin')
      expect(q('ul[aria-label="Follow-ups for Hypertension, open first"]').textContent).toContain('BP check')
      expect(linked.textContent).not.toContain('Sugar check')
      expect(q('ul[aria-label="Treatment programmes for Hypertension"]').textContent).toContain('0 of 4 sessions done')
      expect(linked.textContent).not.toContain('Insulin start')
      await click(q('button[aria-label="Open the programme Home BP monitoring"]'))
      expect(h.location.pathname).toBe('/dashboard/consultation/treatments')
      expect(h.location.search).toBe('?programme=p1')
    })

    it('says when the linked records cannot be loaded, keeps the condition usable, and loads them on retry', async () => {
      const chronic = fakeChronic({ patients: [ADA], conditions: [htn()] })
      const followUps = fakeFollowUps({ patients: [ADA], rows: [{ id: 'f1', client_id: 'c1', status: 'scheduled', due_date: '2026-12-20', reason: 'BP check', condition: 'Hypertension' }] })
      followUps.listForPatient.mockRejectedValueOnce(new Error('Failed to fetch'))
      await page({ chronic, followUps })
      await click(q('button[aria-label="Show the details of Hypertension"]'))
      expect(hasText('The medicines, follow-ups and programmes could not be loaded.')).toBe(true)
      expect(hasText('Care plan')).toBe(true)
      expect(button('Record review')).toBeTruthy()
      const section = q('section[aria-label="Records linked to Hypertension"]')
      await click([...section.querySelectorAll('button')].find((b) => /Try again|Retry/.test(b.textContent)))
      expect(q('ul[aria-label="Follow-ups for Hypertension, open first"]').textContent).toContain('BP check')
    })

    it('says when the conditions, the readings or the reviews due cannot be loaded, and loads them on retry', async () => {
      const vitals = fakeVitals()
      const chronic = fakeChronic({ patients: [ADA], conditions: [htn()] })
      chronic.listForPatient.mockRejectedValueOnce(new Error('Failed to fetch'))
      vitals.listForPatient.mockRejectedValueOnce(new Error('Failed to fetch'))
      await page({ chronic, vitals })
      expect(hasText('The chronic conditions could not be loaded.')).toBe(true)
      await click(button('Try again') || buttonStarting('Retry'))
      expect(hasText('Hypertension')).toBe(true)
      await click(q('button[aria-label="Show the details of Hypertension"]'))
      expect(hasText('The readings could not be loaded.')).toBe(true)
      await click(button('Try again') || buttonStarting('Retry'))
      expect(hasText('No readings yet.')).toBe(true)
      await act(async () => root.unmount())
      host.remove()
      chronic.listDue.mockRejectedValueOnce(new Error('Failed to fetch'))
      await renderAt('/dashboard/consultation/chronic', { chronic, patients: fakePatients({ patients: [ADA] }) })
      expect(hasText('The reviews due could not be loaded.')).toBe(true)
      await click(button('Try again') || buttonStarting('Retry'))
      expect(hasText('No reviews due')).toBe(true)
    })

    it('the patient record shows the chronic conditions in place, and the profile’s conditions after one is added', async () => {
      const chronic = fakeChronic({ patients: [ADA] })
      const patients = fakePatients({ patients: [ADA] })
      await renderAt('/dashboard/consultation/patients?patient=c1', { repository: fakeConsultations(), patients, chronic })
      expect(hasText('Chronic care')).toBe(true)
      expect(hasText('No chronic conditions')).toBe(true)
      const before = patients.getProfile.mock.calls.length
      await click(buttonStarting('Add a chronic condition'))
      await select('chronic-condition', 'diabetes')
      await click(button('Add condition'))
      expect(chronic.record).toHaveBeenCalledTimes(1)
      expect(patients.getProfile.mock.calls.length).toBe(before + 1)
      expect(q('section[aria-label="Chronic conditions"]').textContent).toContain('Diabetes')
    })
  })

  describe('the patient record', () => {
    beforeEach(() => { vi.setSystemTime(new Date('2026-12-12T10:00:00Z')) })

    it('shows the latest readings and the follow-ups, and schedules one for that patient without searching', async () => {
      const vitals = fakeVitals({ sessions: [{ id: 's1', client_id: 'c1', measured_at: '2026-12-10T09:00:00Z', source: 'consultation', consultation_id: 'k1', readings: [{ id: 'r1', measure: 'blood_pressure', value: 128, value2: 84, unit: 'mmHg' }] }] })
      const followUps = fakeFollowUps({ patients: [ADA], rows: [{ id: 'f1', client_id: 'c1', due_date: '2026-12-20', status: 'scheduled', reason: 'Recheck BP' }, { id: 'f0', client_id: 'c1', due_date: '2026-11-01', status: 'missed', reason: 'First review', missed_at: '2026-11-02T10:00:00Z' }] })
      await renderAt('/dashboard/consultation/patients?patient=c1', { repository: fakeConsultations(), patients: fakePatients({ patients: [ADA] }), vitals, followUps })
      expect(hasText('128/84 mmHg')).toBe(true)
      expect(q('ul[aria-label="Scheduled follow-ups"]').textContent).toContain('Recheck BP')
      expect(hasText('First review')).toBe(false)
      await click(buttonStarting('Earlier follow-ups (1)'))
      expect(hasText('First review')).toBe(true)
      await click(buttonStarting('Schedule a follow-up'))
      expect(hasText('Schedule a follow-up: Ada Obi')).toBe(true)
      expect(q('input[placeholder^="Name, phone number"]')).toBeNull()
    })

    it('Record readings opens the form on the Vital Signs tab for that patient', async () => {
      await renderAt('/dashboard/consultation/patients?patient=c1', { repository: fakeConsultations(), patients: fakePatients({ patients: [ADA] }) })
      expect(hasText('No readings yet')).toBe(true)
      await click(buttonStarting('Record readings'))
      expect(h.location.pathname).toBe('/dashboard/consultation/vitals')
      expect(h.location.search).toBe('?patient=c1')
      expect(hasText('Record readings: Ada Obi')).toBe(true)
    })
  })

  describe('clinical reports', () => {
    beforeEach(() => { vi.setSystemTime(new Date('2026-12-12T10:00:00Z')) })
    const signed = draftRow({ id: 's1', status: 'signed', revision: 3, consultation_date: '2026-12-01', signed_by_name: 'Pharm. Ade', signed_at: '2026-12-01T10:00:00Z',
      data: completeData({ assessment: { problem: 'Missed doses', products: [] } }) })
    const sessions = [{ id: 'v1', client_id: 'c1', measured_at: '2026-12-10T09:00:00Z', source: 'standalone', recorded_by_name: 'Pharm. Ade', readings: [{ id: 'r1', measure: 'blood_pressure', value: 128, value2: 84, unit: 'mmHg' }] }]
    const profiles = { c1: { client_id: 'c1', patient_no: 'PT-00001', drug_allergies: 'Penicillin', medical_conditions: [] } }
    const setup = (over = {}) => ({
      repository: fakeConsultations({ rows: [signed] }), patients: fakePatients({ patients: [ADA], profiles }), vitals: fakeVitals({ sessions }),
      followUps: fakeFollowUps({ patients: [ADA] }), treatments: fakeTreatments({ patients: [ADA] }), medications: fakeMedications({ patients: [ADA] }),
      chronic: fakeChronic({ patients: [ADA] }), reports: fakeReports(), previewActions: fakePreviewActions(), staffName: 'Pharm. Ade', ...over,
    })
    const preview = () => q('iframe[title^="Preview of"]')

    it('prepares the whole record from the patient file, records it first, then records each save, print and share', async () => {
      const props = setup()
      await renderAt('/dashboard/consultation/patients?patient=c1', props)
      await click(buttonStarting('Clinical report'))
      expect(hasText('Clinical report: Ada Obi')).toBe(true)
      expect(all('input[name="report-section"]').every((c) => c.checked)).toBe(true)
      expect(props.reports.log).not.toHaveBeenCalled()
      await click(buttonStarting('Prepare report'))
      expect(props.reports.log).toHaveBeenCalledTimes(1)
      const [clientId, action, scope] = props.reports.log.mock.calls[0]
      expect([clientId, action]).toEqual(['c1', 'generated'])
      expect(scope).toMatchObject({ kind: 'patient', sections: ['profile', 'consultations', 'vitals', 'follow_ups', 'treatments', 'medications', 'chronic'] })
      expect(scope.from).toBeUndefined()
      expect(scope.records).toBeGreaterThan(0)
      const html = preview().getAttribute('srcdoc')
      expect(html).toContain('PT-00001')
      expect(html).toContain('Missed doses')
      expect(html).toContain('128/84')
      expect(html).toContain('Prepared by Pharm. Ade.')
      expect(html).not.toContain('<script')
      expect(preview().getAttribute('sandbox')).toBe('')
      await click(buttonStarting('Save PDF'))
      expect(props.previewActions.save).toHaveBeenCalledWith(expect.any(Blob), expect.stringMatching(/^clinical-report-pt-00001-2026-12-12\.pdf$/))
      expect(hasText('The PDF was saved to your device.')).toBe(true)
      await click(buttonStarting('Print'))
      await click(buttonStarting('Share'))
      expect(props.reports.log.mock.calls.map((c) => c[1])).toEqual(['generated', 'saved', 'printed', 'shared'])
      // Each step names the same report; the record count belongs to producing it.
      expect(props.reports.log.mock.calls.slice(1).map((c) => c[2])).toEqual(Array(3).fill({ kind: 'patient', sections: scope.sections }))
    })

    it('includes only the chosen parts and period, and refuses no parts or dates the wrong way round before reading anything', async () => {
      const props = setup()
      await renderAt('/dashboard/consultation/patients?patient=c1', props)
      await click(buttonStarting('Clinical report'))
      await click(button('Clear'))
      await click(buttonStarting('Prepare report'))
      expect(hasText('Choose at least one part')).toBe(true)
      expect(props.reports.log).not.toHaveBeenCalled()
      await click(q('input[name="report-section"][value="consultations"]'))
      await click(q('input[name="report-section"][value="vitals"]'))
      await click(q('input[name="report-period"][value="range"]'))
      await typeInto(document.getElementById('report-from'), '2026-12-05')
      await typeInto(document.getElementById('report-to'), '2026-11-01')
      const reads = props.repository.getPatientConsultations.mock.calls.length
      await click(buttonStarting('Prepare report'))
      expect(props.reports.log).not.toHaveBeenCalled()
      expect(props.repository.getPatientConsultations.mock.calls.length).toBe(reads)
      await typeInto(document.getElementById('report-from'), '2026-11-01')
      await typeInto(document.getElementById('report-to'), '2026-12-05')
      const cardReads = [props.followUps.listForPatient.mock.calls.length, props.chronic.listForPatient.mock.calls.length, props.treatments.listForPatient.mock.calls.length]
      await click(buttonStarting('Prepare report'))
      expect(props.reports.log).toHaveBeenCalledWith('c1', 'generated', { kind: 'patient', sections: ['consultations', 'vitals'], from: '2026-11-01', to: '2026-12-05', records: 1 })
      const html = preview().getAttribute('srcdoc')
      expect(html).toContain('Missed doses')
      expect(html).not.toContain('128/84')
      expect(html).toContain('Nothing recorded in this period.')
      // Only the chosen parts are read for the report (the patient file's own cards read theirs before it).
      expect([props.followUps.listForPatient.mock.calls.length, props.chronic.listForPatient.mock.calls.length, props.treatments.listForPatient.mock.calls.length]).toEqual(cardReads)
    })

    it('shows no report when its production could not be recorded, and says so', async () => {
      const props = setup({ reports: fakeReports({ fail: 'Supabase error (500): boom' }) })
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await renderAt('/dashboard/consultation/patients?patient=c1', props)
      await click(buttonStarting('Clinical report'))
      await click(buttonStarting('Prepare report'))
      expect(preview()).toBeNull()
      expect(props.previewActions.createPdf).not.toHaveBeenCalled()
      expect(all('[role="alert"]').some((a) => a.textContent.includes('The report could not be prepared'))).toBe(true)
      props.reports.state.fail = null
      await click(buttonStarting('Prepare report'))
      expect(preview()).not.toBeNull()
    })

    it('says a merged or missing patient was not found, recording nothing', async () => {
      const props = setup()
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await renderAt('/dashboard/consultation/patients?patient=c1', props)
      props.patients.getPatient.mockResolvedValue(null)
      await click(buttonStarting('Clinical report'))
      await click(buttonStarting('Prepare report'))
      expect(hasText('This patient was not found. They may have been merged into another record.')).toBe(true)
      expect(props.reports.log).not.toHaveBeenCalled()
    })

    it('the Reports tab finds a patient and prepares their report, which names the owner when the owner prepares it', async () => {
      // An owner has no staff record (no staffId): the report names the business's owner.
      const props = setup({ staffId: null, staffName: '', brand: { ...BRAND, owner_name: 'Pharm. Kemi Ade' } })
      await renderAt('/dashboard/consultation/reports', props)
      expect(hasText('Patient clinical report')).toBe(true)
      await typeInto(q('input[placeholder^="Name, phone number"]'), 'Ada')
      await advance(400)
      await click(q('button[aria-label^="Prepare the clinical report of Ada Obi"]'))
      await click(buttonStarting('Prepare report'))
      expect(props.reports.log).toHaveBeenCalledWith('c1', 'generated', expect.objectContaining({ kind: 'patient' }))
      expect(preview().getAttribute('srcdoc')).toContain('Clinical Report')
      expect(preview().getAttribute('srcdoc')).toContain('Prepared by Pharm. Kemi Ade.')
    })

    it('a signed consultation is recorded, then shown in full before Print, Save PDF or Share; Share says when the browser cannot', async () => {
      const props = setup({ previewActions: fakePreviewActions({ canShare: false }) })
      await renderAt('/dashboard/consultation/patients?patient=c1&consultation=s1', props)
      await click(buttonStarting('Print, save or share'))
      expect(props.reports.log).toHaveBeenCalledWith('c1', 'generated', { kind: 'consultation', sections: ['consultations'], consultation_id: 's1' })
      expect(preview().getAttribute('srcdoc')).toContain('Pharmacy Consultation Record')
      expect(props.previewActions.print).not.toHaveBeenCalled()
      expect(button('Share').disabled).toBe(true)
      expect(hasText('Sharing files is not available in this browser.')).toBe(true)
      await click(buttonStarting('Print'))
      expect(props.previewActions.print).toHaveBeenCalledTimes(1)
      expect(props.reports.log).toHaveBeenLastCalledWith('c1', 'printed', { kind: 'consultation', sections: ['consultations'], consultation_id: 's1' })
    })
  })
})
