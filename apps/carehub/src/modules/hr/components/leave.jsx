// Leave pieces shared by HR, the line manager's Team view and My HR: the request form, balances, the request table
// and the decision dialog. Who may request, decide or cancel, the working-day count, overlaps and balances are all
// checked by hr_request_leave / hr_decide_leave / hr_cancel_leave; sickness is visible only to the employee and HR
// administration (row level security), so it never appears in an approver's list.
import { useState } from 'react'
import { DataTable, GhostBtn, Inp, Pill, Sel, TealBtn, Textarea } from '../../../components/ui'
import { hrRepository } from '../repositories/hrRepository'
import { LEAVE_STATUS, formatDate, hrErrorMessage, leaveProblems } from '../services/hrService'
import { DecisionDialog, Details, FormDialog, FormError, Grid, Muted, ResourceView, StatusPill, useResource } from './common'

const num = (v) => Number(v || 0).toLocaleString('en-GB', { maximumFractionDigits: 2 })

export function BalancesTable({ employeeId, year, repo = hrRepository }) {
  const balances = useResource(() => repo.leave.balances(employeeId, year), [employeeId, year, repo])
  return (
    <ResourceView resource={balances} loadingText='Loading balances…'>
      {(rows) => (
        <DataTable rows={(rows || []).map((r) => ({ ...r, id: r.leave_type_id }))} empty={<Muted>No leave types are set up yet.</Muted>} columns={[
          { key: 'name', label: 'Leave' },
          { key: 'entitlement', label: 'Entitlement', render: (r) => (r.counts_against_balance ? `${num(r.entitlement)} days` : 'Not limited') },
          { key: 'used', label: 'Taken', render: (r) => `${num(r.used)} days` },
          { key: 'pending', label: 'Waiting approval', render: (r) => `${num(r.pending)} days` },
          { key: 'remaining', label: 'Left', render: (r) => (r.counts_against_balance ? <strong>{num(r.remaining)} days</strong> : '—') },
        ]} />
      )}
    </ResourceView>
  )
}

// Request leave: for yourself (My HR) or, with canManageEmployees, for an employee without a login.
export function LeaveRequestDialog({ show, onClose, types = [], employees = null, employeeId = null, onDone, repo = hrRepository }) {
  const [form, setForm] = useState({ employee_id: employeeId || '', leave_type_id: '', start_date: '', end_date: '', reason: '' })
  const [problems, setProblems] = useState({})
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const type = types.find((t) => t.id === form.leave_type_id)
  async function submit() {
    const p = leaveProblems(form)
    if (employees && !form.employee_id) p.employee_id = 'Choose the employee'
    setProblems(p)
    if (Object.keys(p).length) return false
    const r = await repo.leave.request(form.employee_id || employeeId, form)
    setForm({ employee_id: employeeId || '', leave_type_id: '', start_date: '', end_date: '', reason: '' })
    onDone?.(r)
    return true
  }
  return (
    <FormDialog show={show} title={employees ? 'Record leave for an employee' : 'Request leave'} onClose={onClose} onSubmit={submit} submitLabel={employees ? 'Record request' : 'Send request'}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Grid>
          {employees && <Sel label='Employee' value={form.employee_id} onChange={set('employee_id')} options={employees} error={problems.employee_id} placeholder='Choose…' />}
          <Sel label='Type of leave' value={form.leave_type_id} onChange={set('leave_type_id')} error={problems.leave_type_id}
            options={types.filter((t) => t.active).map((t) => ({ value: t.id, label: t.name }))} placeholder='Choose…' />
          <Inp label='First day' type='date' value={form.start_date} onChange={set('start_date')} error={problems.start_date} />
          <Inp label='Last day' type='date' value={form.end_date} onChange={set('end_date')} error={problems.end_date} />
        </Grid>
        <Textarea label='Reason (optional)' value={form.reason} onChange={set('reason')} />
        {type && (
          <Muted>
            {type.unit === 'calendar_days' ? 'Counted in calendar days.' : 'Counted in working days: days off and public holidays are not deducted.'}
            {type.requires_document ? ' A supporting document is needed before it can be approved.' : ''}
            {type.is_sickness ? ' Sickness absence is seen only by you and HR administration.' : ''}
          </Muted>
        )}
      </div>
    </FormDialog>
  )
}

