import { describe, it, expect, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { mount, byRole, queryByRole, allByRole, byLabel, hasText, click, type, waitFor } from '../../../test/dom'
import { DEFAULT_STAFF_PERMS, getNavItems } from '../../../lib/permissions'
import { todayIn } from '../../hr/services/hrService'
import BulkSms from '../BulkSms'
import OptOutPage from '../OptOutPage'
import SmsAdmin from '../admin/SmsAdmin'
import { adminAlerts, adminOverview, alert, campaign, fakeSms, options, quote, usage } from './fakeSms'

const brand = { id: 'b1', name: 'Hope Pharmacy' }
// As App.jsx does: the whole tree remounts on every navigation, so a page that keeps its place only in memory loses it.
let where
function AsInTheApp({ children }) {
  const location = useLocation(); where = location
  return <Routes key={location.key}><Route path='/dashboard/bulk-sms' element={children} /></Routes>
}
async function open(tab, { repo = fakeSms(), role = 'Owner', perms = {}, extra = '', ...props } = {}) {
  const showToast = vi.fn()
  const m = await mount(<MemoryRouter initialEntries={[`/dashboard/bulk-sms?tab=${tab}${extra}`]}><AsInTheApp><BulkSms brand={brand} role={role} perms={perms} repo={repo} showToast={showToast} {...props} /></AsInTheApp></MemoryRouter>)
  return { ...m, repo, showToast }
}

describe('who sees Bulk SMS', () => {
  it('the owner has every tab; a role sees only its own; nobody has it by default', async () => {
    const o = await open('dashboard'); await waitFor(() => hasText(o.host, 'Available balance'))
    expect(allByRole(o.host, 'tab').map((t) => t.textContent.trim())).toEqual(['Overview', 'New SMS', 'History', 'Contacts', 'Credit', 'Settings']); await o.unmount()
    const v = await open('dashboard', { role: 'Clerk', perms: { canViewSms: true } }); expect(queryByRole(v.host, 'tab', 'New SMS')).toBeNull(); await v.unmount()
    const n = await open('dashboard', { role: 'Clerk', perms: DEFAULT_STAFF_PERMS }); expect(hasText(n.host, 'No Bulk SMS access')).toBe(true); expect(n.repo.dashboard).not.toHaveBeenCalled(); await n.unmount()
    const nav = (role, custom) => getNavItems(role, 'pharmacy', custom).some((i) => i[0] === 'bulk-sms')
    expect([nav('Owner'), nav('Manager'), nav('Cashier'), nav('Texter', { Texter: { nav: ['clients'], canSendSms: true } })]).toEqual([true, false, false, true])
  })
})

describe('states', () => {
  it('shows real numbers, an error with retry, and "not switched on" before the migration', async () => {
    const a = await open('dashboard'); await waitFor(() => hasText(a.host, '1 not confirmed yet')); expect(hasText(a.host, '₦50 more is held')).toBe(true); await click(byRole(a.host, 'button', 'Send New SMS')); await waitFor(() => hasText(a.host, '1. Who should get it?')); await a.unmount()
    const r = await open('reports'); await waitFor(() => hasText(r.host, '75% of 8 with a final report')); expect(byRole(r.host, 'tab', 'History').getAttribute('aria-selected')).toBe('true'); await r.unmount()
    const e = await open('dashboard', { repo: fakeSms({ dashboard: vi.fn(async () => { throw new Error('Supabase error (500): boom') }) }) }); await waitFor(() => hasText(e.host, 'boom')); await e.unmount()
    const u = await open('dashboard', { repo: fakeSms({ dashboard: vi.fn(async () => { throw new Error('Could not find the function public.sms_dashboard') }) }) }); await waitFor(() => hasText(u.host, 'Bulk SMS has not been applied')); await u.unmount()
  })
  it('says why sending is not possible, and says so in test mode', async () => {
    const a = await open('compose', { repo: fakeSms({ options: vi.fn(async () => options({ problem: 'sending_disabled' })) }) }); await waitFor(() => hasText(a.host, 'switched off for everyone')); await a.unmount()
    const b = await open('compose', { repo: fakeSms({ options: vi.fn(async () => options({ test_mode: true })) }) }); await waitFor(() => hasText(b.host, 'none reaches a phone')); await b.unmount()
  })
})

describe('composing', () => {
  async function filled(repo) {
    const p = await open('compose', { repo }); await waitFor(() => hasText(p.host, 'Preview'))
    await type(byLabel(p.host, 'Message'), 'Hello '); await click(byRole(p.host, 'button', 'Add customer name'))
    await waitFor(() => hasText(p.host, 'Hello Person 1'))
    return p
  }
  it('previews a real person, shows the cost, reviews on the server, and confirms exactly what was shown', async () => {
    const p = await filled(fakeSms())
    expect(hasText(p.host, /Stop: .*\/o\//)).toBe(true)
    expect(hasText(p.host, 'Customers will see it from HopePharm')).toBe(true); expect(hasText(p.host, '₦980')).toBe(true) // two people, one part each, before the server is asked
    await click(byRole(p.host, 'button', 'Send Now')); await waitFor(() => hasText(document.body, 'Send this message?'))
    expect(p.repo.saveDraft.mock.calls[0][2]).toMatchObject({ title: expect.stringMatching(/^All customers, \d/), purpose: 'marketing', body: 'Hello {{customer_name}}', fallback_name: 'Customer', sender_id: 's1', segment: { type: 'all' } })
    expect(hasText(document.body, 'Hello Oluwadamilola')).toBe(true); expect(hasText(document.body, '₦970')).toBe(true); expect(p.repo.confirm).not.toHaveBeenCalled()
    await click(byRole(document.body, 'button', 'Send to 2 for ₦30')); await waitFor(() => hasText(p.host, 'Your message is queued. Sending starts shortly.'))
    expect(p.repo.confirm).toHaveBeenCalledWith(p.repo.saveDraft.mock.calls[0][1], { version: 3, cost_kobo: 3000, recipients: 2, scheduledAt: null })
    await waitFor(() => hasText(p.host, 'Results')); await p.unmount()
  })
  it('schedules in the business time zone, and offers a new summary when the cost changed', async () => {
    const confirm = vi.fn().mockRejectedValueOnce(Object.assign(new Error('The cost changed'), { code: 'quote_changed' })).mockResolvedValue({ ok: true, status: 'scheduled' })
    const p = await filled(fakeSms({ confirm })); await click(byRole(p.host, 'button', 'Schedule Message')); await waitFor(() => hasText(document.body, 'Schedule this message'))
    await click(byRole(document.body, 'button', /Schedule to 2/)); expect(confirm).not.toHaveBeenCalled(); await type(byLabel(document.body, 'Date and time (Africa/Lagos)'), '2027-02-01T09:00'); await click(byRole(document.body, 'button', /Schedule to 2/))
    expect(confirm.mock.calls[0][1].scheduledAt).toBe('2027-02-01T08:00:00.000Z')
    await click(byRole(document.body, 'button', 'Show the new summary')); expect(p.repo.quote).toHaveBeenCalledTimes(2); expect(queryByRole(document.body, 'button', /Schedule to 2/)).toBeTruthy(); await p.unmount()
  })
  it('a blocked campaign cannot be confirmed, and a bad template never reaches the server', async () => {
    const p = await filled(fakeSms({ quote: vi.fn(async () => quote({ blocked: 'insufficient_balance', blocked_text: 'Your SMS balance is too low' })) }))
    await click(byRole(p.host, 'button', 'Send Now')); await waitFor(() => hasText(document.body, 'balance is too low')); expect(byRole(document.body, 'button', /Send to 2/).disabled).toBe(true); await p.unmount()
    const q = await filled(fakeSms()); await type(byLabel(q.host, 'Message'), 'Reply STOP to end'); await click(byRole(q.host, 'button', 'Send Now')); expect(q.repo.saveDraft).not.toHaveBeenCalled(); expect(hasText(q.host, 'Replies to these messages are not received')).toBe(true); await q.unmount()
  })
  it('takes people out and refill wording cannot be edited', async () => {
    const p = await open('compose'); await waitFor(() => hasText(p.host, '3 matched'))
    await click(byRole(p.host, 'button', 'Remove Person 1')); await waitFor(() => p.repo.audience.mock.calls.at(-1)[1].exclude_ids?.[0] === 'c1'); expect(hasText(p.host, '1 left out by you')).toBe(true)
    await click(byLabel(p.host, 'Refill due')); expect(hasText(p.host, 'wording of refill reminders is fixed')).toBe(true); expect(p.host.querySelector('textarea')).toBeNull(); await p.unmount()
  })
})

describe('access', () => {
  const withOptions = (over) => fakeSms({ options: vi.fn(async () => options(over)) })
  it('a business waiting for approval, or refused, has no Bulk SMS; nothing is offered', async () => {
    for (const [access, problem, text] of [['pending', 'business_pending', 'starts when CareHub approves'], ['rejected', 'business_rejected', 'for approved businesses']]) { const p = await open('compose', { repo: withOptions({ access, problem }) }); await waitFor(() => hasText(p.host, text)); expect(allByRole(p.host, 'tab')).toHaveLength(0); await p.unmount() }
  })
  it('suspended or stopped: no composer, and history and credit stay open', async () => {
    for (const [access, problem, text] of [['suspended', 'business_suspended', 'account is suspended'], ['restricted', 'sms_restricted', 'has stopped SMS']]) {
      const p = await open('compose', { repo: withOptions({ access, problem }) }); await waitFor(() => hasText(p.host, text)); expect(queryByRole(p.host, 'button', 'Send Now')).toBeNull(); await click(byRole(p.host, 'button', 'See history')); await waitFor(() => hasText(p.host, '6 of 9 sent')); expect(queryByRole(p.host, 'button', /again/)).toBeNull(); await p.unmount()
    }
  })
  it('works before the database update: no saved messages or permission button, and sending as before', async () => {
    const p = await open('compose', { repo: withOptions({ access: undefined, templates: undefined }) }); await waitFor(() => queryByRole(p.host, 'button', 'Send Now')); await waitFor(() => hasText(p.host, '1 person is left out')); expect(hasText(p.host, 'saved message')).toBe(false); expect(queryByRole(p.host, 'button', 'Record permission')).toBeNull(); await p.unmount()
  })
})

describe('the shorter composer', () => {
  const ready = async (repo = fakeSms(), props) => { const p = await open('compose', { repo, ...props }); await waitFor(() => hasText(p.host, '2 can receive it')); return p }
  it('too little credit: says how much is short, saves the message and goes to Credit', async () => {
    const p = await ready(fakeSms({ options: vi.fn(async () => options({ available_kobo: 500 })) })); await type(byLabel(p.host, 'Message'), 'Hello'); await waitFor(() => hasText(p.host, 'Your balance is ₦15 short')); await click(byRole(p.host, 'button', 'Buy credit'))
    await waitFor(() => hasText(p.host, 'Your message is saved. Buy credit here')); expect(p.repo.saveDraft).toHaveBeenCalledTimes(1); expect(where.search).toBe('?tab=wallet'); await p.unmount()
  })
  it('someone who may not buy credit is told who to ask', async () => { const p = await ready(fakeSms({ options: vi.fn(async () => options({ available_kobo: 500 })) }), { role: 'Clerk', perms: { canSendSms: true } }); await type(byLabel(p.host, 'Message'), 'Hello'); await waitFor(() => hasText(p.host, 'Ask someone who can buy')); expect(queryByRole(p.host, 'button', 'Buy credit')).toBeNull(); expect(queryByRole(p.host, 'button', /Upload/)).toBeNull(); await p.unmount() })
  it('uses, saves and protects saved messages', async () => {
    const p = await ready(); await type(byLabel(p.host, 'Start from a saved message'), 't1'); expect(byLabel(p.host, 'Message').value).toBe('We are open on Saturday.')
    await type(byLabel(p.host, 'Message'), 'Something new'); await click(byRole(p.host, 'button', 'Save this message for later')); await type(byLabel(document.body, 'Name'), 'News'); await click(byRole(document.body, 'button', 'Save')); expect(p.repo.saveTemplate.mock.calls[0].slice(2)).toEqual(['News', 'Something new'])
    await type(byLabel(p.host, 'Message'), 'My own words'); await type(byLabel(p.host, 'Start from a saved message'), 't1'); expect(byLabel(p.host, 'Message').value).toBe('My own words'); await click(byRole(document.body, 'button', 'Replace')); expect(byLabel(p.host, 'Message').value).toBe('We are open on Saturday.'); await p.unmount()
  })
  it('records permission for everyone without it only after the declaration, and counts again', async () => {
    const p = await ready(); await click(byRole(p.host, 'button', 'Record permission')); const save = () => click(allByRole(document.body, 'button', 'Record permission').at(-1)); await type(byLabel(document.body, 'How they told you'), 'written_form'); await type(byLabel(document.body, 'Where are the records kept?'), 'Registration forms'); await save(); expect(p.repo.recordConsentFor).not.toHaveBeenCalled()
    const reads = p.repo.audience.mock.calls.length; await click(byLabel(document.body, /Each of these people agreed/)); await save(); expect(p.repo.recordConsentFor.mock.calls[0][1]).toEqual({ segment: { type: 'all' }, purpose: 'marketing', method: 'written_form', source: 'Registration forms', obtainedOn: todayIn() }); await waitFor(() => p.repo.audience.mock.calls.length > reads); await p.unmount()
  })
  it('an uploaded list chooses everyone in it, customers included', async () => {
    const p = await ready(); await click(byLabel(p.host, 'Uploaded contacts')); await click(byRole(p.host, 'button', 'Upload an Excel or CSV list'))
    const input = document.body.querySelector('input[type="file"]'); Object.defineProperty(input, 'files', { value: [new File(['Name,Phone\nAda,08030000001\nBad,12\n'], 'list.csv', { type: 'text/csv' })] }); await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) }); await waitFor(() => hasText(document.body, '1 ready'))
    await type(byLabel(document.body, 'Where did these contacts come from?'), 'Branch register 2026'); await click(byLabel(document.body, /collected these details lawfully/)); await click(byRole(document.body, 'button', 'Upload 1 contacts')); await waitFor(() => hasText(p.host, '2 chosen')); expect(p.repo.peopleByPhone).toHaveBeenCalledWith('b1', ['+2348030000001']); await p.unmount()
  })
  const nobody = () => quote({ counts: { matched: 1, eligible: 0, duplicate: 0, missing_phone: 0, invalid_phone: 0, suppressed: 0, no_consent: 1 }, recipients: 0, segments: 0, cost_kobo: 0, examples: [], blocked: 'no_recipients', blocked_text: 'Nobody in this selection can receive the message.' })
  it('nobody can receive it: says why, and opens the permission form from there', async () => {
    const p = await ready(fakeSms({ quote: vi.fn(async () => nobody()) })); await type(byLabel(p.host, 'Message'), 'Hello'); await click(byRole(p.host, 'button', 'Send Now')); await waitFor(() => hasText(document.body, '1 person has no SMS permission on record. If they already agreed, record it, then send.'))
    expect(hasText(document.body, 'Nobody in this selection')).toBe(false); expect(queryByRole(document.body, 'button', /^Send to/)).toBeNull(); expect(hasText(document.body, 'Total cost')).toBe(false)
    await click(allByRole(document.body, 'button', 'Record permission').at(-1)); await waitFor(() => hasText(document.body, 'Record permission for 1 person')); expect(hasText(document.body, 'Nobody can receive this yet')).toBe(false); await p.unmount()
  })
  it('someone who may not manage contacts is told who can record it', async () => {
    const p = await ready(fakeSms({ quote: vi.fn(async () => nobody()) }), { role: 'Clerk', perms: { canSendSms: true } }); await type(byLabel(p.host, 'Message'), 'Hello'); await click(byRole(p.host, 'button', 'Send Now')); await waitFor(() => hasText(document.body, 'ask someone who manages SMS contacts')); expect(queryByRole(document.body, 'button', 'Record permission')).toBeNull(); await p.unmount()
  })
  it('a held message says so and never claims it was sent', async () => {
    const held = { campaign: campaign({ status: 'paused', status_reason: 'under_review', started_at: null, accepted: 0, delivered: 0 }), found: 0, recipients: [] }; const p = await ready(fakeSms({ confirm: vi.fn(async () => ({ ok: true, status: 'paused', review: true })), campaign: vi.fn(async () => held) })); await type(byLabel(p.host, 'Message'), 'Send us your PIN'); await click(byRole(p.host, 'button', 'Send Now')); await waitFor(() => hasText(document.body, 'Send this message?')); await click(byRole(document.body, 'button', 'Send to 2 for ₦30'))
    await waitFor(() => hasText(p.host, 'On hold')); expect(hasText(p.host, 'CareHub is checking your message')).toBe(true); expect(queryByRole(p.host, 'button', 'Resume')).toBeNull(); expect(queryByRole(p.host, 'button', 'Cancel sending')).toBeTruthy(); await p.unmount()
  })
})

