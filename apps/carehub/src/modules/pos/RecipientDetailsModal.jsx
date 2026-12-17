import { useEffect, useState } from 'react'
import { theme } from '../../styles/theme'
import { Modal, GhostBtn, TealBtn, Inp, Textarea } from '../../components/ui'
import SignaturePad from '../consultation/SignaturePad'
import { blankRecipient, hasRecipient, normalizeRecipient, recipientProblems, tidyRecipient, RECIPIENT_NAME_MAX, RECIPIENT_NOTE_MAX } from './recipientDetails'

const { gray600, danger, bg } = theme

// The sale's optional recipient details, opened from "+ Add Recipient Details (Optional)" in the Current Sale panel:
// who collects the products when it is not the account holder, a note, and their signature. Every field is optional,
// and Cancel leaves the sale exactly as it was. Saved into the till's draft (posDraft.js) and recorded with the sale
// when it is charged (recipientDetails.js); the customer and their account are never changed by it.
//   value         the details already on the sale ({ name, note, signature }), to edit
//   customerName  the account holder, shown so the two are never confused
//   onSave        called with the details (blank ones when removed)
export default function RecipientDetailsModal({ show, value, customerName, onSave, onClose }) {
  const [form, setForm] = useState(blankRecipient)
  useEffect(() => { if (show) setForm(normalizeRecipient(value)) }, [show]) // eslint-disable-line react-hooks/exhaustive-deps
  const problems = recipientProblems(form)
  const editing = hasRecipient(value)
  const set = (field) => (v) => setForm((f) => ({ ...f, [field]: v }))

  function save() {
    if (problems.length) return
    onSave(tidyRecipient(form))
  }

  const account = customerName && customerName !== 'Walk-in' ? customerName : ''
  return (
    <Modal show={show} onClose={onClose} title='Recipient details (optional)'
      footer={
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', width: '100%' }}>
          <GhostBtn onClick={onClose} style={{ flex: '1 1 100px', padding: 12 }}>Cancel</GhostBtn>
          {editing && <GhostBtn onClick={() => onSave(blankRecipient())} style={{ flex: '1 1 140px', padding: 12, color: danger }}>Remove details</GhostBtn>}
          <TealBtn onClick={save} disabled={problems.length > 0} style={{ flex: '2 1 180px', padding: 12 }}>Save recipient details</TealBtn>
        </div>
      }>
      {show && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <p style={{ margin: 0, padding: '10px 12px', borderRadius: theme.radius.md, background: bg, fontSize: 12.5, color: gray600, lineHeight: 1.5 }}>
            {account
              ? <>For when someone other than <strong>{account}</strong> collects the products. The sale and any credit stay on {account}&apos;s account.</>
              : <>For when someone other than the customer collects the products. The sale and any credit stay with the customer.</>}
            {' '}These details are printed on the receipt and kept with this transaction.
          </p>
          <Inp id='pos-recipient-name' label='Received by' value={form.name} onChange={set('name')} placeholder='Name of the person collecting, e.g. Tama'
            maxLength={RECIPIENT_NAME_MAX} autoComplete='off' />
          <Textarea id='pos-recipient-note' label='Additional note' value={form.note} onChange={set('note')} rows={3}
            placeholder='e.g. Products collected on behalf of the account holder.' maxLength={RECIPIENT_NOTE_MAX}
            helperText={form.note.length + ' / ' + RECIPIENT_NOTE_MAX} />
          <SignaturePad label="Recipient's signature. Sign with a finger, stylus or the mouse." height={120}
            value={form.signature} onChange={set('signature')} clearLabel='Clear signature' />
          {problems.length > 0 && <div role='alert' style={{ fontSize: 12.5, fontWeight: 700, color: danger }}>{problems[0]}</div>}
        </div>
      )}
    </Modal>
  )
}
