// Staff notification permissions (owner review 2026-12-01, item 3): the repository reads through the database's
// my_notifications / mark_notifications_read, and falls back to the earlier direct reads until carehub_20270221 is
// applied, so nobody sees more (or less) than before in the meantime.
import { describe, it, expect, vi } from 'vitest'
import { createNotificationRepository } from './index'

const missingFn = () => Object.assign(new Error('Could not find the function public.my_notifications(p_business_id, p_limit) in the schema cache'), {})
const recorder = (impl) => { const calls = []; const request = vi.fn(async (path, opts) => { calls.push({ path, opts }); return impl(path, opts) }); return { calls, request } }

describe('getMine', () => {
  it('reads my_notifications for the business', async () => {
    const { calls, request } = recorder(() => [{ id: 'n1', scope: 'business' }])
    const rows = await createNotificationRepository(request).getMine('B1', 'S1')
    expect(rows).toEqual([{ id: 'n1', scope: 'business' }])
    expect(calls[0].path).toBe('rpc/my_notifications?p_business_id=B1&p_limit=50')
  })

  it('before the migration: a staff member reads their own rows, the owner the business rows', async () => {
    const { calls, request } = recorder((path) => { if (path.startsWith('rpc/')) throw missingFn(); return [{ id: 'x' }] })
    const repo = createNotificationRepository(request)
    expect(await repo.getMine('B1', 'S1')).toEqual([{ id: 'x', scope: 'personal' }])
    expect(calls[1].path).toContain('staff_id=eq.S1')
    await repo.getMine('B1', null)
    expect(calls[3].path).toContain('is_owner=eq.true')
  })

  it('any other failure is reported, not hidden behind the fallback', async () => {
    const { request } = recorder(() => { throw new Error('network down') })
    await expect(createNotificationRepository(request).getMine('B1', 'S1')).rejects.toThrow('network down')
  })
})

describe('marking read', () => {
  it('one notification, for the caller only', async () => {
    const { calls, request } = recorder(() => 1)
    await createNotificationRepository(request).markRead('n1', 'B1')
    expect(calls[0].path).toBe('rpc/mark_notifications_read')
    expect(JSON.parse(calls[0].opts.body)).toEqual({ p_business_id: 'B1', p_ids: ['n1'] })
  })

  it('all of them', async () => {
    const { calls, request } = recorder(() => 3)
    await createNotificationRepository(request).markAllRead('B1', 'S1')
    expect(JSON.parse(calls[0].opts.body)).toEqual({ p_business_id: 'B1', p_ids: null })
  })

  it('before the migration: the earlier PATCH', async () => {
    const { calls, request } = recorder((path) => { if (path.startsWith('rpc/')) throw missingFn(); return null })
    const repo = createNotificationRepository(request)
    await repo.markRead('n1', 'B1')
    expect(calls[1]).toMatchObject({ path: 'staff_notifications?id=eq.n1', opts: { method: 'PATCH' } })
    await repo.markAllRead('B1', 'S1')
    expect(calls[3].path).toBe('staff_notifications?business_id=eq.B1&staff_id=eq.S1&read_at=is.null')
  })
})

describe('notification access', () => {
  it('reads every grant the caller may see, keyed by staff member', async () => {
    const { calls, request } = recorder(() => [{ staff_id: 'S1', categories: ['inventory'] }, { staff_id: 'S2', categories: [] }])
    expect(await createNotificationRepository(request).getAccess('B1')).toEqual({ available: true, byStaff: { S1: ['inventory'], S2: [] } })
    expect(calls[0].path).toBe('staff_notification_access?business_id=eq.B1&select=staff_id,categories,updated_at,updated_by')
  })

  it('is unavailable (not an error) until the migration is applied', async () => {
    const { request } = recorder(() => { throw new Error('Could not find the table \'public.staff_notification_access\' in the schema cache') })
    expect(await createNotificationRepository(request).getAccess('B1')).toEqual({ available: false, byStaff: {} })
  })

  it('saves through set_staff_notification_access and returns what was saved', async () => {
    const { calls, request } = recorder(() => ({ staff_id: 'S1', categories: ['inventory', 'orders'] }))
    expect(await createNotificationRepository(request).setAccess('S1', ['orders', 'inventory'])).toEqual(['inventory', 'orders'])
    expect(calls[0].path).toBe('rpc/set_staff_notification_access')
    expect(JSON.parse(calls[0].opts.body)).toEqual({ p_staff_id: 'S1', p_categories: ['orders', 'inventory'] })
  })

  it('a refusal from the database reaches the caller', async () => {
    const { request } = recorder(() => { throw new Error('You cannot change your own notification access. Ask the business owner.') })
    await expect(createNotificationRepository(request).setAccess('S1', [])).rejects.toThrow('your own')
  })
})
