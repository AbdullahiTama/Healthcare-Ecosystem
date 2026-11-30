import { useState } from 'react'
import { ClipboardCheck } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Inp, TealBtn, GhostBtn, Pill } from '../../../components/ui'
import { hospitalRepository } from '../repositories'
import { hospitalErrorMessage } from '../services'
import { inboxGroups, visitResults, LINE_STATUS_LABEL, LINE_STATUS_TONE, SCAN_STATUS_LABEL, SPECIMEN_STATUS_LABEL } from '../services/results'
import { useLoad, sectionTitle, muted } from '../nursing/shared'
import { ValuesTable } from './LabWorkspace'
import { ReportView } from './ImagingWorkspace'

// The doctor's review of results (carehub_20270216): results released and not yet acknowledged, critical first; and
// a visit's results, each acknowledged by a doctor (a critical result with a note of the action taken; an amended
// result again); an order not yet released can be cancelled with a reason. docs/architecture/Hospital-Orders-and-Results.md

const { navy, border, danger } = theme

/** "Results to review" across the hospital, for the top of the Doctor's queue. Shown only when there is something. */
export function ResultsInbox({ businessId, repository = hospitalRepository, onOpen }) {
  const load = useLoad(() => repository.resultsInbox(businessId), businessId, { label: 'Doctor', enabled: !!businessId })
  const groups = inboxGroups(load.data)
  if (load.status === 'error') return <div role='alert' style={{ ...muted, marginBottom: 12 }}>Results to review could not be loaded. {load.error}</div>
  if (!groups.length) return null
  return (
    <Card style={{ padding: '14px 16px', marginBottom: 14, border: `1px solid ${groups.some((g) => g.critical) ? danger : border}` }} aria-label='Results to review'>
      <div style={{ ...sectionTitle, display: 'flex', alignItems: 'center', gap: 6 }}><ClipboardCheck size={15} aria-hidden='true' /> Results to review ({groups.reduce((n, g) => n + g.items.length, 0)})</div>
      <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'grid', gap: 8 }}>
        {groups.map((g) => (
          <li key={g.patientId} style={{ padding: '8px 12px', borderRadius: theme.radius.md, border: `1px solid ${g.critical ? danger : border}` }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{ fontWeight: 800, color: navy }}>{g.patientName} <span style={muted}>{g.regNo}</span></div>
              {onOpen && <GhostBtn onClick={() => onOpen(g.patientId)} aria-label={`Review the results of ${g.patientName}`}>Review</GhostBtn>}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
              {g.items.map((i) => <Pill key={i.id} label={`${i.name}${i.critical ? ' · critical' : i.abnormal ? ' · abnormal' : ''}${i.amended ? ' · amended' : ''}`} type={i.critical ? 'red' : i.abnormal ? 'amber' : 'blue'} />)}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/** One visit's orders and results, with acknowledgement and cancellation. */
export function VisitResults({ patientId, repository = hospitalRepository, toast, onChanged }) {
  const load = useLoad(() => repository.visitResults(patientId), patientId, { label: 'Doctor', enabled: !!patientId })
  const [notes, setNotes] = useState({})
  const [busy, setBusy] = useState('')
  if (load.status === 'loading') return <Card style={{ padding: 16, marginBottom: 14 }}><div style={muted}>Loading results…</div></Card>
  if (load.status === 'error') return <Card style={{ padding: 16, marginBottom: 14 }}><div role='alert' style={{ ...muted, color: danger }}>Results could not be loaded. {load.error} <GhostBtn onClick={load.reload}>Try again</GhostBtn></div></Card>
  const r = visitResults(load.data)
  const nothing = r.lab.length === 0 && r.imaging.length === 0

  async function acknowledge(type, item) {
    const note = (notes[item.id] || '').trim()
    if (item.critical && !note) { toast('A critical result needs a note of the action taken.', { type: 'warning' }); return }
    setBusy(item.id)
    try {
      await repository.acknowledgeResults({ items: [{ type, id: item.id }], note: note || null })
      toast('Acknowledged.')
      await load.reload(); onChanged?.()
    } catch (e) {
      console.error('[Doctor] acknowledgement failed', e)
      toast(hospitalErrorMessage(e, 'Could not acknowledge. Nothing was saved; please try again.'), { type: 'error' })
    }
    setBusy('')
  }
  async function cancel(type, item) {
    const reason = (notes[item.id] || '').trim()
    if (!reason) { toast('Enter the reason for cancelling in the note box.', { type: 'warning' }); return }
    setBusy(item.id)
    try {
      await (type === 'lab_item' ? repository.cancelLabItem({ itemId: item.id, reason }) : repository.cancelImaging({ requestId: item.id, reason }))
      toast('Cancelled.')
      await load.reload(); onChanged?.()
    } catch (e) {
      console.error('[Doctor] cancel failed', e)
      toast(hospitalErrorMessage(e, 'Could not cancel. Nothing was changed; please try again.'), { type: 'error' })
    }
    setBusy('')
  }
  const ackControls = (type, item) => {
    // A released version waits for acknowledgement even while an amendment is being prepared; an order not yet released
    // can be cancelled.
    const releasedNow = type === 'lab_item'
      ? item.version > 0 && item.status !== 'cancelled'
      : item.version > 0 && (item.status === 'completed' || item.status === 'reported')
    const open = type === 'lab_item' ? item.version === 0 && !['released', 'reviewed', 'cancelled'].includes(item.status) : (item.status === 'pending' || (item.status === 'reported' && item.version === 0))
    if (!(releasedNow && !item.acknowledged) && !open) return item.acknowledged ? <div style={muted}>Acknowledged by {item.acks.filter((a) => Number(a.version) === item.version).map((a) => a.by).join(', ')}</div> : null
    return (
      <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap', marginTop: 6 }} aria-busy={busy === item.id}>
        <div style={{ flex: '1 1 220px' }}>
          <Inp id={`note-${item.id}`} label={releasedNow ? (item.critical ? 'Action taken *' : 'Note (optional)') : 'Reason, to cancel'} value={notes[item.id] || ''} onChange={(v) => setNotes((n) => ({ ...n, [item.id]: v }))} />
        </div>
        {releasedNow && <TealBtn onClick={() => acknowledge(type, item)} disabled={busy === item.id}>Acknowledge</TealBtn>}
        {open && <GhostBtn onClick={() => cancel(type, item)} disabled={busy === item.id}>Cancel order</GhostBtn>}
      </div>
    )
  }

  return (
    <Card style={{ padding: 16, marginBottom: 14 }}>
      <section aria-labelledby='doctor-results-title'>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <h2 id='doctor-results-title' style={{ ...sectionTitle, margin: 0 }}>Results {r.pending > 0 ? `(${r.pending} still pending)` : ''}</h2>
        </div>
        {nothing && <div style={{ ...muted, marginTop: 6 }}>No tests or scans ordered for this visit.</div>}
        {r.lab.map((l) => (
          <div key={l.id} style={{ padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${l.critical ? danger : border}`, marginTop: 8 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <strong style={{ color: navy }}>Lab: {l.name}</strong>
              <Pill label={LINE_STATUS_LABEL[l.status] || l.status} type={LINE_STATUS_TONE[l.status] || 'gray'} />
              {l.critical && <Pill label='Critical' type='red' />}
              {l.version > 1 && <Pill label='Amended' type='purple' />}
              {l.pendingAmendment && <Pill label='Amendment in the laboratory' type='purple' />}
              {!l.catalogued && <Pill label='Not in the catalogue' type='gray' />}
            </div>
            {l.version === 0 && l.specimen && l.status !== 'cancelled' && <div style={muted}>Specimen: {l.specimen.type} · {SPECIMEN_STATUS_LABEL[l.specimen.status] || l.specimen.status}</div>}
            {l.version === 0 && !['cancelled'].includes(l.status) && <div style={muted}>Results are shown here once the laboratory has validated and released them.</div>}
            {l.latest && <ValuesTable entry={l.latest} />}
            {l.latest && <div style={muted}>Released by {l.releasedBy || 'the laboratory'}{l.validatedBy ? `, validated by ${l.validatedBy}` : ''}{l.latest.reason ? ` · ${l.latest.reason}` : ''}</div>}
            {l.status === 'cancelled' && <div style={muted}>Cancelled: {l.cancelReason} ({l.cancelledBy})</div>}
            {ackControls('lab_item', l)}
          </div>
        ))}
        {r.imaging.map((s) => (
          <div key={s.id} style={{ padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, marginTop: 8 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <strong style={{ color: navy }}>Imaging: {s.name}</strong>
              <Pill label={SCAN_STATUS_LABEL[s.status] || s.status} type={s.status === 'completed' ? 'green' : s.status === 'cancelled' ? 'gray' : 'amber'} />
              {s.status === 'completed' && s.version > 1 && <Pill label='Amended' type='purple' />}
            </div>
            {s.status === 'completed' && s.latest && <div style={{ marginTop: 6 }}><ReportView report={s.latest} /></div>}
            {s.status === 'completed' && <div style={muted}>Reported by {s.reportedBy || s.latest?.by || 'imaging'}{s.releasedBy ? `, released by ${s.releasedBy}` : ''}</div>}
            {s.status === 'cancelled' && <div style={muted}>Cancelled: {s.cancelReason} ({s.cancelledBy})</div>}
            {ackControls('imaging', s)}
          </div>
        ))}
      </section>
    </Card>
  )
}
