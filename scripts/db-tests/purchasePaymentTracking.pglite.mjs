// carehub_20270420_purchase_payment_tracking on the production purchase chain, with the payment status filter of
// carehub_20270412 (applied live) underneath it, as in production. Owner brief 2026-12-19,
// "D. Purchase Payment Tests" 1–12, plus retry safety, reversal of a supplier-account payment, permissions, tenancy,
// delete / restore and grants.
// Run: npm i --no-save @electric-sql/pglite@0.5.8 && node scripts/db-tests/purchasePaymentTracking.pglite.mjs
import fs from 'node:fs'
import { ok, finish, as, sup, db, applyMigrations, expectError, migrationPath, A, B, record } from './_purchaseChain.mjs'

// Live objects the stand-ins lack: businesses.timezone with hr_business_tz / hr_today (carehub_20270328, applied),
// purchase_payments.allocation_id and debt_payments (carehub_20270117, applied; only the columns used here), and
// member_can_delete (carehub_20270112, applied) and clients (restore checks a debt's client) for delete / restore.
await db.exec(`ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Africa/Lagos';
               ALTER TABLE public.purchase_payments ADD COLUMN IF NOT EXISTS allocation_id uuid;
               CREATE TABLE IF NOT EXISTS public.debt_payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL,
                 debt_id uuid, amount numeric(14,2) NOT NULL, allocation_id uuid);
               CREATE TABLE IF NOT EXISTS public.clients (id uuid PRIMARY KEY, business_id uuid, full_name text);`)
{
  const hr = fs.readFileSync(migrationPath('carehub_20270328_hr_employees.sql'), 'utf8')
  await db.exec(hr.match(/CREATE OR REPLACE FUNCTION public\.hr_business_tz[\s\S]*?\n\$\$;/)[0])
  await db.exec(hr.match(/CREATE OR REPLACE FUNCTION public\.hr_today[\s\S]*?\n\$\$;/)[0])
  await db.exec(fs.readFileSync(migrationPath('carehub_20270112_expense_bulk_delete.sql'), 'utf8').match(/create or replace function public\.member_can_delete[\s\S]*?\$\$;\nrevoke[^\n]*\n/)[0])
}
// carehub_20270412's payment status filter (section 2, exactly as in the file): purchase_payment_status and the
// 10- / 6-argument get_purchases_page / get_purchase_totals the app calls today. Its expiry part is tested by the
// receiving suite and its own; its debt part needs ledgers this chain does not stand in for.
{
  const live = fs.readFileSync(migrationPath('carehub_20270412_purchase_expiry_and_payment_filters.sql'), 'utf8')
  await db.exec(live.match(/-- ── 2\. Purchases: payment status filter[\s\S]*?(?=\n-- ── 3\. Debts)/)[0])
}
const liveSignatures = (await sup(`select string_agg(oid::regprocedure::text, ' | ' order by proname) s from pg_proc
   where proname in ('get_purchases_page', 'get_purchase_totals') and pronamespace = 'public'::regnamespace`)).rows[0].s
ok('before: the live list functions of carehub_20270412 are present (10 and 6 arguments)',
  liveSignatures === 'get_purchase_totals(uuid,date,date,text,text,text) | get_purchases_page(uuid,text,text,text,integer,integer,date,date,text,text)', liveSignatures)
await applyMigrations(['carehub_20270420_purchase_payment_tracking.sql'])

const today = (await sup('select hr_today($1)::text d', [A])).rows[0].d
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10)
const yesterday = addDays(today, -1)
const weekStart = (await sup(`select date_trunc('week', $1::date)::date::text d`, [today])).rows[0].d
const monthStart = today.slice(0, 8) + '01'

let kseq = 0
const pkey = () => 'pay-' + (++kseq).toString().padStart(6, '0') + '-key'
const pay = async (who, purchaseId, amount, { method = 'Transfer', paidOn = null, note = null, reference = null, requestKey = pkey() } = {}) =>
  (await as(who, `select record_purchase_payment(p_purchase_id => $1, p_amount => $2, p_method => $3, p_paid_on => $4::date, p_note => $5,
      p_staff_name => null, p_reference => $6, p_request_key => $7) r`, [purchaseId, amount, method, paidOn, note, reference, requestKey])).rows[0].r
