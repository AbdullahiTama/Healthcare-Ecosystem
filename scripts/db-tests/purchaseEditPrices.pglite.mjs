// Edit Purchase sets selling prices; a changed unit cost reaches the product; wholesale is kept; returned products
// carry cost only for people allowed to see it (carehub_20270223_purchase_edit_prices), on top of the live purchase
// functions (carehub_20261229 + carehub_20270131, md5-checked 2026-12-01) and can_edit_prices (carehub_20270221).
// Shapes as purchaseTotalsReconcile.pglite.mjs.
//   node scripts/db-tests/purchaseEditPrices.pglite.mjs
import fs from 'node:fs'
import { ok, finish, as, sup, db, applyMigrations, expectError, seedStaff, migrationPath, REPO, USERS } from './_harness.mjs'

// ---- live-shaped stand-ins (read 2026-10-31) ----------------------------------------------------
await db.exec(`
  CREATE TABLE public.products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, name text NOT NULL, stock integer DEFAULT 0,
    price numeric DEFAULT 0, cost_price numeric DEFAULT 0, category text, tracking_mode text NOT NULL DEFAULT 'none', barcode text,
    generic_name text, reorder_level integer DEFAULT 5, list_on_carefind boolean DEFAULT true, wholesale_price numeric);
  CREATE TABLE public.stock_batches (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, product_id uuid, product_name text NOT NULL,
    batch_number text, quantity integer NOT NULL DEFAULT 0, expiry_date date, date_received date, supplier_source text, received_by text,
    location_id uuid, status text NOT NULL DEFAULT 'available', created_at timestamptz DEFAULT now());
  CREATE TABLE public.stock_movements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, batch_id uuid, from_location_id uuid,
    to_location_id uuid, movement_type text NOT NULL, quantity integer NOT NULL, reason text, moved_by text, created_at timestamptz DEFAULT clock_timestamp(),
    product_id uuid, source_type text, source_id text, source_line_id text, idempotency_key text, actor_id uuid, qty_before integer, qty_after integer,
    CONSTRAINT stock_movements_type_check CHECK (movement_type = ANY (ARRAY['opening','purchase_receipt','sale','sale_reversal','return_restock',
      'return_writeoff','adjustment','write_off','transfer','tracking_change','correction'])));
  CREATE UNIQUE INDEX stock_movements_idem_uniq ON public.stock_movements (business_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
  CREATE TABLE public.purchases (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, supplier_name text NOT NULL, product_name text,
    quantity integer DEFAULT 0, cost_price numeric DEFAULT 0, total_cost numeric DEFAULT 0, amount_paid numeric DEFAULT 0, balance numeric DEFAULT 0,
    supply_date text, due_date text, status text DEFAULT 'pending', notes text, created_at timestamp DEFAULT now(), selling_price numeric DEFAULT 0,
    expiry date, batch text, items jsonb, CONSTRAINT purchases_items_is_array CHECK (items IS NULL OR jsonb_typeof(items) = 'array'));
  CREATE TABLE public.debts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, direction text NOT NULL, party_name text NOT NULL,
    amount numeric DEFAULT 0, amount_paid numeric DEFAULT 0, balance numeric DEFAULT 0, due_date text, status text DEFAULT 'pending', description text,
    created_at timestamp DEFAULT now(), source text DEFAULT 'manual', source_ref text DEFAULT '', client_id uuid);
  CREATE TABLE public.audit_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL, actor_type text NOT NULL DEFAULT 'staff',
    branch_id uuid NOT NULL, action text NOT NULL, target_type text, target_id uuid, metadata jsonb DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE public.roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, name text, permissions jsonb, created_at timestamptz DEFAULT now());
  ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.stock_batches ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.purchases ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.debts ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
  CREATE POLICY own ON public.products TO authenticated USING (business_id IN (SELECT current_business_ids()) OR is_platform_admin()) WITH CHECK (business_id IN (SELECT current_business_ids()) OR is_platform_admin());
  CREATE POLICY own ON public.stock_batches TO authenticated USING (business_id IN (SELECT current_business_ids())) WITH CHECK (business_id IN (SELECT current_business_ids()));
  CREATE POLICY own ON public.stock_movements TO authenticated USING (business_id IN (SELECT current_business_ids())) WITH CHECK (business_id IN (SELECT current_business_ids()));
  CREATE POLICY "purchases of own business" ON public.purchases USING ((business_id IN (SELECT current_business_ids())) OR is_platform_admin()) WITH CHECK ((business_id IN (SELECT current_business_ids())) OR is_platform_admin());
  CREATE POLICY "debts of own business" ON public.debts USING ((business_id IN (SELECT current_business_ids())) OR is_platform_admin()) WITH CHECK ((business_id IN (SELECT current_business_ids())) OR is_platform_admin());
  CREATE POLICY "audit_log tenant visibility" ON public.audit_log FOR SELECT USING ((branch_id IN (SELECT current_business_ids())) OR is_platform_admin());
  GRANT SELECT, INSERT, UPDATE, DELETE ON public.products, public.stock_batches, public.purchases, public.debts TO anon, authenticated;
  GRANT SELECT, INSERT ON public.stock_movements TO authenticated;
  GRANT SELECT ON public.audit_log TO authenticated;
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT CASE WHEN current_user = 'anon' THEN 'anon' ELSE 'authenticated' END $$;
  GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated;
  -- receive_stock comments on the function it replaced.
  CREATE FUNCTION public.increment_product_stock(p_product_id uuid, p_business_id uuid, p_qty integer) RETURNS void LANGUAGE sql AS $$ SELECT $$;
`)
await db.exec(fs.readFileSync(REPO + '/docs/architecture/stock-ledger-live-snapshot.sql', 'utf8'))
await db.exec(`
  CREATE TRIGGER enforce_product_stock_floor BEFORE INSERT OR UPDATE OF stock ON public.products FOR EACH ROW EXECUTE FUNCTION enforce_product_stock_floor();
  CREATE TRIGGER enforce_batch_quantity_floor BEFORE INSERT OR UPDATE OF quantity ON public.stock_batches FOR EACH ROW EXECUTE FUNCTION enforce_batch_quantity_floor();
  CREATE TRIGGER journal_opening_stock AFTER INSERT ON public.products FOR EACH ROW EXECUTE FUNCTION journal_opening_stock();
`)
// is_business_owner exactly as carehub_20261216 defines it (live).
const corrections = fs.readFileSync(migrationPath('carehub_20261216_sales_owner_corrections.sql'), 'utf8')
await db.exec(corrections.match(/CREATE OR REPLACE FUNCTION public\.is_business_owner[\s\S]*?\n\$\$;/)[0])
await applyMigrations(['carehub_20261212_supplier_payments.sql', 'carehub_20261223_receive_stock.sql'], { rerun: false })

