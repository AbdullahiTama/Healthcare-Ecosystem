import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { CornerDownRight, Trash2 } from 'lucide-react'
import { theme } from '../../styles/theme'
import { newsRepository } from './repositories'
import { renderMarkdown } from '../social-feed/markdown.jsx'
import VerifiedBadge from '../../components/VerifiedBadge.jsx'
import { ConfirmDialog } from '../../components/ui'
import { memberName, safeAvatarUrl } from '../../lib/newsAuthors.js'
import { engagementErrorMessage, threadComments } from './newsEngagement.js'

// The database's limit (news_comment_guard); checked here only to tell the writer before they post.
export const COMMENT_MAX = 2000

function timeAgoShort(dateStr) {
  const diff = Math.max(0, Math.floor((Date.now() - new Date(dateStr)) / 1000))
  if (diff < 60) return 'now'
  if (diff < 3600) return `${Math.floor(diff / 60)}m`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`
  return `${Math.floor(diff / 86400)}d`
}

function Face({ profile, size }) {
  const src = safeAvatarUrl(profile?.avatar_url)
  const initial = (memberName(profile)?.[0] || '?').toUpperCase()
  if (src) return <img src={src} alt="" width={size} height={size} style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} />
  return (
    <div aria-hidden="true" style={{ width: size, height: size, borderRadius: '50%', background: theme.tealDeep, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 800, fontSize: Math.round(size * 0.4), flexShrink: 0 }}>
      {initial}
    </div>
  )
}

function Composer({ value, onChange, onSubmit, posting, label, placeholder, autoFocus, onCancel }) {
  const ref = useRef(null)
  useEffect(() => { if (autoFocus) ref.current?.focus() }, [autoFocus])
  const length = value.trim().length
  const tooLong = value.length > COMMENT_MAX
  const disabled = posting || length === 0 || tooLong
  return (
    <form
      onSubmit={(e) => { e.preventDefault(); if (!disabled) onSubmit() }}
      style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 14 }}
    >
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !disabled) { e.preventDefault(); onSubmit() } }}
        aria-label={label}
        placeholder={placeholder}
        rows={2}
        style={{ width: '100%', padding: 10, fontSize: 13.5, border: `1px solid ${tooLong ? theme.danger : theme.border}`, borderRadius: 12, boxSizing: 'border-box', fontFamily: 'inherit', resize: 'vertical', lineHeight: 1.4 }}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'flex-end' }}>
        {value.length > COMMENT_MAX - 200 && (
          <span style={{ marginRight: 'auto', fontSize: 11.5, color: tooLong ? theme.danger : theme.textLight }}>
            {tooLong ? `${(value.length - COMMENT_MAX).toLocaleString()} characters over the limit` : `${(COMMENT_MAX - value.length).toLocaleString()} characters left`}
          </span>
        )}
        {onCancel && (
          <button type="button" onClick={onCancel} style={{ minHeight: 36, padding: '0 12px', background: 'none', border: `1px solid ${theme.border}`, borderRadius: 18, fontWeight: 700, fontSize: 12.5, color: theme.textMid, cursor: 'pointer' }}>
            Cancel
          </button>
        )}
        <button
          type="submit"
          disabled={disabled}
          aria-busy={posting}
          style={{ minHeight: 36, padding: '0 16px', background: disabled ? theme.gray300 : theme.tealDeep, color: '#fff', border: 'none', borderRadius: 18, fontWeight: 800, fontSize: 13, cursor: disabled ? 'not-allowed' : 'pointer' }}
        >
          {posting ? 'Posting…' : 'Post'}
        </button>
      </div>
    </form>
  )
}

// Comments on a News story, with one level of replies. The database decides everything that matters (who may post,
// length, the throttles, that a reply to a reply belongs to the top comment, notifications); this shows its answers.
// `onCountChange(update)` gets a function of the current count, or the database's own count after a delete.
function NewsComments({ newsId, user, toast, onCountChange, autoFocus = false }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [draft, setDraft] = useState('')
  const [posting, setPosting] = useState(false)
  const [replyTo, setReplyTo] = useState(null)
  const [replyDraft, setReplyDraft] = useState('')
  const [replying, setReplying] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)
  // Paging (A87): where the next page starts (the last top-level comment loaded from the server, never one posted
  // here), whether there is one, and its own loading and error state.
  const [cursor, setCursor] = useState(null)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState(false)
  const [moreStatus, setMoreStatus] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(false)
    setMoreError(false)
    setMoreStatus('')
    newsRepository.getComments(newsId)
      .then((page) => {
        if (cancelled) return
        setRows(page?.rows || [])
        setCursor(page?.cursor || null)
        setHasMore(!!page?.hasMore)
      })
      .catch((err) => {
        console.error('[news] comments failed to load:', err)
        if (!cancelled) setLoadError(true)
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [newsId, reloadKey])

  // The next page, merged by id: a comment already shown (posted here, or loaded twice) is not repeated.
  async function loadMore() {
    if (loadingMore || !hasMore) return
    setLoadingMore(true)
    setMoreError(false)
    try {
      const page = await newsRepository.getComments(newsId, { after: cursor })
      const incoming = page?.rows || []
      setRows((current) => {
        const seen = new Set(current.map((c) => c.id))
        return [...current, ...incoming.filter((c) => !seen.has(c.id))]
      })
      setCursor(page?.cursor || cursor)
      setHasMore(!!page?.hasMore)
      const shown = new Set(rows.map((c) => c.id))
      const added = incoming.filter((c) => !c.parent_id && !shown.has(c.id)).length
      setMoreStatus(added ? `${added} more ${added === 1 ? 'comment' : 'comments'} loaded.` : 'No more comments.')
    } catch (err) {
      console.error('[news] more comments failed to load:', err)
      setMoreError(true)
    } finally {
      setLoadingMore(false)
    }
  }

  const threads = useMemo(() => threadComments(rows), [rows])

  const post = useCallback(async (text, parentId) => {
    const comment = await newsRepository.addComment(newsId, text.trim(), parentId)
    if (comment?.id) setRows((r) => [...r, comment])
    onCountChange?.((n) => n + 1)
    return comment
  }, [newsId, onCountChange])

  async function postTop() {
    if (posting) return
    setPosting(true)
    try {
      await post(draft, null)
      setDraft('')
    } catch (err) {
      console.error('[news] comment failed:', err)
      toast.show(engagementErrorMessage(err, 'Could not post your comment. Please try again.'), { type: 'error' })
    } finally {
      setPosting(false)
    }
  }

  async function postReply() {
    if (replying || !replyTo) return
    setReplying(true)
    try {
      await post(replyDraft, replyTo.id)
      setReplyDraft('')
      setReplyTo(null)
    } catch (err) {
      console.error('[news] reply failed:', err)
      toast.show(engagementErrorMessage(err, 'Could not post your reply. Please try again.'), { type: 'error' })
    } finally {
      setReplying(false)
    }
  }

  async function remove() {
    const target = confirmDelete
    if (!target || deleting) return
    setDeleting(true)
    try {
      const result = await newsRepository.deleteComment(target.id)
      setRows((r) => (result?.removed === 'blanked'
        ? r.map((c) => (c.id === target.id ? { ...c, content: '', deleted_at: new Date().toISOString() } : c))
        : r.filter((c) => c.id !== target.id)))
      if (typeof result?.comment_count === 'number') onCountChange?.(() => result.comment_count)
      setConfirmDelete(null)
      toast.show('Comment deleted', { type: 'info' })
    } catch (err) {
      console.error('[news] comment delete failed:', err)
      toast.show(engagementErrorMessage(err, 'Could not delete your comment. Please try again.'), { type: 'error' })
    } finally {
      setDeleting(false)
    }
  }

  function startReply(comment) {
    if (!user) return
    setReplyTo({ id: comment.parent_id || comment.id, name: memberName(comment.profiles) || 'this member' })
    setReplyDraft('')
  }

  function renderComment(c, isReply) {
    const removed = !!c.deleted_at
    const name = memberName(c.profiles) || 'CareFind member'
    return (
      <li key={c.id} style={{ display: 'flex', gap: 10, marginBottom: 12, listStyle: 'none' }}>
        {removed ? <div aria-hidden="true" style={{ width: isReply ? 28 : 34, height: isReply ? 28 : 34, borderRadius: '50%', background: theme.gray100, flexShrink: 0 }} /> : <Face profile={c.profiles} size={isReply ? 28 : 34} />}
        <div style={{ flex: 1, minWidth: 0 }}>
          {removed ? (
            <p style={{ margin: 0, fontSize: 13, color: theme.textLight, fontStyle: 'italic' }}>This comment was removed.</p>
          ) : (
            <>
              <p style={{ margin: '0 0 2px 0', fontSize: 12.5 }}>
                <strong style={{ color: theme.navy }}>{name}</strong>
                <VerifiedBadge profile={c.profiles} size={12} style={{ marginLeft: 3 }} />
                <span style={{ color: theme.textLight, marginLeft: 6, fontWeight: 500 }}><time dateTime={c.created_at}>{timeAgoShort(c.created_at)}</time></span>
              </p>
              <div style={{ margin: 0, fontSize: 13.5, color: theme.textMid, lineHeight: 1.4, overflowWrap: 'anywhere' }}>{renderMarkdown(c.content)}</div>
              <div style={{ display: 'flex', gap: 4, marginTop: 2 }}>
                {user && (
                  <button type="button" onClick={() => startReply(c)} aria-label={`Reply to ${name}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 32, padding: '0 8px', background: 'none', border: 'none', color: theme.gray500, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                    <CornerDownRight size={13} aria-hidden="true" /> Reply
                  </button>
                )}
                {user && c.user_id === user.id && (
                  <button type="button" onClick={() => setConfirmDelete(c)} aria-label="Delete your comment" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 32, padding: '0 8px', background: 'none', border: 'none', color: theme.gray500, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                    <Trash2 size={13} aria-hidden="true" /> Delete
                  </button>
                )}
              </div>
            </>
          )}
          {!isReply && c.replies?.length > 0 && (
            <ul aria-label={`Replies to ${removed ? 'a removed comment' : name}`} style={{ margin: '10px 0 0', padding: 0 }}>
              {c.replies.map((r) => renderComment(r, true))}
            </ul>
          )}
          {!isReply && replyTo?.id === c.id && (
            <div style={{ marginTop: 6 }}>
              <Composer
                value={replyDraft}
                onChange={setReplyDraft}
                onSubmit={postReply}
                posting={replying}
                label={`Reply to ${replyTo.name}`}
                placeholder={`Reply to ${replyTo.name}…`}
                autoFocus
                onCancel={() => { setReplyTo(null); setReplyDraft('') }}
              />
            </div>
          )}
        </div>
      </li>
    )
  }

  return (
    <section aria-labelledby="news-comments-heading" style={{ padding: '4px 18px 8px', fontFamily: theme.fontFamily }}>
      <h2 id="news-comments-heading" style={{ margin: '0 0 12px 0', fontSize: 13, fontWeight: 800, color: theme.navy }}>Comments</h2>

      {user ? (
        <Composer value={draft} onChange={setDraft} onSubmit={postTop} posting={posting} label="Add a comment" placeholder="Add a comment…" autoFocus={autoFocus} />
      ) : (
        <Link to="/login" style={{ display: 'block', marginBottom: 14, padding: 10, fontSize: 13, border: `1px solid ${theme.border}`, borderRadius: 20, textAlign: 'center', background: theme.bg, color: theme.tealDeep, fontWeight: 700, textDecoration: 'none' }}>Log in to comment</Link>
      )}

      {loading && <p role="status" style={{ fontSize: 12.5, color: theme.textLight }}>Loading comments…</p>}
      {!loading && loadError && (
        <div role="alert" style={{ fontSize: 12.5, color: theme.textMid }}>
          Comments could not be loaded.{' '}
          <button type="button" onClick={() => setReloadKey((k) => k + 1)} style={{ minHeight: 32, background: 'none', border: 'none', color: theme.tealDeep, fontWeight: 800, cursor: 'pointer', padding: '0 4px' }}>Try again</button>
        </div>
      )}
      {!loading && !loadError && threads.length === 0 && <p style={{ fontSize: 12.5, color: theme.textLight }}>Be the first to comment.</p>}
      {!loading && !loadError && threads.length > 0 && (
        <ul aria-label="Comments" style={{ margin: 0, padding: 0 }}>
          {threads.map((c) => renderComment(c, false))}
        </ul>
      )}
      {!loading && !loadError && hasMore && (
        <div style={{ margin: '4px 0 8px' }}>
          <button
            type="button"
            onClick={loadMore}
            disabled={loadingMore}
            aria-busy={loadingMore || undefined}
            style={{ minHeight: 40, width: '100%', background: theme.bg, border: `1px solid ${theme.border}`, borderRadius: 20, color: theme.tealDeep, fontWeight: 800, fontSize: 13, cursor: loadingMore ? 'wait' : 'pointer' }}
          >
            {loadingMore ? 'Loading comments…' : 'Show more comments'}
          </button>
          {moreError && (
            <p role="alert" style={{ margin: '6px 0 0', fontSize: 12.5, color: theme.textMid }}>More comments could not be loaded. Try again.</p>
          )}
        </div>
      )}
      <p role="status" aria-live="polite" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', margin: 0 }}>{moreStatus}</p>

      <ConfirmDialog
        show={!!confirmDelete}
        onClose={() => !deleting && setConfirmDelete(null)}
        onConfirm={remove}
        title="Delete your comment?"
        consequence="It is removed for everyone. If people replied, their replies stay and your comment shows as removed."
        confirmLabel={deleting ? 'Deleting…' : 'Delete'}
      />
    </section>
  )
}

export default NewsComments
