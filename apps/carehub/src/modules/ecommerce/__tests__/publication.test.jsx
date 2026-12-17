import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import PublicationControl from '../components/PublicationControl'
import {
  PUBLICATION_CHANNELS, publicationOf, publicationLabel, publicationBlockers, publicationWarningText, matchesPublicationFilter,
} from '../services/publication'
import { createEcommerceRepository, mergeInventoryStatus } from '../repositories'

// Product publication (carehub_20270325): one listing, four states, one control. The database decides (tested on PGlite in
// apps/carefind/src/test/carehub-platform/productPublication.db.test.js); these cover what the screen reads and sends.

describe('publication state', () => {
  it('reads exactly four states from the listing', () => {
    expect(publicationOf(null)).toBe('none')
    expect(publicationOf({ status: 'Not Activated', publish_website: false })).toBe('none')
    expect(publicationOf({ status: 'Active', publish_website: false })).toBe('carefind')
    expect(publicationOf({ status: 'Paused', publish_website: true })).toBe('website')
    expect(publicationOf({ status: 'Active', publish_website: true })).toBe('both')
    expect(PUBLICATION_CHANNELS).toEqual(['none', 'carefind', 'website', 'both'])
  })

  it('an existing CareFind listing (no website flag yet) reads as CareFind only', () => {
    expect(publicationOf({ status: 'Active' })).toBe('carefind')
    expect(publicationLabel('carefind')).toBe('CareFind only')
  })

  it('a restricted listing is on no channel in the product table', () => {
    const rows = mergeInventoryStatus([{ id: 'p1', stock: 4 }], [{ product_id: 'p1', status: 'Active', publish_website: true, is_restricted: true }])
    expect(rows[0].publication).toBe('none')
    expect(rows[0].status).toBe('Restricted')
  })

  it('the product table carries the publication of each product', () => {
    const rows = mergeInventoryStatus(
      [{ id: 'p1', stock: 4 }, { id: 'p2', stock: 0 }, { id: 'p3', stock: 9 }],
      [{ product_id: 'p1', status: 'Active', publish_website: true }, { product_id: 'p2', status: 'Paused', publish_website: true }],
    )
    expect(rows.map((r) => r.publication)).toEqual(['both', 'website', 'none'])
  })

  it('filters by channel: "CareFind" and "Website" include "both"', () => {
    expect(matchesPublicationFilter('both', 'carefind')).toBe(true)
    expect(matchesPublicationFilter('both', 'website')).toBe(true)
    expect(matchesPublicationFilter('website', 'carefind')).toBe(false)
    expect(matchesPublicationFilter('none', 'none')).toBe(true)
    expect(matchesPublicationFilter('carefind', 'all')).toBe(true)
  })

  it('lists what blocks publishing, as the database checks it', () => {
    expect(publicationBlockers({ approved: false, listing: null, imageCount: 0 })).toEqual(['Apply for the online store first.', 'Save the product details first.'])
    expect(publicationBlockers({ approved: true, listing: { description: 'short', category: '' }, imageCount: 0 }))
      .toEqual(['Add a description of at least 10 characters.', 'Choose a category.', 'Add at least one image.'])
    expect(publicationBlockers({ approved: true, listing: { description: 'A complete description', category: 'medicine' }, imageCount: 1 })).toEqual([])
  })

  it('explains the database warnings', () => {
    expect(publicationWarningText(['out_of_stock'])[0]).toMatch(/out of stock/)
    expect(publicationWarningText(['prescription_hidden'])[0]).toMatch(/prescription/)
    expect(publicationWarningText(undefined)).toEqual([])
  })
})

