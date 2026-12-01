import { useState } from 'react'
import { theme } from '../../../styles/theme'
import { Card, Input, Select, TealBtn, GhostBtn, Pill, Loading, ErrorState, Toggle } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { extendedServiceStates } from '../services/setup'
import {
  EXTENDED_SERVICES, REGISTER_EXAMPLES, registerKey, registerShapeProblem, registerDefinition, checklistShapeProblem,
} from '../services/extended'
import { useLoad, sectionTitle, muted, grid } from '../nursing/shared'

// Hospital Setup › Extended services (carehub_20270220): switch inpatient services, procedures, referrals and chronic
// care on or off (off by default), and keep their configuration as versioned definitions (draft → approved → active):
// the hospital's own pre-procedure checklist and its chronic disease registers. Nothing clinical is built in; the
// examples are blank drafts (owner decision 2026-12-01). The database checks who may and each definition's shape.

const KIND_FIELDS = [
  { field: 'measures', label: 'Measures', interval: true },
  { field: 'screenings', label: 'Screenings', interval: true },
  { field: 'immunisations', label: 'Immunisations', interval: true },
  { field: 'education', label: 'Education topics', interval: false },
]
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30)

function groups(versions = []) {
  const out = new Map()
  for (const v of versions) {
    const g = out.get(v.config_key) || { key: v.config_key, type: v.config_type, versions: [] }
    g.versions.push(v)
    out.set(v.config_key, g)
  }
  for (const g of out.values()) {
    g.active = g.versions.find((v) => v.status === 'active')
    g.approved = g.versions.find((v) => v.status === 'approved')
    g.draft = g.versions.find((v) => v.status === 'draft')
  }
  return [...out.values()]
}

export default function ExtendedServicesSetup({ businessId, repository, toast }) {
  const services = useLoad(() => repository.services(businessId), `${businessId}:services`, { label: 'Extended services' })
  const configs = useLoad(() => repository.extendedConfigVersions(businessId), `${businessId}:configs`, { label: 'Extended configuration' })
  const [busy, setBusy] = useState('')

  async function run(key, fn, done) {
    setBusy(key)
    try {
      await fn()
      toast(done)
      await Promise.all([services.reload(), configs.reload()])
    } catch (e) {
      console.error('[ExtendedServicesSetup] change failed', e)
      toast(hospitalErrorMessage(e, 'Could not save the change. Nothing was changed; please try again.'), { type: 'error' })
    } finally {
      setBusy('')
    }
  }

  if (services.status === 'loading' || configs.status === 'loading') return <Loading />
  if (services.status === 'error') return <ErrorState message={services.error} onRetry={services.reload} />
  if (configs.status === 'error') return <ErrorState message={configs.error} onRetry={configs.reload} />
  const states = extendedServiceStates(services.data || [])
  const all = groups(configs.data || [])
  const checklist = all.find((g) => g.type === 'form' && g.key === 'procedure_checklist')
  const registers = all.filter((g) => g.type === 'template' && g.key.startsWith('register.'))
  const props = { businessId, repository, run, busy }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <Card style={{ padding: '16px 20px' }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>Extended services</h2>
        <div style={{ ...muted, margin: '4px 0 6px' }}>
          These are off until you switch them on. Their screens appear only where they are on, and only to the clinical roles that use them.
        </div>
        {EXTENDED_SERVICES.map((s) => (
          <div key={s.key} aria-busy={busy === s.key}>
            <Toggle label={s.label} desc={`${s.help}${states[s.key] ? '' : ' (off)'}`} value={states[s.key]}
              onChange={(v) => busy || run(s.key, () => repository.setExtendedService(businessId, s.key, v), `${s.label} switched ${v ? 'on' : 'off'}.`)} />
          </div>
        ))}
      </Card>

      <ChecklistCard group={checklist} {...props} />

      <Card style={{ padding: '16px 20px' }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>Chronic disease registers</h2>
        <div style={{ ...muted, margin: '4px 0 10px' }}>
          A register lists what to track for a long-term condition. Intervals are optional: an item with an interval is reported as a care gap when it
          is overdue; immunisations and education topics without one are due once. Your clinical lead decides the content; nothing is built in.
        </div>
        <NewRegister existing={registers.map((g) => g.key)} {...props} />
        {registers.length === 0 && <div style={{ ...muted, marginTop: 10 }}>No registers yet.</div>}
        <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
          {registers.map((g) => <RegisterCard key={g.key} group={g} {...props} />)}
        </div>
      </Card>
    </div>
  )
}

function VersionPills({ group }) {
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {group?.active ? <Pill label={`Active: version ${group.active.version}`} type='green' /> : <Pill label='Not in use' type='gray' />}
      {group?.draft && <Pill label={`Draft: version ${group.draft.version}`} type='amber' />}
      {group?.approved && <Pill label={`Approved: version ${group.approved.version}`} type='blue' />}
    </div>
  )
}

