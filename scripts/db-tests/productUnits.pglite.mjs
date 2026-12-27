// Product units and conversions (carehub_20270432): packaging rules, conversion, purchases, stock entry, counts,
// transfers, history and permissions, on the real purchase, stock and transfer functions.
// Sales in a unit: productUnitSales.pglite.mjs.
//   node scripts/db-tests/productUnits.pglite.mjs
import fs from 'node:fs'
import { ok, finish, as, sup, db, applyMigrations, expectError, migrationPath, S, A, B, product, prod, key, record } from './_purchaseChain.mjs'

// ---- branch transfers: the tables of carehub_20261222 the send function writes, then the function itself ----------------
await db.exec(`
  ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS branch_name text;
  ALTER TABLE public.products ADD COLUMN IF NOT EXISTS master_product_id uuid, ADD COLUMN IF NOT EXISTS expiry_date date;
  ALTER TABLE public.stock_batches ADD COLUMN IF NOT EXISTS storage_location text, ADD COLUMN IF NOT EXISTS storage_condition text, ADD COLUMN IF NOT EXISTS notes text,
    ADD COLUMN IF NOT EXISTS cost_price numeric, ADD COLUMN IF NOT EXISTS selling_price numeric, ADD COLUMN IF NOT EXISTS sales_unit text;
  CREATE TABLE public.stock_transfers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), from_branch_id uuid, to_branch_id uuid, business_id uuid, transfer_no text,
    status text, notes text, requested_by uuid, sent_by uuid, sent_by_name text, sent_at timestamptz, created_at timestamptz DEFAULT now());
  CREATE TABLE public.stock_transfer_lines (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), transfer_id uuid, master_product_id uuid, from_product_id uuid,
    to_product_id uuid, product_name text, qty_sent integer, qty_received integer, unit_cost numeric(14,2) DEFAULT 0, created_at timestamptz DEFAULT now());
  CREATE TABLE public.staff_notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, staff_id uuid, is_owner boolean, kind text, title text, body text, link text);
  CREATE OR REPLACE FUNCTION public.transfer_actor_name(p uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'Someone' $$;
`)
const grab = (file, start, end) => { const s = fs.readFileSync(migrationPath(file), 'utf8'); const i = s.indexOf(start); return s.slice(i, s.indexOf(end, i) + end.length) }
{
  const helper = fs.readFileSync(migrationPath('carehub_20261222_branch_stock_transfers.sql'), 'utf8')
  for (const m of helper.matchAll(/create or replace function public\.(business_root_id|transfer_[a-z_]+)\([\s\S]*?\n\$\$;/g)) if (m[1] !== 'transfer_actor_name') await db.exec(m[0])
  await db.exec(`CREATE OR REPLACE FUNCTION public.business_root(p uuid) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT coalesce(parent_business_id, id) FROM businesses WHERE id = p $$`)
  await db.exec(grab('carehub_20261228_branch_transfers_ledger.sql', 'create or replace function public.send_stock_transfer', '\nend $$;'))
  await db.exec(grab('carehub_20260805_atomic_stock_transfer.sql', 'CREATE OR REPLACE FUNCTION public.transfer_stock_batch(', '\n$$;'))
  await db.exec(grab('carehub_20260805_atomic_stock_transfer.sql', 'CREATE OR REPLACE FUNCTION public.adjust_stock_batch(', '\n$$;'))
}
await db.exec(`
  CREATE TABLE IF NOT EXISTS public.sales (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, items jsonb, is_on_hold boolean, created_at timestamp DEFAULT now());
`)
await db.exec(grab('carehub_20261216_sales_owner_corrections.sql', 'CREATE OR REPLACE FUNCTION public.sale_items_array', '\nEND $$;'))
{
  const f = fs.readdirSync('supabase/migrations').find((n) => n.startsWith('carehub_20270205') && fs.readFileSync('supabase/migrations/' + n, 'utf8').includes('guard_sale_item_prices'))
  await db.exec(grab(f, 'CREATE OR REPLACE FUNCTION public.guard_sale_item_prices', '$$;'))
}

await db.exec(grab('carehub_20260823_facility_review_authorization.sql', 'CREATE OR REPLACE FUNCTION public.is_business_manager', '\n$function$;'))

await db.exec('CREATE TABLE IF NOT EXISTS public.sale_payments (id uuid)')
await db.exec(grab('carehub_20270411_sale_payment_method_corrections.sql', 'CREATE OR REPLACE FUNCTION public.edit_sale(', '\nEND $$;'))   // changed by the migration; used in productUnitSales
// what purchase orders stand on (as in purchaseOrdersReceiving)
await db.exec(`ALTER TABLE public.products ADD COLUMN IF NOT EXISTS expiry_date date;
               ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Africa/Lagos';`)
{
  const hr = fs.readFileSync(migrationPath('carehub_20270328_hr_employees.sql'), 'utf8')
  await db.exec(hr.match(/CREATE OR REPLACE FUNCTION public\.hr_business_tz[\s\S]*?\n\$\$;/)[0])
  await db.exec(hr.match(/CREATE OR REPLACE FUNCTION public\.hr_today[\s\S]*?\n\$\$;/)[0])
}
// delete_purchases (carehub_20270114) is on the chain; it needs member_can_delete exactly as carehub_20270112 defines it.
await db.exec(fs.readFileSync(migrationPath('carehub_20270112_expense_bulk_delete.sql'), 'utf8').match(/create or replace function public\.member_can_delete[\s\S]*?\$\$;\nrevoke[^\n]*\n/)[0])
// The expiry rule is carehub_20270412's (applied 2026-12-20): its two trigger functions and triggers, exactly as in the
// file. Its payment-filter part needs tables this chain does not stand in for, and is tested by its own suite.
{
  const exp = fs.readFileSync(migrationPath('carehub_20270412_purchase_expiry_and_payment_filters.sql'), 'utf8')
  await db.exec(exp.match(/-- ── 1\. Expiry from purchases reaches Inventory[\s\S]*?(?=\n-- Backfill:)/)[0])
}
await applyMigrations(['carehub_20270419_purchase_orders_receiving.sql'], { rerun: false })
await applyMigrations(['carehub_20270432_product_units.sql'])

const units = async (id) => (await sup('select * from product_units where product_id=$1 and is_active order by factor', [id])).rows
const byLabel = async (id) => Object.fromEntries((await units(id)).map((u) => [u.label, u]))
const save = (who, id, list, { confirm = true, expected = null } = {}) => as(who, 'select * from save_product_units($1,$2::jsonb,$3,$4)', [id, JSON.stringify(list), confirm, expected]).then((r) => r.rows)
const CIPRO = [
  { label: 'Tablet', base: true, dispensing: true, retail: true },
  { label: 'Card', of: 'Tablet', count: 10, retail: true, retail_price: 900 },
  { label: 'Pack', of: 'card', count: 2, wholesale: true, wholesale_price: 1500, retail: true, retail_price: 1700 },
  { label: 'Box', of: 'Pack', count: 5, wholesale: true, wholesale_price: 7200 },
  { label: 'Carton', of: 'Box', count: 10, purchase: true },
]

// ---- the packaging of the brief ------------------------------------------------------------------------------------------
const cipro = await product('Ciprotab', 0)
await save('a', cipro, [...CIPRO].reverse())
let u = await byLabel(cipro)
ok('1 carton = 1,000 tablets, 1 box = 100, 1 pack = 20, 1 card = 10', u.Carton.factor === 1000 && u.Box.factor === 100 && u.Pack.factor === 20 && u.Card.factor === 10 && u.Tablet.factor === 1, JSON.stringify(u))
ok('the pack description reads down to the base', u.Pack.pack === '2 Cards per Pack; 10 Tablets per Card', u.Pack.pack)
const conv = async (unit, qty, loose = 0, id = cipro, who = 'a') => (await as(who, 'select product_unit_entry($1,$2,$3::jsonb) e', [A, id, JSON.stringify({ unit_id: unit.id, qty, loose })])).rows[0].e.base_qty
ok('2 cartons = 2,000', await conv(u.Carton, 2) === 2000)
ok('boxes read as boxes', u.Carton.pack.startsWith('10 Boxes per Carton; 5 Packs per Box'), u.Carton.pack)
ok('5 packs = 100', await conv(u.Pack, 5) === 100)
ok('2 cards = 20', await conv(u.Card, 2) === 20)
ok('4 tablets = 4', await conv(u.Tablet, 4) === 4)
ok('3 cards and 4 tablets = 34', await conv(u.Card, 3, 4) === 34)
await expectError('part of a unit is refused', () => conv(u.Card, 1.5), 'whole number')
await expectError('a negative quantity is refused', () => conv(u.Card, -1), 'whole number')
await expectError('another product\'s unit is refused', async () => conv(u.Card, 1, 0, await product('Other', 0)), 'does not belong')

// ---- what a packaging may not be -------------------------------------------------------------------------------------------
const bad = async (name, list, text, opts) => { const id = await product('Bad ' + name, 0); await expectError(name, () => save('a', id, list, opts), text) }
const T = { label: 'Tablet', base: true }
await bad('no smallest unit', [{ label: 'Card', of: 'Tablet', count: 10 }], 'smallest unit')
await bad('two smallest units', [T, { label: 'Piece', base: true }], 'one smallest unit')
await bad('zero in a unit', [T, { label: 'Card', of: 'Tablet', count: 0 }], 'above zero')
await bad('negative in a unit', [T, { label: 'Card', of: 'Tablet', count: -5 }], 'above zero')
await bad('a fraction in a unit', [T, { label: 'Card', of: 'Tablet', count: 2.5 }], 'whole number')
await bad('a unit containing itself', [T, { label: 'Card', of: 'card', count: 2 }], 'contain itself')
await bad('a circle', [T, { label: 'Box', of: 'Pack', count: 2 }, { label: 'Pack', of: 'Box', count: 2 }], 'circle')
await bad('an unknown unit inside', [T, { label: 'Box', of: 'Sachet', count: 2 }], 'not one of this product')
await bad('the same name twice', [T, { label: 'tablet', of: 'Tablet', count: 2 }], 'listed twice')
await bad('sold at retail without its own price', [T, { label: 'Card', of: 'Tablet', count: 10, retail: true }], 'retail price')
await bad('sold at wholesale without its own price', [T, { label: 'Card', of: 'Tablet', count: 10, wholesale: true }], 'wholesale price')
await bad('too large', [T, { label: 'Box', of: 'Tablet', count: 100000 }, { label: 'Carton', of: 'Box', count: 100000 }], '1,000,000')
{
  const stocked = await product('Stocked', 37)
  await expectError('units on a product with stock need the figure confirmed', () => save('a', stocked, [T], { confirm: false }), 'CONFIRM_BASE')
  await save('a', stocked, [T, { label: 'Card', of: 'Tablet', count: 10 }])
  ok('confirming never changes the stock figure', (await prod(stocked)).stock === 37)
}
{
  const other = await product('Vitamin C', 0)
  await save('a', other, [{ label: 'Tablet', base: true }, { label: 'Pack', of: 'Tablet', count: 30 }])
  ok('another product\'s pack has its own size', (await byLabel(other)).Pack.factor === 30 && u.Pack.factor === 20)
  await save('a', other, [{ label: 'Sachet', base: true }, { label: 'Drum', of: 'Sachet', count: 50 }])
  await save('a', other, [{ label: 'Sachet', base: true }, { label: 'drum', of: 'Sachet', count: 50 }])
  const names = (await sup('select name from business_units where business_id=$1', [A])).rows
  ok('a unit name of their own is kept once for the business', names.length === 1 && names[0].name === 'Drum', JSON.stringify(names))
}

// ---- who may -----------------------------------------------------------------------------------------------------------------
await expectError('staff without permission cannot change units', () => save('repA1', cipro, CIPRO), '42501')
await expectError('another business cannot see the product', () => save('b', cipro, CIPRO), 'P0002')
await expectError('nobody writes the table directly', () => as('a', 'update product_units set factor = 5 where product_id = $1', [cipro]), '42501')
ok('another business reads no units', (await as('b', 'select 1 from product_units where product_id=$1', [cipro])).rows.length === 0)
ok('staff read their own business\'s units', (await as('repA1', 'select 1 from product_units where product_id=$1 and is_active', [cipro])).rows.length === 5)
await expectError('signed-out callers cannot read units', () => as('anon', 'select 1 from product_units'), '42501')
await sup(`insert into roles (business_id, name, permissions) values ($1, 'Sales Rep', '{"canEditStock": true}')`, [A])
await expectError('Edit stock alone cannot change a unit price', () => save('repA1', cipro, CIPRO.map((x) => (x.label === 'Card' ? { ...x, retail_price: 1 } : x))), 'selling prices')
await expectError('Edit stock alone cannot set a price on a new unit', () => save('repA1', cipro, [...CIPRO, { label: 'Crate', of: 'Carton', count: 2, retail: true, retail_price: 5 }]), 'selling prices')
await save('repA1', cipro, CIPRO.map((x) => (x.label === 'Box' ? { ...x, purchase: true } : x)))
ok('Edit stock can change what is not a price; the version is kept', (await byLabel(cipro)).Box.id === u.Box.id && (await byLabel(cipro)).Box.for_purchase)
await expectError('a stale screen is refused', () => save('a', cipro, CIPRO, { expected: [u.Card.id] }), 'another screen')

// ---- purchase in cartons -------------------------------------------------------------------------------------------------------
const li = (o) => ({ name: 'Ciprotab', cat: 'Medicines', ...o })
{
  const r = await record('a', { items: [li({ id: 'l1', product_id: cipro, qty: 2000, cost: 12.345, unit: { id: u.Carton.id, qty: 2, cost: 12345 }, batch: 'C1', expiry: '2028-01-31' })] })
  const it = r.purchase.items[0]
  ok('buying 2 cartons adds 2,000 tablets', (await prod(cipro)).stock === 2000, (await prod(cipro)).stock)
  ok('the line keeps what was bought', it.unit.label === 'Carton' && it.unit.qty === 2 && it.unit.factor === 1000 && it.unit.cost === 12345 && it.unit.base_qty === 2000 && it.unit.line_total === 24690 && it.batch === 'C1', JSON.stringify(it))
  ok('the total is the cartons\' cost exactly', Number(r.purchase.total_cost) === 24690, r.purchase.total_cost)
  ok('the product cost is per tablet', Number((await prod(cipro)).cost) === 12.345, (await prod(cipro)).cost)
  const third = await record('a', { items: [li({ id: 'l1', product_id: cipro, qty: 1000, cost: 1, unit: { id: u.Carton.id, qty: 1, cost: 10000.01 } })] })
  ok('a cost that does not divide evenly still totals exactly', Number(third.purchase.total_cost) === 10000.01, third.purchase.total_cost)
  await expectError('another product\'s unit is refused on a purchase', async () => record('a', { items: [li({ id: 'l1', product_id: await product('Elsewhere', 0), qty: 10, cost: 1, unit: { id: u.Card.id, qty: 1, cost: 10 } })] }), 'does not belong')
  const plain = await product('Plain', 5)
  const p = await record('a', { items: [li({ id: 'l1', name: 'Plain', product_id: plain, qty: 7, cost: 3.5 })] })
  ok('a product without units is bought as before', (await prod(plain)).stock === 12 && !('unit' in p.purchase.items[0]) && Number(p.purchase.total_cost) === 24.5)

  // ---- changing the packaging never rewrites what happened -------------------------------------------------------------------------
  const before = (await sup('select items from purchases where id=$1', [r.purchase.id])).rows[0].items
  await save('a', cipro, CIPRO.map((x) => (x.label === 'Box' ? { ...x, count: 6 } : x)))
  const now = await byLabel(cipro)
  ok('a new size is a new version; the old one is kept, off, and points to it', now.Box.factor === 120 && now.Carton.factor === 1200 && now.Card.id === u.Card.id
     && (await sup('select is_active, replaced_by, factor from product_units where id=$1', [u.Carton.id])).rows[0].replaced_by === now.Carton.id)
  ok('the recorded purchase still says 2 cartons of 1,000', JSON.stringify((await sup('select items from purchases where id=$1', [r.purchase.id])).rows[0].items) === JSON.stringify(before))
  ok('stock is not touched by a new size', (await prod(cipro)).stock === 3000)
  await expectError('the old carton cannot be used for a new purchase', () => record('a', { items: [li({ id: 'l1', product_id: cipro, qty: 1000, cost: 1, unit: { id: u.Carton.id, qty: 1, cost: 1000 } })] }), 'packaging has changed')
  await expectError('a saved version cannot be altered, even by the table owner', () => sup('update product_units set factor = 7 where id=$1', [u.Card.id]), '42501')

  // ---- editing an old purchase --------------------------------------------------------------------------------------------------------
  const row = (await sup('select * from purchases where id=$1', [r.purchase.id])).rows[0]
  const edit = async (items, reason = 'Counted again') => {
    const cur = (await sup('select supplier_name from purchases where id=$1', [r.purchase.id])).rows[0]
    return as('a', `select edit_purchase(p_purchase_id => $1, p_supplier_name => $2, p_supply_date => '2026-12-10', p_due_date => null, p_notes => '', p_items => $3::jsonb, p_amount_paid => 0, p_reason => $4)`,
      [r.purchase.id, cur.supplier_name, JSON.stringify(items), reason])
  }
  const stockBefore = (await prod(cipro)).stock
  await edit([{ ...row.items[0], qty: 3000, unit: { ...row.items[0].unit, qty: 3 } }])
  const e1 = (await sup('select items, total_cost::float8 t from purchases where id=$1', [r.purchase.id])).rows[0]
  ok('an edit from 2 to 3 of the cartons it was bought in adds 1,000', (await prod(cipro)).stock === stockBefore + 1000 && e1.items[0].unit.qty === 3 && e1.items[0].unit.factor === 1000 && e1.t === 37035, JSON.stringify(e1))
  const { unit: _u, ...noUnit } = e1.items[0]
  await edit([{ ...noUnit, batch: 'C2' }], 'Batch corrected')
  const e1b = (await sup('select items, total_cost::float8 t from purchases where id=$1', [r.purchase.id])).rows[0]
  ok('an edit from a screen that knows no units keeps the cartons and the exact cost', e1b.items[0].unit?.qty === 3 && e1b.items[0].batch === 'C2' && e1b.t === 37035, JSON.stringify(e1b))
  await edit([{ ...e1.items[0], batch: 'C2', qty: 2990, unit: null }], 'Ten missing')
  const e2 = (await sup('select items, total_cost::float8 t from purchases where id=$1', [r.purchase.id])).rows[0]
  ok('2,990 is not whole cartons, so the line is in tablets', !e2.items[0].unit && e2.items[0].qty === 2990 && (await prod(cipro)).stock === stockBefore + 990, JSON.stringify(e2))
}

// ---- an order in cartons, received in parts ------------------------------------------------------------------------------------------------
{
  const id = await product('Ordered', 0)
  await save('a', id, [T, { label: 'Carton', of: 'Tablet', count: 1000, purchase: true }])
  const c = (await byLabel(id)).Carton
  const o = (await as('a', `select save_purchase_order($1,null,$2,'MedSupply','2026-12-10',null,'',$3::jsonb,null) r`, [A, key(),
    JSON.stringify([{ id: 'o1', name: 'Ordered', product_id: id, qty: 2000, cost: 1, unit: { id: c.id, qty: 2, cost: 9000.01 } }])])).rows[0].r
  const order = (await sup('select * from purchase_orders order by created_at desc limit 1')).rows[0]
  ok('an order keeps 2 cartons at their cost', order.items[0].unit.qty === 2 && order.items[0].unit.cost === 9000.01, JSON.stringify(order.items) + JSON.stringify(o).slice(0, 80))
  await as('a', 'select receive_purchase_order($1,$2,null,0,$3::jsonb) r', [order.id, key(), JSON.stringify([{ line_id: 'o1', qty: 1000 }])])
  const p = (await sup('select items, total_cost::float8 t from purchases where order_id=$1', [order.id])).rows[0]
  ok('receiving one of them adds 1,000 and records 1 carton', (await prod(id)).stock === 1000 && p.items[0].unit.qty === 1 && p.t === 9000.01, JSON.stringify(p))
}

// ---- stock entry, adjustment, count ----------------------------------------------------------------------------------------------------
u = await byLabel(cipro)
const lastMove = async (id) => (await sup('select * from stock_movements where product_id=$1 order by created_at desc limit 1', [id])).rows[0]
{
  const s0 = (await prod(cipro)).stock
  const k = key()
  const recv = () => as('a', `select receive_stock_in_unit($1,$2,$3::jsonb,'adjustment',$4,'manual',null,null,'Found') r`, [A, cipro, JSON.stringify({ unit_id: u.Pack.id, qty: 5 }), k])
  await recv(); await recv()
  const m = await lastMove(cipro)
  ok('adding 5 packs adds 100 once, though it was sent twice', (await prod(cipro)).stock === s0 + 100)
  ok('the movement keeps 5 packs and the tablets', m.quantity === 100 && m.entered.label === 'Pack' && m.entered.qty === 5 && m.entered.factor === 20 && !('product_id' in m.entered), JSON.stringify(m.entered))
  await as('a', `select receive_stock($1,$2,3,'adjustment',$3,'manual',null,null,'Loose')`, [A, cipro, key()])
  ok('a later plain entry carries no unit', (await lastMove(cipro)).entered === null)
  await as('a', `insert into stock_movements (business_id, product_id, movement_type, quantity, entered) values ($1,$2,'adjustment',1,'{"label":"Forged"}')`, [A, cipro]).catch(() => {})
  ok('a client cannot write the entered unit itself', (await sup(`select count(*)::int n from stock_movements where entered->>'label' = 'Forged'`)).rows[0].n === 0)

  const seen = (await prod(cipro)).stock
  const count = (entered, delta) => as('a', 'select save_stock_validation_session($1, null, $2, 1, 1, $3::jsonb, $4) id', [A, 'Ada', JSON.stringify([{ product_id: cipro, product_name: 'Ciprotab',
    previous_stock: seen, adjustment_qty: Math.abs(delta), adjustment_direction: delta < 0 ? '-' : '+', new_stock: seen + delta, reason: 'Physical stock discrepancy', unit_price: 1, entered }]), key()])
  await expectError('a count whose unit does not match its adjustment is refused', () => count({ unit_id: u.Card.id, qty: 2 }, -5), 'COUNT_INVALID')
  await count({ unit_id: u.Card.id, qty: 2, loose: 4 }, -24)
  const item = (await sup('select * from stock_validation_items order by created_at desc limit 1')).rows[0]
  ok('a count that removes 2 cards and 4 tablets takes 24', (await prod(cipro)).stock === seen - 24, (await prod(cipro)).stock)
  ok('the count and its movement keep what was typed', item.entered.label === 'Card' && item.entered.qty === 2 && item.entered.loose === 4 && item.entered.base_qty === 24
    && (await lastMove(cipro)).entered.label === 'Card', JSON.stringify(item.entered))
}
{
  const id = await product('Batchy', 0)
  await save('a', id, [T, { label: 'Card', of: 'Tablet', count: 10 }])
  const c = (await byLabel(id)).Card
  const loc = '00000000-0000-0000-0000-0000000000f9'
  const b = (await sup(`insert into stock_batches (business_id, product_id, product_name, quantity) values ($1,$2,'Batchy',100) returning id`, [A, id])).rows[0].id
  const left = async () => (await sup('select quantity from stock_batches where id=$1', [b])).rows[0].quantity
  await as('a', 'select transfer_stock_batch_in_unit($1,$2,$3,$4::jsonb,$5)', [b, A, loc, JSON.stringify({ unit_id: c.id, qty: 3 }), 'Ada'])
  const mt = (await sup('select * from stock_movements where batch_id is not null and entered is not null order by created_at desc limit 1')).rows[0]
  ok('3 cards moved between stores leave 70 and are recorded as cards', await left() === 70 && mt?.entered.qty === 3, await left() + JSON.stringify(mt))
  await as('a', 'select adjust_stock_batch_in_unit($1,$2,$3::jsonb,$4,$5)', [b, A, JSON.stringify({ unit_id: c.id, qty: 6, loose: 5 }), 'Counted', 'Ada'])
  ok('a batch corrected to 6 cards and 5 tablets holds 65', await left() === 65)
  // received by hand in a unit (carehub_20270439)
  await db.exec(`CREATE TABLE IF NOT EXISTS public.enterprise_locations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, name text);
    ALTER TABLE public.enterprise_locations ADD COLUMN IF NOT EXISTS business_id uuid;
    ALTER TABLE public.stock_batches ADD COLUMN IF NOT EXISTS location_id uuid, ADD COLUMN IF NOT EXISTS date_received date, ADD COLUMN IF NOT EXISTS supplier_source text,
      ADD COLUMN IF NOT EXISTS received_by text;
    GRANT SELECT ON public.enterprise_locations TO authenticated`)
  await applyMigrations(['carehub_20270439_receive_batch_in_unit.sql'])
  const [w, wB] = (await sup(`insert into enterprise_locations (business_id, name) values ($1,'Main'), ($2,'Other') returning id`, [A, B])).rows.map((r) => r.id)
  const receive = (entered, over = {}, who = 'a', biz = A) => as(who, 'select * from receive_stock_batch_in_unit($1,$2::jsonb,$3::jsonb)',
    [biz, JSON.stringify({ product_id: id, product_name: 'Batchy', location_id: w, batch_number: 'B1', expiry_date: '2028-01-31', date_received: '2026-12-27', received_by: 'Ada', ...over }), JSON.stringify(entered)]).then((r) => r.rows[0])
  const got = await receive({ unit_id: c.id, qty: 5, loose: 3 })
  ok('5 cards and 3 tablets are received as 53, and the batch keeps what was typed', got.quantity === 53 && got.entered.label === 'Card' && got.entered.qty === 5 && got.entered.loose === 3
    && got.entered.base_qty === 53 && got.batch_number === 'B1' && got.status === 'available' && got.received_by === 'Ada' && !('product_id' in got.entered), JSON.stringify(got))
  const n0 = (await sup('select count(*)::int n from stock_batches')).rows[0].n
  await expectError('nothing is not received', () => receive({ unit_id: c.id, qty: 0 }), 'greater than zero')
  await expectError('nor half a card', () => receive({ unit_id: c.id, qty: 1.5 }), 'whole number')
  await expectError('nor without a unit', () => receive(null), 'Choose the unit again')
  await expectError('nor a card of another product', () => receive({ unit_id: c.id, qty: 1 }, { product_id: cipro }), 'does not belong')
  await expectError('nor into another business\'s warehouse', () => receive({ unit_id: c.id, qty: 1 }, { location_id: wB }), 'which warehouse')
  await expectError('another business cannot receive for this one', () => receive({ unit_id: c.id, qty: 1 }, {}, 'b'), '')
  await expectError('nor someone not signed in', () => receive({ unit_id: c.id, qty: 1 }, {}, 'anon'), 'permission denied')
  ok('nothing refused was received', (await sup('select count(*)::int n from stock_batches')).rows[0].n === n0)
  await expectError('another business cannot use the batch or the unit', () => as('b', 'select adjust_stock_batch_in_unit($1,$2,$3::jsonb,$4,$5)', [b, A, JSON.stringify({ unit_id: c.id, qty: 1 }), 'x', 'x']).then((r) => { if (r.rows[0].adjust_stock_batch_in_unit === null) throw new Error('nothing matched') }))
}
{
  const branch = (await sup(`insert into businesses (name, email, parent_business_id) values ('Branch', 'br@x.test', $1) returning id`, [A])).rows[0].id
  const master = '00000000-0000-0000-0000-0000000000aa'
  const id = await product('Moved', 100); await sup('update products set master_product_id=$2 where id=$1', [id, master])
  await save('a', id, [T, { label: 'Card', of: 'Tablet', count: 10 }])
  const c = (await byLabel(id)).Card
  const send = (line) => as('a', 'select send_stock_transfer($1,$2,$3::jsonb,null) r', [A, branch, JSON.stringify([line])])
  await expectError('a transfer whose quantity does not match its unit is refused', () => send({ master_product_id: master, qty: 25, entered: { unit_id: c.id, qty: 2 } }), 'does not match')
  ok('and nothing left the shelf', (await prod(id)).stock === 100)
  await send({ master_product_id: master, qty: 20, entered: { unit_id: c.id, qty: 2 } })
  const tl = (await sup('select * from stock_transfer_lines order by created_at desc limit 1')).rows[0]
  ok('2 cards sent take 20 and are recorded on the line and the ledger', (await prod(id)).stock === 80 && tl.qty_sent === 20 && tl.entered.qty === 2 && (await lastMove(id)).entered?.label === 'Card', JSON.stringify(tl))
}

// ---- history and audit ----------------------------------------------------------------------------------------------------------------------
{
  const a = (await sup(`select metadata from audit_log where action='product.units_changed' and target_id=$1 order by created_at desc limit 1`, [cipro])).rows[0].metadata
  ok('every change is in the audit log with before and after', a.before.length === 5 && a.after.length === 5)
  await save('a', cipro, [])
  ok('removing the packaging keeps every version', (await units(cipro)).length === 0 && (await sup('select count(*)::int n from product_units where product_id=$1', [cipro])).rows[0].n >= 7)
}

// ---- part quantities (carehub_20270445). Sales in parts: partQuantities.pglite.mjs --------------------------------------------------------
{
  const FLOUR = [{ label: 'Gram', base: true, retail: true }, { label: 'Kilogram', of: 'Gram', count: 1000, purchase: true, retail: true, retail_price: 1200 }, { label: 'Scoop', of: 'Gram', count: 30 }]
  const id = await product('Flour', 0)
  await save('a', id, FLOUR)
  const old = await byLabel(id)
  await expectError('before the update half a kilo is refused', () => conv(old.Kilogram, 2.5, 0, id), 'whole number')
  const grants = async () => JSON.stringify((await sup(`select proname, proacl::text, prosecdef from pg_proc where proname in ('product_unit_entry', 'purchase_line_unit', 'save_product_units') order by 1`)).rows)
  const were = await grants()
  await applyMigrations(['carehub_20270445_part_quantities.sql'])
  await sup(`delete from business_units where lower(name) in ('kilogram','gram')`)
  ok('who may use the changed functions is unchanged', (await grants()) === were)
  ok('no existing unit takes parts', (await sup('select count(*)::int n from product_units where allow_part')).rows[0].n === 0)
  await expectError('and they still refuse them', () => conv(old.Kilogram, 2.5, 0, id), 'whole number')
  await save('repA1', id, FLOUR.map((x) => (x.label === 'Gram' ? { ...x, part: true } : { ...x, part: x.label !== 'Gram' })))
  const p = await byLabel(id)
  ok('marking a unit keeps its version, and the smallest unit is never marked', p.Kilogram.id === old.Kilogram.id && p.Kilogram.allow_part && p.Scoop.allow_part && !p.Gram.allow_part)
  await save('a', id, FLOUR)
  ok('a screen that does not know the mark leaves it', (await byLabel(id)).Kilogram.allow_part)
  ok('2.5 kg = 2,500 g; 0.001 kg = 1 g; 0.1 of a scoop = 3 g', await conv(p.Kilogram, 2.5, 0, id) === 2500 && await conv(p.Kilogram, 0.001, 0, id) === 1 && await conv(p.Scoop, 0.1, 0, id) === 3)
  await expectError('half a gram', () => conv(p.Gram, 0.5, 0, id), 'whole number')
  await expectError('a third of a scoop is not whole grams', () => conv(p.Scoop, 0.333, 0, id), 'does not come to a whole number')
  await expectError('more than 3 decimals', () => conv(p.Kilogram, 0.0015, 0, id), 'does not come to a whole number')
  await expectError('nor hidden behind a loose part', () => conv(p.Kilogram, 0.5, 0.5, id), 'whole number')

  const r = await record('a', { items: [li({ id: 'l1', name: 'Flour', product_id: id, qty: 2500, cost: 0.8, unit: { id: p.Kilogram.id, qty: 2.5, cost: 800 } })] })
  const it = r.purchase.items[0]
  ok('buying 2.5 kg adds 2,500 g at its exact cost', (await prod(id)).stock === 2500 && it.unit.qty === 2.5 && it.unit.base_qty === 2500 && it.unit.line_total === 2000 && Number(r.purchase.total_cost) === 2000, JSON.stringify(it))
  await as('a', `select receive_stock_in_unit($1,$2,$3::jsonb,'adjustment',$4,'manual',null,null,'Found')`, [A, id, JSON.stringify({ unit_id: p.Kilogram.id, qty: 0.25, loose: 5 }), key()])
  const m = await lastMove(id)
  ok('a quarter kilo and 5 g is 255 g, kept as typed', (await prod(id)).stock === 2755 && m.quantity === 255 && m.entered.qty === 0.25 && m.entered.loose === 5, JSON.stringify(m.entered))
  await save('a', id, FLOUR.map((x) => ({ ...x, part: false })))
  await expectError('the mark can be switched off', () => conv(p.Kilogram, 2.5, 0, id), 'whole number')
  await as('a', `select edit_purchase(p_purchase_id => $1, p_supplier_name => $2, p_supply_date => '2026-12-10', p_due_date => null, p_notes => '', p_items => $3::jsonb, p_amount_paid => 0, p_reason => 'Batch added')`,
    [r.purchase.id, r.purchase.supplier_name, JSON.stringify([{ ...it, batch: 'F1' }])])
  const e = (await sup('select items from purchases where id=$1', [r.purchase.id])).rows[0].items[0]
  ok('and an earlier purchase in parts still reads as it was bought', e.batch === 'F1' && e.unit?.qty === 2.5, JSON.stringify(e))
  await save('a', id, FLOUR.map((x) => (x.label === 'Kilogram' ? { ...x, part: true, count: 500 } : x)))
  ok('a new size keeps the mark it was given', (await byLabel(id)).Kilogram.allow_part && (await byLabel(id)).Kilogram.factor === 500)
  ok('standard measures are not added to the business\'s own names', (await sup(`select count(*)::int n from business_units where lower(name) in ('kilogram','gram')`)).rows[0].n === 0)
}
finish()
