// The News composer: writing a new story, or editing one of your own that is waiting for review or was not
// approved (it then goes back to the queue). Full screen, with a preview that shows the story as readers will see it.
//
// Every check here is repeated by the database (news_guard_write / update_my_news, carefind_20270303); these are for
// the writer, so a problem is explained before anything is sent and nothing they wrote is lost.
//
// Language: the composer's own text comes from the i18n catalogue (ui.newsCompose.*). Messages from the shared
// checks (articleBlocks.js, articleContent.js, newsImageUpload.js) and from the server, the block editor and the
// co-author picker are still English; such a message is marked lang="en". What people write is never translated.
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
import { useT, useText } from '../../i18n/LanguageContext.jsx'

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


const label = { fontSize: 12, fontWeight: 700, color: theme.navy, display: 'block', marginBottom: 5 }
const input = { width: '100%', padding: 12, fontSize: 14, border: `1px solid ${theme.border}`, borderRadius: 10, boxSizing: 'border-box' }

// Props: user, editingId (null for a new story), authorName, authorAvatar, onClose(), onSaved(), showToast(msg, opts)
export default function NewsComposer({ user, editingId = null, authorName, authorAvatar, onClose, onSaved, showToast }) {
  const isEdit = !!editingId
  const t = useT()
  const text = useText()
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
  const [submitMsgEn, setSubmitMsgEn] = useState(false) // the message came from a shared check or the server, in English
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
      setLoadError(err?.message || text('ui.newsCompose.openFailed'))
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

  function fail(message, { toast = false, en = false } = {}) {
    setSubmitOk(false)
    setSubmitMsg(message)
    setSubmitMsgEn(en)
    if (toast) showToast?.(message, { type: 'error' })
  }

  async function submitNews() {
    if (submitting) return
    if (!headline.trim()) return fail(text('ui.newsCompose.needHeadline'))
    if (!body.trim()) return fail(text('ui.newsCompose.needBody'))
    if (!contactPhone.trim()) return fail(text('ui.newsCompose.needPhone'))
    if (!contactEmail.trim()) return fail(text('ui.newsCompose.needEmail'))
    if (!user?.id) return fail(text('ui.newsCompose.signIn'), { toast: true })
    if (uploading > 0) return fail('Wait for the images to finish uploading, then submit.')
    // The database applies the same rule (news_hero_alt_problem); checked here first so nothing is uploaded in vain.
    const altText = heroAlt.replace(/\s+/g, ' ').trim()
    if (heroPreview && !altText) return fail(text('ui.newsCompose.needAlt'))
    if (altText.length > LIMITS.alt) return fail(text('ui.newsCompose.altTooLong', { max: LIMITS.alt }))

    // Issue #4: validate and repair the block body before the hero upload and
    // the insert, so a body that would lose a section is refused with a clear
    // message instead of being published short.
    const check = validateArticleForPublish(body)
    if (!check.ok) return fail(check.error, { en: true })
    const articleBody = check.content
    const problem = validateArticle({ authorId: user.id, headline, subtitle: subtitle.trim() || null, body: articleBody })
    if (problem) return fail(problem, { en: true })

    setSubmitting(true)
    setSubmitMsg('')
    try {
      let hero = heroUrl
      if (heroFile) {
        try {
          hero = await uploadNewsImage(heroFile, user.id)
        } catch (err) {
          // A file the writer can replace (wrong type, too large): stop and say why, keeping everything they wrote.
          if (err instanceof NewsImageError) return fail(err.message, { en: true })
          // Network or storage refusal: as before, the story goes in without its image and the writer is told.
          console.error('[news] hero image upload failed:', err)
          showToast?.(text('ui.newsCompose.heroFailed'), { type: 'warning' })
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
        return fail(text(isEdit ? 'ui.newsCompose.saveFailed' : 'ui.newsCompose.submitFailed', { error: error?.message || text('ui.compose.pleaseRetry') }), { toast: true })
      }

      if (!isEdit) clearDraft(user.id)
      setSubmitOk(true)
      setSubmitMsgEn(false)
      setSubmitMsg(isEdit
        ? (draft?.status === 'rejected' ? text('ui.newsCompose.resubmitted') : text('ui.newsCompose.saved'))
        : text('ui.newsCompose.submitted'))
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
    ? (isEdit ? text('ui.account.saving') : text('ui.newsCompose.submitting'))
    : (isEdit ? (draft?.status === 'rejected' ? text('ui.newsCompose.resubmit') : text('ui.newsCompose.saveChanges')) : text('ui.newsCompose.submit'))
  const title = previewing ? text('ui.newsCompose.preview') : (isEdit ? text('ui.newsCompose.editTitle') : text('ui.newsCompose.title'))
  const busy = submitting || uploading > 0
  const lead = { id: user?.id || null, name: authorName || text('ui.newsCompose.you'), avatarUrl: safeAvatarUrl(authorAvatar), role: 'lead' }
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
                  {previewing ? <><Pencil size={13} aria-hidden="true" /> {t('ui.newsCompose.backToEditing')}</> : <><Eye size={13} aria-hidden="true" /> {t('ui.newsCompose.preview')}</>}
                </span>
              </button>
            )}
            <button onClick={onClose} aria-label={text('ui.newsCompose.close')} style={{ width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', color: theme.gray400, cursor: 'pointer' }}><X size={20} aria-hidden="true" /></button>
          </div>
        </div>

        {loading && <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}><CardSkeleton /><CardSkeleton /></div>}
        {!loading && loadError && <ErrorState message={loadError} onRetry={loadDraft} />}

        {!loading && !loadError && (
          <>
            {submitMsg && (
              <p role="status" aria-live="polite" style={{ fontSize: 13, margin: '0 0 12px 0', padding: '10px 12px', borderRadius: 10, background: submitOk ? theme.successBg : theme.dangerBg, color: submitOk ? theme.success : theme.danger, fontWeight: 600 }} lang={submitMsgEn ? 'en' : undefined}>{submitMsg}</p>
            )}

            {isEdit && draft?.status === 'rejected' && draft.rejection_reason && (
              <div role="note" style={{ display: 'flex', gap: 8, margin: '0 0 12px', padding: '10px 12px', borderRadius: 10, background: theme.amberBg, color: theme.amberText, fontSize: 13 }}>
                <AlertTriangle size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
                <div>
                  <strong>{t('ui.newsCompose.notApproved')}</strong> {t('ui.newsCompose.editorSaid')} “{draft.rejection_reason}”
                  <div style={{ marginTop: 4, fontSize: 12 }}>{t('ui.newsCompose.makeChanges')}</div>
                </div>
              </div>
            )}

            {restored && !previewing && (
              <div role="note" style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '0 0 12px', padding: '8px 12px', borderRadius: 10, background: theme.tealMist, color: theme.tealDeep, fontSize: 12.5 }}>
                <span style={{ flex: 1 }}>{t('ui.newsCompose.restored')}</span>
                <button type="button" onClick={discardDraft} style={{ background: 'none', border: 'none', color: theme.tealDeep, fontWeight: 800, fontSize: 12.5, textDecoration: 'underline', cursor: 'pointer' }}>{t('ui.newsCompose.startOver')}</button>
              </div>
            )}

            {previewing ? (
              /* ---------- PREVIEW (public article look) ---------- */
              <div style={{ fontFamily: theme.fontDisplay }}>
                <p style={{ margin: '0 0 10px 0', fontFamily: theme.fontFamily, fontSize: 11, fontWeight: 800, letterSpacing: '0.1em', color: theme.tealDeep, textTransform: 'uppercase' }}>{t('ui.news.health')}</p>
                <h1 style={{ margin: '0 0 12px 0', fontSize: 27, fontWeight: 900, color: theme.navy, lineHeight: 1.13 }}>{headline || t('ui.newsCompose.headlinePlaceholderPreview')}</h1>
                {subtitle && <p style={{ margin: '0 0 16px 0', fontSize: 16, color: theme.textMid, lineHeight: 1.45, fontStyle: 'italic' }}>{subtitle}</p>}
                <Byline authors={previewAuthors} date={text('ui.newsCompose.draftPreview')} linkProfiles={false} />
                {heroPreview && <img src={heroPreview} alt={heroAlt.trim()} style={{ width: '100%', display: 'block', marginBottom: 18, borderRadius: 4 }} />}
                <div style={{ fontSize: 17, lineHeight: 1.7, color: '#1f2937' }}>
                  <ArticleEditor key={`preview-${editorKey}`} value={body} readOnly />
                </div>
                {/* The engagement row readers will see (NewsEngagementBar), same order, disabled until published. */}
                <div className="cf-eng-row" style={{ padding: '4px 18px', borderTop: `1px solid ${theme.border}`, borderBottom: `1px solid ${theme.border}`, margin: '8px 0' }}>
                  <div className="cf-eng-group">
                    {[[Heart, text('ui.eng.likeArticle')], [MessageCircle, text('ui.eng.comments')], [Share2, text('ui.news.share')], [Repeat2, text('ui.eng.repostToFeed')]].map(([Icon, name]) => (
                      <button key={name} type="button" className="cf-eng-item" disabled title={text('ui.newsCompose.publishToEngage')} aria-label={name} style={{ color: theme.gray500, opacity: 0.6 }}>
                        <Icon size={18} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                  <div className="cf-eng-group">
                    <span className="cf-eng-meta" style={{ color: theme.gray400, opacity: 0.6 }}><Eye size={15} aria-hidden="true" /> 0</span>
                    {[[Gift, text('ui.eng.giftAuthor')], [Bookmark, text('ui.eng.saveArticle')]].map(([Icon, name]) => (
                      <button key={name} type="button" className="cf-eng-item" disabled title={text('ui.newsCompose.publishToEngage')} aria-label={name} style={{ color: theme.gray500, opacity: 0.6 }}>
                        <Icon size={18} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </div>
                <button onClick={submitNews} disabled={busy} style={{ width: '100%', marginTop: 16, padding: 13, background: theme.tealDeep, color: '#fff', border: 'none', borderRadius: 12, fontWeight: 800, fontSize: 14, fontFamily: theme.fontFamily, opacity: busy ? 0.7 : 1 }}>
                  {submitting ? submitLabel : (isEdit ? submitLabel : t('ui.newsCompose.looksGood'))}
                </button>
              </div>
            ) : (
              /* ---------- EDIT FORM ---------- */
              <div>
                <label htmlFor={ids.headline} style={label}>{t('ui.newsCompose.headline')}</label>
                <input id={ids.headline} value={headline} maxLength={LIMITS.headline} onChange={(e) => setHeadline(e.target.value)} placeholder={text('ui.newsCompose.headlineHint')} style={{ ...input, fontSize: 15, fontWeight: 700, marginBottom: 12 }} />

                <label htmlFor={ids.subtitle} style={label}>{t('ui.newsCompose.subtitle')}</label>
                <input id={ids.subtitle} value={subtitle} maxLength={LIMITS.subtitle} onChange={(e) => setSubtitle(e.target.value)} placeholder={text('ui.newsCompose.subtitleHint')} style={{ ...input, marginBottom: 12 }} />

                <span style={label}>{t('ui.newsCompose.mainImage')}</span>
                {heroPreview ? (
                  <div style={{ position: 'relative', marginBottom: 12 }}>
                    <img src={heroPreview} alt="" style={{ width: '100%', borderRadius: 10, maxHeight: 220, objectFit: 'cover' }} />
                    <button onClick={removeHero} aria-label={text('ui.newsCompose.removeMainImage')} style={{ position: 'absolute', top: 8, right: 8, background: 'rgba(15,23,42,0.75)', color: '#fff', border: 'none', borderRadius: '50%', width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}><X size={15} aria-hidden="true" /></button>
                    <label htmlFor={ids.heroAlt} style={{ ...label, marginTop: 10 }}>{t('ui.newsCompose.altLabel')} *</label>
                    <p id={ids.heroAltHint} style={{ margin: '0 0 6px 0', fontSize: 11, color: theme.textLight }}>
                      {t('ui.newsCompose.altHint')}
                    </p>
                    <input id={ids.heroAlt} value={heroAlt} onChange={(e) => setHeroAlt(e.target.value)} maxLength={LIMITS.alt} required aria-required="true" aria-describedby={ids.heroAltHint} placeholder={text('ui.newsCompose.altPlaceholder')} style={input} />
                  </div>
                ) : (
                  <label htmlFor={ids.hero} style={{ display: 'block', padding: 14, border: `1.5px dashed ${theme.border}`, borderRadius: 10, textAlign: 'center', color: theme.tealDeep, fontWeight: 700, fontSize: 13, marginBottom: 12, cursor: 'pointer' }}>
                    <ImageIcon size={16} aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 7 }} />{t('ui.newsCompose.addMainImage')}
                    <input id={ids.hero} type="file" accept="image/*" onChange={handleHeroSelect} style={{ display: 'none' }} />
                  </label>
                )}

                <span style={label}>{t('ui.newsCompose.body')}</span>
                <div style={{ marginBottom: 16 }}>
                  <ArticleEditor key={`edit-${editorKey}`} value={body} onChange={(val) => setBody(val)} onUploadImage={user?.id ? uploadInline : undefined} onUploadingChange={setUploading} />
                </div>

                <div style={{ marginBottom: 16 }}>
                  <ContributorPicker
                    value={contributors}
                    onChange={setContributors}
                    lead={lead}
                    leadLabel={`(${text('ui.account.you')})`}
                    search={newsRepository.searchContributors}
                    hint={text('ui.newsCompose.contributorHint')}
                    disabled={submitting}
                  />
                </div>

                {/* Contact details (required) */}
                <div style={{ background: theme.bg, borderRadius: 12, padding: 12, marginBottom: 16 }}>
                  <p style={{ margin: '0 0 8px 0', display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, fontWeight: 800, color: theme.navy }}><Phone size={14} aria-hidden="true" /> {t('ui.newsCompose.contact')}</p>
                  <p style={{ margin: '0 0 10px 0', fontSize: 11, color: theme.textLight }}>{t('ui.newsCompose.contactNote')}</p>
                  <label htmlFor={ids.phone} style={label}>{t('ui.booking.phone')} *</label>
                  <input id={ids.phone} value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} type="tel" autoComplete="tel" maxLength={40} placeholder={text('ui.booking.phoneExample')} style={{ ...input, marginBottom: 10 }} />
                  <label htmlFor={ids.email} style={label}>{t('ui.login.emailAddress')} *</label>
                  <input id={ids.email} value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} type="email" autoComplete="email" maxLength={254} placeholder="you@example.com" style={input} />
                </div>

                {uploading > 0 && <p role="status" style={{ margin: '0 0 8px', fontSize: 12, color: theme.tealDeep }}>{t(uploading === 1 ? 'ui.newsCompose.uploadingOne' : 'ui.newsCompose.uploadingMany', { count: uploading })}</p>}
                <div style={{ display: 'flex', gap: 8 }}>
                  <button onClick={() => setPreviewing(true)} style={{ flex: 1, padding: 13, background: theme.tealMist, color: theme.tealDeep, border: `1px solid ${theme.tealDeep}`, borderRadius: 12, fontWeight: 800, fontSize: 14 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7 }}><Eye size={15} aria-hidden="true" /> {t('ui.newsCompose.preview')}</span>
                  </button>
                  <button onClick={submitNews} disabled={busy} style={{ flex: 1, padding: 13, background: theme.tealDeep, color: '#fff', border: 'none', borderRadius: 12, fontWeight: 800, fontSize: 14, opacity: busy ? 0.7 : 1 }}>
                    {submitLabel}
                  </button>
                </div>
                <p style={{ margin: '8px 0 0 0', fontSize: 11, color: theme.textLight, textAlign: 'center' }}>{t('ui.newsCompose.reviewNote')}</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
