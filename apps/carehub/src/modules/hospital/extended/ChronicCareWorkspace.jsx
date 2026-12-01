import { useState } from 'react'
import { HeartPulse, RefreshCw } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Input, Select, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState, useToast, Toast } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { shortTime, instantFromLocal } from '../services/radiology'
import { ENTRY_KINDS, label, registerItems, entryProblem, RECALL_STATUS_LABEL, RECALL_STATUS_TONE } from '../services/extended'
import { useLoad, Tabs, sectionTitle, muted, grid } from '../nursing/shared'
import { hospitalRepository } from '../repositories'
import PatientPicker from '../care/PatientPicker'

// Chronic Care (carehub_20270220): the hospital's own registers (configured and approved in Hospital Setup), each
// patient's enrolments and entries (reviews, measures, screenings, immunisations, education), care gaps worked out
// from the register's intervals, and recalls. No protocol or treatment rule is built in. Reception works the gap and
// recall lists, without any values.

export default function ChronicCareWorkspace({ businessId, modules = [], repository = hospitalRepository }) {
  const clinical = modules.includes('triage') || modules.includes('doctor')
  const tabs = [...(clinical ? [{ key: 'patient', label: 'Patient' }] : []), { key: 'gaps', label: 'Care gaps' }, { key: 'recalls', label: 'Recalls' }]
  const [tab, setTab] = useState(tabs[0].key)
  const toast = useToast()
  const notify = (m, o) => toast.show(m, o)
  const registers = useLoad(() => repository.registers(businessId), businessId, { label: 'Registers', enabled: !!businessId })
  if (!modules.some((m) => ['reception', 'triage', 'doctor'].includes(m))) return <Empty message='Chronic Care is for reception, nursing and doctors of a hospital with chronic care on.' />
  const props = { businessId, repository, notify, registers: registers.data || [] }
  return (
    <div>
      <h1 style={{ fontSize: 20, fontWeight: 900, color: theme.navy, margin: 0 }}>Chronic Care</h1>
      <div style={muted}>Registers, scheduled reviews, screening, immunisation, education, care gaps and recalls.</div>
      {registers.status === 'loading' && <Loading />}
      {registers.status === 'error' && <ErrorState message={registers.error} onRetry={registers.reload} />}
      {registers.status === 'ready' && registers.data.length === 0 && (
        <Empty icon={<HeartPulse size={40} />} message='No register is active yet. A configurer sets them up in Hospital Setup › Extended services.' />
      )}
      {registers.status === 'ready' && registers.data.length > 0 && (
        <>
          <Tabs tabs={tabs} value={tab} onChange={setTab} label='Chronic care' idPrefix='cc' />
          <div role='tabpanel' id='cc-panel' aria-labelledby={`cc-tab-${tab}`}>
            {tab === 'patient' && <PatientPanel {...props} />}
            {tab === 'gaps' && <GapsPanel {...props} />}
            {tab === 'recalls' && <RecallsPanel {...props} />}
          </div>
        </>
      )}
      <Toast msg={toast.msg} type={toast.type} />
    </div>
  )
}

