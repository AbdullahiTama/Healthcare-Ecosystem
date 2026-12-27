// A test paid at the till (carehub_20270436) on the REAL sale functions: the price guard, stock, edit_sale and delete_sale.
// The charge table and its trigger are cut from the migration; the orders are stand-ins. The rest of the migration:
// apps/carefind/src/test/hospital/diagnosticOperations.db.test.js.   node scripts/db-tests/diagnosticSales.pglite.mjs
import fs from 'node:fs'
import { ok, finish, as, sup, db, migrationPath } from './_harness.mjs'
import { S, prodA, stock, enc, mk, sale } from './_salesFixture.mjs'
import './_salePaymentsFixture.mjs'

const cut = (f, from, to) => { const s = fs.readFileSync(migrationPath(f), 'utf8'); const i = s.indexOf(from); if (i < 0) throw new Error('not found: ' + from); return s.slice(i, s.indexOf(to, i) + to.length) }
await db.exec(cut('carehub_20261212_branches_without_email.sql', 'CREATE OR REPLACE FUNCTION public.caller_owns_business', '\n$$;'))
await db.exec('GRANT EXECUTE ON FUNCTION public.caller_owns_business(uuid) TO authenticated; GRANT SELECT ON public.staff, public.roles, public.businesses TO authenticated')
await db.exec(cut('carehub_20270205_wholesale_retail_prices.sql', 'CREATE OR REPLACE FUNCTION public.guard_sale_item_prices', '\n$$;'))
await db.exec('CREATE TRIGGER guard_sale_item_prices BEFORE INSERT OR UPDATE ON public.sales FOR EACH ROW EXECUTE FUNCTION public.guard_sale_item_prices();')
await db.exec(fs.readFileSync(migrationPath('carehub_20270227_sale_lines_without_cost.sql'), 'utf8'))
const M = 'carehub_20270436_diagnostic_operations.sql'
await db.exec(`CREATE TABLE public.encounters (id uuid PRIMARY KEY); CREATE TABLE public.lab_order_items (id uuid PRIMARY KEY, status text);
  CREATE TABLE public.imaging_requests (id uuid PRIMARY KEY, exam_status text); CREATE TABLE public.diagnostic_services (id uuid PRIMARY KEY);`)
await db.exec(cut(M, 'CREATE TABLE IF NOT EXISTS public.diagnostic_charges', '\n);'))
await db.exec(cut(M, 'CREATE OR REPLACE FUNCTION public.sales_link_diagnostic_charges', 'FOR EACH ROW EXECUTE FUNCTION public.sales_link_diagnostic_charges();'))

const charge = async (price, name = 'Glucose test') => {
  const id = (await sup(`with e as (insert into encounters values (gen_random_uuid()) returning id), i as (insert into lab_order_items values (gen_random_uuid(), 'requested') returning id)
    insert into diagnostic_charges (business_id, patient_id, kind, lab_order_item_id, description, price) select $1, e.id, 'lab', i.id, $2, $3 from e, i returning id`, [S.A, name, price])).rows[0].id
  return id
}
const state = async (id) => (await sup('select status, sale_id from diagnostic_charges where id = $1', [id])).rows[0]
const line = (id, price, name = 'Glucose test') => ({ id: 'charge:' + id, name, qty: 1, price, price_tier: 'retail', charge_id: id })
const prod = { id: prodA, name: 'Paracetamol', qty: 2, price: 100 }
await sup('update products set price = 100 where id = $1', [prodA]).catch(() => {})
let n = 0
const sell = (items, total, extra = {}) => mk('repA1', { txn: 'D' + (++n), items: enc(items), total, ...extra })

const c1 = await charge(2500)
const before = await stock(prodA)
const s1 = await sell([line(c1, 2500), prod], 2700)
ok('a cashier sells a test and a product together', !!s1 && (await state(c1)).sale_id === s1, JSON.stringify(await state(c1)))
ok('only the product moves stock', await stock(prodA) === before - 2)
{
  const it = (await sale(s1)).items; const l = (typeof it === 'string' ? JSON.parse(it) : it)[0]
  ok('the sale line keeps its charge', l.charge_id === c1 && l.id === 'charge:' + c1)
}
const edit = (id, items, d = 0) => as('a', 'select edit_sale($1,$2::jsonb,$3,null,null,$4)', [id, JSON.stringify(items), d, 'Correction']).then((r) => r, (e) => ({ e }))
{
  const r = await edit(s1, [line(c1, 2000), prod])
  ok('the owner can correct the price on the sale; it stays paid', !r.e && (await state(c1)).status === 'billed', r.e?.message)
  const r2 = await edit(s1, [prod])
  ok('taking the test out of the sale makes it payable again', !r2.e && (await state(c1)).status === 'unbilled' && (await state(c1)).sale_id === null, r2.e?.message)
  ok('stock did not change', await stock(prodA) === before - 2)
}
const s2 = await sell([line(c1, 2500)], 2500)
ok('it can then be paid on another sale', (await state(c1)).sale_id === s2)
{
  const r = await edit(s1, [prod, line(c1, 2500)])
  ok('and cannot be added to a second one', /already paid/.test(r.e?.message || ''), r.e?.message)
}
{
  const r = await as('a', 'select delete_sale($1,$2)', [s2, 'Entered twice']).then((x) => x, (e) => ({ e }))
  ok('deleting the sale makes it payable again', !r.e && (await state(c1)).status === 'unbilled', r.e?.message)
}
{
  const c = await charge(500); const sid = await sell([line(c, 500)], 500)
  await sup("update lab_order_items set status = 'cancelled' where id = (select lab_order_item_id from diagnostic_charges where id = $1)", [c])
  await as('a', 'select delete_sale($1,$2)', [sid, 'Test cancelled'])
  ok('a cancelled test does not become payable again', (await state(c)).status === 'cancelled')
}
// The same till after carehub_20270432 (product units): a charge line's id is not a product's, and its rules must let it by.
{
  const guard = fs.readFileSync(migrationPath('carehub_20270303_product_stock_guard.sql'), 'utf8'); const i = guard.indexOf('create or replace function public.can_edit_stock')
  await db.exec(guard.slice(i, guard.indexOf('$$;', i) + 3))
  await db.exec(`CREATE TABLE public.stock_validation_items (id uuid, product_id uuid); CREATE TABLE public.stock_transfer_lines (id uuid, from_product_id uuid);
    CREATE OR REPLACE FUNCTION public.purchase_num(t text) RETURNS numeric LANGUAGE sql AS $$ SELECT coalesce(t, '0')::numeric $$;`)
  const units = fs.readFileSync(migrationPath('carehub_20270432_product_units.sql'), 'utf8') // its sales part, as in productUnitSales
  await db.exec(units.slice(0, units.indexOf("SELECT pg_temp.patch('public.record_purchase(")) + '\nCOMMIT;')
  const c = await charge(1800, 'Malaria test'); const was = await stock(prodA)
  const sid = await sell([line(c, 1800, 'Malaria test'), prod], 2000)
  ok('with product units applied, a test and a product still sell together', !!sid && (await state(c)).sale_id === sid && await stock(prodA) === was - 2, JSON.stringify(await state(c)))
  const r = await edit(sid, [prod])
  ok('and taking the test out still makes it payable again', !r.e && (await state(c)).status === 'unbilled' && await stock(prodA) === was - 2, r.e?.message)
  const d = await as('a', 'select delete_sale($1,$2)', [sid, 'Entered twice']).then((x) => x, (e) => ({ e }))
  ok('and deleting the sale puts the product back', !d.e && await stock(prodA) === was, d.e?.message)
}
finish()
