import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Inp, Sel, TealBtn, GhostBtn, Loading, ErrorState, Pill } from '../../components/ui'
import { hospitalErrorMessage } from './services'
import { definitionProblem, configGroups, codeFrom } from './services/nursing'
import { useLoad, Check, sectionTitle, muted } from './nursing/shared'
import { CatalogueForm, CatalogueView, isCatalogueKey } from './results/CatalogueForms'

// Hospital Setup › Clinical forms (carehub_20270213): the hospital's own triage scale, nursing observations and
// specialty consultation templates, as versioned configuration (hospital_config_versions, Phase 1): a draft is
// edited, then approved, then activated; an approved version never changes. Nothing clinical is pre-filled: the
// hospital writes its own levels, observations and sections. The database checks who may and the shape.
// docs/architecture/Hospital-Nursing-and-Consultation.md
// Also the lab test and imaging catalogue and the laboratory workflow (carehub_20270216,
// docs/architecture/Hospital-Orders-and-Results.md), and the radiology workflow and imaging integration
// (carehub_20270217, docs/architecture/Hospital-Radiology-and-Reports.md).

const { navy, border, gray500 } = theme
const STATUS_PILL = { draft: 'amber', in_review: 'purple', approved: 'blue', active: 'green', retired: 'gray' }

const KINDS = {
  triage_scale: {
    type: 'form', title: 'Triage scale', empty: { levels: [] },
    help: 'Your hospital\'s priority levels. Rank 1 is the most urgent. A reassessment interval, if set, is offered to the nurse.',
  },
  nursing_observations: {
    type: 'form', title: 'Nursing observations', empty: { items: [] },
    help: 'Observations nurses record at triage in addition to the core vital signs (blood pressure, pulse, temperature, respiratory rate, oxygen saturation, weight, height, blood sugar).',
  },
  lab_lifecycle: {
    type: 'workflow', title: 'Laboratory workflow', empty: { require_acceptance: false, require_specimen: true, processing_step: false, validator_must_differ: false,
      release_on_validation: false, validator_roles: [], critical_ack_minutes: null, escalate_to_roles: [] },
    help: 'The steps your laboratory uses between a test being requested and its result reaching the clinician, who validates, and when an unacknowledged critical result escalates. Until this is set up: a received specimen is needed before results, any laboratory member validates, release is a separate step, and nothing escalates.',
  },
  imaging_lifecycle: {
    type: 'workflow', title: 'Radiology workflow', empty: { require_scheduling: false, verifier_must_differ: true, verifier_roles: [] },
    help: 'The steps between a scan being requested and its report reaching the clinician, and who verifies reports. Until this is set up: scheduling is optional, and a report is verified by an imaging member other than the person who wrote it.',
  },
  continuity: {
    type: 'workflow', title: 'Appointments, reminders and follow-up', empty: { reminder_hours_before: 24, missed_grace_minutes: 30, missed_outreach: true,
      post_consultation_hours: 0, post_discharge_hours: 24, review_reminder_days_before: 1, notify_on_booking: true, max_attempts: 3, retry_minutes: 15,
      task_escalate_after_minutes: 60 },
    help: 'When patients are reminded and followed up (only on channels they agreed to, and never with clinical details), when an appointment counts as missed, how often a message is retried, and when an overdue task escalates. Until this is set up, the values shown are used.',
  },
  imaging_integration: {
    type: 'workflow', title: 'Imaging integration (RIS / PACS)', empty: { enabled: false },
    help: 'Whether examination events (ordered, scheduled, performed, report released, images linked) are queued for a future RIS or PACS service. Off until set up.',
  },
}
const CATALOGUE = {
  lab: { prefix: 'lab_test.', noun: 'lab test', title: 'Lab test catalogue',
    help: 'The tests doctors order and the laboratory results. Each has its components (one for a single result), with the units, reference ranges, critical limits or answers your laboratory uses. Results are flagged only against the ranges you enter.',
    empty: (name) => ({ name, components: [{ code: 'result', label: name, kind: 'numeric' }] }) },
  imaging: { prefix: 'imaging.', noun: 'imaging procedure', title: 'Imaging procedures',
    help: 'The scans doctors order: modality, body part and any preparation the patient needs.',
    empty: (name) => ({ name, modality: '' }) },
}

