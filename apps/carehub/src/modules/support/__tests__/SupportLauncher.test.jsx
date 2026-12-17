// The floating Help chat: honest online status, the unread badge, starting a chat, live replies through the shared
// hook, keyboard and focus behaviour, and the loading / error / empty states. Realtime is mocked; the database side
// is covered by apps/carefind/src/test/support/customerSupport.db.test.js.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const repo = vi.hoisted(() => ({ publicInfo: vi.fn(), myConversations: vi.fn(), create: vi.fn(), conversation: vi.fn(), reply: vi.fn() }))
vi.mock('../repositories', () => ({ supportRepository: repo }))
const rt = vi.hoisted(() => ({ subs: [] }))
vi.mock('../../../lib/realtime', () => ({
  subscribeChanges: vi.fn((spec, onRow, onStatus) => { const s = { spec, onRow, onStatus, stopped: false }; rt.subs.push(s); onStatus?.('connecting'); return () => { s.stopped = true } }),
}))

import SupportLauncher from '../SupportLauncher.jsx'

const INFO = { working_hours_text: 'Mon–Fri, 9am–5pm WAT', response_target_hours: 8, agent_online: false,
  categories: [{ key: 'payments', label: 'Payments and billing' }, { key: 'technical', label: 'Technical problem' }] }
const CONVO = (messages, status = 'open') => ({ ticket: { id: 't1', reference: 'SUP-2026-000042', subject: 'Charged twice', status }, messages })
let host, root
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const launcher = () => host.querySelector('.chl-launcher button')
const panel = () => document.querySelector('[role="dialog"]')
const button = (label) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim().includes(label) || b.getAttribute('aria-label') === label)
function setValue(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLTextAreaElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}
async function render(props = {}) {
  await act(async () => { root.render(<SupportLauncher businessId="b1" {...props} />) })
  await flush()
}
async function openPanel() { await act(async () => { launcher().click() }); await flush() }

beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  for (const fn of Object.values(repo)) fn.mockReset()
  rt.subs.length = 0
  repo.publicInfo.mockResolvedValue(INFO)
  repo.myConversations.mockResolvedValue([])
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

