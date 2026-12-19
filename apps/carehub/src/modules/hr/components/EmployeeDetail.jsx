// One employee's record for HR: overview and HR actions, personal details, job history, documents, training and
// formal records. Each tab is offered only to the permissions that can use it, and each action is checked again by
// the database function behind it (hr_change_assignment, hr_link_staff, hr_offboard_employee, hr_rehire_employee).
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { theme } from '../../../styles/theme'
import { DataTable, GhostBtn, Inp, Modal, Pill, RedBtn, Sel, TealBtn, Textarea } from '../../../components/ui'
import { createLocationsRepository } from '../../locations/repositories'
import { locationName } from '../../master-catalog/catalogueRules'
import { hrRepository } from '../repositories/hrRepository'
import {
  CHANGE_KINDS, EMPLOYEE_STATUS, EMPLOYMENT_TYPES, EXIT_REASONS, assignmentState, changeKindsFor, changesFor, describeChanges, formatDate, fullName, labelOf,
  reasonProblem,
} from '../services/hrService'
import { Details, FormDialog, Grid, Muted, ResourceView, Section, StatusPill, TabBar, TabPanel, useResource } from './common'
import { ActionsSection, DocumentsSection, TrainingSection } from './records'

const pairs = (list) => list.map(([value, label]) => ({ value, label }))
const PRIVATE_FIELDS = [['date_of_birth', 'Date of birth', 'date'], ['personal_email', 'Personal email', 'email'], ['personal_phone', 'Personal phone', 'tel'],
  ['home_address', 'Home address', 'text'], ['emergency_contact_name', 'Emergency contact', 'text'], ['emergency_contact_phone', 'Emergency contact phone', 'tel'],
  ['emergency_contact_relationship', 'Relationship', 'text']]

