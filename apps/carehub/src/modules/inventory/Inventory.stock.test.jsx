import React from 'react'
import { chooseRowAction, openRowMenu } from './rowMenu.testkit'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Every product write, in order. `dbStock` is the database's truth, which
// moves underneath the page (POS sales) — the page's own list is stale.
const calls = []
let dbStock = {}
let incrementImpl = null
const journal = new Map()
let mergeImpl = null
let merges = []
let restoreImpl = null

vi.mock('../../services/supabase', () => ({ sbFetch: vi.fn(), cacheData: vi.fn(), getCached: vi.fn(() => null) }))
vi.mock('./repositories', () => ({
  productRepository: {
    getAll: async () => [],
    update: async (...a) => { calls.push(['update', ...a]); return { ...AMOXIL, ...a[2], id: a[0] } },
    create: async (...a) => { calls.push(['create', ...a]); return [{ id: 'new' }] },
    // Behaves like receive_stock: a key already journalled replays its
    // result instead of adding again.
    receiveStock: async (...a) => {
      calls.push(['receiveStock', ...a])
      const [, id, qty, opts] = a
      if (journal.has(opts.idempotencyKey)) return { ...journal.get(opts.idempotencyKey), replayed: true }
      if (incrementImpl) return incrementImpl(...a)
      dbStock[id] += qty
      const result = { stock: dbStock[id], replayed: false }
      journal.set(opts.idempotencyKey, result)
      return result
    },
    getMerges: async () => merges,
    restoreMerge: async (...a) => {
      calls.push(['restoreMerge', ...a])
      if (restoreImpl) return restoreImpl(...a)
      return { restored: 2, units_returned: 7, units_not_returned: 0, skipped_plan_limit: 0, skipped_already_back: 0 }
    },
    mergeDuplicates: async (...a) => {
      calls.push(['mergeDuplicates', ...a])
      if (mergeImpl) return mergeImpl(...a)
      return { keeper_id: a[1], merged: a[2].length, units_moved: 5, stock: 35 }
    },
  },
}))

import Inventory from './Inventory.jsx'

var AMOXIL = { id: 'p1', name: 'Amoxil 500mg', generic_name: 'Amoxicillin', category: 'Medicines', price: 1500, cost_price: 800, stock: 50, reorder_level: 5 }
const OWNER = { canEditPrice: true, canEditStock: true, canAddProducts: true, canDelete: true }

