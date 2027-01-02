// The one business wallet on screen: after the switch-over only, for an owner and for someone who may only look.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { allByRole, byLabel, byRole, click, hasText, mount, queryByRole, type, waitFor } from '../../test/dom'

const post = vi.hoisted(() => vi.fn())
vi.mock('./walletRequest', () => ({ postWithSession: post, payoutClientOptions: { getToken: async () => null, fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }) } }))
vi.mock('./repositories', () => ({ walletRepository: { getWallet: vi.fn(async () => [{ available_balance: 300_000, held_balance: 0, spendable_balance: 180_000 }]), getTransactions: vi.fn(async () => []), getWithdrawals: vi.fn(async () => []), overview: vi.fn(), history: vi.fn(), adminOverview: vi.fn(), adminAdjust: vi.fn(async () => ({ ok: true })), adminSuspend: vi.fn(async () => null), adminSaveSettings: vi.fn(async () => null) } }))
vi.mock('./topupApi', async (original) => ({ ...(await original()), goToPaystack: vi.fn() }))
import Wallet from './Wallet'
import PlanFromWallet from './PlanFromWallet'
import WalletAdmin from './admin/WalletAdmin'
import { walletRepository as repo } from './repositories'
import { goToPaystack } from './topupApi'
import { addMoneyUrl, safeNext, suggestedAmounts } from './walletView'

const REF = 'ch_topup_b1_abcdef123456'
const overview = (over = {}) => ({ unified: true, available_kobo: 180_000, reserved_kobo: 12_000, funded_kobo: 500_000, spent_kobo: 308_000, earnings_kobo: 300_000, earnings_held_kobo: 48_000, movable_kobo: 250_000, suspended: false, limits: { min_kobo: 10_000, max_kobo: 20_000_000, move_daily_kobo: 10_000_000 },
  spending: [{ category: 'sms', spent_kobo: 200_000, refunded_kobo: 2_000 }, { category: 'subscription', spent_kobo: 108_000, refunded_kobo: 0 }],
  payments: [{ reference: REF, created_at: '2027-01-02T08:00:00Z', paid_kobo: 110_000, amount_kobo: 100_000, fee_kobo: 10_000, status: 'pending', purpose: 'business_wallet_topup' }, { reference: 'ch_old', created_at: '2027-01-01T08:00:00Z', paid_kobo: 11_000, amount_kobo: 10_000, fee_kobo: 1_000, status: 'settled', purpose: 'business_wallet_topup' }], ...over })
const row = (over = {}) => ({ id: 'w1', at: '2027-01-02T08:00:00Z', type: 'service_charge', category: 'sms', reference: 'sms:charge:1', description: 'SMS sent: January offer', credit_kobo: 0, debit_kobo: 3_000, moved_kobo: 0, status: 'successful', balance_after_kobo: 180_000, service_ref: 'k1', actor: null, before_switch: false, ...over })
let unified, verify, where
beforeEach(() => {
  vi.clearAllMocks(); unified = true
  verify = { ok: true, status: 200, data: { credited: true, newAvailable: 280_000 } }
  repo.overview.mockImplementation(async () => overview()); repo.history.mockImplementation(async () => ({ total: 60, rows: [row(), row({ id: 'p9', type: 'payment', category: 'funding', reference: 'ch_x', description: 'Payment started on Paystack', debit_kobo: 0, moved_kobo: 70_000, status: 'failed', balance_after_kobo: null, service_ref: null })] }))
  post.mockImplementation(async (path, body) => {
    if (path === '/api/business-wallet' && body.action === 'state') return unified === null ? { ok: false, status: 500, data: { error: 'down' } } : { ok: true, status: 200, data: { unified, min_kobo: 10_000, max_kobo: 20_000_000, fee_rate: 0.1 } }
    if (path === '/api/initiate-wallet-topup') return { ok: true, status: 200, data: body.quote ? { fee_rate: 0.1 } : { authorization_url: 'https://checkout.test/x' } }
    if (path === '/api/verify-wallet-topup') return verify
    return { ok: true, status: 200, data: { ok: true, available_kobo: 230_000, newExpiry: '2027-03-01' } }
  })
  globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => [] }))
})
const sent = (path, action) => post.mock.calls.filter(([p, b]) => p === path && (!action || b.action === action) && !b.quote).map(([, b]) => b)
function AsInTheApp({ children }) { const l = useLocation(); where = l; return <Routes key={l.key}><Route path='/dashboard/wallet' element={children} /><Route path='*' element={<p>Another page {l.state?.notice}</p>} /></Routes> }
const open = async (query = '', { role = 'Owner', perms, brand = { id: 'b1' } } = {}) => { const m = await mount(<MemoryRouter initialEntries={[`/dashboard/wallet${query}`]}><AsInTheApp><Wallet brand={brand} role={role} perms={perms} /></AsInTheApp></MemoryRouter>); return m }

