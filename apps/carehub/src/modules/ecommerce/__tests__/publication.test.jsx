import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import PublicationControl from '../components/PublicationControl'
import {
  CHANNELS, PUBLICATION_EMBED, channelsOf, publicationOf, publicationLabel, publicationBlockers, publicationWarnings,
  publicationWarningText, matchesPublicationFilter, historyEntry,
} from '../services/publication'
import { createEcommerceRepository, mergeInventoryStatus } from '../repositories'

// Product publication on the live model: product_publications, one row per listing and channel, written only by
// set_product_publication(listing, channel, on) (carehub_20270332; the website channel opened by carehub_20270334). The
// database decides (tested on PGlite in apps/carefind/src/test/carehub-platform/productPublication.db.test.js); these
// cover what the screen reads and sends.

const pub = (channel, isPublished = true) => ({ channel, is_published: isPublished, published_at: isPublished ? '2026-12-17T08:00:00Z' : null })

describe('publication state', () => {
  it('reads the channels from the listing\'s publication rows', () => {
    expect(channelsOf(null)).toEqual({ carefind: false, website: false })
    expect(channelsOf({ product_publications: [pub('carefind')] })).toEqual({ carefind: true, website: false })
    expect(channelsOf({ product_publications: [pub('carefind', false), pub('website')] })).toEqual({ carefind: false, website: true })
    expect(CHANNELS.map((c) => c.key)).toEqual(['carefind', 'website'])
    expect(PUBLICATION_EMBED).toBe('product_publications(channel,is_published,published_at)')
  })

  it('is on a channel only while the listing is Active and not restricted', () => {
    const both = [pub('carefind'), pub('website')]
    expect(publicationOf(null)).toBe('none')
    expect(publicationOf({ status: 'Active', product_publications: both })).toBe('both')
    expect(publicationOf({ status: 'Active', product_publications: [pub('website')] })).toBe('website')
    expect(publicationOf({ status: 'Active', product_publications: [] })).toBe('none')
    // Paused keeps the choices but hides the listing everywhere
    expect(publicationOf({ status: 'Paused', product_publications: both })).toBe('none')
    expect(publicationOf({ status: 'Active', is_restricted: true, product_publications: both })).toBe('none')
    expect(publicationLabel('carefind')).toBe('CareFind only')
  })

  it('an Active listing with no publication row is on no channel (nothing is assumed)', () => {
    expect(publicationOf({ status: 'Active' })).toBe('none')
  })

  it('the product table carries the publication of each product', () => {
    const rows = mergeInventoryStatus(
      [{ id: 'p1', stock: 4 }, { id: 'p2', stock: 3 }, { id: 'p3', stock: 9 }, { id: 'p4', stock: 2 }],
      [
        { product_id: 'p1', status: 'Active', product_publications: [pub('carefind'), pub('website')] },
        { product_id: 'p2', status: 'Paused', product_publications: [pub('website')] },
        { product_id: 'p4', status: 'Active', is_restricted: true, product_publications: [pub('carefind')] },
      ],
    )
    expect(rows.map((r) => r.publication)).toEqual(['both', 'none', 'none', 'none'])
    expect(rows[3].status).toBe('Restricted')
  })

  it('filters by channel: "CareFind" and "Website" include "both"', () => {
    expect(matchesPublicationFilter('both', 'carefind')).toBe(true)
    expect(matchesPublicationFilter('both', 'website')).toBe(true)
    expect(matchesPublicationFilter('website', 'carefind')).toBe(false)
    expect(matchesPublicationFilter('none', 'none')).toBe(true)
    expect(matchesPublicationFilter('carefind', 'all')).toBe(true)
  })

  it('lists what blocks publishing, in the order the database checks it', () => {
    expect(publicationBlockers({ approved: false, listing: null, imageCount: 0 })).toEqual(['Apply for the online store first.', 'Save the product details first.'])
    expect(publicationBlockers({ approved: true, listing: { status: 'Not Activated', description: 'short', category: '' }, imageCount: 0 }))
      .toEqual(['Activate this product first.', 'Add a description of at least 10 characters.', 'Choose a category.', 'Add at least one image.'])
    expect(publicationBlockers({ approved: true, listing: { status: 'Active', description: 'A complete description', category: 'medicine' }, imageCount: 1 })).toEqual([])
  })

  it('warns about what hides a published product even so', () => {
    expect(publicationWarnings({ listing: { status: 'Active' }, product: { stock: 0 } })).toEqual(['out_of_stock'])
    expect(publicationWarnings({ listing: { prescription_required: true }, product: { stock: 5 } })).toEqual(['prescription_hidden'])
    expect(publicationWarnings({ listing: {}, product: { stock: 5, rx_status: 'controlled' } })).toEqual(['prescription_hidden'])
    expect(publicationWarnings({ listing: null })).toEqual([])
    expect(publicationWarningText(['out_of_stock'])[0]).toMatch(/out of stock/)
    expect(publicationWarningText(['prescription_hidden'])[0]).toMatch(/prescription/)
    expect(publicationWarningText(undefined)).toEqual([])
  })

  it('turns an audit_log row into a history line without exposing who by email or id', () => {
    const e = historyEntry({ id: 'a1', action: 'product.publication.published', actor_type: 'staff', created_at: '2026-12-17T09:00:00Z', metadata: { channel: 'website', ecommerce_product_id: 'l1' } })
    expect(e).toEqual({ id: 'a1', at: '2026-12-17T09:00:00Z', text: 'Published on Your website', by: 'a team member' })
    expect(historyEntry({ id: 'a2', action: 'product.publication.unpublished', actor_type: 'owner', metadata: { channel: 'carefind' } }).text).toBe('Taken off CareFind Shop')
    expect(historyEntry({ id: 'a3', action: 'product.publication.unpublished', actor_type: 'platform', metadata: { channel: 'carefind' } }).by).toBe('CareHub support')
  })
})

