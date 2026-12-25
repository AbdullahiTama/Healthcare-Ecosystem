// Correcting how a completed sale was paid, including the amount received (carehub_20270429_correct_sale_payment):
// Cash <-> Credit, part-paid splits, settling; the sale, its payments, its one debt, shift cash and the audit trail move
// together or not at all; later repayments, refunds, items, totals and stock are never touched; permission and tenant
// boundaries hold. The letters are the owner's acceptance tests (docs/development/FINANCIAL_PAYMENT_CORRECTIONS.md).
//   node scripts/db-tests/correctSalePayment.pglite.mjs
import fs from 'node:fs'
import { ok, expectError, finish, as, sup, db, applyMigrations, migrationPath } from './_harness.mjs'
import { S, prodA, prodB, stock, line, enc, mk, sale, net, audits } from './_salesFixture.mjs'

// ---- live-shaped pieces the migrations rely on ----------------------------------------------------------------
await db.exec(`
  ALTER TABLE public.products ADD COLUMN IF NOT EXISTS cost_price numeric, ADD COLUMN IF NOT EXISTS price numeric,
    ADD COLUMN IF NOT EXISTS wholesale_price numeric;
  ALTER TABLE public.roles ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
  CREATE OR REPLACE FUNCTION public.can_view_cost_price(p_business_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT public.is_business_owner(p_business_id) $$;
  GRANT EXECUTE ON FUNCTION public.can_view_cost_price(uuid) TO authenticated;
  -- Live can_edit_prices rule (carehub_20270221): owner level, or a custom role with canEditPrice.
  CREATE OR REPLACE FUNCTION public.can_edit_prices(p_business_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT public.is_platform_admin() OR public.is_business_owner(p_business_id) OR EXISTS (
      SELECT 1 FROM staff s JOIN roles r ON r.business_id = s.business_id AND r.name = s.role
       WHERE s.business_id = p_business_id AND s.status = 'active' AND lower(s.email) = lower(auth.email())
         AND (r.permissions ->> 'canEditPrice') = 'true') $$;
  GRANT EXECUTE ON FUNCTION public.can_edit_prices(uuid) TO authenticated;
  CREATE OR REPLACE FUNCTION public.can_manage_staff_as(p_email text, p_business_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT EXISTS (SELECT 1 FROM businesses b WHERE b.id = p_business_id AND lower(b.email) = lower(trim(p_email))) $$;
  -- Customers (live columns used here).
  CREATE TABLE public.clients (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, full_name text, phone text);
  ALTER TABLE public.clients ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "clients of own business" ON public.clients FOR ALL
    USING (business_id IN (SELECT current_business_ids())) WITH CHECK (business_id IN (SELECT current_business_ids()));
  GRANT ALL ON public.clients TO authenticated;
  -- What get_receivable_activity reads besides sales, debts and sale_payments (carehub_20270117 / 20270320 shapes).
  CREATE TABLE public.debt_payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), debt_id uuid, kind text, method text,
    amount numeric, created_at timestamptz DEFAULT now(), paid_on date, staff_name text, note text, balance_after numeric,
    allocation_id uuid);
  CREATE TABLE public.account_payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, direction text,
    allocations jsonb NOT NULL DEFAULT '[]', reference text);
  -- get_debt_payment_dates also covers supplier debts.
  CREATE TABLE public.purchase_payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, purchase_id uuid, kind text, amount numeric,
    paid_on date, created_at timestamptz DEFAULT now());
  GRANT SELECT ON public.debt_payments, public.account_payments, public.purchase_payments TO authenticated;
`)
await applyMigrations(['carehub_20270226_sale_costs.sql', 'carehub_20270301_refund_returns_stock.sql',
  'carehub_20270318_sales_correction_permissions.sql', 'carehub_20270319_refund_return_conditions.sql'], { rerun: false })

