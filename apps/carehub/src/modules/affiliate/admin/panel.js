// What the affiliate admin panels share: loading data and running an action from a dialog.
import { useCallback, useEffect, useState } from 'react'
import { readableError } from '../services/affiliate'

// Runs a loader on mount and when deps change; exposes {data, error, loading, reload}.
export function useLoad(loader, deps) {
  const [state, setState] = useState({ data: null, error: '', loading: true })
  const reload = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: '' }))
    try { setState({ data: await loader(), error: '', loading: false }) } catch (e) {
      console.warn('[affiliates-admin] load failed', e?.message)
      setState({ data: null, error: readableError(e), loading: false })
    }
  }, deps) // eslint-disable-line react-hooks/exhaustive-deps -- callers pass the loader's inputs as deps
  useEffect(() => { reload() }, [reload])
  return { ...state, reload }
}

// Wraps a repository call so the dialog shows a readable message and the panel reloads afterwards.
export const run = (fn, notify, ok, after) => async (values) => {
  try { await fn(values) } catch (e) { throw new Error(readableError(e)) }
  notify(ok, { type: 'success' })
  after?.()
}