const S = await seedStaff()
const A = S.A, B = S.B
const product = async (name, stock, extra = {}) => (await sup(
  `insert into products (business_id, name, stock, price, cost_price, category, tracking_mode, barcode) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
  [extra.biz || A, name, stock, extra.price ?? 150, extra.cost ?? 100, extra.category || 'Medicines', extra.mode || 'none', extra.barcode || null])).rows[0].id
const stockOf = async (id) => (await sup('select stock from products where id=$1', [id])).rows[0].stock
const purchaseRow = async (id) => (await sup('select * from purchases where id=$1', [id])).rows[0]
const sell = (id, n) => sup(`select apply_stock_change($1, $2, $3, 'sale', null, 'sale', 'T', null, 'till sale', null, null)`, [A, id, -n])

await sup(`insert into roles (business_id, name, permissions) values ($1, 'Regional Manager', '{"canEditPurchases": true}')`, [A])
await applyMigrations(['carehub_20261229_purchase_editing_and_analytics.sql'], { rerun: false })
// get_purchase_totals as live (carefind_20261019_red_team_fixes, md5-checked 2026-11-19), with its grants.
{
  const red = fs.readFileSync(migrationPath('carefind_20261019_red_team_fixes.sql'), 'utf8')
  await db.exec(red.match(/create or replace function public\.get_purchase_totals[\s\S]*?\n\$\$;/)[0])
  await db.exec(`revoke all on function public.get_purchase_totals(uuid) from public, anon; grant execute on function public.get_purchase_totals(uuid) to authenticated, service_role;`)
}

await applyMigrations(['carehub_20270114_purchase_bulk_edit_delete.sql', 'carehub_20270131_purchase_totals_reconcile.sql'], { rerun: false })
// can_view_cost_price (live, carehub_20270202) and the count tables carehub_20270221 extends.
await applyMigrations(['carehub_20270202_cost_price_access.sql'], { rerun: false })
await db.exec(`
  CREATE TABLE public.stock_validation_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL, user_id uuid, user_name text NOT NULL,
    products_checked integer NOT NULL DEFAULT 0, products_adjusted integer NOT NULL DEFAULT 0, status text NOT NULL DEFAULT 'completed', created_at timestamptz NOT NULL DEFAULT now(), request_key text);
  CREATE TABLE public.stock_validation_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), session_id uuid NOT NULL, product_id uuid NOT NULL, product_name text NOT NULL,
    shelf_label text, previous_stock integer NOT NULL DEFAULT 0, adjustment_qty integer NOT NULL DEFAULT 0, adjustment_direction text NOT NULL, new_stock integer NOT NULL DEFAULT 0,
    reason text, unit_price numeric NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), previous_expiry_date date, new_expiry_date date);
