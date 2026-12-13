import { useEffect, useMemo, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Modal, Inp, Sel, Textarea, TealBtn, GhostBtn, RedBtn, Toggle } from '../../../components/ui'
import { Pills } from '../../consultation/formParts'
import SignaturePad from '../../consultation/SignaturePad'
import { newUuid } from '../../../lib/uuid'
import { toDateTimeInput } from '../services/vitals'
import { CONSULTATION_TYPE_LABEL } from '../services/consultationForm'
import {
  INTERVAL_PRESETS, KIND_LABEL, LIMITS, RECORDABLE_STATUSES, SESSION_STATUS_LABEL, addDays, attendingOptions, canMarkNotDone,
  extendDetails, extendErrors, formatDay, formatSlot, modifyDetails, modifyErrors, planSlots, programmeDetails, programmeErrors,
  programmeSummary, scheduleLabel, sessionDetails, sessionErrors, sessionsUntil, treatmentErrorMessage,
} from '../services/treatments'
import PatientSearch from './PatientSearch'

const { navy, gray500, gray600, border, danger } = theme
const note = { fontSize: 12, color: gray500 }
const label = { fontSize: 12, fontWeight: 700, color: gray600, marginBottom: 6 }
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }
const hhmm = (t) => (t ? String(t).slice(0, 5) : '')
const Alert = ({ children }) => (children ? <div role='alert' style={{ fontSize: 13, color: danger }}>{children}</div> : null)
const footer = (onClose, save, saving, text, Danger = false) => (
  <>
    <GhostBtn onClick={onClose} disabled={saving} style={{ flex: 1 }}>Cancel</GhostBtn>
    {Danger
      ? <RedBtn onClick={save} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving…' : text}</RedBtn>
      : <TealBtn onClick={save} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving…' : text}</TealBtn>}
  </>
)

// The session times of a day: one input per time, with add and remove.
export function TimesField({ value, onChange, max, error, idPrefix }) {
  const times = value.length ? value : ['']
  const set = (i, v) => onChange(times.map((t, j) => (j === i ? v : t)))
  return (
    <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
      <legend style={label}>{max === 1 ? 'Usual time (optional)' : 'Times of the day (optional)'}</legend>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        {times.map((t, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'flex-end', gap: 4 }}>
            <Inp id={`${idPrefix}-time-${i}`} label={max === 1 ? 'Time' : `Time ${i + 1}`} type='time' value={t} onChange={(v) => set(i, v)} />
            {times.length > 1 && (
              <GhostBtn onClick={() => onChange(times.filter((_, j) => j !== i))} aria-label={`Remove time ${i + 1}`}><X size={14} aria-hidden='true' /></GhostBtn>
            )}
          </div>
        ))}
        {times.length < max && (
          <GhostBtn onClick={() => onChange([...times, ''])}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Plus size={13} aria-hidden='true' /> Add a time</span></GhostBtn>
        )}
      </div>
      {error && <div role='alert' style={{ fontSize: 12, color: danger, marginTop: 4 }}>{error}</div>}
    </fieldset>
  )
}

// How often: the presets, or any number of days.
function IntervalField({ value, onChange, error, idPrefix }) {
  const preset = INTERVAL_PRESETS.find((p) => String(p.days) === String(value))
  return (
    <div>
      <div style={label}>How often</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <Pills options={INTERVAL_PRESETS.map((p) => p.label)} value={preset?.label || ''}
          onChange={(l) => { const p = INTERVAL_PRESETS.find((x) => x.label === l); if (p) onChange(String(p.days)) }} />
        <Inp id={idPrefix + '-interval'} label='Every … days' type='number' min={1} value={value} onChange={onChange} error={error} style={{ maxWidth: 140 }} />
      </div>
    </div>
  )
}

const EMPTY_PROGRAMME = {
  kind: 'treatment', title: '', medication: '', dose: '', route: '', schedule: 'interval', interval_days: '1', times: [''],
  start_date: '', duration: 'sessions', total_sessions: '', end_date: '', instructions: '', prescriber: '', condition: '', consultation_id: '',
}

