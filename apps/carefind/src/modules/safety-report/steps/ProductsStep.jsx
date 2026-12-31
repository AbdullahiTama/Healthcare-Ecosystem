import { MEDICINE_ACTIONS, ROUTES, withStored } from '@care-ecosystem/shared-pharmacovigilance'
import { blankProduct } from '../useSafetyDraft.js'
import { CheckRow, DurationField, Field, SelectInput, TextInput, s } from '../ui.jsx'
import CompanyPicker from '../CompanyPicker.jsx'

const today = () => new Date().toISOString().slice(0, 10)

// The answers about one medicine, whether it is suspected or not.
function MedicineDetails({ id, value: p, set, extended }) {
  const input = (key, label, props) => (
    <Field label={label} htmlFor={`sr-${id}-${key}`}>
      <TextInput id={`sr-${id}-${key}`} value={p[key]} onChange={(e) => set({ [key]: e.target.value })} maxLength={props?.type ? undefined : 160} autoComplete="off" {...props} />
    </Field>
  )
  return (
    <details style={{ marginTop: 10 }}>
      <summary style={{ fontSize: 13.5, fontWeight: 700, cursor: 'pointer', color: 'var(--teal)' }}>More product details (optional)</summary>
      {input('genericName', 'Generic name')}
      {input('manufacturer', 'Producer / manufacturer (if known)')}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
        {input('batchLot', 'Batch / lot number', { maxLength: 64 })}
        {input('expiryDate', 'Expiry date', { type: 'date' })}
        {input('dose', 'Dose', { maxLength: 64, placeholder: 'e.g. 500mg' })}
        {input('frequency', 'How often', { maxLength: 64, placeholder: 'e.g. twice daily' })}
        {extended ? (
          <Field label="How it was taken (route)" htmlFor={`sr-${id}-route`}>
            <SelectInput id={`sr-${id}-route`} value={p.route} onChange={(e) => set({ route: e.target.value })} options={withStored(ROUTES, p.route)} />
          </Field>
        ) : input('route', 'Route', { maxLength: 64, placeholder: 'e.g. by mouth' })}
        {input('indication', 'Reason for taking it')}
        {input('startDate', 'Started on', { type: 'date', max: today() })}
        {input('stopDate', 'Stopped on (leave empty if still taking it)', { type: 'date', max: today() })}
      </div>
      {extended && <>
        <DurationField id={`sr-${id}-duration`} label="How long it was taken" value={p.durationValue} unit={p.durationUnit} onChange={set} />
        <Field label="What was done with this medicine" htmlFor={`sr-${id}-action`}>
          <SelectInput id={`sr-${id}-action`} value={p.actionTaken} onChange={(e) => set({ actionTaken: e.target.value })} options={MEDICINE_ACTIONS} />
        </Field>
      </>}
    </details>
  )
}

// `value` holds the suspected medicines, `meds` the others. "Probably causing the reaction" moves one from list to list:
// only a suspected medicine is ever sent to a company. Without the fields of carehub_20270459 the others stay in the last step.
export default function ProductsStep({ value, onChange, meds = [], onMove, onMeds, extended = false, searchCompanies }) {
  const list = value.length > 0 || meds.length > 0 ? value : [{ ...blankProduct() }]
  const patch = (index, next) => onChange(list.map((p, i) => (i === index ? { ...p, ...next } : p)))
  const remove = (index) => onChange(list.filter((_, i) => i !== index))
  const patchMed = (index, next) => onMeds(meds.map((m, i) => (i === index ? { ...m, ...next } : m)))

  // Its saved row belongs to the list it leaves, so it goes without its id and is saved again in the other.
  const toOthers = (index) => {
    const { product_id: _id, sourceRowId: _source, ...medicine } = list[index]
    onMove(list.filter((_, i) => i !== index), [...meds, medicine])
  }
  const toSuspected = (index) => {
    const { med_id: _id, ...medicine } = meds[index]
    onMove([...value, medicine], meds.filter((_, i) => i !== index))
  }
  const suspectedBox = (id, checked, move) => extended && (
    <CheckRow id={id} checked={checked} onChange={move} label="Probably causing the reaction" help="Tick this for each medicine you suspect. Untick it for the others the person was taking." />
  )

  return (
    <section aria-labelledby="sr-products-h">
      <h2 id="sr-products-h" style={s.h2}>Medicine or product</h2>
      <p style={s.muted}>{extended
        ? 'Which medicines or products do you suspect? Add each one separately, and also anything else the person was taking, including over-the-counter, herbal and traditional medicines. At least one must be suspected.'
        : 'Which medicine or product do you suspect? Add each suspect product separately. At least one is required.'}</p>

      {list.map((p, i) => (
        <div key={p.product_id || `new-${i}`} style={s.card}>
          <div style={{ ...s.row, justifyContent: 'space-between' }}>
            <strong style={{ fontSize: 14 }}>Suspect product {list.length > 1 ? i + 1 : ''}</strong>
            {list.length > 1 && (
              <button type="button" onClick={() => remove(i)} style={s.btnGhost} aria-label={`Remove suspect product ${i + 1}`}>Remove</button>
            )}
          </div>

          <Field label="Product / brand name" required htmlFor={`sr-brand-${i}`}>
            <TextInput id={`sr-brand-${i}`} value={p.brandName} onChange={(e) => patch(i, { brandName: e.target.value })} maxLength={160} placeholder="As printed on the pack" autoComplete="off" />
          </Field>
          {suspectedBox(`sr-suspected-${i}`, true, () => toOthers(i))}

          {p.sourceRowId ? <p style={s.muted}>The company stays the one chosen on the first report.</p> : <CompanyPicker value={p.company} onChange={(company) => patch(i, { company })} searchCompanies={searchCompanies} />}

          <MedicineDetails id={`p${i}`} value={p} set={(next) => patch(i, next)} extended={extended} />
        </div>
      ))}
      {list.length === 0 && <p style={s.error} role="alert">Tick “Probably causing the reaction” for at least one medicine, or add the one you suspect.</p>}
      <button type="button" onClick={() => onChange([...list, { ...blankProduct() }])} style={s.btnGhost}>+ Add another suspect product</button>

      {extended && <>
        <h3 style={{ ...s.h2, fontSize: 14, marginTop: 16 }}>Other medicines being taken</h3>
        {meds.length === 0 && <p style={s.muted}>None added.</p>}
        {meds.map((m, i) => (
          <div key={m.med_id || `new-${i}`} style={s.card}>
            <div style={{ ...s.row, justifyContent: 'space-between' }}>
              <strong style={{ fontSize: 14 }}>Other medicine {meds.length > 1 ? i + 1 : ''}</strong>
              <button type="button" onClick={() => onMeds(meds.filter((_, j) => j !== i))} style={s.btnGhost} aria-label={`Remove other medicine ${i + 1}`}>Remove</button>
            </div>
            <Field label="Name of the other medicine" required htmlFor={`sr-med-${i}`}>
              <TextInput id={`sr-med-${i}`} value={m.brandName} onChange={(e) => patchMed(i, { brandName: e.target.value })} maxLength={160} placeholder="As printed on the pack" autoComplete="off" />
            </Field>
            {suspectedBox(`sr-other-${i}`, false, () => toSuspected(i))}
            <MedicineDetails id={`m${i}`} value={m} set={(next) => patchMed(i, next)} extended />
          </div>
        ))}
        <button type="button" onClick={() => onMeds([...meds, { ...blankProduct() }])} style={s.btnGhost}>+ Add another medicine being taken</button>
      </>}
    </section>
  )
}