`)
await applyMigrations(['carehub_20270221_stock_count_prices.sql'], { rerun: false })

// mgrA edits purchases; "Price Clerk" (staff2) edits purchases and prices but cannot see costs.
USERS.clerkA = { sub: '00000000-0000-0000-0000-0000000000c9', email: 'clerk@a.test' }
await sup(`insert into staff (business_id, email, role, full_name, status) values ($1, 'clerk@a.test', 'Price Clerk', 'Clerk A', 'active')`, [A])
await sup(`insert into roles (business_id, name, permissions) values ($1, 'Price Clerk', '{"canEditPurchases": true, "canEditPrice": true, "canViewCostPrice": false}')`, [A])

await applyMigrations(['carehub_20270223_purchase_edit_prices.sql'], { rerun: false })

const amox = await product('Amoxicillin 500mg', 0, { cost: 80, price: 150 })
const para = await product('Paracetamol', 0, { cost: 20, price: 40 })
await sup(`update products set wholesale_price = 120 where id = $1`, [amox])

async function record(who, { supplier, date, lines }) {
  const total = lines.reduce((s, l) => s + l.qty * l.cost, 0)
  const units = lines.reduce((s, l) => s + l.qty, 0)
  const items = lines.map((l, n) => ({ id: 'L' + n + '-' + date, product_id: l.pid, name: l.name, qty: l.qty, cost: l.cost, sell: l.sell ?? null, wholesale: l.wholesale ?? null, batch: null, expiry: null, cat: 'Medicines' }))
  const row = (await as(who, `insert into purchases (business_id, supplier_name, product_name, quantity, cost_price, total_cost, amount_paid, balance,
      supply_date, due_date, status, notes, items) values ($1,$2,$3,$4,$5,$6,0,$6,$7,'','pending','',$8) returning id, created_at`,
    [A, supplier, lines.map((l) => l.name).join(', '), units, total / units, total, date, JSON.stringify(items)])).rows[0]
  for (const [n, l] of lines.entries()) {
    await as(who, `select receive_stock($1,$2,$3,'purchase_receipt',$4,'purchase',$5,$6,'Purchase from x',null,null,$7,$8)`,
      [A, l.pid, l.qty, 'purchase:' + row.id + ':' + items[n].id, row.id, items[n].id, date, supplier])
  }
  return row.id
}

// The payload the screen sends: the edit lines as loaded, with `changes` per line id.
async function edit(who, purchaseId, changes = {}, { applyPrices = null, reason = 'Supplier invoice corrected' } = {}) {
  const forEdit = (await as(who, 'select get_purchase_for_edit($1) r', [purchaseId])).rows[0].r
  const p = (await sup('select * from purchases where id = $1', [purchaseId])).rows[0]
  const items = forEdit.items.map((e) => ({ id: e.id, product_id: e.product_id, name: e.name, qty: e.qty, cost: e.cost, sell: e.sell, wholesale: e.wholesale ?? null,
    batch: e.batch, expiry: e.expiry, barcode: e.barcode ?? null, cat: e.cat, ...(changes[e.id] || {}) }))
  const r = await as(who, `select edit_purchase(p_purchase_id => $1, p_supplier_name => $2, p_supply_date => $3::date, p_due_date => null, p_notes => '',
      p_items => $4::jsonb, p_amount_paid => null, p_reason => $5, p_staff_name => null, p_expected_edit_count => $6, p_expected_amount_paid => $7
      ${applyPrices === null ? '' : ', p_apply_prices => ' + applyPrices}) r`,
    [purchaseId, p.supplier_name, p.supply_date, JSON.stringify(items), reason, p.edit_count || 0, Number(p.amount_paid)])
  return r.rows[0].r
}
const prod = async (id) => (await sup('select price::float8 price, wholesale_price::float8 wholesale, cost_price::float8 cost, stock from products where id = $1', [id])).rows[0]

const p1 = await record('a', { supplier: 'MedSupply', date: '2026-11-05', lines: [
  { pid: amox, name: 'Amoxicillin 500mg', qty: 10, cost: 80, sell: 150, wholesale: 120 },
  { pid: para, name: 'Paracetamol', qty: 50, cost: 20, sell: 40 },
] })
const L0 = 'L0-2026-11-05', L1 = 'L1-2026-11-05'

// ---- the deployed app's call (no p_apply_prices): prices are not touched ------------------------------------
{
  const r = await edit('a', p1, { [L0]: { sell: 999 } })
  ok('old call: a changed sell on the line does not move the product price', (await prod(amox)).price === 150, JSON.stringify(await prod(amox)))
  ok('old call: the line keeps its wholesale price (A50 follow-up 2)', r.purchase.items[0].wholesale === 120, JSON.stringify(r.purchase.items[0]))
}

// ---- the Owner reprices one line ---------------------------------------------------------------------------
{
  const r = await edit('a', p1, { [L0]: { sell: 175, wholesale: 140, apply_price: true }, [L1]: { sell: 1 } }, { applyPrices: true })
  const a = await prod(amox), b = await prod(para)
  ok('apply_price line sets the product retail and wholesale prices', a.price === 175 && a.wholesale === 140, JSON.stringify(a))
  ok('an unmarked line never moves its product price (stale value ignored)', b.price === 40, JSON.stringify(b))
  ok('the result lists the selling change with before / after', r.prices.length === 1 && r.prices[0].kind === 'selling' && Number(r.prices[0].price_before) === 150 && Number(r.prices[0].price) === 175, JSON.stringify(r.prices))
  ok('stock is unchanged by a price-only edit', a.stock === 10 && b.stock === 50)
  const audit = (await sup(`select metadata from audit_log where action = 'purchase.edited' order by created_at desc limit 1`)).rows[0].metadata
  ok('the audit row records the price change', audit.prices.length === 1 && audit.prices[0].product_id === amox, JSON.stringify(audit.prices))
}

// ---- a price edit is a change even when the line itself already carried that value ----------------------------
{
  await sup('update products set price = 160 where id = $1', [amox])   // changed in Inventory since
  const r = await edit('a', p1, { [L0]: { sell: 175, wholesale: 140, apply_price: true } }, { applyPrices: true })
  ok('setting the price back to the line value still applies (not "unchanged")', r.unchanged === false && (await prod(amox)).price === 175, JSON.stringify(r.prices))
}

// ---- clearing the wholesale price, as in Inventory ----------------------------------------------------------
{
  await edit('a', p1, { [L0]: { sell: 175, wholesale: null, apply_price: true } }, { applyPrices: true })
  ok('a blank wholesale price removes it from the product', (await prod(amox)).wholesale === null)
}

// ---- permissions -----------------------------------------------------------------------------------------
await expectError('"Edit purchases" without "Edit prices" cannot apply prices', () => edit('mgrA', p1, { [L0]: { sell: 1, apply_price: true } }, { applyPrices: true }), 'not allowed to change selling prices')
ok('…and the price is unchanged', (await prod(amox)).price === 175)
{
  const r = await edit('mgrA', p1, { [L1]: { qty: 51 } })
  ok('"Edit purchases" alone still edits quantities (no price flag)', (await prod(para)).stock === 51, JSON.stringify(await prod(para)))
}
{
  const r = await edit('clerkA', p1, { [L1]: { sell: 45, apply_price: true } }, { applyPrices: true })
  ok('a role with "Edit purchases" and "Edit prices" sets the price', (await prod(para)).price === 45)
  ok('returned products carry no cost_price for someone who cannot see costs', r.products.length > 0 && r.products.every((x) => !('cost_price' in x)), JSON.stringify(r.products[0]))
}
{
  const r = await edit('a', p1, { [L1]: { sell: 46, apply_price: true } }, { applyPrices: true })
  ok('the Owner gets cost_price in the returned products', r.products.every((x) => 'cost_price' in x))
}
await expectError('another business cannot edit it', () => edit('b', p1, {}, { applyPrices: true }), 'Purchase not found')

// ---- cost ---------------------------------------------------------------------------------------------------
{
  await sup('update products set cost_price = 85 where id = $1', [amox])   // changed in Inventory since: the old rule kept it
  const r = await edit('a', p1, { [L0]: { cost: 90 } })
  ok('a unit cost changed in the edit becomes the product cost', (await prod(amox)).cost === 90, JSON.stringify({ p: await prod(amox), prices: r.prices }))
  ok('…reported as a cost change', r.prices.some((x) => x.kind === 'cost' && x.product_id === amox))
}
{
  // A later purchase of Paracetamol at 25: editing the earlier purchase's cost must not overwrite it.
  await record('a', { supplier: 'Emzor', date: '2026-11-20', lines: [{ pid: para, name: 'Paracetamol', qty: 10, cost: 25 }] })
  await sup('update products set cost_price = 25 where id = $1', [para])
  const r = await edit('a', p1, { [L1]: { cost: 18 } })
  ok('a later purchase\'s cost is kept', (await prod(para)).cost === 25, JSON.stringify(await prod(para)))
  ok('…and the result says so', r.prices.some((x) => x.kind === 'cost_kept' && x.product_id === para), JSON.stringify(r.prices))
  const line = (await sup('select items from purchases where id = $1', [p1])).rows[0].items.find((x) => x.id === L1)
  ok('the purchase line itself records 18', Number(line.cost) === 18)
}

// ---- a product created by an edit gets the wholesale price and reorder level 1 ------------------------------
{
  const forEdit = (await as('a', 'select get_purchase_for_edit($1) r', [p1])).rows[0].r
  const p = (await sup('select * from purchases where id = $1', [p1])).rows[0]
  const items = forEdit.items.map((e) => ({ id: e.id, product_id: e.product_id, name: e.name, qty: e.qty, cost: e.cost, sell: e.sell, wholesale: e.wholesale ?? null, batch: e.batch, expiry: e.expiry, cat: e.cat }))
  items.push({ id: 'NEW1', product_id: null, name: 'Ferrous tonic 200ml', qty: 5, cost: 600, sell: null, wholesale: 800, batch: null, expiry: null, cat: 'Blood tonics' })
  await as('a', `select edit_purchase(p_purchase_id => $1, p_supplier_name => $2, p_supply_date => $3::date, p_due_date => null, p_notes => '',
      p_items => $4::jsonb, p_amount_paid => null, p_reason => 'Added a line', p_expected_edit_count => $5, p_expected_amount_paid => $6) r`,
    [p1, p.supplier_name, p.supply_date, JSON.stringify(items), p.edit_count, Number(p.amount_paid)])
  const created = (await sup(`select price::float8 price, wholesale_price::float8 wholesale, reorder_level, category from products where name = 'Ferrous tonic 200ml'`)).rows[0]
  ok('a product created by an edit gets the wholesale price, no automatic retail markup, and reorder level 1',
    created && created.wholesale === 800 && created.price === 0 && created.reorder_level === 1 && created.category === 'Blood tonics', JSON.stringify(created))
}

// ---- bulk edit calls edit_purchase with 11 positional arguments: it must still resolve (default for the 12th) ----
{
  const j = (await as('a', `select bulk_edit_purchases($1, $2::uuid[], '{"notes":"Checked"}'::jsonb, 'Bulk note', 'Tester') j`, [A, [p1]])).rows[0].j
  const notes = (await sup('select notes from purchases where id = $1', [p1])).rows[0].notes
  ok('bulk edit still goes through edit_purchase after the signature change', notes === 'Checked', JSON.stringify(j))
}

// ---- grants ----------------------------------------------------------------------------------------------------
{
  const g = (await sup(`select has_function_privilege('anon', 'edit_purchase(uuid, text, date, date, text, jsonb, numeric, text, text, integer, numeric, boolean)', 'execute') anon,
    has_function_privilege('authenticated', 'edit_purchase(uuid, text, date, date, text, jsonb, numeric, text, text, integer, numeric, boolean)', 'execute') auth,
    (select count(*)::int from pg_proc where proname = 'edit_purchase') n`)).rows[0]
  ok('one edit_purchase, executable by authenticated only', !g.anon && g.auth && g.n === 1, JSON.stringify(g))
}
await applyMigrations(['carehub_20270223_purchase_edit_prices.sql'])
finish()
