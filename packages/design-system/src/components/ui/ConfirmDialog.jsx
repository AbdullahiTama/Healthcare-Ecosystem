import { useEffect, useId, useState } from 'react'
import { theme } from '../../theme'
import { Modal } from './Modal'
import { Button } from './Button'

// Unified confirmation dialog (Stage 3 / 3.3). SCREEN_PATTERNS.md pattern 29:
// reserved for irreversible actions, states the specific consequence, Cancel is
// always default-focused (the destructive button is never auto-focused). Not a
// generic "Are you sure?" — `consequence` is required so callers state what
// will actually happen. Backdrop and Escape can't close it; only the explicit
// footer actions can.
//
// `confirmWord` (optional): for actions the app cannot undo, or that cut a person off (Remove staff, Deactivate,
// permanent deletes). The confirm button stays disabled until the word is typed (case and surrounding spaces
// ignored), so a single accidental tap can never run the action. The field takes the initial focus (Modal focuses
// the first input), so the destructive button is still never the default. Enter confirms once the word matches.
// Leave it out for actions that can be undone (a delete with Undo): typing there is friction without protection.
// `busy`: the action is running; both buttons are disabled and the confirm button shows `busyLabel`.
export function ConfirmDialog({ show, onClose, onConfirm, title, consequence, confirmLabel = 'Delete', danger = true,
  confirmWord, busy = false, busyLabel = 'Working…', cancelLabel = 'Cancel' }) {
  const [typed, setTyped] = useState('')
  const inputId = useId()
  const hintId = useId()
  const consequenceId = useId()
  // Every opening starts empty: a word typed for one record must never carry over to the next.
  useEffect(() => { if (show) setTyped('') }, [show])

  const needsWord = typeof confirmWord === 'string' && confirmWord.length > 0
  const matched = !needsWord || typed.trim().toUpperCase() === confirmWord.toUpperCase()
  const canConfirm = matched && !busy
  const confirm = () => { if (canConfirm) onConfirm?.() }

  return (
    <Modal show={show} onClose={onClose} title={title} preventBackdropClose hideCloseButton footer={
      <>
        <Button variant="ghost" size="sm" onClick={onClose} disabled={busy} style={{ flex: 1 }}>{cancelLabel}</Button>
        <Button variant={danger ? 'danger' : 'primary'} size="md" onClick={confirm} disabled={!canConfirm}
          loading={busy} loadingText={busyLabel} aria-describedby={needsWord && !matched ? hintId : undefined}
          style={{ flex: 1 }}>{confirmLabel}</Button>
      </>
    }>
      <div role="alertdialog" aria-describedby={consequenceId} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div id={consequenceId} style={{ fontSize: 13, color: theme.gray600, lineHeight: 1.6 }}>{consequence}</div>
        {needsWord && (
          <div>
            <label htmlFor={inputId} style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: theme.navy, marginBottom: 6 }}>
              Type <strong style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', letterSpacing: '0.04em' }}>{confirmWord}</strong> to confirm
            </label>
            <input id={inputId} value={typed} onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); confirm() } }}
              disabled={busy} autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false}
              aria-describedby={hintId} aria-invalid={typed.length > 0 && !matched ? true : undefined}
              // 16px: iOS Safari zooms the page into any field smaller than that when it is tapped.
              style={{ width: '100%', minHeight: 44, padding: '9px 12px', borderRadius: theme.radius.md, fontSize: 16,
                border: `1px solid ${typed.length > 0 && !matched ? theme.danger : theme.border}`, boxSizing: 'border-box',
                color: theme.navy, letterSpacing: '0.04em' }} />
            <div id={hintId} aria-live="polite" style={{ fontSize: 12, color: theme.gray500, marginTop: 6 }}>
              {matched ? 'Confirmed. You can continue.' : `The ${confirmLabel} button stays off until you type ${confirmWord}.`}
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}

export default ConfirmDialog
