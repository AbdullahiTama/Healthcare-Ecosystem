// Health content label (CareFind healthcare access, Phase 11.3; carefind_20270414): what readers are told this
// article is. News (no label), official public health information (the official source and its https link), reviewed
// by a clinician (a professional CareFind has verified; dated today), or sponsored (who paid).
//
// The rules readers rely on are the database's (news_set_content_label): it re-checks the News permission, the
// reviewer's verification and the link, and a clinician review lapses when the article's text or images change.
// The checks here only stop an obviously incomplete form from being sent.
import { useEffect, useId, useState } from 'react'
import { Button, Card, Input } from '@care-ecosystem/design-system/components/ui'
import { theme } from '../../../../styles/theme'
import { contentRepository } from '../../repositories/contentRepository'

const sectionLabel = { fontSize: 11, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }
const small = { margin: 0, fontSize: 12, color: theme.textLight, lineHeight: 1.45 }

const OPTIONS = [
  { value: 'news', label: 'News', help: 'No label. Readers are not told it was reviewed.' },
  { value: 'official_public_health', label: 'Official public health information', help: 'From a public health authority. Name it and link the official page.' },
  { value: 'clinician_reviewed', label: 'Reviewed by a clinician', help: 'A verified professional checked this text. The review lapses if the text or images change.' },
  { value: 'sponsored', label: 'Sponsored', help: 'Someone paid for it. Readers are told it is advertising, not medical advice.' },
]

const fromStory = (s) => ({
  label: s.content_label || 'news',
  sourceName: s.label_source_name || '',
  sourceUrl: s.label_source_url || '',
  reviewerId: s.clinical_reviewer_id || '',
  sponsorName: s.sponsor_name || '',
})

export function labelProblem(d) {
  if (d.label === 'official_public_health') {
    if (d.sourceName.trim().length < 2) return 'Name the official source.'
    if (!/^https:\/\/\S+$/.test(d.sourceUrl.trim())) return 'Link the official page (an address starting with https://).'
  }
  if (d.label === 'clinician_reviewed' && !d.reviewerId) return 'Choose the reviewer.'
  if (d.label === 'sponsored' && d.sponsorName.trim().length < 2) return 'Name the sponsor.'
  return null
}

export default function NewsLabelPanel({ story, onSaved, showToast }) {
  const id = useId()
  const [draft, setDraft] = useState(() => fromStory(story))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [reviewers, setReviewers] = useState(null) // null: not loaded; [] loaded
  const [reviewersError, setReviewersError] = useState(null)
  const available = 'content_label' in story

  useEffect(() => { setDraft(fromStory(story)) }, [story])

  useEffect(() => {
    if (draft.label !== 'clinician_reviewed' || reviewers !== null) return
    let cancelled = false
    contentRepository.listNewsReviewers()
      .then((rows) => { if (!cancelled) setReviewers(rows) })
      .catch((e) => { if (!cancelled) setReviewersError(e?.message || 'Could not load verified professionals.') })
    return () => { cancelled = true }
  }, [draft.label, reviewers])

  if (!available) {
    return (
      <Card style={{ padding: 16 }}>
        <div style={sectionLabel}>Health content label</div>
        <p style={small}>Not available yet: the database update for content labels has not been applied.</p>
      </Card>
    )
  }

  // The design-system Input calls onChange with the value; the native radio and select give an event.
  const set = (k) => (v) => { const value = typeof v === 'string' ? v : v.target.value; setDraft((d) => ({ ...d, [k]: value })); setError(null) }
  const unchanged = JSON.stringify(draft) === JSON.stringify(fromStory(story))
    && !(draft.label === 'clinician_reviewed') // saving a clinician review again re-dates it, which is a real change

  async function save() {
    const problem = labelProblem(draft)
    if (problem) { setError(problem); return }
    setBusy(true)
    setError(null)
    try {
      await contentRepository.setNewsLabel(story.id, draft)
      showToast?.('Label saved.', { type: 'success' })
      onSaved?.()
    } catch (e) {
      setError(e?.message || 'The label could not be saved. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const current = OPTIONS.find((o) => o.value === (story.content_label || 'news'))
  return (
    <Card style={{ padding: 16 }}>
      <div style={sectionLabel}>Health content label</div>
      <p style={{ ...small, marginBottom: 10 }}>
        Now: <strong style={{ color: theme.textDark }}>{current?.label || story.content_label}</strong>
        {story.content_label === 'clinician_reviewed' && story.clinical_reviewed_at ? `, reviewed ${new Date(story.clinical_reviewed_at).toLocaleDateString('en-GB')}` : ''}
      </p>
      <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
        <legend style={{ position: 'absolute', left: -9999 }}>What this article is</legend>
        {OPTIONS.map((o) => (
          <label key={o.value} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '6px 0', minHeight: 44, cursor: 'pointer' }}>
            <input type="radio" name={`${id}-label`} value={o.value} checked={draft.label === o.value} onChange={set('label')} style={{ width: 18, height: 18, marginTop: 2 }} />
            <span>
              <span style={{ display: 'block', fontSize: 13, fontWeight: 700, color: theme.textDark }}>{o.label}</span>
              <span style={{ display: 'block', fontSize: 12, color: theme.textMid }}>{o.help}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {draft.label === 'official_public_health' && (
        <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
          <Input label="Official source" value={draft.sourceName} onChange={set('sourceName')} maxLength={200} placeholder="e.g. Nigeria Centre for Disease Control" />
          <Input label="Link to the official page" value={draft.sourceUrl} onChange={set('sourceUrl')} maxLength={500} placeholder="https://" type="url" />
        </div>
      )}
      {draft.label === 'clinician_reviewed' && (
        <div style={{ marginTop: 8 }}>
          <label htmlFor={`${id}-reviewer`} style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: theme.textDark, marginBottom: 4 }}>Reviewer (verified professionals only)</label>
          {reviewersError ? <p role="alert" style={{ ...small, color: theme.danger }}>{reviewersError}</p>
            : reviewers === null ? <p style={small} role="status">Loading verified professionals…</p>
            : reviewers.length === 0 ? <p style={small}>No professional has been verified yet, so no one can be named as a reviewer.</p>
            : (
              <select id={`${id}-reviewer`} value={draft.reviewerId} onChange={set('reviewerId')} style={{ width: '100%', minHeight: 44, padding: '8px 10px', borderRadius: 8, border: `1px solid ${theme.border}`, fontSize: 13, fontFamily: 'inherit', background: '#fff' }}>
                <option value="">Choose…</option>
                {reviewers.map((r) => (
                  <option key={r.id} value={r.id}>{r.full_name || r.display_name || 'Unnamed'}{r.verification_label ? ` (${r.verification_label})` : ''}</option>
                ))}
              </select>
            )}
          <p style={{ ...small, marginTop: 6 }}>Save only after this person has reviewed the current text. The review is dated today.</p>
        </div>
      )}
      {draft.label === 'sponsored' && (
        <div style={{ marginTop: 8 }}>
          <Input label="Sponsor" value={draft.sponsorName} onChange={set('sponsorName')} maxLength={200} placeholder="Who paid for this article" />
        </div>
      )}

      {error && <p role="alert" style={{ margin: '10px 0 0', fontSize: 12.5, color: theme.danger }}>{error}</p>}
      <div style={{ marginTop: 12 }}>
        <Button onClick={save} disabled={busy || unchanged}>{busy ? 'Saving…' : 'Save label'}</Button>
      </div>
    </Card>
  )
}
