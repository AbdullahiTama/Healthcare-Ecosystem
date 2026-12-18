import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// The Commerce centre's read-only money views and its storefront and settings sections: what they show from the
// database functions, what they show before the migration is applied, and what they never offer (marking a payment
// paid, deciding a return without being the owner, applying without being the owner).

vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), sbUpload: vi.fn(), sbFetchWithCount: vi.fn() }))
vi.mock('../../../lib/authClient', () => ({ authClient: { auth: { getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: 'u1' } } } }) } } }))

import PaymentsSection from '../sections/PaymentsSection'
import OrderPaymentPanel from '../components/OrderPaymentPanel'
import ActivitySection from '../sections/ActivitySection'
import StorefrontSection from '../sections/StorefrontSection'
import SettingsSection from '../sections/SettingsSection'

const BRAND = { id: 'b1', business_type: 'pharmacy', status: 'active' }

let host, root
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const show = async (el) => { await act(async () => { root.render(<MemoryRouter>{el}</MemoryRouter>) }); await flush(); await flush() }
const button = (text) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === text)
const allButtons = () => [...host.querySelectorAll('button')].map((b) => `${b.textContent} ${b.getAttribute('aria-label') || ''}`)
const noMarkPaid = () => expect(allButtons().some((l) => /mark.*paid|confirm payment|set.*paid/i.test(l))).toBe(false)

beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(async () => { await act(async () => { root.unmount() }); host.remove() })

describe('Payments section', () => {
  const SUMMARY = {
    orders: { confirmed_count: 2, confirmed_kobo: 500000, pending_count: 1, pending_kobo: 120000, failed_count: 1 },
    collected: { count: 2, kobo: 500000, provider_fee_kobo: 7500 },
    late_payments: { count: 1, kobo: 30000 },
    refunds: { completed_count: 1, completed_kobo: 30000, open_count: 0, failed_count: 0 },
    credits: { commission_kobo: 25000, net_kobo: 475000, held_kobo: 400000, released_kobo: 75000 },
    payouts: { completed_kobo: 50000, in_progress_count: 1 },
  }
  const repos = () => ({
    paymentsRepo: {
      summary: vi.fn().mockResolvedValue({ available: true, data: SUMMARY }),
      ledger: vi.fn().mockResolvedValue({ available: true, data: { rows: [{ source: 'intent', id: 'i1', reference: 'PSK-1', order_id: 'o1', order_ref: 'CF-1', amount_kobo: 250000, status: 'settled', order_payment_status: 'paid', created_at: '2026-12-01T10:00:00Z' }], total: 1 } }),
      reconciliation: vi.fn().mockResolvedValue({ available: true, data: { findings: [{ source: 'live', kind: 'refund_failed', severity: 'critical', detail: 'Paystack refused', order_id: 'o2', order_ref: 'CF-2' }], checked_at: '2026-12-18T09:00:00Z' } }),
    },
    ordersRepo: { listOrdersPage: vi.fn().mockResolvedValue({ rows: [], total: 0 }) },
    walletRepo: { getWallet: vi.fn().mockResolvedValue({ available_balance: 75000, held_balance: 400000 }), getWithdrawals: vi.fn().mockResolvedValue([]) },
  })

  it('shows the figures the database adds up, and each payment opens its order', async () => {
    const r = repos(); const onOpenOrder = vi.fn()
    await show(<PaymentsSection brand={BRAND} isOwner {...r} onOpenOrder={onOpenOrder} />)
    expect(r.paymentsRepo.summary).toHaveBeenCalledWith('b1', expect.objectContaining({ from: expect.any(Date), to: expect.any(Date) }))
    expect(host.textContent).toContain('Confirmed sales')
    expect(host.textContent).toContain('₦5,000')
    expect(host.textContent).toContain('Your net proceeds')
    expect(host.textContent).toContain('₦4,750')
    await act(async () => { host.querySelector('button[aria-label="Open order CF-1"]').click() })
    expect(onOpenOrder).toHaveBeenCalledWith('o1')
    noMarkPaid()
  })

  it('says the view is not switched on yet when the migration is missing, without inventing numbers', async () => {
    const r = repos()
    r.paymentsRepo.summary.mockResolvedValue({ available: false, data: null })
    r.paymentsRepo.ledger.mockResolvedValue({ available: false, data: null })
    await show(<PaymentsSection brand={BRAND} isOwner {...r} onOpenOrder={vi.fn()} />)
    expect(host.textContent).toContain('The payments view is not switched on yet')
    expect(host.textContent).not.toContain('₦')
  })

  it('reconciliation lists findings read-only, and payouts never show bank account numbers', async () => {
    const r = repos()
    await show(<PaymentsSection brand={BRAND} isOwner {...r} onOpenOrder={vi.fn()} />)
    await act(async () => { document.getElementById('payments-tab-reconciliation').click() })
    await flush()
    expect(host.textContent).toContain('Paystack refused')
    expect(button('Check again')).toBeDefined()
    noMarkPaid()
    await act(async () => { document.getElementById('payments-tab-payouts').click() })
    await flush()
    expect(r.walletRepo.getWithdrawals).toHaveBeenCalledWith('b1', { columns: 'id,amount,status,bank_name,created_at,updated_at' })
  })
})

