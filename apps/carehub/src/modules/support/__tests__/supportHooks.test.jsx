// useLiveConversation (realtime as a signal, polling as the fallback, catch-up after a reconnect, background failures
// keep what is shown) and useSupportPresence (heartbeats only for admins and agents, off when switched off or unmounted,
// quiet when the database does not have the function yet).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const repo = vi.hoisted(() => ({ heartbeat: vi.fn() }))
vi.mock('../repositories', () => ({ supportRepository: repo }))
const rt = vi.hoisted(() => ({ subs: [], channels: [] }))
vi.mock('../../../lib/realtime', () => ({
  subscribeChanges: vi.fn((spec, onRow, onStatus) => { const s = { spec, onRow, onStatus, stopped: false }; rt.subs.push(s); onStatus('connecting'); return () => { s.stopped = true } }),
  openLiveChannel: vi.fn((topic, opts) => {
    const c = { topic, opts, sent: [], tracked: null, stopped: false }
    c.send = (e, p) => c.sent.push([e, p]); c.track = (st) => { c.tracked = st }; c.stop = () => { c.stopped = true }
    rt.channels.push(c); return c
  }),
}))

import { useLiveConversation, POLL_WHEN_LIVE_MS, POLL_WHEN_OFFLINE_MS, POLL_WHEN_PEER_PRESENT_MS, TYPING_SHOWN_MS } from '../hooks/useLiveConversation'
import { useSupportPresence, HEARTBEAT_MS, AVAILABLE_KEY } from '../hooks/useSupportPresence'

let host, root, result
const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
function Live({ id, load, opts }) { result = useLiveConversation(id, load, opts); return null }
function Presence({ enabled }) { result = useSupportPresence(enabled); return null }
const render = (el) => act(async () => { root.render(el) })
const setStatus = (status) => act(async () => { for (const s of rt.subs) s.onStatus(status) })

beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div'); root = createRoot(host)
  rt.subs.length = 0
  rt.channels.length = 0
  repo.heartbeat.mockReset().mockResolvedValue(true)
  window.localStorage.clear()
})
afterEach(() => { act(() => root.unmount()); vi.useRealTimers() })

describe('useLiveConversation', () => {
  it('loads, then re-reads on a realtime signal instead of trusting the event', async () => {
    const load = vi.fn().mockResolvedValue({ messages: [1] })
    await render(<Live id='t1' load={load} />)
    await advance(0)
    expect(result.data).toEqual({ messages: [1] })
    expect(rt.subs.map((s) => [s.spec.table, s.spec.filter])).toEqual([['support_messages', 'ticket_id=eq.t1'], ['support_tickets', 'id=eq.t1']])
    load.mockResolvedValue({ messages: [1, 2] })
    await act(async () => { rt.subs[0].onRow({ new: { body: 'ignored' } }); rt.subs[0].onRow({}) })
    await advance(300)
    expect(load).toHaveBeenCalledTimes(2)   // two events, one debounced re-read
    expect(result.data).toEqual({ messages: [1, 2] })
  })

  it('polls quickly while not live and slowly once live; catches up after a reconnect', async () => {
    const load = vi.fn().mockResolvedValue({ messages: [] })
    await render(<Live id='t1' load={load} />)
    await advance(0)
    expect(load).toHaveBeenCalledTimes(1)
    await advance(POLL_WHEN_OFFLINE_MS)
    expect(load).toHaveBeenCalledTimes(2)
    await setStatus('live')
    expect(result.live).toBe(true)
    await advance(POLL_WHEN_OFFLINE_MS * 2)
    expect(load).toHaveBeenCalledTimes(2)
    await advance(POLL_WHEN_LIVE_MS)
    expect(load).toHaveBeenCalledTimes(3)
    await setStatus('disconnected')
    expect(result.live).toBe(false)
    await setStatus('live')
    await advance(300)
    expect(load).toHaveBeenCalledTimes(4)   // the catch-up read
  })

  it('keeps the conversation on screen when a background refresh fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const load = vi.fn().mockResolvedValueOnce({ messages: [1] }).mockRejectedValue(new Error('network'))
    await render(<Live id='t1' load={load} />)
    await advance(POLL_WHEN_OFFLINE_MS)
    expect(result.data).toEqual({ messages: [1] })
    expect(result.error).toBeNull()
  })

  it('shows a first-load error, and unsubscribes on unmount', async () => {
    const load = vi.fn().mockRejectedValue(new Error('Supabase error (403): permission denied for function'))
    await render(<Live id='t1' load={load} />)
    await advance(0)
    expect(result.error).toBe('You do not have permission to do this.')
    act(() => root.unmount())
    root = createRoot(host)
    expect(rt.subs.every((s) => s.stopped)).toBe(true)
  })
})

