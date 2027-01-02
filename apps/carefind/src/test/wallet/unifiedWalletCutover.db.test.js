// @vitest-environment node
// The switch-over from two wallets to one (business_wallet_cutover): every starting position, nothing lost, nothing twice, and the way back.
import { beforeEach, describe, expect, it } from 'vitest'
import { createSmsDatabase, draftAndConfirm } from '../sms/smsHarness.js'
import { ADMIN, walletHelpers } from './walletHarness.js'

let db, h
beforeEach(async () => { db = await createSmsDatabase(); h = walletHelpers(db); await h.q(`insert into businesses (name, email, is_platform_admin) values ('CareHub', $1, true)`, [ADMIN]); await h.openPlatform() }, 60_000)

const smsCredit = (b, kobo) => h.q(`select _sms_wallet_post($1,'adjustment',$2,0,$3,null,null,null,'test','Opening test balance')`, [b.id, kobo, `open_${b.id}`])
const row = (report, b) => report.wallets.find((w) => w.business_id === b.id)
const total = async () => Number((await h.one(`select (select coalesce(sum(available_kobo + reserved_kobo), 0) from sms_wallets) + (select coalesce(sum(available_balance + held_balance + spendable_balance + reserved_balance), 0) from business_wallets) t`)).t)
const sound = async () => expect(await h.balanced()).toEqual({ wrong: [], drift: [] })

describe('before the switch-over', () => {
  it('nothing is different: top-ups, SMS credit and history stay where they were, and the new functions say no', async () => {
    const b = await h.business(); await h.topup(b, 100_000); await smsCredit(b, 5000); expect(await h.money(b)).toEqual({ s: 0, r: 0, a: 100_000, h: 0 }); expect(await h.oldSms(b)).toEqual({ a: 5000, r: 0 })
    expect(await h.charge(b, 'premium', 1, 'no_1')).toEqual({ ok: false, reason: 'not_open' }); expect(await h.call('business_wallet_move_earnings($1,$2,10000,$3,$4)', [h.uid(), b.id, h.uid(), b.email])).toEqual({ ok: false, reason: 'not_open' })
    expect(await h.as(b.email, 'business_wallet_overview($1)', [b.id])).toEqual({ unified: false }); expect(await h.as(b.email, 'sms_compose_options($1)', [b.id])).toMatchObject({ unified_wallet: false }); await expect(h.as(ADMIN, 'business_wallet_admin_adjust($1,$2,500,$3)', [h.uid(), b.id, 'Too early for this'])).rejects.toThrow(/not open/)
  })
  it('a rehearsal reports every wallet and changes nothing', async () => {
    const b = await h.business(); await smsCredit(b, 5000); const r = await h.cutover(true); expect(r).toMatchObject({ status: 'ready', dry_run: true, blockers: [] }); expect(row(r, b)).toMatchObject({ scenario: 'sms_only', sms_available_before: 5000, spendable_after: 5000 })
    expect(await h.oldSms(b)).toEqual({ a: 5000, r: 0 }); expect(await h.money(b)).toEqual({ s: 0, r: 0, a: 0, h: 0 }); expect(await h.q('select 1 from business_wallet_migrations')).toEqual([])
  })
})

