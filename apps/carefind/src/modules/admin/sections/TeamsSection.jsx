// Staff accounts, teams and roles. Anyone with `teams` can read them; every change needs a super admin (the server
// enforces this; the controls are hidden for everyone else). The server also refuses: changing your own role or status,
// removing the last active super admin, creating an account directly as super admin, editing or deleting system roles,
// and deleting a role someone still holds. Granting super admin needs a second, explicit confirmation.
import { useMemo, useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { Button, Card, DataTable, Empty, ErrorState, Input, Loading, Modal, Pill, Select } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, timeAgo } from '../ui'
import { useAdmin } from '../AdminContext.jsx'
import { describeQueryError, useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'
import { SUPER_ADMIN_ROLE } from '../lib/adminAccess.js'
import { findNavItem } from '../navigation.js'
import RoleEditor from '../components/RoleEditor.jsx'

const READS = ['list_staff', 'list_teams', 'list_admin_roles']
const roleLabel = (name) => (name || 'no role').replace(/_/g, ' ')

function NewStaffDialog({ roles, teams, onClose }) {
  const { run, pending } = useAdminMutation()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState('')
  const [team, setTeam] = useState('')
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
  const valid = name.trim() && emailOk && password.length >= 10 && role
  const roleOptions = roles.filter((r) => r.name !== SUPER_ADMIN_ROLE).map((r) => ({ value: r.name, label: roleLabel(r.name) }))

  async function create() {
    const result = await run('create_staff', { newName: name.trim(), newEmail: email.trim(), newPassword: password, newRole: role, teamId: team || null }, {
      success: `${name.trim()} can now sign in to the admin panel.`,
      invalidate: READS,
    })
    if (result) onClose()
  }

  return (
    <Modal show onClose={onClose} title="Add a staff member" footer={(
      <>
        <Button variant="ghost" onClick={onClose} style={{ flex: 1 }}>Cancel</Button>
        <Button variant="primary" disabled={!valid || Boolean(pending)} onClick={create} style={{ flex: 1 }}>{pending ? 'Creating…' : 'Create account'}</Button>
      </>
    )}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Input label="Full name" value={name} onChange={setName} required maxLength={120} />
        <Input label="Email" type="email" value={email} onChange={setEmail} required autoComplete="off" error={email && !emailOk ? 'Enter a valid email address.' : undefined} />
        <Input label="Temporary password" type="password" value={password} onChange={setPassword} required autoComplete="new-password" helperText="At least 10 characters. Share it privately; they should change it after signing in." error={password && password.length < 10 ? 'At least 10 characters.' : undefined} />
        <Select label="Role" value={role} onChange={setRole} options={roleOptions} placeholder="Choose a role" required helperText="To make someone a super admin, create them with another role, then change it in the staff list." />
        <Select label="Team (optional)" value={team} onChange={setTeam} options={teams.map((t) => ({ value: t.id, label: t.name }))} placeholder="No team" />
      </div>
    </Modal>
  )
}

function StaffTab({ staff, roles, teams }) {
  const { admin, isSuperAdmin, confirm } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [adding, setAdding] = useState(false)
  const teamName = Object.fromEntries(teams.map((t) => [t.id, t.name]))

  async function changeRole(s, roleId) {
    const role = roles.find((r) => r.id === roleId)
    if (!role || role.id === s.role_id) return
    const ok = await confirm({
      title: `Make ${s.full_name || s.email} ${roleLabel(role.name)}?`,
      consequence: role.fullAccess ? 'Super admins can open every section and change every staff account and role, including yours.' : `They will be able to open only what the ${roleLabel(role.name)} role allows.`,
      confirmLabel: 'Change role',
      danger: Boolean(role.fullAccess),
    })
    if (!ok) return
    let needsConfirm = false
    const first = await run('assign_admin_role', { staffId: s.id, roleId }, {
      success: 'Role changed.',
      invalidate: READS,
      onError: (err) => { needsConfirm = err.code === 'confirm_super_admin'; return needsConfirm },
    })
    if (first || !needsConfirm) return
    const sure = await confirm({
      title: 'Grant full super admin access?',
      consequence: `${s.full_name || s.email} will have unrestricted access to CareFind admin, including money, staff and roles. This is recorded in the audit log.`,
      confirmLabel: 'Grant super admin',
    })
    if (sure) await run('assign_admin_role', { staffId: s.id, roleId, confirmSuperAdmin: true }, { success: 'Super admin granted.', invalidate: READS })
  }

  async function toggle(s) {
    const deactivate = s.is_active
    const ok = await confirm({
      title: `${deactivate ? 'Deactivate' : 'Reactivate'} ${s.full_name || s.email}?`,
      consequence: deactivate ? 'They can no longer use the admin panel. Their actions stay in the audit log. You can reactivate them later.' : 'They can sign in to the admin panel again with their existing role.',
      confirmLabel: deactivate ? 'Deactivate' : 'Reactivate',
      danger: deactivate,
    })
    if (ok) await run('toggle_staff', { staffId: s.id, isActive: !deactivate }, { success: deactivate ? 'Account deactivated.' : 'Account reactivated.', invalidate: READS })
  }

  async function changeTeam(s, teamId) {
    if ((s.team_id || '') === teamId) return
    await run('update_staff', { staffId: s.id, teamId: teamId || null }, { success: 'Team changed.', invalidate: ['list_staff'] })
  }

  const columns = [
    { key: 'name', label: 'Staff member', sortable: true, sortValue: (s) => s.full_name || s.email, render: (s) => (
      <span><strong>{s.full_name || 'No name'}</strong>{s.id === admin?.id && <> <Pill label="You" type="teal" /></>}
        <span style={{ display: 'block', fontSize: 11.5, color: theme.textLight, overflowWrap: 'anywhere' }}>{s.email}</span></span>
    ) },
    { key: 'role', label: 'Role', render: (s) => (isSuperAdmin && s.id !== admin?.id
      ? <Select aria-label={`Role for ${s.full_name || s.email}`} value={s.role_id || ''} onChange={(v) => changeRole(s, v)} options={roles.map((r) => ({ value: r.id, label: roleLabel(r.name) }))} placeholder="No role" style={{ minWidth: 160 }} />
      : <Pill label={roleLabel(s.role)} type={s.role === SUPER_ADMIN_ROLE ? 'purple' : 'gray'} />) },
    { key: 'team', label: 'Team', render: (s) => (isSuperAdmin
      ? <Select aria-label={`Team for ${s.full_name || s.email}`} value={s.team_id || ''} onChange={(v) => changeTeam(s, v)} options={teams.map((t) => ({ value: t.id, label: t.name }))} placeholder="No team" style={{ minWidth: 140 }} />
      : (teamName[s.team_id] || <span style={{ color: theme.textLight }}>No team</span>)) },
    { key: 'status', label: 'Status', render: (s) => (s.is_active ? <Pill label="Active" type="green" /> : <Pill label="Deactivated" type="gray" />) },
    { key: 'last_login', label: 'Last signed in', sortable: true, render: (s) => <span title={s.last_login ? new Date(s.last_login).toLocaleString() : undefined}>{timeAgo(s.last_login)}</span> },
  ]

  return (
    <div>
      {isSuperAdmin && <div style={{ marginBottom: 12 }}><Button variant="primary" leftIcon={<Plus size={14} />} onClick={() => setAdding(true)}>Add staff member</Button></div>}
      <DataTable
        rows={staff}
        columns={columns}
        pageSize={25}
        actions={isSuperAdmin ? (s) => (s.id === admin?.id ? null : <Button variant={s.is_active ? 'danger' : 'outline'} disabled={Boolean(pending)} onClick={() => toggle(s)}>{s.is_active ? 'Deactivate' : 'Reactivate'}</Button>) : undefined}
        empty={<Empty message="No staff accounts yet." />}
      />
      {adding && <NewStaffDialog roles={roles} teams={teams} onClose={() => setAdding(false)} />}
    </div>
  )
}

function TeamsTab({ staff, teams }) {
  const { isSuperAdmin } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [name, setName] = useState('')
  const members = useMemo(() => {
    const m = {}
    for (const s of staff) if (s.team_id) m[s.team_id] = [...(m[s.team_id] || []), s.full_name || s.email]
    return m
  }, [staff])

  async function create(e) {
    e.preventDefault()
    if (!name.trim()) return
    if (await run('create_team', { name: name.trim() }, { success: 'Team created.', invalidate: ['list_teams'] })) setName('')
  }

  return (
    <div>
      {isSuperAdmin && (
        <Card style={{ padding: 16, marginBottom: 14 }}>
          <form onSubmit={create} style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <Input label="New team name" value={name} onChange={setName} maxLength={80} style={{ flex: '1 1 240px' }} />
            <Button type="submit" variant="primary" disabled={!name.trim() || Boolean(pending)}>Create team</Button>
          </form>
        </Card>
      )}
      {teams.length === 0 && <Card><Empty message="No teams yet. Teams group staff; they do not change what anyone can open." /></Card>}
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))' }}>
        {teams.map((t) => (
          <Card key={t.id} style={{ padding: 14 }}>
            <strong style={{ fontSize: 14 }}>{t.name}</strong>
            <span style={{ display: 'block', fontSize: 12, color: theme.textLight, marginBottom: 6 }}>{(members[t.id] || []).length} member{(members[t.id] || []).length === 1 ? '' : 's'}</span>
            <span style={{ fontSize: 12.5, color: theme.textMid }}>{(members[t.id] || []).join(', ') || 'No one yet'}</span>
          </Card>
        ))}
      </div>
    </div>
  )
}

