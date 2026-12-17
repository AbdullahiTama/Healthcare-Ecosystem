// Customer side of support: opening Help & Support, sending a request, the acknowledgement with its reference,
// the honest availability note, and the empty / error states. The database behaviour is covered by
// apps/carefind/src/test/support/customerSupport.db.test.js.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const repo = vi.hoisted(() => ({ publicInfo: vi.fn(), myConversations: vi.fn(), create: vi.fn(), conversation: vi.fn(), reply: vi.fn() }))
vi.mock('../repositories', () => ({ supportRepository: repo }))

import CustomerSupport from '../CustomerSupport.jsx'

const INFO = {
  working_hours_text: 'Monday to Friday, 9am to 5pm WAT', response_target_hours: 24,
  categories: [{ key: 'payments', label: 'Payments and billing' }, { key: 'technical', label: 'Technical problem' }],
}
let host, root
const text = () => host.textContent
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
function setValue(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}
const button = (label) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim().includes(label))
async function render(props = {}) {
  await act(async () => { root.render(<MemoryRouter><CustomerSupport businessId="b1" {...props} /></MemoryRouter>) })
  await flush()
}

beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  for (const fn of Object.values(repo)) fn.mockReset()
  repo.publicInfo.mockResolvedValue(INFO)
  repo.myConversations.mockResolvedValue([])
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('CustomerSupport', () => {
  it('opens with an empty state scoped to the business', async () => {
    await render()
    expect(repo.myConversations).toHaveBeenCalledWith('b1')
    expect(text()).toContain('Help & Support')
    expect(text()).toContain('No support requests yet')
  })

  it('shows an error with a retry when loading fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    repo.publicInfo.mockRejectedValueOnce(new Error('Supabase error (500): boom'))
    await render()
    expect(button('Retry')).toBeTruthy()
    expect(text()).not.toContain('No support requests yet')
    repo.publicInfo.mockResolvedValue(INFO)
    await act(async () => { button('Retry').click() })
    await flush()
    expect(text()).toContain('No support requests yet')
  })

  it('validates, submits a new request and acknowledges it with the reference', async () => {
    await render()
    await act(async () => { button('New request').click() })
    // Honest availability: requests are accepted any time, with the configured hours; no "agent online" claim.
    const note = host.querySelector('[role="note"]').textContent
    expect(note).toContain('at any time')
    expect(note).toContain('Monday to Friday')
    expect(note.toLowerCase()).not.toContain('online now')

    await act(async () => { host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(repo.create).not.toHaveBeenCalled()

    repo.create.mockResolvedValue({ id: 't1', reference: 'SUP-2026-000042' })
    repo.myConversations.mockResolvedValue([{ id: 't1', reference: 'SUP-2026-000042', subject: 'Charged twice', status: 'open', category: 'payments', last_activity_at: '2026-12-16T10:00:00Z', is_mine: true }])
    await act(async () => {
      setValue(host.querySelector('#sup-category'), 'payments')
      setValue(host.querySelector('#sup-subject'), 'Charged twice')
      setValue(host.querySelector('#sup-message'), 'My card was charged twice for the renewal.')
    })
    await act(async () => { host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    await flush()
    expect(repo.create).toHaveBeenCalledWith({ businessId: 'b1', category: 'payments', subject: 'Charged twice', message: 'My card was charged twice for the renewal.' })
    const ack = host.querySelector('[role="status"]').textContent
    expect(ack).toContain('Request received')
    expect(ack).toContain('SUP-2026-000042')
    expect(text()).toContain('Charged twice')
  })

  it('keeps the form and explains when sending fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    repo.create.mockRejectedValue(new Error('Supabase error (400): You are sending requests too quickly.'))
    await render()
    await act(async () => { button('New request').click() })
    await act(async () => {
      setValue(host.querySelector('#sup-category'), 'technical')
      setValue(host.querySelector('#sup-subject'), 'Login loop')
      setValue(host.querySelector('#sup-message'), 'The page keeps reloading after sign in.')
    })
    await act(async () => { host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    await flush()
    expect(host.querySelector('[role="alert"]').textContent.length).toBeGreaterThan(0)
    expect(host.querySelector('#sup-subject').value).toBe('Login loop')
  })
})
