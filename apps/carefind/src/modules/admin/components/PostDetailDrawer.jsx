// One feed post in full, and the admin editor for it.
//
// View: the post as members see it (the feed's own renderers), its author, media, engagement, the reports about it and
// its admin history. Edit: text and removing images only (lib/postEdit.js says why nothing else is editable), with a
// preview rendered the same way as the feed. Save sends the post's version as it was loaded; if someone changed the
// post in the meantime the server answers 409 and the editor offers to reload rather than overwrite their change.
import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Pencil, Trash2 } from 'lucide-react'
import { Button, Loading, Modal, Pill, Textarea } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import ArticleEditor from '../../news-publishing/ArticleEditor.jsx'
import { renderMarkdown } from '../../social-feed/markdown.jsx'
import { safeAvatarUrl } from '../../../lib/newsAuthors.js'
import { useAdmin } from '../AdminContext.jsx'
import { adminKey, useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'
import { useReportActions } from '../hooks/useReportActions.js'
import { currentImages, MAX_POST_CONTENT_CHARS, validatePostEdit } from '../lib/postEdit.js'
import { postTypeLabel } from '../lib/postTypes.js'
import { DetailHeading, DetailList, DetailRow, QueryError, timeAgo } from '../ui'
import { useQueryClient } from '@tanstack/react-query'

const STRUCTURED = new Set(['article', 'premium'])
const when = (d) => (d ? new Date(d).toLocaleString() : null)
const authorName = (a) => a?.full_name || a?.display_name || 'Unnamed member'
const REPORT_STATUS = { pending: 'Pending', dismissed: 'Dismissed (post kept)', content_removed: 'Content removed', resolved: 'Closed' }
const HISTORY_LABEL = { 'post.update': 'Edited', 'post.delete': 'Removed' }

function PostBody({ post, content }) {
  if (STRUCTURED.has(post.post_type)) return <ArticleEditor value={content} readOnly />
  return <div style={{ fontSize: 14, color: theme.textMid, lineHeight: 1.55, overflowWrap: 'anywhere' }}>{renderMarkdown(content)}</div>
}

function ImageGrid({ images, removed, onToggle }) {
  if (!images.length) return null
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 140px), 1fr))' }}>
      {images.map((url, i) => {
        const isRemoved = removed?.has(url)
        return (
          <li key={url} style={{ position: 'relative', borderRadius: theme.radius.md, overflow: 'hidden', border: `1px solid ${theme.border}`, background: theme.gray50 }}>
            <a href={url} target="_blank" rel="noopener noreferrer" style={{ display: 'block' }}>
              <img src={url} alt={`Image ${i + 1} of ${images.length}${isRemoved ? ' (will be removed)' : ''}`} loading="lazy" style={{ display: 'block', width: '100%', aspectRatio: '1 / 1', objectFit: 'cover', opacity: isRemoved ? 0.35 : 1 }} />
            </a>
            {onToggle && (
              <div style={{ padding: 6 }}>
                <Button size="sm" variant={isRemoved ? 'secondary' : 'ghost'} onClick={() => onToggle(url)} aria-pressed={isRemoved} style={{ width: '100%' }}>
                  {isRemoved ? 'Keep image' : 'Remove image'}
                </Button>
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function Unavailable({ children }) {
  return <p role="alert" style={{ margin: 0, fontSize: 12.5, color: theme.danger }}>{children}</p>
}

export default function PostDetailDrawer({ postId, onClose }) {
  const qc = useQueryClient()
  const { canDo, confirm, notify } = useAdmin()
  const { run, pending } = useAdminMutation()
  const reportActions = useReportActions()
  const { data, isLoading, error, refetch, isFetching } = useAdminQuery('get_post_detail', { id: postId }, { enabled: Boolean(postId), staleTime: 0 })
  const detail = data?.data
  const post = detail?.post

  const [mode, setMode] = useState('view') // view | edit | preview
  const [draft, setDraft] = useState('')
  const [removed, setRemoved] = useState(() => new Set())
  const [conflict, setConflict] = useState(false)
  const [formError, setFormError] = useState('')

  const images = useMemo(() => currentImages(post), [post])
  useEffect(() => { setMode('view'); setConflict(false); setFormError('') }, [postId])

  const changes = useMemo(() => {
    if (!post) return {}
    const out = {}
    if (draft.trim() !== String(post.content || '').trim()) out.content = draft
    if (removed.size) out.image_urls = images.filter((u) => !removed.has(u))
    return out
  }, [draft, removed, images, post])
  const dirty = mode !== 'view' && Object.keys(changes).length > 0
  const check = useMemo(() => (dirty ? validatePostEdit(post, changes) : null), [dirty, post, changes])

  function startEdit() {
    setDraft(post.content || '')
    setRemoved(new Set())
    setConflict(false)
    setFormError('')
    setMode('edit')
  }

  async function leaveEdit() {
    if (dirty && !(await confirm({ title: 'Discard your changes?', consequence: 'Your edits to this post have not been saved and will be lost.', confirmLabel: 'Discard changes' }))) return false
    setMode('view')
    setConflict(false)
    setFormError('')
    return true
  }

  async function close() {
    if (mode !== 'view' && !(await leaveEdit())) return
    onClose()
  }

  function toggleImage(url) {
    setRemoved((prev) => {
      const next = new Set(prev)
      if (next.has(url)) next.delete(url)
      else next.add(url)
      return next
    })
  }

  async function save() {
    if (!check?.ok) { setFormError(check?.error || 'Nothing has changed, so there is nothing to save.'); return }
    if (changes.image_urls) {
      const n = images.length - changes.image_urls.length
      const ok = await confirm({
        title: n === 1 ? 'Remove an image from this post?' : `Remove ${n} images from this post?`,
        consequence: 'Members will no longer see the removed images on this post. The author is told that a moderator edited their post. This is recorded in the audit log.',
        confirmLabel: 'Save changes',
        danger: false,
      })
      if (!ok) return
    }
    setFormError('')
    const result = await run('update_post', { id: post.id, expectedUpdatedAt: post.updated_at ?? null, changes }, {
      invalidate: ['list_posts', 'list_reports'],
      onError: (err) => {
        if (err.status === 409) { setConflict(true); return true }
        if (err.status === 400) { setFormError(err.message); return true }
        return false
      },
    })
    if (!result) return
    // The drawer shows the saved post straight away, then refreshes its history from the server.
    qc.setQueryData(adminKey('get_post_detail', { id: post.id }), (old) => (old ? { ...old, data: { ...old.data, post: { ...old.data.post, ...result.data } } } : old))
    await qc.invalidateQueries({ queryKey: adminKey('get_post_detail', { id: post.id }) })
    notify(result.audited === false
      ? 'Post saved, but the audit entry could not be written. Tell an operator.'
      : 'Post saved. The author has been told a moderator edited it.', result.audited === false ? 'warning' : 'success')
    setMode('view')
  }

  async function reloadLatest() {
    setConflict(false)
    const fresh = await refetch()
    if (fresh.data?.data?.post) {
      setDraft(fresh.data.data.post.content || '')
      setRemoved(new Set())
      setMode('edit')
    }
  }

  async function remove() {
    const pendingReports = (detail.reports || []).filter((r) => r.status === 'pending').length
    const ok = await reportActions.removePost(post.id, { preview: (post.content || '').slice(0, 120), reportCount: pendingReports })
    if (ok) onClose()
  }

  const editing = mode === 'edit' || mode === 'preview'
  const canEdit = canDo('update_post')
  const title = post ? `${postTypeLabel(post.post_type)} by ${authorName(detail.author)}` : 'Post'
  const busy = pending === 'update_post' || reportActions.busy

  const footer = post && (editing ? (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', width: '100%', justifyContent: 'flex-end' }}>
      <Button variant="ghost" onClick={leaveEdit} disabled={busy}>Cancel</Button>
      <Button variant="secondary" onClick={() => setMode(mode === 'preview' ? 'edit' : 'preview')} disabled={busy} aria-pressed={mode === 'preview'}>
        {mode === 'preview' ? 'Back to editing' : 'Preview'}
      </Button>
      <Button variant="primary" onClick={save} disabled={busy || !dirty || conflict} loading={pending === 'update_post'}>
        {pending === 'update_post' ? 'Saving…' : 'Save changes'}
      </Button>
    </div>
  ) : (canEdit || reportActions.canRemove) && (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', width: '100%', justifyContent: 'flex-end' }}>
      {reportActions.canRemove && <Button variant="danger" leftIcon={<Trash2 size={14} aria-hidden="true" />} onClick={remove} disabled={busy}>Remove post</Button>}
      {canEdit && <Button variant="primary" leftIcon={<Pencil size={14} aria-hidden="true" />} onClick={startEdit} disabled={busy || isFetching}>Edit post</Button>}
    </div>
  ))

  const previewPost = post && { ...post, content: draft }
  const shownImages = mode === 'preview' ? images.filter((u) => !removed.has(u)) : images
  const edited = post?.updated_at && post?.created_at && new Date(post.updated_at).getTime() - new Date(post.created_at).getTime() > 1000

  return (
    <Modal show={Boolean(postId)} onClose={close} variant="drawer" size="lg" title={editing ? `Edit ${title.charAt(0).toLowerCase()}${title.slice(1)}` : title} footer={footer || undefined}>
      {isLoading && <Loading text="Loading the post…" />}
      {error && <QueryError error={error} prefix="The post could not be loaded." onRetry={() => refetch()} />}
      {post && (
        <div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
            <Pill label={postTypeLabel(post.post_type)} type="teal" />
            {post.subscriber_only && <Pill label="Subscribers only" type="purple" />}
            {post.repost_of_news && <Pill label="Reposts a news story" type="blue" />}
            {post.repost_of && <Pill label="Repost" type="blue" />}
            {edited && <Pill label="Edited" type="gray" />}
          </div>

          {conflict && (
            <div role="alert" style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: 12, borderRadius: theme.radius.md, background: theme.amberBg, border: `1px solid ${theme.amberBorder}`, marginBottom: 12 }}>
              <AlertTriangle size={18} aria-hidden="true" style={{ flexShrink: 0, color: theme.amberDeep }} />
              <div style={{ fontSize: 13, color: theme.textDark }}>
                <strong>Someone changed this post after you opened it.</strong> Your edit was not saved, so their change is not lost.
                <div style={{ marginTop: 8 }}><Button size="sm" variant="secondary" onClick={reloadLatest}>Load the latest version</Button></div>
                <div style={{ marginTop: 6, fontSize: 12, color: theme.textMid }}>Loading it replaces your draft. Copy anything you want to keep first.</div>
              </div>
            </div>
          )}

          {!editing && (
            <>
              <section aria-label="Author" style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 12 }}>
                {safeAvatarUrl(detail.author?.avatar_url)
                  ? <img src={safeAvatarUrl(detail.author.avatar_url)} alt="" width={40} height={40} style={{ borderRadius: '50%', objectFit: 'cover' }} />
                  : <span aria-hidden="true" style={{ width: 40, height: 40, borderRadius: '50%', background: theme.tealMist, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, color: theme.tealDeep }}>{authorName(detail.author).charAt(0)}</span>}
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 800, color: theme.textDark, overflowWrap: 'anywhere' }}>
                    {detail.unavailable.includes('author') ? 'Author could not be loaded' : authorName(detail.author)}
                    {detail.author?.is_verified && <Pill label={detail.author.verification_label || 'Verified'} type="green" style={{ marginLeft: 6 }} />}
                  </div>
                  <div style={{ fontSize: 12, color: theme.textLight }}>
                    {post.posted_as_name ? `Posted as ${post.posted_as_name}${post.posted_as_title ? ` (${post.posted_as_title})` : ''} · ` : ''}
                    {detail.author?.specialty || 'Member'}
                  </div>
                </div>
              </section>
              <div style={{ padding: 14, border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, background: 'white', marginBottom: 12 }}>
                <PostBody post={post} content={post.content} />
              </div>
              <ImageGrid images={images} />
              {post.video_url && <video src={post.video_url} controls preload="metadata" style={{ width: '100%', maxHeight: 320, borderRadius: theme.radius.md, marginTop: 8, background: '#000' }} aria-label="Post video" />}
              {post.audio_url && <audio src={post.audio_url} controls preload="none" style={{ width: '100%', marginTop: 8 }} aria-label="Post audio" />}

              <DetailHeading>Details</DetailHeading>
              <DetailList>
                <DetailRow label="Published">{when(post.created_at)}</DetailRow>
                <DetailRow label="Last changed">{edited ? when(post.updated_at) : 'Never edited'}</DetailRow>
                <DetailRow label="Views">{(detail.engagement.views || 0).toLocaleString()}</DetailRow>
                <DetailRow label="Reactions">{detail.engagement.reactions == null ? <span style={{ color: theme.danger }}>Could not be counted</span> : detail.engagement.reactions.toLocaleString()}</DetailRow>
                <DetailRow label="Comments">{detail.engagement.comments == null ? <span style={{ color: theme.danger }}>Could not be counted</span> : detail.engagement.comments.toLocaleString()}</DetailRow>
                <DetailRow label="Reposts">{(detail.engagement.reposts || 0).toLocaleString()}</DetailRow>
              </DetailList>

              <DetailHeading>Reports</DetailHeading>
              {detail.reports == null && <Unavailable>Reports could not be loaded.</Unavailable>}
              {detail.reports?.length === 0 && <p style={{ margin: 0, fontSize: 12.5, color: theme.textLight }}>No one has reported this post.</p>}
              {detail.reports?.length > 0 && (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {detail.reports.map((r) => (
                    <li key={r.id} style={{ padding: '8px 0', borderBottom: `1px solid ${theme.hairline || theme.border}`, fontSize: 13 }}>
                      <strong style={{ color: theme.textDark }}>{REPORT_STATUS[r.status] || r.status}</strong>
                      <span style={{ color: theme.textLight }}> · {timeAgo(r.created_at)}</span>
                      {r.reason && <div style={{ color: theme.textMid, overflowWrap: 'anywhere' }}>{r.reason}</div>}
                    </li>
                  ))}
                </ul>
              )}

              <DetailHeading>Moderation history</DetailHeading>
              {detail.history == null && <Unavailable>The history could not be loaded.</Unavailable>}
              {detail.history?.length === 0 && <p style={{ margin: 0, fontSize: 12.5, color: theme.textLight }}>No admin has changed this post.</p>}
              {detail.history?.length > 0 && (
                <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: theme.textMid }}>
                  {detail.history.map((h) => (
                    <li key={h.id} style={{ marginBottom: 6 }}>
                      <strong style={{ color: theme.textDark }}>{HISTORY_LABEL[h.action] || h.action}</strong> by {h.actor_name} · <span title={when(h.created_at)}>{timeAgo(h.created_at)}</span>
                      {h.after && <div style={{ fontSize: 12, color: theme.textLight }}>Changed: {Object.keys(h.after).filter((k) => k !== 'updated_at').map((k) => (k === 'image_urls' ? 'images' : 'text')).join(', ') || 'nothing recorded'}</div>}
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}

          {mode === 'edit' && (
            <div style={{ display: 'grid', gap: 14 }}>
              <p style={{ margin: 0, fontSize: 12.5, color: theme.textMid }}>
                You can change the text and remove images. The author, post type, video, audio and subscriber setting cannot be changed. The author is told that a moderator edited their post.
              </p>
              {STRUCTURED.has(post.post_type) ? (
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: theme.textDark, marginBottom: 6 }}>Article</div>
                  <div style={{ border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, padding: 10 }}>
                    <ArticleEditor value={draft} onChange={setDraft} />
                  </div>
                </div>
              ) : (
                <Textarea label="Post text" value={draft} onChange={setDraft} rows={8} maxLength={MAX_POST_CONTENT_CHARS} required helperText={`${draft.length.toLocaleString()} characters`} />
              )}
              {images.length > 0 && (
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: theme.textDark, marginBottom: 6 }}>Images ({images.length - removed.size} of {images.length} kept)</div>
                  <ImageGrid images={images} removed={removed} onToggle={toggleImage} />
                </div>
              )}
            </div>
          )}

          {mode === 'preview' && (
            <div>
              <p style={{ margin: '0 0 10px', fontSize: 12.5, color: theme.textMid }}>This is how the post will look to members after you save.</p>
              <div style={{ padding: 14, border: `1px dashed ${theme.tealDeep}`, borderRadius: theme.radius.md, background: 'white', marginBottom: 12 }}>
                <PostBody post={previewPost} content={draft} />
              </div>
              <ImageGrid images={shownImages} />
              {!shownImages.length && images.length > 0 && <p style={{ fontSize: 12.5, color: theme.textMid }}>All images will be removed.</p>}
            </div>
          )}

          {editing && (formError || (dirty && check && !check.ok)) && (
            <p role="alert" style={{ margin: '12px 0 0', fontSize: 12.5, color: theme.danger }}>{formError || check.error}</p>
          )}
          {editing && !dirty && !conflict && <p style={{ margin: '12px 0 0', fontSize: 12, color: theme.textLight }}>No changes yet.</p>}
        </div>
      )}
    </Modal>
  )
}
