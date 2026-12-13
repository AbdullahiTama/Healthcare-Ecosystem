import { useEffect, useState } from 'react'
import { theme } from '../../../styles/theme'
import { Modal, Inp, Sel, Textarea, TealBtn, GhostBtn, RedBtn } from '../../../components/ui'
import { Chips, Pills } from '../../consultation/formParts'
import { newUuid } from '../../../lib/uuid'
import { CONSULTATION_TYPE_LABEL } from '../services/consultationForm'
import {
  ADHERENCE_RATINGS, ADR_ACTIONS, ADR_OUTCOMES, ADR_SEVERITIES, DRP_CATEGORIES, EMPTY_ENTRY, EMPTY_MEDICATION, ENTRY_LABEL,
  INTERACTION_SEVERITIES, INTERVENTION_RECIPIENTS, INTERVENTION_TYPES, MODIFIABLE, OUTCOMES, RECONCILIATION_SOURCES, SOURCES,
  changeErrors, entryDetails, entryErrors, medicationDetails, medicationErrorMessage, medicationErrors, medicationLine, modifyDetails,
} from '../services/medications'

const { gray500, gray600, danger } = theme
const note = { fontSize: 12, color: gray500 }
const label = { fontSize: 12, fontWeight: 700, color: gray600, marginBottom: 6 }
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }
const col = { display: 'flex', flexDirection: 'column', gap: 12 }
const Alert = ({ children }) => (children ? <div role='alert' style={{ fontSize: 13, color: danger }}>{children}</div> : null)
const FieldError = ({ children }) => (children ? <div role='alert' style={{ fontSize: 12, color: danger, marginTop: 4 }}>{children}</div> : null)
const footer = (onClose, save, saving, text, danger = false) => (
  <>
    <GhostBtn onClick={onClose} disabled={saving} style={{ flex: 1 }}>Cancel</GhostBtn>
    {danger
      ? <RedBtn onClick={save} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving…' : text}</RedBtn>
      : <TealBtn onClick={save} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving…' : text}</TealBtn>}
  </>
)
const consultationOption = (r) => ({
  value: r.id,
  label: [r.consultation_date, (r.data?.type_of_consultation?.selected || []).map((k) => CONSULTATION_TYPE_LABEL[k]).filter(Boolean).join(', '), r.data?.assessment?.problem]
    .filter(Boolean).join(' · ').slice(0, 90),
})

// The save step every form shares: validate, call the database, report its answer in words.
function useSave(onSaved, what) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function run(found, call) {
    setError('')
    if (Object.keys(found).length) { setError(found.form || 'Correct the fields marked below.'); return }
    setSaving(true)
    try {
      onSaved(await call())
    } catch (e) {
      console.error(`Clinical Care: ${what} failed:`, e?.message)
      setError(medicationErrorMessage(e))
    }
    setSaving(false)
  }
  return { saving, error, setError, run }
}

