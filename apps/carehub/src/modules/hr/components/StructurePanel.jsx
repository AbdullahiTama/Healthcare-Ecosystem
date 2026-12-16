// Departments and teams (org structure). Written through row level security with canManageEmployees; nothing is
// deleted: a department or team that is no longer used is switched off and stays on past records.
import { useState } from 'react'
import { DataTable, GhostBtn, Inp, Pill, Sel, TealBtn } from '../../../components/ui'
import { hrRepository } from '../repositories/hrRepository'
import { hrErrorMessage } from '../services/hrService'
import { FormDialog, Grid, Muted, ResourceView, Section } from './common'
import { useDirectory } from './useDirectory'

export default function StructurePanel({ businessId, showToast, repo = hrRepository }) {
  const dir = useDirectory(businessId, repo)
  const [form, setForm] = useState(null) // { table, id?, name, parent }

  async function save() {
    const name = form.name.trim()
    if (name.length < 1) throw new Error('Enter a name')
    if (form.id) {
      await repo.structure.rename(form.table, form.id, name)
    } else if (form.table === 'hr_departments') {
      await repo.structure.addDepartment(businessId, name, form.parent)
    } else {
      await repo.structure.addTeam(businessId, name, form.parent)
    }
    showToast('Saved')
    dir.reload()
  }
  async function toggle(table, row) {
    try {
      await repo.structure.setActive(table, row.id, !row.active)
      showToast(row.active ? 'Switched off' : 'Switched on')
      dir.reload()
    } catch (e) {
      showToast(hrErrorMessage(e), { type: 'error' })
    }
  }

  return (
    <ResourceView resource={dir} loadingText='Loading departments…'>
      {(d) => {
        const headcount = (key, id) => d.current.filter((e) => e[key] === id).length
        const table = (kind, rows, extra) => (
          <DataTable rows={rows} empty={<Muted>{kind === 'hr_departments' ? 'No departments yet.' : 'No teams yet.'}</Muted>} columns={[
            { key: 'name', label: 'Name', sortable: true },
            extra,
            { key: 'people', label: 'People', render: (r) => headcount(kind === 'hr_departments' ? 'department_id' : 'team_id', r.id) },
            { key: 'active', label: 'Status', render: (r) => <Pill label={r.active ? 'In use' : 'Switched off'} type={r.active ? 'green' : 'gray'} /> },
          ].filter(Boolean)}
          actions={(r) => (
            <>
              <GhostBtn onClick={() => setForm({ table: kind, id: r.id, name: r.name })} aria-label={`Rename ${r.name}`}>Rename</GhostBtn>
              <GhostBtn onClick={() => toggle(kind, r)} aria-label={`${r.active ? 'Switch off' : 'Switch on'} ${r.name}`}>{r.active ? 'Switch off' : 'Switch on'}</GhostBtn>
            </>
          )} />
        )
        return (
          <>
            <Section title='Departments' description='Group people for reporting, leave cover and payroll. Sub-departments are allowed.'
              actions={<TealBtn onClick={() => setForm({ table: 'hr_departments', name: '', parent: '' })}>Add department</TealBtn>}>
              {table('hr_departments', d.departments, { key: 'parent_id', label: 'Part of', render: (r) => d.department(r.parent_id) || '—' })}
            </Section>
            <Section title='Teams' description='Smaller groups, optionally inside a department.'
              actions={<TealBtn onClick={() => setForm({ table: 'hr_teams', name: '', parent: '' })}>Add team</TealBtn>}>
              {table('hr_teams', d.teams, { key: 'department_id', label: 'Department', render: (r) => d.department(r.department_id) || '—' })}
            </Section>
            <FormDialog show={!!form} title={form?.id ? 'Rename' : form?.table === 'hr_departments' ? 'Add a department' : 'Add a team'} onClose={() => setForm(null)} onSubmit={save}>
              {form && (
                <Grid>
                  <Inp label='Name' value={form.name} onChange={(v) => setForm((f) => ({ ...f, name: v }))} />
                  {!form.id && (
                    <Sel label={form.table === 'hr_departments' ? 'Part of' : 'Department'} value={form.parent} onChange={(v) => setForm((f) => ({ ...f, parent: v }))}
                      options={d.departments.filter((x) => x.active).map((x) => ({ value: x.id, label: x.name }))} placeholder='None' />
                  )}
                </Grid>
              )}
            </FormDialog>
          </>
        )
      }}
    </ResourceView>
  )
}