// The live readers this migration changes in place, exactly as their migrations define them.
const grab = (file, start, end) => {
  const src = fs.readFileSync(migrationPath(file), 'utf8')
  const i = src.indexOf(start)
  const j = src.indexOf(end, i)
  if (i < 0 || j < 0) throw new Error(`could not find ${start} in ${file}`)
  return src.slice(i, j + end.length)
}
await db.exec(grab('carehub_20270108_staff_activity_expense_status.sql', 'CREATE OR REPLACE FUNCTION public.staff_activity(', '\nEND $$;'))
await db.exec(grab('carehub_20270320_account_payments.sql', 'CREATE OR REPLACE FUNCTION public.receivable_account_key(', '\n$$;'))
await db.exec(grab('carehub_20270320_account_payments.sql', 'CREATE OR REPLACE FUNCTION public.get_receivable_activity(', '\n$$;'))
await db.exec(grab('carehub_20270320_account_payments.sql', 'CREATE OR REPLACE FUNCTION public.get_receivable_accounts(', '\n$$;'))
await db.exec(grab('carehub_20270412_purchase_expiry_and_payment_filters.sql', 'CREATE OR REPLACE FUNCTION public.get_debt_payment_dates(', '\n$$;'))
await db.exec(`
  GRANT EXECUTE ON FUNCTION public.get_receivable_accounts(uuid) TO authenticated;
  REVOKE ALL ON FUNCTION public.staff_activity(uuid, timestamptz, timestamptz, integer) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.staff_activity(uuid, timestamptz, timestamptz, integer) TO authenticated;
  REVOKE ALL ON FUNCTION public.get_receivable_activity(uuid, text) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.get_receivable_activity(uuid, text) TO authenticated;
  GRANT EXECUTE ON FUNCTION public.receivable_account_key(uuid, text) TO authenticated;
`)
// Production order: carehub_20270408_sale_recipient_details (applied 2026-12-18) comes first. Its self-check needs the
// live grants on sales (no table-wide UPDATE for authenticated, nothing for anon; carehub_20270101).
await db.exec(`REVOKE UPDATE ON public.sales FROM authenticated; REVOKE ALL ON public.sales FROM anon`)
await applyMigrations(['carehub_20270408_sale_recipient_details.sql'], { rerun: false })
// Refused, with the reason, where the method-correction model is missing.
await expectError('the migration refuses to run before carehub_20270411',
  () => db.exec(fs.readFileSync(migrationPath('carehub_20270429_correct_sale_payment.sql'), 'utf8')), '20270411')
await applyMigrations(['carehub_20270411_sale_payment_method_corrections.sql'], { rerun: false })
await applyMigrations(['carehub_20270429_correct_sale_payment.sql'])

// ---- fixture: prices, a cashier role, customers, an open shift --------------------------------------------------
await sup(`update products set price = 1000, wholesale_price = 900 where id = $1`, [prodA])
await sup(`update products set price = 500 where id = $1`, [prodB])
const repRole = (await sup(`insert into roles (business_id, name, permissions) values ($1, 'Sales Rep', $2) returning id`,
  [S.A, JSON.stringify({ nav: ['pos'], canEditSales: false, canEditPrice: false })])).rows[0].id
const setPerms = (perms) => sup(`update roles set permissions = permissions || $2::jsonb where id = $1`, [repRole, JSON.stringify(perms)])
const clientA1 = (await sup(`insert into clients (business_id, full_name, phone) values ($1, 'Bisi Ade', '08030000001') returning id`, [S.A])).rows[0].id
const clientA2 = (await sup(`insert into clients (business_id, full_name, phone) values ($1, 'Chidi Obi', '08030000002') returning id`, [S.A])).rows[0].id
const clientB1 = (await sup(`insert into clients (business_id, full_name) values ($1, 'Other Shop Customer') returning id`, [S.B])).rows[0].id

const shift1 = (await as('repA1', `select public.open_pos_shift($1, 1000) id`, [S.A])).rows[0].id


