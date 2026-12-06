// Comment moderation for News: the newest comments (across stories, or one story's), with Hide and Restore.
//
// Hiding needs a reason (3 to 500 characters); the commenter is told it, the replies under the comment are hidden
// with it, and the action is audited (public.news_admin_comment, carefind_20270305_news_engagement.sql, through
// /api/admin-auth moderate_news_comment, which checks the `news` permission). Restoring brings back the replies that
// were hidden with it. Comment text is shown as plain text, never rendered as markup.
import { useEffect, useId, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { EyeOff, MessageCircle, RotateCcw } from 'lucide-react'
import { Button, Card, CardSkeleton, Empty, ErrorState, Modal, Pill } from '@care-ecosystem/design-system/components/ui'
import { theme } from '../../../../styles/theme'
import { keys, useAdminNewsComments } from '../../../../hooks/queries'
import { contentRepository } from '../../repositories/contentRepository'
import { FilterPills, timeAgo } from '../../ui'
import { formatDateTime } from './newsReviewLabels.js'

export const HIDE_REASON_MIN = 3
export const HIDE_REASON_MAX = 500

const pageBtn = (disabled) => ({
  minHeight: 40, minWidth: 44, padding: '6px 12px', borderRadius: 8, border: `1px solid ${theme.border}`,
  background: disabled ? theme.gray100 : '#fff', color: disabled ? theme.gray400 : theme.navy, fontWeight: 700, fontSize: 12,
  cursor: disabled ? 'not-allowed' : 'pointer', fontFamily: 'inherit',
})

function HideCommentDialog({ comment, busy, onCancel, onSubmit }) {
  const [reason, setReason] = useState('')
  const [touched, setTouched] = useState(false)
  const fieldId = useId()
  const errorId = useId()
  useEffect(() => { if (comment) { setReason(''); setTouched(false) } }, [comment])
  const length = [...reason.trim()].length
  const problem = length < HIDE_REASON_MIN
    ? 'Say why it is hidden (at least 3 characters).'
    : length > HIDE_REASON_MAX ? `Keep the reason under ${HIDE_REASON_MAX} characters.` : ''
  function submit(e) {
    e?.preventDefault?.()
    setTouched(true)
    if (problem || busy) return
    onSubmit(reason.trim())
  }
  return (
    <Modal
      show={!!comment}
      onClose={busy ? undefined : onCancel}
      preventClose={busy}
      title="Hide this comment?"
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy} style={{ flex: 1 }}>Cancel</Button>
          <Button variant="danger" size="md" onClick={submit} loading={busy} loadingText="Hiding…" style={{ flex: 1 }}>Hide and tell the commenter</Button>
        </>
      )}
    >
      <form onSubmit={submit} noValidate>
        <p style={{ margin: '0 0 12px', fontSize: 13, lineHeight: 1.55, color: theme.textMid }}>
          Readers stop seeing it, and any replies under it. {comment?.author_name || 'The commenter'} is told the reason. You can restore it later.
        </p>
        <label htmlFor={fieldId} style={{ display: 'block', fontSize: 12, fontWeight: 700, color: theme.navy, marginBottom: 4 }}>
          Reason <span aria-hidden="true">*</span>
        </label>
        <textarea
          id={fieldId}
          value={reason}
          rows={3}
          required
          aria-required="true"
          aria-invalid={!!(touched && problem)}
          aria-describedby={touched && problem ? errorId : undefined}
          maxLength={HIDE_REASON_MAX + 50}
          onChange={(e) => setReason(e.target.value)}
          onBlur={() => setTouched(true)}
          placeholder="e.g. Advertising a product, or a personal attack."
          style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', fontSize: 14, lineHeight: 1.5, borderRadius: 8, border: `1px solid ${touched && problem ? theme.alert : theme.border}`, fontFamily: 'inherit', resize: 'vertical' }}
        />
        {touched && problem && <p id={errorId} role="alert" style={{ margin: '6px 0 0', fontSize: 12, color: theme.alert, fontWeight: 600 }}>{problem}</p>}
      </form>
    </Modal>
  )
}

