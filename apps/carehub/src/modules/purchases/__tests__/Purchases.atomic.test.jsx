// The Record Purchase form and the Purchases page on a database with record_purchase (carehub_20270410):
// one request per purchase, a summary of what reached Inventory, entries kept on any failure, and the recovery of
// older purchases whose stock did not all arrive (Retry inventory sync / Already added by hand).
import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const calls = []
let recordImpl = null
let pendingRows = []
let retryImpl = null
let dismissImpl = null

vi.mock('../repositories', () => ({
  purchaseRepository: {
    getPage: async () => [],
    getTotals: async () => [{ purchase_count: 0, total_paid: 0, total_owed: 0 }],
    getSupplierStats: async () => [],
    getSupplierBalances: async () => [],
    getSuppliers: async () => ({ available: true, rows: [] }),
    saveSupplierPhone: async () => 'saved',
    getProductStats: async () => [],
    create: async (...a) => { calls.push(['purchase.create', ...a]); return [{ id: 'legacy' }] },
    record: async (...a) => { calls.push(['purchase.record', ...a]); return recordImpl(...a) },
    getPendingInventorySync: async (...a) => { calls.push(['sync.pending', ...a]); return pendingRows },
    getInventorySync: async () => ({ lines: [] }),
    retryInventorySync: async (...a) => { calls.push(['sync.retry', ...a]); return retryImpl(...a) },
    dismissInventorySync: async (...a) => { calls.push(['sync.dismiss', ...a]); return dismissImpl(...a) },
  },
}))
vi.mock('../../inventory/repositories', () => ({
  productRepository: {
    receiveStock: async (...a) => { calls.push(['product.receiveStock', ...a]); return { stock: 1 } },
    update: async (...a) => { calls.push(['product.update', ...a]); return {} },
    setCostFromPurchase: async (...a) => { calls.push(['product.setCost', ...a]); return true },
    create: async (...a) => { calls.push(['product.create', ...a]); return [{ id: 'x' }] },
  },
}))
vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), sbFetchWithCount: vi.fn() }))
vi.mock('../../debts/repositories', () => ({
  debtRepository: {
    recordUnderpayment: async (...a) => { calls.push(['debt.recordUnderpayment', ...a]) },
    findOpenBySource: async () => null,
    update: async () => null,
  },
}))

import Purchases from '../Purchases'

const AMOXIL = { id: 'p1', name: 'Amoxil 500mg', category: 'Medicines', price: 1500, cost_price: 800, stock: 24 }
const OWNER = { canEditPrice: true, canEditStock: true }
const DRAFT_KEY = 'carehub_draft_purchase_B1_owner'
const recorded = (o = {}) => ({
  purchase: { id: 'PUR9', total_cost: 8000, amount_paid: 8000, balance: 0 },
  replayed: false,
  complete: true,
  created_products: 0,
  updated_products: 1,
  lines: [{ line_id: 'L1', name: 'Amoxil 500mg', qty: 10, status: 'received', product_id: 'p1', batch: 'B-77', expiry: '2027-03-01', batch_id: 'bt1' }],
  products: [{ ...AMOXIL, stock: 34 }],
  prices_skipped: [],
  ...o,
})

