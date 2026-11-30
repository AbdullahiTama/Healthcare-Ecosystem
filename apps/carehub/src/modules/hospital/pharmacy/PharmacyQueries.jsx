import { useState } from 'react'
import { HelpCircle, Plus, Trash2 } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Inp, Textarea, TealBtn, GhostBtn, Pill, useToast, Toast } from '../../../components/ui'
import { hospitalRepository } from '../repositories'
import { hospitalErrorMessage, prescriptionLine, prescriptionLineProblem } from '../services'
import { prescriptionDetail } from '../services/pharmacy'
import { useLoad, sectionTitle, muted, grid } from '../nursing/shared'

// The doctor's side of the pharmacy (carehub_20270214): prescriptions the pharmacy is waiting on a doctor for (a
// question, or a rejection). The doctor answers the question (it goes back for review), cancels the prescription with a
// reason, or writes a replacement (a new signed prescription; the old one is cancelled and linked to it). Shown only
// when there is something to answer. docs/architecture/Hospital-Pharmacy.md

const { navy, gray600, border } = theme
const FIELDS = [['name', 'Medicine *'], ['strength', 'Strength'], ['dosage_form', 'Dosage form'], ['dose', 'Dose *'], ['route', 'Route'],
  ['frequency', 'Frequency *'], ['duration', 'Duration'], ['quantity', 'Quantity *'], ['instructions', 'Instructions']]

export default function PharmacyQueries({ businessId, repository = hospitalRepository }) {
  const toast = useToast()
  const load = useLoad(() => repository.prescriptionQueries(businessId), businessId, { label: 'Doctor', enabled: !!businessId })
  const [open, setOpen] = useState(null) // { id, action: 'answer' | 'cancel' | 'replace', note, lines, patientId }
  const [busy, setBusy] = useState(false)
  const rows = Array.isArray(load.data) ? load.data : []
  if (load.status === 'error') return <div role='alert' style={{ ...muted, marginBottom: 12 }}>Pharmacy queries could not be loaded. {load.error}</div>
  if (!rows.length) return null

  async function startReplace(r) {
    try {
      const d = prescriptionDetail(await repository.prescriptionDetail(r.prescription_id))
      setOpen({ id: r.prescription_id, patientId: r.patient_id, action: 'replace', note: '',
        lines: d.items.map((i) => ({ product_id: i.productId, name: i.name, ...i.fields, quantity: i.quantity ?? '', instructions: i.instructions })) })
    } catch (e) {
      toast.show(hospitalErrorMessage(e, 'Could not open the prescription. Please try again.'), { type: 'error' })
    }
  }
  async function submit() {
    setBusy(true)
    try {
      if (open.action === 'replace') {
        const problem = open.lines.length ? open.lines.map(prescriptionLineProblem).find(Boolean) : 'Add at least one medicine.'
        if (problem) { toast.show(problem, { type: 'warning' }); setBusy(false); return }
        await repository.issuePrescription({ patientId: open.patientId, items: open.lines.map(prescriptionLine), notes: open.note.trim(), replaces: open.id })
        toast.show('New prescription sent to the pharmacy; the earlier one is cancelled.')
      } else {
        if (!open.note.trim()) { toast.show(open.action === 'cancel' ? 'Enter the reason for cancelling.' : 'Enter the answer.', { type: 'warning' }); setBusy(false); return }
        await repository.respondPrescriptionReview({ prescriptionId: open.id, action: open.action, note: open.note.trim() })
        toast.show(open.action === 'cancel' ? 'Prescription cancelled.' : 'Answer sent; the pharmacy will review it again.')
      }
      setOpen(null)
      await load.reload()
    } catch (e) {
      console.error('[Doctor] pharmacy query response failed', e)
      toast.show(hospitalErrorMessage(e, 'Could not send. Nothing was changed; please try again.'), { type: 'error' })
    }
    setBusy(false)
  }
  const setLine = (i, k, v) => setOpen((o) => ({ ...o, lines: o.lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)) }))

  return (
    <Card style={{ padding: '14px 16px', marginBottom: 14, border: `1px solid ${theme.warning}` }} aria-label='Pharmacy queries'>
      <div style={sectionTitle}><HelpCircle size={15} aria-hidden='true' /> Pharmacy queries ({rows.length})</div>
      <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'grid', gap: 10 }}>
        {rows.map((r) => (
          <li key={r.prescription_id} style={{ padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}` }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ fontWeight: 800, color: navy }}>{r.patient_name} <span style={muted}>{r.reg_no} · prescribed by {r.prescriber}{r.mine ? ' (you)' : ''}</span></div>
              <Pill label={r.status === 'rejected' ? 'Rejected by the pharmacy' : 'Question from the pharmacy'} type={r.status === 'rejected' ? 'red' : 'purple'} />
            </div>
            {r.note && <div style={{ fontSize: 13, color: gray600 }}>{r.noted_by}: {r.note}</div>}
            {open?.id !== r.prescription_id && (
              <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                {r.status === 'clarification_requested' && <GhostBtn onClick={() => setOpen({ id: r.prescription_id, action: 'answer', note: '' })}>Answer</GhostBtn>}
                <GhostBtn onClick={() => startReplace(r)}>Write a replacement</GhostBtn>
                <GhostBtn onClick={() => setOpen({ id: r.prescription_id, action: 'cancel', note: '' })}>Cancel prescription</GhostBtn>
              </div>
            )}
            {open?.id === r.prescription_id && (
              <div style={{ display: 'grid', gap: 8, marginTop: 8 }} aria-busy={busy}>
                {open.action === 'replace' && open.lines.map((l, i) => (
                  <div key={i} style={{ padding: 8, borderRadius: theme.radius.sm, border: `1px solid ${border}` }}>
                    <div style={grid(130)}>
                      {FIELDS.map(([k, label]) => <Inp key={k} id={`rep-${i}-${k}`} label={label} value={l[k]} onChange={(v) => setLine(i, k, v)} />)}
                    </div>
                    <GhostBtn onClick={() => setOpen((o) => ({ ...o, lines: o.lines.filter((_, j) => j !== i) }))} aria-label={`Remove ${l.name || 'medicine'}`}><Trash2 size={14} aria-hidden='true' /> Remove</GhostBtn>
                  </div>
                ))}
                {open.action === 'replace' && <div><GhostBtn onClick={() => setOpen((o) => ({ ...o, lines: [...o.lines, { name: '', quantity: '' }] }))}><Plus size={14} aria-hidden='true' /> Add medicine</GhostBtn></div>}
                <Textarea id={`q-note-${r.prescription_id}`} rows={2} value={open.note} onChange={(v) => setOpen((o) => ({ ...o, note: v }))}
                  label={open.action === 'cancel' ? 'Reason for cancelling *' : open.action === 'answer' ? 'Answer *' : 'Note to the pharmacy'} />
                <div style={{ display: 'flex', gap: 8 }}>
                  <TealBtn onClick={submit} disabled={busy}>{open.action === 'replace' ? 'Sign and send' : open.action === 'cancel' ? 'Cancel prescription' : 'Send answer'}</TealBtn>
                  <GhostBtn onClick={() => setOpen(null)} disabled={busy}>Back</GhostBtn>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      <Toast msg={toast.msg} type={toast.type} actionLabel={toast.actionLabel} onAction={toast.onAction} />
    </Card>
  )
}
