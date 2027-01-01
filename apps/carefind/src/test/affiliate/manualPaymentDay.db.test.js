// @vitest-environment node
// carehub_20270461: the date of a manual plan payment is judged by the day in Lagos, not the UTC day, on PGlite over the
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
