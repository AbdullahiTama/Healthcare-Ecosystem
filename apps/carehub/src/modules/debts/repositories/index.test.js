import { describe, it, expect, vi } from 'vitest'
import { createDebtRepository, debtRepository, createAccountPaymentRepository } from './index.js'
import { createInMemoryClient } from '../../../test/inMemoryClient.js'

const A = 'biz-A'
const B = 'biz-B'

function seeded() {
  const client = createInMemoryClient({
    debts: [
      { id: '1', business_id: A, party_name: 'Ada', direction: 'owes_us', amount: 500, amount_paid: 0, balance: 500, status: 'pending', source: 'credit_sale', source_ref: 'TXN-1' },
      { id: '2', business_id: A, party_name: 'MedSupply', direction: 'we_owe', amount: 800, amount_paid: 800, balance: 0, status: 'paid', source: 'purchase', source_ref: 'PUR-1' },
      { id: '3', business_id: A, party_name: 'MedSupply', direction: 'we_owe', amount: 300, amount_paid: 0, balance: 300, status: 'pending', source: 'purchase', source_ref: 'PUR-2' },
      { id: '9', business_id: B, party_name: 'Other tenant', direction: 'owes_us', amount: 42, amount_paid: 0, balance: 42, status: 'pending', source: 'credit_sale', source_ref: 'TXN-1' },
    ],
  })
  return { client, repo: createDebtRepository(client) }
}

describe('debtRepository', () => {
  it('getOpen returns only this tenant\'s debts that still have something to pay', async () => {
    const { repo } = seeded()
    expect((await repo.getOpen(A)).map((r) => r.id).sort()).toEqual(['1', '3'])
  })

  it('getAll returns only the calling tenant', async () => {
    const { repo } = seeded()
    const rows = await repo.getAll(A)
    expect(rows.map((r) => r.id).sort()).toEqual(['1', '2', '3'])
    expect(rows.some((r) => r.business_id === B)).toBe(false)
  })

  it('create injects business_id', async () => {
    const { repo, client } = seeded()
    await repo.create(A, { party_name: 'Bola', amount: 100 })
    const created = client.rows('debts').find((r) => r.party_name === 'Bola')
    expect(created.business_id).toBe(A)
  })

  it('update scopes by id and business', async () => {
    const { repo, client } = seeded()
    await repo.update('1', A, { amount_paid: 500, balance: 0, status: 'paid' })
    expect(client.rows('debts').find((r) => r.id === '1')).toMatchObject({ balance: 0, status: 'paid' })
  })

  it('update leaves sibling debts in the same business untouched', async () => {
    const { repo, client } = seeded()
    await repo.update('1', A, { status: 'paid' })
    expect(client.rows('debts').find((r) => r.id === '3').status).toBe('pending')
  })

  // The reason debts was migrated together with purchases: updateDebt was the
  // last id-only PATCH on a money table, so an id from the wrong tenant would
  // have written straight through.
  it('update never crosses the tenant boundary', async () => {
    const { repo, client } = seeded()
    await repo.update('9', A, { status: 'paid' })
    expect(client.rows('debts').find((r) => r.id === '9').status).toBe('pending')
  })

  describe('findOpenBySource', () => {
    it('finds the open debt raised by a source record', async () => {
      const { repo } = seeded()
      const found = await repo.findOpenBySource('purchase', 'PUR-2', A)
      expect(found.id).toBe('3')
    })

    it('ignores debts already settled', async () => {
      const { repo } = seeded()
      expect(await repo.findOpenBySource('purchase', 'PUR-1', A)).toBeNull()
    })

    it('does not match another tenant debt with the same source ref', async () => {
      const { repo } = seeded()
      // debt '9' is B's and also carries source_ref TXN-1
      const found = await repo.findOpenBySource('credit_sale', 'TXN-1', A)
      expect(found.id).toBe('1')
      expect(await repo.findOpenBySource('credit_sale', 'TXN-1', 'biz-C')).toBeNull()
    })

    it('does not match a different source kind with the same ref', async () => {
      const { repo } = seeded()
      expect(await repo.findOpenBySource('purchase', 'TXN-1', A)).toBeNull()
    })

    // A debt with no status at all still counts as unsettled. Filtering this
    // in SQL (`status=neq.paid`) would drop it, because NULL comparisons are
    // unknown — and a missed debt here means a balance quietly left standing
    // after its purchase was marked paid.
    it('treats a debt with no status as open', async () => {
      const client = createInMemoryClient({
        debts: [{ id: '5', business_id: A, source: 'purchase', source_ref: 'PUR-9', balance: 200 }],
      })
      const found = await createDebtRepository(client).findOpenBySource('purchase', 'PUR-9', A)
      expect(found.id).toBe('5')
    })

    it('returns null without a request when there is no source ref', async () => {
      const { repo } = seeded()
      expect(await repo.findOpenBySource('purchase', '', A)).toBeNull()
      expect(await repo.findOpenBySource('purchase', null, A)).toBeNull()
    })
  })

  describe('recordUnderpayment', () => {
    const underpaid = {
      businessId: A,
      direction: 'we_owe',
      partyName: 'MedSupply',
      amount: 1000,
      amountPaid: 400,
      dueDate: '2026-09-01',
      description: 'Purchase: Amoxicillin',
      source: 'purchase',
      sourceRef: 'PUR-3',
    }

    it('creates a scoped, pending debt for the shortfall', async () => {
      const { repo, client } = seeded()
      await repo.recordUnderpayment(underpaid)
      const created = client.rows('debts').find((r) => r.source_ref === 'PUR-3')
      expect(created).toMatchObject({
        business_id: A,
        direction: 'we_owe',
        party_name: 'MedSupply',
        amount: 1000,
        amount_paid: 400,
        balance: 600,
        due_date: '2026-09-01',
        status: 'pending',
        source: 'purchase',
      })
    })

    it('writes nothing when the source was paid in full', async () => {
      const { repo, client } = seeded()
      const before = client.rows('debts').length
      expect(await repo.recordUnderpayment({ ...underpaid, amountPaid: 1000 })).toBeNull()
      expect(await repo.recordUnderpayment({ ...underpaid, amountPaid: 1200 })).toBeNull()
      expect(client.rows('debts')).toHaveLength(before)
    })

    // Contract: a failed debt write must never undo an already-completed sale
    // or purchase, so this swallows rather than throws.
    it('reports a failed write instead of throwing', async () => {
      const failing = async () => { throw new Error('network down') }
      const repo = createDebtRepository(failing)
      // Reported (it used to return null, the same as "nothing owed", so a lost debt went unnoticed).
      await expect(repo.recordUnderpayment(underpaid)).resolves.toEqual({ failed: true, message: 'network down' })
    })
  })

  it('exports a default debtRepository instance', () => {
    for (const m of ['getAll', 'create', 'update', 'findOpenBySource', 'recordUnderpayment']) {
      expect(typeof debtRepository[m]).toBe('function')
    }
  })
})

