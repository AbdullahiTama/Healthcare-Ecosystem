// A business's own payment methods at the till (carehub_20270431_pos_payment_methods): saved as one arrangement by the owner
// or a manager; a sale keeps the method's name of the day and the ledger its amount; renaming or switching off a method
// changes no recorded sale; split payments reconcile; another business sees and uses nothing.
//   node scripts/db-tests/posPaymentMethods.pglite.mjs
import { ok, expectError, finish, as, sup } from './_harness.mjs'
import { S, prodA, line, enc, mk, sale } from './_salesFixture.mjs'
import './_salePaymentsFixture.mjs'

await sup(`update products set price = 50000 where id = $1`, [prodA])
const show = (x) => JSON.stringify(x)
const BUILTIN = ['Cash', 'Transfer', 'POS', 'Split', 'Credit'].map((b) => ({ builtin: b, main: true }))
const save = (who, list, biz = S.A) => as(who, 'select * from public.save_pos_payment_methods($1, $2::jsonb)', [biz, JSON.stringify(list)]).then((r) => r.rows)
const custom = (rows) => rows.filter((r) => !r.builtin).map((r) => ({ id: r.id, name: r.name, icon: r.icon, active: r.is_active, main: r.show_on_main, more: r.show_in_more }))
let seq = 0
const ring = (cols, who = 'repA1') => mk(who, { txn: 'PM-' + (++seq), items: enc([line(prodA, 'Paracetamol', cols.total, 1)]), ...cols })
const split = (o) => JSON.stringify(JSON.stringify(o))
const ledger = async (id) => Object.fromEntries((await sup(`select method, sum(amount)::float8 a from sale_payment_lines where sale_id = $1 group by 1 order by 1`, [id])).rows.map((r) => [r.method, r.a]))

// ---- before anything is set up: the till as it was ----
ok('no rows: nothing to configure first', (await as('repA1', 'select count(*)::int n from pos_payment_methods')).rows[0].n === 0)
ok('a cash sale records Cash', show(await ledger(await ring({ total: 1000 }))) === '{"Cash":1000}')
ok('a built-in split records each tender', show(await ledger(await ring({ total: 1000, method: 'Split', split: split({ Cash: 400, POS: 600 }) }))) === '{"Cash":400,"POS":600}')
await expectError('a method the business does not have is refused', () => ring({ total: 1000, method: 'USSD' }), 'not a payment method')
await expectError('and so is one in a split', () => ring({ total: 1000, method: 'Split', split: split({ Cash: 400, USSD: 600 }) }), 'not a payment method')

// ---- the arrangement ----
await expectError('a cashier cannot change the methods', () => save('repA1', BUILTIN), '42501')
await expectError('nor another business', () => save('b', BUILTIN), '42501')
let rows = await save('a', [...BUILTIN, { name: ' USSD  code ', icon: 'smartphone', main: false, more: true }, { name: 'Mobile Money', icon: 'wallet', main: true }])
ok('created, in order, with the name tidied', show(rows.map((r) => r.name)) === show(['Cash', 'Transfer', 'POS', 'Split', 'Credit', 'USSD code', 'Mobile Money']), show(rows))
const ussd = rows.find((r) => r.name === 'USSD code').id
rows = await save('mgrA', [...custom(rows).reverse(), ...BUILTIN])
ok('a manager reorders; ids stay', rows[0].name === 'Mobile Money' && rows[1].id === ussd)
await expectError('names are unique, whatever the case', () => save('a', [...BUILTIN, ...custom(rows), { name: 'ussd CODE' }]), '23505')
for (const bad of ['Cash', 'credit', 'Total', 'POS (Card)']) await expectError(`"${bad}" is taken`, () => save('a', [...BUILTIN, ...custom(rows), { name: bad }]), 'already used by CareHub')
await expectError('a blank name', () => save('a', [...BUILTIN, ...custom(rows), { name: '  ' }]), 'name of up to 40')
await expectError('a stale screen that would drop a method', () => save('a', BUILTIN), 'another screen')
await expectError('a built-in method cannot be left out', () => save('a', [...BUILTIN.slice(1), ...custom(rows)]), 'another screen')
await expectError('an empty main screen', () => save('a', [...BUILTIN, ...custom(rows)].map((m) => ({ ...m, main: false }))), 'at least one')
await expectError('another business cannot take over a method', () => save('b', [...BUILTIN, { id: ussd, name: 'Stolen' }], S.B), '42501')
await expectError('nobody writes the table directly', () => as('a', `update pos_payment_methods set name = 'x'`), '42501')
await expectError('nor deletes from it', () => as('a', `delete from pos_payment_methods`), '42501')
ok('another business sees none of it', (await as('b', 'select count(*)::int n from pos_payment_methods')).rows[0].n === 0)
const many = await save('b', [...BUILTIN, ...Array.from({ length: 60 }, (_, i) => ({ name: 'Method ' + i }))], S.B)
ok('no small limit on how many', many.length === 65)

