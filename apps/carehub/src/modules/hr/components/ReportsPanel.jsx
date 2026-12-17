// HR reports, each run on demand by a database function that checks the caller: headcount (employee managers),
// turnover (HR administration), leave (approvers; sickness only for HR administration), attendance (attendance managers
// and approvers) and the audit trail (row level security by scope). "Include branches" covers only the branches where
// the caller holds the same permission. Exports are CSV of what is on screen.
import { useState } from 'react'
import { DataTable, GhostBtn, Inp, Pill, Sel, StatCard, TealBtn, Toggle } from '../../../components/ui'
import { downloadCsv } from '../../../lib/carefindhubExports'
import { hrRepository } from '../repositories/hrRepository'
import { EMPLOYEE_STATUS, EMPLOYMENT_TYPES, EXIT_REASONS, addDays, formatDate, formatMinutes, hrErrorMessage, labelOf, reportCsv } from '../services/hrService'
import { FormError, Grid, Muted, Section } from './common'

const AUDIT_SCOPES = [['hr', 'Employees and HR', 'administer'], ['leave', 'Leave', 'administer'], ['attendance', 'Attendance', 'attendanceAny'], ['recruitment', 'Recruitment', 'recruitment'],
  ['payroll', 'Payroll', 'payroll'], ['performance', 'Performance', 'performance']]
const ENTITY_LABELS = { hr_departments: 'Department', hr_teams: 'Team', employees: 'Employee', employee_private_details: 'Personal details',
  employee_assignments: 'Job history', employee_documents: 'Document', hr_training_records: 'Training', hr_actions: 'Formal record', hr_change_requests: 'Change request',
  hr_onboarding_templates: 'Onboarding checklist', hr_onboarding_tasks: 'Onboarding task', hr_leave_types: 'Leave type', hr_holidays: 'Holiday',
  hr_leave_entitlements: 'Entitlement', hr_leave_requests: 'Leave request', hr_vacancies: 'Vacancy', hr_applicants: 'Applicant', hr_applicant_events: 'Applicant note',
  attendance_settings: 'Attendance rules', attendance_locations: 'Location', attendance_shifts: 'Shift', attendance_schedules: 'Shift pattern',
  attendance_roster: 'Roster change', attendance_devices: 'Terminal', attendance_corrections: 'Correction', hr_payroll_settings: 'Payroll rules',
  hr_pay_components: 'Pay item', hr_compensation: 'Pay', hr_payroll_periods: 'Pay run', hr_pay_adjustments: 'Adjustment', hr_payroll_entries: 'Pay entry',
  hr_review_cycles: 'Review cycle', hr_objectives: 'Objective', hr_appraisals: 'Review', hr_feedback: 'Feedback' }

// The fields an audit event changed (names only: values stay in the database for whoever may read them).
export function changedFields(before, after) {
  if (!before || !after) return []
  const skip = new Set(['updated_at', 'updated_by', 'calculated_at'])
  return Object.keys({ ...before, ...after }).filter((k) => !skip.has(k) && JSON.stringify(before[k]) !== JSON.stringify(after[k]))
}

function useRun() {
  const [state, setState] = useState({ busy: false, error: '', data: null })
  const run = async (fn) => {
    setState((s) => ({ ...s, busy: true, error: '' }))
    try { setState({ busy: false, error: '', data: await fn() }) } catch (e) { console.error('[hr report]', e); setState({ busy: false, error: hrErrorMessage(e), data: null }) }
  }
  return [state, run]
}

export default function ReportsPanel({ businessId, caps, today, repo = hrRepository }) {
  const attendanceAny = caps.attendance || caps.approveAttendance
  const allowed = { ...caps, attendanceAny }
  return (
    <>
      {caps.employees && <Headcount businessId={businessId} today={today} repo={repo} />}
      {caps.administer && <Turnover businessId={businessId} today={today} repo={repo} />}
      {(caps.leave || caps.administer) && <LeaveReport businessId={businessId} today={today} repo={repo} />}
      {attendanceAny && <AttendanceReport businessId={businessId} today={today} repo={repo} />}
      {AUDIT_SCOPES.some(([, , need]) => allowed[need]) && <AuditTrail businessId={businessId} scopes={AUDIT_SCOPES.filter(([, , need]) => allowed[need])} repo={repo} />}
    </>
  )
}

