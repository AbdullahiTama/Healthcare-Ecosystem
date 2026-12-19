import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// The Online Store as a commerce centre: sections by permission, and the vendor's side of an order (Shop-Flow-Review
// SV-1 .. SV-3): a notification opens the order, the inbox filters in the database, a pickup order is finished when the
// customer collects it, cancelling goes through cancel_shop_order, and no control can mark a payment as paid.

const vendor = vi.hoisted(() => ({
  listOrdersPage: vi.fn(),
  listOrdersForPeriod: vi.fn(),
  getOrder: vi.fn(),
  updateStatus: vi.fn(),
  quoteDelivery: vi.fn(),
  sendMessage: vi.fn(),
  cancelOrder: vi.fn(),
  processReturn: vi.fn(),
}))
const payments = vi.hoisted(() => ({
  summary: vi.fn(), ledger: vi.fn(), orderDetail: vi.fn(), reconciliation: vi.fn(), activity: vi.fn(),
}))
const store = vi.hoisted(() => ({
  getListings: vi.fn(),
  getApplication: vi.fn(),
  getInventoryWithStatus: vi.fn(),
  getTermsForSegment: vi.fn(),
}))
vi.mock('../shopVendorRepository', () => ({ createShopVendorRepository: () => vendor }))
vi.mock('../repositories/commercePayments', () => ({ createCommercePaymentsRepository: () => payments }))
vi.mock('../../wallet/repositories', () => ({ createWalletRepository: () => ({ getWallet: vi.fn().mockResolvedValue(null), getWithdrawals: vi.fn().mockResolvedValue([]) }) }))
vi.mock('../../website/repositories/websiteRepository', () => ({ createWebsiteRepository: () => ({ getWebsite: vi.fn().mockResolvedValue(null) }) }))
vi.mock('../repositories', () => ({ mergeInventoryStatus: () => [], createEcommerceRepository: () => store }))
vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), sbUpload: vi.fn(), sbFetchWithCount: vi.fn() }))
vi.mock('../../../lib/authClient', () => ({ authClient: { auth: { getSession: vi.fn() } } }))
vi.mock('../VendorTrackingPanel', () => ({ default: () => null }))

import Ecommerce from '../Ecommerce'

const ORDER = {
  id: 'o1', order_ref: 'CF-100', status: 'ready_for_pickup', payment_status: 'paid', delivery_preference: 'pickup',
  customer_name: 'Ada', subtotal_kobo: 20000, fulfilment_kobo: 50000, delivery_kobo: 0, total_kobo: 70000, commission_kobo: 4000,
  created_at: '2026-10-01T10:00:00Z', items: [], history: [], messages: [], shop_order_items: [],
}

