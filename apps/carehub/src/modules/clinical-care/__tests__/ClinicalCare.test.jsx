// Clinical Care, as the pharmacist uses it: the sections, starting a consultation that saves itself, coming back to
// it after leaving or losing the connection, a version saved elsewhere, completing and signing (with and without a
// sale), discarding, and the patient's record with its history and addenda.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { memoryStorage } from '../../../test/memoryStorage.js'
import { fakeConsultations, fakePatients, completeData } from './fakes.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ saleCreate: vi.fn(), location: null }))
vi.mock('../../pos/repositories', () => ({ saleRepository: { create: h.saleCreate } }))

import ClinicalCare from '../ClinicalCare.jsx'
import { createDeviceBackup, backupScope } from '../services/deviceBackup'
import { emptyConsultation } from '../services/consultationForm'

const BRAND = { id: 'biz', name: 'Pharm Tama', business_type: 'pharmacy' }
const ADA = { id: 'c1', full_name: 'Ada Obi', phone: '08031112222', gender: 'Female', date_of_birth: '1990-02-01' }
const SCOPE = backupScope('biz', 'staff-1')
const FEE = { id: 'fee', name: 'Consultation Fee', price: 1500, cat: 'Services' }

let host, root, backup, storage
const q = (sel) => document.body.querySelector(sel)
const all = (sel) => [...document.body.querySelectorAll(sel)]
const button = (text) => all('button').find((b) => b.textContent.trim() === text)
const buttonStarting = (text) => all('button').find((b) => b.textContent.trim().startsWith(text))
const hasText = (t) => document.body.textContent.includes(t)
const advance = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
async function click(el) {
  if (!el) throw new Error('element not found')
  await act(async () => { el.click() })
  await advance(0)
}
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
  const pageProps = { brand: BRAND, products: [], staffName: 'Pharm. Ade', staffId: 'staff-1', showToast: vi.fn(), backup, ...props }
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

  it('shows its eight sections as tabs that arrow keys move between, and says what the planned ones will hold', async () => {
    await renderAt('/dashboard/consultation/patients', { repository: fakeConsultations(), patients: fakePatients() })
    const tabs = all('[role="tab"]')
    expect(tabs.map((t) => t.textContent)).toEqual(['Patient Records', 'New Consultation', 'Vital Signs Monitoring', 'Follow-ups and Appointments', 'Treatment and Procedures', 'Medication Management', 'Chronic Disease Management', 'Clinical Reports'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    expect(q('[role="tabpanel"]').getAttribute('aria-labelledby')).toBe('clinical-tab-patients')
    await act(async () => { q('[role="tablist"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    expect(h.location.pathname).toBe('/dashboard/consultation/new')
    await act(async () => { q('[role="tablist"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
    expect(h.location.pathname).toBe('/dashboard/consultation/reports')
    await click(all('[role="tab"]').find((t) => t.textContent === 'Vital Signs Monitoring'))
    expect(hasText('Coming in a later update.')).toBe(true)
    expect(hasText('Vital signs are recorded in each consultation')).toBe(true)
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
    await typeInto(document.getElementById("pharmacist's-assessment"), 'Tension headache')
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
    expect(document.getElementById("pharmacist's-assessment").value).toBe('typed while offline')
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
    expect(document.getElementById("pharmacist's-assessment").value).toBe('mine, older')
    await advance(3000)
    expect(repository.saveDraft).not.toHaveBeenCalled()
    expect(button('Complete and sign').disabled).toBe(true)
    await click(button('Load the saved version'))
    await advance(0)
    expect(document.getElementById("pharmacist's-assessment").value).toBe('from the other tab')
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
})