function PatientPanel({ businessId, repository, notify, registers }) {
  const [patient, setPatient] = useState(null)
  const rec = useLoad(() => repository.registerPatient({ businessId, clientId: patient.clientId }), patient?.clientId || 'none',
    { label: 'Patient registers', enabled: !!patient?.clientId })
  const [enrol, setEnrol] = useState('')
  const [busy, setBusy] = useState(false)
  const enrolled = new Set((rec.data?.enrolments || []).filter((e) => e.status === 'active').map((e) => e.register_key))
  async function doEnrol() {
    setBusy(true)
    try {
      await repository.enrolInRegister({ businessId, clientId: patient.clientId, registerKey: enrol })
      setEnrol('')
      notify('Enrolled.')
      await rec.reload()
    } catch (e) {
      console.error('[ChronicCare] enrol failed', e)
      notify(hospitalErrorMessage(e, 'Could not enrol. Try again.'), { type: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <PatientPicker businessId={businessId} repository={repository} onPick={setPatient} idPrefix='cc-pp' />
      {patient && rec.status === 'loading' && <Loading />}
      {patient && rec.status === 'error' && <ErrorState message={rec.error} onRetry={rec.reload} />}
      {patient && rec.status === 'ready' && rec.data && (
        <>
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <Select id='cc-enrol' label='Enrol in a register' value={enrol} onChange={setEnrol}
              options={registers.filter((r) => !enrolled.has(r.key)).map((r) => ({ value: r.key, label: r.name }))} placeholder='Choose a register' />
            <TealBtn onClick={doEnrol} disabled={!enrol || busy}>Enrol</TealBtn>
          </div>
          {(rec.data.enrolments || []).length === 0 && <div style={muted}>{patient.name} is on no register.</div>}
          {(rec.data.enrolments || []).map((en) => <EnrolmentCard key={en.id} en={en} repository={repository} notify={notify} onChange={rec.reload} />)}
        </>
      )}
    </div>
  )
}

function EnrolmentCard({ en, repository, notify, onChange }) {
  const [f, setF] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ending, setEnding] = useState(null)
  const def = en.definition || {}
  const items = f ? registerItems(def, f.kind) : []
  async function run(fn, done) {
    setBusy(true)
    setError('')
    try { await fn(); notify(done); setF(null); setEnding(null); onChange() } catch (e) {
      console.error('[ChronicCare] change failed', e)
      setError(hospitalErrorMessage(e, 'Could not save this. Try again.'))
    } finally { setBusy(false) }
  }
  function record(e) {
    e.preventDefault()
    const problem = entryProblem(f, def)
    if (problem) { setError(problem); return }
    run(() => repository.recordRegisterEntry({ enrolmentId: en.id, details: { kind: f.kind, item_code: f.kind === 'review' ? null : f.itemCode, value: f.value || null,
      note: f.note || null, performed_at: instantFromLocal(f.performedAt) || null } }), 'Recorded.')
  }
  return (
    <Card style={{ padding: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>{en.register_name}</h2>
        <Pill label={en.status === 'active' ? `On the register since ${shortTime(en.enrolled_at)}` : `Ended: ${en.end_reason}`} type={en.status === 'active' ? 'blue' : 'gray'} />
      </div>
      {en.unit && <div style={muted}>{en.unit}</div>}
      {en.status === 'active' && (
        <section aria-label='Care gaps' style={{ marginTop: 6 }}>
          {en.gaps.length === 0 ? <div style={{ ...muted, color: theme.success }}>No care gaps.</div> : (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {en.gaps.map((g) => <Pill key={`${g.kind}:${g.item_code || ''}`} label={`${g.item_label}: due ${g.due_on}`} type='amber' />)}
            </div>
          )}
        </section>
      )}
      {en.entries.length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, marginTop: 8 }}>
          <caption style={{ ...muted, textAlign: 'left' }}>Entries</caption>
          <thead><tr style={{ textAlign: 'left', color: theme.gray500 }}><th scope='col'>When</th><th scope='col'>What</th><th scope='col'>Value or note</th><th scope='col'>By</th><th scope='col'><span className='sr-only'>Actions</span></th></tr></thead>
          <tbody>
            {en.entries.map((x) => (
              <tr key={x.id} style={{ borderTop: `1px solid ${theme.border}`, textDecoration: x.voided ? 'line-through' : 'none', color: x.voided ? theme.gray500 : theme.navy }}>
                <td>{shortTime(x.performed_at)}</td>
                <td>{label(ENTRY_KINDS, x.kind)}{x.item_label && x.kind !== 'review' ? `: ${x.item_label}` : ''}</td>
                <td>{[x.value && `${x.value}${x.unit ? ` ${x.unit}` : ''}`, x.note].filter(Boolean).join(' · ')}{x.voided ? ` · entered in error: ${x.void_reason}` : ''}</td>
                <td>{x.by}</td>
                <td>{!x.voided && en.status === 'active' && <VoidEntry entry={x} repository={repository} notify={notify} onDone={onChange} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {en.status === 'active' && (f ? (
        <form onSubmit={record} aria-label={`Record for ${en.register_name}`} style={{ display: 'grid', gap: 8, marginTop: 10 }}>
          <div style={grid(160)}>
            <Select id={`cc-kind-${en.id}`} label='Record' value={f.kind} onChange={(v) => setF({ ...f, kind: v, itemCode: '' })} options={ENTRY_KINDS} />
            {f.kind !== 'review' && <Select id={`cc-item-${en.id}`} label='Item' value={f.itemCode} onChange={(v) => setF({ ...f, itemCode: v })}
              options={items.map((i) => ({ value: i.code, label: `${i.label}${i.unit ? ` (${i.unit})` : ''}` }))} placeholder={items.length ? 'Choose' : 'None in this register'} />}
            {f.kind !== 'review' && <Input id={`cc-value-${en.id}`} label={f.kind === 'measure' ? 'Value' : 'Result (optional)'} value={f.value} onChange={(v) => setF({ ...f, value: v })} />}
            <Input id={`cc-at-${en.id}`} label='When (blank = now)' type='datetime-local' value={f.performedAt} onChange={(v) => setF({ ...f, performedAt: v })} />
          </div>
          <Input id={`cc-note-${en.id}`} label={f.kind === 'review' ? 'Review note' : 'Note (optional)'} value={f.note} onChange={(v) => setF({ ...f, note: v })} />
          <div style={{ display: 'flex', gap: 8 }}>
            <TealBtn type='submit' disabled={busy}>Record</TealBtn>
            <GhostBtn onClick={() => { setF(null); setError('') }}>Cancel</GhostBtn>
          </div>
        </form>
      ) : ending ? (
        <form onSubmit={(e) => { e.preventDefault(); if (ending.reason.trim()) run(() => repository.endEnrolment({ enrolmentId: en.id, reason: ending.reason.trim() }), 'Enrolment ended.') }}
          aria-label='End enrolment' style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 10 }}>
          <Input id={`cc-end-${en.id}`} label='Reason' value={ending.reason} onChange={(v) => setEnding({ reason: v })} />
          <TealBtn type='submit' disabled={busy || !ending.reason.trim()}>End enrolment</TealBtn>
          <GhostBtn onClick={() => setEnding(null)}>Cancel</GhostBtn>
        </form>
      ) : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          <GhostBtn onClick={() => setF({ kind: 'measure', itemCode: '', value: '', note: '', performedAt: '' })}>Record</GhostBtn>
          <GhostBtn onClick={() => setEnding({ reason: '' })}>End enrolment</GhostBtn>
        </div>
      ))}
      {error && <div role='alert' style={{ color: theme.danger, fontSize: 13, marginTop: 6 }}>{error}</div>}
    </Card>
  )
}

function VoidEntry({ entry, repository, notify, onDone }) {
  const [reason, setReason] = useState(null)
  async function submit(e) {
    e.preventDefault()
    try {
      await repository.voidRegisterEntry({ entryId: entry.id, reason: reason.trim() })
      notify('Marked entered in error.')
      onDone()
    } catch (err) {
      console.error('[ChronicCare] void failed', err)
      notify(hospitalErrorMessage(err, 'Could not mark it. Try again.'), { type: 'error' })
    }
  }
  if (reason == null) return <GhostBtn onClick={() => setReason('')}>Entered in error</GhostBtn>
  return (
    <form onSubmit={submit} aria-label='Entered in error' style={{ display: 'flex', gap: 6, alignItems: 'flex-end', flexWrap: 'wrap' }}>
      <Input id={`ccv-${entry.id}`} label='Reason' value={reason} onChange={setReason} />
      <TealBtn type='submit' disabled={!reason.trim()}>Mark</TealBtn>
      <GhostBtn onClick={() => setReason(null)}>Cancel</GhostBtn>
    </form>
  )
}

function GapsPanel({ businessId, repository, notify, registers }) {
  const [key, setKey] = useState('')
  const gaps = useLoad(() => repository.careGaps({ businessId, registerKey: key || null }), `${businessId}:${key}`, { label: 'Care gaps' })
  const [busy, setBusy] = useState(false)
  async function create() {
    setBusy(true)
    try {
      const r = await repository.createRecalls({ businessId, registerKey: key || null })
      notify(`${r?.created ?? 0} recall(s) created.`)
      await gaps.reload()
    } catch (e) {
      console.error('[ChronicCare] recalls failed', e)
      notify(hospitalErrorMessage(e, 'Could not create the recalls. Try again.'), { type: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <Select id='cc-gap-reg' label='Register' value={key} onChange={setKey} options={registers.map((r) => ({ value: r.key, label: r.name }))} placeholder='All registers' />
        <div style={{ display: 'flex', gap: 8 }}>
          <GhostBtn onClick={gaps.reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
          <TealBtn onClick={create} disabled={busy || !(gaps.data || []).some((g) => !g.recall)}>Create recalls</TealBtn>
        </div>
      </div>
      {gaps.status === 'loading' && <Loading />}
      {gaps.status === 'error' && <ErrorState message={gaps.error} onRetry={gaps.reload} />}
      {gaps.status === 'ready' && gaps.data.length === 0 && <Empty icon={<HeartPulse size={40} />} message='No care gaps.' />}
      {gaps.status === 'ready' && gaps.data.length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <caption style={{ ...muted, textAlign: 'left' }}>Care gaps, oldest first</caption>
          <thead><tr style={{ textAlign: 'left', color: theme.gray500 }}><th scope='col'>Patient</th><th scope='col'>Register</th><th scope='col'>Due</th><th scope='col'>Since</th><th scope='col'>Recall</th></tr></thead>
          <tbody>
            {gaps.data.map((g, i) => (
              <tr key={i} style={{ borderTop: `1px solid ${theme.border}`, color: theme.navy }}>
                <td>{g.patient_name}<div style={muted}>{g.phone}</div></td>
                <td>{g.register_name}</td>
                <td>{g.item_label}</td>
                <td>{g.due_on}{g.last_at ? <div style={muted}>last {shortTime(g.last_at)}</div> : <div style={muted}>never recorded</div>}</td>
                <td>{g.recall ? <Pill label={RECALL_STATUS_LABEL[g.recall.status]} type={RECALL_STATUS_TONE[g.recall.status]} /> : <span style={muted}>None</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

function RecallsPanel({ businessId, repository, notify }) {
  const [status, setStatus] = useState('open')
  const list = useLoad(() => repository.recalls({ businessId, status }), `${businessId}:${status}`, { label: 'Recalls' })
  const [act, setAct] = useState(null) // { id, action, note, appointmentId }
  const [error, setError] = useState('')
  async function submit(e) {
    e.preventDefault()
    if (act.action === 'cancel' && !act.note.trim()) { setError('Give the reason.'); return }
    if (act.action === 'book' && !act.appointmentId) { setError('Choose the appointment booked in Care Coordination.'); return }
    setError('')
    try {
      await repository.recallAction({ recallId: act.id, action: act.action, details: act.action === 'book' ? { appointment_id: act.appointmentId } : { note: act.note || null } })
      notify({ book: 'Recall booked.', done: 'Recall done.', cancel: 'Recall cancelled.' }[act.action])
      setAct(null)
      list.reload()
    } catch (err) {
      console.error('[ChronicCare] recall action failed', err)
      setError(hospitalErrorMessage(err, 'Could not save this. Try again.'))
    }
  }
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <Tabs tabs={[{ key: 'open', label: 'Open' }, { key: 'all', label: 'All' }]} value={status} onChange={setStatus} label='Which recalls' idPrefix='rc' />
      {list.status === 'loading' && <Loading />}
      {list.status === 'error' && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.status === 'ready' && list.data.length === 0 && <Empty icon={<HeartPulse size={40} />} message='No recalls. Create them from the care gaps.' />}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
        {(list.data || []).map((r) => (
          <li key={r.id}>
            <Card style={{ padding: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <strong style={{ color: theme.navy }}>{r.patient_name} · {r.register_name}: {r.item_label}</strong>
                <Pill label={RECALL_STATUS_LABEL[r.status]} type={RECALL_STATUS_TONE[r.status]} />
              </div>
              <div style={muted}>Due {r.due_date}{r.phone ? ` · ${r.phone}` : ''}{r.close_reason ? ` · ${r.close_reason}` : ''}</div>
              {['due', 'booked'].includes(r.status) && (act?.id === r.id ? (
                <form onSubmit={submit} aria-label='Work the recall' style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 8 }}>
                  {act.action === 'book'
                    ? <BookPicker businessId={businessId} clientId={r.client_id} repository={repository} value={act.appointmentId} onChange={(v) => setAct({ ...act, appointmentId: v })} />
                    : <Input id={`rc-note-${r.id}`} label={act.action === 'cancel' ? 'Reason' : 'Note (optional)'} value={act.note} onChange={(v) => setAct({ ...act, note: v })} />}
                  <TealBtn type='submit'>Save</TealBtn>
                  <GhostBtn onClick={() => { setAct(null); setError('') }}>Cancel</GhostBtn>
                </form>
              ) : (
                <div role='group' aria-label='Actions' style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                  {r.status === 'due' && <GhostBtn onClick={() => setAct({ id: r.id, action: 'book', note: '', appointmentId: '' })}>Link appointment</GhostBtn>}
                  <GhostBtn onClick={() => setAct({ id: r.id, action: 'done', note: '' })}>Done</GhostBtn>
                  <GhostBtn onClick={() => setAct({ id: r.id, action: 'cancel', note: '' })}>Cancel recall</GhostBtn>
                </div>
              ))}
              {act?.id === r.id && error && <div role='alert' style={{ color: theme.danger, fontSize: 13, marginTop: 6 }}>{error}</div>}
            </Card>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The patient's upcoming hospital appointments (booked in Care Coordination), to link to a recall. */
function BookPicker({ businessId, clientId, repository, value, onChange }) {
  const appts = useLoad(() => repository.appointments({ businessId, from: new Date().toISOString().slice(0, 10) }), `${businessId}:${clientId}`, { label: 'Appointments' })
  const mine = (appts.data || []).filter((a) => a.client_id === clientId && ['pending', 'confirmed', 'arrived', 'checked_in'].includes(a.status))
  if (appts.status === 'loading') return <Loading />
  if (appts.status === 'error') return <ErrorState message={appts.error} onRetry={appts.reload} />
  return <Select id={`rc-appt-${clientId}`} label='Appointment' value={value} onChange={onChange}
    options={mine.map((a) => ({ value: a.id, label: shortTime(a.starts_at) }))} placeholder={mine.length ? 'Choose' : 'None booked: book it in Care Coordination first'} />
}