describe('repository', () => {
  it('sends one channel per call to the live set_product_publication', async () => {
    const request = vi.fn().mockResolvedValue({ channel: 'website', is_published: true })
    const repo = createEcommerceRepository({ request })
    const res = await repo.setPublication('l1', 'website', true)
    expect(request).toHaveBeenCalledWith('rpc/set_product_publication', { method: 'POST', body: JSON.stringify({ p_ecommerce_product_id: 'l1', p_channel: 'website', p_is_published: true }) })
    expect(res.is_published).toBe(true)
    await repo.setPublication('l1', 'carefind', false)
    expect(request).toHaveBeenLastCalledWith('rpc/set_product_publication', { method: 'POST', body: JSON.stringify({ p_ecommerce_product_id: 'l1', p_channel: 'carefind', p_is_published: false }) })
  })

  it('refuses an unknown channel or a missing choice without calling the server', async () => {
    const request = vi.fn()
    const repo = createEcommerceRepository({ request })
    await expect(repo.setPublication('l1', 'both', true)).rejects.toThrow(/CareFind or your website/)
    await expect(repo.setPublication('l1', 'website')).rejects.toThrow(/publish or unpublish/)
    await expect(repo.setPublication(null, 'website', true)).rejects.toThrow(/Save the product details/)
    expect(request).not.toHaveBeenCalled()
  })

  it('reads listings with their publication rows', async () => {
    const request = vi.fn().mockResolvedValue([])
    const repo = createEcommerceRepository({ request })
    await repo.getEcommerceProduct('b1', 'p1')
    expect(request.mock.calls[0][0]).toBe(`ecommerce_products?business_id=eq.b1&product_id=eq.p1&select=*,${PUBLICATION_EMBED}`)
  })

  it('reads the publication history from audit_log, and none before it exists', async () => {
    const request = vi.fn().mockRejectedValue(new Error('relation "audit_log" does not exist (42P01)'))
    expect(await createEcommerceRepository({ request }).getPublicationHistory('l1')).toEqual([])
    const ok = vi.fn().mockResolvedValue([{ id: 'h1' }])
    expect(await createEcommerceRepository({ request: ok }).getPublicationHistory('l1')).toEqual([{ id: 'h1' }])
    const url = ok.mock.calls[0][0]
    expect(url).toContain('audit_log?target_type=eq.product_publication&metadata->>ecommerce_product_id=eq.l1')
    expect(url).toContain('select=id,action,actor_type,metadata,created_at')
    expect(url).not.toMatch(/actor_id|ip|user_agent/)
  })
})

