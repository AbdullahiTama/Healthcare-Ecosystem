// Create or edit a promotion in a drawer, with a preview and its resulting status (scheduled, running, ended). A new
// banner is uploaded first; if that fails nothing is saved. Links are checked with the server's own rule. A start time
// is offered only when the database has the starts_at column (list_promotions says so); otherwise the drawer says why.
import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Input, Modal, Pill } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { Notice } from '../ui'
import { useAdmin } from '../AdminContext.jsx'
import { adminKey, useAdminMutation } from '../hooks/useAdminQuery.js'
import { callAdminAuth } from '../adminApi'
import { uploadMedia } from '../lib/adminUpload.js'
import { linkProblem, PROMOTION_LIMITS, promotionStatus, validatePromotion } from '../lib/contentRules.js'
import { formatDateTime, fromLocalInput, toLocalInput } from '../lib/localTime.js'
import ImageChoice, { imageAction, useObjectUrl } from './ImageChoice.jsx'

const INVALIDATE = ['list_promotions']
const STATUS_PILL = { active: 'green', scheduled: 'blue', expired: 'gray' }
const expectedOf = (p, scheduling) => ({ title: p.title, link_url: p.link_url, image_url: p.image_url, expires_at: p.expires_at, ...(scheduling ? { starts_at: p.starts_at ?? null } : {}) })
const formFrom = (p) => ({
  title: p?.title || '',
  link: p?.link_url || '',
  start: toLocalInput(p?.starts_at),
  end: toLocalInput(p ? p.expires_at : Date.now() + 7 * 86400000),
  file: null,
  removed: false,
})

export function PromotionPreview({ title, link, imageUrl }) {
  let host = null
  try { host = link ? new URL(link).hostname : null } catch { host = null }
  return (
    <div role="group" aria-label="Promotion preview" style={{ display: 'flex', gap: 12, alignItems: 'center', padding: 12, border: `1px solid ${theme.border}`, borderRadius: theme.radius.lg, background: 'white', maxWidth: 420 }}>
      {imageUrl
        ? <img src={imageUrl} alt="" width={96} height={64} style={{ objectFit: 'cover', borderRadius: theme.radius.sm, flexShrink: 0 }} />
        : <div aria-hidden="true" style={{ width: 96, height: 64, borderRadius: theme.radius.sm, background: theme.tealMist, flexShrink: 0 }} />}
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: theme.textDark, overflowWrap: 'anywhere' }}>{title || 'Promotion title'}</div>
        {host && <div style={{ fontSize: 12, color: theme.tealDeep, display: 'flex', alignItems: 'center', gap: 4 }}>{host} <ExternalLink size={11} aria-hidden="true" /></div>}
      </div>
    </div>
  )
}

