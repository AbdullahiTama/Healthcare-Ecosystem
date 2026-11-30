import { useState } from 'react'
import { Activity, AlertTriangle, ArrowLeft, Siren, Clock, UserCheck } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, SectionHead, Inp, Sel, Textarea, TealBtn, GhostBtn, Loading, Empty, ErrorState, Pill, useToast, Toast } from '../../../components/ui'
import { hospitalRepository } from '../repositories'
import { hospitalErrorMessage, VISIT_STATUS_LABEL } from '../services'
import { documentRows, NOTE_TYPE_LABEL } from '../services/record'
import {
  clinicalForms, CORE_VITALS, assessmentProblem, assessmentPayload, nursingQueueRows, NURSING_VIEWS, clinicalContext,
  carePlanRows, carePlanItemProblem, carePlanEventProblem, CARE_EVENT_LABEL,
} from '../services/nursing'
import { useLoad, Tabs, Check, sectionTitle, muted, grid, localNow } from './shared'

// The nursing workspace (Hospital Model: nursing/triage, carehub_20270213). The queue of patients waiting for triage
// or under nursing care, most urgent first, with priority, assigned nurse, triage status, reassessment due and
// escalations; for a patient: the triage assessment or reassessment, earlier assessments with their amendments,
// escalation to the doctor, nursing notes and the care plan. Everything is read from and written to the database
// (record_triage_assessment and the other functions); nothing is kept only on screen.
// docs/architecture/Hospital-Nursing-and-Consultation.md

const { navy, gray500, gray600, border, danger, dangerBg, warning, warningBg, tealDeep } = theme

export default function NursingWorkspace({ brand, repository = hospitalRepository }) {
  const businessId = brand?.id
  const toast = useToast()
  const forms = useLoad(async () => clinicalForms(await repository.clinicalForms(businessId)), businessId, { label: 'Nursing' })
  const queue = useLoad(async () => nursingQueueRows(await repository.nursingQueue(businessId)), businessId, { label: 'Nursing' })
  const [view, setView] = useState('waiting')
  const [openId, setOpenId] = useState(null)

  if (!businessId) return <Empty icon={<Activity size={40} />} message='Choose a hospital first.' />
  const rows = queue.data || []
  const open = rows.find((r) => r.id === openId)

  if (open) {
    return (
      <>
        <PatientNursing visit={open} businessId={businessId} forms={forms} repository={repository} toast={toast.show}
          onBack={() => { setOpenId(null); queue.reload() }} onChanged={queue.reload} />
        <Toast msg={toast.msg} type={toast.type} actionLabel={toast.actionLabel} onAction={toast.onAction} />
      </>
    )
  }

  async function take(r) {
    try {
      await repository.assignNurse({ patientId: r.id })
      toast.show(`${r.name} is assigned to you.`)
      await queue.reload()
    } catch (e) {
      console.error('[Nursing] assign failed', e)
      toast.show(hospitalErrorMessage(e, 'Could not assign the patient. Please try again.'), { type: 'error' })
    }
  }

  const current = NURSING_VIEWS.find((v) => v.key === view) || NURSING_VIEWS[0]
  const shown = rows.filter(current.test)
  return (
    <div>
      <SectionHead title='Nursing & Triage' sub='Patients waiting for triage and under nursing care, most urgent first.' />
      {forms.status === 'ready' && !forms.data.configured && (
        <div role='note' style={{ padding: '10px 14px', borderRadius: theme.radius.md, background: warningBg, border: `1px solid ${warning}`, fontSize: '12px', color: navy, marginBottom: '12px' }}>
          This hospital has not set up its triage scale. Default priority levels (Immediate, Urgent, Standard) are offered; an administrator sets the hospital's own scale in Hospital Setup › Clinical forms.
        </div>
      )}
      <Tabs idPrefix='nq' label='Nursing queue views' value={view} onChange={setView}
        tabs={NURSING_VIEWS.map((v) => ({ key: v.key, label: v.label, count: rows.filter(v.test).length }))} />
      <div role='tabpanel' id='nq-panel' aria-labelledby={`nq-tab-${view}`}>
        {queue.status === 'loading' && <Loading text='Loading the nursing queue…' />}
        {queue.status === 'error' && <ErrorState message={queue.error} onRetry={queue.reload} />}
        {queue.status === 'ready' && shown.length === 0 && <Empty icon={<Activity size={40} />} message={view === 'waiting' ? 'No patients waiting for triage.' : 'No patients here right now.'} />}
        {queue.status === 'ready' && shown.length > 0 && (
          <ul aria-label='Patients' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {shown.map((r) => <QueueRow key={r.id} row={r} onOpen={() => setOpenId(r.id)} onTake={() => take(r)} />)}
          </ul>
        )}
      </div>
      <Toast msg={toast.msg} type={toast.type} actionLabel={toast.actionLabel} onAction={toast.onAction} />
    </div>
  )
}