export default function EmployeeDetail({ employee: e, directory: d, brand, caps, today, showToast, repo = hrRepository, staffOptions = [], staff = [], onClose, onChanged }) {
  const tabs = [
    { key: 'overview', label: 'Overview' },
    caps.employees && { key: 'personal', label: 'Personal details' },
    caps.employees && { key: 'history', label: 'Job history' },
    (caps.employees || caps.administer) && { key: 'documents', label: 'Documents' },
    caps.employees && { key: 'training', label: 'Training' },
    (caps.administer || caps.performance) && { key: 'records', label: 'Recognition and actions' },
  ].filter(Boolean)
  const [tab, setTab] = useState('overview')
  const [dialog, setDialog] = useState(null) // { type, form }
  const login = staff.find((s) => s.id === e.staff_id)
  const kinds = changeKindsFor(caps, e.status)
  const set = (k) => (v) => setDialog((x) => ({ ...x, form: { ...x.form, [k]: v } }))
  const close = () => setDialog(null)
  const done = (msg) => { showToast(msg); onChanged() }

  async function recordChange() {
    const { kind, effective_date: date, reason } = dialog.form
    if (!kind) throw new Error('Choose the kind of change')
    if (!date) throw new Error('Choose the effective date')
    const p = reasonProblem(reason)
    if (p) throw new Error(p)
    const result = await repo.employees.change(e.id, kind, date, changesFor(kind, dialog.form), reason.trim())
    const warnings = result?.warnings || []
    done(result?.applied ? 'Change recorded and in effect' : `Change recorded. It takes effect on ${formatDate(date)}.`)
    if (warnings.includes('login_unlinked')) showToast('Their login belonged to the old location and was unlinked. Invite them at the new location from Staff.', { type: 'warning', duration: 8000 })
  }
  async function offboard() {
    const f = dialog.form
    if (!f.exit_date) throw new Error('Choose the last working day')
    if (!f.exit_reason) throw new Error('Choose the reason for leaving')
    const p = reasonProblem(f.note)
    if (p) throw new Error('Add a note about the exit')
    const r = await repo.employees.offboard(e.id, f.exit_date, f.exit_reason, f.note.trim())
    done(r?.applied ? 'Exit recorded' : `Exit recorded for ${formatDate(f.exit_date)}`)
    if (r?.login_active) showToast('Their CareHub login is still active. Deactivate it on the Staff page (there is a link in this record) if they should no longer sign in.', { type: 'warning', duration: 8000 })
  }
  async function rehire() {
    const f = dialog.form
    if (!f.start_date) throw new Error('Choose the new start date')
    const p = reasonProblem(f.reason)
    if (p) throw new Error(p)
    await repo.employees.rehire(e.id, f.start_date, f.job_title, f.reason.trim())
    done('Rehired. They are in onboarding until they start.')
  }

  return (
    <Modal show onClose={onClose} title={fullName(e)} size='lg' wide>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: -6, marginBottom: 8 }}>
        <StatusPill map={EMPLOYEE_STATUS} value={e.status} />
        <Muted>{e.job_title}{d.department(e.department_id) ? ` · ${d.department(e.department_id)}` : ''}</Muted>
      </div>
      <TabBar label='Employee record' tabs={tabs} value={tab} onChange={setTab} idPrefix='emp' />

      <TabPanel id={tab} idPrefix='emp'>
        {tab === 'overview' && (
          <>
            <Section title='Employment' actions={(
              <>
                {kinds.length > 0 && <TealBtn onClick={() => setDialog({ type: 'change', form: { kind: kinds[0][0], effective_date: today, reason: '', job_title: '', employment_type: '', department_id: e.department_id || '', team_id: e.team_id || '', manager_id: '', business_id: '' } })}>Record a change</TealBtn>}
                {caps.administer && e.status !== 'exited' && <RedBtn onClick={() => setDialog({ type: 'exit', form: { exit_date: today, exit_reason: '', note: '' } })}>Record exit</RedBtn>}
                {caps.administer && e.status === 'exited' && <TealBtn onClick={() => setDialog({ type: 'rehire', form: { start_date: '', job_title: e.job_title, reason: '' } })}>Rehire</TealBtn>}
              </>
            )}>
              <Details items={[
                ['Job title', e.job_title], ['Employment type', labelOf(EMPLOYMENT_TYPES, e.employment_type)], ['Department', d.department(e.department_id)],
                ['Team', d.team(e.team_id)], ['Reports to', d.name(e.manager_id)], ['Started', formatDate(e.start_date)],
                e.end_date && ['Last working day', formatDate(e.end_date)], e.exit_reason && ['Reason for leaving', labelOf(EXIT_REASONS, e.exit_reason)],
                ['Staff number', e.employee_number],
              ]} />
            </Section>
            <Section title='Work contact and login' actions={caps.employees && (
              <>
                <GhostBtn onClick={() => setDialog({ type: 'contact', form: { preferred_name: e.preferred_name || '', employee_number: e.employee_number || '', work_email: e.work_email || '', work_phone: e.work_phone || '' } })}>Edit</GhostBtn>
                {e.status !== 'exited' && <GhostBtn onClick={() => setDialog({ type: 'login', form: { staff_id: e.staff_id || '' } })}>{e.staff_id ? 'Change login' : 'Link login'}</GhostBtn>}
              </>
            )}>
              <Details items={[
                ['Preferred name', e.preferred_name], ['Work email', e.work_email], ['Work phone', e.work_phone],
                ['CareHub login', e.staff_id ? (login ? `${login.full_name || login.email}${login.status && login.status !== 'active' ? ` (${login.status})` : ''}` : 'Linked') : 'None'],
              ]} />
              <LoginNotes employee={e} login={login} owner={caps.owner} />
            </Section>
          </>
        )}
        {tab === 'personal' && <PersonalDetails employee={e} repo={repo} showToast={showToast} />}
        {tab === 'history' && <JobHistory employee={e} directory={d} repo={repo} caps={caps} showToast={showToast} onChanged={onChanged} />}
        {tab === 'documents' && <DocumentsSection businessId={e.business_id} employee={e} caps={caps} today={today} showToast={showToast} repo={repo} />}
        {tab === 'training' && <TrainingSection employee={e} caps={caps} today={today} showToast={showToast} repo={repo} />}
        {tab === 'records' && <ActionsSection employee={e} caps={caps} today={today} showToast={showToast} repo={repo} />}
      </TabPanel>

      <FormDialog show={dialog?.type === 'change'} title='Record a change' onClose={close} onSubmit={recordChange} submitLabel='Record change'>
        {dialog?.type === 'change' && (
          <ChangeForm form={dialog.form} set={set} kinds={kinds} directory={d} employee={e} brand={brand} />
        )}
      </FormDialog>

      <FormDialog show={dialog?.type === 'contact'} title='Work contact details' onClose={close}
        onSubmit={async () => {
          const f = dialog.form
          if (f.work_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.work_email.trim())) throw new Error('Check the work email address')
          await repo.employees.updateContact(e.id, { ...f, work_email: f.work_email.trim() })
          done('Saved')
        }}>
        {dialog?.type === 'contact' && (
          <Grid>
            <Inp label='Preferred name' value={dialog.form.preferred_name} onChange={set('preferred_name')} />
            <Inp label='Staff number' value={dialog.form.employee_number} onChange={set('employee_number')} />
            <Inp label='Work email' type='email' value={dialog.form.work_email} onChange={set('work_email')} />
            <Inp label='Work phone' type='tel' value={dialog.form.work_phone} onChange={set('work_phone')} />
          </Grid>
        )}
      </FormDialog>

      <FormDialog show={dialog?.type === 'login'} title='CareHub login' onClose={close}
        onSubmit={async () => { await repo.employees.linkLogin(e.id, dialog.form.staff_id || null); done(dialog.form.staff_id ? 'Login linked' : 'Login unlinked') }}>
        {dialog?.type === 'login' && (
          <>
            <Sel label='Staff login' value={dialog.form.staff_id} onChange={set('staff_id')} placeholder='No login'
              options={[...(login ? [{ value: login.id, label: `${login.full_name || login.email} (current)` }] : []), ...staffOptions]} />
            <p style={{ marginBottom: 0 }}><Muted>Linking lets them use My HR with their existing sign-in. No password is created or copied; logins are managed on the Staff page.</Muted></p>
          </>
        )}
      </FormDialog>

      <FormDialog show={dialog?.type === 'exit'} title={`Record ${fullName(e)} leaving`} danger submitLabel='Record exit' onClose={close} onSubmit={offboard}>
        {dialog?.type === 'exit' && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Grid>
              <Inp label='Last working day' type='date' value={dialog.form.exit_date} onChange={set('exit_date')} />
              <Sel label='Reason' value={dialog.form.exit_reason} onChange={set('exit_reason')} options={pairs(EXIT_REASONS)} placeholder='Choose…' />
            </Grid>
            <Textarea label='Note' value={dialog.form.note} onChange={set('note')} helperText='Kept with the job history.' />
            <Muted>Their records, attendance, leave and pay history are kept. Their schedule ends on the last day and leave after it is cancelled. A future date can be cancelled from Job history until it arrives.</Muted>
          </div>
        )}
      </FormDialog>

      <FormDialog show={dialog?.type === 'rehire'} title={`Rehire ${fullName(e)}`} submitLabel='Rehire' onClose={close} onSubmit={rehire}>
        {dialog?.type === 'rehire' && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Grid>
              <Inp label='New start date' type='date' value={dialog.form.start_date} onChange={set('start_date')} />
              <Inp label='Job title' value={dialog.form.job_title} onChange={set('job_title')} />
            </Grid>
            <Textarea label='Reason' value={dialog.form.reason} onChange={set('reason')} />
          </div>
        )}
      </FormDialog>
    </Modal>
  )
}

