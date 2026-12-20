// Reports members made about posts. A pending report has two outcomes: Dismiss (the post stays, the report closes as
// dismissed) or Remove post (the post is deleted and its reports close as content removed). Closed reports keep their
// outcome, so the list shows what was decided. `resolved` is the legacy closed value from before outcomes existed.
import { useState } from 'react'
import { Button, DataTable, Empty, Pill } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, FilterPills, timeAgo, RefreshButton } from '../ui'
import { useAdminQuery } from '../hooks/useAdminQuery.js'
import { useReportActions } from '../hooks/useReportActions.js'
import { CATEGORY_LABEL, CATEGORY_PRIORITY } from '../../../lib/healthContent.js'

const OUTCOME = {
  pending: { label: 'Waiting', type: 'amber' },
  dismissed: { label: 'Dismissed, post kept', type: 'gray' },
  content_removed: { label: 'Post removed', type: 'red' },
  resolved: { label: 'Closed', type: 'gray' },
}

export default function ReportsSection() {
  const [status, setStatus] = useState('pending')
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_reports', { status }, { keepPrevious: true })
  const actions = useReportActions()
  const rows = data?.data || []

  const columns = [
    { key: 'reason', label: 'Reason', sortable: true, render: (r) => (
      <span style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
        <span style={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{r.reason || 'No reason given'}</span>
        {CATEGORY_PRIORITY[r.category] ? <Pill label={`Health: ${CATEGORY_LABEL[r.category]}`} type="red" /> : null}
      </span>
    ) },
    { key: 'post', label: 'Reported content', render: (r) => {
      if (r.news_id) {
        return <span style={{ display: 'block', maxWidth: 420, whiteSpace: 'normal', fontSize: 12.5, color: theme.textMid, overflowWrap: 'anywhere' }}><strong>Article:</strong> {r.news?.headline || 'The article no longer exists'}</span>
      }
      return r.post_id && r.posts
        ? <span style={{ display: 'block', maxWidth: 420, whiteSpace: 'normal', fontSize: 12.5, color: theme.textMid, overflowWrap: 'anywhere' }}>{(r.posts.content || '(no text)').slice(0, 200)}</span>
        : <span style={{ fontSize: 12.5, color: theme.textLight }}>The post no longer exists</span>
    } },
    { key: 'status', label: 'Outcome', render: (r) => { const o = OUTCOME[r.status] || { label: r.status || 'Unknown', type: 'gray' }; return <Pill label={o.label} type={o.type} /> } },
    { key: 'created_at', label: 'Reported', sortable: true, render: (r) => <span title={new Date(r.created_at).toLocaleString()}>{timeAgo(r.created_at)}</span> },
  ]

  const rowActions = (r) => {
    if (r.status !== 'pending') return null
    const hasPost = Boolean(r.post_id && r.posts)
    const preview = r.posts?.content || r.news?.headline || ''
    return (
      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
        {actions.canKeep && <Button variant="outline" disabled={actions.busy} onClick={() => actions.keepPost([r.id], { preview })}>{hasPost || r.news_id ? 'Dismiss' : 'Close'}</Button>}
        {hasPost && actions.canRemove && <Button variant="danger" disabled={actions.busy} onClick={() => actions.removePost(r.post_id, { preview })}>Remove post</Button>}
      </div>
    )
  }

  return (
    <div>
      <AdminPageHeader title="Reports" subtitle={status === 'pending' && data?.count != null ? `${data.count} waiting for a decision.` : 'Posts and articles members have reported, and what was decided. An article is taken down in News.'}>
        <RefreshButton busy={isFetching} onClick={() => refetch()} />
      </AdminPageHeader>
      <div style={{ marginBottom: 12 }}>
        <FilterPills label="Report outcome" value={status} onChange={setStatus} options={[
          { value: 'pending', label: 'Waiting' }, { value: 'dismissed', label: 'Dismissed' }, { value: 'content_removed', label: 'Post removed' }, { value: 'all', label: 'All' },
        ]} />
      </div>
      {data?.count > rows.length && <p style={{ margin: '0 0 8px', fontSize: 12, color: theme.textLight }}>Showing the latest {rows.length} of {data.count}.</p>}
      <DataTable
        rows={rows}
        columns={columns}
        loading={isLoading}
        error={error ? `Reports could not be loaded. ${error.message}` : null}
        onRetry={() => refetch()}
        pageSize={25}
        actions={rowActions}
        empty={<Empty cause={status === 'pending' ? 'positive' : 'filtered'} message={status === 'pending' ? 'No reports are waiting.' : 'No reports with this outcome.'} />}
      />
    </div>
  )
}
