// Registration's optional GPS pair (Part C, item 12): no location is sent as null, never as the (0, 0) placeholder
// CareFind used to measure distances from; an invalid pair is explained and blocks Continue.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ registerBusiness: vi.fn() }))
vi.mock('../../../services/supabase', () => ({ registerBusiness: (...a) => h.registerBusiness(...a) }))

import Register from '../Register.jsx'
import { LOCATION_ERRORS } from '../../../lib/businessLocation.js'

let host, root
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const text = () => document.body.textContent
const btn = (re) => [...document.body.querySelectorAll('button')].find((b) => re.test(b.textContent.trim()))
const click = async (el) => { await act(async () => { el.click() }); await flush() }
const field = (label) => [...document.body.querySelectorAll('input, select')].find((i) => i.id && document.querySelector(`label[for="${i.id}"]`)?.textContent.replace('*', '').trim() === label)
const fill = async (label, v) => {
  const el = field(label)
  if (!el) throw new Error('no field ' + label)
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })
}

beforeEach(() => {
  vi.clearAllMocks()
  h.registerBusiness.mockResolvedValue({ ok: true })
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => ({}) })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks() })

async function toLocationStep() {
  await act(async () => { root.render(<MemoryRouter><Register /></MemoryRouter>) })
  await click(btn(/^Pharmacies$/))
  await fill('Business Name', 'Ada Pharmacy')
  await fill('State', 'Lagos')
  await fill('Full Business Address', '1 Herbert Macaulay Way')
  await fill('Business Phone', '08000000000')
  await fill('Business Email', 'info@ada.test')
  await click(btn(/^Continue/))
  await fill('WhatsApp Number', '08000000000')
  await fill('Business Hours', 'Mon-Sat 8am-8pm')
}

async function finish() {
  await click(btn(/^Continue/))
  await fill('First Name', 'Ada')
  await fill('Last Name', 'Obi')
  await fill('Your Email (used to log in)', 'ada@ada.test')
  await fill('Your Phone', '08000000001')
  await click(btn(/^Continue/))
  await act(async () => { [...document.querySelectorAll('input[type=checkbox]')].forEach((c) => c.click()) })
  await click(btn(/^Continue/))
  await click(btn(/Submit registration/))
}

describe('Register: business location', () => {
  it('sends no location as null, not (0, 0)', async () => {
    await toLocationStep()
    expect(btn(/^Continue/).disabled).toBe(false)
    await finish()
    expect(h.registerBusiness).toHaveBeenCalledTimes(1)
    const sent = h.registerBusiness.mock.calls[0][0]
    expect(sent.lat).toBeNull()
    expect(sent.lng).toBeNull()
  })

  it('sends a valid pair as numbers', async () => {
    await toLocationStep()
    await fill('GPS Latitude (optional)', '6.5095')
    await fill('GPS Longitude (optional)', '3.3711')
    await finish()
    expect(h.registerBusiness.mock.calls[0][0]).toMatchObject({ lat: 6.5095, lng: 3.3711 })
  })

  it.each([
    [['6.5095', ''], LOCATION_ERRORS.half],
    [['0', '0'], LOCATION_ERRORS.zero],
    [['3.3711', '6.5095'], LOCATION_ERRORS.swapped],
  ])('explains an invalid pair %j and blocks Continue', async ([lat, lng], message) => {
    await toLocationStep()
    await fill('GPS Latitude (optional)', lat)
    await fill('GPS Longitude (optional)', lng)
    expect(text()).toContain(message)
    expect(document.querySelector('[role="alert"]').id).toBe('register-location-error')
    expect(field('GPS Latitude (optional)').getAttribute('aria-describedby')).toContain('register-location-error')
    expect(btn(/^Continue/).disabled).toBe(true)
  })
})
