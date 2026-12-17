// Settings › Plan: lets the Owner tell CareHub about a plan payment made by bank transfer.
//
// This only files a notice (submit_manual_payment_notice). Nothing renews until a platform administrator has seen
// the money arrive and confirms it in the admin console; the amount entered here is a claim, never a payment record.
import { useState } from 'react'
import { Input, Select, Textarea, TealBtn, GhostBtn } from '../../components/ui/index'
import { theme } from '../../styles/theme'
import { affiliateRepository } from '../affiliate/repositories'
import { readableError } from '../affiliate/services/affiliate'

const { gray600, border } = theme
const today = () => new Date().toISOString().slice(0, 10)
const EMPTY = { months: '1', amount: '', reference: '', paidOn: '', payerName: '', note: '' }

export function validateTransferNotice(form) {
  const errors = {}
  const amount = Number(form.amount)
  if (!Number.isInteger(amount) || amount <= 0) errors.amount = 'Enter the amount in whole naira.'
  const ref = String(form.reference || '').trim()
  if (ref.length < 3 || ref.length > 80) errors.reference = 'Enter the transfer reference from your bank (3 to 80 characters).'
  if (!form.paidOn) errors.paidOn = 'Enter the date of the transfer.'
  else if (form.paidOn > today()) errors.paidOn = 'The date cannot be in the future.'
  return errors
}

export default function BankTransferNotice({ businessId, repository = affiliateRepository }) {
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState(EMPTY)
  const [errors, setErrors] = useState({})
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(null)
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))

  async function submit(e) {
    e.preventDefault()
    const next = validateTransferNotice(form)
    setErrors(next)
    if (Object.keys(next).length) return
    setBusy(true); setFailure('')
    try {
      await repository.submitManualPaymentNotice({
        businessId, months: Number(form.months), amount: Number(form.amount), bankReference: form.reference.trim(),
        paidOn: form.paidOn, payerName: form.payerName.trim() || null, note: form.note.trim() || null,
      })
      setSent(form.reference.trim()); setForm(EMPTY); setOpen(false)
    } catch (err) {
      console.warn('[billing] transfer notice failed', err?.message)
      setFailure(readableError(err))
    }
    setBusy(false)
  }

  if (!open) {
    return (
      <div style={{ marginTop: 12, fontSize: 13, color: gray600 }}>
        {sent && <div role="status" style={{ marginBottom: 8 }}>Thanks. We received your notice for transfer <strong>{sent}</strong>. Your plan renews once our team confirms the money has arrived, usually within one working day.</div>}
        Paid by bank transfer instead? <button type="button" onClick={() => { setOpen(true); setSent(null) }} style={{ border: 'none', background: 'none', padding: 0, color: theme.tealDeep, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}>Tell us about the transfer</button>
      </div>
    )
  }
  return (
    <form onSubmit={submit} noValidate aria-labelledby="btn-title" style={{ marginTop: 14, padding: 14, border: `1px solid ${border}`, borderRadius: theme.radius?.md || 10 }}>
      <h3 id="btn-title" style={{ margin: '0 0 4px', fontSize: 14 }}>Report a bank transfer</h3>
      <p style={{ margin: '0 0 12px', fontSize: 12.5, color: gray600 }}>Your plan is not renewed by this form. CareHub checks the transfer against our bank account first.</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        <Select label="Paying for" id="btn-months" value={form.months} onChange={set('months')} options={[{ value: '1', label: '1 month' }, { value: '12', label: '12 months' }]} />
        <Input label="Amount sent (₦)" id="btn-amount" type="number" inputMode="numeric" value={form.amount} onChange={set('amount')} error={errors.amount} required />
        <Input label="Transfer reference" id="btn-ref" value={form.reference} onChange={set('reference')} error={errors.reference} required />
        <Input label="Date of transfer" id="btn-date" type="date" value={form.paidOn} onChange={set('paidOn')} error={errors.paidOn} max={today()} required />
        <Input label="Name on the sending account (optional)" id="btn-payer" value={form.payerName} onChange={set('payerName')} />
      </div>
      <div style={{ marginTop: 12 }}><Textarea label="Anything we should know (optional)" id="btn-note" value={form.note} onChange={set('note')} rows={2} /></div>
      {failure && <div role="alert" style={{ color: theme.danger, fontSize: 13, marginTop: 8 }}>{failure}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <TealBtn type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send to CareHub'}</TealBtn>
        <GhostBtn type="button" onClick={() => setOpen(false)} disabled={busy}>Cancel</GhostBtn>
      </div>
    </form>
  )
}
