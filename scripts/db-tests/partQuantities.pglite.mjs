// Selling part of a unit (carehub_20270445), and one product on two lines in two units, on the real sale functions.
// Packaging, purchases and stock in parts: productUnits.pglite.mjs.
//   node scripts/db-tests/partQuantities.pglite.mjs
import { ok, finish, as, sup, applyMigrations, expectError } from './_harness.mjs'
import { S, stock, enc, mk, sale } from './_salesFixture.mjs'
import { T, make, unitLine } from './_unitSalesFixture.mjs'

const lines = async (sid) => { const i = (await sale(sid)).items; return typeof i === 'string' ? JSON.parse(i) : i }
let n = 0
const sell = (items, total, extra = {}, who = 'repA1') => mk(who, { txn: 'P' + (++n), items: enc(items), total, ...extra })
const edit = (sid, items, discount = 0) => as('a', `select edit_sale($1,$2::jsonb,$3,null,'Walk-in','Weighed again',null,null)`, [sid, JSON.stringify(items), discount])
const refund = (sid, amount, qty, id) => as('a', `select refund_sale(p_sale_id => $1, p_amount => $2, p_method => 'Cash', p_reason => 'Returned', p_returns => $3::jsonb)`, [sid, amount, JSON.stringify([{ product_id: id, qty }])])
const MARK = (part) => [{ label: 'Gram', base: true, retail: true }, { label: 'Kilogram', of: 'Gram', count: 1000, retail: true, retail_price: 333.33, part }, { label: 'Bag', of: 'Gram', count: 7, retail: true, retail_price: 10, part }]

const id = await make('Flour', 10000, 1)
let u = await T(MARK(true), id)
const l = (unit, qty, price, extra) => ({ ...unitLine(id, unit, qty, price, extra), name: 'Flour', qty: Math.round(qty * unit.factor) })
await expectError('before the update 2.5 kg cannot be sold', () => sell([l(u.Kilogram, 2.5, 333.33)], 833.33), 'does not match its unit')
await applyMigrations(['carehub_20270445_part_quantities.sql'])
await expectError('nor after it, until the unit is marked', () => sell([l(u.Kilogram, 2.5, 333.33)], 833.33), 'does not match its unit')
u = await T(MARK(true), id)

const s1 = await sell([l(u.Kilogram, 2.5, 333.33)], 833.33)
{
  const [x] = await lines(s1)
  ok('2.5 kg takes 2,500 g and is kept as sold, to the kobo', await stock(id) === 7500 && x.qty === 2500 && x.unit.qty === 2.5 && x.unit.base_qty === 2500 && x.unit.line_total === 833.33, JSON.stringify(x))
}
await sell([l(u.Kilogram, 2, 333.33)], 666.66)
ok('a whole quantity is as it was', await stock(id) === 5500)
await expectError('a part that is not whole grams', () => sell([{ ...l(u.Bag, 0.5, 10), qty: 3.5 }], 5), '')
await expectError('nor rounded to look whole', () => sell([{ ...l(u.Bag, 0.5, 10), qty: 4 }], 5), 'does not match its unit')
await expectError('more than 3 decimals', () => sell([{ ...l(u.Kilogram, 0.0005, 333.33), qty: 1 }], 0.17), 'does not match its unit')
await expectError('half a gram', () => sell([{ id, name: 'Flour', qty: 0.5, price: 1, unit: { id: u.Gram.id, qty: 0.5, price: 1 } }], 0.5), '')
await expectError('the kilo price is still guarded', () => sell([l(u.Kilogram, 2.5, 300)], 750), 'price')
ok('nothing refused took stock', await stock(id) === 5500)

{
  const [x] = await lines(s1)
  await edit(s1, [{ ...x, qty: 1250, unit: { ...x.unit, qty: 1.25 } }])
  const [y] = await lines(s1)
  ok('corrected to 1.25 kg: 1,250 g come back', await stock(id) === 6750 && y.unit.qty === 1.25 && y.unit.line_total === 416.66 && Number((await sale(s1)).total) === 416.66, JSON.stringify([y, (await sale(s1)).total]))
  await T(MARK(false), id)
  await edit(s1, [y], 0.66)
  ok('after the mark is switched off an earlier sale can still be corrected as it reads', (await lines(s1))[0].unit?.qty === 1.25 && Number((await sale(s1)).total) === 416)
  await expectError('but not sold again', () => sell([l(u.Kilogram, 1.25, 333.33)], 416.66), 'does not match its unit')
  await refund(s1, 100, 300, id)
  ok('a return counts grams', await stock(id) === 7050)
}

// ---- a pack and loose cards of one product in one sale ----------------------------------------------------------------------
const c = await make('Ciprotab', 100, 100, 90)
const v = await T([{ label: 'Tablet', base: true, retail: true }, { label: 'Card', of: 'Tablet', count: 10, retail: true, retail_price: 950 }, { label: 'Pack', of: 'Card', count: 2, retail: true, retail_price: 1700 }], c)
const both = await sell([unitLine(c, v.Pack, 2, 1700), unitLine(c, v.Card, 1, 950), unitLine(c, v.Tablet, 3, 100)], 4650)
{
  const x = await lines(both)
  ok('2 packs, a card and 3 tablets take 53, each line at its own price', await stock(c) === 47 && x.map((i) => i.unit.label + i.unit.line_total).join() === 'Pack3400,Card950,Tablet300', JSON.stringify(x))
  const m = (await sup(`select sum(quantity)::int q from stock_movements where source_id = $1`, [both])).rows[0].q
  ok('and the ledger says so once', m === -53, m)
  await expectError('no more can come back than was sold over all the lines', () => refund(both, 100, 54, c), '')
  await refund(both, 1700, 20, c)
  ok('a pack returned puts 20 back', await stock(c) === 67)
  await expectError('an edit cannot take out what was already returned', () => edit(both, [{ ...x[2], qty: 3 }]), '')
  await edit(both, [x[0], { ...x[1], qty: 20, unit: { ...x[1].unit, qty: 2 } }, x[2]])
  ok('one line corrected leaves the others', await stock(c) === 57 && (await lines(both)).map((i) => i.unit.qty).join() === '2,2,3' && Number((await sale(both)).total) === 5600)
}
finish()