describe('every starting position', () => {
  it('only SMS credit, only a business wallet, both, and neither', async () => {
    const sms = await h.business(), biz = await h.business(), both = await h.business(), none = await h.business()
    await smsCredit(sms, 7000); await h.topup(biz, 200_000); await smsCredit(both, 3000); await h.topup(both, 50_000); const before = await total()
    const r = await h.cutover(); expect(r.status).toBe('done'); expect(Number((await h.one(`select value from financial_config where key = 'business_wallet_cutover_epoch'`)).value)).toBeGreaterThan(0); expect(row(r, sms).scenario).toBe('sms_only'); expect(row(r, biz).scenario).toBe('business_only'); expect(row(r, both)).toMatchObject({ scenario: 'both', topups_moved_kobo: 50_000, spendable_after: 53_000 }); expect(row(r, none)).toBeUndefined()
    expect(await h.money(sms)).toEqual({ s: 7000, r: 0, a: 0, h: 0 }); expect(await h.money(biz)).toEqual({ s: 200_000, r: 0, a: 0, h: 0 }); expect(await h.money(both)).toEqual({ s: 53_000, r: 0, a: 0, h: 0 })
    for (const b of [sms, both]) expect(await h.oldSms(b)).toEqual({ a: 0, r: 0 }); expect(await total()).toBe(before); await sound()
  })
  it('SMS credit that was bought from the business wallet is the same money: it is not added twice', async () => {
    const b = await h.ready(await h.business(), 0); await h.topup(b, 500_000); await h.q('update sms_platform_settings set wallet_pay_enabled = true')
    expect(await h.call('sms_pay_from_business_wallet($1,$2,null,200000,$3,$4)', [h.uid(), b.id, h.uid(), b.email])).toMatchObject({ ok: true }); expect([await h.money(b), await h.oldSms(b)]).toEqual([{ s: 0, r: 0, a: 300_000, h: 0 }, { a: 200_000, r: 0 }])
    const r = await h.cutover(); expect(row(r, b)).toMatchObject({ sms_available_before: 200_000, topups_moved_kobo: 300_000, spendable_after: 500_000 }); expect(await h.money(b)).toEqual({ s: 500_000, r: 0, a: 0, h: 0 }); await sound()
  })
  it('customers\' payments stay withdrawable, and money no record explains is not touched', async () => {
    const b = await h.business(); await h.q('insert into business_wallets (business_id, available_balance, held_balance) values ($1, 1840000, 48000)', [b.id])
    for (const [type, amount] of [['shop_credit', 888_000], ['shop_release', 840_000], ['topup', 500_000]]) await h.q(`insert into business_wallet_transactions (business_id, type, amount, reference, status) values ($1,$2,$3,$4,'confirmed')`, [b.id, type, amount, `${type}_${b.id}`])
    const r = await h.cutover(); expect(row(r, b)).toMatchObject({ unexplained_kobo: 500_000, topups_moved_kobo: 500_000 }); expect(await h.money(b)).toEqual({ s: 500_000, r: 0, a: 1_340_000, h: 48_000 })
    expect(await h.q('select kind, delta::int d from reconcile_business_wallets() where business_id = $1', [b.id])).toEqual([{ kind: 'balance_not_derivable', d: 500_000 }])
  })
  it('a top-up already withdrawn is not counted as prepaid money again', async () => {
    const b = await h.business(); await h.topup(b, 100_000); await h.q('update business_wallets set available_balance = 30000 where business_id = $1', [b.id]); await h.q(`insert into business_wallet_transactions (business_id, type, amount, reference, status) values ($1,'withdrawal',-70000,'wd_1','confirmed')`, [b.id])
    await h.cutover(); expect(await h.money(b)).toEqual({ s: 30_000, r: 0, a: 0, h: 0 }); await sound()
  })
  it('a campaign waiting to go keeps its held money, sends, and settles from the new wallet', async () => {
    const b = await h.ready(await h.business(), 10_000), ids = [await h.client(b), await h.client(b)]; await h.consent(b, ids); const c = await draftAndConfirm(h, b, { ids }); expect(await h.oldSms(b)).toEqual({ a: 8000, r: 2000 })
    await h.cutover(); expect(await h.money(b)).toMatchObject({ s: 8000, r: 2000 }); expect(await c.confirm()).toMatchObject({ ok: true, repeated: true })
    const [x] = await h.call(`sms_claim_batches('w', 10)`, []); expect(await h.call('sms_begin_batch($1,$2)', [x.batch_id, x.token])).toBeTruthy()
    await h.call('sms_finish_batch($1,$2,$3)', [x.batch_id, x.token, JSON.stringify(x.recipients.map((p, i) => i ? { recipient_id: p.id, outcome: 'rejected', reason: 'dnd' } : { recipient_id: p.id, outcome: 'accepted', provider_message_id: `m_${p.id}` }))])
    expect(await h.money(b)).toMatchObject({ s: 9000, r: 0 }); await sound()
    const list = await h.as(b.email, 'business_wallet_history($1)', [b.id]); expect(list.rows.filter((r) => r.before_switch).length).toBe(2) // the opening balance and the reservation are still there
  })
  it('a payment started for SMS credit and paid afterwards arrives once, in the business wallet', async () => {
    const b = await h.ready(await h.business(), 0), r = await h.call(`sms_start_recharge($1,'ch_sms_late0001',null,200000,0.1,'O')`, [b.id])
    await h.q(`insert into payment_intents (reference, application, purpose, business_id, entity_type, entity_id, expected_amount, provider) values ('ch_sms_late0001','carehub','sms_wallet_recharge',$1,'sms_recharge',$2,220000,'paystack')`, [b.id, r.id])
    expect(row(await h.cutover(), b)).toMatchObject({ scenario: 'payment_only', pending_sms_payments: 1, spendable_after: 0 }); const settle = () => h.call(`settle_payment_intent('ch_sms_late0001','paystack','T1',220000,'NGN')`, [])
    expect(await settle()).toMatchObject({ outcome: 'settled' }); expect(await settle()).toMatchObject({ outcome: 'already_settled' }); expect(await h.money(b)).toMatchObject({ s: 200_000 }); expect(await h.oldSms(b)).toEqual({ a: 0, r: 0 }); await sound()
  })
})

