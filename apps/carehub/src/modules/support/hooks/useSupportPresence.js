// "Available for live chat" on the support desk (carehub_20270404).
//
// While it is on and the desk is open in a visible tab, the browser sends a heartbeat every 45 seconds. The database
// counts an agent as online for 90 seconds after the last one, so closing the tab, hiding it, losing the connection or
// switching the toggle off all take the agent offline within a minute and a half. Customers only ever see yes/no.

import { useCallback, useEffect, useState } from 'react'
import { supportRepository } from '../repositories'

export const HEARTBEAT_MS = 45000
export const AVAILABLE_KEY = 'carehub.support.availableForChat'

function readPreference() {
  try { return window.localStorage.getItem(AVAILABLE_KEY) !== 'off' } catch { return true }
}

// enabled: the signed-in person can take chats (support admin or agent). Supervisors never count as online.
export function useSupportPresence(enabled) {
  const [available, setAvailableState] = useState(readPreference)
  const [unsupported, setUnsupported] = useState(false)

  const setAvailable = useCallback((next) => {
    setAvailableState(next)
    try { window.localStorage.setItem(AVAILABLE_KEY, next ? 'on' : 'off') } catch { /* private mode: keep it for this visit */ }
  }, [])

  useEffect(() => {
    if (!enabled || unsupported) return undefined
    let stopped = false
    const beat = async (on) => {
      try { await supportRepository.heartbeat(on) }
      catch (err) {
        if (/Could not find the function/i.test(String(err?.message))) { if (!stopped) setUnsupported(true); return }
        console.warn('[support-desk] heartbeat failed', err?.message)
      }
    }
    if (!available) { beat(false); return () => { stopped = true } }
    const tick = () => { if (document.visibilityState !== 'hidden') beat(true) }
    tick()
    const interval = setInterval(tick, HEARTBEAT_MS)
    document.addEventListener('visibilitychange', tick)
    return () => {
      stopped = true
      clearInterval(interval)
      document.removeEventListener('visibilitychange', tick)
      beat(false)
    }
  }, [enabled, available, unsupported])

  return { available, setAvailable, unsupported }
}
