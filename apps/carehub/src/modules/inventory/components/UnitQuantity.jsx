import { useId } from 'react'
import { Inp } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { entryUnit, entryBase, qtyProblem, quantityText, takesParts } from '../../../lib/productUnits'

const { navy, gray600, gray500, border } = theme

// A stock quantity typed in one of the product's units (lib/productUnits.js), with what it comes to in stock units.
// A product without units gets the plain quantity field, exactly as before.
// entry: { qty, unitId, loose }.
export default function UnitQuantity({ id, label, units = [], entry, onChange, allowLoose = true, ...input }) {
  const autoId = useId()
  const fieldId = (id || autoId)
  const set = (k, v) => onChange({ ...entry, [k]: v })
  if (units.length < 2) return <Inp id={fieldId} label={label} type='number' inputMode='numeric' step='1' value={entry.qty} onChange={(v) => set('qty', v)} {...input} />
  const unit = entryUnit(units, entry)
  const base = entryBase(units, entry)
  const parts = takesParts(unit)
  const typed = entry.qty !== '' || entry.loose !== ''
  const list = [...units].sort((a, b) => a.factor - b.factor)
  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <Inp id={fieldId} label={label} type='number' inputMode='numeric' step='1' value={entry.qty} onChange={(v) => set('qty', v)} {...input}
          {...(parts ? { inputMode: 'decimal', step: 'any', min: input.min == null ? undefined : 0 } : {})}
          aria-describedby={fieldId + '-base'} style={{ flex: '1 1 110px' }} />
        <select value={unit?.id || ''} onChange={(e) => onChange({ ...entry, unitId: e.target.value, loose: '' })} aria-label={'Unit for ' + label.replace(/[ *]+$/, '')}
          style={{ flex: '1 1 110px', minHeight: 44, padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13, background: 'white', color: navy, fontFamily: theme.fontFamily }}>
          {list.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
        </select>
        {allowLoose && unit && !unit.is_base && (
          <Inp id={fieldId + '-loose'} label={'and loose ' + unit.base_label} type='number' inputMode='numeric' min='0' step='1' placeholder='0' value={entry.loose}
            onChange={(v) => set('loose', v)} style={{ flex: '1 1 110px' }} />
        )}
      </div>
      <div id={fieldId + '-base'} style={{ fontSize: 11.5, color: gray600, marginTop: 4 }}>
        {unit && !unit.is_base && typed && (base == null ? (parts ? qtyProblem(entry.qty, unit) || 'Enter a whole number of loose ones.' : 'Enter whole numbers.') : <strong style={{ color: navy }}>{'= ' + quantityText(base, unit.base_label)}</strong>)}
        {unit?.pack && <span style={{ color: gray500 }}>{typed ? ' · ' : ''}{unit.pack}</span>}
      </div>
    </div>
  )
}
