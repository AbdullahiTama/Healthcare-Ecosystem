// Help chat for visitors who are not signed in (carehub_20270405). Everything goes through POST /api/support-guest.
//
// The chat token is the visitor's only key to a conversation. It stays in this browser's localStorage (it is never
// put in a URL or an e-mail), so the visitor can come back to the chat later on the same device. At most
// GUEST_KEEP conversations are remembered; the visitor's name and e-mail are remembered to prefill the next chat.

import { uploadFiles, cachedLink, displayName } from '../services/attachments'

export const GUEST_STORE_KEY = 'carehub.support.guestChats'
export const GUEST_PROFILE_KEY = 'carehub.support.guestProfile'
export const GUEST_KEEP = 10

const readJson = (key, fallback) => {
  try { const v = JSON.parse(window.localStorage.getItem(key) || 'null'); return v ?? fallback } catch { return fallback }
}
const writeJson = (key, value) => { try { window.localStorage.setItem(key, JSON.stringify(value)) } catch { /* private mode: this visit only */ } }

export const guestChats = () => {
  const list = readJson(GUEST_STORE_KEY, [])
  return Array.isArray(list) ? list.filter((c) => c && typeof c.token === 'string' && typeof c.id === 'string') : []
}
const saveChats = (list) => writeJson(GUEST_STORE_KEY, list.slice(0, GUEST_KEEP))
const updateChat = (id, patch) => saveChats(guestChats().map((c) => (c.id === id ? { ...c, ...patch } : c)))
export const guestProfile = () => readJson(GUEST_PROFILE_KEY, {}) || {}
export const forgetGuestChats = () => { try { window.localStorage.removeItem(GUEST_STORE_KEY); window.localStorage.removeItem(GUEST_PROFILE_KEY) } catch { /* nothing to forget */ } }

async function post(body, fetchImpl) {
  const res = await fetchImpl('/api/support-guest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) { const err = new Error(data.error || `Request failed (${res.status})`); err.status = res.status; throw err }
  return data
}

export function createGuestRepository({ fetchImpl = (...a) => fetch(...a) } = {}) {
  const tokenFor = (id) => {
    const chat = guestChats().find((c) => c.id === id)
    if (!chat) { const err = new Error('Conversation not found.'); err.status = 404; throw err }
    return chat.token
  }
  return {
    // The list shows what this browser remembers, newest first, with the last status it saw.
    list: async () => guestChats().map((c) => ({
      id: c.id, reference: c.reference, subject: c.subject, status: c.status || 'open', last_activity_at: c.last_activity_at || c.created_at,
      live_key: c.live_key, last_author: c.last_author,
    })),
    start: async ({ name, email, category, message, website = '' }) => {
      const data = await post({ action: 'start', name, email, category, message, website }, fetchImpl)
      writeJson(GUEST_PROFILE_KEY, { name, email })
      saveChats([{ token: data.token, id: data.id, reference: data.reference, subject: data.subject, live_key: data.live_key,
        created_at: data.created_at || new Date().toISOString(), status: 'open', last_author: 'customer' }, ...guestChats()])
      return { id: data.id, reference: data.reference, subject: data.subject, live_key: data.live_key }
    },
    conversation: async (id) => {
      try {
        const data = await post({ action: 'conversation', token: tokenFor(id) }, fetchImpl)
        const last = data.messages?.[data.messages.length - 1]
        updateChat(id, { status: data.ticket?.status, last_activity_at: data.ticket?.last_activity_at, live_key: data.ticket?.live_key, last_author: last?.author_kind })
        return data
      } catch (err) {
        // A conversation the server no longer knows (or a corrupted token) is dropped from this browser.
        if (err.status === 404) saveChats(guestChats().filter((c) => c.id !== id))
        throw err
      }
    },
    // Files (carehub_20270406): the API checks the chat and hands out a one-time upload link for a path it chose;
    // the browser sends the file straight to storage with it.
    reply: async (id, message, files = []) => {
      if (!files.length) return post({ action: 'reply', token: tokenFor(id), message }, fetchImpl)
      const list = await uploadFiles(files, async (file) => {
        const slot = await post({ action: 'upload', token: tokenFor(id), type: file.type }, fetchImpl)
        const res = await fetchImpl(slot.signed_url, { method: 'PUT', headers: { 'Content-Type': file.type, 'x-upsert': 'false' }, body: file })
        if (!res.ok) { const err = new Error(`Could not upload ${displayName(file.name)} (${res.status}).`); err.status = res.status; throw err }
        return slot.path
      })
      return post({ action: 'reply', token: tokenFor(id), message: message || '', files: list }, fetchImpl)
    },
    fileUrl: (id, attachment) => cachedLink(`guest:${attachment.id}`, async () => (await post({ action: 'file', token: tokenFor(id), id: attachment.id }, fetchImpl)).url),
  }
}

export const guestRepository = createGuestRepository()
