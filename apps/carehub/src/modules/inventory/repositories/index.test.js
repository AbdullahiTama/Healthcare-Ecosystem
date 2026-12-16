import { createProductRepository as createProductRepositoryForBulk, translateDeleteError } from './index.js'
import { describe, it, expect, vi } from 'vitest'
import { createProductRepository, productRepository, translateProductWriteError } from './index.js'
import { createInMemoryClient } from '../../../test/inMemoryClient.js'

const A = 'biz-A'
const B = 'biz-B'

function seeded() {
  const client = createInMemoryClient({
    products: [
      { id: '1', business_id: A, name: 'Paracetamol', stock: 10 },
      { id: '2', business_id: A, name: 'Amoxicillin', stock: 4 },
      { id: '3', business_id: A, name: 'Ibuprofen', stock: 0 },
      { id: '9', business_id: B, name: 'Other-biz product', stock: 7 },
    ],
  })
  return { client, repo: createProductRepository(client) }
}

describe('productRepository', () => {
  it('getAll returns only the calling business tenant, ordered query aside', async () => {
    const { repo } = seeded()
    const rows = await repo.getAll(A)
    expect(rows.map((r) => r.id).sort()).toEqual(['1', '2', '3'])
    expect(rows.some((r) => r.business_id === B)).toBe(false)
  })

  // ── Paging past the server-side 1000-row clamp (db-max-rows) ───────────────
  // PostgREST clamps EVERY response to 1000 rows — a raised client limit
  // (the old limit=50000) changes nothing, proven against the live project.
  // getAll must page with offset until a short page. These tests exercise the
  // loop through the in-memory adapter, which now applies offset/limit.
  it('getAll pages through the 1000-row clamp, issuing offset requests until the last short page', async () => {
    const client = createInMemoryClient({
      products: Array.from({ length: 2500 }, (_, i) => ({ id: 'p' + i, business_id: A, name: 'Product ' + i, stock: 0 })),
    })
    const repo = createProductRepository(client)
    const rows = await repo.getAll(A)
    expect(rows).toHaveLength(2500)
    expect(rows.every((r) => r.business_id === A)).toBe(true)
    // three full pages of 1000 plus the short tail page
    expect(client.pages('products')).toEqual([0, 1000, 2000])
  })

  it('getAll stops after one request when the catalogue fits on a page', async () => {
    const calls = []
    const repo = createProductRepository(async (path) => {
      calls.push(path)
      return []
    })
    await repo.getAll(A)
    // One page of products, plus the cost prices read beside it (A25).
    expect(calls).toHaveLength(2)
    expect(calls.filter((c) => c.startsWith('products'))).toHaveLength(1)
    expect(calls.find((c) => c.startsWith('products'))).toContain('limit=1000&offset=0')
    expect(calls).toContain('rpc/product_costs')
  })

  it('getAll requests a stable order so offset pages cannot shift rows', async () => {
    const calls = []
    const repo = createProductRepository(async (path) => {
      calls.push(path)
      return []
    })
    await repo.getAll(A)
    expect(calls[0]).toContain('order=name.asc,id.asc')
  })

  it('getById scopes by id AND business, returning null when absent', async () => {
    const { repo } = seeded()
    expect((await repo.getById('1', A)).name).toBe('Paracetamol')
    // product 9 belongs to B — must not leak to A
    expect(await repo.getById('9', A)).toBeNull()
    expect(await repo.getById('does-not-exist', A)).toBeNull()
  })

  it('create injects business_id', async () => {
    const { repo, client } = seeded()
    await repo.create(A, { name: 'Vitamin C', stock: 20 })
    const created = client.rows('products').find((r) => r.name === 'Vitamin C')
    expect(created.business_id).toBe(A)
  })

  it('update scopes by id and business', async () => {
    const { repo, client } = seeded()
    await repo.update('1', A, { stock: 99 })
    expect(client.rows('products').find((r) => r.id === '1').stock).toBe(99)
    // cannot update another business's row through A's scope
    await repo.update('9', A, { stock: 0 })
    expect(client.rows('products').find((r) => r.id === '9').stock).toBe(7)
  })

  it('update returns the saved row so callers need not re-download the catalog', async () => {
    const { repo } = seeded()
    const saved = await repo.update('2', A, { stock: 12 })
    expect(saved).toMatchObject({ id: '2', business_id: A, name: 'Amoxicillin', stock: 12 })
    // another business's row is neither changed nor returned
    expect(await repo.update('9', A, { stock: 0 })).toBeNull()
  })

  it('getStockSummary counts products and low stock from slim, paged rows', async () => {
    const calls = []
    const rows = [
      { id: 'a', business_id: A, stock: 2, reorder_level: 5, category: 'Medicines' },
      { id: 'b', business_id: A, stock: 50, reorder_level: 5, category: 'Medicines' },
      { id: 'c', business_id: A, stock: 1, reorder_level: 5, category: 'Services' },
      { id: 'd', business_id: A, stock: 0, reorder_level: 5, category: 'Medicines' },
      { id: 'z', business_id: B, stock: 1, reorder_level: 5, category: 'Medicines' },
    ]
    const client = createInMemoryClient({ products: rows })
    const repo = createProductRepository((path, o) => { calls.push(path); return client(path, o) })
    expect(await repo.getStockSummary(A)).toEqual({ productCount: 4, lowStock: 1 })
    expect(calls[0]).toContain('select=id,stock,reorder_level,category')
  })

  // CODE_AUDIT A93: a plain DELETE left no copy and no record and ignored canDelete; the database no longer allows it.
  it('no longer exposes a plain delete: deletions go through delete_products', () => {
    const { repo } = seeded()
    expect(repo.delete).toBeUndefined()
    expect(typeof repo.deleteProducts).toBe('function')
  })

  // ── Duplicate merge goes through the database function ─────────────────────
  it('mergeDuplicates calls merge_duplicate_products scoped to the business and returns its result', async () => {
    const calls = []
    const repo = createProductRepository(async (path, opts) => {
      calls.push([path, JSON.parse(opts.body)])
      return { keeper_id: '1', merged: 2, units_moved: 5, stock: 15 }
    })
    const result = await repo.mergeDuplicates(A, '1', ['2', '3'])
    expect(calls).toEqual([['rpc/merge_duplicate_products', { p_business_id: A, p_keeper_id: '1', p_duplicate_ids: ['2', '3'] }]])
    expect(result).toEqual({ keeper_id: '1', merged: 2, units_moved: 5, stock: 15 })
  })

  it('mergeDuplicates turns the function\'s refusals into readable reasons with a code', async () => {
    const repo = createProductRepository(async () => {
      throw new Error('Supabase error (400): MERGE_LISTING_CONFLICT: more than one of these products has a shop listing; remove the extra listing first')
    })
    await expect(repo.mergeDuplicates(A, '1', ['2'])).rejects.toMatchObject({
      code: 'MERGE_LISTING_CONFLICT',
      message: 'More than one of these products has a shop listing. Remove the extra listing, then merge.',
    })
  })

  it.each([
    ['MERGE_NOT_SAME: "curefenac 100mg tab" and "Lofnac Plus" are different products (the brand name or strength differs)',
      'MERGE_NOT_SAME', 'These are different products (the brand name, strength or generic name differs), so they were not merged.'],
    ['MERGE_BARCODE_CONFLICT: these products have different barcodes (1, 2), so they are different products',
      'MERGE_BARCODE_CONFLICT', 'These products have different barcodes, so they are different products and were not merged.'],
  ])('mergeDuplicates explains the database\'s refusal %#', async (raw, code, message) => {
    const repo = createProductRepository(async () => { throw new Error('Supabase error (400): ' + raw) })
    await expect(repo.mergeDuplicates(A, '1', ['2'])).rejects.toMatchObject({ code, message })
  })

  it('getMerges reads the merge history (never the copies) and groups it by merge', async () => {
    const paths = []
    const repo = createProductRepository(async (path) => {
      paths.push(path)
      return [
        { id: 'r1', merge_id: 'm1', keeper_name: 'Water for Injection', product_name: 'water for injection', product_barcode: '615', units_moved: 7, merged_by_name: 'Ada', merged_at: '2026-12-06T10:00:00Z', restored_at: null },
        { id: 'r2', merge_id: 'm1', keeper_name: 'Water for Injection', product_name: 'WATER FOR INJECTION', product_barcode: null, units_moved: 0, merged_by_name: 'Ada', merged_at: '2026-12-06T10:00:00Z', restored_at: null },
      ]
    })
    const merges = await repo.getMerges(A)
    expect(paths[0]).toMatch(/^merged_products\?business_id=eq\.biz-A&order=merged_at\.desc,id\.asc&select=/)
    expect(paths[0]).not.toMatch(/[,=]product[,&]|repointed|removed_reviews/)
    expect(merges).toHaveLength(1)
    expect(merges[0]).toMatchObject({ merge_id: 'm1', keeper_name: 'Water for Injection', count: 2, restored: 0, by: 'Ada' })
  })

  it('restoreMerge calls restore_merged_products for the business and explains its refusals', async () => {
    const calls = []
    const repo = createProductRepository(async (path, opts) => {
      calls.push([path, JSON.parse(opts.body)])
      return { restored: 2, units_returned: 7, units_not_returned: 0, skipped_plan_limit: 0, skipped_already_back: 0 }
    })
    expect(await repo.restoreMerge(A, 'm1')).toMatchObject({ restored: 2, units_returned: 7 })
    expect(calls).toEqual([['rpc/restore_merged_products', { p_business_id: A, p_merge_id: 'm1' }]])
    const refusing = createProductRepository(async () => { throw new Error('Supabase error (404): RESTORE_NOT_FOUND: that merge was not found') })
    await expect(refusing.restoreMerge(A, 'x')).rejects.toMatchObject({ code: 'RESTORE_NOT_FOUND', message: 'That merge was not found. Refresh and try again.' })
    const network = new TypeError('Failed to fetch')
    await expect(createProductRepository(async () => { throw network }).restoreMerge(A, 'x')).rejects.toBe(network)
  })

  it('mergeDuplicates rethrows an unrecognised failure untouched', async () => {
    const network = new TypeError('Failed to fetch')
    const repo = createProductRepository(async () => { throw network })
    await expect(repo.mergeDuplicates(A, '1', ['2'])).rejects.toBe(network)
  })

  it('no longer exposes the cascading deleteBulk', () => {
    const { repo } = seeded()
    expect(repo.deleteBulk).toBeUndefined()
  })

  // ── Bug 2: updateStock was dead and malformed (unscoped PATCH with a
  // non-PostgREST { increment } body). It is removed; stock changes go through
  // update() with a read-modify-written value. Guard against reintroduction.
  it('does not expose the malformed updateStock', () => {
    const { repo } = seeded()
    expect(repo.updateStock).toBeUndefined()
  })

  // ── Received stock goes through the ledger (receive_stock) ─────────────────
  // The addition happens in the database through apply_stock_change, never as
  // a read-modify-write here (that would clobber the sale trigger's
  // decrement), and it is keyed so a retry cannot add twice.
  it('receiveStock posts one keyed call to receive_stock, reading nothing first', async () => {
    const calls = []
    const repo = createProductRepository(async (path, options) => {
      calls.push({ path, method: options?.method, body: JSON.parse(options.body) })
      return { stock: 12, batch_id: 'b1', movement_id: 'm1', replayed: false }
    })

    const result = await repo.receiveStock(A, 'prod-1', 5, {
      movementType: 'purchase_receipt', idempotencyKey: 'purchase:p1:l1', sourceType: 'purchase', sourceId: 'p1',
      sourceLineId: 'l1', reason: 'Purchase from MedSupply', batchNumber: 'B-7', expiryDate: '2027-01-31', supplier: 'MedSupply',
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({
      path: 'rpc/receive_stock', method: 'POST',
      body: {
        p_business_id: A, p_product_id: 'prod-1', p_qty: 5, p_movement_type: 'purchase_receipt',
        p_idempotency_key: 'purchase:p1:l1', p_source_type: 'purchase', p_source_id: 'p1', p_source_line_id: 'l1',
        p_reason: 'Purchase from MedSupply', p_batch_number: 'B-7', p_expiry_date: '2027-01-31', p_date_received: null, p_supplier: 'MedSupply',
      },
    })
    expect(result.stock).toBe(12)
  })

  it('receiveStock turns the function\'s refusals into readable reasons and rethrows anything else', async () => {
    const refused = createProductRepository(async () => { throw new Error('Supabase error (400): BATCH_REQUIRED: this product is tracked by batch; enter its batch number') })
    await expect(refused.receiveStock(A, 'p', 1, { movementType: 'adjustment', idempotencyKey: 'k' })).rejects.toMatchObject({
      code: 'BATCH_REQUIRED', message: 'This product is tracked by batch. Enter its batch number.',
    })
    const network = new TypeError('Failed to fetch')
    const offline = createProductRepository(async () => { throw network })
    await expect(offline.receiveStock(A, 'p', 1, { movementType: 'adjustment', idempotencyKey: 'k' })).rejects.toBe(network)
  })

  it('no longer exposes incrementStock, which bypassed the ledger', () => {
    const { repo } = seeded()
    expect(repo.incrementStock).toBeUndefined()
  })

  // ── search: consultation-form type-ahead ───────────────────────────────────
  // The service-layer searchProducts this replaces selected a nonexistent
  // `sku` column (PGRST204 on every call) and matched name only.
  it('search matches brand OR generic name, case-insensitively, tenant-scoped', async () => {
    const client = createInMemoryClient({
      products: [
        { id: '1', business_id: A, name: 'Panadol', generic_name: 'Paracetamol', price: 500 },
        { id: '2', business_id: A, name: 'Amoxicillin', generic_name: null, price: 1500 },
        { id: '9', business_id: B, name: 'Paracetamol Extra', generic_name: null, price: 900 },
      ],
    })
    const repo = createProductRepository(client)

    // by brand name
    expect((await repo.search(A, 'panadol')).map(r => r.id)).toEqual(['1'])
    // by generic name — the match the old query could never make
    expect((await repo.search(A, 'PARACETAMOL')).map(r => r.id)).toEqual(['1'])
    // never crosses the tenant boundary
    expect((await repo.search(A, 'extra')).map(r => r.id)).toEqual([])
    // blank query issues no request
    expect(await repo.search(A, '   ')).toEqual([])
  })

  it('search URL-encodes the query so commas cannot break the or= clause', async () => {
    const calls = []
    const repo = createProductRepository(async (path) => { calls.push(path); return [] })
    await repo.search(A, 'cream, 50g')
    expect(calls[0]).toContain(encodeURIComponent('cream, 50g'))
    expect(calls[0]).not.toContain('cream,')
  })

  it('search selects only real columns and caps the result size', async () => {
    const calls = []
    const repo = createProductRepository(async (path) => { calls.push(path); return [] })
    await repo.search(A, 'para', 5)
    expect(calls[0]).toContain('select=id,name,generic_name,price,category')
    expect(calls[0]).toContain('limit=5')
    expect(calls[0]).not.toContain('sku')
  })

  it('exports a default productRepository instance', () => {
    expect(typeof productRepository.getAll).toBe('function')
    expect(typeof productRepository.mergeDuplicates).toBe('function')
    expect(typeof productRepository.receiveStock).toBe('function')
  })
})

describe('productRepository: bulk edit, delete and restore', () => {
  const make = createProductRepositoryForBulk
  function recording(reply = async () => []) {
    const calls = []
    const repo = make(async (path, opts = {}) => { calls.push({ path, ...opts, body: opts.body ? JSON.parse(opts.body) : undefined }); return reply(path, opts, calls.length) })
    return { calls, repo }
  }

  it('updateMany sends one tenant-scoped PATCH per 100 products and returns the saved rows', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => 'p' + i)
    const { calls, repo } = recording(async (path) => [{ id: path.length }])
    const rows = await repo.updateMany('B1', ids, { shelf_label: 'A1' })
    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({ method: 'PATCH', body: { shelf_label: 'A1' }, prefer: 'return=representation' })
    expect(calls[0].path).toMatch(/^products\?business_id=eq\.B1&id=in\.\(p0,p1,/)
    expect(calls[1].path).toContain('p149')
    expect(rows).toHaveLength(2)
  })

  it('deleteProducts calls delete_products for selected or all products', async () => {
    const { calls, repo } = recording(async () => ({ deleted: 1, kept: [] }))
    await repo.deleteProducts('B1', { ids: ['p1'] })
    await repo.deleteProducts('B1', { all: true, confirm: 'DELETE ALL PRODUCTS' })
    expect(calls[0]).toMatchObject({ path: 'rpc/delete_products', method: 'POST', body: { p_business_id: 'B1', p_product_ids: ['p1'], p_all: false, p_confirm: null } })
    expect(calls[1].body).toEqual({ p_business_id: 'B1', p_product_ids: null, p_all: true, p_confirm: 'DELETE ALL PRODUCTS' })
  })

  it('restoreDeleted calls restore_deleted_products; getDeletions groups copies by deletion, newest first', async () => {
    const { calls, repo } = recording(async (path) => path.startsWith('deleted_products') ? [
      { deletion_id: 'd2', product_name: 'A', deleted_at: '2026-11-10T10:00:00Z', deleted_by_name: 'Ada', deleted_all: true, restored_at: null },
      { deletion_id: 'd2', product_name: 'B', deleted_at: '2026-11-10T10:00:00Z', deleted_by_name: 'Ada', deleted_all: true, restored_at: '2026-11-10T11:00:00Z' },
      { deletion_id: 'd1', product_name: 'C', deleted_at: '2026-11-09T10:00:00Z', deleted_by_name: null, deleted_all: false, restored_at: null },
    ] : { restored: 1 })
    await repo.restoreDeleted('B1', 'd1')
    expect(calls[0]).toMatchObject({ path: 'rpc/restore_deleted_products', body: { p_business_id: 'B1', p_deletion_id: 'd1' } })
    expect(await repo.getDeletions('B1')).toEqual([
      { deletion_id: 'd2', deleted_at: '2026-11-10T10:00:00Z', by: 'Ada', all: true, count: 2, restored: 1, names: ['A', 'B'] },
      { deletion_id: 'd1', deleted_at: '2026-11-09T10:00:00Z', by: null, all: false, count: 1, restored: 0, names: ['C'] },
    ])
    expect(calls[1].path).toContain('deleted_products?business_id=eq.B1')
  })

  it('refusals become sentences; a missing function says the update is not installed; other errors pass through', async () => {
    expect(translateDeleteError(new Error('Supabase error (400): DELETE_ALL_CONFIRM: type it'))).toMatchObject({ code: 'DELETE_ALL_CONFIRM', message: 'Type DELETE ALL PRODUCTS exactly to confirm.' })
    expect(translateDeleteError(new Error('Supabase error (404): Could not find the function public.delete_products'))).toMatchObject({ code: 'DELETE_UNAVAILABLE' })
    const net = new Error('Failed to fetch')
    expect(translateDeleteError(net)).toBe(net)
  })
})

// CODE_AUDIT A25: products.cost_price is not readable by the API roles; costs come only from product_costs().
describe('productRepository: cost prices', () => {
  const ROWS = [{ id: 'p1', name: 'Amoxil' }, { id: 'p2', name: 'Vitamin C' }]
  function transport({ costs = {}, costsFail = false } = {}) {
    const calls = []
    const request = vi.fn(async (path, opts = {}) => {
      calls.push({ path, ...opts, body: opts.body ? JSON.parse(opts.body) : undefined })
      if (path === 'rpc/product_costs') { if (costsFail) throw new Error('boom'); return costs }
      if (opts.method === 'POST' || opts.method === 'PATCH') {
        const body = JSON.parse(opts.body)
        return (Array.isArray(body) ? body : [body]).map(({ cost_price: _c, ...b }, i) => ({ id: 'new' + i, ...b }))  // the database cannot read cost back
      }
      return path.includes('offset=0') || !path.includes('offset') ? ROWS : []
    })
    return { request, calls }
  }

  it('never asks for cost_price or * on products', async () => {
    const { request, calls } = transport()
    const repo = createProductRepository(request)
    await repo.getAll(A)
    await repo.getById('p1', A)
    await repo.create(A, { name: 'X', cost_price: 5 })
    await repo.createMany(A, [{ name: 'Y' }])
    await repo.update('p1', A, { price: 3 })
    await repo.updateMany(A, ['p1'], { price: 3 })
    for (const c of calls.filter((c) => c.path.startsWith('products'))) {
      expect(c.path).toMatch(/select=id,business_id,name,/)
      expect(c.path).not.toMatch(/select=\*|cost_price/)
    }
  })

  it('merges costs for people allowed to see them', async () => {
    const { request, calls } = transport({ costs: { p1: 800 } })
    const rows = await createProductRepository(request).getAll(A)
    expect(rows).toEqual([{ id: 'p1', name: 'Amoxil', cost_price: 800 }, { id: 'p2', name: 'Vitamin C' }])
    expect(calls.find((c) => c.path === 'rpc/product_costs').body).toEqual({ p_business_id: A, p_product_ids: null })
  })

  it('for everyone else the rows have no cost_price key at all', async () => {
    const rows = await createProductRepository(transport({ costs: {} }).request).getAll(A)
    expect(rows.every((r) => !('cost_price' in r))).toBe(true)
  })

  it('products still load when the cost read fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const rows = await createProductRepository(transport({ costsFail: true }).request).getAll(A)
    expect(rows.map((r) => r.id)).toEqual(['p1', 'p2'])
    console.error.mockRestore()
  })

  it('getById asks for that product\'s cost only', async () => {
    const { request, calls } = transport({ costs: { p1: 800 } })
    expect((await createProductRepository(request).getById('p1', A)).cost_price).toBe(800)
    expect(calls.find((c) => c.path === 'rpc/product_costs').body.p_product_ids).toEqual(['p1'])
  })

  it('a save that sent a cost keeps it on the returned row; one that did not leaves the key out', async () => {
    const repo = createProductRepository(transport().request)
    expect((await repo.create(A, { name: 'X', cost_price: 5 }))[0].cost_price).toBe(5)
    expect(await repo.update('p1', A, { cost_price: 7 })).toMatchObject({ cost_price: 7 })
    expect('cost_price' in (await repo.update('p1', A, { price: 3 }))).toBe(false)
    const many = await repo.createMany(A, [{ name: 'A', cost_price: 1 }, { name: 'B' }])
    expect(many[0].cost_price).toBe(1)
    expect('cost_price' in many[1]).toBe(false)
  })
})


