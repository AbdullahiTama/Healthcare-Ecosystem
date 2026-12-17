// Keeps one support conversation up to date (carehub_20270404).
//
// Realtime events on support_messages / support_tickets are used only as a signal: the conversation is always
// re-read through support_conversation(), which decides what the caller may see (internal notes, e-mail addresses).
// When the live connection is down, or the migration that publishes the tables is not applied yet, it polls instead.

import { useCallback, useEffect, useRef, useState } from 'react'
import { subscribeChanges } from '../../../lib/realtime'
import { readableError } from '../services/support'

export const POLL_WHEN_LIVE_MS = 60000
export const POLL_WHEN_OFFLINE_MS = 10000
const SIGNAL_DEBOUNCE_MS = 250

const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

export function useLiveConversation(ticketId, load) {
  const [state, setState] = useState({ loading: true, error: null, data: null })
  const [live, setLive] = useState(false)
  const loadRef = useRef(load)
  loadRef.current = load
  const seq = useRef(0)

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

  useEffect(() => {
    if (!ticketId) return undefined
    let timer = null
    const statuses = { messages: 'connecting', ticket: 'connecting' }
    let wasDown = false
    const signal = () => { clearTimeout(timer); timer = setTimeout(() => refresh({ silent: true }), SIGNAL_DEBOUNCE_MS) }
    const onStatus = (key) => (status) => {
      statuses[key] = status
      if (status === 'disconnected') wasDown = true
      const allLive = statuses.messages === 'live' && statuses.ticket === 'live'
      // events sent while the socket was down are not replayed, so catch up once it is back
      if (status === 'live' && wasDown) { wasDown = false; signal() }
      setLive(allLive)
    }
    const stopMessages = subscribeChanges({ table: 'support_messages', event: '*', filter: `ticket_id=eq.${ticketId}` }, signal, onStatus('messages'))
    const stopTicket = subscribeChanges({ table: 'support_tickets', event: '*', filter: `id=eq.${ticketId}` }, signal, onStatus('ticket'))
    return () => { clearTimeout(timer); stopMessages(); stopTicket(); setLive(false) }
  }, [ticketId, refresh])

  useEffect(() => {
    if (!ticketId) return undefined
    const tick = () => { if (visible()) refresh({ silent: true }) }
    const interval = setInterval(tick, live ? POLL_WHEN_LIVE_MS : POLL_WHEN_OFFLINE_MS)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', tick) }
  }, [ticketId, live, refresh])

  return { ...state, live, reload: refresh }
}