// Start a programme. patient: given (from a record) or chosen here. consultations: lists the patient's completed
// consultations to link one (optional).
export function StartProgrammeModal({ show, businessId, patient: given = null, today, treatments, patients, consultations, onClose, onSaved }) {
  const [patient, setPatient] = useState(given)
  const [form, setForm] = useState(EMPTY_PROGRAMME)
  const [linkable, setLinkable] = useState([])
  const [id, setId] = useState('')
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!show) return
    setPatient(given)
    setForm({ ...EMPTY_PROGRAMME, start_date: today })
    setId(newUuid())
    setErrors({})
    setError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show])

  useEffect(() => {
    setLinkable([])
    if (!show || !patient?.id || !consultations) return undefined
    let live = true
    consultations.getPatientConsultations(patient.id, businessId)
      .then((rows) => { if (live) setLinkable((rows || []).filter((r) => r.status === 'signed')) })
      .catch((e) => console.warn('Clinical Care: consultations to link failed to load:', e?.message))
    return () => { live = false }
  }, [show, patient?.id, businessId, consultations])

  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const manual = form.schedule === 'manual'
  // What the schedule will be, before saving: the first sessions and the expected end.
  const preview = useMemo(() => {
    if (manual || Object.keys(programmeErrors(form, today)).some((k) => ['interval_days', 'times', 'start_date', 'end_date', 'total_sessions'].includes(k))) return null
    const interval = Number(form.interval_days)
    const times = form.times.filter(Boolean)
    const total = form.duration === 'ongoing' ? null : form.duration === 'end_date' ? sessionsUntil(form.start_date, interval, times, form.end_date) : Number(form.total_sessions)
    const first = planSlots(form.start_date, interval, times, Math.min(total ?? 3, 3))
    const last = total ? planSlots(form.start_date, interval, times, total).pop() : null
    return { total, first, last }
  }, [form, manual, today])

  async function save() {
    const found = programmeErrors(form, today)
    setErrors(found)
    setError('')
    if (Object.keys(found).length) { setError('Correct the fields marked below.'); return }
    setSaving(true)
    try {
      onSaved(await treatments.create(id, patient.id, programmeDetails(form)))
    } catch (e) {
      console.error('Clinical Care: starting a treatment programme failed:', e?.message)
      setError(treatmentErrorMessage(e))
    }
    setSaving(false)
  }

  return (
    <Modal show={show} onClose={onClose} title={patient ? 'Start a programme: ' + patient.full_name : 'Start a treatment or procedure programme'} wide preventBackdropClose
      footer={patient ? footer(onClose, save, saving, 'Start programme') : null}>
      {!patient ? (
        <PatientSearch businessId={businessId} patients={patients} actionLabel='Start a programme for' autoFocus onSelect={setPatient} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <div style={label}>Type</div>
            <Pills options={Object.values(KIND_LABEL)} value={KIND_LABEL[form.kind]}
              onChange={(l) => { const k = Object.keys(KIND_LABEL).find((x) => KIND_LABEL[x] === l); if (k) set('kind')(k) }} />
          </div>
          <Inp id='start-tx-title' label='Treatment or procedure' required value={form.title} onChange={set('title')} error={errors.title}
            placeholder='e.g. Ceftriaxone injection; wound dressing; nebulisation' />
          <div style={grid}>
            <Inp id='start-tx-medication' label='Medication (optional)' value={form.medication} onChange={set('medication')} error={errors.medication} />
            <Inp id='start-tx-dose' label='Prescribed dose (optional)' value={form.dose} onChange={set('dose')} error={errors.dose} placeholder='e.g. 1 g' />
            <Inp id='start-tx-route' label='Route (optional)' value={form.route} onChange={set('route')} error={errors.route} placeholder='e.g. IM, IV, oral, topical' />
          </div>
          <div>
            <div style={label}>Schedule</div>
            <Pills options={['Every set number of days', 'Arranged one session at a time']} value={manual ? 'Arranged one session at a time' : 'Every set number of days'}
              onChange={(l) => { if (l) setForm((f) => ({ ...f, schedule: l.startsWith('Every') ? 'interval' : 'manual', times: f.times.slice(0, l.startsWith('Every') ? LIMITS.timesPerDay : 1), duration: f.duration === 'end_date' && !l.startsWith('Every') ? 'sessions' : f.duration })) }} />
          </div>
          {!manual && <IntervalField value={form.interval_days} onChange={set('interval_days')} error={errors.interval_days} idPrefix='start-tx' />}
          <TimesField value={form.times} onChange={set('times')} max={manual ? 1 : LIMITS.timesPerDay} error={errors.times} idPrefix='start-tx' />
          <Inp id='start-tx-start' label={manual ? 'First session' : 'Start date'} type='date' required value={form.start_date} onChange={set('start_date')} error={errors.start_date} />
          <div>
            <div style={label}>Duration</div>
            <Pills options={manual ? ['Number of sessions', 'Ongoing'] : ['Number of sessions', 'Until a date', 'Ongoing']}
              value={{ sessions: 'Number of sessions', end_date: 'Until a date', ongoing: 'Ongoing' }[form.duration]}
              onChange={(l) => { if (l) set('duration')({ 'Number of sessions': 'sessions', 'Until a date': 'end_date', Ongoing: 'ongoing' }[l]) }} />
          </div>
          {form.duration === 'sessions' && <Inp id='start-tx-total' label='Total prescribed sessions' type='number' min={1} required value={form.total_sessions} onChange={set('total_sessions')} error={errors.total_sessions} style={{ maxWidth: 220 }} />}
          {form.duration === 'end_date' && <Inp id='start-tx-end' label='Expected end date' type='date' required value={form.end_date} min={form.start_date} onChange={set('end_date')} error={errors.end_date} style={{ maxWidth: 220 }} />}
          {form.duration === 'ongoing' && <div style={note}>No set end: the next session is always planned until the programme is completed or discontinued.</div>}
          {preview && (
            <div role='status' style={{ fontSize: 12.5, color: navy, background: theme.tealMist, borderRadius: theme.radius.md, padding: '8px 12px' }}>
              {preview.total ? <strong>{preview.total} session{preview.total === 1 ? '' : 's'}</strong> : <strong>Ongoing</strong>}
              {' · first '}{preview.first.map(formatSlot).join('; ')}{preview.last ? ` · last ${formatSlot(preview.last)}` : ''}
            </div>
          )}
          <Textarea id='start-tx-instructions' label='Treatment instructions (optional)' value={form.instructions} onChange={set('instructions')} rows={3} error={errors.instructions} />
          <div style={grid}>
            <Inp id='start-tx-prescriber' label='Prescribed by (optional)' value={form.prescriber} onChange={set('prescriber')} error={errors.prescriber} />
            <Inp id='start-tx-condition' label='Condition (optional)' value={form.condition} onChange={set('condition')} error={errors.condition} />
          </div>
          {linkable.length > 0 && (
            <Sel id='start-tx-consultation' label='Linked consultation (optional)' value={form.consultation_id} onChange={set('consultation_id')} placeholder='None'
              options={linkable.map((r) => ({
                value: r.id,
                label: [r.consultation_date, (r.data?.type_of_consultation?.selected || []).map((k) => CONSULTATION_TYPE_LABEL[k]).filter(Boolean).join(', '), r.data?.assessment?.problem].filter(Boolean).join(' · ').slice(0, 90),
              }))} />
          )}
          {!given && <GhostBtn onClick={() => setPatient(null)} disabled={saving}>Choose another patient</GhostBtn>}
          <div style={note}>Saved with your name. Each session is then recorded as the patient attends, with the staff member who attended.</div>
          <Alert>{error}</Alert>
        </div>
      )}
    </Modal>
  )
}

