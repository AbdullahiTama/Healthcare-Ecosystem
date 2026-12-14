import { useEffect, useState } from 'react'
import { theme } from '../../../styles/theme'
import { Modal, Inp, Sel, Textarea, TealBtn, GhostBtn, RedBtn } from '../../../components/ui'
import { Chips, Pills } from '../../consultation/formParts'
import { newUuid } from '../../../lib/uuid'
import { emptyEntry, readingsFromEntry } from '../services/vitals'
import { ENTRY_LABEL } from '../services/medications'
import { formatDay } from '../services/treatments'
import {
  ADHERENCE_RATINGS, CONDITIONS, CONTROLS, EMPTY_CONDITION, EMPTY_REVIEW, INTERVALS, STATUSES, STATUS_LABEL, TARGETS, TARGET_FIELDS,
  addDays, chronicErrorMessage, conditionByKey, conditionDetails, conditionErrors, conditionName, defaultNextReview, effectiveEntry,
  intervalLabel, planDetails, planErrors, planToForm, reviewDetails, reviewErrors, startEntry, statusErrors, targetsText,
} from '../services/chronic'
import VitalsEntry from './VitalsEntry'

const { navy, gray500, gray600, danger } = theme
const note = { fontSize: 12, color: gray500 }
const label = { fontSize: 12, fontWeight: 700, color: gray600, marginBottom: 6 }
const legend = { fontSize: 13, fontWeight: 800, color: navy, padding: 0, marginBottom: 8 }
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }
const col = { display: 'flex', flexDirection: 'column', gap: 14 }
const set0 = { border: 'none', margin: 0, padding: 0, minWidth: 0 }
const Alert = ({ children }) => (children ? <div role='alert' style={{ fontSize: 13, color: danger }}>{children}</div> : null)
const footer = (onClose, save, saving, text, red = false) => (
  <>
    <GhostBtn onClick={onClose} disabled={saving} style={{ flex: 1 }}>Cancel</GhostBtn>
    {red
      ? <RedBtn onClick={save} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving…' : text}</RedBtn>
      : <TealBtn onClick={save} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving…' : text}</TealBtn>}
  </>
)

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
      setError(chronicErrorMessage(e))
    }
    setSaving(false)
  }
  return { saving, error, setError, run }
}

// The readings of a visit (the condition's usual measures), saved as the patient's vital signs.
function Readings({ condition, entry, setEntry, errors, attempted, idPrefix }) {
  return (
    <fieldset style={set0}>
      <legend style={legend}>Readings taken now (optional)</legend>
      <VitalsEntry entry={entry} onField={(k, v) => setEntry((e) => ({ ...e, [k]: v }))} measures={conditionByKey(condition).readings}
        errors={errors} revealAll={attempted} idPrefix={idPrefix} />
      <div style={{ ...note, marginTop: 6 }}>Saved with the patient’s vital signs, so they appear in the trends.</div>
    </fieldset>
  )
}

