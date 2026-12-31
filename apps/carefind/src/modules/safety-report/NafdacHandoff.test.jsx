import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import NafdacHandoff from './NafdacHandoff.jsx'
import { AddFollowUp } from './TrackReportPage.jsx'
import { caseNumber } from './SafetyReportPage.jsx'
import { helpfulAdditions } from './steps/ReviewStep.jsx'
import { validatePublicReport } from './validation.js'
import { reportSummaryDocument } from './reportDocument.js'
import { createSafetyReportRepository } from './repository'

vi.mock('../../config/supabaseClient', () => ({ supabase: {} }))
const nav = vi.hoisted(() => vi.fn())
vi.mock('react-router-dom', async (orig) => ({ ...(await orig()), useNavigate: () => nav }))

const PORTAL = 'https://vigiflow-eforms.who-umc.org/ng/adr'
let repo, open
const row = (over = {}) => ({ submission_id: 's1', destination: 'nafdac_public_ereporting', submission_version: 1, status: 'handoff_opened', ...over })
const show = () => render(<NafdacHandoff reportId="r1" repository={repo} open={open} />)
beforeEach(() => {
  nav.mockReset(); open = vi.fn()
  repo = {
    getRegulatoryState: vi.fn().mockResolvedValue({ enabled: true, submissions: [] }),
    openHandoff: vi.fn().mockResolvedValue({}), confirmRegulatorySubmission: vi.fn().mockResolvedValue({}),
    startFollowUp: vi.fn().mockResolvedValue({ report_id: 'r2' }),
  }
})

describe('NAFDAC handoff', () => {
  it('explains, asks before leaving, opens the portal without case data, then records it', async () => {
    show()
    expect(await screen.findByText('Not reported to NAFDAC yet')).toBeTruthy()
    expect(screen.getByText(/has not sent this report to NAFDAC/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Continue to NAFDAC Reporting' }))
    expect(open).not.toHaveBeenCalled()
    expect(repo.openHandoff).not.toHaveBeenCalled()
    repo.getRegulatoryState.mockResolvedValue({ enabled: true, submissions: [row()] })
    fireEvent.click(screen.getByRole('button', { name: 'Open NAFDAC reporting' }))
    expect(open).toHaveBeenCalledWith(PORTAL)
    expect(await screen.findByText('NAFDAC reporting opened')).toBeTruthy()
    expect(repo.openHandoff).toHaveBeenCalledWith('r1', 'nafdac_public_ereporting')
    expect(screen.queryByText(/^Submitted/)).toBeNull()
  })

  it.each(['pending', 'processing', 'failed', 'requires_attention', 'unconfirmed', 'submitted', 'accepted'])('%s: the reporter is not sent to report it a second time', async (status) => {
    repo.getRegulatoryState.mockResolvedValue({ enabled: true, submissions: [row({ status })] })
    show()
    expect(await screen.findByRole('button', { name: 'Report summary to keep' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Continue to NAFDAC/ })).toBeNull()
    expect(screen.queryByText(/has not sent this report/)).toBeNull()
  })

  it('staying opens and records nothing', async () => {
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to NAFDAC Reporting' }))
    fireEvent.click(screen.getByRole('button', { name: 'Stay here' }))
    expect(open).not.toHaveBeenCalled()
    expect(repo.openHandoff).not.toHaveBeenCalled()
  })

  it('the reporter’s word is shown as not verified', async () => {
    repo.getRegulatoryState.mockResolvedValueOnce({ enabled: true, submissions: [row()] }).mockResolvedValue({ enabled: true, submissions: [row({ status: 'reporter_confirmed', reporter_reference: 'N-1' })] })
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Tell us you submitted it' }))
    fireEvent.change(screen.getByLabelText(/Reference NAFDAC gave you/), { target: { value: ' N-1 ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save my confirmation' }))
    expect(await screen.findByText('Reporter says it was submitted (not verified)')).toBeTruthy()
    expect(repo.confirmRegulatorySubmission).toHaveBeenCalledWith('s1', 'N-1')
    expect(screen.getByText(/Reference you typed \(not verified\)/)).toBeTruthy()
  })

  it('without the record, the way to NAFDAC still works and says it is not recorded', async () => {
    repo.getRegulatoryState.mockResolvedValue({ enabled: true, submissions: null })
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to NAFDAC Reporting' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open NAFDAC reporting' }))
    expect(await screen.findByText(/cannot record this step yet/)).toBeTruthy()
    expect(repo.openHandoff).not.toHaveBeenCalled()
  })

  it('switched off, it offers nothing', async () => {
    repo.getRegulatoryState.mockResolvedValue({ enabled: false, submissions: [] })
    const { container } = show()
    await waitFor(() => expect(container.textContent).toBe(''))
  })
})

