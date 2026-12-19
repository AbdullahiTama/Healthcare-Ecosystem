// Follow-ups: which view a follow-up belongs to, short- or long-term, the quick intervals, what a form must hold,
// and the database's errors in words. Pure functions: the screens pass today's business date (lib/utils todayDate).
// The database (carehub_20270309) checks the same rules; these only tell the pharmacist before they press the button.

export const FOLLOW_UP_INTERVALS = [
  { key: '1w', label: '1 week', days: 7 },
  { key: '2w', label: '2 weeks', days: 14 },
  { key: '1m', label: '1 month', months: 1 },
  { key: '3m', label: '3 months', months: 3 },
  { key: '6m', label: '6 months', months: 6 },
  { key: '12m', label: '12 months', months: 12 },
]

export const PROGRESS_OPTIONS = [
  { key: 'improved', label: 'Improved' },
  { key: 'stable', label: 'Stable' },
  { key: 'worse', label: 'Worse' },
  { key: 'resolved', label: 'Resolved' },
]
export const PROGRESS_LABEL = Object.fromEntries(PROGRESS_OPTIONS.map((p) => [p.key, p.label]))

// The views, in the order the tab shows them. Overdue is derived from today, never stored.
export const FOLLOW_UP_VIEWS = [
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'missed', label: 'Missed' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
]

// Up to this many days between scheduling and the due date is a short-term follow-up.
export const SHORT_TERM_DAYS = 30

const parseDay = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''))
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN
}
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10)

// Whole calendar days from a to b (YYYY-MM-DD), b - a.
export const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 86400000)

// A date plus an interval. Months keep the day of the month, or the last day of a shorter month (31 Jan + 1 month
// is 28 or 29 Feb), never spilling into the month after.
export function addInterval(isoDate, interval) {
  const t = parseDay(isoDate)
  if (Number.isNaN(t) || !interval) return ''
  if (interval.days) return isoDay(t + interval.days * 86400000)
  const d = new Date(t)
  const y = d.getUTCFullYear()
  const m = d.getUTCMonth() + interval.months
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
  return isoDay(Date.UTC(y, m, Math.min(d.getUTCDate(), lastDay)))
}

export function viewOf(fu, today) {
  if (fu.status === 'attended') return 'completed'
  if (fu.status === 'missed') return 'missed'
  if (fu.status === 'cancelled') return 'cancelled'
  return daysBetween(today, fu.due_date) < 0 ? 'overdue' : 'upcoming'
}

// Short-term or long-term, from when it was scheduled to when it is due.
export function termOf(fu) {
  const scheduled = String(fu.created_at || '').slice(0, 10)
  const days = scheduled ? daysBetween(scheduled, fu.due_date) : 0
  return days > SHORT_TERM_DAYS ? 'long' : 'short'
}
export const TERM_LABEL = { short: 'Short-term', long: 'Long-term' }

const dayName = (iso) => new Date(parseDay(iso)).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

// "Today", "Tomorrow", "In 5 days", "3 days overdue"; closed ones show their date.
export function dueLabel(fu, today) {
  const n = daysBetween(today, fu.due_date)
  if (fu.status !== 'scheduled') return dayName(fu.due_date)
  if (n === 0) return 'Today'
  if (n === 1) return 'Tomorrow'
  if (n > 1) return n <= 60 ? `In ${n} days` : dayName(fu.due_date)
  return n === -1 ? '1 day overdue' : `${-n} days overdue`
}
export const formatDueDate = (fu) => dayName(fu.due_date) + (fu.due_time ? ' at ' + String(fu.due_time).slice(0, 5) : '')

// Follow-ups by view, each in the order it is worked through: upcoming soonest first, overdue longest waiting first,
// closed ones newest first.
export function groupFollowUps(list = [], today) {
  const groups = Object.fromEntries(FOLLOW_UP_VIEWS.map((v) => [v.key, []]))
  list.forEach((fu) => groups[viewOf(fu, today)].push(fu))
  const due = (a, b) => parseDay(a.due_date) - parseDay(b.due_date) || String(a.due_time || '').localeCompare(String(b.due_time || ''))
  groups.upcoming.sort(due)
  groups.overdue.sort(due)
  ;['missed', 'completed', 'cancelled'].forEach((k) => groups[k].sort((a, b) => -due(a, b)))
  return groups
}