const reverse = async (who, paymentId, { reason = 'Cheque bounced at the bank', outcome = 'failed', requestKey = pkey() } = {}) =>
  (await as(who, `select reverse_purchase_payment($1, $2, $3, $4, null) r`, [paymentId, reason, outcome, requestKey])).rows[0].r
const page = async (who, args = {}) => (await as(who, `select * from get_purchases_page(p_business_id => $1, p_payment_status => $2, p_paid_from => $3::date,
    p_paid_to => $4::date, p_from => $5::date, p_to => $6::date, p_limit => 200)`, [args.biz || A, args.status || null, args.paidFrom || null, args.paidTo || null, args.from || null, args.to || null])).rows
const totals = async (who, args = {}) => (await as(who, `select * from get_purchase_totals(p_business_id => $1, p_payment_status => $2, p_paid_from => $3::date, p_paid_to => $4::date)`,
  [args.biz || A, args.status || null, args.paidFrom || null, args.paidTo || null])).rows[0]
const activity = async (who, from, to, extra = {}) => (await as(who, `select get_purchase_payment_activity(p_business_id => $1, p_from => $2::date, p_to => $3::date,
    p_supplier_key => $4, p_method => $5, p_limit => 200) r`, [extra.biz || A, from, to, extra.supplier || null, extra.method || null])).rows[0].r
const purchaseRow = async (id) => (await sup('select amount_paid::float8 paid, balance::float8 bal, status from purchases where id = $1', [id])).rows[0]
const ledgerSum = async (id) => Number((await sup('select coalesce(sum(amount), 0)::float8 s from purchase_payments where purchase_id = $1', [id])).rows[0].s)
const debtOf = async (id) => (await sup(`select amount_paid::float8 paid, balance::float8 bal, status from debts where source = 'purchase' and source_ref = $1`, [id])).rows
const row = (rows, id) => rows.find((r) => r.id === id)

// ═══ D1–D2: a purchase with no payment is Unpaid ═══════════════════════════════════════════════════════════
const old = await record('a', { supplier: 'Old Supplier Ltd', date: '2026-10-01', paid: 0,
  items: [{ id: 'L1', product_id: null, name: 'Gloves box', qty: 10, cost: 1000, cat: 'Consumables' }] })
const P = old.purchase.id
{
  const r = row(await page('a'), P)
  ok('D1–D2 a purchase with no payment is Unpaid, nothing paid, everything outstanding', r?.payment_status === 'unpaid' && Number(r.paid_valid) === 0
    && Number(r.outstanding) === 10000 && r.payment_count === 0, JSON.stringify(r))
  ok('D2 the Unpaid filter lists it; Paid and Partially paid do not', !!row(await page('a', { status: 'unpaid' }), P)
    && !row(await page('a', { status: 'paid' }), P) && !row(await page('a', { status: 'partial' }), P))
}

// ═══ D3: one instalment → Partially paid; the same request again records nothing ═════════════════════════
const k1 = pkey()
const p1 = await pay('a', P, 3000, { reference: 'TRF-0001', requestKey: k1, note: 'First instalment' })
{
  const r = row(await page('a'), P)
  ok('D3 one instalment: Partially paid, 3,000 paid, 7,000 outstanding', r.payment_status === 'partial' && Number(r.paid_valid) === 3000 && Number(r.outstanding) === 7000, JSON.stringify(r))
  const again = await pay('a', P, 3000, { reference: 'TRF-0001', requestKey: k1 })
  ok('D3 the same request again (double tap, lost answer) returns the payment already recorded', again.replayed === true && again.payment_id === p1.payment_id)
  ok('D3 ...and records no second payment', (await sup('select count(*)::int n from purchase_payments where purchase_id = $1', [P])).rows[0].n === 1
    && (await purchaseRow(P)).paid === 3000)
  const saved = (await sup('select reference, request_key, paid_on::text d, status, kind, staff_name, note, recorded_by from purchase_payments where id = $1', [p1.payment_id])).rows[0]
  ok('D3 the instalment is its own transaction: reference, date (today in Lagos), method, status, note, who recorded it',
    saved.reference === 'TRF-0001' && saved.d === today && saved.status === 'valid' && saved.kind === 'payment' && saved.note === 'First instalment'
    && saved.recorded_by === '00000000-0000-0000-0000-0000000000b1', JSON.stringify(saved))
  await expectError('D3 a request key used on another purchase is refused', async () => {
    const other = await record('a', { supplier: 'Other', items: [{ id: 'X1', product_id: null, name: 'Thing', qty: 1, cost: 50 }] })
    await pay('a', other.purchase.id, 10, { requestKey: k1 })
  }, '22023')
}

