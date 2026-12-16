// The employee list: search and filters, add an employee (with or without a CareHub login), open a record.
// Creating needs canManageEmployees (row level security); the job, status and login of an existing employee change
// only through the HR actions in the record, each with an effective date and a reason.
import { useMemo, useState } from 'react'
import { DataTable, GhostBtn, Inp, Pill, Sel, TealBtn } from '../../../components/ui'
import { createStaffRepository } from '../../staff/repositories'
import { hrRepository } from '../repositories/hrRepository'
import { EMPLOYEE_STATUS, EMPLOYMENT_TYPES, employeeProblems, formatDate, fullName, hrErrorMessage } from '../services/hrService'
import { FormDialog, Grid, Muted, ResourceView, Section, StatusPill, useResource } from './common'
import { useDirectory } from './useDirectory'
import EmployeeDetail from './EmployeeDetail'

const STATUS_FILTERS = [{ value: 'current', label: 'Current employees' }, { value: 'onboarding', label: 'Onboarding' }, { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' }, { value: 'exited', label: 'Left' }, { value: 'all', label: 'Everyone' }]
const pairs = (list) => list.map(([value, label]) => ({ value, label }))

export function filterEmployees(employees, { q = '', status = 'current', department = '' }) {
  const needle = q.trim().toLowerCase()
  return employees.filter((e) => (status === 'all' ? true : status === 'current' ? e.status !== 'exited' : e.status === status)
    && (!department || e.department_id === department)
    && (!needle || [fullName(e), e.preferred_name, e.job_title, e.employee_number, e.work_email].some((v) => String(v || '').toLowerCase().includes(needle))))
}

const blank = (today) => ({ first_name: '', last_name: '', preferred_name: '', employee_number: '', work_email: '', work_phone: '', job_title: '', department_id: '',
  team_id: '', manager_id: '', employment_type: 'full_time', start_date: today, status: 'onboarding', staff_id: '' })

export default function EmployeesPanel({ businessId, brand, caps, showToast, today, repo = hrRepository }) {
  const dir = useDirectory(businessId, repo)
  const [filter, setFilter] = useState({ q: '', status: 'current', department: '' })
  const [form, setForm] = useState(null)
  const [problems, setProblems] = useState({})
  const [openId, setOpenId] = useState(null)
  const staffRepo = useMemo(() => createStaffRepository(), [])
  const staff = useResource(() => (caps.employees ? staffRepo.getAll(businessId) : Promise.resolve([])), [businessId, caps.employees, staffRepo])

  async function create() {
    const p = employeeProblems(form)
    setProblems(p)
    if (Object.keys(p).length) return false
    const created = await repo.employees.create(businessId, form)
    if (form.staff_id && created?.id) {
      try { await repo.employees.linkLogin(created.id, form.staff_id) } catch (e) { showToast(`Employee added, but the login was not linked: ${hrErrorMessage(e)}`, { type: 'error' }); dir.reload(); return true }
    }
    showToast('Employee added')
    dir.reload()
    return true
  }

  return (
    <ResourceView resource={dir} loadingText='Loading employees…'>
      {(d) => {
        const rows = filterEmployees(d.employees, filter)
        const linked = new Set(d.employees.map((e) => e.staff_id).filter(Boolean))
        const staffOptions = (staff.data || []).filter((s) => !linked.has(s.id)).map((s) => ({ value: s.id, label: `${s.full_name || s.email} · ${s.role || 'Staff'}` }))
        const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
        const open = openId ? d.byId.get(openId) : null
        return (
          <>
            <Section title='Employees' description='Everyone employed by this business, with or without a CareHub login. People who leave stay on record.'
              actions={caps.employees && <TealBtn onClick={() => { setProblems({}); setForm(blank(today)) }}>Add employee</TealBtn>}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))', gap: 10, marginBottom: 12 }}>
                <Inp label='Search' placeholder='Name, job title, staff number' value={filter.q} onChange={(v) => setFilter((f) => ({ ...f, q: v }))} />
                <Sel label='Status' value={filter.status} onChange={(v) => setFilter((f) => ({ ...f, status: v || 'current' }))} options={STATUS_FILTERS} placeholder='Current employees' />
                <Sel label='Department' value={filter.department} onChange={(v) => setFilter((f) => ({ ...f, department: v }))} options={d.departments.map((x) => ({ value: x.id, label: x.name }))} placeholder='All departments' />
              </div>
              <DataTable rows={rows} pageSize={25} count={`${rows.length} of ${d.employees.length} employees`} onRowClick={(e) => setOpenId(e.id)}
                empty={<Muted>{d.employees.length ? 'No employee matches these filters.' : caps.employees ? 'No employees yet. Add the first one.' : 'No employees to show.'}</Muted>}
                columns={[
                  { key: 'name', label: 'Name', sortable: true, sortValue: (e) => fullName(e), render: (e) => <span style={{ fontWeight: 600 }}>{fullName(e)}{e.employee_number ? <Muted> · {e.employee_number}</Muted> : null}</span> },
                  { key: 'job_title', label: 'Job title', sortable: true },
                  { key: 'department_id', label: 'Department', render: (e) => d.department(e.department_id) || '—' },
                  { key: 'manager_id', label: 'Reports to', render: (e) => d.name(e.manager_id) || '—' },
                  { key: 'start_date', label: 'Started', sortable: true, render: (e) => formatDate(e.start_date) },
                  { key: 'status', label: 'Status', render: (e) => <StatusPill map={EMPLOYEE_STATUS} value={e.status} /> },
                  { key: 'staff_id', label: 'Login', render: (e) => (e.staff_id ? <Pill label='Linked' type='teal' /> : <Muted>None</Muted>) },
                ]}
                actions={(e) => <GhostBtn onClick={(ev) => { ev.stopPropagation?.(); setOpenId(e.id) }} aria-label={`Open ${fullName(e)}`}>Open</GhostBtn>} />
            </Section>

            <FormDialog show={!!form} title='Add an employee' onClose={() => setForm(null)} onSubmit={create} submitLabel='Add employee' wide>
              {form && (
                <div style={{ display: 'grid', gap: 12 }}>
                  <Grid>
                    <Inp label='First name' required value={form.first_name} onChange={set('first_name')} error={problems.first_name} />
                    <Inp label='Last name' required value={form.last_name} onChange={set('last_name')} error={problems.last_name} />
                    <Inp label='Preferred name' value={form.preferred_name} onChange={set('preferred_name')} />
                    <Inp label='Staff number' value={form.employee_number} onChange={set('employee_number')} />
                    <Inp label='Job title' required value={form.job_title} onChange={set('job_title')} error={problems.job_title} />
                    <Sel label='Employment type' value={form.employment_type} onChange={set('employment_type')} options={pairs(EMPLOYMENT_TYPES)} />
                    <Sel label='Department' value={form.department_id} onChange={(v) => setForm((f) => ({ ...f, department_id: v, team_id: '' }))} options={d.departments.filter((x) => x.active).map((x) => ({ value: x.id, label: x.name }))} placeholder='None' />
                    <Sel label='Team' value={form.team_id} onChange={set('team_id')} options={d.teams.filter((t) => t.active && (!form.department_id || !t.department_id || t.department_id === form.department_id)).map((t) => ({ value: t.id, label: t.name }))} placeholder='None' />
                    <Sel label='Reports to' value={form.manager_id} onChange={set('manager_id')} options={d.options()} placeholder='Nobody' />
                    <Inp label='Start date' type='date' required value={form.start_date} onChange={set('start_date')} error={problems.start_date} />
                    <Sel label='Status' value={form.status} onChange={set('status')} options={[{ value: 'onboarding', label: 'Onboarding' }, { value: 'active', label: 'Active' }]} placeholder='Onboarding' />
                    <Inp label='Work email' type='email' value={form.work_email} onChange={set('work_email')} error={problems.work_email} />
                    <Inp label='Work phone' type='tel' value={form.work_phone} onChange={set('work_phone')} />
                    {caps.employees && (
                      <Sel label='CareHub login' value={form.staff_id} onChange={set('staff_id')} options={staffOptions} placeholder='No login (can be linked later)'
                        helperText='Links an existing staff login. No password or account is created here; invite staff from the Staff page.' />
                    )}
                  </Grid>
                </div>
              )}
            </FormDialog>

            {open && (
              <EmployeeDetail employee={open} directory={d} brand={brand} caps={caps} today={today} showToast={showToast} repo={repo}
                staffOptions={staffOptions} staff={staff.data || []} onClose={() => setOpenId(null)} onChanged={dir.reload} />
            )}
          </>
        )
      }}
    </ResourceView>
  )
}
