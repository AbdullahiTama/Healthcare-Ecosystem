import { describe, it, expect, vi } from 'vitest'

// The Commerce centre's rules, without the screens: what counts as a sale, which products a bulk action may touch, how
// the orders inbox query is built, how the payment views behave before their migration, and who sees which section.

vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), sbUpload: vi.fn(), sbFetchWithCount: vi.fn() }))

import {
  isConfirmedSale, isAwaitingPayment, isBeingRefunded, isToFulfil, periodRange, salesSummary, salesTrend, ordersByChannel,
  bestSellers, commerceAlerts, ATTENTION_STATUSES,
} from '../services/commerceMetrics'
import { BULK_ACTIONS, bulkSkipReason, bulkSummary, filterProductRows, runBulkAction } from '../services/productTable'
import { activityEntry, ACTIVITY_GROUPS } from '../services/commerceActivity'
import { inboxQuery, inboxSearchTerm, createShopVendorRepository } from '../shopVendorRepository'
import { createCommercePaymentsRepository, isMissingFunction, isNotAllowed } from '../repositories/commercePayments'
import { carefindStoreProblems, carefindStoreUrl } from '../sections/StorefrontSection'
import { commerceAccess, SECTIONS } from '../Ecommerce'
import { nextSteps, canCancel } from '../components/OrderDrawer'

const order = (o) => ({ id: o.id || 'o', status: 'paid', payment_status: 'paid', total_kobo: 10000, subtotal_kobo: 8000, commission_kobo: 400, customer_id: 'c1', created_at: '2026-11-10T10:00:00', ...o })
const listing = (status, channels = {}, extra = {}) => ({
  id: `l-${status}`, status, is_restricted: false, category: 'medicine',
  product_publications: Object.entries(channels).map(([channel, on]) => ({ channel, is_published: on })), ...extra,
})
const row = (name, ecommerce, product = {}) => ({ product: { id: `p-${name}`, name, stock: 10, ...product }, ecommerce, status: ecommerce?.status || 'Not Activated', publication: 'none' })