describe('recipients', () => {
  it('records permission for the people ticked, with evidence', async () => {
    const p = await open('recipients'); await waitFor(() => hasText(p.host, '1 without permission'))
    await click(byLabel(p.host, 'Choose Person 2')); await click(byRole(p.host, 'button', 'Record permission')); await click(byRole(document.body, 'button', 'Save')); expect(p.repo.recordConsent).not.toHaveBeenCalled()
    await type(byLabel(document.body, 'How they told you'), 'written_form'); await type(byLabel(document.body, 'Where is the record kept?'), 'Front desk file'); await click(byRole(document.body, 'button', 'Save'))
    expect(p.repo.recordConsent.mock.calls[0][1]).toMatchObject({ clientIds: ['c2'], contactIds: [], purpose: 'marketing', status: 'granted', method: 'written_form',
      obtainedOn: todayIn() }) // no date given: today where the business is, never the server's date
    await p.unmount()
  })
  it('imports only after the columns, source and declaration are given', async () => {
    const p = await open('recipients'); await waitFor(() => hasText(p.host, '3 matched')); await click(byRole(p.host, 'button', 'Upload contacts'))
    const input = document.body.querySelector('input[type="file"]'); Object.defineProperty(input, 'files', { value: [new File(['Who,Contact number,Consent\nAda,08030000001,yes\nBad,12,\n'], 'list.csv', { type: 'text/csv' })] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) }); await waitFor(() => hasText(document.body, 'Choose the name and phone columns'))
    await type(byLabel(document.body, 'Name column'), '0'); await type(byLabel(document.body, 'Phone column'), '1'); await waitFor(() => hasText(document.body, '1 ready')); expect(hasText(document.body, 'Not a Nigerian mobile number')).toBe(true)
    const go = () => click(byRole(document.body, 'button', 'Upload 1 contacts')); await go(); expect(p.repo.importContacts).not.toHaveBeenCalled()
    await type(byLabel(document.body, 'Where did these contacts come from?'), 'Branch register 2026'); await type(byLabel(document.body, 'How did they agree to marketing?'), 'written_form'); await go(); expect(p.repo.importContacts).not.toHaveBeenCalled()
    await click(byLabel(document.body, /collected these details lawfully/)); await go(); await waitFor(() => hasText(document.body, 'Upload finished'))
    expect(p.repo.importContacts.mock.calls[0][2]).toMatchObject({ method: 'written_form', rows: [{ name: 'Ada', phone: '08030000001', marketing_consent: true }, { name: 'Bad', phone: '12', marketing_consent: false }] }); await p.unmount()
  })
})

