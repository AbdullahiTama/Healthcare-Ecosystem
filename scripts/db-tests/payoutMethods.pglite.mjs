// Money a business pays out by its own payment method (carehub_20270444_payout_methods): expenses, purchases, a supplier's
// account, debts it owes and salaries, on the functions as production has them. HR tables are cut down to what the two salary
// functions read; the whole HR chain has its own suite (personnelPayments.db.test.js).
//   node scripts/db-tests/payoutMethods.pglite.mjs
import fs from 'node:fs'
import { ok, expectError, finish, as, sup, db, applyMigrations, migrationPath } from './_harness.mjs'
import { S } from './_salesFixture.mjs'
import './_salePaymentsFixture.mjs'

const file = (f) => fs.readFileSync(migrationPath(f), 'utf8')
const fnOf = (f, name) => file(f).match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\n(END )?\\$\\$;`, 'i'))[0]
await db.exec(`drop table debt_payments, account_payments, purchase_payments cascade;
  create table purchases (id uuid primary key default gen_random_uuid(), business_id uuid, supplier_name text, product_name text, quantity integer default 0,
    total_cost numeric default 0, amount_paid numeric default 0, balance numeric default 0, supply_date text, due_date text, status text default 'pending',
    notes text, created_at timestamp default now(), items jsonb);
  create table if not exists expenses (id uuid primary key default gen_random_uuid(), business_id uuid, category text, description text, amount numeric, date text,
    staff_name text, created_at timestamp default now(), recorded_by uuid, recorded_by_staff_id uuid, recorded_by_name text);
  alter table expenses enable row level security;
  drop policy if exists "expenses of own business" on expenses;
  create policy "expenses of own business" on expenses for all to authenticated using (business_id in (select current_business_ids())) with check (business_id in (select current_business_ids()));
  grant all on expenses to authenticated;
  alter table businesses add column if not exists timezone text not null default 'Africa/Lagos';`)
await db.exec(file('carehub_20261201_expenses_rpc_fix.sql').match(/create or replace function public\.expense_effective_date[\s\S]*?\$\$;/)[0])
await db.exec(fnOf('carehub_20270328_hr_employees.sql', 'hr_business_tz') + fnOf('carehub_20270328_hr_employees.sql', 'hr_today'))
await applyMigrations(['carehub_20270107_expense_payments.sql', 'carehub_20270112_expense_bulk_delete.sql', 'carehub_20261212_supplier_payments.sql',
  'carehub_20270113_debt_bulk_delete.sql', 'carehub_20270117_debt_and_supplier_accounts.sql', 'carehub_20270320_account_payments.sql'], { rerun: false })
const F420 = 'carehub_20270420_purchase_payment_tracking.sql'
await db.exec(file(F420).match(/ALTER TABLE public\.purchase_payments ADD COLUMN IF NOT EXISTS reference[\s\S]*?(?=\n-- ── 4\.)/)[0])
await db.exec(`do $$ declare f regprocedure; begin for f in select oid::regprocedure from pg_proc where proname = 'record_purchase_payment' loop execute 'drop function ' || f; end loop; end $$;`
  + fnOf('carehub_20261229_purchase_editing_and_analytics.sql', 'can_edit_purchases') + fnOf(F420, 'record_purchase_payment') + fnOf(F420, 'reverse_purchase_payment')
  + 'revoke all on function record_purchase_payment(uuid, numeric, text, date, text, text, text, text) from public, anon; grant execute on function record_purchase_payment(uuid, numeric, text, date, text, text, text, text) to authenticated;')
await db.exec(`create table employees (id uuid primary key default gen_random_uuid(), business_id uuid, first_name text, last_name text);
  create table hr_payroll_periods (id uuid primary key default gen_random_uuid(), business_id uuid, name text, pay_date date, status text, paid_by uuid, paid_at timestamptz, payment_reference text);
  create table hr_payroll_entries (id uuid primary key default gen_random_uuid(), business_id uuid, period_id uuid, employee_id uuid, employee_name text, net_kobo bigint);
  create function hr_can(b uuid, k text) returns boolean language sql stable security definer set search_path = public as $$ select is_business_owner(b) $$;`)
const F421 = fs.readdirSync(migrationPath(F420).replace(F420, '')).find((f) => f.startsWith('carehub_20270421'))
await db.exec(file(F421).match(/CREATE TABLE IF NOT EXISTS public\.hr_salary_payments \([\s\S]*?\n\);\nCREATE UNIQUE INDEX[^\n]*/)[0])
await db.exec(fnOf(F421, 'hr_salary_payments_guard') + `create trigger hr_salary_payments_guard before insert or update or delete on hr_salary_payments for each row execute function hr_salary_payments_guard();`
  + fnOf(F421, 'hr_record_salary_payment') + fnOf(F421, 'hr_mark_payroll_paid'))
await applyMigrations(['carehub_20270442_credit_repayment_methods.sql'], { rerun: false })

const show = (x) => JSON.stringify(x)
const one = (sql, p) => sup(sql, p).then((r) => r.rows[0])
const BUILTIN = ['Cash', 'Transfer', 'POS', 'Split', 'Credit'].map((b) => ({ builtin: b, main: true }))
const save = (who, list, biz = S.A) => as(who, 'select * from public.save_pos_payment_methods($1, $2::jsonb)', [biz, JSON.stringify(list)])
  .then((r) => r.rows.filter((x) => !x.builtin).map((x) => ({ id: x.id, name: x.name, icon: x.icon, active: x.is_active, main: x.show_on_main, more: x.show_in_more })))
let own = await save('a', [...BUILTIN, { name: 'Moniepoint' }, { name: 'USSD' }])
const id = own.find((m) => m.name === 'Moniepoint').id
await save('b', [...BUILTIN, { name: 'Bitcoin' }], S.B)
let seq = 0
const key = () => 'request-' + (++seq)
const expense = (who, amount, method, paid = amount, biz = S.A) => as(who, `insert into expenses (business_id, category, amount, date, amount_paid, payment_method) values ($1, 'Rent', $2, '2026-12-01', $3, $4) returning *`,
  [biz, amount, paid, method]).then((r) => r.rows[0])
const payExpense = (who, e, amount, method) => as(who, 'select record_expense_payment($1, $2, $3) r', [e, amount, method])
const purchase = async (total, supplier = 'Emzor') => (await one(`insert into purchases (business_id, supplier_name, product_name, total_cost, amount_paid, balance) values ($1, $2, 'Gloves', $3, 0, $3) returning id`, [S.A, supplier, total])).id
const payPurchase = (who, p, amount, method, k = key()) => as(who, 'select record_purchase_payment($1, $2, $3, p_request_key => $4) r', [p, amount, method, k]).then((r) => r.rows[0].r)
const owe = async (amount, party = 'Emzor') => (await one(`insert into debts (business_id, direction, party_name, amount, amount_paid, balance, status, source) values ($1, 'we_owe', $2, $3, 0, $3, 'pending', 'manual') returning id`, [S.A, party, amount])).id
const payDebt = (who, d, amount, method) => as(who, 'select record_debt_payment($1, $2, $3) r', [d, amount, method])
const payAccount = (who, allocations, method, k = key()) => as(who, `select record_account_payment($1, 'payable', 'emzor', $2::jsonb, $3, null, null, null, $4) r`, [S.A, JSON.stringify(allocations), method, k]).then((r) => r.rows[0].r)
const staff = (await one(`insert into employees (business_id, first_name, last_name) values ($1, 'Bisi', 'Ade') returning id`, [S.A])).id
const salary = (who, amount, method, k = key()) => as(who, `select hr_record_salary_payment($1, $2, $3, hr_today($1), $4, p_pay_period => 'December 2026', p_kind => 'bonus', p_request_key => $5) r`, [S.A, staff, amount, method, k]).then((r) => r.rows[0].r)
const period = async (net) => {
  const p = (await one(`insert into hr_payroll_periods (business_id, name, status) values ($1, 'Run ' || $2::text, 'approved') returning id`, [S.A, net])).id
  await sup(`insert into hr_payroll_entries (business_id, period_id, employee_id, employee_name, net_kobo) values ($1, $2, $3, 'Bisi Ade', $4)`, [S.A, p, staff, net])
  return p
}
const paidBy = (table, column, value) => one(`select method, method_id from ${table} where ${column} = $1 order by ctid desc limit 1`, [value])
const MONIE = show({ method: 'Moniepoint', method_id: id })

// ---- before the update ----
const oldExpense = (await expense('a', 100, 'Cheque')).id
await expectError('before the update: an expense', () => expense('a', 100, 'Moniepoint'), '23514')
await expectError('a purchase', async () => payPurchase('a', await purchase(100, 'Zed'), 10, 'Moniepoint'), 'Choose how the supplier')
await expectError('a salary', () => salary('a', 1000, 'Moniepoint'), 'Choose how it was paid')
const FNS = `('record_expense_payment', 'record_purchase_payment', 'record_supplier_payment', 'record_debt_payment', 'record_account_payment', 'hr_record_salary_payment', 'hr_mark_payroll_paid')`
const grants = () => sup(`select oid::regprocedure::text f, proacl::text, prosecdef, proconfig::text from pg_proc where proname in ${FNS} order by 1`).then((r) => show(r.rows))
const wereGrants = await grants()
await applyMigrations(['carehub_20270444_payout_methods.sql'])
ok('who may run the seven functions, and how, is unchanged', (await grants()) === wereGrants && JSON.parse(wereGrants).length === 7)
ok('an earlier expense is as it was', show(await one('select payment_method, method_id from expenses where id = $1', [oldExpense])) === '{"payment_method":"Cheque","method_id":null}')

// ---- expenses ----
let e = await expense('a', 1000, 'moniepoint', 400)
ok('an expense paid by Moniepoint, under its own spelling and linked', e.payment_method === 'Moniepoint' && e.method_id === id, show(e))
ok('and in the payment history', show(await paidBy('expense_payments', 'expense_id', e.id)) === MONIE)
await payExpense('repA1', e.id, 100, 'USSD')
ok('a later payment by another one', (await paidBy('expense_payments', 'expense_id', e.id)).method === 'USSD')
for (const m of ['Cash', 'Cheque', 'Other']) await payExpense('a', e.id, 10, m)
ok('the fixed methods work as before, unlinked', (await one(`select count(*)::int n from expense_payments where expense_id = $1 and method_id is null`, [e.id])).n === 3)
ok('an expense not paid yet has no method', show(await expense('a', 50, null, 0).then(({ payment_method: p, method_id: m }) => [p, m])) === '[null,null]')
await expectError('unknown', () => expense('a', 10, 'Paypal'), 'not a payment method of this business')
await expectError('unknown on a later payment', () => payExpense('a', e.id, 10, 'Bitcoin'), 'not a payment method of this business')
await expectError('another business is only told no', () => expense('b', 10, 'Moniepoint'), 'row-level security')
await expectError('whatever the method', () => expense('b', 10, 'Paypal'), 'row-level security')
await expectError('nor may it pay one', () => payExpense('b', e.id, 10, 'Bitcoin'), 'not found')
await as('a', `update expenses set description = 'Shop rent', method_id = null where id = $1`, [e.id])
ok('editing an expense keeps its method, and the link cannot be cleared by hand', show(await one('select payment_method, method_id from expenses where id = $1', [e.id])) === show({ payment_method: 'Moniepoint', method_id: id }))

// ---- purchases, a supplier's account, a debt we owe ----
const p1 = await purchase(1000)
let r = await payPurchase('a', p1, 300, 'Moniepoint', 'request-lost')
ok('a purchase', Number(r.balance) === 700 && show(await paidBy('purchase_payments', 'purchase_id', p1)) === MONIE)
await expectError('unknown on a purchase', () => payPurchase('a', p1, 10, 'Paypal'), 'not a payment method')
await expectError('no method', () => payPurchase('a', p1, 10, ' '), 'Choose how the supplier was paid')
await expectError('another business', () => payPurchase('b', p1, 10, 'Bitcoin'), 'Purchase not found')
const d1 = await owe(500)
await payDebt('a', d1, 100, 'Moniepoint')
ok('a debt we owe', show(await paidBy('debt_payments', 'debt_id', d1)) === MONIE)
await expectError('unknown on a debt', () => payDebt('a', d1, 10, 'Paypal'), 'not a payment method')
r = await as('a', `select record_supplier_payment($1, 'emzor', 800, 'USSD') r`, [S.A]).then((x) => x.rows[0].r)
ok('a supplier paid over a purchase and a debt', r.allocations.length === 2 && Number(r.balance) === 300
  && (await paidBy('purchase_payments', 'purchase_id', p1)).method === 'USSD' && (await paidBy('debt_payments', 'debt_id', d1)).method === 'USSD', show(r))
const p2 = await purchase(400)
r = await payAccount('a', [{ id: p2, amount: 150 }, { id: d1, amount: 50 }], 'Moniepoint', 'request-account')
ok('chosen items on the account', Number(r.amount) === 200 && show(await paidBy('account_payments', 'id', r.payment_id)) === MONIE
  && show(await paidBy('purchase_payments', 'purchase_id', p2)) === MONIE && show(await paidBy('debt_payments', 'debt_id', d1)) === MONIE)
await expectError('unknown on the account: nothing recorded', () => payAccount('a', [{ id: p2, amount: 10 }], 'Paypal'), 'not a payment method')
const pay = (await one(`select id from purchase_payments where purchase_id = $1 and method = 'Moniepoint'`, [p1])).id
await as('a', `select reverse_purchase_payment($1, 'Paid twice', 'reversed', $2, null)`, [pay, key()])
ok('its reversal goes back by the same method', show(await one(`select method, method_id, amount::float8 a from purchase_payments where reverses_payment_id = $1`, [pay])) === show({ method: 'Moniepoint', method_id: id, a: -300 }))

// ---- salaries ----
r = await salary('a', 500000, 'Moniepoint', 'salary-lost')
ok('a salary payment', show(await paidBy('hr_salary_payments', 'id', r.id)) === MONIE)
await expectError('unknown on a salary', () => salary('a', 10, 'Paypal'), 'not a payment method')
await expectError('no method on a salary', () => salary('a', 10, ''), 'Choose how it was paid')
await expectError('staff without payroll learn nothing', () => salary('repA1', 10, 'Paypal'), 'not allowed')
const run = await period(700000)
await as('a', `select hr_mark_payroll_paid($1, 'BULK-1', 'Moniepoint')`, [run])
ok('a pay run marked paid', show(await paidBy('hr_salary_payments', 'period_id', run)) === MONIE)
const run2 = await period(800000)
await expectError('unknown on a pay run', () => as('a', `select hr_mark_payroll_paid($1, 'BULK-2', 'Paypal')`, [run2]), 'not a payment method')
ok('and it is still not paid', (await one('select status from hr_payroll_periods where id = $1', [run2])).status === 'approved')

// ---- switched off, deleted and restored, sent again ----
const kept = show((await sup('select id, method, method_id, amount from expense_payments where expense_id = $1 order by id', [e.id])).rows)
const gone = (await as('a', 'select delete_expenses($1, $2) r', [S.A, [e.id]])).rows[0].r
own = await save('a', [...BUILTIN, ...own.map((m) => (m.id === id ? { ...m, name: 'Moniepoint Bank', active: false } : m))])
await expectError('switched off: an expense', () => expense('a', 10, 'Moniepoint Bank'), 'switched off')
await expectError('a purchase by a switched off method', () => payPurchase('a', p2, 10, 'Moniepoint Bank'), 'switched off')
await expectError('a salary by a switched off method', () => salary('a', 11, 'Moniepoint Bank'), 'switched off')
await as('a', 'select restore_deleted_expenses($1, $2)', [S.A, gone.deletion_id])
ok('a deleted expense comes back as it was, method and history', show((await sup('select id, method, method_id, amount from expense_payments where expense_id = $1 order by id', [e.id])).rows) === kept
  && show(await one('select payment_method, method_id from expenses where id = $1', [e.id])) === show({ payment_method: 'Moniepoint', method_id: id }))
ok('requests sent again get their first answer', (await payPurchase('a', p1, 300, 'Moniepoint', 'request-lost')).replayed === true
  && (await payAccount('a', [{ id: p2, amount: 150 }, { id: d1, amount: 50 }], 'Moniepoint', 'request-account')).replayed === true
  && (await salary('a', 500000, 'Moniepoint', 'salary-lost')).replayed === true)
finish()
