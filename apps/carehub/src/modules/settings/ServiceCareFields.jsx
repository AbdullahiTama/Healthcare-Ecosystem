// The CareFind fields of a service (shown once carefind_20270413 is applied): which catalogue service it is, whether
// the provider confirms it is available now, and the price in the shape the provider chooses. Patients see exactly
// these statements on CareFind, with the date of the confirmation; a confirmation lasts 90 days.
// Rules live in services/serviceForm.js; this component only edits the form.
import { Inp, Sel, Toggle } from '../../components/ui'
import { AVAILABILITY_CHOICES, PRICE_TYPES } from './services/serviceForm.js'

export default function ServiceCareFields({ form, setForm, catalogue = [], editing = null }) {
  const set = (key) => (v) => setForm((p) => ({ ...p, [key]: v }))
  const patientReported = form.availability_status === 'patient_reported'
  const wasConfirmed = editing?.availability_status === 'provider_confirmed'
  const availabilityOptions = patientReported
    ? [{ value: 'patient_reported', label: 'Reported by a patient (choose your own status)' }, ...AVAILABILITY_CHOICES]
    : AVAILABILITY_CHOICES

  return (
    <>
      <Sel label="Which service is this? (for CareFind search)" value={form.catalogue_service_id} onChange={set('catalogue_service_id')}
        placeholder="Not in the list" options={catalogue.map((c) => ({ value: c.id, label: c.name }))}
        helperText="Patients searching CareFind for this service find you only when you pick it here." />

      <Sel label="Is it available now?" value={form.availability_status} onChange={set('availability_status')} options={availabilityOptions}
        placeholder="Choose" helperText="Patients see “Available: confirmed by the provider” with the date you confirm. After 90 days they are asked to call to check, until you confirm again." />
      {wasConfirmed && form.availability_status === 'provider_confirmed' && (
        <Toggle label="Confirm again today" desc="Still available: restart the 90 days from today" value={form.reconfirm === true} onChange={set('reconfirm')} />
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
        <Sel label="How to show the price" value={form.price_type} onChange={set('price_type')} options={PRICE_TYPES} />
        <Inp label="Duration (minutes)" type="number" value={form.duration} onChange={set('duration')} placeholder="30" />
      </div>
      {form.price_type === 'fixed' && <Inp label="Price (₦)" type="number" value={form.price} onChange={set('price')} placeholder="e.g. 15000" required />}
      {form.price_type === 'starting_from' && <Inp label="Starting price (₦)" type="number" value={form.price_min} onChange={set('price_min')} required />}
      {form.price_type === 'range' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
          <Inp label="Lowest price (₦)" type="number" value={form.price_min} onChange={set('price_min')} required />
          <Inp label="Highest price (₦)" type="number" value={form.price_max} onChange={set('price_max')} required />
        </div>
      )}
      {['fixed', 'starting_from', 'range'].includes(form.price_type) && (
        <>
          <Inp label="What the price does not include (optional)" value={form.price_conditions} onChange={set('price_conditions')} placeholder="e.g. Excludes drugs and consumables" maxLength={500} />
          <Toggle label="The price includes everything" desc="Consultation, tests and consumables for this service" value={form.price_includes_all_components === true} onChange={set('price_includes_all_components')} />
        </>
      )}
    </>
  )
}
