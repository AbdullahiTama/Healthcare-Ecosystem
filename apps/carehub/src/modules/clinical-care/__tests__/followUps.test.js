import { describe, it, expect } from 'vitest'
import {
  FOLLOW_UP_INTERVALS, daysBetween, addInterval, viewOf, termOf, dueLabel, formatDueDate, groupFollowUps, dueToday, orderFollowUps,
  scheduleErrors, outcomeError, followUpErrorMessage, telHref,
} from '../services/followUps.js'

const TODAY = '2026-12-12'
const fu = (over = {}) => ({ id: 'f', status: 'scheduled', due_date: TODAY, due_time: null, created_at: '2026-12-01T09:00:00Z', ...over })
const interval = (key) => FOLLOW_UP_INTERVALS.find((i) => i.key === key)

describe('dates', () => {
  it('counts calendar days, across months and years', () => {
    expect(daysBetween('2026-12-12', '2026-12-12')).toBe(0)
    expect(daysBetween('2026-12-12', '2027-01-02')).toBe(21)
    expect(daysBetween('2026-12-12', '2026-12-10')).toBe(-2)
    expect(daysBetween('2024-02-28', '2024-03-01')).toBe(2)
  })

  it('adds weeks and months, keeping a month-end inside the shorter month', () => {
    expect(addInterval('2026-12-12', interval('1w'))).toBe('2026-12-19')
    expect(addInterval('2026-12-25', interval('2w'))).toBe('2027-01-08')
    expect(addInterval('2026-01-31', interval('1m'))).toBe('2026-02-28')
    expect(addInterval('2028-01-31', interval('1m'))).toBe('2028-02-29')
    expect(addInterval('2026-11-30', interval('3m'))).toBe('2027-02-28')
    expect(addInterval('2026-08-31', interval('6m'))).toBe('2027-02-28')
    expect(addInterval('2028-02-29', interval('12m'))).toBe('2029-02-28')
    expect(addInterval('', interval('1w'))).toBe('')
    expect(addInterval('2026-12-12', null)).toBe('')
  })
})

describe('which view a follow-up is in', () => {
  it('is upcoming from today on, and overdue from yesterday back', () => {
    expect(viewOf(fu({ due_date: TODAY }), TODAY)).toBe('upcoming')
    expect(viewOf(fu({ due_date: '2026-12-11' }), TODAY)).toBe('overdue')
    expect(viewOf(fu({ due_date: '2027-06-01' }), TODAY)).toBe('upcoming')
  })

  it('follows the stored status once it is closed, whatever its date', () => {
    expect(viewOf(fu({ status: 'attended', due_date: '2026-01-01' }), TODAY)).toBe('completed')
    expect(viewOf(fu({ status: 'missed' }), TODAY)).toBe('missed')
    expect(viewOf(fu({ status: 'cancelled' }), TODAY)).toBe('cancelled')
  })

  it('is short-term up to 30 days after it was scheduled, long-term beyond', () => {
    expect(termOf(fu({ created_at: '2026-12-01T09:00:00Z', due_date: '2026-12-31' }))).toBe('short')
    expect(termOf(fu({ created_at: '2026-12-01T09:00:00Z', due_date: '2027-01-01' }))).toBe('long')
    expect(termOf(fu({ created_at: null, due_date: '2030-01-01' }))).toBe('short')
  })
})

describe('the due label', () => {
  it('reads as days from today while it is open', () => {
    expect(dueLabel(fu({ due_date: TODAY }), TODAY)).toBe('Today')
    expect(dueLabel(fu({ due_date: '2026-12-13' }), TODAY)).toBe('Tomorrow')
    expect(dueLabel(fu({ due_date: '2026-12-17' }), TODAY)).toBe('In 5 days')
    expect(dueLabel(fu({ due_date: '2026-12-11' }), TODAY)).toBe('1 day overdue')
    expect(dueLabel(fu({ due_date: '2026-12-02' }), TODAY)).toBe('10 days overdue')
  })

  it('shows the date when it is far off or closed, with the time when one is set', () => {
    expect(dueLabel(fu({ due_date: '2027-06-01' }), TODAY)).toBe(formatDueDate({ due_date: '2027-06-01' }))
    expect(dueLabel(fu({ status: 'attended', due_date: TODAY }), TODAY)).toBe(formatDueDate({ due_date: TODAY }))
    expect(formatDueDate({ due_date: TODAY, due_time: '09:30:00' })).toMatch(/2026.* at 09:30$/)
    expect(formatDueDate({ due_date: TODAY })).not.toMatch(/ at /)
  })
})

