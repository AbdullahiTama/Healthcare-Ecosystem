// Blind Sales (carehub_20270455): a role that sells without seeing the sales figures, enforced by the database.
//   node scripts/db-tests/blindSales.pglite.mjs
import { ok, expectError, finish, as, sup, db, applyMigrations, USERS } from './_harness.mjs'
import { S, prodA, line, enc, mk } from './_salesFixture.mjs'
import './_salePaymentsFixture.mjs'

const rows = (who, sql, p) => as(who, sql, p).then((r) => r.rows)
const n = async (who, table) => Number((await rows(who, `select count(*) n from ${table} where business_id = $1`, [S.A]))[0].n)
const setRole = async (permissions) => {
  await sup(`delete from roles where business_id = $1 and name = 'Sales Rep'`, [S.A])
  if (permissions) await sup(`insert into roles (business_id, name, permissions) values ($1, 'Sales Rep', $2::jsonb)`, [S.A, JSON.stringify(permissions)])
}
// The live column grants on sales (carehub_20270101): what the till may change on a held sale.
await db.exec('GRANT UPDATE (balance, client_id, client_name, discount, items, notes, subtotal, total) ON public.sales TO authenticated')
await sup(`insert into clients (business_id, full_name) values ($1, 'Bola')`, [S.A])
const client = (await sup('select id from clients limit 1')).rows[0].id
const items = enc([line(prodA, 'Paracetamol', 100, 1)])

const old = await mk('a', { txn: 'OLD-1', total: 5000, items })
await mk('repA1', { txn: 'MINE-OLD', total: 700, items })
await as('repA1', 'select * from open_pos_shift($1, 1000)', [S.A])
const before = { sales: await n('repA1', 'sales'), pay: await n('repA1', 'sale_payments') }
await applyMigrations(['carehub_20270455_blind_sales.sql'])
ok('no role has the switch: everyone reads what they did', await n('repA1', 'sales') === before.sales && await n('repA1', 'sale_payments') === before.pay && before.pay > 0)

for (const v of [false, null, 'yes', 1]) {
  await setRole({ blindSales: v })
  ok(`blindSales ${JSON.stringify(v)} restricts nothing`, await n('repA1', 'sales') === before.sales)
}
await setRole({ blindSales: true, canViewReports: true, canViewFinance: true, canProcessRefunds: true })
ok('blind: no completed sale is readable, not even their own earlier one', await n('repA1', 'sales') === 0)
ok('blind: no payment', await n('repA1', 'sale_payments') === 0 && await n('repA1', 'sale_payment_lines') === 0)
ok('blind: asking for one sale by id returns nothing', (await rows('repA1', 'select * from sales where id = $1', [old])).length === 0)
ok('blind: aggregates see nothing', (await rows('repA1', 'select sum(total) t from sales'))[0].t === null)
ok('the owner still sees everything', await n('a', 'sales') === before.sales)
ok('another role still sees everything', await n('mgrA', 'sales') === before.sales)
ok('another business sees nothing of it', await n('b', 'sales') === 0)

// Selling
const cash = await mk('repA1', { txn: 'NEW-1', total: 100, items })
ok('blind: a sale is recorded and comes back for the receipt', !!cash && (await rows('repA1', 'select txn_no from sales where id = $1', [cash]))[0]?.txn_no === 'NEW-1')
ok('blind: with its payment', (await rows('repA1', 'select 1 from sale_payments where sale_id = $1', [cash])).length === 1)
const offline = (await rows('repA1', `insert into sales (business_id, txn_no, total, amount_paid, payment_method, items, created_at, recorded_at)
  values ($1, 'OFF-1', 100, 100, 'Cash', $2, now() - interval '3 days', now() + interval '10 years') returning id, recorded_at <= now() ok`, [S.A, items]))[0]
ok('blind: a sale rung up offline days ago is accepted, and its arrival time cannot be forged', offline.ok === true)
await sup(`update sales set recorded_at = now() - interval '11 minutes' where id in ($1, $2)`, [cash, offline.id])
ok('blind: it is no longer readable after ten minutes', (await rows('repA1', 'select 1 from sales where id in ($1, $2)', [cash, offline.id])).length === 0)

