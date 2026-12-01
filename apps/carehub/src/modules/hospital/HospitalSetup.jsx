import { useState, useEffect, useCallback, useRef } from 'react'
import { Building2, Users, ShieldCheck, Stethoscope, ClipboardList, FileText, BedDouble } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, SectionHead, Inp, Sel, TealBtn, GhostBtn, Loading, Empty, ErrorState, Toggle, Pill, useToast, Toast } from '../../components/ui'
import { hospitalSetupRepository } from './repositories/setup'
import ClinicalFormsSetup from './ClinicalFormsSetup'
import ReportTemplatesSetup from './ReportTemplatesSetup'
import ExtendedServicesSetup from './extended/ExtendedServicesSetup'
import { hospitalErrorMessage } from './services'
import {
  SERVICES, serviceStates, UNIT_KINDS, unitKindLabel, parentChoices, unitProblem, unitTree, unitPath, assignableUnits, auditEventText,
} from './services/setup'

// Hospital Setup (Hospital Model Phase 1): the clinical services this facility provides, its departments, wards,
// rooms, beds and service points, which staff work in which unit, and the audit trail. Who may open it and change
// anything is decided by the database (hospital_can_configure: the Owner, the Hospital Administrator, or a role with
// Hospital Setup ticked). docs/architecture/Hospital-Phase-1-Foundation.md

const { navy, gray500, gray400, gray100, border, tealDeep, tealMist } = theme

const TABS = [
  { key: 'services', label: 'Services', icon: Stethoscope },
  { key: 'units', label: 'Departments & wards', icon: Building2 },
  { key: 'staff', label: 'Staff assignments', icon: Users },
  { key: 'forms', label: 'Clinical forms', icon: ClipboardList },
  { key: 'extended', label: 'Extended services', icon: BedDouble },
  { key: 'reports', label: 'Report templates', icon: FileText },
  { key: 'audit', label: 'Audit trail', icon: ShieldCheck },
]

/** Loads with fn() whenever the key changes; { status: loading | error | ready, data, error, reload }. */
function useLoad(fn, key) {
  const [state, setState] = useState({ status: 'loading', data: null, error: '' })
  const fnRef = useRef(fn)
  fnRef.current = fn
  const reload = useCallback(async () => {
    setState((s) => ({ ...s, status: s.data ? s.status : 'loading' }))
    try {
      const data = await fnRef.current()
      setState({ status: 'ready', data, error: '' })
    } catch (e) {
      console.error('[HospitalSetup] load failed', e)
      setState({ status: 'error', data: null, error: hospitalErrorMessage(e, 'Could not load this section. Check your connection and try again.') })
    }
  }, [])
  useEffect(() => { reload() }, [key, reload])
  return { ...state, reload }
}

export default function HospitalSetup({ brand, repository = hospitalSetupRepository }) {
  const [tab, setTab] = useState('services')
  const toast = useToast()
  const businessId = brand?.id
  const tabRefs = useRef({})

  function onTabKey(e, index) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    const next = TABS[(index + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length].key
    setTab(next)
    tabRefs.current[next]?.focus()
  }

  if (!businessId) return <Empty icon={<Building2 size={40} />} message='Choose a hospital first.' />

  return (
    <div>
      <SectionHead title='Hospital Setup' sub='The services this hospital provides, its departments and wards, and who works where.' />
      <div role='tablist' aria-label='Hospital setup sections' style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '16px' }}>
        {TABS.map((t, i) => {
          const Icon = t.icon
          const active = tab === t.key
          return (
            <button key={t.key} type='button' role='tab' id={`hs-tab-${t.key}`} aria-selected={active} aria-controls={`hs-panel-${t.key}`}
              tabIndex={active ? 0 : -1} ref={(el) => { tabRefs.current[t.key] = el }} onClick={() => setTab(t.key)} onKeyDown={(e) => onTabKey(e, i)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', minHeight: '44px', padding: '8px 14px', borderRadius: theme.radius.md,
                border: `1px solid ${active ? tealDeep : border}`, background: active ? tealMist : 'white', color: active ? tealDeep : navy,
                fontWeight: 700, fontSize: '13px', cursor: 'pointer', fontFamily: theme.fontFamily }}>
              <Icon size={15} aria-hidden='true' /> {t.label}
            </button>
          )
        })}
      </div>
      <div role='tabpanel' id={`hs-panel-${tab}`} aria-labelledby={`hs-tab-${tab}`}>
        {tab === 'services' && <ServicesTab businessId={businessId} repository={repository} toast={toast.show} />}
        {tab === 'units' && <UnitsTab businessId={businessId} repository={repository} toast={toast.show} />}
        {tab === 'staff' && <StaffTab businessId={businessId} repository={repository} toast={toast.show} />}
        {tab === 'forms' && <ClinicalFormsSetup businessId={businessId} repository={repository} toast={toast.show} />}
        {tab === 'extended' && <ExtendedServicesSetup businessId={businessId} repository={repository} toast={toast.show} />}
        {tab === 'reports' && <ReportTemplatesSetup businessId={businessId} repository={repository} toast={toast.show} />}
        {tab === 'audit' && <AuditTab businessId={businessId} repository={repository} />}
      </div>
      <Toast msg={toast.msg} type={toast.type} actionLabel={toast.actionLabel} onAction={toast.onAction} />
    </div>
  )
}

