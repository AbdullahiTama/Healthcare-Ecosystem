import { useState } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, Check } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Inp, Sel } from '../../../components/ui'
import { GLUCOSE_CONTEXTS, measureByKey, readingsFromEntry, errorFieldFor } from '../services/vitals'

const { navy, gray600 } = theme

// A flag in words with an icon, never colour alone. Flags inform; they do not diagnose.
const FLAG_STYLE = {
  very_low: { Icon: AlertTriangle, bg: theme.dangerBg, color: theme.danger },
  low: { Icon: ArrowDown, bg: theme.warningBg, color: theme.warning },
  normal: { Icon: Check, bg: theme.successBg, color: theme.success },
  raised: { Icon: ArrowUp, bg: theme.warningBg, color: theme.warning },
  high: { Icon: ArrowUp, bg: theme.dangerBg, color: theme.danger },
  very_high: { Icon: AlertTriangle, bg: theme.dangerBg, color: theme.danger },
}

export function FlagBadge({ flag }) {
  if (!flag) return null
  const s = FLAG_STYLE[flag.level] || FLAG_STYLE.normal
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: theme.radius.full, fontSize: 11, fontWeight: 700, background: s.bg, color: s.color, whiteSpace: 'nowrap' }}>
      <s.Icon size={12} aria-hidden='true' />{flag.label}
    </span>
  )
}

const UNIT_OPTIONS = [{ value: 'mmol/L', label: 'mmol/L' }, { value: 'mg/dL', label: 'mg/dL' }]
const CONTEXT_OPTIONS = GLUCOSE_CONTEXTS.map((c) => ({ value: c.key, label: c.label }))
// Examples, marked as such so an empty field never reads as a reading.
const SIMPLE_PLACEHOLDER = { weight: 'e.g. 62', height: 'e.g. 165', temperature: 'e.g. 36.8', pulse: 'e.g. 76', respiratory_rate: 'e.g. 16', oxygen_saturation: 'e.g. 98', waist: 'e.g. 84', hba1c: 'e.g. 5.6' }
const SIMPLE_FIELD = { weight: 'weight', height: 'height', temperature: 'temp', pulse: 'pulse', respiratory_rate: 'resp_rate', oxygen_saturation: 'spo2', waist: 'waist', hba1c: 'hba1c' }
const GROUPED = new Set(['blood_pressure', 'blood_glucose', 'cholesterol_total', 'other'])

const wide = { gridColumn: '1 / -1', border: 'none', margin: 0, padding: 0, minWidth: 0 }
const legend = { fontSize: 12, fontWeight: 700, color: navy, padding: 0, marginBottom: 6 }
const inner = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }

// The vital-signs fields: blood pressure as systolic and diastolic numbers, glucose and cholesterol with their unit
// (and glucose with when it was taken), each other measure with its unit in the label, and a named other measurement.
// Shared by the consultation's Vital signs section and the Record readings form, so both save the same shape.
//
// entry: the values by field (services/vitals ENTRY_FIELDS); onField(field, value). errors: the problem by measure
// (default: readingsFromEntry). A problem shows once its field has been left, or for every measure once `revealAll`
// is set (after Save is pressed), beside the field to correct.
export default function VitalsEntry({ entry, onField, measures, errors, revealAll = false, idPrefix = 'vitals' }) {
  const [touched, setTouched] = useState(() => new Set())
  const found = errors || readingsFromEntry(entry, measures).errors
  const shown = (measure) => (revealAll || touched.has(measure) ? found[measure] : null)
  const leave = (measure) => () => setTouched((t) => (t.has(measure) ? t : new Set(t).add(measure)))
  const errorAt = (measure, field) => {
    const msg = shown(measure)
    return msg && errorFieldFor(measure, msg) === field ? msg : undefined
  }
  const field = (measure, key, label, extra = {}) => (
    <Inp id={`${idPrefix}-${key}`} label={label} value={entry[key]} onChange={(v) => onField(key, v)} onBlur={leave(measure)}
      error={errorAt(measure, key)} inputMode='decimal' autoComplete='off' {...extra} />
  )
  const select = (measure, key, label, options, placeholder) => (
    <Sel id={`${idPrefix}-${key}`} label={label} value={entry[key]} onChange={(v) => { onField(key, v); leave(measure)() }}
      options={options} placeholder={placeholder} error={errorAt(measure, key)} />
  )

  const simple = measures.filter((m) => !GROUPED.has(m))
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14 }}>
      {measures.includes('blood_pressure') && (
        <fieldset style={wide}>
          <legend style={legend}>Blood pressure</legend>
          <div style={inner}>
            {field('blood_pressure', 'bp_systolic', 'Systolic (mmHg)', { placeholder: 'e.g. 120', inputMode: 'numeric' })}
            {field('blood_pressure', 'bp_diastolic', 'Diastolic (mmHg)', { placeholder: 'e.g. 80', inputMode: 'numeric' })}
          </div>
        </fieldset>
      )}
      {measures.includes('blood_glucose') && (
        <fieldset style={wide}>
          <legend style={legend}>Blood glucose</legend>
          <div style={inner}>
            {field('blood_glucose', 'glucose', 'Value', { placeholder: 'e.g. 5.4' })}
            {select('blood_glucose', 'glucose_unit', 'Unit', UNIT_OPTIONS, 'Choose the unit')}
            {select('blood_glucose', 'glucose_context', 'Taken', CONTEXT_OPTIONS, 'Choose when')}
          </div>
        </fieldset>
      )}
      {simple.map((m) => {
        const def = measureByKey(m)
        return <div key={m}>{field(m, SIMPLE_FIELD[m], `${def.label} (${def.unit})`, { placeholder: SIMPLE_PLACEHOLDER[m], inputMode: def.whole ? 'numeric' : 'decimal' })}</div>
      })}
      {measures.includes('cholesterol_total') && (
        <fieldset style={wide}>
          <legend style={legend}>Total cholesterol</legend>
          <div style={inner}>
            {field('cholesterol_total', 'cholesterol', 'Value', { placeholder: 'e.g. 4.8' })}
            {select('cholesterol_total', 'cholesterol_unit', 'Unit', UNIT_OPTIONS, 'Choose the unit')}
          </div>
        </fieldset>
      )}
      {measures.includes('other') && (
        <fieldset style={wide}>
          <legend style={legend}>Other measurement</legend>
          <div style={inner}>
            {field('other', 'other_label', 'Name', { placeholder: 'e.g. Peak flow', inputMode: 'text' })}
            {field('other', 'other_value', 'Value', { placeholder: 'e.g. 420' })}
            {field('other', 'other_unit', 'Unit', { placeholder: 'e.g. L/min', inputMode: 'text' })}
          </div>
        </fieldset>
      )}
      <p style={{ gridColumn: '1 / -1', margin: 0, fontSize: 11.5, color: gray600 }}>Leave blank what was not measured.</p>
    </div>
  )
}