function ChangeForm({ form, set, kinds, directory: d, employee: e, brand }) {
  const locationsRepo = useMemo(() => createLocationsRepository(), [])
  const mainId = brand?.parent_business_id || brand?.id
  const locations = useResource(() => (form.kind === 'transfer' ? locationsRepo.getAll(mainId) : Promise.resolve([])), [form.kind, mainId, locationsRepo])
  const managers = d.options(d.current.filter((x) => x.id !== e.id))
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <Grid>
        <Sel label='Change' value={form.kind} onChange={set('kind')} options={pairs(kinds)} placeholder='Choose…' />
        <Inp label='Effective date' type='date' value={form.effective_date} onChange={set('effective_date')} helperText='A future date is applied automatically on the day.' />
      </Grid>
      {form.kind === 'role_change' && (
        <Grid>
          <Inp label='New job title' value={form.job_title} onChange={set('job_title')} placeholder={e.job_title} />
          <Sel label='Employment type' value={form.employment_type} onChange={set('employment_type')} options={pairs(EMPLOYMENT_TYPES)} placeholder='Unchanged' />
        </Grid>
      )}
      {form.kind === 'department_change' && (
        <Grid>
          <Sel label='Department' value={form.department_id} onChange={set('department_id')} options={d.departments.filter((x) => x.active).map((x) => ({ value: x.id, label: x.name }))} placeholder='None' />
          <Sel label='Team' value={form.team_id} onChange={set('team_id')} options={d.teams.filter((t) => t.active && (!form.department_id || !t.department_id || t.department_id === form.department_id)).map((t) => ({ value: t.id, label: t.name }))} placeholder='None' />
          <Sel label='New line manager' value={form.manager_id} onChange={set('manager_id')} options={managers} placeholder='Unchanged' />
        </Grid>
      )}
      {form.kind === 'manager_change' && <Sel label='Reports to' value={form.manager_id} onChange={set('manager_id')} options={managers} placeholder='Nobody' />}
      {form.kind === 'transfer' && (
        <ResourceView resource={locations} loadingText='Loading locations…'>
          {(list) => (
            <Grid>
              <Sel label='Transfer to' value={form.business_id} onChange={set('business_id')} placeholder='Choose a location'
                options={(list || []).filter((b) => b.id !== e.business_id && !b.deleted_at).map((b) => ({ value: b.id, label: `${b.name}${b.parent_business_id ? ` · ${locationName(b)}` : ''}` }))} />
              <Inp label='Job title at the new location' value={form.job_title} onChange={set('job_title')} placeholder={e.job_title} />
            </Grid>
          )}
        </ResourceView>
      )}
      {form.kind === 'suspension' && <Muted>Suspension is recorded with its reason and effective date. Reinstate them from here when it ends.</Muted>}
      <Textarea label='Reason' value={form.reason} onChange={set('reason')} helperText='Required. Kept in the job history and the audit trail.' />
    </div>
  )
}