// ═══ D4–D5: a second instalment, dated yesterday ═════════════════════════════════════════════════════════
const p2 = await pay('a', P, 2000, { paidOn: yesterday, method: 'Cash' })
{
  const r = row(await page('a'), P)
  ok('D4–D5 two instalments: 5,000 paid, 5,000 outstanding, still Partially paid', Number(r.paid_valid) === 5000 && Number(r.outstanding) === 5000
    && r.payment_status === 'partial' && r.payment_count === 2
    && String(r.last_paid_on?.toISOString?.() ?? r.last_paid_on).slice(0, 10) === today, JSON.stringify(r))
  const pr = await purchaseRow(P)
  ok('D5 the purchase\'s stored totals agree with its payments', pr.paid === 5000 && pr.bal === 5000 && pr.status === 'partial' && (await ledgerSum(P)) === 5000)
}
await expectError('a payment date after today (business day) is refused', () => pay('a', P, 1, { paidOn: addDays(today, 1) }), '22023')
await expectError('more than is outstanding is refused', () => pay('a', P, 5000.01), '22023')

// ═══ D7–D10: payment dates, not purchase dates ═══════════════════════════════════════════════════════════
{
  const t = await activity('a', today, today)
  ok('D7–D8 a payment made today on an old purchase (supplied 2026-10-01) is under Today', t.rows.some((x) => x.id === p1.payment_id)
    && t.rows.every((x) => x.paid_on === today), JSON.stringify(t.rows.map((x) => [x.paid_on, x.amount])))
  ok('D8 Today\'s summary counts only today\'s payments', Number(t.summary.paid_total) === 3000 && t.summary.payments_count === 1, JSON.stringify(t.summary))
  const y = await activity('a', yesterday, yesterday)
  ok('D9 the instalment dated yesterday is under Yesterday, not Today', y.rows.length === 1 && y.rows[0].id === p2.payment_id && Number(y.summary.paid_total) === 2000)
  const w = await activity('a', weekStart, today)
  const m = await activity('a', monthStart, today)
  const yIn = (r) => r.rows.some((x) => x.id === p2.payment_id)
  ok('D9 this week and this month include every payment dated in them', (yesterday >= weekStart ? yIn(w) : !yIn(w)) && (yesterday >= monthStart ? yIn(m) : !yIn(m))
    && w.rows.some((x) => x.id === p1.payment_id) && m.rows.some((x) => x.id === p1.payment_id))
  ok('D10 the activity row carries its purchase (supply date, total, paid, status)', (() => {
    const x = t.rows.find((r) => r.id === p1.payment_id)
    return x.purchase_date === '2026-10-01' && Number(x.purchase_total) === 10000 && Number(x.purchase_paid) === 5000 && x.purchase_payment_status === 'partial' && x.reference === 'TRF-0001'
  })(), JSON.stringify(t.rows[0]))
  ok('D10 purchases paid today are listed by payment date, whatever their supply date', !!row(await page('a', { paidFrom: today, paidTo: today }), P))
  ok('D10 ...while the supply-date view for today does not list the old purchase', !row(await page('a', { from: today, to: today }), P))
  const tt = await totals('a', { paidFrom: today, paidTo: today })
  ok('D10 totals for the payment period: what was paid in it', Number(tt.period_paid) === 3000, JSON.stringify(tt))
  await expectError('a reversed range is refused', () => activity('a', today, yesterday), '22023')
}

