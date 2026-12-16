// The employee's own record. Job details are kept by HR and shown read-only. Contact and emergency details are
// changed by the employee and apply at once; a change of name or date of birth waits for HR approval
// (hr_request_change decides which is which, and keeps the previous values for the audit trail).
// Onboarding tasks the employee completes themselves (reading a policy, providing a document) are ticked off here.
import { useState } from 'react'
import { DataTable, GhostBtn, Inp, Pill, TealBtn, Textarea } from '../../../components/ui'
import { CHANGE_REQUEST_FIELDS, EMPLOYEE_STATUS, EMPLOYMENT_TYPES, SENSITIVE_FIELDS, formatDate, fullName, hrErrorMessage, labelOf } from '../../hr/services/hrService'
import { Details, FormDialog, Grid, Muted, ResourceView, Section, StatusPill, useResource } from '../../hr/components/common'
import { CHANGE_STATUS, ChangeList } from '../../hr/components/RequestsPanel'
import { hrRepository } from '../../hr/repositories/hrRepository'

const CONTACT_FIELDS = Object.keys(CHANGE_REQUEST_FIELDS).filter((k) => !SENSITIVE_FIELDS.includes(k))
const TASK_KINDS = { task: 'Task', document: 'Provide a document', orientation: 'Orientation', policy: 'Read and confirm', account: 'Account set-up' }
const SELF_TASKS = ['policy', 'document']

// Only the fields that changed, as strings (or null to clear): what hr_request_change accepts.
export function changedValues(form, current, fields) {
  const out = {}
  for (const k of fields) {
    const next = String(form[k] ?? '').trim()
    const prev = String(current?.[k] ?? '').trim()
    if (next !== prev) out[k] = next === '' ? null : next
  }
  return out
}

