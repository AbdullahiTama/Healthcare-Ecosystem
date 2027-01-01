// @vitest-environment node
// Buying SMS credit with business wallet money (carehub_20270446): the database function, and /api/sms with the real PIN check.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { hashPin } from '../../../../../packages/shared-payments/src/index.js'
import { getTemplate } from '../../../../../packages/shared-email/src/templates/index.js'
import { createSmsDatabase, helpers, M } from './smsHarness.js'
import { smsClient } from './smsClient.js'

const box = vi.hoisted(() => ({ service: null, locked: [] }))
vi.mock('../../../../carehub/api/_lib/supabase.js', () => ({ supabase: { from: (...a) => box.service.from(...a), rpc: (...a) => box.service.rpc(...a) } }))
vi.mock('../../../../carehub/api/_lib/settlementEffects.js', () => ({ runSettlementEffects: async () => {} }))
vi.mock('../../../../carehub/api/_lib/payments.js', () => ({ getPaystackProvider: () => null, paymentLogger: { info() {}, warn() {}, error() {} } }))
vi.mock('../../../../carehub/api/_lib/securityMailer.js', () => ({ getSecurityMailer: async () => ({ sendPinLocked: async (m) => { box.locked.push(m.to) } }) }))
const { createSmsHandler } = await import('../../../../carehub/api/_handlers/sms.js')

const USER = '00000000-0000-4000-8000-0000000000aa', SALT = 'ab'.repeat(16)
const quiet = { info() {}, warn() {}, error() {} }
let db, h, callRpc, pinRow
const pay = async (b, over = {}) => (await h.one('select sms_pay_from_business_wallet($1,$2,$3,$4,$5,$6) r', [over.request ?? h.uid(), b.id, over.package ?? null, over.package ? null : over.amount ?? 200_000, USER, over.email ?? b.email])).r
const ready = async (kobo, opts) => h.fund(await h.ready(await h.business(), 0), kobo, opts)
const setting = (sql) => h.q(`update sms_platform_settings set ${sql}`)
const rows = async (b) => ({ debits: (await h.q(`select amount, reference from business_wallet_transactions where business_id = $1 and type = 'sms_credit'`, [b.id])), credits: (await h.q(`select available_delta_kobo::int amount, reference from sms_wallet_transactions where business_id = $1 and type = 'recharge'`, [b.id])) })
const untouched = async (b, wallet) => { expect(await h.businessWallet(b)).toBe(wallet); expect((await h.wallet(b)).available).toBe(0); expect(await rows(b)).toEqual({ debits: [], credits: [] }) }
const view = async (b, email = b.email) => (await callRpc('sms_wallet_view', { p_business: b.id }, email)).data

beforeAll(async () => {
  db = await createSmsDatabase(); h = helpers((s, p) => db.query(s, p), 9); await h.openPlatform(); await setting('wallet_pay_enabled = true')
  ;({ callRpc, service: box.service } = await smsClient(db))
  // The PIN functions are the payment engine's own and tested there; here they keep one row, as withdrawal_pins does.
  const rpc = box.service.rpc
  box.service.rpc = async (name, args) => {
    if (name === 'get_withdrawal_pin') return { data: pinRow ? [{ ...pinRow }] : [], error: null }
    if (name === 'verify_withdrawal_pin') { const ok = args.p_pin_hash === pinRow.pin_hash; pinRow.failed_attempts = ok ? 0 : pinRow.failed_attempts + 1; if (pinRow.failed_attempts >= 5) pinRow.locked_until = new Date(Date.now() + 9e5).toISOString(); return { data: ok, error: null } }
    return rpc(name, args)
  }
}, 240_000)
beforeEach(async () => { pinRow = { pin_hash: hashPin('2468', SALT), pin_salt: SALT, failed_attempts: 0, locked_until: null }; box.locked = []; await db.exec('truncate sms_alerts, email_outbox cascade') })

