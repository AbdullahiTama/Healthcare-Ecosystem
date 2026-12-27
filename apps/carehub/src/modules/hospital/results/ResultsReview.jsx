import { useState } from 'react'
import { ClipboardCheck } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Inp, TealBtn, GhostBtn, Pill } from '../../../components/ui'
import { hospitalRepository } from '../repositories'
import { hospitalErrorMessage, safeReportHref } from '../services'
import { inboxGroups, visitResults, LINE_STATUS_LABEL, LINE_STATUS_TONE, SPECIMEN_STATUS_LABEL } from '../services/results'
import { EXAM_STATUS_LABEL, EXAM_STATUS_TONE } from '../services/radiology'
import { useLoad, sectionTitle, muted } from '../nursing/shared'
import { ValuesTable } from './LabWorkspace'
import { ReportView } from './ImagingWorkspace'
import DiagnosticFiles from '../../diagnostics/DiagnosticFiles'
import { ReportDocuments } from './ReportDocuments'

// The doctor's review of results (carehub_20270216): results released and not yet acknowledged, critical first; and
// a visit's results, each acknowledged by a doctor (a critical result with a note of the action taken; an amended
// result again); an order not yet released can be cancelled with a reason. docs/architecture/Hospital-Orders-and-Results.md
// Radiology examinations show their lifecycle, the released report (kept while an amendment is prepared), the image
// viewer link, and the visit's issued report documents (carehub_20270217, docs/architecture/Hospital-Radiology-and-Reports.md).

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
      : item.version > 0 && item.examStatus !== 'cancelled'
    const open = type === 'lab_item' ? item.version === 0 && !['released', 'reviewed', 'cancelled'].includes(item.status) : (item.version === 0 && !['released', 'cancelled'].includes(item.examStatus))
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
            {l.version > 0 && l.files > 0 && <DiagnosticFiles kind='lab' subjectId={l.id} title='Files' of={l.name} toast={toast} />}
            {l.latest && <div style={muted}>Released by {l.releasedBy || 'the laboratory'}{l.validatedBy ? `, validated by ${l.validatedBy}` : ''}{l.latest.reason ? ` · ${l.latest.reason}` : ''}</div>}
            {l.status === 'cancelled' && <div style={muted}>Cancelled: {l.cancelReason} ({l.cancelledBy})</div>}
            {ackControls('lab_item', l)}
          </div>
        ))}
        {r.imaging.map((s) => (
          <div key={s.id} style={{ padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, marginTop: 8 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <strong style={{ color: navy }}>Imaging: {s.name}</strong>
              <Pill label={EXAM_STATUS_LABEL[s.examStatus] || s.examStatus} type={EXAM_STATUS_TONE[s.examStatus] || 'gray'} />
              {s.priority === 'urgent' && <Pill label='Urgent' type='red' />}
              {s.version > 1 && <Pill label='Amended' type='purple' />}
              {s.pendingAmendment && <Pill label='Amendment in imaging' type='purple' />}
            </div>
            {s.version === 0 && s.scheduledFor && s.examStatus === 'scheduled' && <div style={muted}>Booked for {new Date(s.scheduledFor).toLocaleString()}{s.scheduledLocation ? ` · ${s.scheduledLocation}` : ''}</div>}
            {s.version === 0 && !['cancelled'].includes(s.examStatus) && <div style={muted}>The report is shown here once imaging has verified and released it.</div>}
            {s.version > 0 && s.latest && <div style={{ marginTop: 6 }}><ReportView report={s.latest} /></div>}
            {s.version > 0 && <div style={muted}>Reported by {s.latest?.by || s.reportedBy || 'imaging'}{s.verifiedBy ? `, verified by ${s.verifiedBy}` : s.releasedBy ? `, released by ${s.releasedBy}` : ''}{s.accessionNo ? ` · accession ${s.accessionNo}` : ''}</div>}
            {safeReportHref(s.viewerUrl) && <a href={safeReportHref(s.viewerUrl)} target='_blank' rel='noopener noreferrer' style={{ color: theme.tealDeep, fontWeight: 700, fontSize: 13 }}>Open the images</a>}
            {s.version > 0 && <DiagnosticFiles subjectId={s.id} toast={toast} />}
            {s.examStatus === 'cancelled' && <div style={muted}>Cancelled: {s.cancelReason} ({s.cancelledBy})</div>}
            {ackControls('imaging', s)}
          </div>
        ))}
        {!nothing && <div style={{ marginTop: 10 }}><VisitDocuments patientId={patientId} repository={repository} toast={toast} /></div>}
      </section>
    </Card>
  )
}

/** The visit's issued report documents (laboratory and radiology), viewable and printable as issued. */
export function VisitDocuments({ patientId = null, clientId = null, repository = hospitalRepository, toast, title = 'Report documents' }) {
  const load = useLoad(() => repository.issuedReports({ patientId, clientId }), patientId || clientId, { label: 'Reports', enabled: !!(patientId || clientId) })
  if (load.status === 'loading') return <div style={muted}>Loading report documents…</div>
  if (load.status === 'error') return <div role='alert' style={muted}>Report documents could not be loaded. {load.error} <GhostBtn onClick={load.reload}>Try again</GhostBtn></div>
  return <ReportDocuments docs={load.data || []} repository={repository} toast={toast} title={title} emptyText='No report documents issued yet.' />
}