describe('Order payment panel', () => {
  const detail = (canDecide) => ({
    available: true,
    data: {
      order: { id: 'o1', payment_status: 'paid' },
      intents: [
        { reference: 'PSK-1', status: 'settled', amount_kobo: 250000, created_at: '2026-12-01T10:00:00Z', settled_at: '2026-12-01T10:01:00Z' },
        { reference: 'PSK-2', status: 'needs_refund', amount_kobo: 250000, created_at: '2026-12-01T11:00:00Z', refund_reason: 'already_paid' },
      ],
      attempts: [], refunds: [], credit: { amount_kobo: 237500, commission_kobo: 12500, status: 'held' },
      returns: [{ id: 'r1', status: 'requested', reason: 'Damaged', refund_amount_kobo: 250000, requested_at: '2026-12-03T10:00:00Z' }],
      can_decide_returns: canDecide,
    },
  })

  it('a second payment for a paid order is shown as refunded, never applied', async () => {
    await show(<OrderPaymentPanel orderId='o1' repo={{ orderDetail: vi.fn().mockResolvedValue(detail(true)) }} ordersRepo={{}} showToast={vi.fn()} />)
    expect(host.textContent).toContain('Arrived but not applied: the order had already been paid. It is refunded to the customer.')
    expect(host.textContent).toContain('They cannot be marked as paid by hand.')
    noMarkPaid()
  })

  it('the owner approves a return through process_shop_return', async () => {
    const ordersRepo = { processReturn: vi.fn().mockResolvedValue('ok') }
    await show(<OrderPaymentPanel orderId='o1' repo={{ orderDetail: vi.fn().mockResolvedValue(detail(true)) }} ordersRepo={ordersRepo} showToast={vi.fn()} />)
    await act(async () => { button('Approve return').click() })
    await act(async () => { button('Approve return').click() })
    await flush()
    expect(ordersRepo.processReturn).toHaveBeenCalledWith('r1', 'approve', null)
  })

  it('anyone else sees that only the owner decides a return', async () => {
    await show(<OrderPaymentPanel orderId='o1' repo={{ orderDetail: vi.fn().mockResolvedValue(detail(false)) }} ordersRepo={{ processReturn: vi.fn() }} showToast={vi.fn()} />)
    expect(button('Approve return')).toBeUndefined()
    expect(button('Reject return')).toBeUndefined()
    expect(host.textContent).toContain('Only the business owner can approve or reject a return.')
  })
})

describe('Activity section', () => {
  it('reads events newest first and pages back with the cursor the database returns', async () => {
    const events = Array.from({ length: 50 }, (_, i) => ({ kind: 'order_placed', at: `2026-12-${String(18 - (i % 10)).padStart(2, '0')}T10:00:00Z`, order_id: `o${i}`, order_ref: `CF-${i}`, detail: { total_kobo: 1000 } }))
    const activity = vi.fn()
      .mockResolvedValueOnce({ available: true, data: { events, next: { before: '2026-12-09T10:00:00Z', before_key: 'op:o49' } } })
      .mockResolvedValueOnce({ available: true, data: { events: [{ kind: 'payout', status: 'completed', at: '2026-12-01T10:00:00Z', detail: { amount_kobo: 5000 } }], next: null } })
    const onOpenOrder = vi.fn()
    await show(<ActivitySection brand={BRAND} paymentsRepo={{ activity }} onOpenOrder={onOpenOrder} />)
    expect(activity).toHaveBeenCalledWith('b1', { limit: 50, cursor: null })
    expect(host.textContent).toContain('Order CF-0 placed')
    await act(async () => { button('Show older activity').click() })
    await flush()
    expect(activity).toHaveBeenLastCalledWith('b1', { limit: 50, cursor: { before: '2026-12-09T10:00:00Z', before_key: 'op:o49' } })
    expect(host.textContent).toContain('Payout')
    expect(button('Show older activity')).toBeUndefined()
  })

  it('says the timeline is not switched on yet before the migration', async () => {
    await show(<ActivitySection brand={BRAND} paymentsRepo={{ activity: vi.fn().mockResolvedValue({ available: false }) }} onOpenOrder={vi.fn()} />)
    expect(host.textContent).toContain('The activity timeline is not switched on yet')
  })
})

