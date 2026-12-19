import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// The Online Store's Products section on the live publication model: Activate / Pause set the listing's lifecycle, and
// each channel switch (the product drawer's Channels tab) is one set_product_publication call (carehub_20270332,
// carehub_20270334). After every change the drawer reads the listing back, so what it shows is what the database holds.

const repo = vi.hoisted(() => ({
  getListings: vi.fn(),
  getApplication: vi.fn(),
  getInventoryWithStatus: vi.fn(),
  getTermsForSegment: vi.fn(),
  getEcommerceProduct: vi.fn(),
  getImages: vi.fn(),
  getPublicationHistory: vi.fn(),
  setPublication: vi.fn(),
  activate: vi.fn(),
  setStatus: vi.fn(),
}))
vi.mock('../repositories', async () => {
  const actual = await vi.importActual('../repositories')
  return { mergeInventoryStatus: actual.mergeInventoryStatus, createEcommerceRepository: () => repo }
})
vi.mock('../shopVendorRepository', () => ({ createShopVendorRepository: () => ({ listOrdersPage: vi.fn().mockResolvedValue({ rows: [], total: 0 }), listOrdersForPeriod: vi.fn().mockResolvedValue([]) }) }))
vi.mock('../repositories/commercePayments', () => ({ createCommercePaymentsRepository: () => ({}) }))
vi.mock('../../wallet/repositories', () => ({ createWalletRepository: () => ({}) }))
vi.mock('../../website/repositories/websiteRepository', () => ({ createWebsiteRepository: () => ({ getWebsite: vi.fn().mockResolvedValue(null) }) }))
vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), sbUpload: vi.fn(), sbFetchWithCount: vi.fn() }))
vi.mock('../../../lib/authClient', () => ({ authClient: { auth: { getSession: vi.fn() } } }))
vi.mock('../VendorTrackingPanel', () => ({ default: () => null }))

import Ecommerce from '../Ecommerce'

const PRODUCT = { id: 'p1', name: 'Panadol Extra', stock: 40, price: 500 }
const listing = (status, channels = {}) => ({
  id: 'l1', product_id: 'p1', business_id: 'b1', status, description: 'Pain relief tablets, 500mg', category: 'Pain',
  product_publications: Object.entries(channels).map(([channel, on]) => ({ channel, is_published: on, published_at: null })),
})

describe('Online Store: publishing a product', () => {
  let host, root
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  const render = async (props = {}) => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/dashboard/ecommerce?section=products']}>
          <Ecommerce brand={{ id: 'b1', business_type: 'pharmacy' }} role="Owner" products={[PRODUCT]} catalog={{ status: 'ready', reload: vi.fn() }} {...props} />
        </MemoryRouter>,
      )
    })
    await flush(); await flush()
  }
  const button = (text, scope = host) => [...scope.querySelectorAll('button')].find((b) => b.textContent.trim() === text)
  const sw = (label) => [...host.querySelectorAll('[role="switch"]')].find((b) => b.textContent.includes(label))
  // the product drawer, on its Channels tab
  const open = async () => {
    await act(async () => { host.querySelector('button[aria-label="Manage Panadol Extra"]').click() })
    await flush()
    await act(async () => { document.getElementById('product-tab-channels').click() })
    await flush()
  }

  beforeEach(() => {
    Object.values(repo).forEach((f) => f.mockReset())
    repo.getApplication.mockResolvedValue({ status: 'Approved' })
    repo.getTermsForSegment.mockResolvedValue({ body: 'Terms' })
    repo.getImages.mockResolvedValue([{ id: 'i1', url: 'a.png', position: 0 }])
    repo.getPublicationHistory.mockResolvedValue([])
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  })
  afterEach(async () => { await act(async () => { root.unmount() }); host.remove() })

  it('switches the website on with one call and shows what the database now holds', async () => {
    repo.getListings.mockResolvedValue([listing('Active', { carefind: true })])
    repo.setPublication.mockResolvedValue({ channel: 'website', is_published: true })
    repo.getEcommerceProduct.mockResolvedValue(listing('Active', { carefind: true, website: true }))
    await render()
    await open()
    expect(sw('Your website').getAttribute('aria-checked')).toBe('false')
    await act(async () => { sw('Your website').click() })
    await flush()
    expect(repo.setPublication).toHaveBeenCalledTimes(1)
    expect(repo.setPublication).toHaveBeenCalledWith('l1', 'website', true)
    expect(repo.getEcommerceProduct).toHaveBeenCalledWith('b1', 'p1')
    expect(sw('Your website').getAttribute('aria-checked')).toBe('true')
    expect(repo.getPublicationHistory).toHaveBeenLastCalledWith('l1')
  })

  it('activates a product that is not active yet, then offers the channels', async () => {
    repo.getListings.mockResolvedValue([listing('Not Activated')])
    repo.activate.mockResolvedValue(null)
    repo.getEcommerceProduct.mockResolvedValue(listing('Active'))
    await render()
    await open()
    expect(sw('CareFind Shop').disabled).toBe(true)
    await act(async () => { button('Activate').click() })
    await flush()
    expect(repo.activate).toHaveBeenCalledWith('b1', 'p1')
    expect(sw('CareFind Shop').disabled).toBe(false)
    expect(host.textContent).toMatch(/not published on any channel/)
  })

  it('pauses an Active product from the table, keeping its channels', async () => {
    repo.getListings.mockResolvedValue([listing('Active', { carefind: true, website: true })])
    repo.setStatus.mockResolvedValue(null)
    repo.getEcommerceProduct.mockResolvedValue(listing('Paused', { carefind: true, website: true }))
    await render()
    await act(async () => { host.querySelector('button[aria-label="Pause Panadol Extra"]').click() })
    await flush()
    expect(repo.setStatus).toHaveBeenCalledWith('b1', 'p1', 'Paused')
    expect(repo.setPublication).not.toHaveBeenCalled()
  })

  it('a role without "Add products" sees no product publishing', async () => {
    repo.getListings.mockResolvedValue([listing('Active', { carefind: true })])
    await render({ role: 'Sales Rep', perms: { canAddProducts: false, canManageCommerceOrders: true } })
    expect([...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).not.toContain('Products')
    expect(host.querySelector('button[aria-label="Manage Panadol Extra"]')).toBeNull()
    expect(host.querySelector('button[aria-label="Pause Panadol Extra"]')).toBeNull()
  })

  it('a role with "Add products" may publish', async () => {
    repo.getListings.mockResolvedValue([listing('Active', { carefind: true })])
    await render({ role: 'Store Lead', perms: { canAddProducts: true } })
    await open()
    expect(sw('Your website').disabled).toBe(false)
  })
})
