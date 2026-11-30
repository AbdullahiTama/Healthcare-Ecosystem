import { useState } from 'react'
import { Plus, X, Microscope, Scan } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Inp, Sel, GhostBtn } from '../../../components/ui'
import { searchCatalogue } from '../services/results'
import { muted, grid } from '../nursing/shared'

// The doctor's lab and imaging orders (carehub_20270216): tests and scans from the hospital's catalogue, or, when one
// is not there, ordered by name (marked "not in the catalogue"; the lab results it as text). Controlled: the parent
// keeps tests [{ key?, name }], scans [{ key?, name?, scan_type?, body_part?, clinical_info }] and the priority.

const { navy, border, warning, info } = theme
const SCAN_TYPES = ['X-ray', 'Ultrasound (USS)', 'CT Scan', 'MRI', 'Echocardiogram', 'Mammogram', 'Other']
const BODY_PARTS = ['Chest', 'Abdomen', 'Pelvis', 'Head', 'Spine', 'Upper Limb', 'Lower Limb', 'Neck', 'Heart', 'Other']

export function LabOrderPicker({ catalogue = [], tests, onChange, priority, onPriority, idPrefix = 'lab' }) {
  const [text, setText] = useState('')
  const matches = searchCatalogue(catalogue, text).filter((m) => !tests.some((t) => t.key === m.key))
  const add = (t) => { onChange([...tests, t]); setText('') }
  const exact = catalogue.some((m) => m.name.toLowerCase() === text.trim().toLowerCase())
  return (
    <div style={{ padding: 14, borderRadius: theme.radius.md, border: `1px solid ${warning}`, background: theme.warningBg }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13, color: navy, marginBottom: 8 }}><Microscope size={14} aria-hidden='true' /> Lab tests to order</div>
      <Inp id={`${idPrefix}-search`} label='Find a test' value={text} onChange={setText} placeholder={catalogue.length ? 'Type part of the name' : 'Type the test name'} />
      {text.trim() && (
        <div role='group' aria-label='Matching tests' style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '8px 0' }}>
          {matches.map((m) => <GhostBtn key={m.key} onClick={() => add({ key: m.key, name: m.name })}><Plus size={12} aria-hidden='true' /> {m.name}</GhostBtn>)}
          {!exact && <GhostBtn onClick={() => add({ name: text.trim() })}><Plus size={12} aria-hidden='true' /> Order "{text.trim()}" (not in the catalogue)</GhostBtn>}
        </div>
      )}
      {!catalogue.length && <div style={muted}>This hospital has no lab tests in its catalogue yet; tests are ordered by name and resulted as text.</div>}
      {tests.length > 0 && (
        <ul aria-label='Tests ordered' style={{ listStyle: 'none', padding: 0, margin: '8px 0', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {tests.map((t, i) => (
            <li key={`${t.key || t.name}-${i}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 4px 2px 10px', borderRadius: theme.radius.full, background: 'white', border: `1px solid ${warning}`, fontSize: 12, fontWeight: 600, color: navy }}>
              {t.name}{!t.key ? ' (not in the catalogue)' : ''}
              <GhostBtn onClick={() => onChange(tests.filter((_, j) => j !== i))} aria-label={`Remove ${t.name}`}><X size={12} aria-hidden='true' /></GhostBtn>
            </li>
          ))}
        </ul>
      )}
      {onPriority && <Sel id={`${idPrefix}-priority`} label='Priority' value={priority} onChange={onPriority} options={[{ value: 'routine', label: 'Routine' }, { value: 'urgent', label: 'Urgent' }]} />}
    </div>
  )
}

export function ImagingOrderPicker({ catalogue = [], scans, onChange, idPrefix = 'img' }) {
  const set = (i, patch) => onChange(scans.map((s, j) => (j === i ? { ...s, ...patch } : s)))
  const options = [...catalogue.map((c) => ({ value: c.key, label: c.name })), { value: '__other', label: 'Other (not in the catalogue)' }]
  return (
    <div style={{ padding: 14, borderRadius: theme.radius.md, border: `1px solid ${info}`, background: theme.infoBg }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13, color: navy, marginBottom: 8 }}><Scan size={14} aria-hidden='true' /> Scans to order</div>
      {scans.map((s, i) => {
        const choice = s.key || (s.other ? '__other' : '')
        return (
          <div key={i} style={{ padding: 10, marginBottom: 8, borderRadius: theme.radius.sm, background: 'white', border: `1px solid ${border}`, display: 'grid', gap: 8 }}>
            <div style={grid(160)}>
              <Sel id={`${idPrefix}-${i}-proc`} label='Scan' value={choice} placeholder='Choose…' options={options}
                onChange={(v) => set(i, v === '__other' ? { key: null, other: true, name: '' } : { key: v, other: false, name: catalogue.find((c) => c.key === v)?.name || '' })} />
              {choice === '__other' && <Sel id={`${idPrefix}-${i}-type`} label='Scan type' value={s.scan_type || ''} onChange={(v) => set(i, { scan_type: v })} options={SCAN_TYPES} placeholder='Choose…' />}
              {choice === '__other' && <Sel id={`${idPrefix}-${i}-part`} label='Body part' value={s.body_part || ''} onChange={(v) => set(i, { body_part: v })} options={BODY_PARTS} placeholder='Choose…' />}
            </div>
            <Inp id={`${idPrefix}-${i}-info`} label='Clinical information' value={s.clinical_info || ''} onChange={(v) => set(i, { clinical_info: v })} placeholder='Reason for the scan' />
            {scans.length > 1 && <div><GhostBtn onClick={() => onChange(scans.filter((_, j) => j !== i))} aria-label={`Remove scan ${i + 1}`}>Remove</GhostBtn></div>}
          </div>
        )
      })}
      <GhostBtn onClick={() => onChange([...scans, { key: null, clinical_info: '' }])}><Plus size={12} aria-hidden='true' /> Add another scan</GhostBtn>
    </div>
  )
}

export const emptyScan = () => ({ key: null, clinical_info: '' })
