// Onboarding: reusable checklists (templates) and each new starter's tasks: documents to collect, orientation,
// policies to read and their CareHub login. The login task completes itself when a login is linked; activating the
// employee (onboarding → active) is an HR action in their record, so it is dated and audited.
import { useMemo, useState } from 'react'
import { DataTable, GhostBtn, Inp, Pill, Sel, TealBtn } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { hrRepository } from '../repositories/hrRepository'
import { formatDate, hrErrorMessage } from '../services/hrService'
import { FormDialog, Grid, Muted, ResourceView, Section, useResource } from './common'
import { useDirectory } from './useDirectory'

const KINDS = [['task', 'Task'], ['document', 'Collect a document'], ['orientation', 'Orientation'], ['policy', 'Read a policy'], ['account', 'CareHub login']]
const kindLabel = (k) => (KINDS.find(([v]) => v === k) || [k, k])[1]
const TASK_STATUS = { pending: ['To do', 'amber'], done: ['Done', 'green'], skipped: ['Skipped', 'gray'] }

// Template items as edited: a list of { title, kind, due_days } with due_days kept as text while typing.
export function templateProblems(items) {
  if (!items.length) return 'Add at least one item'
  for (const [i, it] of items.entries()) {
    if (!it.title?.trim() || it.title.trim().length < 2) return `Item ${i + 1} needs a title`
    const n = Number(it.due_days)
    if (it.due_days !== '' && (!Number.isInteger(n) || n < -365 || n > 365)) return `Item ${i + 1}: days from the start date must be a whole number`
  }
  return ''
}

export default function OnboardingPanel({ businessId, showToast, today, repo = hrRepository }) {
  const dir = useDirectory(businessId, repo)
  const templates = useResource(() => repo.onboarding.templates(businessId), [businessId, repo])
  const tasks = useResource(() => repo.onboarding.tasks(businessId), [businessId, repo])
  const [tpl, setTpl] = useState(null)
  const [start, setStart] = useState(null)
  const [task, setTask] = useState(null)
  const [showDone, setShowDone] = useState(false)

  async function saveTemplate() {
    const p = templateProblems(tpl.items)
    if (!tpl.name?.trim() || tpl.name.trim().length < 2) throw new Error('Name the checklist')
    if (p) throw new Error(p)
    const items = tpl.items.map((it) => ({ title: it.title.trim(), kind: it.kind || 'task', due_days: it.due_days === '' ? 0 : Number(it.due_days) }))
    await repo.onboarding.saveTemplate(businessId, { name: tpl.name.trim(), items, active: tpl.active !== false }, tpl.id)
    showToast('Checklist saved'); templates.reload()
  }
  async function setStatus(t, status) {
    try { await repo.onboarding.setStatus(t.id, status, t.note); showToast(status === 'done' ? 'Marked done' : status === 'skipped' ? 'Skipped' : 'Reopened'); tasks.reload() } catch (e) { showToast(hrErrorMessage(e), { type: 'error' }) }
  }

  return (
    <ResourceView resource={dir} loadingText='Loading…'>
      {(d) => (
        <>
          <OnboardingTasks d={d} tasks={tasks} today={today} showDone={showDone} setShowDone={setShowDone} setStatus={setStatus}
            onStart={() => setStart({ employee_id: '', template_id: '' })} onAdd={() => setTask({ employee_id: '', title: '', kind: 'task', due_date: '' })} />
          <Section title='Checklists' description='Reusable onboarding checklists. Due dates are counted from each starter’s start date.'
            actions={<TealBtn onClick={() => setTpl({ name: '', items: [{ title: '', kind: 'task', due_days: '0' }], active: true })}>New checklist</TealBtn>}>
            <ResourceView resource={templates} loadingText='Loading checklists…'>
              {(rows) => (
                <DataTable rows={rows || []} empty={<Muted>No checklists yet.</Muted>} columns={[
                  { key: 'name', label: 'Checklist' },
                  { key: 'items', label: 'Items', render: (t) => (t.items || []).length },
                  { key: 'active', label: 'Status', render: (t) => <Pill label={t.active ? 'In use' : 'Switched off'} type={t.active ? 'green' : 'gray'} /> },
                ]} actions={(t) => <GhostBtn onClick={() => setTpl({ ...t, items: (t.items || []).map((it) => ({ ...it, due_days: String(it.due_days ?? 0) })) })} aria-label={`Edit ${t.name}`}>Edit</GhostBtn>} />
              )}
            </ResourceView>
          </Section>

          <FormDialog show={!!tpl} title={tpl?.id ? 'Edit checklist' : 'New checklist'} onClose={() => setTpl(null)} onSubmit={saveTemplate} wide>
            {tpl && (
              <div style={{ display: 'grid', gap: 12 }}>
                <Inp label='Checklist name' value={tpl.name} onChange={(v) => setTpl((x) => ({ ...x, name: v }))} />
                {tpl.items.map((it, i) => (
                  <fieldset key={i} style={{ border: `1px solid ${theme.border}`, borderRadius: 8, padding: 10 }}>
                    <legend style={{ fontSize: 12, fontWeight: 700 }}>Item {i + 1}</legend>
                    <Grid min={180}>
                      <Inp label={`Item ${i + 1} title`} value={it.title} onChange={(v) => setTpl((x) => ({ ...x, items: x.items.map((y, j) => (j === i ? { ...y, title: v } : y)) }))} />
                      <Sel label={`Item ${i + 1} kind`} value={it.kind} onChange={(v) => setTpl((x) => ({ ...x, items: x.items.map((y, j) => (j === i ? { ...y, kind: v || 'task' } : y)) }))} options={KINDS.map(([value, label]) => ({ value, label }))} placeholder='Task' />
                      <Inp label={`Item ${i + 1} due (days from start)`} type='number' value={it.due_days} onChange={(v) => setTpl((x) => ({ ...x, items: x.items.map((y, j) => (j === i ? { ...y, due_days: v } : y)) }))} />
                    </Grid>
                    <GhostBtn type='button' onClick={() => setTpl((x) => ({ ...x, items: x.items.filter((_, j) => j !== i) }))} aria-label={`Remove item ${i + 1}`}>Remove</GhostBtn>
                  </fieldset>
                ))}
                <div><GhostBtn type='button' onClick={() => setTpl((x) => ({ ...x, items: [...x.items, { title: '', kind: 'task', due_days: '0' }] }))}>Add item</GhostBtn></div>
              </div>
            )}
          </FormDialog>

          <FormDialog show={!!start} title='Start onboarding' submitLabel='Start' onClose={() => setStart(null)}
            onSubmit={async () => {
              if (!start.employee_id || !start.template_id) throw new Error('Choose the employee and the checklist')
              const n = await repo.onboarding.start(start.employee_id, start.template_id)
              showToast(`${Number(n) || 0} tasks added`); tasks.reload()
            }}>
            {start && (
              <Grid>
                <Sel label='Employee' value={start.employee_id} onChange={(v) => setStart((x) => ({ ...x, employee_id: v }))} options={d.options(d.employees.filter((e) => e.status === 'onboarding' || e.status === 'active'))} placeholder='Choose…' />
                <Sel label='Checklist' value={start.template_id} onChange={(v) => setStart((x) => ({ ...x, template_id: v }))} options={(templates.data || []).filter((t) => t.active).map((t) => ({ value: t.id, label: t.name }))} placeholder='Choose…' />
              </Grid>
            )}
          </FormDialog>

          <FormDialog show={!!task} title='Add a task' onClose={() => setTask(null)}
            onSubmit={async () => {
              if (!task.employee_id) throw new Error('Choose the employee')
              if (!task.title?.trim() || task.title.trim().length < 2) throw new Error('Describe the task')
              await repo.onboarding.addTask(task.employee_id, { title: task.title.trim(), kind: task.kind, due_date: task.due_date || null })
              showToast('Task added'); tasks.reload()
            }}>
            {task && (
              <Grid>
                <Sel label='Employee' value={task.employee_id} onChange={(v) => setTask((x) => ({ ...x, employee_id: v }))} options={d.options()} placeholder='Choose…' />
                <Inp label='Task' value={task.title} onChange={(v) => setTask((x) => ({ ...x, title: v }))} />
                <Sel label='Kind' value={task.kind} onChange={(v) => setTask((x) => ({ ...x, kind: v || 'task' }))} options={KINDS.map(([value, label]) => ({ value, label }))} placeholder='Task' />
                <Inp label='Due date' type='date' value={task.due_date} onChange={(v) => setTask((x) => ({ ...x, due_date: v }))} />
              </Grid>
            )}
          </FormDialog>
        </>
      )}
    </ResourceView>
  )
}