describe('the purchase', () => {
  it('moves the money and the credit together, under one reference, and tells the owner', async () => {
    const b = await ready(1_000_000); const r = await pay(b)
    expect(r).toMatchObject({ ok: true, repeated: false, paid_kobo: 200_000, credited_kobo: 200_000, available_kobo: 200_000, wallet_kobo: 800_000 })
    expect(await h.businessWallet(b)).toBe(800_000); expect((await h.wallet(b)).available).toBe(200_000)
    expect(await rows(b)).toEqual({ debits: [{ amount: -200_000, reference: r.reference }], credits: [{ amount: 200_000, reference: `sms:recharge:${r.reference}` }] })
    const [m] = await h.q('select to_email, subject, template_key, payload from email_outbox'); expect(m).toMatchObject({ to_email: b.email, payload: { paid: 'NGN 2,000.00', wallet_balance: 'NGN 8,000.00', sms_balance: 'NGN 2,000.00' } })
    expect(getTemplate(m.template_key, 'carehub')(m.payload)).toContain('NGN 2,000.00')
    expect(await h.q('select * from sms_wallet_mismatches()')).toEqual([])
    expect((await view(b)).recharges[0]).toMatchObject({ source: 'business_wallet', status: 'settled', amount_kobo: 200_000, fee_kobo: 0 })
  })
  it('the same request again returns the first result, even after it is switched off, and cannot be reused for something else', async () => {
    const b = await ready(1_000_000), request = h.uid(); const first = await pay(b, { request }); await setting('wallet_pay_enabled = false')
    try { expect(await pay(b, { request })).toMatchObject({ ok: true, repeated: true, reference: first.reference, paid_kobo: 200_000 }) } finally { await setting('wallet_pay_enabled = true') }
    await expect(pay(b, { request, amount: 300_000 })).rejects.toThrow(/already used/); const other = await ready(1_000_000); await expect(pay(other, { request })).rejects.toThrow(/already used/)
    expect(await h.businessWallet(b)).toBe(800_000); await untouched(other, 1_000_000)
  })
  it('a package charges its price and gives its credit; the server decides both', async () => {
    const b = await ready(1_000_000); const id = (await h.one(`insert into sms_packages (name, price_kobo, credit_kobo, active) values ('Bonus', 500000, 550000, true) returning id`)).id
    expect(await pay(b, { package: id })).toMatchObject({ paid_kobo: 500_000, credited_kobo: 550_000 }); await h.q('update sms_packages set active = false'); await expect(pay(b, { package: id })).rejects.toThrow(/package_unavailable/)
  })
  it('refuses amounts outside the limits, including negative ones', async () => {
    const b = await ready(100_000_000); for (const amount of [-200_000, 0, 9_999, 10_000_001]) await expect(pay(b, { amount })).rejects.toThrow(/invalid_amount/); await untouched(b, 100_000_000)
  })
})

describe('only money that is really there', () => {
  it('not more than is available, not held money, and not without a wallet', async () => {
    const b = await ready(150_000, { held: 900_000 }); expect(await pay(b)).toEqual({ ok: false, reason: 'insufficient', spendable_kobo: 150_000 }); await untouched(b, 150_000)
    expect(await pay(await h.ready(await h.business(), 0))).toMatchObject({ ok: false, reason: 'insufficient', spendable_kobo: 0 })
  })
  it('money the wallet\'s own ledger does not explain cannot become credit', async () => {
    const b = await ready(250_000, { unexplained: 500_000 }); expect((await view(b)).recharge.wallet).toMatchObject({ spendable_kobo: 250_000, balance_kobo: 750_000 })
    expect(await pay(b, { amount: 300_000 })).toMatchObject({ ok: false, reason: 'insufficient', spendable_kobo: 250_000 }); await untouched(b, 750_000)
    expect(await pay(b, { amount: 250_000 })).toMatchObject({ ok: true }); expect(await pay(b, { amount: 10_000 })).toMatchObject({ ok: false, spendable_kobo: 0 })
    const none = await ready(0, { unexplained: 500_000 }); expect(await pay(none)).toMatchObject({ ok: false, spendable_kobo: 0 })
  })
  it('counts the way the wallet reconciliation counts: pending rows and releases explain nothing', async () => {
    const b = await ready(300_000); await h.q(`insert into business_wallet_transactions (business_id, type, amount, reference, status) values ($1,'refund',900000,null,'pending'), ($1,'shop_release',900000,$2,'confirmed')`, [b.id, `shoprl_${b.id}`])
    expect(await pay(b, { amount: 400_000 })).toMatchObject({ ok: false, spendable_kobo: 300_000 })
  })
  it('a daily limit over 24 hours, per business', async () => {
    await setting('wallet_pay_daily_cap_kobo = 500000'); try {
      const b = await ready(2_000_000); await pay(b, { amount: 400_000 }); expect(await pay(b)).toEqual({ ok: false, reason: 'daily_limit', left_kobo: 100_000 }); expect(await pay(b, { amount: 100_000 })).toMatchObject({ ok: true })
      await h.q(`update sms_wallet_recharges set created_at = now() - interval '25 hours' where business_id = $1`, [b.id]); expect(await pay(b)).toMatchObject({ ok: true })
    } finally { await setting('wallet_pay_daily_cap_kobo = 10000000') }
  })
})

