// Search and social: how a story appears in search results and in shared links, and the editor's control over it
// (Phase 5, decision D19). Every value is optional: left empty, the page uses the value generated from the story
// (src/lib/seo/newsSeo.js), and this panel shows that value so the editor knows what readers and search engines see.
//
// Saving goes through /api/admin-auth (update_news → news_admin_review): the `news` permission, the expected-version
// check and the audit row (with the values before and after) are the database's. The checks here mirror the
// database's rules so the editor sees a problem before saving; the database's check is the one that counts.
//
// A search title or description is not a change to the story: it does not change the story's version, its "Updated"
// date or its edit history (it is in the audit log).
import { useId, useState } from 'react'
import { Check, Edit } from 'lucide-react'
import { Button, Card, Input, Textarea } from '@care-ecosystem/design-system/components/ui'
import { theme } from '../../../../styles/theme'
import { contentRepository } from '../../repositories/contentRepository'
import { SEO_LIMITS, cleanSeoText, newsSeo, parseKeywords, seoProblem } from '../../../../lib/seo/newsSeo.js'
import { newsPath } from '../../../../lib/seo/slugs.js'
import { absolute, SITE_NAME } from '../../../../lib/seo/site.js'
import { appSiteUrl } from '../../../../lib/seo/useSeo.js'

const sectionLabel = { fontSize: 11, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }
const small = { margin: 0, fontSize: 12, color: theme.textLight, lineHeight: 1.45 }
const CONFLICT_RE = /changed since you opened it/i

const SEO_FIELDS = ['seo_title', 'seo_description', 'seo_keywords']

const draftFrom = (story) => ({
  seo_title: story.seo_title || '',
  seo_description: story.seo_description || '',
  seo_keywords: (story.seo_keywords || []).join(', '),
})

// Only what changed is sent; an emptied value is sent as null ("generated again").
function changedSeo(draft, story) {
  const out = {}
  for (const k of ['seo_title', 'seo_description']) {
    const next = cleanSeoText(draft[k])
    if (next !== cleanSeoText(story[k])) out[k] = next || null
  }
  const nextKeywords = parseKeywords(draft.seo_keywords)
  if (nextKeywords.join(',') !== parseKeywords(story.seo_keywords).join(',')) out.seo_keywords = nextKeywords.length ? nextKeywords : null
  return out
}

