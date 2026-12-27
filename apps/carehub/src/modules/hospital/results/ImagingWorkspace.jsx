import { useState } from 'react'
import { ArrowLeft, Scan, RefreshCw } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Inp, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState, useToast, Toast } from '../../../components/ui'
import { hospitalRepository } from '../repositories'
import { hospitalErrorMessage, reportUrlProblem, safeReportHref } from '../services'
import { scanFrom } from '../services/results'
import { RADIOLOGY_VIEWS, radiologyWorklist, EXAM_STATUS_LABEL, EXAM_STEPS, EXAM_STEPS_DETAILED, examStage, examStepLabel, examActions, imagingLifecycleFrom, instantFromLocal,
  studyUidProblem, shortTime } from '../services/radiology'
import { useLoad, Tabs, sectionTitle, muted, grid } from '../nursing/shared'
import PatientThread from './PatientThread'
import { ReportDocuments } from './ReportDocuments'
import { diagnosticsRepository } from '../../diagnostics/repository'
import { filterScans, referralText, BILLING_LABEL, BILLING_TONE } from '../../diagnostics/service'
import BookingMachine from '../../diagnostics/BookingMachine'
import DiagnosticFiles from '../../diagnostics/DiagnosticFiles'
import ReferralStatus from '../../diagnostics/ReferralStatus'

// Radiology (carehub_20270217): the worklist by step, and per examination: scheduling, performance, the report draft,
// submission for verification, verification (which releases to the doctor and issues the report document), return
// for changes, amendment after release, "cannot be done", the link to the images, the documents and the trail.
// The database decides every step (who, when, the hospital's workflow); the screen offers what it allows.
// docs/architecture/Hospital-Radiology-and-Reports.md

const { navy, border } = theme

