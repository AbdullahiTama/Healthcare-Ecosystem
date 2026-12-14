// Settings: the business location CareFind measures distances from (Part C, item 12; CareFind-Location-and-Distance.md,
// C-e). Only a real pair is saved; "Use my current location" fills it from this device with its accuracy; an empty
// pair says CareFind shows no distance; the old (0, 0) placeholder shows as not set.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  saveBusinessProfile: vi.fn(async (_id, form) => ({ latitude: form.latitude, longitude: form.longitude })),
  getCurrentPosition: vi.fn(),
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
vi.mock('../../business-directory/services/location', () => ({ getCurrentPosition: (...a) => h.getCurrentPosition(...a) }))

import Settings from '../Settings'
import { LOCATION_ERRORS } from '../../../lib/businessLocation'

const BASE = { id: 'b1', name: 'Ada Pharmacy', business_type: 'pharmacy', show_prices: true, visible_on_carefind: true }

let host, root
beforeEach(() => {
  h.saveBusinessProfile.mockClear(); h.getCurrentPosition.mockReset(); h.setAuth.mockClear(); localStorage.clear()
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const button = (re) => [...host.querySelectorAll('button')].find((b) => re.test(b.textContent.trim()))
const input = (label) => {
  const l = [...host.querySelectorAll('label')].find((x) => x.textContent.replace('*', '').trim() === label)
  return document.getElementById(l.getAttribute("for"))
}
const type = async (label, v) => {
  const el = input(label)
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) })
}
async function open(brand) {
  h.auth = { user: { email: 'owner@ada.ng' }, brand }
  await act(async () => { root.render(<MemoryRouter><Settings brand={brand} role="Owner" perms={{}} /></MemoryRouter>) })
  await settle()
}
const save = async () => { await act(async () => { button(/^Save Business Details$/).click() }); await settle() }

describe('Settings: business location', () => {
  it('shows the old (0, 0) placeholder as not set, and says CareFind shows no distance', async () => {
    await open({ ...BASE, lat: 0, lng: 0, latitude: null, longitude: null })
    expect(input('GPS Latitude (optional)').value).toBe('')
    expect(host.textContent).toContain('Not set: CareFind shows no distance to your business.')
  })

  it('shows the saved location from either column pair', async () => {
    await open({ ...BASE, lat: 6.5095, lng: 3.3711 })
    expect(input('GPS Latitude (optional)').value).toBe('6.5095')
    expect(input('GPS Longitude (optional)').value).toBe('3.3711')
  })

  it('saves a valid pair as numbers, and an emptied pair as no location', async () => {
    await open({ ...BASE, latitude: 6.5095, longitude: 3.3711 })
    await type('GPS Latitude (optional)', '6.6018')
    await type('GPS Longitude (optional)', '3.3515')
    await save()
    expect(h.saveBusinessProfile.mock.calls[0][1]).toMatchObject({ latitude: 6.6018, longitude: 3.3515 })

    await type('GPS Latitude (optional)', '')
    await type('GPS Longitude (optional)', '')
    await save()
    expect(h.saveBusinessProfile.mock.calls[1][1]).toMatchObject({ latitude: null, longitude: null })
  })

  it.each([
    [['6.6018', ''], LOCATION_ERRORS.half],
    [['0', '0'], LOCATION_ERRORS.zero],
    [['3.3515', '6.6018'], LOCATION_ERRORS.swapped],
    [['abc', '3.3'], LOCATION_ERRORS.number],
  ])('does not save %j and explains why', async ([lat, lng], message) => {
    await open(BASE)
    await type('GPS Latitude (optional)', lat)
    await type('GPS Longitude (optional)', lng)
    await save()
    expect(h.saveBusinessProfile).not.toHaveBeenCalled()
    const alert = host.querySelector('#biz-location-error')
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.textContent).toBe(message)
    expect(input('GPS Longitude (optional)').getAttribute('aria-describedby')).toContain('biz-location-error')
  })

  it('"Use my current location" fills the pair from this device and shows its accuracy', async () => {
    h.getCurrentPosition.mockResolvedValue({ lat: 6.50951234567, lng: 3.37109876543, accuracy: 14.6 })
    await open(BASE)
    await act(async () => { button(/^Use my current location$/).click() })
    await settle()
    expect(h.getCurrentPosition).toHaveBeenCalledWith(expect.objectContaining({ highAccuracy: true }))
    expect(input('GPS Latitude (optional)').value).toBe('6.509512')
    expect(input('GPS Longitude (optional)').value).toBe('3.371099')
    expect(host.textContent).toContain('accurate to about 15 m')
    await save()
    expect(h.saveBusinessProfile.mock.calls[0][1]).toMatchObject({ latitude: 6.509512, longitude: 3.371099 })
  })

  it('"Use my current location" explains a refusal and leaves the pair as it was', async () => {
    h.getCurrentPosition.mockRejectedValue(new Error('Location permission was denied.'))
    await open({ ...BASE, latitude: 6.5095, longitude: 3.3711 })
    await act(async () => { button(/^Use my current location$/).click() })
    await settle()
    expect(host.querySelector('#biz-location-error').textContent).toBe('Location permission was denied.')
    expect(input('GPS Latitude (optional)').value).toBe('6.5095')
  })
})