let host
let root
let qc
let catalogue
beforeEach(() => {
  calls.length = 0
  recordImpl = async () => recorded()
  pendingRows = []
  retryImpl = null
  dismissImpl = null
  catalogue = [AMOXIL]
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  localStorage.clear()
  global.IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
})

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const setProducts = (fn) => { catalogue = typeof fn === 'function' ? fn(catalogue) : fn }
const render = async (perms = OWNER) => {
  await act(async () => { root.render(<QueryClientProvider client={qc}><Purchases brand={{ id: 'B1' }} role='Owner' perms={perms} products={[AMOXIL]} setProducts={setProducts} catalog={{ status: 'ready', reload: () => {} }} /></QueryClientProvider>) })
  await flush()
}
const setValue = async (el, value) => {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const click = (el) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const button = (text) => [...host.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(text))
const field = (line, name) => host.querySelectorAll(`[id^="pi-"][id$="-${name}"]`)[line]
const fillPurchase = async () => {
  await click(button('+ Record Purchase')); await flush()
  await setValue(host.querySelector('#purchase-supplier'), 'MedSupply Ltd')
  await setValue(field(0, 'name'), 'Amoxil 500mg')
  await setValue(field(0, 'qty'), '10')
  await setValue(field(0, 'batch'), 'B-77')
  await setValue(field(0, 'expiry'), '2027-03-01')
}
const save = async () => { await click(button('Save Purchase')); await flush(); await flush() }

describe('Record Purchase in one transaction', () => {
  it('sends the purchase once, shows each line received with its batch, refreshes the catalogue and clears the draft', async () => {
    await render()
    await fillPurchase()
    await save()

    const sent = calls.filter(c => c[0] === 'purchase.record')
    expect(sent).toHaveLength(1)
    expect(sent[0][1]).toBe('B1')
    expect(sent[0][2]).toMatchObject({ supplier: 'MedSupply Ltd', requestKey: expect.stringMatching(/^pr-/) })
    expect(sent[0][2].items).toEqual([expect.objectContaining({ product_id: 'p1', qty: 10, batch: 'B-77', expiry: '2027-03-01' })])
    // None of the separate requests of the previous path.
    expect(calls.filter(c => ['purchase.create', 'product.receiveStock', 'product.create', 'product.setCost', 'debt.recordUnderpayment'].includes(c[0]))).toEqual([])

    const summary = host.querySelector('[aria-label="Purchase recorded"]')
    expect(summary.textContent).toContain('Purchase recorded from MedSupply Ltd: 10 units of 1 line added to Inventory')
    expect(summary.textContent).toContain('10 × Amoxil 500mg')
    expect(summary.textContent).toContain('Batch B-77')
    expect(summary.textContent).toContain('Stock & Batches')
    // The shared catalogue holds the row the database returned.
    expect(catalogue.find(p => p.id === 'p1').stock).toBe(34)
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
  })

  it('a refusal keeps the form open with every entry, and Save again sends the same reference', async () => {
    recordImpl = async () => { throw new Error('Supabase error (400): Line 1 (Amoxil 500mg): enter the unit cost.') }
    await render()
    await fillPurchase()
    await save()

    expect(host.querySelector('[role="dialog"]')).not.toBeNull()
    expect(host.textContent).toContain('Line 1 (Amoxil 500mg): enter the unit cost. Your entries are kept.')
    expect(host.querySelector('#purchase-supplier').value).toBe('MedSupply Ltd')
    expect(field(0, 'qty').value).toBe('10')
    expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull()
    expect(host.querySelector('[aria-label="Purchase recorded"]')).toBeNull()

    recordImpl = async () => recorded()
    await save()
    const keys = calls.filter(c => c[0] === 'purchase.record').map(c => c[2].requestKey)
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe(keys[1])
    expect(host.querySelector('[role="dialog"]')).toBeNull()
  })

  it('a lost answer keeps the draft; the purchase found on Save again is reported as already recorded, not saved twice', async () => {
    recordImpl = async () => { throw new TypeError('Failed to fetch') }
    await render()
    await fillPurchase()
    await click(button('Save Purchase'))
    // recordPurchase retries the same request twice (0.7 s, then 2 s) before giving up.
    await act(async () => { await new Promise((r) => setTimeout(r, 2900)) })
    await flush()
    expect(calls.filter(c => c[0] === 'purchase.record')).toHaveLength(3)
    expect(host.textContent).toContain('press Save again: the same purchase will not be recorded twice. Your entries are kept.')
    expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull()

    recordImpl = async () => recorded({ replayed: true })
    await save()
    expect(new Set(calls.filter(c => c[0] === 'purchase.record').map(c => c[2].requestKey)).size).toBe(1)
    expect(host.querySelector('[aria-label="Purchase recorded"]').textContent).toContain('This purchase was already recorded')
  }, 10000)
})

describe('Purchases whose stock did not reach Inventory', () => {
  const OLD = { purchase_id: 'OLD1', supplier_name: 'Emzor', supply_date: '2026-11-02', created_at: '2026-11-02T10:00:00Z', missing: 1, can_retry: true, lines: [{ line_id: 'L1', name: 'Amoxil 500mg', qty: 5 }] }

  it('are listed when the page opens; nothing is added until a person asks', async () => {
    pendingRows = [OLD]
    await render()
    const banner = host.querySelector('[aria-label="Stock not yet in Inventory"]')
    expect(banner.textContent).toContain('1 purchase with stock not yet in Inventory')
    expect(calls.filter(c => c[0] === 'sync.retry')).toEqual([])

    retryImpl = async () => ({ received: [{ line_id: 'L1', name: 'Amoxil 500mg', qty: 5, status: 'received' }], failed: [], products: [{ ...AMOXIL, stock: 29 }] })
    await click(button('Review'))
    expect(banner.textContent).toContain('5 units not in stock')
    await click(button('Retry inventory sync'))
    await flush()
    expect(calls.filter(c => c[0] === 'sync.retry').map(c => c[1])).toEqual(['OLD1'])
    expect(host.textContent).toContain('Added to Inventory: 5 × Amoxil 500mg.')
    expect(catalogue.find(p => p.id === 'p1').stock).toBe(29)
  })

  it('a line the retry could not add is named with the reason, and can be retried again', async () => {
    pendingRows = [OLD]
    retryImpl = async () => ({ received: [], failed: [{ line_id: 'L1', name: 'Amoxil 500mg', reason: 'This product is tracked by batch. Enter its batch number' }], products: [] })
    await render()
    await click(button('Review'))
    await click(button('Retry inventory sync'))
    await flush()
    expect(host.textContent).toContain('Not added: This product is tracked by batch. Enter its batch number.')
    expect(button('Retry inventory sync').disabled).toBe(false)
  })

  it('"Already added by hand" needs a reason and a confirmation before the lines stop being offered', async () => {
    pendingRows = [OLD]
    dismissImpl = async () => ({ dismissed: [{ line_id: 'L1' }], products: [] })
    await render()
    await click(button('Review'))
    await click(button('Already added by hand'))
    await click(button('Mark as already in Inventory'))
    expect(host.textContent).toContain('Say how this stock was added')
    await setValue(host.querySelector('textarea'), 'Added by hand in Inventory on 3 November')
    await click(button('Mark as already in Inventory'))
    expect(host.textContent).toContain('Tick the box to confirm')
    expect(calls.filter(c => c[0] === 'sync.dismiss')).toEqual([])

    await click(host.querySelector('section[aria-label="Stock not yet in Inventory"] input[type="checkbox"]'))
    await click(button('Mark as already in Inventory'))
    await flush()
    expect(calls.filter(c => c[0] === 'sync.dismiss').map(c => c.slice(1))).toEqual([['OLD1', { lineIds: ['L1'], reason: 'Added by hand in Inventory on 3 November' }]])
    expect(host.textContent).toContain('Marked as already in Inventory')
  })

  it('a person who may not add the stock is told who can, with no action offered', async () => {
    pendingRows = [{ ...OLD, can_retry: false }]
    await render()
    await click(button('Review'))
    expect(button('Retry inventory sync')).toBeUndefined()
    expect(button('Already added by hand')).toBeUndefined()
    expect(host.textContent).toContain('Ask the Owner, the person who recorded this purchase')
  })

  it('shows nothing when the database does not offer the check yet', async () => {
    pendingRows = null
    const { purchaseRepository } = await import('../repositories')
    const original = purchaseRepository.getPendingInventorySync
    purchaseRepository.getPendingInventorySync = async () => { throw new Error('Supabase error (404): Could not find the function public.list_purchases_needing_inventory_sync (PGRST202)') }
    try {
      await render()
      expect(host.querySelector('[aria-label="Stock not yet in Inventory"]')).toBeNull()
      expect(host.textContent).not.toContain('Could not check')
    } finally {
      purchaseRepository.getPendingInventorySync = original
    }
  })
})