function QueueRow({ row: r, onOpen, onTake }) {
  return (
    <li>
      <Card style={{ padding: '14px 16px', borderLeft: `4px solid ${r.escalations ? danger : r.reassessOverdue ? warning : 'transparent'}` }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: '15px', fontWeight: 800, color: navy }}>
              {r.name} {r.emergency && <Pill label='Emergency' type='red' />}
            </div>
            <div style={muted}>{[r.regNo, r.department, `arrived ${r.arrivedAt}`, VISIT_STATUS_LABEL[r.status] || r.status].filter(Boolean).join(' · ')}</div>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px' }}>
              <Pill label={r.priority ? `Priority: ${r.priority}` : 'Not yet prioritised'} type={r.priorityRank === 1 ? 'red' : r.priority ? 'amber' : 'gray'} />
              <Pill label={r.triageStatusLabel} type={r.triageStatus === 'triaged' ? 'green' : 'blue'} />
              <Pill label={r.nurse ? `Nurse: ${r.nurse}` : 'No nurse assigned'} type='gray' />
              {r.reassessText && <Pill label={r.reassessText} type={r.reassessOverdue ? 'red' : 'gray'} />}
              {r.escalations > 0 && <Pill label={`Escalated (${r.escalationUrgency || 'open'})`} type='red' />}
              {r.reviewsDue > 0 && <Pill label={`${r.reviewsDue} care plan review${r.reviewsDue > 1 ? 's' : ''} due`} type='amber' />}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {r.status === 'at_triage' && !r.nurse && <GhostBtn onClick={onTake} aria-label={`Take ${r.name}`}><UserCheck size={14} aria-hidden='true' /> Take</GhostBtn>}
            <TealBtn onClick={onOpen} aria-label={`Open ${r.name}`}>{r.status === 'at_triage' ? 'Triage' : 'Open'}</TealBtn>
          </div>
        </div>
      </Card>
    </li>
  )
}

