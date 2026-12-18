import { describe, it, expect, vi } from 'vitest'
import { orderChannel, orderChannelLabel, ORDER_CHANNELS } from '../services/orderChannels'
import { createShopVendorRepository } from '../shopVendorRepository'

describe('order channels', () => {
  it('an order without a channel (placed before channels were recorded) is a CareFind order', () => {
    expect(orderChannel({})).toBe('carefind')
    expect(orderChannelLabel({ source_channel: null })).toBe('CareFind')
    expect(orderChannelLabel({ source_channel: 'business_website' })).toBe('Business website')
    expect(ORDER_CHANNELS.map((c) => c.value)).toEqual(['carefind', 'business_website'])
  })

  it('the orders inbox filters by a known channel only (nothing else reaches the query string)', async () => {
    const requestWithCount = vi.fn(async () => ({ data: [], total: 0 }))
    const repo = createShopVendorRepository({ request: vi.fn(), requestWithCount })
    await repo.listOrdersPage('b1', { channel: 'business_website' })
    expect(requestWithCount.mock.calls[0][0]).toContain('&source_channel=eq.business_website')
    await repo.listOrdersPage('b1', { channel: 'carefind&vendor_business_id=neq.b1' })
    expect(requestWithCount.mock.calls[1][0]).not.toContain('source_channel')
    expect(requestWithCount.mock.calls[1][0]).not.toContain('neq')
  })
})
