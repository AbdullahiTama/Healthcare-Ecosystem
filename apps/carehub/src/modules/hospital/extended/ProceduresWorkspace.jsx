import { useState } from 'react'
import { Syringe, RefreshCw } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Input, Select, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState, useToast, Toast } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { shortTime, instantFromLocal } from '../services/radiology'
import {
  URGENCY, URGENCY_TONE, label, PROCEDURE_STATUS_LABEL, PROCEDURE_STATUS_TONE, PROCEDURE_EVENT_LABEL, CONSENT_BY, CONSENT_METHOD,
  procedureActions, PROCEDURE_ACTION_LABEL, procedureRequestProblem, scheduleProblem, checklistProblem,
} from '../services/extended'
import { useLoad, Tabs, sectionTitle, muted, grid } from '../nursing/shared'
import { hospitalRepository } from '../repositories'
import PatientPicker from '../care/PatientPicker'

// Procedures (carehub_20270220): request, scheduling (no double booking of the performer or the room), the
// pre-procedure assessment (with the hospital's own checklist, if it has approved one), consent, start, the signed
// procedure note and post-procedure observations. No clinical protocol is built in. Reception schedules and sees the
// list without clinical content; the database decides every step again.
// docs/architecture/Hospital-Extended-Services.md

const VIEWS = [{ key: 'open', label: 'Open' }, { key: 'completed', label: 'Completed' }, { key: 'cancelled', label: 'Cancelled' }]