describe('PublicationControl', () => {
  let host, root
  beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
  afterEach(async () => { await act(async () => { root.unmount() }); host.remove() })
  const render = (props) => act(async () => { root.render(<PublicationControl onToggle={vi.fn()} onActivate={vi.fn()} onPause={vi.fn()} {...props} />) })
  const sw = (label) => [...host.querySelectorAll('[role="switch"]')].find((b) => b.textContent.includes(label))
  const button = (text) => [...host.querySelectorAll('button:not([role="switch"])')].find((b) => b.textContent.trim() === text)

  it('shows one switch per channel with its state', async () => {
    await render({ status: 'Active', channels: { carefind: true, website: false } })
    const switches = [...host.querySelectorAll('[role="switch"]')]
    expect(switches).toHaveLength(2)
    expect(sw('CareFind Shop').getAttribute('aria-checked')).toBe('true')
    expect(sw('Your website').getAttribute('aria-checked')).toBe('false')
    expect(host.querySelector('[role="group"]').getAttribute('aria-label')).toBe('Publication channels')
  })

  it('each switch is its own call: on, then off', async () => {
    const onToggle = vi.fn().mockResolvedValue({})
    await render({ status: 'Active', channels: { carefind: true, website: false }, onToggle })
    await act(async () => { sw('Your website').click() })
    expect(onToggle).toHaveBeenLastCalledWith('website', true)
    await act(async () => { sw('CareFind Shop').click() })
    expect(onToggle).toHaveBeenLastCalledWith('carefind', false)
    expect(onToggle).toHaveBeenCalledTimes(2)
  })

  it('will not switch a channel on while something blocks it, but can always switch one off', async () => {
    const onToggle = vi.fn().mockResolvedValue({})
    await render({ status: 'Active', channels: { carefind: true, website: false }, blockers: ['Add at least one image.'], onToggle })
    expect(host.textContent).toContain('Add at least one image.')
    expect(sw('Your website').disabled).toBe(true)
    expect(sw('CareFind Shop').disabled).toBe(false)
    await act(async () => { sw('CareFind Shop').click() })
    expect(onToggle).toHaveBeenCalledWith('carefind', false)
  })

  it('asks to activate a product that is not active, and activates it', async () => {
    const onActivate = vi.fn().mockResolvedValue()
    await render({ status: 'Not Activated', blockers: ['Activate this product first.'], onActivate })
    expect(host.textContent).toMatch(/Not active yet/)
    expect(sw('CareFind Shop').disabled).toBe(true)
    expect(host.textContent).not.toContain('Before publishing') // activation is explained on its own line
    await act(async () => { button('Activate').click() })
    expect(onActivate).toHaveBeenCalled()
  })

  it('will not activate an incomplete product', async () => {
    await render({ status: 'Not Activated', blockers: ['Activate this product first.', 'Add at least one image.'] })
    expect(button('Activate').disabled).toBe(true)
    expect(host.textContent).toContain('Add at least one image.')
  })

  it('a paused product keeps its choices, hidden everywhere until activated again', async () => {
    await render({ status: 'Paused', channels: { carefind: true, website: true }, blockers: ['Activate this product first.'] })
    expect(host.textContent).toMatch(/Paused\..*Hidden on every channel/)
    expect(sw('CareFind Shop').getAttribute('aria-checked')).toBe('true')
    expect(host.textContent).toMatch(/hidden while the product is not active/)
    expect(button('Activate')).toBeTruthy()
  })

  it('an active product can be paused', async () => {
    const onPause = vi.fn().mockResolvedValue()
    await render({ status: 'Active', channels: { carefind: true, website: false }, onPause })
    await act(async () => { button('Pause').click() })
    expect(onPause).toHaveBeenCalled()
  })

  it('says when an active product is published nowhere', async () => {
    await render({ status: 'Active', channels: { carefind: false, website: false } })
    expect(host.textContent).toMatch(/not published on any channel/)
  })

  it('shows the warnings for a published product', async () => {
    await render({ status: 'Active', channels: { carefind: true, website: false }, warnings: ['out_of_stock'] })
    expect(host.textContent).toMatch(/out of stock/)
  })

  it('shows the database refusal and leaves the switch as it was', async () => {
    await render({ status: 'Active', channels: { carefind: false, website: false }, onToggle: vi.fn().mockRejectedValue(new Error('Online store approval is required before publishing')) })
    await act(async () => { sw('Your website').click() })
    expect(host.querySelector('[role="alert"]').textContent).toMatch(/approval is required/)
    expect(sw('Your website').getAttribute('aria-checked')).toBe('false')
  })

  it('is read-only without "Add products"', async () => {
    await render({ status: 'Active', channels: { carefind: true, website: true }, canPublish: false })
    expect([...host.querySelectorAll('[role="switch"]')].every((b) => b.disabled)).toBe(true)
    expect(button('Pause')).toBeUndefined()
    expect(host.textContent).toMatch(/Add products/)
  })

  it('a restricted product offers no lifecycle button', async () => {
    await render({ status: 'Active', restricted: true, blockers: ['This product is restricted.'] })
    expect(host.textContent).toMatch(/Restricted\./)
    expect(button('Pause')).toBeUndefined()
    expect(button('Activate')).toBeUndefined()
  })

  it('lists the publication history from audit_log rows', async () => {
    await render({
      status: 'Active', channels: { carefind: true, website: true },
      history: [{ id: 'h1', action: 'product.publication.published', actor_type: 'owner', created_at: '2026-12-17T10:00:00Z', metadata: { channel: 'website' } }],
    })
    expect(host.textContent).toContain('Published on Your website')
    expect(host.textContent).toContain('by the owner')
  })
})