describe('the wallet page', () => {
  it('shows what can be spent, what is held, and customers\' money apart', async () => {
    const p = await open(); await waitFor(() => hasText(p.host, 'Available balance'))
    for (const t of ['₦1,800', '₦120', '₦5,000', '₦3,080', '₦3,000 can be withdrawn', '₦480 is not released yet', 'January offer']) expect(hasText(p.host, t)).toBe(true)
    expect(allByRole(p.host, 'tab').map((t) => t.textContent.trim())).toEqual(['Overview', 'Transactions', 'Spending', 'Payments', 'Earnings'])
    await p.unmount()
  })
  it('before the switch-over the old page stays and no new database function is called', async () => {
    unified = false
    const p = await open(); await waitFor(() => hasText(p.host, 'Withdrawable')); expect(queryByRole(p.host, 'tab', 'Transactions')).toBeNull()
    expect(repo.overview).not.toHaveBeenCalled(); expect(repo.history).not.toHaveBeenCalled(); await p.unmount()
  })
  it('never guesses which wallet it is: an unknown answer is an error with a retry', async () => {
    unified = null
    const p = await open(); await waitFor(() => hasText(p.host, 'could not be loaded')); expect(hasText(p.host, '₦3,000')).toBe(false)
    unified = true; await click(byRole(p.host, 'button', /try again|retry/i)); await waitFor(() => hasText(p.host, 'Available balance')); await p.unmount()
  })
  it('someone who may only look has no way to add, move or withdraw', async () => {
    const p = await open(`?tab=earnings&add=1&reference=${REF}`, { role: 'Clerk', perms: { nav: ['wallet'] } }); await waitFor(() => hasText(p.host, 'You can look at this wallet'))
    for (const b of ['Add Money', 'Withdraw', 'Move to wallet balance']) expect(queryByRole(p.host, 'button', b)).toBeNull()
    expect(queryByRole(p.host, 'dialog')).toBeNull(); expect(sent('/api/verify-wallet-topup')).toHaveLength(0); await p.unmount()
  })
  it('says when spending is paused', async () => { repo.overview.mockImplementation(async () => overview({ suspended: true })); const p = await open(); await waitFor(() => hasText(p.host, 'paused spending')); await p.unmount() })
})