// ═══ D6: paying the balance → Paid ═══════════════════════════════════════════════════════════════════════
const p3 = await pay('a', P, 5000, { reference: 'CHQ-778', method: 'Cheque' })
{
  const r = row(await page('a', { status: 'paid' }), P)
  ok('D6 paying the balance: Paid, nothing outstanding', r?.payment_status === 'paid' && Number(r.outstanding) === 0 && Number(r.paid_valid) === 10000, JSON.stringify(r))
  ok('D6 the purchase\'s debt is settled', (await debtOf(P))[0]?.status === 'paid')
  await expectError('D6 a further payment is refused (fully paid)', () => pay('a', P, 1), '22023')
}

// ═══ D11: a failed (bounced) payment does not count as paid ══════════════════════════════════════════════
{
  await expectError('a Sales Rep cannot reverse a payment', () => reverse('repA1', p3.payment_id), '42501')
  await expectError('another business cannot reverse it', () => reverse('b', p3.payment_id), 'P0002')
  await expectError('a reason is required', () => reverse('a', p3.payment_id, { reason: 'x' }), '22023')
  const rk = pkey()
  const rev = await reverse('a', p3.payment_id, { requestKey: rk, outcome: 'failed', reason: 'Cheque CHQ-778 bounced' })
  ok('D11 the bounced cheque is marked failed and reversed by a separate row', rev.outcome === 'failed' && Number(rev.amount) === 5000 && rev.legs.length === 1)
  const orig = (await sup('select status, reversal_reason, reversed_by from purchase_payments where id = $1', [p3.payment_id])).rows[0]
  const revRow = (await sup(`select amount::float8 a, kind, reverses_payment_id, paid_on::text d from purchase_payments where reverses_payment_id = $1`, [p3.payment_id])).rows
  ok('D11 the original is kept (not overwritten), marked failed with the reason and who', orig.status === 'failed' && orig.reversal_reason === 'Cheque CHQ-778 bounced'
    && orig.reversed_by === '00000000-0000-0000-0000-0000000000b1')
  ok('D11 the reversal is a negative row dated today pointing at the payment', revRow.length === 1 && revRow[0].a === -5000 && revRow[0].kind === 'reversal' && revRow[0].d === today)
  const r = row(await page('a'), P)
  ok('D11 the failed payment no longer counts: 5,000 paid, 5,000 outstanding, Partially paid', Number(r.paid_valid) === 5000 && Number(r.outstanding) === 5000
    && r.payment_status === 'partial' && r.payment_count === 2, JSON.stringify(r))
  const pr = await purchaseRow(P)
  ok('D11 the purchase and its debt owe the 5,000 again', pr.paid === 5000 && pr.bal === 5000 && pr.status === 'partial'
    && (await debtOf(P))[0]?.bal === 5000 && (await debtOf(P))[0]?.status === 'pending', JSON.stringify([pr, await debtOf(P)]))
  const t = await activity('a', today, today)
  ok('D11 today\'s paid total excludes the failed payment; it is reported separately', Number(t.summary.paid_total) === 3000
    && Number(t.summary.reversed_total) === 5000 && t.summary.reversed_count === 1 && Number(t.summary.reversals_total) === -5000, JSON.stringify(t.summary))
  ok('D11 the failed payment and its reversal are both visible in the activity', t.rows.some((x) => x.id === p3.payment_id && x.status === 'failed')
    && t.rows.some((x) => x.kind === 'reversal' && x.reverses_payment_id === p3.payment_id))
  const again = await reverse('a', p3.payment_id, { requestKey: rk, outcome: 'failed', reason: 'Cheque CHQ-778 bounced' })
  ok('D11 retrying the same reversal returns it, changes nothing', again.replayed === true && (await purchaseRow(P)).paid === 5000)
  await expectError('D11 a payment already failed cannot be reversed again', () => reverse('a', p3.payment_id), '22023')
  await expectError('a reversal row itself cannot be reversed', async () => reverse('a', revRow[0] ? (await sup('select id from purchase_payments where reverses_payment_id = $1', [p3.payment_id])).rows[0].id : null), '22023')
  // Edit purchases may reverse (mgrA has canEditPurchases).
  const rv2 = await reverse('mgrA', p2.payment_id, { outcome: 'reversed', reason: 'Recorded against the wrong purchase' })
  ok('Edit purchases may reverse: 3,000 paid now, status follows', rv2.outcome === 'reversed' && Number(row(await page('a'), P).paid_valid) === 3000)
  ok('reversals are audited', (await sup(`select count(*)::int n from audit_log where action in ('purchase_payment.failed', 'purchase_payment.reversed') and branch_id = $1`, [A])).rows[0].n === 2)
}

