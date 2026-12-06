// The News composer: writing a new story, or editing one of your own that is waiting for review or was not
// approved (it then goes back to the queue). Full screen, with a preview that shows the story as readers will see it.
//
// Every check here is repeated by the database (news_guard_write / update_my_news, carefind_20270303); these are for
// the writer, so a problem is explained before anything is sent and nothing they wrote is lost.
import { useEffect, useId, useRef, useState } from 'react'
import { Eye, Image as ImageIcon, Pencil, Phone, X, Heart, MessageCircle, Share2, Repeat2, Bookmark, Gift, AlertTriangle } from 'lucide-react'
import { theme } from '../../styles/theme'
import { CardSkeleton, ErrorState } from '../../components/ui'
import { newsRepository } from './repositories'
import ArticleEditor from './ArticleEditor.jsx'
import { validateArticleForPublish, articleStats } from './articleContent.js'
import { validateArticle, LIMITS } from './articleBlocks.js'
import { uploadNewsImage, uploadNewsImageFile, checkPickedNewsImage, NewsImageError } from './newsImageUpload.js'
import ContributorPicker from './ContributorPicker.jsx'
import Byline from './Byline.jsx'
import { contributorIds, pickerItem, safeAvatarUrl, MAX_CONTRIBUTORS } from '../../lib/newsAuthors.js'

const draftKey = (userId) => `carefind:news-draft:${userId}`

function readDraft(userId) {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(draftKey(userId)) : null
    const d = raw ? JSON.parse(raw) : null
    return d && typeof d === 'object' ? d : null
  } catch {
    return null
  }
}

function writeDraft(userId, draft) {
  try {
    localStorage.setItem(draftKey(userId), JSON.stringify(draft))
  } catch {
    // storage full or blocked: the draft is simply not kept
  }
}

function clearDraft(userId) {
  try {
    localStorage.removeItem(draftKey(userId))
  } catch {
    // nothing to clear
  }
}

const hasWriting = ({ headline, subtitle, body }) => !!(String(headline || '').trim() || String(subtitle || '').trim() || articleStats(body).chars)

// Co-authors kept in a browser draft: only well-formed entries, at most the limit (the database checks them again).
function savedContributors(list) {
  if (!Array.isArray(list)) return []
  return list
    .filter((c) => c && typeof c.id === 'string' && typeof c.name === 'string')
    .slice(0, MAX_CONTRIBUTORS)
    .map((c) => ({ id: c.id, name: c.name, avatarUrl: safeAvatarUrl(c.avatarUrl), isVerified: !!c.isVerified, label: typeof c.label === 'string' ? c.label : '' }))
}

const CONTRIBUTOR_HINT = 'Optional. Credit other CareFind members who wrote this story with you. They are named on the story once it is published, and told when it is.'

const label = { fontSize: 12, fontWeight: 700, color: theme.navy, display: 'block', marginBottom: 5 }
const input = { width: '100%', padding: 12, fontSize: 14, border: `1px solid ${theme.border}`, borderRadius: 10, boxSizing: 'border-box' }