function PatientNursing({ visit, businessId, forms, repository, toast, onBack, onChanged }) {
  const summary = useLoad(() => repository.encounterSummary(visit.id), visit.id, { label: 'Nursing' })
  const initial = visit.status === 'at_triage'
  const [tab, setTab] = useState('assess')
  const ctx = clinicalContext(summary.data)
  const changed = async () => { await summary.reload(); await onChanged() }
  const TABS = [
    { key: 'assess', label: initial ? 'Triage assessment' : 'Reassess' },
    { key: 'history', label: 'Assessments', count: ctx.assessments.length },
    { key: 'escalate', label: 'Escalation', count: ctx.escalations.length },
    { key: 'notes', label: 'Nursing notes' },
    { key: 'care', label: 'Care plan', count: ctx.carePlan.length },
  ]
  return (
    <div>
      <GhostBtn onClick={onBack}><ArrowLeft size={14} aria-hidden='true' /> Back to the queue</GhostBtn>
      <Card style={{ padding: '14px 16px', marginTop: '10px' }} aria-label='Patient'>
        <div style={{ fontSize: '18px', fontWeight: 900, color: navy }}>{visit.name} {visit.emergency && <Pill label='Emergency' type='red' />}</div>
        <div style={muted}>{[visit.regNo, visit.department, VISIT_STATUS_LABEL[visit.status], visit.priority && `priority ${visit.priority}`, visit.nurse && `nurse ${visit.nurse}`].filter(Boolean).join(' · ')}</div>
        {summary.status === 'error' && <div role='alert' style={{ fontSize: '12px', color: danger, marginTop: 6 }}>{summary.error} Allergies are not shown: do not assume there are none.</div>}
        {summary.status === 'ready' && (
          <div style={{ marginTop: '8px', fontSize: '13px', fontWeight: 700, color: ctx.allergies.length ? danger : gray500 }}>
            {ctx.allergies.length
              ? <><AlertTriangle size={13} aria-hidden='true' /> Allergies: {ctx.allergies.map((a) => a.substance + (a.detail ? ` (${a.detail})` : '')).join(', ')}</>
              : 'No allergies recorded (record them in Patient Records)'}
          </div>
        )}
      </Card>
      <Tabs idPrefix='pn' label='Nursing record' value={tab} onChange={setTab} tabs={TABS} />
      <div role='tabpanel' id='pn-panel' aria-labelledby={`pn-tab-${tab}`}>
        {tab === 'assess' && (forms.status === 'ready'
          ? <AssessmentForm visit={visit} initial={initial} forms={forms.data} repository={repository} toast={toast} onSaved={async () => { await changed(); setTab('history') }} />
          : forms.status === 'error' ? <ErrorState message={forms.error} onRetry={forms.reload} /> : <Loading text='Loading the triage form…' />)}
        {tab === 'history' && <AssessmentHistory summary={summary} ctx={ctx} repository={repository} toast={toast} onChanged={changed} />}
        {tab === 'escalate' && <EscalationPanel visit={visit} ctx={ctx} summary={summary} repository={repository} toast={toast} onChanged={changed} />}
        {tab === 'notes' && <NursingNotes visit={visit} repository={repository} toast={toast} />}
        {tab === 'care' && <CarePlan visit={visit} businessId={businessId} repository={repository} toast={toast} onChanged={changed} />}
      </div>
    </div>
  )
}

