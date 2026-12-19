import { useCallback, useState } from 'react'
import { useInRouterContext, useSearchParams } from 'react-router-dom'

const NO_PARAMS = [new URLSearchParams(), () => {}]

// The selected tab of a page, kept in ?tab= so a refresh, a shared link or a notification opens the same view. An
// unknown or missing value falls back to the first tab. Shared by the people pages (Staff, HR, Attendance, My HR).
// Outside a router (component tests) the choice is kept in the component instead, as useQueryParamAction does.
export function useTabParam(keys, name = 'tab') {
  const routed = useInRouterContext()
  const [local, setLocal] = useState(null)
  // The one deliberate conditional hook (CODE_AUDIT A5): a component is inside a router for its whole life or never,
  // so the order of hooks never changes.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const [params, setParams] = routed ? useSearchParams() : NO_PARAMS
  const wanted = routed ? params.get(name) : local
  const current = keys.includes(wanted) ? wanted : keys[0]
  const set = useCallback((k) => {
    if (!routed) { setLocal(k); return }
    setParams((p) => { const n = new URLSearchParams(p); n.set(name, k); return n }, { replace: true })
  }, [routed, setParams, name])
  return [current, set]
}
