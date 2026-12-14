import { useState } from 'react'
import { BedDouble, RefreshCw } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Input, Select, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState, useToast, Toast } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { shortTime } from '../services/radiology'
import {
  inpatientTabs, admissionActions, ADMISSION_ACTION_LABEL, ADMISSION_STATUS_LABEL, ADMISSION_STATUS_TONE, URGENCY, URGENCY_TONE, label,
  BED_STATES, BED_STATE_TONE, DESTINATIONS, admissionRequestProblem, transferProblem, freeBeds,
} from '../services/extended'
import { useLoad, Tabs, sectionTitle, muted, grid } from '../nursing/shared'
import { hospitalRepository } from '../repositories'
import PatientPicker from '../care/PatientPicker'
import MedicationChart from './MedicationChart'
import DischargeSummary from './DischargeSummary'

// Wards & Inpatients (carehub_20270220): admission requests and decisions, the inpatient list, the bed board, and each
// stay's beds, transfers, medication chart, discharge summary and discharge. Reception sees names, wards and beds but
// no clinical content; every action is decided again by the database.
// docs/architecture/Hospital-Extended-Services.md

export default function InpatientWorkspace({ businessId, brand, modules = [], isOwner = false, repository = hospitalRepository }) {
  const tabs = inpatientTabs(modules)
  const [tab, setTab] = useState(tabs[0]?.key || 'patients')
  const [open, setOpen] = useState(null)
  const toast = useToast()
  const notify = (m, o) => toast.show(m, o)
  if (!tabs.length) return <Empty message='Wards & Inpatients is for reception, nursing and doctors of a hospital with inpatient services.' />
  const props = { businessId, brand, modules, isOwner, repository, notify }
  return (
    <div>
      <h1 style={{ fontSize: 20, fontWeight: 900, color: theme.navy, margin: 0 }}>Wards &amp; Inpatients</h1>
      <div style={muted}>Admissions, beds, transfers, the medication chart and discharge.</div>
      {open ? (
        <AdmissionDetail admissionId={open} onBack={() => setOpen(null)} {...props} />
      ) : (
        <>
          <Tabs tabs={tabs} value={tab} onChange={setTab} label='Wards and inpatients' idPrefix='ip' />
          <div role='tabpanel' id='ip-panel' aria-labelledby={`ip-tab-${tab}`}>
            {tab === 'patients' && <PatientsPanel {...props} onOpen={setOpen} />}
            {tab === 'beds' && <BedBoard {...props} onOpen={setOpen} />}
          </div>
        </>
      )}
      <Toast msg={toast.msg} type={toast.type} />
    </div>
  )
}