function AssessmentForm({ visit, initial, forms, repository, toast, onSaved }) {
  const [form, setForm] = useState({ assessed_at: localNow(), observations: {}, escalation_urgency: 'urgent' })
  const [saving, setSaving] = useState(false)
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }))
  const level = forms.levels.find((l) => l.code === form.priority_code)

  async function save() {
    const problem = assessmentProblem(form, { initial, forms })
    if (problem) { toast(problem, { type: 'warning' }); return }
    setSaving(true)
    try {
      const result = await repository.recordAssessment({ patientId: visit.id, assessment: assessmentPayload(form, { forms }) })
      toast(initial ? `Triage recorded (${result?.priority_label || level?.label}). The patient is waiting for the doctor.` : 'Reassessment recorded.')
      await onSaved()
    } catch (e) {
      console.error('[Nursing] assessment not saved', e)
      toast(hospitalErrorMessage(e, 'Could not record the assessment. Nothing was saved; please try again.'), { type: 'error' })
    }
    setSaving(false)
  }

  return (
    <Card style={{ padding: '16px 20px', display: 'grid', gap: '14px' }} aria-busy={saving}>
      <div style={sectionTitle}>{initial ? 'Triage assessment' : 'Reassessment'}</div>
      {initial && <Textarea id='ta-concern' label='Presenting concern *' rows={2} value={form.presenting_concern} onChange={(v) => set('presenting_concern', v)} required />}
      <Textarea id='ta-history' label='Relevant history' rows={2} value={form.relevant_history} onChange={(v) => set('relevant_history', v)}
        helperText='Conditions, recent events or medicines that bear on this visit.' />
      <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
        <legend style={{ ...sectionTitle, fontSize: '13px', marginBottom: 8 }}>Vital signs (at least one of the first five, or an observation)</legend>
        <div style={grid(150)}>
          {CORE_VITALS.map((v) => <Inp key={v.key} id={`ta-${v.key}`} label={v.label} value={form[v.key]} onChange={(x) => set(v.key, x)} placeholder={v.placeholder} />)}
        </div>
      </fieldset>
      <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
        <legend style={{ ...sectionTitle, fontSize: '13px', marginBottom: 8 }}>Pain</legend>
        <div style={grid(150)}>
          <Sel id='ta-pain' label='Pain score (0 = none, 10 = worst)' value={form.pain_score} onChange={(v) => set('pain_score', v)}
            options={Array.from({ length: 11 }, (_, i) => ({ value: String(i), label: String(i) }))} placeholder='Not assessed' />
          <Inp id='ta-pain-location' label='Location' value={form.pain_location} onChange={(v) => set('pain_location', v)} />
          <Inp id='ta-pain-character' label='Character' value={form.pain_character} onChange={(v) => set('pain_character', v)} placeholder='e.g. sharp, constant' />
        </div>
      </fieldset>
      {forms.observations.length > 0 && (
        <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
          <legend style={{ ...sectionTitle, fontSize: '13px', marginBottom: 8 }}>Observations (this hospital's list)</legend>
          <div style={grid(150)}>
            {forms.observations.map((o) => (
              <Inp key={o.code} id={`ta-obs-${o.code}`} label={`${o.label}${o.unit ? ` (${o.unit})` : ''}`} value={form.observations[o.code]}
                onChange={(v) => setForm((f) => ({ ...f, observations: { ...f.observations, [o.code]: v } }))}
                helperText={o.kind === 'number' && (o.min != null || o.max != null) ? `${o.min ?? ''} to ${o.max ?? ''}` : undefined} />
            ))}
          </div>
        </fieldset>
      )}
      <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
        <legend style={{ ...sectionTitle, fontSize: '13px', marginBottom: 8 }}>Priority *{forms.configured ? '' : ' (default levels: this hospital has not set its scale)'}</legend>
        <div role='radiogroup' aria-label='Priority' style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {forms.levels.map((l) => (
            <label key={l.code} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '6px 12px', borderRadius: theme.radius.md,
              border: `1px solid ${form.priority_code === l.code ? tealDeep : border}`, background: form.priority_code === l.code ? theme.tealMist : 'white', cursor: 'pointer', fontSize: 13, color: navy }}>
              <input type='radio' name='priority' value={l.code} checked={form.priority_code === l.code}
                onChange={() => setForm((f) => ({ ...f, priority_code: l.code, reassess_in_minutes: l.reassessMinutes != null ? String(l.reassessMinutes) : f.reassess_in_minutes }))} />
              {l.label}{l.reassessMinutes ? ` · reassess ${l.reassessMinutes} min` : ''}
            </label>
          ))}
        </div>
      </fieldset>
      <div style={grid(200)}>
        <Inp id='ta-at' type='datetime-local' label='Assessment time' value={form.assessed_at} onChange={(v) => set('assessed_at', v)} helperText='Between arrival and now.' />
        <Inp id='ta-reassess' label='Reassess in (minutes)' value={form.reassess_in_minutes} onChange={(v) => set('reassess_in_minutes', v)} placeholder='5 to 1440' />
      </div>
      <div>
        <Check id='ta-escalate' label='Escalate to the doctor' checked={form.escalate} onChange={(v) => set('escalate', v)} />
        {form.escalate && (
          <div style={{ ...grid(200), marginTop: 8, padding: 12, borderRadius: theme.radius.md, background: dangerBg, border: `1px solid ${danger}` }}>
            <Sel id='ta-esc-urgency' label='Urgency' value={form.escalation_urgency} onChange={(v) => set('escalation_urgency', v)}
              options={[{ value: 'urgent', label: 'Urgent' }, { value: 'emergency', label: 'Emergency' }]} placeholder='Choose…' />
            <Inp id='ta-esc-reason' label='Reason *' value={form.escalation_reason} onChange={(v) => set('escalation_reason', v)} required />
          </div>
        )}
      </div>
      <div style={muted}>Recorded under your name. A recorded assessment cannot be changed; corrections are added as amendments.</div>
      <div><TealBtn onClick={save} disabled={saving}>{saving ? 'Saving…' : initial ? 'Record triage and send to the doctor' : 'Record reassessment'}</TealBtn></div>
    </Card>
  )
}

