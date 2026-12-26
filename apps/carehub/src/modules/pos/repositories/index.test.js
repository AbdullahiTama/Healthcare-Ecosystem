import { describe, it, expect, vi } from 'vitest'
import { createSaleRepository, createMemoryOfflineQueue, isServerRejection, HeldSaleClosedError } from './index.js'
import { createInMemoryClient } from '../../../test/inMemoryClient.js'

const A = 'biz-A'
const B = 'biz-B'

// Builds a repository wired to in-memory adapters for all three collaborators,
// so both branches of create() and the whole sync path are reachable without a
// network, a browser or localStorage.
function build({ seed = {}, online = true, queued = [] } = {}) {
  const client = createInMemoryClient(seed)
  const offline = createMemoryOfflineQueue(queued)
  const repo = createSaleRepository({ request: client, offline, isOnline: () => online })
  return { client, offline, repo }
}

describe('saleRepository targeted reads (no whole-history downloads)', () => {
  const seed = {
    sales: [
      { id: 'h1', business_id: A, is_on_hold: true, is_credit: false, balance: 0, created_at: '2026-10-20T10:00:00' },
      { id: 'c1', business_id: A, is_on_hold: false, is_credit: true, balance: 500, created_at: '2026-10-22T10:00:00' },
      { id: 'c0', business_id: A, is_on_hold: false, is_credit: true, balance: 0, created_at: '2026-10-23T10:00:00' },
      { id: 'hc', business_id: A, is_on_hold: true, is_credit: true, balance: 100, created_at: '2026-10-24T10:00:00' },
      { id: 'p1', business_id: A, is_on_hold: false, is_credit: false, balance: 0, created_at: '2026-10-25T10:00:00' },
      { id: 'x9', business_id: B, is_on_hold: true, is_credit: true, balance: 900, created_at: '2026-10-25T11:00:00' },
    ],
  }

  it('getOpen returns held sales and credit sales with a balance, once each, newest first, own tenant only', async () => {
    const { repo } = build({ seed })
    const rows = await repo.getOpen(A)
    expect(rows.map((r) => r.id)).toEqual(['hc', 'c1', 'h1'])
  })

  it('getOpen pages past the 1000-row server cap', async () => {
    const many = Array.from({ length: 1205 }, (_, i) => ({ id: 'h' + i, business_id: A, is_on_hold: true, created_at: '2026-01-01T00:00:00' }))
    const { repo } = build({ seed: { sales: many } })
    expect(await repo.getOpen(A)).toHaveLength(1205)
  })

  it('getSince restricts to [from, to) and pages', async () => {
    const { repo } = build({ seed })
    const rows = await repo.getSince(A, '2026-10-22T00:00:00', { to: '2026-10-25T00:00:00' })
    expect(rows.map((r) => r.id).sort()).toEqual(['c0', 'c1', 'hc'])
    expect((await repo.getSince(A, null)).length).toBe(5)
  })

  it('getRecent returns only completed sales, limited', async () => {
    const { repo } = build({ seed })
    const rows = await repo.getRecent(A, 2)
    expect(rows).toHaveLength(2)
    expect(rows.every((r) => r.is_on_hold === false)).toBe(true)
  })

  it('count asks the database for a count, without rows', async () => {
    const calls = []
    const repo = createSaleRepository({ request: async () => [], requestWithCount: async (path, opts) => { calls.push([path, opts]); return { total: 4321 } } })
    expect(await repo.count(A)).toBe(4321)
    expect(calls).toEqual([[`sales?business_id=eq.${A}&is_on_hold=eq.false&or=(status.is.null,status.eq.completed)&select=id`, { head: true }]])
  })
})