describe('safety', () => {
  it('a second run returns the first report and moves nothing', async () => {
    const b = await h.business(); await smsCredit(b, 7000); const first = await h.cutover(); await h.charge(b, 'premium', 1000, 'one'); const again = await h.cutover()
    expect(again).toMatchObject({ status: 'already_done', run_id: first.run_id }); expect(again.wallets).toHaveLength(1); expect((await h.money(b)).s).toBe(6000); await sound()
  })
  it('the same credit cannot be posted again under its old reference', async () => {
    const b = await h.business(); await smsCredit(b, 7000); await h.cutover(); await smsCredit(b, 7000); expect((await h.money(b)).s).toBe(7000)
  })
  it('stops, and changes nothing, when a balance and its records disagree or credit has no payment behind it', async () => {
    const b = await h.business(); await smsCredit(b, 7000); await h.tamper(b, 9000); expect(await h.cutover(true)).toMatchObject({ status: 'blocked' }); await expect(h.cutover()).rejects.toThrow(/blocked/); expect(await h.oldSms(b)).toEqual({ a: 9000, r: 0 }); await h.tamper(b, 7000)
    await h.q(`insert into sms_wallet_recharges (business_id, reference, amount_kobo, credit_kobo, started_by, credited_at) values ($1,'unpaid_1',500,500,'t',now())`, [b.id]); expect((await h.cutover(true)).blockers).toEqual([expect.objectContaining({ reference: 'unpaid_1' })])
  })
  it('an error half way leaves every wallet as it was', async () => {
    const a = await h.business(), b = await h.business(); await smsCredit(a, 1000); await smsCredit(b, 2000)
    await db.exec(`create function boom() returns trigger language plpgsql as $$ begin if new.business_id = '${b.id}' then raise exception 'boom'; end if; return new; end $$; create trigger zz_boom before insert on business_wallet_transactions for each row execute function boom()`)
    await expect(h.cutover()).rejects.toThrow(/boom/); await db.exec('drop trigger zz_boom on business_wallet_transactions'); expect(await h.oldSms(a)).toEqual({ a: 1000, r: 0 }); expect(await h.money(a)).toEqual({ s: 0, r: 0, a: 0, h: 0 }); expect(await h.cutover()).toMatchObject({ status: 'done' })
  })
  it('can be undone while nothing has used the new wallet, done again, and not undone after a use', async () => {
    const b = await h.business(); await smsCredit(b, 7000); await h.topup(b, 100_000); const undo = (why = 'Found a problem in testing') => h.call('business_wallet_cutover_undo($1)', [why]); expect(await undo()).toEqual({ status: 'not_done' }); await h.cutover()
    await expect(undo('no')).rejects.toThrow(/reason/); expect(await undo()).toMatchObject({ status: 'undone' }); expect(Number((await h.one(`select value from financial_config where key = 'business_wallet_cutover_epoch'`)).value)).toBe(0); expect(await h.oldSms(b)).toEqual({ a: 7000, r: 0 }); expect(await h.money(b)).toEqual({ s: 0, r: 0, a: 100_000, h: 0 }); await sound(); await smsCredit(b, 7000); expect(await h.oldSms(b)).toEqual({ a: 7000, r: 0 })
    await h.cutover(); expect(await h.money(b)).toEqual({ s: 107_000, r: 0, a: 0, h: 0 }); await sound(); await h.charge(b, 'premium', 1, 'used'); await expect(undo()).rejects.toThrow(/has been used/)
  })
  it('old SMS records are kept, unchanged, and shown with the new ones without counting the move as income', async () => {
    const b = await h.business(); await smsCredit(b, 7000); const old = await h.q('select * from sms_wallet_transactions order by id'); await h.cutover(); expect((await h.q('select * from sms_wallet_transactions order by id')).slice(0, old.length)).toEqual(old)
    const { rows } = await h.as(b.email, 'business_wallet_history($1)', [b.id]); expect(rows.map((r) => r.type)).toEqual(['sms_migration', 'sms_adjustment']); expect(rows.reduce((t, r) => t + r.credit_kobo, 0)).toBe(7000); expect(await h.as(b.email, 'business_wallet_overview($1)', [b.id])).toMatchObject({ funded_kobo: 7000, available_kobo: 7000, spent_kobo: 0 })
  })
})
