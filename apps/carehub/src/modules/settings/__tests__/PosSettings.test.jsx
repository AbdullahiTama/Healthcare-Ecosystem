import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import PosSettings from '../PosSettings'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root, repo, toast
const rows = () => [...['Cash', 'Transfer', 'POS', 'Split', 'Credit'].map((b, i) => ({ id: 'b' + i, builtin: b, name: b, is_active: true, show_on_main: true, show_in_more: true, sort_order: i })),
  { id: 'c1', builtin: null, name: 'USSD', icon: 'smartphone', is_active: true, show_on_main: false, show_in_more: true, sort_order: 5 }]
const button = (t) => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent).trim() === t)
const click = (el) => act(async () => { el.click() })
const names = () => [...host.querySelectorAll('li')].map((li) => li.querySelector('div > div').textContent)
const pick = (el, value) => act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('change', { bubbles: true })) })
const type = (el, value) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })) })
const show = () => act(async () => { root.render(<PosSettings businessId='b1' showToast={toast} repository={repo} />) })

beforeEach(() => {
  toast = vi.fn()
  repo = { saved: () => null, list: vi.fn(async () => ({ ready: true, rows: rows() })), save: vi.fn(async () => rows()) }
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('POS Settings, payment methods', () => {
  it('lists them in order; built-ins cannot be switched off or edited', async () => {
    await show()
    expect(names()).toEqual(['Cash', 'Transfer', 'POS', 'Split', 'Credit', 'USSD'])
    expect([...host.querySelector('[aria-label="Where Cash is shown"]').options].map((o) => o.value)).toEqual(['main', 'more'])
    expect(button('Edit Cash')).toBeUndefined()
    expect(button('Save Payment Methods').disabled).toBe(true)
  })
  it('reorders, moves, switches off and saves the whole arrangement once', async () => {
    await show()
    await click(button('Move USSD up'))
    await pick(host.querySelector('[aria-label="Where Transfer is shown"]'), 'more')
    await pick(host.querySelector('[aria-label="Where USSD is shown"]'), 'off')
    expect(repo.save).not.toHaveBeenCalled()
    await click(button('Save Payment Methods'))
    const [, sent] = repo.save.mock.calls[0]
    expect(sent.map((m) => m.builtin || m.name)).toEqual(['Cash', 'Transfer', 'POS', 'Split', 'USSD', 'Credit'])
    expect(sent[1].main).toBe(false)
    expect(sent[4]).toMatchObject({ id: 'c1', active: false })
    expect(toast).toHaveBeenCalledWith('Payment methods saved', { type: 'success' })
  })
  it('adds a method with an icon, refusing a taken name', async () => {
    await show()
    await click(button('+ Add Method'))
    const input = document.querySelector('[role="dialog"] input')
    await type(input, 'ussd'); await click(button('Add Method'))
    expect(document.body.textContent).toContain('You already have a method called')
    await type(input, 'Mobile Money'); await click(button('qr code')); await click(button('Add Method'))
    expect(names().at(-1)).toBe('Mobile Money')
    await click(button('Save Payment Methods'))
    expect(repo.save.mock.calls[0][1].at(-1)).toEqual({ name: 'Mobile Money', icon: 'qr-code', active: true, main: false, more: true })
  })
  it('a refused save says why and keeps the changes', async () => {
    repo.save.mockRejectedValue(new Error('Supabase error (400): The methods changed on another screen.'))
    await show()
    await click(button('Move USSD up')); await click(button('Save Payment Methods'))
    expect(host.querySelector('[role="alert"]').textContent).toBe('The methods changed on another screen.')
    expect(names()[4]).toBe('USSD')
  })
  it('says so when the database update is missing, and offers a retry after a failure', async () => {
    repo.list.mockResolvedValue({ ready: false, rows: [] })
    await show()
    expect(host.querySelector('[role="status"]').textContent).toContain('database update')
    await act(async () => root.unmount()); root = createRoot(host)
    repo.list.mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValue({ ready: true, rows: rows() })
    await show()
    expect(host.querySelector('[role="alert"]')).toBeTruthy()
    await click([...host.querySelectorAll('button')].find((b) => /retry|try again/i.test(b.textContent)))
    expect(names()).toHaveLength(6)
  })
})