describe('wallet', () => {
  it('shows the fee, goes to Paystack, and says credit comes after confirmation', async () => {
    const redirect = vi.fn(); const p = await open('wallet', { redirect }); await waitFor(() => hasText(p.host, 'Starter'))
    await click(byLabel(p.host, /Starter/)); await waitFor(() => hasText(p.host, 'You pay ₦5,500')); await click(byRole(p.host, 'button', 'Pay with Paystack'))
    expect(p.repo.recharge.mock.calls[0][1]).toMatchObject({ packageId: 'p1', amountKobo: null }); expect(redirect).toHaveBeenCalledWith('https://checkout.paystack.com/x'); await p.unmount()
  })
  const both = (wallet = {}) => async () => { const w = await fakeSms().wallet(); return { ...w, recharge: { ...w.recharge, wallet: { enabled: true, allowed: true, spendable_kobo: 1_340_000, balance_kobo: 1_840_000, daily_cap_kobo: 10_000_000, ...wallet } } } }
  it('the owner can pay from the business wallet with their PIN; a lost answer repeats the same request', async () => {
    const payFromWallet = vi.fn().mockRejectedValueOnce(new Error('Network error.')).mockResolvedValue({ ok: true, reference: 'ch_smsbw_1', paid_kobo: 500_000, credited_kobo: 500_000 })
    const p = await open('wallet', { repo: fakeSms({ wallet: vi.fn(both()), payFromWallet }) }); await waitFor(() => hasText(p.host, 'Business wallet')); expect(hasText(p.host, '₦13,400 can be used')).toBe(true)
    await click(byLabel(p.host, /Starter/)); expect(byRole(p.host, 'button', 'Pay').disabled).toBe(true); await click(byLabel(p.host, /Business wallet/)); expect(hasText(p.host, '₦5,000 of your wallet balance cannot be used here')).toBe(true)
    const go = () => click(byRole(p.host, 'button', 'Pay ₦5,000 from business wallet')); await go(); expect(payFromWallet).not.toHaveBeenCalled(); expect(hasText(p.host, 'Enter your withdrawal PIN')).toBe(true)
    await type(byLabel(p.host, /Withdrawal PIN/), '2468'); await go(); await waitFor(() => hasText(p.host, 'Network error.')); await type(byLabel(p.host, /Withdrawal PIN/), '2468'); await go(); await waitFor(() => hasText(p.host, 'was paid from your business wallet'))
    const [first, second] = payFromWallet.mock.calls.map((c) => c[1]); expect(first).toMatchObject({ packageId: 'p1', amountKobo: null, pin: '2468' }); expect(second.requestId).toBe(first.requestId); expect(p.repo.recharge).not.toHaveBeenCalled(); await p.unmount()
  })
  it('someone who is not the owner, or before it is switched on, sees Paystack only', async () => {
    for (const w of [{ allowed: false, spendable_kobo: null, balance_kobo: null }, { enabled: false }]) { const p = await open('wallet', { repo: fakeSms({ wallet: vi.fn(both(w)) }) }); await waitFor(() => hasText(p.host, 'Pay with Paystack')); expect(hasText(p.host, 'can be used')).toBe(false); await p.unmount() }
  })
  it('refuses an amount outside the limits', async () => {
    const p = await open('wallet'); await waitFor(() => hasText(p.host, 'Another amount')); await click(byLabel(p.host, 'Another amount')); await type(byLabel(p.host, 'Amount in naira'), '50'); await click(byRole(p.host, 'button', 'Pay with Paystack')); expect(p.repo.recharge).not.toHaveBeenCalled(); expect(hasText(p.host, 'Enter an amount from ₦100')).toBe(true); await p.unmount()
  })
  it('verifies once on return, and an unconfirmed payment is never shown as credited', async () => {
    const p = await open('wallet', { extra: '&reference=ch_sms_1&trxref=ch_sms_1' }); await waitFor(() => hasText(p.host, '₦1,000 was added')); expect(p.repo.verifyRecharge).toHaveBeenCalledTimes(1); await p.unmount()
    const q = await open('wallet', { extra: '&reference=x', repo: fakeSms({ verifyRecharge: vi.fn(async () => { throw new Error('Not confirmed yet.') }) }) }); await waitFor(() => hasText(q.host, 'Not confirmed yet.')); expect(hasText(q.host, 'was added')).toBe(false); await q.unmount()
  })
})

