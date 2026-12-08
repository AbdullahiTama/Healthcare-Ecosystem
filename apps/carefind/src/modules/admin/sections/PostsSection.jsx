// Every post on the feed, newest first, paged and filtered on the server (list_posts). Removing a post deletes it for
// everyone; the server also closes any pending reports about it as content removed.
import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button, DataTable, Empty, Pill } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminFilterBar, AdminPageHeader, DateRange, FilterPills, timeAgo } from '../ui'
import { useAdminQuery } from '../hooks/useAdminQuery.js'
import { useDebouncedValue } from '../hooks/useDebouncedValue.js'
import { useReportActions } from '../hooks/useReportActions.js'
import ServerPager from '../components/ServerPager.jsx'

const PAGE_SIZE = 25
const TYPES = [
  { value: 'all', label: 'All types' }, { value: 'text', label: 'Text' }, { value: 'article', label: 'Article' },
  { value: 'video', label: 'Video' }, { value: 'visual', label: 'Image' }, { value: 'question', label: 'Question' },
  { value: 'review', label: 'Review' }, { value: 'premium', label: 'Subscriber' }, { value: 'news_repost', label: 'News repost' },
]
const typeLabel = (t) => TYPES.find((x) => x.value === t)?.label || t || 'Post'

function media(p) {
  const parts = []
  if (p.video_url) parts.push('video')
  if (p.audio_url) parts.push('audio')
  const images = (Array.isArray(p.image_urls) ? p.image_urls.length : 0) || (p.image_url ? 1 : 0)
  if (images) parts.push(`${images} image${images === 1 ? '' : 's'}`)
  return parts.join(', ')
}

export default function PostsSection() {
  const [search, setSearch] = useState('')
  const [type, setType] = useState('all')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [page, setPage] = useState(1)
  const term = useDebouncedValue(search.trim())
  const params = { search: term || undefined, type: type === 'all' ? undefined : type, dateFrom: dateFrom || undefined, dateTo: dateTo || undefined, page, pageSize: PAGE_SIZE }
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_posts', params, { keepPrevious: true })
  const actions = useReportActions()
  const rows = data?.data || []
  const filtering = Boolean(term) || type !== 'all' || Boolean(dateFrom) || Boolean(dateTo)
  const reset = (fn) => (v) => { fn(v); setPage(1) }

  const columns = [
    { key: 'content', label: 'Post', render: (p) => (
      <span style={{ display: 'block', maxWidth: 520, whiteSpace: 'normal', overflowWrap: 'anywhere', fontSize: 13 }}>
        {(p.content || '').slice(0, 220) || <span style={{ color: theme.textLight }}>(no text)</span>}
        {media(p) && <span style={{ display: 'block', fontSize: 11.5, color: theme.textLight, marginTop: 2 }}>With {media(p)}</span>}
      </span>
    ) },
    { key: 'post_type', label: 'Type', render: (p) => <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}><Pill label={typeLabel(p.post_type)} type="teal" />{p.subscriber_only && <Pill label="Subscribers only" type="purple" />}</span> },
    { key: 'views', label: 'Views', align: 'right', render: (p) => (p.view_count ?? 0).toLocaleString() },
    { key: 'created_at', label: 'Posted', render: (p) => <span title={new Date(p.created_at).toLocaleString()}>{timeAgo(p.created_at)}</span> },
  ]

  return (
    <div>
      <AdminPageHeader title="Posts" subtitle={data?.count != null ? `${data.count.toLocaleString()} post${data.count === 1 ? '' : 's'}${filtering ? ' match' : ''}.` : 'Every post on the feed.'}>
        <Button variant="ghost" leftIcon={<RefreshCw size={14} />} disabled={isFetching} onClick={() => refetch()}>{isFetching ? 'Refreshing…' : 'Refresh'}</Button>
      </AdminPageHeader>
      <AdminFilterBar search={search} onSearch={reset(setSearch)} searchPlaceholder="Search post text" searchLabel="Search posts by text">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <FilterPills label="Post type" value={type} onChange={reset(setType)} options={TYPES} />
          <DateRange from={dateFrom} to={dateTo} onFrom={reset(setDateFrom)} onTo={reset(setDateTo)} />
        </div>
      </AdminFilterBar>
      <DataTable
        rows={rows}
        columns={columns}
        loading={isLoading}
        error={error ? `Posts could not be loaded. ${error.message}` : null}
        onRetry={() => refetch()}
        actions={actions.canRemove ? (p) => <Button variant="danger" disabled={actions.busy} onClick={() => actions.removePost(p.id, { preview: p.content || '' })}>Remove</Button> : undefined}
        empty={<Empty cause={filtering ? 'filtered' : 'none'} message={filtering ? 'No posts match these filters.' : 'No posts yet.'} />}
      />
      {!error && <ServerPager page={page} pageSize={PAGE_SIZE} total={data?.count ?? null} shown={rows.length} busy={isFetching} onPageChange={setPage} />}
    </div>
  )
}
