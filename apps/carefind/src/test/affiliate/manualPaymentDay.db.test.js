// @vitest-environment node
// carehub_20270461 and 20270462: the date of a manual plan payment, and of an affiliate payout, is judged by the day in Lagos, not the UTC day, on PGlite over the
// real programme migrations. The clock stands at 23:20 UTC on 31 December: 00:20 on 1 January in Lagos.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createDb, migration, rejects, user } from './fixture.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const FILE = 'carehub_20270461_manual_payment_lagos_day.sql'
const admin = user(1, 'admin@carehub.test'), owner = user(20, 'owner1@shop.test')
const TODAY = '2027-01-01', TOMORROW = '2027-01-02', YESTERDAY = '2026-12-31'
let h, biz, n = 0

const notice = (paidOn) => h.as(owner, ({ one }) => one('select submit_manual_payment_notice($1, 1, 5000, $2, $3, null, null) id', [biz, 'TRF-' + ++n, paidOn]))
const confirm = (paidOn) => h.as('service', ({ one }) => one('select confirm_manual_plan_payment($1, $2, $3, null, 1, 5000, 5000, $4, $5, null, null, gen_random_uuid()) r',
  [admin.id, admin.email, biz, 'CNF-' + ++n, paidOn]))
const grants = () => h.all(`select proname, proacl::text, prosecdef, proconfig::text from pg_proc where proname in ('submit_manual_payment_notice', 'confirm_manual_plan_payment') order by 1`)

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T23:20:00Z') })
  h = await createDb()
  for (const u of [admin, owner]) await h.addUser(u)
  biz = await h.addBusiness({ name: 'One', email: owner.email })
  if (!(await h.one('select 1 x from businesses where email = $1 and is_platform_admin', [admin.email]))) {
    await h.addBusiness({ name: 'Platform', email: admin.email })
    await h.db.query('update businesses set is_platform_admin = true where email = $1', [admin.email])
  }
})
afterAll(() => { vi.useRealTimers() })

describe('the day of a manual plan payment', () => {
  it('before the migration, today in Lagos is refused', async () => {
    expect((await h.one('select current_date::text d')).d).toBe(YESTERDAY) // the clock really is there
    await rejects(notice(TODAY), /Enter the date of the transfer/)
    await rejects(confirm(TODAY), /Enter the date the money was received/)
  })

  it('after it, today and the past are accepted, tomorrow and too long ago are not; nobody gains a right', async () => {
    const before = await grants()
    await h.db.exec(migration(FILE))
    await h.db.exec(migration(FILE)) // safe to run again
    expect(await grants()).toEqual(before)

    expect((await notice(TODAY)).id).toBeTruthy()
    expect((await notice(YESTERDAY)).id).toBeTruthy()
    expect((await notice('2026-07-05')).id).toBeTruthy() // 180 days
    for (const d of [TOMORROW, '2026-07-04', null]) await rejects(notice(d), /Enter the date of the transfer/)

    expect((await confirm(TODAY)).r.already_processed).toBeFalsy()
    for (const d of [TOMORROW, '2025-12-30', null]) await rejects(confirm(d), /Enter the date the money was received/)
    expect((await h.one(`select paid_on::text d from manual_plan_payments where status = 'confirmed'`)).d).toBe(TODAY)
  })

  it('stops on a function it does not know', async () => {
    await h.db.exec(`create or replace function submit_manual_payment_notice(p_business_id uuid, p_months integer, p_amount integer, p_bank_reference text, p_paid_on date, p_payer_name text, p_note text)
      returns uuid language sql as 'select null::uuid'`)
    await rejects(h.db.exec(migration(FILE)), /not the version this migration expects/)
  })
})

describe('the day of an affiliate payout (carehub_20270462)', () => {
  const PAYOUTS = 'carehub_20270462_affiliate_payout_lagos_day.sql'
  const ada = user(10, 'ada@affiliates.test')
  const paid = (who, id, on) => h.as(who, ({ one }) => one(`select admin_affiliate_mark_payout_paid($1, 'bank_transfer', $2, $3, null)`, [id, 'PAY-' + ++n, on]))
  const right = () => h.one(`select proacl::text from pg_proc where proname = 'admin_affiliate_mark_payout_paid'`)
  let payout

  it('before the migration today in Lagos is refused; after it, only the future and the distant past are', async () => {
    await h.addUser(ada)
    const affiliate = (await h.as(ada, ({ one }) => one('select affiliate_apply($1) r', [JSON.stringify({ full_name: 'Ada', phone: '+234 801 000 0000', country: 'Nigeria',
      promotional_channels: ['youtube'], profile_urls: ['https://youtube.com/@x'], audience_description: 'Pharmacists in Lagos' })]))).r.id
    await h.as(admin, ({ one }) => one(`select admin_affiliate_review($1, 'approve', null)`, [affiliate]))
    const referral = (await h.one(`insert into affiliate_referrals (affiliate_id, business_id, source) values ($1, $2, 'link') returning id`, [affiliate, biz])).id
    const payment = (await h.one('select plan_payment_id id from manual_plan_payments where plan_payment_id is not null limit 1')).id
    payout = (await h.one(`insert into affiliate_payouts (affiliate_id, amount, status) values ($1, 1500, 'approved') returning id`, [affiliate])).id
    await h.db.query(`insert into affiliate_commissions (affiliate_id, referral_id, business_id, entry_type, source_payment_id, payment_reference, payment_method, base_amount, rate_percent, amount, status, payout_id)
      values ($1, $2, $3, 'commission', $4, 'X-1', 'bank_transfer', 5000, 30, 1500, 'approved', $5)`, [affiliate, referral, biz, payment, payout])

    await rejects(paid(admin, payout, TODAY), /Enter the date the money was sent/)
    const before = await right()
    await h.db.exec(migration(PAYOUTS))
    await h.db.exec(migration(PAYOUTS)) // safe to run again
    expect(await right()).toEqual(before)
    for (const d of [TOMORROW, '2025-12-30', null]) await rejects(paid(admin, payout, d), /Enter the date the money was sent/)
    await rejects(paid(owner, payout, TODAY), /Only a platform administrator/)
    await paid(admin, payout, TODAY)
    expect(await h.one('select status, paid_on::text from affiliate_payouts where id = $1', [payout])).toEqual({ status: 'paid', paid_on: TODAY })
  })
})
