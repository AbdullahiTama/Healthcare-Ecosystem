// News review: the queue of stories members have sent, filtered by status, searchable by headline or summary, one
// page at a time. Opening a story shows it as readers will see it, with the review actions (NewsReviewDetail).
//
// Data: /api/admin-auth list_news / get_news, which need the `news` admin permission (CAREFIND_TECHNICAL_DECISIONS.md,
// D9). Pending stories are listed oldest first, so the queue is worked in the order it arrived.
import { useEffect, useState } from 'react'
import { ChevronRight, Newspaper, RefreshCw, Search } from 'lucide-react'
import { Card, CardSkeleton, Empty, ErrorState, Pill } from '@care-ecosystem/design-system/components/ui'
import { theme } from '../../../styles/theme'
import { useAdminNews } from '../../../hooks/queries'
import { AdminPageHeader, FilterPills, timeAgo } from '../ui'
import NewsReviewDetail from './news/NewsReviewDetail.jsx'
import NewsCommentModeration from './news/NewsCommentModeration.jsx'
import { NEWS_STATUS, authorName, formatDateTime } from './news/newsReviewLabels.js'
import { bylineText } from '../../../lib/newsAuthors.js'

// The lead writer first, then the co-authors (list_news gives them in byline order).
const storyByline = (n) => bylineText([authorName(n.profiles), ...(n.contributors || []).map((c) => c.name)])

const PAGE_SIZE = 25
const EMPTY_COPY = {
  pending: { title: 'Nothing waiting for review', description: 'New stories from members appear here.' },
  approved: { title: 'No published stories yet', description: 'Stories you approve appear here.' },
  rejected: { title: 'No stories turned down', description: 'Stories you reject or take down appear here.' },
  all: { title: 'No stories yet', description: 'Stories members send appear here.' },
}

const pageBtn = (disabled) => ({
  minHeight: 40, minWidth: 44, padding: '6px 12px', borderRadius: 8, border: `1px solid ${theme.border}`,
  background: disabled ? theme.gray100 : '#fff', color: disabled ? theme.gray400 : theme.navy, fontWeight: 700, fontSize: 12,
  cursor: disabled ? 'not-allowed' : 'pointer', fontFamily: 'inherit',
})

