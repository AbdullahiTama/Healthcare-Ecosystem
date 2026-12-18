import { useEffect, useState } from 'react'
import { theme } from '../../../styles/theme'
import { Modal, Inp, Sel, Textarea, TealBtn, GhostBtn, RedBtn, Toggle } from '../../../components/ui'
import { Pills } from '../../consultation/formParts'
import { newUuid } from '../../../lib/uuid'
import {
  FOLLOW_UP_INTERVALS, PROGRESS_OPTIONS, addInterval, daysBetween, formatDueDate, scheduleErrors, outcomeError, followUpErrorMessage,
} from '../services/followUps'
import { readingsFromEntry, emptyEntry, toDateTimeInput, dateTimeInputError } from '../services/vitals'
import { CONSULTATION_TYPE_LABEL } from '../services/consultationForm'
import VitalsEntry from './VitalsEntry'
import PatientSearch from './PatientSearch'

const { navy, gray500, gray600, border, danger } = theme
const READING_MEASURES = ['blood_pressure', 'blood_glucose', 'weight', 'pulse', 'temperature', 'oxygen_saturation']
const note = { fontSize: 12, color: gray500 }
const formatDay = (iso) => (iso ? formatDueDate({ due_date: iso }) : '')

// The due date (with the quick intervals counted from today) and an optional time.
export function DueFields({ value, onChange, errors = {}, today, idPrefix }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div role='group' aria-label='Quick intervals from today' style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {FOLLOW_UP_INTERVALS.map((i) => {
          const date = addInterval(today, i)
          const on = value.due_date === date
          return (
            <button key={i.key} type='button' aria-pressed={on} onClick={() => onChange({ ...value, due_date: date })}
              style={{ minHeight: 36, padding: '6px 10px', borderRadius: theme.radius.full, fontSize: 12, fontWeight: 700, cursor: 'pointer', border: `1px solid ${on ? theme.tealDeep : border}`, background: on ? theme.tealMist : 'white', color: on ? theme.tealDeep : gray600 }}>
              In {i.label}
            </button>
          )
        })}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
        <Inp id={idPrefix + '-date'} label='Due date' type='date' required value={value.due_date} min={today} onChange={(v) => onChange({ ...value, due_date: v })} error={errors.due_date} />
        <Inp id={idPrefix + '-time'} label='Time (optional)' type='time' value={value.due_time} onChange={(v) => onChange({ ...value, due_time: v })} error={errors.due_time} />
      </div>
    </div>
  )
}

const detailsOf = (f) => Object.fromEntries(Object.entries({
  due_date: f.due_date, due_time: f.due_time, reason: f.reason.trim(), condition: f.condition.trim(),
}).filter(([, v]) => v !== ''))

