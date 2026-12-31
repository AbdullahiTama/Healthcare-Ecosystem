import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const files = vi.hoisted(() => ({ downloadTextFile: vi.fn() }))
vi.mock('../exports', async (orig) => ({ ...(await orig()), ...files }))
import SubmissionRegister from './SubmissionRegister'
import SubmissionPanel from './SubmissionPanel'
import { submissionActions, submissionTimeline } from './nafdacSubmissions'
import { createPvRepository } from '../repositories/pharmacovigilance'
import { pvFigures, readCaseFact } from '../pvFacts'

let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
async function show(el) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); await act(async () => root.render(el)); await settle(); await settle() }
afterEach(async () => { if (root) await act(async () => root.unmount()); root = null; document.body.innerHTML = '' })
const text = () => document.body.textContent
const button = (re) => [...document.querySelectorAll('button')].find((b) => re.test(b.textContent.trim()))
const click = async (re) => { const b = button(re); if (!b) throw new Error(`no button ${re}: ${text()}`); await act(async () => b.click()); await settle(); await settle() }
const field = (label) => { const l = [...document.querySelectorAll('label')].find((x) => x.textContent.replace(/[ *]+$/, '') === label); return l && document.getElementById(l.htmlFor) }
async function put(label, value) {
  const el = field(label)
  const proto = { TEXTAREA: HTMLTextAreaElement, SELECT: HTMLSelectElement, INPUT: HTMLInputElement }[el.tagName].prototype
  await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })
  await settle(); await settle()
}
const row = (over = {}) => ({ report_id: 'r1', report_number: 'ADR-2026-000001', received_at: '2026-12-01T10:00:00Z', reporter_qualification: 'pharmacist', status: 'not_started', external_reference: null, reporter_reference: null, last_attempt_at: null, attempts: 0, last_error: null, medicines: 'Ampiclox', reactions: 'Rash', seriousness: 'serious', ...over })

beforeEach(() => {
  files.downloadTextFile.mockReset()
  window.innerWidth = 1280
  window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
})

describe('the register', () => {
  const list = (over = {}) => ({ total: 2, received: 5, counts: { submitted: 2, failed: 1 }, rows: [row(), row({ report_id: 'r2', report_number: 'ADR-2026-000002', status: 'failed', last_error: 'network: ECONNRESET' })], ...over })
  it('shows every state, why one failed, and opens a report', async () => {
    const onOpen = vi.fn()
    await show(<SubmissionRegister repository={{ listSubmissions: vi.fn(async () => list()) }} onOpen={onOpen} />)
    for (const [label, n] of [['Total received', 5], ['Submitted', 2], ['Pending', 0], ['Failed', 1], ['Unconfirmed', 0], ['Acknowledged', 0]]) expect(button(new RegExp(`^${label}${n}$`))).toBeTruthy()
    expect(text()).toContain('The connection failed')
    expect(text()).toContain('To verify with NAFDAC: 8 of 12 done')
    await click(/^Open$/)
    expect(onOpen).toHaveBeenCalledWith('r1')
  })
  it('a card, a filter and a header ask the database again', async () => {
    const listSubmissions = vi.fn(async () => list())
    await show(<SubmissionRegister repository={{ listSubmissions }} />)
    await click(/^Failed1$/); expect(listSubmissions).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'failed', offset: 0, limit: 25 }))
    await put('Seriousness', 'serious'); expect(listSubmissions).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'failed', seriousness: 'serious' }))
    await click(/^Number$/); expect(listSubmissions).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'number', desc: false }))
    expect(document.querySelector('th[aria-sort=ascending]').textContent).toBe('Number')
  })
  it('the file holds every matching row, is declared first, and neutralises formulas', async () => {
    const listSubmissions = vi.fn(async ({ limit, offset }) => ({ total: 501, received: 501, counts: {}, rows: Array.from({ length: Math.min(limit, 501 - offset) }, (_, i) => row({ report_id: `r${offset + i}`, medicines: '=1+1' })) }))
    const requestExport = vi.fn()
    await show(<SubmissionRegister repository={{ listSubmissions }} requestExport={requestExport} />)
    await click(/^CSV$/)
    const spec = requestExport.mock.calls[0][0]
    expect(spec).toMatchObject({ exportType: 'admin.adr_nafdac_submissions.csv', rowCount: 501 })
    expect(files.downloadTextFile).not.toHaveBeenCalled()
    await act(async () => spec.run())
    const csv = files.downloadTextFile.mock.calls[0][1]
    expect(csv.split('\n')).toHaveLength(502)
    expect(csv).toContain("'=1+1")
  })
  it('empty, failed and not deployed each say so', async () => {
    await show(<SubmissionRegister repository={{ listSubmissions: async () => list({ total: 0, received: 0, counts: {}, rows: [] }) }} />)
    expect(text()).toContain('No reports have been submitted yet')
    await act(async () => root.unmount())
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await show(<SubmissionRegister repository={{ listSubmissions: async () => { throw new Error('Supabase error (500): boom') } }} />)
    expect(text()).toContain('The register could not be loaded')
    await act(async () => root.unmount())
    await show(<SubmissionRegister repository={{ listSubmissions: async () => null }} />)
    expect(text()).toContain('opens once its database update is applied')
  })
})

