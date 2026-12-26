// The affiliate's agreement journey and the administrator's terms screen, through what a person sees and clicks.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const session = { user: { email: 'ada@x.test', email_confirmed_at: '2026-01-01' } }
vi.mock('../../../lib/authClient', () => ({ authClient: { auth: {
  getSession: async () => ({ data: { session } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: async () => {},
} } }))
const repo = vi.hoisted(() => ({ myDashboard: vi.fn(), signAgreement: vi.fn(), agreement: vi.fn(), terms: vi.fn(), publishTerms: vi.fn(), agreementsOf: vi.fn() }))
vi.mock('../repositories', () => ({ affiliateRepository: repo }))
vi.mock('../../support/CustomerSupport', () => ({ default: () => null }))
vi.mock('../../support/SupportLauncher', () => ({ default: () => null }))
vi.mock('../../../components/documents/DocumentPreview', () => ({ default: ({ show, document: d }) => (show ? <div data-testid='preview'>{d.fileName}</div> : null) }))

import AffiliatePortal from '../AffiliatePortal.jsx'
import TermsAdmin from '../admin/TermsAdmin.jsx'

const programme = { attribution_window_days: 30, commission_duration_months: 12, min_payout_amount: 5000, payout_schedule: 'monthly' }
const offer = (rate = 30, version = 1) => ({ version, title: 'Affiliate Terms', text: `1. Commission\n\nYou will earn ${rate}% commission.`, rate_percent: rate, programme, fingerprint: `f${version}-${rate}`, published_at: '2026-12-23T09:00:00Z', change_summary: version > 1 ? 'Clearer payments' : null })
const signedRow = { id: 'g1', terms_version: 1, terms_title: 'Affiliate Terms', rate_percent: 30, signer_name: 'Ada Eze', accepted_at: '2026-12-23T10:00:00Z', fingerprint: 'f1-30' }
const signedDoc = { ...signedRow, terms_text: 'x', commission_rate_percent: 30, programme, signer_email: 'ada@x.test', signature_type: 'typed', signature: 'Ada Eze' }
const dashboard = ({ status = 'active', code = null, rate = 30, agreement = {} } = {}) => ({
  affiliate: { id: 'a1', full_name: 'Ada Eze', status, applied_at: '2026-12-20' }, code, rate_percent: rate, rate_is_override: false, programme,
  stats: { clicks: 0, registrations: 0, conversions: 0, eligible_payments: 0 }, referrals: [], commissions: [], payouts: [],
  ...(agreement && { agreement: { must_sign: true, may_refer: false, offer: offer(rate), signed: [], ...agreement } }),
})

let host, root
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
async function mount(ui) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<MemoryRouter>{ui}</MemoryRouter>) })
  await flush()
}
const text = () => document.body.textContent
const button = (re) => [...document.querySelectorAll('button')].find((b) => re.test(b.textContent))
const click = async (el) => { await act(async () => el.click()); await flush() }
async function type(id, value) {
  const el = document.getElementById(id)
  const proto = { TEXTAREA: HTMLTextAreaElement, SELECT: HTMLSelectElement, INPUT: HTMLInputElement }[el.tagName].prototype
  await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })
}

beforeEach(() => {
  window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })
  Object.values(repo).forEach((f) => f.mockReset())
})
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = '' })

