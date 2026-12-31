import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
import NafdacReporting from './NafdacReporting'
import Completeness from './Completeness'
import CaseHistory, { FollowUpDialog } from './CaseHistory'
import { CaseReviews, DuplicateReview, TermCoding } from './ReviewPanels'
import { PvFigures, PvReviewQueue } from './PvWorkspace'
import MedicineSafety from './MedicineSafety'
import { createPvRepository } from '../repositories/pharmacovigilance'

const PORTAL = 'https://vigiflow-eforms.who-umc.org/ng/adr'
let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
async function show(el) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); await act(async () => root.render(el)); await settle() }
afterEach(async () => { if (root) await act(async () => root.unmount()); root = null; document.body.innerHTML = '' })
const text = () => document.body.textContent
const button = (re) => [...document.querySelectorAll('button')].find((b) => re.test(b.textContent.trim()))
const click = async (re) => { const b = button(re); if (!b) throw new Error(`no button ${re}: ${text()}`); await act(async () => b.click()); await settle() }
async function type(el, value) {
  const proto = { TEXTAREA: HTMLTextAreaElement, SELECT: HTMLSelectElement, INPUT: HTMLInputElement }[el.tagName].prototype
  await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })
}

const REPORT = { report_id: 'r1', report_number: 'ADR-2026-000001', status: 'submitted' }
const FLAGS = { nafdac_external_handoff_enabled: true }
const sub = (over = {}) => ({ submission_id: 's1', destination: 'nafdac_public_ereporting', submission_version: 1, status: 'handoff_opened', events: [], ...over })
let repo
beforeEach(() => {
  repo = {
    getFlags: vi.fn(async () => FLAGS), getRegulatoryStatus: vi.fn(async () => []), openHandoff: vi.fn(async () => ({})), confirmSubmission: vi.fn(async () => ({})),
    getCaseReviews: vi.fn(async () => []), recordCaseReview: vi.fn(async () => ({})), findDuplicates: vi.fn(async () => []), reviewDuplicate: vi.fn(async () => ({})),
  }
})

describe('NAFDAC handoff', () => {
  it('asks before leaving, opens the portal with no case data, records the opening and claims nothing more', async () => {
    const open = vi.fn()
    await show(<NafdacReporting report={REPORT} repository={repo} open={open} />)
    expect(text()).toContain('Not reported to NAFDAC yet')
    await click(/Continue to NAFDAC Reporting/)
    expect(open).not.toHaveBeenCalled()
    repo.getRegulatoryStatus.mockResolvedValue([sub()])
    await click(/^Open NAFDAC reporting$/)
    expect(open).toHaveBeenCalledWith(PORTAL)
    expect(repo.openHandoff).toHaveBeenCalledWith('r1', 'nafdac_public_ereporting')
    expect(text()).toContain('NAFDAC reporting opened')
    expect(text()).not.toMatch(/Submitted \(verified\)|Accepted/)
  })
  it('a draft is submitted here first; a reader may only read', async () => {
    await show(<NafdacReporting report={{ ...REPORT, status: 'draft' }} repository={repo} />)
    expect(button(/Continue to NAFDAC/)).toBeUndefined()
    expect(text()).toContain('Submit the report in CareFindHub first')
    await act(async () => root.unmount())
    repo.getRegulatoryStatus.mockResolvedValue([sub()])
    await show(<NafdacReporting report={REPORT} repository={repo} mode="readonly" />)
    expect(button(/Continue to NAFDAC|Tell us you submitted/)).toBeUndefined()
  })
  it.each(['pending', 'processing', 'failed', 'requires_attention', 'unconfirmed', 'submitted'])('%s: the reporter keeps the summary and is not sent to report it again', async (status) => {
    repo.getRegulatoryStatus.mockResolvedValue([sub({ status })])
    await show(<NafdacReporting report={REPORT} repository={repo} onSummary={vi.fn()} />)
    expect(button(/Continue to NAFDAC|Tell us you submitted/)).toBeUndefined()
    expect(button(/Report summary to keep/)).toBeDefined()
    expect(text()).not.toContain('has not sent this report')
  })
  it('a reviewer cannot ask for more while a submission is under way', async () => {
    repo.getRegulatoryStatus.mockResolvedValue([sub({ status: 'unconfirmed' })])
    await show(<NafdacReporting report={REPORT} repository={repo} mode="reviewer" />)
    expect(button(/The regulator needs more information/)).toBeUndefined()
  })
  it('a failed record keeps the page open and says so; not deployed says it is not recorded', async () => {
    repo.openHandoff.mockRejectedValue(new Error('network'))
    await show(<NafdacReporting report={REPORT} repository={repo} open={vi.fn()} />)
    await click(/Continue to NAFDAC/); await click(/^Open NAFDAC reporting$/)
    expect(text()).toContain('we could not record that here')
    await act(async () => root.unmount())
    repo.getFlags.mockResolvedValue(null); repo.getRegulatoryStatus.mockResolvedValue(null)
    await show(<NafdacReporting report={REPORT} repository={repo} open={vi.fn()} />)
    await click(/Continue to NAFDAC/); await click(/^Open NAFDAC reporting$/)
    expect(text()).toContain('cannot record this step yet')
  })
  it('a reviewer can say what the regulator needs, never that a report was submitted', async () => {
    repo.requestRegulatoryFollowUp = vi.fn(async () => ({}))
    repo.getRegulatoryStatus.mockResolvedValue([sub({ status: 'reporter_confirmed' })])
    await show(<NafdacReporting report={REPORT} repository={repo} mode="reviewer" />)
    await click(/regulator needs more information/)
    await type(document.querySelector('textarea'), 'Batch number')
    await click(/Mark as follow-up required/)
    expect(repo.requestRegulatoryFollowUp).toHaveBeenCalledWith('s1', 'Batch number')
    expect([...document.querySelectorAll('button')].some((b) => /accepted|mark as submitted/i.test(b.textContent))).toBe(false)
  })
  it('switched off, nothing is offered', async () => {
    repo.getFlags.mockResolvedValue({ nafdac_external_handoff_enabled: false })
    await show(<NafdacReporting report={REPORT} repository={repo} />)
    expect(text()).toBe('')
  })
})