export default function ProceduresWorkspace({ businessId, modules = [], repository = hospitalRepository }) {
  const [view, setView] = useState('open')
  const [open, setOpen] = useState(null)
  const [form, setForm] = useState(null)
  const toast = useToast()
  const notify = (m, o) => toast.show(m, o)
  const list = useLoad(() => repository.procedures({ businessId, filter: { status: view } }), `${businessId}:${view}`, { label: 'Procedures', enabled: !!businessId && !open })
  if (!modules.some((m) => ['reception', 'triage', 'doctor'].includes(m))) return <Empty message='Procedures is for reception, nursing and doctors of a hospital with procedures on.' />
  return (
    <div>
      <h1 style={{ fontSize: 20, fontWeight: 900, color: theme.navy, margin: 0 }}>Procedures</h1>
      <div style={muted}>Requests, scheduling, assessment, consent, procedure notes and observations.</div>
      {open ? (
        <ProcedureDetail procedureId={open} modules={modules} businessId={businessId} repository={repository} notify={notify} onBack={() => { setOpen(null); list.reload() }} />
      ) : (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Tabs tabs={VIEWS} value={view} onChange={setView} label='Which procedures' idPrefix='proc' />
            <div style={{ display: 'flex', gap: 8 }}>
              <GhostBtn onClick={list.reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
              {modules.includes('doctor') && !form && <TealBtn onClick={() => setForm({ patient: null, name: '', code: '', indication: '', urgency: 'routine' })}>Request a procedure</TealBtn>}
            </div>
          </div>
          {form && <RequestForm form={form} setForm={setForm} businessId={businessId} repository={repository}
            onDone={(p) => { setForm(null); notify('Procedure requested.'); setOpen(p.id) }} />}
          <div role='tabpanel' id='proc-panel' aria-labelledby={`proc-tab-${view}`}>
            {list.status === 'loading' && <Loading />}
            {list.status === 'error' && <ErrorState message={list.error} onRetry={list.reload} />}
            {list.status === 'ready' && (list.data || []).length === 0 && <Empty icon={<Syringe size={40} />} message='No procedures here.' />}
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
              {(list.data || []).map((p) => (
                <li key={p.id}>
                  <button type='button' onClick={() => setOpen(p.id)} style={{ width: '100%', textAlign: 'left', minHeight: 44, padding: '10px 12px', borderRadius: 10,
                    border: `1px solid ${theme.border}`, background: 'white', cursor: 'pointer', fontFamily: theme.fontFamily, color: theme.navy }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <strong>{p.name} · {p.patient_name}</strong>
                      <span style={{ display: 'flex', gap: 6 }}>
                        {p.urgency !== 'routine' && <Pill label={label(URGENCY, p.urgency)} type={URGENCY_TONE[p.urgency]} />}
                        <Pill label={PROCEDURE_STATUS_LABEL[p.status] || p.status} type={PROCEDURE_STATUS_TONE[p.status] || 'gray'} />
                      </span>
                    </div>
                    <div style={muted}>{p.scheduled_start ? `${shortTime(p.scheduled_start)} · ${p.duration_minutes} min` : 'Not scheduled'}{p.unit ? ` · ${p.unit}` : ''}{p.performer_name ? ` · ${p.performer_name}` : ''} · {p.reg_no}</div>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
      <Toast msg={toast.msg} type={toast.type} />
    </div>
  )
}

function RequestForm({ form, setForm, businessId, repository, onDone }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k) => (v) => setForm({ ...form, [k]: v })
  async function submit(e) {
    e.preventDefault()
    const problem = procedureRequestProblem(form)
    if (problem) { setError(problem); return }
    setBusy(true)
    setError('')
    try {
      onDone(await repository.requestProcedure({ patientId: form.patient.patientId, details: { name: form.name, code: form.code || null, indication: form.indication, urgency: form.urgency } }))
    } catch (err) {
      console.error('[Procedures] request failed', err)
      setError(hospitalErrorMessage(err, 'Could not request the procedure. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: 16 }}>
      <form onSubmit={submit} aria-label='Request a procedure' style={{ display: 'grid', gap: 10 }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>Request a procedure</h2>
        <PatientPicker businessId={businessId} repository={repository} needVisit onPick={set('patient')} idPrefix='proc-pp' />
        <div style={grid(180)}>
          <Input id='proc-name' label='Procedure' value={form.name} onChange={set('name')} />
          <Input id='proc-code' label='Code (optional)' value={form.code} onChange={set('code')} />
          <Select id='proc-urgency' label='Urgency' value={form.urgency} onChange={set('urgency')} options={URGENCY} />
        </div>
        <Textarea id='proc-indication' label='Indication' value={form.indication} onChange={set('indication')} rows={2} />
        {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <TealBtn type='submit' disabled={busy}>Request</TealBtn>
          <GhostBtn onClick={() => setForm(null)}>Cancel</GhostBtn>
        </div>
      </form>
    </Card>
  )
}

function ProcedureDetail({ procedureId, modules, businessId, repository, notify, onBack }) {
  const proc = useLoad(() => repository.procedure(procedureId), procedureId, { label: 'Procedure' })
  const [panel, setPanel] = useState('')
  const p = proc.data
  const actions = procedureActions(p, { modules })
  const clinical = modules.includes('triage') || modules.includes('doctor')
  const done = (m) => { setPanel(''); notify(m); proc.reload() }
  return (
    <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
      <div><GhostBtn onClick={onBack}>← All procedures</GhostBtn></div>
      {proc.status === 'loading' && <Loading />}
      {proc.status === 'error' && <ErrorState message={proc.error} onRetry={proc.reload} />}
      {p && (
        <>
          <Card style={{ padding: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <h2 style={{ ...sectionTitle, margin: 0 }}>{p.name}{p.code ? ` (${p.code})` : ''} · {p.patient_name}</h2>
              <Pill label={PROCEDURE_STATUS_LABEL[p.status] || p.status} type={PROCEDURE_STATUS_TONE[p.status] || 'gray'} />
            </div>
            <div style={muted}>{p.reg_no} · requested {shortTime(p.requested_at)} by {p.requested_by_name} · {label(URGENCY, p.urgency)}</div>
            <div style={{ fontSize: 13, color: theme.navy, marginTop: 6 }}>
              {p.scheduled_start ? `Scheduled ${shortTime(p.scheduled_start)} for ${p.duration_minutes} min` : 'Not scheduled'}{p.unit ? ` · ${p.unit}` : ''}{p.performer_name ? ` · ${p.performer_name}` : ''}
              {p.reschedule_count > 0 ? ` · moved ${p.reschedule_count} time(s)` : ''}
            </div>
            {clinical && p.indication && <p style={{ fontSize: 13, margin: '6px 0 0' }}><span style={muted}>Indication: </span>{p.indication}</p>}
            {clinical && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                <Pill label={p.fit_to_proceed == null ? 'Not assessed' : p.fit_to_proceed ? 'Fit to proceed' : 'Not fit to proceed'} type={p.fit_to_proceed ? 'green' : p.fit_to_proceed === false ? 'red' : 'gray'} />
                <Pill label={p.consent_in_force ? 'Consent recorded' : p.consent_exception_reason ? 'Started without recorded consent' : 'No consent recorded'} type={p.consent_in_force ? 'green' : 'amber'} />
              </div>
            )}
            {p.cancel_reason && <p style={{ fontSize: 13, margin: '6px 0 0' }}><span style={muted}>Cancelled: </span>{p.cancel_reason}</p>}
            {actions.length > 0 && (
              <div role='group' aria-label='Actions' style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                {actions.map((x) => <GhostBtn key={x} onClick={() => setPanel(panel === x ? '' : x)} aria-pressed={panel === x}>{PROCEDURE_ACTION_LABEL[x]}</GhostBtn>)}
              </div>
            )}
          </Card>
          {panel && <StepForm kind={panel} p={p} businessId={businessId} repository={repository} onDone={done} onCancel={() => setPanel('')} />}
          {clinical && <ClinicalRecord p={p} repository={repository} notify={notify} onChange={proc.reload} canWithdraw={['requested', 'scheduled'].includes(p.status)} />}
          <Card style={{ padding: 16 }}>
            <h2 style={{ ...sectionTitle, margin: 0 }}>Trail</h2>
            <ol style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 13, color: theme.navy }}>
              {(p.events || []).map((e, i) => <li key={i}>{PROCEDURE_EVENT_LABEL[e.event] || e.event} · {shortTime(e.at)} · {e.by}{e.note ? ` · ${e.note}` : ''}</li>)}
            </ol>
          </Card>
        </>
      )}
    </div>
  )
}

function ClinicalRecord({ p, repository, notify, onChange, canWithdraw }) {
  const [withdraw, setWithdraw] = useState(null)
  async function doWithdraw(e) {
    e.preventDefault()
    if (!withdraw.reason.trim()) return
    try {
      await repository.withdrawProcedureConsent({ consentId: withdraw.id, reason: withdraw.reason.trim() })
      setWithdraw(null)
      notify('Consent withdrawal recorded.')
      onChange()
    } catch (err) {
      console.error('[Procedures] withdraw failed', err)
      notify(hospitalErrorMessage(err, 'Could not record it. Try again.'), { type: 'error' })
    }
  }
  return (
    <Card style={{ padding: 16 }}>
      <h2 style={{ ...sectionTitle, margin: 0 }}>Assessment, consent, note and observations</h2>
      {(p.assessments || []).length === 0 && (p.consents || []).length === 0 && !p.note && (p.observations || []).length === 0 && <div style={muted}>Nothing recorded yet.</div>}
      {(p.assessments || []).map((a) => (
        <div key={a.id} style={{ fontSize: 13, marginTop: 6 }}>
          <strong>Assessment</strong> {shortTime(a.at)} · {a.by}: {a.fit_to_proceed ? 'fit to proceed' : 'not fit to proceed'} · {a.summary}
          {Object.keys(a.answers || {}).length > 0 && <span style={muted}> · {Object.entries(a.answers).map(([k, v]) => `${k}: ${v === true ? 'yes' : v === false ? 'no' : v}`).join(', ')}</span>}
        </div>
      ))}
      {(p.consents || []).map((k) => (
        <div key={k.id} style={{ fontSize: 13, marginTop: 6 }}>
          <strong>Consent</strong> {shortTime(k.at)} · {label(CONSENT_BY, k.given_by)}{k.given_by_name ? ` (${k.given_by_name}${k.relationship ? `, ${k.relationship}` : ''})` : ''} · {label(CONSENT_METHOD, k.method)}
          {k.document_ref ? ` · form ${k.document_ref}` : ''} · risks discussed: {k.risks_discussed} · recorded by {k.by}
          {k.withdrawn_at ? <span style={{ color: theme.danger }}> · withdrawn {shortTime(k.withdrawn_at)}: {k.withdrawn_reason}</span>
            : canWithdraw && (withdraw?.id === k.id
              ? <form onSubmit={doWithdraw} aria-label='Record withdrawal' style={{ display: 'flex', gap: 6, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <Input id={`wd-${k.id}`} label='Reason' value={withdraw.reason} onChange={(v) => setWithdraw({ ...withdraw, reason: v })} />
                  <TealBtn type='submit' disabled={!withdraw.reason.trim()}>Record</TealBtn>
                  <GhostBtn onClick={() => setWithdraw(null)}>Cancel</GhostBtn>
                </form>
              : <GhostBtn onClick={() => setWithdraw({ id: k.id, reason: '' })}>Consent withdrawn</GhostBtn>)}
        </div>
      ))}
      {p.consent_exception_reason && <div style={{ fontSize: 13, marginTop: 6, color: theme.warning }}><strong>Started without recorded consent:</strong> {p.consent_exception_reason}</div>}
      {p.note && (
        <div style={{ fontSize: 13, marginTop: 8 }}>
          <strong>{p.note.title}</strong> <span style={muted}>signed {shortTime(p.note.signed_at)} by {p.note.signed_by_name}</span>
          <p style={{ margin: '2px 0 0', whiteSpace: 'pre-wrap' }}>{p.note.body}</p>
          {p.outcome && <p style={{ margin: '2px 0 0' }}><span style={muted}>Outcome: </span>{p.outcome}</p>}
        </div>
      )}
      {(p.observations || []).length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, marginTop: 8 }}>
          <caption style={{ ...muted, textAlign: 'left' }}>Post-procedure observations</caption>
          <thead><tr style={{ textAlign: 'left', color: theme.gray500 }}><th scope='col'>Time</th><th scope='col'>Observation</th><th scope='col'>Value</th><th scope='col'>By</th></tr></thead>
          <tbody>{p.observations.map((o, i) => <tr key={i} style={{ borderTop: `1px solid ${theme.border}` }}><td>{shortTime(o.observed_at)}</td><td>{o.label}</td><td>{o.value}{o.unit ? ` ${o.unit}` : ''}</td><td>{o.by}</td></tr>)}</tbody>
        </table>
      )}
    </Card>
  )
}

const TITLES = {
  schedule: 'Schedule', assess: 'Pre-procedure assessment', consent: 'Record consent', start: 'Start the procedure',
  cancel: 'Cancel the procedure', complete: 'Complete with the procedure note', observe: 'Post-procedure observations',
}

function StepForm({ kind, p, businessId, repository, onDone, onCancel }) {
  const refs = useLoad(async () => ({ units: await repository.procedureUnits(businessId), clinicians: await repository.clinicians(businessId) }), `${businessId}:refs`,
    { label: 'Procedure references', enabled: kind === 'schedule' })
  const toLocal = (iso) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '')
  const [f, setF] = useState({
    startsAt: toLocal(p.scheduled_start), durationMinutes: String(p.duration_minutes || 60), unitId: p.unit_id || '', performerStaffId: p.performer_staff_id || '', reason: '',
    fit: '', summary: '', answers: {}, givenBy: 'patient', givenByName: '', relationship: '', method: 'written', risks: '', documentRef: '',
    exception: '', noteTitle: '', noteBody: '', outcome: '', obs: [{ label: '', value: '', unit: '' }],
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k) => (v) => setF({ ...f, [k]: v })
  const checklist = p.checklist?.items || []

  async function submit(e) {
    e.preventDefault()
    let problem = ''
    if (kind === 'schedule') problem = scheduleProblem(f, { rescheduling: p.status === 'scheduled' })
    if (kind === 'assess') problem = f.fit === '' ? 'Say whether the patient is fit to proceed.' : !f.summary.trim() ? 'Write the assessment.' : checklistProblem(checklist, f.answers)
    if (kind === 'consent') problem = !f.risks.trim() ? 'Record the risks discussed.' : f.givenBy !== 'patient' && !f.givenByName.trim() ? 'Name who gave consent.' : ''
    if (kind === 'start' && !p.consent_in_force && !f.exception.trim()) problem = 'Record consent first, or write why it could not be obtained.'
    if (kind === 'cancel' && !f.reason.trim()) problem = 'Give the reason.'
    if (kind === 'complete' && !f.noteBody.trim()) problem = 'Write the procedure note.'
    if (kind === 'observe' && !f.obs.some((o) => o.label.trim() && o.value.trim())) problem = 'Record at least one observation.'
    if (problem) { setError(problem); return }
    setBusy(true)
    setError('')
    try {
      const id = p.id
      if (kind === 'schedule') {
        await repository.scheduleProcedure({ procedureId: id, details: { starts_at: instantFromLocal(f.startsAt), duration_minutes: Number(f.durationMinutes || 60),
          unit_id: f.unitId || null, performer_staff_id: f.performerStaffId, reason: f.reason || null } })
      }
      if (kind === 'assess') await repository.assessProcedure({ procedureId: id, details: { fit_to_proceed: f.fit === 'yes', summary: f.summary, answers: f.answers } })
      if (kind === 'consent') {
        await repository.recordProcedureConsent({ procedureId: id, details: { given_by: f.givenBy, given_by_name: f.givenByName || null, relationship: f.relationship || null,
          method: f.method, risks_discussed: f.risks, document_ref: f.documentRef || null } })
      }
      if (kind === 'start') await repository.startProcedure({ procedureId: id, consentExceptionReason: p.consent_in_force ? null : f.exception })
      if (kind === 'cancel') await repository.cancelProcedure({ procedureId: id, reason: f.reason })
      if (kind === 'complete') await repository.completeProcedure({ procedureId: id, details: { note_title: f.noteTitle || null, note_body: f.noteBody, outcome: f.outcome || null } })
      if (kind === 'observe') {
        const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'observation'
        await repository.recordProcedureObservations({ procedureId: id, details: { items: f.obs.filter((o) => o.label.trim() && o.value.trim())
          .map((o) => ({ code: slug(o.label), label: o.label.trim(), value: o.value.trim(), unit: o.unit.trim() || null })) } })
      }
      onDone({ schedule: 'Scheduled.', assess: 'Assessment recorded.', consent: 'Consent recorded.', start: 'Procedure started.', cancel: 'Procedure cancelled.',
        complete: 'Procedure completed; the note is signed.', observe: 'Observations recorded.' }[kind])
    } catch (err) {
      console.error(`[Procedures] ${kind} failed`, err)
      setError(hospitalErrorMessage(err, 'Could not save this. Nothing was changed; try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: 16 }}>
      <form onSubmit={submit} aria-label={TITLES[kind]} style={{ display: 'grid', gap: 10 }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>{TITLES[kind]}</h2>
        {kind === 'schedule' && (
          <>
            {refs.status === 'loading' && <Loading />}
            {refs.status === 'error' && <ErrorState message={refs.error} onRetry={refs.reload} />}
            <div style={grid(180)}>
              <Input id='ps-start' label='Date and time' type='datetime-local' value={f.startsAt} onChange={set('startsAt')} />
              <Input id='ps-dur' label='Duration (minutes)' type='number' value={f.durationMinutes} onChange={set('durationMinutes')} />
              <Select id='ps-unit' label='Room or unit' value={f.unitId} onChange={set('unitId')} options={(refs.data?.units || []).map((u) => ({ value: u.id, label: u.name }))} placeholder='Not set' />
              <Select id='ps-perf' label='Performer' value={f.performerStaffId} onChange={set('performerStaffId')} options={(refs.data?.clinicians || []).map((c) => ({ value: c.staff_id, label: c.full_name }))} placeholder='Choose a doctor' />
            </div>
            {p.status === 'scheduled' && <Input id='ps-reason' label='Why is it being moved?' value={f.reason} onChange={set('reason')} />}
          </>
        )}
        {kind === 'assess' && (
          <>
            <Select id='pa-fit' label='Fit to proceed?' value={f.fit} onChange={set('fit')} options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} placeholder='Choose' />
            {checklist.length > 0 && (
              <fieldset style={{ border: `1px solid ${theme.border}`, borderRadius: 8, padding: 10 }}>
                <legend style={{ fontSize: 13, fontWeight: 700, color: theme.navy }}>The hospital&apos;s checklist</legend>
                {checklist.map((it) => it.kind === 'yes_no' ? (
                  <Select key={it.code} id={`pa-q-${it.code}`} label={`${it.label}${it.required ? ' (required)' : ''}`} value={f.answers[it.code] == null ? '' : f.answers[it.code] ? 'yes' : 'no'}
                    onChange={(v) => setF({ ...f, answers: { ...f.answers, [it.code]: v === '' ? undefined : v === 'yes' } })} options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} placeholder='Answer' />
                ) : (
                  <Input key={it.code} id={`pa-q-${it.code}`} label={`${it.label}${it.required ? ' (required)' : ''}`} value={f.answers[it.code] || ''}
                    onChange={(v) => setF({ ...f, answers: { ...f.answers, [it.code]: v || undefined } })} />
                ))}
              </fieldset>
            )}
            <Textarea id='pa-summary' label='Assessment' value={f.summary} onChange={set('summary')} rows={3} />
          </>
        )}
        {kind === 'consent' && (
          <>
            <div style={grid(180)}>
              <Select id='pc-by' label='Given by' value={f.givenBy} onChange={set('givenBy')} options={CONSENT_BY} />
              {f.givenBy !== 'patient' && <Input id='pc-name' label='Name' value={f.givenByName} onChange={set('givenByName')} />}
              {f.givenBy !== 'patient' && <Input id='pc-rel' label='Relationship' value={f.relationship} onChange={set('relationship')} />}
              <Select id='pc-method' label='How' value={f.method} onChange={set('method')} options={CONSENT_METHOD} />
              <Input id='pc-ref' label='Consent form reference (optional)' value={f.documentRef} onChange={set('documentRef')} />
            </div>
            <Textarea id='pc-risks' label='Risks discussed' value={f.risks} onChange={set('risks')} rows={3} />
          </>
        )}
        {kind === 'start' && (p.consent_in_force
          ? <div style={muted}>Consent is recorded and the latest assessment is checked when you start.</div>
          : <Textarea id='pst-exc' label='No consent is recorded. Why could it not be obtained?' value={f.exception} onChange={set('exception')} rows={2} />)}
        {kind === 'cancel' && <Input id='pcx-reason' label='Reason' value={f.reason} onChange={set('reason')} />}
        {kind === 'complete' && (
          <>
            <Input id='pco-title' label='Note title (optional)' value={f.noteTitle} onChange={set('noteTitle')} />
            <Textarea id='pco-body' label='Procedure note' value={f.noteBody} onChange={set('noteBody')} rows={6} />
            <Input id='pco-outcome' label='Outcome (optional)' value={f.outcome} onChange={set('outcome')} />
            <div style={muted}>The note is signed when you complete; it can then be changed only by addendum or correction.</div>
          </>
        )}
        {kind === 'observe' && (
          <>
            {f.obs.map((o, i) => (
              <div key={i} style={grid(140)}>
                <Input id={`po-l-${i}`} label='Observation' value={o.label} onChange={(v) => setF({ ...f, obs: f.obs.map((x, n) => (n === i ? { ...x, label: v } : x)) })} />
                <Input id={`po-v-${i}`} label='Value' value={o.value} onChange={(v) => setF({ ...f, obs: f.obs.map((x, n) => (n === i ? { ...x, value: v } : x)) })} />
                <Input id={`po-u-${i}`} label='Unit (optional)' value={o.unit} onChange={(v) => setF({ ...f, obs: f.obs.map((x, n) => (n === i ? { ...x, unit: v } : x)) })} />
              </div>
            ))}
            <div><GhostBtn onClick={() => setF({ ...f, obs: [...f.obs, { label: '', value: '', unit: '' }] })}>Add an observation</GhostBtn></div>
          </>
        )}
        {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <TealBtn type='submit' disabled={busy}>{TITLES[kind]}</TealBtn>
          <GhostBtn onClick={onCancel}>Close</GhostBtn>
        </div>
      </form>
    </Card>
  )
}