describe('history', () => {
  it('opens a campaign and keeps accepted and delivered apart', async () => {
    const p = await open('history'); await waitFor(() => hasText(p.host, '6 of 9 sent')); await click(byRole(p.host, 'button', 'January offer')); await waitFor(() => hasText(p.host, '9 of 10')); expect(hasText(p.host, 'Partially delivered')).toBe(true); expect(hasText(p.host, 'The network did not deliver it.')).toBe(true); await p.unmount()
  })
  it('asks before cancelling and hides actions from a viewer', async () => {
    const repo = fakeSms({ campaign: vi.fn(async () => ({ campaign: campaign({ status: 'scheduled', started_at: null }), found: 0, recipients: [] })) })
    const p = await open('history', { repo }); await waitFor(() => hasText(p.host, 'January offer')); await click(byRole(p.host, 'button', 'January offer')); await waitFor(() => queryByRole(p.host, 'button', 'Cancel sending')); await click(byRole(p.host, 'button', 'Cancel sending')); expect(repo.campaignAction).not.toHaveBeenCalled()
    await click(allByRole(document.body, 'button', 'Cancel sending').at(-1)); expect(repo.campaignAction).toHaveBeenCalledWith('b1', 'k1', 'cancel'); await p.unmount()
    const v = await open('history', { role: 'Clerk', perms: { canViewSms: true }, repo }); await waitFor(() => hasText(v.host, 'January offer')); await click(byRole(v.host, 'button', 'January offer')); await waitFor(() => hasText(v.host, 'Summary')); expect(queryByRole(v.host, 'button', 'Cancel sending')).toBeNull(); expect(queryByRole(v.host, 'button', 'Export')).toBeNull(); await v.unmount()
  })
})