// ---- sales ----
const one = await ring({ total: 5000, method: 'USSD code' })
ok('a sale by a custom method: its own line, not Cash', show(await ledger(one)) === '{"USSD code":5000}')
ok('linked to the method', (await sup('select method_id from sale_payments where sale_id = $1', [one])).rows[0].method_id === ussd)
const four = await ring({ total: 50000, method: 'Split', split: split({ Cash: 10000, Transfer: 20000, POS: 10000, 'USSD code': 10000 }) })
ok('the four-way split of the brief', show(await ledger(four)) === '{"Cash":10000,"POS":10000,"Transfer":20000,"USSD code":10000}')
const two = await ring({ total: 3000, method: 'Split', split: split({ 'USSD code': 1000, 'Mobile Money': 2000 }) })
ok('a split of custom methods only', show(await ledger(two)) === '{"Mobile Money":2000,"USSD code":1000}')
const client = (await sup(`insert into clients (business_id, full_name) values ($1, 'Bisi Ade') returning id`, [S.A])).rows[0].id
const part = await ring({ total: 5000, method: 'Split', split: split({ Cash: 1000, 'USSD code': 1500 }), paid: 2500, balance: 2500, credit: true, clientId: client })
ok('a part-paid split: only money collected is on the ledger', show(await ledger(part)) === '{"Cash":1000,"USSD code":1500}')
const dep = await ring({ total: 5000, method: 'Credit', split: split({ 'Mobile Money': 700 }), paid: 700, balance: 4300, credit: true, clientId: client })
ok('a credit deposit by a custom method', show(await ledger(dep)) === '{"Mobile Money":700}')
ok('credit with nothing paid has no tender', show(await ledger(await ring({ total: 5000, method: 'Credit', paid: 0, balance: 5000, credit: true, clientId: client }))) === '{}')
await expectError('Credit is never a tender in a split', () => ring({ total: 1000, method: 'Split', split: split({ Cash: 500, Credit: 500 }) }), 'not a payment method')

// ---- rename and switch off: history stays ----
rows = (await sup('select * from pos_payment_methods where business_id = $1 order by sort_order', [S.A])).rows
const edit = (patch) => save('a', [...BUILTIN, ...custom(rows).map((m) => (m.id === ussd ? { ...m, ...patch } : m))])
rows = await edit({ name: 'Bank USSD', icon: 'phone' })
ok('renamed, same id', rows.find((r) => r.id === ussd).name === 'Bank USSD')
ok('the old sale keeps the old name', (await sale(one)).payment_method === 'USSD code' && show(await ledger(one)) === '{"USSD code":5000}')
const three = await ring({ total: 100, method: 'Bank USSD' })
ok('both names lead to one method', (await sup(`select count(distinct method_id)::int n from sale_payments where sale_id in ($1, $2)`, [one, three])).rows[0].n === 1)
await expectError('another method cannot take a name used before', () => save('a', [...BUILTIN, ...custom(rows), { name: 'USSD code' }]), '23505')
rows = await edit({ active: false })
await expectError('switched off: refused on a new sale', () => ring({ total: 100, method: 'Bank USSD' }), 'switched off')
await expectError('and in a split', () => ring({ total: 100, method: 'Split', split: split({ Cash: 50, 'Bank USSD': 50 }) }), 'switched off')
ok('its history is untouched', show(await ledger(four)) === '{"Cash":10000,"POS":10000,"Transfer":20000,"USSD code":10000}')
await sup(`update pos_payment_methods set deactivated_at = now() + interval '1 hour' where id = $1`, [ussd])
ok('a sale made before it was switched off still syncs', show(await ledger(await ring({ total: 100, method: 'Bank USSD' }))) === '{"Bank USSD":100}')
await expectError('a method on the ledger cannot be deleted, even by the database owner', () => sup('delete from pos_payment_methods where id = $1', [ussd]), '23503')

// ---- corrections ----
const correct = (id, method, alloc) => as('a', `select public.correct_sale_payment($1, $2, $3::jsonb, 'Keyed with the wrong method', null) r`,
  [id, method, JSON.stringify(Object.entries(alloc).map(([m, amount]) => ({ method: m, amount })))]).then((r) => r.rows[0].r)
const cash = await ring({ total: 2000 })
await correct(cash, 'Mobile Money', { 'Mobile Money': 2000 })
ok('Cash corrected to a custom method', show(await ledger(cash)) === '{"Mobile Money":2000}' && (await sale(cash)).payment_method === 'Mobile Money')
await correct(cash, 'Split', { Cash: 500, 'Mobile Money': 1500 })
ok('and to a split with it', show(await ledger(cash)) === '{"Cash":500,"Mobile Money":1500}')
await expectError('not to a method of nobody', () => correct(cash, 'Barter', { Barter: 2000 }), 'Choose Cash')
await expectError('nor inside a split', () => correct(cash, 'Split', { Cash: 500, Barter: 1500 }), 'not a payment method')
const day = (await sup(`select sum(l.amount)::float8 paid, (select sum(least(amount_paid, total))::float8 from sales where business_id = $1) sales from sale_payment_lines l where l.business_id = $1`, [S.A])).rows[0]
ok('every naira received is on the ledger once', day.paid === day.sales, show(day))
ok('a business can still be removed whole', !!(await sup('delete from businesses where id = $1', [S.B])))

finish()
