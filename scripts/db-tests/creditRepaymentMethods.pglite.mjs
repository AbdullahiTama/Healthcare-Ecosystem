// Customers' later repayments by a business's own payment method (carehub_20270442_credit_repayment_methods), on the real
// repayment functions: a credit sale, a customer's credit sales, a debt recorded by hand, and one payment over an account.
// Balances, the ledger, the shift's expected cash, the account history, and what is still refused.
//   node scripts/db-tests/creditRepaymentMethods.pglite.mjs
import fs from 'node:fs'
import { ok, expectError, finish, as, sup, db, applyMigrations, migrationPath } from './_harness.mjs'
import { S, prodA, line, enc, mk, sale } from './_salesFixture.mjs'
import './_salePaymentsFixture.mjs'

// The readers' stand-in tables give way to the real ones. The readers themselves stay as production has them today (their
// first version, in 20270320, is older than the corrections model).
const readers = (await sup(`select pg_get_functiondef(oid) d from pg_proc where proname in ('get_receivable_activity', 'get_receivable_accounts')`)).rows
await db.exec(`drop table debt_payments, account_payments, purchase_payments cascade;
  create table purchases (id uuid primary key default gen_random_uuid(), business_id uuid, supplier_name text, product_name text, quantity integer default 0,
    total_cost numeric default 0, amount_paid numeric default 0, balance numeric default 0, supply_date text, due_date text, status text default 'pending',
    notes text, created_at timestamp default now(), items jsonb);`)
await db.exec(fs.readFileSync(migrationPath('carehub_20270112_expense_bulk_delete.sql'), 'utf8').match(/create or replace function public\.member_can_delete[\s\S]*?\$\$;\nrevoke[^\n]*\n/)[0])
await applyMigrations(['carehub_20261212_supplier_payments.sql', 'carehub_20270113_debt_bulk_delete.sql', 'carehub_20270117_debt_and_supplier_accounts.sql',
  'carehub_20270320_account_payments.sql'], { rerun: false })
for (const { d } of readers) await db.exec(d)

const show = (x) => JSON.stringify(x)
const one = (sql, p) => sup(sql, p).then((r) => r.rows[0])
const BUILTIN = ['Cash', 'Transfer', 'POS', 'Split', 'Credit'].map((b) => ({ builtin: b, main: true }))
const save = (who, list, biz = S.A) => as(who, 'select * from public.save_pos_payment_methods($1, $2::jsonb)', [biz, JSON.stringify(list)])
  .then((r) => r.rows.filter((x) => !x.builtin).map((x) => ({ id: x.id, name: x.name, icon: x.icon, active: x.is_active, main: x.show_on_main, more: x.show_in_more })))
await sup(`update products set price = 1000, stock = 1000 where id = $1`, [prodA])
const client = (await one(`insert into clients (business_id, full_name) values ($1, 'Bisi Ade') returning id`, [S.A])).id
const KEY = 'client:' + client
let seq = 0
// A credit sale and the debt it raises (as the till records them).
async function credit(total) {
  const txn = 'CR-' + (++seq)
  const id = await mk('repA1', { txn, client: 'Bisi Ade', clientId: client, items: enc([line(prodA, 'Paracetamol', total, 1)]), total, method: 'Credit', paid: 0, balance: total, credit: true })
  const debt = (await one(`insert into debts (business_id, direction, party_name, amount, amount_paid, balance, status, source, source_ref, client_id)
    values ($1, 'owes_us', 'Bisi Ade', $2, 0, $2, 'pending', 'credit_sale', $3, $4) returning id`, [S.A, total, txn, client])).id
  return { id, debt }
}
const debtRow = async (amount, direction = 'owes_us', biz = S.A, party = 'Bisi Ade') => (await one(`insert into debts (business_id, direction, party_name, amount, amount_paid, balance, status, source, client_id)
  values ($1, $2, $3, $4, 0, $4, 'pending', 'manual', $5) returning id`, [biz, direction, party, amount, direction === 'owes_us' && biz === S.A ? client : null])).id