describe('grouping', () => {
  const list = [
    fu({ id: 'later', due_date: '2026-12-20' }),
    fu({ id: 'soon-pm', due_date: '2026-12-13', due_time: '15:00' }),
    fu({ id: 'soon-am', due_date: '2026-12-13', due_time: '09:00' }),
    fu({ id: 'old', due_date: '2026-11-01' }),
    fu({ id: 'recent', due_date: '2026-12-10' }),
    fu({ id: 'done-old', status: 'attended', due_date: '2026-10-01' }),
    fu({ id: 'done-new', status: 'attended', due_date: '2026-12-01' }),
    fu({ id: 'missed', status: 'missed', due_date: '2026-12-05' }),
    fu({ id: 'today', due_date: TODAY }),
  ]

  it('puts each in its view, in the order it is worked through', () => {
    const g = groupFollowUps(list, TODAY)
    expect(g.upcoming.map((f) => f.id)).toEqual(['today', 'soon-am', 'soon-pm', 'later'])
    expect(g.overdue.map((f) => f.id)).toEqual(['old', 'recent'])
    expect(g.completed.map((f) => f.id)).toEqual(['done-new', 'done-old'])
    expect(g.missed.map((f) => f.id)).toEqual(['missed'])
    expect(g.cancelled).toEqual([])
    expect(groupFollowUps(undefined, TODAY).upcoming).toEqual([])
  })

  it('counts those due today', () => {
    expect(dueToday(list, TODAY).map((f) => f.id)).toEqual(['today'])
  })

  it('orders one list as it is worked through: overdue, upcoming, then closed newest first', () => {
    expect(orderFollowUps(list, TODAY).map((f) => f.id)).toEqual(['old', 'recent', 'today', 'soon-am', 'soon-pm', 'later', 'missed', 'done-new', 'done-old'])
    expect(orderFollowUps(undefined, TODAY)).toEqual([])
  })
})

describe('what the forms need', () => {
  const valid = { due_date: '2026-12-19', due_time: '', reason: 'Recheck BP', condition: '' }

  it('accepts a reason and a date from today to five years on', () => {
    expect(scheduleErrors(valid, TODAY)).toEqual({})
    expect(scheduleErrors({ ...valid, due_date: TODAY, due_time: '23:59' }, TODAY)).toEqual({})
  })

  it('names each problem', () => {
    expect(scheduleErrors({ due_date: '', reason: ' ' }, TODAY)).toEqual({ due_date: 'Choose the date.', reason: 'Give the reason.' })
    expect(scheduleErrors({ ...valid, due_date: '2026-12-11' }, TODAY).due_date).toBe('Choose today or a later date.')
    expect(scheduleErrors({ ...valid, due_date: '2032-01-01' }, TODAY).due_date).toBe('Choose a date within five years.')
    expect(scheduleErrors({ ...valid, due_date: '12/19/2026' }, TODAY).due_date).toBe('Choose the date.')
    expect(scheduleErrors({ ...valid, due_time: '24:00' }, TODAY).due_time).toBe('Use HH:MM.')
    expect(scheduleErrors({ ...valid, reason: 'x'.repeat(501) }, TODAY).reason).toBe('Up to 500 characters.')
    expect(scheduleErrors({ ...valid, condition: 'x'.repeat(121) }, TODAY).condition).toBe('Up to 120 characters.')
  })

  it('needs the findings or the outcome for an attended visit, and a reason to cancel', () => {
    expect(outcomeError('attended', { findings: '', outcome: ' ' })).toBe('Record the findings or the outcome.')
    expect(outcomeError('attended', { outcome: 'BP controlled' })).toBeNull()
    expect(outcomeError('cancelled', {})).toBe('Say why it is cancelled.')
    expect(outcomeError('missed')).toBeNull()
  })
})

describe('errors in words', () => {
  const e = (message) => ({ message })

  it('passes the database’s own explanation of invalid details through, as a sentence', () => {
    expect(followUpErrorMessage(e('FOLLOWUP_INVALID: the due date is not a real date'))).toBe('The due date is not a real date.')
    expect(followUpErrorMessage(e('VITALS_INVALID: Pulse: must be between 20 and 250 bpm'))).toBe('Readings: Pulse: must be between 20 and 250 bpm')
  })

  it('explains every other refusal, and falls back for anything unknown', () => {
    expect(followUpErrorMessage(e('FOLLOWUP_NOT_DUE'))).toMatch(/not due yet/)
    expect(followUpErrorMessage(e('FOLLOWUP_CLOSED'))).toMatch(/already closed/)
    expect(followUpErrorMessage(e('FOLLOWUP_CONFLICT'))).toMatch(/already saved with other details/)
    expect(followUpErrorMessage(e('FOLLOWUP_NOT_FOUND'))).toBe('That follow-up was not found.')
    expect(followUpErrorMessage(e('FOLLOWUP_LINK'))).toMatch(/does not belong to this patient/)
    expect(followUpErrorMessage(e('FOLLOWUP_REASON'))).toBe('Say why it is cancelled.')
    expect(followUpErrorMessage(e('CLINICAL_PATIENT'))).toMatch(/not found in this business/)
    expect(followUpErrorMessage(e('Session expired'))).toMatch(/Sign in again/)
    expect(followUpErrorMessage(e('Failed to fetch'), 'Fallback.')).toBe('Fallback.')
  })
})

describe('calling the patient', () => {
  it('makes a tel: link from a written number, or none when there is no number', () => {
    expect(telHref('+234 803 111 2222')).toBe('tel:+2348031112222')
    expect(telHref('0803-111-2222')).toBe('tel:08031112222')
    expect(telHref('n/a')).toBeNull()
    expect(telHref('')).toBeNull()
  })
})
