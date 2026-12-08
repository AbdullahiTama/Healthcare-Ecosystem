// The error state for a failed admin read: the server's message, and Retry only when retrying could help (a 403 will
// not change by asking again).
import { ErrorState } from '../../../components/ui'
import { describeQueryError } from '../hooks/useAdminQuery.js'

export default function QueryError({ error, onRetry, prefix }) {
  const e = describeQueryError(error)
  if (!e) return null
  return <ErrorState message={prefix ? `${prefix} ${e.message}` : e.message} onRetry={e.retryable && onRetry ? onRetry : undefined} />
}
