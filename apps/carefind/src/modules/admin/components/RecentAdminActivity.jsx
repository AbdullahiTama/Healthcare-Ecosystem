// The dashboard's recent admin activity: the newest entries of the real audit log (list_audit_logs, which the server
// gates on the audit_log permission). It loads on its own, so a failure here shows its own error and Retry while the
// rest of the dashboard still works, and an empty log says so rather than showing placeholder rows.
import { History } from 'lucide-react'
import { Button, Card, Loading } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { QueryError, timeAgo } from '../ui'
import { useAdminQuery } from '../hooks/useAdminQuery.js'
import { actionLabel, targetLabel } from '../lib/auditFormat.js'

export const RECENT_ACTIVITY_LIMIT = 8
const PARAMS = { limit: RECENT_ACTIVITY_LIMIT }
const OPTIONS = { refetchInterval: 60_000, staleTime: 30_000 }

export default function RecentAdminActivity({ onOpenAuditLog }) {
  const { data, isLoading, error, refetch } = useAdminQuery('list_audit_logs', PARAMS, OPTIONS)
  const rows = data?.data || []

  return (
    <section aria-labelledby="dash-activity" style={{ marginBottom: 24 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
        <h2 id="dash-activity" style={{ margin: 0, fontSize: 15, fontWeight: 800, color: theme.textDark }}>Recent admin activity</h2>
        {onOpenAuditLog && <Button variant="ghost" size="sm" onClick={onOpenAuditLog}>Open the audit log</Button>}
      </div>
      <Card style={{ padding: 0, overflow: 'hidden' }}>
        {isLoading && <Loading text="Loading recent activity…" />}
        {!isLoading && error && (
          <div style={{ padding: 12 }}>
            <QueryError error={error} onRetry={() => refetch()} prefix="Recent activity could not be loaded." />
          </div>
        )}
        {!isLoading && !error && rows.length === 0 && (
          <p style={{ margin: 0, padding: 18, fontSize: 13.5, color: theme.textMid }}>No admin actions have been recorded yet.</p>
        )}
        {!isLoading && !error && rows.length > 0 && (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {rows.map((r, i) => (
              <li key={r.id} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '12px 16px', borderTop: i ? `1px solid ${theme.hairline}` : 'none' }}>
                <History size={16} color={theme.textLight} aria-hidden="true" style={{ marginTop: 2, flexShrink: 0 }} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13.5, color: theme.textDark, overflowWrap: 'anywhere' }}>
                    <strong>{r.actor_name || 'Admin'}</strong> · <span>{actionLabel(r.action)}</span>
                  </div>
                  <div style={{ fontSize: 12, color: theme.textMid, overflowWrap: 'anywhere' }}>
                    {targetLabel(r.target_table, r.target_id)}
                  </div>
                </div>
                <time dateTime={r.created_at} title={new Date(r.created_at).toLocaleString()} style={{ fontSize: 12, color: theme.textLight, whiteSpace: 'nowrap' }}>
                  {timeAgo(r.created_at)}
                </time>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </section>
  )
}