export default function MyProfile({ employee: e, directory, showToast = () => {}, repo = hrRepository, onChanged }) {
  const data = useResource(async () => {
    const [details, changes, tasks] = await Promise.all([
      repo.employees.privateDetails(e.id), repo.changes.list(`employee_id=eq.${e.id}`), repo.onboarding.myTasks(e.id),
    ])
    return { details: details || {}, changes: changes || [], tasks: tasks || [] }
  }, [e.id, repo])
  const [form, setForm] = useState(null)
  const [busy, setBusy] = useState('')
  const current = { ...(data.data?.details || {}), first_name: e.first_name, last_name: e.last_name, preferred_name: e.preferred_name }

  async function withdraw(r) {
    setBusy(r.id)
    try { await repo.changes.cancel(r.id); showToast('Request withdrawn.'); data.reload() } catch (err) { console.error('[my-hr] withdraw change', err); showToast(hrErrorMessage(err), { type: 'error' }) } finally { setBusy('') }
  }
  async function completeTask(t) {
    setBusy(t.id)
    try { await repo.onboarding.completeMine(t.id, null); showToast('Done. HR can see it.'); data.reload() } catch (err) { console.error('[my-hr] onboarding task', err); showToast(hrErrorMessage(err), { type: 'error' }) } finally { setBusy('') }
  }

  return (
    <ResourceView resource={data} loadingText='Loading your details…'>
      {(d) => {
        const openTasks = d.tasks.filter((t) => t.status === 'pending')
        const pendingSensitive = d.changes.some((r) => r.status === 'pending')
        return (
          <>
            {d.tasks.length > 0 && (
              <Section title='Getting started' description={openTasks.length ? `${openTasks.length} of ${d.tasks.length} still to do.` : 'All done.'}>
                <DataTable rows={d.tasks} columns={[
                  { key: 'title', label: 'Task' }, { key: 'kind', label: 'Type', render: (t) => TASK_KINDS[t.kind] || t.kind },
                  { key: 'due_date', label: 'Due', render: (t) => formatDate(t.due_date) || '—' },
                  { key: 'status', label: 'Status', render: (t) => <Pill label={t.status === 'done' ? 'Done' : t.status === 'skipped' ? 'Not needed' : 'To do'} type={t.status === 'done' ? 'green' : t.status === 'skipped' ? 'gray' : 'amber'} /> },
                ]} actions={(t) => (t.status === 'pending' && SELF_TASKS.includes(t.kind)
                  ? <TealBtn onClick={() => completeTask(t)} disabled={busy === t.id}>{busy === t.id ? 'Saving…' : 'Mark done'}</TealBtn>
                  : t.status === 'pending' ? <Muted>HR completes this</Muted> : null)} />
              </Section>
            )}

            <Section title='My job' description='Kept by HR. Ask HR if something is wrong.'>
              <Details items={[
                ['Name', fullName(e)], e.preferred_name && ['Known as', e.preferred_name], ['Staff number', e.employee_number],
                ['Job title', e.job_title], ['Type', labelOf(EMPLOYMENT_TYPES, e.employment_type)],
                ['Department', directory?.department(e.department_id)], ['Team', directory?.team(e.team_id)],
                ['Line manager', e.manager_id ? directory?.name(e.manager_id) : ''],
                ['Started', formatDate(e.start_date)], ['Status', <StatusPill key='s' map={EMPLOYEE_STATUS} value={e.status} />],
                ['Work email', e.work_email], ['Work phone', e.work_phone],
              ]} />
            </Section>

            <Section title='Contact and emergency details' description='Changes apply straight away.'
              actions={<GhostBtn onClick={() => setForm({ kind: 'contact', ...Object.fromEntries(CONTACT_FIELDS.map((k) => [k, d.details[k] || ''])), reason: '' })}>Edit</GhostBtn>}>
              <Details items={CONTACT_FIELDS.map((k) => [CHANGE_REQUEST_FIELDS[k], d.details[k]])} />
            </Section>

            <Section title='Name and date of birth' description='A change is checked by HR before it applies.'
              actions={<GhostBtn disabled={pendingSensitive} onClick={() => setForm({ kind: 'identity', ...Object.fromEntries(SENSITIVE_FIELDS.map((k) => [k, current[k] || ''])), reason: '' })}>Request a change</GhostBtn>}>
              <Details items={SENSITIVE_FIELDS.map((k) => [CHANGE_REQUEST_FIELDS[k], k === 'date_of_birth' ? formatDate(current[k]) : current[k]])} />
              {pendingSensitive && <p style={{ margin: '10px 0 0', fontSize: 13 }}>A change is waiting for HR. You can make another once it is decided.</p>}
            </Section>

            {d.changes.length > 0 && (
              <Section title='My change history'>
                <DataTable rows={d.changes} pageSize={10} columns={[
                  { key: 'requested_at', label: 'Asked', render: (r) => formatDate(r.requested_at) },
                  { key: 'changes', label: 'Change', render: (r) => <ChangeList changes={r.changes} previous={r.previous} /> },
                  { key: 'status', label: 'Status', render: (r) => <StatusPill map={CHANGE_STATUS} value={r.status} /> },
                  { key: 'decision_note', label: 'Note', render: (r) => r.decision_note || '—' },
                ]} actions={(r) => (r.status === 'pending' ? <GhostBtn onClick={() => withdraw(r)} disabled={busy === r.id}>{busy === r.id ? 'Withdrawing…' : 'Withdraw'}</GhostBtn> : null)} />
              </Section>
            )}

            <FormDialog show={!!form} title={form?.kind === 'identity' ? 'Request a change of name or date of birth' : 'Edit contact details'}
              submitLabel={form?.kind === 'identity' ? 'Send to HR' : 'Save'} onClose={() => setForm(null)}
              onSubmit={async () => {
                const fields = form.kind === 'identity' ? SENSITIVE_FIELDS : CONTACT_FIELDS
                const changes = changedValues(form, form.kind === 'identity' ? current : d.details, fields)
                if (!Object.keys(changes).length) throw new Error('Nothing has changed')
                if (form.kind === 'identity' && String(form.reason || '').trim().length < 3) throw new Error('Say why, for example: marriage, or a correction to match your ID')
                const r = await repo.changes.request(e.id, changes, form.reason)
                showToast(r?.status === 'pending' ? 'Sent to HR. You will be notified of the decision.' : 'Saved.')
                data.reload(); onChanged?.(); return true
              }}>
              {form && (
                <>
                  <Grid>
                    {(form.kind === 'identity' ? SENSITIVE_FIELDS : CONTACT_FIELDS).map((k) => (
                      <Inp key={k} label={CHANGE_REQUEST_FIELDS[k]} type={k === 'date_of_birth' ? 'date' : k === 'personal_email' ? 'email' : 'text'}
                        value={form[k]} onChange={(v) => setForm((f) => ({ ...f, [k]: v }))} />
                    ))}
                  </Grid>
                  <div style={{ marginTop: 12 }}>
                    <Textarea label={form.kind === 'identity' ? 'Reason' : 'Note (optional)'} value={form.reason} onChange={(v) => setForm((f) => ({ ...f, reason: v }))} rows={2} />
                  </div>
                </>
              )}
            </FormDialog>
          </>
        )
      }}
    </ResourceView>
  )
}