function ServicesTab({ businessId, repository, toast }) {
  const load = useLoad(async () => {
    const [services, settings] = await Promise.all([repository.services(businessId), repository.settings(businessId)])
    return { states: serviceStates(services), restrict: settings.restrictToAssignedUnits }
  }, businessId)
  const [busy, setBusy] = useState('')

  async function change(key, run, done) {
    setBusy(key)
    try { await run(); toast(done); await load.reload() } catch (e) {
      console.error('[HospitalSetup] change failed', e)
      toast(hospitalErrorMessage(e, 'Could not save the change. Nothing was changed; please try again.'), { type: 'error' })
    }
    setBusy('')
  }

  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const { states, restrict } = load.data
  return (
    <div style={{ display: 'grid', gap: '16px' }}>
      <Card style={{ padding: '16px 20px' }}>
        <div style={{ fontSize: '15px', fontWeight: 800, color: navy }}>Clinical services</div>
        <div style={{ fontSize: '12px', color: gray500, margin: '4px 0 6px' }}>
          Switch off a service this hospital does not provide. Its screens disappear for everyone, and nobody can open its records.
        </div>
        {SERVICES.map((s) => (
          <div key={s.key} aria-busy={busy === s.key}>
            <Toggle label={s.label} desc={`${s.modules}${states[s.key] ? '' : ' (switched off)'}`} value={states[s.key]}
              onChange={(v) => busy || change(s.key, () => repository.setService(businessId, s.key, v), `${s.label} ${v ? 'switched on' : 'switched off'}.`)} />
          </div>
        ))}
      </Card>
      <Card style={{ padding: '16px 20px' }}>
        <div style={{ fontSize: '15px', fontWeight: 800, color: navy }}>Who sees which patients</div>
        <div aria-busy={busy === 'restrict'}>
          <Toggle label='Limit clinical staff to their assigned units'
            desc='When on, nurses, doctors and other clinical staff see a visit only if it has no department, or its department is one they are assigned to (Staff assignments). The owner always sees every visit.'
            value={restrict}
            onChange={(v) => busy || change('restrict', () => repository.setRestrictToAssignedUnits(businessId, v), v ? 'Clinical staff now see their units only.' : 'Clinical staff see every visit again.')} />
        </div>
      </Card>
    </div>
  )
}

