// @vitest-environment node
// The one business wallet after the switch-over (carehub_20270465): money in, charges, refunds, plans, earnings, what people see, administrators.
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createSmsDatabase, draftAndConfirm, M } from '../sms/smsHarness.js'
import { ADMIN, walletHelpers } from './walletHarness.js'

let db, h
beforeAll(async () => {
  db = await createSmsDatabase(); h = walletHelpers(db)
  await h.q(`insert into businesses (name, email, is_platform_admin) values ('CareHub', $1, true)`, [ADMIN])
  await h.openPlatform(); expect(await h.cutover()).toMatchObject({ status: 'done' })
})
afterEach(async () => { expect(await h.balanced()).toEqual({ wrong: [], drift: [] }) })
const rich = async (kobo = 100_000, over) => { const b = await h.business(over); if (kobo) await h.topup(b, kobo); return b }

describe('money in', () => {
  it('a verified payment credits what was chosen, without the fee, once', async () => {
    const b = await rich(0), t = await h.topup(b, 500_000)
    expect(t.result).toMatchObject({ outcome: 'settled', credited_kobo: 500_000, fee_kobo: 50_000 }); expect(await t.go()).toMatchObject({ outcome: 'already_settled' })
    expect(await h.money(b)).toEqual({ s: 500_000, r: 0, a: 0, h: 0 })
  })
  it('an unpaid, short, overpaid or foreign-currency payment credits nothing', async () => {
    const b = await rich(0); await h.topup(b, 100_000, { settle: false })
    for (const [o, reason] of [[{ paid: 100_000 }, 'amount_mismatch'], [{ paid: 111_680 }, 'amount_mismatch'], [{ currency: 'USD' }, 'currency_mismatch']]) expect((await h.topup(b, 100_000, o)).result).toMatchObject({ outcome: 'needs_refund', reason })
    expect(await h.money(b)).toEqual({ s: 0, r: 0, a: 0, h: 0 })
  })
  it('the same payment can never become a second credit under another reference row', async () => {
    const b = await rich(0), t = await h.topup(b, 100_000)
    await expect(h.q(`select _bw_post($1,'topup','funding',5,5,0,$2,'Again')`, [b.id, t.ref])).rejects.toThrow(/already used/); expect((await h.money(b)).s).toBe(100_000)
  })
})

describe('charging', () => {
  it('takes the amount once per reference and names the service', async () => {
    const b = await rich(); const first = await h.charge(b, 'advertising', 30_000, 'ad_1', 'Front page, 7 days')
    expect(first).toMatchObject({ ok: true, repeated: false, spendable_kobo: 70_000 }); expect(await h.charge(b, 'advertising', 30_000, 'ad_1', 'Front page, 7 days')).toMatchObject({ ok: true, repeated: true })
    expect((await h.money(b)).s).toBe(70_000)
    expect(await h.one(`select type, category, amount, description, spendable_after::int s from business_wallet_transactions where reference = 'ad_1'`)).toEqual({ type: 'service_charge', category: 'advertising', amount: -30_000, description: 'Front page, 7 days', s: 70_000 })
  })
  it('a used reference cannot carry another amount, service or business', async () => {
    const a = await rich(), b = await rich(); await h.charge(a, 'premium', 1000, 'pr_1')
    await expect(h.charge(a, 'premium', 2000, 'pr_1')).rejects.toThrow(/already used/); await expect(h.charge(b, 'premium', 1000, 'pr_1')).rejects.toThrow(/already used/)
    await expect(h.charge(a, 'advertising', 1000, 'pr_1')).rejects.toThrow(/already used/)
  })
  it('refuses too little money, a closed business, a made-up service and amounts that are not charges', async () => {
    const b = await rich(1000 * 10), closed = await rich(10_000, { status: 'active' }); await h.q(`update businesses set status = 'suspended' where id = $1`, [closed.id])
    expect(await h.charge(b, 'premium', 10_001, 'x1')).toEqual({ ok: false, reason: 'insufficient', spendable_kobo: 10_000 }); expect(await h.charge(closed, 'premium', 1, 'x2')).toEqual({ ok: false, reason: 'business_not_active' })
    for (const bad of [0, -500, null]) await expect(h.charge(b, 'premium', bad, 'x3')).rejects.toThrow(/Invalid charge/); await expect(h.charge(b, 'refunds', 1, 'x4')).rejects.toThrow(/Unknown service/); await expect(h.charge(b, 'premium', 1, ' ')).rejects.toThrow(/Invalid charge/)
    expect((await h.money(b)).s).toBe(10_000)
  })
  it('never touches customers\' money, however much of it there is', async () => {
    const b = await h.business(); await h.fund(b, 900_000, { held: 50_000 })
    expect(await h.charge(b, 'advertising', 100, 'own_1')).toMatchObject({ ok: false, reason: 'insufficient', spendable_kobo: 0 }); expect(await h.money(b)).toEqual({ s: 0, r: 0, a: 900_000, h: 50_000 })
  })
  it('gives back only what that service charged, and never more', async () => {
    const b = await rich(); await h.charge(b, 'advertising', 30_000, 'ad_r'); const back = (service, amount, ref) => h.call('refund_business_wallet_charge($1,$2,$3,$4,$5)', [service, 'ad_r', amount, ref, 'Not shown'])
    expect(await back('sms', 1000, 'rf_0')).toMatchObject({ ok: false, reason: 'charge_not_found' }); expect(await back('advertising', 20_000, 'rf_1')).toMatchObject({ ok: true }); expect(await back('advertising', 20_000, 'rf_1')).toMatchObject({ ok: true, repeated: true })
    expect(await back('advertising', 10_001, 'rf_2')).toEqual({ ok: false, reason: 'more_than_charged', left_kobo: 10_000 }); expect(await back('advertising', 10_000, 'rf_3')).toMatchObject({ ok: true }); expect((await h.money(b)).s).toBe(100_000)
  })
})