function OnboardingTasks({ d, tasks, today, showDone, setShowDone, setStatus, onStart, onAdd }) {
  const rows = useMemo(() => (tasks.data || []).filter((t) => showDone || t.status === 'pending'), [tasks.data, showDone])
  return (
    <Section title='Onboarding tasks' description='What each new starter still has to complete. Overdue tasks are reminded daily.'
      actions={(
        <>
          <GhostBtn onClick={() => setShowDone(!showDone)} aria-pressed={showDone}>{showDone ? 'Hide completed' : 'Show completed'}</GhostBtn>
          <GhostBtn onClick={onAdd}>Add task</GhostBtn>
          <TealBtn onClick={onStart}>Start onboarding</TealBtn>
        </>
      )}>
      <ResourceView resource={tasks} loadingText='Loading tasks…'>
        {() => (
          <DataTable rows={rows} pageSize={25} empty={<Muted>No open onboarding tasks.</Muted>} columns={[
            { key: 'employee_id', label: 'Employee', sortable: true, sortValue: (t) => d.name(t.employee_id), render: (t) => d.name(t.employee_id) },
            { key: 'title', label: 'Task', render: (t) => <span>{t.title}<br /><Muted>{kindLabel(t.kind)}</Muted></span> },
            { key: 'due_date', label: 'Due', sortable: true, render: (t) => (t.due_date ? <span>{formatDate(t.due_date)} {t.status === 'pending' && t.due_date < today ? <Pill label='Overdue' type='red' /> : null}</span> : '—') },
            { key: 'status', label: 'Status', render: (t) => <Pill label={TASK_STATUS[t.status]?.[0]} type={TASK_STATUS[t.status]?.[1]} /> },
          ]} actions={(t) => (t.status === 'pending' ? (
            <>
              <TealBtn onClick={() => setStatus(t, 'done')} aria-label={`Mark ${t.title} done`}>Done</TealBtn>
              <GhostBtn onClick={() => setStatus(t, 'skipped')} aria-label={`Skip ${t.title}`}>Skip</GhostBtn>
            </>
          ) : <GhostBtn onClick={() => setStatus(t, 'pending')} aria-label={`Reopen ${t.title}`}>Reopen</GhostBtn>)} />
        )}
      </ResourceView>
    </Section>
  )
}
