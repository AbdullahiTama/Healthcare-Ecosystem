import { useState } from 'react'
import { CheckSquare, RefreshCw } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Input, Select, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { instantFromLocal, shortTime } from '../services/radiology'
import { PRIORITIES, PRIORITY_TONE, TASK_STATUS_LABEL, TASK_STATUS_TONE, TASK_ACTION_LABEL, taskActions, taskProblem } from '../services/continuity'
import { useLoad, Tabs, sectionTitle, muted, grid } from '../nursing/shared'
import PatientPicker from './PatientPicker'

// Clinical tasks (carehub_20270219): owner, priority, due time, status, escalation when overdue (the job tells the
// owner, then the department leads or the Owner), a completion note, and optionally a patient's visit.

const SCOPES = [{ key: 'mine', label: 'Mine' }, { key: 'created', label: 'I created' }]
const EMPTY = { title: '', detail: '', ownerUserId: '', priority: 'normal', dueAt: '', patient: null }

export default function TasksPanel({ businessId, canConfigure, repository, notify }) {
  const [scope, setScope] = useState('mine')
  const [closed, setClosed] = useState(false)
  const [form, setForm] = useState(null)
  const scopes = canConfigure ? [...SCOPES, { key: 'all', label: 'All open' }] : SCOPES
  const tasks = useLoad(() => repository.taskList({ businessId, scope, includeClosed: closed }), `${businessId}:${scope}:${closed}`, { label: 'Tasks', enabled: !!businessId })
  const members = useLoad(() => repository.careMembers(businessId), businessId, { label: 'Care team', enabled: !!businessId })
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Tabs tabs={scopes} value={scope} onChange={setScope} label='Which tasks' idPrefix='tasks' />
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <label style={{ fontSize: 13, color: theme.navy, display: 'inline-flex', gap: 6, alignItems: 'center', minHeight: 44 }}>
            <input type='checkbox' checked={closed} onChange={(e) => setClosed(e.target.checked)} /> Show finished
          </label>
          <GhostBtn onClick={tasks.reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
          {!form && <TealBtn onClick={() => setForm({ ...EMPTY })}>New task</TealBtn>}
        </div>
      </div>
      {form && <TaskForm form={form} setForm={setForm} members={members} businessId={businessId} repository={repository}
        onDone={() => { setForm(null); notify('Task created.'); tasks.reload() }} />}
      <div role='tabpanel' id='tasks-panel' aria-labelledby={`tasks-tab-${scope}`}>
        {tasks.status === 'loading' && <Loading />}
        {tasks.status === 'error' && <ErrorState message={tasks.error} onRetry={tasks.reload} />}
        {tasks.status === 'ready' && (tasks.data || []).length === 0 && <Empty icon={<CheckSquare size={40} />} message='No tasks here.' />}
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
          {(tasks.data || []).map((t) => (
            <li key={t.id}><TaskCard task={t} members={members.data || []} canConfigure={canConfigure} repository={repository} notify={notify} onChange={tasks.reload} /></li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function TaskForm({ form, setForm, members, businessId, repository, onDone }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k) => (v) => setForm({ ...form, [k]: v })
  const owners = (members.data || []).map((m) => ({ value: m.user_id, label: `${m.name}${m.me ? ' (me)' : ''} · ${m.role}` }))
  async function submit(e) {
    e.preventDefault()
    const problem = taskProblem(form)
    if (problem) { setError(problem); return }
    setBusy(true)
    setError('')
    try {
      await repository.createTask({ businessId, details: { title: form.title, detail: form.detail || null, owner_user_id: form.ownerUserId || null,
        priority: form.priority, due_at: instantFromLocal(form.dueAt), patient_id: form.patient?.patientId || null } })
      onDone()
    } catch (err) {
      console.error('[Tasks] create failed', err)
      setError(hospitalErrorMessage(err, 'Could not create the task. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: 16 }}>
      <form onSubmit={submit} aria-label='New task' style={{ display: 'grid', gap: 10 }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>New task</h2>
        <Input id='task-title' label='Task' value={form.title} onChange={set('title')} required />
        <div style={grid(180)}>
          <Select id='task-owner' label='Owner' value={form.ownerUserId} onChange={set('ownerUserId')} options={owners} placeholder='Me' />
          <Select id='task-priority' label='Priority' value={form.priority} onChange={set('priority')} options={PRIORITIES} placeholder='Normal' />
          <Input id='task-due' label='Due' type='datetime-local' value={form.dueAt} onChange={set('dueAt')} required />
        </div>
        <Textarea id='task-detail' label='Detail (optional)' value={form.detail} onChange={set('detail')} rows={2} />
        <PatientPicker businessId={businessId} repository={repository} needVisit idPrefix='task-pt' label='Patient (optional)' onPick={(p) => setForm((f) => ({ ...f, patient: p }))} />
        {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <TealBtn type='submit' disabled={busy}>{busy ? 'Saving…' : 'Create task'}</TealBtn>
          <GhostBtn onClick={() => setForm(null)}>Cancel</GhostBtn>
        </div>
      </form>
    </Card>
  )
}

function TaskCard({ task: t, members, canConfigure, repository, notify, onChange }) {
  const [mode, setMode] = useState(null)
  const [note, setNote] = useState('')
  const [owner, setOwner] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const actions = taskActions(t, { canConfigure })
  async function act(action) {
    if ((action === 'complete' || action === 'cancel' || action === 'reassign') && mode !== action) { setMode(action); setNote(''); setError(''); return }
    setBusy(true)
    setError('')
    try {
      await repository.updateTask({ taskId: t.id, action, note: note || null, ownerUserId: action === 'reassign' ? owner || null : null })
      notify(action === 'complete' ? 'Task completed.' : action === 'start' ? 'Task started.' : action === 'cancel' ? 'Task cancelled.' : 'Task passed on.')
      setMode(null)
      onChange()
    } catch (err) {
      console.error('[Tasks] update failed', err)
      setError(hospitalErrorMessage(err, 'That did not work. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: '12px 14px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div>
          <div style={{ fontWeight: 800, color: theme.navy }}>{t.title}</div>
          <div style={muted}>
            {t.owner_name}{t.mine ? ' (you)' : ''} · due {shortTime(t.due_at)}{t.patient_name ? ` · ${t.patient_name}${t.reg_no ? ` ${t.reg_no}` : ''}` : ''} · from {t.created_by_name}
          </div>
          {t.detail && <div style={{ fontSize: 13, color: theme.navy, marginTop: 4 }}>{t.detail}</div>}
          {t.completion_note && <div style={{ fontSize: 13, color: theme.navy, marginTop: 4 }}>Done: {t.completion_note}</div>}
          {t.cancel_reason && <div style={{ fontSize: 13, color: theme.navy, marginTop: 4 }}>Cancelled: {t.cancel_reason}</div>}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {t.overdue && <Pill label={t.escalation_level >= 2 ? 'Overdue · escalated' : 'Overdue'} type='red' />}
          <Pill label={PRIORITIES.find((p) => p.value === t.priority)?.label || t.priority} type={PRIORITY_TONE[t.priority] || 'gray'} />
          <Pill label={TASK_STATUS_LABEL[t.status] || t.status} type={TASK_STATUS_TONE[t.status] || 'gray'} />
        </div>
      </div>
      {actions.length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
          {actions.map((a) => <GhostBtn key={a} onClick={() => act(a)} disabled={busy} aria-label={`${TASK_ACTION_LABEL[a]}: ${t.title}`}>{TASK_ACTION_LABEL[a]}</GhostBtn>)}
        </div>
      )}
      {mode && (
        <form onSubmit={(e) => { e.preventDefault(); act(mode) }} style={{ display: 'grid', gap: 8, marginTop: 8 }} aria-label={TASK_ACTION_LABEL[mode]}>
          {mode === 'reassign' && (
            <Select id={`task-${t.id}-owner`} label='New owner' value={owner} onChange={setOwner} required
              options={members.filter((m) => m.user_id !== t.owner_user_id).map((m) => ({ value: m.user_id, label: `${m.name} · ${m.role}` }))} />
          )}
          <Textarea id={`task-${t.id}-note`} label={mode === 'complete' ? 'What was done' : mode === 'cancel' ? 'Why is it cancelled' : 'Why is it passed on'}
            value={note} onChange={setNote} rows={2} required />
          <div style={{ display: 'flex', gap: 8 }}>
            <TealBtn type='submit' disabled={busy}>{TASK_ACTION_LABEL[mode]}</TealBtn>
            <GhostBtn onClick={() => setMode(null)}>Back</GhostBtn>
          </div>
        </form>
      )}
      {error && <div role='alert' style={{ color: theme.danger, fontSize: 13, marginTop: 6 }}>{error}</div>}
    </Card>
  )
}
