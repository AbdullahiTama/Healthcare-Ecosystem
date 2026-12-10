// Create or edit a platform story in a drawer, with a live preview. A new image is uploaded first; if the upload fails
// nothing is saved. An edit sends only the fields that changed plus the values it showed (update_story), so a change
// someone else made in the meantime is reported, never overwritten.
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Input, Modal, Select, Textarea } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { Notice } from '../ui'
import { useAdmin } from '../AdminContext.jsx'
import { adminKey, useAdminMutation } from '../hooks/useAdminQuery.js'
import { callAdminAuth } from '../adminApi'
import { uploadMedia } from '../lib/adminUpload.js'
import { STORY_BACKGROUNDS, STORY_ENDS_IN, STORY_LIMITS, storyStatus, validateStory } from '../lib/contentRules.js'
import { formatDateTime } from '../lib/localTime.js'
import ImageChoice, { imageAction, useObjectUrl } from './ImageChoice.jsx'

const INVALIDATE = ['list_stories', 'get_dashboard_summary']
const expectedOf = (s) => ({ title: s.title, body: s.body, image_url: s.image_url, bg_color: s.bg_color, expires_at: s.expires_at })
const formFrom = (s) => ({ title: s?.title || '', body: s?.body || '', bg: s?.bg_color || STORY_BACKGROUNDS[0].value, ends: s ? 'keep' : '24', file: null, removed: false })

export function StoryPreview({ title, body, bg, imageUrl, style = {} }) {
  return (
    <div
      aria-label="Story preview"
      role="group"
      style={{ background: bg, color: 'white', minHeight: 180, maxWidth: 240, borderRadius: theme.radius.lg, padding: 14, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 4, backgroundImage: imageUrl ? `linear-gradient(rgba(0,0,0,0.05), rgba(0,0,0,0.6)), url("${encodeURI(imageUrl)}")` : undefined, backgroundSize: 'cover', backgroundPosition: 'center', ...style }}
    >
      {title && <strong style={{ fontSize: 15, overflowWrap: 'anywhere' }}>{title}</strong>}
      {body && <span style={{ fontSize: 12.5, opacity: 0.95, overflowWrap: 'anywhere' }}>{body.slice(0, 160)}</span>}
      {!title && !body && !imageUrl && <span style={{ fontSize: 12.5, opacity: 0.8 }}>Add a title, text or an image.</span>}
    </div>
  )
}

