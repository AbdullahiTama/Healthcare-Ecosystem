// Performance pieces shared by HR (canManagePerformance), the line manager (My HR → Team) and the employee (My HR →
// Performance): objectives, appraisals and feedback. Row level security limits each list to the employee, their line
// manager and performance managers; appraisals move only through hr_submit_self_review / hr_complete_appraisal /
// hr_acknowledge_appraisal, and nobody completes their own review.
import { useState } from 'react'
import { DataTable, GhostBtn, Inp, Modal, Pill, Sel, TealBtn, Textarea, Toggle } from '../../../components/ui'
import { hrRepository } from '../repositories/hrRepository'
import { APPRAISAL_STATUS, OBJECTIVE_STATUS, formatDate, labelOf } from '../services/hrService'
import { Details, FormDialog, Grid, Muted, ResourceView, Section, StatusPill, useResource } from './common'

const pairs = (list) => list.map(([value, label]) => ({ value, label }))
const FEEDBACK_KINDS = [['praise', 'Praise'], ['feedback', 'Feedback'], ['concern', 'Concern']]

// mode: 'manage' (HR or line manager: set and change objectives) or 'self' (update progress only).
export function ObjectivesSection({ filter, employees = null, name = () => '', cycles = [], mode = 'manage', canAdd = true, showToast = () => {}, repo = hrRepository, title = 'Objectives' }) {
  const objectives = useResource(() => repo.performance.objectives(filter), [filter, repo])
  const [form, setForm] = useState(null)
  const self = mode === 'self'
  async function save() {
    const f = form
    if (!f.id && employees && !f.employee_id) throw new Error('Choose the employee')
    if (!self && (!f.title?.trim() || f.title.trim().length < 2)) throw new Error('Describe the objective')
    const progress = Number(f.progress)
    if (!Number.isInteger(progress) || progress < 0 || progress > 100) throw new Error('Progress is a whole number from 0 to 100')
    if (f.id) {
      await repo.performance.updateObjective(f.id, self ? { progress } : {
        title: f.title.trim(), description: f.description || null, due_date: f.due_date || null, weight: f.weight === '' ? null : Number(f.weight), progress, status: f.status, cycle_id: f.cycle_id || null,
      })
    } else {
      await repo.performance.addObjective({ employee_id: f.employee_id, title: f.title.trim(), description: f.description || null, due_date: f.due_date || null,
        weight: f.weight === '' ? null : Number(f.weight), cycle_id: f.cycle_id || null })
    }
    showToast('Saved'); objectives.reload()
  }
  const blank = { employee_id: '', title: '', description: '', due_date: '', weight: '', progress: '0', status: 'open', cycle_id: '' }
  return (
    <Section title={title} description={self ? 'What you are working towards. Update your progress as you go; your manager sets and changes the objectives.' : 'Objectives agreed with each person, with progress.'}
      actions={canAdd && <TealBtn onClick={() => setForm({ ...blank })}>Add objective</TealBtn>}>
      <ResourceView resource={objectives} loadingText='Loading objectives…'>
        {(rows) => (
          <DataTable rows={rows || []} empty={<Muted>No objectives yet.</Muted>} columns={[
            employees && { key: 'employee_id', label: 'Employee', render: (o) => name(o.employee_id) },
            { key: 'title', label: 'Objective', render: (o) => <span>{o.title}{o.description ? <><br /><Muted>{o.description}</Muted></> : null}</span> },
            { key: 'due_date', label: 'Due', render: (o) => formatDate(o.due_date) || '—' },
            { key: 'progress', label: 'Progress', render: (o) => (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <progress value={o.progress} max={100} aria-label={`${o.title}: ${o.progress}%`} style={{ width: 80 }} />{o.progress}%
              </span>
            ) },
            { key: 'status', label: 'Status', render: (o) => labelOf(OBJECTIVE_STATUS, o.status) },
          ].filter(Boolean)}
          actions={(o) => <GhostBtn onClick={() => setForm({ ...blank, ...o, weight: o.weight == null ? '' : String(o.weight), progress: String(o.progress), due_date: o.due_date || '', cycle_id: o.cycle_id || '', description: o.description || '' })} aria-label={`Update ${o.title}`}>{self ? 'Update progress' : 'Edit'}</GhostBtn>} />
        )}
      </ResourceView>
      <FormDialog show={!!form} title={form?.id ? (self ? 'Update progress' : 'Edit objective') : 'Add an objective'} onClose={() => setForm(null)} onSubmit={save}>
        {form && (self ? (
          <>
            <p style={{ marginTop: 0 }}>{form.title}</p>
            <Inp label='Progress (%)' type='number' value={form.progress} onChange={(v) => setForm((f) => ({ ...f, progress: v }))} />
          </>
        ) : (
          <div style={{ display: 'grid', gap: 12 }}>
            <Grid>
              {employees && !form.id && <Sel label='Employee' value={form.employee_id} onChange={(v) => setForm((f) => ({ ...f, employee_id: v }))} options={employees} placeholder='Choose…' />}
              <Inp label='Objective' value={form.title} onChange={(v) => setForm((f) => ({ ...f, title: v }))} />
              <Inp label='Due date' type='date' value={form.due_date} onChange={(v) => setForm((f) => ({ ...f, due_date: v }))} />
              <Inp label='Weight (%)' type='number' value={form.weight} onChange={(v) => setForm((f) => ({ ...f, weight: v }))} />
              {cycles.length > 0 && <Sel label='Review cycle' value={form.cycle_id} onChange={(v) => setForm((f) => ({ ...f, cycle_id: v }))} options={cycles.map((c) => ({ value: c.id, label: c.name }))} placeholder='None' />}
              {form.id && <Inp label='Progress (%)' type='number' value={form.progress} onChange={(v) => setForm((f) => ({ ...f, progress: v }))} />}
              {form.id && <Sel label='Status' value={form.status} onChange={(v) => setForm((f) => ({ ...f, status: v || 'open' }))} options={pairs(OBJECTIVE_STATUS)} placeholder='Open' />}
            </Grid>
            <Textarea label='Description' value={form.description} onChange={(v) => setForm((f) => ({ ...f, description: v }))} />
          </div>
        ))}
      </FormDialog>
    </Section>
  )
}