let seq = 0
const ring = async (cols, who = 'repA1') => {
  const txn = 'CP-' + (++seq)
  return { id: await mk(who, { txn, items: enc([line(prodA, 'Paracetamol', cols.total, 1)]), ...cols }), txn }
}
const n = Number
const lines = (id) => sup(`select * from sale_payment_lines where sale_id = $1 order by received_at, method`, [id]).then((r) => r.rows)
const raw = (id) => sup(`select * from sale_payments where sale_id = $1 order by received_at, id`, [id]).then((r) => r.rows)
const tenders = async (id) => Object.fromEntries((await sup(
  `select method, sum(case when kind = 'refund' then -amount else amount end)::float8 a from sale_payment_lines where sale_id = $1 group by 1 order by 1`, [id])).rows.map((r) => [r.method, r.a]))
const debts = (txn) => sup(`select * from debts where source = 'credit_sale' and source_ref = $1 order by created_at`, [txn]).then((r) => r.rows)
const corrs = (id) => sup(`select * from sale_payment_method_corrections where sale_id = $1 order by created_at, payment_id, seq`, [id]).then((r) => r.rows)
const correct = (who, id, method, alloc = {}, o = {}) => as(who, `select public.correct_sale_payment($1, $2, $3::jsonb, $4, $5::jsonb) r`,
  [id, method, JSON.stringify(Object.entries(alloc).map(([m, amount]) => ({ method: m, amount }))), o.reason ?? 'Keyed with the wrong method', o.expected ? JSON.stringify(o.expected) : null])
  .then((r) => r.rows[0].r)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const show = (x) => JSON.stringify(x)
// What must never move: everything that is not the payment.
const FIXED = ['id', 'business_id', 'txn_no', 'client_id', 'client_name', 'items', 'subtotal', 'discount', 'total', 'created_at', 'shift_id', 'cashier_user_id', 'staff_name', 'notes', 'refunded_amount']
const fixed = (s) => show(FIXED.map((k) => s[k]))
const reconciled = async (label, id, txn) => {
  const s = await sale(id)
  const inMoney = (await lines(id)).filter((l) => l.kind !== 'refund').reduce((t, l) => t + n(l.amount), 0)
  const d = await debts(txn)
  const open = d.reduce((t, x) => t + n(x.balance), 0)
  ok(`${label}: payments = amount paid, paid + balance = total, one debt at most and it equals the balance`,
    inMoney === n(s.amount_paid) && n(s.amount_paid) + n(s.balance) === n(s.total) && d.length <= 1 && open === n(s.balance)
      && s.is_credit === (n(s.balance) > 0), show({ inMoney, paid: s.amount_paid, bal: s.balance, open, debts: d.length, credit: s.is_credit }))
}

// ---- A. Cash -> Bank Transfer -> POS ----------------------------------------------------------------------------
const a = await ring({ total: 1500, method: 'Cash', paid: 2000 }) // 2,000 tendered, 500 change
const aBefore = await sale(a.id), stockBefore = await stock(prodA)
const rawBefore = show(await raw(a.id))
const r1 = await correct('a', a.id, 'Transfer', { Transfer: 1500 })
let s = await sale(a.id)
ok('A Cash -> Bank Transfer stores Transfer, paid in full, no credit', s.payment_method === 'Transfer' && n(s.amount_paid) === 1500 && n(s.balance) === 0 && s.is_credit === false && s.payment_split === null, show(s))
ok('A the answer is the stored record', r1.payment_method === 'Transfer' && n(r1.amount_paid) === 1500 && n(r1.balance) === 0 && r1.unchanged === false && r1.txn_no === a.txn, show(r1))
ok('A items, prices, totals, date, receipt number, customer and stock are untouched', fixed(s) === fixed(aBefore) && (await stock(prodA)) === stockBefore)
ok('A the recorded payment row itself is not rewritten; the effective one is Transfer', show(await raw(a.id)) === rawBefore && same(await tenders(a.id), { Transfer: 1500 }))
await correct('a', a.id, 'POS', { POS: 1500 })
ok('A then to POS (Card)', (await sale(a.id)).payment_method === 'POS' && same(await tenders(a.id), { POS: 1500 }))
await reconciled('A', a.id, a.txn)
ok('A no debt was made for a paid sale', (await debts(a.txn)).length === 0)