// The plan's fields, shared by recording a condition and changing its plan.
function PlanFields({ condition, form, set, errors, today, idPrefix }) {
  const preset = INTERVALS.some((i) => String(i.days) === String(form.review_interval_days))
  return (
    <>
      <fieldset style={set0}>
        <legend style={legend}>Targets</legend>
        <div style={grid}>
          {TARGET_FIELDS(condition).map((k) => (
            <Inp key={k} id={`${idPrefix}-${k}`} label={`${TARGETS[k].label} (${TARGETS[k].unit})`} value={form[k]} onChange={set(k)} error={errors[k]}
              inputMode={TARGETS[k].whole ? 'numeric' : 'decimal'} autoComplete='off' />
          ))}
        </div>
        <div style={{ marginTop: 10 }}>
          <Inp id={`${idPrefix}-other-target`} label='Other target (optional)' value={form.other_target} onChange={set('other_target')} error={errors.other_target}
            placeholder='e.g. no night-time symptoms; walk 30 minutes a day' />
        </div>
      </fieldset>
      <Textarea id={`${idPrefix}-monitoring`} label='What is monitored' rows={2} value={form.monitoring} onChange={set('monitoring')} error={errors.monitoring}
        placeholder='e.g. blood pressure at every visit; kidney function yearly' />
      <Textarea id={`${idPrefix}-goals`} label='The patient’s goals' rows={2} value={form.goals} onChange={set('goals')} error={errors.goals} />
      <fieldset style={set0}>
        <legend style={legend}>Reviews</legend>
        <div style={grid}>
          <Sel id={`${idPrefix}-interval`} label='How often' required value={preset ? String(form.review_interval_days) : 'custom'}
            onChange={(v) => set('review_interval_days')(v === 'custom' ? '' : v)} error={preset ? errors.review_interval_days : undefined}
            options={[...INTERVALS.map((i) => ({ value: String(i.days), label: i.label })), { value: 'custom', label: 'Another interval' }]} />
          {!preset && (
            <Inp id={`${idPrefix}-interval-days`} label='Every (days)' required inputMode='numeric' value={form.review_interval_days}
              onChange={set('review_interval_days')} error={errors.review_interval_days} placeholder='7 to 365' />
          )}
          <Inp id={`${idPrefix}-next`} label='Next review' type='date' min={today} max={addDays(today, 366)} value={form.next_review_date}
            onChange={set('next_review_date')} error={errors.next_review_date} />
        </div>
      </fieldset>
    </>
  )
}

// Record a chronic condition: what it is, the diagnosis and baseline, the plan, and readings taken now.
// conditions: the patient's existing records (an open one of the same condition is refused here, as in the database).
export function ConditionModal({ show, patient, conditions = [], today, chronic, onClose, onSaved }) {
  const [form, setForm] = useState(EMPTY_CONDITION)
  const [entry, setEntry] = useState(emptyEntry)
  const [ids, setIds] = useState({ id: '', session: '' })
  const [errors, setErrors] = useState({})
  const [attempted, setAttempted] = useState(false)
  const { saving, error, setError, run } = useSave(onSaved, 'recording a chronic condition')
  useEffect(() => {
    if (!show) return
    setForm(EMPTY_CONDITION)
    setEntry(emptyEntry())
    setIds({ id: newUuid(), session: newUuid() })
    setErrors({})
    setAttempted(false)
    setError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show])
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const choose = (key) => { set('condition')(key); setEntry(startEntry(key, emptyEntry())) }
  const def = form.condition ? conditionByKey(form.condition) : null
  const { readings, errors: readingErrors } = readingsFromEntry(effectiveEntry(entry), def?.readings || [])
  function save() {
    setAttempted(true)
    const found = conditionErrors(form, today, conditions)
    setErrors(found)
    if (Object.keys(readingErrors).length) found.form = found.form || 'Correct the readings marked below.'
    run(found, () => chronic.record(ids.id, patient.id, conditionDetails(form, readings, ids.session)))
  }
  return (
    <Modal show={show} onClose={onClose} title={'Add a chronic condition: ' + (patient?.full_name || '')} wide preventBackdropClose footer={footer(onClose, save, saving, 'Add condition')}>
      <div style={col}>
        <div style={grid}>
          <Sel id='chronic-condition' label='Condition' required value={form.condition} onChange={choose} placeholder='Choose…' error={errors.condition}
            options={CONDITIONS.map((c) => ({ value: c.key, label: c.label }))} />
          {form.condition && (
            <Inp id='chronic-label' label={form.condition === 'other' ? 'Name of the condition' : 'Type or detail (optional)'} required={form.condition === 'other'}
              value={form.condition_label} onChange={set('condition_label')} error={errors.condition_label}
              placeholder={form.condition === 'other' ? 'e.g. Gout' : form.condition === 'diabetes' ? 'e.g. Type 2' : ''} />
          )}
        </div>
        {def && (
          <>
            <fieldset style={set0}>
              <legend style={legend}>Diagnosis and baseline</legend>
              <div style={grid}>
                <Inp id='chronic-diagnosed' label='Diagnosed on' type='date' max={today} value={form.diagnosed_date} onChange={set('diagnosed_date')} error={errors.diagnosed_date} />
                <Inp id='chronic-diagnosed-by' label='Diagnosed by' value={form.diagnosed_by} onChange={set('diagnosed_by')} error={errors.diagnosed_by}
                  placeholder='e.g. Dr Okafor, General Hospital' />
              </div>
              <div style={{ marginTop: 10 }}>
                <Textarea id='chronic-baseline' label='Baseline (how the patient is now)' rows={3} value={form.baseline_notes} onChange={set('baseline_notes')}
                  error={errors.baseline_notes} placeholder='Symptoms, treatment so far, complications, risk factors' />
              </div>
            </fieldset>
            <Readings condition={form.condition} entry={entry} setEntry={setEntry} errors={readingErrors} attempted={attempted} idPrefix='chronic-baseline' />
            <PlanFields condition={form.condition} form={form} set={set} errors={errors} today={today} idPrefix='chronic-plan' />
            <div style={note}>Saved with your name. The condition is added to the patient’s medical conditions. The baseline is kept as recorded; the plan can be changed later, and every change is kept.</div>
          </>
        )}
        <Alert>{error}</Alert>
      </div>
    </Modal>
  )
}

