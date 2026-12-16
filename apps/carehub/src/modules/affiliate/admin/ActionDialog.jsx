// A small form-in-a-modal for admin actions that need a reason or a few values (approve, suspend, mark paid…).
// It only collects input; the database function validates it again and is the authority.
import { useEffect, useState } from 'react'
import { Modal, Input, Select, Textarea, TealBtn, GhostBtn } from '../../../components/ui/index'

/**
 * fields: [{ name, label, type?: 'text'|'number'|'date'|'textarea'|'select', options?, required?, minLength?, helperText?, initial? }]
 * onSubmit(values) may throw; its message is shown in the dialog and the dialog stays open.
 */
export default function ActionDialog({ open, title, intro, fields = [], confirmLabel = 'Confirm', danger = false, onSubmit, onClose }) {
  const [values, setValues] = useState({})
  const [errors, setErrors] = useState({})
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setValues(Object.fromEntries(fields.map((f) => [f.name, f.initial ?? ''])))
    setErrors({}); setFailure(''); setBusy(false)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps -- reset only when the dialog opens

  function validate() {
    const next = {}
    for (const f of fields) {
      const v = String(values[f.name] ?? '').trim()
      if (f.required && !v) next[f.name] = `${f.label} is required.`
      else if (f.minLength && v && v.length < f.minLength) next[f.name] = `Use at least ${f.minLength} characters.`
    }
    setErrors(next)
    return Object.keys(next).length === 0
  }

  async function submit(e) {
    e?.preventDefault()
    if (busy || !validate()) return
    setBusy(true); setFailure('')
    try {
      await onSubmit(values)
      onClose()
    } catch (err) {
      setFailure(err?.message || 'That did not work. Try again.')
      setBusy(false)
    }
  }

  const set = (name) => (v) => setValues((s) => ({ ...s, [name]: v }))
  return (
    <Modal show={open} onClose={busy ? () => {} : onClose} title={title} preventBackdropClose={busy}
      footer={(
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <GhostBtn onClick={onClose} disabled={busy}>Cancel</GhostBtn>
          <TealBtn onClick={submit} disabled={busy} style={danger ? { background: 'var(--red, #b42318)' } : undefined}>{busy ? 'Working…' : confirmLabel}</TealBtn>
        </div>
      )}>
      <form onSubmit={submit} noValidate style={{ display: 'grid', gap: 12 }}>
        {intro && <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>{intro}</p>}
        {fields.map((f) => {
          const common = { key: f.name, id: `ad-${f.name}`, label: f.label, value: values[f.name] ?? '', onChange: set(f.name), error: errors[f.name], helperText: f.helperText, required: f.required }
          if (f.type === 'textarea') return <Textarea {...common} rows={3} />
          if (f.type === 'select') return <Select {...common} options={f.options || []} />
          return <Input {...common} type={f.type || 'text'} />
        })}
        {failure && <div role="alert" style={{ color: 'var(--red, #b42318)', fontSize: 13 }}>{failure}</div>}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  )
}
