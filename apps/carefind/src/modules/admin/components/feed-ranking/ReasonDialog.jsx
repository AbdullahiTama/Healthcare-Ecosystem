// Confirmation for a change that affects every member's feed: what will change, what happens next, and a required
// reason that goes into the version history and the audit log.
import { useState } from 'react'
import { Button, Modal, Textarea } from '../../../../components/ui'
import { theme } from '../../../../styles/theme'
import { REASON_RANGE } from '../../lib/feedRankingRules.js'

export default function ReasonDialog({ show, title, consequence, changes = [], confirmLabel, busy, onCancel, onConfirm }) {
  const [reason, setReason] = useState('')
  const [touched, setTouched] = useState(false)
  const trimmed = reason.trim()
  const error = trimmed.length < REASON_RANGE.min
    ? `Say why (at least ${REASON_RANGE.min} characters).`
    : trimmed.length > REASON_RANGE.max ? `Keep it under ${REASON_RANGE.max} characters.` : null
  const cancel = () => { if (!busy) { setReason(''); setTouched(false); onCancel() } }
  const confirm = () => {
    setTouched(true)
    if (!error) onConfirm(trimmed)
  }

  const footer = (
    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
      <Button variant="ghost" onClick={cancel} disabled={busy}>Cancel</Button>
      <Button variant="primary" onClick={confirm} disabled={busy} aria-busy={busy || undefined}>{busy ? 'Saving…' : confirmLabel}</Button>
    </div>
  )

  return (
    <Modal show={show} onClose={cancel} title={title} footer={footer} preventClose={busy}>
      <p style={{ margin: '0 0 12px', fontSize: 13, color: theme.textMid, lineHeight: 1.5 }}>{consequence}</p>
      {changes.length > 0 && (
        <ul aria-label="Changes" style={{ margin: '0 0 14px', paddingLeft: 18, fontSize: 13, color: theme.textDark, lineHeight: 1.7 }}>
          {changes.map((c) => <li key={c.path}><strong>{c.label}</strong>: {String(c.from)} → {String(c.to)}</li>)}
        </ul>
      )}
      <Textarea
        id="feed-ranking-reason"
        label="Reason"
        required
        rows={3}
        value={reason}
        onChange={setReason}
        onBlur={() => setTouched(true)}
        placeholder="For example: new posts were buried under older viral ones"
        error={touched ? error : null}
        helperText={`Kept in the version history and the audit log. ${trimmed.length}/${REASON_RANGE.max}`}
      />
    </Modal>
  )
}
