import { describe, it, expect } from 'vitest'
import { createClientRepository, isDuplicateError } from './index.js'
import { createInMemoryClient } from '../../../test/inMemoryClient.js'

const A = 'biz-A'
const B = 'biz-B'

// Builds a repository wired to the in-memory transport, so every assertion is
// about the client aggregate's own query shape and tenant scoping — never the
// network.
function build(seed = {}) {
  const client = createInMemoryClient(seed)
  return { client, repo: createClientRepository(client) }
}

describe('clientRepository', () => {
  it('getAll returns only the calling tenant', async () => {
    const { repo } = build({
      clients: [
        { id: 'c1', business_id: A, full_name: 'Ada' },
        { id: 'c9', business_id: B, full_name: 'Other biz client' },
      ],
    })
    const rows = await repo.getAll(A)
    expect(rows.map((r) => r.full_name)).toEqual(['Ada'])
  })

  // Same server-side clamp as products: PostgREST returns at most 1000 rows
  // per request, so a >1000-client list (the bulk CSV upload makes that
  // realistic) must be fetched by offset-paging until the last short page.
  it('getAll pages past 1000 clients without dropping any', async () => {
    const client = createInMemoryClient({
      clients: Array.from({ length: 2500 }, (_, i) => ({ id: 'c' + i, business_id: A, full_name: 'Client ' + i })),
    })
    const repo = createClientRepository(client)
    const rows = await repo.getAll(A)
    expect(rows).toHaveLength(2500)
    expect(rows.every((r) => r.business_id === A)).toBe(true)
    expect(client.pages('clients')).toEqual([0, 1000, 2000])
  })

  it('create stamps the tenant onto the new row', async () => {
    const { repo, client } = build()
    await repo.create(A, { full_name: 'Ada', phone: '0800' })
    expect(client.rows('clients')[0]).toMatchObject({ full_name: 'Ada', business_id: A })
  })

  // ── Bulk import ─────────────────────────────────────────────────────────────
  it('createMany inserts every row with the tenant stamped', async () => {
    const { repo, client } = build()
    const rows = Array.from({ length: 45 }, (_, i) => ({ full_name: 'Client ' + i, phone: '080' + i }))
    const result = await repo.createMany(A, rows)

    expect(result.added).toBe(45)
    expect(result.failed).toEqual([])
    const stored = client.rows('clients')
    expect(stored).toHaveLength(45)
    expect(stored.every((r) => r.business_id === A)).toBe(true)
    expect(stored.every((r) => r.phone.startsWith('080'))).toBe(true)
  })

  // One bad row must never sink the whole file: the failing create is captured
  // with its name and message, and every other row still lands.
  it('createMany captures per-row failures without losing the rest', async () => {
    const rejecting = createInMemoryClient()
    const failingRepo = createClientRepository(async (path, options) => {
      const body = JSON.parse(options.body)
      if (body.phone === '080-BAD') throw new Error('duplicate key')
      return rejecting(path, options)
    })
    const result = await failingRepo.createMany(A, [
      { full_name: 'Good One', phone: '0801' },
      { full_name: 'Bad Row', phone: '080-BAD' },
      { full_name: 'Good Two', phone: '0802' },
    ])

    expect(result.added).toBe(2)
    expect(result.failed).toEqual([{ full_name: 'Bad Row', message: 'duplicate key' }])
    expect(rejecting.rows('clients')).toHaveLength(2)
  })

  it('createMany is a no-op for an empty list', async () => {
    const { repo, client } = build()
    const result = await repo.createMany(A, [])
    expect(result).toEqual({ added: 0, skipped: 0, failed: [], created: [] })
    expect(client.rows('clients')).toHaveLength(0)
  })

  // The unique index (clients_phone_unique_per_business) turns a duplicate
  // phone into a server rejection, not a queueable failure — the bulk import
  // must report it as "skipped" so the template's "repeat customers are
  // skipped, not duplicated" promise holds even when the duplicate appeared
  // after the page loaded.
  it('createMany counts a server duplicate as skipped, not failed', async () => {
    const rejecting = createInMemoryClient()
    const failingRepo = createClientRepository(async (path, options) => {
      const body = JSON.parse(options.body)
      if (body.phone === '080-DUP') throw new Error('Supabase error (409): duplicate key value violates unique constraint "clients_phone_unique_per_business"')
      return rejecting(path, options)
    })
    const result = await failingRepo.createMany(A, [
      { full_name: 'Fresh', phone: '0801' },
      { full_name: 'Already There', phone: '080-DUP' },
      { full_name: 'Another Fresh', phone: '0802' },
    ])

    expect(result.added).toBe(2)
    expect(result.skipped).toBe(1)
    expect(result.failed).toEqual([])
    expect(rejecting.rows('clients')).toHaveLength(2)
  })

  it('isDuplicateError matches a 409 duplicate and rejects transient failures', () => {
    expect(isDuplicateError(new Error('Supabase error (409): duplicate key value violates unique constraint "x"'))).toBe(true)
    expect(isDuplicateError(new Error('duplicate key value violates unique constraint "x"'))).toBe(true)
    expect(isDuplicateError(new Error('Supabase error (500): Internal Server Error'))).toBe(false)
    expect(isDuplicateError(new Error('Failed to fetch'))).toBe(false)
    expect(isDuplicateError(new Error('Supabase error (403): permission denied'))).toBe(false)
  })

  it('update is scoped to the tenant', async () => {
    const { repo, client } = build({
      clients: [
        { id: 'c1', business_id: A, full_name: 'Ada', phone: '0800' },
        { id: 'c9', business_id: B, full_name: 'Other biz client', phone: '0900' },
      ],
    })
    expect(await repo.update('c1', A, { phone: '0111' })).toMatchObject({ id: 'c1', phone: '0111' })
    // Wrong tenant: nothing matches, and the edit says so instead of reporting "saved".
    await expect(repo.update('c9', A, { phone: 'hacked' })).rejects.toThrow(/could not be found/)

    const byId = Object.fromEntries(client.rows('clients').map((c) => [c.id, c]))
    expect(byId['c1'].phone).toBe('0111')
    expect(byId['c9'].phone).toBe('0900')
  })

  // ── Per-client history: scoped by client AND tenant ─────────────────────────
  // Each case seeds a same-id row under another tenant, so a read that only
  // filtered on client_id would leak it.
  const history = [
    ['getSales', 'sales', { created_at: '2026-01-01' }],
    ['getAppointments', 'appointments', { date: '2026-01-01' }],
    ['getDebts', 'debts', { created_at: '2026-01-01' }],
    ['getConsultations', 'consultation_forms', { consultation_date: '2026-01-01', status: 'signed' }],
  ]

  history.forEach(([method, table, extra]) => {
    it(`${method} returns only this tenant's rows for the client`, async () => {
      const { repo } = build({
        [table]: [
          { id: 'mine', client_id: 'c1', business_id: A, ...extra },
          { id: 'theirs', client_id: 'c1', business_id: B, ...extra },
        ],
      })
      const rows = await repo[method]('c1', A)
      expect(rows.map((r) => r.id)).toEqual(['mine'])
    })
  })

  it('history reads return empty for a client belonging to another tenant', async () => {
    const { repo } = build({
      sales: [{ id: 's1', client_id: 'c9', business_id: B, created_at: '2026-01-01' }],
    })
    expect(await repo.getSales('c9', A)).toEqual([])
  })
})