// Schedule a follow-up. patient: given (from a record) or chosen here. previous: the follow-up this one continues
// (its reason, condition and consultation carry over). preset: the fields a new follow-up starts with when it continues
// none (reason, condition, programme_id; the programme page sets its own). consultations: the repository that lists
// the patient's consultations, to link one; optional.
export function ScheduleFollowUpModal({ show, businessId, patient: given = null, previous = null, preset = null, today, followUps, patients, consultations, treatments = null, onClose, onSaved }) {
  const [patient, setPatient] = useState(given)
  const [form, setForm] = useState({ due_date: '', due_time: '', reason: '', condition: '', consultation_id: '', programme_id: '' })
  const [linkable, setLinkable] = useState([])
  const [programmes, setProgrammes] = useState([])
  const [id, setId] = useState('')
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!show) return
    setPatient(given)
    const from = previous || preset || {}
    setForm({ due_date: '', due_time: '', reason: from.reason || '', condition: from.condition || '', consultation_id: from.consultation_id || '', programme_id: from.programme_id || '' })
    setId(newUuid())
    setErrors({})
    setError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show])

  // The patient's completed consultations, newest first, to link one (optional: the list may fail to load).
  useEffect(() => {
    setLinkable([])
    if (!show || !patient?.id || !consultations || previous) return undefined
    let live = true
    consultations.getPatientConsultations(patient.id, businessId)
      .then((rows) => { if (live) setLinkable((rows || []).filter((r) => r.status === 'signed')) })
      .catch((e) => console.warn('Clinical Care: consultations to link failed to load:', e?.message))
    return () => { live = false }
  }, [show, patient?.id, businessId, consultations, previous])

  // The patient's active treatment programmes, to make the follow-up part of one (optional, as above).
  useEffect(() => {
    setProgrammes([])
    if (!show || !patient?.id || !treatments || previous) return undefined
    let live = true
    treatments.listForPatient(patient.id, businessId)
      .then((rows) => { if (live) setProgrammes((rows || []).filter((p) => p.status === 'active')) })
      .catch((e) => console.warn('Clinical Care: treatment programmes to link failed to load:', e?.message))
    return () => { live = false }
  }, [show, patient?.id, businessId, treatments, previous])

  async function save() {
    const found = scheduleErrors(form, today)
    setErrors(found)
    setError('')
    if (Object.keys(found).length) return
    setSaving(true)
    try {
      const details = { ...detailsOf(form), ...(form.consultation_id ? { consultation_id: form.consultation_id } : {}), ...(form.programme_id ? { programme_id: form.programme_id } : {}), ...(previous ? { previous_follow_up_id: previous.id } : {}) }
      onSaved(await followUps.schedule(id, patient.id, details))
    } catch (e) {
      console.error('Clinical Care: scheduling a follow-up failed:', e?.message)
      setError(followUpErrorMessage(e))
    }
    setSaving(false)
  }

  return (
    <Modal show={show} onClose={onClose} title={patient ? 'Schedule a follow-up: ' + patient.full_name : 'Schedule a follow-up'} wide preventBackdropClose
      footer={patient ? (
        <>
          <GhostBtn onClick={onClose} disabled={saving} style={{ flex: 1 }}>Cancel</GhostBtn>
          <TealBtn onClick={save} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving…' : 'Schedule'}</TealBtn>
        </>
      ) : null}>
      {!patient ? (
        <PatientSearch businessId={businessId} patients={patients} actionLabel='Schedule a follow-up for' autoFocus onSelect={setPatient} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {previous && <div style={note}>Continues the follow-up of {formatDay(previous.due_date)}.</div>}
          <DueFields value={form} onChange={setForm} errors={errors} today={today} idPrefix='schedule-fu' />
          <Inp id='schedule-fu-reason' label='Reason' required value={form.reason} onChange={(v) => setForm((f) => ({ ...f, reason: v }))} error={errors.reason}
            placeholder='e.g. recheck blood pressure after starting amlodipine' />
          <Inp id='schedule-fu-condition' label='Condition (optional)' value={form.condition} onChange={(v) => setForm((f) => ({ ...f, condition: v }))} error={errors.condition}
            placeholder='e.g. hypertension' />
          {linkable.length > 0 && (
            <Sel id='schedule-fu-consultation' label='Linked consultation (optional)' value={form.consultation_id} onChange={(v) => setForm((f) => ({ ...f, consultation_id: v }))}
              placeholder='None' options={linkable.map((r) => ({
                value: r.id,
                label: [r.consultation_date, (r.data?.type_of_consultation?.selected || []).map((k) => CONSULTATION_TYPE_LABEL[k]).filter(Boolean).join(', '), r.data?.assessment?.problem].filter(Boolean).join(' · ').slice(0, 90),
              }))} />
          )}
          {programmes.length > 0 && (
            <Sel id='schedule-fu-programme' label='Part of a treatment programme (optional)' value={form.programme_id} onChange={(v) => setForm((f) => ({ ...f, programme_id: v }))}
              placeholder='None' options={programmes.map((p) => ({ value: p.id, label: p.title + (p.condition ? ' · ' + p.condition : '') }))} />
          )}
          {!given && <GhostBtn onClick={() => setPatient(null)} disabled={saving}>Choose another patient</GhostBtn>}
          <div style={note}>Saved with your name. It shows under Upcoming until it is due, then under Overdue until attendance is recorded.</div>
          {error && <div role='alert' style={{ fontSize: 13, color: danger }}>{error}</div>}
        </div>
      )}
    </Modal>
  )
}