describe('debtRepository.getAll paging', () => {
  it('returns every debt past the 1000-row server cap', async () => {
    const rows = Array.from({ length: 1020 }, (_, i) => ({ id: 'd' + i, business_id: 'biz-A', created_at: '2026-10-01T00:00:00' }))
    const repo = createDebtRepository(createInMemoryClient({ debts: rows }))
    expect(await repo.getAll('biz-A')).toHaveLength(1020)
  })
})

describe('debtRepository: bulk edit and delete', () => {
  function recording(reply) {
    const calls = []
    const repo = createDebtRepository(async (path, opts = {}) => { calls.push({ path, ...opts, body: opts.body ? JSON.parse(opts.body) : undefined }); return reply(path) })
    return { calls, repo }
  }
  it('updateMany sends one tenant-scoped PATCH per 100 debts', async () => {
    const { calls, repo } = recording(async () => [{ id: 'x' }])
    await repo.updateMany(A, Array.from({ length: 101 }, (_, i) => 'd' + i), { due_date: '2026-12-01' })
    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({ method: 'PATCH', body: { due_date: '2026-12-01' }, prefer: 'return=representation' })
    expect(calls[0].path).toMatch(new RegExp(`^debts\\?business_id=eq\\.${A}&id=in\\.\\(d0,d1,`))
  })
  it('deleteMany / restoreDeleted call the functions; getDeletions groups by deletion', async () => {
    const { calls, repo } = recording(async (path) => path.startsWith('deleted_debts')
      ? [{ deletion_id: 'x1', party_name: 'Ada', deleted_at: 't', deleted_by_name: 'Musa', restored_at: null }]
      : { deleted: 1, kept: [] })
    await repo.deleteMany(A, ['1'])
    await repo.restoreDeleted(A, 'x1')
    expect(calls[0]).toMatchObject({ path: 'rpc/delete_debts', body: { p_business_id: A, p_debt_ids: ['1'] } })
    expect(calls[1]).toMatchObject({ path: 'rpc/restore_deleted_debts', body: { p_business_id: A, p_deletion_id: 'x1' } })
    expect(await repo.getDeletions(A)).toEqual([{ deletion_id: 'x1', deleted_at: 't', by: 'Musa', all: false, count: 1, restored: 0, names: ['Ada'] }])
  })
  it('before the update is installed, deleting says so (code DELETE_UNAVAILABLE); refusals are worded', async () => {
    const { repo } = recording(async () => { throw new Error('Supabase error (404): Could not find the function public.delete_debts') })
    await expect(repo.deleteMany(A, ['1'])).rejects.toMatchObject({ code: 'DELETE_UNAVAILABLE' })
    const { repo: r2 } = recording(async () => { throw new Error('DELETE_NOT_ALLOWED: only the owner') })
    await expect(r2.restoreDeleted(A, 'x')).rejects.toMatchObject({ code: 'DELETE_NOT_ALLOWED' })
  })
})

