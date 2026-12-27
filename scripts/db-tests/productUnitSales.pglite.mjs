// Selling in a unit (carehub_20270432): price guard, stock, the line's snapshot, edits, refund and history, on the real
// sale functions. Packaging rules, purchases and stock: productUnits.pglite.mjs.
//   node scripts/db-tests/productUnitSales.pglite.mjs
import { ok, finish, as, sup, expectError } from './_harness.mjs'
import { S, stock, enc, mk, sale } from './_salesFixture.mjs'
import { T, make, LIST, unitLine } from './_unitSalesFixture.mjs'

const id = await make('Ciprotab', 1000, 100, 90)
let u = await T(LIST, id)
const l = (unit, qty, price, extra) => unitLine(id, unit, qty, price, extra)
let n = 0
const sell = (who, items, total, extra = {}) => mk(who, { txn: 'U' + (++n), items: enc(items), total, ...extra })
const lines = async (sid) => { const i = (await sale(sid)).items; return typeof i === 'string' ? JSON.parse(i) : i }

const retail = await sell('repA1', [l(u.Card, 2, 950)], 1900)
ok('retail: 2 cards take 20 tablets', await stock(id) === 980, await stock(id))
{
  const [x] = await lines(retail)
  ok('the line keeps unit, label, packaging, factor, base quantity, unit price and line total from the database', x.unit.label === 'Card' && x.unit.qty === 2 && x.unit.factor === 10
    && x.unit.base_qty === 20 && x.unit.price === 950 && x.unit.line_total === 1900 && x.unit.pack === '10 Tablets per Card' && x.unit.base === 'Tablet', JSON.stringify(x.unit))
}
const wholesale = await sell('repA1', [l(u.Pack, 5, 1700)], 8500)
ok('wholesale: 5 packs take 100 tablets at the pack price', await stock(id) === 880 && (await lines(wholesale))[0].unit.line_total === 8500)
await sell('repA1', [l(u.Tablet, 4, 100)], 400)
ok('dispensing: 4 tablets take 4 at the product\'s price', await stock(id) === 876)
await sell('repA1', [l(u.Trio, 7, 100)], 700)
ok('a price that does not divide evenly (3 for 100) is accepted at its exact total', await stock(id) === 855)
await sell('repA1', [{ id, name: 'Ciprotab', qty: 3, price: 100 }], 300)
ok('a till that knows no units still sells tablets', await stock(id) === 852)

const refuse = (name, items, total, text, who = 'repA1') => expectError(name, () => sell(who, items, total), text)
await refuse('a unit at a price nobody listed', [l(u.Card, 1, 900)], 900, 'price')
await refuse('the tablet price ×10 is not a card price', [l(u.Card, 1, 1000)], 1000, 'price')
await refuse('a unit that is not sold has no price to sell at', [l(u.Carton, 1, 95000)], 95000, 'price')
await refuse('a wholesale pack cannot be passed off at the card price', [l(u.Pack, 1, 950)], 950, 'price')
await refuse('quantity that does not match the unit', [{ ...l(u.Card, 2, 950), qty: 5 }], 475, 'does not match its unit')
await refuse('half a unit', [l(u.Card, 1.5, 950)], 1425, '')
await refuse('a unit price that does not match the line price', [{ ...l(u.Card, 1, 950), price: 100, unit: { id: u.Card.id, qty: 1, price: 1 } }], 1000, 'Price override not allowed')
await refuse('the same from someone who may edit prices', [{ ...l(u.Card, 1, 950), price: 100, unit: { id: u.Card.id, qty: 1, price: 1 } }], 1000, 'does not match its unit', 'a')
ok('nothing refused took stock', await stock(id) === 852)
await sell('a', [l(u.Card, 1, 900)], 900)
ok('someone who may edit prices can sell a card at another price', await stock(id) === 842)
{
  // Two tills selling at once: PGlite is one connection, so this is the second sale of a pair. The race itself: unitSales.pg.test.js.
  const last = await make('Last card', 15, 10)
  const v = await T([{ label: 'Tablet', base: true, retail: true }, { label: 'Card', of: 'Tablet', count: 10, retail: true, retail_price: 90 }], last)
  const c = () => sell('repA1', [{ id: last, name: 'Last card', qty: 10, price: 9, unit: { id: v.Card.id, qty: 1, price: 90 } }], 90)
  await c()
  const second = await c()
  const m = (await sup('select quantity, reason from stock_movements where source_id=$1', [second])).rows[0]
  // The till checks stock before charging. A sale that still gets through is never lost: it takes what is there and says so.
  ok('the second card takes the 5 tablets left, is recorded as 5 short, and stock never goes below zero', await stock(last) === 0 && m.quantity === -5 && m.reason.includes('short by 5'), JSON.stringify(m))
}