describe('clientRepository.getSales counts purchases only', () => {
  it('leaves out held, deleted, resumed and converted rows', async () => {
    const { repo } = build({
      sales: [
        { id: 'ok', client_id: 'c1', business_id: A, is_on_hold: false, status: null, created_at: '2026-01-05' },
        { id: 'ok2', client_id: 'c1', business_id: A, is_on_hold: false, status: 'completed', created_at: '2026-01-04' },
        { id: 'held', client_id: 'c1', business_id: A, is_on_hold: true, status: null, created_at: '2026-01-03' },
        { id: 'del', client_id: 'c1', business_id: A, is_on_hold: false, status: 'deleted', created_at: '2026-01-02' },
        { id: 'res', client_id: 'c1', business_id: A, is_on_hold: false, status: 'resumed', created_at: '2026-01-01' },
        { id: 'conv', client_id: 'c1', business_id: A, is_on_hold: true, status: 'converted', created_at: '2026-01-01' },
      ],
    })
    expect((await repo.getSales('c1', A)).map((r) => r.id).sort()).toEqual(['ok', 'ok2'])
  })
})

describe('clientRepository.updateMany', () => {
  it('sends one tenant-scoped PATCH per 100 clients and returns the saved rows', async () => {
    const calls = []
    const repo = createClientRepository(async (path, opts) => { calls.push({ path, ...opts }); return [{ id: calls.length }] })
    const rows = await repo.updateMany('biz-A', Array.from({ length: 120 }, (_, i) => 'c' + i), { gender: 'Male' })
    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({ method: 'PATCH', prefer: 'return=representation', body: JSON.stringify({ gender: 'Male' }) })
    expect(calls[0].path).toMatch(/^clients\?business_id=eq\.biz-A&id=in\.\(c0,c1,/)
    expect(rows).toHaveLength(2)
  })
})

describe('clientRepository: bulk delete and restore', () => {
  it('calls delete_clients / restore_deleted_clients and groups deleted_clients by deletion', async () => {
    const calls = []
    const repo = createClientRepository(async (path, opts = {}) => {
      calls.push({ path, ...opts, body: opts.body ? JSON.parse(opts.body) : undefined })
      if (path.startsWith('deleted_clients')) return [{ deletion_id: 'd1', client_name: 'Ada', deleted_at: 't', deleted_by_name: 'Musa', restored_at: null }]
      return { deleted: 1, kept: [] }
    })
    await repo.deleteMany('biz-A', ['c1', 'c2'])
    await repo.restoreDeleted('biz-A', 'd1')
    expect(calls[0]).toMatchObject({ path: 'rpc/delete_clients', method: 'POST', body: { p_business_id: 'biz-A', p_client_ids: ['c1', 'c2'] } })
    expect(calls[1]).toMatchObject({ path: 'rpc/restore_deleted_clients', body: { p_business_id: 'biz-A', p_deletion_id: 'd1' } })
    expect(await repo.getDeletions('biz-A')).toEqual([{ deletion_id: 'd1', deleted_at: 't', by: 'Musa', all: false, count: 1, restored: 0, names: ['Ada'] }])
  })
  it('refusals become sentences; before the update, it says so', async () => {
    const refused = createClientRepository(async () => { throw new Error('Supabase error (403): DELETE_NOT_ALLOWED: no') })
    await expect(refused.deleteMany('biz-A', ['c1'])).rejects.toMatchObject({ code: 'DELETE_NOT_ALLOWED' })
    const missing = createClientRepository(async () => { throw new Error('Supabase error (404): Could not find the function public.delete_clients') })
    await expect(missing.deleteMany('biz-A', ['c1'])).rejects.toMatchObject({ code: 'DELETE_UNAVAILABLE' })
  })
})

describe('clientRepository.getAccountRecords', () => {
  it('reads the client\'s sales, debts and their payments, scoped by client and business, ids in chunks', async () => {
    const calls = []
    const sales = Array.from({ length: 150 }, (_, i) => ({ id: 's' + i }))
    const request = async (path) => {
      calls.push(path)
      if (path.startsWith('sales?')) return path.includes('offset=0') ? sales : []
      if (path.startsWith('debts?')) return [{ id: 'd1', source: 'manual' }, { id: 'd2', source: 'credit_sale' }]
      return []
    }
    const repo = createClientRepository(request)
    const r = await repo.getAccountRecords('c1', 'biz-A')
    expect(r.sales).toHaveLength(150)
    expect(calls.find((p) => p.startsWith('sales?'))).toMatch(/^sales\?client_id=eq\.c1&business_id=eq\.biz-A&/)
    expect(calls.find((p) => p.startsWith('debts?'))).toMatch(/^debts\?client_id=eq\.c1&business_id=eq\.biz-A&/)
    // Sale payments come from the effective ledger (sale_payment_lines, carehub_20270411).
    const pay = calls.filter((p) => p.startsWith('sale_payment_lines?'))
    expect(pay.length).toBeGreaterThanOrEqual(2)
    expect(pay.every((p) => p.includes('business_id=eq.biz-A'))).toBe(true)
    expect(calls.some((p) => p.startsWith('sale_payments?'))).toBe(false)
    // Payments of hand-recorded debts only: a credit-sale debt's payments are the sale's.
    expect(calls.find((p) => p.startsWith('debt_payments?'))).toMatch(/debt_id=in\.\(d1\)/)
  })

  it('gives one row per payment with its corrected method, and falls back to sale_payments before the view exists', async () => {
    const S1 = '00000000-0000-4000-8000-000000000001'
    const lines = [
      { id: 'pay1', sale_id: S1, kind: 'sale', method: 'Cash', amount: 900, payment_amount: 1500, original_method: 'Cash', method_corrected: true, allocation: 1, received_at: '2026-12-01T08:00:00Z' },
      { id: 'pay1', sale_id: S1, kind: 'sale', method: 'Transfer', amount: 600, payment_amount: 1500, original_method: 'Cash', method_corrected: true, allocation: 2, received_at: '2026-12-01T08:00:00Z' },
    ]
    const withView = async (path) => (path.startsWith('sales?') ? (path.includes('offset=0') ? [{ id: S1 }] : [])
      : path.startsWith('sale_payment_lines?') ? (path.includes('offset=0') ? lines : []) : [])
    const r = await createClientRepository(withView).getAccountRecords('c1', 'biz-A')
    expect(r.salePayments).toHaveLength(1)
    expect(r.salePayments[0]).toMatchObject({ id: 'pay1', amount: 1500, method: 'Split', original_method: 'Cash', method_corrected: true,
      allocations: [{ method: 'Cash', amount: 900 }, { method: 'Transfer', amount: 600 }] })

    const calls = []
    const noView = async (path) => {
      calls.push(path)
      if (path.startsWith('sale_payment_lines?')) throw new Error("Supabase error (404): Could not find the table 'public.sale_payment_lines' in the schema cache")
      if (path.startsWith('sales?')) return path.includes('offset=0') ? [{ id: S1 }] : []
      if (path.startsWith('sale_payments?')) return path.includes('offset=0') ? [{ id: 'pay2', sale_id: S1, kind: 'sale', method: 'POS', amount: 700 }] : []
      return []
    }
    const old = await createClientRepository(noView).getAccountRecords('c1', 'biz-A')
    expect(old.salePayments).toMatchObject([{ id: 'pay2', method: 'POS', amount: 700, method_corrected: false, allocations: [{ method: 'POS', amount: 700 }] }])
    // The fallback asks only for the table's own columns.
    expect(calls.find((p) => p.startsWith('sale_payments?'))).not.toMatch(/original_method/)
  })
})