describe('who and when', () => {
  it('starts off, needs a test business while the provider is in test mode, and an active business', async () => {
    const b = await ready(1_000_000), fresh = await h.fund(await h.business(), 1_000_000)
    expect((await h.one(`select column_default d from information_schema.columns where table_name = 'sms_platform_settings' and column_name = 'wallet_pay_enabled'`)).d).toBe('false')
    await setting('wallet_pay_enabled = false'); expect(await pay(b)).toEqual({ ok: false, reason: 'not_open' }); await setting('wallet_pay_enabled = true'); expect(await pay(fresh)).toEqual({ ok: false, reason: 'not_open' }); expect((await view(b)).recharge.wallet.enabled).toBe(true)
    await h.q(`update businesses set status = 'suspended' where id = $1`, [b.id]); expect(await pay(b)).toEqual({ ok: false, reason: 'not_open' }); await untouched(b, 1_000_000)
  })
  it('only the login that owns the account: not another owner, not staff, not a staff member called Owner; a branch\'s owner is its parent\'s', async () => {
    const b = await ready(1_000_000), other = await h.business(), staff = await h.staff(b, { canViewSms: true, canManageSmsWallet: true }), co = 'co_owner@x.test'
    await h.q(`insert into staff (business_id, email, full_name, role) values ($1,$2,'Co','Owner')`, [b.id, co])
    for (const email of [other.email, staff, co, '', null]) await expect(h.one('select sms_pay_from_business_wallet($1,$2,null,200000,$3,$4)', [h.uid(), b.id, USER, email])).rejects.toThrow(/account owner/)
    for (const email of [staff, co]) expect((await view(b, email)).recharge.wallet).toMatchObject({ allowed: false, spendable_kobo: null, balance_kobo: null })
    await untouched(b, 1_000_000)
    const branch = await ready(1_000_000); await h.q('update businesses set parent_business_id = $2, email = $3 where id = $1', [branch.id, b.id, b.email]); expect(await pay(branch, { email: b.email.toUpperCase() })).toMatchObject({ ok: true })
  })
  it('the browser cannot call it, nor anything it is built from', async () => {
    const b = await ready(1_000_000); const { error } = await callRpc('sms_pay_from_business_wallet', { p_request: h.uid(), p_business: b.id, p_package: null, p_amount: 200_000, p_actor_id: USER, p_actor_email: b.email }, b.email); expect(error.code).toBe('42501')
    expect(await h.q(`select proname from pg_proc where pronamespace = 'public'::regnamespace and proname in ('sms_pay_from_business_wallet','_sms_is_account_owner','_sms_wallet_pay_open','_sms_business_wallet_spendable','_sms_recharge_terms','_sms_naira') and (has_function_privilege('authenticated', oid, 'execute') or has_function_privilege('anon', oid, 'execute'))`)).toEqual([])
  })
})

describe('when something goes wrong', () => {
  it('if the credit cannot be added, the money does not leave', async () => {
    const b = await ready(1_000_000); await db.exec(`create function boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$; create trigger boom before insert on sms_wallet_transactions for each row execute function boom()`)
    try { await expect(pay(b)).rejects.toThrow(/boom/) } finally { await db.exec('drop trigger boom on sms_wallet_transactions; drop function boom()') }
    await untouched(b, 1_000_000); expect(await h.q('select 1 from sms_wallet_recharges where business_id = $1', [b.id])).toEqual([])
  })
  it('a failed e-mail does not undo the purchase', async () => {
    const b = await ready(1_000_000); await h.q(`update email_event_catalog set event_key = 'gone' where event_key = 'sms_credit_bought'`); try { expect(await pay(b)).toMatchObject({ ok: true }) } finally { await h.q(`update email_event_catalog set event_key = 'sms_credit_bought' where event_key = 'gone'`) }
    expect(await h.businessWallet(b)).toBe(800_000)
  })
  it('the monitor is quiet for a good purchase and critical when either side is missing', async () => {
    const b = await ready(1_000_000), kinds = async () => { await h.q('select sms_monitor_run()'); return (await h.q(`select kind, severity, details from sms_alerts where status <> 'resolved' and category = 'wallet' order by kind`)).map((a) => `${a.kind}:${a.severity}`) }
    const { reference } = await pay(b); expect(await kinds()).toEqual([])
    await h.q('update business_wallet_transactions set amount = -1 where reference = $1', [reference]); expect(await kinds()).toEqual(['wallet_payment_mismatch:critical']); await h.q('update business_wallet_transactions set amount = -200000 where reference = $1', [reference]); expect(await kinds()).toEqual([])
    await h.q(`insert into business_wallet_transactions (business_id, type, amount, reference, status) values ($1,'sms_credit',-5000,'ch_smsbw_lost','confirmed')`, [b.id]); expect(await kinds()).toEqual(['wallet_payment_mismatch:critical']); await h.q(`delete from business_wallet_transactions where reference = 'ch_smsbw_lost'`)
  })
  it('the migration can be run again without changing a setting', async () => {
    await setting('wallet_pay_daily_cap_kobo = 700000'); await db.exec(M('carehub_20270446_sms_wallet_pay')); await db.exec(M('carehub_20270463_sms_automatic_access')); expect(await h.one('select wallet_pay_enabled e, wallet_pay_daily_cap_kobo::int c from sms_platform_settings')).toEqual({ e: true, c: 700_000 }); await setting('wallet_pay_daily_cap_kobo = 10000000')
  })
})