// ---- corrections -------------------------------------------------------------------------------------------------------------
const edit = (sid, items) => as('a', `select edit_sale($1,$2::jsonb,0,null,'Walk-in','Counted wrong',null,null)`, [sid, JSON.stringify(items)])
{
  const [x] = await lines(retail)
  await edit(retail, [{ ...x, qty: 30, unit: { ...x.unit, qty: 3 } }])
  const [y] = await lines(retail)
  ok('editing 2 cards to 3 takes 10 more and restates the line', await stock(id) === 832 && y.unit.qty === 3 && y.unit.line_total === 2850 && Number((await sale(retail)).total) === 2850, JSON.stringify(y))
  await sup(`insert into roles (business_id, name, permissions) values ($1, 'Sales Rep', '{"canEditSales": true}')`, [S.A])
  const asRep = (items) => as('repA1', `select edit_sale($1,$2::jsonb,0,null,'Walk-in','Counted wrong',null,null)`, [retail, JSON.stringify(items)])
  await asRep([y, l(u.Pack, 1, 1700)])
  ok('staff who may edit sales can add a pack at its listed price', (await lines(retail))[1].unit.label === 'Pack' && await stock(id) === 812)
  await expectError('but not at another price', () => asRep([y, l(u.Pack, 1, 1500)]), 'Edit prices')
  await edit(retail, [{ ...y, qty: 20 }])
  ok('an edit from a screen that knows no units still reads as cards', (await lines(retail))[0].unit.qty === 2 && await stock(id) === 842)
  await edit(retail, [{ ...y, qty: 25 }])
  ok('a quantity that is not whole cards is kept in tablets', !(await lines(retail))[0].unit && await stock(id) === 837)
}
await as('a', `select refund_sale($1, 8500, 'Cash', 'Returned')`, [wholesale]).catch((e) => ok('refund runs', false, e.message))
ok('a refund leaves the unit on the line', (await lines(wholesale))[0].unit.label === 'Pack')

// ---- changed packaging -----------------------------------------------------------------------------------------------------------
const before = JSON.stringify(await lines(wholesale))
const old = u.Pack
const s0 = await stock(id)
u = await T(LIST.map((x) => (x.label === 'Pack' ? { ...x, count: 3 } : x)), id)
ok('changing the pack to 3 cards changes no sale and no stock', JSON.stringify(await lines(wholesale)) === before && await stock(id) === s0 && u.Pack.factor === 30)
await refuse('the old pack can no longer be sold', [l(old, 1, 1700)], 1700, 'Choose the unit again')
const off = (await sup(`insert into sales (business_id, txn_no, items, total, created_at) values ($1,'OFF1',$2::jsonb,1700, now() - interval '2 hours') returning id`, [S.A, enc([l(old, 1, 1700)])]).catch((e) => ({ rows: [], e })))
ok('a sale made offline before the change is still accepted as it was made', off.rows.length === 1 && (await lines(off.rows[0].id))[0].unit.factor === 20, off.e?.message)
await sup('delete from product_units where product_id=$1', [id])
await sup('update sales set items = items where id = $1', [wholesale])
ok('a sale keeps its unit even when the product\'s units are gone', JSON.stringify(await lines(wholesale)) === before)
finish()