describe('follow-ups', () => {
  it('a correction needs a reason, then opens the new version', async () => {
    render(<MemoryRouter><AddFollowUp reportId="r1" repository={repo} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Add follow-up information' }))
    fireEvent.change(screen.getByLabelText('What are you adding?'), { target: { value: 'corrected_information' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start follow-up' }))
    expect(repo.startFollowUp).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(/What are you correcting/), { target: { value: 'Wrong dose' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start follow-up' }))
    await waitFor(() => expect(nav).toHaveBeenCalledWith('/report-side-effect?draft=r2'))
    expect(repo.startFollowUp).toHaveBeenCalledWith('r1', 'corrected_information', 'Wrong dose')
  })
  it('is tracked with the first report', () => {
    expect(caseNumber('ADR-2026-000123-F2')).toBe('ADR-2026-000123')
    expect(caseNumber('ADR-2026-000123')).toBe('ADR-2026-000123')
  })
})

describe('answers and completeness', () => {
  const all = (v) => Object.fromEntries(['death', 'life_threatening', 'hospitalization', 'disability', 'congenital_anomaly', 'other_medically_important'].map((k) => [k, v]))
  const draft = (reactions) => ({
    reporter: { name: 'A', qualification: 'consumer', phone: '0801', consentFollowup: true }, patient: { identifier: 'AB', gender: 'female', age: '30' },
    products: [{ brandName: 'Ampiclox' }], reactions, meds: [], extra: {}, attachments: [],
  })
  const reaction = (over) => ({ description: 'Rash', severity: 'mild', outcome: 'recovered', seriousness: all('no'), ...over })

  it('a second reaction with unanswered seriousness blocks: it would be saved as "no"', () => {
    expect(validatePublicReport(draft([reaction()])).valid).toBe(true)
    expect(validatePublicReport(draft([reaction(), reaction({ description: 'Fever', seriousness: all('') })])).missing).toEqual(['Seriousness answers'])
  })
  it('names what would help, without blocking, and points to its step', () => {
    const list = helpfulAdditions(draft([reaction({ seriousness: { ...all('no'), death: 'not_sure' } })]))
    expect(list).toContainEqual({ text: 'Add the date the reaction started.', step: 'reactions' })
    expect(list.some((x) => /Not established/.test(x.text))).toBe(true)
  })
  it('the summary keeps "not sure" and says it is not proof', () => {
    const doc = reportSummaryDocument({ report_number: 'ADR-2026-000123', products: [], reactions: [{ reaction_description: 'Rash', seriousness_death: false, seriousness_unknown: ['death'] }] })
    expect(doc.intro).toMatch(/not proof that NAFDAC/)
    const rows = Object.fromEntries(doc.blocks.find((b) => b.title === 'Reaction').rows)
    expect(rows.Seriousness).toBe('Seriousness not established')
    expect(rows['Not sure about']).toEqual(['Death'])
  })
})

describe('repository', () => {
  const missing = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }
  it('reads as "not recorded" before the migration, and fails on a real error', async () => {
    const rpc = vi.fn().mockResolvedValue(missing)
    const r = createSafetyReportRepository({ rpc })
    expect(await r.getRegulatoryState('r1')).toEqual({ enabled: true, submissions: null })
    expect(await r.startFollowUp('r1', 'final_outcome', '')).toBeNull()
    rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'no' } })
    await expect(r.getRegulatoryState('r1')).rejects.toMatchObject({ code: '42501' })
  })
  it('an unset flag is off', async () => {
    const r = createSafetyReportRepository({ rpc: vi.fn(async (n) => ({ data: n === 'get_pv_feature_flags' ? {} : [], error: null })) })
    expect((await r.getRegulatoryState('r1')).enabled).toBe(false)
  })
})