function PersonalDetails({ employee: e, repo, showToast }) {
  const details = useResource(() => repo.employees.privateDetails(e.id), [e.id, repo])
  const [form, setForm] = useState(null)
  return (
    <ResourceView resource={details} loadingText='Loading personal details…'>
      {(row) => (
        <Section title='Personal details' description='Seen only by people who manage employees, and by the employee.'
          actions={<GhostBtn onClick={() => setForm(Object.fromEntries(PRIVATE_FIELDS.map(([k]) => [k, row?.[k] || ''])))}>Edit</GhostBtn>}>
          <Details items={PRIVATE_FIELDS.map(([k, label]) => [label, k === 'date_of_birth' ? formatDate(row?.[k]) : row?.[k]])} />
          <FormDialog show={!!form} title='Personal details' onClose={() => setForm(null)}
            onSubmit={async () => {
              await repo.employees.savePrivateDetails(e.id, Object.fromEntries(Object.entries(form).map(([k, v]) => [k, String(v).trim() || null])))
              showToast('Saved'); details.reload()
            }}>
            {form && (
              <Grid>
                {PRIVATE_FIELDS.map(([k, label, type]) => <Inp key={k} label={label} type={type} value={form[k]} onChange={(v) => setForm((f) => ({ ...f, [k]: v }))} />)}
              </Grid>
            )}
          </FormDialog>
        </Section>
      )}
    </ResourceView>
  )
}