function AssessmentHistory({ summary, ctx, repository, toast, onChanged }) {
  const [amend, setAmend] = useState(null) // { triageId, kind, body, reason }
  const [saving, setSaving] = useState(false)
  if (summary.status === 'loading') return <Loading text='Loading assessments…' />
  if (summary.status === 'error') return <ErrorState message={summary.error} onRetry={summary.reload} />
  if (!ctx.assessments.length) return <Empty icon={<Clock size={40} />} message='No assessments recorded yet.' />

  async function submit() {
    if (!amend.body.trim() || (amend.kind === 'correction' && !amend.reason.trim())) {
      toast(amend.kind === 'correction' ? 'A correction needs its text and a reason.' : 'Enter the text of the addendum.', { type: 'warning' }); return
    }
    setSaving(true)
    try {
      await repository.amendAssessment({ triageId: amend.triageId, kind: amend.kind, body: amend.body.trim(), reason: amend.reason.trim() || null })
      toast(amend.kind === 'correction' ? 'Correction added. The assessment stays as recorded.' : 'Addendum added.')
      setAmend(null)
      await onChanged()
    } catch (e) {
      console.error('[Nursing] amendment failed', e)
      toast(hospitalErrorMessage(e, 'Could not add the amendment. Nothing was saved; please try again.'), { type: 'error' })
    }
    setSaving(false)
  }

  return (
    <ol aria-label='Assessments' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '10px' }}>
      {ctx.assessments.map((a) => (
        <li key={a.id}>
          <Card style={{ padding: '12px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ fontWeight: 800, color: navy }}>{a.kind}{a.priority ? ` · ${a.priority}` : ''}</div>
              <div style={muted}>{a.at} · {a.by || 'Unknown'}</div>
            </div>
            {a.concern && <div style={{ fontSize: 13, color: navy }}>Presenting concern: {a.concern}</div>}
            {a.history && <div style={{ fontSize: 13, color: gray600 }}>History: {a.history}</div>}
            <div style={{ fontSize: 13, color: navy }}>{[...a.vitals, ...a.observations].map((v) => `${v.label} ${v.value}`).join(' · ') || 'No vital signs'}{a.pain ? ` · Pain ${a.pain}` : ''}</div>
            {a.amendments.map((m) => (
              <div key={m.id} style={{ marginTop: 6, padding: '6px 10px', borderLeft: `3px solid ${m.kind === 'Correction' ? warning : tealDeep}`, background: theme.gray50, fontSize: 12, color: navy }}>
                <strong>{m.kind}</strong> · {m.by} · {m.at}{m.reason ? ` · reason: ${m.reason}` : ''}<div style={{ whiteSpace: 'pre-wrap' }}>{m.body}</div>
              </div>
            ))}
            {amend?.triageId !== a.id
              ? <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                  <GhostBtn onClick={() => setAmend({ triageId: a.id, kind: 'addendum', body: '', reason: '' })}>Add addendum</GhostBtn>
                  <GhostBtn onClick={() => setAmend({ triageId: a.id, kind: 'correction', body: '', reason: '' })}>Add correction</GhostBtn>
                </div>
              : <div style={{ display: 'grid', gap: 8, marginTop: 8 }} aria-busy={saving}>
                  <Textarea id={`amend-${a.id}`} label={amend.kind === 'correction' ? 'Correction *' : 'Addendum *'} rows={2} value={amend.body} onChange={(v) => setAmend((x) => ({ ...x, body: v }))} />
                  {amend.kind === 'correction' && <Inp id={`amend-reason-${a.id}`} label='Reason *' value={amend.reason} onChange={(v) => setAmend((x) => ({ ...x, reason: v }))} />}
                  <div style={{ display: 'flex', gap: 8 }}><TealBtn onClick={submit} disabled={saving}>Add and sign</TealBtn><GhostBtn onClick={() => setAmend(null)}>Cancel</GhostBtn></div>
                </div>}
          </Card>
        </li>
      ))}
    </ol>
  )
}