describe('one report', () => {
  const bundle = { report: { report_id: 'r1', report_number: 'ADR-2026-000001', gate_validated_at: '2026-12-01T10:00:00Z', patient_identifier: 'AB', patient_gender: 'female', patient_age: 6, patient_age_unit: 'month', reporter_qualification: 'pharmacist' },
    products: [{ product_brand_name: 'Ampiclox', route: 'Oral' }], meds: [], reactions: [{ reaction_description: 'Rash', outcome: 'recovered', seriousness_death: true }] }
  const sub = (status) => ({ submission_id: 's1', destination: 'nafdac_public_ereporting', submission_version: 1, status })
  const repo = (status, over = {}) => ({
    getFlags: async () => ({ nafdac_automated_submission_enabled: false }), getRegulatoryStatus: async () => (status ? [sub(status)] : []),
    getSubmissionHistory: vi.fn(async () => ({ may_be_reported: false, attempts: [], events: [], evidence: null })),
    recordSubmissionResult: vi.fn(async () => ({})), recordSubmissionCheck: vi.fn(async () => ({})), queueSubmission: vi.fn(async () => ({})), ...over,
  })
  it('shows the answers in the order of the form and what needs a decision; nothing can be queued while switched off', async () => {
    await show(<SubmissionPanel bundle={bundle} repository={repo()} />)
    expect(button(/Queue for submission/)).toBeUndefined()
    expect(text()).toContain('Automated submission is switched off')
    expect(text()).toContain('Reaction start (reaction 1):')
    expect(text()).toContain('Month')
  })
  it('switched on, it still cannot be queued while the form is not verified', async () => {
    await show(<SubmissionPanel bundle={bundle} repository={repo(null, { getFlags: async () => ({ nafdac_automated_submission_enabled: true }) })} />)
    expect(button(/Queue for submission/)).toBeUndefined()
    expect(text()).toContain('still to be verified with NAFDAC')
  })
  it('a submission is recorded only with the confirmation somebody saw', async () => {
    const r = repo(); const onChanged = vi.fn()
    await show(<SubmissionPanel bundle={bundle} repository={r} onChanged={onChanged} />)
    await click(/^Record a submission$/); await click(/^Save as submitted$/)
    expect(r.recordSubmissionResult).not.toHaveBeenCalled()
    expect(text()).toContain('Describe the confirmation you saw.')
    await put('The confirmation you saw', 'The form thanked us'); await put('NAFDAC’s reference, if it gave one', 'NG-1')
    await click(/^Save as submitted$/)
    expect(r.recordSubmissionResult).toHaveBeenCalledWith(expect.objectContaining({ reportId: 'r1', result: 'submitted', reference: 'NG-1', evidence: 'The form thanked us' }))
    expect(onChanged).toHaveBeenCalled()
  })
  it('unconfirmed: warns, and is released only by saying what was checked', async () => {
    const r = repo('unconfirmed')
    await show(<SubmissionPanel bundle={bundle} repository={r} />)
    expect(text()).toContain('never sent again by itself')
    await click(/^NAFDAC does not have it$/); await click(/^Save$/)
    expect(r.recordSubmissionCheck).not.toHaveBeenCalled()
    await put('What you checked, and with whom', 'Called NAFDAC'); await click(/^Save$/)
    expect(r.recordSubmissionCheck).toHaveBeenCalledWith('s1', 'Called NAFDAC')
  })
  it('a refusal from the database is shown', async () => {
    await show(<SubmissionPanel bundle={bundle} repository={repo('submitted', { recordSubmissionResult: async () => { throw new Error('Supabase error (400): The date is not valid for this report') } })} />)
    await click(/^Record NAFDAC’s acknowledgement$/); await put('What NAFDAC sent', 'E-mail'); await click(/^Save as acknowledged$/)
    expect(text()).toContain('The date is not valid for this report.')
  })
  it('nothing is shown before the database update', async () => {
    await show(<SubmissionPanel bundle={bundle} repository={repo(null, { getSubmissionHistory: async () => null })} />)
    expect(text()).toBe('')
  })
})

