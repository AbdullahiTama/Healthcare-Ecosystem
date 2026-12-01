import { useState } from 'react'
import { ArrowLeft, Repeat, RefreshCw } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Input, Select, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { instantFromLocal, shortTime } from '../services/radiology'
import { SHIFTS, RISKS, RISK_TONE, PRIORITIES, HANDOVER_STATUS_LABEL, HANDOVER_STATUS_TONE, handoverItemProblem, dayOf } from '../services/continuity'
import { useLoad, Tabs, sectionTitle, muted, grid } from '../nursing/shared'
import PatientPicker from './PatientPicker'

// Structured handover (carehub_20270219): for a shift, from one nurse or doctor to a named one, one entry per patient in
// SBAR form (situation, background, assessment, recommendation) with a risk flag and optionally a task for the
// receiver. Given handovers cannot change; the receiver acknowledges. Not a chat.

const SCOPES = [{ key: 'mine', label: 'Mine' }, { key: 'all', label: 'All recent' }]

export default function HandoverPanel({ businessId, modules, canConfigure, repository, notify }) {
  const [scope, setScope] = useState('mine')
  const [openId, setOpenId] = useState(null)
  const [creating, setCreating] = useState(false)
  const list = useLoad(() => repository.handoverList({ businessId, scope }), `${businessId}:${scope}`, { label: 'Handover', enabled: !!businessId })
  const canGive = modules.includes('triage') || modules.includes('doctor')
  if (openId) return <HandoverView id={openId} businessId={businessId} repository={repository} notify={notify} onBack={() => { setOpenId(null); list.reload() }} />
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Tabs tabs={SCOPES} value={scope} onChange={setScope} label='Which handovers' idPrefix='ho' />
        <div style={{ display: 'flex', gap: 8 }}>
          <GhostBtn onClick={list.reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
          {canGive && !creating && <TealBtn onClick={() => setCreating(true)}>Start a handover</TealBtn>}
        </div>
      </div>
      {creating && <NewHandover businessId={businessId} repository={repository} onCancel={() => setCreating(false)}
        onDone={(h) => { setCreating(false); setOpenId(h.id) }} />}
      <div role='tabpanel' id='ho-panel' aria-labelledby={`ho-tab-${scope}`}>
        {list.status === 'loading' && <Loading />}
        {list.status === 'error' && <ErrorState message={list.error} onRetry={list.reload} />}
        {list.status === 'ready' && (list.data || []).length === 0 && <Empty icon={<Repeat size={40} />} message={canConfigure && !canGive ? 'No handovers yet.' : 'No handovers for you.'} />}
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
          {(list.data || []).map((h) => (
            <li key={h.id}>
              <Card style={{ padding: '12px 14px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <div>
                  <div style={{ fontWeight: 800, color: theme.navy }}>{SHIFTS.find((s) => s.value === h.shift)?.label} · {h.shift_date}{h.unit_name ? ` · ${h.unit_name}` : ''}</div>
                  <div style={muted}>{h.from_name} → {h.to_name} · {h.item_count} patient(s){h.high_risk ? ` · ${h.high_risk} high risk` : ''}</div>
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  {h.for_me && h.status === 'given' && <Pill label='To acknowledge' type='red' />}
                  <Pill label={HANDOVER_STATUS_LABEL[h.status]} type={HANDOVER_STATUS_TONE[h.status]} />
                  <TealBtn onClick={() => setOpenId(h.id)} aria-label={`Open the handover from ${h.from_name}`}>Open</TealBtn>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function NewHandover({ businessId, repository, onCancel, onDone }) {
  const members = useLoad(() => repository.careMembers(businessId), businessId, { label: 'Care team' })
  const units = useLoad(() => repository.visitUnits(businessId), businessId, { label: 'Departments' })
  const [form, setForm] = useState({ shift: '', shiftDate: dayOf(new Date().toISOString()), toUserId: '', unitId: '', summary: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const receivers = (members.data || []).filter((m) => !m.me && (m.modules || []).some((x) => x === 'triage' || x === 'doctor'))
  async function submit(e) {
    e.preventDefault()
    if (!form.shift || !form.toUserId) { setError('Choose the shift and who receives the handover.'); return }
    setBusy(true)
    setError('')
    try {
      onDone(await repository.createHandover({ businessId, details: { shift: form.shift, shift_date: form.shiftDate, to_user_id: form.toUserId,
        unit_id: form.unitId || null, summary: form.summary || null } }))
    } catch (err) {
      console.error('[Handover] create failed', err)
      setError(hospitalErrorMessage(err, 'Could not start the handover. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: 16 }}>
      <form onSubmit={submit} aria-label='Start a handover' style={{ display: 'grid', gap: 10 }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>Start a handover</h2>
        {members.status === 'error' && <ErrorState message={members.error} onRetry={members.reload} />}
        <div style={grid(180)}>
          <Select id='ho-shift' label='Shift' value={form.shift} onChange={(v) => setForm({ ...form, shift: v })} options={SHIFTS} required />
          <Input id='ho-date' label='Date' type='date' value={form.shiftDate} onChange={(v) => setForm({ ...form, shiftDate: v })} />
          <Select id='ho-to' label='Handing over to' value={form.toUserId} onChange={(v) => setForm({ ...form, toUserId: v })}
            options={receivers.map((m) => ({ value: m.user_id, label: `${m.name} · ${m.role}` }))} required />
          <Select id='ho-unit' label='Department (optional)' value={form.unitId} onChange={(v) => setForm({ ...form, unitId: v })}
            options={(units.data || []).map((u) => ({ value: u.id, label: u.name }))} placeholder='Whole hospital' />
        </div>
        <Textarea id='ho-summary' label='Summary of the shift (optional)' value={form.summary} onChange={(v) => setForm({ ...form, summary: v })} rows={2} />
        {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <TealBtn type='submit' disabled={busy}>Start</TealBtn>
          <GhostBtn onClick={onCancel}>Cancel</GhostBtn>
        </div>
      </form>
    </Card>
  )
}

const EMPTY_ITEM = { patient: null, situation: '', background: '', assessment: '', recommendation: '', risk: 'routine', taskTitle: '', taskDueAt: '', taskPriority: 'normal' }

function HandoverView({ id, businessId, repository, notify, onBack }) {
  const load = useLoad(() => repository.handoverDetail(id), id, { label: 'Handover' })
  const [item, setItem] = useState(null)
  const [ack, setAck] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const h = load.data
  const editable = h.mine && h.status === 'draft'
  const set = (k) => (v) => setItem({ ...item, [k]: v })

  async function run(fn, done) {
    setBusy(true)
    setError('')
    try {
      await fn()
      if (done) notify(done)
      load.reload()
      return true
    } catch (err) {
      console.error('[Handover] action failed', err)
      setError(hospitalErrorMessage(err, 'That did not work. Try again.'))
      return false
    } finally {
      setBusy(false)
    }
  }
  async function saveItem(e) {
    e.preventDefault()
    const problem = handoverItemProblem({ ...item, patientId: item.patient?.patientId })
    if (problem) { setError(problem); return }
    const ok = await run(() => repository.saveHandoverItem({ handoverId: h.id, item: { patient_id: item.patient.patientId, situation: item.situation,
      background: item.background || null, assessment: item.assessment || null, recommendation: item.recommendation, risk: item.risk,
      task_title: item.taskTitle || null, task_due_at: item.taskDueAt ? instantFromLocal(item.taskDueAt) : null, task_priority: item.taskTitle ? item.taskPriority : null } }), 'Entry saved.')
    if (ok) setItem(null)
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <GhostBtn onClick={onBack} style={{ justifySelf: 'start' }}><ArrowLeft size={13} aria-hidden='true' /> Handovers</GhostBtn>
      <Card style={{ padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 900, color: theme.navy, margin: 0 }}>{SHIFTS.find((s) => s.value === h.shift)?.label} handover · {h.shift_date}</h2>
            <div style={muted}>{h.from_name} → {h.to_name}{h.unit_name ? ` · ${h.unit_name}` : ''}{h.given_at ? ` · given ${shortTime(h.given_at)}` : ''}</div>
            {h.summary && <div style={{ fontSize: 13, color: theme.navy, marginTop: 6 }}>{h.summary}</div>}
            {h.acknowledged_at && <div style={{ fontSize: 13, color: theme.navy, marginTop: 6 }}>Acknowledged {shortTime(h.acknowledged_at)}{h.ack_note ? `: ${h.ack_note}` : ''}</div>}
          </div>
          <Pill label={HANDOVER_STATUS_LABEL[h.status]} type={HANDOVER_STATUS_TONE[h.status]} />
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          {editable && !item && <GhostBtn onClick={() => setItem({ ...EMPTY_ITEM })}>Add a patient</GhostBtn>}
          {editable && <TealBtn disabled={busy || !h.items?.length} onClick={() => run(() => repository.giveHandover(h.id), 'Handover given.')}>Give handover</TealBtn>}
        </div>
        {h.for_me && h.status === 'given' && (
          <form style={{ display: 'grid', gap: 8, marginTop: 10 }} aria-label='Acknowledge the handover'
            onSubmit={(e) => { e.preventDefault(); run(() => repository.acknowledgeHandover({ handoverId: h.id, note: ack || null }), 'Handover acknowledged.') }}>
            <Input id='ho-ack' label='Note (optional)' value={ack} onChange={setAck} />
            <TealBtn type='submit' disabled={busy} style={{ justifySelf: 'start' }}>I have read it: acknowledge</TealBtn>
          </form>
        )}
        {error && <div role='alert' style={{ color: theme.danger, fontSize: 13, marginTop: 8 }}>{error}</div>}
      </Card>
      {item && (
        <Card style={{ padding: 16 }}>
          <form onSubmit={saveItem} aria-label='Handover entry' style={{ display: 'grid', gap: 10 }}>
            <h3 style={{ ...sectionTitle, margin: 0 }}>Patient entry (SBAR)</h3>
            <PatientPicker businessId={businessId} repository={repository} needVisit idPrefix='ho-pt' onPick={(p) => setItem((x) => ({ ...x, patient: p }))} />
            <Textarea id='ho-s' label='Situation' value={item.situation} onChange={set('situation')} rows={2} required />
            <Textarea id='ho-b' label='Background' value={item.background} onChange={set('background')} rows={2} />
            <Textarea id='ho-a' label='Assessment' value={item.assessment} onChange={set('assessment')} rows={2} />
            <Textarea id='ho-r' label='Recommendation (what the receiver should do)' value={item.recommendation} onChange={set('recommendation')} rows={2} required />
            <div style={grid(180)}>
              <Select id='ho-risk' label='Risk' value={item.risk} onChange={set('risk')} options={RISKS} placeholder='Routine' />
              <Input id='ho-task' label='Task for the receiver (optional)' value={item.taskTitle} onChange={set('taskTitle')} />
              <Input id='ho-task-due' label='Task due' type='datetime-local' value={item.taskDueAt} onChange={set('taskDueAt')} />
              <Select id='ho-task-pri' label='Task priority' value={item.taskPriority} onChange={set('taskPriority')} options={PRIORITIES} placeholder='Normal' />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <TealBtn type='submit' disabled={busy}>Save entry</TealBtn>
              <GhostBtn onClick={() => setItem(null)}>Cancel</GhostBtn>
            </div>
          </form>
        </Card>
      )}
      {(h.items || []).length === 0 && <Empty message='No patients in this handover yet.' />}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
        {(h.items || []).map((x) => (
          <li key={x.id}>
            <Card style={{ padding: '12px 14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ fontWeight: 800, color: theme.navy }}>{x.name} <span style={muted}>{x.reg_no}</span></div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <Pill label={RISKS.find((r) => r.value === x.risk)?.label} type={RISK_TONE[x.risk]} />
                  {editable && <GhostBtn onClick={() => run(() => repository.removeHandoverItem(x.id), 'Entry removed.')} disabled={busy} aria-label={`Remove ${x.name}`}>Remove</GhostBtn>}
                </div>
              </div>
              <dl style={{ margin: '6px 0 0', display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '2px 10px', fontSize: 13, color: theme.navy }}>
                <dt style={muted}>Situation</dt><dd style={{ margin: 0 }}>{x.situation}</dd>
                {x.background && <><dt style={muted}>Background</dt><dd style={{ margin: 0 }}>{x.background}</dd></>}
                {x.assessment && <><dt style={muted}>Assessment</dt><dd style={{ margin: 0 }}>{x.assessment}</dd></>}
                <dt style={muted}>Recommendation</dt><dd style={{ margin: 0 }}>{x.recommendation}</dd>
                {x.task_title && <><dt style={muted}>Task</dt><dd style={{ margin: 0 }}>{x.task_title} · due {shortTime(x.task_due_at)}{x.task_id ? ' · created' : ''}</dd></>}
              </dl>
            </Card>
          </li>
        ))}
      </ul>
      {h.hidden_items > 0 && <div style={muted}>{h.hidden_items} entr{h.hidden_items === 1 ? 'y is' : 'ies are'} for departments you do not cover.</div>}
    </div>
  )
}