function RolesTab({ roles }) {
  const { isSuperAdmin, confirm } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [editing, setEditing] = useState(null) // null | 'new' | role

  async function save(values) {
    const result = editing === 'new'
      ? await run('create_admin_role', values, { success: 'Role created.', invalidate: ['list_admin_roles'] })
      : await run('update_admin_role', { roleId: editing.id, permissions: values.permissions, description: values.description }, { success: 'Role saved. Staff with this role get the change the next time the panel checks their access.', invalidate: ['list_admin_roles'] })
    if (result) setEditing(null)
  }

  async function remove(r) {
    const ok = await confirm({ title: `Delete the ${roleLabel(r.name)} role?`, consequence: 'The role is removed. No one holds it, so no one loses access.', confirmLabel: 'Delete role' })
    if (ok) await run('delete_admin_role', { roleId: r.id }, { success: 'Role deleted.', invalidate: ['list_admin_roles'] })
  }

  return (
    <div>
      {isSuperAdmin && <div style={{ marginBottom: 12 }}><Button variant="primary" leftIcon={<Plus size={14} />} onClick={() => setEditing('new')}>New role</Button></div>}
      <div style={{ display: 'grid', gap: 10 }}>
        {roles.map((r) => {
          const keys = r.fullAccess ? [] : Object.keys(r.permissions || {}).filter((k) => r.permissions[k] === true)
          const locked = r.is_system || r.fullAccess
          return (
            <Card key={r.id} style={{ padding: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                <div style={{ minWidth: 0, flex: '1 1 300px' }}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 14, textTransform: 'capitalize' }}>{roleLabel(r.name)}</strong>
                    {r.fullAccess && <Pill label="Full access" type="purple" />}
                    {r.is_system && <Pill label="System role" type="gray" />}
                    <span style={{ fontSize: 12, color: theme.textLight }}>{r.staffCount} staff</span>
                  </div>
                  {r.description && <p style={{ margin: '4px 0 0', fontSize: 12.5, color: theme.textMid }}>{r.description}</p>}
                  <p style={{ margin: '6px 0 0', fontSize: 12.5, color: theme.textDark }}>
                    {r.fullAccess ? 'Every section, and every change in Teams & roles.' : keys.length ? keys.map((k) => findNavItem(k)?.label || k).join(', ') : 'No sections.'}
                  </p>
                </div>
                {isSuperAdmin && !locked && (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Button variant="outline" onClick={() => setEditing(r)}>Edit</Button>
                    <Button variant="danger" disabled={Boolean(pending) || r.staffCount > 0} title={r.staffCount > 0 ? 'Give its staff another role first' : undefined} onClick={() => remove(r)}>Delete</Button>
                  </div>
                )}
              </div>
            </Card>
          )
        })}
      </div>
      {editing && <RoleEditor role={editing === 'new' ? null : editing} busy={Boolean(pending)} onCancel={() => setEditing(null)} onSave={save} />}
    </div>
  )
}