describe('useLiveConversation: the conversation channel', () => {
  const withKey = (extra = {}) => ({ ticket: { live_key: 'k1' }, messages: [], ...extra })

  it('joins support-live:<live_key> as its role and re-reads on the database signal', async () => {
    const load = vi.fn().mockResolvedValue(withKey())
    await render(<Live id='t1' load={load} opts={{ role: 'support' }} />)
    await advance(0)
    const ch = rt.channels[0]
    expect(ch.topic).toBe('support-live:k1')
    expect(ch.tracked).toEqual({ role: 'support' })
    await act(async () => { ch.opts.onEvent('changed', {}) })
    await advance(150)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('visitors use only the channel: no table subscriptions', async () => {
    const load = vi.fn().mockResolvedValue(withKey())
    await render(<Live id='t1' load={load} opts={{ role: 'customer', postgres: false }} />)
    await advance(0)
    expect(rt.subs).toHaveLength(0)
    expect(rt.channels).toHaveLength(1)
    await act(async () => { rt.channels[0].opts.onStatus('live') })
    expect(result.live).toBe(true)
  })

  it('shows the other side typing (not its own), and the indicator fades on its own', async () => {
    const load = vi.fn().mockResolvedValue(withKey())
    await render(<Live id='t1' load={load} opts={{ role: 'customer', postgres: false }} />)
    await advance(0)
    const ch = rt.channels[0]
    await act(async () => { ch.opts.onEvent('typing', { role: 'customer', typing: true }) })
    expect(result.peerTyping).toBe(false)
    await act(async () => { ch.opts.onEvent('typing', { role: 'support', typing: true }) })
    expect(result.peerTyping).toBe(true)
    await advance(TYPING_SHOWN_MS + 100)
    expect(result.peerTyping).toBe(false)
  })

  it('sends typing at most every two seconds', async () => {
    const load = vi.fn().mockResolvedValue(withKey())
    await render(<Live id='t1' load={load} opts={{ role: 'customer', postgres: false }} />)
    await advance(0)
    await act(async () => { result.sendTyping(true); result.sendTyping(true); result.sendTyping(true) })
    expect(rt.channels[0].sent).toEqual([['typing', { role: 'customer', typing: true }]])
    await advance(2100)
    await act(async () => { result.sendTyping(true) })
    expect(rt.channels[0].sent).toHaveLength(2)
  })

  it('polls every few seconds while the other side is in the chat', async () => {
    const load = vi.fn().mockResolvedValue(withKey())
    await render(<Live id='t1' load={load} opts={{ role: 'customer', postgres: false }} />)
    await advance(0)
    await act(async () => { rt.channels[0].opts.onStatus('live'); rt.channels[0].opts.onPresence([{ role: 'support' }]) })
    expect(result.peerPresent).toBe(true)
    const before = load.mock.calls.length
    await advance(POLL_WHEN_PEER_PRESENT_MS * 2)
    expect(load.mock.calls.length - before).toBe(2)
  })
})

describe('useSupportPresence', () => {
  it('sends heartbeats while available and the tab is visible, and goes offline on unmount', async () => {
    await render(<Presence enabled />)
    await advance(0)
    expect(repo.heartbeat).toHaveBeenLastCalledWith(true)
    await advance(HEARTBEAT_MS)
    expect(repo.heartbeat).toHaveBeenCalledTimes(2)
    act(() => root.unmount())
    root = createRoot(host)
    expect(repo.heartbeat).toHaveBeenLastCalledWith(false)
  })

  it('switching off goes offline at once, stops the heartbeats and is remembered', async () => {
    await render(<Presence enabled />)
    await advance(0)
    await act(async () => { result.setAvailable(false) })
    expect(repo.heartbeat).toHaveBeenLastCalledWith(false)
    const calls = repo.heartbeat.mock.calls.length
    await advance(HEARTBEAT_MS * 3)
    expect(repo.heartbeat.mock.calls.length).toBe(calls)
    expect(window.localStorage.getItem(AVAILABLE_KEY)).toBe('off')
  })

  it('pauses while the tab is hidden', async () => {
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await render(<Presence enabled />)
    await advance(HEARTBEAT_MS * 2)
    expect(repo.heartbeat).not.toHaveBeenCalled()
    vis.mockReturnValue('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(repo.heartbeat).toHaveBeenCalledWith(true)
    vis.mockRestore()
  })

  it('keeps every switch in this browser in step (desk and agent bubble)', async () => {
    let other
    function Two() { result = useSupportPresence(true); other = useSupportPresence(true); return null }
    await render(<Two />)
    await advance(0)
    await act(async () => { result.setAvailable(false) })
    expect(other.available).toBe(false)
  })

  it('does nothing for supervisors and customers', async () => {
    await render(<Presence enabled={false} />)
    await advance(HEARTBEAT_MS * 2)
    expect(repo.heartbeat).not.toHaveBeenCalled()
  })

  it('hides itself quietly when the database does not have live chat yet', async () => {
    repo.heartbeat.mockRejectedValue(new Error('Supabase error (404): Could not find the function public.support_heartbeat'))
    await render(<Presence enabled />)
    await advance(0)
    expect(result.unsupported).toBe(true)
    const calls = repo.heartbeat.mock.calls.length
    await advance(HEARTBEAT_MS * 2)
    expect(repo.heartbeat.mock.calls.length).toBe(calls)
  })
})
