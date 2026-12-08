// Data access for admin sections. One query per source, keyed by its action and parameters, so a failed source shows
// its own error with its own Retry and never turns into an empty list or a zero (the old useAdminData batch caught every
// failure and returned []). Mutations report failures with the server's message and refresh what they changed.
import { useCallback, useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { callAdminAuth } from '../adminApi'
import { useAdmin } from '../AdminContext.jsx'

export const adminKey = (action, params) => (params === undefined ? ['admin', action] : ['admin', action, params])

// Retry only what may succeed on a second try: network failures and 5xx. A 4xx (signed out, not allowed, invalid
// input) will not change by repeating it.
function shouldRetry(failureCount, error) {
  const status = error?.status ?? 0
  return (status === 0 || status >= 500) && failureCount < 2
}

export function useAdminQuery(action, params = {}, { enabled = true, select, staleTime = 30_000, keepPrevious = false, refetchInterval } = {}) {
  return useQuery({
    queryKey: adminKey(action, params),
    queryFn: () => callAdminAuth(action, params),
    enabled,
    select,
    staleTime,
    retry: shouldRetry,
    refetchInterval,
    placeholderData: keepPrevious ? keepPreviousData : undefined,
  })
}

// run(action, payload, { success, invalidate }) -> the response, or null when it failed (the failure has been shown).
// `invalidate` lists the actions whose cached reads this change makes stale; omitted, every admin read is refreshed.
export function useAdminMutation() {
  const qc = useQueryClient()
  const { notify } = useAdmin()
  const [pending, setPending] = useState(null)

  const run = useCallback(async (action, payload = {}, { success, invalidate, onError } = {}) => {
    setPending(action)
    try {
      const result = await callAdminAuth(action, payload)
      if (success) notify(success, 'success')
      if (invalidate) await Promise.all(invalidate.map((a) => qc.invalidateQueries({ queryKey: adminKey(a) })))
      else await qc.invalidateQueries({ queryKey: ['admin'] })
      return result
    } catch (err) {
      if (onError && onError(err) === true) return null
      notify(err?.message || 'That did not work. Try again.', 'error')
      return null
    } finally {
      setPending(null)
    }
  }, [qc, notify])

  return { run, pending, isPending: (action) => pending === action }
}

// The message to show for a failed read, and whether retrying could help.
export function describeQueryError(error) {
  if (!error) return null
  if (error.status === 403) return { message: error.message || 'Your role does not include this.', retryable: false }
  return { message: error.message || 'This could not be loaded.', retryable: true }
}