describe('adding money', () => {
  it('suggests what is missing, shows fee and total, and comes back to the message afterwards', async () => {
    const next = '/dashboard/bulk-sms?tab=compose&campaign=k1'
    const p = await open(addMoneyUrl({ next, needKobo: 123_400 }).slice('/dashboard/wallet'.length)); await waitFor(() => queryByRole(p.host, 'dialog'))
    expect(byLabel(p.host, 'Amount (₦)').value).toBe('1300')
    await waitFor(() => hasText(p.host, 'You pay: ₦1,430')); expect(hasText(p.host, 'Paystack (card, bank transfer or USSD)')).toBe(true); expect(hasText(p.host, 'cannot be withdrawn')).toBe(true)
    await click(byRole(p.host, 'button', 'Continue'))
    expect(sent('/api/initiate-wallet-topup')).toEqual([{ amount: 130_000, callback_url: `${window.location.origin}/dashboard/wallet?next=${encodeURIComponent(next)}` }])
    expect(goToPaystack).toHaveBeenCalledWith('https://checkout.test/x'); await p.unmount()
  })
  it('takes any amount inside the limits the server gave, and nothing outside', async () => {
    const p = await open(); await waitFor(() => hasText(p.host, 'Available balance')); await click(byRole(p.host, 'button', 'Add Money'))
    await type(byLabel(p.host, 'Amount (₦)'), '200001'); expect(hasText(p.host, 'between ₦100 and ₦200,000')).toBe(true); expect(byRole(p.host, 'button', 'Continue').disabled).toBe(true)
    await type(byLabel(p.host, 'Amount (₦)'), '777.50'); await click(byRole(p.host, 'button', 'Continue')); expect(sent('/api/initiate-wallet-topup')[0].amount).toBe(77_750); await p.unmount()
  })
  it('back from Paystack: the server checks it, then the person returns to the message', async () => {
    const p = await open(`?next=${encodeURIComponent('/dashboard/bulk-sms?tab=compose&campaign=k1')}&trxref=${REF}&reference=${REF}`)
    await waitFor(() => hasText(p.host, '₦2,800 is now available')); expect(where.pathname + where.search).toBe('/dashboard/bulk-sms?tab=compose&campaign=k1')
    expect(sent('/api/verify-wallet-topup')).toEqual([{ reference: REF }]); await p.unmount()
  })
  it('a payment not confirmed yet: says not to pay again, and can be checked again', async () => {
    verify = { ok: false, status: 400, data: { error: 'Payment not completed' } }
    const p = await open(`?reference=${REF}`); await waitFor(() => hasText(p.host, 'do not pay again'))
    verify = { ok: true, status: 200, data: { alreadyProcessed: true } }; await click(byRole(p.host, 'button', 'Check again')); await waitFor(() => hasText(p.host, 'already in your wallet')); await p.unmount()
  })
  it('a payment that did not match is never called "on its way"', async () => {
    verify = { ok: false, status: 409, data: { needsRefund: true, error: 'Your payment was received but could not be applied. It will be refunded.' } }
    const p = await open(`?reference=${REF}`); await waitFor(() => hasText(p.host, 'Available balance')); expect(hasText(p.host, 'It was not added to your wallet')).toBe(true); expect(hasText(p.host, 'the money is added as soon as')).toBe(false); await p.unmount()
  })
  it('a branch adds to and checks its own wallet', async () => {
    const p = await open(`?reference=${REF}`, { brand: { id: 'br1', parent_business_id: 'b1' } }); await waitFor(() => hasText(p.host, 'is now available'))
    expect(sent('/api/verify-wallet-topup')).toEqual([{ reference: REF, business_id: 'br1' }]); await p.unmount()
  })
  it('keeps people on this dashboard, and amounts inside the limits', () => {
    for (const bad of [null, 'https://evil.test/dashboard/x', '//evil.test/dashboard/x', '/\\evil.test', 'javascript:alert(1)', '/login', '/dashboard/../login']) expect(safeNext(bad)).toBeNull()
    expect(safeNext('/dashboard/bulk-sms?tab=compose&campaign=1')).toBe('/dashboard/bulk-sms?tab=compose&campaign=1')
    expect(suggestedAmounts({ min: 10_000, max: 1_000_000, need: 1 })).toEqual([10_000, 100_000, 500_000, 1_000_000]); expect(suggestedAmounts({ min: 200_000, max: 600_000, need: 9_000_000 })).toEqual([500_000])
  })
})

