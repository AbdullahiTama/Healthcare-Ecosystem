// The floating chat bubble: honest online status, unread badge and reply preview, starting a chat (signed in and as a
// visitor), instant replies, optimistic sending, typing and presence, keyboard and focus, and the loading / error /
// empty states. Realtime is mocked; the database side is covered by apps/carefind/src/test/support/customerSupport.db.test.js.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const repo = vi.hoisted(() => ({ publicInfo: vi.fn(), myConversations: vi.fn(), create: vi.fn(), conversation: vi.fn(), reply: vi.fn(), fileUrl: vi.fn() }))
vi.mock('../repositories', () => ({ supportRepository: repo }))
const guest = vi.hoisted(() => ({ list: vi.fn(), start: vi.fn(), conversation: vi.fn(), reply: vi.fn(), fileUrl: vi.fn() }))
vi.mock('../repositories/guest', () => ({ guestRepository: guest, guestProfile: () => ({ name: 'Ada', email: 'ada@x.test' }) }))
const rt = vi.hoisted(() => ({ subs: [], channels: [] }))
vi.mock('../../../lib/realtime', () => ({
  subscribeChanges: vi.fn((spec, onRow, onStatus) => { const s = { spec, onRow, onStatus, stopped: false }; rt.subs.push(s); onStatus?.('connecting'); return () => { s.stopped = true } }),
  openLiveChannel: vi.fn((topic, opts) => {
    const c = { topic, opts, sent: [], tracked: null, stopped: false }
    c.send = (event, payload) => c.sent.push([event, payload]); c.track = (s) => { c.tracked = s }; c.stop = () => { c.stopped = true }
    rt.channels.push(c); return c
  }),
}))

import SupportLauncher from '../SupportLauncher.jsx'

const INFO = { working_hours_text: 'Mon–Fri, 9am–5pm WAT', response_target_hours: 8, agent_online: false,
  categories: [{ key: 'payments', label: 'Payments and billing' }, { key: 'technical', label: 'Technical problem' }] }
const MSG = (id, kind, body, extra = {}) => ({ id, author_kind: kind, author_name: kind === 'support' ? 'CareHub Support' : 'Ada', body, created_at: '2026-12-16T10:00:00Z', mine: kind === 'customer', ...extra })
const CONVO = (messages, status = 'open') => ({ ticket: { id: 't1', reference: 'SUP-2026-000042', subject: 'Charged twice', status, live_key: 'k1', last_activity_at: '2026-12-16T10:00:00Z' }, messages })
let host, root
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const bubble = () => host.querySelector('.chl-fab button')
const panel = () => host.querySelector('[role="dialog"]')
const button = (label) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim().includes(label) || b.getAttribute('aria-label') === label)
function setValue(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}
const enter = (el, opts = {}) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...opts })) })
async function render(props = {}) {
  await act(async () => { root.render(<SupportLauncher businessId="b1" {...props} />) })
  await flush()
}
async function openPanel() { await act(async () => { bubble().click() }); await flush() }

beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  for (const fn of [...Object.values(repo), ...Object.values(guest)]) fn.mockReset()
  rt.subs.length = 0; rt.channels.length = 0
  window.localStorage.clear()
  repo.publicInfo.mockResolvedValue(INFO)
  repo.myConversations.mockResolvedValue([])
  guest.list.mockResolvedValue([])
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('SupportLauncher (signed in)', () => {
  it('is a round chat bubble that says nobody is online when no agent is', async () => {
    await render()
    expect(bubble().getAttribute('aria-expanded')).toBe('false')
    expect(bubble().getAttribute('aria-label')).toBe('Chat with CareHub support')
    expect(panel()).toBeNull()
    await openPanel()
    expect(panel().getAttribute('aria-modal')).toBe('false')
    expect(panel().textContent).toContain('No agents online right now')
    expect(panel().textContent).toContain('We usually reply within 8 working hours')
    expect(panel().textContent).not.toMatch(/24\/7|agent is online/i)
    expect(panel().textContent).toContain('No open conversations')
  })

  it('says an agent is online only when the database reports one; an older database reads as offline', async () => {
    repo.publicInfo.mockResolvedValue({ ...INFO, agent_online: true })
    await render()
    expect(bubble().getAttribute('aria-label')).toMatch(/an agent is online/)
    await openPanel()
    expect(panel().textContent).toContain('A support agent is online')
    act(() => root.unmount()); root = createRoot(host)
    const { agent_online: _omit, ...older } = INFO
    repo.publicInfo.mockResolvedValue(older)
    await render()
    await openPanel()
    expect(panel().textContent).toContain('No agents online right now')
  })

  it('listens for changes to my conversations, then badges, previews and chimes a new reply', async () => {
    await render()
    const ticketsSub = rt.subs.find((s) => s.spec.table === 'support_tickets')
    expect(ticketsSub).toBeTruthy()
    repo.myConversations.mockResolvedValue([{ id: 't1', subject: 'Charged twice', status: 'awaiting_customer', last_author: 'support', last_activity_at: '2026-12-16T10:05:00Z' }])
    await act(async () => { ticketsSub.onRow({}) })
    await act(async () => { await new Promise((r) => setTimeout(r, 200)) })
    expect(bubble().getAttribute('aria-label')).toMatch(/1 new reply/)
    expect(host.querySelector('.chl-peek').textContent).toContain('New reply from CareHub Support')
    repo.conversation.mockResolvedValue(CONVO([MSG('m1', 'support', 'Refund sent.')], 'awaiting_customer'))
    await act(async () => { button('Open chat').click() })
    await flush()
    expect(panel().querySelector('[role="log"]').textContent).toContain('Refund sent.')
    // opening it marks it read
    act(() => root.unmount()); root = createRoot(host)
    await render()
    expect(bubble().getAttribute('aria-label')).not.toMatch(/new repl/)
  })

  it('a reply that was already waiting at page load shows the badge, without a pop-up', async () => {
    repo.myConversations.mockResolvedValue([{ id: 't1', subject: 'Charged twice', status: 'awaiting_customer', last_author: 'support', last_activity_at: '2026-12-16T10:05:00Z' }])
    await render()
    expect(bubble().getAttribute('aria-label')).toMatch(/1 new reply/)
    expect(host.querySelector('.chl-peek')).toBeNull()
  })

  it('starts a chat: requires a category, derives the subject, shows the reference and joins the live channel', async () => {
    repo.create.mockResolvedValue({ id: 't1', reference: 'SUP-2026-000042' })
    repo.conversation.mockResolvedValue(CONVO([MSG('m1', 'customer', 'Charged twice\nfor the renewal')]))
    await render()
    await openPanel()
    await act(async () => { button('Start a new chat').click() })
    expect(host.querySelector('#chat-name')).toBeNull()   // signed in: no name or e-mail asked
    const message = host.querySelector('#chat-message')
    await act(async () => { setValue(message, 'Charged twice\nfor the renewal') })
    await enter(message)
    expect(repo.create).not.toHaveBeenCalled()
    expect(panel().textContent).toContain('Choose what your message is about.')
    await act(async () => { setValue(host.querySelector('#chat-category'), 'payments') })
    await enter(message)
    await flush()
    expect(repo.create).toHaveBeenCalledWith({ businessId: 'b1', category: 'payments', subject: 'Charged twice', message: 'Charged twice\nfor the renewal' })
    expect(panel().textContent).toContain('SUP-2026-000042')
    expect(rt.channels.map((c) => c.topic)).toContain('support-live:k1')
    expect(rt.channels.find((c) => c.topic === 'support-live:k1').tracked).toEqual({ role: 'customer' })
  })

  it('a reply appears at once, then is confirmed; typing and presence from support are shown', async () => {
    repo.myConversations.mockResolvedValue([{ id: 't1', subject: 'Charged twice', status: 'open', last_activity_at: '2026-12-16T10:00:00Z' }])
    repo.conversation.mockResolvedValue(CONVO([MSG('m1', 'customer', 'Hello')]))
    await render()
    await openPanel()
    await act(async () => { button('Charged twice').click() })
    await flush()
    const ch = rt.channels.find((c) => c.topic === 'support-live:k1')
    await act(async () => { ch.opts.onPresence([{ role: 'support' }]); ch.opts.onEvent('typing', { role: 'support', typing: true }) })
    expect(panel().textContent).toContain('A support agent is in this chat')
    expect(panel().textContent).toContain('CareHub Support is typing…')

    let release
    repo.reply.mockReturnValue(new Promise((r) => { release = r }))
    const box = host.querySelector('#chat-reply')
    await act(async () => { setValue(box, 'Thanks') })
    expect(ch.sent).toContainEqual(['typing', { role: 'customer', typing: true }])
    await enter(box, { shiftKey: true })
    expect(repo.reply).not.toHaveBeenCalled()
    await enter(box)
    expect(repo.reply).toHaveBeenCalledWith('t1', 'Thanks')
    expect(panel().querySelector('[role="log"]').textContent).toContain('Thanks')
    expect(panel().textContent).toContain('Sending…')
    expect(box.value).toBe('')
    repo.conversation.mockResolvedValue(CONVO([MSG('m1', 'customer', 'Hello'), MSG('m2', 'customer', 'Thanks', { created_at: new Date().toISOString() })]))
    await act(async () => { release({}) })
    await flush()
    expect(panel().textContent).not.toContain('Sending…')
    expect(panel().querySelector('[role="log"]').textContent.match(/Thanks/g)).toHaveLength(1)
  })

  it('keeps a message that failed to send, with Retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    repo.myConversations.mockResolvedValue([{ id: 't1', subject: 'Charged twice', status: 'open', last_activity_at: '2026-12-16T10:00:00Z' }])
    repo.conversation.mockResolvedValue(CONVO([]))
    repo.reply.mockRejectedValueOnce(new Error('Supabase error (400): You have sent 30 messages in the last hour.'))
    await render()
    await openPanel()
    await act(async () => { button('Charged twice').click() })
    await flush()
    const box = host.querySelector('#chat-reply')
    await act(async () => { setValue(box, 'Still there?') })
    await enter(box)
    await flush()
    expect(panel().querySelector('[role="alert"]').textContent).toContain('Not sent')
    expect(panel().textContent).toContain('Still there?')
    repo.reply.mockResolvedValue({})
    await act(async () => { button('Retry').click() })
    await flush()
    expect(repo.reply).toHaveBeenCalledTimes(2)
  })

  it('closes on Escape and returns focus to the bubble; stops listening when the chat closes', async () => {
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
    expect(document.activeElement).toBe(bubble())
    expect(rt.subs.filter((s) => s.spec.table === 'support_messages').every((s) => s.stopped)).toBe(true)
    expect(rt.channels.every((c) => c.stopped)).toBe(true)
  })

  it('shows an error with a retry when support cannot load, and offers the full page', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    repo.publicInfo.mockRejectedValue(new Error('Supabase error (500): boom'))
    const onShowAll = vi.fn()
    await render({ onShowAll })
    await openPanel()
    expect(button('Retry')).toBeTruthy()
    repo.publicInfo.mockResolvedValue(INFO)
    await act(async () => { button('Retry').click() })
    await flush()
    expect(panel().textContent).toContain('No agents online right now')
    await act(async () => { button('See all requests').click() })
    expect(onShowAll).toHaveBeenCalled()
  })
})