export function AppraisalsTable({ rows, name, cycleName, onOpen, showEmployee = true }) {
  return (
    <DataTable rows={rows} empty={<Muted>No reviews yet.</Muted>} onRowClick={onOpen} columns={[
      showEmployee && { key: 'employee_id', label: 'Employee', render: (a) => name(a.employee_id) },
      { key: 'cycle_id', label: 'Review', render: (a) => cycleName(a.cycle_id) },
      showEmployee && { key: 'reviewer_employee_id', label: 'Reviewer', render: (a) => name(a.reviewer_employee_id) || 'Performance team' },
      { key: 'status', label: 'Status', render: (a) => <StatusPill map={APPRAISAL_STATUS} value={a.status} /> },
      { key: 'overall_rating', label: 'Rating', render: (a) => (a.overall_rating ? `${a.overall_rating} of 5` : '—') },
    ].filter(Boolean)} actions={(a) => <GhostBtn onClick={(e) => { e.stopPropagation?.(); onOpen(a) }} aria-label={`Open review for ${name(a.employee_id)}`}>Open</GhostBtn>} />
  )
}

// One appraisal. mode 'review' lets the reviewer complete it; 'self' lets the employee submit their self review and
// acknowledge the completed one.
export function AppraisalDialog({ appraisal: a, name, cycleName, mode, onClose, onDone, repo = hrRepository }) {
  const [form, setForm] = useState({ text: '', rating: '', strengths: '', development: '', comment: '' })
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const canComplete = mode === 'review' && (a.status === 'self_review' || a.status === 'manager_review')
  const canSelf = mode === 'self' && a.status === 'self_review'
  const canAck = mode === 'self' && a.status === 'completed'
  async function submit() {
    if (canComplete) {
      if (form.text.trim().length < 3) throw new Error('Write the assessment')
      if (!form.rating) throw new Error('Choose a rating')
      await repo.performance.complete(a.id, { assessment: form.text.trim(), rating: form.rating, strengths: form.strengths, development: form.development })
      onDone('Review completed. They are notified.')
    } else if (canSelf) {
      if (form.text.trim().length < 3) throw new Error('Write your self review')
      await repo.performance.submitSelf(a.id, form.text.trim())
      onDone('Self review sent to your manager')
    } else if (canAck) {
      await repo.performance.acknowledge(a.id, form.comment.trim())
      onDone('Thank you. Your comments are recorded.')
    }
  }
  const action = canComplete ? 'Complete review' : canSelf ? 'Submit self review' : canAck ? 'Acknowledge' : null
  const body = (
    <div style={{ display: 'grid', gap: 12 }}>
      <Details items={[['Employee', name(a.employee_id)], ['Review', cycleName(a.cycle_id)], ['Status', APPRAISAL_STATUS[a.status]?.[0]],
        a.overall_rating && ['Rating', `${a.overall_rating} of 5`]]} />
      {a.self_assessment && <div><strong>Self review</strong><p style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{a.self_assessment}</p></div>}
      {a.manager_assessment && <div><strong>Assessment</strong><p style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{a.manager_assessment}</p></div>}
      {a.strengths && <div><strong>Strengths</strong><p style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{a.strengths}</p></div>}
      {a.development && <div><strong>Development</strong><p style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{a.development}</p></div>}
      {a.employee_comment && <div><strong>Employee’s comments</strong><p style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{a.employee_comment}</p></div>}
      {canComplete && (
        <>
          {a.status === 'self_review' && <Muted>The self review has not been submitted yet. You can still complete the review.</Muted>}
          <Textarea label='Assessment' value={form.text} onChange={set('text')} rows={5} />
          <Grid>
            <Sel label='Overall rating' value={form.rating} onChange={set('rating')} options={[['1', '1 · Below expectations'], ['2', '2 · Partly meets'], ['3', '3 · Meets expectations'], ['4', '4 · Exceeds'], ['5', '5 · Outstanding']].map(([value, label]) => ({ value, label }))} placeholder='Choose…' />
          </Grid>
          <Textarea label='Strengths' value={form.strengths} onChange={set('strengths')} />
          <Textarea label='Development' value={form.development} onChange={set('development')} />
        </>
      )}
      {canSelf && <Textarea label='Your self review' value={form.text} onChange={set('text')} rows={6} helperText='What went well, what was hard, and what support you need.' />}
      {canAck && <Textarea label='Your comments (optional)' value={form.comment} onChange={set('comment')} />}
    </div>
  )
  if (!action) return <Modal show onClose={onClose} title='Review'>{body}</Modal>
  return <FormDialog show title='Review' onClose={onClose} onSubmit={submit} submitLabel={action} wide>{body}</FormDialog>
}