// Record the outcome: attended (findings, progress, outcome, readings taken) or did not attend; optionally the next
// follow-up, all in one step. A missed follow-up can still be recorded as attended (the patient came late).
export function OutcomeModal({ followUp: fu, today, followUps, onClose, onSaved }) {
  const show = !!fu
  const canMiss = !!fu && fu.status === 'scheduled' && daysBetween(today, fu.due_date) <= 0
  const [kind, setKind] = useState('attended')
  const [form, setForm] = useState({ attended_at: '', findings: '', progress: '', outcome: '', note: '' })
  const [withReadings, setWithReadings] = useState(false)
  const [entry, setEntry] = useState(emptyEntry)
  const [withNext, setWithNext] = useState(false)
  const [next, setNext] = useState({ due_date: '', due_time: '', reason: '', condition: '' })
  const [ids, setIds] = useState({ session: '', next: '' })
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!fu) return
    setKind('attended')
    setForm({ attended_at: toDateTimeInput(new Date()), findings: '', progress: '', outcome: '', note: '' })
    setWithReadings(false)
    setEntry(emptyEntry())
    setWithNext(false)
    setNext({ due_date: '', due_time: '', reason: fu.reason || '', condition: fu.condition || '' })
    setIds({ session: newUuid(), next: newUuid() })
    setAttempted(false)
    setError('')
  }, [fu])

  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const { readings, errors: readingErrors } = readingsFromEntry(entry, READING_MEASURES)
  const nextErrors = attempted && withNext ? scheduleErrors(next, today) : {}
  const earliest = fu ? new Date(new Date(fu.created_at).getTime() - 86400000) : undefined
  const timeError = attempted && kind === 'attended'
    ? dateTimeInputError(form.attended_at, { earliest, earliestMessage: 'The attendance time must be after the follow-up was scheduled.' })
    : null

  async function save() {
    setAttempted(true)
    setError('')
    const details = kind === 'attended'
      ? { attended_at: form.attended_at ? new Date(form.attended_at).toISOString() : '', findings: form.findings.trim(), progress: form.progress, outcome: form.outcome.trim() }
      : { note: form.note.trim() }
    const problem = outcomeError(kind, details)
      || (kind === 'attended' ? dateTimeInputError(form.attended_at, { earliest, earliestMessage: 'The attendance time must be after the follow-up was scheduled.' }) : null)
      || (kind === 'attended' && withReadings && Object.keys(readingErrors).length ? 'Correct the readings marked below.' : null)
      || (withNext && Object.keys(scheduleErrors(next, today)).length ? 'Complete the next follow-up, or turn it off.' : null)
      || (kind === 'missed' && details.note.length > 500 ? 'The note is limited to 500 characters.' : null)
    if (problem) { setError(problem); return }
    setSaving(true)
    try {
      const result = await followUps.recordOutcome(fu.id, kind, details, {
        sessionId: ids.session,
        readings: kind === 'attended' && withReadings ? readings : null,
        next: withNext ? { id: ids.next, ...detailsOf(next) } : null,
      })
      onSaved(result, kind)
    } catch (e) {
      console.error('Clinical Care: recording a follow-up outcome failed:', e?.message)
      setError(followUpErrorMessage(e))
    }
    setSaving(false)
  }

  const missedAlready = fu?.status === 'missed'
  return (
    <Modal show={show} onClose={onClose} title={'Record the outcome: ' + (fu?.client?.full_name || '')} wide preventBackdropClose
      footer={
        <>
          <GhostBtn onClick={onClose} disabled={saving} style={{ flex: 1 }}>Cancel</GhostBtn>
          <TealBtn onClick={save} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving…' : 'Save outcome'}</TealBtn>
        </>
      }>
      {fu && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: navy }}>Due {formatDueDate(fu)} · {fu.reason}</div>
          {missedAlready ? (
            <div style={note}>Recorded as missed. Record it as attended if the patient came later.</div>
          ) : (
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: gray600, marginBottom: 6 }}>Did the patient attend?</div>
              <Pills options={canMiss ? ['Attended', 'Did not attend'] : ['Attended']} value={kind === 'attended' ? 'Attended' : 'Did not attend'}
                onChange={(v) => { if (v === 'Attended') setKind('attended'); else if (v === 'Did not attend') setKind('missed') }} />
              {!canMiss && <div style={{ ...note, marginTop: 6 }}>It can be recorded as missed from its due date.</div>}
            </div>
          )}
          {kind === 'attended' ? (
            <>
              <Inp id='outcome-attended-at' label='Attended at' type='datetime-local' required value={form.attended_at} onChange={set('attended_at')}
                max={toDateTimeInput(new Date())} error={timeError || undefined} />
              <Textarea id='outcome-findings' label='Clinical findings' value={form.findings} onChange={set('findings')} rows={3} placeholder='e.g. BP 138/86, adherent, no side effects' />
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: gray600, marginBottom: 6 }}>Progress</div>
                <Pills options={PROGRESS_OPTIONS.map((p) => p.label)} value={PROGRESS_OPTIONS.find((p) => p.key === form.progress)?.label || ''}
                  onChange={(label) => set('progress')(PROGRESS_OPTIONS.find((p) => p.label === label)?.key || '')} />
              </div>
              <Textarea id='outcome-outcome' label='Outcome' value={form.outcome} onChange={set('outcome')} rows={2} placeholder='e.g. continue current dose; review in 3 months' />
              <div style={note}>Record the findings, the outcome, or both.</div>
              <Toggle label='Readings taken at this visit' desc='Added to the vital-signs history and trends.' value={withReadings} onChange={setWithReadings} />
              {withReadings && <VitalsEntry entry={entry} onField={(k, v) => setEntry((e) => ({ ...e, [k]: v }))} measures={READING_MEASURES} errors={readingErrors} revealAll={attempted} idPrefix='outcome-vitals' />}
            </>
          ) : (
            <Textarea id='outcome-note' label='Note (optional)' value={form.note} onChange={set('note')} rows={2} placeholder='e.g. phoned twice, no answer' />
          )}
          <Toggle label='Schedule the next follow-up' desc='Linked to this one, so long-term care stays in one chain.' value={withNext} onChange={setWithNext} />
          {withNext && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingLeft: 12, borderLeft: `3px solid ${theme.tealMist}` }}>
              <DueFields value={next} onChange={setNext} errors={nextErrors} today={today} idPrefix='next-fu' />
              <Inp id='next-fu-reason' label='Reason' required value={next.reason} onChange={(v) => setNext((n) => ({ ...n, reason: v }))} error={nextErrors.reason} />
              <Inp id='next-fu-condition' label='Condition (optional)' value={next.condition} onChange={(v) => setNext((n) => ({ ...n, condition: v }))} error={nextErrors.condition} />
            </div>
          )}
          <div style={note}>Saved with your name and the time. An attended follow-up cannot be changed afterwards.</div>
          {error && <div role='alert' style={{ fontSize: 13, color: danger }}>{error}</div>}
        </div>
      )}
    </Modal>
  )
}