describe('Bulk SMS and another service on one balance', () => {
  it('one deposit pays for both, held money is not available to the other, and each sees only its own records', async () => {
    const b = await h.ready(await h.business(), 0); await h.topup(b, 10_000); const ids = []; for (let i = 0; i < 4; i++) ids.push(await h.client(b)); await h.consent(b, ids)
    const c = await draftAndConfirm(h, b, { ids }); expect(c.result).toMatchObject({ ok: true, cost_kobo: 4000 }); expect(await h.money(b)).toMatchObject({ s: 6000, r: 4000 })
    expect(await h.charge(b, 'advertising', 6001, 'both_1')).toMatchObject({ ok: false, reason: 'insufficient' }); expect(await h.charge(b, 'advertising', 5000, 'both_2')).toMatchObject({ ok: true, spendable_kobo: 1000 })
    expect((await draftAndConfirm(h, b, { ids })).result).toMatchObject({ ok: false, reason: 'insufficient_balance' })
    expect((await h.as(b.email, 'sms_wallet_view($1)', [b.id])).transactions.map((t) => t.type)).toEqual(['reserve'])
    await h.as(b.email, `sms_campaign_action($1,$2,'cancel')`, [b.id, c.id]); expect(await h.money(b)).toMatchObject({ s: 5000, r: 0 })
  })
  it('the old ways to buy SMS credit are closed', async () => {
    const b = await h.ready(await h.business(), 0); await h.fund(b, 500_000)
    await expect(h.q(`select sms_start_recharge($1,'old_1',null,200000,0.1,'O')`, [b.id])).rejects.toThrow(/recharge_disabled/)
    expect(await h.call('sms_pay_from_business_wallet($1,$2,null,200000,$3,$4)', [h.uid(), b.id, h.uid(), b.email])).toMatchObject({ ok: false }); expect(await h.money(b)).toMatchObject({ s: 0, a: 500_000 })
    await expect(h.q('insert into sms_wallets (business_id, available_kobo) values ($1, 5)', [b.id])).rejects.toThrow(/closed/); expect(await h.as(b.email, 'sms_compose_options($1)', [b.id])).toMatchObject({ unified_wallet: true })
  })
})

