import { Pencil, Trash2, Lock } from 'lucide-react'
import { theme } from '../../../styles/theme'

const { tealDeep, gray400, gray600, border, danger } = theme

const base = {
  display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '6px 10px', borderRadius: theme.radius.sm,
  fontWeight: '700', fontSize: '11px', cursor: 'pointer', whiteSpace: 'nowrap', background: 'white',
}

// The row actions of a Demand table: the record's own primary action (Fulfilled, Mark sent, PDF) first, then Edit and
// Delete while the record is open; a processed record shows a lock with the reason instead. Which records are open
// and who may delete is decided by demandRecords.js, not here.
export default function DemandRowActions({ name, editable, canDelete, busy, lockedReason, onEdit, onDelete, children }) {
  return (
    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
      {children}
      {editable ? (
        <>
          <button type='button' onClick={onEdit} disabled={busy} aria-label={'Edit ' + name} title='Edit'
            style={{ ...base, border: `1px solid ${border}`, color: tealDeep, opacity: busy ? 0.5 : 1 }}>
            <Pencil size={12} aria-hidden='true' /> Edit
          </button>
          {canDelete && (
            <button type='button' onClick={onDelete} disabled={busy} aria-label={'Delete ' + name} title='Delete'
              style={{ ...base, border: `1px solid ${border}`, color: danger, opacity: busy ? 0.5 : 1 }}>
              <Trash2 size={12} aria-hidden='true' /> Delete
            </button>
          )}
        </>
      ) : (
        <span role='img' aria-label={lockedReason} title={lockedReason}
          style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: gray400, fontWeight: '600' }}>
          <Lock size={12} aria-hidden='true' color={gray600} /> Locked
        </span>
      )}
    </div>
  )
}