// Props: user, editingId (null for a new story), authorName, authorAvatar, onClose(), onSaved(), showToast(msg, opts)
export default function NewsComposer({ user, editingId = null, authorName, authorAvatar, onClose, onSaved, showToast }) {
  const isEdit = !!editingId
  const saved = !isEdit && user?.id ? readDraft(user.id) : null
  const ids = { headline: useId(), subtitle: useId(), phone: useId(), email: useId(), hero: useId(), heroAlt: useId(), heroAltHint: useId() }

  const [headline, setHeadline] = useState(saved?.headline || '')
  const [subtitle, setSubtitle] = useState(saved?.subtitle || '')
  const [body, setBody] = useState(saved?.body || '')
  const [contributors, setContributors] = useState(() => savedContributors(saved?.contributors))
  const [editorKey, setEditorKey] = useState(0)
  const [heroFile, setHeroFile] = useState(null)
  const [heroPreview, setHeroPreview] = useState(null)
  const [heroUrl, setHeroUrl] = useState(null) // existing hero of a story being edited
  const [heroAlt, setHeroAlt] = useState('') // the main image's description (carefind_20270308, A89)
  const [contactPhone, setContactPhone] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  const [previewing, setPreviewing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitMsg, setSubmitMsg] = useState('')
  const [submitOk, setSubmitOk] = useState(false)
  const [uploading, setUploading] = useState(0)
  const [restored, setRestored] = useState(!!(saved && hasWriting(saved)))
  const [draft, setDraft] = useState(null) // the story being edited, as loaded
  const [loading, setLoading] = useState(isEdit)
  const [loadError, setLoadError] = useState(null)
  const closeTimer = useRef(null)

  // Load the story being edited (own story, contact details included).
  async function loadDraft() {
    setLoading(true)
    setLoadError(null)
    try {
      const d = await newsRepository.getMyDraft(editingId)
      setDraft(d)
      setHeadline(d.headline || '')
      setSubtitle(d.subtitle || '')
      setBody(d.body || '')
      setHeroUrl(d.hero_image_url || null)
      setHeroPreview(d.hero_image_url || null)
      setHeroAlt(d.hero_image_alt || '')
      setContactPhone(d.contact_phone || '')
      setContactEmail(d.contact_email || '')
      setContributors((d.contributors || []).map(pickerItem))
      setEditorKey((k) => k + 1)
    } catch (err) {
      console.error('[news] could not load the story to edit:', err)
      setLoadError(err?.message || 'Could not open this story.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (isEdit) loadDraft()
    return () => clearTimeout(closeTimer.current)
  }, [editingId])

  // Keep an unsent new story in this browser (not the contact details or the image), so closing the composer or
  // losing the connection does not lose the writing or the co-authors chosen.
  useEffect(() => {
    if (isEdit || !user?.id || submitOk) return undefined
    const t = setTimeout(() => {
      if (hasWriting({ headline, subtitle, body })) writeDraft(user.id, { headline, subtitle, body, contributors, savedAt: new Date().toISOString() })
    }, 600)
    return () => clearTimeout(t)
  }, [headline, subtitle, body, contributors, isEdit, user?.id, submitOk])

  function discardDraft() {
    clearDraft(user.id)
    setHeadline(''); setSubtitle(''); setBody(''); setContributors([])
    setEditorKey((k) => k + 1)
    setRestored(false)
  }

  function handleHeroSelect(e) {
    const file = e.target.files[0]
    e.target.value = ''
    if (!file) return
    const problem = checkPickedNewsImage(file)
    if (problem) { setSubmitOk(false); setSubmitMsg(problem); return }
    setSubmitMsg('')
    setHeroFile(file)
    setHeroPreview(URL.createObjectURL(file))
  }

  // Removing the image removes its description: a later image is described afresh (the picker for a new image only
  // appears once the old one is removed, so this is the one place the description is cleared).
  function removeHero() {
    setHeroFile(null)
    setHeroPreview(null)
    setHeroUrl(null)
    setHeroAlt('')
  }

  const uploadInline = async (file) => {
    const { path, width, height } = await uploadNewsImageFile(file, user.id)
    return { path, width, height }
  }

  function fail(message, { toast = false } = {}) {
    setSubmitOk(false)
    setSubmitMsg(message)
    if (toast) showToast?.(message, { type: 'error' })
  }

  async function submitNews() {
    if (submitting) return
    if (!headline.trim()) return fail('Please add a headline.')
    if (!body.trim()) return fail('Please write the article body.')
    if (!contactPhone.trim()) return fail('Please add a contact phone number.')
    if (!contactEmail.trim()) return fail('Please add a contact email.')
    if (!user?.id) return fail('Please sign in to submit news.', { toast: true })
    if (uploading > 0) return fail('Wait for the images to finish uploading, then submit.')
    // The database applies the same rule (news_hero_alt_problem); checked here first so nothing is uploaded in vain.
    const altText = heroAlt.replace(/\s+/g, ' ').trim()
    if (heroPreview && !altText) return fail('Describe the main image for readers who cannot see it.')
    if (altText.length > LIMITS.alt) return fail(`The main image description is too long (${LIMITS.alt} characters at most).`)

    // Issue #4: validate and repair the block body before the hero upload and
    // the insert, so a body that would lose a section is refused with a clear
    // message instead of being published short.
    const check = validateArticleForPublish(body)
    if (!check.ok) return fail(check.error)
    const articleBody = check.content
    const problem = validateArticle({ authorId: user.id, headline, subtitle: subtitle.trim() || null, body: articleBody })
    if (problem) return fail(problem)

    setSubmitting(true)
    setSubmitMsg('')
    try {
      let hero = heroUrl
      if (heroFile) {
        try {
          hero = await uploadNewsImage(heroFile, user.id)
        } catch (err) {
          // A file the writer can replace (wrong type, too large): stop and say why, keeping everything they wrote.
          if (err instanceof NewsImageError) return fail(err.message)
          // Network or storage refusal: as before, the story goes in without its image and the writer is told.
          console.error('[news] hero image upload failed:', err)
          showToast?.('Hero image upload failed, submitting without image.', { type: 'warning' })
          hero = isEdit ? heroUrl : null
        }
      }

      // The repository returns nothing (insert) or the new state (edit) and throws on failure; the database
      // explains a refusal in words meant for the writer.
      try {
        if (isEdit) {
          await newsRepository.updateMyArticle({
            id: editingId,
            expectedVersion: draft?.content_version,
            headline: headline.trim(),
            subtitle: subtitle.trim() || null,
            body: articleBody,
            heroImageUrl: hero,
            heroImageAlt: hero ? altText : null,
            contactPhone: contactPhone.trim(),
            contactEmail: contactEmail.trim(),
            contributors: contributorIds(contributors),
          })
        } else {
          // The story and its co-authors are saved together or not at all (submit_news).
          await newsRepository.submitArticle({
            headline: headline.trim(),
            subtitle: subtitle.trim() || null,
            body: articleBody,
            heroImageUrl: hero,
            heroImageAlt: hero ? altText : null,
            contactPhone: contactPhone.trim(),
            contactEmail: contactEmail.trim(),
            contributors: contributorIds(contributors),
          })
        }
      } catch (error) {
        console.error('[news] submission failed:', error)
        return fail((isEdit ? 'Could not save: ' : 'Could not submit: ') + (error?.message || 'please try again.'), { toast: true })
      }

      if (!isEdit) clearDraft(user.id)
      setSubmitOk(true)
      setSubmitMsg(isEdit
        ? (draft?.status === 'rejected' ? 'Resubmitted. Your story is back in the review queue.' : 'Saved. Your story is waiting for review.')
        : 'Submitted! Your news is under review and will publish once approved.')
      if (!isEdit) {
        setHeadline(''); setSubtitle(''); setBody(''); setHeroFile(null); setHeroPreview(null); setHeroAlt(''); setContributors([])
        setContactPhone(''); setContactEmail(''); setPreviewing(false)
      }
      closeTimer.current = setTimeout(() => { onSaved?.() }, 1800)
    } finally {
      setSubmitting(false)
    }
  }

  const submitLabel = submitting
    ? (isEdit ? 'Saving…' : 'Submitting…')
    : (isEdit ? (draft?.status === 'rejected' ? 'Resubmit for review' : 'Save changes') : 'Submit')
  const title = previewing ? 'Preview' : (isEdit ? 'Edit your story' : 'Submit News')
  const busy = submitting || uploading > 0
  const lead = { id: user?.id || null, name: authorName || 'You', avatarUrl: safeAvatarUrl(authorAvatar), role: 'lead' }
  const previewAuthors = [lead, ...contributors.map((c) => ({ ...c, role: 'coauthor', profile: { is_verified: c.isVerified, verification_label: c.label } }))]

  return (
    <div role="dialog" aria-modal="true" aria-label={title} style={{ position: 'fixed', inset: 0, zIndex: 1100, background: '#fff', overflowY: 'auto', fontFamily: theme.fontFamily }}>
      <div style={{ maxWidth: 640, margin: '0 auto', padding: 16, paddingBottom: 40 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 900, color: theme.navy }}>{title}</h2>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {!loading && !loadError && (
              <button onClick={() => setPreviewing(!previewing)} style={{ padding: '6px 12px', background: previewing ? theme.navy : theme.tealMist, color: previewing ? '#fff' : theme.tealDeep, border: 'none', borderRadius: 16, fontWeight: 800, fontSize: 12 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {previewing ? <><Pencil size={13} aria-hidden="true" /> Back to editing</> : <><Eye size={13} aria-hidden="true" /> Preview</>}
                </span>
              </button>
            )}
            <button onClick={onClose} aria-label="Close" style={{ width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', color: theme.gray400, cursor: 'pointer' }}><X size={20} aria-hidden="true" /></button>
          </div>
        </div>

        {loading && <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}><CardSkeleton /><CardSkeleton /></div>}
        {!loading && loadError && <ErrorState message={loadError} onRetry={loadDraft} />}

        {!loading && !loadError && (
          <>
            {submitMsg && (
              <p role="status" aria-live="polite" style={{ fontSize: 13, margin: '0 0 12px 0', padding: '10px 12px', borderRadius: 10, background: submitOk ? theme.successBg : theme.dangerBg, color: submitOk ? theme.success : theme.danger, fontWeight: 600 }}>{submitMsg}</p>
            )}

            {isEdit && draft?.status === 'rejected' && draft.rejection_reason && (
              <div role="note" style={{ display: 'flex', gap: 8, margin: '0 0 12px', padding: '10px 12px', borderRadius: 10, background: theme.amberBg, color: theme.amberText, fontSize: 13 }}>
                <AlertTriangle size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
                <div>
                  <strong>Not approved yet.</strong> The editor said: “{draft.rejection_reason}”
                  <div style={{ marginTop: 4, fontSize: 12 }}>Make the changes, then resubmit. Your story goes back into the review queue.</div>
                </div>
              </div>
            )}

            {restored && !previewing && (
              <div role="note" style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '0 0 12px', padding: '8px 12px', borderRadius: 10, background: theme.tealMist, color: theme.tealDeep, fontSize: 12.5 }}>
                <span style={{ flex: 1 }}>We kept the story you had not sent yet.</span>
                <button type="button" onClick={discardDraft} style={{ background: 'none', border: 'none', color: theme.tealDeep, fontWeight: 800, fontSize: 12.5, textDecoration: 'underline', cursor: 'pointer' }}>Start over</button>
              </div>
            )}

            {previewing ? (
              /* ---------- PREVIEW (public article look) ---------- */
              <div style={{ fontFamily: theme.fontDisplay }}>
                <p style={{ margin: '0 0 10px 0', fontFamily: theme.fontFamily, fontSize: 11, fontWeight: 800, letterSpacing: '0.1em', color: theme.tealDeep, textTransform: 'uppercase' }}>Health</p>
                <h1 style={{ margin: '0 0 12px 0', fontSize: 27, fontWeight: 900, color: theme.navy, lineHeight: 1.13 }}>{headline || 'Your headline appears here'}</h1>
                {subtitle && <p style={{ margin: '0 0 16px 0', fontSize: 16, color: theme.textMid, lineHeight: 1.45, fontStyle: 'italic' }}>{subtitle}</p>}
                <Byline authors={previewAuthors} date="Draft preview" linkProfiles={false} />
                {heroPreview && <img src={heroPreview} alt={heroAlt.trim()} style={{ width: '100%', display: 'block', marginBottom: 18, borderRadius: 4 }} />}
                <div style={{ fontSize: 17, lineHeight: 1.7, color: '#1f2937' }}>
                  <ArticleEditor key={`preview-${editorKey}`} value={body} readOnly />
                </div>
                {/* The engagement row readers will see (NewsEngagementBar), same order, disabled until published. */}
                <div className="cf-eng-row" style={{ padding: '4px 18px', borderTop: `1px solid ${theme.border}`, borderBottom: `1px solid ${theme.border}`, margin: '8px 0' }}>
                  <div className="cf-eng-group">
                    {[[Heart, 'Like this article'], [MessageCircle, 'Comments'], [Share2, 'Share this article'], [Repeat2, 'Repost to the community feed']].map(([Icon, name]) => (
                      <button key={name} type="button" className="cf-eng-item" disabled title="Publish to enable engagement" aria-label={name} style={{ color: theme.gray500, opacity: 0.6 }}>
                        <Icon size={18} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                  <div className="cf-eng-group">
                    <span className="cf-eng-meta" style={{ color: theme.gray400, opacity: 0.6 }}><Eye size={15} aria-hidden="true" /> 0</span>
                    {[[Gift, 'Send a gift to the author'], [Bookmark, 'Save this article']].map(([Icon, name]) => (
                      <button key={name} type="button" className="cf-eng-item" disabled title="Publish to enable engagement" aria-label={name} style={{ color: theme.gray500, opacity: 0.6 }}>
                        <Icon size={18} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </div>
                <button onClick={submitNews} disabled={busy} style={{ width: '100%', marginTop: 16, padding: 13, background: theme.tealDeep, color: '#fff', border: 'none', borderRadius: 12, fontWeight: 800, fontSize: 14, fontFamily: theme.fontFamily, opacity: busy ? 0.7 : 1 }}>
                  {submitting ? submitLabel : (isEdit ? submitLabel : 'Looks good. Submit for review')}
                </button>
              </div>
            ) : (
              /* ---------- EDIT FORM ---------- */
              <div>
                <label htmlFor={ids.headline} style={label}>Headline</label>
                <input id={ids.headline} value={headline} maxLength={LIMITS.headline} onChange={(e) => setHeadline(e.target.value)} placeholder="A clear, strong headline" style={{ ...input, fontSize: 15, fontWeight: 700, marginBottom: 12 }} />

                <label htmlFor={ids.subtitle} style={label}>Subtitle / summary</label>
                <input id={ids.subtitle} value={subtitle} maxLength={LIMITS.subtitle} onChange={(e) => setSubtitle(e.target.value)} placeholder="One line that summarizes the story" style={{ ...input, marginBottom: 12 }} />

                <span style={label}>Main image</span>
                {heroPreview ? (
                  <div style={{ position: 'relative', marginBottom: 12 }}>
                    <img src={heroPreview} alt="" style={{ width: '100%', borderRadius: 10, maxHeight: 220, objectFit: 'cover' }} />
                    <button onClick={removeHero} aria-label="Remove main image" style={{ position: 'absolute', top: 8, right: 8, background: 'rgba(15,23,42,0.75)', color: '#fff', border: 'none', borderRadius: '50%', width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}><X size={15} aria-hidden="true" /></button>
                    <label htmlFor={ids.heroAlt} style={{ ...label, marginTop: 10 }}>Describe the main image *</label>
                    <p id={ids.heroAltHint} style={{ margin: '0 0 6px 0', fontSize: 11, color: theme.textLight }}>
                      For readers who cannot see it. Say what the picture shows, for example “A nurse vaccinating a child at a Kano clinic”.
                    </p>
                    <input id={ids.heroAlt} value={heroAlt} onChange={(e) => setHeroAlt(e.target.value)} maxLength={LIMITS.alt} required aria-required="true" aria-describedby={ids.heroAltHint} placeholder="What the picture shows" style={input} />
                  </div>
                ) : (
                  <label htmlFor={ids.hero} style={{ display: 'block', padding: 14, border: `1.5px dashed ${theme.border}`, borderRadius: 10, textAlign: 'center', color: theme.tealDeep, fontWeight: 700, fontSize: 13, marginBottom: 12, cursor: 'pointer' }}>
                    <ImageIcon size={16} aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 7 }} />Add a main image
                    <input id={ids.hero} type="file" accept="image/*" onChange={handleHeroSelect} style={{ display: 'none' }} />
                  </label>
                )}

                <span style={label}>Article body</span>
                <div style={{ marginBottom: 16 }}>
                  <ArticleEditor key={`edit-${editorKey}`} value={body} onChange={(val) => setBody(val)} onUploadImage={user?.id ? uploadInline : undefined} onUploadingChange={setUploading} />
                </div>

                <div style={{ marginBottom: 16 }}>
                  <ContributorPicker
                    value={contributors}
                    onChange={setContributors}
                    lead={lead}
                    leadLabel="(you)"
                    search={newsRepository.searchContributors}
                    hint={CONTRIBUTOR_HINT}
                    disabled={submitting}
                  />
                </div>

                {/* Contact details (required) */}
                <div style={{ background: theme.bg, borderRadius: 12, padding: 12, marginBottom: 16 }}>
                  <p style={{ margin: '0 0 8px 0', display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, fontWeight: 800, color: theme.navy }}><Phone size={14} aria-hidden="true" /> Your contact details</p>
                  <p style={{ margin: '0 0 10px 0', fontSize: 11, color: theme.textLight }}>Required. Our team may contact you to verify the story before publishing. It is not shown publicly.</p>
                  <label htmlFor={ids.phone} style={label}>Phone number *</label>
                  <input id={ids.phone} value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} type="tel" autoComplete="tel" maxLength={40} placeholder="e.g. 08012345678" style={{ ...input, marginBottom: 10 }} />
                  <label htmlFor={ids.email} style={label}>Email address *</label>
                  <input id={ids.email} value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} type="email" autoComplete="email" maxLength={254} placeholder="you@example.com" style={input} />
                </div>

                {uploading > 0 && <p role="status" style={{ margin: '0 0 8px', fontSize: 12, color: theme.tealDeep }}>Uploading {uploading} image{uploading === 1 ? '' : 's'}…</p>}
                <div style={{ display: 'flex', gap: 8 }}>
                  <button onClick={() => setPreviewing(true)} style={{ flex: 1, padding: 13, background: theme.tealMist, color: theme.tealDeep, border: `1px solid ${theme.tealDeep}`, borderRadius: 12, fontWeight: 800, fontSize: 14 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7 }}><Eye size={15} aria-hidden="true" /> Preview</span>
                  </button>
                  <button onClick={submitNews} disabled={busy} style={{ flex: 1, padding: 13, background: theme.tealDeep, color: '#fff', border: 'none', borderRadius: 12, fontWeight: 800, fontSize: 14, opacity: busy ? 0.7 : 1 }}>
                    {submitLabel}
                  </button>
                </div>
                <p style={{ margin: '8px 0 0 0', fontSize: 11, color: theme.textLight, textAlign: 'center' }}>Your story will be reviewed by our team before publishing.</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
