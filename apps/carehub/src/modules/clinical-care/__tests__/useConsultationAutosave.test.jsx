// Autosave of a consultation draft: saved to the database without pressing Save, one save at a time, never lost when
// the connection drops, never overwriting a newer version saved elsewhere, and sent on the way out.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { useConsultationAutosave } from '../useConsultationAutosave'
import { createDeviceBackup } from '../services/deviceBackup'
import { emptyConsultation } from '../services/consultationForm'
import { memoryStorage } from '../../../test/memoryStorage.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const CLIENT = { id: 'c1', full_name: 'Ada Obi' }
const SCOPE = 'biz:staff-1'
const DEBOUNCE = 1000
const RETRY = 5000

// A database stand-in: keeps revisions, refuses a stale base revision as save_consultation_draft does.
function fakeRepository() {
  const db = { revision: 0, data: null, calls: [], fail: null, hold: null }
  const repository = {
    saveDraft: vi.fn(async (args) => {
      db.calls.push(args)
      if (db.hold) await db.hold
      if (db.fail) throw db.fail
      if (args.baseRevision !== null && args.baseRevision !== db.revision) throw new Error('Supabase error (409): DRAFT_CONFLICT: changed elsewhere')
      db.revision += 1
      db.data = args.data
      return { id: args.id, revision: db.revision }
    }),
  }
  return { db, repository }
}

let host, root, api, setContent
function Harness(props) {
  const [content, set] = props.useState
  setContent = set
  api = useConsultationAutosave({ ...props.options, content })
  return <div data-status={api.status} />
}

async function mount(options, initial = emptyConsultation({ today: '2026-12-11' })) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const { useState } = await import('react')
  function Wrapper() {
    const state = useState(initial)
    return <Harness useState={state} options={options} />
  }
  await act(async () => { root.render(<Wrapper />) })
}
const type = async (fn) => { await act(async () => { setContent(fn) }) }
const advance = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const withVitals = (bp) => (c) => ({ ...c, data: { ...c.data, vitals: { ...c.data.vitals, bp } } })

