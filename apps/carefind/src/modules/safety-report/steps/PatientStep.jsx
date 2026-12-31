import { AGE_UNITS, COUNTRIES, withStored } from '@care-ecosystem/shared-pharmacovigilance'
import { GENDERS, AGE_GROUPS } from '../constants.js'
import { Field, TextInput, SelectInput, RadioRow, TextArea, s } from '../ui.jsx'

const YES_NO = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }, { value: '', label: 'Not known' }]
const asAnswer = (v) => (v === true ? 'yes' : v === false ? 'no' : '')
const asValue = (v) => (v === 'yes' ? true : v === 'no' ? false : null)
// Nigeria first, for convenience. Nothing is chosen for the reporter.
const COUNTRY_OPTIONS = [...COUNTRIES.filter((c) => c.value === 'NG'), ...COUNTRIES.filter((c) => c.value !== 'NG')]

export default function PatientStep({ value, onChange, extended = false }) {
  const set = (patch) => onChange({ ...value, ...patch })
  return (
    <section aria-labelledby="sr-patient-h">
      <h2 id="sr-patient-h" style={s.h2}>About the person affected</h2>
      <p style={s.muted}>Who experienced the suspected side effect? This can be you or someone else.</p>

      <Field
        label="Patient initials or identifier"
        required
        htmlFor="sr-pat-id"
        help="Use initials or a private code (e.g. AB). Do not enter a full name. Initials are enough for safety monitoring."
      >
        <TextInput id="sr-pat-id" value={value.identifier} onChange={(e) => set({ identifier: e.target.value })} maxLength={64} autoComplete="off" />
      </Field>

      <Field label="Gender" required htmlFor="sr-pat-gender">
        <SelectInput id="sr-pat-gender" value={value.gender} onChange={(e) => set({ gender: e.target.value })} options={GENDERS} />
      </Field>

      {extended && value.gender !== 'male' && <>
        <RadioRow name="sr-pat-pregnant" legend="Was the person pregnant?" value={asAnswer(value.pregnant)} onChange={(v) => set({ pregnant: asValue(v) })} options={YES_NO} />
        <RadioRow name="sr-pat-lactating" legend="Was the person breastfeeding (lactating)?" value={asAnswer(value.lactating)} onChange={(v) => set({ lactating: asValue(v) })} options={YES_NO} />
      </>}

      {extended ? (
        <Field label="Age when the reaction started" htmlFor="sr-pat-age" help="Give the age with its unit, or the date of birth below. For a newborn use days or hours.">
          <div style={{ display: 'flex', gap: 8 }}>
            <TextInput id="sr-pat-age" value={value.age} onChange={(e) => set({ age: e.target.value })} inputMode="numeric" maxLength={4} placeholder="e.g. 34" style={{ flex: 1, minWidth: 0 }} />
            <SelectInput aria-label="Age unit" value={value.ageUnit} onChange={(e) => set({ ageUnit: e.target.value })} options={AGE_UNITS} style={{ flex: 1, minWidth: 0 }} />
          </div>
        </Field>
      ) : <Field label="Age (years)" htmlFor="sr-pat-age" help="Give at least one: age, date of birth, or age group. Enter 0 for a newborn.">
        <TextInput id="sr-pat-age" value={value.age} onChange={(e) => set({ age: e.target.value })} inputMode="numeric" maxLength={4} placeholder="e.g. 34" />
      </Field>}

      <Field label="Date of birth" htmlFor="sr-pat-dob">
        <TextInput id="sr-pat-dob" type="date" value={value.dob} onChange={(e) => set({ dob: e.target.value })} max={new Date().toISOString().slice(0, 10)} />
      </Field>

      {!extended && <Field label="Age group" htmlFor="sr-pat-agegroup">
        <SelectInput id="sr-pat-agegroup" value={value.ageGroup} onChange={(e) => set({ ageGroup: e.target.value })} options={AGE_GROUPS} />
      </Field>}

      <Field label="Weight (kg, if known)" htmlFor="sr-pat-weight">
        <TextInput id="sr-pat-weight" value={value.weightKg} onChange={(e) => set({ weightKg: e.target.value })} inputMode="decimal" maxLength={7} placeholder="e.g. 68" />
      </Field>

      {extended && (
        <Field label="Country where the reaction started" htmlFor="sr-pat-country">
          <SelectInput id="sr-pat-country" value={value.country} onChange={(e) => set({ country: e.target.value })} options={withStored(COUNTRY_OPTIONS, value.country)} />
        </Field>
      )}

      <Field label={extended ? 'Current and previous illnesses' : 'Relevant medical history'} htmlFor="sr-pat-history"
        help={extended ? 'Optional. Include allergies, special diets, smoking, alcohol and recreational drugs if they matter here.' : 'Optional. Anything the reviewers should know (e.g. asthma, pregnancy).'}>
        <TextArea id="sr-pat-history" value={value.medicalHistory} onChange={(e) => set({ medicalHistory: e.target.value })} maxLength={2000} />
      </Field>
    </section>
  )
}

