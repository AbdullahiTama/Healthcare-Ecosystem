// Staff › Notifications (owner review 2026-12-01, item 3): the Owner, or a role that manages staff, chooses which
// categories of business notifications each staff member sees. The database enforces it (carehub_20270225).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const repo = vi.hoisted(() => ({ getAll: vi.fn(), getRoles: vi.fn(async () => []), getPendingClaims: vi.fn(async () => []) }))
const notif = vi.hoisted(() => ({ getAccess: vi.fn(), setAccess: vi.fn() }))
const authState = vi.hoisted(() => ({ auth: {} }))
vi.mock('./repositories', () => ({ staffRepository: repo, staffActivityRepository: { get: vi.fn(async () => []) }, ACTIVITY_LIMIT: 1000 }))
vi.mock('../notifications/repositories', () => ({ notificationRepository: notif }))
vi.mock('../../providers/AuthProvider', () => ({ useAuth: () => authState }))

import Staff from './Staff.jsx'
import { fakeHrRepository } from '../../test/fakeHr'

const BRAND = { id: 'biz-1', name: 'Pharm Tama', business_type: 'pharmacy' }
let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const button = (label) => [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label || b.textContent.trim() === label)
const checkbox = (text) => [...document.querySelectorAll('[role="dialog"] label')].find((l) => l.textContent.startsWith(text)).querySelector('input')
async function mount(role = 'Owner', perms = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<QueryClientProvider client={qc}><Staff brand={BRAND} role={role} perms={perms} hr={fakeHrRepository()} /></QueryClientProvider>) })
  await settle()
}

beforeEach(() => {
  authState.auth = {}
  repo.getAll.mockReset().mockResolvedValue([
    { id: 's1', full_name: 'Ada Cashier', email: 'ada@x.com', role: 'Cashier', status: 'active' },
    { id: 's2', full_name: 'Bisi HR', email: 'bisi@x.com', role: 'HR', status: 'active' },
  ])
  notif.getAccess.mockReset().mockResolvedValue({ available: true, byStaff: { s1: ['inventory'] } })
  notif.setAccess.mockReset().mockImplementation(async (_id, cats) => [...cats].sort())
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = '' })

describe('Staff › Notifications', () => {
  it('each card says what the staff member sees', async () => {
    await mount()
    expect(document.body.textContent).toContain('Business notifications: Inventory & Expiry')
    expect(document.body.textContent).toContain('Personal notifications only')
  })

  it('the Owner grants categories; the card and the saved value follow', async () => {
    await mount()
    await act(async () => button('Notifications for Ada Cashier').click())
    expect(checkbox('Inventory & Expiry').checked).toBe(true)
    expect(checkbox('Orders & Payments').checked).toBe(false)
    await act(async () => checkbox('Orders & Payments').click())
    await act(async () => button('Save').click())
    await settle()
    expect(notif.setAccess).toHaveBeenCalledWith('s1', ['inventory', 'orders'])
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.body.textContent).toContain('Business notifications: Inventory & Expiry, Orders & Payments')
    expect(document.body.textContent).toContain('Notification access saved for Ada Cashier.')
  })

  it('"All business notifications" selects every category, and clearing it leaves personal only', async () => {
    await mount()
    await act(async () => button('Notifications for Bisi HR').click())
    await act(async () => checkbox('All business notifications').click())
    expect(document.querySelector('[role="dialog"]').textContent).toContain('6 of 6 categories')
    await act(async () => checkbox('All business notifications').click())
    expect(document.querySelector('[role="dialog"]').textContent).toContain('personal ones only')
  })

  it('a refusal from the database is shown in the dialog, which stays open', async () => {
    notif.setAccess.mockRejectedValueOnce(new Error('Only the business owner can change the notification access of a staff member who manages staff.'))
    await mount('Manager', { canManageStaff: true })
    await act(async () => button('Notifications for Bisi HR').click())
    await act(async () => button('Save').click())
    await settle()
    expect(document.querySelector('[role="dialog"] [role="alert"]').textContent).toContain('Only the business owner')
  })

  it('a role that manages staff sees the control but not the Owner-only actions; never for themselves', async () => {
    authState.auth = { staff: { id: 's2' } }
    await mount('Manager', { canManageStaff: true })
    expect(button('Notifications for Ada Cashier')).toBeDefined()
    expect(button('Notifications for Bisi HR')).toBeUndefined()
    expect(button('Remove')).toBeUndefined()
  })

  it('staff without the permission see no control and nothing is read', async () => {
    await mount('Cashier', {})
    expect(button('Notifications for Ada Cashier')).toBeUndefined()
    expect(notif.getAccess).not.toHaveBeenCalled()
  })

  it('before the database update the control waits and says why', async () => {
    notif.getAccess.mockResolvedValue({ available: false, byStaff: {} })
    await mount()
    expect(button('Notifications for Ada Cashier').disabled).toBe(true)
    expect(document.body.textContent).toContain('becomes available once the latest database update is applied')
  })

  it('a failed load says so with a retry', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    notif.getAccess.mockRejectedValueOnce(new Error('offline'))
    await mount()
    expect(document.body.textContent).toContain('Could not load who sees which notifications.')
    await act(async () => button('Try again').click())
    await settle()
    expect(document.body.textContent).toContain('Business notifications: Inventory & Expiry')
    err.mockRestore()
  })
})