function JobHistory({ employee: e, directory: d, repo, caps, showToast, onChanged }) {
  const history = useResource(() => repo.employees.history(e.id), [e.id, repo, e.status, e.job_title, e.department_id, e.manager_id])
  const [cancel, setCancel] = useState(null)
  return (
    <Section title='Job history' description='Every hire, change and exit with its effective date and reason. Entries are never edited; a scheduled change can be cancelled before it takes effect.'>
      <ResourceView resource={history} loadingText='Loading history…'>
        {(rows) => (
          <DataTable rows={rows || []} empty={<Muted>No history yet.</Muted>} columns={[
            { key: 'kind', label: 'Change', render: (a) => CHANGE_KINDS[a.kind] || a.kind },
            { key: 'effective_date', label: 'Effective', render: (a) => formatDate(a.effective_date) },
            { key: 'changes', label: 'Details', render: (a) => describeChanges(a.changes, { ...d, business: () => 'another location' }) || '—' },
            { key: 'reason', label: 'Reason', render: (a) => a.reason || a.cancel_reason || '—' },
            { key: 'state', label: 'State', render: (a) => { const [label, type] = assignmentState(a); return <span><Pill label={label} type={type} />{a.apply_error ? <><br /><Muted>{a.apply_error}</Muted></> : null}</span> } },
          ]}
          actions={(a) => (!a.applied_at && !a.cancelled_at && (caps.administer || (caps.employees && !['suspension', 'reinstatement'].includes(a.kind)))
            ? <GhostBtn onClick={() => setCancel({ a, reason: '' })}>Cancel</GhostBtn> : null)} />
        )}
      </ResourceView>
      <FormDialog show={!!cancel} title='Cancel this scheduled change?' danger submitLabel='Cancel change' onClose={() => setCancel(null)}
        onSubmit={async () => {
          const p = reasonProblem(cancel.reason)
          if (p) throw new Error(p)
          await repo.employees.cancelChange(cancel.a.id, cancel.reason.trim())
          showToast('Change cancelled'); history.reload(); onChanged()
        }}>
        {cancel && <Textarea label='Reason' value={cancel.reason} onChange={(v) => setCancel((c) => ({ ...c, reason: v }))} />}
      </FormDialog>
    </Section>
  )
}

// Where the employee record and the CareHub login disagree, say so and point to the one place that changes the login:
// the Staff page, which keeps its own confirmation (DEACTIVATE typed) and permission checks. Inviting is the Owner's,
// as on the Staff page; the invitation is linked to this record once it is sent.
function LoginNotes({ employee: e, login, owner }) {
  const linkStyle = { fontWeight: 700, color: theme.tealDeep }
  if (!e.staff_id && e.status !== 'exited') {
    return (
      <p style={{ margin: `${theme.space[6]}px 0 0`, fontSize: theme.type.bodySm.size, color: theme.gray600 }}>
        Without a CareHub login they cannot clock in or use My HR.{' '}
        {owner ? <Link to={`/dashboard/staff?invite=${e.id}`} style={linkStyle}>Invite {e.preferred_name || e.first_name} to CareHub</Link>
          : 'The business owner can invite them from the Staff page.'}
      </p>
    )
  }
  if (e.status === 'exited' && login?.status === 'active') {
    return (
      <p role='status' style={{ margin: `${theme.space[6]}px 0 0`, padding: theme.space[6], borderRadius: theme.radius.md, background: theme.warningBg, color: theme.warning, fontSize: theme.type.bodySm.size }}>
        They have left, but their CareHub login can still sign in.{' '}
        {owner ? <Link to={`/dashboard/staff?deactivate=${login.id}`} style={linkStyle}>Deactivate their login</Link>
          : 'Ask the business owner to deactivate it on the Staff page.'}
      </p>
    )
  }
  return null
}