describe('the CareHub plan', () => {
  const pay = (b, id = h.uid(), naira = 500) => h.call('pay_plan_from_business_wallet($1,$2,1,$3,$4,$5)', [id, b.id, naira, h.uid(), b.email])
  it('charges and renews together, once per request, and the receipt says wallet', async () => {
    const b = await rich(60_000), id = h.uid(); const r = await pay(b, id); expect(r).toMatchObject({ ok: true, repeated: false, spendable_kobo: 10_000 }); expect(await pay(b, id)).toMatchObject({ ok: true, repeated: true })
    expect(await h.q('select payment_method, naira_amount, months from plan_payments where business_id = $1', [b.id])).toEqual([{ payment_method: 'wallet', naira_amount: 500, months: 1 }])
    expect(new Date((await h.one('select plan_expires_at e from businesses where id = $1', [b.id])).e).getTime()).toBeGreaterThan(Date.now() + 27 * 864e5); expect((await h.money(b)).s).toBe(10_000)
  })
  it('too little money renews nothing; a renewal that fails gives the money back', async () => {
    const b = await rich(40_000); expect(await pay(b)).toMatchObject({ ok: false, reason: 'insufficient' }); expect(await h.q('select 1 from plan_payments where business_id = $1', [b.id])).toEqual([])
    const c = await rich(60_000); await db.exec(`create function boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$; create trigger boom before insert on plan_payments for each row execute function boom()`)
    try { await expect(pay(c)).rejects.toThrow(/boom/) } finally { await db.exec('drop trigger boom on plan_payments; drop function boom()') }
    expect((await h.money(c)).s).toBe(60_000)
  })
})

describe('moving earnings', () => {
  const move = (b, kobo, { id = h.uid(), email = b.email } = {}) => h.call('business_wallet_move_earnings($1,$2,$3,$4,$5)', [id, b.id, kobo, h.uid(), email])
  it('turns earnings into wallet money once per request, and changes no total', async () => {
    const b = await h.business(); await h.fund(b, 300_000, { held: 20_000 }); const id = h.uid(); expect(await move(b, 100_000, { id })).toMatchObject({ ok: true, repeated: false, spendable_kobo: 100_000 }); expect(await move(b, 100_000, { id })).toMatchObject({ ok: true, repeated: true })
    expect(await h.money(b)).toEqual({ s: 100_000, r: 0, a: 200_000, h: 20_000 }); await expect(move(b, 50_000, { id })).rejects.toThrow(/already used/)
  })
  it('only the owner, only money the records explain, and only up to the daily limit', async () => {
    const b = await h.business(); await h.fund(b, 50_000, { unexplained: 500_000 }); await expect(move(b, 20_000, { email: 'else@x.test' })).rejects.toThrow(/owner/); expect(await move(b, 60_000)).toEqual({ ok: false, reason: 'insufficient', movable_kobo: 50_000 })
    await h.q('update business_wallet_settings set move_daily_cap_kobo = 30000 where id'); try { await move(b, 20_000); expect(await move(b, 20_000)).toEqual({ ok: false, reason: 'daily_limit', left_kobo: 10_000 }) } finally { await h.q('update business_wallet_settings set move_daily_cap_kobo = 10000000 where id') }
  })
})

describe('nobody writes a balance', () => {
  it('not a signed-in person, not the API, not even a direct statement by the database owner', async () => {
    const b = await rich(); for (const sql of [`update business_wallets set spendable_balance = 1`, `insert into business_wallet_transactions (business_id, type, amount) values ('${b.id}','topup',5)`]) { await db.exec('set role authenticated'); try { const r = await db.query(sql).catch((e) => e); if (!(r instanceof Error)) expect(r.affectedRows ?? 0).toBe(0) } finally { await db.exec('reset role') } }
    await db.exec('set role service_role'); try { await expect(db.query(`update business_wallets set spendable_balance = 999999 where business_id = '${b.id}'`)).rejects.toThrow(/only through the wallet ledger/) } finally { await db.exec('reset role') }
    await expect(h.q('update business_wallets set reserved_balance = 5 where business_id = $1', [b.id])).rejects.toThrow(/only through/); await expect(h.q('update business_wallet_transactions set amount = 1 where business_id = $1', [b.id])).rejects.toThrow(/append-only/)
    await expect(h.q('delete from business_wallet_transactions where business_id = $1', [b.id])).rejects.toThrow(/append-only/); await expect(h.q('delete from business_wallets where business_id = $1', [b.id])).rejects.toThrow(/cannot be deleted/)
    await expect(h.q(`insert into business_wallet_transactions (business_id, type, amount, reference, spendable_delta, category) values ($1,'topup',5,'forged',5,'funding')`, [b.id])).rejects.toThrow(/only by the wallet ledger/); expect((await h.money(b)).s).toBe(100_000)
  })
  it('no browser may call what moves money, and the switch-over is out of reach of the API too', async () => {
    const may = async (role) => (await h.q(`select p.proname n from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like '%business\\_wallet%' or p.proname like '\\_bw\\_%') and has_function_privilege('${role}', p.oid, 'execute') order by 1`)).map((r) => r.n)
    expect(await may('anon')).toEqual([])
    const people = ['business_wallet_admin_adjust', 'business_wallet_admin_overview', 'business_wallet_admin_save_settings', 'business_wallet_admin_suspend', 'business_wallet_can_view', 'business_wallet_history', 'business_wallet_overview']
    expect(await may('authenticated')).toEqual(people)
    expect(await may('service_role')).toEqual([...people, 'business_wallet_move_earnings', 'charge_business_wallet', 'pay_plan_from_business_wallet', 'reconcile_business_wallets', 'refund_business_wallet_charge', 'sms_pay_from_business_wallet'].sort())
  })
})