const paySale = (who, id, amount, method) => as(who, 'select record_sale_payment($1, $2, $3) r', [id, amount, method]).then((r) => r.rows[0].r)
const payCustomer = (who, ids, amount, method) => as(who, 'select record_customer_payment($1, $2, $3, $4) r', [S.A, ids, amount, method]).then((r) => r.rows[0].r)
const payDebt = (who, id, amount, method) => as(who, 'select record_debt_payment($1, $2, $3) r', [id, amount, method]).then((r) => r.rows[0].r)
let req = 0
const payAccount = (who, allocations, method, { direction = 'receivable', key = KEY, request = 'request-' + (++req) } = {}) => as(who,
  'select record_account_payment($1, $2, $3, $4::jsonb, $5, null, null, null, $6) r', [S.A, direction, key, JSON.stringify(allocations), method, request]).then((r) => r.rows[0].r)
const ledger = async (id) => Object.fromEntries((await sup(`select method, sum(amount)::float8 a from sale_payment_lines where sale_id = $1 and kind = 'collection' group by 1 order by 1`, [id])).rows.map((r) => [r.method, r.a]))

let own = await save('a', [...BUILTIN, { name: 'Moniepoint', icon: 'landmark' }, { name: 'USSD', icon: 'hash' }, { name: 'Cheque', icon: 'cheque' }])
const id = (name) => own.find((m) => m.name === name).id
const moniepoint = id('Moniepoint')
await save('b', [...BUILTIN, { name: 'Bitcoin' }], S.B)

// ---- before the update ----
const before = await credit(1000)
await expectError('before the update a repayment by a method of its own is refused', () => paySale('repA1', before.id, 100, 'Moniepoint'), 'Cash, Transfer or POS')
const old = await debtRow(500)
await payDebt('repA1', old, 200, 'Cheque')
const grants = () => sup(`select p.oid::regprocedure::text f, proacl::text, prosecdef, proconfig::text, pg_get_userbyid(proowner) o from pg_proc p
  where proname in ('record_sale_payment', 'record_customer_payment', 'record_debt_payment', 'record_account_payment') order by 1`).then((r) => show(r.rows))
const wereGrants = await grants()
await applyMigrations(['carehub_20270442_credit_repayment_methods.sql'])
ok('who may run the four functions, and how, is unchanged', (await grants()) === wereGrants)
ok('an earlier payment is as it was', show(await one('select method, method_id from debt_payments where debt_id = $1', [old])) === '{"method":"Cheque","method_id":null}')

// ---- one credit sale, during a shift ----
const shift = (await as('repA1', 'select open_pos_shift($1, 500) id', [S.A])).rows[0].id
let r = await paySale('repA1', before.id, 400, 'Moniepoint')
ok('a credit sale is repaid by Moniepoint', Number(r.applied) === 400 && Number(r.balance) === 600)
ok('the ledger has it under its own name', show(await ledger(before.id)) === '{"Moniepoint":400}')
ok('linked to the method, on the shift', show(await one(`select method_id, shift_id from sale_payments where sale_id = $1 and kind = 'collection'`, [before.id])) === show({ method_id: moniepoint, shift_id: shift }))
ok('the sale and its debt moved by the amount', show(await one(`select s.amount_paid::float8 p, s.balance::float8 b, d.amount_paid::float8 dp, d.balance::float8 db from sales s, debts d where s.id = $1 and d.id = $2`, [before.id, before.debt])) === '{"p":400,"b":600,"dp":400,"db":600}')
await paySale('repA1', before.id, 250, 'Cash')
const closed = (await as('repA1', 'select close_pos_shift($1, 750) r', [shift])).rows[0].r
ok('the shift expects only the cash: 500 float + 250, not the 400', Number(closed.expected_cash) === 750, show(closed))
await expectError('a method the business does not have', () => paySale('repA1', before.id, 10, 'Paypal'), 'not a payment method of this business')
await expectError('another business\'s method', () => paySale('repA1', before.id, 10, 'Bitcoin'), 'not a payment method of this business')
for (const word of ['Credit', 'Split', 'Unspecified', '']) await expectError(`"${word}" is never a way to repay`, () => paySale('repA1', before.id, 10, word), 'not a payment method')
await expectError('no method', () => paySale('repA1', before.id, 10, null), 'Payment method must be')
await expectError('another business learns nothing about the sale or its methods', () => paySale('b', before.id, 10, 'Moniepoint'), 'Sale not found')
await expectError('nor somebody signed out', () => as(null, 'select record_sale_payment($1, 10, $2)', [before.id, 'Moniepoint']), '42501')
await expectError('the lookup itself is not callable', () => as('a', `select credit_payment_method($1, 'Moniepoint')`, [S.A]), '42501')

