import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import NotificationBell from '../NotificationBell'

// Issue #4: the bell gained category tabs and an honest mark-as-read flow.
// These tests pin the two behaviors the field report hinged on: tapping an
// item marks it read (badge decrements, server PATCH issued) and a FAILED
// patch reverts the optimistic state instead of silently losing the unread.

// The feed is the repository's own reading of a database without carehub_20270458 unless a test stubs getFeed.
import { notificationRepository } from '../../../modules/notifications/repositories'
vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(async (path) => { throw new Error('Could not find the function public.' + path + ' in the schema cache') }) }))
vi.mock('../../../lib/realtime', () => ({ watchTable: vi.fn(() => () => {}) }))
const navigate = vi.fn()
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }))

const NOW = new Date().toISOString()
const ROWS = [
  { id: 'n1', kind: 'low_stock', title: 'Low stock alert', body: 'Paracetamol is running low', link: 'inventory', read_at: null, created_at: NOW, staff_id: 'staff-1' },
  { id: 'n2', kind: 'booking_created', title: 'New booking', body: 'Chinedu booked a consultation', link: 'appointments', read_at: null, created_at: NOW, staff_id: 'staff-1' },
]

describe('NotificationBell', () => {
  let host
  let root

  beforeEach(() => {
    localStorage.setItem('carehub_auth', JSON.stringify({ staff: { id: 'staff-1' } }))
    vi.restoreAllMocks()
    vi.spyOn(notificationRepository, 'getMine').mockResolvedValue(ROWS.map(r => ({ ...r })))
    vi.spyOn(notificationRepository, 'markRead').mockResolvedValue({})
    navigate.mockReset()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    localStorage.removeItem('carehub_auth')
  })

  async function renderBell() {
    await act(async () => { root.render(<NotificationBell brand={{ id: 'b1' }} />) })
    await act(async () => {})
  }

  const bellButton = () => host.querySelector('button')
  const buttonByText = (text) => [...host.querySelectorAll('button')].find(b => b.textContent.includes(text))

  it('shows the unread badge and decrements it when an item is tapped', async () => {
    await renderBell()
    expect(bellButton().textContent).toContain('2')

    await act(async () => { bellButton().click() })
    const item = buttonByText('Low stock alert')
    expect(item).toBeDefined()

    await act(async () => { item.click() })
    await act(async () => {})
    expect(notificationRepository.markRead).toHaveBeenCalledWith('n1', 'b1')
    expect(navigate).toHaveBeenCalledWith('/dashboard/inventory')
    // Panel closed after tap; badge reflects one remaining unread.
    expect(bellButton().textContent).toContain('1')
    expect(bellButton().textContent).not.toContain('2')
  })

  it('opens a shop order notification on that order (its link is a full path, not a section name)', async () => {
    notificationRepository.getMine.mockResolvedValue([
      { id: 'n3', kind: 'shop_order_status', title: 'Order CF-1 → paid', body: 'Status changed', link: '/dashboard/ecommerce/orders/o1', read_at: null, created_at: NOW, staff_id: null },
    ])
    await renderBell()
    await act(async () => { bellButton().click() })
    await act(async () => { buttonByText('Order CF-1').click() })
    await act(async () => {})
    expect(navigate).toHaveBeenCalledWith('/dashboard/ecommerce/orders/o1')
  })

  it('reverts the optimistic read state when the PATCH fails', async () => {
    notificationRepository.markRead.mockRejectedValueOnce(new Error('network down'))
    await renderBell()

    await act(async () => { bellButton().click() })
    await act(async () => { buttonByText('New booking').click() })
    await act(async () => {})

    // n2 went optimistically read, then came back: nothing changed net —
    // both items are unread again and the failure is surfaced.
    expect(bellButton().textContent).toContain('2')
    expect(host.textContent).toContain('Could not mark as read')
  })

  it('counts per-category unread badges and filters the list by tab', async () => {
    await renderBell()
    await act(async () => { bellButton().click() })

    const inventoryTab = buttonByText('Inventory')
    const appointmentsTab = buttonByText('Appointments')
    expect(inventoryTab.textContent).toContain('1')
    expect(appointmentsTab.textContent).toContain('1')

    await act(async () => { inventoryTab.click() })
    expect(buttonByText('Low stock alert')).toBeDefined()
    expect(buttonByText('New booking')).toBeUndefined()
  })

  // Owner review 2026-12-01, item 3: staff see business notifications only when the owner granted the category.
  it('tags a business notification shared with a staff member, not their personal ones', async () => {
    notificationRepository.getMine.mockResolvedValue([
      { ...ROWS[0], id: 'b1n', staff_id: null, is_owner: true, scope: 'business', title: '3 products running low' },
      { ...ROWS[1], scope: 'personal' },
    ])
    await renderBell()
    await act(async () => { bellButton().click() })
    expect(buttonByText('3 products running low').textContent).toContain('Business')
    expect(buttonByText('New booking').textContent).not.toContain('Business')
  })

  it('offers the Orders & Payments and Safety Reports tabs', async () => {
    await renderBell()
    await act(async () => { bellButton().click() })
    expect(buttonByText('Orders & Payments')).toBeDefined()
    expect(buttonByText('Safety Reports')).toBeDefined()
  })

  it('a failed load says so with a retry instead of "Nothing yet"', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    notificationRepository.getMine.mockRejectedValueOnce(new Error('offline'))
    await renderBell()
    await act(async () => { bellButton().click() })
    expect(host.textContent).toContain("We couldn't load your notifications.")
    expect(host.textContent).not.toContain('Nothing yet')
    await act(async () => { buttonByText('Try again').click() })
    await act(async () => {})
    expect(buttonByText('Low stock alert')).toBeDefined()
    err.mockRestore()
  })

  it('a business notification arriving live for a staff member re-reads the list (the database decides)', async () => {
    const { watchTable } = await import('../../../lib/realtime')
    await renderBell()
    const onRow = watchTable.mock.calls.at(-1)[2]
    notificationRepository.getMine.mockClear()
    await act(async () => { onRow({ id: 'new', is_owner: true, staff_id: null, kind: 'shop_order_paid', title: 'Order paid' }) })
    expect(notificationRepository.getMine).toHaveBeenCalledTimes(1)
  })

  // Faizal Pharmacy feedback, feature 8.
  it('Inventory and Expiring Products are separate lists with their own count and read state', async () => {
    const feeds = {
      inventory: [{ id: 'i', kind: 'low_stock', category: 'inventory', title: '2 products running low', body: 'Amoxil', read_at: null, created_at: NOW }],
      expiry: [{ id: 'e', kind: 'product_expired', category: 'expiry', title: '1 product has expired', body: 'Old syrup', read_at: null, created_at: NOW }],
    }
    const counts = { inventory: 130, expiry: 1 }
    vi.spyOn(notificationRepository, 'getFeed').mockImplementation(async (b, s, c) => ({ rows: c ? feeds[c] : [...feeds.inventory, ...feeds.expiry], counts: { ...counts }, more: c === 'inventory' }))
    const mark = vi.spyOn(notificationRepository, 'markCategoryRead').mockImplementation(async (b, s, c) => { counts[c] = 0; feeds[c][0].read_at = NOW })
    await renderBell()
    expect(bellButton().textContent).toContain('99+') // 131 unread, not the number on the page
    await act(async () => { bellButton().click() })
    const tab = (t) => [...host.querySelectorAll('[role=tab]')].find(x => x.textContent.startsWith(t))
    await act(async () => { tab('Expiring Products').click() })
    expect(buttonByText('1 product has expired')).toBeDefined(); expect(buttonByText('2 products running low')).toBeUndefined()
    await act(async () => { buttonByText('Mark Expiring Products as read').click() })
    expect(mark).toHaveBeenCalledWith('b1', 'staff-1', 'expiry')
    expect(tab('Expiring Products').textContent).toBe('Expiring Products'); expect(tab('Inventory').textContent).toContain('99+')
    await act(async () => { tab('Inventory').click() })
    expect(buttonByText('1 product has expired')).toBeUndefined(); expect(buttonByText('Show older')).toBeDefined()
    await act(async () => { buttonByText('Show older').click() })
    expect(notificationRepository.getFeed).toHaveBeenLastCalledWith('b1', 'staff-1', 'inventory', 1)
  })
})