describe('SupportLauncher', () => {
  it('shows a closed Help button and says nobody is online when no agent is', async () => {
    await render()
    expect(launcher().getAttribute('aria-expanded')).toBe('false')
    expect(launcher().getAttribute('aria-label')).not.toMatch(/online/)
    expect(panel()).toBeNull()
    await openPanel()
    expect(panel().getAttribute('aria-modal')).toBe('false')
    expect(panel().textContent).toContain('No agents online right now')
    expect(panel().textContent).toContain('We usually reply within 8 working hours')
    expect(panel().textContent).not.toMatch(/24\/7|agent is online/i)
    expect(panel().textContent).toContain('No open conversations')
  })

  it('says an agent is online only when the database reports one', async () => {
    repo.publicInfo.mockResolvedValue({ ...INFO, agent_online: true })
    await render()
    expect(launcher().getAttribute('aria-label')).toMatch(/an agent is online/)
    await openPanel()
    expect(panel().textContent).toContain('A support agent is online')
  })

  it('treats an older database without the flag as offline', async () => {
    const { agent_online: _omit, ...older } = INFO
    repo.publicInfo.mockResolvedValue(older)
    await render()
    await openPanel()
    expect(panel().textContent).toContain('No agents online right now')
  })

  it('badges conversations waiting for the customer and opens them', async () => {
    repo.myConversations.mockResolvedValue([
      { id: 't1', subject: 'Charged twice', status: 'awaiting_customer', last_activity_at: '2026-12-16T10:00:00Z' },
      { id: 't2', subject: 'Old one', status: 'closed', last_activity_at: '2026-12-01T10:00:00Z' },
    ])
    repo.conversation.mockResolvedValue(CONVO([{ id: 'm1', author_kind: 'support', author_name: 'CareHub Support', body: 'Refund sent.', created_at: '2026-12-16T10:00:00Z' }], 'awaiting_customer'))
    await render()
    expect(repo.myConversations).toHaveBeenCalledWith('b1')
    expect(launcher().getAttribute('aria-label')).toMatch(/1 conversation waiting for your reply/)
    await openPanel()
    expect(panel().textContent).toContain('New reply from support')
    expect(panel().textContent).not.toContain('Old one')
    await act(async () => { button('Charged twice').click() })
    await flush()
    expect(panel().querySelector('[role="log"]').textContent).toContain('Refund sent.')
  })

  it('starts a chat: requires a category, derives the subject, then shows the thread with the reference', async () => {
    repo.create.mockResolvedValue({ id: 't1', reference: 'SUP-2026-000042' })
    repo.conversation.mockResolvedValue(CONVO([{ id: 'm1', author_kind: 'customer', mine: true, body: 'Charged twice\nfor the renewal', created_at: '2026-12-16T10:00:00Z' }]))
    await render()
    await openPanel()
    await act(async () => { button('Start a new chat').click() })
    const message = host.querySelector('#chat-message')
    await act(async () => { setValue(message, 'Charged twice\nfor the renewal') })
    // Enter sends; without a category it is refused locally
    await act(async () => { message.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(repo.create).not.toHaveBeenCalled()
    expect(panel().textContent).toContain('Choose what your message is about.')
    await act(async () => { setValue(host.querySelector('#chat-category'), 'payments') })
    await act(async () => { message.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    await flush()
    expect(repo.create).toHaveBeenCalledWith({ businessId: 'b1', category: 'payments', subject: 'Charged twice', message: 'Charged twice\nfor the renewal' })
    expect(panel().textContent).toContain('SUP-2026-000042')
    expect(panel().querySelector('[role="log"]').getAttribute('aria-live')).toBe('polite')
  })

  it('shows a support reply as soon as the live event arrives, and sends with Enter but not Shift+Enter', async () => {
    repo.myConversations.mockResolvedValue([{ id: 't1', subject: 'Charged twice', status: 'open', last_activity_at: '2026-12-16T10:00:00Z' }])
    repo.conversation.mockResolvedValue(CONVO([{ id: 'm1', author_kind: 'customer', mine: true, body: 'Hello', created_at: '2026-12-16T10:00:00Z' }]))
    await render()
    await openPanel()
    await act(async () => { button('Charged twice').click() })
    await flush()
    const messagesSub = rt.subs.find((s) => s.spec.table === 'support_messages')
    expect(messagesSub.spec.filter).toBe('ticket_id=eq.t1')
    repo.conversation.mockResolvedValue(CONVO([
      { id: 'm1', author_kind: 'customer', mine: true, body: 'Hello', created_at: '2026-12-16T10:00:00Z' },
      { id: 'm2', author_kind: 'support', author_name: 'CareHub Support', body: 'Hi, looking now.', created_at: '2026-12-16T10:01:00Z' },
    ]))
    await act(async () => { messagesSub.onRow({ new: { id: 'm2' } }) })
    await act(async () => { await new Promise((r) => setTimeout(r, 300)) })
    expect(panel().querySelector('[role="log"]').textContent).toContain('Hi, looking now.')

    repo.reply.mockResolvedValue({})
    const box = host.querySelector('#chat-reply')
    await act(async () => { setValue(box, 'Thanks') })
    await act(async () => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })) })
    expect(repo.reply).not.toHaveBeenCalled()
    await act(async () => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    await flush()
    expect(repo.reply).toHaveBeenCalledWith('t1', 'Thanks')
  })

  it('closes on Escape and returns focus to the Help button; stops listening when the thread closes', async () => {
    repo.myConversations.mockResolvedValue([{ id: 't1', subject: 'Charged twice', status: 'open', last_activity_at: '2026-12-16T10:00:00Z' }])
    repo.conversation.mockResolvedValue(CONVO([]))
    await render()
    await openPanel()
    expect(document.activeElement).toBe(panel())
    await act(async () => { button('Charged twice').click() })
    await flush()
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(launcher())
    expect(rt.subs.every((s) => s.stopped)).toBe(true)
  })

  it('shows an error with a retry when support cannot load', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    repo.publicInfo.mockRejectedValue(new Error('Supabase error (500): boom'))
    await render()
    await openPanel()
    expect(button('Retry')).toBeTruthy()
    repo.publicInfo.mockResolvedValue(INFO)
    await act(async () => { button('Retry').click() })
    await flush()
    expect(panel().textContent).toContain('No agents online right now')
  })

  it('offers the full Help & Support page when the host page has one', async () => {
    const onShowAll = vi.fn()
    await render({ onShowAll })
    await openPanel()
    await act(async () => { button('See all requests').click() })
    expect(onShowAll).toHaveBeenCalled()
    expect(panel()).toBeNull()
  })
})