// Consolidated accounts (carehub_20270320, CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md).
describe('accountPaymentRepository', () => {
  it('reads customer accounts; before the migration, not available', async () => {
    const ok = vi.fn(async () => [{ account_key: 'client:1' }])
    expect(await createAccountPaymentRepository(ok).getReceivableAccounts('biz')).toEqual({ available: true, rows: [{ account_key: 'client:1' }] })
    expect(ok.mock.calls[0][0]).toBe('rpc/get_receivable_accounts')
    expect(JSON.parse(ok.mock.calls[0][1].body)).toEqual({ p_business_id: 'biz' })
    const missing = vi.fn(async () => { throw new Error('Could not find the function public.get_receivable_accounts') })
    expect(await createAccountPaymentRepository(missing).getReceivableAccounts('biz')).toEqual({ available: false, rows: [] })
    const denied = vi.fn(async () => { throw new Error('permission denied') })
    await expect(createAccountPaymentRepository(denied).getReceivableAccounts('biz')).rejects.toThrow('permission denied')
  })

  it('reads one account by its key', async () => {
    const request = vi.fn(async () => ({ transactions: [{ id: 't' }], payments: [] }))
    expect(await createAccountPaymentRepository(request).getReceivableActivity('biz', 'client:1')).toEqual({ transactions: [{ id: 't' }], payments: [] })
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ p_business_id: 'biz', p_account_key: 'client:1' })
  })

  it('records one payment over chosen transactions with its request key', async () => {
    const request = vi.fn(async () => ({ payment_id: 'ap1', amount: 1500, allocations: [], replayed: false }))
    const r = await createAccountPaymentRepository(request).recordAccountPayment('biz', {
      direction: 'receivable', partyKey: 'client:1', allocations: [{ id: 'd1', amount: 1500 }], method: 'Cash', paidOn: '2026-03-10', reference: 'TRF-1', note: null, requestKey: 'acct-recv:abc12345',
    })
    expect(r.payment_id).toBe('ap1')
    const [path, opts] = request.mock.calls[0]
    expect(path).toBe('rpc/record_account_payment')
    expect(JSON.parse(opts.body)).toEqual({
      p_business_id: 'biz', p_direction: 'receivable', p_party_key: 'client:1', p_allocations: [{ id: 'd1', amount: 1500 }],
      p_method: 'Cash', p_paid_on: '2026-03-10', p_reference: 'TRF-1', p_note: null, p_request_key: 'acct-recv:abc12345',
    })
  })

  it('a refusal is not hidden', async () => {
    const request = vi.fn(async () => { throw new Error('Supabase error (400): The amount for a transaction is more than its balance.') })
    await expect(createAccountPaymentRepository(request).recordAccountPayment('biz', { direction: 'payable', partyKey: 'emzor', allocations: [], method: 'Transfer', requestKey: 'k-123456' }))
      .rejects.toThrow('more than its balance')
  })
})