function AdmissionRow({ a, onOpen, clinical }) {
  return (
    <button type='button' onClick={() => onOpen(a.id)} style={{ width: '100%', textAlign: 'left', minHeight: 44, padding: '10px 12px', borderRadius: 10,
      border: `1px solid ${theme.border}`, background: 'white', cursor: 'pointer', fontFamily: theme.fontFamily, color: theme.navy }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <strong>{a.patient_name}</strong>
        <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {a.status === 'requested' && <Pill label={label(URGENCY, a.urgency)} type={URGENCY_TONE[a.urgency] || 'gray'} />}
          <Pill label={ADMISSION_STATUS_LABEL[a.status] || a.status} type={ADMISSION_STATUS_TONE[a.status] || 'gray'} />
          {a.status === 'admitted' && !a.bed && <Pill label='Waiting for a bed' type='amber' />}
          {clinical && a.status === 'admitted' && !a.reviewed_today && <Pill label='No doctor review today' type='purple' />}
          {clinical && a.summary_status && <Pill label={`Summary ${a.summary_status}`} type={a.summary_status === 'signed' ? 'green' : 'gray'} />}
        </span>
      </div>
      <div style={muted}>
        {a.status === 'requested'
          ? `Requested ${shortTime(a.requested_at)} by ${a.requested_by_name}${a.requested_ward ? ` · ${a.requested_ward}` : ''}`
          : `${a.reg_no || ''} · ${a.ward || ''}${a.bed ? ` · bed ${a.bed}` : ''} · day ${(a.days ?? 0) + 1}${a.attending_name ? ` · ${a.attending_name}` : ''}`}
      </div>
    </button>
  )
}

function PatientsPanel({ businessId, modules, repository, notify, onOpen }) {
  const [form, setForm] = useState(null)
  const list = useLoad(() => repository.inpatients({ businessId }), businessId, { label: 'Inpatients', enabled: !!businessId })
  const board = useLoad(() => repository.bedBoard(businessId), `${businessId}:board`, { label: 'Bed board', enabled: !!businessId && !!form })
  const clinical = modules.includes('triage') || modules.includes('doctor')
  const requests = list.data?.requests || []
  const admitted = list.data?.admitted || []
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
        <GhostBtn onClick={list.reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
        {modules.includes('doctor') && !form && <TealBtn onClick={() => setForm({ patient: null, reason: '', urgency: 'routine', wardId: '', wardNote: '' })}>Request admission</TealBtn>}
      </div>
      {form && <RequestForm form={form} setForm={setForm} wards={board.data?.wards || []} repository={repository}
        onDone={() => { setForm(null); notify('Admission requested.'); list.reload() }} businessId={businessId} />}
      {list.status === 'loading' && <Loading />}
      {list.status === 'error' && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.status === 'ready' && (
        <>
          <section aria-label='Waiting for a decision'>
            <h2 style={{ ...sectionTitle, margin: '0 0 6px' }}>Waiting for a decision ({requests.length})</h2>
            {requests.length === 0 ? <div style={muted}>No admission requests.</div> : (
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
                {requests.map((a) => <li key={a.id}><AdmissionRow a={a} onOpen={onOpen} clinical={clinical} /></li>)}
              </ul>
            )}
          </section>
          <section aria-label='Admitted'>
            <h2 style={{ ...sectionTitle, margin: '8px 0 6px' }}>Admitted ({admitted.length})</h2>
            {admitted.length === 0 ? <Empty icon={<BedDouble size={40} />} message='No patients are admitted.' /> : (
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
                {admitted.map((a) => <li key={a.id}><AdmissionRow a={a} onOpen={onOpen} clinical={clinical} /></li>)}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  )
}

function RequestForm({ form, setForm, wards, businessId, repository, onDone }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k) => (v) => setForm({ ...form, [k]: v })
  async function submit(e) {
    e.preventDefault()
    const problem = admissionRequestProblem(form)
    if (problem) { setError(problem); return }
    setBusy(true)
    setError('')
    try {
      await repository.requestAdmission({ patientId: form.patient.patientId, details: { reason: form.reason, urgency: form.urgency,
        requested_ward_id: form.wardId || null, requested_ward_note: form.wardNote || null } })
      onDone()
    } catch (err) {
      console.error('[Inpatient] request failed', err)
      setError(hospitalErrorMessage(err, 'Could not request the admission. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: 16 }}>
      <form onSubmit={submit} aria-label='Request admission' style={{ display: 'grid', gap: 10 }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>Request admission</h2>
        <PatientPicker businessId={businessId} repository={repository} needVisit onPick={set('patient')} idPrefix='adm' />
        <Textarea id='adm-reason' label='Reason for admission' value={form.reason} onChange={set('reason')} rows={3} />
        <div style={grid(180)}>
          <Select id='adm-urgency' label='Urgency' value={form.urgency} onChange={set('urgency')} options={URGENCY} />
          <Select id='adm-ward' label='Ward (optional)' value={form.wardId} onChange={set('wardId')} options={wards.map((w) => ({ value: w.id, label: w.name }))} placeholder='Decide at approval' />
        </div>
        {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <TealBtn type='submit' disabled={busy}>Request</TealBtn>
          <GhostBtn onClick={() => setForm(null)}>Cancel</GhostBtn>
        </div>
      </form>
    </Card>
  )
}

function BedBoard({ businessId, modules, repository, notify, onOpen }) {
  const board = useLoad(() => repository.bedBoard(businessId), businessId, { label: 'Bed board', enabled: !!businessId })
  const [busy, setBusy] = useState('')
  const [pending, setPending] = useState(null) // { bed, note } while asking why a bed is out of service
  const canSet = modules.some((m) => ['reception', 'triage', 'doctor'].includes(m))
  async function setState(bed, state, note = null) {
    if (state === 'out_of_service' && !note) { setPending({ bed, note: '' }); return }
    setPending(null)
    setBusy(bed.id)
    try {
      await repository.setBedState({ bedId: bed.id, state, note })
      notify(`Bed ${bed.name}: ${label(BED_STATES, state).toLowerCase()}.`)
      await board.reload()
    } catch (e) {
      console.error('[Inpatient] bed state failed', e)
      notify(hospitalErrorMessage(e, 'Could not change the bed. Try again.'), { type: 'error' })
    } finally {
      setBusy('')
    }
  }
  if (board.status === 'loading') return <Loading />
  if (board.status === 'error') return <ErrorState message={board.error} onRetry={board.reload} />
  const wards = board.data?.wards || []
  if (wards.length === 0) return <Empty icon={<BedDouble size={40} />} message='No wards yet. Add wards and beds in Hospital Setup › Departments & wards.' />
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {board.data?.beds_without_ward > 0 && <div role='status' style={{ ...muted, color: theme.warning }}>{board.data.beds_without_ward} bed(s) are not under a ward and cannot be allocated.</div>}
      {wards.map((w) => (
        <Card key={w.id} style={{ padding: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <h2 style={{ ...sectionTitle, margin: 0 }}>{w.name}</h2>
            <span style={muted}>{w.counts.occupied} occupied · {w.counts.available} free · {w.counts.cleaning} cleaning · {w.counts.out_of_service} out of service</span>
          </div>
          {w.beds.length === 0 ? <div style={muted}>No beds on this ward.</div> : (
            <ul aria-label={`Beds on ${w.name}`} style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))' }}>
              {w.beds.map((b) => (
                <li key={b.id} style={{ border: `1px solid ${theme.border}`, borderRadius: 10, padding: 10 }} aria-busy={busy === b.id}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <strong style={{ color: theme.navy }}>{b.room ? `${b.room} · ` : ''}{b.name}</strong>
                    {b.occupied ? <Pill label='Occupied' type='blue' /> : <Pill label={label(BED_STATES, b.state)} type={BED_STATE_TONE[b.state] || 'gray'} />}
                  </div>
                  {b.occupied && (b.patient
                    ? <GhostBtn onClick={() => onOpen(b.patient.admission_id)}>{b.patient.name} · {b.patient.reg_no}</GhostBtn>
                    : <div style={muted}>Patient outside your units</div>)}
                  {b.note && <div style={muted}>{b.note}</div>}
                  {canSet && !b.occupied && pending?.bed.id !== b.id && (
                    <Select id={`bed-state-${b.id}`} label='State' value={b.state} onChange={(v) => setState(b, v)} options={BED_STATES} />
                  )}
                  {pending?.bed.id === b.id && (
                    <form onSubmit={(e) => { e.preventDefault(); if (pending.note.trim()) setState(b, 'out_of_service', pending.note.trim()) }} style={{ display: 'grid', gap: 6 }}>
                      <Input id={`bed-note-${b.id}`} label='Why is it out of service?' value={pending.note} onChange={(v) => setPending({ ...pending, note: v })} />
                      <div style={{ display: 'flex', gap: 6 }}>
                        <TealBtn type='submit' disabled={!pending.note.trim()}>Save</TealBtn>
                        <GhostBtn onClick={() => setPending(null)}>Cancel</GhostBtn>
                      </div>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      ))}
    </div>
  )
}

function AdmissionDetail({ admissionId, onBack, businessId, brand, modules, isOwner, repository, notify }) {
  const adm = useLoad(() => repository.admission(admissionId), admissionId, { label: 'Admission' })
  const [panel, setPanel] = useState('')
  const a = adm.data
  const actions = admissionActions(a, { modules, isOwner })
  const refresh = () => { setPanel(''); adm.reload() }
  return (
    <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
      <div><GhostBtn onClick={onBack}>← All inpatients</GhostBtn></div>
      {adm.status === 'loading' && <Loading />}
      {adm.status === 'error' && <ErrorState message={adm.error} onRetry={adm.reload} />}
      {a && (
        <>
          <Card style={{ padding: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <h2 style={{ ...sectionTitle, margin: 0 }}>{a.patient_name}</h2>
              <Pill label={ADMISSION_STATUS_LABEL[a.status] || a.status} type={ADMISSION_STATUS_TONE[a.status] || 'gray'} />
            </div>
            <dl style={{ ...grid(180), margin: '8px 0 0', fontSize: 13, color: theme.navy }}>
              <div><dt style={muted}>Visit</dt><dd style={{ margin: 0 }}>{a.reg_no || a.source_reg_no}</dd></div>
              <div><dt style={muted}>Ward and bed</dt><dd style={{ margin: 0 }}>{a.ward || a.requested_ward || '—'}{a.bed ? ` · ${a.bed}` : ''}</dd></div>
              <div><dt style={muted}>Attending</dt><dd style={{ margin: 0 }}>{a.attending_name || '—'}</dd></div>
              <div><dt style={muted}>Requested</dt><dd style={{ margin: 0 }}>{shortTime(a.requested_at)} · {a.requested_by_name} · {label(URGENCY, a.urgency)}</dd></div>
              {a.admitted_at && <div><dt style={muted}>Admitted</dt><dd style={{ margin: 0 }}>{shortTime(a.admitted_at)}{a.decided_by_name ? ` · ${a.decided_by_name}` : ''}</dd></div>}
              {a.discharged_at && <div><dt style={muted}>Discharged</dt><dd style={{ margin: 0 }}>{shortTime(a.discharged_at)} · {label(DESTINATIONS, a.discharge_destination)}</dd></div>}
            </dl>
            {a.clinical && a.reason && <p style={{ fontSize: 13, color: theme.navy, margin: '8px 0 0' }}><span style={muted}>Reason: </span>{a.reason}{a.requested_ward_note ? ` (${a.requested_ward_note})` : ''}</p>}
            {a.clinical && a.decision_note && <p style={{ fontSize: 13, color: theme.navy, margin: '4px 0 0' }}><span style={muted}>Decision note: </span>{a.decision_note}</p>}
            {actions.length > 0 && (
              <div role='group' aria-label='Actions' style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                {actions.map((x) => <GhostBtn key={x} onClick={() => setPanel(panel === x ? '' : x)} aria-pressed={panel === x}>{ADMISSION_ACTION_LABEL[x]}</GhostBtn>)}
              </div>
            )}
          </Card>
          {['approve', 'decline', 'withdraw', 'allocate', 'transfer', 'release', 'discharge'].includes(panel) && (
            <ActionForm kind={panel} a={a} businessId={businessId} repository={repository} notify={notify} onDone={refresh} onCancel={() => setPanel('')} />
          )}
          {panel === 'chart' && <MedicationChart admissionId={a.id} repository={repository} notify={notify} />}
          {panel === 'summary' && <DischargeSummary admissionId={a.id} admission={a} brand={brand} modules={modules} repository={repository} notify={notify} onChange={adm.reload} />}
          <Card style={{ padding: 16 }}>
            <h2 style={{ ...sectionTitle, margin: 0 }}>Beds and transfers</h2>
            {(a.beds || []).length === 0 && (a.transfers || []).length === 0 && <div style={muted}>No bed allocated yet.</div>}
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 13, color: theme.navy }}>
              {(a.beds || []).map((b, i) => (
                <li key={`b${i}`}>{b.ward} · bed {b.bed} from {shortTime(b.allocated_at)} ({b.allocated_by_name}){b.released_at ? ` to ${shortTime(b.released_at)} · ${b.release_reason}` : ' · current'}</li>
              ))}
              {(a.transfers || []).map((t) => (
                <li key={t.id}>
                  Transfer {shortTime(t.at)} by {t.by}: {t.from_ward}{t.from_bed ? ` (${t.from_bed})` : ''} → {t.to_ward}{t.to_bed ? ` (${t.to_bed})` : ''}
                  {t.reason && <div style={muted}>Reason: {t.reason}{t.condition_summary ? ` · Condition: ${t.condition_summary}` : ''}{t.outstanding_actions ? ` · Outstanding: ${t.outstanding_actions}` : ''}</div>}
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  )
}

function ActionForm({ kind, a, businessId, repository, notify, onDone, onCancel }) {
  const board = useLoad(() => repository.bedBoard(businessId), `${businessId}:${kind}`, { label: 'Bed board', enabled: ['approve', 'allocate', 'transfer'].includes(kind) })
  const [f, setF] = useState({ wardId: a.ward_unit_id || a.requested_ward_id || '', bedId: '', note: '', reason: '', conditionSummary: '', outstanding: '', destination: 'home' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k) => (v) => setF({ ...f, [k]: v, ...(k === 'wardId' ? { bedId: '' } : {}) })
  const wards = (board.data?.wards || []).map((w) => ({ value: w.id, label: w.name }))
  const beds = freeBeds(board.data, f.wardId).map((b) => ({ value: b.id, label: `${b.room ? `${b.room} · ` : ''}${b.name}` }))
  const TITLES = { approve: 'Approve admission', decline: 'Decline admission', withdraw: 'Withdraw request', allocate: 'Allocate a bed', transfer: 'Transfer', release: 'Release bed allocated in error', discharge: 'Discharge' }

  async function submit(e) {
    e.preventDefault()
    let problem = ''
    if (kind === 'approve' && !f.wardId) problem = 'Choose the ward.'
    if (['decline', 'withdraw', 'release'].includes(kind) && !f.note.trim()) problem = 'Give the reason.'
    if (kind === 'allocate' && !f.bedId) problem = 'Choose a free bed.'
    if (kind === 'transfer') problem = transferProblem({ toWardId: f.wardId, toBedId: f.bedId, reason: f.reason, conditionSummary: f.conditionSummary }, a.ward_unit_id)
    if (problem) { setError(problem); return }
    setBusy(true)
    setError('')
    try {
      if (kind === 'approve') await repository.decideAdmission({ admissionId: a.id, decision: 'approve', details: { ward_unit_id: f.wardId, bed_unit_id: f.bedId || null, note: f.note || null } })
      if (kind === 'decline') await repository.decideAdmission({ admissionId: a.id, decision: 'decline', details: { note: f.note } })
      if (kind === 'withdraw') await repository.cancelAdmission({ admissionId: a.id, reason: f.note })
      if (kind === 'allocate') await repository.allocateBed({ admissionId: a.id, bedId: f.bedId })
      if (kind === 'release') await repository.releaseBed({ admissionId: a.id, reason: f.note })
      if (kind === 'transfer') {
        await repository.transferPatient({ admissionId: a.id, details: { to_ward_unit_id: f.wardId || null, to_bed_unit_id: f.bedId || null, reason: f.reason,
          condition_summary: f.conditionSummary || null, outstanding_actions: f.outstanding || null } })
      }
      if (kind === 'discharge') await repository.dischargePatient({ admissionId: a.id, details: { destination: f.destination, note: f.note || null } })
      notify({ approve: 'Admitted.', decline: 'Admission declined.', withdraw: 'Request withdrawn.', allocate: 'Bed allocated.', release: 'Bed released.',
        transfer: 'Patient transferred.', discharge: 'Patient discharged.' }[kind])
      onDone()
    } catch (err) {
      console.error(`[Inpatient] ${kind} failed`, err)
      setError(hospitalErrorMessage(err, 'Could not save this. Nothing was changed; try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: 16 }}>
      <form onSubmit={submit} aria-label={TITLES[kind]} style={{ display: 'grid', gap: 10 }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>{TITLES[kind]}</h2>
        {board.status === 'loading' && <Loading />}
        {board.status === 'error' && <ErrorState message={board.error} onRetry={board.reload} />}
        {['approve', 'transfer'].includes(kind) && <Select id='ipa-ward' label='Ward' value={f.wardId} onChange={set('wardId')} options={wards} placeholder='Choose a ward' />}
        {['approve', 'allocate', 'transfer'].includes(kind) && (
          <Select id='ipa-bed' label={kind === 'allocate' ? 'Bed' : 'Bed (optional)'} value={f.bedId} onChange={set('bedId')} options={beds}
            placeholder={beds.length ? 'Choose a free bed' : 'No free bed on this ward'} />
        )}
        {kind === 'transfer' && (
          <>
            <Input id='ipa-reason' label='Reason for the transfer' value={f.reason} onChange={set('reason')} />
            <Textarea id='ipa-condition' label={f.wardId && f.wardId !== a.ward_unit_id ? "Patient's condition at transfer" : "Patient's condition (optional for a bed move)"} value={f.conditionSummary} onChange={set('conditionSummary')} rows={3} />
            <Textarea id='ipa-outstanding' label='Outstanding actions (optional)' value={f.outstanding} onChange={set('outstanding')} rows={2} />
          </>
        )}
        {kind === 'discharge' && <Select id='ipa-dest' label='Destination' value={f.destination} onChange={set('destination')} options={DESTINATIONS} />}
        {['approve', 'decline', 'withdraw', 'release', 'discharge'].includes(kind) && (
          <Textarea id='ipa-note' label={['decline', 'withdraw', 'release'].includes(kind) ? 'Reason' : 'Note (optional)'} value={f.note} onChange={set('note')} rows={2} />
        )}
        {kind === 'discharge' && <div style={muted}>The bed is released and the inpatient visit closes. The signed discharge summary stays as signed.</div>}
        {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <TealBtn type='submit' disabled={busy}>{TITLES[kind]}</TealBtn>
          <GhostBtn onClick={onCancel}>Cancel</GhostBtn>
        </div>
      </form>
    </Card>
  )
}