// Change the plan (targets, monitoring, interval, next review, goals, diagnosis details) with the reason.
export function PlanModal({ show, condition: c, today, chronic, onClose, onSaved }) {
  const [form, setForm] = useState({})
  const [errors, setErrors] = useState({})
  const { saving, error, setError, run } = useSave(onSaved, 'changing a care plan')
  useEffect(() => {
    if (!show || !c) return
    setForm(planToForm(c))
    setErrors({})
    setError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show])
  if (!c) return null
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  function save() {
    const found = planErrors(c, form, today)
    setErrors(found)
    run(found, () => chronic.change(c.id, c.revision, 'plan', planDetails(c, form), form.reason.trim()))
  }
  return (
    <Modal show={show} onClose={onClose} title={'Change the plan: ' + conditionName(c)} wide preventBackdropClose footer={footer(onClose, save, saving, 'Save change')}>
      <div style={col}>
        <div style={note}>Now: {targetsText(c.targets) || 'no targets'} · {intervalLabel(c.review_interval_days).toLowerCase()} · next review {formatDay(c.next_review_date)}</div>
        <div style={grid}>
          <Inp id='plan-label' label={c.condition === 'other' ? 'Name of the condition' : 'Type or detail'} required={c.condition === 'other'}
            value={form.condition_label || ''} onChange={set('condition_label')} error={errors.condition_label} />
          <Inp id='plan-diagnosed' label='Diagnosed on' type='date' max={today} value={form.diagnosed_date || ''} onChange={set('diagnosed_date')} error={errors.diagnosed_date} />
          <Inp id='plan-diagnosed-by' label='Diagnosed by' value={form.diagnosed_by || ''} onChange={set('diagnosed_by')} error={errors.diagnosed_by} />
        </div>
        <PlanFields condition={c.condition} form={form} set={set} errors={errors} today={today} idPrefix='plan' />
        <Textarea id='plan-reason' label='Reason for the change' required rows={2} value={form.reason || ''} onChange={set('reason')} error={errors.reason} />
        <div style={note}>Kept with your name, what it was and what it became.</div>
        <Alert>{error}</Alert>
      </div>
    </Modal>
  )
}

