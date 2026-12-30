import { useState } from 'react'
import { theme } from '../../styles/theme'
import { Inp, TealBtn, GhostBtn } from '../../components/ui'
import { todayDate } from '../../lib/utils'
import { receiptLines } from './rules'

const { navy, gray600, border, danger } = theme

// What arrived, for the sender writing it down or the receiving business confirming it itself.
export default function ReceiptForm({ lines, referenceLabel = 'Their reference', busy, error, onSubmit, onCancel }) {
  const [f, setF] = useState({ name: '', reference: '', date: todayDate(), note: '' })
  const [off, setOff] = useState({})
  const [problem, setProblem] = useState('')
  const put = (k) => (v) => setF((x) => ({ ...x, [k]: v }))
  function submit(e) {
    e.preventDefault()
    if (!f.name.trim()) { setProblem('Enter the name of the person who received the goods.'); return }
    const r = receiptLines(lines, off)
    if (r.problem) { setProblem(r.problem); return }
    setProblem(''); onSubmit({ ...f, lines: r.lines })
  }
  return (
    <form onSubmit={submit} aria-label='Confirm receipt'>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))', gap: 10 }}>
        <Inp label='Received by' required value={f.name} onChange={put('name')} />
        <Inp label='Date received' type='date' value={f.date} onChange={put('date')} />
        <Inp label={referenceLabel} value={f.reference} onChange={put('reference')} />
        <Inp label='Note' value={f.note} onChange={put('note')} />
      </div>
      <p style={{ fontSize: 13, color: gray600, margin: '12px 0 6px' }}>Fill in only what did not arrive in good order. Everything else counts as received.</p>
      {lines.map((l) => (
        <div key={l.id} role='group' aria-label={l.product_name} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(90px, 1fr))', gap: 8, alignItems: 'end', padding: '10px 0', borderTop: `1px solid ${border}` }}>
          <div style={{ gridColumn: '1 / -1', fontSize: 13, fontWeight: 700, color: navy }}>{l.product_name} <span style={{ fontWeight: 400, color: gray600 }}>· {l.qty} sent</span></div>
          {['damaged', 'missing', 'disputed'].map((k) => <Inp key={k} label={k[0].toUpperCase() + k.slice(1)} type='number' min='0' placeholder='0' value={off[l.id]?.[k] ?? ''} onChange={(v) => setOff((o) => ({ ...o, [l.id]: { ...o[l.id], [k]: v } }))} />)}
        </div>
      ))}
      {(problem || error) && <div role='alert' style={{ fontSize: 13, color: danger, margin: '8px 0' }}>{problem || error}</div>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 }}><GhostBtn type='button' onClick={onCancel}>Cancel</GhostBtn><TealBtn type='submit' disabled={busy}>{busy ? 'Saving…' : 'Confirm receipt'}</TealBtn></div>
    </form>
  )
}