describe('what the business sees', () => {
  it('balances, totals and spending that add up', async () => {
    const b = await rich(100_000); await h.charge(b, 'advertising', 30_000, 'see_1'); await h.call('refund_business_wallet_charge($1,$2,$3,$4,$5)', ['advertising', 'see_1', 5000, 'see_2', 'Part not shown']); await h.charge(b, 'premium', 1000, 'see_3')
    const o = await h.as(b.email, 'business_wallet_overview($1)', [b.id]); expect(o).toMatchObject({ unified: true, available_kobo: 74_000, reserved_kobo: 0, funded_kobo: 100_000, spent_kobo: 26_000, suspended: false }); expect(o.spending).toEqual([{ category: 'advertising', spent_kobo: 25_000, refunded_kobo: 5000 }, { category: 'premium', spent_kobo: 1000, refunded_kobo: 0 }])
    expect(o.payments).toHaveLength(1); expect(o.payments[0]).toMatchObject({ paid_kobo: 110_000, amount_kobo: 100_000, fee_kobo: 10_000, status: 'settled' })
  })
  it('history filters, pages and searches, and shows a payment that never arrived', async () => {
    const b = await rich(100_000); await h.topup(b, 50_000, { settle: false }); for (let i = 0; i < 5; i++) await h.charge(b, 'advertising', 1000, `hist_${i}`, `Advert number ${i}`)
    const get = (args = {}) => h.as(b.email, 'business_wallet_history($1,$2,$3,$4,$5,$6,$7,$8,$9)', [b.id, args.category ?? null, args.direction ?? null, args.status ?? null, args.from ?? null, args.to ?? null, args.search ?? null, args.limit ?? 25, args.offset ?? 0])
    expect((await get()).total).toBe(7); expect(await get({ category: 'advertising' })).toMatchObject({ total: 5 }); expect((await get({ direction: 'credit' })).rows.map((r) => r.credit_kobo)).toEqual([100_000]); expect((await get({ direction: 'debit' })).total).toBe(5)
    expect((await get({ search: 'NUMBER 3' })).rows[0]).toMatchObject({ reference: 'hist_3', debit_kobo: 1000, status: 'successful', category: 'advertising' }); expect((await get({ status: 'pending' })).rows[0]).toMatchObject({ type: 'payment', credit_kobo: 0, moved_kobo: 50_000 })
    const p1 = await get({ limit: 3 }), p2 = await get({ limit: 3, offset: 3 }); expect(new Set([...p1.rows, ...p2.rows].map((r) => r.id)).size).toBe(6); expect((await get({ from: '2099-01-01' })).total).toBe(0); expect((await get({ search: '%' })).total).toBe(0)
  })
  it('nobody else sees it: another business, staff without the wallet, a visitor', async () => {
    const b = await rich(), other = await rich(), yes = await h.staff(b, { nav: ['wallet'] }), no = await h.staff(b, { nav: ['clients'], canViewSms: true })
    for (const fn of ['business_wallet_overview($1)', 'business_wallet_history($1)']) { for (const who of [other.email, no]) await expect(h.as(who, fn, [b.id])).rejects.toThrow(/role does not include/); await expect(h.as(null, fn, [b.id])).rejects.toThrow(/permission denied/); expect(await h.as(yes, fn, [b.id])).toBeTruthy(); expect(await h.as(ADMIN, fn, [b.id])).toBeTruthy() }
  })
})

