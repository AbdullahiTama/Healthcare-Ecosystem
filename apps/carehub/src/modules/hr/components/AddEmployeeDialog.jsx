// Add an employee record, optionally linked to a CareHub login. One form for every place that offers it: HR →
// Employees (blank), the Staff page and HR's "staff without a record" list (filled in from the login). Creating needs
// canManageEmployees; the database checks it, and the login link, again (employeeRecords.js).
import { useEffect, useState } from 'react'
import { Inp, Sel } from '../../../components/ui'
import { hrRepository } from '../repositories/hrRepository'
import { EMPLOYMENT_TYPES, employeeProblems } from '../services/hrService'
import { createEmployeeRecord } from '../services/employeeRecords'
import { FormDialog, Grid } from './common'

const pairs = (list) => list.map(([value, label]) => ({ value, label }))

export const blankEmployee = (today) => ({ first_name: '', last_name: '', preferred_name: '', employee_number: '', work_email: '', work_phone: '', job_title: '',
  department_id: '', team_id: '', manager_id: '', employment_type: 'full_time', start_date: today, status: 'onboarding', staff_id: '' })

// `initial`: the form to start from (null closes the dialog). `directory`: departments, teams and managers to choose
// from (useDirectory). `staffOptions`: logins that may be linked; empty hides the choice.
export default function AddEmployeeDialog({ initial, businessId, directory, staffOptions = [], showToast, onClose, onCreated, repo = hrRepository, title = 'Add an employee' }) {
  const [form, setForm] = useState(initial)
  const [problems, setProblems] = useState({})
  useEffect(() => { setForm(initial); setProblems({}) }, [initial])
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const d = directory

  async function submit() {
    const p = employeeProblems(form)
    setProblems(p)
    if (Object.keys(p).length) return false
    const { employee, linkError } = await createEmployeeRecord(businessId, form, repo)
    if (linkError) showToast(`Employee added, but the login was not linked: ${linkError}`, { type: 'error' })
    else showToast(form.staff_id ? 'Employee added and linked to their login' : 'Employee added')
    onCreated?.(employee)
    return true
  }

  return (
    <FormDialog show={!!initial} title={title} onClose={onClose} onSubmit={submit} submitLabel='Add employee' wide>
      {form && (
        <div style={{ display: 'grid', gap: 12 }}>
          <Grid>
            <Inp label='First name' required value={form.first_name} onChange={set('first_name')} error={problems.first_name} />
            <Inp label='Last name' required value={form.last_name} onChange={set('last_name')} error={problems.last_name} />
            <Inp label='Preferred name' value={form.preferred_name} onChange={set('preferred_name')} />
            <Inp label='Staff number' value={form.employee_number} onChange={set('employee_number')} />
            <Inp label='Job title' required value={form.job_title} onChange={set('job_title')} error={problems.job_title} />
            <Sel label='Employment type' value={form.employment_type} onChange={set('employment_type')} options={pairs(EMPLOYMENT_TYPES)} />
            <Sel label='Department' value={form.department_id} onChange={(v) => setForm((f) => ({ ...f, department_id: v, team_id: '' }))}
              options={(d?.departments || []).filter((x) => x.active).map((x) => ({ value: x.id, label: x.name }))} placeholder='None' />
            <Sel label='Team' value={form.team_id} onChange={set('team_id')}
              options={(d?.teams || []).filter((t) => t.active && (!form.department_id || !t.department_id || t.department_id === form.department_id)).map((t) => ({ value: t.id, label: t.name }))} placeholder='None' />
            <Sel label='Reports to' value={form.manager_id} onChange={set('manager_id')} options={d ? d.options() : []} placeholder='Nobody' />
            <Inp label='Start date' type='date' required value={form.start_date} onChange={set('start_date')} error={problems.start_date} />
            <Sel label='Status' value={form.status} onChange={set('status')} options={[{ value: 'onboarding', label: 'Onboarding' }, { value: 'active', label: 'Active' }]} placeholder='Onboarding' />
            <Inp label='Work email' type='email' value={form.work_email} onChange={set('work_email')} error={problems.work_email} />
            <Inp label='Work phone' type='tel' value={form.work_phone} onChange={set('work_phone')} />
            {staffOptions.length > 0 && (
              <Sel label='CareHub login' value={form.staff_id} onChange={set('staff_id')} options={staffOptions} placeholder='No login (can be linked later)'
                helperText='Links an existing staff login, so they can clock in and use My HR with it. No password or account is created here.' />
            )}
          </Grid>
        </div>
      )}
    </FormDialog>
  )
}
