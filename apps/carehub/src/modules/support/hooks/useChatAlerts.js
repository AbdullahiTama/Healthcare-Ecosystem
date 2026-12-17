// Attention helpers for live chat: a short chime, a "(3)" prefix on the tab title, and a desktop notification while
// the tab is in the background. Sounds and notifications are preferences of this browser; desktop notifications
// need the person's permission, asked for only when they press the button that turns them on.

import { useCallback, useEffect, useState } from 'react'

export const SOUND_KEY = 'carehub.support.sound'
let audio = null

export function playChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    audio = audio || new Ctx()
    if (audio.state === 'suspended') audio.resume().catch(() => {})
    const now = audio.currentTime
    ;[[880, 0], [1320, 0.12]].forEach(([freq, at]) => {
      const osc = audio.createOscillator()
      const gain = audio.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, now + at)
      gain.gain.exponentialRampToValueAtTime(0.12, now + at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.25)
      osc.connect(gain).connect(audio.destination)
      osc.start(now + at)
      osc.stop(now + at + 0.3)
    })
  } catch { /* audio is a nicety; browsers may block it until the person interacts with the page */ }
}

export function notifyDesktop(title, body) {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted' || document.visibilityState !== 'hidden') return
    const n = new Notification(title, { body, tag: 'carehub-support' })
    n.onclick = () => { window.focus(); n.close() }
  } catch { /* not supported here */ }
}

// Prefix the tab title with the number of chats waiting, and restore it afterwards.
export function useTitleBadge(count) {
  useEffect(() => {
    if (!count) return undefined
    const base = document.title.replace(/^\(\d+\)\s*/, '')
    document.title = `(${count}) ${base}`
    return () => { document.title = document.title.replace(/^\(\d+\)\s*/, '') }
  }, [count])
}

export function useSoundPreference(defaultOn = true) {
  const [on, setOn] = useState(() => {
    try { const v = window.localStorage.getItem(SOUND_KEY); return v === null ? defaultOn : v === 'on' } catch { return defaultOn }
  })
  const set = useCallback((next) => {
    setOn(next)
    try { window.localStorage.setItem(SOUND_KEY, next ? 'on' : 'off') } catch { /* keep for this visit */ }
  }, [])
  return [on, set]
}

export function useDesktopAlerts() {
  const supported = typeof Notification !== 'undefined'
  const [permission, setPermission] = useState(supported ? Notification.permission : 'unsupported')
  const request = useCallback(async () => {
    if (!supported) return
    try { setPermission(await Notification.requestPermission()) } catch { /* the browser refused to ask */ }
  }, [supported])
  return { permission, request }
}

// Per-browser "seen up to" marks for conversations, so a reply shows as unread until it is opened.
const SEEN_KEY = 'carehub.support.seen'
export function seenMap() { try { return JSON.parse(window.localStorage.getItem(SEEN_KEY) || '{}') || {} } catch { return {} } }
export function markSeen(id, at) {
  if (!id || !at) return
  try {
    const map = seenMap()
    if (map[id] && new Date(map[id]) >= new Date(at)) return
    map[id] = at
    const entries = Object.entries(map).sort((a, b) => new Date(b[1]) - new Date(a[1])).slice(0, 100)
    window.localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch { /* nothing to remember */ }
}
// Unread: the latest message is from support and newer than what this browser has seen.
export function unreadRows(rows) {
  const seen = seenMap()
  return (Array.isArray(rows) ? rows : []).filter((r) => r.last_author === 'support' && r.status !== 'closed'
    && (!seen[r.id] || new Date(r.last_activity_at) > new Date(seen[r.id])))
}
