import { describe, it, expect, vi } from 'vitest'
import { createSettlementEffects, flushBounded } from '../index.js'

// The best-effort effects after a settlement: every branch must either send exactly the right email or quietly do nothing, and none may
// ever throw into the settlement that already committed.
function fake({ tables = {}, users = {}, authThrows = false } = {}) {
  const inserts = []
  const from = (table) => {
    const st = { filters: [] }
    const rows = () => (tables[table] || []).filter((r) => st.filters.every(([k, v]) => r[k] === v))
    const b = {
      select: () => b,
      eq: (k, v) => { st.filters.push([k, v]); return b },
      insert: async (row) => { inserts.push([table, row]); return { error: null } },
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
    }
    return b
  }
  return { from, rpc: async () => ({}), inserts, auth: { admin: { getUserById: async (id) => { if (authThrows) throw new Error('auth down'); return { data: { user: users[id] || null } } } } } }
}
const setup = (opts = {}, send) => {
  const sent = []
  const sb = fake(opts)
  const logger = { error: vi.fn() }
  const run = createSettlementEffects({ supabase: sb, send: send || (async (m) => { sent.push(m) }), logger })
  return { run, sent, sb, logger }
}
const settled = (purpose, intent) => ({ outcome: 'settled', purpose, intent })
const intent = (over = {}) => ({ reference: 'ref_00000001', customer_id: 'u1', entity_id: 'e1', business_id: 'b1', expected_amount: 500000, metadata: { coins: 5 }, ...over })

