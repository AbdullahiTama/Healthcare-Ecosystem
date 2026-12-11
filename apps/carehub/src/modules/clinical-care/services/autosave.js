// Autosave rules for consultation drafts: the statuses the pharmacist sees, how a failed save is classified, and
// how a device copy is reconciled with the database draft when a draft is opened. Pure functions.

// Statuses, in the words the request uses (Saving, Saved, Unsaved Changes, Draft), plus the failure states that
// must never be silent.
export const SAVE_STATUS = {
  draft: { label: 'Draft', tone: 'neutral', detail: 'Changes save automatically as you type.' },
  unsaved: { label: 'Unsaved changes', tone: 'warning', detail: 'Saving shortly. Your changes are kept on this device meanwhile.' },
  saving: { label: 'Saving…', tone: 'info', detail: 'Saving your changes.' },
  saved: { label: 'Saved', tone: 'success', detail: 'All changes are saved to your account.' },
  offline: { label: 'Offline: kept on this device', tone: 'warning', detail: 'No connection. Your changes are kept on this device and will be saved when you are back online.' },
  error: { label: 'Not saved', tone: 'danger', detail: 'The last save did not go through. Your changes are kept on this device.' },
  conflict: { label: 'Changed elsewhere', tone: 'danger', detail: 'This draft was changed on another tab or device. Choose which version to keep.' },
  completed: { label: 'Completed', tone: 'success', detail: 'This consultation has been completed and signed.' },
}

// Which statuses mean the database does not yet hold what is on screen.
export const isPending = (status) => status === 'unsaved' || status === 'saving' || status === 'offline' || status === 'error' || status === 'conflict'

// A failed save: 'offline' (retry by itself), 'conflict', 'completed' (signed elsewhere), 'session', or 'error'.
export function classifySaveError(error, online = typeof navigator === 'undefined' ? true : navigator.onLine !== false) {
  const m = String(error?.message || '')
  if (/DRAFT_CONFLICT/.test(m)) return 'conflict'
  if (/CONSULT_SIGNED/.test(m)) return 'completed'
  if (/Session expired/i.test(m)) return 'session'
  const status = /^Supabase error \((\d{3})\)/.exec(m)
  if (!status) return !online || /fetch|network|load failed|timed? ?out|abort/i.test(m) || error?.name === 'TypeError' ? 'offline' : 'error'
  const code = Number(status[1])
  return code >= 500 || code === 408 || code === 429 ? 'offline' : 'error'
}

// How long to wait before retrying an 'offline' save (the browser's online event also retries at once).
export const RETRY_MS = 15000
// How long typing must pause before a save is sent.
export const DEBOUNCE_MS = 1200

// What to open when a draft is opened, given the database draft (or null: never reached the database) and the
// device copy (or null). Returns { content, revision, pending, conflict, source }.
//   - no device copy, or it is already in the database: the database draft;
//   - a device copy made on top of the database's current revision: the device copy, to be sent now;
//   - a device copy made on top of an older revision (the draft was saved elsewhere since): a conflict, shown with
//     the device copy on screen so nothing typed is lost;
//   - no database draft: the device copy (created offline), to be sent now.
export function reconcileDraft(server, local, sameContent) {
  if (!local) return server ? { content: server.content, revision: server.revision, pending: false, conflict: false, source: 'server' } : null
  if (!server) return { content: local.content, revision: 0, pending: true, conflict: false, source: 'device' }
  if (local.synced || sameContent(local, server)) {
    return { content: server.content, revision: server.revision, pending: false, conflict: false, source: 'server' }
  }
  if ((local.baseRevision || 0) === server.revision) {
    return { content: local.content, revision: server.revision, pending: true, conflict: false, source: 'device' }
  }
  return { content: local.content, revision: local.baseRevision || 0, pending: true, conflict: true, source: 'device', serverRevision: server.revision }
}

// A stable text form of what a save sends, to tell whether anything changed since the last save.
export const contentKey = (clientId, payload) => JSON.stringify([clientId || null, payload])
