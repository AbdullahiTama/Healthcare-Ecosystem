// One story under review: read it as readers will, see who sent it and how to reach them, its edit history, and act
// on it (edit, approve and publish, reject or take down with a reason, delete).
//
// Every action goes to /api/admin-auth, which checks the `news` permission and writes through
// public.news_admin_review: the database validates the content with the same rules authors face, records the
// revision and the audit row, and notifies the author. The checks here are for the editor's benefit only.
//
// Concurrency: every write carries the content_version the editor opened. If the author changed the story (or its
// co-authors) in the meantime the server refuses (409) and the screen reloads the latest version instead of
// overwriting it.
//
// Co-authors (Phase 3): shown with the lead writer, editable like any other field (sent only when the list changed),
// and every change is in the edit history with who made it.
import { useEffect, useId, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Check, Edit, ExternalLink, Image as ImageIcon, Mail, Phone, Trash2, X } from 'lucide-react'
import { Button, Card, CardSkeleton, ErrorState, Input, Pill, Textarea } from '@care-ecosystem/design-system/components/ui'
import { theme } from '../../../../styles/theme'
import { supabase } from '../../../../config/supabaseClient'
import { keys, useAdminNewsDetail } from '../../../../hooks/queries'
import { contentRepository } from '../../repositories/contentRepository'
import ArticleBody from '../../../news-publishing/ArticleBody.jsx'
import ArticleEditor from '../../../news-publishing/ArticleEditor.jsx'
import { LIMITS, validateArticle } from '../../../news-publishing/articleBlocks.js'
import { NewsImageError, uploadNewsImageFile } from '../../../news-publishing/newsImageUpload.js'
import ContributorPicker from '../../../news-publishing/ContributorPicker.jsx'
import { AuthorAvatar } from '../../../news-publishing/Byline.jsx'
import { newsRepository } from '../../../news-publishing/repositories'
import { contributorIds, pickerItem, safeAvatarUrl } from '../../../../lib/newsAuthors.js'
import { newsPath, professionalPath } from '../../../../lib/seo/slugs.js'
import { timeAgo } from '../../ui'
import { adminKey } from '../../hooks/useAdminQuery.js'
import RejectNewsDialog from './RejectNewsDialog.jsx'
import NewsCommentModeration from './NewsCommentModeration.jsx'
import NewsSeoPanel from './NewsSeoPanel.jsx'
import NewsLabelPanel from './NewsLabelPanel.jsx'
import { NEWS_STATUS, REVISION_KIND, authorName, contributorChange, formatDateTime } from './newsReviewLabels.js'

// hero_image_alt: the main image's description (carefind_20270308, A89). The story is read with every column, so it
// carries the field exactly when the database has it; before that migration the field is not shown, its draft value
// stays '' like the story's, and so it is never sent (the old news_admin_review would refuse it).
const EDIT_FIELDS = ['headline', 'subtitle', 'body', 'hero_image_url', 'hero_image_alt']
const hasAltField = (story) => !!story && Object.prototype.hasOwnProperty.call(story, 'hero_image_alt')
const cleanText = (v) => String(v ?? '').replace(/\s+/g, ' ').trim()

// The database's rule (news_hero_alt_problem), applied when the image or its description changes: an older story
// whose image is left alone can still be published without one.
export function heroAltProblem(draft, story) {
  if (!hasAltField(story)) return null
  const hero = cleanText(draft.hero_image_url)
  const alt = cleanText(draft.hero_image_alt)
  if (hero === cleanText(story.hero_image_url) && alt === cleanText(story.hero_image_alt)) return null
  if (!hero) return null
  if (!alt) return 'Describe the main image for readers who cannot see it.'
  if (alt.length > LIMITS.alt) return `The main image description is too long (${LIMITS.alt} characters at most).`
  return null
}
const CONFLICT_RE = /changed since you opened it/i

const sectionLabel = { fontSize: 11, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }
const linkButton = {
  display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 40, padding: '0 14px', borderRadius: 8,
  background: theme.tealDeep, color: '#fff', fontSize: 12, fontWeight: 700, textDecoration: 'none',
}

