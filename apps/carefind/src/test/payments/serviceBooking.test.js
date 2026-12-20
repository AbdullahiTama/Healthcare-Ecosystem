// @vitest-environment node
// CODE_AUDIT A119: the CareFind booking API writes only columns that exist on the live `appointments` table, books a service
// slot through book_appointment_slot (the slot lock) with no unlocked fallback, and reads slot times as Postgres returns them.
// The database side is proven in serviceBookingSlot.db.test.js. See docs/architecture/CareFind-Service-Booking.md.
const h = vi.hoisted(() => ({ db: null, provider: null, user: null }))

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (...a) => h.db.from(...a), rpc: (...a) => h.db.rpc(...a) }) }))
vi.mock('../../../api/_lib/verifyUser.js', () => ({ verifyUser: async () => h.user }))
vi.mock('../../../api/_lib/payments.js', () => ({ getPaystackProvider: () => h.provider, paymentLogger: { info() {}, warn() {}, error() {} } }))
vi.mock('../../../api/_lib/emailService.js', () => ({ enqueue: vi.fn(async () => {}), processBatch: vi.fn(async () => {}) }))

import booking, { toHourMinute } from '../../../api/_handlers/booking.js'
import { createFakeSupabase, createFakeProvider, createRes } from './fixtures/fakeSupabase.js'

// `appointments` columns as they are live (read 2026-12-15) plus service_id from carefind_20270318.
const LIVE_COLUMNS = new Set(['id', 'business_id', 'client_name', 'client_id', 'service', 'date', 'time', 'status', 'staff_name', 'notes', 'created_at',
  'booking_type', 'source', 'phone', 'concern', 'payment_status', 'payment_reference', 'fee_amount', 'branch_id', 'payment_channel', 'consultation_medium',
  'consultation_medium_link', 'patient_user_id', 'released_at', 'dispute_until', 'refunded_at', 'timeslot_id', 'paystack_reference', 'verified_by',
  'verified_at', 'pos_reference', 'transfer_proof_url', 'client_email', 'cancelled_at', 'starts_at', 'duration_minutes', 'unit_id', 'clinician_staff_id',
  'visit_type', 'previous_encounter_id', 'follow_up_id', 'encounter_id', 'arrived_at', 'checked_in_at', 'missed_at', 'reschedule_count', 'cancel_reason',
  'rebooked_from_id', 'booked_by_id', 'booked_by_name', 'confirmed_at', 'completed_at', 'service_id'])

const tomorrow = new Date(Date.now() + 86400e3).toLocaleDateString('en-CA')
const body = (over = {}) => ({ action: 'create', business_id: 'biz-1', name: 'Ada Obi', phone: '08012345678', date: tomorrow, time: '10:00', booking_type: 'physical', ...over })
const business = (over = {}) => ({ id: 'biz-1', name: 'Clinic', status: 'active', visible_on_carefind: true, booking_enabled: true, booking_type: 'both', booking_slots: ['10:00'], online_consultation_fee: null, physical_consultation_fee: null, ...over })
const physio = { id: 'svc-1', business_id: 'biz-1', name: 'Physiotherapy', price_kobo: 250000, is_active: true }
const slotRow = (over = {}) => ({ id: 'slot-1', business_id: 'biz-1', service_id: 'svc-1', date: tomorrow, time: '10:00:00', status: 'available', is_booked: false, ...over })

const post = (b) => { const res = createRes(); return booking({ method: 'POST', body: b, headers: { host: 'carefind.test' } }, res).then(() => res) }
const writes = () => h.db.calls.filter((c) => c.table === 'appointments' && (c.op === 'insert' || c.op === 'update'))

function world({ biz = business(), services = [physio], slots = [], rpc = {} } = {}) {
  h.db = createFakeSupabase({ tables: { businesses: [biz], business_services: services, service_availability: slots, appointments: [] }, rpc })
}

beforeEach(() => { h.user = null; h.provider = createFakeProvider(); world() })

describe('A119: CareFind booking writes', () => {
  it('a booking without a service inserts only live columns: no `amount`, no `service_id`', async () => {
    const res = await post(body())
    expect(res.statusCode).toBe(201)
    const [insert] = writes()
    expect(insert.op).toBe('insert')
    expect(Object.keys(insert.row).filter((k) => !LIVE_COLUMNS.has(k))).toEqual([])
    expect(insert.row).not.toHaveProperty('amount')
    expect(insert.row).not.toHaveProperty('service_id')
    expect(insert.row).toMatchObject({ source: 'carefind', fee_amount: null, payment_status: null, time: '10:00' })
  })

  it('a paid booking keeps its fee in fee_amount only', async () => {
    world({ biz: business({ physical_consultation_fee: 150050 }) })
    const res = await post(body())
    expect(res.statusCode).toBe(200)
    const [insert] = writes()
    expect(insert.row).toMatchObject({ fee_amount: 150050, payment_status: 'unpaid' })
    expect(insert.row).not.toHaveProperty('amount')
  })

  it('a service without availability slots books on the daily slots, recording the service and its price', async () => {
    const res = await post(body({ service_id: 'svc-1' }))
    expect(res.statusCode).toBe(200)
    expect(h.db.calls.some((c) => c.op === 'rpc')).toBe(false)
    const [insert] = writes()
    expect(Object.keys(insert.row).filter((k) => !LIVE_COLUMNS.has(k))).toEqual([])
    expect(insert.row).toMatchObject({ service_id: 'svc-1', service: 'Physiotherapy', fee_amount: 250000 })
  })
})

