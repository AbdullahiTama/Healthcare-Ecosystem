import { useState } from 'react'
import { ArrowLeft, Calendar, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Input, Select, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState } from '../../../components/ui'
import { hospitalRepository } from '../repositories'
import { hospitalErrorMessage } from '../services'
import { instantFromLocal, shortTime } from '../services/radiology'
import { APPT_STATUS_LABEL, APPT_STATUS_TONE, APPT_ACTION_LABEL, APPT_EVENT_LABEL, VISIT_TYPES, COMM_PURPOSE_LABEL, COMM_STATUS_LABEL, COMM_STATUS_TONE,
  appointmentActions, appointmentBook, bookingProblem, dayOf, addDays } from '../services/continuity'
import { useLoad, sectionTitle, muted, grid } from '../nursing/shared'
import PatientPicker from './PatientPicker'

// Appointments at a hospital (carehub_20270219): the day's book and open online requests; booking (new, follow-up,
// again after a missed one); moving with a reason; cancelling with a reason; arrival; check-in, which opens the visit;
// missed. Each appointment shows its trail and the patient messages it caused.

const EMPTY_BOOKING = { clientId: '', patientName: '', startsAt: '', durationMinutes: '15', unitId: '', clinicianStaffId: '', visitType: 'outpatient', service: '' }

export default function AppointmentsPanel({ businessId, modules, repository = hospitalRepository, notify }) {
  const [day, setDay] = useState(dayOf(new Date().toISOString()))
  const [openId, setOpenId] = useState(null)
  const [booking, setBooking] = useState(null)
  const book = useLoad(() => repository.appointments({ businessId, from: day }), `${businessId}:${day}`, { label: 'Appointments', enabled: !!businessId })
  const refs = useLoad(async () => ({ units: await repository.visitUnits(businessId), clinicians: await repository.clinicians(businessId) }), businessId,
    { label: 'Appointments setup', enabled: !!businessId })
  const canBook = modules.includes('reception') || modules.includes('doctor')
  const groups = appointmentBook(book.data)

  if (openId) {
    return <AppointmentView id={openId} modules={modules} repository={repository} refs={refs.data} businessId={businessId} notify={notify}
      onBack={() => { setOpenId(null); book.reload() }} />
  }
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6 }}>
          <GhostBtn onClick={() => setDay(addDays(day, -1))} aria-label='Previous day'><ChevronLeft size={14} aria-hidden='true' /></GhostBtn>
          <Input id='appt-day' label='Day' type='date' value={day} onChange={(v) => v && setDay(v)} />
          <GhostBtn onClick={() => setDay(addDays(day, 1))} aria-label='Next day'><ChevronRight size={14} aria-hidden='true' /></GhostBtn>
          <GhostBtn onClick={book.reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
        </div>
        {canBook && !booking && <TealBtn onClick={() => setBooking({ ...EMPTY_BOOKING })}>Book an appointment</TealBtn>}
      </div>
      {booking && <BookingForm form={booking} setForm={setBooking} refs={refs} businessId={businessId} repository={repository}
        onDone={(a) => { setBooking(null); notify('Appointment booked.'); if (a?.date) setDay(a.date); book.reload() }} />}
      {book.status === 'loading' && <Loading />}
      {book.status === 'error' && <ErrorState message={book.error} onRetry={book.reload} />}
      {book.status === 'ready' && (
        <>
          {groups.requests.length > 0 && <ApptList title='Online requests to confirm' rows={groups.requests} onOpen={setOpenId} />}
          {groups.upcoming.length + groups.inClinic.length + groups.done.length === 0
            ? <Empty icon={<Calendar size={40} />} message='No appointments on this day.' />
            : (
              <>
                <ApptList title='Booked and arrived' rows={groups.upcoming} onOpen={setOpenId} />
                <ApptList title='Checked in' rows={groups.inClinic} onOpen={setOpenId} />
                <ApptList title='Completed, cancelled and missed' rows={groups.done} onOpen={setOpenId} />
              </>
            )}
        </>
      )}
    </div>
  )
}