// ---- B. Fully paid split: 30,000 = Cash 10,000 + Transfer 15,000 + POS 5,000 ------------------------------------
const b = await ring({ total: 30000, method: 'Cash' })
await correct('a', b.id, 'Split', { Cash: 10000, Transfer: 15000, POS: 5000 })
s = await sale(b.id)
ok('B a full split: each tender recorded once, nothing owed', s.payment_method === 'Split' && same(await tenders(b.id), { Cash: 10000, POS: 5000, Transfer: 15000 })
  && same(Object.entries(s.payment_split).sort(), [['Cash', 10000], ['POS', 5000], ['Transfer', 15000]]) && n(s.balance) === 0, show(s.payment_split))
await reconciled('B', b.id, b.txn)

// ---- C. Part-paid split: 35,000 with 30,000 received leaves 5,000 of customer credit -----------------------------
const c = await ring({ total: 35000, method: 'Cash', clientId: clientA1, client: 'Bisi Ade' })
const rc = await correct('a', c.id, 'Split', { Cash: 10000, Transfer: 15000, POS: 5000 })
s = await sale(c.id)
let d = await debts(c.txn)
ok('C the 5,000 left is customer credit, not a tender', n(s.amount_paid) === 30000 && n(s.balance) === 5000 && s.is_credit === true
  && same(await tenders(c.id), { Cash: 10000, POS: 5000, Transfer: 15000 }) && !('Credit' in s.payment_split), show(s))
ok('C one debt for the customer, linked to the sale', d.length === 1 && n(d[0].balance) === 5000 && n(d[0].amount) === 35000 && n(d[0].amount_paid) === 30000
  && d[0].client_id === clientA1 && d[0].party_name === 'Bisi Ade' && d[0].direction === 'owes_us' && d[0].status === 'pending' && rc.credit_action === 'created' && rc.debt_id === d[0].id, show(d))
await reconciled('C', c.id, c.txn)
const debtId = d[0].id
await correct('a', c.id, 'Split', { Cash: 10000, Transfer: 5000 })
d = await debts(c.txn)
ok('C less received: the same debt grows', d.length === 1 && d[0].id === debtId && n(d[0].balance) === 20000)
const rc3 = await correct('a', c.id, 'Split', { Cash: 10000, Transfer: 25000 })
d = await debts(c.txn)
ok('C paid in full: the same debt is settled and kept, not deleted', d.length === 1 && d[0].id === debtId && n(d[0].balance) === 0 && d[0].status === 'paid' && rc3.credit_action === 'settled')
const rc4 = await correct('a', c.id, 'Cash', { Cash: 30000 })
d = await debts(c.txn)
ok('C a part payment by one method reopens the same debt', d.length === 1 && d[0].id === debtId && n(d[0].balance) === 5000 && d[0].status === 'pending' && rc4.credit_action === 'reopened' && (await sale(c.id)).payment_method === 'Cash')
await reconciled('C after four corrections', c.id, c.txn)

// ---- D. Cash -> Credit, and Credit -> paid ------------------------------------------------------------------------
const e = await ring({ total: 8000, method: 'Cash', clientId: clientA2, client: 'Chidi Obi' })
await correct('a', e.id, 'Credit')
s = await sale(e.id); d = await debts(e.txn)
ok('D Cash -> Credit: no money received, the whole total owed', s.payment_method === 'Credit' && n(s.amount_paid) === 0 && n(s.balance) === 8000 && same(await tenders(e.id), {}) && d.length === 1 && n(d[0].balance) === 8000, show(s))
ok('D nothing received means nothing to refund', await as('a', `select public.refund_sale($1, 100, 'Cash', 'try it')`, [e.id]).then(() => false, (x) => /at most 0/.test(x.message)))
await reconciled('D credit', e.id, e.txn)
await correct('a', e.id, 'Credit', { Transfer: 3000 })
s = await sale(e.id)
ok('D Credit with a deposit', s.payment_method === 'Credit' && n(s.balance) === 5000 && same(s.payment_split, { Transfer: 3000 }) && same(await tenders(e.id), { Transfer: 3000 }))
await correct('a', e.id, 'Cash', { Cash: 8000 })
ok('D Credit -> Cash settles it', (await debts(e.txn))[0].status === 'paid' && n((await sale(e.id)).balance) === 0 && same(await tenders(e.id), { Cash: 8000 }))
await reconciled('D paid', e.id, e.txn)

