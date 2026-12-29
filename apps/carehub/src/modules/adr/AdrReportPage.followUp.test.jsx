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
    await click(/^None of these$/)
    await click(/^Save reaction$/)
    expect(repo.addReaction.mock.calls[0][1]).toMatchObject({ seriousness_death: false, seriousness_unknown: [] })
  })
})