describe('completeness', () => {
  const props = { report: { patient_identifier: 'AB', reporter_qualification: 'physician' }, products: [], reactions: [{ reaction_description: 'Rash', seriousness_death: false, seriousness_unknown: ['death'] }] }
  it('asks a reporter plainly and takes them to the field', async () => {
    const onField = vi.fn()
    await show(<Completeness {...props} onField={onField} />)
    await click(/Name the medicine/)
    expect(onField).toHaveBeenCalledWith('products_section')
    expect(text()).not.toContain('Rules:')
  })
  it('gives a reviewer the detail, with "not sure" as not established', async () => {
    await show(<Completeness {...props} audience="reviewer" />)
    expect(text()).toContain('Seriousness not established')
    expect(text()).toContain('Rules:')
  })
})

describe('versions', () => {
  const v = (id, over) => ({ report_id: id, report_number: id, is_original: id === 'a', version: id === 'a' ? null : 1, status: 'submitted', submitted_at: '2026-12-01T00:00:00Z', report: { patient_age: 30 }, products: [], meds: [], reactions: [], ...over })
  it('shows each version and what changed', async () => {
    await show(<CaseHistory reportId="b" repository={{ getCaseHistory: async () => [v('a'), v('b', { kind: 'corrected_information', reason: 'Typing error', report: { patient_age: 31 } })] }} />)
    expect(text()).toContain('Typing error')
    await click(/See what changed/)
    expect([...document.querySelectorAll('tbody td')].map((c) => c.textContent)).toEqual(['Report', 'Patient age', '30', '31'])
  })
  it('shows nothing before the migration, and an error with a retry on a failure', async () => {
    await show(<CaseHistory reportId="a" repository={{ getCaseHistory: async () => null }} />)
    expect(text()).toBe('')
    await act(async () => root.unmount())
    await show(<CaseHistory reportId="a" repository={{ getCaseHistory: async () => { throw new Error('x') } }} />)
    expect(text()).toContain('could not load the versions')
  })
  it('a correction needs a reason', async () => {
    const onStart = vi.fn(async () => {})
    await show(<FollowUpDialog show onClose={() => {}} onStart={onStart} />)
    await type(document.querySelector('select'), 'corrected_information')
    await click(/Start follow-up/)
    expect(onStart).not.toHaveBeenCalled()
    await type(document.querySelector('textarea'), 'Wrong dose')
    await click(/Start follow-up/)
    expect(onStart).toHaveBeenCalledWith('corrected_information', 'Wrong dose')
  })
})

