import { useState } from 'react'
import { Send, RefreshCw } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Input, Select, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState, useToast, Toast } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { shortTime } from '../services/radiology'
import {
  URGENCY, URGENCY_TONE, label, REFERRAL_STATUS_LABEL, REFERRAL_STATUS_TONE, referralActions, REFERRAL_ACTION_LABEL, REFERRAL_ACTION_NOTE, referralProblem,
} from '../services/extended'
import { useLoad, Tabs, sectionTitle, muted, grid } from '../nursing/shared'
import { hospitalRepository } from '../repositories'
import PatientPicker from '../care/PatientPicker'

// Referrals (carehub_20270220): reason, clinical summary, destination (a unit of this hospital or another facility),
// urgency, status, acknowledgement and outcome. Internal referrals are answered by the receiving unit's doctors;
// for external ones the referring side records what the other facility reports. Reception sees destinations and
// statuses, not clinical content. A signed consultation that refers creates its referral automatically.

const BOXES = [{ key: 'open', label: 'Open' }, { key: 'incoming', label: 'Received' }, { key: 'all', label: 'All' }]

export default function ReferralsWorkspace({ businessId, modules = [], repository = hospitalRepository }) {
  const [box, setBox] = useState('open')
  const [form, setForm] = useState(null)
  const toast = useToast()
  const notify = (m, o) => toast.show(m, o)
  const filter = box === 'open' ? { box: 'all', status: 'open' } : { box }
  const list = useLoad(() => repository.referrals({ businessId, filter }), `${businessId}:${box}`, { label: 'Referrals', enabled: !!businessId })
  if (!modules.some((m) => ['reception', 'doctor'].includes(m))) return <Empty message='Referrals is for reception and doctors of a hospital with referrals on.' />
  return (
    <div>
      <h1 style={{ fontSize: 20, fontWeight: 900, color: theme.navy, margin: 0 }}>Referrals</h1>
      <div style={muted}>Referrals sent and received, with acknowledgement and outcome.</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Tabs tabs={BOXES} value={box} onChange={setBox} label='Which referrals' idPrefix='ref' />
        <div style={{ display: 'flex', gap: 8 }}>
          <GhostBtn onClick={list.reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
          {modules.includes('doctor') && !form && <TealBtn onClick={() => setForm({ patient: null, destinationKind: 'internal', destinationUnitId: '', destinationName: '', reason: '', clinicalSummary: '', urgency: 'routine' })}>New referral</TealBtn>}
        </div>
      </div>
      {form && <ReferralForm form={form} setForm={setForm} businessId={businessId} repository={repository} onDone={() => { setForm(null); notify('Referral sent.'); list.reload() }} />}
      <div role='tabpanel' id='ref-panel' aria-labelledby={`ref-tab-${box}`}>
        {list.status === 'loading' && <Loading />}
        {list.status === 'error' && <ErrorState message={list.error} onRetry={list.reload} />}
        {list.status === 'ready' && (list.data || []).length === 0 && <Empty icon={<Send size={40} />} message='No referrals here.' />}
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
          {(list.data || []).map((r) => <li key={r.id}><ReferralCard r={r} repository={repository} notify={notify} onChange={list.reload} /></li>)}
        </ul>
      </div>
      <Toast msg={toast.msg} type={toast.type} />
    </div>
  )
}

function ReferralForm({ form, setForm, businessId, repository, onDone }) {
  const units = useLoad(() => repository.visitUnits(businessId), businessId, { label: 'Units' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k) => (v) => setForm({ ...form, [k]: v })
  async function submit(e) {
    e.preventDefault()
    const problem = referralProblem(form)
    if (problem) { setError(problem); return }
    setBusy(true)
    setError('')
    try {
      await repository.createReferral({ patientId: form.patient.patientId, details: { destination_kind: form.destinationKind,
        destination_unit_id: form.destinationKind === 'internal' ? form.destinationUnitId : null,
        destination_name: form.destinationKind === 'external' ? form.destinationName : null,
        reason: form.reason, clinical_summary: form.clinicalSummary, urgency: form.urgency } })
      onDone()
    } catch (err) {
      console.error('[Referrals] create failed', err)
      setError(hospitalErrorMessage(err, 'Could not send the referral. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: 16, marginBottom: 12 }}>
      <form onSubmit={submit} aria-label='New referral' style={{ display: 'grid', gap: 10 }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>New referral</h2>
        <PatientPicker businessId={businessId} repository={repository} needVisit onPick={set('patient')} idPrefix='ref-pp' />
        <div style={grid(180)}>
          <Select id='ref-kind' label='Refer to' value={form.destinationKind} onChange={set('destinationKind')}
            options={[{ value: 'internal', label: 'A unit of this hospital' }, { value: 'external', label: 'Another facility' }]} />
          {form.destinationKind === 'internal'
            ? <Select id='ref-unit' label='Department or unit' value={form.destinationUnitId} onChange={set('destinationUnitId')} options={(units.data || []).map((u) => ({ value: u.id, label: u.name }))} placeholder='Choose' />
            : <Input id='ref-dest' label='Facility or clinician' value={form.destinationName} onChange={set('destinationName')} />}
          <Select id='ref-urgency' label='Urgency' value={form.urgency} onChange={set('urgency')} options={URGENCY} />
        </div>
        <Input id='ref-reason' label='Reason for referral' value={form.reason} onChange={set('reason')} />
        <Textarea id='ref-summary' label='Clinical summary' value={form.clinicalSummary} onChange={set('clinicalSummary')} rows={4} />
        {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <TealBtn type='submit' disabled={busy}>Send referral</TealBtn>
          <GhostBtn onClick={() => setForm(null)}>Cancel</GhostBtn>
        </div>
      </form>
    </Card>
  )
}

function ReferralCard({ r, repository, notify, onChange }) {
  const [act, setAct] = useState(null) // { action, note }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const actions = referralActions(r)
  async function submit(e) {
    e.preventDefault()
    const need = REFERRAL_ACTION_NOTE[act.action]
    if (need.required && !act.note.trim()) { setError(`${need.label} is required.`); return }
    setBusy(true)
    setError('')
    try {
      await repository.referralAction({ referralId: r.id, action: act.action, note: act.note.trim() || null })
      setAct(null)
      notify(`Referral ${REFERRAL_ACTION_LABEL[act.action].toLowerCase()}: done.`)
      onChange()
    } catch (err) {
      console.error('[Referrals] action failed', err)
      setError(hospitalErrorMessage(err, 'Could not save this. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ color: theme.navy }}>{r.patient_name} → {r.destination}</strong>
        <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {r.receiving && <Pill label='Received' type='purple' />}
          {r.urgency !== 'routine' && <Pill label={label(URGENCY, r.urgency)} type={URGENCY_TONE[r.urgency]} />}
          <Pill label={REFERRAL_STATUS_LABEL[r.status] || r.status} type={REFERRAL_STATUS_TONE[r.status] || 'gray'} />
        </span>
      </div>
      <div style={muted}>{r.destination_kind === 'internal' ? 'Within this hospital' : 'Another facility'} · {r.reg_no} · sent {shortTime(r.created_at)} by {r.created_by_name}{r.from_consultation ? ' (from the consultation)' : ''}</div>
      {r.reason && <p style={{ fontSize: 13, margin: '6px 0 0' }}><span style={muted}>Reason: </span>{r.reason}</p>}
      {r.clinical_summary && <p style={{ fontSize: 13, margin: '4px 0 0', whiteSpace: 'pre-wrap' }}><span style={muted}>Summary: </span>{r.clinical_summary}</p>}
      {r.response_note && <p style={{ fontSize: 13, margin: '4px 0 0' }}><span style={muted}>Response: </span>{r.response_note}</p>}
      {r.outcome && <p style={{ fontSize: 13, margin: '4px 0 0' }}><span style={muted}>Outcome: </span>{r.outcome}</p>}
      {r.cancel_reason && <p style={{ fontSize: 13, margin: '4px 0 0' }}><span style={muted}>Cancelled: </span>{r.cancel_reason}</p>}
      <ol aria-label='Referral trail' style={{ ...muted, margin: '6px 0 0', paddingLeft: 18 }}>
        {(r.events || []).map((e, i) => <li key={i}>{REFERRAL_STATUS_LABEL[e.event] || e.event} · {shortTime(e.at)} · {e.by}</li>)}
      </ol>
      {act ? (
        <form onSubmit={submit} aria-label={REFERRAL_ACTION_LABEL[act.action]} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 8 }}>
          <Input id={`ref-note-${r.id}`} label={`${REFERRAL_ACTION_NOTE[act.action].label}${REFERRAL_ACTION_NOTE[act.action].required ? '' : ' (optional)'}`} value={act.note}
            onChange={(v) => setAct({ ...act, note: v })} style={{ flex: '1 1 240px' }} />
          <TealBtn type='submit' disabled={busy}>{REFERRAL_ACTION_LABEL[act.action]}</TealBtn>
          <GhostBtn onClick={() => { setAct(null); setError('') }}>Cancel</GhostBtn>
        </form>
      ) : actions.length > 0 && (
        <div role='group' aria-label='Actions' style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          {actions.map((a) => <GhostBtn key={a} onClick={() => setAct({ action: a, note: '' })}>{REFERRAL_ACTION_LABEL[a]}</GhostBtn>)}
        </div>
      )}
      {error && <div role='alert' style={{ color: theme.danger, fontSize: 13, marginTop: 6 }}>{error}</div>}
    </Card>
  )
}