describe('keeping its place when the app remounts the page', () => {
  const draft = (over = {}) => ({ campaign: campaign({ status: 'draft', title: 'Test', purpose: 'service', route: 'transactional', sender_id: 's3', confirmed_at: null, started_at: null, segment_type: 'selected', segment: { type: 'selected', client_ids: ['c1'] }, body: 'Hello {{customer_name}}', ...over }), found: 0, recipients: [] })
  const withSender = () => options({ senders: [{ id: 's3', sender: 'CareHub', route: 'transactional', status: 'approved', usable: true, networks: [] }] })
  const ready = (c) => fakeSms({ campaign: vi.fn(async () => c), options: vi.fn(async () => withSender()) })
  it('opens a saved draft from the list, edits it and sends it as the same campaign', async () => {
    const p = await open('history', { repo: ready(draft()) }); await waitFor(() => hasText(p.host, 'January offer')); await click(byRole(p.host, 'button', 'January offer'))
    await waitFor(() => queryByRole(p.host, 'button', 'Continue editing')); await click(byRole(p.host, 'button', 'Continue editing'))
    await waitFor(() => queryByRole(p.host, 'button', 'Send Now')); expect(where.search).toBe('?tab=compose&campaign=k1')
    expect(byLabel(p.host, 'Name').value).toBe('Test'); expect(byLabel(p.host, /something they asked for/).checked).toBe(true); expect(hasText(p.host, 'from CareHub')).toBe(true)
    await click(byRole(p.host, 'button', 'Send Now')); await waitFor(() => hasText(document.body, 'Send this message?'))
    expect(p.repo.saveDraft.mock.calls[0].slice(1)).toEqual(['k1', expect.objectContaining({ purpose: 'service', sender_id: 's3', segment: { type: 'selected', client_ids: ['c1'] } })])
    await click(byRole(document.body, 'button', 'Send to 2 for ₦30')); await waitFor(() => hasText(p.host, 'Your message is queued')); expect(p.repo.confirm.mock.calls[0][0]).toBe('k1'); expect(where.search).toBe('?tab=history&campaign=k1'); await p.unmount()
  })
  it('a refresh returns to the same campaign, and another tab leaves it', async () => {
    const p = await open('history', { extra: '&campaign=k1' }); await waitFor(() => hasText(p.host, '9 of 10')); await click(byRole(p.host, 'tab', 'Credit')); await waitFor(() => hasText(p.host, 'Starter')); expect(where.search).toBe('?tab=wallet'); await p.unmount()
  })
  it('never opens the editor on a sent campaign or on wording the person cannot read', async () => {
    for (const c of [{ campaign: campaign(), found: 0, recipients: [] }, draft({ content_hidden: true, body: undefined, segment: undefined })]) {
      const p = await open('compose', { extra: '&campaign=k1', repo: ready(c) }); await waitFor(() => hasText(p.host, 'This message cannot be edited')); expect(queryByRole(p.host, 'button', 'Save draft')).toBeNull(); await p.unmount()
    }
  })
  it('"Use again" starts a new campaign, never the old one', async () => {
    const p = await open('history', { extra: '&campaign=k1' }); await waitFor(() => queryByRole(p.host, 'button', 'Use again')); await click(byRole(p.host, 'button', 'Use again'))
    await waitFor(() => queryByRole(p.host, 'button', 'Save draft')); expect(byLabel(p.host, 'Message').value).toBe('Hello'); await click(byRole(p.host, 'button', 'Save draft')); expect(p.repo.saveDraft.mock.calls[0][1]).not.toBe('k1'); await p.unmount()
  })
  it('people chosen under Contacts are still chosen in the composer', async () => {
    const p = await open('recipients'); await waitFor(() => hasText(p.host, 'Person 1')); await click(byLabel(p.host, 'Choose Person 1')); await click(byRole(p.host, 'button', 'Message them'))
    await waitFor(() => hasText(p.host, '1 chosen')); expect(hasText(p.host, 'Preview')).toBe(true); await p.unmount()
  })
  it('says a deleted draft is deleted, back on the list', async () => {
    const p = await open('history', { extra: '&campaign=k1', repo: ready(draft()) }); await waitFor(() => queryByRole(p.host, 'button', 'Delete draft')); await click(byRole(p.host, 'button', 'Delete draft')); await click(allByRole(document.body, 'button', /Delete/).at(-1))
    await waitFor(() => hasText(p.host, 'Draft deleted')); expect(where.search).toBe('?tab=history'); await p.unmount()
  })
})