// Add a medicine (or, given `preset`, one of a consultation's medication rows). links: the patient's signed
// consultations and treatment programmes, offered as optional links.
export function StartMedicationModal({ show, patient, preset = null, today, links, medications, onClose, onSaved }) {
  const [form, setForm] = useState(EMPTY_MEDICATION)
  const [id, setId] = useState('')
  const [errors, setErrors] = useState({})
  const { saving, error, setError, run } = useSave(onSaved, 'adding a medicine')
  useEffect(() => {
    if (!show) return
    setForm(preset || { ...EMPTY_MEDICATION, start_date: today })
    setId(newUuid())
    setErrors({})
    setError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show])
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const fromRow = !!form.consultation_row_id
  function save() {
    const found = medicationErrors(form, today)
    setErrors(found)
    run(found, () => medications.start(id, patient.id, medicationDetails(form)))
  }
  return (
    <Modal show={show} onClose={onClose} title={'Add a medicine: ' + (patient?.full_name || '')} wide preventBackdropClose footer={footer(onClose, save, saving, 'Add medicine')}>
      <div style={col}>
        {fromRow && <div style={note}>From the consultation of {links.consultations.find((c) => c.id === form.consultation_id)?.consultation_date || 'the patient'}. Check the details before adding.</div>}
        <div style={grid}>
          <Inp id='med-drug' label='Medicine' required value={form.drug_name} onChange={set('drug_name')} error={errors.drug_name} placeholder='e.g. Amlodipine' />
          <Inp id='med-strength' label='Strength' value={form.strength} onChange={set('strength')} error={errors.strength} placeholder='e.g. 5 mg' />
          <Inp id='med-dose' label='Dose' value={form.dose} onChange={set('dose')} error={errors.dose} placeholder='e.g. 1 tablet' />
          <Inp id='med-frequency' label='Frequency' value={form.frequency} onChange={set('frequency')} error={errors.frequency} placeholder='e.g. Once daily' />
          <Inp id='med-route' label='Route' value={form.route} onChange={set('route')} error={errors.route} placeholder='e.g. Oral' />
          <Inp id='med-duration' label='Duration' value={form.duration} onChange={set('duration')} error={errors.duration} placeholder='e.g. 3 months, long-term' />
          <Inp id='med-prescriber' label='Prescriber' value={form.prescriber} onChange={set('prescriber')} error={errors.prescriber} />
          <Inp id='med-indication' label='Indication' value={form.indication} onChange={set('indication')} error={errors.indication} placeholder='What it is for' />
          <Inp id='med-start' label='Started on' type='date' required max={today} value={form.start_date} onChange={set('start_date')} error={errors.start_date} />
        </div>
        {!fromRow && (
          <div>
            <div style={label}>Source</div>
            <Pills options={SOURCES.filter((s) => s.key !== 'consultation').map((s) => s.label)} value={SOURCES.find((s) => s.key === form.source)?.label || ''}
              onChange={(l) => set('source')(SOURCES.find((s) => s.label === l)?.key || 'reported')} />
          </div>
        )}
        {!fromRow && links.consultations.length > 0 && (
          <Sel id='med-consultation' label='Linked consultation (optional)' value={form.consultation_id} onChange={set('consultation_id')}
            placeholder='None' options={links.consultations.map(consultationOption)} />
        )}
        {links.programmes.length > 0 && (
          <Sel id='med-programme' label='Part of a treatment programme (optional)' value={form.programme_id} onChange={set('programme_id')}
            placeholder='None' options={links.programmes.map((p) => ({ value: p.id, label: p.title + (p.condition ? ' · ' + p.condition : '') }))} />
        )}
        <div style={note}>Saved with your name. Later changes are made with Modify or Stop, and every change is kept.</div>
        <Alert>{error}</Alert>
      </div>
    </Modal>
  )
}

// Modify (dose, frequency and the rest, from a date) or stop a medicine. Both need the reason; both are kept.
export function ChangeMedicationModal({ show, action, medication: m, today, medications, onClose, onSaved }) {
  const [form, setForm] = useState({})
  const [errors, setErrors] = useState({})
  const { saving, error, setError, run } = useSave(onSaved, action === 'stop' ? 'stopping a medicine' : 'modifying a medicine')
  useEffect(() => {
    if (!show || !m) return
    setForm({ ...Object.fromEntries(MODIFIABLE.map((k) => [k, m[k] || ''])), effective_date: today, stop_date: today, reason: '' })
    setErrors({})
    setError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show])
  if (!m) return null
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const stop = action === 'stop'
  function save() {
    const found = changeErrors(action, m, form, today)
    setErrors(found)
    run(found, () => medications.change(m.id, m.revision, action, stop ? { stop_date: form.stop_date } : modifyDetails(m, form), form.reason))
  }
  return (
    <Modal show={show} onClose={onClose} title={(stop ? 'Stop ' : 'Modify ') + m.drug_name} wide={!stop} preventBackdropClose
      footer={footer(onClose, save, saving, stop ? 'Stop medicine' : 'Save change', stop)}>
      <div style={col}>
        <div style={note}>Now: {medicationLine(m)}</div>
        {!stop && (
          <div style={grid}>
            {MODIFIABLE.map((k) => (
              <Inp key={k} id={'med-mod-' + k} label={k.charAt(0).toUpperCase() + k.slice(1)} value={form[k] || ''} onChange={set(k)} error={errors[k]} />
            ))}
          </div>
        )}
        <Inp id={stop ? 'med-stop-date' : 'med-effective'} label={stop ? 'Stopped on' : 'Takes effect on'} type='date' min={m.start_date} max={today}
          value={(stop ? form.stop_date : form.effective_date) || ''} onChange={set(stop ? 'stop_date' : 'effective_date')} error={errors[stop ? 'stop_date' : 'effective_date']} />
        <Textarea id='med-change-reason' label={stop ? 'Reason it was stopped' : 'Reason for the change'} required rows={3} value={form.reason || ''} onChange={set('reason')} />
        <FieldError>{errors.reason}</FieldError>
        <div style={note}>{stop ? 'A stopped medicine moves to Previous medicines and keeps its history. It cannot be restarted; add it again if the patient takes it again.' : 'The record keeps what it was and what it became, with the date and your reason.'}</div>
        <Alert>{error}</Alert>
      </div>
    </Modal>
  )
}