describe('Storefront section', () => {
  const live = (channels) => ({ product: { id: 'p1', name: 'Panadol', stock: 5 }, ecommerce: { status: 'Active', is_restricted: false, product_publications: Object.keys(channels).map((channel) => ({ channel, is_published: true })) } })

  it('links the CareFind store and the published website, with only verified domains linked', async () => {
    const websiteRepo = { getWebsite: vi.fn().mockResolvedValue({ status: 'published', slug: 'ada-pharmacy', draft_revision: 2, published_revision: 2, custom_domain: 'www.ada.ng', custom_domain_status: 'pending' }) }
    await show(<StorefrontSection brand={BRAND} approved listings={[live({ carefind: true, website: true })]} canManageWebsite websiteRepo={websiteRepo} onGoTo={vi.fn()} />)
    const links = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href'))
    expect(links.some((h) => /\/store\/b1$/.test(h))).toBe(true)
    expect(links.some((h) => /\/site\/ada-pharmacy$/.test(h))).toBe(true)
    // a domain waiting for verification is shown, never linked
    expect(links).not.toContain('https://www.ada.ng')
    expect(host.textContent).toContain('Waiting for verification')
    expect(links).toContain('/dashboard/website')
  })

  it('explains why the store page is not showing, and offers no link to it', async () => {
    const websiteRepo = { getWebsite: vi.fn().mockResolvedValue(null) }
    await show(<StorefrontSection brand={{ ...BRAND, visible_on_carefind: false }} approved={false} listings={[]} canManageWebsite={false} websiteRepo={websiteRepo} onGoTo={vi.fn()} />)
    expect(host.textContent).toContain('Store page not showing')
    expect(host.textContent).toContain('Your seller application is not approved yet.')
    expect(host.textContent).toContain('hidden from CareFind')
    expect([...host.querySelectorAll('a')].some((a) => /\/store\//.test(a.getAttribute('href')))).toBe(false)
    expect(host.textContent).toContain('Ask the business owner, or a role with "Manage website", to create it.')
  })
})

describe('Settings section', () => {
  const repo = () => ({ getTermsForSegment: vi.fn().mockResolvedValue({ id: 't1', title: 'Pharmacy terms', content: 'The terms.' }), submitApplication: vi.fn().mockResolvedValue({ status: 'Approved' }) })

  it('only the Owner can apply', async () => {
    await show(<SettingsSection brand={BRAND} isOwner={false} app={null} appLoading={false} appError='' onRetryApp={vi.fn()} onApplied={vi.fn()} repo={repo()} showToast={vi.fn()} />)
    expect(host.textContent).toContain('Only the Owner can accept the terms and apply.')
    expect(button('Apply')).toBeUndefined()
  })

  it('the Owner applies only after accepting the terms for the business type, with the terms version recorded', async () => {
    const r = repo(); const onApplied = vi.fn()
    await show(<SettingsSection brand={BRAND} isOwner app={{ status: 'Not Applied', seller_info: { contactName: 'Ada', contactPhone: '0801', accountNumber: '0123456789' } }} appLoading={false} appError='' onRetryApp={vi.fn()} onApplied={onApplied} repo={r} showToast={vi.fn()} />)
    expect(r.getTermsForSegment).toHaveBeenCalled()
    expect(button('Apply').disabled).toBe(true)
    await act(async () => { host.querySelector('input[aria-label="Accept terms and conditions"]').click() })
    expect(button('Apply').disabled).toBe(false)
    await act(async () => { button('Apply').click() })
    await flush()
    expect(r.submitApplication).toHaveBeenCalledWith('b1', expect.objectContaining({ terms_accepted: true, terms_version_id: 't1', account_number: '0123456789' }))
    expect(onApplied).toHaveBeenCalled()
  })
})