let host
let root
beforeEach(() => {
  calls.length = 0
  dbStock = { p1: 30 } // 20 sold at the till since the page loaded its list (50)
  incrementImpl = null
  journal.clear()
  mergeImpl = null
  merges = []
  restoreImpl = null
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
const catalog = { status: 'ready', refreshing: false, stale: false, staleReason: null, loadedCount: 0, error: null, reload: () => {} }
const render = async (perms = OWNER, products = [AMOXIL]) => {
  await act(async () => { root.render(<MemoryRouter><Inventory brand={{ id: 'B1', plan: 'pro' }} products={products} setProducts={() => {}} catalog={catalog} role='Owner' perms={perms} /></MemoryRouter>) })
  await flush()
}
const type = async (input, value) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const click = (el) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const button = (text) => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === text)
// The occasional actions are under "More".
const openMore = () => click(host.querySelector('button[aria-label="More inventory actions"]'))
const menuItem = (label) => [...host.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.includes(label))
// Find a form field by the start of its visible label (ids are derived from
// label text, asterisks included, so they are not a stable selector).
const byLabel = (text) => {
  const label = [...host.querySelectorAll('label')].find(l => l.textContent.trim().startsWith(text))
  return label && document.getElementById(label.htmlFor)
}
const dialog = () => host.querySelector('[role="dialog"]')
const stockWrites = () => calls.filter(c => c[0] === 'update' && 'stock' in c[3])

describe('Inventory — stock is never written back from the stale page list', () => {
  it('+ Stock adds units in the database instead of writing shown stock + units', async () => {
    await render()
    await chooseRowAction('Add stock')
    await type(host.querySelector('#restock-units'), '10')
    await click(button('+ Add Stock'))
    await flush()

    const receipts = calls.filter(c => c[0] === 'receiveStock')
    expect(receipts.map(c => [c[1], c[2], c[3]])).toEqual([['B1', 'p1', 10]])
    expect(receipts[0][4]).toMatchObject({ movementType: 'adjustment', sourceType: 'inventory_restock', reason: 'Restock from Inventory', batchNumber: null, expiryDate: null })
    expect(receipts[0][4].idempotencyKey).toMatch(/^restock:p1:/)
    expect(stockWrites()).toHaveLength(0)
    // 30 left after the sales, +10 — not the page's 50 + 10 = 60.
    expect(dbStock.p1).toBe(40)
    expect(host.textContent).toContain('now 40 in stock')
    expect(dialog()).toBeNull()
  })

  it('a second tap while saving does not add the stock twice', async () => {
    let release
    incrementImpl = () => new Promise(r => { release = r })
    await render()
    await chooseRowAction('Add stock')
    await type(host.querySelector('#restock-units'), '10')
    await click(button('+ Add Stock'))
    await click(button('Saving...'))
    await act(async () => { release({ stock: 40 }) })
    await flush()
    expect(calls.filter(c => c[0] === 'receiveStock')).toHaveLength(1)
  })

  it('rejects a decimal quantity instead of truncating it', async () => {
    await render()
    await chooseRowAction('Add stock')
    await type(host.querySelector('#restock-units'), '2.5')
    await click(button('+ Add Stock'))
    await flush()
    expect(calls.filter(c => c[0] === 'receiveStock')).toHaveLength(0)
    expect(host.textContent).toContain('whole number')
  })

  it('keeps the dialog and the typed quantity open when the save fails', async () => {
    incrementImpl = async () => { throw new Error('Supabase error (500): boom') }
    await render()
    await chooseRowAction('Add stock')
    await type(host.querySelector('#restock-units'), '10')
    await click(button('+ Add Stock'))
    await flush()
    expect(dialog()).not.toBeNull()
    expect(host.querySelector('#restock-units').value).toBe('10')
    expect(host.textContent).toContain('it will not be added twice')
  })

  it('a retry after a lost reply replays the first restock instead of adding twice', async () => {
    // The first press lands in the database but the reply never arrives.
    incrementImpl = async (biz, id, qty, opts) => {
      dbStock[id] += qty
      journal.set(opts.idempotencyKey, { stock: dbStock[id], replayed: false })
      throw new TypeError('Failed to fetch')
    }
    await render()
    await chooseRowAction('Add stock')
    await type(host.querySelector('#restock-units'), '10')
    await click(button('+ Add Stock'))
    await flush()
    expect(dialog()).not.toBeNull()

    incrementImpl = null
    await click(button('+ Add Stock'))
    await flush()
    const keys = calls.filter(c => c[0] === 'receiveStock').map(c => c[4].idempotencyKey)
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe(keys[1])
    expect(dbStock.p1).toBe(40) // 30 + 10 once, not 50
    expect(dialog()).toBeNull()
  })

  it('a product tracked by batch is restocked into a named batch with its expiry', async () => {
    const INSULIN = { ...AMOXIL, id: 'p9', name: 'Insulin Pen', stock: 4, tracking_mode: 'batch_expiry' }
    dbStock.p9 = 4
    await render(OWNER, [INSULIN])
    await chooseRowAction('Add stock')
    await type(host.querySelector('#restock-units'), '6')
    await click(button('+ Add Stock'))
    await flush()
    expect(calls.filter(c => c[0] === 'receiveStock')).toHaveLength(0)
    expect(host.textContent).toContain('Enter its batch number')

    await type(host.querySelector('#restock-batch'), 'INS-0412')
    await type(host.querySelector('#restock-expiry'), '2027-03-31')
    await click(button('+ Add Stock'))
    await flush()
    expect(calls.find(c => c[0] === 'receiveStock')[4]).toMatchObject({ batchNumber: 'INS-0412', expiryDate: '2027-03-31' })
    expect(dbStock.p9).toBe(10)
  })

  it('hides + Stock from roles without stock permission', async () => {
    await render({ canEditPrice: false, canEditStock: false })
    expect((await openRowMenu()).map((b) => b.textContent)).not.toContain('Add stock')
  })

  it('editing only the price does not send stock back', async () => {
    await render()
    await chooseRowAction('Edit product')
    await type(byLabel('Retail Price'), '1600')
    await click(button('Save Changes'))
    await flush()
    const update = calls.find(c => c[0] === 'update')
    expect(update[3].price).toBe(1600)
    expect('stock' in update[3]).toBe(false)
  })

  it('saves a product with only a wholesale price (both prices are optional)', async () => {
    await render()
    await click(button('Add product'))
    await type(byLabel('Product Name'), 'ORS Sachets carton')
    await type(byLabel('Wholesale Price'), '9500')
    await type(byLabel('Stock Quantity'), '4')
    await click(button('Add Product'))
    await flush()
    const create = calls.find(c => c[0] === 'create')
    expect(create[2]).toMatchObject({ name: 'ORS Sachets carton', price: 0, wholesale_price: 9500 })
  })

  it('saves both prices, and clearing the wholesale price removes it', async () => {
    await render(OWNER, [{ ...AMOXIL, wholesale_price: 1200 }])
    await chooseRowAction('Edit product')
    expect(byLabel('Wholesale Price').value).toBe('1200')
    await type(byLabel('Wholesale Price'), '')
    await click(button('Save Changes'))
    await flush()
    expect(calls.find(c => c[0] === 'update')[3]).toMatchObject({ price: 1500, wholesale_price: null })
  })

  it('editing the stock count itself is still saved as a correction', async () => {
    await render()
    await chooseRowAction('Edit product')
    await type(byLabel('Stock Quantity'), '28')
    await click(button('Save Changes'))
    await flush()
    expect(calls.find(c => c[0] === 'update')[3].stock).toBe(28)
  })

  it('"Add products" without "Edit stock": the stock field is read-only and the product is created at 0', async () => {
    await render({ canEditPrice: true, canEditStock: false, canAddProducts: true })
    await click(button('Add product'))
    await type(byLabel('Product Name'), 'Zinc tablets')
    await type(byLabel('Retail Price'), '700')
    expect(byLabel('Stock Quantity').readOnly).toBe(true)
    await click(button('Add Product'))
    await flush()
    const create = calls.find(c => c[0] === 'create')
    expect(create[2]).toMatchObject({ name: 'Zinc tablets' })
    expect(Number(create[2].stock || 0)).toBe(0)
    expect(calls.some(c => c[0] === 'receiveStock')).toBe(false)
  })

  it('"Update Existing Product" without "Edit stock" adds no units, even if a number reaches the read-only field', async () => {
    await render({ canEditPrice: false, canEditStock: false, canAddProducts: true })
    await click(button('Add product'))
    await type(byLabel('Product Name'), 'Amoxil 500mg')
    await type(byLabel('Stock Quantity'), '12')
    await click(button('Add Product'))
    await flush()
    await click(button('Update Existing Product'))
    await flush()
    expect(calls.some(c => c[0] === 'receiveStock')).toBe(false)
    expect(dbStock.p1).toBe(30)
  })

  it('"Update Existing Product" adds the new units in the database and respects price permission', async () => {
    await render({ canEditPrice: false, canEditStock: true, canAddProducts: true })
    await click(button('Add product'))
    await type(byLabel('Product Name'), 'Amoxil 500mg')
    await type(byLabel('Retail Price'), '9999')
    await type(byLabel('Stock Quantity'), '12')
    await click(button('Add Product'))
    await flush()
    await click(button('Update Existing Product'))
    await flush()

    const added = calls.filter(c => c[0] === 'receiveStock')
    expect(added.map(c => [c[1], c[2], c[3], c[4].movementType, c[4].sourceType])).toEqual([['B1', 'p1', 12, 'adjustment', 'inventory_add_existing']])
    expect(added[0][4].idempotencyKey).toMatch(/^add-existing:p1:/)
    const update = calls.find(c => c[0] === 'update')
    expect('stock' in update[3]).toBe(false)
    expect('price' in update[3]).toBe(false)
    expect(dbStock.p1).toBe(42)
  })

  describe('Clean up duplicates', () => {
    // Two groups: Amoxil (kept: has a cost price) with a costless copy, and
    // Panadol with its copy.
    const AMOX_COPY = { id: 'p2', name: 'AMOXIL 500MG', generic_name: 'Amoxicillin', category: 'Medicines', price: 1500, cost_price: 0, stock: 5 }
    const PANADOL = { id: 'p3', name: 'Panadol', generic_name: 'Paracetamol', category: 'Medicines', price: 900, cost_price: 600, stock: 8 }
    const PANADOL_COPY = { id: 'p4', name: 'panadol', generic_name: 'Paracetamol', category: 'Medicines', price: 900, cost_price: 0, stock: 1 }
    const list = [AMOXIL, AMOX_COPY, PANADOL, PANADOL_COPY]
    const cleanupButton = () => [...host.querySelectorAll('button')].find(b => b.textContent.includes('Clean up'))
    const groupBoxes = () => [...dialog().querySelectorAll('input[type="checkbox"]')]
    const tickAll = async () => { for (const box of groupBoxes()) if (!box.disabled && !box.checked) await click(box) }
    const mergeButton = () => [...dialog().querySelectorAll('button')].find(b => /^Merge \d+ group|^Tick the groups/.test(b.textContent))

    it('merges each group through the database function and never writes stock or bulk deletes', async () => {
      await render(OWNER, list)
      await click(cleanupButton())
      expect(dialog().textContent).toContain('merge 2 into Amoxil 500mg')
      expect(dialog().textContent).toContain('Kept')
      await tickAll()
      await click(mergeButton())
      await flush()

      const merges = calls.filter(c => c[0] === 'mergeDuplicates')
      expect(merges).toEqual([
        ['mergeDuplicates', 'B1', 'p1', ['p2']],
        ['mergeDuplicates', 'B1', 'p3', ['p4']],
      ])
      expect(calls.filter(c => c[0] === 'update' || c[0] === 'receiveStock')).toHaveLength(0)
      expect(host.textContent).toContain('Merged 2 duplicate group(s). Removed 2 duplicate item(s)')
      expect(host.textContent).toContain('To undo, open Recently merged.')
    })

    // CODE_AUDIT A93: on 2026-11-30 one "Merge All" merged 14 groups of different products.
    it('ticks nothing when it opens: no group is merged until it is ticked, and only ticked groups merge', async () => {
      await render(OWNER, list)
      await click(cleanupButton())
      expect(groupBoxes().map(b => b.checked)).toEqual([false, false])
      expect(mergeButton().textContent).toBe('Tick the groups to merge')
      expect(mergeButton().disabled).toBe(true)
      await click(groupBoxes()[1])   // the Panadol group only
      expect(mergeButton().textContent).toBe('Merge 1 group(s)')
      await click(mergeButton())
      await flush()
      expect(calls.filter(c => c[0] === 'mergeDuplicates')).toEqual([['mergeDuplicates', 'B1', 'p3', ['p4']]])
    })

    it('shows each product\'s strength and barcode, and a group with two barcodes cannot be ticked', async () => {
      const A = { ...AMOXIL, barcode: '6151006000229' }
      const B = { ...AMOX_COPY, barcode: '8906035499234' }
      await render(OWNER, [A, B, PANADOL, PANADOL_COPY])
      await click(cleanupButton())
      expect(dialog().textContent).toContain('strength 500mg · barcode 6151006000229')
      expect(dialog().textContent).toContain('no strength · no barcode')
      const [amox, panadol] = groupBoxes()
      expect(amox.disabled).toBe(true)
      expect(dialog().textContent).toContain('Different barcodes: these are different products and cannot be merged.')
      expect(document.getElementById(amox.getAttribute('aria-describedby')).textContent).toContain('Different barcodes')
      expect(panadol.disabled).toBe(false)
      await click(amox)
      await tickAll()
      await click(mergeButton())
      await flush()
      expect(calls.filter(c => c[0] === 'mergeDuplicates').map(c => c[2])).toEqual(['p3'])
    })

    it('the barcode a merge gives the kept product shows at once', async () => {
      mergeImpl = async (biz, keeper, dups) => ({ merge_id: 'm1', keeper_id: keeper, merged: dups.length, units_moved: 1, barcode_set: '615', stock: 9 })
      let current = [PANADOL, { ...PANADOL_COPY, barcode: '615' }]
      const setProducts = (u) => { current = typeof u === 'function' ? u(current) : u }
      await act(async () => { root.render(<MemoryRouter><Inventory brand={{ id: 'B1', plan: 'pro' }} products={current} setProducts={setProducts} catalog={catalog} role='Owner' perms={OWNER} /></MemoryRouter>) })
      await flush()
      await click(cleanupButton())
      await tickAll()
      await click(mergeButton())
      await flush()
      expect(current.find(p => p.id === 'p3')).toMatchObject({ barcode: '615', stock: 9 })
      expect(current.find(p => p.id === 'p4')).toBeUndefined()
    })

    it('a group the database refuses is reported by name and the others still merge', async () => {
      mergeImpl = async (biz, keeper) => {
        if (keeper === 'p1') {
          const e = new Error('More than one of these products has a shop listing. Remove the extra listing, then merge.')
          e.code = 'MERGE_LISTING_CONFLICT'
          throw e
        }
        return { stock: 9 }
      }
      await render(OWNER, list)
      await click(cleanupButton())
      await tickAll()
      await click(mergeButton())
      await flush()

      expect(calls.filter(c => c[0] === 'mergeDuplicates')).toHaveLength(2)
      expect(host.textContent).toContain('Merged 1 of 2 group(s). Not merged: Amoxil 500mg: More than one of these products has a shop listing')
    })

    it('a network failure is not presented as a confident reason', async () => {
      mergeImpl = async () => { throw new TypeError('Failed to fetch') }
      await render(OWNER, [AMOXIL, AMOX_COPY])
      await click(cleanupButton())
      await tickAll()
      await click(mergeButton())
      await flush()
      expect(host.textContent).toContain('Amoxil 500mg: could not confirm the merge')
    })

    it('is not offered to roles that cannot delete products', async () => {
      await render({ canEditPrice: true, canEditStock: true, canDelete: false }, list)
      expect(cleanupButton()).toBeUndefined()
      await openMore()
      expect(host.querySelector('[role="menu"]')).not.toBeNull()
      expect(menuItem('Recently merged')).toBeUndefined()
    })
  })

  describe('Recently merged', () => {
    const openMerged = async () => {
      await openMore()
      await click(menuItem('Recently merged'))
      await flush()
    }
    const MERGE = { merge_id: 'm1', merged_at: '2026-12-06T10:00:00Z', by: 'Ada', keeper_name: 'Lofnac Plus', count: 2, restored: 0, products: [
      { name: 'Lofnac Tabs', barcode: '8906009232225', units_moved: 12, restored: false },
      { name: 'Curefenac 50mg', barcode: null, units_moved: 0, restored: false },
    ] }

    it('lists each merge with what was merged, and Undo restores it and reloads the catalogue', async () => {
      merges = [MERGE]
      const reload = vi.fn(async () => {})
      await act(async () => { root.render(<MemoryRouter><Inventory brand={{ id: 'B1', plan: 'pro' }} products={[AMOXIL]} setProducts={() => {}} catalog={{ ...catalog, reload }} role='Owner' perms={OWNER} /></MemoryRouter>) })
      await flush()
      await openMerged()
      expect(dialog().textContent).toContain('2 merged into Lofnac Plus')
      expect(dialog().textContent).toContain('Lofnac Tabs · barcode 8906009232225 · 12 units moved')
      restoreImpl = async () => { merges = [{ ...MERGE, restored: 2, products: MERGE.products.map(p => ({ ...p, restored: true })) }]; return { restored: 2, units_returned: 8, units_not_returned: 4, skipped_plan_limit: 0, skipped_already_back: 0 } }
      await click(dialog().querySelector('button[aria-label="Undo merge into Lofnac Plus"]'))
      await flush()
      expect(calls.filter(c => c[0] === 'restoreMerge')).toEqual([['restoreMerge', 'B1', 'm1']])
      expect(reload).toHaveBeenCalled()
      expect(dialog().querySelector('[role="status"]').textContent).toContain('2 products restored, 8 units of stock moved back. 4 units had already been sold')
      expect(dialog().querySelector('button[aria-label="Undo merge into Lofnac Plus"]')).toBeNull()
    })

    it('a refused undo is shown as an alert and the merge stays listed', async () => {
      merges = [MERGE]
      restoreImpl = async () => { throw Object.assign(new Error('That merge was not found. Refresh and try again.'), { code: 'RESTORE_NOT_FOUND' }) }
      await render(OWNER, [AMOXIL])
      await openMerged()
      await click(dialog().querySelector('button[aria-label="Undo merge into Lofnac Plus"]'))
      await flush()
      expect(dialog().querySelector('[role="alert"]').textContent).toBe('That merge was not found. Refresh and try again.')
      expect(dialog().querySelector('button[aria-label="Undo merge into Lofnac Plus"]')).not.toBeNull()
    })

    it('says so when nothing has been merged', async () => {
      await render(OWNER, [AMOXIL])
      await openMerged()
      expect(dialog().textContent).toContain('No products have been merged here.')
    })
  })
})

// CODE_AUDIT A25: staff who cannot see costs get products without cost_price, so their edits must not send one (it
// would save their blank cost over the real one).
describe('Inventory: saving keeps a cost the editor cannot see', () => {
  const renderAs = async (role, perms, products) => {
    await act(async () => { root.render(<MemoryRouter><Inventory brand={{ id: 'B1', plan: 'pro' }} products={products} setProducts={() => {}} catalog={catalog} role={role} perms={perms} /></MemoryRouter>) })
    await flush()
  }
  const { cost_price: _hidden, ...AMOXIL_NO_COST } = AMOXIL   // as the catalogue now loads it for this person

  it('a pharmacist allowed to change prices but not to see costs: the price is saved, no cost is sent', async () => {
    await renderAs('Pharmacist', { canEditPrice: true, canEditStock: true, canViewCostPrice: false }, [AMOXIL_NO_COST])
    await chooseRowAction('Edit product')
    expect(byLabel('Cost Price')).toBeFalsy()
    await type(byLabel('Retail Price'), '1600')
    await click(button('Save Changes'))
    await flush()
    const update = calls.find(c => c[0] === 'update')
    expect(update[3].price).toBe(1600)
    expect('cost_price' in update[3]).toBe(false)
  })

  it('the Owner still saves the cost they edit', async () => {
    await renderAs('Owner', { ...OWNER, canViewCostPrice: true }, [AMOXIL])   // the Owner's real permissions (ROLES.Owner)
    await chooseRowAction('Edit product')
    await type(byLabel('Cost Price'), '850')
    await click(button('Save Changes'))
    await flush()
    expect(calls.find(c => c[0] === 'update')[3].cost_price).toBe(850)
  })
})

// Owner review 2026-12-01, item 4: a potential duplicate is the same brand name, generic name and strength, and the
// warning never blocks a product the user knows is different.
describe('Inventory — duplicate warning (brand, generic and strength)', () => {
  const addProduct = async (name, generic) => {
    await click(button('Add product'))
    await type(byLabel('Product Name'), name)
    if (generic) await type(byLabel('Generic / Common Name'), generic)
    await type(byLabel('Retail Price'), '1200')
    await click(button('Add Product'))
    await flush()
  }

  it('the same brand at another strength is added without a warning', async () => {
    await render()
    await addProduct('Amoxil 250mg', 'Amoxicillin')
    expect(host.textContent).not.toContain('Product Already Exists')
    expect(calls.filter(c => c[0] === 'create')).toHaveLength(1)
  })

  it('another brand of the same generic and strength is added without a warning', async () => {
    await render()
    await addProduct('Emzor Amoxicillin 500mg', 'Amoxicillin')
    expect(host.textContent).not.toContain('Product Already Exists')
    expect(calls.filter(c => c[0] === 'create')).toHaveLength(1)
  })

  it('the same brand, generic and strength warns, shows the strength compared, and can still be added as a separate product', async () => {
    await render()
    await addProduct('AMOXIL 500 mg', 'amoxicillin')
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find(d => d.textContent.includes('Product Already Exists'))
    expect(dialog.textContent).toContain('same brand name, generic name and strength')
    expect(dialog.textContent).toContain('Strength: 500mg')
    expect(calls.filter(c => c[0] === 'create')).toHaveLength(0)
    await click(button('Add as a separate product'))
    await flush()
    const created = calls.filter(c => c[0] === 'create')
    expect(created).toHaveLength(1)
    expect(created[0][2].name).toBe('AMOXIL 500 mg')
    expect(calls.filter(c => c[0] === 'receiveStock')).toHaveLength(0)
  })
})

// Owner review 2026-12-01, item 6: the per-product percentage is markup on cost, labelled.
describe('Inventory — markup column', () => {
  it("shows (selling − cost) ÷ cost: ₦1,350 cost at ₦1,800 is 33.33%", async () => {
    await render(OWNER, [{ ...AMOXIL, price: 1800, cost_price: 1350 }])
    expect(host.textContent).toContain('33.33% markup')
    expect(host.textContent).not.toMatch(/\d% margin/)
  })
})

// Pharmacy feedback 2026-12: the reorder level is the user's (0 kept, blank is 1), and a product can be filed under a
// category the business creates.
describe('Inventory — reorder level and categories (pharmacy feedback 2026-12)', () => {
  it('a reorder level of 0 is saved as 0, not changed to 5', async () => {
    await render()
    await chooseRowAction('Edit product')
    expect(byLabel('Reorder Level').value).toBe('5')
    await type(byLabel('Reorder Level'), '0')
    await click(button('Save Changes'))
    await flush()
    expect(calls.find(c => c[0] === 'update')[3].reorder_level).toBe(0)
  })

  it('a new product with no reorder level gets 1', async () => {
    await render()
    await click(button('Add product'))
    await type(byLabel('Product Name'), 'Ferrous tonic')
    await type(byLabel('Stock Quantity'), '4')
    await click(button('Add Product'))
    await flush()
    expect(calls.find(c => c[0] === 'create')[2].reorder_level).toBe(1)
  })

  it('a reorder level that is not a whole number is refused, nothing saved', async () => {
    await render()
    await chooseRowAction('Edit product')
    await type(byLabel('Reorder Level'), '-2')
    await click(button('Save Changes'))
    await flush()
    expect(calls.filter(c => c[0] === 'update')).toHaveLength(0)
    expect(host.textContent).toContain('Enter the reorder level as a whole number, 0 or more')
  })

  it('"Create new category" files a new product under the business\'s own category', async () => {
    await render()
    await click(button('Add product'))
    await type(byLabel('Product Name'), 'Ferrous tonic')
    const select = host.querySelector('#product-category')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, '__create_category__')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await type(host.querySelector('#product-category-new'), 'Blood tonics')
    await click(button('Add category'))
    await flush()
    expect(host.querySelector('#product-category').value).toBe('Blood tonics')
    await click(button('Add Product'))
    await flush()
    expect(calls.find(c => c[0] === 'create')[2].category).toBe('Blood tonics')
  })
})

// carehub_20270224: the database refuses a price change from staff without "Edit prices". Their edit sends no prices
// (the fields were read-only), so a page loaded before the Owner repriced cannot put the old price back.
describe('Inventory — edits by staff without "Edit prices"', () => {
  it('send no retail, wholesale or cost price', async () => {
    await render({ canEditPrice: false, canEditStock: true, canViewCostPrice: true }, [{ ...AMOXIL, wholesale_price: 1200 }])
    await chooseRowAction('Edit product')
    await type(byLabel('Shelf Label'), 'B-02')
    await click(button('Save Changes'))
    await flush()
    const update = calls.find(c => c[0] === 'update')
    expect(update[3].shelf_label).toBe('B-02')
    expect(update[3]).not.toHaveProperty('price')
    expect(update[3]).not.toHaveProperty('wholesale_price')
    expect(update[3]).not.toHaveProperty('cost_price')
  })

  it('the Owner\'s edit still sends them', async () => {
    await render()
    await chooseRowAction('Edit product')
    await type(byLabel('Retail Price'), '1600')
    await click(button('Save Changes'))
    await flush()
    expect(calls.find(c => c[0] === 'update')[3]).toMatchObject({ price: 1600, cost_price: 800 })
  })
})
