// The agent's live chat bubble: who sees it, the queue (longest-waiting first), instant alerts (chime, tab title,
// desktop), availability shared with the desk, replying with quick replies and optimistic sending, Take and Resolve,
// and the read-only supervisor view.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const repo = vi.hoisted(() => ({ role: vi.fn(), inbox: vi.fn(), conversation: vi.fn(), staffReply: vi.fn(), assign: vi.fn(), setStatus: vi.fn(), heartbeat: vi.fn(), fileUrl: vi.fn() }))
vi.mock('../repositories', () => ({ supportRepository: repo }))
vi.mock('../../../lib/authClient', () => ({ authClient: { auth: { getSession: () => Promise.resolve({ data: { session: { user: { id: 'me' } } } }) } } }))
const rt = vi.hoisted(() => ({ subs: [], channels: [] }))
vi.mock('../../../lib/realtime', () => ({
  subscribeChanges: vi.fn((spec, onRow, onStatus) => { const s = { spec, onRow, stopped: false }; rt.subs.push(s); onStatus?.('connecting'); return () => { s.stopped = true } }),
  openLiveChannel: vi.fn((topic, opts) => { const c = { topic, opts, sent: [] }; c.send = (e, p) => c.sent.push([e, p]); c.track = (s) => { c.tracked = s }; c.stop = () => {}; rt.channels.push(c); return c }),
}))
const alerts = vi.hoisted(() => ({ chime: vi.fn(), desktop: vi.fn() }))
vi.mock('../hooks/useChatAlerts', async (orig) => ({ ...(await orig()), playChime: alerts.chime, notifyDesktop: alerts.desktop }))

import AgentLauncher from '../AgentLauncher.jsx'

const ago = (m) => new Date(Date.now() - m * 60000).toISOString()
const FIXED = [
  { id: 'a', subject: 'Login loop', status: 'awaiting_support', last_author: 'customer', last_activity_at: ago(3), requester_name: 'Bola', requester_kind: 'owner', business_name: 'Bola Pharmacy' },
  { id: 'b', subject: 'Where is pricing?', status: 'open', last_author: 'customer', last_activity_at: ago(12), requester_name: 'Ada', requester_kind: 'guest' },
  { id: 'c', subject: 'Thanks', status: 'awaiting_customer', last_author: 'support', last_activity_at: ago(1), requester_name: 'Chi', requester_kind: 'affiliate' },
  { id: 'd', subject: 'Done', status: 'resolved', last_author: 'support', last_activity_at: ago(1), requester_name: 'Dan' },
]
const ROWS = () => FIXED.map((r) => ({ ...r }))   // stable timestamps: a real row's last_activity_at does not move
const CONVO = (extra = {}) => ({ ticket: { id: 'b', reference: 'SUP-2026-000050', subject: 'Where is pricing?', status: 'open', requester_name: 'Ada', requester_email: 'ada@x.test', requester_kind: 'guest', assignee_user_id: null, live_key: 'kb', ...extra },
  messages: [{ id: 'm1', author_kind: 'customer', author_name: 'Ada', body: 'Where is pricing?', created_at: ago(12) }, { id: 'm2', author_kind: 'support', author_name: 'Sam', body: 'Checking the plan', is_internal: true, created_at: ago(5) }],
  can_act: true })

let host, root
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const bubble = () => host.querySelector('.chl-fab button')
const panel = () => host.querySelector('[role="dialog"]')
const button = (label) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim().includes(label) || b.getAttribute('aria-label') === label)
async function render() { await act(async () => { root.render(<AgentLauncher />) }); await flush(); await flush() }

beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  for (const fn of [...Object.values(repo), ...Object.values(alerts)]) fn.mockReset()
  rt.subs.length = 0; rt.channels.length = 0
  window.localStorage.clear()
  document.title = 'CareHub'
  repo.role.mockResolvedValue('support_agent')
  repo.inbox.mockResolvedValue(ROWS())
  repo.heartbeat.mockResolvedValue(true)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('AgentLauncher', () => {
  it('renders nothing for people without a support role', async () => {
    repo.role.mockResolvedValue(null)
    await render()
    expect(bubble()).toBeNull()
    expect(repo.heartbeat).not.toHaveBeenCalled()
  })

  it('shows waiting customers on the bubble and tab title, and marks the agent available everywhere in the console', async () => {
    await render()
    expect(bubble().getAttribute('aria-label')).toBe('Live chats, 2 customers waiting, you are available')
    expect(document.title).toBe('(2) CareHub')
    expect(repo.heartbeat).toHaveBeenCalledWith(true)
    await act(async () => { bubble().click() })
    const names = [...panel().querySelectorAll('li strong')].map((n) => n.textContent)
    expect(names).toEqual(['Ada', 'Bola', 'Chi'])   // longest waiting first, resolved left out
    expect(panel().textContent).toContain('Website visitor')
    expect(panel().textContent).toMatch(/Waiting 12m/)
  })

  it('a new customer message alerts at once (chime and desktop) through realtime', async () => {
    await render()
    const sub = rt.subs.find((s) => s.spec.table === 'support_tickets')
    repo.inbox.mockResolvedValue([...ROWS(), { id: 'e', subject: 'Payment failed', status: 'open', last_author: 'customer', last_activity_at: ago(0), requester_name: 'Eve', requester_kind: 'staff' }])
    await act(async () => { sub.onRow({}) })
    await act(async () => { await new Promise((r) => setTimeout(r, 200)) })
    expect(alerts.chime).toHaveBeenCalledTimes(1)
    expect(alerts.desktop).toHaveBeenCalledWith('Eve needs help', 'Payment failed')
    expect(document.title).toBe('(3) CareHub')
  })

  it('switching to Away stops being online and is remembered; sound can be muted', async () => {
    await render()
    await act(async () => { bubble().click() })
    await act(async () => { button('Available').click() })
    expect(repo.heartbeat).toHaveBeenLastCalledWith(false)
    expect(button('Away').getAttribute('aria-pressed')).toBe('false')
    await act(async () => { button('Sound on').click() })
    expect(window.localStorage.getItem('carehub.support.sound')).toBe('off')
  })

  it('replies from the bubble: quick reply, instant message, Take and Resolve', async () => {
    repo.conversation.mockResolvedValue(CONVO())
    await render()
    await act(async () => { bubble().click() })
    await act(async () => { button('Where is pricing?').click() })
    await flush()
    expect(panel().textContent).toContain('ada@x.test')
    expect(panel().textContent).toContain('Internal note')
    const ch = rt.channels.find((c) => c.topic === 'support-live:kb')
    expect(ch.tracked).toEqual({ role: 'support' })
    await act(async () => { ch.opts.onPresence([{ role: 'customer' }]) })
    expect(panel().textContent).toContain('In the chat now')

    await act(async () => { host.querySelector('[aria-label="Quick replies"] button').click() })
    const box = host.querySelector('#agent-reply')
    expect(box.value).toMatch(/looking into this now/)
    repo.staffReply.mockResolvedValue({})
    await act(async () => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    await flush()
    expect(repo.staffReply).toHaveBeenCalledWith('b', expect.stringMatching(/looking into this now/))

    repo.assign.mockResolvedValue({})
    await act(async () => { button('Take chat').click() })
    await flush()
    expect(repo.assign).toHaveBeenCalledWith('b', 'me')
    repo.setStatus.mockResolvedValue({})
    await act(async () => { button('Resolve').click() })
    await flush()
    expect(repo.setStatus).toHaveBeenCalledWith('b', 'resolved', null)
  })

  it('supervisors read chats but cannot reply, and are never counted as online', async () => {
    repo.role.mockResolvedValue('support_supervisor')
    repo.conversation.mockResolvedValue({ ...CONVO(), can_act: false })
    await render()
    expect(repo.heartbeat).not.toHaveBeenCalled()
    await act(async () => { bubble().click() })
    await act(async () => { button('Where is pricing?').click() })
    await flush()
    expect(host.querySelector('#agent-reply')).toBeNull()
    expect(panel().textContent).toContain('Supervisors can read chats but not reply.')
  })

  // carehub_20270406
  it('a chat routed to me is tagged and announced, even before the customer writes again; agents can attach files', async () => {
    await render()
    const sub = rt.subs.find((s) => s.spec.table === 'support_tickets')
    repo.inbox.mockResolvedValue(ROWS().map((r) => (r.id === 'c' ? { ...r, assignee_user_id: 'me', assignee_name: 'Me' } : r)))
    await act(async () => { sub.onRow({}) })
    await act(async () => { await new Promise((r) => setTimeout(r, 200)) })
    expect(alerts.chime).toHaveBeenCalledTimes(1)
    expect(alerts.desktop).toHaveBeenCalledWith('New chat assigned to you', 'Chi: Thanks')
    await act(async () => { bubble().click() })
    const chi = [...panel().querySelectorAll('li')].find((li) => li.textContent.includes('Chi'))
    expect(chi.textContent).toContain('Assigned to you')
    expect(panel().querySelectorAll('li')[0].textContent).not.toContain('Assigned to you')

    repo.conversation.mockResolvedValue({ ...CONVO(), agent_events: [{ at: ago(4), joined: 'Me', left: null }] })
    await act(async () => { button('Where is pricing?').click() })
    await flush()
    expect(button('Attach a picture or PDF')).toBeTruthy()
    expect(panel().querySelector('[role="log"]').textContent).toContain('Me joined the chat')
  })
})