function draftFrom(story, credits) {
  return {
    headline: story.headline || '', subtitle: story.subtitle || '', body: story.body || '', hero_image_url: story.hero_image_url || '',
    hero_image_alt: story.hero_image_alt || '',
    contributors: (credits || []).map(pickerItem),
  }
}

// Only the fields the editor actually changed are sent; the co-authors only when the list (or its order) changed.
function changedFields(draft, story, credits) {
  const out = {}
  for (const k of EDIT_FIELDS) {
    if ((draft[k] || '') !== (story[k] || '')) out[k] = draft[k] || ''
  }
  const before = (credits || []).map((c) => c.user_id)
  const after = contributorIds(draft.contributors)
  if (before.join(',') !== after.join(',')) out.contributors = after
  return out
}

const profileHref = (id, p) => professionalPath({ id, full_name: p?.name || p?.full_name, specialty: p?.specialty, verification_label: p?.verification_label })

async function signedInUserId() {
  const { data } = await supabase.auth.getSession()
  return data?.session?.user?.id || null
}

export default function NewsReviewDetail({ id, onBack, showToast, askConfirm }) {
  const qc = useQueryClient()
  const { data, isLoading, error, refetch } = useAdminNewsDetail(id)
  const story = data?.story
  const credits = data?.contributors
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState('')
  const busyRef = useRef(false)
  const [formError, setFormError] = useState('')
  const [rejectOpen, setRejectOpen] = useState(false)
  const [uploads, setUploads] = useState(0)
  const [heroUploading, setHeroUploading] = useState(false)
  const [editorUid, setEditorUid] = useState(null)
  const headingRef = useRef(null)
  const heroInputRef = useRef(null)
  const errorId = useId()

  // Move focus to the story when it opens, so keyboard and screen-reader users land on it rather than the old list.
  useEffect(() => { if (story) headingRef.current?.focus() }, [story?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const editing = draft !== null
  const dirty = editing && story && Object.keys(changedFields(draft, story, credits)).length > 0
  const status = NEWS_STATUS[story?.status] || { label: story?.status || 'Unknown', type: 'gray' }

  function refreshLists() {
    qc.invalidateQueries({ queryKey: keys.adminNews })
    // The dashboard and the attention bell count pending stories.
    qc.invalidateQueries({ queryKey: adminKey('get_dashboard_summary') })
  }

  // One action at a time: a second tap while a request is in flight does nothing (no duplicate approvals or saves).
  async function run(kind, action, success) {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(kind)
    setFormError('')
    try {
      await action()
      showToast?.(success, { type: 'success' })
      refreshLists()
      return true
    } catch (err) {
      const message = err?.message || 'Something went wrong. Try again.'
      if (CONFLICT_RE.test(message)) {
        setFormError('The author changed this story while you had it open. The latest version is now shown; your edits were not saved.')
        setDraft(null)
        refetch()
      } else {
        setFormError(message)
      }
      showToast?.(message, { type: 'error' })
      return false
    } finally {
      busyRef.current = false
      setBusy('')
    }
  }

  async function startEditing() {
    setFormError('')
    setEditorUid(await signedInUserId())
    setDraft(draftFrom(story, credits))
  }

  function cancelEditing() {
    if (!dirty) { setDraft(null); setFormError(''); return }
    askConfirm({
      title: 'Discard your changes?',
      consequence: 'Your edits to this story have not been saved and will be lost. The story stays as it was.',
      confirmLabel: 'Discard changes',
      action: () => { setDraft(null); setFormError('') },
    })
  }

  // Checks the draft with the same rules the database applies, so the editor sees the reason before sending.
  function checkDraft() {
    if (uploads > 0 || heroUploading) return 'Wait for the images to finish uploading.'
    const altProblem = heroAltProblem(draft, story)
    if (altProblem) return altProblem
    return validateArticle({
      authorId: story.author_id,
      headline: draft.headline,
      subtitle: draft.subtitle,
      body: draft.body,
      heroUrl: draft.hero_image_url,
      extraFolders: editorUid ? [editorUid] : [],
    })
  }

  async function save() {
    const fields = changedFields(draft, story, credits)
    if (!Object.keys(fields).length) { setDraft(null); return }
    const problem = checkDraft()
    if (problem) { setFormError(problem); return }
    const ok = await run('save', () => contentRepository.saveNews(id, { fields, expectedVersion: story.content_version }), 'Changes saved.')
    if (ok) setDraft(null)
  }

  async function approve() {
    const fields = editing ? changedFields(draft, story, credits) : {}
    if (editing) {
      const problem = checkDraft()
      if (problem) { setFormError(problem); return }
    }
    const ok = await run('approve', () => contentRepository.approveNews(id, { fields, expectedVersion: story.content_version }), 'Published. The author has been told.')
    if (ok) setDraft(null)
  }

  async function reject(reason) {
    const ok = await run('reject', () => contentRepository.rejectNews(id, { reason, expectedVersion: story.content_version }),
      story.status === 'approved' ? 'Taken down. The author has been told why.' : 'Not approved. The author has been told why.')
    if (ok) setRejectOpen(false)
  }

  function remove() {
    askConfirm({
      title: 'Permanently delete this story?',
      consequence: `“${story.headline}” and its edit history are removed for good, and the author is not told. To remove a story but keep its history and let the author fix it, use ${story.status === 'approved' ? 'Take down' : 'Reject'} instead.`,
      confirmLabel: 'Delete story',
      action: async () => {
        const ok = await run('delete', () => contentRepository.deleteNews(id), 'Story deleted.')
        if (ok) onBack()
      },
    })
  }

  async function uploadImage(file) {
    const uid = editorUid || await signedInUserId()
    if (!uid) throw new NewsImageError('Your session has expired. Sign in again to add images.')
    const { path, width, height } = await uploadNewsImageFile(file, uid)
    return { path, width, height }
  }

  async function replaceHero(file) {
    setHeroUploading(true)
    setFormError('')
    try {
      const uid = editorUid || await signedInUserId()
      const { url } = await uploadNewsImageFile(file, uid)
      // A new picture needs its own description: the old one is cleared for the editor to write.
      setDraft((d) => (d ? { ...d, hero_image_url: url, hero_image_alt: '' } : d))
    } catch (err) {
      const message = err instanceof NewsImageError ? err.message : 'The image could not be uploaded. Try again.'
      if (!(err instanceof NewsImageError)) console.error('[admin news] main image upload failed:', err)
      setFormError(message)
    } finally {
      setHeroUploading(false)
    }
  }

  const back = (
    <Button variant="ghost" size="sm" leftIcon={<ArrowLeft size={14} aria-hidden="true" />} onClick={() => (dirty ? cancelEditing() : onBack())}>
      Back to the list
    </Button>
  )

  if (isLoading) {
    return (
      <div aria-busy="true">
        {back}
        <div role="status" aria-live="polite" style={{ position: 'absolute', left: -9999 }}>Loading the story…</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}><CardSkeleton /><CardSkeleton /></div>
      </div>
    )
  }
  if (error || !story) {
    return (
      <div>
        {back}
        <ErrorState message={error?.message || 'This story could not be found. It may have been deleted.'} onRetry={() => refetch()} />
      </div>
    )
  }

  const author = data.author
  const phone = story.contact_phone || data.verifiedPhone
  // Only an https image is drawn; new writes are limited to the news-images bucket by the database, old rows are not.
  const heroCandidate = editing ? draft.hero_image_url : story.hero_image_url
  const heroUrl = /^https:\/\//i.test(heroCandidate || '') ? heroCandidate : ''
  const revisions = data.revisions || []

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        {back}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Pill label={status.label} type={status.type} />
          <span style={{ fontSize: 12, color: theme.textLight }}>Version {story.content_version}</span>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
        <Card style={{ padding: 20, flex: '2 1 520px', minWidth: 0 }}>
          {editing ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <Input
                id={`news-headline-${id}`}
                label="Headline"
                value={draft.headline}
                onChange={(v) => setDraft((d) => ({ ...d, headline: v }))}
                required
                maxLength={LIMITS.headline}
              />
              <Textarea
                id={`news-summary-${id}`}
                label="Summary (optional)"
                value={draft.subtitle}
                rows={2}
                maxLength={LIMITS.subtitle}
                onChange={(v) => setDraft((d) => ({ ...d, subtitle: v }))}
              />
              <div>
                <div style={sectionLabel}>Main image</div>
                {heroUrl ? (
                  <img src={heroUrl} alt="" style={{ display: 'block', width: '100%', maxHeight: 260, objectFit: 'cover', borderRadius: 8, background: theme.bg }} />
                ) : (
                  <p style={{ margin: 0, fontSize: 13, color: theme.textLight }}>No main image.</p>
                )}
                <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                  <Button variant="outline" size="sm" leftIcon={<ImageIcon size={14} aria-hidden="true" />} loading={heroUploading} loadingText="Uploading image…" onClick={() => heroInputRef.current?.click()}>
                    {heroUrl ? 'Replace main image' : 'Add a main image'}
                  </Button>
                  {heroUrl && (
                    <Button variant="ghost" size="sm" onClick={() => setDraft((d) => ({ ...d, hero_image_url: '', hero_image_alt: '' }))}>Remove main image</Button>
                  )}
                  <input
                    ref={heroInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/*"
                    aria-label="Choose a main image"
                    style={{ display: 'none' }}
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) replaceHero(f) }}
                  />
                </div>
                {heroUrl && hasAltField(story) && (
                  <div style={{ marginTop: 10 }}>
                    <Input
                      id={`news-hero-alt-${id}`}
                      label="Describe the main image"
                      value={draft.hero_image_alt}
                      onChange={(v) => setDraft((d) => ({ ...d, hero_image_alt: v }))}
                      maxLength={LIMITS.alt}
                      placeholder="What the picture shows"
                      helperText="For readers who cannot see it. Required when the image or its description changes."
                    />
                  </div>
                )}
              </div>
              <div>
                <div style={sectionLabel}>Article</div>
                <ArticleEditor
                  value={draft.body}
                  onChange={(v) => setDraft((d) => ({ ...d, body: v }))}
                  onUploadImage={uploadImage}
                  onUploadingChange={setUploads}
                />
              </div>
              <ContributorPicker
                value={draft.contributors}
                onChange={(v) => setDraft((d) => ({ ...d, contributors: v }))}
                lead={{ id: story.author_id, name: authorName(author), avatarUrl: safeAvatarUrl(author?.avatar_url) }}
                search={newsRepository.searchContributors}
                hint="The lead writer cannot be changed. A change here is recorded in the edit history; once the story is published, readers see it straight away."
                disabled={!!busy}
              />
            </div>
          ) : (
            <article aria-labelledby={`news-title-${id}`}>
              <h2 id={`news-title-${id}`} ref={headingRef} tabIndex={-1} style={{ margin: '0 0 6px', fontFamily: theme.fontDisplay, fontSize: 24, lineHeight: 1.25, color: theme.navy, outline: 'none' }}>
                {story.headline}
              </h2>
              {story.subtitle && <p style={{ margin: '0 0 12px', fontSize: 15, lineHeight: 1.5, color: theme.textMid }}>{story.subtitle}</p>}
              {heroUrl && (
                <figure style={{ margin: '8px 0 16px' }}>
                  <img src={heroUrl} alt={story.hero_image_alt || ''} style={{ display: 'block', width: '100%', maxHeight: 360, objectFit: 'cover', borderRadius: 8, background: theme.bg }} />
                  {hasAltField(story) && (
                    <figcaption style={{ marginTop: 6, fontSize: 12, color: theme.textLight }}>
                      {story.hero_image_alt ? `Image description: ${story.hero_image_alt}` : 'No image description (sent before descriptions were asked for).'}
                    </figcaption>
                  )}
                </figure>
              )}
              <ArticleBody value={story.body} />
            </article>
          )}

          {formError && (
            <p id={errorId} role="alert" style={{ margin: '12px 0 0', padding: '10px 12px', borderRadius: 8, background: theme.dangerBg, color: theme.danger, fontSize: 13, fontWeight: 600 }}>
              {formError}
            </p>
          )}

          <div role="group" aria-label="Review actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 16, paddingTop: 16, borderTop: `1px solid ${theme.border}` }}>
            {editing ? (
              <>
                <Button variant="primary" size="sm" leftIcon={<Check size={14} aria-hidden="true" />} loading={busy === 'save'} loadingText="Saving…" disabled={!!busy && busy !== 'save'} onClick={save}>
                  Save changes
                </Button>
                {story.status !== 'approved' && (
                  <Button variant="secondary" size="sm" loading={busy === 'approve'} loadingText="Publishing…" disabled={!!busy && busy !== 'approve'} onClick={approve}>
                    Save and publish
                  </Button>
                )}
                <Button variant="ghost" size="sm" disabled={!!busy} onClick={cancelEditing}>Cancel</Button>
              </>
            ) : (
              <>
                {story.status !== 'approved' && (
                  <Button variant="primary" size="sm" leftIcon={<Check size={14} aria-hidden="true" />} loading={busy === 'approve'} loadingText="Publishing…" disabled={!!busy && busy !== 'approve'} onClick={approve}>
                    Approve and publish
                  </Button>
                )}
                <Button variant="outline" size="sm" leftIcon={<Edit size={14} aria-hidden="true" />} disabled={!!busy} onClick={startEditing}>Edit</Button>
                {story.status !== 'rejected' && (
                  <Button variant="outline" size="sm" leftIcon={<X size={14} aria-hidden="true" />} disabled={!!busy} onClick={() => setRejectOpen(true)}>
                    {story.status === 'approved' ? 'Take down' : 'Reject'}
                  </Button>
                )}
                {story.status === 'approved' && (
                  <a href={newsPath(story)} target="_blank" rel="noopener noreferrer" style={{ ...linkButton, background: '#fff', color: theme.tealDeep, border: `1px solid ${theme.border}` }}>
                    <ExternalLink size={14} aria-hidden="true" /> Open on CareFind
                  </a>
                )}
                <Button variant="ghost" size="sm" leftIcon={<Trash2 size={14} aria-hidden="true" />} disabled={!!busy} onClick={remove} style={{ marginLeft: 'auto', color: theme.alert }}>
                  Delete
                </Button>
              </>
            )}
          </div>
        </Card>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, flex: '1 1 280px', minWidth: 0 }}>
          <Card style={{ padding: 16 }}>
            <div style={sectionLabel}>Authors</div>
            <ul aria-label="Authors" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <li style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <AuthorAvatar author={{ name: authorName(author), avatarUrl: safeAvatarUrl(author?.avatar_url) }} size={36} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: theme.textDark }}>
                    {story.author_id
                      ? <a href={profileHref(story.author_id, author)} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>{authorName(author)}</a>
                      : authorName(author)}
                  </div>
                  <div style={{ fontSize: 12, color: theme.textLight }}>
                    <strong style={{ color: theme.tealDeep }}>Lead writer</strong> · <span title={formatDateTime(story.submitted_at)}>{story.status === 'pending' ? 'waiting' : 'sent'} since {timeAgo(story.submitted_at)}</span>
                  </div>
                </div>
              </li>
              {(credits || []).map((c) => (
                <li key={c.user_id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <AuthorAvatar author={{ name: c.name, avatarUrl: safeAvatarUrl(c.avatar_url) }} size={32} />
                  <div style={{ minWidth: 0, fontSize: 12, color: theme.textLight }}>
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: theme.textDark }}>
                      <a href={profileHref(c.user_id, c)} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>{c.name}</a>
                    </div>
                    <div>
                      Co-author{c.added_by ? ` · added by ${c.added_by}` : ''}
                      {c.recorded_name && c.recorded_name !== c.name ? ` · credited as “${c.recorded_name}”` : ''}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            {!(credits || []).length && <p style={{ margin: '8px 0 0', fontSize: 12, color: theme.textLight }}>No co-authors.</p>}
            <dl style={{ margin: '12px 0 0', display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 10px', fontSize: 12, color: theme.textMid }}>
              <dt style={{ fontWeight: 700 }}>Submitted</dt><dd style={{ margin: 0 }}>{formatDateTime(story.submitted_at)}</dd>
              {story.published_at && (<><dt style={{ fontWeight: 700 }}>Published</dt><dd style={{ margin: 0 }}>{formatDateTime(story.published_at)}</dd></>)}
              {story.reviewed_at && (<><dt style={{ fontWeight: 700 }}>Reviewed</dt><dd style={{ margin: 0 }}>{formatDateTime(story.reviewed_at)}{story.reviewed_by_name ? ` by ${story.reviewed_by_name}` : ''}</dd></>)}
            </dl>
            {story.status === 'rejected' && story.rejection_reason && (
              <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 8, background: theme.warningBg, fontSize: 13, color: theme.textDark }}>
                <strong>Reason given to the author:</strong> {story.rejection_reason}
              </div>
            )}
          </Card>

          <NewsSeoPanel story={story} showToast={showToast} onSaved={() => { refetch(); refreshLists() }} />

          <NewsLabelPanel story={story} showToast={showToast} onSaved={() => { refetch(); refreshLists() }} />

          <Card style={{ padding: 16 }}>
            <div style={sectionLabel}>Contact the author</div>
            <p style={{ margin: '0 0 10px', fontSize: 11, color: theme.textLight }}>For the editors only. Never shown on the story.</p>
            {!phone && !story.contact_email && <p style={{ margin: 0, fontSize: 13, color: theme.textLight }}>No contact details were given.</p>}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {phone && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Phone size={14} color={theme.textMid} aria-hidden="true" />
                  <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: theme.textDark, wordBreak: 'break-all' }}>{phone}</span>
                  <a href={`tel:${phone.replace(/[^\d+]/g, '')}`} style={linkButton} aria-label={`Call ${authorName(author)}`}>Call</a>
                </div>
              )}
              {story.contact_email && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Mail size={14} color={theme.textMid} aria-hidden="true" />
                  <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: theme.textDark, wordBreak: 'break-all' }}>{story.contact_email}</span>
                  <a href={`mailto:${encodeURIComponent(story.contact_email)}`} style={linkButton} aria-label={`Email ${authorName(author)}`}>Email</a>
                </div>
              )}
            </div>
          </Card>

          {story.status === 'approved' && (
            <Card style={{ padding: 16 }}>
              <details>
                <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 700, color: theme.navy, minHeight: 32, display: 'flex', alignItems: 'center' }}>
                  Readers’ comments
                </summary>
                <div style={{ marginTop: 10 }}>
                  <NewsCommentModeration newsId={id} showToast={showToast} />
                </div>
              </details>
            </Card>
          )}

          <Card style={{ padding: 16 }}>
            <details>
              <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 700, color: theme.navy, minHeight: 32, display: 'flex', alignItems: 'center' }}>
                Edit history ({revisions.length})
              </summary>
              {revisions.length === 0 ? (
                <p style={{ margin: '8px 0 0', fontSize: 12, color: theme.textLight }}>No history recorded yet.</p>
              ) : (
                <ol style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {revisions.map((r, i) => {
                    const credit = contributorChange(r, revisions[i + 1])
                    return (
                      <li key={r.id} style={{ fontSize: 12, color: theme.textMid, borderLeft: `2px solid ${theme.border}`, paddingLeft: 10 }}>
                        <div style={{ fontWeight: 700, color: theme.textDark }}>{REVISION_KIND[r.kind] || r.kind} · version {r.version}</div>
                        <div>{r.actor_admin_name || r.actor_user_name || (r.actor_user_id ? authorName(author) : 'CareFind')} · {formatDateTime(r.created_at)}</div>
                        {credit && <div style={{ marginTop: 2, color: theme.textDark }}>{credit}</div>}
                        {r.note && <div style={{ marginTop: 2, color: theme.textDark }}>“{r.note}”</div>}
                      </li>
                    )
                  })}
                </ol>
              )}
            </details>
          </Card>
        </div>
      </div>

      <RejectNewsDialog
        show={rejectOpen}
        headline={story.headline}
        takeDown={story.status === 'approved'}
        busy={busy === 'reject'}
        onCancel={() => setRejectOpen(false)}
        onSubmit={reject}
      />
    </div>
  )
}