export function LeaveTable({ rows, name, typeName, onDecide, onCancel, empty = 'No leave requests.', showEmployee = true }) {
  return (
    <DataTable rows={rows} pageSize={25} empty={<Muted>{empty}</Muted>} columns={[
      showEmployee && { key: 'employee_id', label: 'Employee', render: (r) => name(r.employee_id) },
      { key: 'leave_type_id', label: 'Leave', render: (r) => typeName(r.leave_type_id) },
      { key: 'start_date', label: 'Dates', sortable: true, render: (r) => (r.start_date === r.end_date ? formatDate(r.start_date) : `${formatDate(r.start_date)} – ${formatDate(r.end_date)}`) },
      { key: 'days', label: 'Days', render: (r) => num(r.days) },
      { key: 'status', label: 'Status', render: (r) => <span><StatusPill map={LEAVE_STATUS} value={r.status} />{r.document_id ? <> <Pill label='Document' type='blue' /></> : null}</span> },
      { key: 'decision_reason', label: 'Note', render: (r) => r.decision_reason || r.cancel_reason || r.reason || '—' },
    ].filter(Boolean)}
    actions={(onDecide || onCancel) ? (r) => (
      <>
        {onDecide && r.status === 'pending' && <TealBtn onClick={() => onDecide(r)}>Review</TealBtn>}
        {onCancel && (r.status === 'pending' || r.status === 'approved') && <GhostBtn onClick={() => onCancel(r)}>Cancel</GhostBtn>}
      </>
    ) : undefined} />
  )
}

export function LeaveDecisionDialog({ request: r, name, type, onClose, onDone, canAttach = false, repo = hrRepository }) {
  const docs = useResource(() => (r && canAttach && type?.requires_document && !r.document_id ? repo.documents.list(r.employee_id) : Promise.resolve([])), [r?.id, canAttach, repo])
  const [doc, setDoc] = useState('')
  const [attached, setAttached] = useState(false)
  const [attachError, setAttachError] = useState('')
  async function attach() {
    setAttachError('')
    try { await repo.leave.attachDocument(r.id, doc); setAttached(true) } catch (e) { setAttachError(hrErrorMessage(e)) }
  }
  const needsDoc = type?.requires_document && !r?.document_id && !attached
  return (
    <DecisionDialog show={!!r} title='Leave request' onClose={onClose} noteLabel='Note to the employee'
      onDecide={async (approve, note) => { await repo.leave.decide(r.id, approve, note); onDone(approve ? 'Leave approved' : 'Leave declined') }}>
      {r && (
        <>
          <Details items={[
            ['Employee', name(r.employee_id)], ['Leave', type?.name || ''], ['From', formatDate(r.start_date)], ['To', formatDate(r.end_date)],
            ['Days', `${num(r.days)} ${type?.unit === 'calendar_days' ? 'calendar' : 'working'} days`], ['Reason', r.reason],
          ]} />
          <div style={{ marginTop: 12 }}><BalancesTable employeeId={r.employee_id} year={Number(r.start_date.slice(0, 4))} repo={repo} /></div>
          {needsDoc && (
            <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
              <Pill label='Supporting document needed before approval' type='amber' />
              {canAttach && (
                <ResourceView resource={docs} loadingText='Loading documents…'>
                  {(list) => (list?.length ? (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                      <Sel label='Attach one of their documents' value={doc} onChange={setDoc} options={list.map((d) => ({ value: d.id, label: d.title }))} placeholder='Choose…' />
                      <GhostBtn disabled={!doc} onClick={attach}>Attach</GhostBtn>
                      <FormError message={attachError} />
                    </div>
                  ) : <Muted>Upload the document to their record first, or ask them to add it from My HR.</Muted>)}
                </ResourceView>
              )}
            </div>
          )}
        </>
      )}
    </DecisionDialog>
  )
}