// Active, in remission or resolved, with the reason. A resolved condition takes no reviews or plan changes until it
// is made active again.
export function StatusModal({ show, condition: c, chronic, onClose, onSaved }) {
  const [form, setForm] = useState({ status: '', reason: '' })
  const [errors, setErrors] = useState({})
  const { saving, error, setError, run } = useSave(onSaved, 'changing a condition’s status')
  useEffect(() => { if (show) { setForm({ status: '', reason: '' }); setErrors({}); setError('') } }, [show, setError])
  if (!c) return null
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  function save() {
    const found = statusErrors(c, form)
    setErrors(found)
    run(found, () => chronic.change(c.id, c.revision, 'status', { status: form.status }, form.reason.trim()))
  }
  return (
    <Modal show={show} onClose={onClose} title={'Change the status: ' + conditionName(c)} preventBackdropClose
      footer={footer(onClose, save, saving, 'Save status', form.status === 'resolved')}>
      <div style={col}>
        <div style={note}>Now: {STATUS_LABEL[c.status]}</div>
        <Sel id='status-new' label='New status' required value={form.status} onChange={set('status')} placeholder='Choose…' error={errors.status}
          options={STATUSES.filter((s) => s.key !== c.status).map((s) => ({ value: s.key, label: s.label }))} />
        {form.status === 'resolved' && <div style={note}>A resolved condition takes no reviews. It stays in the record, and can be made active again.</div>}
        <Textarea id='status-reason' label='Reason' required rows={2} value={form.reason} onChange={set('reason')} error={errors.reason} />
        <Alert>{error}</Alert>
      </div>
    </Modal>
  )
}

// A review: readings, control, adherence, symptoms, lifestyle, education and counselling, interventions (with the
// patient's medication records), referral, outcome and the next review.
// entries: the patient's clinical medication records, offered as links.
export function ReviewModal({ show, condition: c, patient, entries = [], today, chronic, onClose, onSaved }) {
  const [form, setForm] = useState(EMPTY_REVIEW)
  const [entry, setEntry] = useState(emptyEntry)
  const [ids, setIds] = useState({ id: '', session: '' })
  const [errors, setErrors] = useState({})
  const [attempted, setAttempted] = useState(false)
  const { saving, error, setError, run } = useSave(onSaved, 'recording a chronic care review')
  useEffect(() => {
    if (!show || !c) return
    setForm({ ...EMPTY_REVIEW, review_date: today })
    setEntry(startEntry(c.condition, emptyEntry()))
    setIds({ id: newUuid(), session: newUuid() })
    setErrors({})
    setAttempted(false)
    setError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show])
  if (!c) return null
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const { readings, errors: readingErrors } = readingsFromEntry(effectiveEntry(entry), conditionByKey(c.condition).readings)
  const date = form.review_date || today
  const usualNext = defaultNextReview(c, date)
  const recent = entries.slice(0, 30)
  const entryText = (e) => `${ENTRY_LABEL[e.kind]}, ${formatDay(e.entry_date)}: ${String(e.summary || '').slice(0, 50)}`
  function save() {
    setAttempted(true)
    const found = reviewErrors(c, form, today)
    setErrors(found)
    if (Object.keys(readingErrors).length) found.form = found.form || 'Correct the readings marked below.'
    run(found, () => chronic.review(ids.id, c.id, reviewDetails(form, readings, ids.session)))
  }
  return (
    <Modal show={show} onClose={onClose} title={`Review ${conditionName(c)}: ${patient?.full_name || ''}`} wide preventBackdropClose footer={footer(onClose, save, saving, 'Save review')}>
      <div style={col}>
        <div style={note}>Plan: {targetsText(c.targets) || 'no targets'}{c.goals ? ' · Goals: ' + c.goals : ''}</div>
        <Inp id='review-date' label='Review date' type='date' required max={today} min={addDays(today, -366)} value={form.review_date} onChange={set('review_date')} error={errors.review_date} />
        <Readings condition={c.condition} entry={entry} setEntry={setEntry} errors={readingErrors} attempted={attempted} idPrefix='review' />
        <fieldset style={set0}>
          <legend style={legend}>Assessment</legend>
          <div style={grid}>
            <Sel id='review-control' label='Control' required value={form.control} onChange={set('control')} placeholder='Choose…' error={errors.control}
              options={CONTROLS.map((x) => ({ value: x.key, label: x.label }))} />
          </div>
          <div style={{ marginTop: 10 }}>
            <div style={label}>Medication adherence</div>
            <Pills options={ADHERENCE_RATINGS} value={form.adherence} onChange={set('adherence')} />
          </div>
          <div style={{ ...grid, marginTop: 10 }}>
            <Textarea id='review-symptoms' label='Symptoms and complications' rows={2} value={form.symptoms} onChange={set('symptoms')} error={errors.symptoms} />
            <Textarea id='review-lifestyle' label='Lifestyle (diet, activity, smoking, alcohol)' rows={2} value={form.lifestyle} onChange={set('lifestyle')} error={errors.lifestyle} />
          </div>
        </fieldset>
        <fieldset style={set0}>
          <legend style={legend}>Care given</legend>
          <div style={grid}>
            <Textarea id='review-education' label='Education and counselling' rows={2} value={form.education} onChange={set('education')} error={errors.education} />
            <Textarea id='review-interventions' label='Pharmacist interventions' rows={2} value={form.interventions} onChange={set('interventions')} error={errors.interventions} />
          </div>
          {recent.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <div style={label}>Linked medication records (optional)</div>
              <Chips options={recent.map(entryText)} selected={recent.filter((e) => form.medication_entry_ids.includes(e.id)).map(entryText)}
                onToggle={(text) => {
                  const e = recent[recent.map(entryText).indexOf(text)]
                  if (e) set('medication_entry_ids')(form.medication_entry_ids.includes(e.id) ? form.medication_entry_ids.filter((x) => x !== e.id) : [...form.medication_entry_ids, e.id])
                }} />
            </div>
          )}
          <div style={{ ...grid, marginTop: 10 }}>
            <Inp id='review-referral-to' label='Referred to (optional)' value={form.referral_to} onChange={set('referral_to')} error={errors.referral_to} placeholder='e.g. Dr Okafor, General Hospital' />
            <Inp id='review-referral-reason' label='Reason for the referral' value={form.referral_reason} onChange={set('referral_reason')} error={errors.referral_reason} />
          </div>
        </fieldset>
        <Textarea id='review-outcome' label='Outcome' rows={2} value={form.outcome} onChange={set('outcome')} error={errors.outcome} placeholder='e.g. improving; targets agreed; dose change advised' />
        <Inp id='review-next' label={`Next review (usually ${formatDay(usualNext)})`} type='date' min={today} max={addDays(today, 366)} value={form.next_review_date}
          onChange={set('next_review_date')} error={errors.next_review_date} />
        <div style={note}>Saved with your name. A saved review is not changed; add a note to correct or add to it.</div>
        <Alert>{error}</Alert>
      </div>
    </Modal>
  )
}