describe('SupportLauncher (visitor)', () => {
  it('asks for name and e-mail (prefilled from last time), starts through the guest API and needs no database session', async () => {
    guest.start.mockResolvedValue({ id: 'g1', reference: 'SUP-2026-000050', live_key: 'gk' })
    guest.conversation.mockResolvedValue({ ...CONVO([MSG('m1', 'customer', 'Where is pricing?')]), ticket: { ...CONVO([]).ticket, id: 'g1', live_key: 'gk' } })
    await render({ mode: 'guest', businessId: null })
    expect(rt.subs).toHaveLength(0)   // no table subscriptions for visitors
    await openPanel()
    expect(panel().textContent).toContain('No conversations on this device yet')
    await act(async () => { button('Start a new chat').click() })
    expect(host.querySelector('#chat-name').value).toBe('Ada')
    expect(host.querySelector('#chat-email').value).toBe('ada@x.test')
    await act(async () => { setValue(host.querySelector('#chat-email'), 'nope') })
    await act(async () => { setValue(host.querySelector('#chat-category'), 'technical') })
    await act(async () => { setValue(host.querySelector('#chat-message'), 'Where is pricing?') })
    await enter(host.querySelector('#chat-message'))
    expect(guest.start).not.toHaveBeenCalled()
    expect(panel().textContent).toContain('valid email')
    await act(async () => { setValue(host.querySelector('#chat-email'), 'ada@x.test') })
    await enter(host.querySelector('#chat-message'))
    await flush()
    expect(guest.start).toHaveBeenCalledWith({ name: 'Ada', email: 'ada@x.test', category: 'technical', message: 'Where is pricing?', website: '' })
    expect(panel().textContent).toContain('SUP-2026-000050')
    expect(rt.subs).toHaveLength(0)
    expect(rt.channels.map((c) => c.topic)).toContain('support-live:gk')
  })

  it('opens by itself from the reply e-mail link (?support=open)', async () => {
    window.history.pushState({}, '', '/?support=open')
    await render({ mode: 'guest', businessId: null })
    expect(panel()).not.toBeNull()
    window.history.pushState({}, '', '/')
  })
})