describe('administrators', () => {
  it('adjust with a reason, once, never below zero, and leave a record nobody can change', async () => {
    const b = await rich(10_000), id = h.uid(), adj = (amount, why = 'Goodwill for the outage', rid = h.uid(), who = ADMIN) => h.as(who, 'business_wallet_admin_adjust($1,$2,$3,$4)', [rid, b.id, amount, why])
    await expect(adj(500, 'Because I said so', h.uid(), b.email)).rejects.toThrow(/admin/i); await expect(adj(500, 'x')).rejects.toThrow(/reason/); await expect(adj(-10_001)).rejects.toThrow(/smaller/)
    expect(await adj(500, undefined, id)).toMatchObject({ ok: true, available_kobo: 10_500 }); expect(await adj(500, undefined, id)).toMatchObject({ repeated: true }); expect((await h.money(b)).s).toBe(10_500)
    expect(await h.one('select actor_email, action, reason from business_wallet_admin_audit where business_id = $1', [b.id])).toEqual({ actor_email: ADMIN, action: 'adjustment', reason: 'Goodwill for the outage' }); await expect(h.q('delete from business_wallet_admin_audit')).rejects.toThrow(/append-only/)
    await expect(h.as(ADMIN, 'sms_admin_adjust_wallet($1,$2,5,$3)', [h.uid(), b.id, 'The old way to adjust'])).rejects.toThrow(/Business wallets/)
  })
  it('suspending stops new spending, not money coming in or back', async () => {
    const b = await h.ready(await h.business(), 0); await h.topup(b, 100_000); const ids = [await h.client(b)]; await h.consent(b, ids); await h.charge(b, 'premium', 1000, 'sus_0')
    const set = (on) => h.as(ADMIN, 'business_wallet_admin_suspend($1,$2,$3)', [b.id, on, 'Unusual activity to check']); await set(true)
    expect(await h.charge(b, 'premium', 1000, 'sus_1')).toEqual({ ok: false, reason: 'suspended' }); expect((await draftAndConfirm(h, b, { ids })).result.reason).toBe('wallet_suspended'); await h.topup(b, 1000 * 10); await h.call('refund_business_wallet_charge($1,$2,$3,$4,$5)', ['premium', 'sus_0', 1000, 'sus_2', 'Given back'])
    expect(await h.as(b.email, 'business_wallet_overview($1)', [b.id])).toMatchObject({ suspended: true, available_kobo: 110_000 }); await set(false); expect(await h.charge(b, 'premium', 1000, 'sus_1')).toMatchObject({ ok: true })
  })
  it('see totals, payments that need attention, and problems; limits are checked and recorded', async () => {
    const o = await h.as(ADMIN, `business_wallet_admin_overview(now() - interval '1 day', now() + interval '1 day')`); const t = await h.one('select sum(spendable_balance)::int s, sum(reserved_balance)::int r from business_wallets')
    expect(o).toMatchObject({ unified: true, available_kobo: t.s, reserved_kobo: t.r }); expect(o.attention.every((a) => ['needs_refund', 'verified'].includes(a.status))).toBe(true); expect(o.attention.find((a) => a.paid_kobo === 111_680)).toMatchObject({ expected_kobo: 110_000 }); expect(o.businesses.length).toBeGreaterThan(5)
    await expect(h.as((await rich(0)).email, 'business_wallet_admin_overview(now(),now())')).rejects.toThrow(/admin/i)
    const save = (...a) => h.as(ADMIN, 'business_wallet_admin_save_settings($1,$2,$3,$4)', a); await expect(save(20_000, 10_000, 0, 'Wrong way round here')).rejects.toThrow(/limits/); await save(20_000, 5_000_000, 1_000_000, 'Lower limits for launch'); expect((await h.one('select min_topup_kobo::int m from business_wallet_settings')).m).toBe(20_000)
  })
})

it('the migration can be applied again after the switch-over and changes nothing', async () => {
  const before = await h.q('select * from business_wallets order by business_id'); await db.exec(M('carehub_20270465_unified_business_wallet')); expect(await h.q('select * from business_wallets order by business_id')).toEqual(before); expect(await h.cutover()).toMatchObject({ status: 'already_done' })
})