export default function PromotionEditor({ promotion, scheduling, show, onClose }) {
  const editing = Boolean(promotion)
  const { confirm, notify } = useAdmin()
  const { run } = useAdminMutation()
  const qc = useQueryClient()
  const [base, setBase] = useState(promotion)
  const [form, setForm] = useState(() => formFrom(promotion))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const previewUrl = useObjectUrl(form.file)
  const action = imageAction({ currentUrl: base?.image_url, file: form.file, removed: form.removed })
  const shownImage = action === 'replace' ? previewUrl : action === 'remove' ? null : base?.image_url || null

  const startIso = scheduling ? fromLocalInput(form.start) : null
  const endIso = fromLocalInput(form.end)
  const changes = {}
  if (!editing || form.title.trim() !== (base.title || '')) changes.title = form.title.trim()
  if (!editing || form.link.trim() !== (base.link_url || '')) changes.linkUrl = form.link.trim() || null
  if (action === 'remove') changes.imageUrl = null
  const datesChanged = !editing || form.end !== toLocalInput(base.expires_at) || (scheduling && form.start !== toLocalInput(base.starts_at))
  if (datesChanged) {
    changes.expiresAt = endIso
    if (scheduling) changes.startsAt = startIso
  }
  const dirty = editing ? Object.keys(changes).length > 0 || action === 'replace' : Boolean(form.title.trim() || form.link.trim() || form.file)
  const check = validatePromotion({
    title: form.title, linkUrl: form.link,
    imageUrl: action === 'replace' ? null : action === 'remove' ? null : base?.image_url || null,
    startsAt: startIso, expiresAt: datesChanged ? endIso : base?.expires_at ?? null,
  }, { scheduling, checkDates: datesChanged })
  const linkError = form.link.trim() ? linkProblem(form.link.trim()) : null
  const resulting = check.ok ? promotionStatus(check.row) : null

  async function close() {
    if (saving) return
    if (dirty && !(await confirm({ title: 'Discard your changes?', consequence: 'What you typed and any image you chose will be lost.', confirmLabel: 'Discard', danger: true }))) return
    onClose()
  }

  async function save() {
    setError('')
    if (!check.ok) { setError(check.error); return }
    if (editing && resulting?.key === 'expired' && promotionStatus(base).key !== 'expired') {
      const ok = await confirm({ title: 'End this promotion now?', consequence: 'It stops showing in the app straight away.', confirmLabel: 'End promotion', danger: true })
      if (!ok) return
    }
    setSaving(true)
    try {
      const payload = { ...changes }
      if (action === 'replace') payload.imageUrl = await uploadMedia('promo-images', form.file, 'image', 'promo')
      const result = editing
        ? await run('update_promotion', { id: base.id, expected: expectedOf(base, scheduling), changes: payload }, {
          invalidate: INVALIDATE,
          onError: (err) => {
            if (err?.status === 409) { setConflict(true); return true }
            setError(err?.message || 'The promotion could not be saved.')
            return true
          },
        })
        : await run('create_promotion', payload, { invalidate: INVALIDATE, onError: (err) => { setError(err?.message || 'The promotion could not be created.'); return true } })
      if (result) {
        notify(editing ? 'Promotion saved.' : 'Promotion created.', 'success')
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
    try { fresh = await callAdminAuth('list_promotions', {}) } catch (err) { setError(err.message); return }
    qc.setQueryData(adminKey('list_promotions', {}), fresh)
    setConflict(false)
    const latest = fresh?.data?.find((p) => p.id === base.id)
    if (!latest) { notify('This promotion no longer exists.', 'error'); onClose(); return }
    setBase(latest)
    setForm(formFrom(latest))
  }

  const footer = (
    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
      <Button variant="ghost" onClick={close} disabled={saving}>Cancel</Button>
      <Button variant="primary" onClick={save} disabled={!dirty || saving || conflict} loading={saving}>{saving ? 'Saving…' : editing ? 'Save promotion' : 'Create promotion'}</Button>
    </div>
  )

  return (
    <Modal show={show} onClose={close} variant="drawer" size="lg" title={editing ? 'Edit promotion' : 'New promotion'} footer={footer} preventClose={saving}>
      <div style={{ display: 'grid', gap: 14 }}>
        {conflict && (
          <Notice tone="warning" title="Someone changed this promotion after you opened it."
            action={<Button variant="secondary" size="sm" onClick={reloadLatest}>Load the latest version</Button>}>
            Your changes were not saved. Loading the latest version discards them.
          </Notice>
        )}
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, color: theme.textLight, marginBottom: 6 }}>Preview</div>
          <PromotionPreview title={form.title.trim()} link={linkError ? null : form.link.trim()} imageUrl={shownImage} />
          {resulting && <div style={{ marginTop: 8, display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5, color: theme.textMid }}>After saving: <Pill label={resulting.label} type={STATUS_PILL[resulting.key]} /></div>}
        </div>
        <Input label="Title" value={form.title} onChange={set('title')} required maxLength={PROMOTION_LIMITS.title} helperText={`${form.title.length}/${PROMOTION_LIMITS.title}`} />
        <Input label="Link (optional)" type="url" value={form.link} onChange={set('link')} placeholder="https://" error={linkError || undefined} helperText="Where the banner takes members. A full web address starting with https://" />
        <ImageChoice label="Banner image" currentUrl={base?.image_url} file={form.file} removed={form.removed} onFile={set('file')} onRemoved={set('removed')} />
        {scheduling ? (
          <Input label="Starts (optional)" type="datetime-local" value={form.start} onChange={set('start')} helperText="Leave empty to start straight away. Members do not see it before then." />
        ) : (
          <Notice title="Scheduling a start is not available yet">It needs a database update that has not been applied. A promotion starts when it is saved.</Notice>
        )}
        <Input label="Ends" type="datetime-local" value={form.end} onChange={set('end')} required helperText={`At most ${PROMOTION_LIMITS.maxDays} days after it starts.${editing ? ` Currently ${formatDateTime(base.expires_at)}.` : ''}`} />
        {error && <p role="alert" style={{ margin: 0, fontSize: 12.5, color: theme.danger }}>{error}</p>}
        {!error && !check.ok && dirty && <p style={{ margin: 0, fontSize: 12.5, color: theme.amberDeep }}>{check.error}</p>}
      </div>
    </Modal>
  )
}