describe('the opt-out page', () => {
  const show = (ask) => mount(<MemoryRouter initialEntries={['/o/abcdefghijkm']}><Routes><Route path='/o/:token' element={<OptOutPage ask={ask} />} /></Routes></MemoryRouter>)
  it('changes nothing until a button is pressed', async () => {
    const ask = vi.fn(async (t, scope) => ({ found: true, business: 'Hope Pharmacy', phone: '+234803***01', opted_out: scope ? [scope] : [] })); const p = await show(ask); await waitFor(() => hasText(p.host, 'Messages from Hope Pharmacy')); expect(ask.mock.calls).toEqual([['abcdefghijkm', undefined]])
    await click(byRole(p.host, 'button', 'Stop marketing messages')); expect(ask.mock.calls[1]).toEqual(['abcdefghijkm', 'marketing']); await waitFor(() => hasText(p.host, 'will not receive marketing')); await p.unmount()
    const q = await show(async () => ({ found: false })); await waitFor(() => hasText(q.host, 'This link is not valid')); await q.unmount()
  })
})

describe('the CareHub admin panel', () => {
  it('needs a reason for every change and never shows a key', async () => {
    const admin = { alerts: vi.fn(async () => adminAlerts()), overview: vi.fn(async () => adminOverview), health: vi.fn(async () => ({ live_sending: false, worker_secret: true, providers: [{ key: 'sendozi', adapter: true, key_present: false, webhook_secret_present: false, problem: 'key_missing' }] })), usage: vi.fn(async () => usage()), saveSettings: vi.fn(async () => {}), resolveUnknown: vi.fn(async () => {}), addPrice: vi.fn(async () => {}), wallets: vi.fn(async () => ({ total: 0, rows: [] })) }
    const p = await mount(<SmsAdmin repo={{ admin }} />); await waitFor(() => hasText(p.host, 'Delivery by provider')); await click(byRole(p.host, 'tab', 'Switches and health')); await waitFor(() => hasText(p.host, 'Not allowed'))
    await click(byRole(p.host, 'button', 'Settle Offer')); await type(byLabel(document.body, /What do the provider/), 'no'); await click(byRole(document.body, 'button', 'Save')); expect(admin.resolveUnknown).not.toHaveBeenCalled()
    await type(byLabel(document.body, 'Reason'), 'Checked the provider log'); await click(byRole(document.body, 'button', 'Save')); expect(admin.resolveUnknown).toHaveBeenCalledWith('k9', false, 'Checked the provider log')
    await click(byRole(p.host, 'tab', 'Providers')); expect(hasText(p.host, 'Missing (SMS_SENDOZI_API_KEY)')).toBe(true)
    await click(byRole(p.host, 'tab', 'Prices and packages')); await click(byRole(p.host, 'button', 'New price')); await type(byLabel(document.body, 'Route'), 'promotional'); await type(byLabel(document.body, 'Provider cost for one SMS part (naira)'), '7'); await type(byLabel(document.body, 'VAT on provider cost (%)'), '7.5'); await type(byLabel(document.body, 'Selling price for one SMS part (naira)'), '10.50'); await type(byLabel(document.body, 'Reason'), 'Pilot price for testing'); await click(byRole(document.body, 'button', 'Set price'))
    expect(admin.addPrice.mock.calls[0][0]).toMatchObject({ provider_cost_kobo: 700, provider_vat_bps: 750, selling_price_kobo: 1050, selling_vat_bps: 0 }); await p.unmount()
  })
})