function Lifecycle({ group, repository, run, busy, editing, onEdit, onStart, what }) {
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
      {!group?.draft && !editing && <GhostBtn onClick={onStart} disabled={!!busy}>{group?.active ? 'Edit as a new version' : 'Set up'}</GhostBtn>}
      {group?.draft && !editing && <GhostBtn onClick={onEdit} disabled={!!busy}>Edit draft</GhostBtn>}
      {group?.draft && !editing && (
        <GhostBtn disabled={!!busy} onClick={() => run(group.key, () => repository.transitionConfig(group.draft.id, 'approve'), `${what} approved. Activate it to put it in use.`)}>Approve</GhostBtn>
      )}
      {group?.approved && !editing && (
        <TealBtn disabled={!!busy} onClick={() => run(group.key, () => repository.transitionConfig(group.approved.id, 'activate'), `${what} activated.`)}>Activate</TealBtn>
      )}
    </div>
  )
}

// ── Procedure checklist ─────────────────────────────────────────────────────────────────────────────────────────────

function ChecklistCard({ group, businessId, repository, run, busy }) {
  const [edit, setEdit] = useState(null)
  const [error, setError] = useState('')
  const shown = group?.draft || group?.active || group?.approved
  async function save() {
    const def = { items: (edit.items || []).map((i) => ({ ...i, code: i.code || slug(i.label) })) }
    const problem = checklistShapeProblem(def)
    if (problem) { setError(problem); return }
    setError('')
    await run('procedure_checklist', () => (group?.draft
      ? repository.updateConfigDraft(group.draft.id, { definition: def })
      : repository.createConfigDraft(businessId, { type: 'form', key: 'procedure_checklist', definition: def })), 'Checklist draft saved.')
    setEdit(null)
  }
  const setItem = (i, k, v) => setEdit({ items: edit.items.map((x, n) => (n === i ? { ...x, [k]: v } : x)) })
  return (
    <Card style={{ padding: '16px 20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>Pre-procedure checklist</h2>
        <VersionPills group={group} />
      </div>
      <div style={{ ...muted, margin: '4px 0 10px' }}>
        Optional. When active, the pre-procedure assessment asks these questions. Without one, staff write the assessment as text.
      </div>
      {edit ? (
        <div style={{ display: 'grid', gap: 8 }}>
          {edit.items.map((it, i) => (
            <div key={i} style={grid(160)}>
              <Input id={`chk-label-${i}`} label='Question' value={it.label} onChange={(v) => setItem(i, 'label', v)} />
              <Select id={`chk-kind-${i}`} label='Answer' value={it.kind} onChange={(v) => setItem(i, 'kind', v)}
                options={[{ value: 'yes_no', label: 'Yes or no' }, { value: 'text', label: 'Text' }]} />
              <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', minHeight: 44, fontSize: 13, color: theme.navy }}>
                <input type='checkbox' checked={!!it.required} onChange={(e) => setItem(i, 'required', e.target.checked)} /> Required
              </label>
              <GhostBtn onClick={() => setEdit({ items: edit.items.filter((_, n) => n !== i) })}>Remove</GhostBtn>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <GhostBtn onClick={() => setEdit({ items: [...edit.items, { label: '', kind: 'yes_no', required: false }] })}>Add a question</GhostBtn>
            <TealBtn onClick={save} disabled={!!busy}>Save draft</TealBtn>
            <GhostBtn onClick={() => { setEdit(null); setError('') }}>Cancel</GhostBtn>
          </div>
          {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
        </div>
      ) : shown ? (
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {(shown.definition.items || []).map((i) => <li key={i.code} style={{ fontSize: 13, color: theme.navy }}>{i.label} · {i.kind === 'yes_no' ? 'yes/no' : 'text'}{i.required ? ' (required)' : ''}</li>)}
        </ul>
      ) : null}
      <Lifecycle group={group} repository={repository} run={run} busy={busy} editing={!!edit} what='Checklist'
        onEdit={() => setEdit(structuredClone(group.draft.definition))}
        onStart={() => setEdit(structuredClone(group?.active?.definition || { items: [{ label: '', kind: 'yes_no', required: false }] }))} />
    </Card>
  )
}

// ── Registers ───────────────────────────────────────────────────────────────────────────────────────────────────────

function NewRegister({ existing, businessId, repository, run, busy }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const examples = REGISTER_EXAMPLES.filter((x) => !existing.includes(x.key))
  async function create(key, definition, done) {
    if (existing.includes(key)) { setError('A register with this name already exists.'); return }
    setError('')
    await run(key, () => repository.createConfigDraft(businessId, { type: 'template', key, definition, note: 'New register' }), done)
  }
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <form onSubmit={(e) => { e.preventDefault(); const key = registerKey(name); if (!key) { setError('Name the register.'); return } create(key, { name: name.trim() }, 'Register drafted. Add what it tracks, then approve it.'); setName('') }}
        style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <Input id='reg-new-name' label='New register' value={name} onChange={setName} placeholder='For example: Asthma' style={{ flex: '1 1 220px' }} />
        <GhostBtn type='submit' disabled={!!busy}>Create draft</GhostBtn>
      </form>
      {examples.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={muted}>Start from a blank example:</span>
          {examples.map((x) => (
            <GhostBtn key={x.key} disabled={!!busy} onClick={() => create(x.key, x.definition, `${x.definition.name} example drafted. It has no intervals or targets; your clinical lead completes it.`)}>
              {x.definition.name}
            </GhostBtn>
          ))}
        </div>
      )}
      {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
    </div>
  )
}

function RegisterCard({ group, businessId, repository, run, busy }) {
  const [edit, setEdit] = useState(null)
  const [error, setError] = useState('')
  const shown = group.draft || group.active || group.approved
  const def = shown?.definition || {}
  async function save() {
    const clean = { ...edit }
    for (const k of KIND_FIELDS) clean[k.field] = (edit[k.field] || []).map((i) => ({ ...i, code: i.code || slug(i.label) }))
    const problem = registerShapeProblem(clean)
    if (problem) { setError(problem); return }
    setError('')
    const definition = registerDefinition(clean)
    await run(group.key, () => (group.draft
      ? repository.updateConfigDraft(group.draft.id, { definition })
      : repository.createConfigDraft(businessId, { type: 'template', key: group.key, definition })), 'Register draft saved.')
    setEdit(null)
  }
  const setList = (field, i, k, v) => setEdit({ ...edit, [field]: (edit[field] || []).map((x, n) => (n === i ? { ...x, [k]: v } : x)) })
  return (
    <section aria-label={`Register ${def.name || group.key}`} style={{ border: `1px solid ${theme.border}`, borderRadius: 10, padding: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ color: theme.navy }}>{def.name || group.key}</strong>
        <VersionPills group={group} />
      </div>
      {edit ? (
        <div style={{ display: 'grid', gap: 10, marginTop: 8 }}>
          <div style={grid(200)}>
            <Input id={`${group.key}-name`} label='Name' value={edit.name || ''} onChange={(v) => setEdit({ ...edit, name: v })} />
            <Input id={`${group.key}-review`} label='Review every (days, optional)' type='number' value={edit.review_interval_days ?? ''} onChange={(v) => setEdit({ ...edit, review_interval_days: v })} />
          </div>
          <Input id={`${group.key}-desc`} label='Description (optional)' value={edit.description || ''} onChange={(v) => setEdit({ ...edit, description: v })} />
          {KIND_FIELDS.map((k) => (
            <fieldset key={k.field} style={{ border: `1px solid ${theme.border}`, borderRadius: 8, padding: 10 }}>
              <legend style={{ fontSize: 13, fontWeight: 700, color: theme.navy }}>{k.label}</legend>
              {(edit[k.field] || []).map((it, i) => (
                <div key={i} style={grid(140)}>
                  <Input id={`${group.key}-${k.field}-${i}-label`} label='Label' value={it.label || ''} onChange={(v) => setList(k.field, i, 'label', v)} />
                  {k.field === 'measures' && <Input id={`${group.key}-${k.field}-${i}-unit`} label='Unit (optional)' value={it.unit || ''} onChange={(v) => setList(k.field, i, 'unit', v)} />}
                  {k.interval && <Input id={`${group.key}-${k.field}-${i}-int`} label='Every (days, optional)' type='number' value={it.interval_days ?? ''} onChange={(v) => setList(k.field, i, 'interval_days', v)} />}
                  <GhostBtn onClick={() => setEdit({ ...edit, [k.field]: edit[k.field].filter((_, n) => n !== i) })}>Remove</GhostBtn>
                </div>
              ))}
              <GhostBtn onClick={() => setEdit({ ...edit, [k.field]: [...(edit[k.field] || []), { label: '' }] })}>Add</GhostBtn>
            </fieldset>
          ))}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <TealBtn onClick={save} disabled={!!busy}>Save draft</TealBtn>
            <GhostBtn onClick={() => { setEdit(null); setError('') }}>Cancel</GhostBtn>
          </div>
          {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
        </div>
      ) : (
        <div style={{ fontSize: 13, color: theme.navy, marginTop: 6 }}>
          {def.description && <div style={muted}>{def.description}</div>}
          <div>Review: {def.review_interval_days ? `every ${def.review_interval_days} days` : 'no interval set'}</div>
          {KIND_FIELDS.map((k) => (def[k.field] || []).length > 0 && (
            <div key={k.field}>{k.label}: {(def[k.field] || []).map((i) => `${i.label}${i.unit ? ` (${i.unit})` : ''}${i.interval_days ? ` every ${i.interval_days} days` : ''}`).join(', ')}</div>
          ))}
        </div>
      )}
      <Lifecycle group={group} repository={repository} run={run} busy={busy} editing={!!edit} what='Register'
        onEdit={() => setEdit(structuredClone(group.draft.definition))}
        onStart={() => setEdit(structuredClone(def))} />
    </section>
  )
}
