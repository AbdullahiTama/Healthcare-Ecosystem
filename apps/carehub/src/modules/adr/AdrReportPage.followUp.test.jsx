// A submitted report is read only and grows by follow-up versions; a reaction's seriousness is never answered for the reporter.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const repo = vi.hoisted(() => ({}))
const pv = vi.hoisted(() => ({}))
const nav = vi.hoisted(() => vi.fn())
vi.mock('./repositories', async (orig) => ({ ...(await orig()), adrReportRepository: repo }))
vi.mock('./repositories/pharmacovigilance', () => ({ pvRepository: pv }))
vi.mock('react-router-dom', async (orig) => ({ ...(await orig()), useNavigate: () => nav }))
import AdrReportPage from './AdrReportPage'

let report, root, host
beforeEach(() => {
  nav.mockReset()
  report = { report_id: 'r1', report_number: 'ADR-2026-000001', business_id: 'b1', status: 'draft', module_type: 'community_pharmacy', created_at: '2026-12-28T00:00:00Z' }
  Object.assign(repo, {
    getReportWithDetails: vi.fn(async () => report), getReportEvents: vi.fn(async () => []), getProductRoutes: vi.fn(async () => []),
    getRouteDelivery: vi.fn(async () => ({ byRoute: {} })), getRouteCompanyNames: vi.fn(async () => ({})),
    addReaction: vi.fn(async (_r, x) => [{ ...x, reaction_id: 'x1' }]), createFollowUp: vi.fn(async () => [{ report_id: 'old' }]),
  })
  Object.assign(pv, {
    getFlags: vi.fn(async () => null), getRegulatoryStatus: vi.fn(async () => null), getCaseHistory: vi.fn(async () => null),
    supportsProductDetails: vi.fn(async () => false), startFollowUp: vi.fn(async () => ({ report_id: 'r2', noop: false })),
  })
})
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = '' })
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const button = (re) => [...document.querySelectorAll('button')].find((b) => re.test(b.textContent.trim()))
const click = async (re) => { await act(async () => button(re).click()); await settle() }
const field = (label) => { const l = [...document.querySelectorAll('label')].find((x) => x.textContent.trim().replace(/[ *]+$/, '') === label.replace(/[ *]+$/, '')); return l && document.getElementById(l.htmlFor) }
async function put(el, value) {
  const proto = { TEXTAREA: HTMLTextAreaElement, SELECT: HTMLSelectElement, INPUT: HTMLInputElement }[el.tagName].prototype
  await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })
}
const choose = (label, value) => put(field(label), value)
async function open() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => root.render(<MemoryRouter><AdrReportPage reportId="r1" /></MemoryRouter>)); await settle()
}