const held = await mk('repA1', { txn: 'HLD-1', total: 200, paid: 0, balance: 200, hold: true, items })
ok('blind: held sales stay readable', (await rows('repA1', 'select 1 from sales where id = $1', [held])).length === 1)
ok('blind: a held sale is edited in place', (await rows('repA1', `update sales set notes = 'x' where id = $1 and is_on_hold returning id`, [held])).length === 1)
const charged = await mk('repA1', { txn: 'FROM-HOLD', total: 200, items, resumedFrom: held })
ok('blind: a held sale is completed', !!charged && (await sup('select status from sales where id = $1', [held])).rows[0].status === 'converted')
await sup(`update sales set recorded_at = now() - interval '11 minutes' where id = $1`, [held])
ok('blind: the finished hold is gone from their list', (await rows('repA1', 'select 1 from sales where id = $1', [held])).length === 0)

const credit = await mk('a', { txn: 'CR-1', total: 500, paid: 0, balance: 500, credit: true, clientId: client, client: 'Bola', method: 'Credit', items })
ok('blind: a credit sale still owed is readable, so it can be collected', (await rows('repA1', 'select 1 from sales where id = $1', [credit])).length === 1)
await as('repA1', `select * from record_sale_payment($1, 500, 'Cash')`, [credit])
ok('blind: the repayment is taken and the sale leaves their view', Number((await sup('select balance from sales where id=$1', [credit])).rows[0].balance) === 0
  && (await rows('repA1', 'select 1 from sales where id = $1', [credit])).length === 0)

// Shift
const shift = (await rows('repA1', 'select id, expected_cash from pos_shifts where business_id = $1', [S.A]))
ok('blind: sees their own open shift only', shift.length === 1 && shift[0].expected_cash === null)
const closed = (await rows('repA1', 'select close_pos_shift($1, 900, null) r', [shift[0].id]))[0].r
ok('blind: closing does not tell the expected cash', !('expected_cash' in closed) && !('difference' in closed) && Number(closed.counted_cash) === 900, JSON.stringify(closed))
ok('blind: the closed shift is not readable', await n('repA1', 'pos_shifts') === 0)
const own = (await rows('a', 'select expected_cash, counted_cash from pos_shifts where id = $1', [shift[0].id]))[0]
ok('the owner sees expected and counted', own.expected_cash !== null && Number(own.counted_cash) === 900)
await as('mgrA', 'select * from open_pos_shift($1, 0)', [S.A])
const s2 = (await sup('select id from pos_shifts where closed_at is null')).rows[0].id
ok('others are still told the expected cash', 'expected_cash' in (await rows('mgrA', 'select close_pos_shift($1, 0, null) r', [s2]))[0].r)

// Audit trail
await as('a', `select delete_sale($1, 'test reason')`, [old])
ok('blind: no sale entries in the audit trail', (await rows('repA1', `select 1 from audit_log where target_type = 'sale'`)).length === 0)
ok('the owner reads them', (await rows('a', `select 1 from audit_log where target_type = 'sale'`)).length > 0)

// Branches, and turning it off
const branch = (await sup(`insert into businesses (name, email, parent_business_id) values ('Branch', 'branch@a.test', $1) returning id`, [S.A])).rows[0].id
await sup(`insert into sales (business_id, txn_no, total) values ($1, 'BR-1', 10)`, [branch])
ok('blind: branches below are covered too', Number((await rows('repA1', 'select count(*) n from sales where business_id = $1', [branch]))[0].n) === 0)
ok('the Owner is never blind, even with a role row of that name', await (async () => {
  await sup(`insert into roles (business_id, name, permissions) values ($1, 'Owner', '{"blindSales": true}')`, [S.A])
  return (await n('repA2', 'sales')) > 0 && (await n('a', 'sales')) > 0
})())
await setRole({ blindSales: false })
ok('switched off: sales are readable again at once', await n('repA1', 'sales') > 0)
await setRole({ blindSales: true })
await sup(`update staff set status = 'inactive' where email = $1`, [USERS.repA1.email])
ok('inactive staff read nothing either way', await n('repA1', 'sales') === 0)
await sup('grant select, insert, update, delete on roles to authenticated')
await rows('a', `update roles set permissions = '{"blindSales": false, "canMakeSales": true}' where business_id = $1 and name = 'Sales Rep'`, [S.A])
const roleAudit = (await rows('a', `select action, metadata from audit_log where target_type = 'role' and action = 'role.updated' and metadata ->> 'role' = 'Sales Rep'`))
ok('a permission change is in the audit trail, before and after', roleAudit.length === 1 && roleAudit[0].action === 'role.updated'
  && roleAudit[0].metadata.changed.blindSales.from === true && roleAudit[0].metadata.changed.blindSales.to === false, JSON.stringify(roleAudit))
await expectError('the anonymous role cannot read sales', () => as('anon', 'select * from sales'), '42501')
finish()