describe('what counts as a sale', () => {
  it('a sale is a paid order that is not cancelled, being refunded or refunded', () => {
    expect(isConfirmedSale(order({}))).toBe(true)
    expect(isConfirmedSale(order({ status: 'delivered' }))).toBe(true)
    expect(isConfirmedSale(order({ status: 'cancelled' }))).toBe(false)
    expect(isConfirmedSale(order({ status: 'refund_requested' }))).toBe(false)
    expect(isConfirmedSale(order({ payment_status: 'refunded', status: 'refunded' }))).toBe(false)
    // an order still waiting for its payment is never a sale, whatever its status says
    expect(isConfirmedSale(order({ payment_status: 'pending', status: 'pending_payment' }))).toBe(false)
    expect(isConfirmedSale(order({ payment_status: 'failed', status: 'cancelled' }))).toBe(false)
  })

  it('awaiting payment, being refunded and to fulfil are separate questions', () => {
    expect(isAwaitingPayment(order({ payment_status: 'pending', status: 'delivery_quote_pending' }))).toBe(true)
    expect(isAwaitingPayment(order({ payment_status: 'pending', status: 'cancelled' }))).toBe(false)
    expect(isBeingRefunded(order({ status: 'cancelled' }))).toBe(true)
    expect(isBeingRefunded(order({ status: 'cancelled', payment_status: 'pending' }))).toBe(false)
    expect(isToFulfil(order({ status: 'in_transit' }))).toBe(true)
    expect(isToFulfil(order({ status: 'delivered' }))).toBe(false)
  })

  it('adds up only real orders: no sales gives zeros and no average', () => {
    expect(salesSummary([])).toMatchObject({ placed: 0, confirmedCount: 0, confirmedKobo: 0, averageKobo: null, customers: 0 })
    // website guests have no account: one customer per email (any case), never zero
    expect(salesSummary([
      { customer_id: null, delivery_email: 'Ngozi@Example.com', payment_status: 'pending' },
      { customer_id: null, delivery_email: 'ngozi@example.com', payment_status: 'pending' },
      { customer_id: null, delivery_email: 'tunde@example.com', payment_status: 'pending' },
      { customer_id: 'u1', delivery_email: 'ngozi@example.com', payment_status: 'pending' },
    ]).customers).toBe(3)
    const s = salesSummary([
      order({ id: 'a', total_kobo: 10000 }),
      order({ id: 'b', total_kobo: 30000, customer_id: 'c2', status: 'delivered' }),
      order({ id: 'c', total_kobo: 5000, payment_status: 'pending', status: 'pending_payment' }),
      order({ id: 'd', total_kobo: 7000, status: 'cancelled' }),
      order({ id: 'e', total_kobo: 2000, payment_status: 'refunded', status: 'refunded' }),
      order({ id: 'f', total_kobo: 9000, payment_status: 'failed', status: 'cancelled' }),
    ])
    expect(s).toMatchObject({
      placed: 6, confirmedCount: 2, confirmedKobo: 40000, averageKobo: 20000, awaitingCount: 1, failedCount: 1,
      toFulfilCount: 1, refundingCount: 1, refundingKobo: 7000, refundedCount: 1, refundedKobo: 2000, customers: 2,
    })
  })

  it('a period covers whole local days, the last one included', () => {
    const r = periodRange({ from: '2026-11-01', to: '2026-11-30' })
    expect(r.from.getDate()).toBe(1)
    expect(r.to.getMonth()).toBe(11) // 1 December, exclusive
    expect(r.to.getDate()).toBe(1)
    expect(periodRange({})).toEqual({ from: null, to: null })
  })

  it('the trend has every day of the period, empty days at 0, and switches to months past 92 days', () => {
    const days = salesTrend([order({ created_at: '2026-11-02T09:00:00', total_kobo: 500 })], { from: '2026-11-01', to: '2026-11-03' })
    expect(days).toEqual({ unit: 'day', points: [{ key: '2026-11-01', kobo: 0 }, { key: '2026-11-02', kobo: 500 }, { key: '2026-11-03', kobo: 0 }] })
    const months = salesTrend([order({ created_at: '2026-12-02T09:00:00' })], { from: '2026-01-01', to: '2026-12-31' })
    expect(months.unit).toBe('month')
    expect(months.points).toHaveLength(12)
    expect(months.points[11]).toEqual({ key: '2026-12', kobo: 10000 })
    expect(salesTrend([], {})).toEqual({ unit: 'day', points: [] })
  })

  it('both channels are always listed, and an order with no channel is a CareFind order', () => {
    const rows = ordersByChannel([order({ source_channel: null }), order({ source_channel: 'business_website', payment_status: 'pending', status: 'pending_payment' })])
    expect(rows).toEqual([
      { channel: 'carefind', label: 'CareFind', orders: 1, confirmedCount: 1, confirmedKobo: 10000 },
      { channel: 'business_website', label: 'Business website', orders: 1, confirmedCount: 0, confirmedKobo: 0 },
    ])
  })

  it('best sellers come from what confirmed orders actually charged', () => {
    const lines = (...l) => l.map(([product_id, product_name, quantity, line_total_kobo]) => ({ product_id, product_name, quantity, line_total_kobo }))
    const best = bestSellers([
      order({ shop_order_items: lines(['p1', 'Panadol', 2, 1000], ['p2', 'Vitamin C', 1, 5000]) }),
      order({ shop_order_items: lines(['p1', 'Panadol', 3, 1500]) }),
      order({ status: 'cancelled', shop_order_items: lines(['p3', 'Cancelled item', 9, 90000]) }),
    ])
    expect(best).toEqual([
      { productId: 'p2', name: 'Vitamin C', quantity: 1, kobo: 5000 },
      { productId: 'p1', name: 'Panadol', quantity: 5, kobo: 2500 },
    ])
  })
})