// carehub_20270406: the customer is told they are being connected, where they are in the queue, and who joined;
// pictures and PDFs can be sent and are shown through short-lived signed links.
describe('SupportLauncher: connecting to an agent, and files', () => {
  const ROW = { id: 't1', subject: 'Charged twice', status: 'open', last_activity_at: '2026-12-16T10:00:00Z' }
  const WAITING = (extra = {}) => ({ ...CONVO([MSG('m1', 'customer', 'Hello')]), ticket: { ...CONVO([]).ticket, agent: null, queue_position: 2, agent_online: true, ...extra }, agent_events: [] })
  async function openChat() {
    await render()
    await openPanel()
    await act(async () => { button('Charged twice').click() })
    await flush()
  }
  const banner = () => panel().querySelector('[data-connection]')
  async function choose(files) {
    const input = panel().querySelector('input[type="file"]')
    Object.defineProperty(input, 'files', { configurable: true, value: files })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await flush()
    await flush()
  }

  it('says it is connecting, with the place in the queue, then who joined; typing shows their name', async () => {
    repo.myConversations.mockResolvedValue([ROW])
    repo.conversation.mockResolvedValue(WAITING())
    await openChat()
    expect(banner().getAttribute('role')).toBe('status')
    expect(banner().textContent).toContain('Connecting you to an agent…')
    expect(banner().textContent).toContain("You're number 2 in the queue.")

    repo.conversation.mockResolvedValue({ ...WAITING({ agent: { name: 'Ada Obi', online: true, since: '2026-12-16T10:01:00Z' }, queue_position: null }),
      agent_events: [{ at: '2026-12-16T10:01:00Z', joined: 'Ada Obi', left: null }] })
    const ch = rt.channels.find((c) => c.topic === 'support-live:k1')
    await act(async () => { ch.opts.onEvent('changed', {}) })
    await act(async () => { await new Promise((r) => setTimeout(r, 250)) })
    expect(banner().getAttribute('data-connection')).toBe('connected')
    expect(banner().textContent).toContain("You're chatting with Ada Obi")
    expect(panel().querySelector('[role="log"]').textContent).toContain('Ada Obi joined the chat')
    await act(async () => { ch.opts.onEvent('typing', { role: 'support', typing: true }) })
    expect(panel().textContent).toContain('Ada Obi is typing…')
  })

  it('is honest when nobody is online, and when the agent has stepped away', async () => {
    repo.myConversations.mockResolvedValue([ROW])
    repo.conversation.mockResolvedValue(WAITING({ agent_online: false, queue_position: 1 }))
    await openChat()
    expect(banner().textContent).toContain('No agents are online right now')
    expect(banner().textContent).toContain('within 8 working hours')
    expect(banner().textContent).not.toMatch(/connecting|24\/7/i)
    act(() => root.unmount()); root = createRoot(host)
    repo.conversation.mockResolvedValue(WAITING({ agent: { name: 'Ada Obi', online: false }, queue_position: null }))
    await openChat()
    expect(banner().textContent).toContain('Ada Obi is away right now')
  })

  it('shows no connection banner for a resolved chat or an older database', async () => {
    repo.myConversations.mockResolvedValue([ROW])
    repo.conversation.mockResolvedValue(CONVO([MSG('m1', 'customer', 'Hello')]))
    await openChat()
    expect(banner()).toBeNull()
  })

  it('attaches a PDF (and refuses other types), sends it without text, and shows files in the conversation', async () => {
    repo.myConversations.mockResolvedValue([ROW])
    repo.conversation.mockResolvedValue(WAITING())
    repo.reply.mockResolvedValue({})
    repo.fileUrl.mockResolvedValue('https://storage.test/signed/pic')
    await openChat()
    expect(button('Attach a picture or PDF')).toBeTruthy()
    expect(panel().querySelector('input[type="file"]').getAttribute('accept')).toBe('image/jpeg,image/png,image/webp,image/gif,application/pdf')

    await choose([new File(['MZ'], 'setup.exe', { type: 'application/x-msdownload' })])
    expect(panel().querySelector('[role="alert"]').textContent).toMatch(/only pictures .* and PDF files/)
    const send = button('Send message')
    expect(send.disabled).toBe(true)

    const pdf = new File(['%PDF-1.7 receipt'], 'receipt.pdf', { type: 'application/pdf' })
    await choose([pdf])
    expect(panel().querySelector('[aria-label="Files to send"]').textContent).toContain('receipt.pdf')
    expect(button('Remove receipt.pdf')).toBeTruthy()
    expect(send.disabled).toBe(false)
    await act(async () => { send.click() })
    await flush()
    expect(repo.reply).toHaveBeenCalledWith('t1', '', [pdf])
    expect(panel().querySelector('[aria-label="Files to send"]')).toBeNull()

    repo.conversation.mockResolvedValue({ ...WAITING(), messages: [MSG('m1', 'customer', 'Hello'), MSG('m2', 'customer', '', { attachments: [
      { id: 'a1', name: 'receipt.pdf', type: 'application/pdf', size: 2048, path: 't1/x.pdf' },
      { id: 'a2', name: 'screen.png', type: 'image/png', size: 4096, path: 't1/y.png' }] })] })
    const ch = rt.channels.find((c) => c.topic === 'support-live:k1')
    await act(async () => { ch.opts.onEvent('changed', {}) })
    await act(async () => { await new Promise((r) => setTimeout(r, 250)) })
    const log = panel().querySelector('[role="log"]')
    expect(log.querySelector('button[aria-label^="Open receipt.pdf"]')).toBeTruthy()
    const img = log.querySelector('img[alt="screen.png"]')
    expect(img.getAttribute('src')).toBe('https://storage.test/signed/pic')
    expect(img.closest('a').getAttribute('rel')).toBe('noopener noreferrer')
    expect(repo.fileUrl).toHaveBeenCalledWith(expect.objectContaining({ id: 'a2', path: 't1/y.png' }))
  })
})

describe('SupportLauncher (visitor) files', () => {
  it('opens a visitor\'s pictures through the guest API', async () => {
    guest.list.mockResolvedValue([{ id: 'g1', subject: 'Pricing', status: 'open', live_key: 'gk', last_activity_at: '2026-12-16T10:00:00Z' }])
    guest.conversation.mockResolvedValue({ ticket: { ...CONVO([]).ticket, id: 'g1', live_key: 'gk' },
      messages: [MSG('m1', 'customer', 'See this', { attachments: [{ id: 'a9', name: 'error.jpg', type: 'image/jpeg', size: 1000, path: 'g1/z.jpg' }] })] })
    guest.fileUrl.mockResolvedValue('https://storage.test/signed/guest')
    await render({ mode: 'guest', businessId: null })
    await openPanel()
    await act(async () => { button('Pricing').click() })
    await flush()
    await flush()
    expect(guest.fileUrl).toHaveBeenCalledWith('g1', expect.objectContaining({ id: 'a9' }))
    expect(panel().querySelector('img[alt="error.jpg"]').getAttribute('src')).toBe('https://storage.test/signed/guest')
  })
})