describe('saleRepository', () => {
  it('getAll returns only the calling tenant', async () => {
    const { repo } = build({
      seed: {
        sales: [
          { id: 's1', business_id: A, txn_no: 'TXN-1' },
          { id: 's9', business_id: B, txn_no: 'TXN-9' },
        ],
      },
    })
    const rows = await repo.getAll(A)
    expect(rows.map((r) => r.txn_no)).toEqual(['TXN-1'])
  })

  it('getAll applies the hold and credit filters', async () => {
    const { repo } = build({
      seed: {
        sales: [
          { id: 's1', business_id: A, is_on_hold: true, is_credit: false },
          { id: 's2', business_id: A, is_on_hold: false, is_credit: true },
        ],
      },
    })
    expect((await repo.getAll(A, { onHold: true })).map((r) => r.id)).toEqual(['s1'])
    expect((await repo.getAll(A, { isCredit: true })).map((r) => r.id)).toEqual(['s2'])
  })

  it('getToday excludes held sales and other tenants', async () => {
    const at = new Date().toISOString().replace('Z', '')
    const { repo } = build({
      seed: {
        sales: [
          { id: 'done', business_id: A, is_on_hold: false, created_at: at },
          { id: 'held', business_id: A, is_on_hold: true, created_at: at },
          { id: 'other', business_id: B, is_on_hold: false, created_at: at },
        ],
      },
    })
    expect((await repo.getToday(A)).map((r) => r.id)).toEqual(['done'])
  })

  it('searchReceipts finds completed sales by part of the receipt number, in this business only', async () => {
    const { repo } = build({
      seed: {
        sales: [
          { id: 'a', business_id: A, txn_no: 'TXN104154', is_on_hold: false, status: null, created_at: '2026-10-28T10:00:00' },
          { id: 'b', business_id: A, txn_no: 'TXN104155', is_on_hold: false, status: 'converted', created_at: '2026-10-28T11:00:00' },
          { id: 'c', business_id: A, txn_no: 'TXN999999', is_on_hold: false, status: null, created_at: '2026-10-28T12:00:00' },
          { id: 'd', business_id: B, txn_no: 'TXN104154', is_on_hold: false, status: null, created_at: '2026-10-28T13:00:00' },
        ],
      },
    })
    expect((await repo.searchReceipts(A, '4154')).map((r) => r.id)).toEqual(['a'])
    expect((await repo.searchReceipts(A, 'txn10415')).map((r) => r.id)).toEqual(['a'])
    expect(await repo.searchReceipts(A, '41')).toEqual([])
    // Anything but letters, digits and dashes is dropped before it reaches the query.
    expect((await repo.searchReceipts(A, '4154*&business_id=eq.' + B)).map((r) => r.id)).toEqual([])
  })

  it('getToday is the Lagos business day, the same window as Sales & Accounts', async () => {
    // Stored UTC, no zone. Lagos midnight on 31 Oct is 23:00 UTC on the 30th.
    const { repo } = build({
      seed: {
        sales: [
          { id: 'before', business_id: A, is_on_hold: false, created_at: '2026-10-30T22:59:00' },
          { id: 'first-hour', business_id: A, is_on_hold: false, created_at: '2026-10-30T23:20:00' },
          { id: 'evening', business_id: A, is_on_hold: false, created_at: '2026-10-31T20:00:00' },
          { id: 'next-day', business_id: A, is_on_hold: false, created_at: '2026-10-31T23:00:01' },
        ],
      },
    })
    const now = new Date('2026-10-31T12:00:00Z')
    expect((await repo.getToday(A, { now })).map((r) => r.id).sort()).toEqual(['evening', 'first-hour'])
  })

  // The printed QR encodes txn_no, and the lookup must stay tenant-scoped: the
  // same txn_no in another business must never resolve here.
  it('getById looks up by txn_no and stays tenant-scoped', async () => {
    const { repo } = build({
      seed: {
        sales: [
          { id: 's1', business_id: A, txn_no: 'TXN-1' },
          { id: 's9', business_id: B, txn_no: 'TXN-1' },
        ],
      },
    })
    expect((await repo.getById(A, 'TXN-1')).id).toBe('s1')
    expect(await repo.getById(A, 'TXN-404')).toBeUndefined()
  })

  it('create writes through and stamps the tenant when online', async () => {
    const { repo, client, offline } = build()
    const result = await repo.create(A, { txn_no: 'TXN-1', total: 500 })

    expect(result.queued).toBe(false)
    expect(client.rows('sales')[0]).toMatchObject({ txn_no: 'TXN-1', business_id: A })
    expect(offline.all()).toHaveLength(0)
  })

  it('create queues the sale when offline, and writes nothing', async () => {
    const { repo, client, offline } = build({ online: false })
    const result = await repo.create(A, { txn_no: 'TXN-1', total: 500 })

    expect(result).toMatchObject({ queued: true, reason: 'offline' })
    expect(client.rows('sales')).toHaveLength(0)
    expect(offline.all()[0]).toMatchObject({ txn_no: 'TXN-1', business_id: A })
  })

  // Money that already changed hands must never be dropped because a write failed.
  it('create queues the sale when the write throws', async () => {
    const offline = createMemoryOfflineQueue()
    const repo = createSaleRepository({
      request: async () => { throw new Error('network down') },
      offline,
      isOnline: () => true,
    })
    const result = await repo.create(A, { txn_no: 'TXN-1', total: 500 })

    expect(result).toMatchObject({ queued: true, reason: 'error' })
    expect(offline.all()[0]).toMatchObject({ txn_no: 'TXN-1' })
  })

  // The server refused this sale (e.g. guard_sale_item_prices rejected an
  // unauthorized price override): parking it would retry forever, so it is
  // rethrown for the cashier to see instead of queued.
  it('create rethrows a server rejection instead of queueing the sale', async () => {
    const offline = createMemoryOfflineQueue()
    const repo = createSaleRepository({
      request: async () => { throw new Error('Supabase error (403): Price override not allowed: "Drug A" is priced at 500 but was recorded at 50.') },
      offline,
      isOnline: () => true,
    })

    await expect(repo.create(A, { txn_no: 'TXN-1', total: 500 })).rejects.toThrow(/Price override not allowed/)
    expect(offline.all()).toHaveLength(0)
  })

  // ── Fail-loud dispensing (Unit 1) ─────────────────────────────────────────
  // Dispensing is not a till: medication is handed over once, in the real
  // world, so an unsent dispense must NEVER park on the offline queue where it
  // could replay twice — or never land. `{ queueOffline: false }` makes create
  // throw instead, and the queue must be provably untouched.

  it('create with queueOffline:false throws when offline and never queues', async () => {
    const { repo, client, offline } = build({ online: false })
    await expect(
      repo.create(A, { txn_no: 'TXN-D1', dispense_ref: 'DISP-1', total: 500 }, { queueOffline: false })
    ).rejects.toThrow(/Dispensing requires a connection/)
    expect(client.rows('sales')).toHaveLength(0)
    expect(offline.all()).toHaveLength(0)
  })

  it('create with queueOffline:false throws on a transient failure and never queues', async () => {
    const offline = createMemoryOfflineQueue()
    const repo = createSaleRepository({
      request: async () => { throw new Error('network down') },
      offline,
      isOnline: () => true,
    })
    await expect(
      repo.create(A, { txn_no: 'TXN-D2', dispense_ref: 'DISP-2', total: 500 }, { queueOffline: false })
    ).rejects.toThrow('network down')
    expect(offline.all()).toHaveLength(0)
  })

  it('create with queueOffline:false still rethrows a server rejection', async () => {
    const offline = createMemoryOfflineQueue()
    const repo = createSaleRepository({
      request: async () => { throw new Error('Supabase error (403): Price override not allowed: "Drug A" is priced at 500 but was recorded at 50.') },
      offline,
      isOnline: () => true,
    })
    await expect(
      repo.create(A, { txn_no: 'TXN-D3', dispense_ref: 'DISP-3', total: 500 }, { queueOffline: false })
    ).rejects.toThrow(/Price override not allowed/)
    expect(offline.all()).toHaveLength(0)
  })

  // A retry after an ambiguous network drop can hit a dispense_ref that already
  // landed. That is success-with-existing, not a fresh error: the existing sale
  // is returned (replayed) and nothing is written a second time — so the
  // medication is never dispensed twice and stock is never double-decremented.
  it('create replays a dispense_ref duplicate as success-with-existing', async () => {
    const offline = createMemoryOfflineQueue()
    let posts = 0
    const repo = createSaleRepository({
      request: async (path, options) => {
        if (path === 'sales' && options?.method === 'POST') {
          posts++
          if (posts === 1) return [{ id: 's-disp-1', dispense_ref: 'DISP-9', business_id: A }]
          throw new Error('Supabase error (409): duplicate key value violates unique constraint "sales_dispense_ref_uniq"')
        }
        // the follow-up read that resolves the ambiguity
        return [{ id: 's-disp-1', dispense_ref: 'DISP-9', business_id: A, total: 500 }]
      },
      offline,
      isOnline: () => true,
    })

    const first = await repo.create(A, { txn_no: 'TXN-A', dispense_ref: 'DISP-9', total: 500 }, { queueOffline: false })
    const retry = await repo.create(A, { txn_no: 'TXN-A', dispense_ref: 'DISP-9', total: 500 }, { queueOffline: false })

    expect(first).toMatchObject({ queued: false, sale: { id: 's-disp-1' } })
    expect(retry).toMatchObject({ queued: false, replayed: true, sale: { id: 's-disp-1', total: 500 } })
    expect(posts).toBe(2) // exactly one real write attempt for both calls
    expect(offline.all()).toHaveLength(0)
  })

  // A duplicate dispense_ref whose existing row cannot be found (a race between
  // the 409 and the read) must not be silently swallowed into a fake success —
  // it falls through and surfaces as the server rejection it is.
  it('create does not swallow a dispense_ref duplicate it cannot resolve', async () => {
    const offline = createMemoryOfflineQueue()
    const repo = createSaleRepository({
      request: async (path, options) => {
        if (path === 'sales' && options?.method === 'POST') {
          throw new Error('Supabase error (409): duplicate key value violates unique constraint "sales_dispense_ref_uniq"')
        }
        return []
      },
      offline,
      isOnline: () => true,
    })
    await expect(
      repo.create(A, { txn_no: 'TXN-B', dispense_ref: 'DISP-8', total: 500 }, { queueOffline: false })
    ).rejects.toThrow(/duplicate key value violates unique constraint/)
  })

  // The till default is unchanged — with no options, create still queues when
  // offline (already covered above), and a till sale without dispense_ref never
  // triggers the idempotent-replay branch.
  it('create without options still queues for a till when offline', async () => {
    const { repo, client, offline } = build({ online: false })
    const result = await repo.create(A, { txn_no: 'TXN-TILL', total: 500 })

    expect(result).toMatchObject({ queued: true, reason: 'offline' })
    expect(client.rows('sales')).toHaveLength(0)
    expect(offline.all()[0]).toMatchObject({ txn_no: 'TXN-TILL' })
  })

  it('isServerRejection only matches client-side HTTP rejections', () => {
    expect(isServerRejection(new Error('Supabase error (403): denied'))).toBe(true)
    expect(isServerRejection(new Error('Supabase error (400): bad payload'))).toBe(true)
    expect(isServerRejection(new Error('Supabase error (500): server hiccup'))).toBe(false)
    expect(isServerRejection(new Error('network down'))).toBe(false)
  })

  it('update is scoped to the tenant', async () => {
    const { repo, client } = build({
      seed: {
        sales: [
          { id: 's1', business_id: A, is_on_hold: true },
          { id: 's9', business_id: B, is_on_hold: true },
        ],
      },
    })
    await repo.update('s1', A, { is_on_hold: false, status: 'deleted' })
    await repo.update('s9', A, { is_on_hold: false, status: 'deleted' }) // wrong tenant

    const byId = Object.fromEntries(client.rows('sales').map((s) => [s.id, s]))
    expect(byId['s1']).toMatchObject({ is_on_hold: false, status: 'deleted' })
    expect(byId['s9'].is_on_hold).toBe(true) // untouched
  })

  it('syncQueued replays every queued sale and empties the queue', async () => {
    const { repo, client, offline } = build({
      queued: [{ txn_no: 'TXN-1', total: 100 }, { txn_no: 'TXN-2', total: 200 }],
    })
    const result = await repo.syncQueued(A)

    expect(result.synced).toBe(2)
    expect(result.rejected).toHaveLength(0)
    expect(client.rows('sales').map((s) => s.txn_no).sort()).toEqual(['TXN-1', 'TXN-2'])
    // the internal queue id is stripped before the row is written
    expect(client.rows('sales').every((s) => s._offline_id === undefined)).toBe(true)
    expect(client.rows('sales').every((s) => s.business_id === A)).toBe(true)
    expect(offline.all()).toHaveLength(0)
  })

  // Sales queued offline at one location must land at that location, even when the owner has switched (or a reload
  // moved them) to another location before the connection came back. The queue is one list per device.
  it('syncQueued posts each queued sale under the location it was rung up at, not the current one', async () => {
    const { repo, client } = build({
      queued: [{ txn_no: 'TXN-A', total: 100, business_id: A }, { txn_no: 'TXN-B', total: 200, business_id: B }],
    })
    const result = await repo.syncQueued(B)
    expect(result.synced).toBe(2)
    const byTxn = Object.fromEntries(client.rows('sales').map((s) => [s.txn_no, s.business_id]))
    expect(byTxn).toEqual({ 'TXN-A': A, 'TXN-B': B })
  })

  it('syncQueued posts a legacy queued sale without a location under the current location, as before', async () => {
    const { repo, client } = build({ queued: [{ txn_no: 'TXN-old', total: 50 }] })
    await repo.syncQueued(A)
    expect(client.rows('sales')[0].business_id).toBe(A)
  })

  // A partial sync used to clear the whole queue as long as one sale landed,
  // destroying the sales that never reached the database — real money, gone.
  it('syncQueued keeps the sales that failed and drops only the ones that landed', async () => {
    const offline = createMemoryOfflineQueue([
      { txn_no: 'TXN-ok-1', total: 100 },
      { txn_no: 'TXN-bad', total: 200 },
      { txn_no: 'TXN-ok-2', total: 300 },
    ])
    const written = []
    const repo = createSaleRepository({
      request: async (path, options) => {
        const row = JSON.parse(options.body)
        if (row.txn_no === 'TXN-bad') throw new Error('rejected by server')
        written.push(row)
        return [row]
      },
      offline,
      isOnline: () => true,
    })

    const result = await repo.syncQueued(A)

    expect(result.synced).toBe(2)
    expect(written.map((r) => r.txn_no)).toEqual(['TXN-ok-1', 'TXN-ok-2'])
    // the rejected sale is still queued, and will be retried
    expect(offline.all().map((s) => s.txn_no)).toEqual(['TXN-bad'])
  })

  // A server-refused sale (4xx) is permanent: it is reported to the caller
  // and kept in the queue (never dropped), so it can be resolved rather than
  // silently retried forever.
  it('syncQueued reports a server-refused sale and keeps it queued', async () => {
    const offline = createMemoryOfflineQueue([
      { txn_no: 'TXN-ok', total: 100 },
      { txn_no: 'TXN-blocked', total: 200 },
    ])
    const written = []
    const repo = createSaleRepository({
      request: async (path, options) => {
        const row = JSON.parse(options.body)
        if (row.txn_no === 'TXN-blocked') throw new Error('Supabase error (403): Price override not allowed: "Drug A" is priced at 500 but was recorded at 50.')
        written.push(row)
        return [row]
      },
      offline,
      isOnline: () => true,
    })

    const result = await repo.syncQueued(A)

    expect(result.synced).toBe(1)
    expect(result.rejected).toHaveLength(1)
    expect(result.rejected[0].txn_no).toBe('TXN-blocked')
    expect(result.rejected[0].error).toMatch(/Price override not allowed/)
    // the blocked sale is never dropped — it stays queued for the cashier
    expect(offline.all().map((s) => s.txn_no)).toEqual(['TXN-blocked'])
    expect(written.map((r) => r.txn_no)).toEqual(['TXN-ok'])
  })

  // Rung up offline with recipient details before carehub_20270408 is applied: the database has no such columns, so
  // the sale (money, stock, the customer's credit) is recorded without them rather than refused on every sync.
  it('syncQueued records a queued sale without its recipient details when the database cannot store them yet, and says which', async () => {
    const offline = createMemoryOfflineQueue([
      { id: 's1', txn_no: 'TXN-r', total: 300, client_name: 'Ibrahim Musa', recipient_name: 'Tama', recipient_note: 'Gate', recipient_signature: 'data:image/png;base64,AAA' },
      { id: 's2', txn_no: 'TXN-plain', total: 100 },
    ])
    const written = []
    const repo = createSaleRepository({
      request: async (_path, options) => {
        const row = JSON.parse(options.body)
        if ('recipient_name' in row) throw new Error("Supabase error (400): Could not find the 'recipient_name' column of 'sales' in the schema cache")
        written.push(row)
        return [row]
      },
      offline,
      isOnline: () => true,
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await repo.syncQueued(A)
    expect(result).toMatchObject({ synced: 2, rejected: [], withoutRecipient: ['TXN-r'] })
    expect(written[0]).toEqual({ id: 's1', txn_no: 'TXN-r', total: 300, client_name: 'Ibrahim Musa', business_id: A })
    expect(offline.all()).toEqual([])
  })

  it('syncQueued keeps a queued sale with recipient details when the server refuses it for another reason', async () => {
    const offline = createMemoryOfflineQueue([{ id: 's1', txn_no: 'TXN-r', total: 300, recipient_name: 'Tama' }])
    const calls = []
    const repo = createSaleRepository({
      request: async (_path, options) => { calls.push(JSON.parse(options.body)); throw new Error('Supabase error (403): Price override not allowed') },
      offline,
      isOnline: () => true,
    })
    const result = await repo.syncQueued(A)
    expect(calls).toHaveLength(1)   // not retried without the details
    expect(result).toMatchObject({ synced: 0, withoutRecipient: [] })
    expect(result.rejected[0].txn_no).toBe('TXN-r')
    expect(offline.all().map((s) => s.recipient_name)).toEqual(['Tama'])
  })

  // Idempotency: every sale is given its id before the first attempt and keeps it in the queue.
  it('create gives every sale a row id before the first attempt, and keeps it when the sale is queued', async () => {
    const { repo, client } = build()
    await repo.create(A, { txn_no: 'TXN-1', total: 500 })
    expect(client.rows('sales')[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)

    const offline = createMemoryOfflineQueue()
    const failing = createSaleRepository({ request: async () => { throw new Error('network down') }, offline, isOnline: () => true })
    await failing.create(A, { txn_no: 'TXN-2', total: 500 })
    expect(offline.all()[0].id).toMatch(/^[0-9a-f-]{36}$/)

    // a caller that already chose the id keeps it
    await repo.create(A, { id: 'given-id', txn_no: 'TXN-3', total: 1 })
    expect(client.rows('sales').some((s) => s.id === 'given-id')).toBe(true)
  })

  // The double-recording path: the first POST committed but its answer was lost, so the sale (or held sale) was
  // queued; replaying it must not record it a second time.
  it('syncQueued drops a queued sale whose first attempt had already landed, without posting it again', async () => {
    const landed = { id: '11111111-1111-4111-8111-111111111111', txn_no: 'HLD-1', total: 300, is_on_hold: true, business_id: A }
    const { client, offline } = build({ seed: { sales: [landed] }, queued: [{ ...landed, _offline_id: 'q1' }, { id: '22222222-2222-4222-8222-222222222222', txn_no: 'TXN-2', total: 50, _offline_id: 'q2' }] })
    const posted = []
    const repo2 = createSaleRepository({
      request: async (path, opts) => {
        const row = JSON.parse(opts.body)
        posted.push(row.txn_no)
        if (client.rows('sales').some((s) => s.id === row.id)) throw new Error('Supabase error (409): duplicate key value violates unique constraint "sales_pkey"')
        return client(path, opts)
      },
      offline,
      isOnline: () => true,
    })
    const result = await repo2.syncQueued(A)
    expect(result).toEqual({ synced: 2, rejected: [], withoutRecipient: [] })
    expect(offline.all()).toHaveLength(0)
    expect(client.rows('sales').filter((s) => s.txn_no === 'HLD-1')).toHaveLength(1)
    expect(posted).toEqual(['HLD-1', 'TXN-2'])
  })

  // PostgREST answers 409 for a foreign-key violation too; that sale was NOT recorded and must never be dropped.
  it('syncQueued keeps a sale refused with a 409 that is not a duplicate (e.g. a removed customer)', async () => {
    const offline = createMemoryOfflineQueue([{ id: '33333333-3333-4333-8333-333333333333', txn_no: 'TXN-fk', total: 10 }])
    const repo = createSaleRepository({
      request: async () => { throw new Error('Supabase error (409): insert or update on table "sales" violates foreign key constraint "sales_client_id_fkey"') },
      offline,
      isOnline: () => true,
    })
    const result = await repo.syncQueued(A)
    expect(result.synced).toBe(0)
    expect(result.rejected.map((r) => r.txn_no)).toEqual(['TXN-fk'])
    expect(offline.all().map((s) => s.txn_no)).toEqual(['TXN-fk'])
  })

  // An entry queued by an older version has no id, so a duplicate cannot be recognised; it is treated as before.
  it('syncQueued does not treat a duplicate refusal as landed for a legacy entry without an id', async () => {
    const offline = createMemoryOfflineQueue([{ txn_no: 'TXN-old', total: 10 }])
    const repo = createSaleRepository({
      request: async () => { throw new Error('Supabase error (409): duplicate key value violates unique constraint "x"') },
      offline,
      isOnline: () => true,
    })
    const result = await repo.syncQueued(A)
    expect(result.synced).toBe(0)
    expect(offline.all()).toHaveLength(1)
  })

  // Sync also runs on resume and on reconnect, so it can overlap the mount
  // sync or the Sync button. `sales` has no unique key on txn_no: a second
  // concurrent run would record every queued sale twice.
  it('syncQueued joins a run in progress instead of posting the queue twice', async () => {
    const offline = createMemoryOfflineQueue([{ txn_no: 'TXN-1', total: 100 }, { txn_no: 'TXN-2', total: 200 }])
    const written = []
    const repo = createSaleRepository({
      request: async (path, options) => { await new Promise((r) => setTimeout(r, 5)); written.push(JSON.parse(options.body).txn_no); return [] },
      offline,
      isOnline: () => true,
    })
    const [a, b] = await Promise.all([repo.syncQueued(A), repo.syncQueued(A)])
    expect(written).toEqual(['TXN-1', 'TXN-2'])
    expect(a).toBe(b)
    expect(offline.all()).toHaveLength(0)
  })

  it('syncQueued keeps a sale queued while the sync was running', async () => {
    const offline = createMemoryOfflineQueue([{ txn_no: 'TXN-old', total: 100 }])
    const repo = createSaleRepository({
      request: async () => { offline.push({ txn_no: 'TXN-new', total: 50 }); return [] },
      offline,
      isOnline: () => true,
    })
    const result = await repo.syncQueued(A)
    expect(result.synced).toBe(1)
    expect(offline.all().map((s) => s.txn_no)).toEqual(['TXN-new'])
  })

  it('syncQueued leaves the queue intact when every sale fails', async () => {
    const offline = createMemoryOfflineQueue([{ txn_no: 'TXN-1' }, { txn_no: 'TXN-2' }])
    const repo = createSaleRepository({
      request: async () => { throw new Error('server down') },
      offline,
      isOnline: () => true,
    })
    const result = await repo.syncQueued(A)
    expect(result.synced).toBe(0)
    expect(offline.all()).toHaveLength(2)
  })

  it('syncQueued is a no-op while offline, so the queue survives', async () => {
    const { repo, client, offline } = build({ online: false, queued: [{ txn_no: 'TXN-1' }] })
    const result = await repo.syncQueued(A)
    expect(result.synced).toBe(0)
    expect(client.rows('sales')).toHaveLength(0)
    expect(offline.all()).toHaveLength(1)
  })
})

// ── Held sales never count as sales; corrections are owner RPCs ───────────────
describe('saleRepository: held, deleted and resumed rows are not sales', () => {
  // A fixed clock: "today" is the Lagos business day, so a date taken from the real UTC clock fell on the wrong day
  // between 23:00 and 24:00 UTC and the test failed every night.
  const NOW = new Date('2026-03-10T12:00:00Z')
  const at = '2026-03-10T09:00:00Z'
  const seed = {
    sales: [
      { id: 'done', business_id: A, is_on_hold: false, status: null, created_at: at },
      { id: 'done2', business_id: A, is_on_hold: false, status: 'completed', created_at: at },
      { id: 'deleted', business_id: A, is_on_hold: false, status: 'deleted', created_at: at },
      { id: 'resumed', business_id: A, is_on_hold: false, status: 'resumed', created_at: at },
      { id: 'held', business_id: A, is_on_hold: true, status: null, created_at: at },
      { id: 'converted', business_id: A, is_on_hold: true, status: 'converted', created_at: at },
      { id: 'credit-deleted', business_id: A, is_on_hold: false, status: 'deleted', is_credit: true, balance: 90, created_at: at },
      { id: 'credit-live', business_id: A, is_on_hold: false, status: null, is_credit: true, balance: 50, created_at: at },
    ],
  }

  it('getToday and getRecent count only completed sales (the dashboard leak)', async () => {
    const { repo } = build({ seed })
    const ids = (rows) => rows.map((r) => r.id).sort()
    expect(ids(await repo.getToday(A, { now: NOW }))).toEqual(['credit-live', 'done', 'done2'])
    expect(ids(await repo.getRecent(A, 50))).toEqual(['credit-live', 'done', 'done2'])
  })

  it('getOpen lists live holds and live credit sales, never a converted hold or a deleted credit sale', async () => {
    const { repo } = build({ seed })
    expect((await repo.getOpen(A)).map((r) => r.id).sort()).toEqual(['credit-live', 'held'])
  })

  it('updateHeld patches only a row that is still on hold, keeping the app\'s encoded items', async () => {
    const calls = []
    const repo = createSaleRepository({ request: async (path, opts) => { calls.push([path, opts]); return [{ id: 'h1' }] }, isOnline: () => true })
    await repo.updateHeld('h1', A, { items: [{ id: 'p', qty: 2 }], subtotal: 10, discount: 0, total: 10, clientName: 'Ada', notes: 'n' })
    const [path, opts] = calls[0]
    expect(path).toBe(`sales?id=eq.h1&business_id=eq.${A}&is_on_hold=eq.true&select=id`)
    // the row is asked back, so "nothing matched" can be told from "saved"
    expect(opts.prefer).toBe('return=representation')
    expect(opts.method).toBe('PATCH')
    const body = JSON.parse(opts.body)
    expect(JSON.parse(body.items)).toEqual([{ id: 'p', qty: 2 }])
    expect(body).toMatchObject({ total: 10, balance: 10, client_name: 'Ada', notes: 'n' })
    expect(body).not.toHaveProperty('is_on_hold')
    expect(body).not.toHaveProperty('status')
  })

  // A held sale charged (here or on another till) since it was opened matches no row: PostgREST answers [] rather
  // than an error, and the till used to report "Held sale updated." while the edits went nowhere.
  it('updateHeld throws HeldSaleClosedError when the held sale is no longer on hold', async () => {
    const { repo } = build({ seed: { sales: [{ id: 'h1', business_id: A, is_on_hold: false, status: 'converted' }] } })
    await expect(repo.updateHeld('h1', A, { items: [], subtotal: 0, discount: 0, total: 0, clientName: 'Ada', notes: '' }))
      .rejects.toBeInstanceOf(HeldSaleClosedError)
  })

  it('updateHeld saves onto a live held row and never onto another business\'s', async () => {
    const { repo, client } = build({ seed: { sales: [
      { id: 'h1', business_id: A, is_on_hold: true, total: 100 },
      { id: 'h2', business_id: B, is_on_hold: true, total: 100 },
    ] } })
    await repo.updateHeld('h1', A, { items: [{ id: 'p', qty: 3 }], subtotal: 300, discount: 0, total: 300, clientName: 'Ada', notes: '' })
    expect(client.rows('sales').find((s) => s.id === 'h1')).toMatchObject({ total: 300, balance: 300, is_on_hold: true })
    await expect(repo.updateHeld('h2', A, { items: [], subtotal: 0, discount: 0, total: 0, clientName: 'x', notes: '' }))
      .rejects.toBeInstanceOf(HeldSaleClosedError)
    expect(client.rows('sales').find((s) => s.id === 'h2').total).toBe(100)
  })

  it('correct, remove and history call the owner-only database functions and the audit trail', async () => {
    const calls = []
    const repo = createSaleRepository({ request: async (path, opts) => { calls.push([path, opts && JSON.parse(opts.body)]); return [] }, isOnline: () => true })
    await repo.correct('s1', { items: [{ id: 'p', qty: 1, price: 5 }], discount: 0, clientId: 'c1', clientName: 'Ada', reason: 'typo' })
    await repo.remove('s1', 'duplicate')
    await repo.history(A, 's1')
    expect(calls[0]).toEqual(['rpc/edit_sale', { p_sale_id: 's1', p_items: [{ id: 'p', qty: 1, price: 5 }], p_discount: 0, p_client_id: 'c1', p_client_name: 'Ada', p_reason: 'typo' }])
    expect(calls[1]).toEqual(['rpc/delete_sale', { p_sale_id: 's1', p_reason: 'duplicate' }])
    expect(calls[2][0]).toBe(`audit_log?branch_id=eq.${A}&target_type=eq.sale&target_id=eq.s1&order=created_at.desc&select=id,action,actor_type,metadata,created_at`)
  })

  it('correctPayment sends the stored method, what was received and what the person saw (carehub_20270429)', async () => {
    const calls = []
    const repo = createSaleRepository({ request: async (path, opts) => { calls.push([path, JSON.parse(opts.body)]); return { balance: 5000 } }, isOnline: () => true })
    const expected = { method: 'Cash', amount_paid: 35000, balance: 0 }
    expect(await repo.correctPayment('s1', { method: 'Split', allocations: [{ method: 'Cash', amount: 30000 }], reason: 'x y z', expected })).toEqual({ balance: 5000 })
    expect(calls).toEqual([['rpc/correct_sale_payment', { p_sale_id: 's1', p_method: 'Split', p_allocations: [{ method: 'Cash', amount: 30000 }], p_reason: 'x y z', p_expected: expected }]])
  })

  it('correct sends payment-method corrections and the note only when given (carehub_20270411)', async () => {
    const calls = []
    const repo = createSaleRepository({ request: async (path, opts) => { calls.push(JSON.parse(opts.body)); return {} }, isOnline: () => true })
    const methods = [{ payment_id: 'pay1', method: 'Transfer', expected: 'Cash' }, { payment_id: 'pay2', allocations: [{ method: 'Cash', amount: 400 }, { method: 'POS', amount: 600 }], expected: 'POS' }]
    await repo.correct('s1', { items: [{ id: 'p', qty: 1, price: 5 }], discount: 0, clientId: 'c1', clientName: 'Ada', reason: 'paid by transfer', paymentMethods: methods, notes: '' })
    expect(calls[0]).toMatchObject({ p_sale_id: 's1', p_client_id: 'c1', p_payment_methods: methods, p_notes: '' })
    await repo.correct('s1', { items: [{ id: 'p', qty: 1, price: 5 }], discount: 0, clientName: 'Ada', reason: 'x', paymentMethods: [], notes: undefined })
    expect(calls[1]).not.toHaveProperty('p_payment_methods')
    expect(calls[1]).not.toHaveProperty('p_notes')
  })
})

// CODE_AUDIT A69: every member reads sales, so lines are saved without cost prices (the database strips them too).
describe('sale lines are sent without cost prices', () => {
  const lines = [{ id: 'p1', name: 'Amoxil', qty: 1, price: 1500, cost_price: 800 }]
  const recorder = () => {
    const calls = []
    const request = async (path, opts) => { calls.push({ path, body: opts?.body ? JSON.parse(opts.body) : null }); return [{ id: 's1' }] }
    return { calls, repo: createSaleRepository({ request, offline: createMemoryOfflineQueue(), isOnline: () => true }) }
  }

  it('a new sale (lines as a JSON string, as the POS writes them)', async () => {
    const { calls, repo } = recorder()
    await repo.create('B1', { txn_no: 'T1', items: JSON.stringify(lines), total: 1500 })
    expect(JSON.parse(calls[0].body.items)).toEqual([{ id: 'p1', name: 'Amoxil', qty: 1, price: 1500 }])
  })

  it('a held sale saved again', async () => {
    const { calls, repo } = recorder()
    await repo.updateHeld('s1', 'B1', { items: lines, subtotal: 1500, discount: 0, total: 1500, clientName: 'Walk-in', notes: '' })
    expect(JSON.parse(calls[0].body.items)[0]).not.toHaveProperty('cost_price')
  })

  it("the Owner's correction", async () => {
    const { calls, repo } = recorder()
    await repo.correct('s1', { items: lines, discount: 0, clientName: 'Walk-in', reason: 'fix' })
    expect(calls[0].body.p_items[0]).not.toHaveProperty('cost_price')
    expect(calls[0].body.p_items[0].price).toBe(1500)
  })
})