describe('what needs attention', () => {
  it('counts orders across the whole inbox, and each alert opens the section that fixes it', () => {
    const alerts = commerceAlerts({ approved: true, counts: { accept: 2, quote: 0, returns: 1 } })
    expect(alerts.map((a) => [a.key, a.section, a.filter])).toEqual([
      ['accept', 'orders', { status: 'paid' }],
      ['returns', 'orders', { status: 'refund_requested' }],
    ])
    expect(alerts[0].title).toBe('2 paid orders to accept')
    expect(Object.values(ATTENTION_STATUSES)).toEqual(['paid', 'delivery_quote_pending', 'refund_requested'])
  })

  it('shows only what the person may act on', () => {
    const listings = [row('Panadol', listing('Active'), { stock: 0 }), { ...row('Gel', listing('Incomplete')), status: 'Incomplete' }]
    expect(commerceAlerts({ approved: false, counts: { accept: 3 }, listings, canOrders: false, canPublish: true }).map((a) => a.key)).toEqual(['apply', 'out', 'incomplete'])
    expect(commerceAlerts({ approved: true, counts: { accept: 3 }, listings, canOrders: true, canPublish: false }).map((a) => a.key)).toEqual(['accept'])
  })

  it('a service is never "out of stock"', () => {
    const listings = [row('Consultation', listing('Active'), { stock: 0, cat: 'Services' })]
    expect(commerceAlerts({ approved: true, listings })).toEqual([])
  })
})

describe('the products table', () => {
  const rows = [
    { ...row('Panadol Extra', listing('Active', { carefind: true }), { generic_name: 'Paracetamol', barcode: '6151' }), publication: 'carefind', status: 'Active' },
    { ...row('Vitamin C', listing('Paused', { website: true })), status: 'Paused' },
    row('Bandage', null, { stock: 0 }),
  ]

  it('filters by name, generic name, exact barcode, listing, channel and stock', () => {
    const names = (f) => filterProductRows(rows, f).map((r) => r.product.name)
    expect(names({ search: 'paracet' })).toEqual(['Panadol Extra'])
    expect(names({ search: '6151' })).toEqual(['Panadol Extra'])
    expect(names({ status: 'unlisted' })).toEqual(['Bandage'])
    expect(names({ status: 'listed' })).toEqual(['Panadol Extra', 'Vitamin C'])
    expect(names({ status: 'Paused' })).toEqual(['Vitamin C'])
    expect(names({ channel: 'carefind' })).toEqual(['Panadol Extra'])
    expect(names({ stock: 'out' })).toEqual(['Bandage'])
  })

  it('offers no bulk activation: each listing needs its own checks first', () => {
    expect(BULK_ACTIONS.map((a) => a.key)).toEqual(['pause', 'publish:carefind', 'publish:website', 'unpublish:carefind', 'unpublish:website'])
  })

  it('leaves out, with a reason, the rows an action does not apply to', () => {
    expect(bulkSkipReason(rows[2], 'pause')).toBe('It has no online listing yet.')
    expect(bulkSkipReason(rows[1], 'pause')).toBe('It is not active.')
    expect(bulkSkipReason(rows[0], 'publish:carefind')).toBe('It is already published on CareFind Shop.')
    expect(bulkSkipReason(rows[1], 'publish:carefind')).toBe('Activate it first.')
    expect(bulkSkipReason(row('X', listing('Active', {}, { is_restricted: true })), 'publish:website')).toBe('It is restricted.')
    expect(bulkSkipReason(rows[0], 'unpublish:website')).toBe('It is not published on Your website.')
    expect(bulkSkipReason(rows[0], 'publish:website')).toBeNull()
  })

  it('runs one server call per row and reports every refusal by name', async () => {
    const repo = { setStatus: vi.fn(), setPublication: vi.fn().mockRejectedValueOnce(new Error('Add a photo first')) }
    const log = { warn: vi.fn() }
    const twoActive = [rows[0], { ...row('Gauze', listing('Active')), status: 'Active' }]
    const result = await runBulkAction([...twoActive, rows[2]], 'publish:website', { repo, businessId: 'b1', log })
    expect(repo.setPublication).toHaveBeenCalledTimes(2)
    expect(repo.setPublication).toHaveBeenCalledWith('l-Active', 'website', true)
    expect(result).toEqual({ done: ['Gauze'], skipped: [{ name: 'Bandage', reason: 'It has no online listing yet.' }], failed: [{ name: 'Panadol Extra', reason: 'Add a photo first' }] })
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(bulkSummary('publish:website', result)).toBe('Publish on your website: 1 done, 1 left out, 1 refused.')

    const paused = await runBulkAction([rows[0]], 'pause', { repo, businessId: 'b1', log })
    expect(repo.setStatus).toHaveBeenCalledWith('b1', 'p-Panadol Extra', 'Paused')
    expect(paused.done).toEqual(['Panadol Extra'])
  })
})