// Which of the patient's medicines a record concerns.
function MedicinePicker({ medicines, selected, onChange, legend, error }) {
  if (!medicines.length) return <div style={note}>No medicines on the list yet.</div>
  const names = medicines.map((m) => medicationLine(m))
  const chosen = medicines.filter((m) => selected.includes(m.id)).map((m) => medicationLine(m))
  return (
    <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
      <legend style={label}>{legend}</legend>
      <Chips options={names} selected={chosen} onToggle={(line) => {
        const m = medicines[names.indexOf(line)]
        if (m) onChange(selected.includes(m.id) ? selected.filter((x) => x !== m.id) : [...selected, m.id])
      }} />
      <FieldError>{error}</FieldError>
    </fieldset>
  )
}

const Choice = ({ id, label: text, options, value, onChange, error, required = true, placeholder = 'Choose…' }) => (
  <Sel id={id} label={text} required={required} value={value} onChange={onChange} placeholder={placeholder} options={options} error={error} />
)

// Record one of the clinical medication records. adrReports: loaded when an adverse reaction is recorded (may be empty).
export function EntryModal({ show, kind, patient, current, all, today, links, adrReports = [], medications, onClose, onSaved }) {
  const [form, setForm] = useState(EMPTY_ENTRY)
  const [id, setId] = useState('')
  const [errors, setErrors] = useState({})
  const { saving, error, setError, run } = useSave(onSaved, 'recording a medication record')
  useEffect(() => {
    if (!show) return
    setForm({ ...EMPTY_ENTRY, entry_date: today, items: {} })
    setId(newUuid())
    setErrors({})
    setError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show, kind])
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const setItem = (medId, patch) => setForm((f) => ({ ...f, items: { ...f.items, [medId]: { ...(f.items[medId] || {}), ...patch } } }))
  function save() {
    const found = entryErrors(kind, form, today)
    setErrors(found)
    run(found, () => medications.record(id, patient.id, kind, entryDetails(kind, form)))
  }
  if (!kind) return null
  const pickable = kind === 'adr' || kind === 'interaction' ? all : current
  return (
    <Modal show={show} onClose={onClose} title={ENTRY_LABEL[kind] + ': ' + (patient?.full_name || '')} wide preventBackdropClose footer={footer(onClose, save, saving, 'Save record')}>
      <div style={col}>
        {kind === 'reconciliation' && (
          <>
            <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
              <legend style={label}>Sources checked</legend>
              <Chips options={RECONCILIATION_SOURCES.map((s) => s.label)} selected={RECONCILIATION_SOURCES.filter((s) => form.sources.includes(s.value)).map((s) => s.label)}
                onToggle={(l) => { const v = RECONCILIATION_SOURCES.find((s) => s.label === l)?.value; set('sources')(form.sources.includes(v) ? form.sources.filter((x) => x !== v) : [...form.sources, v]) }} />
              <FieldError>{errors.sources}</FieldError>
            </fieldset>
            {current.length === 0 ? <div style={note}>No current medicines to check. Add them first, or record the outcome only.</div> : (
              <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
                <legend style={label}>Each current medicine</legend>
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {current.map((m) => {
                    const item = form.items[m.id] || {}
                    return (
                      <li key={m.id} style={{ borderBottom: `1px solid ${theme.border}`, paddingBottom: 8 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>{medicationLine(m)}</div>
                        <Pills options={['Confirmed', 'Discrepancy', 'Not checked']} value={item.status === 'confirmed' ? 'Confirmed' : item.status === 'discrepancy' ? 'Discrepancy' : 'Not checked'}
                          onChange={(l) => setItem(m.id, { status: l === 'Confirmed' ? 'confirmed' : l === 'Discrepancy' ? 'discrepancy' : '' })} />
                        {item.status === 'discrepancy' && (
                          <Inp id={'rec-note-' + m.id} label='What differs' required value={item.note || ''} onChange={(v) => setItem(m.id, { note: v })} error={errors['item_' + m.id]} />
                        )}
                      </li>
                    )
                  })}
                </ul>
                <div style={note}>Changes found are made with Modify or Stop on the medicine, after saving this record.</div>
              </fieldset>
            )}
          </>
        )}
        {kind !== 'reconciliation' && (
          <MedicinePicker medicines={pickable} selected={form.medication_ids} onChange={set('medication_ids')} error={errors.medication_ids}
            legend={kind === 'adr' ? 'Suspected medicine' : kind === 'interaction' ? 'Medicines involved' : 'Medicines concerned (optional)'} />
        )}
        {kind === 'adherence' && (
          <>
            <div><div style={label}>Adherence</div><Pills options={ADHERENCE_RATINGS} value={form.rating} onChange={set('rating')} /><FieldError>{errors.rating}</FieldError></div>
            <Textarea id='adh-barriers' label='Barriers (optional)' rows={2} value={form.barriers} onChange={set('barriers')} />
            <Textarea id='adh-plan' label='Plan (optional)' rows={2} value={form.plan} onChange={set('plan')} />
          </>
        )}
        {kind === 'adr' && (
          <>
            <Inp id='adr-suspected' label='Suspected medicine, if not on the list' value={form.suspected_drug} onChange={set('suspected_drug')} error={errors.suspected_drug} />
            <Inp id='adr-reaction' label='Reaction' required value={form.reaction} onChange={set('reaction')} error={errors.reaction} placeholder='e.g. Rash on both arms' />
            <div style={grid}>
              <Inp id='adr-onset' label='Onset date' type='date' max={today} value={form.onset_date} onChange={set('onset_date')} error={errors.onset_date} />
              <Choice id='adr-severity' label='Severity' options={ADR_SEVERITIES} value={form.severity} onChange={set('severity')} error={errors.severity} />
              <Choice id='adr-action' label='Action taken' options={ADR_ACTIONS} value={form.action} onChange={set('action')} error={errors.action} />
              <Choice id='adr-outcome' label='Outcome (optional)' required={false} options={ADR_OUTCOMES} value={form.reaction_outcome} onChange={set('reaction_outcome')} placeholder='Not yet known' />
            </div>
            {adrReports.length > 0 ? (
              <Sel id='adr-report' label='Pharmacovigilance report (optional)' value={form.adr_report_id} onChange={set('adr_report_id')} placeholder='Not linked'
                options={adrReports.map((r) => ({ value: r.report_id, label: [r.report_number || 'Draft report', r.created_at?.slice(0, 10), r.status].filter(Boolean).join(' · ') }))} />
            ) : (
              <div style={note}>To report it to the regulator, create a report in Pharmacovigilance (ADR); it can then be linked here.</div>
            )}
          </>
        )}
        {kind === 'drp' && (
          <>
            <Choice id='drp-category' label='Category' options={DRP_CATEGORIES} value={form.category} onChange={set('category')} error={errors.category} />
            <Textarea id='drp-recommendation' label='Recommendation (optional)' rows={2} value={form.recommendation} onChange={set('recommendation')} />
          </>
        )}
        {kind === 'interaction' && (
          <>
            <Inp id='int-other' label='Other medicine, if not on the list' value={form.other_drug} onChange={set('other_drug')} placeholder='e.g. Ibuprofen' />
            <Choice id='int-severity' label='Severity' options={INTERACTION_SEVERITIES} value={form.severity} onChange={set('severity')} error={errors.severity} />
            <Textarea id='int-management' label='Management (optional)' rows={2} value={form.management} onChange={set('management')} />
          </>
        )}
        {kind === 'intervention' && (
          <div style={grid}>
            <Choice id='iv-type' label='Intervention' options={INTERVENTION_TYPES} value={form.type} onChange={set('type')} error={errors.type} />
            <Choice id='iv-recipient' label='Made to' options={INTERVENTION_RECIPIENTS} value={form.recipient} onChange={set('recipient')} error={errors.recipient} />
          </div>
        )}
        {kind === 'therapy_review' && (
          <>
            <Textarea id='tr-findings' label='Findings (optional)' rows={3} value={form.findings} onChange={set('findings')} />
            <Textarea id='tr-recommendations' label='Recommendations (optional)' rows={3} value={form.recommendations} onChange={set('recommendations')} />
            <Inp id='tr-next' label='Next review (optional)' type='date' min={today} value={form.next_review_date} onChange={set('next_review_date')} error={errors.next_review_date} />
          </>
        )}
        <Textarea id='entry-summary' required rows={3} value={form.summary} onChange={set('summary')}
          label={kind === 'reconciliation' ? 'Outcome of the reconciliation' : kind === 'intervention' ? 'What was done and why' : kind === 'therapy_review' ? 'Summary' : 'Description'} />
        <FieldError>{errors.summary}</FieldError>
        <div style={grid}>
          <Inp id='entry-date' label='Date' type='date' max={today} value={form.entry_date} onChange={set('entry_date')} error={errors.entry_date} />
          {links.consultations.length > 0 && (
            <Sel id='entry-consultation' label='Linked consultation (optional)' value={form.consultation_id} onChange={set('consultation_id')} placeholder='None' options={links.consultations.map(consultationOption)} />
          )}
          {links.programmes.length > 0 && (
            <Sel id='entry-programme' label='Treatment programme (optional)' value={form.programme_id} onChange={set('programme_id')} placeholder='None'
              options={links.programmes.map((p) => ({ value: p.id, label: p.title }))} />
          )}
        </div>
        <div style={note}>{['drp', 'intervention'].includes(kind) ? 'Saved with your name, and open until its outcome is recorded.' : 'Saved with your name. A saved record is not changed; add a note to correct or add to it.'}</div>
        <Alert>{error}</Alert>
      </div>
    </Modal>
  )
}

// The outcome of a drug-related problem or an intervention, once.
export function OutcomeModal({ show, entry, medications, onClose, onSaved }) {
  const [outcome, setOutcome] = useState('')
  const [detail, setDetail] = useState('')
  const { saving, error, setError, run } = useSave(onSaved, 'recording an outcome')
  useEffect(() => { if (show) { setOutcome(''); setDetail(''); setError('') } }, [show, setError])
  if (!entry) return null
  function save() {
    const found = outcome ? {} : { form: 'Choose the outcome.' }
    if (detail.trim().length > 2000) found.form = 'The detail is limited to 2,000 characters.'
    run(found, () => medications.close(entry.id, outcome, detail.trim()))
  }
  return (
    <Modal show={show} onClose={onClose} title={'Outcome: ' + ENTRY_LABEL[entry.kind]} preventBackdropClose footer={footer(onClose, save, saving, 'Save outcome')}>
      <div style={col}>
        <div style={{ fontSize: 13 }}>{entry.summary}</div>
        <Choice id='outcome' label='Outcome' options={OUTCOMES[entry.kind] || []} value={outcome} onChange={setOutcome} />
        <Textarea id='outcome-detail' label='Detail (optional)' rows={3} value={detail} onChange={setDetail} />
        <div style={note}>The outcome is recorded once, with your name.</div>
        <Alert>{error}</Alert>
      </div>
    </Modal>
  )
}

// An addendum or a correction (with its reason) beside a saved record.
export function EntryNoteModal({ show, entry, medications, onClose, onSaved }) {
  const [kind, setKind] = useState('addendum')
  const [body, setBody] = useState('')
  const [reason, setReason] = useState('')
  const [id, setId] = useState('')
  const { saving, error, setError, run } = useSave(onSaved, 'adding a note')
  useEffect(() => { if (show) { setKind('addendum'); setBody(''); setReason(''); setId(newUuid()); setError('') } }, [show, setError])
  if (!entry) return null
  function save() {
    const found = {}
    if (!body.trim()) found.form = 'Write the note.'
    else if (kind === 'correction' && !reason.trim()) found.form = 'Give the reason for the correction.'
    run(found, () => medications.addNote(id, entry.id, kind, body.trim(), reason.trim()))
  }
  return (
    <Modal show={show} onClose={onClose} title={'Add a note: ' + ENTRY_LABEL[entry.kind]} preventBackdropClose footer={footer(onClose, save, saving, 'Add note')}>
      <div style={col}>
        <Pills options={['Addendum', 'Correction']} value={kind === 'correction' ? 'Correction' : 'Addendum'} onChange={(l) => setKind(l === 'Correction' ? 'correction' : 'addendum')} />
        <Textarea id='med-note-body' label={kind === 'correction' ? 'Correction' : 'Addendum'} required rows={4} value={body} onChange={setBody} />
        {kind === 'correction' && <Textarea id='med-note-reason' label='Reason for the correction' required rows={2} value={reason} onChange={setReason} />}
        <Alert>{error}</Alert>
      </div>
    </Modal>
  )
}