// ---- a customer's credit sales, oldest first ----
const c1 = await credit(300)
const c2 = await credit(700)
r = await payCustomer('repA1', [c1.id, c2.id], 500, 'USSD')
ok('one repayment over two sales', Number(r.amount) === 500 && Number(r.balance) === 500 && show([await ledger(c1.id), await ledger(c2.id)]) === '[{"USSD":300},{"USSD":200}]', show(r))
await expectError('an unknown method: nothing is recorded', () => payCustomer('repA1', [c2.id], 100, 'Paypal'), 'not a payment method')
ok('and the balance stands', Number((await sale(c2.id)).balance) === 500)
await expectError('another business cannot use it', () => payCustomer('b', [c2.id], 100, 'USSD'), 'Customer account not found')

// ---- a debt recorded by hand ----
const d1 = await debtRow(1000)
r = await payDebt('repA1', d1, 300, 'moniepoint')
ok('stored under the method\'s own spelling, linked', show(await one('select method, method_id, balance_after::float8 b from debt_payments where debt_id = $1', [d1])) === show({ method: 'Moniepoint', method_id: moniepoint, b: 700 }))
await payDebt('repA1', d1, 100, 'Cheque')
await payDebt('repA1', d1, 100, 'Other')
ok('Cheque and Other mean what they always did', show((await sup('select method, method_id from debt_payments where debt_id = $1 order by created_at, balance_after desc offset 1', [d1])).rows) === '[{"method":"Cheque","method_id":null},{"method":"Other","method_id":null}]')
await expectError('unknown', () => payDebt('repA1', d1, 10, 'Paypal'), 'not a payment method')
const owed = await debtRow(900, 'we_owe', S.A, 'Emzor')
await expectError('what we owe is still paid by the fixed list', () => payDebt('a', owed, 100, 'Moniepoint'), 'Cash, Transfer, POS, Cheque or Other')
await payDebt('a', owed, 100, 'Transfer')
await expectError('another business\'s owner', () => payDebt('b', d1, 10, 'Moniepoint'), 'not found')
await expectError('a row that skips the functions still needs a real method', () => sup(`insert into debt_payments (business_id, debt_id, amount, method, kind, paid_on, balance_after) values ($1, $2, 1, 'Paypal', 'payment', current_date, 1)`, [S.A, d1]), '23514')
await expectError('nor can one be written from the app', () => as('a', `update debt_payments set method = 'Cash'`), '42501')

// ---- one payment over a customer's account ----
const c3 = await credit(400)
r = await payAccount('repA1', [{ id: c3.debt, amount: 150 }, { id: d1, amount: 200 }], 'Moniepoint', { request: 'request-lost' })
ok('a credit sale and a debt together', Number(r.amount) === 350 && show(await ledger(c3.id)) === '{"Moniepoint":150}'
  && show(await one('select method, method_id from debt_payments where allocation_id = $1', [r.payment_id])) === show({ method: 'Moniepoint', method_id: moniepoint }), show(r))