describe('the orders inbox query', () => {
  it('filters in the database, for this business, newest first, one page at a time', () => {
    const q = inboxQuery('b1', { status: 'paid', paymentStatus: 'paid', channel: 'business_website', page: 3, pageSize: 20 })
    expect(q).toMatch(/^shop_orders\?vendor_business_id=eq\.b1&order=created_at\.desc,id\.desc&select=/)
    expect(q).toContain('&status=eq.paid')
    expect(q).toContain('&payment_status=eq.paid')
    expect(q).toContain('&source_channel=eq.business_website')
    expect(q.endsWith('&limit=20&offset=40')).toBe(true)
  })

  it('a group of statuses becomes one in() filter; anything that is not a status name is dropped', () => {
    expect(inboxQuery('b1', { status: ['paid', 'accepted'] })).toContain('&status=in.(paid,accepted)')
    const q = inboxQuery('b1', { status: 'paid&vendor_business_id=neq.b1', paymentStatus: 'paid&x=1' })
    expect(q).not.toContain('neq')
    expect(q).not.toContain('payment_status')
  })

  it('a search cannot break out of the or() filter, and pages are capped at 100', () => {
    expect(inboxSearchTerm('CF-1,status.eq.paid)')).toBe('CF-1 status eq paid')
    expect(inboxSearchTerm('a'.repeat(80))).toHaveLength(60)
    const q = inboxQuery('b1', { search: 'Ada*', pageSize: 5000 })
    expect(q).toContain(`&or=(order_ref.ilike.${encodeURIComponent('*Ada*')},`)
    expect(q).toContain('&limit=100&offset=0')
  })

  it('a date period becomes [from, to) on created_at', () => {
    const q = inboxQuery('b1', { from: new Date('2026-11-01T00:00:00Z'), to: new Date('2026-12-01T00:00:00Z') })
    expect(q).toContain(`&created_at=gte.${encodeURIComponent('2026-11-01T00:00:00.000Z')}`)
    expect(q).toContain(`&created_at=lt.${encodeURIComponent('2026-12-01T00:00:00.000Z')}`)
  })

  it('returns rows and the database count; cancelling and returns go through their RPCs', async () => {
    const request = vi.fn().mockResolvedValue('ok')
    const repo = createShopVendorRepository({ request, requestWithCount: vi.fn().mockResolvedValue({ data: [{ id: 'o1' }], total: 41 }) })
    expect(await repo.listOrdersPage('b1', {})).toEqual({ rows: [{ id: 'o1' }], total: 41 })
    await repo.cancelOrder('o1', 'Out of stock')
    expect(request).toHaveBeenLastCalledWith('rpc/cancel_shop_order', { method: 'POST', body: JSON.stringify({ p_order_id: 'o1', p_reason: 'Out of stock' }) })
    await repo.processReturn('r1', 'approve', '')
    expect(request).toHaveBeenLastCalledWith('rpc/process_shop_return', { method: 'POST', body: JSON.stringify({ p_return_id: 'r1', p_action: 'approve', p_notes: null }) })
  })
})