// ═══ D12: a purchase with no payment is not a payment transaction ══════════════════════════════════════════
{
  const none = await record('a', { supplier: 'No Pay Ltd', paid: 0, items: [{ id: 'N1', product_id: null, name: 'Mask pack', qty: 2, cost: 100 }] })
  const atPurchase = await record('a', { supplier: 'Paid At Purchase Ltd', paid: 150, items: [{ id: 'Q1', product_id: null, name: 'Swab pack', qty: 3, cost: 100 }] })
  const all = await activity('a', null, null)
  ok('D12 a purchase with no payment has no row in the payment activity', !all.rows.some((x) => x.purchase_id === none.purchase.id))
  ok('D12 money paid when the purchase was recorded is a payment of that day', all.rows.some((x) => x.purchase_id === atPurchase.purchase.id && x.kind === 'at_purchase' && Number(x.amount) === 150))
  ok('D12 ...and that purchase is Partially paid', row(await page('a'), atPurchase.purchase.id)?.payment_status === 'partial')
  const t = await totals('a')
  ok('totals: counts per payment status for the selection', Number(t.paid_count) + Number(t.partial_count) + Number(t.unpaid_count) === Number(t.purchase_count)
    && Number(t.unpaid_count) >= 1 && Number(t.partial_count) >= 2, JSON.stringify(t))
  const tu = await totals('a', { status: 'unpaid' })
  ok('totals: the status filter narrows the figures but not the counts', Number(tu.purchase_count) === Number(tu.unpaid_count) && Number(tu.total_paid) === 0
    && Number(tu.paid_count) === Number(t.paid_count))
  await expectError('an unknown status is refused', () => page('a', { status: 'settled' }), '22023')
}

// ═══ A supplier-account payment (one payment over several purchases) is reversed as a whole ════════════════
{
  const q1 = await record('a', { supplier: 'Split Co', paid: 0, items: [{ id: 'S1', product_id: null, name: 'Item S1', qty: 1, cost: 400 }] })
  const q2 = await record('a', { supplier: 'Split Co', paid: 0, items: [{ id: 'S2', product_id: null, name: 'Item S2', qty: 1, cost: 600 }] })
  const l1 = await pay('a', q1.purchase.id, 400), l2 = await pay('a', q2.purchase.id, 300)
  await sup(`update purchase_payments set allocation_id = 'aaaaaaaa-0000-0000-0000-000000000001' where id in ($1, $2)`, [l1.payment_id, l2.payment_id])
  const r = await reverse('a', l2.payment_id, { outcome: 'reversed', reason: 'Transfer recalled by the bank' })
  ok('reversing one leg of a supplier-account payment reverses every leg', r.legs.length === 2 && Number(r.amount) === 700)
  ok('...both purchases owe again', (await purchaseRow(q1.purchase.id)).bal === 400 && (await purchaseRow(q2.purchase.id)).bal === 600)
  ok('...a fully paid purchase\'s debt is raised again', (await debtOf(q1.purchase.id)).some((d) => d.bal === 400 && d.status === 'pending'), JSON.stringify(await debtOf(q1.purchase.id)))
  const q3 = await record('a', { supplier: 'Mixed Co', paid: 0, items: [{ id: 'M1', product_id: null, name: 'Item M1', qty: 1, cost: 100 }] })
  const l3 = await pay('a', q3.purchase.id, 100)
  await sup(`update purchase_payments set allocation_id = 'aaaaaaaa-0000-0000-0000-000000000002' where id = $1`, [l3.payment_id])
  await sup(`insert into debt_payments (business_id, amount, allocation_id) values ($1, 50, 'aaaaaaaa-0000-0000-0000-000000000002')`, [A])
  await expectError('a payment that also settled hand-recorded debts is not reversed here (no half reversal)', () => reverse('a', l3.payment_id), '22023')
  ok('...and nothing changed', (await purchaseRow(q3.purchase.id)).paid === 100)
}

