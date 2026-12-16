import { businessDate, businessDateOf, businessPeriod } from '../../lib/businessDay'

// Financial Reports periods, on the business day (lib/businessDay.js): the same
// "today", Monday-to-Sunday "week", month and year as the dashboard and Sales &
// Accounts, whatever zone or date the device is set to. A report can also be for
// one chosen day ('day' + day), a chosen month ('month' + month), a chosen year
// ('year' + year) or a custom range of dates ('custom' + from, to; both dates
// included). Every period is a half-open [start, end) window of business-zone
// midnights (CAREHUB_FINANCIAL_REPORT_DATE_FILTERS.md).
//
// A selection is { period, month?, day?, year?, from?, to? }. validatePeriod says
// what is wrong with one; the page reads nothing until it is valid, so an
// unreadable choice is never shown as "all time".

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const YEAR_RE = /^\d{4}$/
export const EARLIEST_REPORT_YEAR = 2000

const realDate = (s) => {
  if (!DATE_RE.test(String(s || ''))) return false
  const d = new Date(s + 'T00:00:00Z')
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

// The options businessPeriod takes for a selection.
const periodOptions = ({ month, day, year, from, to }, now) => ({ now, month, day, year, from, to })

// The [start, end) business dates of a period, or null for 'all' (or a bad month).
function dateBounds({ period, now, ...sel }) {
  const r = businessPeriod(period, periodOptions(sel, now))
  if (!r) return null
  // `end` is the next period's first midnight, so its business date is the
  // first date outside the period.
  return { from: businessDate(r.start), to: businessDate(r.end) }
}

// Whether an item's date falls inside the selected report period.
// Takes its options as one object so it can never be handed to Array.filter
// directly: filter's (item, index, array) arguments would otherwise land in
// the wrong parameters. `dateOf` may return a time (placed in the business
// zone) or a bare business date such as an expense date.
export function inPeriod(item, { period, month, day, year, from, to, now = new Date(), dateOf = i => i.created_at || '' }) {
  if (period === 'all') return true
  const bounds = dateBounds({ period, month, day, year, from, to, now })
  if (!bounds) return true
  const d = businessDateOf(dateOf(item))
  return !!d && d >= bounds.from && d < bounds.to
}

// The server-side window for a period, as ISO instants: { from, to } with `to`
// exclusive, or nulls for 'all'. Covers exactly what inPeriod accepts, so a
// screen can ask the database for just the period, then filter with inPeriod.
export function periodRange({ period, month, day, year, from, to, now = new Date() }) {
  const r = period === 'all' ? null : businessPeriod(period, periodOptions({ month, day, year, from, to }, now))
  return r ? { from: r.start.toISOString(), to: r.end.toISOString() } : { from: null, to: null }
}

// The [from, to) business dates ('YYYY-MM-DD') of a selection, for columns that hold a date rather than a time (an
// expense's date). { from: null, to: null } for 'all' or an unreadable choice.
export function periodDates(sel) {
  if (sel.period === 'all') return { from: null, to: null }
  const b = dateBounds({ ...sel, now: sel.now || new Date() })
  return b || { from: null, to: null }
}

// What is wrong with a selection, in words for the person choosing it, or null when it can be reported. Future
// periods are refused (nothing has happened yet); this week, this month and this year are fine while they run.
export function validatePeriod({ period, month, day, year, from, to }, { now = new Date() } = {}) {
  const today = businessDate(now)
  switch (period) {
    case 'today': case 'week': case 'all': return null
    case 'day':
      if (!day) return 'Choose a day.'
      if (!realDate(day)) return 'That day is not a valid date.'
      if (day > today) return 'Choose a day that is not in the future.'
      return null
    case 'month':
      if (!month) return 'Choose a month.'
      if (!MONTH_RE.test(month)) return 'That month is not valid.'
      if (month > today.slice(0, 7)) return 'Choose a month that is not in the future.'
      return null
    case 'year': {
      if (year === undefined || year === null || year === '') return null   // this year
      const y = String(year)
      if (!YEAR_RE.test(y)) return 'Enter a year as four digits, for example 2026.'
      if (+y < EARLIEST_REPORT_YEAR) return `Choose a year from ${EARLIEST_REPORT_YEAR}.`
      if (+y > +today.slice(0, 4)) return 'Choose a year that is not in the future.'
      return null
    }
    case 'custom':
      if (!from || !to) return 'Choose both a start date and an end date.'
      if (!realDate(from) || !realDate(to)) return 'Those dates are not valid.'
      if (from > to) return 'The start date must be on or before the end date.'
      if (from > today) return 'The start date cannot be in the future.'
      return null
    default: return 'Choose a period.'
  }
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const longDate = (s) => {
  const [y, m, d] = s.split('-').map(Number)
  return `${d} ${MONTHS[m - 1]} ${y}`
}

// The period in words, for the page and the export: "16 December 2026", "December 2026", "2026",
// "1 March 2026 to 31 March 2026", "This week (14 December 2026 to 20 December 2026)". '' for an invalid selection.
export function periodLabel(sel, { now = new Date() } = {}) {
  if (sel.period === 'all') return 'All time'
  if (validatePeriod(sel, { now })) return ''
  const b = dateBounds({ ...sel, now })
  if (!b) return ''
  const last = businessDate(new Date(Date.parse(b.to + 'T12:00:00Z') - 86_400_000))   // the last day inside
  const range = b.from === last ? longDate(b.from) : `${longDate(b.from)} to ${longDate(last)}`
  switch (sel.period) {
    case 'today': return `Today (${range})`
    case 'week': return `This week (${range})`
    case 'day': return range
    case 'month': { const [y, m] = sel.month.split('-').map(Number); return `${MONTHS[m - 1]} ${y}` }
    case 'year': return sel.year ? String(sel.year) : `This year (${b.from.slice(0, 4)})`
    default: return range
  }
}

// A short, file-safe name for the period ("2026-12", "2026-12-01_to_2026-12-31", "all").
export function periodSlug(sel, { now = new Date() } = {}) {
  if (sel.period === 'all') return 'all'
  const b = periodDates({ ...sel, now })
  if (!b.from) return sel.period
  if (sel.period === 'month') return sel.month
  if (sel.period === 'year' && sel.year) return String(sel.year)
  const last = businessDate(new Date(Date.parse(b.to + 'T12:00:00Z') - 86_400_000))
  return b.from === last ? b.from : `${b.from}_to_${last}`
}
