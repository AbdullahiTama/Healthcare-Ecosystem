// A decision that needs a written reason (rejecting a seller, suspending an account). Built on the shared Modal, so it
// traps focus, closes on Escape and returns focus to the button that opened it. The confirm button stays disabled
// until the reason is long enough, and the consequence is stated, not implied.
import { useEffect, useState } from 'react'
import { Button, Modal, Textarea } from '../../../components/ui'
import { theme } from '../../../styles/theme'

export default function ReasonDialog({ open, title, consequence, label = 'Reason', confirmLabel = 'Confirm', danger = true, minLength = 5, busy = false, onCancel, onConfirm, children }) {
  const [reason, setReason] = useState('')
  useEffect(() => { if (open) setReason('') }, [open])
  const valid = reason.trim().length >= minLength

  return (
    <Modal
      show={open}
      onClose={onCancel}
      title={title}
      footer={(
        <>
          <Button variant="ghost" onClick={onCancel} style={{ flex: 1 }}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} size="md" disabled={!valid || busy} onClick={() => onConfirm(reason.trim())} style={{ flex: 1 }}>
            {busy ? 'Working…' : confirmLabel}
          </Button>
        </>
      )}
    >
      {consequence && <p style={{ margin: '0 0 12px', fontSize: 13, color: theme.gray600, lineHeight: 1.6 }}>{consequence}</p>}
      {children}
      <Textarea label={label} value={reason} onChange={setReason} rows={3} required helperText={`At least ${minLength} characters.`} maxLength={500} />
    </Modal>
  )
}
