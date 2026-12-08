// Create or edit a custom admin role: its name (create only), description and the sections it can open. The sections
// are the sidebar's own items, grouped as in the sidebar, and each section key is exactly the permission the server
// checks (adminAccess.js ADMIN_ACTIONS), so what is ticked here is what the role can do. The server drops unknown keys
// and refuses a role with no sections.
import { useState } from 'react'
import { Button, Input, Modal, Textarea } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { NAV_GROUPS } from '../navigation.js'

export default function RoleEditor({ role, busy, onCancel, onSave }) {
  const editing = Boolean(role)
  const [name, setName] = useState(role?.name || '')
  const [description, setDescription] = useState(role?.description || '')
  const [perms, setPerms] = useState(() => ({ ...(role?.permissions || {}) }))
  const chosen = Object.keys(perms).filter((k) => perms[k] === true)
  const valid = (editing || name.trim().length >= 2) && chosen.length > 0

  const toggle = (key) => setPerms((p) => {
    const next = { ...p }
    if (next[key]) delete next[key]
    else next[key] = true
    return next
  })
  const setGroup = (group, on) => setPerms((p) => {
    const next = { ...p }
    for (const item of group.items) { if (on) next[item.key] = true; else delete next[item.key] }
    return next
  })

  return (
    <Modal
      show
      onClose={onCancel}
      size="lg"
      title={editing ? `Edit role: ${role.name.replace(/_/g, ' ')}` : 'New role'}
      footer={(
        <>
          <Button variant="ghost" onClick={onCancel} style={{ flex: 1 }}>Cancel</Button>
          <Button variant="primary" disabled={!valid || busy} onClick={() => onSave({ name: name.trim(), description: description.trim(), permissions: Object.fromEntries(chosen.map((k) => [k, true])) })} style={{ flex: 1 }}>
            {busy ? 'Saving…' : editing ? 'Save role' : 'Create role'}
          </Button>
        </>
      )}
    >
      <div style={{ display: 'grid', gap: 12 }}>
        {!editing && <Input label="Role name" value={name} onChange={setName} required maxLength={40} helperText="Letters, numbers and spaces. Stored as lower_case_with_underscores." />}
        <Textarea label="Description (optional)" value={description} onChange={setDescription} rows={2} maxLength={200} />
        <p style={{ margin: 0, fontSize: 12.5, color: theme.textMid }}>
          Choose what this role can open. {chosen.length} of {NAV_GROUPS.reduce((n, g) => n + g.items.length, 0)} sections chosen.
          Writes in Teams &amp; roles always need a super admin, whatever is ticked here.
        </p>
        {NAV_GROUPS.map((group) => {
          const all = group.items.every((i) => perms[i.key])
          return (
            <fieldset key={group.id} style={{ border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, padding: '10px 12px', margin: 0 }}>
              <legend style={{ fontSize: 13, fontWeight: 800, padding: '0 4px' }}>{group.label}</legend>
              <button type="button" onClick={() => setGroup(group, !all)} style={{ minHeight: 36, border: 'none', background: 'none', color: theme.tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer', padding: 0, marginBottom: 4 }}>
                {all ? `Clear ${group.label}` : `Choose all in ${group.label}`}
              </button>
              {group.items.map((item) => (
                <label key={item.key} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', minHeight: 44, padding: '6px 0', cursor: 'pointer' }}>
                  <input type="checkbox" checked={Boolean(perms[item.key])} onChange={() => toggle(item.key)} style={{ marginTop: 3 }} />
                  <span>
                    <span style={{ fontSize: 13, fontWeight: 600, color: theme.textDark }}>{item.label}</span>
                    <span style={{ display: 'block', fontSize: 12, color: theme.textLight }}>{item.description}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )
        })}
      </div>
    </Modal>
  )
}
