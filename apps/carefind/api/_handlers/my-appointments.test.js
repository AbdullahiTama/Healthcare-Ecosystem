// A149: the signed-in patient's own bookings, read on the server with the account from the verified token only.
const h = vi.hoisted(() => ({ user: null, results: {}, calls: [] }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table) => {
      const b = {}
      for (const m of ['select', 'eq', 'in', 'order', 'limit']) b[m] = (...a) => { h.calls.push([table, m, ...a]); return b }
      b.then = (resolve) => resolve(h.results[table] || { data: [], error: null })
      return b
    },
  }),
}))
vi.mock('../_lib/verifyUser.js', () => ({ verifyUser: async () => h.user }))
import handler, { PATIENT_FIELDS } from './my-appointments.js'

const res = () => { const r = {}; r.status = (c) => { r.statusCode = c; return r }; r.json = (b) => { r.body = b; return r }; return r }
const call = async ({ method = 'GET', query = {} } = {}) => { const r = res(); await handler({ method, query, headers: {} }, r); return r }

beforeEach(() => {
  h.user = { id: 'user-ada' }
  h.calls.length = 0
  h.results = {
    appointments: { data: [{ id: 'a1', business_id: 'b1', service: 'Consultation', date: '2027-01-02', time: '10:00', status: 'pending' }], error: null },
    businesses: { data: [{ id: 'b1', name: 'Kano Clinic', city: 'Kano' }], error: null },
  }
})

describe('my-appointments', () => {
  it('refuses anything but GET, and refuses without a verified sign-in before reading', async () => {
    expect((await call({ method: 'POST' })).statusCode).toBe(405)
    h.user = null
    expect((await call()).statusCode).toBe(401)
    expect(h.calls).toEqual([])
  })

  it('reads only the verified account\'s bookings, newest first, capped, with the facility name', async () => {
    const r = await call({ query: { user_id: 'someone-else' } })
    expect(r.statusCode).toBe(200)
    expect(h.calls).toContainEqual(['appointments', 'eq', 'patient_user_id', 'user-ada'])
    expect(h.calls.filter((c) => c[1] === 'eq').map((c) => c[3])).not.toContain('someone-else')
    expect(h.calls).toContainEqual(['appointments', 'limit', 100])
    expect(r.body.appointments[0]).toMatchObject({ id: 'a1', business: { name: 'Kano Clinic' } })
  })

  it('never selects the business\'s working fields or the patient\'s contact and payment references', () => {
    for (const f of ['notes', 'phone', 'client_email', 'client_name', 'payment_reference', 'paystack_reference', 'patient_user_id',
      'client_id', 'encounter_id', 'staff_name', 'concern', 'transfer_proof_url']) expect(PATIENT_FIELDS).not.toContain(f)
  })

  it('a read failure is a generic 500; missing facility names still return the bookings', async () => {
    h.results.businesses = { data: null, error: { code: 'x' } }
    const ok = await call()
    expect(ok.statusCode).toBe(200)
    expect(ok.body.appointments[0].business).toBeNull()
    h.results.appointments = { data: null, error: { code: '42P01', message: 'secret detail' } }
    const r = await call()
    expect(r.statusCode).toBe(500)
    expect(JSON.stringify(r.body)).not.toMatch(/secret/)
  })

  it('no bookings is an empty list, not an error, and skips the facility read', async () => {
    h.results.appointments = { data: [], error: null }
    const r = await call()
    expect(r).toMatchObject({ statusCode: 200, body: { appointments: [] } })
    expect(h.calls.some((c) => c[0] === 'businesses')).toBe(false)
  })
})