// A sale made on credit, with a debt the app wrote, that was really paid: the till payment is recorded at the sale.
const mkCredit = async (total, cols = {}) => {
  const x = await ring({ total, method: 'Credit', paid: 0, balance: total, credit: true, clientId: clientA1, client: 'Bisi Ade', ...cols })
  await sup(`insert into debts (business_id, client_id, direction, party_name, amount, amount_paid, balance, due_date, status, description, source, source_ref)
             values ($1, $2, 'owes_us', 'Bisi Ade', $3, $4, $5, '2027-01-31', 'pending', 'Credit sale', 'credit_sale', $6)`, [S.A, clientA1, total, cols.paid ?? 0, total - (cols.paid ?? 0), x.txn])
  return x
}
const f = await mkCredit(6000)
await correct('a', f.id, 'POS', { POS: 6000 })
let fl = await lines(f.id)
s = await sale(f.id)
ok('D a credit sale that was paid gets its payment, dated and shifted with the sale', fl.length === 1 && fl[0].kind === 'sale' && fl[0].method === 'POS' && fl[0].shift_id === s.shift_id
  && fl[0].received_by === s.cashier_user_id && Math.abs(new Date(fl[0].received_at) - new Date((await sup(`select (created_at at time zone 'UTC') t from sales where id = $1`, [f.id])).rows[0].t)) < 5, show(fl))
d = await debts(f.txn)
ok('D its own debt is settled, due date kept, no second debt', d.length === 1 && d[0].status === 'paid' && d[0].due_date === '2027-01-31')
await reconciled('D credit paid', f.id, f.txn)

// ---- Later repayments are facts of their own ----------------------------------------------------------------------
const g = await mkCredit(10000)
await as('repA1', `select public.record_sale_payment($1, 4000, 'Transfer')`, [g.id])
const col = (await raw(g.id)).find((p) => p.kind === 'collection')
await expectError('E a repayment already collected is not counted twice: 10,000 at the till + 4,000 later is refused', () => correct('a', g.id, 'Cash', { Cash: 10000 }), 'at most 6,000.00')
ok('E the refusal changed nothing', n((await sale(g.id)).balance) === 6000 && n((await debts(g.txn))[0].balance) === 6000 && (await corrs(g.id)).length === 0 && (await audits(g.id)).length === 0)
await correct('a', g.id, 'Cash', { Cash: 6000 })
ok('E 6,000 at the till + 4,000 collected settles the sale and keeps the repayment row', n((await sale(g.id)).amount_paid) === 10000 && same(await tenders(g.id), { Cash: 6000, Transfer: 4000 })
  && show((await raw(g.id)).find((p) => p.id === col.id)) === show(col))
await reconciled('E', g.id, g.txn)
await correct('a', g.id, 'Credit')
ok('E back to Credit: only the repayment remains, 6,000 owed on the one debt', n((await sale(g.id)).balance) === 6000 && same(await tenders(g.id), { Transfer: 4000 }) && (await debts(g.txn)).length === 1)
await as('repA1', `select public.record_sale_payment($1, 6000, 'POS')`, [g.id])
ok('E repayments go on working after corrections', n((await sale(g.id)).balance) === 0 && (await debts(g.txn))[0].status === 'paid')
await reconciled('E settled by repayment', g.id, g.txn)