describe('the payment views (read-only database functions)', () => {
  it('says "not available" instead of failing before the migration is applied', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const repo = createCommercePaymentsRepository({ request: vi.fn().mockRejectedValue(new Error('PGRST202: Could not find the function public.commerce_payment_summary')) })
    expect(await repo.summary('b1', {})).toEqual({ available: false, data: null })
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('turns a permission refusal into a plain sentence, and passes other errors on', async () => {
    const refused = createCommercePaymentsRepository({ request: vi.fn().mockRejectedValue(new Error('Not authorized (42501)')) })
    await expect(refused.ledger('b1', {})).rejects.toThrow('Your role cannot see payments for this business')
    const broken = createCommercePaymentsRepository({ request: vi.fn().mockRejectedValue(new Error('Network down')) })
    await expect(broken.activity('b1')).rejects.toThrow('Network down')
    expect(isMissingFunction(new Error('(404) Not Found'))).toBe(true)
    expect(isNotAllowed(new Error('(403)'))).toBe(true)
  })

  it('sends paging as limit/offset (at most 200) and only reads: there is no write method', async () => {
    const request = vi.fn().mockResolvedValue({ rows: [], total: 0 })
    const repo = createCommercePaymentsRepository({ request })
    await repo.ledger('b1', { page: 3, pageSize: 500, search: '  CF-1 ', channel: 'carefind' })
    const [path, init] = request.mock.calls[0]
    expect(path).toBe('rpc/commerce_payment_ledger')
    expect(JSON.parse(init.body)).toMatchObject({ p_business_id: 'b1', p_limit: 200, p_offset: 400, p_search: 'CF-1', p_channel: 'carefind', p_payment_status: null })
    expect(Object.keys(repo).sort()).toEqual(['activity', 'ledger', 'orderDetail', 'reconciliation', 'summary'])
  })
})

describe('the activity timeline wording', () => {
  it('a late payment reads as refunded, never as a sale', () => {
    const e = activityEntry({ kind: 'payment_late', order_ref: 'CF-9', detail: { amount_kobo: 250000, reason: 'already_paid' } })
    expect(e.group).toBe('payments')
    expect(e.tone).toBe('warning')
    expect(e.meta).toContain('Refunded to the customer')
    expect(e.meta).toContain('the order had already been paid')
  })

  it('every event kind lands in one of the filter groups', () => {
    const groups = ACTIVITY_GROUPS.map(([k]) => k)
    for (const kind of ['order_placed', 'order_status', 'payment_settled', 'payment_late', 'refund', 'return', 'publication', 'website', 'payout', 'something_new']) {
      expect(groups).toContain(activityEntry({ kind, status: 'requested', detail: {} }).group)
    }
    expect(activityEntry({ kind: 'publication', status: 'product.publication.published', subject: 'Panadol', detail: { channel: 'website' } }).title).toBe('Panadol published on Your website')
  })
})

describe('who sees what', () => {
  const keys = (role, perms) => SECTIONS.filter(([, , allowed]) => allowed(commerceAccess(role, perms))).map(([k]) => k)

  it('the Owner sees every section; each switch opens only its own sections', () => {
    expect(keys('Owner', {})).toEqual(['overview', 'products', 'orders', 'payments', 'storefront', 'activity', 'settings'])
    expect(keys('Cashier', { canManageCommerceOrders: true })).toEqual(['overview', 'orders', 'payments', 'activity', 'settings'])
    expect(keys('Store Lead', { canAddProducts: true })).toEqual(['overview', 'products', 'storefront', 'settings'])
    expect(commerceAccess('Cashier', {})).toMatchObject({ isOwner: false, canPublish: false, canOrders: false, canManageWebsite: false })
  })

  it('the CareFind store page link is offered only when the store can show', () => {
    expect(carefindStoreProblems({ brand: { status: 'active' }, approved: true })).toEqual([])
    expect(carefindStoreProblems({ brand: { status: 'suspended', visible_on_carefind: false }, approved: false }).map((p) => p.key)).toEqual(['approval', 'status', 'hidden'])
    expect(carefindStoreUrl('b 1')).toMatch(/\/store\/b%201$/)
    expect(carefindStoreUrl('')).toBe('')
  })
})

describe('order steps', () => {
  it('fulfilment moves one step at a time; a pickup order is finished when collected', () => {
    expect(nextSteps({ status: 'paid' })[0]).toMatchObject({ to: 'accepted', label: 'Accept' })
    expect(nextSteps({ status: 'ready_for_pickup', delivery_preference: 'pickup' })[0]).toMatchObject({ to: 'delivered', note: 'Collected by customer' })
    expect(nextSteps({ status: 'ready_for_pickup', delivery_preference: 'home' })[0].to).toBe('in_transit')
    // no step is offered while the payment is not confirmed
    expect(nextSteps({ status: 'pending_payment' })).toEqual([])
    expect(nextSteps({ status: 'delivered' })).toEqual([])
  })

  it('cancelling is offered until the order is handed over', () => {
    expect(canCancel({ status: 'paid' })).toBe(true)
    expect(canCancel({ status: 'in_transit' })).toBe(false)
    expect(canCancel({ status: 'refund_requested' })).toBe(false)
  })
})