// ═══ Delete and restore keep the payments exactly ════════════════════════════════════════════════════════
{
  const before = (await sup('select id, status, kind, reference, reverses_payment_id from purchase_payments where purchase_id = $1 order by created_at, id', [P])).rows
  const del = (await as('a', 'select delete_purchases($1, $2::uuid[]) r', [A, [P]])).rows[0].r
  const deletionId = del.deletion_id || (await sup('select deletion_id from deleted_purchases where business_id = $1 order by deleted_at desc limit 1', [A])).rows[0]?.deletion_id
  await as('a', 'select restore_deleted_purchases($1, $2)', [A, deletionId])
  const after = (await sup('select id, status, kind, reference, reverses_payment_id from purchase_payments where purchase_id = $1 order by created_at, id', [P])).rows
  ok('restoring a deleted purchase puts back each payment with its status, reference and reversal link', JSON.stringify(after) === JSON.stringify(before)
    && after.some((x) => x.status === 'failed'), JSON.stringify({ before, after }))
  ok('...and the derived paid amount is unchanged', Number(row(await page('a'), P)?.paid_valid) === 3000)
}

// ═══ Invariant, tenancy, grants ═════════════════════════════════════════════════════════════════════════════
ok('every purchase\'s amount paid equals the sum of its payment rows', (await sup(`select count(*)::int n from purchases p
   where round(coalesce(p.amount_paid, 0), 2) <> (select coalesce(round(sum(x.amount), 2), 0) from purchase_payments x where x.purchase_id = p.id)`)).rows[0].n === 0)