export default function StoryEditor({ story, show, onClose }) {
  const editing = Boolean(story)
  const { confirm, notify } = useAdmin()
  const { run } = useAdminMutation()
  const qc = useQueryClient()
  const [base, setBase] = useState(story)
  const [form, setForm] = useState(() => formFrom(story))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(null)
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))

  const previewUrl = useObjectUrl(form.file)
  const action = imageAction({ currentUrl: base?.image_url, file: form.file, removed: form.removed })
  const shownImage = action === 'replace' ? previewUrl : action === 'remove' ? null : base?.image_url || null

  const endsAt = () => {
    if (form.ends === 'keep') return undefined
    if (form.ends === 'now') return new Date().toISOString()
    const opt = STORY_ENDS_IN.find((o) => o.value === form.ends)
    return new Date(Date.now() + (opt ? opt.hours : 24) * 3600000).toISOString()
  }

  // What would be sent, checked with the server's rules (an image to upload counts as present).
  const changes = {}
  if (!editing || form.title.trim() !== (base.title || '')) changes.title = form.title.trim() || null
  if (!editing || form.body.trim() !== (base.body || '')) changes.body = form.body.trim() || null
  if (!editing || form.bg !== base.bg_color) changes.bgColor = form.bg
  if (action === 'remove') changes.imageUrl = null
  const end = endsAt()
  if (end !== undefined) changes.expiresAt = end
  const dirty = editing ? Object.keys(changes).length > 0 || action === 'replace' : Boolean(form.title.trim() || form.body.trim() || form.file)
  const check = validateStory({
    title: form.title, body: form.body, bgColor: form.bg,
    imageUrl: action === 'replace' ? 'pending-upload' : action === 'remove' ? null : base?.image_url || null,
    expiresAt: end === undefined ? base?.expires_at : end,
  }, { checkDates: end !== undefined })

  async function close() {
    if (saving) return
    if (dirty && !(await confirm({ title: 'Discard your changes?', consequence: 'What you typed and any image you chose will be lost.', confirmLabel: 'Discard', danger: true }))) return
    onClose()
  }

  async function save() {
    setError('')
    if (!check.ok) { setError(check.error); return }
    if (form.ends === 'now' && editing && !(await confirm({ title: 'End this story now?', consequence: 'It stops showing in the feed straight away. You can extend it again from here.', confirmLabel: 'End story', danger: true }))) return
    setSaving(true)
    try {
      const payload = { ...changes }
      if (action === 'replace') payload.imageUrl = await uploadMedia('story-images', form.file, 'image', 'story')
      const result = editing
        ? await run('update_story', { id: base.id, expected: expectedOf(base), changes: payload }, {
          invalidate: INVALIDATE,
          onError: (err) => {
            if (err?.status === 409) { setConflict(true); return true }
            setError(err?.message || 'The story could not be saved.')
            return true
          },
        })
        : await run('create_story', payload, { invalidate: INVALIDATE, onError: (err) => { setError(err?.message || 'The story could not be published.'); return true } })
      if (result) {
        notify(editing ? 'Story saved.' : 'Story published.', 'success')
        if (result.audited === false) notify('Saved, but the audit log entry could not be written. Tell an operator.', 'error')
        onClose()
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  async function reloadLatest() {
    let fresh
    try { fresh = await callAdminAuth('list_stories', {}) } catch (err) { setError(err.message); return }
    qc.setQueryData(adminKey('list_stories', {}), fresh)
    setConflict(null)
    const latest = fresh?.data?.find((s) => s.id === base.id)
    if (!latest) { notify('This story no longer exists.', 'error'); onClose(); return }
    setBase(latest)
    setForm(formFrom(latest))
  }

  const status = base ? storyStatus(base) : null
  const footer = (
    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
      <Button variant="ghost" onClick={close} disabled={saving}>Cancel</Button>
      <Button variant="primary" onClick={save} disabled={!dirty || saving || Boolean(conflict)} loading={saving}>
        {saving ? 'Saving…' : editing ? 'Save story' : 'Publish story'}
      </Button>
    </div>
  )

  return (
    <Modal show={show} onClose={close} variant="drawer" size="lg" title={editing ? 'Edit story' : 'New story'} footer={footer} preventClose={saving}>
      <div style={{ display: 'grid', gap: 14 }}>
        {conflict && (
          <Notice tone="warning" title="Someone changed this story after you opened it."
            action={<Button variant="secondary" size="sm" onClick={reloadLatest}>Load the latest version</Button>}>
            Your changes were not saved. Loading the latest version discards them.
          </Notice>
        )}
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, color: theme.textLight, marginBottom: 6 }}>Preview</div>
          <StoryPreview title={form.title.trim()} body={form.body.trim()} bg={form.bg} imageUrl={shownImage} />
        </div>
        <Input label="Title" value={form.title} onChange={set('title')} maxLength={STORY_LIMITS.title} helperText={`${form.title.length}/${STORY_LIMITS.title}`} />
        <Textarea label="Text" value={form.body} onChange={set('body')} rows={3} maxLength={STORY_LIMITS.body} helperText={`${form.body.length}/${STORY_LIMITS.body}`} />
        <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
          <legend style={{ fontSize: 13, fontWeight: 600, color: theme.textDark, marginBottom: 6 }}>Background</legend>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {STORY_BACKGROUNDS.map((b) => (
              <label key={b.value} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 10px', borderRadius: theme.radius.md, border: `2px solid ${form.bg === b.value ? theme.tealDeep : theme.border}`, cursor: 'pointer', fontSize: 12.5 }}>
                <input type="radio" name="story-bg" value={b.value} checked={form.bg === b.value} onChange={() => set('bg')(b.value)} style={{ margin: 0 }} />
                <span aria-hidden="true" style={{ width: 16, height: 16, borderRadius: 4, background: b.value }} />
                {b.label}
              </label>
            ))}
          </div>
        </fieldset>
        <ImageChoice label="Image" currentUrl={base?.image_url} file={form.file} removed={form.removed} onFile={set('file')} onRemoved={set('removed')} />
        <Select
          label="Ends"
          value={form.ends}
          onChange={set('ends')}
          placeholder="Choose when it ends"
          options={[
            ...(editing ? [{ value: 'keep', label: `${status.key === 'expired' ? 'Ended' : 'Keep the current end'}: ${formatDateTime(base.expires_at)}` }] : []),
            ...STORY_ENDS_IN.map((o) => ({ value: o.value, label: o.label })),
            ...(editing && status.key !== 'expired' ? [{ value: 'now', label: 'End now' }] : []),
          ]}
          helperText="A story shows at the top of the feed until it ends (at most 7 days)."
        />
        {error && <p role="alert" style={{ margin: 0, fontSize: 12.5, color: theme.danger }}>{error}</p>}
      </div>
    </Modal>
  )
}
