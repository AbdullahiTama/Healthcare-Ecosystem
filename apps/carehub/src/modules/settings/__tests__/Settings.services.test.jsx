// Services in Settings: before CareFind's care fields exist the form saves the old row; once the catalogue exists it
// also records the catalogue service, the provider's availability statement and the price shape. A blank price is
// never shown as "Free" (bookings use the consultation fee).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  services: [],
  catalogue: null,
  createService: vi.fn(async () => [{}]),
  updateService: vi.fn(async () => null),
}))
vi.mock('../repositories', () => ({
  settingsRepository: new Proxy({}, {
    get: (_t, key) => {
      if (key === 'getServices') return async () => h.services
      if (key === 'getServiceCatalogue') return async () => h.catalogue
      if (key === 'createService') return h.createService
      if (key === 'updateService') return h.updateService
      return async () => (key === 'get' ? {} : [])
    },
  }),
}))
vi.mock('../BillingHistory', () => ({ default: () => null }))
vi.mock('../../representatives/OperatingModelSettings', () => ({ default: () => null }))
vi.mock('../../../providers/AuthProvider', () => ({ useAuth: () => ({ auth: { brand: BRAND }, setAuth: vi.fn() }) }))

import Settings from '../Settings'

const BRAND = { id: 'b1', name: 'Ada Clinic', business_type: 'clinic', show_prices: true, visible_on_carefind: true }

let host, root
beforeEach(() => {
  h.createService.mockClear(); h.updateService.mockClear()
  h.services = []; h.catalogue = null
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const button = (re) => [...host.querySelectorAll('button')].find((b) => re.test(b.textContent.trim()))
const field = (labelText) => {
  const label = [...host.querySelectorAll('label')].find((l) => l.textContent.replace(/\*/g, '').trim() === labelText)
  return label && document.getElementById(label.htmlFor)
}
function type(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}
async function open() {
  await act(async () => { root.render(<MemoryRouter><Settings brand={BRAND} role="Owner" perms={{}} /></MemoryRouter>) })
  await settle()
}

describe('Settings: services', () => {
  it('lists a blank price as "contact you", not "Free"', async () => {
    h.services = [{ id: 's1', name: 'Consultation', price_kobo: null, is_active: true }]
    await open()
    expect(host.textContent).toContain('Patients contact you for the price')
    expect(host.textContent).not.toMatch(/\bFree\b/)
  })

  it('saves the old row while the care fields do not exist', async () => {
    await open()
    await act(async () => { button(/^\+ Add Service$/).click() })
    expect(field('Which service is this? (for CareFind search)')).toBeFalsy()
    await act(async () => { type(field('Service name'), 'Consultation'); type(field('Price (₦)'), '5000') })
    await act(async () => { button(/^Add Service$/).click() })
    await settle()
    expect(h.createService).toHaveBeenCalledWith('b1', { name: 'Consultation', description: null, duration_minutes: null, is_active: true, price_kobo: 500000 })
  })

  it('records the catalogue service, availability and price shape once they exist', async () => {
    h.catalogue = [{ id: 'cat-us', slug: 'ultrasound', name: 'Ultrasound scan' }]
    await open()
    await act(async () => { button(/^\+ Add Service$/).click() })
    await act(async () => {
      type(field('Service name'), 'Obstetric scan')
      type(field('Which service is this? (for CareFind search)'), 'cat-us')
      type(field('Is it available now?'), 'provider_confirmed')
      type(field('How to show the price'), 'range')
    })
    await act(async () => { type(field('Lowest price (₦)'), '8000'); type(field('Highest price (₦)'), '15000') })
    await act(async () => { button(/^Add Service$/).click() })
    await settle()
    expect(h.createService).toHaveBeenCalledWith('b1', expect.objectContaining({
      name: 'Obstetric scan', catalogue_service_id: 'cat-us', availability_status: 'provider_confirmed',
      price_type: 'range', price_min_kobo: 800000, price_max_kobo: 1500000, price_kobo: null,
    }))
  })

  it('does not save a range without both ends', async () => {
    h.catalogue = []
    await open()
    await act(async () => { button(/^\+ Add Service$/).click() })
    await act(async () => { type(field('Service name'), 'Scan'); type(field('How to show the price'), 'range') })
    await act(async () => { type(field('Lowest price (₦)'), '8000') })
    await act(async () => { button(/^Add Service$/).click() })
    await settle()
    expect(h.createService).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Enter the lowest and highest price.')
  })
})