function EscalationPanel({ visit, ctx, summary, repository, toast, onChanged }) {
  const [form, setForm] = useState({ urgency: 'urgent', reason: '' })
  const [saving, setSaving] = useState(false)
  async function raise() {
    if (!form.reason.trim()) { toast('Enter the reason for escalating to the doctor.', { type: 'warning' }); return }
    setSaving(true)
    try {
      await repository.raiseEscalation({ patientId: visit.id, urgency: form.urgency, reason: form.reason.trim() })
      toast('Escalated to the doctor.')
      setForm({ urgency: 'urgent', reason: '' })
      await onChanged()
    } catch (e) {
      console.error('[Nursing] escalation failed', e)
      toast(hospitalErrorMessage(e, 'Could not escalate. Please try again, or call the doctor directly.'), { type: 'error' })
    }
    setSaving(false)
  }
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <Card style={{ padding: '16px 20px', display: 'grid', gap: 10 }} aria-busy={saving}>
        <div style={sectionTitle}><Siren size={15} aria-hidden='true' /> Escalate to the doctor</div>
        <div style={grid(200)}>
          <Sel id='esc-urgency' label='Urgency' value={form.urgency} onChange={(v) => setForm((f) => ({ ...f, urgency: v }))} options={[{ value: 'urgent', label: 'Urgent' }, { value: 'emergency', label: 'Emergency' }]} placeholder='Choose…' />
          <Inp id='esc-reason' label='Reason *' value={form.reason} onChange={(v) => setForm((f) => ({ ...f, reason: v }))} required />
        </div>
        <div><TealBtn onClick={raise} disabled={saving}>{saving ? 'Escalating…' : 'Escalate'}</TealBtn></div>
      </Card>
      {summary.status === 'ready' && (ctx.escalations.length
        ? ctx.escalations.map((x) => (
          <Card key={x.id} style={{ padding: '10px 14px' }}>
            <div style={{ fontWeight: 700, color: navy }}><Pill label={x.urgency} type='red' /> {x.reason}</div>
            <div style={muted}>{x.status === 'acknowledged' ? 'Acknowledged by the doctor' : 'Waiting for the doctor'} · raised by {x.by} · {x.at}</div>
          </Card>))
        : <div style={muted}>No open escalations.</div>)}
    </div>
  )
}

function NursingNotes({ visit, repository, toast }) {
  const notes = useLoad(async () => documentRows(await repository.patientDocuments(visit.clientId)).filter((d) => d.encounterId === visit.id && d.noteType === 'nursing_note'), visit.id, { label: 'Nursing' })
  const [form, setForm] = useState({ title: '', body: '' })
  const [saving, setSaving] = useState(false)
  async function save() {
    if (!form.title.trim() || !form.body.trim()) { toast('Enter a title and the note.', { type: 'warning' }); return }
    setSaving(true)
    try {
      await repository.saveDocument({ patientId: visit.id, noteType: 'nursing_note', title: form.title.trim(), body: form.body, sign: true })
      toast('Nursing note signed.')
      setForm({ title: '', body: '' })
      await notes.reload()
    } catch (e) {
      console.error('[Nursing] note failed', e)
      toast(hospitalErrorMessage(e, 'Could not save the note. Nothing was saved; please try again.'), { type: 'error' })
    }
    setSaving(false)
  }
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <Card style={{ padding: '16px 20px', display: 'grid', gap: 10 }} aria-busy={saving}>
        <div style={sectionTitle}>New nursing note</div>
        <Inp id='nn-title' label='Title *' value={form.title} onChange={(v) => setForm((f) => ({ ...f, title: v }))} />
        <Textarea id='nn-body' label='Note *' rows={4} value={form.body} onChange={(v) => setForm((f) => ({ ...f, body: v }))}
          helperText='Signed when saved; later changes are added as an addendum or a correction in Patient Records.' />
        <div><TealBtn onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Sign note'}</TealBtn></div>
      </Card>
      {notes.status === 'loading' && <Loading text='Loading notes…' />}
      {notes.status === 'error' && <ErrorState message={notes.error} onRetry={notes.reload} />}
      {notes.status === 'ready' && notes.data.length === 0 && <div style={muted}>No nursing notes for this visit yet.</div>}
      {notes.status === 'ready' && notes.data.map((d) => (
        <Card key={d.id} style={{ padding: '10px 14px' }}>
          <div style={{ fontWeight: 700, color: navy }}>{d.title} <span style={muted}>· {NOTE_TYPE_LABEL[d.noteType]} · {d.author} · {d.signedAt || d.createdAt}</span></div>
          <div style={{ fontSize: 13, color: navy, whiteSpace: 'pre-wrap' }}>{d.body}</div>
          {d.amendments.map((a) => <div key={a.id} style={{ fontSize: 12, color: gray600, marginTop: 4 }}>{a.kind === 'correction' ? 'Correction' : 'Addendum'} ({a.author}, {a.at}): {a.body}</div>)}
        </Card>
      ))}
    </div>
  )
}