// ---- Validation ---------------------------------------------------------------------------------------------------
const v = await ring({ total: 5000, method: 'Cash', clientId: clientA1, client: 'Bisi Ade' })
const vBefore = show(await sale(v.id))
const bad = [
  ['a negative amount', 'Split', { Cash: 6000, Transfer: -1000 }, 'zero or more'],
  ['more than the total', 'Transfer', { Transfer: 5000.01 }, 'more than the sale total'],
  ['fractions of a kobo', 'Cash', { Cash: 10.001 }, 'kobo'],
  ['Cash holding a Transfer amount', 'Cash', { Transfer: 5000 }, 'One payment method'],
  ['Cash with nothing received', 'Cash', {}, 'choose Credit'],
  ['a split of one full tender', 'Split', { Cash: 5000 }, 'at least two'],
  ['an empty split', 'Split', {}, 'at least two'],
  ['Credit paid in full', 'Credit', { Cash: 5000 }, 'balance to pay later'],
  ['credit as a tender', 'Split', { Cash: 1000, Credit: 4000 }, 'Cash, Transfer, POS'],
  ['an unknown method', 'Cheque', { Cash: 5000 }, 'Choose Cash'],
]
for (const [what, m, al, why] of bad) await expectError(`F refused: ${what}`, () => correct('a', v.id, m, al), why)
await expectError('F a method given twice is refused', () => as('a', `select public.correct_sale_payment($1, 'Split', '[{"method":"Cash","amount":1000},{"method":"Cash","amount":1000}]', 'Twice cash')`, [v.id]), 'once')
await expectError('F a reason is required', () => correct('a', v.id, 'Transfer', { Transfer: 5000 }, { reason: '  ' }), 'reason')
await expectError('F a stale screen is refused', () => correct('a', v.id, 'Transfer', { Transfer: 5000 }, { expected: { method: 'Cash', amount_paid: 4000, balance: 1000 } }), 'changed by someone else')
const walkIn = await ring({ total: 5000, method: 'Cash' })
await expectError('F credit needs a customer on the sale', () => correct('a', walkIn.id, 'Credit'), 'needs a customer')
ok('F every refusal left the sale, payments, debts and audit exactly as they were', show(await sale(v.id)) === vBefore && (await corrs(v.id)).length === 0 && (await debts(v.txn)).length === 0
  && (await audits(v.id)).length === 0 && (await audits(walkIn.id)).length === 0)

// Sent twice (a lost answer): one correction, one audit row.
const twice = { expected: { method: 'Cash', amount_paid: 5000, balance: 0 } }
await correct('a', v.id, 'Split', { Cash: 1000, Transfer: 1000 }, twice)
const again = await correct('a', v.id, 'Split', { Transfer: 1000, Cash: 1000 }, twice)
ok('F the same request again changes nothing', again.unchanged === true && n(again.balance) === 3000 && (await audits(v.id)).length === 1 && (await debts(v.txn)).length === 1)

// ---- Refunds --------------------------------------------------------------------------------------------------------
const h = await ring({ total: 4000, method: 'Cash', clientId: clientA1, client: 'Bisi Ade' })
await as('a', `select public.refund_sale($1, 1000, 'Cash', 'One pack back')`, [h.id])
await expectError('G received cannot fall below what was refunded', () => correct('a', h.id, 'Credit', { Cash: 500 }), 'already refunded')
await correct('a', h.id, 'Credit', { Cash: 2500 })
await expectError('G the refund limit follows the corrected amount', () => as('a', `select public.refund_sale($1, 1501, 'Cash', 'Too much')`, [h.id]), 'at most 1500')
await as('a', `select public.refund_sale($1, 1500, 'Cash', 'The rest')`, [h.id])
ok('G refunds are kept', (await raw(h.id)).filter((p) => p.kind === 'refund').length === 2 && n((await sale(h.id)).refunded_amount) === 2500)

