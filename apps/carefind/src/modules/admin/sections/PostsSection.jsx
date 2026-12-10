// Every post on the feed, newest first, paged and filtered on the server (list_posts). A post opens in a drawer with
// its full content, author, media, reports and admin history, where an admin with the Posts permission can edit it
// (update_post) or remove it (delete_post). The open post is kept in the URL (?post=<id>), so a refresh or a shared
// link reopens it over the same list.
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Button, DataTable, Empty, Pill } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminFilterBar, AdminPageHeader, DateRange, FilterPills, RefreshButton, timeAgo } from '../ui'
import { useAdminQuery } from '../hooks/useAdminQuery.js'
import { useDebouncedValue } from '../hooks/useDebouncedValue.js'
import { useReportActions } from '../hooks/useReportActions.js'
import { mediaSummary, POST_TYPES, postTypeLabel } from '../lib/postTypes.js'
import { previewText } from '../../social-feed/richText.jsx'
import ServerPager from '../components/ServerPager.jsx'
import PostDetailDrawer from '../components/PostDetailDrawer.jsx'

const PAGE_SIZE = 25
const TYPE_FILTERS = [{ value: 'all', label: 'All types' }, ...POST_TYPES]
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function snippet(p) {
  // Article bodies are JSON blocks; previewText pulls out the readable words so raw JSON never shows in the list.
  const text = previewText(p.content || '').replace(/\s+/g, ' ').trim()
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}

export default function PostsSection() {
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const [type, setType] = useState('all')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [page, setPage] = useState(1)
  const term = useDebouncedValue(search.trim())
  const query = { search: term || undefined, type: type === 'all' ? undefined : type, dateFrom: dateFrom || undefined, dateTo: dateTo || undefined, page, pageSize: PAGE_SIZE }
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_posts', query, { keepPrevious: true })
  const actions = useReportActions()
  const rows = data?.data || []
  const filtering = Boolean(term) || type !== 'all' || Boolean(dateFrom) || Boolean(dateTo)
  const reset = (fn) => (v) => { fn(v); setPage(1) }
  const clearFilters = () => { setSearch(''); setType('all'); setDateFrom(''); setDateTo(''); setPage(1) }

  const rawOpen = params.get('post')
  const openId = rawOpen && UUID_RE.test(rawOpen) ? rawOpen : null
  const openPost = (id) => setParams((prev) => { const next = new URLSearchParams(prev); next.set('post', id); return next })
  const closePost = () => setParams((prev) => { const next = new URLSearchParams(prev); next.delete('post'); return next })

  const columns = [
    { key: 'content', label: 'Post', render: (p) => {
      const text = snippet(p)
      return (
        <span style={{ display: 'block', maxWidth: 520 }}>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); openPost(p.id) }}
            style={{ background: 'none', border: 'none', padding: 0, margin: 0, textAlign: 'left', font: 'inherit', cursor: 'pointer', display: 'block', width: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere', fontSize: 13, color: theme.textDark, lineHeight: 1.45, minHeight: 24, borderRadius: 4 }}
            aria-label={`Open post: ${text.slice(0, 80) || 'no text'}`}
          >
            {text || <span style={{ color: theme.textLight }}>(no text)</span>}
          </button>
          {mediaSummary(p) && <span style={{ display: 'block', fontSize: 11.5, color: theme.textLight, marginTop: 2 }}>With {mediaSummary(p)}</span>}
        </span>
      )
    } },
    { key: 'author', label: 'Author', render: (p) => (
      <span style={{ fontSize: 13, overflowWrap: 'anywhere' }}>
        {p.author?.name || (data?.authorsUnavailable ? <span style={{ color: theme.danger }}>Not loaded</span> : <span style={{ color: theme.textLight }}>Unnamed member</span>)}
        {p.posted_as_name && <span style={{ display: 'block', fontSize: 11.5, color: theme.textLight }}>as {p.posted_as_name}</span>}
      </span>
    ) },
    { key: 'post_type', label: 'Type', render: (p) => (
      <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
        <Pill label={postTypeLabel(p.post_type)} type="teal" />
        {p.subscriber_only && <Pill label="Subscribers only" type="purple" />}
      </span>
    ) },
    { key: 'views', label: 'Views', align: 'right', render: (p) => (p.view_count ?? 0).toLocaleString() },
    { key: 'created_at', label: 'Posted', render: (p) => <span title={new Date(p.created_at).toLocaleString()}>{timeAgo(p.created_at)}</span> },
  ]

  const subtitle = data?.count != null
    ? `${data.count.toLocaleString()} post${data.count === 1 ? '' : 's'}${filtering ? ' match these filters' : ' on the feed'}. Open a post to see it in full, edit it or remove it.`
    : 'Every post on the feed.'

  return (
    <div>
      <AdminPageHeader title="Posts" subtitle={subtitle}>
        <RefreshButton busy={isFetching} onClick={() => refetch()} />
      </AdminPageHeader>
      <AdminFilterBar search={search} onSearch={reset(setSearch)} searchPlaceholder="Search post text" searchLabel="Search posts by text">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <FilterPills label="Post type" value={type} onChange={reset(setType)} options={TYPE_FILTERS} />
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 280px' }}><DateRange from={dateFrom} to={dateTo} onFrom={reset(setDateFrom)} onTo={reset(setDateTo)} /></div>
            {filtering && <Button variant="ghost" onClick={clearFilters}>Clear filters</Button>}
          </div>
        </div>
      </AdminFilterBar>
      {data?.authorsUnavailable && <p role="status" style={{ margin: '0 0 10px', fontSize: 12.5, color: theme.danger }}>Author names could not be loaded for this page. Open a post to see its author.</p>}
      <DataTable
        rows={rows}
        columns={columns}
        loading={isLoading}
        error={error ? `Posts could not be loaded. ${error.message}` : null}
        onRetry={() => refetch()}
        onRowClick={(p) => openPost(p.id)}
        actions={(p) => (
          <span style={{ display: 'inline-flex', gap: 6 }}>
            <Button variant="secondary" onClick={(e) => { e.stopPropagation(); openPost(p.id) }} aria-label="Open post">Open</Button>
            {actions.canRemove && <Button variant="danger" disabled={actions.busy} onClick={(e) => { e.stopPropagation(); actions.removePost(p.id, { preview: snippet(p) }) }}>Remove</Button>}
          </span>
        )}
        empty={<Empty cause={filtering ? 'filtered' : 'none'} message={filtering ? 'No posts match these filters.' : 'No posts yet.'} />}
      />
      {!error && <ServerPager page={page} pageSize={PAGE_SIZE} total={data?.count ?? null} shown={rows.length} busy={isFetching} onPageChange={setPage} />}
      {openId && <PostDetailDrawer postId={openId} onClose={closePost} />}
    </div>
  )
}