function UnitsTab({ businessId, repository, toast }) {
  const load = useLoad(() => repository.units(businessId), businessId)
  const [form, setForm] = useState({ kind: 'department', name: '', code: '', parentId: '' })
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(null) // { id, name }
  const units = load.data || []

  async function add() {
    const problem = unitProblem(form, units)
    if (problem) { toast(problem, { type: 'warning' }); return }
    setSaving(true)
    try {
      await repository.addUnit(businessId, { kind: form.kind, name: form.name, code: form.code, parentId: form.parentId || null })
      toast(`${unitKindLabel(form.kind)} added.`)
      setForm((f) => ({ ...f, name: '', code: '' }))
      await load.reload()
    } catch (e) {
      console.error('[HospitalSetup] add unit failed', e)
      toast(hospitalErrorMessage(e, 'Could not add it. Nothing was saved; please try again.'), { type: 'error' })
    }
    setSaving(false)
  }

  async function update(unit, changes, done) {
    try { await repository.updateUnit(businessId, unit.id, changes); toast(done); setEditing(null); await load.reload() } catch (e) {
      console.error('[HospitalSetup] update unit failed', e)
      toast(hospitalErrorMessage(e, 'Could not save the change. Please try again.'), { type: 'error' })
    }
  }

  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const parents = parentChoices(form.kind, units)
  const tree = unitTree(units)
  return (
    <div style={{ display: 'grid', gap: '16px' }}>
      <Card style={{ padding: '16px 20px' }}>
        <div style={{ fontSize: '15px', fontWeight: 800, color: navy, marginBottom: '10px' }}>Add a department, ward, room, bed or service point</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', alignItems: 'end' }}>
          <Sel id='hs-unit-kind' label='What' value={form.kind} placeholder='Choose…'
            onChange={(v) => setForm((f) => ({ ...f, kind: v, parentId: v === 'bed' ? '' : f.parentId }))}
            options={UNIT_KINDS.map((k) => ({ value: k.key, label: k.label }))} />
          <Inp id='hs-unit-name' label='Name' value={form.name} onChange={(v) => setForm((f) => ({ ...f, name: v }))} placeholder='e.g. Medicine, Ward A, Bed 4' required />
          <Inp id='hs-unit-code' label='Code (optional)' value={form.code} onChange={(v) => setForm((f) => ({ ...f, code: v }))} placeholder='e.g. MED' />
          <Sel id='hs-unit-parent' label={form.kind === 'bed' ? 'In ward or room' : 'Inside (optional)'} value={form.parentId}
            placeholder={form.kind === 'bed' ? 'Choose a ward or room' : 'Top level'} onChange={(v) => setForm((f) => ({ ...f, parentId: v }))}
            options={parents.map((u) => ({ value: u.id, label: `${unitPath(u.id, units)} (${unitKindLabel(u.kind)})` }))} />
        </div>
        <div style={{ marginTop: '12px' }}><TealBtn onClick={add} disabled={saving}>{saving ? 'Adding…' : 'Add'}</TealBtn></div>
      </Card>
      {tree.length === 0 ? (
        <Empty icon={<Building2 size={40} />} message='No departments yet'
          description='Until you add departments or service points, Reception keeps offering its built-in list of departments.' />
      ) : (
        <Card>
          <ul aria-label='Departments, wards and beds' style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {tree.map((u) => (
              <li key={u.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap',
                padding: '10px 14px', paddingLeft: `${14 + Math.min(u.depth, 6) * 20}px`, borderBottom: `1px solid ${gray100}`, opacity: u.active ? 1 : 0.6 }}>
                {editing?.id === u.id ? (
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'end', flex: 1 }}>
                    <Inp id={`hs-rename-${u.id}`} label={`New name for ${u.name}`} value={editing.name} onChange={(v) => setEditing((x) => ({ ...x, name: v }))} />
                    <TealBtn onClick={() => (editing.name.trim() ? update(u, { name: editing.name }, 'Renamed.') : toast('Enter a name.', { type: 'warning' }))}>Save</TealBtn>
                    <GhostBtn onClick={() => setEditing(null)}>Cancel</GhostBtn>
                  </div>
                ) : (
                  <>
                    <div style={{ minWidth: 0 }}>
                      <span style={{ fontWeight: 700, fontSize: '13px', color: navy }}>{u.name}</span>
                      {u.code && <span style={{ fontSize: '12px', color: gray500 }}> · {u.code}</span>}
                      <span style={{ marginLeft: '8px' }}><Pill>{unitKindLabel(u.kind)}</Pill></span>
                      {!u.active && <span style={{ fontSize: '12px', color: gray500, marginLeft: '6px' }}>(inactive)</span>}
                    </div>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <GhostBtn aria-label={`Rename ${u.name}`} onClick={() => setEditing({ id: u.id, name: u.name })}>Rename</GhostBtn>
                      <GhostBtn aria-label={`${u.active ? 'Deactivate' : 'Reactivate'} ${u.name}`}
                        onClick={() => update(u, { active: !u.active }, u.active ? `${u.name} deactivated: it is no longer offered for new visits.` : `${u.name} reactivated.`)}>
                        {u.active ? 'Deactivate' : 'Reactivate'}
                      </GhostBtn>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  )
}

function StaffTab({ businessId, repository, toast }) {
  const load = useLoad(async () => {
    const [staff, units, assignments] = await Promise.all([repository.staff(businessId), repository.units(businessId), repository.assignments(businessId)])
    return { staff: staff || [], units: units || [], assignments: assignments || [] }
  }, businessId)
  const [form, setForm] = useState({ staffId: '', unitId: '', isLead: false })
  const [saving, setSaving] = useState(false)

  async function run(fn, done, fallback) {
    try { await fn(); toast(done); await load.reload() } catch (e) {
      console.error('[HospitalSetup] assignment change failed', e)
      toast(hospitalErrorMessage(e, fallback), { type: 'error' })
    }
  }

  async function assign() {
    if (!form.staffId || !form.unitId) { toast('Choose a staff member and a unit.', { type: 'warning' }); return }
    setSaving(true)
    await run(() => repository.addAssignment(businessId, form), 'Assigned.', 'Could not assign them. Nothing was saved; please try again.')
    setForm((f) => ({ ...f, staffId: '', isLead: false }))
    setSaving(false)
  }

  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const { staff, units, assignments } = load.data
  const choices = assignableUnits(units)
  const staffById = new Map(staff.map((s) => [s.id, s]))
  if (choices.length === 0) {
    return <Empty icon={<Users size={40} />} message='Add a department first' description='Staff are assigned to departments, units, wards and service points (Departments & wards).' />
  }
  return (
    <div style={{ display: 'grid', gap: '16px' }}>
      <Card style={{ padding: '16px 20px' }}>
        <div style={{ fontSize: '15px', fontWeight: 800, color: navy }}>Assign staff to a unit</div>
        <div style={{ fontSize: '12px', color: gray500, margin: '4px 0 10px' }}>
          A specialist is a doctor assigned to their specialty department; tick lead for the department lead. Assignments decide who sees which visits when units are limited (Services).
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', alignItems: 'end' }}>
          <Sel id='hs-assign-staff' label='Staff member' value={form.staffId} placeholder='Choose…' onChange={(v) => setForm((f) => ({ ...f, staffId: v }))}
            options={staff.map((s) => ({ value: s.id, label: `${s.full_name || 'Unnamed'} (${s.role || 'no role'})` }))} />
          <Sel id='hs-assign-unit' label='Unit' value={form.unitId} placeholder='Choose…' onChange={(v) => setForm((f) => ({ ...f, unitId: v }))}
            options={choices.map((u) => ({ value: u.id, label: unitPath(u.id, units) }))} />
          <label htmlFor='hs-assign-lead' style={{ display: 'flex', alignItems: 'center', gap: '8px', minHeight: '44px', fontSize: '13px', color: navy, fontWeight: 600 }}>
            <input id='hs-assign-lead' type='checkbox' checked={form.isLead} onChange={(e) => setForm((f) => ({ ...f, isLead: e.target.checked }))} style={{ width: '18px', height: '18px' }} />
            Lead of this unit
          </label>
        </div>
        {staff.length === 0 && <div style={{ fontSize: '12px', color: gray500, marginTop: '8px' }}>No active staff yet. Invite staff in Staff first.</div>}
        <div style={{ marginTop: '12px' }}><TealBtn onClick={assign} disabled={saving || staff.length === 0}>{saving ? 'Assigning…' : 'Assign'}</TealBtn></div>
      </Card>
      {assignments.length === 0 ? (
        <Empty icon={<Users size={40} />} message='Nobody is assigned yet' />
      ) : (
        <Card>
          <ul aria-label='Staff assignments' style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {assignments.map((a) => {
              const person = staffById.get(a.staff_id)
              const name = person?.full_name || 'Former staff member'
              return (
                <li key={a.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', padding: '10px 14px', borderBottom: `1px solid ${gray100}` }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: '13px', color: navy }}>{name}{a.is_lead && <span style={{ marginLeft: '8px' }}><Pill>Lead</Pill></span>}</div>
                    <div style={{ fontSize: '12px', color: gray500 }}>{person?.role || ''}{person?.role ? ' · ' : ''}{unitPath(a.unit_id, units) || 'Unit no longer listed'}</div>
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <GhostBtn aria-label={`${a.is_lead ? 'Remove lead from' : 'Make lead:'} ${name}`}
                      onClick={() => run(() => repository.setLead(businessId, a.id, !a.is_lead), a.is_lead ? 'No longer the lead.' : 'Now the lead.', 'Could not save the change. Please try again.')}>
                      {a.is_lead ? 'Not lead' : 'Make lead'}
                    </GhostBtn>
                    <GhostBtn aria-label={`Remove ${name} from ${unitPath(a.unit_id, units)}`}
                      onClick={() => run(() => repository.removeAssignment(businessId, a.id), 'Assignment removed.', 'Could not remove it. Please try again.')}>
                      Remove
                    </GhostBtn>
                  </div>
                </li>
              )
            })}
          </ul>
        </Card>
      )}
    </div>
  )
}

function AuditTab({ businessId, repository }) {
  const load = useLoad(() => repository.auditEvents(businessId, 100), businessId)
  // Clinical record changes are for the Owner (the database returns nothing to anyone else); a failure shows a note.
  const changes = useLoad(() => (repository.clinicalChanges ? repository.clinicalChanges(businessId, 100) : Promise.resolve([])), businessId)
  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const events = load.data || []
  return (
    <div>
      <div style={{ fontSize: '12px', color: gray500, marginBottom: '10px' }}>
        The latest 100 events: records viewed, setup and access changes. Clinical details are never written here.
      </div>
      {events.length === 0 ? <Empty icon={<ShieldCheck size={40} />} message='Nothing recorded yet' /> : (
        <Card>
          <ul aria-label='Audit trail' style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {events.map((e) => {
              const t = auditEventText(e)
              return (
                <li key={e.id} style={{ padding: '10px 14px', borderBottom: `1px solid ${gray100}` }}>
                  <div style={{ fontSize: '13px', color: navy }}><strong>{t.what}</strong> {t.subject}{t.extra ? <span style={{ color: gray500 }}> · {t.extra}</span> : null}</div>
                  <div style={{ fontSize: '11px', color: gray400 }}>{e.actor_name || 'System'} · <time dateTime={e.at}>{e.at ? new Date(e.at).toLocaleString() : ''}</time></div>
                </li>
              )
            })}
          </ul>
        </Card>
      )}
      <section aria-labelledby='hs-clinical-changes' style={{ marginTop: '20px' }}>
        <div id='hs-clinical-changes' style={{ fontSize: '15px', fontWeight: 800, color: navy, marginBottom: '6px' }}>Clinical record changes</div>
        <div style={{ fontSize: '12px', color: gray500, marginBottom: '10px' }}>Which clinical record was created or changed, by whom and when. Shown to the owner only; values are never shown here.</div>
        {changes.status === 'loading' ? <Loading /> : changes.status === 'error' ? <ErrorState message={changes.error} onRetry={changes.reload} /> : (changes.data || []).length === 0 ? (
          <Empty icon={<ShieldCheck size={40} />} message='No clinical changes to show' description='Only the owner sees this list.' />
        ) : (
          <Card>
            <ul aria-label='Clinical record changes' style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {changes.data.map((c) => (
                <li key={c.id} style={{ padding: '10px 14px', borderBottom: `1px solid ${gray100}` }}>
                  <div style={{ fontSize: '13px', color: navy }}><strong>{clinicalChangeText(c)}</strong>{c.changed_columns?.length ? <span style={{ color: gray500 }}> · changed {c.changed_columns.map((x) => x.replace(/_/g, ' ')).join(', ')}</span> : null}</div>
                  <div style={{ fontSize: '11px', color: gray400 }}>{c.actor_name || 'System'} · <time dateTime={c.at}>{c.at ? new Date(c.at).toLocaleString() : ''}</time></div>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>
    </div>
  )
}

const CLINICAL_TABLES = {
  encounters: 'a visit', patients: 'a visit', triage: 'triage vitals', consultations: 'a consultation', consultation_addenda: 'an addendum',
  prescriptions: 'a prescription', lab_requests: 'a lab request', lab_results: 'lab results', imaging_requests: 'an imaging request',
  patient_messages: 'a visit note', follow_ups: 'a follow-up',
}
/** One clinical change in plain words ("Changed a visit"). */
export function clinicalChangeText(c = {}) {
  const what = c.action === 'insert' ? 'Created' : 'Changed'
  return `${what} ${CLINICAL_TABLES[c.table_name] || String(c.table_name || 'a record').replace(/_/g, ' ')}`
}