describe('productRepository: the database guards on a product write', () => {
  const refused = (msg) => vi.fn(async () => { throw new Error('Supabase error (403): ' + msg) })

  it('a stock refusal is shown as its sentence, with the code kept (create, bulk create and update)', async () => {
    const msg = 'STOCK_FORBIDDEN: You are not allowed to set the stock of Panadol. Stock changes go through Purchases, Stock Validation or + Stock; ask the Owner for the "Edit stock" permission.'
    const repo = createProductRepository(refused(msg))
    for (const call of [() => repo.create('b1', { name: 'Panadol', stock: 5 }), () => repo.createMany('b1', [{ name: 'Panadol', stock: 5 }]), () => repo.update('p1', 'b1', { stock: 5 })]) {
      const e = await call().catch((x) => x)
      expect(e.code).toBe('STOCK_FORBIDDEN')
      expect(e.message).toBe(msg.slice('STOCK_FORBIDDEN: '.length))
    }
  })

  it('a refusal to add a product is shown as its sentence (create and bulk create)', async () => {
    const msg = 'PRODUCT_CREATE_FORBIDDEN: You are not allowed to add products, so Panadol was not added. Ask the Owner to add it, or for the "Add products" permission.'
    const repo = createProductRepository(refused(msg))
    for (const call of [() => repo.create('b1', { name: 'Panadol' }), () => repo.createMany('b1', [{ name: 'Panadol' }])]) {
      const e = await call().catch((x) => x)
      expect(e.code).toBe('PRODUCT_CREATE_FORBIDDEN')
      expect(e.message).toBe(msg.slice('PRODUCT_CREATE_FORBIDDEN: '.length))
    }
  })

  it('a price refusal too; any other error is passed on untouched', async () => {
    expect(translateProductWriteError(new Error('Supabase error (403): PRICE_FORBIDDEN: You are not allowed to change the prices of X.')))
      .toMatchObject({ code: 'PRICE_FORBIDDEN', message: 'You are not allowed to change the prices of X.' })
    const other = new Error('Supabase error (500): boom')
    expect(translateProductWriteError(other)).toBe(other)
  })
})

