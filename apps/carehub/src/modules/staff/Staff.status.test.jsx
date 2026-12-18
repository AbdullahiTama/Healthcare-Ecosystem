// Activate / Deactivate a staff member (CODE_AUDIT A109). Incident 2026-12-14: one accidental tap on Deactivate cut a
// pharmacy's staff member off, and Activate then failed with a fixed message that hid the database's reason.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const repo = vi.hoisted(() => ({
  getAll: vi.fn(), getRoles: vi.fn(async () => []), getPendingClaims: vi.fn(async () => []), update: vi.fn(), remove: vi.fn(),
}))
vi.mock('./repositories', () => ({ staffRepository: repo, staffActivityRepository: { get: vi.fn(async () => []) }, ACTIVITY_LIMIT: 1000 }))

import Staff from './Staff.jsx'
import { fakeHrRepository } from '../../test/fakeHr'
import { typeInto, typeConfirmWord, confirmWordInput } from '../../test/confirmWord'

const BRAND = { id: 'biz-1', name: 'Mekron Pharmacy', business_type: 'pharmacy' }
let host, root
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const button = (re, scope = document) => [...scope.querySelectorAll('button')].find((b) => re.test(b.textContent.trim()))
const dialog = () => document.querySelector('[role="dialog"]')
async function mount(role = 'Owner') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<QueryClientProvider client={qc}><Staff brand={BRAND} role={role} perms={{}} hr={fakeHrRepository()} /></QueryClientProvider>) })
  await settle()
}

beforeEach(() => {
  repo.getAll.mockReset().mockResolvedValue([
    { id: 's1', full_name: 'Ada Cashier', email: 'ada@x.com', role: 'Cashier', status: 'active' },
    { id: 's2', full_name: 'Ben Paused', email: 'ben@x.com', role: 'Pharmacist', status: 'inactive' },
  ])
  repo.update.mockReset().mockResolvedValue(null)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.restoreAllMocks() })

describe('Staff ▸ Deactivate', () => {
  it('one tap opens a confirmation that explains the action; nothing changes yet', async () => {
    await mount()
    await act(async () => button(/^Deactivate$/).click())
    expect(repo.update).not.toHaveBeenCalled()
    expect(dialog().textContent).toContain('Deactivate Ada Cashier?')
    expect(dialog().textContent).toContain('loses access to Mekron Pharmacy straight away')
    expect(dialog().textContent).toContain('Their login, role (Cashier) and everything they recorded are kept')
  })

  it('needs DEACTIVATE typed: the button stays off for a tap or a wrong word', async () => {
    await mount()
    await act(async () => button(/^Deactivate$/).click())
    const confirm = () => button(/^Deactivate$/, dialog())
    expect(confirm().disabled).toBe(true)
    await act(async () => confirm().click())
    await act(async () => typeInto(confirmWordInput('DEACTIVATE'), 'yes'))
    await act(async () => confirm().click())
    expect(repo.update).not.toHaveBeenCalled()

    await act(async () => typeConfirmWord('DEACTIVATE'))
    await act(async () => confirm().click())
    await settle()
    expect(repo.update).toHaveBeenCalledTimes(1)
    expect(repo.update).toHaveBeenCalledWith('s1', 'biz-1', { status: 'inactive' })
    expect(document.body.textContent).toContain('Ada Cashier has been deactivated and can no longer sign in.')
    expect(dialog()).toBeNull()
  })

  it('Cancel leaves the staff member active', async () => {
    await mount()
    await act(async () => button(/^Deactivate$/).click())
    await act(async () => button(/^Cancel$/, dialog()).click())
    expect(dialog()).toBeNull()
    expect(repo.update).not.toHaveBeenCalled()
  })
})

describe('Staff ▸ Activate', () => {
  it('is confirmed (no typing: it gives access back) and then activates', async () => {
    await mount()
    await act(async () => button(/^Activate$/).click())
    expect(repo.update).not.toHaveBeenCalled()
    expect(dialog().textContent).toContain('Activate Ben Paused?')
    expect(dialog().textContent).toContain('can sign in to Mekron Pharmacy again with their existing login')
    expect(confirmWordInput('DEACTIVATE')).toBeNull()
    await act(async () => button(/^Activate$/, dialog()).click())
    await settle()
    expect(repo.update).toHaveBeenCalledWith('s2', 'biz-1', { status: 'active' })
    expect(document.body.textContent).toContain('Ben Paused is active again and can sign in.')
  })

  it('shows the database\'s reason when it refuses, not a fixed "Could not update status", and logs it', async () => {
    repo.update.mockRejectedValueOnce(new Error('Supabase error (403): This email is a business owner\'s CareHub login. Each staff member needs their own email address.'))
    await mount()
    await act(async () => button(/^Activate$/).click())
    await act(async () => button(/^Activate$/, dialog()).click())
    await settle()
    expect(document.body.textContent).toContain('This email is a business owner\'s CareHub login.')
    expect(document.body.textContent).not.toContain('Supabase error')
    expect(document.body.textContent).not.toContain('Could not update status')
    expect(console.error).toHaveBeenCalledWith('[staff] status change failed:', expect.objectContaining({ staff: 's2', status: 'active' }))
  })

  it('a failure with no message still says what failed', async () => {
    repo.update.mockRejectedValueOnce(new Error(''))
    await mount()
    await act(async () => button(/^Activate$/).click())
    await act(async () => button(/^Activate$/, dialog()).click())
    await settle()
    expect(document.body.textContent).toContain('Could not activate this staff member. Please try again.')
  })
})

describe('Staff ▸ who sees the buttons', () => {
  it('only the Owner sees Activate / Deactivate', async () => {
    await mount('Cashier')
    expect(button(/^Deactivate$/)).toBeUndefined()
    expect(button(/^Activate$/)).toBeUndefined()
  })
})