describe('A119: a service slot books through the slot lock', () => {
  it('reads slot times as Postgres returns them and books through book_appointment_slot with the server price', async () => {
    const rpc = { book_appointment_slot: vi.fn(async () => 'appt-1') }
    world({ slots: [slotRow()], rpc })
    const res = await post(body({ service_id: 'svc-1', email: 'ada@example.com' }))
    expect(res.statusCode).toBe(200)
    expect(rpc.book_appointment_slot).toHaveBeenCalledWith(expect.objectContaining({ p_service_id: 'svc-1', p_time: '10:00', p_fee_amount: 250000 }), expect.anything())
    expect(writes().filter((c) => c.op === 'insert')).toEqual([])
    expect(writes().find((c) => c.op === 'update' && 'client_email' in c.patch).patch).toEqual({ client_email: 'ada@example.com' })
    expect(res.body).toMatchObject({ id: 'appt-1', paymentRequired: true, fee: 250000 })
  })

  it('a time the service does not offer is refused before booking', async () => {
    world({ slots: [slotRow({ time: '11:00:00' })], biz: business({ booking_slots: ['10:00', '11:00'] }) })
    const res = await post(body({ service_id: 'svc-1' }))
    expect(res.statusCode).toBe(400)
    expect(h.db.calls.some((c) => c.op === 'rpc')).toBe(false)
  })

  it('a slot taken meanwhile is a 409, with no fallback insert', async () => {
    world({ slots: [slotRow()], rpc: { book_appointment_slot: async () => ({ data: null, error: { message: 'Slot not available for this service on this date/time' } }) } })
    const res = await post(body({ service_id: 'svc-1' }))
    expect(res.statusCode).toBe(409)
    expect(writes()).toEqual([])
  })

  it('any other failure of the function is a 500, logged, with no fallback insert that would skip the lock', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    world({ slots: [slotRow()], rpc: { book_appointment_slot: async () => ({ data: null, error: { code: '42703', message: 'column "amount" of relation "appointments" does not exist' } }) } })
    const res = await post(body({ service_id: 'svc-1' }))
    expect(res.statusCode).toBe(500)
    expect(res.body.error).not.toMatch(/column|relation/)
    expect(writes()).toEqual([])
    expect(log).toHaveBeenCalledWith('[booking] book_appointment_slot failed:', expect.objectContaining({ code: '42703' }))
    log.mockRestore()
  })

  it('an inactive service and a closed business are refused with their own messages', async () => {
    world({ slots: [slotRow()], rpc: { book_appointment_slot: async () => ({ data: null, error: { message: 'Service not found or inactive' } }) } })
    expect((await post(body({ service_id: 'svc-1' }))).statusCode).toBe(400)
    world({ slots: [slotRow()], rpc: { book_appointment_slot: async () => ({ data: null, error: { message: 'Business not found or inactive' } }) } })
    expect((await post(body({ service_id: 'svc-1' }))).statusCode).toBe(403)
  })
})

describe('A119: insert failures', () => {
  it('an insert error is logged and the client gets a plain message, not the database text', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    world()
    const realFrom = h.db.from
    h.db.from = (t) => {
      const b = realFrom(t)
      if (t !== 'appointments') return b
      const insert = b.insert
      b.insert = (row) => { insert(row); b.single = async () => ({ data: null, error: { code: 'PGRST204', message: "Could not find the 'amount' column of 'appointments' in the schema cache" } }); return b }
      return b
    }
    const res = await post(body())
    expect(res.statusCode).toBe(500)
    expect(res.body.error).toBe('Could not complete the booking. Please try again.')
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })
})

describe('toHourMinute', () => {
  it.each([['10:00:00', '10:00'], ['9:00', '09:00'], ['09:30', '09:30'], ['23:59:59.5', '23:59']])('%s -> %s', (t, out) => expect(toHourMinute(t)).toBe(out))
})

// A149: a signed-in patient's booking names their account, so it appears on their Appointments screen.
describe('A149: the booking names the signed-in patient, from the verified session only', () => {
  it('an anonymous booking records no account', async () => {
    await post(body())
    expect(writes()[0].row.patient_user_id).toBeNull()
  })

  it('a signed-in booking records the verified account on the insert', async () => {
    h.user = { id: 'user-ada' }
    expect((await post(body())).statusCode).toBe(201)
    expect(writes()[0].row.patient_user_id).toBe('user-ada')
  })

  it('an account id in the request body is ignored', async () => {
    await post(body({ patient_user_id: 'someone-else', user_id: 'someone-else' }))
    expect(writes()[0].row.patient_user_id).toBeNull()
  })

  it('a slot booking records the account with its follow-up update', async () => {
    h.user = { id: 'user-ada' }
    const rpc = { book_appointment_slot: vi.fn(async () => 'appt-1') }
    world({ slots: [slotRow()], rpc })
    expect((await post(body({ service_id: 'svc-1' }))).statusCode).toBe(200)
    expect(writes().find((c) => c.op === 'update').patch).toEqual({ patient_user_id: 'user-ada' })
  })
})