describe('Ecommerce: the commerce centre and vendor orders', () => {
  let host, root, location
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  function Probe() { location = useLocation(); return null }
  const render = async (path = '/dashboard/ecommerce?section=orders', props = {}) => {
    const page = <Ecommerce brand={{ id: 'b1', business_type: 'pharmacy', status: 'active' }} role='Owner' {...props} />
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path='/dashboard/ecommerce' element={<>{page}<Probe /></>} />
            <Route path='/dashboard/ecommerce/orders/:orderId' element={<>{page}<Probe /></>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    await flush(); await flush()
  }
  const button = (text, scope = host) => [...scope.querySelectorAll('button')].find((b) => b.textContent.trim() === text)
  const dialog = () => host.querySelector('[role="dialog"]')
  const dialogTitle = () => document.getElementById(dialog().getAttribute('aria-labelledby'))?.textContent
  const tabs = () => [...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent)
  const openRow = async (ref = 'CF-100') => { await act(async () => { host.querySelector(`[aria-label="Open order ${ref}"]`).click() }); await flush() }
  const choose = async (select, value) => { await act(async () => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })) }); await flush() }

  beforeEach(() => {
    Object.values(vendor).forEach((f) => f.mockReset())
    Object.values(payments).forEach((f) => f.mockReset())
    Object.values(store).forEach((f) => f.mockReset())
    vendor.listOrdersPage.mockResolvedValue({ rows: [ORDER], total: 1 })
    vendor.listOrdersForPeriod.mockResolvedValue([ORDER])
    vendor.getOrder.mockResolvedValue(ORDER)
    vendor.updateStatus.mockResolvedValue(null)
    Object.values(payments).forEach((f) => f.mockResolvedValue({ available: false }))
    store.getListings.mockResolvedValue([])
    store.getApplication.mockResolvedValue({ status: 'Approved' })
    store.getInventoryWithStatus.mockResolvedValue([])
    store.getTermsForSegment.mockResolvedValue({ id: 't1', title: 'Terms', content: 'Terms' })
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  })
  afterEach(async () => { await act(async () => { root.unmount() }); host.remove() })

  describe('sections by permission', () => {
    it('the Owner sees every section, and Overview first', async () => {
      await render('/dashboard/ecommerce')
      expect(tabs()).toEqual(['Overview', 'Products', 'Orders', 'Payments', 'Storefront', 'Activity', 'Settings'])
      expect(host.querySelector('[role="tab"][aria-selected="true"]').textContent).toBe('Overview')
    })

    it('a role with "Manage online orders" only runs orders, payments and activity', async () => {
      await render('/dashboard/ecommerce?section=products', { role: 'Cashier', perms: { canManageCommerceOrders: true } })
      expect(tabs()).toEqual(['Overview', 'Orders', 'Payments', 'Activity', 'Settings'])
      // asking for a section the role may not open shows Overview instead
      expect(host.querySelector('[role="tab"][aria-selected="true"]').textContent).toBe('Overview')
    })

    it('a role with "Add products" only manages products and storefront, and reads no orders', async () => {
      await render('/dashboard/ecommerce', { role: 'Store Lead', perms: { canAddProducts: true } })
      expect(tabs()).toEqual(['Overview', 'Products', 'Storefront', 'Settings'])
      expect(vendor.listOrdersForPeriod).not.toHaveBeenCalled()
    })

    it('a role with neither sees why, and nothing is loaded', async () => {
      await render('/dashboard/ecommerce', { role: 'Cashier', perms: {} })
      expect(host.textContent).toContain('Only the business Owner, or a role with "Add products" or "Manage online orders"')
      expect(store.getApplication).not.toHaveBeenCalled()
      expect(vendor.listOrdersPage).not.toHaveBeenCalled()
    })

    it('a notification link does not open an order for a role without "Manage online orders"', async () => {
      await render('/dashboard/ecommerce/orders/o1', { role: 'Store Lead', perms: { canAddProducts: true } })
      expect(vendor.getOrder).not.toHaveBeenCalled()
      expect(dialog()).toBeNull()
    })
  })

  it('opens the order named in the URL (a notification link) and returns to Orders when it is closed', async () => {
    await render('/dashboard/ecommerce/orders/o1')
    expect(vendor.getOrder).toHaveBeenCalledWith('o1')
    expect(dialogTitle()).toBe('Order CF-100')
    await act(async () => { dialog().querySelector('button[aria-label="Close"]').click() })
    await flush()
    expect(dialog()).toBeNull()
    expect(location.pathname).toBe('/dashboard/ecommerce')
    expect(location.search).toBe('?section=orders')
  })

  it('says so when the order in the URL is not this business\'s, instead of loading forever', async () => {
    vendor.getOrder.mockResolvedValue(null)
    await render('/dashboard/ecommerce/orders/someone-elses')
    expect(dialog()).toBeNull()
    expect(host.textContent).toContain('This order could not be found for your business')
  })

  it('filters in the database by the status just chosen (not the one before it)', async () => {
    await render()
    await choose(host.querySelector('select[aria-label="Order status"]'), 'paid')
    expect(vendor.listOrdersPage).toHaveBeenLastCalledWith('b1', expect.objectContaining({ status: 'paid', page: 1 }))
  })

  it('shows where each order was placed and filters by sales channel, keeping the chosen status', async () => {
    vendor.listOrdersPage.mockResolvedValue({ rows: [ORDER, { ...ORDER, id: 'o2', order_ref: 'CF-200', source_channel: 'business_website' }], total: 2 })
    await render()
    expect(host.querySelector('[aria-label="Open order CF-100"]').textContent).toContain('CareFind')
    expect(host.querySelector('[aria-label="Open order CF-200"]').textContent).toContain('Business website')
    await choose(host.querySelector('select[aria-label="Order status"]'), 'paid')
    await choose(host.querySelector('select[aria-label="Sales channel"]'), 'business_website')
    expect(vendor.listOrdersPage).toHaveBeenLastCalledWith('b1', expect.objectContaining({ status: 'paid', channel: 'business_website' }))
  })

  it('the order drawer says which storefront the order came from, and keeps payment and fulfilment apart', async () => {
    vendor.getOrder.mockResolvedValue({ ...ORDER, source_channel: 'business_website' })
    await render()
    await openRow()
    expect(location.search).toBe('?section=orders&order=o1')
    expect(dialog().textContent).toContain('Ordered on: Business website')
    expect(dialog().textContent).toContain('Payment: Paid')
    expect(dialog().textContent).toContain('Fulfilment:')
  })

  it('offers no control that marks a payment as paid', async () => {
    vendor.getOrder.mockResolvedValue({ ...ORDER, status: 'pending_payment', payment_status: 'pending' })
    await render()
    await openRow()
    const labels = [...dialog().querySelectorAll('button')].map((b) => `${b.textContent} ${b.getAttribute('aria-label') || ''}`)
    expect(labels.some((l) => /paid|confirm payment|mark.*pay/i.test(l))).toBe(false)
    expect(dialog().textContent).toContain('cannot be marked as paid by hand')
  })

  it('a pickup order ready for collection is completed as "Collected by Customer", never sent in transit', async () => {
    await render()
    await openRow()
    expect(button('In Transit')).toBeUndefined()
    await act(async () => { button('Collected by Customer').click() })
    await flush()
    expect(vendor.updateStatus).toHaveBeenCalledWith('o1', 'delivered', 'Collected by customer')
  })

  it('a home delivery ready to go is sent in transit', async () => {
    vendor.getOrder.mockResolvedValue({ ...ORDER, delivery_preference: 'home' })
    await render()
    await openRow()
    expect(button('Collected by Customer')).toBeUndefined()
    expect(button('In Transit')).toBeDefined()
  })

  it('cancels through cancel_shop_order with the reason given, after confirming', async () => {
    vendor.getOrder.mockResolvedValue({ ...ORDER, status: 'paid' })
    vendor.cancelOrder.mockResolvedValue('ok')
    await render()
    await openRow()
    await act(async () => { button('Cancel order').click() })
    const reason = document.getElementById('cancel-reason')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    await act(async () => { setter.call(reason, 'Out of stock at the branch'); reason.dispatchEvent(new Event('input', { bubbles: true })) })
    // the confirmation is the innermost dialog (it opens inside the order drawer)
    const confirmDialog = [...document.querySelectorAll('[role="dialog"]')].pop()
    expect(confirmDialog.textContent).toContain('refunded')
    const confirm = button('Cancel order', confirmDialog)
    await act(async () => { confirm.click() })
    await flush()
    expect(vendor.cancelOrder).toHaveBeenCalledWith('o1', 'Out of stock at the branch')
    expect(vendor.updateStatus).not.toHaveBeenCalled()
  })

  it('quotes delivery through the form in the drawer (no browser prompt) and shows the order waiting for payment', async () => {
    const promptSpy = vi.spyOn(window, 'prompt')
    const waiting = { ...ORDER, status: 'delivery_quote_pending', payment_status: 'pending', delivery_preference: 'home', delivery_city: 'Jalingo' }
    vendor.getOrder.mockResolvedValueOnce(waiting).mockResolvedValue({ ...waiting, status: 'pending_payment', delivery_kobo: 250000 })
    vendor.quoteDelivery.mockResolvedValue(null)
    await render()
    await openRow()
    await act(async () => { button('Quote Delivery').click() })
    const input = host.querySelector('form[aria-label="Delivery quote"] input')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    await act(async () => { setter.call(input, '2500'); input.dispatchEvent(new Event('input', { bubbles: true })) })
    await act(async () => { host.querySelector('form[aria-label="Delivery quote"]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    await flush()
    expect(vendor.quoteDelivery).toHaveBeenCalledWith('o1', 250000)
    expect(promptSpy).not.toHaveBeenCalled()
    expect(host.querySelector('form[aria-label="Delivery quote"]')).toBeNull()
    expect(dialog().textContent).toContain('Awaiting payment')
    promptSpy.mockRestore()
  })

  it('Overview counts what waits over the whole inbox and hands the filter to Orders', async () => {
    // one paid order to accept, older than the overview's period (so not among the period's orders)
    vendor.listOrdersForPeriod.mockResolvedValue([])
    vendor.listOrdersPage.mockImplementation(async (_id, f) => ({ rows: [], total: f.status === 'paid' ? 1 : 0 }))
    await render('/dashboard/ecommerce')
    expect(vendor.listOrdersPage).toHaveBeenCalledWith('b1', { status: 'paid', page: 1, pageSize: 1 })
    expect(host.textContent).not.toContain('waiting for a delivery quote')
    const alert = [...host.querySelectorAll('button')].find((b) => b.textContent.includes('paid order to accept'))
    await act(async () => { alert.click() })
    await flush()
    expect(host.querySelector('[role="tab"][aria-selected="true"]').textContent).toBe('Orders')
    expect(vendor.listOrdersPage).toHaveBeenLastCalledWith('b1', expect.objectContaining({ status: 'paid' }))
  })
})