// `only` ('lab' or 'imaging'): that service's workflow and catalogue alone (its own workspace shows them).
export default function ClinicalFormsSetup({ businessId, repository, toast, only = null }) {
  const load = useLoad(async () => configGroups(await repository.configVersions(businessId)), businessId, { label: 'HospitalSetup' })
  const [newTemplate, setNewTemplate] = useState(null) // { specialty, name }
  const [newEntry, setNewEntry] = useState(null) // { kind: 'lab' | 'imaging', name }
  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const groups = load.data || []
  const group = (key) => groups.find((g) => g.key === key) || { key, type: KINDS[key]?.type || 'template', active: null, draft: null, approved: null, versions: [] }
  const templates = groups.filter((g) => g.type === 'template')
  const entries = (prefix) => groups.filter((g) => g.key.startsWith(prefix))
  const entryName = (g) => (g.draft || g.active || g.approved || g.versions[0])?.definition?.name || g.key

  async function createEntry() {
    const c = CATALOGUE[newEntry.kind]
    const name = (newEntry.name || '').trim()
    if (!name) { toast(`Enter the ${c.noun}'s name.`, { type: 'warning' }); return }
    const key = `${c.prefix}${codeFrom(name, 60)}`
    if (groups.some((g) => g.key === key)) { toast(`A ${c.noun} with that name exists; edit it instead.`, { type: 'warning' }); return }
    try {
      await repository.createConfigDraft(businessId, { type: 'terminology', key, definition: c.empty(name), note: `New ${c.noun}` })
      toast(`Draft created. Complete the ${c.noun}, then approve and activate it.`)
      setNewEntry(null)
      await load.reload()
    } catch (e) {
      console.error('[HospitalSetup] catalogue draft failed', e)
      toast(hospitalErrorMessage(e, 'Could not create it. Nothing was saved; please try again.'), { type: 'error' })
    }
  }

  async function createTemplate() {
    const specialty = (newTemplate?.specialty || '').trim()
    const name = (newTemplate?.name || '').trim()
    if (!specialty || !name) { toast('Enter the specialty and the template name.', { type: 'warning' }); return }
    const key = `consultation.${codeFrom(`${specialty} ${name}`, 60)}`
    if (groups.some((g) => g.key === key)) { toast('A template with that specialty and name exists; edit it instead.', { type: 'warning' }); return }
    const definition = { name, specialty, sections: [{ key: 'section_1', label: 'Section 1', required: false }] }
    try {
      await repository.createConfigDraft(businessId, { type: 'template', key, definition, note: 'New template' })
      toast('Template draft created. Name its sections, then approve and activate it.')
      setNewTemplate(null)
      await load.reload()
    } catch (e) {
      console.error('[HospitalSetup] template draft failed', e)
      toast(hospitalErrorMessage(e, 'Could not create the template. Nothing was saved; please try again.'), { type: 'error' })
    }
  }

  return (
    <div style={{ display: 'grid', gap: '16px' }}>
      <div style={muted}>Each change is a new version: edit a draft, approve it, then activate it. Nurses and doctors see only the active version; earlier records keep the version they were made with.</div>
      {Object.keys(KINDS).filter((key) => !only || key === `${only}_lifecycle`).map((key) => <ConfigEditor key={key} group={group(key)} kind={KINDS[key]} businessId={businessId} repository={repository} toast={toast} onChanged={load.reload} />)}
      {!only && <Card style={{ padding: '16px 20px' }}>
        <div style={sectionTitle}>Consultation templates by specialty</div>
        <div style={{ ...muted, margin: '4px 0 10px' }}>Sections a doctor fills in addition to the core consultation (presenting complaint, history, review of systems, examination, assessment, diagnosis, management plan).</div>
        {!newTemplate && <GhostBtn onClick={() => setNewTemplate({ specialty: '', name: '' })}><Plus size={14} aria-hidden='true' /> New template</GhostBtn>}
        {newTemplate && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, alignItems: 'end' }}>
            <Inp id='nt-specialty' label='Specialty *' value={newTemplate.specialty} onChange={(v) => setNewTemplate((t) => ({ ...t, specialty: v }))} />
            <Inp id='nt-name' label='Template name *' value={newTemplate.name} onChange={(v) => setNewTemplate((t) => ({ ...t, name: v }))} />
            <div style={{ display: 'flex', gap: 8 }}><TealBtn onClick={createTemplate}>Create draft</TealBtn><GhostBtn onClick={() => setNewTemplate(null)}>Cancel</GhostBtn></div>
          </div>
        )}
      </Card>}
      {!only && templates.map((g) => (
        <ConfigEditor key={g.key} group={g} businessId={businessId} repository={repository} toast={toast} onChanged={load.reload}
          kind={{ type: 'template', title: `Template: ${(g.draft || g.active || g.approved || g.versions[0])?.definition?.specialty || ''} · ${(g.draft || g.active || g.approved || g.versions[0])?.definition?.name || g.key}`,
            help: 'Section labels and hints are yours; mark a section required if the consultation cannot be signed without it.' }} />
      ))}
      {Object.entries(CATALOGUE).filter(([kindKey]) => !only || kindKey === only).map(([kindKey, c]) => (
        <section key={kindKey} aria-label={c.title} style={{ display: 'grid', gap: '16px' }}>
          <Card style={{ padding: '16px 20px' }}>
            <div style={sectionTitle}>{c.title} ({entries(c.prefix).length})</div>
            <div style={{ ...muted, margin: '4px 0 10px' }}>{c.help}</div>
            {newEntry?.kind !== kindKey && <GhostBtn onClick={() => setNewEntry({ kind: kindKey, name: '' })}><Plus size={14} aria-hidden='true' /> New {c.noun}</GhostBtn>}
            {newEntry?.kind === kindKey && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10, alignItems: 'end' }}>
                <Inp id={`new-${kindKey}`} label='Name *' value={newEntry.name} onChange={(v) => setNewEntry((n) => ({ ...n, name: v }))} />
                <div style={{ display: 'flex', gap: 8 }}><TealBtn onClick={createEntry}>Create draft</TealBtn><GhostBtn onClick={() => setNewEntry(null)}>Cancel</GhostBtn></div>
              </div>
            )}
          </Card>
          {entries(c.prefix).map((g) => (
            <ConfigEditor key={g.key} group={g} businessId={businessId} repository={repository} toast={toast} onChanged={load.reload}
              kind={{ type: 'terminology', title: `${c.noun[0].toUpperCase()}${c.noun.slice(1)}: ${entryName(g)}`, help: 'Doctors see only the active version; a result keeps the version its test was ordered with.' }} />
          ))}
        </section>
      ))}
    </div>
  )
}