// One list in working order: open ones first (overdue longest waiting, then upcoming soonest), then closed ones
// newest first. The programme page and the condition page show their follow-ups this way.
export function orderFollowUps(list = [], today) {
  const g = groupFollowUps(list, today)
  const closed = [...g.missed, ...g.completed, ...g.cancelled]
    .sort((a, b) => String(b.due_date).localeCompare(String(a.due_date)) || String(b.due_time || '').localeCompare(String(a.due_time || '')))
  return [...g.overdue, ...g.upcoming, ...closed]
}

// Due today among the upcoming (the reminder count the tab shows).
export const dueToday = (list, today) => list.filter((fu) => fu.status === 'scheduled' && daysBetween(today, fu.due_date) === 0)

// What a schedule form needs. today: the business date; the database allows one day of grace for time zones.
export function scheduleErrors({ due_date, due_time, reason, condition }, today) {
  const errors = {}
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(due_date || '')) || Number.isNaN(parseDay(due_date))) errors.due_date = 'Choose the date.'
  else if (daysBetween(today, due_date) < 0) errors.due_date = 'Choose today or a later date.'
  else if (daysBetween(today, due_date) > 5 * 366) errors.due_date = 'Choose a date within five years.'
  if (due_time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(due_time)) errors.due_time = 'Use HH:MM.'
  const r = String(reason || '').trim()
  if (!r) errors.reason = 'Give the reason.'
  else if (r.length > 500) errors.reason = 'Up to 500 characters.'
  if (String(condition || '').trim().length > 120) errors.condition = 'Up to 120 characters.'
  return errors
}

// What recording an outcome needs: attended needs the findings or the outcome; cancelled needs the reason.
export function outcomeError(kind, details = {}) {
  if (kind === 'attended' && !String(details.findings || '').trim() && !String(details.outcome || '').trim()) return 'Record the findings or the outcome.'
  if (kind === 'cancelled' && !String(details.note || '').trim()) return 'Say why it is cancelled.'
  return null
}

// Errors raised by carehub_20270309 for follow-ups → what the user reads.
export function followUpErrorMessage(error, fallback = 'The follow-up could not be saved. Check your connection and try again.') {
  const m = String(error?.message || '')
  if (m.includes('FOLLOWUP_INVALID:')) {
    const t = m.split('FOLLOWUP_INVALID:')[1].trim()
    return t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? '' : '.')
  }
  if (/FOLLOWUP_NOT_DUE/.test(m)) return 'A follow-up that is not due yet cannot be marked missed.'
  if (/FOLLOWUP_CLOSED/.test(m)) return 'This follow-up is already closed. Refresh to see its outcome.'
  if (/FOLLOWUP_CONFLICT/.test(m)) return 'This follow-up was already saved with other details. Close the form and try again.'
  if (/FOLLOWUP_NOT_FOUND/.test(m)) return 'That follow-up was not found.'
  if (/FOLLOWUP_LINK/.test(m)) return 'The linked consultation or follow-up does not belong to this patient.'
  if (/FOLLOWUP_REASON/.test(m)) return 'Say why it is cancelled.'
  if (/VITALS_INVALID:/.test(m)) return 'Readings: ' + m.split('VITALS_INVALID:')[1].trim()
  if (/CLINICAL_PATIENT/.test(m)) return 'That patient was not found in this business.'
  if (/CLINICAL_AUTH|Session expired/i.test(m)) return 'Your session has expired. Sign in again.'
  return fallback
}

// A phone number as a tel: link (digits and a leading +), or null.
export function telHref(phone) {
  const t = String(phone || '').replace(/[^\d+]/g, '')
  return t.replace(/\+/g, '').length >= 5 ? 'tel:' + t : null
}