describe('affiliate portal', () => {
  it('shows the rate, terms and signature before anything else, then signs, opens the copy and activates the link', async () => {
    repo.myDashboard.mockResolvedValueOnce(dashboard()).mockResolvedValue(dashboard({ code: 'AFABC12345', agreement: { must_sign: false, may_refer: true, signed: [signedRow] } }))
    repo.signAgreement.mockResolvedValue(signedDoc)
    await mount(<AffiliatePortal />)
    expect(text()).toContain('30%')
    expect(text()).toContain('You will earn 30% commission.')
    expect(button(/Copy link/)).toBeUndefined()

    await click(button(/Accept and Sign/))
    expect(text()).toContain('Type your full name as your signature.')
    expect(repo.signAgreement).not.toHaveBeenCalled()

    await type('aff-sign-typed', 'Ada Eze')
    await click(button(/Accept and Sign/))
    expect(repo.signAgreement).toHaveBeenCalledWith({ fingerprint: 'f1-30', fullName: 'Ada Eze', signatureType: 'typed', signature: 'Ada Eze' })
    expect(document.querySelector('[data-testid=preview]').textContent).toMatch(/^carehub-affiliate-agreement-/)
    expect(button(/Copy link/)).toBeTruthy()
  })

  it('when the rate changed while reading, says so and shows the new terms with the form kept', async () => {
    repo.myDashboard.mockResolvedValueOnce(dashboard()).mockResolvedValue(dashboard({ rate: 25 }))
    repo.signAgreement.mockRejectedValue(new Error('Supabase error (400): The commission rate or terms changed while you were reading.'))
    await mount(<AffiliatePortal />)
    await type('aff-sign-typed', 'Ada Eze')
    await click(button(/Accept and Sign/))
    expect(text()).toContain('changed while you were reading')
    expect(text()).toContain('You will earn 25% commission.')
    expect(document.getElementById('aff-sign-typed').value).toBe('Ada Eze')
  })

  it('announces a changed rate and refreshes it when the affiliate returns to the page', async () => {
    const active = { must_sign: false, may_refer: true, signed: [signedRow] }
    repo.myDashboard.mockResolvedValueOnce(dashboard({ code: 'AFABC12345', agreement: active })).mockResolvedValue(dashboard({ code: 'AFABC12345', rate: 25, agreement: active }))
    await mount(<AffiliatePortal />)
    expect(text()).not.toContain('is now 25%')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) }); await flush()
    expect(text()).toContain('Your commission rate is now 25%. It was 30% when you signed')
  })

  it('asks for a new signature on revised terms while the link keeps working', async () => {
    repo.myDashboard.mockResolvedValue(dashboard({ code: 'AFABC12345', agreement: { must_sign: true, may_refer: true, offer: offer(30, 2), signed: [signedRow] } }))
    await mount(<AffiliatePortal />)
    expect(text()).toContain('What changed: Clearer payments')
    expect(button(/Copy link/)).toBeTruthy()
    await click(button(/Review and sign/))
    expect(button(/Accept and Sign/)).toBeTruthy()
    repo.agreement.mockResolvedValue(signedDoc)
    await click(button(/View or download/))
    expect(repo.agreement).toHaveBeenCalledWith('g1')
    expect(document.querySelector('[data-testid=preview]')).toBeTruthy()
  })

  it('lets a pending applicant read the terms but not sign', async () => {
    repo.myDashboard.mockResolvedValue(dashboard({ status: 'pending' }))
    await mount(<AffiliatePortal />)
    expect(text()).toContain('You will earn 30% commission.')
    expect(button(/Accept and Sign/)).toBeUndefined()
  })

  it('works as before when the database has no agreement yet', async () => {
    repo.myDashboard.mockResolvedValue(dashboard({ code: 'AFABC12345', agreement: null }))
    await mount(<AffiliatePortal />)
    expect(button(/Copy link/)).toBeTruthy()
    expect(button(/^Agreement$/)).toBeUndefined()
  })
})

describe('terms administration', () => {
  const body = '1. Commission\n\nYou will earn {{commission_rate}} commission.'
  beforeEach(() => { repo.terms.mockResolvedValue({ versions: [{ id: 'v1', version: 1, title: 'Affiliate Terms', body, requires_acceptance: true, published_at: '2026-12-23', signatures: 1 }], default_rate_percent: 30, active_affiliates: 2, awaiting_signature: 1 }) })

  it('refuses to lose the rate placeholder and publishes with the choice to require a signature', async () => {
    const notify = vi.fn()
    await mount(<TermsAdmin notify={notify} />)
    expect(text()).toContain('You will earn 30% commission.')
    expect(button(/Publish new version/).disabled).toBe(true)
    await type('terms-body', 'You will earn 30%.')
    expect(button(/Publish new version/).disabled).toBe(true)
    expect(text()).toContain('Keep {{commission_rate}} in the terms.')
    await type('terms-body', body + ' Paid monthly.')
    await click(button(/Publish new version/))
    await type('ad-summary', 'Payment cycle'); await type('ad-accept', 'yes')
    await click(button(/^Publish$/))
    expect(repo.publishTerms).toHaveBeenCalledWith({ basedOn: 1, title: 'Affiliate Terms', body: body + ' Paid monthly.', requiresAcceptance: true, changeSummary: 'Payment cycle' })
    expect(notify).toHaveBeenCalledWith('Terms published', { type: 'success' })
  })
})
