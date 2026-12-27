// Refunds by a business's own payment method, and deleting a sale refunded by another method than it was paid by
// (carehub_20270443_refund_methods), on the refund and deletion functions as production has them.
//   node scripts/db-tests/refundMethods.pglite.mjs
import fs from 'node:fs'
import { ok, expectError, finish, as, sup, db, applyMigrations, migrationPath } from './_harness.mjs'
import { S, prodA, line, enc, mk, sale, stock } from './_salesFixture.mjs'
import './_salePaymentsFixture.mjs'

// credit_payment_method alone from 20270442: the repayment functions it also changes have their own test.
const from442 = fs.readFileSync(migrationPath('carehub_20270442_credit_repayment_methods.sql'), 'utf8')
await db.exec(from442.match(/create or replace function public\.credit_payment_method[\s\S]*?end \$\$;/)[0] + `
  revoke all on function public.credit_payment_method(uuid, text) from public, anon, authenticated;`)

const show = (x) => JSON.stringify(x)
const BUILTIN = ['Cash', 'Transfer', 'POS', 'Split', 'Credit'].map((b) => ({ builtin: b, main: true }))
const save = (who, list, biz = S.A) => as(who, 'select * from public.save_pos_payment_methods($1, $2::jsonb)', [biz, JSON.stringify(list)])
  .then((r) => r.rows.filter((x) => !x.builtin).map((x) => ({ id: x.id, name: x.name, icon: x.icon, active: x.is_active, main: x.show_on_main, more: x.show_in_more })))
await sup(`update products set price = 1000, stock = 1000 where id = $1`, [prodA])
let seq = 0
const ring = (total, method = 'Cash', o = {}) => mk('repA1', { txn: 'RM-' + (++seq), items: enc([line(prodA, 'Paracetamol', total / 2, 2)]), total, method, ...o })
const refund = (who, id, amount, method, { returns = [], key = null } = {}) => as(who, 'select refund_sale($1, $2, $3, $4, $5::jsonb, $6) r', [id, amount, method, 'Damaged pack', JSON.stringify(returns), key]).then((r) => r.rows[0].r)
const del = (id) => as('a', 'select delete_sale($1, $2) r', [id, 'Entered twice']).then((r) => r.rows[0].r)
// Money still on the sale, by method (refunds and reversals taken off).
const held = async (id) => Object.fromEntries((await sup(`select method, sum(case when kind = 'refund' then -amount else amount end)::float8 a from sale_payment_lines where sale_id = $1 group by 1 order by 1`, [id])).rows.map((r) => [r.method, r.a]))
const net = async (id) => Object.values(await held(id)).reduce((n, v) => n + v, 0)
const offered = (who, biz = S.A) => as(who, 'select refund_payment_methods($1) m', [biz]).then((r) => r.rows.map((x) => x.m))

let own = await save('a', [...BUILTIN, { name: 'Moniepoint' }, { name: 'USSD' }, { name: 'Tucked away', main: false, more: false }])
const moniepoint = own.find((m) => m.name === 'Moniepoint').id
await save('b', [...BUILTIN, { name: 'Bitcoin' }], S.B)

// ---- before the update ----
await expectError('before the update an own method is refused', async () => refund('a', await ring(1000, 'Moniepoint'), 100, 'Moniepoint'), 'Refund method must be Cash')
const crossed = await ring(1000, 'Moniepoint')
await refund('a', crossed, 1000, 'Cash')
await del(crossed)
ok('before the update, deleting a sale refunded by another method took the money off twice', (await net(crossed)) === -1000, show(await held(crossed)))
const grants = () => sup(`select proname, proacl::text, prosecdef, proconfig::text from pg_proc where proname in ('refund_sale', 'delete_sale') order by 1`).then((r) => show(r.rows))
const wereGrants = await grants()
await applyMigrations(['carehub_20270443_refund_methods.sql'])
ok('who may refund and delete is unchanged', (await grants()) === wereGrants)
ok('rows already there are untouched', (await net(crossed)) === -1000)