export function RescheduleModal({ followUp: fu, today, followUps, onClose, onSaved }) {
  const [value, setValue] = useState({ due_date: '', due_time: '' })
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!fu) return
    setValue({ due_date: fu.due_date, due_time: fu.due_time ? String(fu.due_time).slice(0, 5) : '' })
    setErrors({})
    setError('')
  }, [fu])

  async function save() {
    const found = scheduleErrors({ ...value, reason: fu.reason }, today)
    setErrors(found)
    setError('')
    if (Object.keys(found).length) return
    if (value.due_date === fu.due_date && value.due_time === (fu.due_time ? String(fu.due_time).slice(0, 5) : '')) { setError('Choose a different date or time.'); return }
    setSaving(true)
    try {
      onSaved(await followUps.reschedule(fu.id, value.due_date, value.due_time))
    } catch (e) {
      console.error('Clinical Care: rescheduling a follow-up failed:', e?.message)
      setError(followUpErrorMessage(e))
    }
    setSaving(false)
  }

  return (
    <Modal show={!!fu} onClose={onClose} title={'Reschedule: ' + (fu?.client?.full_name || '')} preventBackdropClose
      footer={
        <>
          <GhostBtn onClick={onClose} disabled={saving} style={{ flex: 1 }}>Cancel</GhostBtn>
          <TealBtn onClick={save} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving…' : 'Reschedule'}</TealBtn>
        </>
      }>
      {fu && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: navy }}>Now due {formatDueDate(fu)} · {fu.reason}</div>
          <DueFields value={value} onChange={setValue} errors={errors} today={today} idPrefix='reschedule-fu' />
          <div style={note}>The move is counted and recorded in the audit trail.</div>
          {error && <div role='alert' style={{ fontSize: 13, color: danger }}>{error}</div>}
        </div>
      )}
    </Modal>
  )
}

export function CancelFollowUpModal({ followUp: fu, followUps, onClose, onSaved }) {
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { setReason(''); setError('') }, [fu])

  async function save() {
    const problem = outcomeError('cancelled', { note: reason }) || (reason.trim().length > 500 ? 'Up to 500 characters.' : null)
    if (problem) { setError(problem); return }
    setSaving(true)
    setError('')
    try {
      onSaved(await followUps.cancel(fu.id, reason.trim()))
    } catch (e) {
      console.error('Clinical Care: cancelling a follow-up failed:', e?.message)
      setError(followUpErrorMessage(e))
    }
    setSaving(false)
  }

  return (
    <Modal show={!!fu} onClose={onClose} title={'Cancel the follow-up: ' + (fu?.client?.full_name || '')} preventBackdropClose
      footer={
        <>
          <GhostBtn onClick={onClose} disabled={saving} style={{ flex: 1 }}>Keep it</GhostBtn>
          <RedBtn onClick={save} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving…' : 'Cancel the follow-up'}</RedBtn>
        </>
      }>
      {fu && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: navy }}>Due {formatDueDate(fu)} · {fu.reason}</div>
          <div style={{ fontSize: 12.5, color: gray600, lineHeight: 1.6 }}>A cancelled follow-up stays in the record with the reason and your name. It cannot be reopened; schedule a new one if needed.</div>
          <Textarea id='cancel-fu-reason' label='Reason' required value={reason} onChange={setReason} rows={2} placeholder='e.g. patient moved away; referred to hospital care' />
          {error && <div role='alert' style={{ fontSize: 13, color: danger }}>{error}</div>}
        </div>
      )}
    </Modal>
  )
}