export default function NewsTab({ showToast, askConfirm }) {
  const [status, setStatus] = useState('pending')
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [page, setPage] = useState(1)
  const [openId, setOpenId] = useState(null)
  // Stories (the review queue) or Comments (moderation across stories, Phase 4).
  const [view, setView] = useState('stories')

  useEffect(() => {
    const t = setTimeout(() => { setDebouncedSearch(search.trim()); setPage(1) }, 300)
    return () => clearTimeout(t)
  }, [search])

  const { data, isLoading, isFetching, error, refetch } = useAdminNews({ status, search: debouncedSearch, page, pageSize: PAGE_SIZE, enabled: view === 'stories' })
  const items = data?.items || []
  const total = data?.total || 0
  const counts = data?.counts || { pending: 0, approved: 0, rejected: 0 }
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  // An expired admin session is the one load error the admin can fix themselves.
  useEffect(() => {
    if (error && /invalid|expired|unauthori[sz]ed|session/i.test(error.message || '')) showToast?.('Session expired, re-login', { type: 'error' })
  }, [error, showToast])

  // A page that no longer exists (stories were approved or deleted) falls back to the last real page.
  useEffect(() => { if (!isFetching && page > totalPages) setPage(totalPages) }, [page, totalPages, isFetching])

  if (openId) {
    return (
      <div>
        <AdminPageHeader title="News" subtitle="Review a story" />
        <NewsReviewDetail id={openId} onBack={() => setOpenId(null)} showToast={showToast} askConfirm={askConfirm} />
      </div>
    )
  }

  const viewSwitch = (
    <div role="group" aria-label="News section" style={{ marginBottom: 14 }}>
      <FilterPills options={[{ value: 'stories', label: 'Stories' }, { value: 'comments', label: 'Comments' }]} value={view} onChange={setView} />
    </div>
  )

  if (view === 'comments') {
    return (
      <div>
        <AdminPageHeader title="News" subtitle="Readers’ comments: hide what breaks the rules, restore what was hidden by mistake" />
        {viewSwitch}
        <NewsCommentModeration showToast={showToast} onOpenStory={setOpenId} />
      </div>
    )
  }

  const options = [
    { value: 'pending', label: `Pending (${counts.pending})` },
    { value: 'approved', label: `Published (${counts.approved})` },
    { value: 'rejected', label: `Not approved (${counts.rejected})` },
    { value: 'all', label: 'All' },
  ]
  const empty = debouncedSearch
    ? { title: 'No stories match your search', description: 'Search looks at headlines and summaries.' }
    : EMPTY_COPY[status]

  return (
    <div>
      <AdminPageHeader title="News" subtitle={counts.pending ? `${counts.pending} ${counts.pending === 1 ? 'story is' : 'stories are'} waiting for review` : 'No stories waiting for review'}>
        <button type="button" onClick={() => refetch()} disabled={isFetching} style={{ ...pageBtn(false), display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <RefreshCw size={12} aria-hidden="true" /> {isFetching ? 'Refreshing…' : 'Refresh'}
        </button>
      </AdminPageHeader>

      {viewSwitch}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
        <div role="group" aria-label="Show stories">
          <FilterPills options={options} value={status} onChange={(v) => { setStatus(v); setPage(1) }} />
        </div>
        <div style={{ position: 'relative', maxWidth: 420 }}>
          <Search size={14} aria-hidden="true" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: theme.textLight }} />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search headlines and summaries"
            placeholder="Search headlines and summaries"
            maxLength={80}
            style={{ width: '100%', boxSizing: 'border-box', minHeight: 40, padding: '8px 12px 8px 30px', borderRadius: 8, border: `1px solid ${theme.border}`, fontSize: 13, fontFamily: 'inherit', background: '#fff' }}
          />
        </div>
      </div>

      {error ? (
        <ErrorState message={/does not include News/i.test(error.message || '') ? error.message : `Could not load news. ${error.message || ''}`.trim()} onRetry={() => refetch()} />
      ) : isLoading ? (
        <div aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div role="status" aria-live="polite" style={{ position: 'absolute', left: -9999 }}>Loading stories…</div>
          <CardSkeleton /><CardSkeleton /><CardSkeleton />
        </div>
      ) : items.length === 0 ? (
        <Card style={{ padding: 0 }}>
          <Empty icon={<Newspaper size={40} strokeWidth={1.5} color={theme.gray300} />} title={empty.title} description={empty.description} cause={debouncedSearch ? 'filtered' : status === 'pending' ? 'positive' : 'none'} />
        </Card>
      ) : (
        <ul aria-label="Stories" aria-busy={isFetching} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8, opacity: isFetching ? 0.7 : 1 }}>
          {items.map((n) => {
            const s = NEWS_STATUS[n.status] || { short: n.status, type: 'gray' }
            return (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(n.id)}
                  aria-label={`Open “${n.headline}” by ${storyByline(n)}, ${s.short}`}
                  style={{
                    width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px',
                    borderRadius: 10, background: '#fff', cursor: 'pointer', fontFamily: 'inherit',
                    border: `1px solid ${theme.border}`, borderLeft: `3px solid ${n.status === 'pending' ? theme.warning : theme.border}`,
                  }}
                >
                  {/^https:\/\//i.test(n.hero_image_url || '') ? (
                    <img src={n.hero_image_url} alt="" loading="lazy" style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 8, flexShrink: 0, background: theme.bg }} />
                  ) : (
                    <div aria-hidden="true" style={{ width: 56, height: 56, borderRadius: 8, flexShrink: 0, background: theme.tealMist, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <Newspaper size={20} color={theme.tealDeep} />
                    </div>
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: theme.navy, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.headline}</div>
                    {n.subtitle && <div style={{ fontSize: 12, color: theme.textMid, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 2 }}>{n.subtitle}</div>}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 4, fontSize: 11, color: theme.textLight }}>
                      <Pill label={s.short} type={s.type} />
                      <span>{storyByline(n)}</span>
                      <span aria-hidden="true">·</span>
                      <span title={formatDateTime(n.submitted_at)}>sent {timeAgo(n.submitted_at)}</span>
                      {n.content_version > 1 && (<><span aria-hidden="true">·</span><span>version {n.content_version}</span></>)}
                    </div>
                  </div>
                  <ChevronRight size={16} color={theme.textLight} aria-hidden="true" />
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {!error && totalPages > 1 && (
        <nav aria-label="Pages" style={{ display: 'flex', gap: 8, justifyContent: 'center', alignItems: 'center', marginTop: 12 }}>
          <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || isFetching} style={pageBtn(page <= 1)}>Previous</button>
          <span style={{ fontSize: 13, color: theme.textMid }} aria-live="polite">Page {page} of {totalPages}</span>
          <button type="button" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page >= totalPages || isFetching} style={pageBtn(page >= totalPages)}>Next</button>
        </nav>
      )}
    </div>
  )
}