/** One configuration key: its active version, and a draft to edit, approve and activate. */
function ConfigEditor({ group, kind, businessId, repository, toast, onChanged }) {
  const [edit, setEdit] = useState(null) // the definition being edited (of the draft)
  const [busy, setBusy] = useState(false)
  const draft = group.draft
  const shown = draft || group.approved || group.active

  async function run(fn, done) {
    setBusy(true)
    try { await fn(); toast(done); setEdit(null); await onChanged() } catch (e) {
      console.error('[HospitalSetup] configuration change failed', e)
      toast(hospitalErrorMessage(e, 'Could not save the change. Nothing was changed; please try again.'), { type: 'error' })
    }
    setBusy(false)
  }
  const startDraft = () => run(() => repository.createConfigDraft(businessId, { type: kind.type, key: group.key,
    definition: group.active?.definition || kind.empty || { name: '', specialty: '', sections: [] }, note: 'Edit' }), 'Draft created from the active version.')
  function saveDraft() {
    // Editing flags (which rows are new) are not part of the definition.
    const definition = JSON.parse(JSON.stringify(edit, (k, v) => (k === '_new' ? undefined : v)))
    const problem = definitionProblem(kind.type, group.key, definition)
    if (problem) { toast(problem, { type: 'warning' }); return }
    run(() => repository.updateConfigDraft(draft.id, { definition }), 'Draft saved.')
  }

  return (
    <Card style={{ padding: '16px 20px' }} aria-busy={busy}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={sectionTitle}>{kind.title}</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {group.active ? <Pill label={`Active: version ${group.active.version}`} type='green' /> : <Pill label='Not set up' type='gray' />}
          {draft && <Pill label={`Draft: version ${draft.version}`} type={STATUS_PILL.draft} />}
          {group.approved && <Pill label={`Approved: version ${group.approved.version}`} type={STATUS_PILL.approved} />}
        </div>
      </div>
      <div style={{ ...muted, margin: '4px 0 10px' }}>{kind.help}</div>
      {edit
        ? <DefinitionForm configKey={group.key} value={edit} onChange={setEdit} />
        : shown && <DefinitionView configKey={group.key} def={shown.definition} />}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
        {!draft && !edit && <GhostBtn onClick={startDraft} disabled={busy}>{group.active ? 'Edit as a new version' : 'Set up'}</GhostBtn>}
        {draft && !edit && <GhostBtn onClick={() => setEdit(structuredClone(draft.definition))} disabled={busy}>Edit draft</GhostBtn>}
        {edit && <TealBtn onClick={saveDraft} disabled={busy}>Save draft</TealBtn>}
        {edit && <GhostBtn onClick={() => setEdit(null)} disabled={busy}>Cancel</GhostBtn>}
        {draft && !edit && <GhostBtn onClick={() => run(() => repository.transitionConfig(draft.id, 'approve'), 'Approved. Activate it to put it in use.')} disabled={busy}>Approve</GhostBtn>}
        {group.approved && !edit && <TealBtn onClick={() => run(() => repository.transitionConfig(group.approved.id, 'activate'), 'Activated. Nurses and doctors now use this version.')} disabled={busy}>Activate</TealBtn>}
      </div>
    </Card>
  )
}