describe('the admin overview', () => {
  const setup = async () => { const admin = { usage: vi.fn(async () => usage()), overview: vi.fn(async () => adminOverview), health: vi.fn(async () => ({ live_sending: true, worker_secret: true, providers: [] })), alerts: vi.fn(async () => adminAlerts({ open: [], critical: 0 })), review: vi.fn(async () => ({})), restrict: vi.fn(async () => {}), wallets: vi.fn(async () => ({ total: 1, rows: [{ id: 'b1', name: 'Hope Pharmacy', available_kobo: 0, reserved_kobo: 0, access: 'active', restricted: false, sent_30_days: 40 }] })) }; const p = await mount(<SmsAdmin repo={{ admin, wallet: vi.fn() }} />); await waitFor(() => hasText(p.host, 'Held for review')); return { ...p, admin } }
  const reason = async (button) => { await type(byLabel(document.body, 'Reason'), 'Spoke to the owner today'); await click(allByRole(document.body, 'button', button).at(-1)) }
  it('shows use, delivery by provider and what was held; releasing needs a reason', async () => {
    const p = await setup(); for (const t of ['41 can use Bulk SMS', '86%', 'Reply with your PIN', 'Sent scam messages']) expect(hasText(p.host, t), t).toBe(true)
    await click(byRole(p.host, 'button', 'Release')); await click(allByRole(document.body, 'button', 'Release').at(-1)); expect(p.admin.review).not.toHaveBeenCalled(); await reason('Release'); expect(p.admin.review).toHaveBeenCalledWith('k5', true, 'Spoke to the owner today'); await p.unmount()
  })
  it('never calls the usage function before the database has it', async () => {
    const admin = { usage: vi.fn(), overview: vi.fn(async () => ({ ...adminOverview, settings: { ...adminOverview.settings, review_daily_messages: undefined } })), health: vi.fn(async () => ({ providers: [] })), alerts: vi.fn(async () => adminAlerts({ open: [], critical: 0 })) }
    const p = await mount(<SmsAdmin repo={{ admin }} />); await waitFor(() => hasText(p.host, 'has not been applied')); expect(admin.usage).not.toHaveBeenCalled(); await p.unmount()
  })
  it('restores one business and stops another, with a reason, and has no campaign approvals or pilot switch', async () => {
    const p = await setup(); await click(byRole(p.host, 'button', 'Restore SMS for Bad Shop')); await reason('Restore SMS'); expect(p.admin.restrict).toHaveBeenCalledWith('b2', false, 'Spoke to the owner today')
    await click(byRole(p.host, 'tab', 'Businesses')); await waitFor(() => hasText(p.host, 'Sent in 30 days')); await click(byRole(p.host, 'button', 'Stop SMS for Hope Pharmacy')); await reason('Stop SMS'); expect(p.admin.restrict).toHaveBeenLastCalledWith('b1', true, 'Spoke to the owner today')
    await click(byRole(p.host, 'tab', 'Switches and health')); await click(byRole(p.host, 'button', 'Change')); expect(hasText(document.body, 'Pilot')).toBe(false); await p.unmount()
  })
})

describe('permission wording', () => {
  it('shows each version, says what is stored, and saves only the three settings', async () => {
    const p = await open('settings'); await waitFor(() => hasText(p.host, 'Every version of the wording')); await waitFor(() => hasText(p.host, '2 (in use)'))
    expect(hasText(p.host, /Version 2, saved .* by Ada/)).toBe(true); expect(hasText(p.host, 'In use before')).toBe(true); expect(hasText(p.host, 'Not known')).toBe(true)
    await type(byLabel(p.host, 'Wording'), 'New words'); await click(byRole(p.host, 'button', 'Save settings')); expect(p.repo.saveSettings.mock.calls[0]).toEqual(['b1', { opt_out_method: 'link', opt_out_contact: null, consent_wording: 'New words' }]); await p.unmount()
  })
  it('promises nothing the database does not keep yet', async () => {
    const o = options(); o.settings = { opt_out_method: 'link', opt_out_contact: null, consent_wording: 'Old', consent_version: 1 }
    const p = await open('settings', { repo: fakeSms({ options: vi.fn(async () => o) }) }); await waitFor(() => hasText(p.host, 'Only the latest words are kept')); expect(hasText(p.host, 'Every version')).toBe(false); expect(p.repo.wordings).not.toHaveBeenCalled(); await p.unmount()
  })
  it('permission records show the words, and say so when they were never kept', async () => {
    const p = await open('recipients'); await waitFor(() => hasText(p.host, 'Not kept: recorded before CareHub stored wording (it was filed as version 1)')); expect(hasText(p.host, 'Version 2, saved after the person agreed')).toBe(true); expect(hasText(p.host, 'Keep the original form')).toBe(true)
    await type(byLabel(p.host, 'Name or phone number'), 'ada'); await click(byRole(p.host, 'button', 'Find records')); await waitFor(() => p.repo.consentRecords.mock.calls.at(-1)[1] === 'ada')
    await click(byLabel(p.host, 'Choose Person 1')); await click(byRole(p.host, 'button', 'Record permission')); expect(hasText(document.body, /current permission wording, version 2: “May we send you offers by SMS\?”/)).toBe(true); await p.unmount()
  })
  it('someone who may not manage contacts sees no records', async () => { const p = await open('recipients', { role: 'Clerk', perms: { canViewSms: true, canSendSms: true } }); await waitFor(() => hasText(p.host, 'Customer groups')); expect(p.repo.consentRecords).not.toHaveBeenCalled(); await p.unmount() })
})

