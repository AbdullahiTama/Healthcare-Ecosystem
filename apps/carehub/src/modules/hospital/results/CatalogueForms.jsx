import { Plus, Trash2 } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Inp, Sel, GhostBtn } from '../../../components/ui'
import { codeFrom } from '../services/nursing'
import { rangeLabel } from '../services/results'
import { Check, muted } from '../nursing/shared'

// The hospital's own lab tests, imaging procedures and the laboratory and radiology workflows (carehub_20270216,
// carehub_20270217), edited inside the
// versioned configuration editor of Hospital Setup › Clinical forms. Nothing clinical is pre-filled: names, units,
// ranges, critical limits and answers are the hospital's. docs/architecture/Hospital-Orders-and-Results.md

const { navy, border, gray500 } = theme
const row = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 8, alignItems: 'end', padding: '6px 0' }
const num = (v) => (String(v ?? '').trim() === '' ? null : Number(v))
const KIND_OPTIONS = [{ value: 'numeric', label: 'Number' }, { value: 'choice', label: 'Choice of answers' }, { value: 'text', label: 'Text' }]
const SEX_OPTIONS = [{ value: 'any', label: 'Any sex' }, { value: 'female', label: 'Female' }, { value: 'male', label: 'Male' }]
const MARK_OPTIONS = [{ value: 'none', label: 'Normal' }, { value: 'abnormal', label: 'Abnormal' }, { value: 'critical', label: 'Critical' }]

export const isCatalogueKey = (key = '') => key.startsWith('lab_test.') || key.startsWith('imaging.')
  || ['lab_lifecycle', 'imaging_lifecycle', 'imaging_integration', 'continuity'].includes(key)

// The radiology workflow (workflow / imaging_lifecycle, carehub_20270217) and its defaults: no scheduling step
// required, a second imaging member verifies, any imaging member may verify.
const IMAGING_STEPS = [
  ['require_scheduling', 'An examination is scheduled before it is performed'],
  ['verifier_must_differ', 'A report is verified by someone other than the person who wrote it'],
]
const IMAGING_DEFAULTS = { require_scheduling: false, verifier_must_differ: true }

// The laboratory workflow's optional steps and rules (workflow / lab_lifecycle), with what each means.
const LIFECYCLE_STEPS = [
  ['require_acceptance', 'The laboratory accepts each test before a specimen is collected'],
  ['require_specimen', 'Results are entered only from a received specimen'],
  ['processing_step', 'Tests are marked as processing before results are entered'],
  ['validator_must_differ', 'Results are validated by someone other than the person who entered them'],
  ['release_on_validation', 'Validated results are released to the clinician at once (no separate release)'],
]
const LIFECYCLE_DEFAULTS = { require_specimen: true }
// Continuity (workflow / continuity, carehub_20270219): numbers and two switches, with the database's defaults
// (hospital_continuity_settings). The ranges are checked by catalogueProblem (services/results.js) and the database.
const CONTINUITY_NUMBERS = [
  ['reminder_hours_before', 'Remind patients this many hours before an appointment (0: no reminder)', 24],
  ['missed_grace_minutes', 'Minutes after the start before an appointment counts as missed', 30],
  ['post_consultation_hours', 'Hours after an outpatient visit to send a follow-up message (0: none)', 0],
  ['post_discharge_hours', 'Hours after discharge to send a follow-up message (0: none)', 24],
  ['review_reminder_days_before', 'Days before a booked follow-up date to remind the patient to book (0: none)', 1],
  ['max_attempts', 'Attempts before a message counts as failed', 3],
  ['retry_minutes', 'Minutes before the first retry (doubling after each failure)', 15],
  ['task_escalate_after_minutes', 'Minutes after an overdue task first alerts its owner before it goes to the department leads', 60],
]
const CONTINUITY_SWITCHES = [
  ['notify_on_booking', 'Tell patients when an appointment is booked, moved or cancelled', true],
  ['missed_outreach', 'Contact patients who miss an appointment', true],
]
const roleList = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean)

