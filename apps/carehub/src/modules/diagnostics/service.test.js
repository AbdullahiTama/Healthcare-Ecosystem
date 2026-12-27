// The rules of the laboratory and imaging operations screens.
import { describe, it, expect } from 'vitest'
import { STARTER_TESTS, missingStarters, serviceForm, serviceProblem, dueState, qcState, limitsText, shortageText, filterQueue, isLate, chargesByClient, chargeLine, chargeState, referralText, referralProblem } from './service'

describe('price list', () => {
  it('offers the common tests by name only: never a price, unit or range', () => {
    expect(STARTER_TESTS.map((t) => t.code)).toEqual(['fbc', 'esr', 'lft', 'kft', 'lipid_profile', 'thyroid', 'culture', 'serology', 'malaria', 'urinalysis'])
    for (const t of STARTER_TESTS) expect(Object.keys(t)).toEqual(['code', 'name', 'category', 'specimen'])
    expect(missingStarters([{ code: 'fbc', name: 'x' }, { code: 'y', name: 'urinalysis' }])).toHaveLength(8)
  })
  it('checks a service', () => {
    const f = serviceForm(null, 'lab')
    expect(serviceProblem(f)).toBe('Enter the name.')
    expect(serviceProblem({ ...f, name: 'A', price: '-1' })).toMatch(/price/)
    expect(serviceProblem({ ...f, name: 'A', turnaround_hours: '1.5' })).toMatch(/whole hours/)
    expect(serviceProblem({ ...f, name: 'A', duration_minutes: '2' })).toMatch(/5 to 480/)
    expect(serviceProblem({ ...f, name: 'A', price: '0' })).toBe('')
  })
})
describe('equipment and quality control', () => {
  it('says what is overdue or due within 30 days', () => {
    expect(['2026-12-26', '2026-12-27', '2027-01-26', '2027-01-27', null].map((d) => dueState(d, '2026-12-27'))).toEqual(['overdue', 'soon', 'soon', '', ''])
  })
  it('judges a control by its newest run, its age, its expiry', () => {
    const now = Date.parse('2026-12-27T12:00:00Z')
    const c = { id: 'c', active: true, valid_hours: 24 }
    const run = (passed, run_at) => ({ control_id: 'c', passed, run_at })
    const state = (control, runs) => qcState(control, runs, now).state
    expect(state(c, [])).toBe('none')
    expect(state(c, [run(true, '2026-12-27T01:00:00Z'), run(false, '2026-12-27T02:00:00Z')])).toBe('failed')
    expect(state(c, [run(false, '2026-12-27T01:00:00Z'), run(true, '2026-12-27T02:00:00Z')])).toBe('ok')
    expect(state(c, [run(true, '2026-12-26T01:00:00Z')])).toBe('old')
    expect(state({ ...c, expiry_date: '2026-12-26' }, [run(true, '2026-12-27T02:00:00Z')])).toBe('expired')
    expect(state({ ...c, active: false }, [])).toBe('off')
  })
  it('words limits and shortages', () => {
    expect(limitsText({ low: 1, high: 2, unit: 'g' })).toBe('1 to 2 g')
    expect(limitsText({ low: 0 })).toBe('at least 0')
    expect(limitsText({})).toBe('Pass or fail')
    expect(shortageText('INSUFFICIENT_STOCK: x')).toBe('Not enough in stock.')
  })
})
describe('queue', () => {
  const rows = [{ id: 'a', patientName: 'Ada Obi', regNo: 'R1', priority: 'urgent', items: [{ name: 'FBC' }] }, { id: 'b', patientName: 'Bayo', regNo: 'R2', priority: 'routine', items: [{ name: 'ESR' }] }]
  const extras = { a: { reference: 'DX-1', accessions: ['S1'], billing: 'unpaid' }, b: { billing: 'paid' } }
  const ids = (f) => filterQueue(rows, extras, f).map((r) => r.id).join('')
  it('finds by name, visit, reference, sample and test, and by priority and payment', () => {
    expect([ids({ text: 'ada' }), ids({ text: 'r2' }), ids({ text: 'dx-1' }), ids({ text: 's1' }), ids({ text: 'esr' }), ids({ priority: 'urgent' }), ids({ billing: 'paid' }), ids({ text: 'zz' }), ids({})]).toEqual(['a', 'b', 'a', 'a', 'b', 'a', 'b', '', 'ab'])
    expect(filterQueue(rows)[0].extra).toEqual({})
  })
  it('is late only after a due time', () => {
    expect([isLate({}, 5), isLate({ due_at: '2026-01-01T00:00:00Z' }), isLate({ due_at: '2999-01-01T00:00:00Z' })]).toEqual([false, true, false])
  })
})
describe('charges', () => {
  it('groups by client and makes one sale line each, with no stock', () => {
    const c = { id: 'x', client_id: 'c1', client_name: 'Ada', description: 'FBC', price: '2500', status: 'unbilled' }
    expect(chargesByClient([c, { ...c, id: 'y', price: 500 }])).toMatchObject([{ clientId: 'c1', total: 3000 }])
    expect(chargeLine(c)).toMatchObject({ id: 'charge:x', charge_id: 'x', qty: 1, price: 2500, cat: 'Services' })
  })
  it('says paid, on credit and refunded', () => {
    expect([{ status: 'billed' }, { status: 'billed', sale_balance: 5 }, { status: 'billed', refunded: 5 }, { status: 'waived' }].map(chargeState)).toEqual(['Paid', 'On credit', 'Sale refunded (all or part)', 'Waived'])
  })
})

describe('referrals', () => {
  it('reads as who, where, when and what became of it; nothing without a referrer', () => {
    expect(referralText({ referral_status: null })).toBe('')
    expect(referralText({ referred_by: 'Dr Bello', referring_facility: 'City Clinic', referral_status: 'received' })).toBe('Dr Bello, City Clinic')
    expect(referralText({ referred_by: 'Dr Bello', referral_status: 'sent_on', receiving_facility: 'Teaching Hospital' })).toBe('Dr Bello · Sent to another facility: Teaching Hospital')
  })
  it('needs a facility to send on and a reason to decline', () => {
    expect(referralProblem({ status: 'sent_on', facility: ' ' })).toMatch(/facility/)
    expect(referralProblem({ status: 'declined', note: '' })).toMatch(/why/)
    expect(referralProblem({ status: 'accepted' })).toBe('')
  })
})