describe('the admin alerts', () => {
  const setup = async (over = {}) => {
    const admin = { usage: vi.fn(async () => usage()), overview: vi.fn(async () => adminOverview), health: vi.fn(async () => ({ live_sending: false, worker_secret: true, providers: [] })), alerts: vi.fn(async () => adminAlerts()), checkNow: vi.fn(async () => ({ ok: true })), alertAction: vi.fn(async () => {}), saveProvider: vi.fn(async () => {}), wallets: vi.fn(async () => ({ total: 0, rows: [] })),
      campaign: vi.fn(async () => ({ id: 'k9', title: 'Offer', business: 'Hope Pharmacy', status: 'needs_reconciliation', recipients: { unknown: 3 }, batches: [{ id: 'q1', seq: 1, status: 'unknown', attempts: 2, last_error: 'timeout' }] })), ...over }
    const wallet = vi.fn(async () => ({ transactions: [] })); const p = await mount(<SmsAdmin repo={{ admin, wallet }} />); return { ...p, admin, wallet }
  }
  it('a critical alert is announced on the overview; the panel shows what is wrong, what to do, and the numbers', async () => {
    const p = await setup(); await waitFor(() => hasText(p.host, 'One critical alert needs attention: The SMS worker does not answer')); await click(byRole(p.host, 'button', 'Open alerts'))
    for (const t of ['Check that CareHub is deployed.', 'Failing', 'Waiting offer, Hope Pharmacy', 'Without a final report', 'provider_balance', 'The check no longer finds this problem.', 'Times found']) expect(hasText(p.host, t), t).toBe(true); await p.unmount()
  })
  it('acknowledging and closing need a reason; the campaign opens without its words', async () => {
    const p = await setup(); await waitFor(() => hasText(p.host, 'Open alerts')); await click(byRole(p.host, 'button', 'Open alerts'))
    await click(byRole(p.host, 'button', 'Open campaign')); await waitFor(() => hasText(document.body, 'timeout')); expect(p.admin.campaign).toHaveBeenCalledWith('k9'); await click(allByRole(document.body, 'button', 'Close').at(-1))
    await click(allByRole(p.host, 'button', 'Acknowledge')[0]); await click(allByRole(document.body, 'button', 'Acknowledge').at(-1)); expect(p.admin.alertAction).not.toHaveBeenCalled()
    await type(byLabel(document.body, 'Reason'), 'Looking at the server now'); await click(allByRole(document.body, 'button', 'Acknowledge').at(-1)); expect(p.admin.alertAction).toHaveBeenCalledWith('a1', 'acknowledge', 'Looking at the server now')
    await click(byRole(p.host, 'button', 'Check now')); expect(p.admin.checkNow).toHaveBeenCalledTimes(1); await p.unmount()
  })
  it('a wallet alert opens that business\'s transactions', async () => {
    const p = await setup({ alerts: vi.fn(async () => adminAlerts({ open: [alert({ category: 'wallet', kind: 'wallet_mismatch', business_id: 'b1', business: 'Hope Pharmacy' })] })) }); await waitFor(() => hasText(p.host, 'Open alerts')); await click(byRole(p.host, 'button', 'Open alerts')); await click(byRole(p.host, 'button', 'Open wallet')); await waitFor(() => hasText(p.host, 'Transactions of Hope Pharmacy')); expect(p.wallet).toHaveBeenCalledWith('b1'); await p.unmount()
  })
  it('says so when nothing is watching, when the checks stopped, when e-mail fails, and when loading fails', async () => {
    const none = await setup({ alerts: vi.fn(async () => { throw new Error('Could not find the function public.sms_admin_alerts') }) }); await waitFor(() => hasText(none.host, 'Nothing is watching Bulk SMS yet')); await none.unmount()
    const bad = await setup({ alerts: vi.fn(async () => { throw new Error('boom') }) }); await waitFor(() => hasText(bad.host, 'The alerts could not be loaded')); await bad.unmount()
    const old = await setup({ alerts: vi.fn(async () => adminAlerts({ monitor: { ran_at: null, stale: true, email_error: 'The e-mail event is switched off' }, open: [], critical: 0, warning: 0 })) }); await waitFor(() => hasText(old.host, 'Delivery by provider')); await click(allByRole(old.host, 'tab').find((t) => t.textContent.includes('Alerts'))); await waitFor(() => hasText(old.host, 'The checks have not run')); expect(hasText(old.host, 'could not be queued')).toBe(true); expect(hasText(old.host, 'No critical alerts')).toBe(true); await old.unmount()
  })
  it('shows the provider\'s last failure, and going live never reuses an old approval by itself', async () => {
    const p = await setup({ overview: vi.fn(async () => ({ ...adminOverview, providers: [{ ...adminOverview.providers[0], status: 'sandbox', approval_reference: 'OLD-REF', approved_at: '2027-01-01T08:00:00Z', last_error_at: '2027-01-05T08:00:00Z', last_error: 'provider_balance' }] })) }); await waitFor(() => hasText(p.host, 'Delivery by provider')); await click(byRole(p.host, 'tab', 'Providers')); expect(hasText(p.host, /Last failure.*provider_balance/)).toBe(true)
    await click(byRole(p.host, 'button', 'Change')); expect(byLabel(document.body, /approval reference/).value).toBe(''); expect(hasText(document.body, 'Last recorded: OLD-REF')).toBe(true); await p.unmount()
  })
})

describe('one Business Wallet (after the switch-over)', () => {
  const one = (over = {}) => fakeSms({ options: vi.fn(async () => options({ unified_wallet: true, ...over })) })
  it('has no SMS credit page, shows the Business Wallet balance, and adds money in the one place', async () => {
    const repo = one(), o = await open('dashboard', { repo }); await waitFor(() => hasText(o.host, 'Business Wallet balance'))
    expect(queryByRole(o.host, 'tab', 'Credit')).toBeNull(); expect(hasText(o.host, /SMS credit|Buy credit/)).toBe(false)
    await click(byRole(o.host, 'button', 'Add Money')); expect(where.pathname).toBe('/dashboard/wallet'); expect(new URLSearchParams(where.search).get('next')).toBe('/dashboard/bulk-sms?tab=dashboard'); await o.unmount()
    const old = await open('wallet', { repo }); await waitFor(() => hasText(old.host, 'Business Wallet balance')); expect(byRole(old.host, 'tab', 'Overview').getAttribute('aria-selected')).toBe('true'); await old.unmount()
  })
  it('saves the message, asks for what is missing, and knows the way back to it', async () => {
    const p = await open('compose', { repo: one({ available_kobo: 500 }) }); await waitFor(() => hasText(p.host, 'Preview')); await type(byLabel(p.host, 'Message'), 'Hello'); await waitFor(() => hasText(p.host, '₦15 short of this message'))
    await click(byRole(p.host, 'button', 'Add Money')); await waitFor(() => where.pathname === '/dashboard/wallet')
    const q = new URLSearchParams(where.search), draft = p.repo.saveDraft.mock.calls[0][1]
    expect([q.get('add'), q.get('need'), q.get('next')]).toEqual(['1', '1500', `/dashboard/bulk-sms?tab=compose&campaign=${draft}`]); await p.unmount()
  })
  it('a member of staff is told to ask the owner, whatever their SMS switches', async () => {
    const p = await open('compose', { repo: one({ available_kobo: 500 }), role: 'Clerk', perms: { canSendSms: true, canManageSmsWallet: true } }); await waitFor(() => hasText(p.host, 'Preview')); await type(byLabel(p.host, 'Message'), 'Hello'); await waitFor(() => hasText(p.host, 'Ask the business owner to add money')); expect(queryByRole(p.host, 'button', 'Add Money')).toBeNull(); await p.unmount()
  })
})
