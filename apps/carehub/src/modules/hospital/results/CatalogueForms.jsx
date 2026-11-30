import { Plus, Trash2 } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Inp, Sel, GhostBtn } from '../../../components/ui'
import { codeFrom } from '../services/nursing'
import { rangeLabel } from '../services/results'
import { Check, muted } from '../nursing/shared'

// The hospital's own lab tests, imaging procedures and result-release rule (carehub_20270216), edited inside the
// versioned configuration editor of Hospital Setup › Clinical forms. Nothing clinical is pre-filled: names, units,
// ranges, critical limits and answers are the hospital's. docs/architecture/Hospital-Orders-and-Results.md

const { navy, border, gray500 } = theme
const row = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 8, alignItems: 'end', padding: '6px 0' }
const num = (v) => (String(v ?? '').trim() === '' ? null : Number(v))
const KIND_OPTIONS = [{ value: 'numeric', label: 'Number' }, { value: 'choice', label: 'Choice of answers' }, { value: 'text', label: 'Text' }]
const SEX_OPTIONS = [{ value: 'any', label: 'Any sex' }, { value: 'female', label: 'Female' }, { value: 'male', label: 'Male' }]
const MARK_OPTIONS = [{ value: 'none', label: 'Normal' }, { value: 'abnormal', label: 'Abnormal' }, { value: 'critical', label: 'Critical' }]

export const isCatalogueKey = (key = '') => key.startsWith('lab_test.') || key.startsWith('imaging.') || key === 'results_release'

export function CatalogueView({ configKey, def = {} }) {
  const li = { fontSize: 13, color: navy }
  if (configKey === 'results_release') {
    return <div style={li}>{def.two_person_release ? 'A second member of the laboratory or imaging releases results the first entered.' : 'The person who enters results may release them.'}</div>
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
  if (configKey === 'results_release') {
    return <Check id='rr-two' label='A second person releases results (the person who entered them cannot)' checked={value.two_person_release} onChange={(v) => onChange({ ...value, two_person_release: v })} />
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
