// Product prices change only for people allowed to (carehub_20270224_product_price_guard): a direct UPDATE of
// price / wholesale_price / cost_price by an API role needs "Edit prices" (and "See cost prices" for the cost), except
// platform admins, the product owner and approved CareFind claimants; checked functions are unaffected; Record
// Purchase sets the cost through set_product_cost_from_purchase. Built on the shapes of purchaseEditPrices.pglite.mjs.
//   node scripts/db-tests/productPriceGuard.pglite.mjs   (with @electric-sql/pglite resolvable)
import fs from 'node:fs'
import { ok, finish, as, sup, db, applyMigrations, expectError, seedStaff, migrationPath, REPO, USERS } from './_harness.mjs'

// ---- live-shaped stand-ins (read 2026-10-31) ----------------------------------------------------
await db.exec(`
  CREATE TABLE public.products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, name text NOT NULL, stock integer DEFAULT 0,
    price numeric DEFAULT 0, cost_price numeric DEFAULT 0, category text, tracking_mode text NOT NULL DEFAULT 'none', barcode text,
    generic_name text, reorder_level integer DEFAULT 5, list_on_carefind boolean DEFAULT true, wholesale_price numeric, owner_id uuid);
  CREATE TABLE public.business_claims (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, user_id uuid, status text);
  ALTER TABLE public.business_claims ENABLE ROW LEVEL SECURITY;
  CREATE POLICY own_claims ON public.business_claims FOR SELECT TO authenticated USING (user_id = auth.uid() OR business_id IN (SELECT current_business_ids()));
  GRANT SELECT ON public.business_claims TO authenticated;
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
await applyMigrations(['carehub_20270224_product_price_guard.sql'])


USERS.cashierA = { sub: '00000000-0000-0000-0000-0000000000ca', email: 'cashier@a.test' }
USERS.managerA = { sub: '00000000-0000-0000-0000-0000000000cb', email: 'manager@a.test' }
USERS.claimant = { sub: '00000000-0000-0000-0000-0000000000cc', email: 'claimant@carefind.test' }
await sup(`insert into staff (business_id, email, role, full_name, status) values ($1, 'cashier@a.test', 'Cashier', 'Cashier A', 'active'), ($1, 'manager@a.test', 'Manager', 'Manager A', 'active')`, [A])
await sup(`insert into business_claims (business_id, user_id, status) values ($1, $2, 'approved')`, [A, USERS.claimant.sub])
// The live CareFind policies on products (read 2026-12-01): owner or approved claimant may update.
await sup(`CREATE POLICY "products updatable by owner or approved claimant" ON public.products FOR UPDATE TO authenticated
  USING ((owner_id = (SELECT auth.uid())) OR (business_id IN (SELECT bc.business_id FROM business_claims bc WHERE bc.user_id = (SELECT auth.uid()) AND bc.status = 'approved')))
  WITH CHECK ((owner_id = (SELECT auth.uid())) OR (business_id IN (SELECT bc.business_id FROM business_claims bc WHERE bc.user_id = (SELECT auth.uid()) AND bc.status = 'approved')))`)
await sup(`CREATE POLICY "claimant reads" ON public.products FOR SELECT TO authenticated
  USING (business_id IN (SELECT bc.business_id FROM business_claims bc WHERE bc.user_id = (SELECT auth.uid()) AND bc.status = 'approved'))`)

const amox = await product('Amoxicillin 500mg', 10, { cost: 80, price: 150 })
const para = await product('Paracetamol', 10, { cost: 20, price: 40 })
const prod = async (id) => (await sup('select price::float8 price, wholesale_price::float8 wholesale, cost_price::float8 cost from products where id = $1', [id])).rows[0]
const setPrice = (who, id, cols) => as(who, `update products set ${Object.keys(cols).map((k, i) => k + ' = $' + (i + 2)).join(', ')} where id = $1 returning id`, [id, ...Object.values(cols)])

// ---- direct writes ------------------------------------------------------------------------------------------
await expectError('a Cashier cannot change a selling price directly', () => setPrice('cashierA', amox, { price: 1 }), 'PRICE_FORBIDDEN')
await expectError('a Cashier cannot change a wholesale price directly', () => setPrice('cashierA', amox, { wholesale_price: 1 }), 'PRICE_FORBIDDEN')
await expectError('a Cashier cannot change a cost directly', () => setPrice('cashierA', amox, { cost_price: 1 }), 'PRICE_FORBIDDEN')
await expectError('the preset Manager (sees costs, no "Edit prices") cannot either', () => setPrice('managerA', amox, { price: 1 }), 'PRICE_FORBIDDEN')
ok('…and the prices are unchanged', JSON.stringify(await prod(amox)) === JSON.stringify({ price: 150, wholesale: null, cost: 80 }), JSON.stringify(await prod(amox)))
{
  const r = await as('cashierA', `update products set price = 150, cost_price = 80.00, name = 'Amoxicillin 500mg' where id = $1 returning id`, [amox])
  ok('sending the current prices unchanged is not a change (other fields still save)', r.rows.length === 1)
  const s = await as('cashierA', `update products set stock = stock where id = $1 returning id`, [amox])
  ok('updates that do not touch prices are not checked', s.rows.length === 1)
}
{
  await setPrice('a', amox, { price: 175, wholesale_price: 140, cost_price: 85 })
  ok('the Owner changes all three', JSON.stringify(await prod(amox)) === JSON.stringify({ price: 175, wholesale: 140, cost: 85 }))
  await setPrice('clerkA', amox, { price: 180 })
  ok('a role with "Edit prices" changes the selling price', (await prod(amox)).price === 180)
  await expectError('…but not the cost without "See cost prices"', () => setPrice('clerkA', amox, { cost_price: 1 }), 'see cost prices')
  const c = await setPrice('claimant', amox, { price: 190 })
  ok('an approved CareFind claimant manages the price as its owner', c.rows.length === 1 && (await prod(amox)).price === 190, JSON.stringify(await prod(amox)))
}

// ---- checked functions still work for staff ----------------------------------------------------------------
{
  // edit_purchase / save_stock_validation_session run as their owner and check the caller themselves: a cashier's
  // count without price changes, and the ledger, are not affected.
  await as('cashierA', `select apply_stock_change($1, $2, -1, 'sale', null, 'sale', 'T', null, 'till', null, null)`, [A, para]).catch((e) => ok('a cashier sale through the ledger', false, e.message))
  ok('a cashier sale through the stock ledger still works', (await sup('select stock from products where id = $1', [para])).rows[0].stock === 9)
}

// ---- Record Purchase: the cost through set_product_cost_from_purchase ---------------------------------------
async function insertPurchase(who, lines, createdAt = null) {
  const items = lines.map((l, n) => ({ id: 'P' + n, product_id: l.pid ?? null, name: l.name, qty: l.qty, cost: l.cost, sell: null, batch: null, expiry: null, cat: 'Medicines' }))
  const row = (await as(who, `insert into purchases (business_id, supplier_name, product_name, quantity, cost_price, total_cost, amount_paid, balance, supply_date, items)
      values ($1, 'MedSupply', 'x', 1, 1, 1, 0, 1, '2026-12-01', $2) returning id`, [A, JSON.stringify(items)])).rows[0]
  if (createdAt) await sup('update purchases set created_at = $2 where id = $1', [row.id, createdAt])
  return row.id
}
{
  const pur = await insertPurchase('cashierA', [{ pid: para, name: 'Paracetamol', qty: 10, cost: 22.5 }])
  const r = await as('cashierA', 'select set_product_cost_from_purchase($1, $2, $3) ok', [pur, para, 22.5])
  ok('a Cashier recording a purchase sets the cost of its line', r.rows[0].ok === true && (await prod(para)).cost === 22.5, JSON.stringify(await prod(para)))
  await expectError('…but not a cost the purchase does not record', () => as('cashierA', 'select set_product_cost_from_purchase($1, $2, $3)', [pur, para, 1]), 'no line for Paracetamol')
  await expectError('…nor for a product the purchase does not contain', () => as('cashierA', 'select set_product_cost_from_purchase($1, $2, $3)', [pur, amox, 22.5]), 'no line for Amoxicillin')
  const byName = await insertPurchase('cashierA', [{ pid: null, name: 'paracetamol', qty: 5, cost: 23 }])
  await as('cashierA', 'select set_product_cost_from_purchase($1, $2, $3)', [byName, para, 23])
  ok('a line matched by name (no product id) also counts', (await prod(para)).cost === 23)
  const old = await insertPurchase('cashierA', [{ pid: para, name: 'Paracetamol', qty: 1, cost: 5 }], '2026-11-01 10:00')
  await expectError('a purchase recorded more than a day ago is refused (use Edit purchase)', () => as('cashierA', 'select set_product_cost_from_purchase($1, $2, $3)', [old, para, 5]), 'more than a day ago')
  await expectError('another business cannot use it', () => as('b', 'select set_product_cost_from_purchase($1, $2, $3)', [pur, para, 22.5]), 'Purchase not found')
  await expectError('anon cannot call it', () => as('anon', 'select set_product_cost_from_purchase($1, $2, $3)', [pur, para, 22.5]), 'permission denied')
}

// ---- a checked function still sets prices the caller could not set directly --------------------------------
{
  // mgrA: "Edit purchases", no "Edit prices". A direct cost write is refused; correcting the unit cost in
  // edit_purchase (which checks the caller itself) still reaches the product.
  const items = [{ id: 'E0', product_id: para, name: 'Paracetamol', qty: 4, cost: 30, sell: null, batch: null, expiry: null, cat: 'Medicines' }]
  const pur = (await as('mgrA', `insert into purchases (business_id, supplier_name, product_name, quantity, cost_price, total_cost, amount_paid, balance, supply_date, items)
      values ($1, 'Emzor', 'Paracetamol', 4, 30, 120, 0, 120, '2026-12-01', $2) returning id`, [A, JSON.stringify(items)])).rows[0].id
  await as('mgrA', `select receive_stock($1,$2,4,'purchase_receipt',$3,'purchase',$4,'E0','Purchase from Emzor',null,null,'2026-12-01','Emzor')`, [A, para, 'purchase:' + pur + ':E0', pur])
  await sup('update products set cost_price = 30 where id = $1', [para])
  await expectError('mgrA cannot write the cost directly', () => setPrice('mgrA', para, { cost_price: 31 }), 'PRICE_FORBIDDEN')
  const fe = (await as('mgrA', 'select get_purchase_for_edit($1) r', [pur])).rows[0].r
  const p = (await sup('select * from purchases where id = $1', [pur])).rows[0]
  const lines = fe.items.map((e) => ({ id: e.id, product_id: e.product_id, name: e.name, qty: e.qty, cost: 31, sell: e.sell, batch: e.batch, expiry: e.expiry, cat: e.cat }))
  await as('mgrA', `select edit_purchase(p_purchase_id => $1, p_supplier_name => 'Emzor', p_supply_date => '2026-12-01'::date, p_due_date => null, p_notes => '',
      p_items => $2::jsonb, p_amount_paid => null, p_reason => 'Invoice cost', p_expected_edit_count => $3, p_expected_amount_paid => $4)`,
    [pur, JSON.stringify(lines), p.edit_count || 0, Number(p.amount_paid)])
  ok('…but edit_purchase (a checked function) still sets it', (await prod(para)).cost === 31, JSON.stringify(await prod(para)))
}

// ---- master catalogue functions run as the caller: their price changes are checked too ---------------------
{
  const g = (await sup(`select has_function_privilege('authenticated', 'guard_product_prices()', 'execute') t,
    (select count(*)::int from pg_trigger where tgname = 'guard_product_prices') n`)).rows[0]
  ok('one trigger; the trigger function is not callable by API roles', g.n === 1 && g.t === false, JSON.stringify(g))
}
finish()
