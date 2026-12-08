// What members search for and what finds nothing, from the latest 300 searches (list_search_logs). Every figure says it
// comes from those searches, so a count is never read as an all-time total.
import { useMemo } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button, Card, DataTable, Empty, ErrorState, Loading, Pill, StatCard } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, timeAgo } from '../ui'
import { describeQueryError, useAdminQuery } from '../hooks/useAdminQuery.js'

// The most frequent terms, case and surrounding spaces ignored.
export function tallyTerms(logs, limit) {
  const counts = new Map()
  for (const s of logs) {
    const k = (s.query || '').toLowerCase().trim()
    if (k) counts.set(k, (counts.get(k) || 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit)
}

function TermList({ title, description, terms, tone, emptyText }) {
  const max = terms[0]?.[1] || 1
  return (
    <Card style={{ padding: 16 }}>
      <h2 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: theme.textDark }}>{title}</h2>
      <p style={{ margin: '2px 0 12px', fontSize: 12.5, color: theme.textMid }}>{description}</p>
      {terms.length === 0 && <p style={{ margin: 0, fontSize: 13, color: theme.textLight }}>{emptyText}</p>}
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
        {terms.map(([term, count]) => (
          <li key={term} style={{ fontSize: 13 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ overflowWrap: 'anywhere', color: theme.textDark }}>{term}</span>
              <strong>{count}<span style={{ fontWeight: 400, color: theme.textLight }}> {count === 1 ? 'search' : 'searches'}</span></strong>
            </div>
            <div aria-hidden="true" style={{ height: 6, borderRadius: 3, background: theme.gray100, marginTop: 4 }}>
              <div style={{ width: `${(count / max) * 100}%`, height: '100%', borderRadius: 3, background: tone === 'danger' ? theme.danger : theme.tealDeep }} />
            </div>
          </li>
        ))}
      </ol>
    </Card>
  )
}

export default function SearchesSection() {
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_search_logs')
  const logs = useMemo(() => (data?.data || []).filter((s) => s.query), [data])
  const notFound = logs.filter((s) => !s.found)
  const top = useMemo(() => tallyTerms(logs, 12), [logs])
  const gaps = useMemo(() => tallyTerms(notFound, 15), [notFound])

  const columns = [
    { key: 'query', label: 'Search', render: (s) => <span style={{ overflowWrap: 'anywhere', fontWeight: 600 }}>{s.query}</span> },
    { key: 'category', label: 'Category', render: (s) => s.category || <span style={{ color: theme.textLight }}>Any</span> },
    { key: 'found', label: 'Result', render: (s) => (s.found ? <Pill label={`${s.results_count ?? 'Some'} found`} type="green" /> : <Pill label="Nothing found" type="red" />) },
    { key: 'who', label: 'Member', render: (s) => s.profiles?.full_name || s.profiles?.display_name || <span style={{ color: theme.textLight }}>{s.user_id ? 'Member' : 'Signed out'}</span> },
    { key: 'created_at', label: 'When', render: (s) => <span title={new Date(s.created_at).toLocaleString()}>{timeAgo(s.created_at)}</span> },
  ]

  return (
    <div>
      <AdminPageHeader title="Search insights" subtitle="From the latest 300 searches.">
        <Button variant="ghost" leftIcon={<RefreshCw size={14} />} disabled={isFetching} onClick={() => refetch()}>{isFetching ? 'Refreshing…' : 'Refresh'}</Button>
      </AdminPageHeader>
      {isLoading && <Loading text="Loading searches…" />}
      {!isLoading && error && (() => { const e = describeQueryError(error); return <ErrorState message={`Searches could not be loaded: ${e.message}`} onRetry={e.retryable ? () => refetch() : undefined} /> })()}
      {!isLoading && !error && logs.length === 0 && <Card><Empty message="No searches have been recorded yet." /></Card>}
      {!isLoading && !error && logs.length > 0 && (
        <>
          <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 210px), 1fr))', marginBottom: 16 }}>
            <StatCard label="Searches" value={logs.length.toLocaleString()} sub="In the latest 300" />
            <StatCard label="Found nothing" value={notFound.length.toLocaleString()} sub={`${Math.round((notFound.length / logs.length) * 100)}% of these searches`} tone={notFound.length ? 'warning' : undefined} />
          </div>
          <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', marginBottom: 18 }}>
            <TermList title="Unmet demand" description="Searches that found nothing: what members want and cannot find." terms={gaps} tone="danger" emptyText="Every search found something." />
            <TermList title="Most searched" description="The most frequent terms." terms={top} emptyText="No repeated searches yet." />
          </div>
          <h2 style={{ margin: '0 0 10px', fontSize: 15, fontWeight: 800 }}>Recent searches</h2>
          <DataTable rows={logs} columns={columns} pageSize={25} empty={<Empty message="No searches." />} />
        </>
      )}
    </div>
  )
}