describe('effects: the paths around the happy ones', () => {
  it('a user lookup that THROWS is the same as no email address: nothing is sent and nothing throws', async () => {
    const { run, sent } = setup({ authThrows: true })
    for (const p of ['wallet_topup', 'creator_subscription', 'consultation']) await expect(run(settled(p, intent()))).resolves.toBeUndefined()
    expect(sent).toEqual([])
  })

  it('a payer with no email address gets no email (top-up, subscription, consultation)', async () => {
    const { run, sent } = setup({ users: { u1: { email: null } } })
    for (const p of ['wallet_topup', 'creator_subscription', 'consultation']) await run(settled(p, intent()))
    expect(sent).toEqual([])
  })

  it('subscription: the creator name and the number of coins go into one email, keyed by the reference', async () => {
    const { run, sent } = setup({ users: { u1: { email: 'a@b.com' } }, tables: { profiles: [{ id: 'e1', display_name: 'Dr Obi', full_name: 'Obi' }, { id: 'u1', full_name: 'Ada' }] } })
    await run(settled('creator_subscription', intent({ metadata: { coins: 8 } })))
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ templateKey: 'subscription_created', toEmail: 'a@b.com', idempotencyKey: 'subscription-started:ref_00000001' })
    expect(sent[0].payload).toMatchObject({ fullName: 'Ada', plan: '8 CareCoins', businessName: 'Dr Obi' })
  })

  it('subscription with no profiles on file still sends, with neutral names', async () => {
    const { run, sent } = setup({ users: { u1: { email: 'a@b.com' } } })
    await run(settled('creator_subscription', intent()))
    expect(sent[0].payload).toMatchObject({ fullName: 'There', businessName: 'Creator' })
  })

  it('consultation: one confirmation to the patient, keyed by the reference', async () => {
    const { run, sent } = setup({ users: { u1: { email: 'a@b.com', user_metadata: { full_name: 'Ada' } } } })
    await run(settled('consultation', intent()))
    expect(sent[0]).toMatchObject({ templateKey: 'consultation_confirmed', toEmail: 'a@b.com', idempotencyKey: 'consultation-confirmed:ref_00000001' })
    expect(sent[0].payload.fullName).toBe('Ada')
  })

  it('booking: the business is told even if the client has no email; a missing appointment does nothing', async () => {
    const appt = { id: 'e1', business_id: 'b1', client_name: 'Ada', date: '2026-10-10', time: '10:00', fee_amount: 100000, client_email: null, client_id: null, service: 'Checkup', source: 'carefind' }
    const { run, sent, sb } = setup({ tables: { appointments: [appt] } })
    await run(settled('booking', intent()))
    expect(sb.inserts.map(([t, r]) => [t, r.kind])).toEqual([['staff_notifications', 'booking_paid']])
    expect(sent).toEqual([])
    const none = setup({})
    await none.run(settled('booking', intent()))
    expect(none.sb.inserts).toEqual([])
    expect(none.sent).toEqual([])
  })

  it('booking: the client address is read from the clients table when the appointment has none, and a CareHub appointment uses its own template', async () => {
    const appt = { id: 'e1', business_id: 'b1', client_name: 'Ada', date: '2026-10-10', time: '10:00', fee_amount: 100000, client_email: null, client_id: 'c1', service: null, source: 'carehub' }
    const { run, sent } = setup({ tables: { appointments: [appt], clients: [{ id: 'c1', email: 'ada@x.com' }], businesses: [{ id: 'b1', name: 'Clinic' }] } })
    await run(settled('appointment', intent()))                // a CareHub appointment and a CareFind booking share one effect
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ templateKey: 'appointment_confirmed', toEmail: 'ada@x.com', sourceId: 'e1' })
    expect(sent[0].payload).toMatchObject({ businessName: 'Clinic', service: 'Consultation', staffName: '' })
  })

  it('booking: an address that is not an address is not mailed', async () => {
    const appt = { id: 'e1', business_id: 'b1', client_name: 'Ada', date: 'd', time: 't', fee_amount: 1, client_email: 'not-an-address', client_id: null, source: 'carefind' }
    const { run, sent } = setup({ tables: { appointments: [appt] } })
    await run(settled('booking', intent()))
    expect(sent).toEqual([])
  })

  it('plan renewal: the owner is told; a business with no address (or none at all) is not', async () => {
    const { run, sent } = setup({ tables: { businesses: [{ id: 'b1', name: 'Clinic', plan: 'Pro', plan_expires_at: '2027-01-02T00:00:00Z', owner_name: 'Ada', owner_email: 'o@x.com' }] } })
    await run(settled('plan_renewal', intent()))
    expect(sent[0]).toMatchObject({ templateKey: 'subscription_created', toEmail: 'o@x.com' })
    expect(sent[0].payload).toMatchObject({ fullName: 'Ada', plan: 'Pro', businessName: 'Clinic' })
    expect(sent[0].payload.expiryDate).toMatch(/2027/)
    const none = setup({ tables: { businesses: [{ id: 'b1', name: 'Clinic' }] } })
    await none.run(settled('plan_renewal', intent()))
    const missing = setup({})
    await missing.run(settled('plan_renewal', intent()))
    expect(none.sent).toEqual([]); expect(missing.sent).toEqual([])
  })

  it('shop order: the vendor is told (with a link to the order) and the customer confirmation carries the order id (its "Track your order" link)', async () => {
    const order = { id: 'o1', order_ref: 'CF-123456', total_kobo: 560000, delivery_address: '1 Marina, Lagos', delivery_email: 'ada@example.com', customer_name: 'Ada' }
    const { run, sent, sb } = setup({ tables: { shop_orders: [order] } })
    await run({ outcome: 'settled', purpose: 'shop_order', order_id: 'o1', order_ref: 'CF-123456', vendor_business_id: 'b1', total_kobo: 560000 })
    expect(sb.inserts).toContainEqual(['staff_notifications', expect.objectContaining({ business_id: 'b1', kind: 'shop_order_paid', link: '/dashboard/ecommerce/orders/o1' })])
    expect(sent).toEqual([expect.objectContaining({
      templateKey: 'order_confirmation', toEmail: 'ada@example.com', idempotencyKey: 'order-confirmation:o1',
      payload: expect.objectContaining({ orderId: 'o1', orderRef: 'CF-123456', totalNaira: 5600 }),
    })])
  })

  it('a business website guest order: the confirmation is the business\'s and links to the guest\'s order page on the website', async () => {
    const order = { id: 'o2', order_ref: 'CF-654321', total_kobo: 160000, delivery_address: null, delivery_email: 'ngozi@example.com', customer_name: 'Ngozi', source_channel: 'business_website', vendor_business_id: 'b1' }
    const { run, sent } = setup({ tables: {
      shop_orders: [order], businesses: [{ id: 'b1', name: 'Kemi Pharmacy' }],
      shop_order_guest_access: [{ order_id: 'o2', reference: 'WO-0123456789ABCDEF0123', website_id: 'w1' }],
      business_websites: [{ id: 'w1', slug: 'kemi' }],
    } })
    await run({ outcome: 'settled', purpose: 'shop_order', order_id: 'o2', order_ref: 'CF-654321', vendor_business_id: 'b1', total_kobo: 160000 })
    expect(sent).toEqual([expect.objectContaining({
      templateKey: 'order_confirmation', toEmail: 'ngozi@example.com',
      payload: expect.objectContaining({ businessName: 'Kemi Pharmacy', orderPath: '/site/kemi/order-success/WO-0123456789ABCDEF0123' }),
    })])
  })

  it('a CareFind Shop order keeps the CareFind confirmation, with no website link', async () => {
    const order = { id: 'o3', order_ref: 'CF-1', total_kobo: 1000, delivery_email: 'ada@example.com', source_channel: 'carefind', vendor_business_id: 'b1' }
    const { run, sent } = setup({ tables: { shop_orders: [order], businesses: [{ id: 'b1', name: 'Kemi Pharmacy' }] } })
    await run({ outcome: 'settled', purpose: 'shop_order', order_id: 'o3', order_ref: 'CF-1', vendor_business_id: 'b1', total_kobo: 1000 })
    expect(sent[0].payload).toMatchObject({ businessName: 'CareFind' })
    expect(sent[0].payload).not.toHaveProperty('orderPath')
  })

  it('business wallet top-up: the owner is told the wallet was credited, with the new balance, keyed by the reference', async () => {
    const { run, sent } = setup({
      tables: {
        businesses: [{ id: 'b1', name: 'Sunrise Clinic', owner_name: 'Ada', owner_email: 'ada@example.com', email: 'biz@example.com' }],
        business_wallets: [{ business_id: 'b1', available_balance: 1500000 }],
      },
    })
    await run(settled('business_wallet_topup', intent({ reference: 'ref_topup_1' })))
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      templateKey: 'business_wallet_topup', toEmail: 'ada@example.com',
      subject: 'CareHub: wallet topped up', idempotencyKey: 'wallet-topped-up:ref_topup_1',
    })
    expect(sent[0].payload).toMatchObject({ fullName: 'Ada', businessName: 'Sunrise Clinic', reference: 'ref_topup_1' })
    expect(sent[0].payload.amount).toContain('5,000')
    expect(sent[0].payload.newBalance).toContain('15,000')
  })

  it('business wallet top-up: falls back to the business email; no address anywhere sends nothing; a wallet not yet visible still sends', async () => {
    const fallback = setup({ tables: { businesses: [{ id: 'b1', owner_name: 'Ada', owner_email: null, email: 'biz@example.com' }] } })
    await fallback.run(settled('business_wallet_topup', intent()))
    expect(fallback.sent[0]).toMatchObject({ templateKey: 'business_wallet_topup', toEmail: 'biz@example.com' })
    expect(fallback.sent[0].payload.newBalance).toBe('')

    const noWallet = setup({ tables: { businesses: [{ id: 'b1', owner_email: 'ada@example.com' }] } })
    await noWallet.run(settled('business_wallet_topup', intent()))
    expect(noWallet.sent).toHaveLength(1)

    const none = setup({ tables: { businesses: [{ id: 'b1', owner_email: null, email: null }] } })
    await none.run(settled('business_wallet_topup', intent()))
    expect(none.sent).toEqual([])
    const missing = setup({})
    await missing.run(settled('business_wallet_topup', intent()))
    expect(missing.sent).toEqual([])
  })

  it('a send that throws is logged with the template and never propagates (the settlement stands)', async () => {
    const { run, logger } = setup({ users: { u1: { email: 'a@b.com' } } }, async () => { throw new Error('smtp down') })
    await expect(run(settled('wallet_topup', intent()))).resolves.toBeUndefined()
    expect(logger.error).toHaveBeenCalledWith('settlement.email.failed', { template: 'payment_success', message: 'smtp down' })
  })
})