// ---- Shifts ---------------------------------------------------------------------------------------------------------
const open1 = await ring({ total: 700, method: 'Cash' })
await correct('a', open1.id, 'Transfer', { Transfer: 700 })
const late = await ring({ total: 900, method: 'Cash', clientId: clientA1, client: 'Bisi Ade' })
const lateCredit = await mkCredit(1100)
const cashNow = n((await sup(`select 1000 + coalesce(sum(case when kind='refund' then -amount else amount end),0) x from sale_payment_lines where shift_id = $1 and method = 'Cash'`, [shift1])).rows[0].x)
const closed = (await as('repA1', `select public.close_pos_shift($1, $2) r`, [shift1, cashNow])).rows[0].r
ok('H an open shift closes on the corrected cash', n(closed.expected_cash) === cashNow && n(closed.difference) === 0)
await correct('a', late.id, 'Credit')
await correct('a', lateCredit.id, 'Cash', { Cash: 1100 })
const adj = (await sup(`select sale_id, cash_delta::float8 d, after_shift_close, from_method, to_method from sale_payment_method_corrections where shift_id = $1 and after_shift_close order by created_at`, [shift1])).rows
ok('H after the close the shift keeps its figures and shows adjustments: -900 and +1,100',
  adj.length === 2 && adj[0].d === -900 && adj[0].to_method === 'None' && adj[1].d === 1100 && adj[1].from_method === 'None'
  && n((await sup(`select expected_cash from pos_shifts where id = $1`, [shift1])).rows[0].expected_cash) === cashNow, show(adj))

// ---- Together with the other corrections ----------------------------------------------------------------------------
const k = await ring({ total: 2000, method: 'Cash', clientId: clientA1, client: 'Bisi Ade' })
await correct('a', k.id, 'Cash', { Cash: 1200 })
const kp = (await lines(k.id))[0]
const edit = (id, items, methods) => as('a', `select public.edit_sale($1, $2::jsonb, 0, $3, 'Bisi Ade', 'Second look', $4::jsonb) r`, [id, JSON.stringify(items), clientA1, JSON.stringify(methods)]).then((r) => r.rows[0].r)
await edit(k.id, [line(prodA, 'Paracetamol', 2000, 1)], [{ payment_id: kp.id, method: 'POS' }])
ok('I edit_sale corrects the method of the corrected amount (1,200, not the 2,000 first keyed)', same(await tenders(k.id), { POS: 1200 }) && n((await sale(k.id)).balance) === 800)
const mine = await lines(k.id)
ok('I the view shows the amount in effect and the amount first recorded', n(mine[0].payment_amount) === 1200 && n(mine[0].original_amount) === 2000 && mine[0].original_method === 'Cash')
await reconciled('I', k.id, k.txn)
await as('a', `select public.delete_sale($1, 'Duplicate entry')`, [k.id])
ok('I deleting it reverses exactly the corrected money', same(await tenders(k.id), { POS: 0 }) && (await debts(k.txn)).length === 0)
await expectError('I a deleted sale cannot be corrected', () => correct('a', k.id, 'Cash', { Cash: 2000 }), 'completed sale')
const two = await ring({ total: 3000, method: 'Split', split: JSON.stringify({ Cash: 1000, Transfer: 2000 }) })
await correct('a', two.id, 'Split', { Cash: 1000, POS: 2000 })
const tc = await corrs(two.id)
ok('I a split sale with two payment rows: only the wrong one is corrected', same(await tenders(two.id), { Cash: 1000, POS: 2000 }) && tc.length === 1 && tc[0].from_method === 'Transfer' && tc[0].to_method === 'POS', show(tc))
await correct('a', two.id, 'Transfer', { Transfer: 3000 })
ok('I two payment rows folded into one tender', same(await tenders(two.id), { Transfer: 3000 }) && (await sale(two.id)).payment_split === null)

// Customer credit pages.
const paidDates = async (txn) => (await as('a',
  `select x.* from public.get_debt_payment_dates($1::uuid[]) x join debts d on d.id = x.debt_id where d.source_ref = $2`, [[S.A], txn])).rows
ok('J a debt whose payment was corrected away has no payment date; a split payment counts once per payment',
  (await paidDates(late.txn)).length === 0 && (await paidDates(e.txn))[0].payment_count === 1 && (await paidDates(v.txn))[0].payment_count === 1)
const accounts = (await as('a', `select * from public.get_receivable_accounts($1)`, [S.A])).rows
ok('J customer accounts add up to the open sale balances', accounts.reduce((t, x) => t + n(x.outstanding), 0)
  === n((await sup(`select sum(balance) b from debts where business_id = $1 and direction = 'owes_us'`, [S.A])).rows[0].b), show(accounts))