// Product Movement History reads (carehub_20270321, CAREHUB_PRODUCT_MOVEMENT_HISTORY.md).
describe('productRepository movement history', () => {
  it('getMovements sends the window, types and page to the database function', async () => {
    const request = vi.fn(async () => ({ rows: [{ id: 'm1' }], total: 1, limit: 50, offset: 0, cost_visible: true }))
    const r = await createProductRepository(request).getMovements('biz', 'p1', { from: '2026-02-28T23:00:00.000Z', to: '2026-03-31T23:00:00.000Z', types: ['sale'], limit: 50, offset: 50 })
    expect(r).toEqual({ available: true, rows: [{ id: 'm1' }], total: 1, limit: 50, offset: 0, costVisible: true })
    const [path, opts] = request.mock.calls[0]
    expect(path).toBe('rpc/get_product_movements')
    expect(JSON.parse(opts.body)).toEqual({ p_business_id: 'biz', p_product_id: 'p1', p_from: '2026-02-28T23:00:00.000Z', p_to: '2026-03-31T23:00:00.000Z', p_types: ['sale'], p_limit: 50, p_offset: 50 })
  })
  it('no types means every type (null), and all time sends no window', async () => {
    const request = vi.fn(async () => ({ rows: [], total: 0 }))
    await createProductRepository(request).getMovements('biz', 'p1', { types: [] })
    expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({ p_types: null, p_from: null, p_to: null })
  })
  it('before the migration: not available; other failures are not hidden', async () => {
    const missing = vi.fn(async () => { throw new Error('Could not find the function public.get_product_movements') })
    expect((await createProductRepository(missing).getMovements('biz', 'p1')).available).toBe(false)
    expect(await createProductRepository(missing).getMovementSummary('biz', 'p1')).toBeNull()
    const denied = vi.fn(async () => { throw new Error('Product not found') })
    await expect(createProductRepository(denied).getMovements('biz', 'p1')).rejects.toThrow('Product not found')
    await expect(createProductRepository(denied).getMovementSummary('biz', 'p1')).rejects.toThrow('Product not found')
  })
})