describe('before the database update', () => {
  it('its functions are not called at all; after it they are, and it is asked once', async () => {
    const calls = []
    const repository = (flags) => createPvRepository({ request: async (path) => { calls.push(path); return path.endsWith('flags') ? flags : { rows: [] } } })
    const before = repository({ nafdac_external_handoff_enabled: true })
    expect([await before.listSubmissions(), await before.getSubmissionHistory('r')]).toEqual([null, null])
    expect(new Set(calls)).toEqual(new Set(['rpc/get_pv_feature_flags']))
    calls.length = 0
    const after = repository({ nafdac_automated_submission_enabled: false })
    await after.listSubmissions(); await after.getSubmissionHistory('r')
    expect(calls).toEqual(['rpc/get_pv_feature_flags', 'rpc/list_adr_submissions', 'rpc/get_adr_submission_history'])
  })
})

describe('rules', () => {
  it('an unconfirmed or finished submission can never be queued', () => {
    for (const status of ['unconfirmed', 'submitted', 'accepted', 'processing', 'pending']) {
      expect(submissionActions([{ destination: 'nafdac_public_ereporting', submission_version: 1, status }], { nafdac_automated_submission_enabled: true }).canQueue).toBe(false)
    }
  })
  it('the timeline names each step', () => {
    const t = submissionTimeline({ gate_validated_at: 'a', report_number: 'N1' }, [{ new_status: 'pending', actor_type: 'platform' }, { new_status: 'processing', step: 'worker_started', actor_type: 'integration' }, { new_status: 'unconfirmed', actor_type: 'integration', detail: 'x' }])
    expect(t.map((e) => e.label)).toEqual(['Report received', 'Submission queued', 'Worker started', 'Now: Unconfirmed'])
  })
  it('figures: months in order, outcomes, and what came of the submissions', () => {
    const fact = (at, status) => readCaseFact({ submitted_at: at, products: [], reactions: [{ reaction_description: 'x', outcome: 'recovered' }], regulatory: status ? [{ destination: 'a', version: 1, status }] : [] })
    const f = pvFigures([fact('2026-12-02', 'submitted'), fact('2026-11-02', 'failed'), fact('2026-12-05', 'pending'), fact('2026-10-01')])
    expect(f.byMonth.map((m) => [m.label, m.count])).toEqual([['2026-10', 1], ['2026-11', 1], ['2026-12', 2]])
    expect(f.byOutcome).toEqual([{ label: 'recovered', count: 4 }])
    expect([f.confirmed, f.notConfirmed, f.waiting, f.confirmedRate.value]).toEqual([1, 1, 1, 0.5])
  })
})
