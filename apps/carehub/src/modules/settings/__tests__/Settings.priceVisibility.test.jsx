// "Show product prices on CareFind" (docs/architecture/CareFind-Price-Visibility.md): the saved setting is put on the
// signed-in business at once, in memory and in the stored session, so the page reads it back without a sign-in.
// Before, the business kept its old value: Settings opened again showed the old setting, and saving reverted it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  saveBusinessProfile: vi.fn(async (_id, form) => ({ show_prices: form.show_prices, name: form.name })),
  setAuth: vi.fn(),
  auth: null,
}))
vi.mock('../repositories', () => ({
  settingsRepository: new Proxy({ saveBusinessProfile: h.saveBusinessProfile }, {
    get: (target, key) => target[key] ?? (async () => (key === 'get' ? {} : [])),
  }),
}))
vi.mock('../BillingHistory', () => ({ default: () => null }))
vi.mock('../../representatives/OperatingModelSettings', () => ({ default: () => null }))
vi.mock('../../../providers/AuthProvider', () => ({ useAuth: () => ({ auth: h.auth, setAuth: h.setAuth }) }))

import Settings from '../Settings'

const BRAND = { id: 'b1', name: 'Ada Pharmacy', business_type: 'pharmacy', show_prices: true, visible_on_carefind: true }

let host, root
beforeEach(() => {
  h.saveBusinessProfile.mockClear(); h.setAuth.mockClear(); localStorage.clear()
  h.auth = { user: { email: 'owner@ada.ng' }, brand: BRAND }
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const button = (re) => [...host.querySelectorAll('button')].find((b) => re.test(b.textContent.trim()))
// The toggle's control sits in the row whose label is the given text.
function toggleFor(label) {
  const text = [...host.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent.trim() === label)
  let row = text
  while (row && !row.querySelector('button, input[type="checkbox"], [role="switch"]')) row = row.parentElement
  return row.querySelector('[role="switch"], input[type="checkbox"], button')
}

describe('Settings: price visibility', () => {
  it('saves the setting and puts it on the signed-in business, in memory and in the stored session', async () => {
    await act(async () => { root.render(<MemoryRouter><Settings brand={BRAND} role="Owner" perms={{}} /></MemoryRouter>) })
    await settle()

    await act(async () => { toggleFor('Show product prices on CareFind').click() })
    await act(async () => { button(/^Save Business Details$/).click() })
    await settle()

    expect(h.saveBusinessProfile).toHaveBeenCalledTimes(1)
    expect(h.saveBusinessProfile.mock.calls[0][1].show_prices).toBe(false)
    expect(h.setAuth).toHaveBeenCalledTimes(1)
    expect(h.setAuth.mock.calls[0][0].brand).toMatchObject({ id: 'b1', name: 'Ada Pharmacy', show_prices: false })
    expect(JSON.parse(localStorage.getItem('carehub_auth')).brand.show_prices).toBe(false)
  })
})
