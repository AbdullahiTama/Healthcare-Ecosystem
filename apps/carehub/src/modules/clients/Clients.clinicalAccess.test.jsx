// Clients at a pharmacy (CODE_AUDIT A106): a client's consultation history and "New Consultation" are shown to the owner
// and roles whose menu has Clinical Care, as the database allows (pharmacy_clinical_access); a cashier sees the rest of
// the history. Other business types are unchanged.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const repo = vi.hoisted(() => ({
  getAll: vi.fn(), create: vi.fn(), createMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), restoreDeleted: vi.fn(), getDeletions: vi.fn(),
  getSales: vi.fn(async () => []), getAppointments: vi.fn(async () => []), getDebts: vi.fn(async () => []), getConsultations: vi.fn(async () => []),
}))
const dup = vi.hoisted(() => ({ isDuplicateError: (e) => /duplicate key/.test(e?.message || '') }))
vi.mock('./repositories', () => ({ clientRepository: repo, isDuplicateError: dup.isDuplicateError }))
vi.mock('../../lib/dbErrors', async (orig) => ({ ...(await orig()), isDuplicateError: dup.isDuplicateError }))
vi.mock('../debts/repositories', () => ({ debtRepository: { getOpen: vi.fn(async () => []) } }))
vi.mock('../../services/supabase', () => ({ sbFetch: vi.fn(), sbFetchWithCount: vi.fn(), sbUpload: vi.fn() }))
vi.mock('../../lib/authClient', () => ({ authClient: { auth: { getSession: vi.fn() } } }))
vi.mock('../../lib/utils', async (orig) => ({ ...(await orig()), todayDate: () => '2026-11-16' }))

import Clients from './Clients.jsx'

let db
let host, root, qc
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const btn = (pred, scope = document) => [...scope.querySelectorAll('button')].find(pred)
const click = async (el) => { await act(async () => { el.click() }); await flush(); await flush() }
const type = async (el, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
  await act(async () => { el.dispatchEvent(new Event('input', { bubbles: true })) })
  await flush()
}
const dialog = () => document.querySelector('[role="dialog"]')
const text = () => document.body.textContent
const openProfile = async (name) => click([...document.querySelectorAll('div')].reverse().find((d) => d.textContent === name))


async function mount(brandType, role, perms) {
  await act(async () => { root.render(<QueryClientProvider client={qc}><MemoryRouter><Clients brand={{ id: 'b1', business_type: brandType }} role={role} perms={perms} /></MemoryRouter></QueryClientProvider>) })
  await flush(); await flush()
  await openProfile('Ada Obi')
}
const tabs = () => [...dialog().querySelectorAll('button[aria-pressed]')].map((b) => b.textContent.trim())
const hasNewConsultation = () => !!btn((b) => b.textContent.includes('New Consultation'), dialog())

beforeEach(async () => {
  vi.clearAllMocks()
  repo.getAll.mockImplementation(async () => [{ id: 'c1', full_name: 'Ada Obi', phone: '0801', total_spend: 0, visit_count: 0, created_at: '2026-10-01' }])
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); qc.clear(); document.body.innerHTML = '' })

describe('Clients: clinical history at a pharmacy', () => {
  it('a cashier (no Clinical Care in the menu) sees the history without consultations and cannot start one', async () => {
    await mount('pharmacy', 'Cashier', { nav: ['dashboard', 'pos', 'clients'] })
    expect(tabs()).toEqual(['Timeline', 'Sales', 'Appointments', 'Debts'])
    expect(hasNewConsultation()).toBe(false)
  })

  it('a role with Clinical Care in its menu sees consultations and can start one', async () => {
    await mount('pharmacy', 'Pharmacy Technician', { nav: ['dashboard', 'clients', 'consultation'] })
    expect(tabs()).toContain('Consultations')
    expect(hasNewConsultation()).toBe(true)
  })

  it('the owner always does', async () => {
    await mount('pharmacy', 'Owner', {})
    expect(tabs()).toContain('Consultations')
    expect(hasNewConsultation()).toBe(true)
  })

  it('another business type is unchanged: a skincare receptionist still sees consultations', async () => {
    await mount('skincare', 'Receptionist', { nav: ['dashboard', 'clients'] })
    expect(tabs()).toContain('Consultations')
  })
})
