import { describe, it, expect } from 'vitest'
import { createAppointmentRepository, appointmentRepository } from './index.js'
import { createInMemoryClient } from '../../../test/inMemoryClient.js'

const A = 'biz-A'
const B = 'biz-B'

function seeded() {
  const client = createInMemoryClient({
    appointments: [
      { id: '1', business_id: A, client_name: 'Ada', date: '2026-08-10', time: '09:00', status: 'pending', source: 'carehub' },
      { id: '2', business_id: A, client_name: 'Bola', date: '2026-08-11', time: '14:30', status: 'confirmed', source: 'carefind' },
      { id: '9', business_id: B, client_name: 'Other tenant', date: '2026-08-10', time: '10:00', status: 'pending', source: 'carehub' },
    ],
  })
  return { client, repo: createAppointmentRepository(client) }
}

describe('appointmentRepository', () => {
  it('getAll returns only the calling tenant', async () => {
    const { repo } = seeded()
    const rows = await repo.getAll(A)
    expect(rows.map((r) => r.id).sort()).toEqual(['1', '2'])
    expect(rows.some((r) => r.business_id === B)).toBe(false)
  })

  // The table is written by both apps — CareFind books in with source
  // 'carefind' — so the repository must not filter those out.
  it('getAll includes appointments booked from CareFind', async () => {
    const { repo } = seeded()
    const rows = await repo.getAll(A)
    expect(rows.map((r) => r.source).sort()).toEqual(['carefind', 'carehub'])
  })

  it('create injects business_id', async () => {
    const { repo, client } = seeded()
    await repo.create(A, { client_name: 'Chidi', date: '2026-09-01', time: '11:00', status: 'pending' })
    const created = client.rows('appointments').find((r) => r.client_name === 'Chidi')
    expect(created.business_id).toBe(A)
  })

  it('update scopes by id and business', async () => {
    const { repo, client } = seeded()
    await repo.update('1', A, { status: 'confirmed' })
    expect(client.rows('appointments').find((r) => r.id === '1').status).toBe('confirmed')
  })

  it('update leaves siblings in the same business untouched', async () => {
    const { repo, client } = seeded()
    await repo.update('1', A, { status: 'cancelled' })
    expect(client.rows('appointments').find((r) => r.id === '2').status).toBe('confirmed')
  })

  it('update never crosses the tenant boundary', async () => {
    const { repo, client } = seeded()
    await repo.update('9', A, { status: 'cancelled' })
    expect(client.rows('appointments').find((r) => r.id === '9').status).toBe('pending')
  })

  it('delete scopes by id and business', async () => {
    const { repo, client } = seeded()
    await repo.delete('1', A)
    expect(client.rows('appointments').map((r) => r.id)).not.toContain('1')
  })

  // Destructive and irreversible — the page calls this "cannot be undone" —
  // so the tenant filter matters more here than anywhere else in the aggregate.
  it('delete never crosses the tenant boundary', async () => {
    const { repo, client } = seeded()
    await repo.delete('9', A)
    expect(client.rows('appointments').map((r) => r.id)).toContain('9')
  })

  it('create passes through concern and payment fields', async () => {
    const { repo, client } = seeded()
    await repo.create(A, { client_name: 'Dami', date: '2026-09-01', time: '11:00', status: 'pending', concern: 'Skin rash', payment_status: 'unpaid', fee_amount: 50000 })
    const created = client.rows('appointments').find((r) => r.client_name === 'Dami')
    expect(created.concern).toBe('Skin rash')
    expect(created.payment_status).toBe('unpaid')
    expect(created.fee_amount).toBe(50000)
  })

  // CODE_AUDIT A108: the four step functions answer with a word and never fall back to a direct PATCH (the old fallbacks
  // wrote columns that did not exist and would have skipped every check in the functions).
  const recorder = (answer) => {
    const calls = []
    const client = async (path, options) => {
      calls.push({ path, method: options?.method, body: options?.body ? JSON.parse(options.body) : null })
      if (answer instanceof Error) throw answer
      return answer
    }
    return { calls, repo: createAppointmentRepository(client) }
  }

  it.each([
    ['confirm', 'rpc/confirm_appointment', { p_appointment_id: '1' }],
    ['complete', 'rpc/complete_appointment_and_release', { p_appointment_id: '1' }],
  ])('%s calls its function once and returns its word', async (method, path, body) => {
    const { calls, repo } = recorder('ok')
    expect(await repo[method]('1', A)).toBe('ok')
    expect(calls).toEqual([{ path, method: 'POST', body }])
  })

  it('returns the refusal word as is (scalar or wrapped in an array)', async () => {
    expect(await recorder('not_pending').repo.confirm('1', A)).toBe('not_pending')
    expect(await recorder(['not_confirmed']).repo.complete('1', A)).toBe('not_confirmed')
    expect(await recorder(null).repo.complete('1', A)).toBe('unknown')
  })

  it.each(['confirm', 'complete', 'confirmPos', 'confirmTransfer'])('%s never falls back to a PATCH when the function fails', async (method) => {
    const { calls, repo } = recorder(new Error('function does not exist'))
    await expect(repo[method]('1', A, null)).rejects.toThrow('function does not exist')
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('POST')
    expect(calls[0].path).toMatch(/^rpc\//)
  })

  it('confirmPos and confirmTransfer pass the reference / proof', async () => {
    const pos = recorder('ok'); await pos.repo.confirmPos('1', A, '4821')
    expect(pos.calls[0]).toEqual({ path: 'rpc/confirm_pos_payment', method: 'POST', body: { p_appointment_id: '1', p_pos_reference: '4821' } })
    const tr = recorder('ok'); await tr.repo.confirmTransfer('1', A, null)
    expect(tr.calls[0]).toEqual({ path: 'rpc/confirm_transfer_payment', method: 'POST', body: { p_appointment_id: '1', p_proof_url: null } })
  })

  it('create stores service_id and timeslot_id for spec compliance', async () => {
    const { repo, client } = seeded()
    await repo.create(A, { client_name: 'SrvTest', date: '2026-09-01', time: '11:00', status: 'pending', service_id: 'svc1', timeslot_id: 'slot1', fee_amount: 25000 })
    const created = client.rows('appointments').find((r) => r.client_name === 'SrvTest')
    expect(created.service_id).toBe('svc1')
    expect(created.timeslot_id).toBe('slot1')
    expect(created.fee_amount).toBe(25000)
  })

  it('exports a default appointmentRepository instance', () => {
    for (const m of ['getAll', 'create', 'update', 'delete', 'confirm', 'complete', 'confirmPos', 'confirmTransfer']) {
      expect(typeof appointmentRepository[m]).toBe('function')
    }
  })
})

describe('appointmentRepository.getAll paging', () => {
  it('returns every appointment past the 1000-row server cap, newest included', async () => {
    const rows = Array.from({ length: 1150 }, (_, i) => ({ id: 'a' + String(i).padStart(4, '0'), business_id: A, date: '2026-' + (i < 1000 ? '01' : '12') + '-15' }))
    const repo = createAppointmentRepository(createInMemoryClient({ appointments: rows }))
    const all = await repo.getAll(A)
    expect(all).toHaveLength(1150)
    expect(all.some((a) => a.date.startsWith('2026-12'))).toBe(true)
  })
})