function Headcount({ businessId, today, repo }) {
  const [asOf, setAsOf] = useState(today)
  const [branches, setBranches] = useState(false)
  const [state, run] = useRun()
  const rows = (state.data || []).map((r, i) => ({ ...r, id: i, employment_type: labelOf(EMPLOYMENT_TYPES, r.employment_type), status: EMPLOYEE_STATUS[r.status]?.[0] || r.status }))
  const cols = [['business_name', 'Location'], ['department', 'Department'], ['employment_type', 'Type'], ['status', 'Status'], ['headcount', 'People']]
  return (
    <Section title='Headcount' description='People employed on a date, by location, department, type and status.'
      actions={rows.length > 0 && <GhostBtn onClick={() => downloadCsv(`headcount-${asOf}.csv`, reportCsv(cols, rows))}>Export CSV</GhostBtn>}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
        <Inp label='On' type='date' value={asOf} onChange={(v) => setAsOf(v || today)} />
        <div style={{ minWidth: 220 }}><Toggle label='Include branches' value={branches} onChange={setBranches} /></div>
        <TealBtn onClick={() => run(() => repo.reports.headcount(businessId, asOf, branches))} disabled={state.busy}>{state.busy ? 'Running…' : 'Run report'}</TealBtn>
      </div>
      <FormError message={state.error} />
      {state.data && (
        <>
          <p style={{ margin: '0 0 8px' }}><strong>{rows.reduce((n, r) => n + Number(r.headcount), 0)}</strong> people on {formatDate(asOf)}</p>
          <DataTable rows={rows} empty={<Muted>Nobody was employed on that date.</Muted>} columns={cols.map(([key, label]) => ({ key, label }))} />
        </>
      )}
    </Section>
  )
}

function Turnover({ businessId, today, repo }) {
  const [range, setRange] = useState({ from: `${today.slice(0, 4)}-01-01`, to: today })
  const [branches, setBranches] = useState(false)
  const [state, run] = useRun()
  const t = state.data
  return (
    <Section title='Starters, leavers and turnover' description='Turnover is leavers as a share of the average of the opening and closing headcount.'>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
        <Inp label='From' type='date' value={range.from} onChange={(v) => setRange((r) => ({ ...r, from: v }))} />
        <Inp label='To' type='date' value={range.to} onChange={(v) => setRange((r) => ({ ...r, to: v }))} />
        <div style={{ minWidth: 220 }}><Toggle label='Include branches' value={branches} onChange={setBranches} /></div>
        <TealBtn onClick={() => run(() => repo.reports.turnover(businessId, range.from, range.to, branches))} disabled={state.busy}>{state.busy ? 'Running…' : 'Run report'}</TealBtn>
      </div>
      <FormError message={state.error} />
      {t && (
        <>
          <Grid min={160}>
            <StatCard label='Opening headcount' value={t.opening_headcount} />
            <StatCard label='Starters' value={t.starters} />
            <StatCard label='Leavers' value={t.leavers} />
            <StatCard label='Closing headcount' value={t.closing_headcount} />
            <StatCard label='Turnover' value={t.turnover_percent == null ? '—' : `${t.turnover_percent}%`} />
          </Grid>
          {Object.keys(t.leavers_by_reason || {}).length > 0 && (
            <p style={{ marginBottom: 0 }}>Leavers by reason: {Object.entries(t.leavers_by_reason).map(([k, n]) => `${labelOf(EXIT_REASONS, k)} ${n}`).join(' · ')}</p>
          )}
        </>
      )}
    </Section>
  )
}

function LeaveReport({ businessId, today, repo }) {
  const [range, setRange] = useState({ from: `${today.slice(0, 4)}-01-01`, to: today })
  const [state, run] = useRun()
  const rows = (state.data || []).map((r, i) => ({ ...r, id: i, approved_days: Number(r.approved_days) }))
  const cols = [['leave_type', 'Leave'], ['requests', 'Requests'], ['approved_days', 'Days approved'], ['pending_requests', 'Waiting'], ['employees', 'People']]
  return (
    <Section title='Leave' description='Requests and days by leave type. Sickness is included only for HR administration.'
      actions={rows.length > 0 && <GhostBtn onClick={() => downloadCsv(`leave-${range.from}-${range.to}.csv`, reportCsv(cols, rows))}>Export CSV</GhostBtn>}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
        <Inp label='From' type='date' value={range.from} onChange={(v) => setRange((r) => ({ ...r, from: v }))} />
        <Inp label='To' type='date' value={range.to} onChange={(v) => setRange((r) => ({ ...r, to: v }))} />
        <TealBtn onClick={() => run(() => repo.reports.leave(businessId, range.from, range.to))} disabled={state.busy}>{state.busy ? 'Running…' : 'Run report'}</TealBtn>
      </div>
      <FormError message={state.error} />
      {state.data && <DataTable rows={rows} empty={<Muted>No leave types set up.</Muted>} columns={[
        { key: 'leave_type', label: 'Leave', render: (r) => <span>{r.leave_type} {r.is_sickness && <Pill label='Private' type='purple' />}</span> },
        ...cols.slice(1).map(([key, label]) => ({ key, label })),
      ]} />}
    </Section>
  )
}