describe('history, spending, payments', () => {
  it('filters in the database, in the business\'s days, and pages', async () => {
    const p = await open('?tab=transactions'); await waitFor(() => hasText(p.host, 'January offer'))
    expect(hasText(p.host, 'Payment started on Paystack for ₦700')).toBe(true)
    await type(byLabel(p.host, 'Category'), 'sms'); await type(byLabel(p.host, 'Type'), 'debit'); await type(byLabel(p.host, 'Search'), 'offer'); await type(byLabel(p.host, 'To'), '2027-01-02')
    await act(async () => { await new Promise((r) => setTimeout(r, 350)) }) // the filters wait until typing stops
    expect(repo.history.mock.calls.at(-1)).toEqual(['b1', { search: 'offer', category: 'sms', direction: 'debit', status: '', from: '', to: '2027-01-02T23:00:00.000Z' }, 25, 0])
    await click(byRole(p.host, 'button', 'Next')); await waitFor(() => repo.history.mock.calls.at(-1)[3] === 25); await p.unmount()
  })
  it('opens one transaction, and the message it paid for', async () => {
    const p = await open('?tab=transactions'); await waitFor(() => hasText(p.host, 'January offer')); await click(byRole(p.host, 'button', /Details of SMS sent/))
    await waitFor(() => hasText(document.body, 'sms:charge:1')); await click(byRole(document.body, 'button', 'Open the SMS message')); await waitFor(() => hasText(p.host, 'Another page')); expect(where.search).toBe('?tab=history&campaign=k1'); await p.unmount()
  })
  it('breaks spending down, and offers a check only for a payment that is not finished', async () => {
    const p = await open('?tab=spending'); await waitFor(() => hasText(p.host, '65%')); expect(hasText(p.host, 'CareHub plan')).toBe(true)
    await click(byRole(p.host, 'tab', 'Payments')); await waitFor(() => queryByRole(p.host, 'button', `Check payment ${REF}`)); expect(queryByRole(p.host, 'button', 'Check payment ch_old')).toBeNull()
    await click(byRole(p.host, 'button', `Check payment ${REF}`)); await waitFor(() => hasText(p.host, 'is now available')); await p.unmount()
  })
})

describe('moving earnings', () => {
  it('needs an amount within what is movable and the PIN, and repeats the same request after a lost answer', async () => {
    const p = await open('?tab=earnings'); await waitFor(() => hasText(p.host, 'Can be withdrawn')); await click(byRole(p.host, 'button', 'Move to wallet balance'))
    await type(byLabel(document.body, 'Amount in naira'), '2600'); await click(byRole(document.body, 'button', 'Move')); expect(hasText(document.body, 'from ₦100 to ₦2,500')).toBe(true)
    await type(byLabel(document.body, 'Amount in naira'), '500'); await click(byRole(document.body, 'button', 'Move')); expect(hasText(document.body, 'Enter your withdrawal PIN')).toBe(true); expect(sent('/api/business-wallet', 'move_earnings')).toHaveLength(0)
    const pin = () => document.body.querySelector('[role="dialog"] input[type="password"]')
    const ok = post.getMockImplementation(); post.mockImplementationOnce(async () => ({ ok: false, status: 0, data: { error: 'Network error' } }))
    await type(pin(), '1234'); await click(byRole(document.body, 'button', 'Move')); await waitFor(() => hasText(document.body, 'Network error')); post.mockImplementation(ok)
    await type(pin(), '1234'); await click(byRole(document.body, 'button', 'Move')); await waitFor(() => hasText(p.host, '₦2,300 is now available'))
    const [a, b] = sent('/api/business-wallet', 'move_earnings'); expect(a).toMatchObject({ business_id: 'b1', amount_kobo: 50_000, pin: '1234' }); expect(b.request_id).toBe(a.request_id); await p.unmount()
  })
})