// Feedback for one employee: shown to HR and the line manager; to the employee only when shared.
export function FeedbackSection({ employeeId, canGive = false, self = false, showToast = () => {}, repo = hrRepository }) {
  const feedback = useResource(() => repo.performance.feedback(employeeId), [employeeId, repo])
  const [form, setForm] = useState(null)
  return (
    <Section title='Feedback' description={self ? 'Feedback your manager or HR has shared with you.' : 'Notes on performance. Choose whether the employee sees each one.'}
      actions={canGive && <TealBtn onClick={() => setForm({ kind: 'praise', body: '', shared: true })}>Give feedback</TealBtn>}>
      <ResourceView resource={feedback} loadingText='Loading feedback…'>
        {(rows) => (
          <DataTable rows={rows || []} empty={<Muted>No feedback yet.</Muted>} columns={[
            { key: 'created_at', label: 'Date', render: (f) => formatDate(f.created_at) },
            { key: 'kind', label: 'Kind', render: (f) => <Pill label={labelOf(FEEDBACK_KINDS, f.kind)} type={f.kind === 'praise' ? 'green' : f.kind === 'concern' ? 'amber' : 'blue'} /> },
            { key: 'body', label: 'Feedback' },
            !self && { key: 'shared_with_employee', label: 'Shared', render: (f) => (f.shared_with_employee ? 'Yes' : 'No') },
          ].filter(Boolean)} />
        )}
      </ResourceView>
      <FormDialog show={!!form} title='Give feedback' onClose={() => setForm(null)}
        onSubmit={async () => {
          if (form.body.trim().length < 3) throw new Error('Write the feedback')
          await repo.performance.giveFeedback(employeeId, form.kind, form.body.trim(), form.shared)
          showToast('Feedback saved'); feedback.reload()
        }}>
        {form && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Sel label='Kind' value={form.kind} onChange={(v) => setForm((f) => ({ ...f, kind: v || 'feedback' }))} options={pairs(FEEDBACK_KINDS)} placeholder='Feedback' />
            <Textarea label='Feedback' value={form.body} onChange={(v) => setForm((f) => ({ ...f, body: v }))} rows={4} />
            <Toggle label='Share with the employee' value={form.shared} onChange={(v) => setForm((f) => ({ ...f, shared: v }))} />
          </div>
        )}
      </FormDialog>
    </Section>
  )
}
