// One queue of everything waiting for a moderator: reported posts (all reports about a post grouped into one item)
// and professional verifications, highest priority first. Each source is read on its own, so a failed source says so
// and the other still shows. Actions appear only where the admin's role allows them; a verification is reviewed in
// the Verifications section, where the credential document can be opened.
import { useMemo, useState } from 'react'
import { Button, Card, Empty, ErrorState, Loading, Pill } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, FilterPills, timeAgo, RefreshButton } from '../ui'
import { useAdmin } from '../AdminContext.jsx'
import { describeQueryError, useAdminQuery } from '../hooks/useAdminQuery.js'
import { useReportActions } from '../hooks/useReportActions.js'
import { getModerationItems } from '../lib/priorityScoring.js'
import PriorityBadge from '../components/PriorityBadge.jsx'

const KIND_LABEL = { post: 'Reported post', news: 'Reported article', orphan_report: 'Report', verification: 'Verification' }

function SourceError({ label, error, onRetry }) {
  const e = describeQueryError(error)
  return <ErrorState message={`${label} could not be loaded: ${e.message}`} onRetry={e.retryable ? onRetry : undefined} />
}

function QueueItem({ item, actions, onOpenSection, canOpenVerifications, canOpenNews }) {
  return (
    <Card style={{ padding: 16 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 280px', minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
            <PriorityBadge priority={item.priority} score={item.score} />
            <Pill label={KIND_LABEL[item.kind]} type="gray" />
            {item.reportIds?.length > 1 && <Pill label={`${item.reportIds.length} reports`} type="red" />}
            <span style={{ fontSize: 12, color: theme.textLight }} title={new Date(item.created_at).toLocaleString()}>{timeAgo(item.created_at)}</span>
          </div>
          <div style={{ fontSize: 14, fontWeight: 700, color: theme.textDark, overflowWrap: 'anywhere' }}>{item.title}</div>
          {item.reasons?.length > 1 && <div style={{ fontSize: 12, color: theme.textMid, marginTop: 2 }}>Also reported for: {item.reasons.slice(1).join(', ')}</div>}
          {item.description && <p style={{ margin: '6px 0 0', fontSize: 13, color: theme.textMid, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.description}</p>}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {item.kind === 'post' && actions.canKeep && (
            <Button variant="outline" disabled={actions.busy} onClick={() => actions.keepPost(item.reportIds, { preview: item.description })}>Keep post</Button>
          )}
          {item.kind === 'post' && actions.canRemove && (
            <Button variant="danger" disabled={actions.busy} onClick={() => actions.removePost(item.postId, { preview: item.description, reportCount: item.reportIds.length })}>Remove post</Button>
          )}
          {item.kind === 'news' && actions.canKeep && (
            <Button variant="outline" disabled={actions.busy} onClick={() => actions.keepPost(item.reportIds, { preview: item.description })}>Dismiss reports</Button>
          )}
          {item.kind === 'news' && canOpenNews && (
            <Button variant="outline" onClick={() => onOpenSection('news')}>Review in News</Button>
          )}
          {item.kind === 'orphan_report' && actions.canKeep && (
            <Button variant="outline" disabled={actions.busy} onClick={() => actions.keepPost(item.reportIds)}>Close report</Button>
          )}
          {item.kind === 'verification' && canOpenVerifications && (
            <Button variant="outline" onClick={() => onOpenSection('verifications')}>Review in Verifications</Button>
          )}
        </div>
      </div>
    </Card>
  )
}

export default function ModerationSection({ onOpenSection }) {
  const { canDo, can } = useAdmin()
  const actions = useReportActions()
  const [kind, setKind] = useState('all')
  const [priority, setPriority] = useState('all')

  const canReports = canDo('list_reports')
  const canVerifications = canDo('list_verification_requests')
  const reportsQ = useAdminQuery('list_reports', { status: 'pending' }, { enabled: canReports })
  const verifQ = useAdminQuery('list_verification_requests', { status: 'pending' }, { enabled: canVerifications })

  const items = useMemo(() => getModerationItems({
    reports: reportsQ.data?.data || [],
    verifications: verifQ.data?.data || [],
  }), [reportsQ.data, verifQ.data])

  const filtered = items.filter((i) => (kind === 'all' || (kind === 'reports' ? i.kind !== 'verification' : i.kind === 'verification'))
    && (priority === 'all' || i.priority === priority))

  const loading = (canReports && reportsQ.isLoading) || (canVerifications && verifQ.isLoading)
  const refreshing = reportsQ.isFetching || verifQ.isFetching
  const refresh = () => { if (canReports) reportsQ.refetch(); if (canVerifications) verifQ.refetch() }

  return (
    <div>
      <AdminPageHeader title="Moderation queue" subtitle="Reported posts and articles, and verifications, highest priority first. Dangerous or misleading health content ranks first.">
        <RefreshButton busy={refreshing} onClick={refresh} />
      </AdminPageHeader>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        {canReports && canVerifications && (
          <FilterPills label="Item type" value={kind} onChange={setKind} options={[
            { value: 'all', label: 'Everything' }, { value: 'reports', label: 'Reports' }, { value: 'verifications', label: 'Verifications' },
          ]} />
        )}
        <FilterPills label="Priority" value={priority} onChange={setPriority} options={[
          { value: 'all', label: 'Any priority' }, { value: 'urgent', label: 'Urgent' }, { value: 'high', label: 'High' }, { value: 'medium', label: 'Medium' }, { value: 'low', label: 'Low' },
        ]} />
      </div>

      {canReports && reportsQ.error && <div style={{ marginBottom: 12 }}><SourceError label="Reports" error={reportsQ.error} onRetry={() => reportsQ.refetch()} /></div>}
      {canVerifications && verifQ.error && <div style={{ marginBottom: 12 }}><SourceError label="Verifications" error={verifQ.error} onRetry={() => verifQ.refetch()} /></div>}

      {loading && <Loading text="Loading the queue…" />}
      {!loading && filtered.length === 0 && !(reportsQ.error && verifQ.error) && (
        <Empty
          title={items.length ? 'Nothing matches these filters' : 'The queue is clear'}
          description={items.length ? 'Change the type or priority to see other items.' : 'No reported posts or verifications are waiting.'}
        />
      )}
      {!loading && filtered.length > 0 && (
        <>
          <p style={{ margin: '0 0 10px', fontSize: 12.5, color: theme.textMid }} role="status">{filtered.length} item{filtered.length === 1 ? '' : 's'} waiting</p>
          <div style={{ display: 'grid', gap: 10 }}>
            {filtered.map((item) => (
              <QueueItem key={item.key} item={item} actions={actions} onOpenSection={onOpenSection} canOpenVerifications={can('verifications')} canOpenNews={can('news')} />
            ))}
          </div>
        </>
      )}
    </div>
  )
}