export default function NewsCommentModeration({ newsId = null, showToast, onOpenStory }) {
  const qc = useQueryClient()
  const [filter, setFilter] = useState('visible')
  const [page, setPage] = useState(1)
  const [hiding, setHiding] = useState(null)
  const [busy, setBusy] = useState(null)
  const { data, isLoading, isFetching, error, refetch } = useAdminNewsComments({ newsId, filter, page })
  const items = data?.items || []
  const totalPages = Math.max(1, Math.ceil((data?.total || 0) / (data?.pageSize || 50)))
  useEffect(() => { if (!isFetching && page > totalPages) setPage(totalPages) }, [page, totalPages, isFetching])

  async function moderate(comment, decision, reason) {
    if (busy) return
    setBusy(comment.id)
    try {
      const result = await contentRepository.moderateNewsComment(comment.id, decision, reason)
      const replies = result?.replies || 0
      showToast?.(decision === 'hide'
        ? `Comment hidden${replies ? `, with ${replies} ${replies === 1 ? 'reply' : 'replies'}` : ''}. The commenter was told why.`
        : `Comment restored${replies ? `, with ${replies} ${replies === 1 ? 'reply' : 'replies'}` : ''}.`, { type: 'success' })
      setHiding(null)
      qc.invalidateQueries({ queryKey: [...keys.adminNews, 'comments'] })
    } catch (err) {
      console.error('[admin] comment moderation failed:', err)
      showToast?.(err?.message || 'The comment could not be updated. Try again.', { type: 'error' })
    } finally {
      setBusy(null)
    }
  }

  const empty = {
    visible: 'No comments yet.',
    hidden: 'No hidden comments.',
    all: 'No comments yet.',
  }[filter]

  return (
    <div>
      <div role="group" aria-label="Show comments" style={{ marginBottom: 12 }}>
        <FilterPills
          options={[{ value: 'visible', label: 'Visible' }, { value: 'hidden', label: 'Hidden' }, { value: 'all', label: 'All' }]}
          value={filter}
          onChange={(v) => { setFilter(v); setPage(1) }}
        />
      </div>

      {error ? (
        <ErrorState message={/does not include News/i.test(error.message || '') ? error.message : 'Could not load comments.'} onRetry={() => refetch()} />
      ) : isLoading ? (
        <div aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div role="status" aria-live="polite" style={{ position: 'absolute', left: -9999 }}>Loading comments…</div>
          <CardSkeleton /><CardSkeleton />
        </div>
      ) : items.length === 0 ? (
        <Card style={{ padding: 0 }}>
          <Empty icon={<MessageCircle size={36} strokeWidth={1.5} color={theme.gray300} />} title={empty} description={filter === 'hidden' ? 'Comments you hide appear here, with the reason.' : 'Readers’ comments on published stories appear here.'} cause="none" />
        </Card>
      ) : (
        <ul aria-label="Comments" aria-busy={isFetching} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8, opacity: isFetching ? 0.7 : 1 }}>
          {items.map((c) => {
            const hidden = !!c.hidden_at
            const removed = !!c.deleted_at
            return (
              <li key={c.id} style={{ background: '#fff', border: `1px solid ${theme.border}`, borderLeft: `3px solid ${hidden ? theme.alert : theme.border}`, borderRadius: 10, padding: '10px 12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12, color: theme.textLight }}>
                  <strong style={{ color: theme.navy }}>{c.author_name}</strong>
                  {c.parent_id && <span>replied</span>}
                  <span aria-hidden="true">·</span>
                  <time dateTime={c.created_at} title={formatDateTime(c.created_at)}>{timeAgo(c.created_at)}</time>
                  {hidden && <Pill label="Hidden" type="red" />}
                  {removed && <Pill label="Deleted by the writer" type="gray" />}
                </div>
                {!newsId && c.story && (
                  <div style={{ fontSize: 12, marginTop: 2 }}>
                    on {onOpenStory
                      ? <button type="button" onClick={() => onOpenStory(c.story.id)} style={{ background: 'none', border: 'none', padding: 0, color: theme.tealDeep, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, textAlign: 'left' }}>“{c.story.headline}”</button>
                      : <span>“{c.story.headline}”</span>}
                  </div>
                )}
                <p style={{ margin: '6px 0 0', fontSize: 13.5, color: removed ? theme.textLight : theme.textDark, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontStyle: removed ? 'italic' : 'normal' }}>
                  {removed ? 'Deleted by the writer; kept because it has replies.' : c.content}
                </p>
                {hidden && (
                  <p style={{ margin: '6px 0 0', fontSize: 12, color: theme.textMid }}>
                    Hidden by {c.hidden_by_name || 'an editor'} {timeAgo(c.hidden_at)}: “{c.hidden_reason}”
                  </p>
                )}
                <div style={{ marginTop: 8 }}>
                  {hidden ? (
                    c.hidden_reason === 'Part of a hidden thread' ? (
                      <span style={{ fontSize: 12, color: theme.textLight }}>Restore the comment it replies to, to bring this back.</span>
                    ) : (
                      <button type="button" onClick={() => moderate(c, 'restore')} disabled={busy === c.id} aria-busy={busy === c.id} style={{ ...pageBtn(false), display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <RotateCcw size={13} aria-hidden="true" /> {busy === c.id ? 'Restoring…' : 'Restore'}
                      </button>
                    )
                  ) : (
                    <button type="button" onClick={() => setHiding(c)} disabled={busy === c.id} aria-label={`Hide the comment by ${c.author_name}`} style={{ ...pageBtn(false), display: 'inline-flex', alignItems: 'center', gap: 6, color: theme.alert }}>
                      <EyeOff size={13} aria-hidden="true" /> Hide
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {!error && totalPages > 1 && (
        <nav aria-label="Comment pages" style={{ display: 'flex', gap: 8, justifyContent: 'center', alignItems: 'center', marginTop: 12 }}>
          <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || isFetching} style={pageBtn(page <= 1)}>Previous</button>
          <span style={{ fontSize: 13, color: theme.textMid }} aria-live="polite">Page {page} of {totalPages}</span>
          <button type="button" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page >= totalPages || isFetching} style={pageBtn(page >= totalPages)}>Next</button>
        </nav>
      )}

      <HideCommentDialog comment={hiding} busy={!!hiding && busy === hiding.id} onCancel={() => setHiding(null)} onSubmit={(reason) => moderate(hiding, 'hide', reason)} />
    </div>
  )
}
