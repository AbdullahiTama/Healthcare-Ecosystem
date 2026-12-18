// The employee list: search and filters, add an employee (with or without a CareHub login), open a record.
// Creating needs canManageEmployees (row level security); the job, status and login of an existing employee change
// only through the HR actions in the record, each with an effective date and a reason.
import { useState } from 'react'
import { DataTable, GhostBtn, Inp, Pill, Sel, TealBtn } from '../../../components/ui'
import { useQueryParamAction } from '../../../hooks/useQueryParamAction'
import { staffRepository } from '../../staff/repositories'
import { hrRepository } from '../repositories/hrRepository'
import { EMPLOYEE_STATUS, formatDate, fullName } from '../services/hrService'
import { employeeDraftFromStaff } from '../services/staffLink'
import { Muted, ResourceView, Section, StatusPill, useResource } from './common'
import { useDirectory } from './useDirectory'
import AddEmployeeDialog, { blankEmployee } from './AddEmployeeDialog'
import EmployeeDetail from './EmployeeDetail'
import StaffWithoutRecord from './StaffWithoutRecord'

const STATUS_FILTERS = [{ value: 'current', label: 'Current employees' }, { value: 'onboarding', label: 'Onboarding' }, { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' }, { value: 'exited', label: 'Left' }, { value: 'all', label: 'Everyone' }]

export function filterEmployees(employees, { q = '', status = 'current', department = '' }) {
  const needle = q.trim().toLowerCase()
  return employees.filter((e) => (status === 'all' ? true : status === 'current' ? e.status !== 'exited' : e.status === status)
    && (!department || e.department_id === department)
    && (!needle || [fullName(e), e.preferred_name, e.job_title, e.employee_number, e.work_email].some((v) => String(v || '').toLowerCase().includes(needle))))
}

export default function EmployeesPanel({ businessId, brand, caps, showToast, today, repo = hrRepository, staffRepo = staffRepository }) {
  const dir = useDirectory(businessId, repo)
  const [filter, setFilter] = useState({ q: '', status: 'current', department: '' })
  const [adding, setAdding] = useState(null) // the add-employee form to start from, or null
  const [openId, setOpenId] = useState(null)
  const staff = useResource(() => (caps.employees ? staffRepo.getAll(businessId) : Promise.resolve([])), [businessId, caps.employees, staffRepo])
  // A link from the Staff page (or a notification) names the record to open: /dashboard/hr?tab=employees&employee=<id>.
  useQueryParamAction('employee', (id) => setOpenId(id), dir.status === 'ready')

  return (
    <ResourceView resource={dir} loadingText='Loading employees…'>
      {(d) => {
        const rows = filterEmployees(d.employees, filter)
        const linked = new Set(d.employees.map((e) => e.staff_id).filter(Boolean))
        const staffOptions = (staff.data || []).filter((s) => !linked.has(s.id)).map((s) => ({ value: s.id, label: `${s.full_name || s.email} · ${s.role || 'Staff'}` }))
        const open = openId ? d.byId.get(openId) : null
        return (
          <>
            <Section title='Employees' description='Everyone employed by this business, with or without a CareHub login. People who leave stay on record.'
              actions={caps.employees && <TealBtn onClick={() => setAdding(blankEmployee(today))}>Add employee</TealBtn>}>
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

            {caps.employees && staff.status === 'ready' && (
              <StaffWithoutRecord staff={staff.data} employees={d.employees} onAdd={(sm) => setAdding(employeeDraftFromStaff(sm, today))} />
            )}

            <AddEmployeeDialog initial={adding} businessId={businessId} directory={d} staffOptions={caps.employees ? staffOptions : []}
              showToast={showToast} repo={repo} onClose={() => setAdding(null)} onCreated={() => { dir.reload(); staff.reload() }} />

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