function DefinitionView({ configKey, def }) {
  const li = { fontSize: 13, color: navy }
  if (isCatalogueKey(configKey)) return <CatalogueView configKey={configKey} def={def} />
  if (configKey === 'triage_scale') {
    return <ol style={{ margin: 0, paddingLeft: 18 }}>{[...(def.levels || [])].sort((a, b) => a.rank - b.rank).map((l) => <li key={l.code} style={li}>{l.label}{l.reassess_minutes ? ` · reassess every ${l.reassess_minutes} min` : ''}</li>)}</ol>
  }
  if (configKey === 'nursing_observations') {
    return (def.items || []).length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{def.items.map((o) => <li key={o.code} style={li}>{o.label}{o.unit ? ` (${o.unit})` : ''} · {o.kind}{o.min != null || o.max != null ? ` · ${o.min ?? ''} to ${o.max ?? ''}` : ''}</li>)}</ul> : <div style={muted}>No observations listed.</div>
  }
  return <ol style={{ margin: 0, paddingLeft: 18 }}>{(def.sections || []).map((s) => <li key={s.key} style={li}>{s.label}{s.required ? ' (required)' : ''}{s.hint ? ` · ${s.hint}` : ''}</li>)}</ol>
}

/** Row editors; codes and keys are made from the labels for new rows and kept for existing ones. */
function DefinitionForm({ configKey, value, onChange }) {
  if (isCatalogueKey(configKey)) return <CatalogueForm configKey={configKey} value={value} onChange={onChange} />
  const row = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8, alignItems: 'end', padding: '8px 0', borderBottom: `1px solid ${border}` }
  const remove = (field, i) => onChange({ ...value, [field]: value[field].filter((_, j) => j !== i) })
  const update = (field, i, patch) => onChange({ ...value, [field]: value[field].map((x, j) => (j === i ? { ...x, ...patch } : x)) })
  const del = (field, i, label) => <GhostBtn onClick={() => remove(field, i)} aria-label={`Remove ${label || 'row'}`}><Trash2 size={14} aria-hidden='true' /></GhostBtn>
  const num = (v) => (String(v).trim() === '' ? null : Number(v))

  if (configKey === 'triage_scale') {
    const levels = value.levels || []
    return (
      <div>
        {levels.map((l, i) => (
          <div key={i} style={row}>
            <Inp id={`lv-label-${i}`} label='Level label' value={l.label} onChange={(v) => update('levels', i, { label: v, ...(l._new ? { code: codeFrom(v) } : {}) })} />
            <Inp id={`lv-rank-${i}`} label='Rank (1 = most urgent)' value={l.rank ?? ''} onChange={(v) => update('levels', i, { rank: num(v) })} />
            <Inp id={`lv-mins-${i}`} label='Reassess every (min)' value={l.reassess_minutes ?? ''} onChange={(v) => update('levels', i, { reassess_minutes: num(v) })} />
            {del('levels', i, l.label)}
          </div>
        ))}
        <GhostBtn onClick={() => onChange({ ...value, levels: [...levels, { _new: true, code: '', label: '', rank: levels.length + 1 }] })}><Plus size={14} aria-hidden='true' /> Add level</GhostBtn>
      </div>
    )
  }
  if (configKey === 'nursing_observations') {
    const items = value.items || []
    return (
      <div>
        {items.map((o, i) => (
          <div key={i} style={row}>
            <Inp id={`ob-label-${i}`} label='Observation' value={o.label} onChange={(v) => update('items', i, { label: v, ...(o._new ? { code: codeFrom(v, 30) } : {}) })} />
            <Inp id={`ob-unit-${i}`} label='Unit' value={o.unit || ''} onChange={(v) => update('items', i, { unit: v })} />
            <Sel id={`ob-kind-${i}`} label='Kind' value={o.kind} onChange={(v) => update('items', i, { kind: v })} options={[{ value: 'number', label: 'Number' }, { value: 'text', label: 'Text' }]} placeholder='Choose…' />
            {o.kind === 'number' && <Inp id={`ob-min-${i}`} label='Lowest' value={o.min ?? ''} onChange={(v) => update('items', i, { min: num(v) })} />}
            {o.kind === 'number' && <Inp id={`ob-max-${i}`} label='Highest' value={o.max ?? ''} onChange={(v) => update('items', i, { max: num(v) })} />}
            {del('items', i, o.label)}
          </div>
        ))}
        <GhostBtn onClick={() => onChange({ ...value, items: [...items, { _new: true, code: '', label: '', kind: 'number' }] })}><Plus size={14} aria-hidden='true' /> Add observation</GhostBtn>
      </div>
    )
  }
  const sections = value.sections || []
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
        <Inp id='tp-specialty' label='Specialty' value={value.specialty} onChange={(v) => onChange({ ...value, specialty: v })} />
        <Inp id='tp-name' label='Template name' value={value.name} onChange={(v) => onChange({ ...value, name: v })} />
      </div>
      {sections.map((s, i) => (
        <div key={i} style={row}>
          <Inp id={`sc-label-${i}`} label='Section label' value={s.label} onChange={(v) => update('sections', i, { label: v, ...(s._new ? { key: codeFrom(v, 40) } : {}) })} />
          <Inp id={`sc-hint-${i}`} label='Hint' value={s.hint || ''} onChange={(v) => update('sections', i, { hint: v })} />
          <Check id={`sc-req-${i}`} label='Required' checked={s.required} onChange={(v) => update('sections', i, { required: v })} />
          {del('sections', i, s.label)}
        </div>
      ))}
      <GhostBtn onClick={() => onChange({ ...value, sections: [...sections, { _new: true, key: '', label: '', required: false }] })}><Plus size={14} aria-hidden='true' /> Add section</GhostBtn>
      <div style={{ fontSize: 11, color: gray500, marginTop: 6 }}>Section keys are fixed once saved, so earlier consultations keep their meaning.</div>
    </div>
  )
}