// ---- Permission and tenant boundaries -------------------------------------------------------------------------------
const p = await ring({ total: 1000, method: 'Cash' })
await expectError('K staff without "Edit sales" are refused', () => correct('repA1', p.id, 'Transfer', { Transfer: 1000 }), 'Edit sales')
await expectError('K another business is told the sale does not exist', () => correct('b', p.id, 'Transfer', { Transfer: 1000 }), 'Sale not found')
await expectError('K the platform admin is not a member either', () => correct('admin', p.id, 'Transfer', { Transfer: 1000 }), 'Sale not found')
await expectError('K an unauthenticated caller cannot call it', () => correct('anon', p.id, 'Transfer', { Transfer: 1000 }), '42501')
ok('K refused callers changed nothing', (await sale(p.id)).payment_method === 'Cash' && (await corrs(p.id)).length === 0 && (await audits(p.id)).length === 0)
await setPerms({ canEditSales: true })
await correct('repA1', p.id, 'Transfer', { Transfer: 1000 }, { reason: 'Customer sent a transfer' })
const [au] = await audits(p.id)
ok('K staff with "Edit sales" can, and the audit row says who, what and why', au.action === 'sale.payment_corrected' && au.actor_type === 'staff' && au.metadata.actor_role === 'Sales Rep' && !!au.metadata.staff_name
  && au.metadata.reason === 'Customer sent a transfer' && au.metadata.txn_no === p.txn && au.metadata.before.payment_method === 'Cash' && au.metadata.after.payment_method === 'Transfer'
  && n(au.metadata.before.amount_paid) === 1000 && n(au.metadata.after.balance) === 0 && au.metadata.after.is_credit === false, show(au))
const ac = (await audits(c.id))[0].metadata
ok('K the audit keeps the split and what happened to the customer credit', same(Object.entries(ac.after.payment_split).sort(), [['Cash', 10000], ['POS', 5000], ['Transfer', 15000]]) && ac.credit.action === 'created' && n(ac.credit.balance_after) === 5000 && n(ac.before.balance) === 0)
for (const sql of [`update audit_log set metadata = '{}' where target_id = '${p.id}'`, `delete from audit_log where target_id = '${p.id}'`]) await as('a', sql).catch(() => {})
ok('K the business cannot alter or remove its audit rows', (await audits(p.id)).length === 1 && (await audits(p.id))[0].metadata.reason === 'Customer sent a transfer')
await expectError('K nor write the corrections ledger directly', () => as('a', `delete from sale_payment_method_corrections where sale_id = $1`, [p.id]), '42501')

// ---- All or nothing ---------------------------------------------------------------------------------------------------
await db.exec(`create function public.t_boom() returns trigger language plpgsql as $f$ begin raise exception 'audit store down'; end $f$;
  create trigger t_boom before insert on public.audit_log for each row execute function public.t_boom();`)
const z = await ring({ total: 2500, method: 'Cash', clientId: clientA1, client: 'Bisi Ade' })
const zBefore = show([await sale(z.id), await lines(z.id)])
await expectError('L a failure at the last step (the audit row)', () => correct('a', z.id, 'Credit'), 'audit store down')
ok('L rolls back the payment, the sale and the debt', show([await sale(z.id), await lines(z.id)]) === zBefore && (await debts(z.txn)).length === 0 && (await corrs(z.id)).length === 0)
await db.exec(`drop trigger t_boom on public.audit_log`)

// ---- Stock ------------------------------------------------------------------------------------------------------------
const st = await ring({ total: 2500, method: 'Cash', clientId: clientA1, client: 'Bisi Ade' })
const stockState = async () => show([await stock(prodA), (await sup(`select count(*)::int c from stock_movements`)).rows[0].c, (await sup(`select count(*)::int c from sales`)).rows[0].c])
const stBefore = await stockState()
await correct('a', st.id, 'Credit'); await correct('a', st.id, 'Split', { Cash: 500, POS: 500 }); await correct('a', st.id, 'Transfer', { Transfer: 2500 })
ok('M three corrections move no stock, write no stock movement and create no sale', (await stockState()) === stBefore)

finish()