describe('review', () => {
  it('a decision needs a note', async () => {
    await show(<CaseReviews reportId="r1" businessId="b1" repository={repo} />)
    await click(/Record review/)
    expect(repo.recordCaseReview).not.toHaveBeenCalled()
    await type(document.querySelector('textarea'), 'Checked')
    await click(/Record review/)
    expect(repo.recordCaseReview).toHaveBeenCalledWith({ reportId: 'r1', businessId: 'b1', action: 'reviewed', note: 'Checked', remindOn: '' })
  })
  it('a duplicate is explained, and confirmed only with a reason and a primary case', async () => {
    repo.findDuplicates.mockResolvedValue([{ report_id: 'r2', report_number: 'ADR-2026-000002', created_at: '2026-12-01', report_source: 'public', products: 'Ampiclox', reactions: 'Rash', likely: true, reasons: ['Same medicine', 'Same onset date'], decision: null }])
    await show(<DuplicateReview report={REPORT} repository={repo} />)
    expect(text()).toContain('same medicine; same onset date')
    await click(/^Same event$/)
    await type(document.querySelector('textarea'), 'Same patient')
    await click(/Save decision/)
    expect(repo.reviewDuplicate).not.toHaveBeenCalled()
    await type(document.querySelector('select'), 'r2')
    await click(/Save decision/)
    expect(repo.reviewDuplicate).toHaveBeenCalledWith({ reportId: 'r1', otherReportId: 'r2', decision: 'confirmed', reason: 'Same patient', primaryReportId: 'r2', businessId: null })
  })
  it('without a licensed dictionary, coding offers no search and no code', async () => {
    const r = { getTerminologyStatus: async () => ({ meddra: { enabled: false, version: null }, whodrug: { enabled: false, version: null } }), getCodings: async () => [], searchTerms: vi.fn() }
    await show(<TermCoding report={REPORT} reactions={[{ reaction_id: 'x', reaction_description: 'Rash' }]} repository={r} />)
    expect(text().match(/no licensed release is loaded/g)).toHaveLength(2)
    expect(document.querySelector('input')).toBeNull()
  })
})

describe('workspace', () => {
  it('filters by queue and opens a case', async () => {
    const base = { created_at: '2026-01-01', submitted_at: '2026-01-01', status: 'submitted', report_source: 'public', products: ['A'], missing: [], regulatory: [], questions: [], duplicates: 0, routes: {} }
    const onOpen = vi.fn()
    const r = { getCaseFacts: async () => [{ ...base, report_id: '1', report_number: 'N1', reactions: [{ seriousness_death: true }] }, { ...base, report_id: '2', report_number: 'N2', missing: ['Severity'], reactions: [{ seriousness_death: true }], first_review_at: '2026-01-02' }] }
    await show(<PvReviewQueue repository={r} onOpen={onOpen} />)
    expect(text()).toContain('N1'); expect(text()).not.toContain('N2')
    await click(/^Incomplete \(1\)/)
    expect(text()).toContain('Outstanding: Severity')
    await click(/^N2$/)
    expect(onOpen).toHaveBeenCalledWith('2')
  })
  it('says when the update is not applied; figures say what counts are not', async () => {
    await show(<PvReviewQueue repository={{ getCaseFacts: async () => null }} />)
    expect(text()).toContain('once its database update is applied')
    await act(async () => root.unmount())
    await show(<PvFigures businessId="b" repository={{ getCaseFacts: async () => [] }} />)
    expect(text()).toContain('do not show how often a reaction happens')
    expect(text()).toContain('Cases routed to your company only')
  })
  it('VigiAccess: off shows no figure, only the public site', async () => {
    await show(<MedicineSafety getStatus={async () => ({ state: 'disabled' })} />)
    expect(text()).toContain('Not connected')
    expect(text()).not.toMatch(/\d/)
    expect(document.querySelector('a').href).toBe('https://www.vigiaccess.org/')
  })
})

describe('repository', () => {
  it('a missing function reads as null; any other failure is thrown', async () => {
    const gone = Object.assign(new Error('Could not find the function public.x in the schema cache'), { code: 'PGRST202' })
    expect(await createPvRepository({ request: async () => { throw gone } }).getCaseFacts()).toBeNull()
    await expect(createPvRepository({ request: async () => { throw new Error('boom') } }).getCaseFacts()).rejects.toThrow('boom')
    await expect(createPvRepository({ request: async () => { throw gone } }).openHandoff('r', 'd')).rejects.toBe(gone)
  })
})