describe('repository', () => {
  it('sends the one control to set_product_publication', async () => {
    const request = vi.fn().mockResolvedValue([{ channels: 'both', warnings: [] }])
    const repo = createEcommerceRepository({ request })
    const res = await repo.setPublication('l1', 'both', 'Launch')
    expect(request).toHaveBeenCalledWith('rpc/set_product_publication', { method: 'POST', body: JSON.stringify({ p_listing_id: 'l1', p_channels: 'both', p_reason: 'Launch' }) })
    expect(res.channels).toBe('both')
  })

  it('refuses anything other than the four states without calling the server', async () => {
    const request = vi.fn()
    const repo = createEcommerceRepository({ request })
    await expect(repo.setPublication('l1', 'everywhere')).rejects.toThrow(/CareFind, website, both or neither/)
    await expect(repo.setPublication(null, 'both')).rejects.toThrow(/Save the product details/)
    expect(request).not.toHaveBeenCalled()
  })

  it('reads the publication history, and none before the migration exists', async () => {
    const request = vi.fn().mockRejectedValue(new Error('relation "product_publication_events" does not exist (42P01)'))
    expect(await createEcommerceRepository({ request }).getPublicationHistory('l1')).toEqual([])
    const ok = vi.fn().mockResolvedValue([{ id: 'h1' }])
    expect(await createEcommerceRepository({ request: ok }).getPublicationHistory('l1')).toEqual([{ id: 'h1' }])
    expect(ok.mock.calls[0][0]).toContain('product_publication_events?ecommerce_product_id=eq.l1')
  })
})

describe('PublicationControl', () => {
  let host, root
  beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
  afterEach(async () => { await act(async () => { root.unmount() }); host.remove() })
  const render = (props) => act(async () => { root.render(<PublicationControl {...props} />) })
  const radio = (value) => host.querySelector(`input[type="radio"][value="${value}"]`)
  const save = () => [...host.querySelectorAll('button')].find((b) => b.textContent.includes('Save publication'))

  it('offers exactly the four choices with the current one selected', async () => {
    await render({ value: 'carefind', onSave: vi.fn() })
    expect([...host.querySelectorAll('input[type="radio"]')].map((r) => r.value)).toEqual(['none', 'carefind', 'website', 'both'])
    expect(radio('carefind').checked).toBe(true)
    expect(save().disabled).toBe(true) // nothing changed yet
  })

  it('saves the chosen state and shows the database warnings', async () => {
    const onSave = vi.fn().mockResolvedValue({ channels: 'both', warnings: ['out_of_stock'] })
    await render({ value: 'carefind', onSave })
    await act(async () => { radio('both').click() })
    await act(async () => { save().click() })
    expect(onSave).toHaveBeenCalledWith('both')
    expect(host.textContent).toMatch(/out of stock/)
  })

  it('shows what is missing and will not publish an incomplete product, but can always unpublish', async () => {
    const onSave = vi.fn().mockResolvedValue({ channels: 'none' })
    await render({ value: 'website', onSave, blockers: ['Add at least one image.'] })
    await act(async () => { radio('both').click() })
    expect(host.textContent).toContain('Add at least one image.')
    expect(save().disabled).toBe(true)
    await act(async () => { radio('none').click() })
    expect(save().disabled).toBe(false)
    await act(async () => { save().click() })
    expect(onSave).toHaveBeenCalledWith('none')
  })

  it('shows the database refusal', async () => {
    await render({ value: 'none', onSave: vi.fn().mockRejectedValue(new Error('You are not allowed to publish products for this business')) })
    await act(async () => { radio('website').click() })
    await act(async () => { save().click() })
    expect(host.querySelector('[role="alert"]').textContent).toMatch(/not allowed/)
  })

  it('is read-only without the Publish products switch', async () => {
    await render({ value: 'both', canPublish: false, onSave: vi.fn() })
    expect(host.querySelector('fieldset').disabled).toBe(true)
    expect(host.textContent).toMatch(/Publish products/)
  })

  it('lists the publication history', async () => {
    await render({ value: 'both', onSave: vi.fn(), history: [{ id: 'h1', created_at: '2026-12-15T10:00:00Z', from_channels: 'carefind', to_channels: 'both', source: 'publication_control', actor_email: 'pat@pharm.ng' }] })
    expect(host.textContent).toContain('CareFind only → CareFind and website')
    expect(host.textContent).toContain('pat@pharm.ng')
  })
})