describe('useConsultationAutosave', () => {
  let storage, backup, db, repository
  beforeEach(() => {
    vi.useFakeTimers()
    storage = memoryStorage()
    backup = createDeviceBackup(storage)
    ;({ db, repository } = fakeRepository())
  })
  afterEach(async () => {
    if (root) await act(async () => root.unmount())
    host?.remove()
    root = null
    vi.useRealTimers()
  })
  const options = (extra = {}) => ({ repository, backup, scope: SCOPE, businessId: 'biz', draftId: 'd1', client: CLIENT, debounceMs: DEBOUNCE, retryMs: RETRY, ...extra })

  it('creates a new draft in the database as soon as the patient is chosen, then saves each pause in typing', async () => {
    await mount(options({ initialPending: true }))
    expect(api.status).toBe('unsaved')
    expect(backup.load(SCOPE, 'd1')).toMatchObject({ clientId: 'c1', synced: false })
    await advance(DEBOUNCE)
    expect(db.calls).toHaveLength(1)
    expect(db.calls[0]).toMatchObject({ id: 'd1', businessId: 'biz', clientId: 'c1', baseRevision: 0, consultation_type: 'pharmacy' })
    expect(api.status).toBe('saved')
    expect(backup.load(SCOPE, 'd1')).toBeNull()

    await type(withVitals('120/80'))
    expect(api.status).toBe('unsaved')
    expect(backup.load(SCOPE, 'd1').content.data.vitals.bp).toBe('120/80')
    await advance(DEBOUNCE / 2)
    await type(withVitals('120/85'))
    await advance(DEBOUNCE)
    expect(db.calls).toHaveLength(2)
    expect(db.calls[1].baseRevision).toBe(1)
    expect(db.data.vitals.bp).toBe('120/85')
    expect(api.status).toBe('saved')
  })

  it('sends a change made during a save next, at the new revision, never two saves at once', async () => {
    await mount(options({ initialRevision: 3 }))
    db.revision = 3
    let release
    db.hold = new Promise((r) => { release = r })
    await type(withVitals('110/70'))
    await advance(DEBOUNCE)
    expect(api.status).toBe('saving')
    await type(withVitals('110/75'))
    await act(async () => { api.flush().catch(() => {}) })
    expect(db.calls).toHaveLength(1)
    db.hold = null
    await act(async () => { release() })
    await advance(0)
    expect(db.calls).toHaveLength(2)
    expect(db.calls.map((c) => c.baseRevision)).toEqual([3, 4])
    expect(db.data.vitals.bp).toBe('110/75')
    expect(api.status).toBe('saved')
  })

  it('keeps working offline: the change stays on the device and is saved when the connection returns', async () => {
    await mount(options({ initialRevision: 1 }))
    db.revision = 1
    db.fail = new TypeError('Failed to fetch')
    await type(withVitals('130/90'))
    await advance(DEBOUNCE)
    expect(api.status).toBe('offline')
    expect(backup.load(SCOPE, 'd1')).toMatchObject({ synced: false, baseRevision: 1 })
    expect(backup.load(SCOPE, 'd1').content.data.vitals.bp).toBe('130/90')
    db.fail = null
    await advance(RETRY)
    expect(api.status).toBe('saved')
    expect(db.data.vitals.bp).toBe('130/90')
    expect(backup.load(SCOPE, 'd1')).toBeNull()
  })

  it('saves at once when the browser reports it is back online', async () => {
    await mount(options({ initialRevision: 1 }))
    db.revision = 1
    db.fail = new TypeError('Failed to fetch')
    await type(withVitals('140/90'))
    await advance(DEBOUNCE)
    db.fail = null
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await advance(0)
    expect(api.status).toBe('saved')
    expect(db.calls).toHaveLength(2)
  })

  it('stops on a version saved elsewhere instead of overwriting it, and "keep mine" overwrites deliberately', async () => {
    await mount(options({ initialRevision: 1 }))
    db.revision = 2 // saved on another device since this one opened it
    await type(withVitals('100/60'))
    await advance(DEBOUNCE)
    expect(api.status).toBe('conflict')
    expect(backup.load(SCOPE, 'd1').content.data.vitals.bp).toBe('100/60')
    await type(withVitals('100/65'))
    await advance(DEBOUNCE * 3)
    expect(db.calls).toHaveLength(1)
    await act(async () => { await api.keepMine() })
    expect(db.calls[1].baseRevision).toBeNull()
    expect(db.data.vitals.bp).toBe('100/65')
    expect(api.status).toBe('saved')
  })

  it('shows a refused save as an error with the reason, keeps the work, and saves again on request', async () => {
    await mount(options({ initialRevision: 1 }))
    db.revision = 1
    db.fail = new Error('Supabase error (400): CONSULT_TOO_LARGE: too big')
    await type(withVitals('90/60'))
    await advance(DEBOUNCE)
    expect(api.status).toBe('error')
    expect(api.error).toMatch(/too large/)
    expect(backup.load(SCOPE, 'd1')).not.toBeNull()
    db.fail = null
    await act(async () => { await api.flush() })
    expect(api.status).toBe('saved')
  })

  it('sends what is pending when the screen is left, before the pause in typing is over', async () => {
    await mount(options({ initialRevision: 1 }))
    db.revision = 1
    await type(withVitals('125/80'))
    expect(db.calls).toHaveLength(0)
    await act(async () => root.unmount())
    root = null
    await advance(0)
    expect(db.calls).toHaveLength(1)
    expect(db.data.vitals.bp).toBe('125/80')
  })

  it('asks before the tab closes with unsaved changes, and sends them meanwhile', async () => {
    await mount(options({ initialRevision: 1 }))
    db.revision = 1
    const quiet = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(quiet)
    expect(quiet.defaultPrevented).toBe(false)
    await type(withVitals('125/85'))
    const ev = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    await advance(0)
    expect(db.data.vitals.bp).toBe('125/85')
  })

  it('sends pending changes when the tab is hidden (a phone switching apps)', async () => {
    await mount(options({ initialRevision: 1 }))
    db.revision = 1
    await type(withVitals('118/76'))
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await advance(0)
    visibility.mockRestore()
    expect(db.data.vitals.bp).toBe('118/76')
    expect(db.calls).toHaveLength(1)
  })

  it('does nothing more once completed: no saves, no device copy', async () => {
    await mount(options({ initialRevision: 1 }))
    db.revision = 1
    await type(withVitals('120/70'))
    await act(async () => { api.finish('completed') })
    expect(api.status).toBe('completed')
    expect(backup.load(SCOPE, 'd1')).toBeNull()
    await advance(DEBOUNCE * 2)
    expect(db.calls).toHaveLength(0)
    const ev = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
  })
})