function Previews({ seo, url }) {
  const host = url.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <figure style={{ margin: 0 }}>
        <figcaption style={{ ...small, fontWeight: 700, marginBottom: 4 }}>In search results</figcaption>
        <div style={{ padding: 10, borderRadius: 8, border: `1px solid ${theme.border}`, background: '#fff' }}>
          <div style={{ fontSize: 11.5, color: theme.textMid, wordBreak: 'break-all' }}>{url}</div>
          <div style={{ fontSize: 15, color: '#1a0dab', lineHeight: 1.3, margin: '2px 0' }}>{seo.title} | {SITE_NAME}</div>
          <div style={{ fontSize: 12.5, color: theme.textMid, lineHeight: 1.4 }}>{seo.description || 'No description.'}</div>
        </div>
      </figure>
      <figure style={{ margin: 0 }}>
        <figcaption style={{ ...small, fontWeight: 700, marginBottom: 4 }}>When shared (WhatsApp, Facebook, X, LinkedIn)</figcaption>
        <div style={{ borderRadius: 8, border: `1px solid ${theme.border}`, overflow: 'hidden', background: theme.bg }}>
          {seo.image
            ? <img src={seo.image.url} alt={seo.image.alt || ''} style={{ display: 'block', width: '100%', aspectRatio: '1.91 / 1', objectFit: 'cover', background: '#fff' }} />
            : <div style={{ padding: '18px 10px', fontSize: 12, color: theme.textLight, textAlign: 'center' }}>No image: the card shows text only. Add a main image or an image in the story.</div>}
          <div style={{ padding: 10 }}>
            <div style={{ fontSize: 11, color: theme.textLight, textTransform: 'uppercase' }}>{host}</div>
            <div style={{ fontSize: 14, fontWeight: 700, color: theme.textDark, lineHeight: 1.3 }}>{seo.title}</div>
            <div style={{ fontSize: 12.5, color: theme.textMid, lineHeight: 1.4, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{seo.description}</div>
          </div>
        </div>
      </figure>
    </div>
  )
}

export default function NewsSeoPanel({ story: loaded, onSaved, showToast }) {
  const [draft, setDraft] = useState(null)
  // What the database stored on the last save, shown until the reloaded story arrives (a new `loaded` object), so the
  // panel never shows the old values as current while the reload is in flight, or if it fails.
  const [saved, setSaved] = useState(null)
  const story = saved && saved.base === loaded ? { ...loaded, ...saved.values } : loaded
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const errorId = useId()

  // Until carefind_20270306_news_seo is applied the story has no such columns: say so instead of offering a form
  // the database would refuse.
  const available = 'seo_title' in story
  const editing = draft !== null
  const preview = editing
    ? newsSeo({ ...story, seo_title: draft.seo_title, seo_description: draft.seo_description, seo_keywords: parseKeywords(draft.seo_keywords) })
    : newsSeo(story)
  const url = absolute(appSiteUrl(), newsPath(story))
  const problem = editing ? seoProblem({ ...draft, seo_keywords: parseKeywords(draft.seo_keywords) }) : null
  const titleLength = editing ? cleanSeoText(draft.seo_title).length : 0
  const descriptionLength = editing ? cleanSeoText(draft.seo_description).length : 0
  const keywordCount = editing ? parseKeywords(draft.seo_keywords).length : 0

  async function save() {
    if (busy || problem) return
    const fields = changedSeo(draft, story)
    if (!Object.keys(fields).length) { setDraft(null); return }
    setBusy(true)
    setError('')
    try {
      const stored = await contentRepository.saveNews(story.id, { fields, expectedVersion: story.content_version })
      // The database's normalised values when it returns them (news_admin_review does); else what was sent, which the
      // panel already normalised the same way.
      const values = { ...fields }
      for (const k of SEO_FIELDS) if (stored && k in stored) values[k] = stored[k]
      setSaved({ base: loaded, values })
      showToast?.('Search and social settings saved.', { type: 'success' })
      setDraft(null)
      onSaved?.()
    } catch (err) {
      const message = err?.message || 'Could not save. Try again.'
      if (CONFLICT_RE.test(message)) {
        setError('The story changed while you had it open. The latest version is now shown; reopen this form to try again.')
        setDraft(null)
        onSaved?.()
      } else {
        setError(message)
      }
      console.error('[admin news] search and social settings not saved:', message)
      showToast?.(message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card style={{ padding: 16 }}>
      <section aria-labelledby={`${errorId}-title`}>
        <h3 id={`${errorId}-title`} style={{ ...sectionLabel, margin: '0 0 8px' }}>Search and social</h3>
        {!available ? (
          <p style={small}>
            Search titles, descriptions and keywords can be set once the database update for them is applied. Until then
            the story uses the values generated from its headline, summary and images, shown below.
          </p>
        ) : !editing ? (
          <dl style={{ margin: '0 0 12px', display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 10px', fontSize: 12.5, color: theme.textDark }}>
            <dt style={{ fontWeight: 700 }}>Title</dt>
            <dd style={{ margin: 0 }}>{preview.title}{preview.generated.title && <span style={{ color: theme.textLight }}> (from the headline)</span>}</dd>
            <dt style={{ fontWeight: 700 }}>Description</dt>
            <dd style={{ margin: 0 }}>{preview.description || '—'}{preview.generated.description && <span style={{ color: theme.textLight }}> (generated from the story)</span>}</dd>
            <dt style={{ fontWeight: 700 }}>Keywords</dt>
            <dd style={{ margin: 0 }}>{preview.keywords.length ? preview.keywords.join(', ') : <span style={{ color: theme.textLight }}>None</span>}</dd>
            <dt style={{ fontWeight: 700 }}>Address</dt>
            <dd style={{ margin: 0, wordBreak: 'break-all' }}>{url}</dd>
          </dl>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 12 }}>
            <Input
              id={`news-seo-title-${story.id}`}
              label="Search title (optional)"
              value={draft.seo_title}
              onChange={(v) => setDraft((d) => ({ ...d, seo_title: v }))}
              maxLength={SEO_LIMITS.title + 20}
              helperText={`${titleLength}/${SEO_LIMITS.title} characters. Empty: the headline is used.`}
            />
            <Textarea
              id={`news-seo-description-${story.id}`}
              label="Search description (optional)"
              value={draft.seo_description}
              rows={3}
              maxLength={SEO_LIMITS.description + 40}
              onChange={(v) => setDraft((d) => ({ ...d, seo_description: v }))}
              helperText={`${descriptionLength}/${SEO_LIMITS.description} characters. Empty: the summary, or the opening of the story, is used.`}
            />
            <Input
              id={`news-seo-keywords-${story.id}`}
              label="Keywords (optional)"
              value={draft.seo_keywords}
              onChange={(v) => setDraft((d) => ({ ...d, seo_keywords: v }))}
              placeholder="e.g. malaria, kano, free testing"
              helperText={`${keywordCount}/${SEO_LIMITS.keywords}, separated by commas. Describe the story honestly; search engines give keywords little weight.`}
            />
          </div>
        )}

        <Previews seo={preview} url={url} />

        {(problem || error) && (
          <p id={errorId} role="alert" style={{ margin: '12px 0 0', padding: '8px 10px', borderRadius: 8, background: theme.dangerBg, color: theme.danger, fontSize: 12.5, fontWeight: 600 }}>
            {problem || error}
          </p>
        )}

        {available && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
            {editing ? (
              <>
                <Button variant="primary" size="sm" leftIcon={<Check size={14} aria-hidden="true" />} loading={busy} loadingText="Saving…" disabled={!!problem} aria-describedby={problem ? errorId : undefined} onClick={save}>
                  Save
                </Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setDraft(null); setError('') }}>Cancel</Button>
              </>
            ) : (
              <Button variant="outline" size="sm" leftIcon={<Edit size={14} aria-hidden="true" />} onClick={() => { setDraft(draftFrom(story)); setError('') }}>
                Edit search and social
              </Button>
            )}
          </div>
        )}
      </section>
    </Card>
  )
}