describe('effects: a confirmation that cannot be queued leaves a trace in the database', () => {
  // A confirmation that failed to queue used to leave only a line in a serverless log that no longer exists. The failure is
  // now an email_logs row, so "settled but never queued" is a query.
  it('records the failure in email_logs (no outbox row, stage enqueue) without the recipient address, and still never throws', async () => {
    const { run, sb } = setup({ users: { u1: { email: 'ada@example.com' } } }, async () => { throw new Error('EMAIL_FROM is not configured') })
    await expect(run(settled('wallet_topup', intent()))).resolves.toBeUndefined()

    const logged = sb.inserts.filter(([table]) => table === 'email_logs')
    expect(logged).toHaveLength(1)
    expect(logged[0][1]).toMatchObject({
      outbox_id: null,
      // email_logs.event_type is CHECK-constrained to a fixed list that has no 'enqueue_failed'
      event_type: 'failed',
      metadata: { stage: 'enqueue', template_key: 'payment_success', idempotency_key: 'payment-success:ref_00000001' },
    })
    expect(logged[0][1].detail).toContain('EMAIL_FROM is not configured')
    expect(JSON.stringify(logged)).not.toContain('ada@example.com')
  })

  it('a failure to record the failure changes nothing: the settlement still stands', async () => {
    const sb = { ...fake({ users: { u1: { email: 'a@b.com' } } }) }
    const from = sb.from
    sb.from = (table) => (table === 'email_logs' ? { insert: async () => { throw new Error('db down') } } : from(table))
    const logger = { error: vi.fn() }
    const run = createSettlementEffects({ supabase: sb, send: async () => { throw new Error('queue down') }, logger })
    await expect(run(settled('wallet_topup', intent()))).resolves.toBeUndefined()
    expect(logger.error).toHaveBeenCalledWith('settlement.email.failed', { template: 'payment_success', message: 'queue down' })
  })

  it('says so when the failure could not be recorded either (supabase-js returns { error }, it does not throw)', async () => {
    const sb = { ...fake({ users: { u1: { email: 'a@b.com' } } }) }
    const from = sb.from
    sb.from = (table) => (table === 'email_logs' ? { insert: async () => ({ error: { message: 'permission denied' } }) } : from(table))
    const logger = { error: vi.fn() }
    const run = createSettlementEffects({ supabase: sb, send: async () => { throw new Error('queue down') }, logger })
    await expect(run(settled('wallet_topup', intent()))).resolves.toBeUndefined()
    expect(logger.error).toHaveBeenCalledWith('settlement.email.failure_not_recorded', { template: 'payment_success', message: 'permission denied' })
  })

  it('a send that succeeds records nothing', async () => {
    const { run, sb } = setup({ users: { u1: { email: 'a@b.com' } } })
    await run(settled('wallet_topup', intent()))
    expect(sb.inserts.filter(([table]) => table === 'email_logs')).toEqual([])
  })
})

describe('flushBounded', () => {
  it('waits for a flush that finishes in time', async () => {
    let done = false
    await flushBounded(async () => { await new Promise((r) => setTimeout(r, 10)); done = true }, { timeoutMs: 500 })
    expect(done).toBe(true)
  })

  it('gives up on a flush that hangs, so a slow provider cannot hold the payment response', async () => {
    const started = Date.now()
    await flushBounded(() => new Promise(() => {}), { timeoutMs: 30 })
    expect(Date.now() - started).toBeLessThan(400)
  })

  it('logs and swallows a flush that fails, and a rejection after the deadline is not left unhandled', async () => {
    const logger = { error: vi.fn() }
    await expect(flushBounded(async () => { throw new Error('provider 500') }, { logger })).resolves.toBeUndefined()
    expect(logger.error).toHaveBeenCalledWith('settlement.flush.failed', { message: 'provider 500' })

    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    await flushBounded(() => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 40)), { timeoutMs: 10 })
    await new Promise((r) => setTimeout(r, 80))
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
  })
})