// ---- refunds ----
const s1 = await ring(1000, 'Moniepoint')
const was = await stock(prodA)
const shift = (await as('a', 'select open_pos_shift($1, 500) id', [S.A])).rows[0].id
let r = await refund('a', s1, 500, 'Moniepoint', { returns: [{ product_id: prodA, qty: 1, condition: 'saleable' }], key: 'refund-lost' })
ok('refunded by Moniepoint: it comes off Moniepoint', Number(r.refunded) === 500 && show(await held(s1)) === '{"Moniepoint":500}', show(r))
ok('its row is linked to the method and the shift', show((await sup(`select method_id, shift_id from sale_payments where id = $1`, [r.payment_id])).rows[0]) === show({ method_id: moniepoint, shift_id: shift }))
ok('the returned item is back in stock', (await stock(prodA)) === was + 1)
ok('the audit trail names it', (await sup(`select metadata ->> 'method' m from audit_log where action = 'sale.refunded' and target_id = $1`, [s1])).rows[0].m === 'Moniepoint')
await refund('a', await ring(1000, 'USSD'), 100, 'Cash')
const closed = (await as('a', 'select close_pos_shift($1, 400) r', [shift])).rows[0].r
ok('the drawer is short only by the cash refund', Number(closed.expected_cash) === 400, show(closed))
await expectError('more than the sale holds', () => refund('a', s1, 500.01, 'Moniepoint'), 'at most 500')
await expectError('a method the business does not have', () => refund('a', s1, 10, 'Paypal'), 'not a payment method of this business')
await expectError('another business\'s method', () => refund('a', s1, 10, 'Bitcoin'), 'not a payment method of this business')
for (const word of ['Credit', 'Split', 'Unspecified', 'Cheque', '']) await expectError(`"${word}" is not a refund method`, () => refund('a', s1, 10, word), 'not a payment method')
await expectError('no method', () => refund('a', s1, 10, null), 'Refund method must be')
await expectError('staff who may not refund still may not', () => refund('repA1', s1, 10, 'Moniepoint'), 'Process refunds')
await expectError('nor another business', () => refund('b', s1, 10, 'Bitcoin'), 'Sale not found')
await refund('a', s1, 100, 'Transfer')
ok('the fixed methods work as before', show(await held(s1)) === '{"Moniepoint":500,"Transfer":-100}')

// ---- what the form offers ----
ok('own methods on the till, in order; not one hidden from it', show(await offered('repA1')) === '["Moniepoint","USSD"]')
ok('nothing of another business', show([await offered('b'), await offered('a', S.B)]) === '[[],[]]')
await expectError('nor to somebody signed out', () => offered(null), '42501')

// ---- renamed, switched off ----
const edit = async (patch) => { own = await save('a', [...BUILTIN, ...own.map((m) => (m.id === moniepoint ? { ...m, ...patch } : m))]) }
const s2 = await ring(1000, 'Moniepoint')
await edit({ name: 'Moniepoint Bank' })
await refund('a', s2, 1000, 'Moniepoint')
ok('refunded under today\'s name; the sale keeps the one it had', show(await held(s2)) === '{"Moniepoint":1000,"Moniepoint Bank":-1000}')
await edit({ active: false })
await expectError('switched off: refused', () => refund('a', s1, 10, 'Moniepoint Bank'), 'switched off')
ok('and no longer offered', show(await offered('a')) === '["USSD"]')
r = await refund('a', s1, 500, 'Moniepoint', { key: 'refund-lost' })
ok('a refund sent again gets its first answer, not a second refund', r.replayed === true && (await net(s1)) === 400)

// ---- deleting ----
r = await del(s2)
ok('renamed and refunded in full, then deleted: nothing more is taken off', Number(r.reversed) === 0 && (await net(s2)) === 0, show(await held(s2)))
r = await del(s1)
ok('part refunded by another method: only what is left', Number(r.reversed) === 400 && (await net(s1)) === 0, show(await held(s1)))
const s3 = await ring(1000, 'Split', { split: JSON.stringify(JSON.stringify({ Cash: 300, USSD: 700 })) })
r = await del(s3)
ok('never refunded: each method is reversed in full, as before', Number(r.reversed) === 1000 && show(await held(s3)) === '{"Cash":0,"USSD":0}')
const s4 = await ring(1000, 'Split', { split: JSON.stringify(JSON.stringify({ Cash: 300, USSD: 700 })) })
await refund('a', s4, 200, 'USSD')
r = await del(s4)
ok('refunded by a method it was paid by: each to zero, as before', Number(r.reversed) === 800 && show(await held(s4)) === '{"Cash":0,"USSD":0}')
ok('the sale itself is marked deleted', (await sale(s4)).status === 'deleted')
finish()
