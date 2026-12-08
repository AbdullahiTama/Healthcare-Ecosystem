// The audit log: every sensitive admin action, written by the server with the actor taken from the verified session.
// Filters are applied by the server, so a filter searches the whole log rather than the newest rows that happened to
// be loaded, and a failed load says so instead of showing an empty log.
import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button, DataTable, Select } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, DateRange, timeAgo } from '../ui'
import { useAdminQuery } from '../hooks/useAdminQuery.js'

const AREAS = [
  { value: 'user', label: 'User accounts' },
  { value: 'verification', label: 'Verifications' },
  { value: 'claim', label: 'Business claims' },
  { value: 'report', label: 'Reports' },
  { value: 'post', label: 'Posts' },
  { value: 'news', label: 'News' },
  { value: 'story', label: 'Stories' },
  { value: 'promotion', label: 'Promotions' },
  { value: 'live', label: 'Live broadcasts' },
  { value: 'shop', label: 'Shop' },
  { value: 'order', label: 'Orders' },
  { value: 'withdrawal', label: 'Withdrawals' },
  { value: 'staff', label: 'Staff' },
  { value: 'role', label: 'Roles' },
  { value: 'team', label: 'Teams' },
]
const LIMITS = [100, 250, 500]

const words = (s) => String(s || '').replace(/[._]/g, ' ')

function Change({ before, after }) {
  const fmt = (v) => (v == null ? null : JSON.stringify(v))
  const b = fmt(before)
  const a = fmt(after)
  if (!b && !a) return <span style={{ color: theme.textLight }}>No details</span>
  return (
    <div style={{ fontSize: 12, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: theme.textMid, maxWidth: 420, overflowWrap: 'anywhere' }}>
      {b && <div><span style={{ color: theme.textLight }}>Before </span>{b}</div>}
      {a && <div><span style={{ color: theme.textLight }}>After </span>{a}</div>}
    </div>
  )
}

export default function AuditLog() {
  const [area, setArea] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [limit, setLimit] = useState(100)
  const params = { area: area || undefined, dateFrom: dateFrom || undefined, dateTo: dateTo || undefined, limit }
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_audit_logs', params, { keepPrevious: true })
  const rows = data?.data || []
  const filtered = Boolean(area || dateFrom || dateTo)

  const columns = [
    { key: 'created_at', label: 'When', render: (r) => <span title={new Date(r.created_at).toLocaleString()}>{timeAgo(r.created_at)}</span>, sortable: true },
    { key: 'actor_name', label: 'Who', sortable: true },
    { key: 'action', label: 'Action', render: (r) => <span style={{ fontWeight: 700, textTransform: 'capitalize' }}>{words(r.action)}</span>, sortable: true },
    { key: 'target', label: 'Target', render: (r) => <span style={{ fontSize: 12, color: theme.textMid }}>{words(r.target_table)} · <code>{String(r.target_id || '').slice(0, 8)}</code></span> },
    { key: 'change', label: 'Change', render: (r) => <Change before={r.before} after={r.after} /> },
  ]

  return (
    <div>
      <AdminPageHeader title="Audit log" subtitle={rows.length >= limit ? `The latest ${limit} matching actions` : `${rows.length} matching action${rows.length === 1 ? '' : 's'}`}>
        <Button variant="ghost" onClick={() => refetch()} disabled={isFetching}><RefreshCw size={14} aria-hidden="true" /> {isFetching ? 'Refreshing…' : 'Refresh'}</Button>
      </AdminPageHeader>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 16 }}>
        <div style={{ minWidth: 200 }}>
          <Select label="Area" value={area} onChange={setArea} options={AREAS} placeholder="All areas" />
        </div>
        <div style={{ flex: '1 1 280px', maxWidth: 380 }}>
          <DateRange from={dateFrom} to={dateTo} onFrom={setDateFrom} onTo={setDateTo} />
        </div>
        <div style={{ minWidth: 140 }}>
          <Select label="Show" value={limit === LIMITS[0] ? "" : String(limit)} onChange={(v) => setLimit(Number(v) || 100)} options={LIMITS.slice(1).map((n) => ({ value: String(n), label: `Latest ${n}` }))} placeholder={`Latest ${LIMITS[0]}`} />
        </div>
      </div>

      <DataTable
        rows={rows}
        columns={columns}
        loading={isLoading}
        error={error ? `The audit log could not be loaded. ${error.message}` : null}
        onRetry={() => refetch()}
        pageSize={25}
        empty={<div style={{ padding: 40, textAlign: 'center', color: theme.textMid }}>{filtered ? 'No actions match these filters.' : 'No admin actions have been recorded yet.'}</div>}
      />
    </div>
  )
}