function ApptList({ title, rows, onOpen }) {
  if (!rows.length) return null
  return (
    <section aria-label={title}>
      <h2 style={{ ...sectionTitle, margin: '4px 0 8px' }}>{title} ({rows.length})</h2>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
        {rows.map((a) => (
          <li key={a.id}>
            <Card style={{ padding: '12px 14px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <div>
                <div style={{ fontWeight: 800, color: theme.navy }}>{a.time || shortTime(a.starts_at) || 'Time to agree'} · {a.patient_name || 'Patient'}</div>
                <div style={muted}>{[a.clinician_name, a.unit_name, a.service].filter(Boolean).join(' · ')}{a.reschedule_count ? ` · moved ${a.reschedule_count}×` : ''}</div>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                {a.visit_type === 'follow_up' && <Pill label='Follow-up' type='purple' />}
                <Pill label={APPT_STATUS_LABEL[a.status] || a.status} type={APPT_STATUS_TONE[a.status] || 'gray'} />
                <TealBtn onClick={() => onOpen(a.id)} aria-label={`Open the appointment of ${a.patient_name || 'the patient'}`}>Open</TealBtn>
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  )
}

function SlotFields({ form, setForm, refs, idPrefix }) {
  const units = (refs.data?.units || []).map((u) => ({ value: u.id, label: u.name }))
  const clinicians = (refs.data?.clinicians || []).map((c) => ({ value: c.staff_id, label: c.full_name }))
  const set = (k) => (v) => setForm({ ...form, [k]: v })
  return (
    <div style={grid(180)}>
      <Input id={`${idPrefix}-when`} label='Date and time' type='datetime-local' value={form.startsAt} onChange={set('startsAt')} required />
      <Input id={`${idPrefix}-dur`} label='Minutes' type='number' value={form.durationMinutes} onChange={set('durationMinutes')} min='5' />
      <Select id={`${idPrefix}-clin`} label='Clinician' value={form.clinicianStaffId} onChange={set('clinicianStaffId')} options={clinicians} placeholder='Any clinician' />
      <Select id={`${idPrefix}-unit`} label='Department' value={form.unitId} onChange={set('unitId')} options={units} placeholder='No department' />
    </div>
  )
}

const slotDetails = (form) => ({
  starts_at: instantFromLocal(form.startsAt), duration_minutes: Number(form.durationMinutes || 15), unit_id: form.unitId || null,
  clinician_staff_id: form.clinicianStaffId || null,
})

function BookingForm({ form, setForm, refs, businessId, repository, onDone }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(e) {
    e.preventDefault()
    const problem = bookingProblem({ ...form, startsAt: form.startsAt })
    if (problem) { setError(problem); return }
    setBusy(true)
    setError('')
    try {
      const a = await repository.bookAppointment({ businessId, clientId: form.clientId, details: { ...slotDetails(form), visit_type: form.visitType,
        service: form.service || null, follow_up_id: form.followUpId || null, rebooked_from_id: form.rebookedFromId || null } })
      onDone(a)
    } catch (err) {
      console.error('[Appointments] booking failed', err)
      setError(hospitalErrorMessage(err, 'Could not book the appointment. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: 16 }}>
      <form onSubmit={submit} aria-label='Book an appointment' style={{ display: 'grid', gap: 10 }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>{form.rebookedFromId ? 'Book again' : 'Book an appointment'}</h2>
        {form.patientName
          ? <div style={{ fontSize: 13, color: theme.navy }}>Patient: <strong>{form.patientName}</strong></div>
          : <PatientPicker businessId={businessId} repository={repository} idPrefix='book-pt' onPick={(p) => setForm({ ...form, clientId: p?.clientId || '', pickedName: p?.name || '' })} />}
        {refs.status === 'error' && <ErrorState message={refs.error} onRetry={refs.reload} />}
        <SlotFields form={form} setForm={setForm} refs={refs} idPrefix='book' />
        <div style={grid(180)}>
          <Select id='book-type' label='Kind' value={form.visitType} onChange={(v) => setForm({ ...form, visitType: v })} options={VISIT_TYPES} placeholder='Outpatient' />
          <Input id='book-service' label='Service (shown to staff only)' value={form.service} onChange={(v) => setForm({ ...form, service: v })} />
        </div>
        <div style={muted}>The patient is told the hospital, date and time only, and only on channels they agreed to.</div>
        {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <TealBtn type='submit' disabled={busy}>{busy ? 'Booking…' : 'Book'}</TealBtn>
          <GhostBtn onClick={() => setForm(null)}>Cancel</GhostBtn>
        </div>
      </form>
    </Card>
  )
}

function AppointmentView({ id, modules, repository, refs, businessId, notify, onBack }) {
  const load = useLoad(() => repository.appointmentDetail(id), id, { label: 'Appointment' })
  const [mode, setMode] = useState(null)
  const [form, setForm] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [rebook, setRebook] = useState(null)
  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const a = load.data
  const actions = appointmentActions(a, { modules })

  async function run(fn, done) {
    setBusy(true)
    setError('')
    try {
      await fn()
      notify(done)
      setMode(null)
      setForm({})
      load.reload()
    } catch (err) {
      console.error('[Appointments] action failed', err)
      setError(hospitalErrorMessage(err, 'That did not work. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  function start(action) {
    setError('')
    if (action === 'arrive') return run(() => repository.markArrived(a.id), 'Marked arrived.')
    if (action === 'check_in') return run(() => repository.checkInAppointment({ appointmentId: a.id }), 'Checked in: the visit is open at triage.')
    if (action === 'missed') return run(() => repository.markMissed(a.id), 'Marked missed.')
    if (action === 'rebook') return setRebook({ ...EMPTY_BOOKING, clientId: a.client_id, patientName: a.patient_name, rebookedFromId: a.id,
      clinicianStaffId: a.clinician_staff_id || '', unitId: a.unit_id || '', visitType: a.visit_type || 'outpatient' })
    setMode(action)
    setForm({ startsAt: '', durationMinutes: String(a.duration_minutes || 15), unitId: a.unit_id || '', clinicianStaffId: a.clinician_staff_id || '', reason: '' })
  }
  const refsLoad = { status: 'ready', data: refs }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <GhostBtn onClick={onBack} style={{ justifySelf: 'start' }}><ArrowLeft size={13} aria-hidden='true' /> Appointments</GhostBtn>
      <Card style={{ padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 900, color: theme.navy, margin: 0 }}>{a.patient_name}</h2>
            <div style={muted}>{a.starts_at ? shortTime(a.starts_at) : 'Time to agree'} · {a.duration_minutes || 15} min · {[a.clinician_name, a.unit_name].filter(Boolean).join(' · ')}</div>
            {a.cancel_reason && <div style={{ fontSize: 13, color: theme.navy }}>Reason: {a.cancel_reason}</div>}
          </div>
          <Pill label={APPT_STATUS_LABEL[a.status] || a.status} type={APPT_STATUS_TONE[a.status] || 'gray'} />
        </div>
        {actions.length > 0 && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
            {actions.map((k) => (
              <GhostBtn key={k} onClick={() => start(k)} disabled={busy}>{APPT_ACTION_LABEL[k]}</GhostBtn>
            ))}
          </div>
        )}
        {(mode === 'move' || mode === 'confirm') && (
          <form style={{ display: 'grid', gap: 10, marginTop: 12 }} aria-label={mode === 'move' ? 'Move the appointment' : 'Confirm the request'}
            onSubmit={(e) => { e.preventDefault(); if (mode === 'move') run(() => repository.rescheduleAppointment({ appointmentId: a.id, details: slotDetails(form), reason: form.reason }), 'Appointment moved.'); else run(() => repository.confirmAppointment({ appointmentId: a.id, clientId: form.clientId || a.client_id, details: slotDetails(form) }), 'Request confirmed.') }}>
            {mode === 'confirm' && !a.client_id && <PatientPicker businessId={businessId} repository={repository} idPrefix='confirm-pt' label='Patient record' onPick={(p) => setForm({ ...form, clientId: p?.clientId || '' })} />}
            <SlotFields form={form} setForm={setForm} refs={refsLoad} idPrefix='move' />
            {mode === 'move' && <Input id='move-reason' label='Reason' value={form.reason} onChange={(v) => setForm({ ...form, reason: v })} required />}
            <div style={{ display: 'flex', gap: 8 }}>
              <TealBtn type='submit' disabled={busy}>{mode === 'move' ? 'Move' : 'Confirm'}</TealBtn>
              <GhostBtn onClick={() => setMode(null)}>Back</GhostBtn>
            </div>
          </form>
        )}
        {mode === 'cancel' && (
          <form style={{ display: 'grid', gap: 10, marginTop: 12 }} aria-label='Cancel the appointment'
            onSubmit={(e) => { e.preventDefault(); run(() => repository.cancelAppointment({ appointmentId: a.id, reason: form.reason }), 'Appointment cancelled.') }}>
            <Textarea id='cancel-reason' label='Why is it cancelled?' value={form.reason} onChange={(v) => setForm({ ...form, reason: v })} required />
            <div style={{ display: 'flex', gap: 8 }}>
              <TealBtn type='submit' disabled={busy}>Cancel the appointment</TealBtn>
              <GhostBtn onClick={() => setMode(null)}>Back</GhostBtn>
            </div>
          </form>
        )}
        {error && <div role='alert' style={{ color: theme.danger, fontSize: 13, marginTop: 8 }}>{error}</div>}
      </Card>
      {rebook && <BookingForm form={rebook} setForm={setRebook} refs={refsLoad} businessId={businessId} repository={repository}
        onDone={() => { setRebook(null); notify('Booked again.'); load.reload() }} />}
      <Card style={{ padding: 16 }}>
        <h3 style={{ ...sectionTitle, margin: '0 0 8px' }}>Trail</h3>
        <ol style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4, fontSize: 13, color: theme.navy }}>
          {(a.events || []).map((e, i) => (
            <li key={i}>{APPT_EVENT_LABEL[e.event] || e.event} · {shortTime(e.at)}{e.by_name ? ` · ${e.by_name}` : ''}
              {e.new_starts_at && e.old_starts_at && e.new_starts_at !== e.old_starts_at ? ` · to ${shortTime(e.new_starts_at)}` : ''}{e.note ? ` · ${e.note}` : ''}</li>
          ))}
        </ol>
      </Card>
      <Card style={{ padding: 16 }}>
        <h3 style={{ ...sectionTitle, margin: '0 0 8px' }}>Messages to the patient</h3>
        {(a.messages || []).length === 0 && <div style={muted}>None.</div>}
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
          {(a.messages || []).map((m) => (
            <li key={m.id} style={{ fontSize: 13, color: theme.navy }}>
              <Pill label={COMM_STATUS_LABEL[m.status] || m.status} type={COMM_STATUS_TONE[m.status] || 'gray'} /> {COMM_PURPOSE_LABEL[m.purpose] || m.purpose}
              <span style={muted}> · {shortTime(m.scheduled_for)}{m.status_reason ? ` · ${m.status_reason}` : ''}</span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  )
}