export function CatalogueView({ configKey, def = {} }) {
  const li = { fontSize: 13, color: navy }
  if (configKey === 'lab_lifecycle') {
    return (
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {LIFECYCLE_STEPS.map(([k, label]) => <li key={k} style={li}>{(def[k] ?? LIFECYCLE_DEFAULTS[k] ?? false) ? 'Yes' : 'No'}: {label.toLowerCase()}</li>)}
        <li style={li}>Validated by: {(def.validator_roles || []).length ? def.validator_roles.join(', ') : 'any member of the laboratory'}</li>
        <li style={li}>Critical results: {def.critical_ack_minutes ? `escalated if not acknowledged within ${def.critical_ack_minutes} minutes, to ${(def.escalate_to_roles || []).length ? def.escalate_to_roles.join(', ') : 'every doctor'}` : 'no time set (not escalated)'}</li>
      </ul>
    )
  }
  if (configKey === 'imaging_lifecycle') {
    return (
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {IMAGING_STEPS.map(([k, label]) => <li key={k} style={li}>{(def[k] ?? IMAGING_DEFAULTS[k]) ? 'Yes' : 'No'}: {label.toLowerCase()}</li>)}
        <li style={li}>Verified by: {(def.verifier_roles || []).length ? def.verifier_roles.join(', ') : 'any member of imaging'}</li>
      </ul>
    )
  }
  if (configKey === 'continuity') {
    return (
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {CONTINUITY_NUMBERS.map(([k, label, d]) => <li key={k} style={li}>{label}: {def[k] ?? d}</li>)}
        {CONTINUITY_SWITCHES.map(([k, label, d]) => <li key={k} style={li}>{(def[k] ?? d) ? 'Yes' : 'No'}: {label.toLowerCase()}</li>)}
      </ul>
    )
  }
  if (configKey === 'imaging_integration') {
    return <div style={li}>{def.enabled ? `On${def.system ? `, for ${def.system}` : ''}: examination events are queued for an external RIS or PACS service.` : 'Off: nothing is queued.'}</div>
  }
  if (configKey.startsWith('imaging.')) {
    return <div style={li}>{def.modality}{def.body_part ? ` · ${def.body_part}` : ''}{def.preparation ? <div style={muted}>Preparation: {def.preparation}</div> : null}</div>
  }
  return (
    <div>
      {def.specimen && <div style={muted}>Specimen: {def.specimen}</div>}
      <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
        {(def.components || []).map((c) => (
          <li key={c.code} style={li}>
            {c.label}{c.unit ? ` (${c.unit})` : ''} · {KIND_OPTIONS.find((k) => k.value === c.kind)?.label || c.kind}
            {c.kind === 'numeric' && (c.ranges || []).map((r, i) => <div key={i} style={muted}>{rangeLabel(r, c.unit) || 'No limits'}</div>)}
            {c.kind === 'numeric' && !(c.ranges || []).length && <div style={muted}>No reference range: results are not flagged.</div>}
            {c.kind === 'choice' && <div style={muted}>{(c.choices || []).map((x) => `${x.value}${x.flag && x.flag !== 'none' ? ` (${x.flag})` : ''}`).join(' · ')}</div>}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function CatalogueForm({ configKey, value, onChange }) {
  if (configKey === 'lab_lifecycle') {
    return (
      <div style={{ display: 'grid', gap: 6 }}>
        {LIFECYCLE_STEPS.map(([k, label]) => <Check key={k} id={`lc-${k}`} label={label} checked={value[k] ?? LIFECYCLE_DEFAULTS[k] ?? false} onChange={(v) => onChange({ ...value, [k]: v })} />)}
        <div style={row}>
          <Inp id='lc-validators' label='Roles that validate (comma-separated; empty: any laboratory member)' value={(value.validator_roles || []).join(', ')}
            onChange={(v) => onChange({ ...value, validator_roles: roleList(v) })} />
          <Inp id='lc-minutes' label='Minutes to acknowledge a critical result (empty: no escalation)' value={value.critical_ack_minutes ?? ''}
            onChange={(v) => onChange({ ...value, critical_ack_minutes: num(v) })} />
          <Inp id='lc-escalate' label='Escalate to roles (comma-separated; empty: every doctor)' value={(value.escalate_to_roles || []).join(', ')}
            onChange={(v) => onChange({ ...value, escalate_to_roles: roleList(v) })} />
        </div>
        <div style={muted}>Critical limits themselves are set on each test in the lab test catalogue; nothing is critical unless your catalogue says so.</div>
      </div>
    )
  }
  if (configKey === 'imaging_lifecycle') {
    return (
      <div style={{ display: 'grid', gap: 6 }}>
        {IMAGING_STEPS.map(([k, label]) => <Check key={k} id={`il-${k}`} label={label} checked={value[k] ?? IMAGING_DEFAULTS[k]} onChange={(v) => onChange({ ...value, [k]: v })} />)}
        <Inp id='il-verifiers' label='Roles that verify reports (comma-separated; empty: any imaging member)' value={(value.verifier_roles || []).join(', ')}
          onChange={(v) => onChange({ ...value, verifier_roles: roleList(v) })} />
      </div>
    )
  }
  if (configKey === 'continuity') {
    return (
      <div style={{ display: 'grid', gap: 6 }}>
        <div style={row}>
          {CONTINUITY_NUMBERS.map(([k, label, d]) => (
            <Inp key={k} id={`ct-${k}`} label={label} type='number' value={value[k] ?? d} onChange={(v) => onChange({ ...value, [k]: num(v) })} />
          ))}
        </div>
        {CONTINUITY_SWITCHES.map(([k, label, d]) => <Check key={k} id={`ct-${k}`} label={label} checked={value[k] ?? d} onChange={(v) => onChange({ ...value, [k]: v })} />)}
        <div style={muted}>Patients get only the hospital&apos;s name, the date and time, and the hospital&apos;s phone; never a diagnosis, result or department. SMS is not set up yet.</div>
      </div>
    )
  }
  if (configKey === 'imaging_integration') {
    return (
      <div style={{ display: 'grid', gap: 6 }}>
        <Check id='ii-on' label='Queue examination events for an external RIS or PACS service' checked={value.enabled === true} onChange={(v) => onChange({ ...value, enabled: v })} />
        <Inp id='ii-system' label='System name (optional)' value={value.system || ''} onChange={(v) => onChange({ ...value, system: v })} />
        <div style={muted}>Only accession numbers, codes and times are queued, never names. Nothing is sent until an integration service is connected.</div>
      </div>
    )
  }
  if (configKey.startsWith('imaging.')) {
    return (
      <div style={row}>
        <Inp id='im-name' label='Procedure name *' value={value.name} onChange={(v) => onChange({ ...value, name: v })} />
        <Inp id='im-mod' label='Modality *' value={value.modality} onChange={(v) => onChange({ ...value, modality: v })} placeholder='e.g. X-ray' />
        <Inp id='im-part' label='Body part' value={value.body_part || ''} onChange={(v) => onChange({ ...value, body_part: v })} />
        <Inp id='im-prep' label='Preparation instructions' value={value.preparation || ''} onChange={(v) => onChange({ ...value, preparation: v })} />
      </div>
    )
  }
  const comps = value.components || []
  const setComp = (i, patch) => onChange({ ...value, components: comps.map((c, j) => (j === i ? { ...c, ...patch } : c)) })
  const setSub = (i, field, k, patch) => setComp(i, { [field]: (comps[i][field] || []).map((x, j) => (j === k ? { ...x, ...patch } : x)) })
  const addSub = (i, field, blank) => setComp(i, { [field]: [...(comps[i][field] || []), blank] })
  const delSub = (i, field, k) => setComp(i, { [field]: (comps[i][field] || []).filter((_, j) => j !== k) })
  return (
    <div>
      <div style={row}>
        <Inp id='lt-name' label='Test name *' value={value.name} onChange={(v) => onChange({ ...value, name: v })} />
        <Inp id='lt-specimen' label='Specimen' value={value.specimen || ''} onChange={(v) => onChange({ ...value, specimen: v })} placeholder='e.g. Blood' />
      </div>
      {comps.map((c, i) => (
        <fieldset key={i} style={{ border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '8px 12px', margin: '10px 0' }}>
          <legend style={{ fontSize: 12, fontWeight: 700, color: navy }}>Component {i + 1}</legend>
          <div style={row}>
            <Inp id={`lc-label-${i}`} label='Label *' value={c.label} onChange={(v) => setComp(i, { label: v, ...(c._new ? { code: codeFrom(v, 30) } : {}) })} />
            <Sel id={`lc-kind-${i}`} label='Result is' value={c.kind} onChange={(v) => setComp(i, { kind: v })} options={KIND_OPTIONS} />
            {c.kind === 'numeric' && <Inp id={`lc-unit-${i}`} label='Unit' value={c.unit || ''} onChange={(v) => setComp(i, { unit: v })} />}
            <GhostBtn onClick={() => onChange({ ...value, components: comps.filter((_, j) => j !== i) })} aria-label={`Remove ${c.label || 'component'}`}><Trash2 size={14} aria-hidden='true' /></GhostBtn>
          </div>
          {c.kind === 'numeric' && (
            <div>
              <div style={{ ...muted, marginTop: 4 }}>Reference ranges: the first that matches the patient's sex and age is used. Leave a limit empty if it does not apply.</div>
              {(c.ranges || []).map((r, k) => (
                <div key={k} style={row}>
                  <Sel id={`lr-sex-${i}-${k}`} label='Sex' value={r.sex || 'any'} onChange={(v) => setSub(i, 'ranges', k, { sex: v })} options={SEX_OPTIONS} />
                  <Inp id={`lr-amin-${i}-${k}`} label='From age (years)' value={r.age_min ?? ''} onChange={(v) => setSub(i, 'ranges', k, { age_min: num(v) })} />
                  <Inp id={`lr-amax-${i}-${k}`} label='Up to age' value={r.age_max ?? ''} onChange={(v) => setSub(i, 'ranges', k, { age_max: num(v) })} />
                  <Inp id={`lr-cl-${i}-${k}`} label='Critical below' value={r.critical_low ?? ''} onChange={(v) => setSub(i, 'ranges', k, { critical_low: num(v) })} />
                  <Inp id={`lr-lo-${i}-${k}`} label='Low below' value={r.low ?? ''} onChange={(v) => setSub(i, 'ranges', k, { low: num(v) })} />
                  <Inp id={`lr-hi-${i}-${k}`} label='High above' value={r.high ?? ''} onChange={(v) => setSub(i, 'ranges', k, { high: num(v) })} />
                  <Inp id={`lr-ch-${i}-${k}`} label='Critical above' value={r.critical_high ?? ''} onChange={(v) => setSub(i, 'ranges', k, { critical_high: num(v) })} />
                  <GhostBtn onClick={() => delSub(i, 'ranges', k)} aria-label='Remove range'><Trash2 size={14} aria-hidden='true' /></GhostBtn>
                </div>
              ))}
              <GhostBtn onClick={() => addSub(i, 'ranges', { sex: 'any' })}><Plus size={14} aria-hidden='true' /> Add range</GhostBtn>
            </div>
          )}
          {c.kind === 'choice' && (
            <div>
              {(c.choices || []).map((x, k) => (
                <div key={k} style={row}>
                  <Inp id={`lx-val-${i}-${k}`} label='Answer' value={x.value} onChange={(v) => setSub(i, 'choices', k, { value: v })} />
                  <Sel id={`lx-flag-${i}-${k}`} label='Mark as' value={x.flag || 'none'} onChange={(v) => setSub(i, 'choices', k, { flag: v })} options={MARK_OPTIONS} />
                  <GhostBtn onClick={() => delSub(i, 'choices', k)} aria-label={`Remove ${x.value || 'answer'}`}><Trash2 size={14} aria-hidden='true' /></GhostBtn>
                </div>
              ))}
              <GhostBtn onClick={() => addSub(i, 'choices', { value: '', flag: 'none' })}><Plus size={14} aria-hidden='true' /> Add answer</GhostBtn>
            </div>
          )}
        </fieldset>
      ))}
      <GhostBtn onClick={() => onChange({ ...value, components: [...comps, { _new: true, code: '', label: '', kind: 'numeric' }] })}><Plus size={14} aria-hidden='true' /> Add component</GhostBtn>
      <div style={{ fontSize: 11, color: gray500, marginTop: 6 }}>Component codes are fixed once saved, so earlier results keep their meaning. A result is flagged only against the ranges you enter.</div>
    </div>
  )
}