const TABS = [{ id: 'staff', label: 'Staff' }, { id: 'teams', label: 'Teams' }, { id: 'roles', label: 'Roles' }]

export default function TeamsSection() {
  const { isSuperAdmin } = useAdmin()
  const [tab, setTab] = useState('staff')
  const staffQ = useAdminQuery('list_staff')
  const teamsQ = useAdminQuery('list_teams')
  const rolesQ = useAdminQuery('list_admin_roles')
  const queries = [staffQ, teamsQ, rolesQ]
  const loading = queries.some((q) => q.isLoading)
  const failed = queries.find((q) => q.error)
  const refreshing = queries.some((q) => q.isFetching)

  return (
    <div>
      <AdminPageHeader title="Teams & roles" subtitle={isSuperAdmin ? 'Staff accounts, teams and what each role can open.' : 'Staff accounts, teams and roles. Only a super admin can change them.'}>
        <Button variant="ghost" leftIcon={<RefreshCw size={14} />} disabled={refreshing} onClick={() => queries.forEach((q) => q.refetch())}>{refreshing ? 'Refreshing…' : 'Refresh'}</Button>
      </AdminPageHeader>
      <div role="tablist" aria-label="Teams and roles" style={{ display: 'flex', gap: 6, borderBottom: `1px solid ${theme.border}`, marginBottom: 16 }}>
        {TABS.map((t) => (
          <button key={t.id} role="tab" id={`teams-tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`teams-panel-${t.id}`} onClick={() => setTab(t.id)}
            style={{ minHeight: 44, padding: '0 16px', border: 'none', background: 'none', cursor: 'pointer', fontWeight: 700, fontSize: 13.5, color: tab === t.id ? theme.tealDeep : theme.textMid, borderBottom: `3px solid ${tab === t.id ? theme.tealDeep : 'transparent'}`, marginBottom: -1 }}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`teams-panel-${tab}`} aria-labelledby={`teams-tab-${tab}`}>
        {loading && <Loading text="Loading staff, teams and roles…" />}
        {!loading && failed && (() => { const e = describeQueryError(failed.error); return <ErrorState message={`Teams & roles could not be loaded: ${e.message}`} onRetry={e.retryable ? () => queries.forEach((q) => q.error && q.refetch()) : undefined} /> })()}
        {!loading && !failed && tab === 'staff' && <StaffTab staff={staffQ.data?.staff || []} roles={rolesQ.data?.data || []} teams={teamsQ.data?.teams || []} />}
        {!loading && !failed && tab === 'teams' && <TeamsTab staff={staffQ.data?.staff || []} teams={teamsQ.data?.teams || []} />}
        {!loading && !failed && tab === 'roles' && <RolesTab roles={rolesQ.data?.data || []} />}
      </div>
    </div>
  )
}