ok('the payment itself names it', show(await one('select method, method_id from account_payments where id = $1', [r.payment_id])) === show({ method: 'Moniepoint', method_id: moniepoint }))
ok('and so does the audit trail', (await one(`select metadata ->> 'method' m from audit_log where target_id = $1`, [r.payment_id])).m === 'Moniepoint')
await expectError('Other is still not for credit sales', () => payAccount('repA1', [{ id: c3.debt, amount: 10 }], 'Other'), 'or a payment method of your own')
await payAccount('repA1', [{ id: c3.debt, amount: 10 }], 'Cheque')
ok('Cheque is, for a business that has it as a method', show(await one(`select method_id from sale_payments where sale_id = $1 and method = 'Cheque'`, [c3.id])) === show({ method_id: id('Cheque') }))
await expectError('unknown: nothing recorded', () => payAccount('repA1', [{ id: c3.debt, amount: 10 }, { id: d1, amount: 10 }], 'Paypal'), 'not a payment method')
await expectError('a supplier account keeps the fixed list', () => payAccount('a', [{ id: owed, amount: 10 }], 'Moniepoint', { direction: 'payable', key: 'emzor' }), 'Cash, Transfer, POS, Cheque or Other')
await payAccount('a', [{ id: owed, amount: 10 }], 'Cash', { direction: 'payable', key: 'emzor' })
await expectError('even where a row is written directly', () => sup(`insert into account_payments (business_id, direction, party_key, amount, method, paid_on, allocations, recorded_by, request_key)
  values ($1, 'payable', 'emzor', 1, 'Moniepoint', current_date, '[]', $2, 'request-direct')`, [S.A, client]), '23514')
const activity = (await as('repA1', 'select get_receivable_activity($1, $2) r', [S.A, KEY])).rows[0].r
const by = {}
for (const p of activity.payments) by[p.method] = (by[p.method] || 0) + Number(p.amount)
ok('the customer\'s history lists each method by name', by.Moniepoint === 1050 && by.USSD === 500 && by.Cash === 250 && by.Cheque === 310 && by.Other === 100, show(by))

// ---- renamed, then switched off ----
const edit = async (patch) => { own = await save('a', [...BUILTIN, ...own.map((m) => (m.id === moniepoint ? { ...m, ...patch } : m))]) }
await edit({ name: 'Moniepoint Bank' })
await payDebt('repA1', d1, 50, 'Moniepoint')
ok('a screen still showing the old name records the new one', show((await sup('select method, sum(amount)::float8 a from debt_payments where method_id = $1 group by 1 order by 1', [moniepoint])).rows) === '[{"method":"Moniepoint","a":500},{"method":"Moniepoint Bank","a":50}]')
await paySale('repA1', c3.id, 20, 'Moniepoint Bank')
ok('earlier repayments keep the name they had', show(await ledger(c3.id)) === '{"Cheque":10,"Moniepoint":150,"Moniepoint Bank":20}')
await edit({ active: false })
await expectError('switched off: refused on a sale', () => paySale('repA1', c3.id, 10, 'Moniepoint Bank'), 'switched off')
await expectError('on a customer\'s sales', () => payCustomer('repA1', [c3.id], 10, 'Moniepoint Bank'), 'switched off')
await expectError('on a debt', () => payDebt('repA1', d1, 10, 'Moniepoint Bank'), 'switched off')
await expectError('and on an account', () => payAccount('repA1', [{ id: d1, amount: 10 }], 'Moniepoint Bank'), 'switched off')
r = await payAccount('repA1', [{ id: c3.debt, amount: 150 }, { id: d1, amount: 200 }], 'Moniepoint', { request: 'request-lost' })
ok('a payment sent again gets its first answer, and is not paid twice', r.replayed === true && Number(r.amount) === 350 && show(await ledger(c3.id)) === '{"Cheque":10,"Moniepoint":150,"Moniepoint Bank":20}')
await expectError('a method with repayments is never deleted', () => sup('delete from pos_payment_methods where id = $1', [moniepoint]), '23503')

// ---- delete a debt and bring it back ----
const kept = show((await sup('select id, method, method_id, amount from debt_payments where debt_id = $1 order by id', [d1])).rows)
const gone = (await as('a', 'select delete_debts($1, $2) r', [S.A, [d1]])).rows[0].r
await as('a', 'select restore_deleted_debts($1, $2)', [S.A, gone.deletion_id])
ok('a deleted debt comes back with its payments, methods and links', gone.deleted === 1 && show((await sup('select id, method, method_id, amount from debt_payments where debt_id = $1 order by id', [d1])).rows) === kept)
finish()