const EMPTY_ITEM = { need: '', goal: '', intervention: '', rationale: '', frequency: '', responsible_staff_id: '', review_date: '' }

function CarePlan({ visit, businessId, repository, toast, onChanged }) {
  const plan = useLoad(async () => carePlanRows(await repository.carePlan(visit.id)), visit.id, { label: 'Nursing' })
  // Who can be responsible: the hospital's nurses and doctors.
  const staff = useLoad(async () => {
    const [nurses, doctors] = await Promise.all([repository.nurses(businessId), repository.clinicians(businessId)])
    const seen = new Set()
    return [...(nurses || []), ...(doctors || [])].filter((p) => p?.staff_id && !seen.has(p.staff_id) && seen.add(p.staff_id))
      .map((p) => ({ value: p.staff_id, label: `${p.full_name} (${p.role})` }))
  }, businessId, { label: 'Nursing' })
  const [item, setItem] = useState(null)
  const [event, setEvent] = useState(null) // { itemId, kind, note, reason }
  const [saving, setSaving] = useState(false)

  async function run(fn, done) {
    setSaving(true)
    try { await fn(); toast(done); await plan.reload(); await onChanged(); return true } catch (e) {
      console.error('[Nursing] care plan change failed', e)
      toast(hospitalErrorMessage(e, 'Could not save the care plan change. Nothing was saved; please try again.'), { type: 'error' })
      return false
    } finally { setSaving(false) }
  }
  async function addItem() {
    const problem = carePlanItemProblem(item)
    if (problem) { toast(problem, { type: 'warning' }); return }
    const body = Object.fromEntries(Object.entries(item).filter(([, v]) => String(v).trim()))
    if (await run(() => repository.addCarePlanItem({ patientId: visit.id, item: body }), 'Care plan item added.')) setItem(null)
  }
  async function addEvent() {
    const problem = carePlanEventProblem(event)
    if (problem) { toast(problem, { type: 'warning' }); return }
    if (await run(() => repository.recordCarePlanEvent({ itemId: event.itemId, kind: event.kind, note: event.note.trim() || null, reason: event.reason.trim() || null }),
      `${CARE_EVENT_LABEL[event.kind]} recorded.`)) setEvent(null)
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {!item && <div><TealBtn onClick={() => setItem({ ...EMPTY_ITEM })}>Add care plan item</TealBtn></div>}
      {item && (
        <Card style={{ padding: '16px 20px', display: 'grid', gap: 10 }} aria-busy={saving}>
          <div style={sectionTitle}>New care plan item</div>
          <Inp id='cp-need' label='Identified need *' value={item.need} onChange={(v) => setItem((x) => ({ ...x, need: v }))} />
          <Inp id='cp-goal' label='Goal *' value={item.goal} onChange={(v) => setItem((x) => ({ ...x, goal: v }))} />
          <Textarea id='cp-intervention' label='Intervention *' rows={2} value={item.intervention} onChange={(v) => setItem((x) => ({ ...x, intervention: v }))} />
          <Textarea id='cp-rationale' label='Rationale' rows={2} value={item.rationale} onChange={(v) => setItem((x) => ({ ...x, rationale: v }))} />
          <div style={grid(180)}>
            <Inp id='cp-frequency' label='Frequency' value={item.frequency} onChange={(v) => setItem((x) => ({ ...x, frequency: v }))} placeholder='e.g. every 4 hours' />
            <Inp id='cp-review' type='date' label='Review date' value={item.review_date} onChange={(v) => setItem((x) => ({ ...x, review_date: v }))} />
          </div>
          <Sel id='cp-responsible' label='Responsible nurse or doctor' value={item.responsible_staff_id} onChange={(v) => setItem((x) => ({ ...x, responsible_staff_id: v }))}
            options={staff.data || []} placeholder={staff.status === 'error' ? 'Could not load staff' : 'Not assigned'} />
          <div style={muted}>You are recorded as the author.</div>
          <div style={{ display: 'flex', gap: 8 }}><TealBtn onClick={addItem} disabled={saving}>Add item</TealBtn><GhostBtn onClick={() => setItem(null)}>Cancel</GhostBtn></div>
        </Card>
      )}
      {plan.status === 'loading' && <Loading text='Loading the care plan…' />}
      {plan.status === 'error' && <ErrorState message={plan.error} onRetry={plan.reload} />}
      {plan.status === 'ready' && plan.data.length === 0 && <Empty icon={<Activity size={40} />} message='No care plan for this visit yet.' />}
      {plan.status === 'ready' && plan.data.map((i) => (
        <Card key={i.id} style={{ padding: '12px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ fontWeight: 800, color: navy }}>{i.need}</div>
            <div style={{ display: 'flex', gap: 6 }}>
              <Pill label={i.status} type={i.status === 'active' ? 'teal' : 'gray'} />
              {i.reviewDue && <Pill label='Review due' type='amber' />}
            </div>
          </div>
          <div style={{ fontSize: 13, color: navy }}>Goal: {i.goal}</div>
          <div style={{ fontSize: 13, color: navy }}>Intervention: {i.intervention}{i.frequency ? ` · ${i.frequency}` : ''}</div>
          {i.rationale && <div style={{ fontSize: 12, color: gray600 }}>Rationale: {i.rationale}</div>}
          <div style={muted}>{[i.responsible && `responsible: ${i.responsible}`, i.reviewDate && `review ${i.reviewDate}`, `by ${i.by}`, i.at].filter(Boolean).join(' · ')}</div>
          {i.events.length > 0 && (
            <ol style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12, color: navy }}>
              {i.events.map((e) => <li key={e.id}><strong>{e.label}</strong>{e.reason ? ` (reason: ${e.reason})` : ''}{e.note ? `: ${e.note}` : ''} <span style={{ color: gray500 }}>{e.by} · {e.at}</span></li>)}
            </ol>
          )}
          {i.status === 'active' && event?.itemId !== i.id && (
            <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
              {Object.entries(CARE_EVENT_LABEL).map(([kind, label]) => (
                <GhostBtn key={kind} onClick={() => setEvent({ itemId: i.id, kind, note: '', reason: '' })}>{label}</GhostBtn>
              ))}
            </div>
          )}
          {event?.itemId === i.id && (
            <div style={{ display: 'grid', gap: 8, marginTop: 8 }} aria-busy={saving}>
              <div style={{ fontSize: 13, fontWeight: 700, color: navy }}>{CARE_EVENT_LABEL[event.kind]}</div>
              {['delayed', 'omitted', 'discontinued'].includes(event.kind) && <Inp id={`ev-reason-${i.id}`} label='Reason *' value={event.reason} onChange={(v) => setEvent((x) => ({ ...x, reason: v }))} />}
              <Textarea id={`ev-note-${i.id}`} label={event.kind === 'evaluation' ? 'Evaluation *' : 'Note'} rows={2} value={event.note} onChange={(v) => setEvent((x) => ({ ...x, note: v }))} />
              <div style={{ display: 'flex', gap: 8 }}><TealBtn onClick={addEvent} disabled={saving}>Record</TealBtn><GhostBtn onClick={() => setEvent(null)}>Cancel</GhostBtn></div>
            </div>
          )}
        </Card>
      ))}
    </div>
  )
}