describe('ADR report page', () => {
  it('a submitted report stays read only after archiving, and a follow-up opens as its new version', async () => {
    Object.assign(report, { status: 'follow_up_required', gate_validated_at: '2026-12-28T01:00:00Z' })
    await open()
    expect(button(/^Add product$/)).toBeUndefined()
    await click(/^Add follow-up information$/)
    await click(/^Start follow-up$/)
    expect(pv.startFollowUp).toHaveBeenCalledWith('r1', 'additional_information', '')
    expect(nav).toHaveBeenCalledWith('/dashboard/adr-reports/r2/detail')
    expect(repo.createFollowUp).not.toHaveBeenCalled()
  })
  it('before the migration, a follow-up starts as it did', async () => {
    Object.assign(report, { status: 'submitted' })
    pv.startFollowUp.mockRejectedValue(new Error('Supabase error (404): Could not find the function public.start_adr_follow_up in the schema cache'))
    await open()
    await click(/^Add follow-up information$/); await click(/^Start follow-up$/)
    expect(repo.createFollowUp).toHaveBeenCalledTimes(1)
    expect(nav).toHaveBeenCalledWith('/dashboard/adr-reports/old/detail')
  })
  it('a draft offers no follow-up, and unanswered seriousness is not saved as "no"', async () => {
    await open()
    expect(button(/^Add follow-up information$/)).toBeUndefined()
    await click(/^Add reaction$/)
    const el = document.querySelector('[data-adr-field="reaction_description"]')
    const input = el.matches('input,textarea') ? el : el.querySelector('input,textarea')
    await act(async () => {
      Object.getOwnPropertyDescriptor(input.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value').set.call(input, 'Rash')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(/^Save reaction$/)
    expect(repo.addReaction).not.toHaveBeenCalled()
    await choose('Was it serious? *', 'yes')
    await click(/^Save reaction$/)
    expect(repo.addReaction).not.toHaveBeenCalled() // Yes with nothing picked would be six times "no"
    await choose('Was it serious? *', 'no')
    expect(document.querySelectorAll('fieldset input[type=checkbox]')).toHaveLength(0)
    await click(/^Save reaction$/)
    expect(repo.addReaction.mock.calls[0][1]).toMatchObject({ seriousness_death: false, seriousness_unknown: [] })
  })
  it('not sure is kept as unknown, never as no', async () => {
    await open()
    await click(/^Add reaction$/)
    await choose('Reaction description *', 'Rash'); await choose('Was it serious?', 'not_sure')
    await click(/^Save reaction$/)
    expect(repo.addReaction.mock.calls[0][1].seriousness_unknown).toHaveLength(6)
  })
})

describe('the fields of NAFDAC’s form', () => {
  const NEW = { patient_age_unit: null, patient_pregnant: null, patient_lactating: null, reaction_country: null, additional_comments: null, reporter_given_name: null, reporter_family_name: null, reporter_email_receipt: false }
  beforeEach(() => { repo.updateReport = vi.fn(async () => null) })

  it('without their columns the form neither shows nor saves them', async () => {
    await open()
    expect(field('Age unit')).toBeUndefined()
    expect(field('Name')).toBeTruthy()
    await click(/^Save Draft$/)
    for (const k of Object.keys(NEW)) expect(repo.updateReport.mock.calls[0][1]).not.toHaveProperty(k)
  })
  it('saves them as answered, and the whole name follows its parts', async () => {
    Object.assign(report, NEW, { reporter_name: 'Dr Ada Obi' })
    await open()
    expect(document.body.textContent).toContain('Saved as “Dr Ada Obi”')
    await choose('Given name', 'Ada'); await choose('Family name', 'Obi')
    await choose('Age at the time of the reaction', '6'); await choose('Age unit', 'month')
    await choose('Gender', 'female'); await choose('Pregnant', 'no')
    await choose('Country where the reaction started', 'NG'); await choose('Description', ' As told.\nSecond line ')
    await click(/^Save Draft$/)
    expect(repo.updateReport.mock.calls[0][1]).toMatchObject({ reporter_name: 'Ada Obi', reporter_given_name: 'Ada', reporter_family_name: 'Obi', patient_age: 6, patient_age_unit: 'month', patient_pregnant: false, patient_lactating: null, reaction_country: 'NG', case_narrative_summary: ' As told.\nSecond line ' })
  })
  it('a man is not asked about pregnancy, and an old answer is not kept', async () => {
    Object.assign(report, NEW, { patient_gender: 'male', patient_pregnant: true })
    await open()
    expect(field('Pregnant')).toBeUndefined()
    await click(/^Save Draft$/)
    expect(repo.updateReport.mock.calls[0][1].patient_pregnant).toBeNull()
  })
  it('another medicine is added with every detail and can be corrected', async () => {
    Object.assign(report, NEW)
    repo.addConcomitantMed = vi.fn(async (_r, x) => [{ ...x, med_id: 'm1' }]); repo.updateConcomitantMed = vi.fn(async () => null)
    await open()
    await click(/^Add medication$/)
    await choose('Medicine name', 'Agbo'); await choose('Duration of use', '3')
    await click(/^Save medication$/)
    expect(repo.addConcomitantMed).not.toHaveBeenCalled() // 3 of what?
    await choose('Duration of use: unit', 'day'); await choose('Route', 'Oral'); await choose('Action taken with this medicine', 'stopped')
    await click(/^Save medication$/)
    expect(repo.addConcomitantMed.mock.calls[0][1]).toMatchObject({ name: 'Agbo', duration_value: 3, duration_unit: 'day', route: 'Oral', action_taken: 'stopped', start_date: null })
    await click(/^Edit$/); await choose('Dose', 'One cup'); await click(/^Save medication$/)
    expect(repo.updateConcomitantMed).toHaveBeenCalledWith('m1', 'r1', expect.objectContaining({ dose: 'One cup' }))
  })
})
