import { useCallback, useEffect, useRef, useState } from 'react'
import { DEBOUNCE_MS, RETRY_MS, classifySaveError, contentKey } from './services/autosave'
import { consultationErrorMessage, toDraftPayload } from './services/consultationForm'
import { deviceBackup as defaultBackup } from './services/deviceBackup'

// Saves a consultation draft progressively, without the pharmacist pressing Save.
//
// - Every change is written to the device copy at once (deviceBackup), then sent to the database after typing
//   pauses (DEBOUNCE_MS). The device copy goes as soon as the database holds the same content.
// - Saves run one at a time, always with the latest content; a change made while a save is in flight is sent next.
// - Each save carries the revision this screen last saw. If the draft moved on elsewhere (another tab or device),
//   the database refuses (DRAFT_CONFLICT) and autosave stops with status 'conflict' instead of overwriting newer
//   work; the screen then offers "Load the saved version" or "Keep my version" (keepMine).
// - No connection: status 'offline'; retried every RETRY_MS and the moment the browser is back online.
// - Leaving: hiding the tab (phones switching apps) and unmounting (navigating away) send what is pending; closing
//   or reloading with unsaved changes asks the browser to confirm. The device copy covers what could not be sent.
// - A failure is never silent: 'error' keeps the message and the device copy, and flush() can be retried.
//
// Statuses: services/autosave.js SAVE_STATUS.
export function useConsultationAutosave({
  repository, backup = defaultBackup, scope, businessId, draftId, client, content,
  initialRevision = 0, initialPending = false, initialConflict = false,
  debounceMs = DEBOUNCE_MS, retryMs = RETRY_MS,
}) {
  const payload = toDraftPayload(content)
  const key = contentKey(client?.id, payload)

  const latest = useRef(null)
  latest.current = { key, payload, client, content }
  const props = useRef(null)
  props.current = { repository, backup, scope, businessId, draftId }

  const revision = useRef(initialRevision)
  const savedKey = useRef(initialPending || initialConflict ? null : key) // what the database holds
  const stopped = useRef(initialConflict ? 'conflict' : null) // 'conflict' | 'completed' | 'discarded'
  const force = useRef(false)
  const inFlight = useRef(null)
  const debounceTimer = useRef(null)
  const retryTimer = useRef(null)
  const mounted = useRef(true)

  const initialStatus = initialConflict ? 'conflict' : initialPending ? 'unsaved' : initialRevision > 0 ? 'saved' : 'draft'
  const [state, setState] = useState({ status: initialStatus, lastSavedAt: null, error: '' })
  const statusRef = useRef(initialStatus)
  const update = useCallback((patch) => {
    if (patch.status) statusRef.current = patch.status
    if (mounted.current) setState((s) => ({ ...s, ...patch }))
  }, [])

  const keepOnDevice = useCallback(() => {
    const { client: c, content: body } = latest.current
    const p = props.current
    if (!c || stopped.current === 'completed' || stopped.current === 'discarded') return
    p.backup.save(p.scope, { draftId: p.draftId, clientId: c.id, clientName: c.full_name || '', content: body, baseRevision: revision.current, synced: false })
  }, [])

  const saveOnce = useCallback(async () => {
    const snap = latest.current
    const p = props.current
    if (!snap.client || (stopped.current && !force.current)) return null
    if (snap.key === savedKey.current && !force.current) {
      if (statusRef.current !== 'saved' && revision.current > 0) update({ status: 'saved', error: '' })
      return { id: p.draftId, revision: revision.current }
    }
    update({ status: 'saving', error: '' })
    try {
      const r = await p.repository.saveDraft({
        id: p.draftId, businessId: p.businessId, clientId: snap.client.id, ...snap.payload,
        baseRevision: force.current ? null : revision.current,
      })
      force.current = false
      stopped.current = null
      revision.current = Number(r?.revision) || revision.current + 1
      savedKey.current = snap.key
      clearTimeout(retryTimer.current)
      if (latest.current.key === snap.key) {
        p.backup.remove(p.scope, p.draftId)
        update({ status: 'saved', lastSavedAt: Date.now(), error: '' })
      } else {
        keepOnDevice()
        update({ status: 'unsaved', lastSavedAt: Date.now() })
      }
      return r
    } catch (e) {
      force.current = false
      keepOnDevice()
      const kind = classifySaveError(e)
      if (kind === 'offline') {
        update({ status: 'offline', error: '' })
        clearTimeout(retryTimer.current)
        retryTimer.current = setTimeout(() => { flushRef.current().catch(() => {}) }, retryMs)
      } else if (kind === 'conflict' || kind === 'completed') {
        stopped.current = kind
        update({ status: kind, error: consultationErrorMessage(e) })
      } else {
        update({ status: 'error', error: consultationErrorMessage(e) })
      }
      throw e
    }
  }, [keepOnDevice, retryMs, update])

  // Sends the latest content now. `next` (optional) is content the caller has just set, sent without waiting for a
  // render. Saves are chained, so concurrent calls never race.
  const flush = useCallback((next) => {
    if (next) {
      const c = latest.current.client
      const nextPayload = toDraftPayload(next)
      latest.current = { key: contentKey(c?.id, nextPayload), payload: nextPayload, client: c, content: next }
      keepOnDevice()
    }
    clearTimeout(debounceTimer.current)
    const run = (inFlight.current || Promise.resolve()).catch(() => null).then(() => saveOnce())
    inFlight.current = run
    run.catch(() => null).then(() => { if (inFlight.current === run) inFlight.current = null })
    return run
  }, [keepOnDevice, saveOnce])
  const flushRef = useRef(flush)
  flushRef.current = flush

  // Each change: keep it on the device, then save once typing pauses.
  useEffect(() => {
    if (!client || key === savedKey.current) return
    keepOnDevice()
    if (stopped.current) return
    if (statusRef.current !== 'offline') update({ status: 'unsaved' })
    clearTimeout(debounceTimer.current)
    debounceTimer.current = setTimeout(() => { flushRef.current().catch(() => {}) }, debounceMs)
  }, [key, client, debounceMs, keepOnDevice, update])

  useEffect(() => {
    const pending = () => !!latest.current.client && latest.current.key !== savedKey.current && !stopped.current
    const onOnline = () => { if (pending()) flushRef.current().catch(() => {}) }
    const onHidden = () => { if (document.visibilityState === 'hidden' && pending()) flushRef.current().catch(() => {}) }
    const onBeforeUnload = (e) => {
      if (!pending()) return
      flushRef.current().catch(() => {})
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onHidden)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [])

  // Navigating away: send what is pending (the device copy is already written).
  useEffect(() => () => {
    mounted.current = false
    clearTimeout(debounceTimer.current)
    clearTimeout(retryTimer.current)
    if (latest.current.client && latest.current.key !== savedKey.current && !stopped.current) flushRef.current().catch(() => {})
  }, [])

  // "Keep my version" after a conflict: overwrite the database draft with what is on screen.
  const keepMine = useCallback(() => {
    force.current = true
    return flush()
  }, [flush])

  // Signed or discarded: nothing more to save, and nothing stays on the device.
  const finish = useCallback((how) => {
    stopped.current = how
    clearTimeout(debounceTimer.current)
    clearTimeout(retryTimer.current)
    savedKey.current = latest.current.key
    props.current.backup.remove(props.current.scope, props.current.draftId)
    update({ status: how === 'completed' ? 'completed' : 'saved', error: '' })
  }, [update])

  return {
    status: state.status,
    error: state.error,
    lastSavedAt: state.lastSavedAt,
    getRevision: () => revision.current,
    flush,
    keepMine,
    finish,
  }
}
