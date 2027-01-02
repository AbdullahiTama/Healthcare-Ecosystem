// @vitest-environment node
// REAL concurrency for the one business wallet: many connections at the same instant. Runs only with PG_CONCURRENCY_URL.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, hasRealPostgres } from '../payments/fixtures/realPostgres.js'
import { ALL_SQL, beforeFile, draftAndConfirm } from '../sms/smsHarness.js'
import { walletHelpers } from './walletHarness.js'

vi.setConfig({ testTimeout: 180_000, hookTimeout: 600_000 })
let pool, drop, h
const many = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)))

describe.skipIf(!hasRealPostgres)('the business wallet under real concurrency', () => {
  beforeAll(async () => { ({ pool, drop } = await createTestDatabase(ALL_SQL, { beforeFile })); h = walletHelpers({ query: (s, p) => pool.query(s, p) }); await h.openPlatform() })
  afterAll(async () => { await drop?.() })
  const sound = async () => expect(await h.balanced()).toEqual({ wrong: [], drift: [] })

  it('the switch-over in the middle of campaigns, payments and a second switch-over: one move, no kobo lost', async () => {
    const people = await many(6, async () => { const b = await h.ready(await h.business(), 20_000); const ids = [await h.client(b), await h.client(b)]; await h.consent(b, ids); return { b, ids, t: await h.topup(b, 30_000, { settle: false }) } })
    const [moves, ...rest] = await Promise.all([many(2, async () => { await new Promise((r) => setTimeout(r, 15)); return h.cutover() }), ...people.flatMap(({ b, ids, t }) => [many(4, () => draftAndConfirm(h, b, { ids })), t.go(), t.go()])])
    expect(moves.map((m) => m.status).sort()).toEqual(['already_done', 'done']); expect(rest.flat().filter((x) => x.result).every((x) => x.result.ok)).toBe(true)
    for (const { b } of people) { const m = await h.money(b); expect(await h.oldSms(b)).toEqual({ a: 0, r: 0 }); expect(m.r).toBe(8000); expect(m.s + m.a).toBe(20_000 - 8000 + 30_000) } // a payment that settled first was carried over, one that settled later was credited directly
    await sound()
  })
  it('20 charges racing for money for 5: exactly 5 succeed', async () => {
    const b = await h.business(); await h.topup(b, 10_000); const out = await many(20, (i) => h.charge(b, i % 2 ? 'advertising' : 'premium', 2000, `race_${i}`))
    expect(out.filter((r) => r.ok).length).toBe(5); expect(out.filter((r) => r.reason === 'insufficient').length).toBe(15); expect((await h.money(b)).s).toBe(0); await sound()
  })
  it('one charge, one refund and one deposit, each repeated at the same instant, count once', async () => {
    const b = await h.business(), t = await h.topup(b, 100_000, { settle: false }); await many(12, () => t.go()); expect((await h.money(b)).s).toBe(100_000)
    expect((await many(12, () => h.charge(b, 'premium', 40_000, 'same_1'))).filter((r) => r.ok && !r.repeated).length).toBe(1); await many(12, () => h.call('refund_business_wallet_charge($1,$2,$3,$4,$5)', ['premium', 'same_1', 40_000, 'same_2', 'Not used']))
    const split = await many(12, (i) => h.call('refund_business_wallet_charge($1,$2,$3,$4,$5)', ['premium', 'same_1', 40_000, `more_${i}`, 'Again'])); expect(split.every((r) => r.reason === 'more_than_charged')).toBe(true); expect((await h.money(b)).s).toBe(100_000); await sound()
  })
  it('SMS campaigns, adverts, plans, deposits and moved earnings on one wallet: never below zero, and the books balance', async () => {
    const b = await h.ready(await h.business(), 0); await h.fund(b, 200_000); await h.topup(b, 40_000); const ids = [await h.client(b), await h.client(b)]; await h.consent(b, ids); const deposits = await many(5, () => h.topup(b, 10_000, { settle: false }))
    const out = await Promise.all([many(10, () => draftAndConfirm(h, b, { ids }).then((c) => c.result)), many(10, (i) => h.charge(b, 'advertising', 5000, `mix_${i}`)), many(4, () => h.call('pay_plan_from_business_wallet($1,$2,1,100,$3,$4)', [h.uid(), b.id, h.uid(), b.email])), many(5, (i) => deposits[i].go()), many(10, () => h.call('business_wallet_move_earnings($1,$2,50000,$3,$4)', [h.uid(), b.id, h.uid(), b.email]))])
    const ok = out.map((list) => list.filter((r) => r.ok || r.outcome === 'settled').length); expect(ok[3]).toBe(5); expect(ok[4]).toBe(4)
    expect(await h.money(b)).toEqual({ s: 40_000 + 50_000 + 200_000 - ok[0] * 2000 - ok[1] * 5000 - ok[2] * 10_000, r: ok[0] * 2000, a: 0, h: 0 }); expect((await h.q('select 1 from plan_payments where business_id = $1', [b.id])).length).toBe(ok[2]); await sound()
  })
})
