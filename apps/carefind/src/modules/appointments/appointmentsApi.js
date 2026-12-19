import { supabase } from '../../config/supabaseClient'

// The patient's Appointments screen (CODE_AUDIT A149): the server calls and the rules the screen shows.
// Status and payment always come from the server; nothing here decides a booking's state, it only words it.

// Mirrors cancel-appointment.js: a patient may cancel a pending or confirmed booking 24 hours or more ahead.
export const PATIENT_CANCEL_HOURS = 24
const OPEN_STATUSES = new Set(['pending', 'confirmed'])

async function bearer() {
  const { data } = await supabase.auth.getSession()
  const token = data?.session?.access_token
  if (!token) {
    const err = new Error('Sign in to see your appointments.')
    err.code = 'not-signed-in'
    throw err
  }
  return { Authorization: `Bearer ${token}` }
}

async function readJson(res) {
  return res.json().catch(() => ({}))
}

export async function fetchMyAppointments() {
  const res = await fetch('/api/my-appointments', { headers: await bearer() })
  const body = await readJson(res)
  if (!res.ok) throw new Error(body.error || 'Could not load your appointments.')
  return Array.isArray(body.appointments) ? body.appointments : []
}

// The appointment id is the patient's capability on cancel-appointment; it reaches this screen only through the
// signed-in my-appointments read. The session goes along too, for when the server checks it.
export async function cancelMyAppointment(appointmentId) {
  const res = await fetch('/api/cancel-appointment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await bearer()) },
    body: JSON.stringify({ appointment_id: appointmentId, cancelled_by: 'patient', reason: 'Cancelled by patient' }),
  })
  const body = await readJson(res)
  if (!res.ok) throw new Error(body.error || 'Could not cancel this appointment.')
  return body
}

// When the appointment starts, as a Date, or null when the row has no usable date.
export function appointmentStart(a) {
  if (a?.starts_at) {
    const d = new Date(a.starts_at)
    if (!Number.isNaN(d.getTime())) return d
  }
  if (!a?.date) return null
  const time = /^\d{1,2}:\d{2}/.test(a.time || '') ? a.time.slice(0, 5).padStart(5, '0') : '00:00'
  const d = new Date(`${a.date}T${time}`)
  return Number.isNaN(d.getTime()) ? null : d
}

export function isOpen(a) {
  return OPEN_STATUSES.has(String(a?.status || '').toLowerCase())
}

// Upcoming: open bookings that have not started, soonest first. Past: everything else, latest first.
export function splitAppointments(list, now = new Date()) {
  const upcoming = []
  const past = []
  for (const a of list || []) {
    const start = appointmentStart(a)
    if (isOpen(a) && start && start >= now) upcoming.push(a)
    else past.push(a)
  }
  const t = (a) => appointmentStart(a)?.getTime() ?? 0
  upcoming.sort((x, y) => t(x) - t(y))
  past.sort((x, y) => t(y) - t(x))
  return { upcoming, past }
}

export function patientCanCancel(a, now = new Date()) {
  if (!isOpen(a)) return false
  const start = appointmentStart(a)
  if (!start) return false
  return (start.getTime() - now.getTime()) / 3_600_000 >= PATIENT_CANCEL_HOURS
}

const STATUS_COPY = {
  pending: { label: 'Awaiting confirmation', tone: 'warning', detail: 'The facility has not confirmed this request yet.' },
  confirmed: { label: 'Confirmed', tone: 'success', detail: 'The facility has confirmed this appointment.' },
  completed: { label: 'Completed', tone: 'neutral', detail: null },
  cancelled: { label: 'Cancelled', tone: 'danger', detail: null },
}

export function statusCopy(a) {
  const key = String(a?.status || '').toLowerCase()
  if (STATUS_COPY[key]) return STATUS_COPY[key]
  // A status this screen does not know (CareHub has more) is shown as the server wrote it, never guessed.
  const label = key ? key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : 'Status not recorded'
  return { label, tone: 'neutral', detail: null }
}

const CHANNEL = { card: 'card', carecoins: 'CareCoins', cash: 'cash', transfer: 'bank transfer', pos: 'POS' }

export function formatNaira(kobo) {
  return `₦${(Number(kobo) / 100).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`
}

// The payment line, from the server's payment fields only.
export function paymentCopy(a) {
  const fee = Number(a?.fee_amount) || 0
  const via = CHANNEL[a?.payment_channel] ? ` by ${CHANNEL[a.payment_channel]}` : ''
  if (a?.payment_status === 'refunded') return { text: `${formatNaira(fee)} refunded`, tone: 'neutral' }
  if (a?.payment_status === 'paid') return { text: `${formatNaira(fee)} paid${via}`, tone: 'success' }
  if (fee <= 0) return { text: 'No fee', tone: 'neutral' }
  if (a?.payment_status === 'pending') return { text: `${formatNaira(fee)}: payment being checked`, tone: 'warning' }
  return { text: `${formatNaira(fee)}: not paid`, tone: 'warning' }
}

export function formatWhen(a) {
  const start = appointmentStart(a)
  if (!start) return 'Date not recorded'
  const day = start.toLocaleDateString('en-NG', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
  const hasTime = Boolean(a?.starts_at) || /^\d{1,2}:\d{2}/.test(a?.time || '')
  return hasTime ? `${day}, ${start.toLocaleTimeString('en-NG', { hour: 'numeric', minute: '2-digit' })}` : day
}

export function appointmentKind(a) {
  return a?.booking_type === 'online' ? 'Online consultation' : 'In person'
}
