// Platform stories: shown at the top of the feed until they end (24 hours by default, at most 7 days). New and edited
// stories open in a drawer with a live preview (components/StoryEditor.jsx). An image is uploaded first; if that fails
// nothing is saved, so a story is never published without the image the admin chose.
import { useState } from 'react'
import { Button, Card, Empty, Loading, Pill } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, FilterPills, timeAgo, RefreshButton, QueryError } from '../ui'
import { useAdmin } from '../AdminContext.jsx'
import { useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'
import { storyStatus } from '../lib/contentRules.js'
import { formatDateTime } from '../lib/localTime.js'
import StoryEditor, { StoryPreview } from '../components/StoryEditor.jsx'

const INVALIDATE = ['list_stories', 'get_dashboard_summary']
const FILTERS = [{ value: 'all', label: 'All' }, { value: 'live', label: 'Showing now' }, { value: 'expired', label: 'Expired' }]

export default function StoriesSection() {
  const { canDo, confirm } = useAdmin()
  const { run, pending } = useAdminMutation()
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_stories')
  const [filter, setFilter] = useState('all')
  const [editor, setEditor] = useState(null) // null | { story } (story null = new)
  const all = data?.data || []
  const rows = filter === 'all' ? all : all.filter((s) => storyStatus(s).key === filter)

  async function remove(s) {
    const ok = await confirm({ title: 'Delete this story?', consequence: `“${s.title || s.body?.slice(0, 60) || 'Image story'}” is removed from the feed for everyone, with its view count. This cannot be undone. To stop showing it but keep it, edit it and choose End now.`, confirmLabel: 'Delete story' })
    if (ok) await run('delete_story', { id: s.id }, { success: 'Story deleted.', invalidate: INVALIDATE })
  }

  return (
    <div>
      <AdminPageHeader title="Stories" subtitle="Platform stories at the top of the feed. Each shows until it ends (24 hours unless changed).">
        <RefreshButton busy={isFetching} onClick={() => refetch()} />
        {canDo('create_story') && <Button variant="primary" onClick={() => setEditor({ story: null })}>New story</Button>}
      </AdminPageHeader>
      <div style={{ marginBottom: 12 }}><FilterPills label="Show" options={FILTERS} value={filter} onChange={setFilter} /></div>
      {isLoading && <Loading text="Loading stories…" />}
      {!isLoading && error && <QueryError error={error} prefix="Stories could not be loaded:" onRetry={() => refetch()} />}
      {!isLoading && !error && rows.length === 0 && (
        <Card><Empty message={filter === 'all' ? 'No platform stories yet.' : 'No stories match this filter.'} /></Card>
      )}
      {!isLoading && !error && rows.length > 0 && (
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 240px), 1fr))' }}>
          {rows.map((s) => {
            const status = storyStatus(s)
            return (
              <Card key={s.id} style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                <StoryPreview title={s.title} body={s.body} bg={s.bg_color || theme.tealDeep} imageUrl={s.image_url} style={{ maxWidth: 'none', minHeight: 140, borderRadius: 0 }} />
                <div style={{ padding: 12, display: 'grid', gap: 8 }}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Pill label={status.label} type={status.key === 'live' ? 'green' : 'gray'} />
                    <span style={{ fontSize: 12, color: theme.textMid }}>{(s.view_count || 0).toLocaleString()} views</span>
                  </div>
                  <div style={{ fontSize: 12, color: theme.textLight }}>
                    Posted {timeAgo(s.created_at)} · {status.key === 'live' ? 'Ends' : 'Ended'} {formatDateTime(s.expires_at)}
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {canDo('update_story') && <Button variant="secondary" size="sm" onClick={() => setEditor({ story: s })} aria-label={`Edit story ${s.title || ''}`.trim()}>Edit</Button>}
                    {canDo('delete_story') && <Button variant="danger" size="sm" disabled={Boolean(pending)} onClick={() => remove(s)} aria-label={`Delete story ${s.title || ''}`.trim()}>Delete</Button>}
                  </div>
                </div>
              </Card>
            )
          })}
        </div>
      )}
      {editor && <StoryEditor key={editor.story?.id || 'new'} story={editor.story} show onClose={() => setEditor(null)} />}
    </div>
  )
}
