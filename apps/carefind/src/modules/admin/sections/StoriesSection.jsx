// Platform stories: shown at the top of the feed for 24 hours. A story needs a title, text or an image. The image is
// uploaded first; if that fails nothing is saved, so a story is never published without the image the admin chose.
import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button, Card, Empty, ErrorState, Input, Loading, Textarea } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, timeAgo } from '../ui'
import { useAdmin } from '../AdminContext.jsx'
import { describeQueryError, useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'
import { uploadMedia } from '../lib/adminUpload.js'
import MediaPicker from '../components/MediaPicker.jsx'

// The server accepts a six-digit hex colour only.
const BACKGROUNDS = [
  { value: '#0f766e', label: 'Teal' }, { value: '#1e3a8a', label: 'Navy' }, { value: '#7c3aed', label: 'Purple' },
  { value: '#be123c', label: 'Rose' }, { value: '#b45309', label: 'Amber' }, { value: '#111827', label: 'Charcoal' },
]
const INVALIDATE = ['list_stories']

function StoryForm() {
  const { notify } = useAdmin()
  const { run } = useAdminMutation()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [bg, setBg] = useState(BACKGROUNDS[0].value)
  const [file, setFile] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const empty = !title.trim() && !body.trim() && !file

  async function publish(e) {
    e.preventDefault()
    if (empty) return
    setSaving(true)
    setError('')
    try {
      const imageUrl = file ? await uploadMedia('story-images', file, 'image', 'story') : null
      const result = await run('create_story', { title: title.trim() || null, body: body.trim() || null, imageUrl, bgColor: bg }, { invalidate: INVALIDATE })
      if (result) {
        notify('Story published. It shows for 24 hours.', 'success')
        setTitle(''); setBody(''); setFile(null)
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card style={{ padding: 18, marginBottom: 18 }}>
      <form onSubmit={publish} aria-labelledby="story-form-title" style={{ display: 'grid', gap: 12 }}>
        <h2 id="story-form-title" style={{ margin: 0, fontSize: 15, fontWeight: 800, color: theme.textDark }}>New story</h2>
        <Input label="Title" value={title} onChange={setTitle} maxLength={140} />
        <Textarea label="Text" value={body} onChange={setBody} rows={3} maxLength={600} />
        <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
          <legend style={{ fontSize: 13, fontWeight: 600, color: theme.textDark, marginBottom: 6 }}>Background</legend>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {BACKGROUNDS.map((b) => (
              <label key={b.value} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 10px', borderRadius: theme.radius.md, border: `2px solid ${bg === b.value ? theme.tealDeep : theme.border}`, cursor: 'pointer', fontSize: 12.5 }}>
                <input type="radio" name="story-bg" value={b.value} checked={bg === b.value} onChange={() => setBg(b.value)} style={{ margin: 0 }} />
                <span aria-hidden="true" style={{ width: 16, height: 16, borderRadius: 4, background: b.value }} />
                {b.label}
              </label>
            ))}
          </div>
        </fieldset>
        <MediaPicker label="Image" kind="image" file={file} onChange={setFile} />
        {error && <p role="alert" style={{ margin: 0, fontSize: 12.5, color: theme.danger }}>{error}</p>}
        <div>
          <Button type="submit" variant="primary" disabled={empty || saving} loading={saving}>{saving ? 'Publishing…' : 'Publish story'}</Button>
          {empty && <span style={{ marginLeft: 10, fontSize: 12, color: theme.textLight }}>Add a title, text or an image.</span>}
        </div>
      </form>
    </Card>
  )
}

export default function StoriesSection() {
  const { canDo, confirm } = useAdmin()
  const { run, pending } = useAdminMutation()
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_stories')
  const rows = data?.data || []
  const now = Date.now()

  async function remove(s) {
    const ok = await confirm({ title: 'Delete this story?', consequence: `“${s.title || s.body?.slice(0, 60) || 'Image story'}” is removed from the feed for everyone. This cannot be undone.`, confirmLabel: 'Delete story' })
    if (ok) await run('delete_story', { id: s.id }, { success: 'Story deleted.', invalidate: INVALIDATE })
  }

  return (
    <div>
      <AdminPageHeader title="Stories" subtitle="Platform stories at the top of the feed. Each shows for 24 hours.">
        <Button variant="ghost" leftIcon={<RefreshCw size={14} />} disabled={isFetching} onClick={() => refetch()}>{isFetching ? 'Refreshing…' : 'Refresh'}</Button>
      </AdminPageHeader>
      {canDo('create_story') && <StoryForm />}
      <h2 style={{ margin: '0 0 10px', fontSize: 15, fontWeight: 800, color: theme.textDark }}>Recent stories</h2>
      {isLoading && <Loading text="Loading stories…" />}
      {!isLoading && error && (() => { const e = describeQueryError(error); return <ErrorState message={`Stories could not be loaded: ${e.message}`} onRetry={e.retryable ? () => refetch() : undefined} /> })()}
      {!isLoading && !error && rows.length === 0 && <Card><Empty message="No platform stories yet." /></Card>}
      {!isLoading && !error && rows.length > 0 && (
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 240px), 1fr))' }}>
          {rows.map((s) => {
            const live = s.expires_at && new Date(s.expires_at).getTime() > now
            return (
              <Card key={s.id} style={{ overflow: 'hidden' }}>
                <div style={{ background: s.bg_color || theme.tealDeep, color: 'white', minHeight: 120, padding: 14, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', backgroundImage: s.image_url ? `linear-gradient(rgba(0,0,0,0.05), rgba(0,0,0,0.55)), url("${encodeURI(s.image_url)}")` : undefined, backgroundSize: 'cover', backgroundPosition: 'center' }}>
                  {s.title && <strong style={{ fontSize: 14, overflowWrap: 'anywhere' }}>{s.title}</strong>}
                  {s.body && <span style={{ fontSize: 12.5, opacity: 0.95, overflowWrap: 'anywhere' }}>{s.body.slice(0, 120)}</span>}
                </div>
                <div style={{ padding: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, color: theme.textMid }}>
                    {live ? 'Showing now' : 'Expired'} · {timeAgo(s.created_at)} · {(s.view_count || 0).toLocaleString()} views
                  </span>
                  {canDo('delete_story') && <Button variant="danger" disabled={Boolean(pending)} onClick={() => remove(s)}>Delete</Button>}
                </div>
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}