await expectError('another business cannot read A\'s payment activity', () => activity('b', null, null, { biz: A }), '42501')
await expectError('another business cannot read A\'s purchase list', () => page('b', { biz: A }), '42501')
await expectError('anonymous cannot record payments', () => as('anon', `select record_purchase_payment($1, 1)`, [P]), '42501')
await expectError('a member cannot write payment rows directly', () => as('a', `update purchase_payments set status = 'valid' where purchase_id = $1`, [P]), '42501')
ok('one get_purchases_page and one get_purchase_totals: carehub_20270412\'s versions were replaced, not overloaded',
  (await sup(`select count(*)::int n from pg_proc where proname = 'get_purchases_page' and pronamespace = 'public'::regnamespace`)).rows[0].n === 1
  && (await sup(`select count(*)::int n from pg_proc where proname = 'get_purchase_totals' and pronamespace = 'public'::regnamespace`)).rows[0].n === 1)
{
  // The app's call today (Purchases.jsx through the repository): carehub_20270412's named parameters only.
  const viaLive = (await as('a', `select id, payment_status from get_purchases_page(p_business_id => $1, p_search => '', p_month => null, p_year => null,
      p_offset => 0, p_limit => 500, p_from => null, p_to => null, p_supplier_key => null, p_payment_status => 'paid')`, [A])).rows
  const viaTotals = (await as('a', `select purchase_count from get_purchase_totals(p_business_id => $1, p_from => null, p_to => null, p_supplier_key => null,
      p_search => null, p_payment_status => 'paid')`, [A])).rows[0]
  ok('a call with carehub_20270412\'s parameters still resolves, and the list and its total agree',
    viaLive.length > 0 && viaLive.every((x) => x.payment_status === 'paid') && Number(viaTotals.purchase_count) === viaLive.length,
    JSON.stringify({ rows: viaLive.length, total: viaTotals.purchase_count }))
  // Where no payment was reversed, the status from the payments is the one carehub_20270412 reads from the stored figures.
  const disagree = (await as('a', `select r.id, r.payment_status, public.purchase_payment_status(p.balance, p.amount_paid, p.status) live
      from get_purchases_page(p_business_id => $1, p_limit => 500) r join purchases p on p.id = r.id
     where not exists (select 1 from purchase_payments x where x.purchase_id = r.id and x.kind = 'reversal')
       and r.payment_status <> public.purchase_payment_status(p.balance, p.amount_paid, p.status)`, [A])).rows
  const compared = (await as('a', `select string_agg(distinct r.payment_status, ',' order by r.payment_status) s, count(*)::int n
      from get_purchases_page(p_business_id => $1, p_limit => 500) r
     where not exists (select 1 from purchase_payments x where x.purchase_id = r.id and x.kind = 'reversal')`, [A])).rows[0]
  ok('without reversals the payment status matches carehub_20270412\'s purchase_payment_status on every purchase (paid, partial and unpaid alike)',
    compared.s === 'paid,partial,unpaid' && disagree.length === 0, JSON.stringify({ compared, disagree }))
  // A failed payment is where they part: the stored figures follow the reversal too, so both say the same again.
  const reversedOnes = (await as('a', `select r.payment_status s, public.purchase_payment_status(p.balance, p.amount_paid, p.status) live
      from get_purchases_page(p_business_id => $1, p_limit => 500) r join purchases p on p.id = r.id
     where exists (select 1 from purchase_payments x where x.purchase_id = r.id and x.kind = 'reversal')`, [A])).rows
  ok('after a reversal the stored figures follow, so both rules agree on reversed purchases too', reversedOnes.length > 0 && reversedOnes.every((x) => x.s === x.live),
    JSON.stringify(reversedOnes))
}
ok('one record_purchase_payment (no ambiguous overload)', (await sup(`select count(*)::int n from pg_proc where proname = 'record_purchase_payment'`)).rows[0].n === 1)
ok('a six-argument positional call (record_supplier_payment, record_account_payment) still resolves',
  !!(await sup(`select to_regprocedure('public.record_purchase_payment(uuid, numeric, text, date, text, text, text, text)') x`)).rows[0].x
  && (await sup(`select count(*)::int n from pg_proc p where proname = 'record_purchase_payment' and pronargdefaults >= 2`)).rows[0].n === 1)
{
  const q = await record('a', { supplier: 'Positional', paid: 0, items: [{ id: 'P1', product_id: null, name: 'Item P1', qty: 1, cost: 80 }] })
  const r = (await as('a', `select record_purchase_payment($1, 30::numeric, 'Cash', null::date, 'note', 'Staff')::jsonb r`, [q.purchase.id])).rows[0].r
  ok('...called positionally with six arguments it records the payment', Number(r.balance) === 50 && r.replayed === false)
}
for (const fn of ['record_purchase_payment(uuid, numeric, text, date, text, text, text, text)', 'reverse_purchase_payment(uuid, text, text, text, text)',
  'get_purchases_page(uuid, text, text, text, integer, integer, date, date, text, text, date, date)', 'get_purchase_totals(uuid, date, date, text, text, text, date, date)',
  'get_purchase_payment_activity(uuid, date, date, text, text, text, integer, integer)']) {
  const g = (await sup(`select has_function_privilege('anon', 'public.${fn}', 'EXECUTE') a, has_function_privilege('authenticated', 'public.${fn}', 'EXECUTE') u,
      (select prosecdef from pg_proc where oid = 'public.${fn}'::regprocedure) d`)).rows[0]
  ok('grants: ' + fn.split('(')[0] + ' is definer, signed-in only', !g.a && g.u && g.d, JSON.stringify(g))
}
for (const fn of ['purchase_payment_rows(uuid, text, date, date, text, text, date, date)', 'purchase_payment_state(numeric, numeric)']) {
  ok('grants: ' + fn.split('(')[0] + ' is not callable by API roles', !(await sup(`select has_function_privilege('authenticated', 'public.${fn}', 'EXECUTE') x`)).rows[0].x)
}
void B
finish()