export function ReviewNoteModal({ show, review, chronic, onClose, onSaved }) {
  const [kind, setKind] = useState('addendum')
  const [body, setBody] = useState('')
  const [reason, setReason] = useState('')
  const [id, setId] = useState('')
  const { saving, error, setError, run } = useSave(onSaved, 'adding a note')
  useEffect(() => { if (show) { setKind('addendum'); setBody(''); setReason(''); setId(newUuid()); setError('') } }, [show, setError])
  if (!review) return null
  function save() {
    const found = {}
    if (!body.trim()) found.form = 'Write the note.'
    else if (body.trim().length > 4000) found.form = 'The note is limited to 4,000 characters.'
    else if (kind === 'correction' && !reason.trim()) found.form = 'Give the reason for the correction.'
    run(found, () => chronic.addNote(id, review.id, kind, body.trim(), reason.trim()))
  }
  return (
    <Modal show={show} onClose={onClose} title={'Add a note: review of ' + formatDay(review.review_date)} preventBackdropClose footer={footer(onClose, save, saving, 'Add note')}>
      <div style={col}>
        <Pills options={['Addendum', 'Correction']} value={kind === 'correction' ? 'Correction' : 'Addendum'} onChange={(l) => setKind(l === 'Correction' ? 'correction' : 'addendum')} />
        <Textarea id='chronic-note-body' label={kind === 'correction' ? 'Correction' : 'Addendum'} required rows={4} value={body} onChange={setBody} />
        {kind === 'correction' && <Textarea id='chronic-note-reason' label='Reason for the correction' required rows={2} value={reason} onChange={setReason} />}
        <Alert>{error}</Alert>
      </div>
    </Modal>
  )
}