const BLANK_SESSION = {
  confirmed_performed: false, performed_at: '', treatment_performed: '', attending: '', designation: '', medication: '', prescribed_dose: '',
  dose_administered: '', route: '', site: '', signature: '', instructions_given: '', observations: '', patient_response: '', notes: '',
  adverse_reaction: false, adverse_reaction_details: '', reason: '', new_date: '', new_time: '',
}

// Record a session: what was done and by whom (Completed), or why not (Missed, Delayed, Withheld, Cancelled), with a
// make-up session where it applies. staff: the business's active staff; ownerName: the business's owner; me: the
// signed-in staff id, or 'owner' (the default attending choice, which staff change when someone else attended).
export function RecordSessionModal({ target, today, treatments, staff = [], ownerName = '', me = '', onClose, onSaved }) {
  const s = target?.session
  const p = target?.programme
  const [status, setStatus] = useState('completed')
  const [form, setForm] = useState(BLANK_SESSION)
  const [extra, setExtra] = useState(false)
  const [makeUp, setMakeUp] = useState(false)
  const [replacementId, setReplacementId] = useState('')
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const options = useMemo(() => attendingOptions(staff, ownerName), [staff, ownerName])

  useEffect(() => {
    if (!s) return
    const mine = options.find((o) => o.value === me)
    setStatus(target.status || 'completed')
    setForm({ ...BLANK_SESSION, performed_at: toDateTimeInput(new Date()), treatment_performed: p.title, medication: p.medication || '',
      prescribed_dose: p.dose || '', dose_administered: p.dose || '', route: p.route || '', attending: mine ? mine.value : '', designation: mine?.designation || '' })
    setExtra(false)
    setMakeUp(false)
    setReplacementId(newUuid())
    setErrors({})
    setError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s])

  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const chooseAttending = (v) => setForm((f) => ({ ...f, attending: v, designation: options.find((o) => o.value === v)?.designation || '' }))
  const notDoneAllowed = s ? canMarkNotDone(s, today) : false
  const statuses = RECORDABLE_STATUSES.filter((x) => notDoneAllowed || !['missed', 'withheld'].includes(x.key))
  const needsNewDate = status === 'delayed' || (makeUp && (status === 'missed' || status === 'withheld'))

  async function save() {
    const f = { ...form, new_date: needsNewDate ? form.new_date : '', new_time: needsNewDate ? form.new_time : '', replacement_id: replacementId }
    const found = sessionErrors(status, f, { today })
    setErrors(found)
    setError('')
    if (Object.keys(found).length) { setError(found.confirmed_performed || 'Correct the fields marked below.'); return }
    setSaving(true)
    try {
      onSaved(await treatments.recordSession(s.id, status, sessionDetails(status, f)), status)
    } catch (e) {
      console.error('Clinical Care: recording a treatment session failed:', e?.message)
      setError(treatmentErrorMessage(e))
    }
    setSaving(false)
  }

  return (
    <Modal show={!!s} onClose={onClose} title={'Record the session: ' + (p?.client?.full_name || p?.title || '')} wide preventBackdropClose
      footer={footer(onClose, save, saving, status === 'completed' ? 'Record as completed' : 'Record as ' + SESSION_STATUS_LABEL[status].toLowerCase())}>
      {s && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: navy }}><strong>{p.title}</strong> · session {s.sequence} · planned {formatSlot(s)}</div>
          {p.instructions && <div style={{ ...note, whiteSpace: 'pre-wrap' }}>Instructions: {p.instructions}</div>}
          <div>
            <div style={label}>What happened</div>
            <Pills options={statuses.map((x) => x.label)} value={SESSION_STATUS_LABEL[status]}
              onChange={(l) => { const x = statuses.find((y) => y.label === l); if (x) setStatus(x.key) }} />
            {!notDoneAllowed && <div style={{ ...note, marginTop: 6 }}>Missed and withheld can be recorded from the planned date. Delay or cancel a later session.</div>}
          </div>
          {status === 'completed' ? (
            <>
              <div style={grid}>
                <Inp id='tx-session-at' label='Date and time performed' type='datetime-local' required value={form.performed_at} onChange={set('performed_at')}
                  max={toDateTimeInput(new Date())} error={errors.performed_at} />
                <Inp id='tx-session-treatment' label='Treatment or procedure performed' required value={form.treatment_performed} onChange={set('treatment_performed')} error={errors.treatment_performed} />
              </div>
              <div style={grid}>
                <Sel id='tx-session-attending' label='Attended by (staff member who performed it)' required value={form.attending} onChange={chooseAttending}
                  placeholder='Choose the staff member' options={options.map((o) => ({ value: o.value, label: o.label }))} error={errors.attending} />
                <Inp id='tx-session-designation' label='Designation' value={form.designation} onChange={set('designation')} error={errors.designation} placeholder='e.g. Nurse, Pharmacist' />
              </div>
              {options.length === 0 && <div style={note}>No active staff are listed. Add staff in Staff, or record the owner's name in Settings.</div>}
              <div style={grid}>
                <Inp id='tx-session-medication' label='Medication' value={form.medication} onChange={set('medication')} error={errors.medication} />
                <Inp id='tx-session-prescribed' label='Prescribed dose' value={form.prescribed_dose} onChange={set('prescribed_dose')} error={errors.prescribed_dose} />
                <Inp id='tx-session-given' label='Dose given' value={form.dose_administered} onChange={set('dose_administered')} error={errors.dose_administered} />
                <Inp id='tx-session-route' label='Route' value={form.route} onChange={set('route')} error={errors.route} />
                <Inp id='tx-session-site' label='Site' value={form.site} onChange={set('site')} error={errors.site} placeholder='e.g. left deltoid' />
              </div>
              <Toggle label='Adverse reaction' desc='Describe it below. Report serious reactions in Pharmacovigilance (ADR).' value={form.adverse_reaction} onChange={set('adverse_reaction')} />
              {form.adverse_reaction && <Textarea id='tx-session-adverse' label='Adverse reaction' required value={form.adverse_reaction_details} onChange={set('adverse_reaction_details')} rows={2} error={errors.adverse_reaction_details} />}
              <Toggle label='Instructions, observations, response and signature' desc='Optional.' value={extra} onChange={setExtra} />
              {extra && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingLeft: 12, borderLeft: `3px solid ${theme.tealMist}` }}>
                  <Textarea id='tx-session-instructions' label='Instructions given to the patient' value={form.instructions_given} onChange={set('instructions_given')} rows={2} error={errors.instructions_given} />
                  <Textarea id='tx-session-observations' label='Observations' value={form.observations} onChange={set('observations')} rows={2} error={errors.observations} />
                  <Textarea id='tx-session-response' label='Patient response and progress' value={form.patient_response} onChange={set('patient_response')} rows={2} error={errors.patient_response} />
                  <Textarea id='tx-session-notes' label='Clinical notes' value={form.notes} onChange={set('notes')} rows={2} error={errors.notes} />
                  <SignaturePad label='Staff signature' value={form.signature} onChange={set('signature')} />
                </div>
              )}
              <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${errors.confirmed_performed ? danger : border}`, cursor: 'pointer', fontSize: 13, color: navy }}>
                <input type='checkbox' checked={form.confirmed_performed} onChange={(e) => set('confirmed_performed')(e.target.checked)}
                  aria-invalid={!!errors.confirmed_performed} style={{ width: 18, height: 18, marginTop: 1, flexShrink: 0 }} />
                <span>I confirm this treatment or procedure was actually performed on the patient.</span>
              </label>
            </>
          ) : (
            <>
              <Textarea id='tx-session-reason' label={status === 'cancelled' ? 'Why it is cancelled' : `Why it was ${SESSION_STATUS_LABEL[status].toLowerCase()}`} required
                value={form.reason} onChange={set('reason')} rows={2} error={errors.reason}
                placeholder={status === 'withheld' ? 'e.g. BP 90/60, dose withheld on clinical judgement' : status === 'delayed' ? 'e.g. stock arriving tomorrow' : 'e.g. patient did not come'} />
              {(status === 'missed' || status === 'withheld') && (
                <Toggle label='Plan a make-up session' desc='Otherwise the session counts as not yet planned and can be planned later.' value={makeUp} onChange={setMakeUp} />
              )}
              {needsNewDate && (
                <div style={grid}>
                  <Inp id='tx-session-new-date' label={status === 'delayed' ? 'Delayed to' : 'Make-up date'} type='date' required min={today} value={form.new_date} onChange={set('new_date')} error={errors.new_date} />
                  <Inp id='tx-session-new-time' label='Time (optional)' type='time' value={form.new_time} onChange={set('new_time')} error={errors.new_time} />
                </div>
              )}
              {status === 'withheld' && options.length > 0 && (
                <Sel id='tx-session-decided' label='Decided by (optional)' value={form.attending} onChange={chooseAttending} placeholder='Not recorded'
                  options={options.map((o) => ({ value: o.value, label: o.label }))} />
              )}
              <Textarea id='tx-session-other-notes' label='Notes (optional)' value={form.notes} onChange={set('notes')} rows={2} error={errors.notes} />
            </>
          )}
          <div style={note}>Saved with your name and the time. A recorded session cannot be changed; add a note to it if something needs adding or correcting.</div>
          <Alert>{error}</Alert>
        </div>
      )}
    </Modal>
  )
}

// Plan one more session (programmes arranged one at a time, or a session not yet planned).
export function ScheduleSessionModal({ programme: p, today, treatments, onClose, onSaved }) {
  const [form, setForm] = useState({ date: '', time: '' })
  const [id, setId] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!p) return
    setForm({ date: today, time: p.schedule === 'manual' ? hhmm(p.times?.[0]) : '' })
    setId(newUuid())
    setError('')
  }, [p, today])

  async function save() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date) || formatDay(form.date) === '') { setError('Choose the date.'); return }
    if (form.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(form.time)) { setError('Use HH:MM for the time.'); return }
    setSaving(true)
    setError('')
    try {
      onSaved(await treatments.scheduleSession(id, p.id, form.date, form.time))
    } catch (e) {
      console.error('Clinical Care: planning a treatment session failed:', e?.message)
      setError(treatmentErrorMessage(e))
    }
    setSaving(false)
  }

  const sum = p ? programmeSummary(p, today) : null
  return (
    <Modal show={!!p} onClose={onClose} title={'Plan a session: ' + (p?.title || '')} preventBackdropClose footer={footer(onClose, save, saving, 'Plan session')}>
      {p && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: navy }}>{scheduleLabel(p)}{sum.total !== null ? ` · ${sum.notPlanned} of ${sum.remaining} remaining not yet planned` : ''}</div>
          <div style={grid}>
            <Inp id='tx-plan-date' label='Date' type='date' required value={form.date} onChange={(v) => setForm((f) => ({ ...f, date: v }))} />
            <Inp id='tx-plan-time' label='Time (optional)' type='time' value={form.time} onChange={(v) => setForm((f) => ({ ...f, time: v }))} />
          </div>
          <Alert>{error}</Alert>
        </div>
      )}
    </Modal>
  )
}

const ACTION_TEXT = {
  modify: { title: 'Modify the programme', button: 'Save changes' },
  extend: { title: 'Extend the programme', button: 'Extend' },
  discontinue: { title: 'Discontinue the programme', button: 'Discontinue', danger: true },
  complete: { title: 'Record completion', button: 'Record completion' },
}

// Modify, extend, discontinue or record completion. Every change keeps what it was, the reason and who made it.
export function ChangeProgrammeModal({ target, today, treatments, onClose, onSaved }) {
  const p = target?.programme
  const action = target?.action
  const [form, setForm] = useState({})
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!p) return
    setForm({ kind: p.kind, title: p.title, medication: p.medication || '', dose: p.dose || '', route: p.route || '', instructions: p.instructions || '',
      prescriber: p.prescriber || '', condition: p.condition || '', interval_days: String(p.interval_days || ''), times: (p.times || []).map(hhmm),
      from_date: addDays(today, 1), mode: 'sessions', add_sessions: '', end_date: '', reason: '' })
    setErrors({})
    setError('')
  }, [p, action, today])

  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const sum = p ? programmeSummary(p, today) : null
  const scheduleChanging = p && action === 'modify' && modifyDetails(p, form).from_date !== undefined

  async function save() {
    const found = action === 'modify' ? modifyErrors(p, form, today) : action === 'extend' ? extendErrors(p, form)
      : (!String(form.reason || '').trim() ? { reason: action === 'complete' ? 'Record the outcome.' : 'Give the reason.' } : {})
    setErrors(found)
    setError('')
    if (Object.keys(found).length) { setError(found.form || 'Correct the fields marked below.'); return }
    setSaving(true)
    try {
      const details = action === 'modify' ? modifyDetails(p, form) : action === 'extend' ? extendDetails(form) : {}
      onSaved(await treatments.change(p.id, p.revision, action, details, form.reason.trim()), action)
    } catch (e) {
      console.error(`Clinical Care: ${action} of a treatment programme failed:`, e?.message)
      setError(treatmentErrorMessage(e))
    }
    setSaving(false)
  }

  const text = ACTION_TEXT[action] || ACTION_TEXT.modify
  return (
    <Modal show={!!p} onClose={onClose} title={text.title + ': ' + (p?.title || '')} wide={action === 'modify'} preventBackdropClose
      footer={footer(onClose, save, saving, text.button, text.danger)}>
      {p && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: navy }}>
            {scheduleLabel(p)} · {sum.completed} completed{sum.total !== null ? ` of ${sum.total}` : ''} · {sum.scheduled} planned
          </div>
          {action === 'modify' && (
            <>
              <Inp id='tx-mod-title' label='Treatment or procedure' required value={form.title} onChange={set('title')} error={errors.title} />
              <div style={grid}>
                <Inp id='tx-mod-medication' label='Medication' value={form.medication} onChange={set('medication')} error={errors.medication} />
                <Inp id='tx-mod-dose' label='Prescribed dose' value={form.dose} onChange={set('dose')} error={errors.dose} />
                <Inp id='tx-mod-route' label='Route' value={form.route} onChange={set('route')} error={errors.route} />
              </div>
              <Textarea id='tx-mod-instructions' label='Treatment instructions' value={form.instructions} onChange={set('instructions')} rows={3} error={errors.instructions} />
              <div style={grid}>
                <Inp id='tx-mod-prescriber' label='Prescribed by' value={form.prescriber} onChange={set('prescriber')} error={errors.prescriber} />
                <Inp id='tx-mod-condition' label='Condition' value={form.condition} onChange={set('condition')} error={errors.condition} />
              </div>
              {p.schedule === 'interval' && (
                <>
                  <IntervalField value={form.interval_days} onChange={set('interval_days')} error={errors.interval_days} idPrefix='tx-mod' />
                  <TimesField value={form.times} onChange={set('times')} max={LIMITS.timesPerDay} error={errors.times} idPrefix='tx-mod' />
                  {scheduleChanging && (
                    <>
                      <Inp id='tx-mod-from' label='New schedule starts' type='date' required min={today} value={form.from_date} onChange={set('from_date')} error={errors.from_date} style={{ maxWidth: 220 }} />
                      <div role='status' style={{ ...note, color: navy }}>The {sum.scheduled} planned session{sum.scheduled === 1 ? '' : 's'} will be cancelled as "Replaced by a programme change" and {sum.total === null ? 'the next one' : `the ${Math.max(sum.total - sum.completed, 0)} remaining`} planned on the new schedule. Recorded sessions are kept as they are.</div>
                    </>
                  )}
                </>
              )}
            </>
          )}
          {action === 'extend' && (
            <>
              <Pills options={p.schedule === 'interval' ? ['Add sessions', 'Until a later date', 'Make it ongoing'] : ['Add sessions', 'Make it ongoing']}
                value={{ sessions: 'Add sessions', end_date: 'Until a later date', ongoing: 'Make it ongoing' }[form.mode]}
                onChange={(l) => { if (l) set('mode')({ 'Add sessions': 'sessions', 'Until a later date': 'end_date', 'Make it ongoing': 'ongoing' }[l]) }} />
              {form.mode === 'sessions' && <Inp id='tx-ext-add' label='Sessions to add' type='number' min={1} required value={form.add_sessions} onChange={set('add_sessions')} error={errors.add_sessions} style={{ maxWidth: 220 }} />}
              {form.mode === 'end_date' && <Inp id='tx-ext-end' label='New end date' type='date' required min={p.expected_end_date || today} value={form.end_date} onChange={set('end_date')} error={errors.end_date} style={{ maxWidth: 220 }} />}
              {form.mode === 'ongoing' && <div style={note}>The programme will have no set end; the next session is always planned until it is completed or discontinued.</div>}
            </>
          )}
          {action === 'discontinue' && <div style={{ fontSize: 12.5, color: gray600, lineHeight: 1.6 }}>The {sum.scheduled} planned session{sum.scheduled === 1 ? '' : 's'} will be cancelled. Recorded sessions stay in the record. A discontinued programme cannot be reopened; start a new one if needed.</div>}
          {action === 'complete' && sum.scheduled > 0 && <div style={{ fontSize: 12.5, color: gray600, lineHeight: 1.6 }}>{sum.scheduled} session{sum.scheduled === 1 ? ' is' : 's are'} still planned and will be cancelled.</div>}
          <Textarea id='tx-change-reason' label={action === 'complete' ? 'Outcome' : action === 'discontinue' ? 'Why it is discontinued' : 'Reason for the change'} required
            value={form.reason || ''} onChange={set('reason')} rows={2} error={errors.reason}
            placeholder={action === 'complete' ? 'e.g. course completed, wound healed' : action === 'discontinue' ? 'e.g. allergic reaction; referred to hospital' : 'e.g. dose adjusted by the prescriber'} />
          <div style={note}>Saved with your name; the programme's history keeps what it was before.</div>
          <Alert>{error}</Alert>
        </div>
      )}
    </Modal>
  )
}

// Add a note beside a recorded session: an addendum, or a correction with the reason.
export function SessionNoteModal({ target, treatments, onClose, onSaved }) {
  const s = target?.session
  const [kind, setKind] = useState('addendum')
  const [text, setText] = useState('')
  const [reason, setReason] = useState('')
  const [id, setId] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => { if (s) { setKind('addendum'); setText(''); setReason(''); setId(newUuid()); setError('') } }, [s])

  async function save() {
    if (!text.trim()) { setError('Write the note.'); return }
    if (text.trim().length > 4000) { setError('The note is limited to 4,000 characters.'); return }
    if (kind === 'correction' && !reason.trim()) { setError('Give the reason for the correction.'); return }
    setSaving(true)
    setError('')
    try {
      onSaved(await treatments.addNote(id, s.id, kind, text.trim(), reason.trim()))
    } catch (e) {
      console.error('Clinical Care: adding a session note failed:', e?.message)
      setError(treatmentErrorMessage(e))
    }
    setSaving(false)
  }

  return (
    <Modal show={!!s} onClose={onClose} title={'Add a note to session ' + (s?.sequence || '')} preventBackdropClose footer={footer(onClose, save, saving, 'Add note')}>
      {s && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: navy }}>{SESSION_STATUS_LABEL[s.status]} · {formatSlot(s)}</div>
          <Pills options={['Addendum', 'Correction']} value={kind === 'addendum' ? 'Addendum' : 'Correction'} onChange={(l) => { if (l) setKind(l === 'Addendum' ? 'addendum' : 'correction') }} />
          <Textarea id='tx-note-text' label='Note' required value={text} onChange={setText} rows={3} />
          {kind === 'correction' && <Inp id='tx-note-reason' label='Reason for the correction' required value={reason} onChange={setReason} />}
          <div style={note}>The session record is kept as it was; the note is shown beside it with your name and the time.</div>
          <Alert>{error}</Alert>
        </div>
      )}
    </Modal>
  )
}

// The forms, as one piece the Treatments tab and the patient record open. modal: { kind, programme, session, action }.
export function TreatmentModals({ modal, brand, today, treatments, patients, consultations, staff, me, patient = null, onClose, onDone }) {
  const kind = modal?.kind
  return (
    <>
      <StartProgrammeModal show={kind === 'start'} businessId={brand?.id} patient={patient} today={today} treatments={treatments} patients={patients}
        consultations={consultations} onClose={onClose}
        onSaved={(row) => onDone(row?.replayed ? 'That programme was already started.' : `Programme started: ${row?.sessions?.length || 0} session${row?.sessions?.length === 1 ? '' : 's'} planned.`, row)} />
      <RecordSessionModal target={kind === 'record' ? modal : null} today={today} treatments={treatments} staff={staff} ownerName={brand?.owner_name || ''} me={me}
        onClose={onClose} onSaved={(row, status) => onDone(row?.replayed ? 'That session was already recorded.' : `Session recorded as ${SESSION_STATUS_LABEL[status].toLowerCase()}.`, row?.programme)} />
      <ScheduleSessionModal programme={kind === 'schedule' ? modal.programme : null} today={today} treatments={treatments} onClose={onClose}
        onSaved={(row) => onDone('Session planned for ' + formatSlot(row.session) + '.', row?.programme)} />
      <ChangeProgrammeModal target={kind === 'change' ? modal : null} today={today} treatments={treatments} onClose={onClose}
        onSaved={(row, action) => onDone({ modify: 'Programme updated.', extend: 'Programme extended.', discontinue: 'Programme discontinued.', complete: 'Programme recorded as completed.' }[action], row)} />
      <SessionNoteModal target={kind === 'note' ? modal : null} treatments={treatments} onClose={onClose} onSaved={() => onDone('Note added.')} />
    </>
  )
}
