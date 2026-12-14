// The Hub's combined ADR PDF is shown first; each case's 'exported' event is written when it is printed, saved or
// shared, with the step, not when the preview opens (Part D).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const repo = vi.hoisted(() => ({ getReports: vi.fn(), getReportWithDetails: vi.fn(), logEvent: vi.fn() }))
vi.mock('./repositories', () => ({ adrReportRepository: repo, getModuleTypeFromBusinessType: () => 'community_pharmacy' }))
vi.mock('../../providers/AuthProvider', () => ({ useAuth: () => ({ auth: { brand: { id: 'b1' } } }) }))
vi.mock('./AdrReportsAnalytics', () => ({ default: () => null }))

import AdrReportsList from './AdrReportsList.jsx'

const ACTIONS = { createPdf: vi.fn(async () => new Blob(['%PDF-1.7'], { type: 'application/pdf' })), save: vi.fn(async () => 'saved'), share: vi.fn(async () => 'shared'), print: vi.fn(() => 'opened'), canShare: () => true }
const ROW = (id) => ({ report_id: id, report_number: 'ADR-2026-00000' + id.slice(1), module_type: 'community_pharmacy', status: 'submitted', report_source: 'business_facility', created_at: '2026-12-01' })
let host, root
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const button = (t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === t)

beforeEach(() => {
  repo.getReports.mockReset().mockResolvedValue([ROW('r1'), ROW('r2')])
  repo.getReportWithDetails.mockReset().mockImplementation(async (id) => ({ ...ROW(id), adr_products: [{ product_brand_name: '<b>Amp</b>' }] }))
  repo.logEvent.mockReset().mockResolvedValue(null)
  ACTIONS.save.mockClear()
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = '' })

describe('AdrReportsList combined PDF', () => {
  it('opens the document first and records each case only when it is saved', async () => {
    const open = vi.spyOn(window, 'open')
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
    await act(async () => { root.render(<MemoryRouter><AdrReportsList brand={{ id: 'b1', name: 'Pharm' }} documentActions={ACTIONS} /></MemoryRouter>) })
    await flush()
    await act(async () => button('Export combined PDF').click())
    await flush(); await flush()
    const html = document.querySelector('iframe[title^="Preview of ADR case export"]').getAttribute('srcdoc')
    expect(html).toContain('2 of 2 selected')
    expect(html).toContain('&lt;b&gt;Amp&lt;/b&gt;')
    expect(open).not.toHaveBeenCalled()
    expect(repo.logEvent).not.toHaveBeenCalled()
    await act(async () => button('Save PDF').click())
    await flush()
    expect(ACTIONS.save).toHaveBeenCalledWith(expect.any(Blob), 'adr-cases-' + new Date().toISOString().slice(0, 10) + '.pdf')
    expect(repo.logEvent.mock.calls.map((c) => [c[0], c[1], c[2].step, c[2].format, c[2].via])).toEqual([
      ['r1', 'exported', 'saved', 'bulk-pdf', 'hub-list'], ['r2', 'exported', 'saved', 'bulk-pdf', 'hub-list'],
    ])
    open.mockRestore()
  })
})