export function AttendanceReport({ businessId, today, repo }) {
  const [range, setRange] = useState({ from: addDays(today, -29), to: today })
  const [state, run] = useRun()
  const rows = (state.data || []).map((r) => ({ ...r, id: r.employee_id }))
  const cols = [['employee_name', 'Employee'], ['scheduled_days', 'Scheduled days'], ['present_days', 'Present'], ['absent_days', 'Absent'], ['leave_days', 'On leave'],
    ['incomplete_days', 'Incomplete'], ['late_days', 'Late days'], ['late_minutes', 'Late (min)'], ['early_departure_minutes', 'Left early (min)'], ['overtime_minutes', 'Overtime (min)'], ['worked_minutes', 'Worked (min)']]
  return (
    <Section title='Attendance' description='Totals per employee for up to 93 days. Incomplete days have a missing clock-in or clock-out that has not been corrected.'
      actions={rows.length > 0 && <GhostBtn onClick={() => downloadCsv(`attendance-${range.from}-${range.to}.csv`, reportCsv(cols, rows))}>Export CSV</GhostBtn>}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
        <Inp label='From' type='date' value={range.from} onChange={(v) => setRange((r) => ({ ...r, from: v }))} />
        <Inp label='To' type='date' value={range.to} onChange={(v) => setRange((r) => ({ ...r, to: v }))} />
        <TealBtn onClick={() => run(() => repo.reports.attendance(businessId, range.from, range.to))} disabled={state.busy}>{state.busy ? 'Running…' : 'Run report'}</TealBtn>
      </div>
      <FormError message={state.error} />
      {state.data && <DataTable rows={rows} pageSize={25} empty={<Muted>No attendance in this period.</Muted>} columns={[
        { key: 'employee_name', label: 'Employee', sortable: true },
        { key: 'scheduled_days', label: 'Scheduled' }, { key: 'present_days', label: 'Present' }, { key: 'absent_days', label: 'Absent' }, { key: 'leave_days', label: 'Leave' },
        { key: 'incomplete_days', label: 'Incomplete' }, { key: 'late_days', label: 'Late days' },
        { key: 'worked_minutes', label: 'Worked', sortable: true, render: (r) => formatMinutes(r.worked_minutes) },
        { key: 'overtime_minutes', label: 'Overtime', render: (r) => formatMinutes(r.overtime_minutes) },
      ]} />}
    </Section>
  )
}

export function AuditTrail({ businessId, scopes, repo }) {
  const [scope, setScope] = useState(scopes[0][0])
  const [state, run] = useRun()
  const rows = state.data || []
  return (
    <Section title='Audit trail' description='Who changed what and when. The trail cannot be edited or deleted.'>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
        <Sel label='Area' value={scope} onChange={(v) => setScope(v || scopes[0][0])} options={scopes.map(([value, label]) => ({ value, label }))} placeholder={scopes[0][1]} />
        <TealBtn onClick={() => run(() => repo.reports.audit(businessId, scope, 200))} disabled={state.busy}>{state.busy ? 'Loading…' : 'Show latest 200'}</TealBtn>
      </div>
      <FormError message={state.error} />
      {state.data && <DataTable rows={rows} pageSize={25} empty={<Muted>Nothing recorded yet.</Muted>} columns={[
        { key: 'created_at', label: 'When', render: (r) => new Date(r.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) },
        { key: 'actor_email', label: 'Who', render: (r) => r.actor_email || 'System' },
        { key: 'entity', label: 'Record', render: (r) => ENTITY_LABELS[r.entity] || r.entity },
        { key: 'action', label: 'Action', render: (r) => ({ insert: 'Added', update: 'Changed', delete: 'Removed' }[r.action] || r.action) },
        { key: 'fields', label: 'Fields changed', render: (r) => changedFields(r.before, r.after).join(', ') || '—' },
      ]} />}
    </Section>
  )
}
