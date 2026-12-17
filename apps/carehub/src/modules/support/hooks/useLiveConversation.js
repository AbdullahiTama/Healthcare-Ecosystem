// Keeps one support conversation up to date, fast (carehub_20270404, carehub_20270405).
//
// Three sources of "something changed", all used only as a signal to re-read the conversation through the normal
// function (support_conversation, or the guest API), which decides what the viewer may see:
//   * the database's own broadcast on 'support-live:<live_key>' when a visible message arrives or the status or
//     assignee changes. It works for visitors who are not signed in too;
//   * postgres_changes on support_messages / support_tickets for signed-in viewers (RLS-filtered), as a second path;
//   * polling: every 10 s while nothing live is connected, every 4 s while the other side is in the chat (a safety
//     net for a quick back-and-forth), and every 30 s otherwise.
// The same broadcast channel carries typing indicators and presence ("who is in the chat") between the browsers.

import { useCallback, useEffect, useRef, useState } from 'react'
import { subscribeChanges, openLiveChannel } from '../../../lib/realtime'
import { readableError } from '../services/support'

export const POLL_WHEN_LIVE_MS = 30000
export const POLL_WHEN_OFFLINE_MS = 10000
export const POLL_WHEN_PEER_PRESENT_MS = 4000
export const TYPING_SHOWN_MS = 5000
export const TYPING_SEND_EVERY_MS = 2000
const SIGNAL_DEBOUNCE_MS = 100

const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

// role: 'customer' | 'support' (who this browser is in the chat). postgres: also listen to table changes (signed in).
export function useLiveConversation(ticketId, load, { role = 'customer', postgres = true } = {}) {
  const [state, setState] = useState({ loading: true, error: null, data: null })
  const [pgLive, setPgLive] = useState(false)
  const [channelLive, setChannelLive] = useState(false)
  const [peers, setPeers] = useState([])
  const [peerTypingAt, setPeerTypingAt] = useState(0)
  const loadRef = useRef(load)
  loadRef.current = load
  const seq = useRef(0)
  const channelRef = useRef(null)
  const lastTypingSent = useRef(0)

  // silent: a background refresh keeps what is on screen if it fails, so a dropped request never blanks the chat.
  const refresh = useCallback(async ({ silent = false } = {}) => {
    if (!ticketId) return
    const mine = ++seq.current
    if (!silent) setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const data = await loadRef.current(ticketId)
      if (mine === seq.current) setState({ loading: false, error: null, data })
    } catch (err) {
      if (mine !== seq.current) return
      if (silent) console.warn('[support] background refresh failed', err?.message)
      setState((s) => (silent && s.data ? { ...s, loading: false } : { loading: false, error: readableError(err), data: null }))
    }
  }, [ticketId])

  useEffect(() => {
    const counter = seq   // a request counter, not a DOM node: bumping it makes answers still in flight stale
    setState({ loading: true, error: null, data: null })
    refresh()
    return () => { counter.current++ }   // ignore answers that arrive after the conversation changed or closed
  }, [refresh])

  // One debounced re-read for any burst of signals.
  const timer = useRef(null)
  const signal = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => refresh({ silent: true }), SIGNAL_DEBOUNCE_MS)
  }, [refresh])
  useEffect(() => () => clearTimeout(timer.current), [])

  // Table changes (signed-in viewers only: an anonymous socket receives no rows).
  useEffect(() => {
    if (!ticketId || !postgres) return undefined
    const statuses = { messages: 'connecting', ticket: 'connecting' }
    let wasDown = false
    const onStatus = (key) => (status) => {
      statuses[key] = status
      if (status === 'disconnected') wasDown = true
      // events sent while the socket was down are not replayed, so catch up once it is back
      if (status === 'live' && wasDown) { wasDown = false; signal() }
      setPgLive(statuses.messages === 'live' && statuses.ticket === 'live')
    }
    const stopMessages = subscribeChanges({ table: 'support_messages', event: '*', filter: `ticket_id=eq.${ticketId}` }, signal, onStatus('messages'))
    const stopTicket = subscribeChanges({ table: 'support_tickets', event: '*', filter: `id=eq.${ticketId}` }, signal, onStatus('ticket'))
    return () => { stopMessages(); stopTicket(); setPgLive(false) }
  }, [ticketId, postgres, signal])

  // The conversation's broadcast channel: database change signals, typing and presence.
  const liveKey = state.data?.ticket?.live_key || null
  useEffect(() => {
    if (!liveKey) return undefined
    let wasDown = false
    const ch = openLiveChannel(`support-live:${liveKey}`, {
      events: ['changed', 'typing'],
      onEvent: (event, payload) => {
        if (event === 'changed') { setPeerTypingAt(0); signal() }
        else if (event === 'typing' && payload.role && payload.role !== role) setPeerTypingAt(payload.typing === false ? 0 : Date.now())
      },
      onPresence: (list) => setPeers(list.filter((p) => p && p.role && p.role !== role)),
      onStatus: (status) => {
        if (status === 'disconnected') wasDown = true
        if (status === 'live' && wasDown) { wasDown = false; signal() }
        setChannelLive(status === 'live')
      },
    })
    ch.track({ role })
    channelRef.current = ch
    return () => { ch.stop(); channelRef.current = null; setChannelLive(false); setPeers([]); setPeerTypingAt(0) }
  }, [liveKey, role, signal])

  // The typing indicator fades on its own if the "stopped typing" signal never arrives.
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!peerTypingAt) return undefined
    const t = setTimeout(() => setTick((n) => n + 1), TYPING_SHOWN_MS + 50)
    return () => clearTimeout(t)
  }, [peerTypingAt])
  const peerTyping = peerTypingAt > 0 && Date.now() - peerTypingAt < TYPING_SHOWN_MS

  const sendTyping = useCallback((typing = true) => {
    const ch = channelRef.current
    if (!ch) return
    const now = Date.now()
    if (typing && now - lastTypingSent.current < TYPING_SEND_EVERY_MS) return
    lastTypingSent.current = typing ? now : 0
    ch.send('typing', { role, typing })
  }, [role])

  const live = pgLive || channelLive
  const peerPresent = peers.length > 0
  useEffect(() => {
    if (!ticketId) return undefined
    const tick = () => { if (visible()) refresh({ silent: true }) }
    const every = peerPresent ? POLL_WHEN_PEER_PRESENT_MS : live ? POLL_WHEN_LIVE_MS : POLL_WHEN_OFFLINE_MS
    const interval = setInterval(tick, every)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', tick) }
  }, [ticketId, live, peerPresent, refresh])

  return { ...state, live, peerPresent, peerTyping, sendTyping, reload: refresh }
}
