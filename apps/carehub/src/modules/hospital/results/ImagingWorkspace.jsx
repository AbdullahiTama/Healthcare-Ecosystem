import { useState } from 'react'
import { ArrowLeft, Scan, RefreshCw } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Inp, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState, useToast, Toast } from '../../../components/ui'
import { hospitalRepository } from '../repositories'
import { hospitalErrorMessage, reportUrlProblem, safeReportHref } from '../services'
import { imagingWorklist, scanFrom, SCAN_STATUS_LABEL } from '../services/results'
import { useLoad, Tabs, sectionTitle, muted } from '../nursing/shared'
import PatientThread from './PatientThread'

// Imaging (carehub_20270216): the worklist; per scan, the report (technique, findings, impression, an optional https
// link), then release (a second person if the hospital requires it); an amendment after release needs a reason and is
// released again; a scan that cannot be done is recorded with the reason. docs/architecture/Hospital-Orders-and-Results.md

const { navy, border } = theme
const VIEWS = [{ key: 'report', label: 'To report' }, { key: 'release', label: 'To release' }, { key: 'done', label: 'Recently done' }]
const STATUS_TONE = { pending: 'amber', reported: 'blue', completed: 'green', cancelled: 'gray' }

export default function ImagingWorkspace({ businessId, staffName, repository = hospitalRepository }) {
  const toast = useToast()
  const show = (m, o) => toast.show(m, o)
  const [view, setView] = useState('report')
  const [openId, setOpenId] = useState(null)
  const list = useLoad(() => repository.imagingWorklist(businessId), businessId, { label: 'Imaging', enabled: !!businessId })
  const rows = imagingWorklist(list.data, view)
  const counts = Object.fromEntries(VIEWS.map((v) => [v.key, imagingWorklist(list.data, v.key).length]))

  if (openId) {
    return (
      <>
        <ScanView requestId={openId} repository={repository} businessId={businessId} staffName={staffName} toast={show} onBack={() => { setOpenId(null); list.reload() }} />
        <Toast msg={toast.msg} type={toast.type} />
      </>
    )
  }
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 900, color: navy, margin: 0 }}>Imaging / Radiology</h1>
          <div style={muted}>Scans ordered by doctors · signed in as <strong>{staffName}</strong></div>
        </div>
        <GhostBtn onClick={list.reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
      </div>
      <Tabs tabs={VIEWS.map((v) => ({ ...v, count: counts[v.key] }))} value={view} onChange={setView} label='Imaging worklist' idPrefix='img' />
      <div role='tabpanel' id='img-panel' aria-labelledby={`img-tab-${view}`}>
        {list.status === 'loading' && <Loading />}
        {list.status === 'error' && <ErrorState message={list.error} onRetry={list.reload} />}
        {list.status === 'ready' && rows.length === 0 && <Empty icon={<Scan size={40} />} message={view === 'report' ? 'No scans waiting for a report' : view === 'release' ? 'No reports waiting for release' : 'Nothing finished recently'} />}
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
          {rows.map((r) => (
            <li key={r.id}>
              <Card style={{ padding: '14px 16px', display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <div>
                  <div style={{ fontWeight: 800, color: navy }}>{r.patientName} <span style={muted}>{r.regNo}</span></div>
                  <div style={{ fontSize: 13, color: navy }}>{r.name}{r.modality ? ` · ${r.modality}` : ''}{!r.catalogued ? ' · not in the catalogue' : ''}</div>
                  <div style={muted}>Requested by {r.requestedBy || 'a doctor'} · {r.createdAt.replace('T', ' ').slice(0, 16)}</div>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <Pill label={SCAN_STATUS_LABEL[r.status] || r.status} type={STATUS_TONE[r.status] || 'gray'} />
                  <TealBtn onClick={() => setOpenId(r.id)} aria-label={`Open the scan for ${r.patientName}`}>Open</TealBtn>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      </div>
      <Toast msg={toast.msg} type={toast.type} />
    </div>
  )
}

function ScanView({ requestId, repository, businessId, staffName, toast, onBack }) {
  const load = useLoad(() => repository.imagingDetail(requestId), requestId, { label: 'Imaging' })
  const [mode, setMode] = useState(null) // 'report' | 'cancel'
  const [form, setForm] = useState({ technique: '', findings: '', impression: '', url: '', reason: '' })
  const [busy, setBusy] = useState(false)
  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const d = load.data || {}
  const s = scanFrom(d.scan)
  const editing = mode === 'report' || (s.status === 'pending' && mode !== 'cancel')
  const needsReason = s.status === 'reported' || s.status === 'completed'
  const blocked = d.two_person_release && s.status === 'reported' && d.scan?.reported_by_id && d.scan.reported_by_id === d.me
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))

  async function run(fn, done) {
    setBusy(true)
    try { await fn(); toast(done); setMode(null); await load.reload() } catch (e) {
      console.error('[Imaging] change failed', e)
      toast(hospitalErrorMessage(e, 'Could not save. Nothing was changed; please try again.'), { type: 'error' })
    }
    setBusy(false)
  }
  function saveReport() {
    if (!form.findings.trim() || !form.impression.trim()) { toast('Enter the findings and the impression.', { type: 'warning' }); return }
    const urlProblem = reportUrlProblem(form.url)
    if (urlProblem) { toast(urlProblem, { type: 'warning' }); return }
    if (needsReason && !form.reason.trim()) { toast(s.status === 'completed' ? 'Enter the reason for amending a released report.' : 'Enter the reason for changing the report.', { type: 'warning' }); return }
    run(() => repository.reportImaging({ requestId, findings: form.findings.trim(), impression: form.impression.trim(), technique: form.technique.trim(),
      reportUrl: form.url.trim(), reason: needsReason ? form.reason.trim() : null }), s.status === 'completed' ? 'Amended. Release it again for the doctor.' : 'Report saved. Release it when checked.')
  }
  function startEdit() {
    setForm({ technique: s.latest?.technique || '', findings: s.latest?.findings || '', impression: s.latest?.impression || '', url: s.latest?.url || '', reason: '' })
    setMode('report')
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
        <GhostBtn onClick={onBack} aria-label='Back to the worklist'><ArrowLeft size={16} aria-hidden='true' /></GhostBtn>
        <div>
          <h1 style={{ fontSize: 18, fontWeight: 900, color: navy, margin: 0 }}>{d.patient?.full_name || 'Patient'} <span style={muted}>{d.patient?.reg_no}</span></h1>
          <div style={muted}>{s.name}{s.modality ? ` · ${s.modality}` : ''} · requested by {s.requestedBy || 'a doctor'}</div>
        </div>
        <Pill label={SCAN_STATUS_LABEL[s.status] || s.status} type={STATUS_TONE[s.status] || 'gray'} />
      </div>
      <Card style={{ padding: '12px 16px', marginBottom: 12, display: 'grid', gap: 4 }}>
        {s.clinicalInfo && <div style={{ fontSize: 13 }}><strong>Clinical information:</strong> {s.clinicalInfo}</div>}
        {s.preparation && <div style={{ fontSize: 13 }}><strong>Preparation:</strong> {s.preparation}</div>}
        {!s.catalogued && <div style={muted}>This scan is not in the hospital's catalogue.</div>}
        {s.status === 'cancelled' && <div style={muted}>Not done: {s.cancelReason} ({s.cancelledBy})</div>}
        {d.two_person_release && <div style={muted}>This hospital requires a second person to release reports.</div>}
      </Card>

      {s.latest && !editing && <ReportView report={s.latest} />}
      {s.latest && !editing && <div style={{ ...muted, margin: '6px 0' }}>Reported by {s.latest.by}{s.latest.reason ? ` · ${s.latest.reason}` : ''}{s.status === 'completed' ? ` · released by ${s.releasedBy}` : ''}</div>}
      {s.earlier.length > 0 && (
        <details style={{ margin: '6px 0' }}>
          <summary style={{ fontSize: 12, color: theme.gray500, cursor: 'pointer' }}>Earlier reports ({s.earlier.length})</summary>
          {s.earlier.map((r) => <div key={r.entryNo} style={{ marginTop: 6 }}><ReportView report={r} /><div style={muted}>Entry {r.entryNo} by {r.by}{r.reason ? ` · ${r.reason}` : ''}</div></div>)}
        </details>
      )}

      {editing && s.status !== 'cancelled' && (
        <Card style={{ padding: '14px 16px', display: 'grid', gap: 10 }} aria-busy={busy}>
          <div style={sectionTitle}>{s.status === 'completed' ? 'Amend the report' : 'Report'}</div>
          <Inp id='ir-technique' label='Technique' value={form.technique} onChange={set('technique')} />
          <Textarea id='ir-findings' label='Findings *' value={form.findings} onChange={set('findings')} rows={5} />
          <Textarea id='ir-impression' label='Impression *' value={form.impression} onChange={set('impression')} rows={2} />
          <Inp id='ir-url' label='Link to the images or report (optional)' value={form.url} onChange={set('url')} error={reportUrlProblem(form.url) || undefined} helperText='Only secure (https://) links are accepted.' />
          {needsReason && <Inp id='ir-reason' label={s.status === 'completed' ? 'Reason for the amendment *' : 'Reason for the change *'} value={form.reason} onChange={set('reason')} />}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <TealBtn onClick={saveReport} disabled={busy}>{busy ? 'Saving…' : 'Save report'}</TealBtn>
            {s.status !== 'pending' && <GhostBtn onClick={() => setMode(null)} disabled={busy}>Back</GhostBtn>}
            {s.status === 'pending' && <GhostBtn onClick={() => { setForm((f) => ({ ...f, reason: '' })); setMode('cancel') }} disabled={busy}>Cannot be done</GhostBtn>}
          </div>
        </Card>
      )}

      {mode === 'cancel' && (
        <Card style={{ padding: '14px 16px', display: 'grid', gap: 8 }} aria-busy={busy}>
          <Inp id='ir-cancel' label='Why this scan cannot be done *' value={form.reason} onChange={set('reason')} />
          <div style={{ display: 'flex', gap: 8 }}>
            <TealBtn onClick={() => (form.reason.trim() ? run(() => repository.cancelImaging({ requestId, reason: form.reason.trim() }), 'Recorded as not done; the doctor can see why.') : toast('Enter why this scan cannot be done.', { type: 'warning' }))} disabled={busy}>Record as not done</TealBtn>
            <GhostBtn onClick={() => setMode(null)} disabled={busy}>Back</GhostBtn>
          </div>
        </Card>
      )}

      {!editing && mode !== 'cancel' && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '10px 0', alignItems: 'center' }}>
          {s.status === 'reported' && <TealBtn onClick={() => run(() => repository.releaseImaging(requestId), 'Released to the doctor.')} disabled={busy || blocked}>Release to the doctor</TealBtn>}
          {blocked && <span style={muted}>Another member of imaging must release a report you entered.</span>}
          {s.status === 'reported' && <GhostBtn onClick={startEdit} disabled={busy}>Change report</GhostBtn>}
          {s.status === 'completed' && <GhostBtn onClick={startEdit} disabled={busy}>Amend</GhostBtn>}
          {s.status === 'reported' && <GhostBtn onClick={() => { setForm((f) => ({ ...f, reason: '' })); setMode('cancel') }} disabled={busy}>Cannot be done</GhostBtn>}
        </div>
      )}
      <div style={{ marginTop: 12 }}>
        <PatientThread patientId={d.patient?.encounter_id} businessId={businessId} senderName={staffName} senderRole='Radiographer' department='Imaging' toast={toast} />
      </div>
    </div>
  )
}

export function ReportView({ report }) {
  const href = safeReportHref(report.url)
  return (
    <Card style={{ padding: '12px 16px', display: 'grid', gap: 6, border: `1px solid ${border}` }}>
      {report.technique && <div style={{ fontSize: 13 }}><strong>Technique:</strong> {report.technique}</div>}
      <div style={{ fontSize: 13, whiteSpace: 'pre-wrap' }}><strong>Findings:</strong> {report.findings}</div>
      {report.impression && <div style={{ fontSize: 13 }}><strong>Impression:</strong> {report.impression}</div>}
      {href && <a href={href} target='_blank' rel='noopener noreferrer' style={{ color: theme.tealDeep, fontWeight: 700, fontSize: 13 }}>View images or report</a>}
    </Card>
  )
}
