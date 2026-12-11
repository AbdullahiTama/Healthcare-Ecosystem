// The device copy of a consultation draft: the safety net under the database draft.
//
// The database draft (save_consultation_draft) is the record. This copy exists for the moments the database cannot
// be reached: no connection, a save that failed, a tab closed mid-save. It is written on every change, before the
// save is attempted, and removed once the database holds the same content. On return it is compared with the
// database draft and sent, so offline changes synchronise when the connection comes back.
//
// It holds patient data, so:
// - it is scoped to the business and the staff member (`business:staff|owner`), so a shared device never shows one
//   person's draft to another;
// - it expires after DRAFT_TTL_MS (seven days, as the ADR draft backup);
// - a deliberate sign-out removes every copy (App.jsx). A forced sign-out (expired session) keeps them, as it keeps
//   unsent field reports: that is the moment unsaved work most needs to survive.
// Every storage access is guarded: private mode or a full quota must never break the form.

const PREFIX = 'carehub_consult_draft_'
const OPEN_PREFIX = 'carehub_consult_open_'
const VERSION = 1
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000

export const backupScope = (businessId, staffId) => `${businessId || 'none'}:${staffId || 'owner'}`

function backing(storage) {
  if (storage) return storage
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch (e) { return null }
}

function keysWith(storage, prefix) {
  try {
    const keys = []
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i)
      if (typeof k === 'string' && k.startsWith(prefix)) keys.push(k)
    }
    return keys
  } catch (e) {
    return []
  }
}

export function createDeviceBackup(storageImpl) {
  const keyOf = (scope, draftId) => `${PREFIX}${scope}:${draftId}`

  function read(storage, key, now) {
    try {
      const raw = storage.getItem(key)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      if (!parsed || parsed.version !== VERSION || typeof parsed.savedAt !== 'number') return null
      if (now - parsed.savedAt > DRAFT_TTL_MS) {
        storage.removeItem(key)
        return null
      }
      return parsed
    } catch (e) {
      return null
    }
  }

  return {
    // entry: { draftId, clientId, clientName, content, baseRevision, synced }
    save(scope, entry, now = Date.now()) {
      const storage = backing(storageImpl)
      if (!storage || !entry?.draftId) return false
      try {
        storage.setItem(keyOf(scope, entry.draftId), JSON.stringify({ ...entry, version: VERSION, savedAt: now }))
        return true
      } catch (e) {
        return false
      }
    },
    load(scope, draftId, now = Date.now()) {
      const storage = backing(storageImpl)
      return storage ? read(storage, keyOf(scope, draftId), now) : null
    },
    remove(scope, draftId) {
      const storage = backing(storageImpl)
      try { storage?.removeItem(keyOf(scope, draftId)) } catch (e) { /* storage unavailable: nothing to remove */ }
    },
    // Every copy of this person, newest first: drafts never sent (created offline) are found here.
    list(scope, now = Date.now()) {
      const storage = backing(storageImpl)
      if (!storage) return []
      return keysWith(storage, `${PREFIX}${scope}:`)
        .map((k) => read(storage, k, now))
        .filter(Boolean)
        .sort((a, b) => b.savedAt - a.savedAt)
    },
    // Is there a change on this device that the database does not have yet (any person)?
    hasUnsynced(now = Date.now()) {
      const storage = backing(storageImpl)
      if (!storage) return false
      return keysWith(storage, PREFIX).some((k) => {
        const e = read(storage, k, now)
        return e && e.synced === false
      })
    },
    // The draft this person had open, so returning to New Consultation reopens it where they stopped.
    setOpen(scope, draftId) {
      const storage = backing(storageImpl)
      try {
        if (draftId) storage?.setItem(OPEN_PREFIX + scope, draftId)
        else storage?.removeItem(OPEN_PREFIX + scope)
      } catch (e) { /* storage unavailable: the draft list still offers the draft */ }
    },
    getOpen(scope) {
      const storage = backing(storageImpl)
      try { return storage?.getItem(OPEN_PREFIX + scope) || null } catch (e) { return null }
    },
  }
}

export const deviceBackup = createDeviceBackup()

// Deliberate sign-out: no consultation stays on a shared device.
export function clearAllConsultationBackups(storageImpl) {
  const storage = backing(storageImpl)
  if (!storage) return
  ;[...keysWith(storage, PREFIX), ...keysWith(storage, OPEN_PREFIX)].forEach((k) => {
    try { storage.removeItem(k) } catch (e) { /* best effort: keep clearing the rest */ }
  })
}

export const hasUnsyncedConsultations = (storageImpl) => createDeviceBackup(storageImpl).hasUnsynced()
