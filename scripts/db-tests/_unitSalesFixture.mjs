// The sales fixture with product units (carehub_20270432) and the live price guard: productUnitSales, and the till races
// on a real Postgres (apps/carefind/src/test/stock/unitSales.pg.test.js).
import fs from 'node:fs'
import { ok, as, sup, db, migrationPath, REPO } from './_harness.mjs'
import { S } from './_salesFixture.mjs'
import './_salePaymentsFixture.mjs'

// ---- the price guard, exactly as live ----------------------------------------------------------------------------------
{
  const own = fs.readFileSync(migrationPath('carehub_20261212_branches_without_email.sql'), 'utf8'); const o = own.indexOf('CREATE OR REPLACE FUNCTION public.caller_owns_business')
  await db.exec(own.slice(o, own.indexOf('\n$$;', o) + 4))
  await db.exec('GRANT EXECUTE ON FUNCTION public.caller_owns_business(uuid) TO authenticated')
  await db.exec('GRANT SELECT ON public.staff, public.roles, public.businesses TO authenticated')
  const dir = REPO + '/supabase/migrations/'
  const f = fs.readdirSync(dir).find((n) => n.startsWith('carehub_20270205') && fs.readFileSync(dir + n, 'utf8').includes('guard_sale_item_prices'))
  const s = fs.readFileSync(dir + f, 'utf8'); const i = s.indexOf('CREATE OR REPLACE FUNCTION public.guard_sale_item_prices')
  await db.exec(s.slice(i, s.indexOf('\n$$;', i) + 4))
  await db.exec('CREATE TRIGGER guard_sale_item_prices BEFORE INSERT OR UPDATE ON public.sales FOR EACH ROW EXECUTE FUNCTION public.guard_sale_item_prices();')
}
// ---- the migration without its purchase, count and transfer parts (their functions are not in this fixture) --------------
await db.exec(`
  CREATE TABLE public.stock_validation_items (id uuid, product_id uuid);
  CREATE TABLE public.stock_transfer_lines (id uuid, from_product_id uuid);
  CREATE OR REPLACE FUNCTION public.purchase_num(t text) RETURNS numeric LANGUAGE sql AS $$ SELECT coalesce(t, '0')::numeric $$;
`)
{
  const s = fs.readFileSync(migrationPath('carehub_20270303_product_stock_guard.sql'), 'utf8'); const i = s.indexOf('create or replace function public.can_edit_stock')
  await db.exec(s.slice(i, s.indexOf('$$;', i) + 3))
}
const sql = fs.readFileSync(migrationPath('carehub_20270432_product_units.sql'), 'utf8')
const from = sql.indexOf("SELECT pg_temp.patch('public.record_purchase(")
const salesPart = sql.slice(0, from) + '\nCOMMIT;'
await db.exec(salesPart); await db.exec(salesPart)
await db.exec(fs.readFileSync(migrationPath('carehub_20270227_sale_lines_without_cost.sql'), 'utf8')).catch((e) => ok('line costs are stripped', false, e.message))

export const T = (list, id) => as('a', 'select * from save_product_units($1,$2::jsonb,true)', [id, JSON.stringify(list)]).then((r) => Object.fromEntries(r.rows.map((u) => [u.label, u])))
export const make = async (name, n, price, wholesale = null) => (await sup(`insert into products (business_id,name,stock,category,price,wholesale_price,cost_price) values ($1,$2,$3,'Drugs',$4,$5,50) returning id`, [S.A, name, n, price, wholesale])).rows[0].id
export const LIST = [{ label: 'Tablet', base: true, dispensing: true, retail: true }, { label: 'Card', of: 'Tablet', count: 10, retail: true, retail_price: 950 },
  { label: 'Pack', of: 'Card', count: 2, wholesale: true, wholesale_price: 1700 }, { label: 'Carton', of: 'Pack', count: 50, purchase: true },
  { label: 'Trio', of: 'Tablet', count: 3, retail: true, retail_price: 100 }]
// What the till sends: base quantity, price per tablet, and the unit it was sold in.
export const unitLine = (id, unit, qty, price, extra = {}) => ({ id, name: 'Ciprotab', qty: qty * unit.factor, price: price / unit.factor, unit: { id: unit.id, label: 'whatever', qty, factor: unit.factor, price }, ...extra })