describe('/api/sms pay_wallet', () => {
  const post = async (email, body) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this }, json(x) { this.body = x; return this } }
    const handler = createSmsHandler({ service: box.service, env: {}, log: quiet, userClient: (token) => ({ auth: { getUser: async () => ({ data: { user: { id: USER, email: token } }, error: null }) }, rpc: (n, a) => callRpc(n, a, token) }) })
    await handler({ method: 'POST', headers: email ? { authorization: `Bearer ${email}` } : {}, body: { action: 'pay_wallet', ...body } }, res); return { code: res.statusCode, body: res.body }
  }
  const buy = (b, over = {}, email = b.email) => post(email, { business_id: b.id, amount_kobo: 200_000, request_id: h.uid(), pin: '2468', ...over })
  it('pays with the right PIN, and a repeat of the same request pays once', async () => {
    const b = await ready(1_000_000), request_id = h.uid(); expect(await buy(b, { request_id })).toMatchObject({ code: 200, body: { ok: true, credited_kobo: 200_000 } }); expect((await buy(b, { request_id })).body).toMatchObject({ repeated: true }); expect(await h.businessWallet(b)).toBe(800_000)
  })
  it('nothing moves without a session, with a wrong, missing or unset PIN, and the fifth wrong one locks it and warns the owner', async () => {
    const b = await ready(1_000_000); expect((await buy(b, {}, null)).code).toBe(401); expect((await buy(b, { pin: undefined })).body.code).toBe('invalid_pin'); expect((await buy(b, { pin: 2468 })).body.code).toBe('invalid_pin')
    for (let i = 0; i < 5; i++) expect(await buy(b, { pin: '1111' })).toMatchObject({ code: 403, body: { code: 'pin_incorrect' } })
    expect(box.locked).toEqual([b.email]); expect((await buy(b)).body.code).toBe('pin_locked'); pinRow = null; expect((await buy(b)).body.code).toBe('pin_not_set'); await untouched(b, 1_000_000)
  })
  it('staff who may recharge with Paystack are refused before any PIN is tried, and strangers before that', async () => {
    const b = await ready(1_000_000), staff = await h.staff(b, { canViewSms: true, canManageSmsWallet: true }), other = await h.business()
    expect(await buy(b, { pin: '1111' }, staff)).toMatchObject({ code: 403, body: { code: 'owner_only' } }); expect((await buy(b, {}, other.email)).code).toBe(403); expect(pinRow.failed_attempts).toBe(0); await untouched(b, 1_000_000)
  })
  it('says what is wrong in words, and takes no amount or business it should not', async () => {
    const b = await ready(150_000); expect(await buy(b)).toMatchObject({ code: 409, body: { code: 'insufficient', error: 'Your business wallet can pay up to ₦1,500 right now.' } }); expect((await buy(b, { amount_kobo: 5 })).body.error).toMatch(/limits/)
    for (const bad of [{ amount_kobo: '200000' }, { amount_kobo: 1.5 }, { request_id: 'x' }, { business_id: 'x' }, { package_id: 'x' }]) expect((await buy(b, bad)).code).toBe(400); await untouched(b, 150_000)
  })
})
