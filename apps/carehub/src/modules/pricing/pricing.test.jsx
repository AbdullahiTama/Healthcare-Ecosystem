// Bulk price update and default markups: choose, preview, confirm once (carehub_20270456).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const net = vi.hoisted(() => ({ handler: null, calls: [] }))
vi.mock('../../services/supabase', () => ({ sbFetch: vi.fn(async (path, o) => { if (path.startsWith('rpc/notification_category')) return 'expiry' // the update is installed
   const body = o?.body ? JSON.parse(o.body) : null; net.calls.push([path, body]); return net.handler(path, body) }), cacheData: vi.fn(), getCached: vi.fn(() => null) }))

import BulkPriceUpdateModal from './BulkPriceUpdateModal'
import MarkupDefaultsModal from './MarkupDefaultsModal'

const PREVIEW = {
  fingerprint: 'fp1', total: 4, pct: 40, manual_prices: 1, unknown_prices: 0,
  counts: { update: 2, missing_cost: 1, manual: 1, unknown: 0, unchanged: 0, service: 0 },
  rows: [
    { id: '1', name: 'Amoxil', cost: 100, old: 150, new: 140, origin: 'auto', status: 'update' },
    { id: '2', name: 'Panadol', cost: 50, old: null, new: 70, origin: null, status: 'update' },
    { id: '3', name: 'No cost', cost: 0, old: 80, new: null, origin: 'manual', status: 'missing_cost' },
    { id: '4', name: 'By hand', cost: 10, old: 99, new: 14, origin: 'manual', status: 'manual' },
  ],
}
let host, root
beforeEach(() => { net.calls = []; net.handler = async (p) => p.includes('preview') ? PREVIEW : p.includes('apply') ? { id: 'op', updated: 2, replayed: false } : [] })
afterEach(async () => { await act(async () => root.unmount()); host.remove() })
const settle = async () => { for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)) }) }
async function mount(el) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{el}</QueryClientProvider>))
  await settle()
}
const text = () => document.body.textContent
const button = (t) => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === t).at(-1)
const press = async (t) => { await act(async () => button(t).click()); await settle() }
const labelled = (t) => { const l = [...document.querySelectorAll('label')].find((x) => x.textContent.startsWith(t)); return l.querySelector('input') || document.getElementById(l.htmlFor) }
const type = async (el, v) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) }) }
const applies = () => net.calls.filter(([p]) => p.includes('apply'))

describe('Bulk price update', () => {
  it('asks for a markup, previews, and changes nothing until confirmed', async () => {
    const onApplied = vi.fn()
    await mount(<BulkPriceUpdateModal brand={{ id: 'b' }} onClose={() => {}} onApplied={onApplied} />)
    await press('Preview')
    expect(text()).toContain('Enter the markup')
    expect(net.calls).toHaveLength(0)
    await type(labelled('Markup on cost'), '40')
    await act(async () => labelled('Wholesale').click())
    await press('Preview')
    expect(net.calls[0][1]).toEqual({ p_business_id: 'b', p_tier: 'wholesale', p_pct: 40, p_scope: 'all', p_purchase_id: null, p_exclude_manual: true })
    for (const t of ['Product', 'Cost price', 'Existing price', 'New price', 'Amoxil', '₦150', '₦140']) expect(text()).toContain(t)
    expect(text()).not.toContain('By hand')
    await press('Left out (2)')
    expect(text()).toContain('No valid cost price')
    await press('Update 2 prices')
    expect(applies()).toHaveLength(0)
    await press('Update prices')
    expect(applies()).toHaveLength(1)
    expect(applies()[0][1]).toMatchObject({ p_fingerprint: 'fp1', p_tier: 'wholesale' })
    expect(text()).toContain('2 wholesale prices updated')
    expect(onApplied).toHaveBeenCalledTimes(1)
  })
  it('a lost answer is sent again with the same reference', async () => {
    await mount(<BulkPriceUpdateModal brand={{ id: 'b' }} onClose={() => {}} />)
    await type(labelled('Markup on cost'), '40'); await press('Preview')
    const ok = net.handler
    net.handler = async () => { throw new TypeError('Failed to fetch') }
    await press('Update 2 prices'); await press('Update prices')
    expect(text()).toContain('never applied twice')
    net.handler = ok
    await press('Update 2 prices'); await press('Update prices')
    const keys = applies().map(([, b]) => b.p_request_key)
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe(keys[1])
  })
  it('prices that moved since the preview send the person back to preview again', async () => {
    await mount(<BulkPriceUpdateModal brand={{ id: 'b' }} onClose={() => {}} />)
    await type(labelled('Markup on cost'), '40'); await press('Preview')
    net.handler = async () => { throw new Error('Supabase error (400): PRICES_CHANGED: Some costs or prices changed since you previewed this update. Nothing was changed. Preview it again.') }
    await press('Update 2 prices'); await press('Update prices')
    expect(document.querySelector('[role="alert"]').textContent.trim()).toMatch(/^Some costs or prices changed/)
    expect(button('Preview')).toBeTruthy()
  })
  it('opened from a purchase covers that purchase only', async () => {
    await mount(<BulkPriceUpdateModal brand={{ id: 'b' }} purchase={{ id: 'pu1', supplier_name: 'MedSupply' }} onClose={() => {}} />)
    expect(text()).toContain('MedSupply')
    await type(labelled('Markup on cost'), '40'); await press('Preview')
    expect(net.calls[0][1]).toMatchObject({ p_scope: 'purchase', p_purchase_id: 'pu1' })
  })
  it('says so when the database has no bulk update yet', async () => {
    net.handler = async () => { throw new Error('Supabase error (404): Could not find the function public.preview_bulk_price_update in the schema cache') }
    await mount(<BulkPriceUpdateModal brand={{ id: 'b' }} onClose={() => {}} />)
    await type(labelled('Markup on cost'), '40'); await press('Preview')
    expect(text()).toContain('becomes available once the latest database update is applied')
  })
})

describe('Default markups', () => {
  it('saves retail and wholesale separately, blank meaning not set', async () => {
    net.handler = async () => ({ retail_pct: 40, wholesale_pct: null, can_edit: true })
    const onClose = vi.fn()
    await mount(<MarkupDefaultsModal brand={{ id: 'b' }} onClose={onClose} />)
    expect(labelled('Retail markup').value).toBe('40')
    await type(labelled('Retail markup'), '-3')
    expect(button('Save').disabled).toBe(true)
    await type(labelled('Retail markup'), '35')
    expect(text()).toContain('₦1,350')
    await press('Save')
    expect(net.calls.find(([p]) => p.includes('set_markup_defaults'))[1]).toEqual({ p_business_id: 'b', p_retail_pct: 35, p_wholesale_pct: null })
    expect(onClose).toHaveBeenCalled()
  })
})
