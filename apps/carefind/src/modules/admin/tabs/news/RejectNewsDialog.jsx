// Asks the editor why a story is not being published. The reason is required (3 to 1,000 characters, the same limits
// public.news_admin_review enforces) and is sent to the author in their notification and shown on their submission,
// so they can fix the story and resubmit.
import { useEffect, useId, useState } from 'react'
import { Modal, Button } from '@care-ecosystem/design-system/components/ui'
import { theme } from '../../../../styles/theme'
import { LIMITS } from '../../../news-publishing/articleBlocks.js'

export const REASON_MIN = 3

export default function RejectNewsDialog({ show, headline, takeDown = false, busy = false, onCancel, onSubmit }) {
  const [reason, setReason] = useState('')
  const [touched, setTouched] = useState(false)
  const fieldId = useId()
  const hintId = useId()
  const errorId = useId()

  useEffect(() => {
    if (show) { setReason(''); setTouched(false) }
  }, [show])

  const length = [...reason.trim()].length
  const problem = length < REASON_MIN
    ? 'Tell the author what to change (at least 3 characters).'
    : length > LIMITS.rejectionReason ? `Keep the reason under ${LIMITS.rejectionReason.toLocaleString()} characters.` : ''
  const showProblem = touched && problem

  function submit(e) {
    e?.preventDefault?.()
    setTouched(true)
    if (problem || busy) return
    onSubmit(reason.trim())
  }

  const title = takeDown ? 'Take this story down?' : 'Reject this story?'
  return (
    <Modal
      show={show}
      onClose={busy ? undefined : onCancel}
      preventClose={busy}
      title={title}
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy} style={{ flex: 1 }}>Cancel</Button>
          <Button variant="danger" size="md" onClick={submit} loading={busy} loadingText="Sending…" style={{ flex: 1 }}>
            {takeDown ? 'Take down and tell the author' : 'Reject and tell the author'}
          </Button>
        </>
      )}
    >
      <form onSubmit={submit} noValidate>
        <p style={{ margin: '0 0 12px', fontSize: 13, lineHeight: 1.55, color: theme.textMid }}>
          {takeDown
            ? <>“{headline}” will be removed from News. The author can edit it and send it back for review.</>
            : <>“{headline}” will not be published. The author can edit it and send it back for review.</>}
        </p>
        <label htmlFor={fieldId} style={{ display: 'block', fontSize: 12, fontWeight: 700, color: theme.navy, marginBottom: 4 }}>
          Reason for the author <span aria-hidden="true">*</span>
        </label>
        <textarea
          id={fieldId}
          value={reason}
          rows={4}
          required
          aria-required="true"
          aria-invalid={!!showProblem}
          aria-describedby={showProblem ? `${hintId} ${errorId}` : hintId}
          maxLength={LIMITS.rejectionReason + 50}
          onChange={(e) => setReason(e.target.value)}
          onBlur={() => setTouched(true)}
          placeholder="e.g. Please add where the figures come from, and a photo you have permission to use."
          style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', fontSize: 14, lineHeight: 1.5, borderRadius: 8, border: `1px solid ${showProblem ? theme.alert : theme.border}`, fontFamily: 'inherit', resize: 'vertical' }}
        />
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 4, fontSize: 11 }}>
          <span id={hintId} style={{ color: theme.textLight }}>The author sees this in their notification and next to their story.</span>
          <span aria-hidden="true" style={{ color: length > LIMITS.rejectionReason ? theme.alert : theme.textLight, whiteSpace: 'nowrap' }}>
            {length.toLocaleString()} / {LIMITS.rejectionReason.toLocaleString()}
          </span>
        </div>
        {showProblem && <p id={errorId} role="alert" style={{ margin: '6px 0 0', fontSize: 12, color: theme.alert, fontWeight: 600 }}>{problem}</p>}
      </form>
    </Modal>
  )
}
