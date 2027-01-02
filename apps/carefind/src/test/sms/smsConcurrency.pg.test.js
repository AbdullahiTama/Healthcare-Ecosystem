// @vitest-environment node
// REAL concurrency for the SMS wallet and queue: many connections at the same instant. Runs only with PG_CONCURRENCY_URL.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDatabase, hasRealPostgres } from '../payments/fixtures/realPostgres.js'
import { ALL_SQL, UNIFIED, beforeFile, helpers, draftAndConfirm } from './smsHarness.js'

vi.setConfig({ testTimeout: 180_000, hookTimeout: 600_000 })
let pool, drop, h

describe.skipIf(!hasRealPostgres)('Bulk SMS under real concurrency', () => {
  beforeAll(async () => {
    ({ pool, drop } = await createTestDatabase(ALL_SQL, { beforeFile })); h = helpers((s, p) => pool.query(s, p), 3)
    await h.openPlatform()
  })
  afterAll(async () => { await drop?.() })
  const balanced = async () => expect(await h.q('select * from sms_wallet_mismatches()')).toEqual([])
  const ready = async (people, kobo) => { const b = await h.ready(await h.business(), kobo); const ids = []; for (let i = 0; i < people; i++) ids.push(await h.client(b)); await h.consent(b, ids); return { b, ids } }

  it('20 campaigns racing for money for 5: exactly 5 are confirmed and nothing goes below zero', async () => {
    const { b, ids } = await ready(2, 10_000)
    const out = await Promise.all(Array.from({ length: 20 }, () => draftAndConfirm(h, b, { ids })))
    expect(out.filter((c) => c.result.ok).length).toBe(5)
    expect(out.filter((c) => c.result.reason === 'insufficient_balance').length).toBe(15)
    expect(await h.wallet(b)).toEqual({ available: 0, reserved: 10_000 }); await balanced()
    await h.q(`update sms_campaigns set status = 'paused' where business_id = $1`, [b.id])
  })
  it('one campaign confirmed 15 times at once reserves once', async () => {
    const { b, ids } = await ready(2, 100_000); const c = await draftAndConfirm(h, b, { ids, expected: 1 })
    const go = () => h.one('select sms_confirm_campaign($1,1,null,$2,$3,2000) r', [c.id, 'T', JSON.stringify(c.rows)]).then((r) => r.r)
    const out = await Promise.all(Array.from({ length: 15 }, go))
    expect(out.every((r) => r.ok)).toBe(true); expect(out.filter((r) => !r.repeated).length).toBe(1)
    expect(await h.wallet(b)).toEqual({ available: 98_000, reserved: 2000 })
    await h.q(`update sms_campaigns set status = 'paused' where id = $1`, [c.id])
  })
  it.skipIf(UNIFIED)('12 webhooks and callbacks for one recharge credit once', async () => {
    const b = await h.ready(await h.business(), 0); const r = (await h.one(`select sms_start_recharge($1,'ch_sms_race0001',null,200000,0.1,'O') r`, [b.id])).r
    await h.q(`insert into payment_intents (reference, application, purpose, business_id, entity_type, entity_id, expected_amount, provider) values ('ch_sms_race0001','carehub','sms_wallet_recharge',$1,'sms_recharge',$2,220000,'paystack')`, [b.id, r.id])
    const out = await Promise.all(Array.from({ length: 12 }, () => h.one(`select settle_payment_intent('ch_sms_race0001','paystack','T1',220000,'NGN') r`).then((x) => x.r.outcome)))
    expect(out.filter((o) => o === 'settled').length).toBe(1); expect((await h.wallet(b)).available).toBe(200_000)
  })
  it.skipIf(UNIFIED)('purchases from the business wallet racing each other and a withdrawal: no money is spent twice', async () => {
    await h.q('update sms_platform_settings set wallet_pay_enabled = true'); const b = await h.fund(await h.ready(await h.business(), 0), 1_000_000), actor = h.uid()
    const buy = (request) => h.one('select sms_pay_from_business_wallet($1,$2,null,200000,$3,$4) r', [request, b.id, actor, b.email]).then((x) => x.r)
    const same = h.uid(), repeated = await Promise.all(Array.from({ length: 12 }, () => buy(same))); expect(repeated.every((r) => r.ok)).toBe(true); expect(repeated.filter((r) => !r.repeated).length).toBe(1); expect(await h.businessWallet(b)).toBe(800_000)
    // A withdrawal, reduced to what it does under its lock.
    const withdraw = async () => { const c = await pool.connect(); try { await c.query('begin'); const w = (await c.query('select available_balance a from business_wallets where business_id = $1 for update', [b.id])).rows[0]; if (Number(w.a) < 300_000) { await c.query('rollback'); return false } await c.query('update business_wallets set available_balance = available_balance - 300000 where business_id = $1', [b.id]); await c.query(`insert into business_wallet_transactions (business_id, type, amount, reference, status) values ($1,'withdrawal',-300000,gen_random_uuid()::text,'confirmed')`, [b.id]); await c.query('commit'); return true } finally { c.release() } }
    const [bought, out] = await Promise.all([Promise.all(Array.from({ length: 15 }, () => buy(h.uid()))), Promise.all([withdraw(), withdraw()])])
    const n = bought.filter((r) => r.ok).length, left = 800_000 - n * 200_000 - out.filter(Boolean).length * 300_000; expect(left).toBeGreaterThanOrEqual(0); expect(left).toBeLessThan(200_000); expect(await h.businessWallet(b)).toBe(left)
    expect((await h.wallet(b)).available).toBe((n + 1) * 200_000); expect(bought.filter((r) => !r.ok).every((r) => r.reason === 'insufficient')).toBe(true); await balanced()
  })
  it('8 workers, cancels, pauses and repeated reports: every message goes once and the books balance', async () => {
    const jobs = []
    for (let i = 0; i < 4; i++) { const x = await ready(12, 100_000); jobs.push({ ...x, c: await draftAndConfirm(h, x.b, { ids: x.ids }) }) }
    const sent = []
    const worker = async (w) => {
      for (let round = 0; round < 25; round++) {
        const got = (await h.one('select sms_claim_batches($1, 2) r', [`w${w}`])).r
        for (const b of got) {
          if (!(await h.one('select sms_begin_batch($1,$2) r', [b.batch_id, b.token])).r) continue
          sent.push(...b.recipients.map((r) => r.id))
          const res = JSON.stringify(b.recipients.map((r) => ({ recipient_id: r.id, outcome: 'accepted', provider_message_id: `m_${r.id}` })))
          await Promise.all([1, 2].map(() => h.one('select sms_finish_batch($1,$2,$3) r', [b.batch_id, b.token, res])))
          await Promise.all(b.recipients.flatMap((r) => [1, 2, 3].map(() => h.one(`select sms_record_delivery('sendozi',$1,$2,'delivered','delivered',null,now(),'webhook') r`, [`e_${r.id}`, `m_${r.id}`]))))
        }
      }
    }
    // The browser action checks the person; here its owner is set for the one connection that cancels.
    const cancel = async (j) => {
      const c = await pool.connect()
      try { await c.query('begin'); await c.query(`select set_config('request.jwt.claim.sub', gen_random_uuid()::text, true), set_config('request.jwt.claim.email', $1, true)`, [j.b.email]); await c.query(`select sms_campaign_action($1,$2,'cancel')`, [j.b.id, j.c.id]); await c.query('commit') } catch { await c.query('rollback') } finally { c.release() }
    }
    await Promise.all([...Array.from({ length: 8 }, (_, i) => worker(i)), cancel(jobs[0])])
    expect(new Set(sent).size).toBe(sent.length)
    for (const j of jobs) {
      const c = await h.one('select status, charged_kobo::int charged, reserved_kobo::int reserved from sms_campaigns where id = $1', [j.c.id])
      const n = Number((await h.one(`select count(*) n from sms_recipients where campaign_id = $1 and status = 'delivered'`, [j.c.id])).n)
      expect(c).toMatchObject({ reserved: 0, charged: n * 1000 }); expect(['completed', 'cancelled']).toContain(c.status)
    }
    expect(Number((await h.one('select count(*) n from sms_delivery_events')).n)).toBe(sent.length)
    await balanced()
  })
})
