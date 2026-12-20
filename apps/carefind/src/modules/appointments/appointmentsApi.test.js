// A149: the rules the Appointments screen shows. They word the server's state; they never decide it.
vi.mock('../../config/supabaseClient', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null } }) } } }))
import {
  appointmentStart, cancelMyAppointment, fetchMyAppointments, patientCanCancel, paymentCopy, splitAppointments, statusCopy,
} from './appointmentsApi'

const NOW = new Date('2027-01-10T12:00:00')
const at = (date, time, over = {}) => ({ id: `${date}-${time}`, date, time, status: 'pending', ...over })

describe('appointmentStart', () => {
  it('prefers starts_at, falls back to date + time, and gives null for no usable date', () => {
    expect(appointmentStart({ starts_at: '2027-01-11T09:00:00Z', date: '1999-01-01' }).toISOString()).toBe('2027-01-11T09:00:00.000Z')
    expect(appointmentStart(at('2027-01-11', '9:30')).getHours()).toBe(9)
    expect(appointmentStart(at('2027-01-11', '10:00:00')).getMinutes()).toBe(0)
    expect(appointmentStart({ date: 'not a date' })).toBeNull()
    expect(appointmentStart({})).toBeNull()
  })
})

describe('splitAppointments', () => {
  it('upcoming is open and not started, soonest first; everything else is past, latest first', () => {
    const later = at('2027-01-20', '10:00')
    const soon = at('2027-01-11', '10:00', { status: 'confirmed' })
    const cancelledFuture = at('2027-01-15', '10:00', { status: 'cancelled' })
    const pendingPast = at('2027-01-09', '10:00')
    const done = at('2027-01-05', '10:00', { status: 'completed' })
    const { upcoming, past } = splitAppointments([done, later, pendingPast, soon, cancelledFuture], NOW)
    expect(upcoming.map((a) => a.id)).toEqual([soon.id, later.id])
    expect(past.map((a) => a.id)).toEqual([cancelledFuture.id, pendingPast.id, done.id])
  })
})

describe('patientCanCancel mirrors cancel-appointment: open, and 24 hours or more ahead', () => {
  it.each([
    ['pending, 2 days ahead', at('2027-01-12', '12:00'), true],
    ['confirmed, exactly 24h', at('2027-01-11', '12:00', { status: 'confirmed' }), true],
    ['23 hours ahead', at('2027-01-11', '11:00'), false],
    ['in the past', at('2027-01-09', '12:00'), false],
    ['cancelled', at('2027-01-20', '12:00', { status: 'cancelled' }), false],
    ['completed', at('2027-01-20', '12:00', { status: 'completed' }), false],
    ['no date', { status: 'pending' }, false],
  ])('%s', (_label, a, expected) => expect(patientCanCancel(a, NOW)).toBe(expected))
})

describe('status and payment wording', () => {
  it('pending says it is awaiting the facility, never "booked"; unknown statuses show as written', () => {
    expect(statusCopy({ status: 'pending' }).label).toBe('Awaiting confirmation')
    expect(statusCopy({ status: 'checked_in' }).label).toBe('Checked in')
    expect(statusCopy({}).label).toBe('Status not recorded')
  })

  it('payment comes from the payment fields only', () => {
    expect(paymentCopy({ fee_amount: null }).text).toBe('No fee')
    expect(paymentCopy({ fee_amount: 250000, payment_status: 'unpaid' }).text).toBe('₦2,500: not paid')
    expect(paymentCopy({ fee_amount: 250000, payment_status: 'paid', payment_channel: 'carecoins' }).text).toBe('₦2,500 paid by CareCoins')
    expect(paymentCopy({ fee_amount: 250000, payment_status: 'refunded' }).text).toBe('₦2,500 refunded')
  })
})

describe('server calls', () => {
  it('without a session neither call reaches the network', async () => {
    const spy = vi.spyOn(globalThis, 'fetch')
    await expect(fetchMyAppointments()).rejects.toMatchObject({ code: 'not-signed-in' })
    await expect(cancelMyAppointment('a1')).rejects.toMatchObject({ code: 'not-signed-in' })
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })
})