export default function ImagingWorkspace({ businessId, staffName, repository = hospitalRepository, diagnostics = diagnosticsRepository }) {
  const toast = useToast()
  const [text, setText] = useState('')
  const show = (m, o) => toast.show(m, o)
  const [view, setView] = useState('book')
  const [openId, setOpenId] = useState(null)
  const list = useLoad(() => repository.imagingWorklist(businessId), businessId, { label: 'Radiology', enabled: !!businessId })
  // References, referrals, machines and payment (carehub_20270437); null before it, and the worklist is as it was.
  const extras = useLoad(() => diagnostics.imagingExtras(businessId), businessId, { label: 'Radiology', enabled: !!businessId })
  const rows = filterScans(radiologyWorklist(list.data, view), extras.data || {}, text)
  const reload = () => { list.reload(); extras.reload() }
  const counts = Object.fromEntries(RADIOLOGY_VIEWS.map((v) => [v.key, radiologyWorklist(list.data, v.key).length]))
  const current = RADIOLOGY_VIEWS.find((v) => v.key === view)

  if (openId) {
    return (
      <>
        <ExamView requestId={openId} repository={repository} businessId={businessId} staffName={staffName} toast={show} onBack={() => { setOpenId(null); reload() }}
          diagnostics={diagnostics} extra={extras.data ? extras.data[openId] || {} : null} onChanged={extras.reload} />
        <Toast msg={toast.msg} type={toast.type} />
      </>
    )
  }
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 900, color: navy, margin: 0 }}>Imaging / Radiology</h1>
          <div style={muted}>Examinations ordered by doctors · signed in as <strong>{staffName}</strong></div>
        </div>
        <GhostBtn onClick={reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
      </div>
      <Tabs tabs={RADIOLOGY_VIEWS.map((v) => ({ ...v, count: counts[v.key] }))} value={view} onChange={setView} label='Radiology worklist' idPrefix='rad' />
      <Inp id='rad-q' label='Search this list' value={text} onChange={setText} placeholder='Name, visit, scan, reference or machine' style={{ marginBottom: 12, maxWidth: 420 }} />
      <div role='tabpanel' id='rad-panel' aria-labelledby={`rad-tab-${view}`}>
        {list.status === 'loading' && <Loading />}
        {list.status === 'error' && <ErrorState message={list.error} onRetry={list.reload} />}
        {list.status === 'ready' && rows.length === 0 && <Empty icon={<Scan size={40} />} message={text.trim() ? 'No examination in this list matches your search.' : current.empty} cause={text.trim() ? 'filtered' : 'none'} />}
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
          {rows.map((r) => (
            <li key={r.id}>
              <Card style={{ padding: '14px 16px', display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <div>
                  <div style={{ fontWeight: 800, color: navy }}>{r.patientName} <span style={muted}>{r.regNo}</span></div>
                  <div style={{ fontSize: 13, color: navy }}>{r.name}{r.modality ? ` · ${r.modality}` : ''}{r.accessionNo ? ` · ${r.accessionNo}` : ''}</div>
                  <div style={muted}>
                    Requested by {r.requestedBy || 'a doctor'} · {shortTime(r.createdAt)}
                    {r.scheduledFor ? ` · booked ${shortTime(r.scheduledFor)}${r.scheduledLocation ? `, ${r.scheduledLocation}` : ''}` : ''}
                    {r.extra.equipment ? ` · ${r.extra.equipment}` : ''}{r.extra.staff_name ? ` · with ${r.extra.staff_name}` : ''}
                    {r.draftBy ? ` · draft by ${r.draftBy}` : ''}
                    {r.extra.reference ? ` · ${r.extra.reference}` : ''}
                  </div>
                  {referralText(r.extra) && <div style={muted}>Referred by {referralText(r.extra)}</div>}
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  {BILLING_LABEL[r.extra.billing] && <Pill label={BILLING_LABEL[r.extra.billing]} type={BILLING_TONE[r.extra.billing]} />}
                  {r.priority === 'urgent' && <Pill label='Urgent' type='red' />}
                  {r.pendingAmendment && <Pill label='Amendment' type='purple' />}
                  <Pill label={examStage(r.examStatus, r.extra).label} type={examStage(r.examStatus, r.extra).tone} />
                  <TealBtn onClick={() => setOpenId(r.id)} aria-label={`Open the examination for ${r.patientName}`}>Open</TealBtn>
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

const EMPTY_FORM = { machine: '', staff: '', minutes: '', when: '', room: '', note: '', technique: '', findings: '', impression: '', url: '', reason: '', verifyNote: '', returnReason: '',
  cancelReason: '', uid: '', viewer: '' }

function ExamView({ requestId, repository, businessId, staffName, toast, onBack, diagnostics, extra = null, onChanged }) {
  const load = useLoad(() => repository.imagingDetail(requestId), requestId, { label: 'Radiology' })
  const [mode, setMode] = useState(null) // 'schedule' | 'report' | 'cancel' | 'study'
  const [form, setForm] = useState(EMPTY_FORM)
  const [busy, setBusy] = useState(false)
  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const d = load.data || {}
  const exam = scanFrom(d.scan)
  const lifecycle = imagingLifecycleFrom(d.lifecycle)
  const draft = d.draft || null
  const can = examActions({ exam, lifecycle, canVerify: !!d.can_verify, me: d.me, hasDraft: !!draft })
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const detailed = !!extra && 'arrived_at' in extra // carehub_20270438
  const stage = examStage(exam.examStatus, extra)
  const examSteps = detailed ? EXAM_STEPS_DETAILED : EXAM_STEPS
  const stepIndex = examSteps.indexOf(stage.key) // -1 when cancelled
  const submitted = exam.examStatus === 'verification' ? exam.latest : null

  async function run(fn, done, after = null) {
    setBusy(true)
    try { await fn(); toast(done); setMode(after); await load.reload(); onChanged?.() } catch (e) {
      console.error('[Radiology] change failed', e)
      toast(hospitalErrorMessage(e, 'Could not save. Nothing was changed; please try again.'), { type: 'error' })
    }
    setBusy(false)
  }
  function openEditor() {
    const from = draft || (exam.examStatus === 'released' ? exam.latest : null) || {}
    setForm((f) => ({ ...f, technique: from.technique || '', findings: from.findings || '', impression: from.impression || '', url: from.report_url || from.url || '',
      reason: draft?.reason || '' }))
    setMode('report')
  }
  function schedule() {
    const at = instantFromLocal(form.when)
    if (!at) { toast('Choose the date and time of the booking.', { type: 'warning' }); return }
    run(() => repository.scheduleImaging({ requestId, scheduledFor: at, location: form.room.trim() || null, note: form.note.trim() || null,
      ...(extra ? { equipmentId: form.machine || null, minutes: Number(form.minutes) || extra.default_minutes || 30, staffId: form.staff || null } : {}) }),
      exam.examStatus === 'scheduled' ? 'Rebooked.' : 'Booked.')
  }
  const draftArgs = () => ({ requestId, technique: form.technique.trim() || null, findings: form.findings.trim() || null, impression: form.impression.trim() || null,
    reason: form.reason.trim() || null, reportUrl: form.url.trim() || null })
  function saveDraft(thenSubmit) {
    const urlProblem = reportUrlProblem(form.url)
    if (urlProblem) { toast(urlProblem, { type: 'warning' }); return }
    if (thenSubmit && (!form.findings.trim() || !form.impression.trim())) { toast('Enter the findings and the impression.', { type: 'warning' }); return }
    if (thenSubmit && can.amend && !form.reason.trim()) { toast('Enter the reason for amending the released report.', { type: 'warning' }); return }
    run(async () => {
      await repository.saveImagingDraft(draftArgs())
      if (thenSubmit) await repository.submitImagingReport(requestId)
    }, thenSubmit ? 'Submitted for verification.' : 'Draft saved.', thenSubmit ? null : 'report')
  }
  function attachStudy() {
    const p = studyUidProblem(form.uid) || reportUrlProblem(form.viewer)
    if (p) { toast(p, { type: 'warning' }); return }
    if (!form.uid.trim() && !form.viewer.trim()) { toast('Enter the study UID or the viewer link.', { type: 'warning' }); return }
    run(() => repository.attachImagingStudy({ requestId, studyUid: form.uid.trim() || null, viewerUrl: form.viewer.trim() || null }), 'Images linked.')
  }
  const viewer = safeReportHref(exam.viewerUrl)

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14, flexWrap: 'wrap' }}>
        <GhostBtn onClick={onBack} aria-label='Back to the worklist'><ArrowLeft size={16} aria-hidden='true' /></GhostBtn>
        <div style={{ flex: 1, minWidth: 200 }}>
          <h1 style={{ fontSize: 18, fontWeight: 900, color: navy, margin: 0 }}>{d.patient?.full_name || 'Patient'} <span style={muted}>{d.patient?.reg_no}</span></h1>
          <div style={muted}>{exam.name}{exam.modality ? ` · ${exam.modality}` : ''}{exam.accessionNo ? ` · accession ${exam.accessionNo}` : ''}</div>
        </div>
        {exam.priority === 'urgent' && <Pill label='Urgent' type='red' />}
        <Pill label={stage.label} type={stage.tone} />
      </div>

      {stepIndex >= 0 && (
        <ol aria-label='Examination progress' style={{ display: 'flex', flexWrap: 'wrap', gap: 6, listStyle: 'none', padding: 0, margin: '0 0 12px' }}>
          {examSteps.map((s, i) => (
            <li key={s} aria-current={i === stepIndex ? 'step' : undefined}
              style={{ fontSize: 12, padding: '4px 10px', borderRadius: 999, border: `1px solid ${i <= stepIndex ? theme.tealDeep : border}`,
                background: i === stepIndex ? theme.tealMist : 'white', color: i <= stepIndex ? theme.tealDeep : theme.gray500, fontWeight: i === stepIndex ? 800 : 600 }}>
              {examStepLabel(s)}
            </li>
          ))}
        </ol>
      )}

      <Card style={{ padding: '12px 16px', marginBottom: 12, display: 'grid', gap: 4 }}>
        <div style={{ fontSize: 13 }}><strong>Indication:</strong> {exam.clinicalInfo || <span style={muted}>none given</span>}</div>
        <div style={{ fontSize: 13 }}><strong>Body region:</strong> {exam.bodyRegion || '—'} · <strong>Requested by:</strong> {exam.requestedBy || 'a doctor'}{exam.requestingDepartment ? ` (${exam.requestingDepartment})` : ''} · {shortTime(exam.createdAt)}</div>
        {exam.preparation && <div style={{ fontSize: 13 }}><strong>Preparation:</strong> {exam.preparation}</div>}
        {exam.scheduledFor && <div style={{ fontSize: 13 }}><strong>Booked:</strong> {shortTime(exam.scheduledFor)}{exam.scheduledLocation ? ` · ${exam.scheduledLocation}` : ''}{exam.scheduleNote ? ` · ${exam.scheduleNote}` : ''}</div>}
        {extra?.equipment && <div style={{ fontSize: 13 }}><strong>Machine:</strong> {extra.equipment}{extra.duration_minutes ? ` · ${extra.duration_minutes} minutes` : ''}</div>}
        {extra?.staff_name && <div style={{ fontSize: 13 }}><strong>With:</strong> {extra.staff_name}</div>}
        {extra?.arrived_at && <div style={{ fontSize: 13 }}><strong>Arrived:</strong> {shortTime(extra.arrived_at)}{extra.started_at ? ` · started ${shortTime(extra.started_at)} by ${extra.started_by}` : ''}</div>}
        {exam.performedAt && <div style={{ fontSize: 13 }}><strong>Performed:</strong> {shortTime(exam.performedAt)} by {exam.performedBy || 'imaging'}</div>}
        {(viewer || exam.studyUid) && <div style={{ fontSize: 13 }}><strong>Images:</strong> {viewer ? <a href={viewer} target='_blank' rel='noopener noreferrer' style={{ color: theme.tealDeep, fontWeight: 700 }}>Open the viewer</a> : null}{exam.studyUid ? <span style={muted}> · study {exam.studyUid}</span> : null}</div>}
        {!exam.catalogued && <div style={muted}>This scan is not in the hospital's catalogue.</div>}
        {exam.examStatus === 'cancelled' && <div style={muted}>Not done: {exam.cancelReason} ({exam.cancelledBy})</div>}
        <div style={muted}>
          {lifecycle.requireScheduling ? 'This hospital books every examination before it is performed. ' : ''}
          {lifecycle.verifierMustDiffer ? 'A report is verified by an imaging member other than the person who wrote it.' : 'The person who writes a report may verify it.'}
          {lifecycle.verifierRoles.length ? ` Verified by: ${lifecycle.verifierRoles.join(', ')}.` : ''}
        </div>
      </Card>

      {extra && <ReferralStatus extra={extra} toast={toast} repository={diagnostics} onChanged={onChanged} />}

      {exam.version > 0 && exam.examStatus !== 'released' && exam.latest && exam.examStatus !== 'verification' && (
        <div style={{ ...muted, marginBottom: 6 }}>An amendment is in progress; the doctor still sees the released report below until the amendment is verified.</div>
      )}
      {exam.latest && mode !== 'report' && (
        <div style={{ marginBottom: 8 }}>
          <div style={{ ...sectionTitle, fontSize: 14, marginBottom: 4 }}>{submitted ? 'Report waiting for verification' : exam.version > 0 ? 'Released report' : 'Latest report'}</div>
          <ReportView report={exam.latest} />
          <div style={{ ...muted, marginTop: 4 }}>
            Reported by {exam.latest.by}{exam.latest.role ? ` (${exam.latest.role})` : ''}{exam.latest.reason ? ` · ${exam.latest.reason}` : ''}
            {exam.examStatus === 'released' ? ` · verified by ${exam.verifiedBy || exam.releasedBy}` : ''}
          </div>
        </div>
      )}
      {exam.earlier.length > 0 && (
        <details style={{ margin: '6px 0' }}>
          <summary style={{ fontSize: 12, color: theme.gray500, cursor: 'pointer' }}>Earlier report entries ({exam.earlier.length})</summary>
          {exam.earlier.map((r) => <div key={r.entryNo} style={{ marginTop: 6 }}><ReportView report={r} /><div style={muted}>Entry {r.entryNo} by {r.by}{r.reason ? ` · ${r.reason}` : ''}</div></div>)}
        </details>
      )}
      {draft && mode !== 'report' && (
        <Card style={{ padding: '10px 14px', marginBottom: 8, border: `1px dashed ${border}` }}>
          <div style={{ fontWeight: 700, color: navy, fontSize: 13 }}>Draft by {draft.author_name || 'imaging'} · saved {shortTime(draft.updated_at)}</div>
          <div style={{ ...muted, whiteSpace: 'pre-wrap' }}>{(draft.findings || '').slice(0, 300)}{(draft.findings || '').length > 300 ? '…' : ''}</div>
        </Card>
      )}

      {mode === 'schedule' && (
        <Card style={{ padding: '14px 16px', display: 'grid', gap: 10, marginBottom: 10 }} aria-busy={busy}>
          <div style={sectionTitle}>{exam.examStatus === 'scheduled' ? 'Rebook the examination' : 'Book the examination'}</div>
          <div style={grid(180)}>
            <Inp id='rx-when' type='datetime-local' label='Date and time *' value={form.when} onChange={set('when')} />
            <Inp id='rx-room' label={extra ? 'Room' : 'Room or machine'} value={form.room} onChange={set('room')} />
          </div>
          {extra && <BookingMachine businessId={businessId} requestId={requestId} extra={extra} day={form.when.slice(0, 10)} equipmentId={form.machine} minutes={form.minutes} onEquipment={set('machine')} onMinutes={set('minutes')} staffId={form.staff} onStaff={set('staff')} repository={diagnostics} />}
          <Inp id='rx-note' label='Note for the patient (preparation, arrival)' value={form.note} onChange={set('note')} />
          <div style={{ display: 'flex', gap: 8 }}><TealBtn onClick={schedule} disabled={busy}>Save booking</TealBtn><GhostBtn onClick={() => setMode(null)} disabled={busy}>Back</GhostBtn></div>
        </Card>
      )}

      {mode === 'report' && (
        <Card style={{ padding: '14px 16px', display: 'grid', gap: 10, marginBottom: 10 }} aria-busy={busy}>
          <div style={sectionTitle}>{can.amend ? 'Amend the released report' : 'Report'}</div>
          <Inp id='rx-technique' label='Technique' value={form.technique} onChange={set('technique')} />
          <Textarea id='rx-findings' label='Findings *' value={form.findings} onChange={set('findings')} rows={6} />
          <Textarea id='rx-impression' label='Impression *' value={form.impression} onChange={set('impression')} rows={3} />
          <Inp id='rx-url' label='Link to the report or images (optional)' value={form.url} onChange={set('url')} error={reportUrlProblem(form.url) || undefined} helperText='Only secure (https://) links are accepted.' />
          {can.amend && <Inp id='rx-reason' label='Reason for the amendment *' value={form.reason} onChange={set('reason')} />}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <GhostBtn onClick={() => saveDraft(false)} disabled={busy}>Save draft</GhostBtn>
            <TealBtn onClick={() => saveDraft(true)} disabled={busy}>{busy ? 'Saving…' : 'Submit for verification'}</TealBtn>
            <GhostBtn onClick={() => setMode(null)} disabled={busy}>Close</GhostBtn>
          </div>
          <div style={muted}>A draft is seen only by imaging. Submitting makes you the reporting professional; the report reaches the doctor once verified.</div>
        </Card>
      )}

      {exam.examStatus === 'verification' && mode === null && (
        <Card style={{ padding: '14px 16px', display: 'grid', gap: 8, marginBottom: 10 }} aria-busy={busy}>
          <div style={sectionTitle}>Verification</div>
          {can.verifyBlocked && <div role='note' style={muted}>{can.verifyBlocked}</div>}
          {can.verify && (
            <>
              <Inp id='rx-vnote' label='Verification note (optional)' value={form.verifyNote} onChange={set('verifyNote')} />
              <div><TealBtn onClick={() => run(() => repository.verifyImagingReport({ requestId, note: form.verifyNote.trim() || null }), 'Verified and released to the doctor.')} disabled={busy}>Verify and release</TealBtn></div>
            </>
          )}
          {can.returnToDraft && (
            <div style={{ display: 'grid', gap: 6 }}>
              <Inp id='rx-return' label='What needs to change (to return it)' value={form.returnReason} onChange={set('returnReason')} />
              <div><GhostBtn onClick={() => (form.returnReason.trim() ? run(() => repository.returnImagingReport({ requestId, reason: form.returnReason.trim() }), 'Returned to the reporter.') : toast('Say what needs to change.', { type: 'warning' }))} disabled={busy}>Return for changes</GhostBtn></div>
            </div>
          )}
        </Card>
      )}

      {mode === 'cancel' && (
        <Card style={{ padding: '14px 16px', display: 'grid', gap: 8, marginBottom: 10 }} aria-busy={busy}>
          <Inp id='rx-cancel' label='Why this examination cannot be done *' value={form.cancelReason} onChange={set('cancelReason')} />
          <div style={{ display: 'flex', gap: 8 }}>
            <TealBtn onClick={() => (form.cancelReason.trim() ? run(() => repository.cancelImaging({ requestId, reason: form.cancelReason.trim() }), 'Recorded as not done; the doctor can see why.') : toast('Enter why this examination cannot be done.', { type: 'warning' }))} disabled={busy}>Record as not done</TealBtn>
            <GhostBtn onClick={() => setMode(null)} disabled={busy}>Back</GhostBtn>
          </div>
        </Card>
      )}

      {mode === 'study' && (
        <Card style={{ padding: '14px 16px', display: 'grid', gap: 8, marginBottom: 10 }} aria-busy={busy}>
          <div style={sectionTitle}>Link the images</div>
          <div style={grid(220)}>
            <Inp id='rx-uid' label='DICOM Study Instance UID' value={form.uid} onChange={set('uid')} error={studyUidProblem(form.uid) || undefined} />
            <Inp id='rx-viewer' label='Viewer link (https://)' value={form.viewer} onChange={set('viewer')} error={reportUrlProblem(form.viewer) || undefined} />
          </div>
          <div style={{ display: 'flex', gap: 8 }}><TealBtn onClick={attachStudy} disabled={busy}>Save link</TealBtn><GhostBtn onClick={() => setMode(null)} disabled={busy}>Back</GhostBtn></div>
        </Card>
      )}

      {mode === null && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '10px 0', alignItems: 'center' }}>
          {can.schedule && <GhostBtn onClick={() => { setForm((f) => ({ ...f, machine: extra?.equipment_id || '', staff: extra?.staff_id || '', minutes: String(extra?.duration_minutes || extra?.default_minutes || '') })); setMode('schedule') }} disabled={busy}>{exam.examStatus === 'scheduled' ? 'Rebook' : 'Book'}</GhostBtn>}
          {detailed && can.schedule && !extra.arrived_at && <GhostBtn onClick={() => run(() => diagnostics.imagingProgress(requestId, 'arrived'), 'Arrival recorded.')} disabled={busy}>Patient arrived</GhostBtn>}
          {detailed && can.perform && !extra.started_at && <GhostBtn onClick={() => run(() => diagnostics.imagingProgress(requestId, 'started'), 'Examination started.')} disabled={busy}>Start examination</GhostBtn>}
          {can.perform && <TealBtn onClick={() => run(() => repository.performImaging({ requestId }), 'Recorded as performed. Write the report next.')} disabled={busy}>Performed now</TealBtn>}
          {can.performNeedsSchedule && <span style={muted}>Book this examination before recording it as performed.</span>}
          {can.write && exam.examStatus !== 'released' && <TealBtn onClick={openEditor} disabled={busy}>{draft ? 'Continue the report' : 'Write the report'}</TealBtn>}
          {exam.examStatus === 'released' && <GhostBtn onClick={openEditor} disabled={busy}>Amend</GhostBtn>}
          {can.attachStudy && <GhostBtn onClick={() => setMode('study')} disabled={busy}>Link images</GhostBtn>}
          {can.cancel && <GhostBtn onClick={() => setMode('cancel')} disabled={busy}>Cannot be done</GhostBtn>}
        </div>
      )}

      {extra && <DiagnosticFiles subjectId={requestId} canAdd={can.attachStudy} toast={toast} repository={diagnostics} />}
      <div style={{ margin: '10px 0' }}>
        <ReportDocuments docs={d.documents || []} repository={repository} toast={toast}
          canIssue={exam.version > 0 && !(d.documents || []).some((x) => Number(x.subject_version) === exam.version)}
          onIssue={async () => { await repository.issueReport({ subjectType: 'imaging_request', subjectId: requestId }); await load.reload() }} />
      </div>

      {(d.events || []).length > 0 && (
        <details style={{ margin: '6px 0' }}>
          <summary style={{ fontSize: 12, color: theme.gray500, cursor: 'pointer' }}>Examination trail ({d.events.length})</summary>
          <ol style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {d.events.map((e, i) => (
              <li key={i} style={{ fontSize: 12, color: navy }}>
                {shortTime(e.at)} · {e.event === 'status' ? `${EXAM_STATUS_LABEL[e.from] || 'New'} → ${EXAM_STATUS_LABEL[e.to] || e.to}` : e.event.replace(/_/g, ' ')}
                {e.note ? `: ${e.note}` : ''}{e.by ? ` (${e.by})` : ''}
              </li>
            ))}
          </ol>
        </details>
      )}
      <div style={{ marginTop: 12 }}>
        <PatientThread patientId={d.patient?.encounter_id} businessId={businessId} senderName={staffName} senderRole='Radiology' department='Imaging' toast={toast} />
      </div>
    </div>
  )
}

/** A report entry: technique, findings, impression and any link. */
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
