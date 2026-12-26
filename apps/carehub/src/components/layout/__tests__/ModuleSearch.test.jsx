import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { MemoryRouter, useLocation } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const bp = vi.hoisted(() => ({ value: { isMobile: false, isTablet: false } }))
vi.mock('../../../hooks/useBreakpoint', () => ({ useBreakpoint: () => bp.value }))
vi.mock('../../../providers/AuthProvider', () => ({ useAuth: () => ({ auth: {}, logout: vi.fn() }) }))
vi.mock('../NotificationBell', () => ({ default: () => <button>Notifications<span data-testid='badge'>7</span></button> }))
import Sidebar from '../Sidebar'
import { searchModules } from '../ModuleSearch'
import { getNavGroups } from '../../../lib/permissions'

let root, host, path, onClose
function Where() { path = useLocation().pathname; return null }
const mount = async (props = {}) => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); onClose = vi.fn()
  await act(async () => root.render(<MemoryRouter initialEntries={['/dashboard/dashboard']}><Where /><Sidebar brand={{ business_type: 'other', status: 'active' }} role='Owner' mobileOpen onClose={onClose} {...props} /></MemoryRouter>))
}
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); bp.value = { isMobile: false, isTablet: false } })
const opener = () => host.querySelector('[aria-label="Search modules"][aria-expanded="false"]')
const field = () => host.querySelector('input[role="combobox"]')
const click = (el) => act(async () => el.click())
const type = (v) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field(), v); field().dispatchEvent(new Event('input', { bubbles: true })) })
const key = (k) => act(async () => field().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })))
const options = () => [...host.querySelectorAll('[role="option"]')].map((o) => o.textContent)

describe('sidebar module search', () => {
  it('sits beside Notifications, opens focused, and closing puts the sidebar back exactly', async () => {
    await mount()
    const before = host.innerHTML
    expect(host.querySelector('[data-testid="badge"]').textContent).toBe('7')
    expect(field()).toBeNull()
    await click(opener())
    expect(document.activeElement).toBe(field())
    expect(host.querySelector('[data-testid="badge"]').textContent).toBe('7')
    await key('Escape')
    expect(field()).toBeNull()
    expect(host.innerHTML).toBe(before)
    expect(document.activeElement).toBe(opener())
  })

  it('finds a module with its icon and opens it', async () => {
    await mount()
    await click(opener())
    await type('clinical')
    expect(options()).toEqual(['Clinical Care'])
    expect(host.querySelector('[role="option"] svg')).toBeTruthy()
    await key('Enter')
    expect(path).toBe('/dashboard/consultation')
    expect(field()).toBeNull()
  })

  it('clears, and says so when nothing matches', async () => {
    await mount()
    await click(opener())
    await type('zzz')
    expect(options()).toEqual([])
    expect(host.querySelector('[role="status"]').textContent).toMatch(/No module matches/)
    await click(host.querySelector('[aria-label="Clear search"]'))
    expect(field().value).toBe('')
    expect(document.activeElement).toBe(field())
  })

  it('never shows a module the person cannot open', async () => {
    await mount({ role: 'Cashier' })
    await click(opener())
    for (const q of ['clinical', 'staff', 'laboratory', 'warehouse']) { await type(q); expect(options(), q).toEqual([]) }
  })

  it('works from the tablet rail and the mobile drawer, which closes on navigation', async () => {
    bp.value = { isMobile: false, isTablet: true }
    await mount()
    await click(opener()); await type('appoint'); await key('Enter')
    expect(path).toBe('/dashboard/appointments')
    await act(async () => root.unmount()); host.remove()
    bp.value = { isMobile: true, isTablet: false }
    await mount()
    await click(opener()); await type('appoint')
    await click(host.querySelector('[role="option"]'))
    expect(path).toBe('/dashboard/appointments')
    expect(onClose).toHaveBeenCalled()
  })

  it('ranks a name that starts with the text first', () => {
    const groups = getNavGroups('Owner', 'other')
    expect(searchModules(groups, 'st')[0].label.toLowerCase().startsWith('st')).toBe(true)
    expect(searchModules(groups, '  ')).toEqual([])
  })
})