describe('paying the plan from the wallet', () => {
  const show = (props = {}) => mount(<MemoryRouter><AsInTheApp>x</AsInTheApp><PlanFromWallet brand={{ id: 'br1', parent_business_id: 'b1' }} monthly={1500} yearly={15_000} onPaid={vi.fn()} {...props} /></MemoryRouter>)
  it('is hidden before the switch-over', async () => { unified = false; const p = await show(); await waitFor(() => post.mock.calls.length > 0); expect(queryByRole(p.host, 'button')).toBeNull(); expect(repo.overview).not.toHaveBeenCalled(); await p.unmount() })
  it('pays from the main business\'s wallet, and offers to add money when it is short', async () => {
    const onPaid = vi.fn(), p = await show({ onPaid }); await waitFor(() => queryByRole(p.host, 'button', /Pay from Business Wallet/)); expect(repo.overview).toHaveBeenCalledWith('b1')
    await click(byRole(p.host, 'button', /Pay from Business Wallet/)); await click(byLabel(document.body, /12 months/)); await waitFor(() => hasText(document.body, 'Short by ₦13,200')); expect(queryByRole(document.body, 'button', 'Add Money')).toBeTruthy()
    await click(byLabel(document.body, /1 month/)); await click(byRole(document.body, 'button', 'Pay ₦1,500')); await waitFor(() => onPaid.mock.calls.length)
    expect(sent('/api/business-wallet', 'pay_plan')).toEqual([{ action: 'pay_plan', months: 1, request_id: expect.stringMatching(/^[0-9a-f-]{36}$/) }]); expect(onPaid).toHaveBeenCalledWith('2027-03-01'); await p.unmount()
  })
})

describe('the administrator\'s page', () => {
  const admin = (over = {}) => ({ unified: true, settings: { min_topup_kobo: 10_000, max_topup_kobo: 10_000_000, move_daily_cap_kobo: 10_000_000 }, available_kobo: 900_000, reserved_kobo: 50_000, earnings_kobo: 700_000, funded_kobo: 400_000, moved_kobo: 0, adjusted_kobo: 0, spending: [{ category: 'sms', spent_kobo: 250_000, charges: 7 }], payments: { failed: { count: 3, kobo: 33_000 } },
    attention: [{ reference: 'ch_r', business: 'Hope', status: 'needs_refund', reason: 'amount_mismatch', paid_kobo: 11_168, expected_kobo: 11_000, created_at: '2027-01-01T08:00:00Z' }], issues: [{ business: 'Hope', business_id: 'b1', problem: 'spendable differs' }], largest: [], audit: [], total: 1, businesses: [{ id: 'b1', name: 'Hope', available_kobo: 900_000, reserved_kobo: 50_000, earnings_kobo: 700_000, earnings_held_kobo: 0, suspended: false }], ...over })
  it('asks nothing of the database before the switch-over', async () => { unified = false; const p = await mount(<WalletAdmin />); await waitFor(() => hasText(p.host, 'has not been run')); expect(repo.adminOverview).not.toHaveBeenCalled(); await p.unmount() })
  it('shows totals and what needs a person, and every change needs a reason', async () => {
    repo.adminOverview.mockImplementation(async () => admin())
    const p = await mount(<WalletAdmin />); await waitFor(() => hasText(p.host, '₦9,500')); expect(hasText(p.host, 'One wallet does not match its record')).toBe(true); expect(hasText(p.host, '3, ₦330')).toBe(true)
    await click(byRole(p.host, 'tab', /Payments to check/)); await waitFor(() => hasText(p.host, '₦111.68'))
    await click(byRole(p.host, 'tab', 'Businesses')); await click(byRole(p.host, 'button', 'Adjust Hope')); await type(byLabel(document.body, 'Amount (naira)'), '-50'); await click(byRole(document.body, 'button', 'Save')); expect(repo.adminAdjust).not.toHaveBeenCalled()
    await type(byLabel(document.body, 'Reason'), 'Correcting a test credit'); await click(byRole(document.body, 'button', 'Save')); await waitFor(() => repo.adminAdjust.mock.calls.length); expect(repo.adminAdjust.mock.calls[0].slice(1)).toEqual(['b1', -5_000, 'Correcting a test credit'])
    await click(byRole(p.host, 'button', 'Pause spending for Hope')); await type(byLabel(document.body, 'Reason'), 'Looking into a report'); await click(byRole(document.body, 'button', 'Pause spending')); await waitFor(() => repo.adminSuspend.mock.calls.length); expect(repo.adminSuspend).toHaveBeenCalledWith('b1', true, 'Looking into a report'); await p.unmount()
  })
})
