// The purchase chain every purchase PGlite suite starts from: live-shaped stand-ins for products, batches, the stock
// ledger, purchases, debts, audit and roles; then every purchase migration in production order, up to and including
// carehub_20270410_record_purchase_atomic. Suites import what they need and add their own migration on top.
// Extracted from purchaseInventorySync.pglite.mjs (2026-12-19) so the receiving and payment suites share one chain.
import fs from 'node:fs'
import { ok, finish, as, sup, db, applyMigrations, expectError, seedStaff, migrationPath, REPO, USERS } from './_harness.mjs'

export { ok, finish, as, sup, db, applyMigrations, expectError, migrationPath, REPO, USERS }


// ---- live-shaped stand-ins ---------------------------------------------------------------------------------
await db.exec(`
  ALTER TABLE public.businesses ADD COLUMN plan text, ADD COLUMN plan_expires_at timestamptz, ADD COLUMN owner_name text, ADD COLUMN owner text;
  ALTER TABLE public.staff ADD COLUMN auth_user_id uuid;
  CREATE TABLE public.products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, owner_id uuid, name text NOT NULL, stock integer DEFAULT 0,
    price numeric DEFAULT 0, cost_price numeric DEFAULT 0, category text, tracking_mode text NOT NULL DEFAULT 'none', barcode text,
    generic_name text, reorder_level integer DEFAULT 5, list_on_carefind boolean DEFAULT true, wholesale_price numeric);
  CREATE TABLE public.business_claims (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, user_id uuid, status text);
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
    expiry date, batch text, items jsonb, recorded_by uuid, recorded_by_staff_id uuid, recorded_by_name text,
    CONSTRAINT purchases_items_is_array CHECK (items IS NULL OR jsonb_typeof(items) = 'array'));
  CREATE TABLE public.debts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, direction text NOT NULL, party_name text NOT NULL,
    amount numeric DEFAULT 0, amount_paid numeric DEFAULT 0, balance numeric DEFAULT 0, due_date text, status text DEFAULT 'pending', description text,
    created_at timestamp DEFAULT now(), source text DEFAULT 'manual', source_ref text DEFAULT '', client_id uuid,
    recorded_by uuid, recorded_by_staff_id uuid, recorded_by_name text);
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
  CREATE FUNCTION public.increment_product_stock(p_product_id uuid, p_business_id uuid, p_qty integer) RETURNS void LANGUAGE sql AS $$ SELECT $$;
`)
await db.exec(fs.readFileSync(REPO + '/docs/architecture/stock-ledger-live-snapshot.sql', 'utf8'))
await db.exec(`
  CREATE TRIGGER enforce_product_stock_floor BEFORE INSERT OR UPDATE OF stock ON public.products FOR EACH ROW EXECUTE FUNCTION enforce_product_stock_floor();
  CREATE TRIGGER enforce_batch_quantity_floor BEFORE INSERT OR UPDATE OF quantity ON public.stock_batches FOR EACH ROW EXECUTE FUNCTION enforce_batch_quantity_floor();
  CREATE TRIGGER journal_opening_stock AFTER INSERT ON public.products FOR EACH ROW EXECUTE FUNCTION journal_opening_stock();
  CREATE TRIGGER guard_stock_movement_append_only BEFORE DELETE OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION guard_stock_movement_append_only();
`)
const extract = (file, re) => fs.readFileSync(migrationPath(file), 'utf8').match(re)[0]
// is_business_owner (carehub_20261216), pos_actor (carehub_20261210), the plan rules (carehub_20261214) and
// "who recorded it" (carehub_20261229_owner_financial_activity), exactly as those migrations define them.
await db.exec(extract('carehub_20261216_sales_owner_corrections.sql', /CREATE OR REPLACE FUNCTION public\.is_business_owner[\s\S]*?\n\$\$;/))
await db.exec(extract('carehub_20261210_pos_accounting.sql', /CREATE OR REPLACE FUNCTION public\.pos_actor[\s\S]*?\nEND \$\$;/))
{
  const plan = fs.readFileSync(migrationPath('carehub_20261214_plan_enforcement.sql'), 'utf8')
  await db.exec(plan.match(/-- ── 1\. When enforcement started[\s\S]*?end \$\$;/)[0])
  for (const fn of ['plan_limit', 'plan_grace_ends_at', 'plan_state']) {
    await db.exec(plan.match(new RegExp('create or replace function public\\.' + fn + '[\\s\\S]*?\\n\\$\\$;'))[0])
  }
  await db.exec(plan.match(/create or replace function public\.products_enforce_plan[\s\S]*?\nend \$\$;/)[0])
  await db.exec(`CREATE TRIGGER products_enforce_plan AFTER INSERT ON public.products REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.products_enforce_plan();`)
}
{
  const ofa = fs.readFileSync(migrationPath('carehub_20261229_owner_financial_activity.sql'), 'utf8')
  await db.exec(ofa.match(/CREATE OR REPLACE FUNCTION public\.stamp_recorded_by\(\)[\s\S]*?END \$\$;/)[0])
  await db.exec(ofa.match(/CREATE OR REPLACE FUNCTION public\.keep_recorded_by\(\)[\s\S]*?END \$\$;/)[0])
  for (const t of ['purchases', 'debts']) {
    await db.exec(`CREATE TRIGGER stamp_recorded_by_ins BEFORE INSERT ON public.${t} FOR EACH ROW EXECUTE FUNCTION public.stamp_recorded_by();
                   CREATE TRIGGER stamp_recorded_by_upd BEFORE UPDATE ON public.${t} FOR EACH ROW EXECUTE FUNCTION public.keep_recorded_by();`)
  }
}
await applyMigrations(['carehub_20261212_supplier_payments.sql', 'carehub_20261223_receive_stock.sql'], { rerun: false })

const S = await seedStaff()
const A = S.A, B = S.B
await sup(`insert into roles (business_id, name, permissions) values ($1, 'Regional Manager', '{"canEditPurchases": true}')`, [A])
await applyMigrations(['carehub_20261229_purchase_editing_and_analytics.sql'], { rerun: false })
{
  const red = fs.readFileSync(migrationPath('carefind_20261019_red_team_fixes.sql'), 'utf8')
  await db.exec(red.match(/create or replace function public\.get_purchase_totals[\s\S]*?\n\$\$;/)[0])
}
await applyMigrations(['carehub_20270114_purchase_bulk_edit_delete.sql', 'carehub_20270131_purchase_totals_reconcile.sql', 'carehub_20270202_cost_price_access.sql'], { rerun: false })
await db.exec(`
  CREATE TABLE public.stock_validation_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL, user_id uuid, user_name text NOT NULL,
    products_checked integer NOT NULL DEFAULT 0, products_adjusted integer NOT NULL DEFAULT 0, status text NOT NULL DEFAULT 'completed', created_at timestamptz NOT NULL DEFAULT now(), request_key text);
  CREATE TABLE public.stock_validation_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), session_id uuid NOT NULL, product_id uuid NOT NULL, product_name text NOT NULL,
    shelf_label text, previous_stock integer NOT NULL DEFAULT 0, adjustment_qty integer NOT NULL DEFAULT 0, adjustment_direction text NOT NULL, new_stock integer NOT NULL DEFAULT 0,
    reason text, unit_price numeric NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), previous_expiry_date date, new_expiry_date date);
`)
await applyMigrations(['carehub_20270221_stock_count_prices.sql', 'carehub_20270223_purchase_edit_prices.sql', 'carehub_20270224_product_price_guard.sql',
  'carehub_20270303_product_stock_guard.sql'], { rerun: false })

// Roles of business A. mgrA: edit purchases only. clerkA: edit purchases and prices, cannot see costs. buyerA: may add
// products (no prices). repA1/repA2: preset Sales Rep (none of these).
USERS.clerkA = { sub: '00000000-0000-0000-0000-0000000000c9', email: 'clerk@a.test' }
USERS.buyerA = { sub: '00000000-0000-0000-0000-0000000000ca', email: 'buyer@a.test' }
await sup(`insert into staff (business_id, email, role, full_name, status) values ($1, 'clerk@a.test', 'Price Clerk', 'Clerk A', 'active'), ($1, 'buyer@a.test', 'Buyer', 'Buyer A', 'active')`, [A])
await sup(`insert into roles (business_id, name, permissions) values ($1, 'Price Clerk', '{"canEditPurchases": true, "canEditPrice": true, "canViewCostPrice": false, "canAddProducts": false}'),
  ($1, 'Buyer', '{"canAddProducts": true, "nav": ["purchases"]}')`, [A])
await applyMigrations(['carehub_20270304_add_products_permission.sql'], { rerun: false })

// ---- the migration under test ------------------------------------------------------------------------------
await applyMigrations(['carehub_20270410_record_purchase_atomic.sql'])

const product = async (name, stock, extra = {}) => (await sup(
  `insert into products (business_id, name, stock, price, cost_price, category, tracking_mode, barcode, wholesale_price) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
  [extra.biz || A, name, stock, extra.price ?? 150, extra.cost ?? 100, extra.category || 'Medicines', extra.mode || 'none', extra.barcode || null, extra.wholesale ?? null])).rows[0].id
const prod = async (id) => (await sup('select name, stock, price::float8 price, wholesale_price::float8 wholesale, cost_price::float8 cost, barcode, category from products where id = $1', [id])).rows[0]
const count = async (sql, params) => Number((await sup(sql, params)).rows[0].n)
let seq = 0
const key = () => 'req-' + (++seq).toString().padStart(6, '0') + '-test'
async function record(who, { supplier = 'MedSupply', date = '2026-12-10', due = null, notes = '', paid = 0, items, requestKey = key(), biz = A }) {
  const r = await as(who, `select record_purchase($1, $2, $3, $4::date, $5::date, $6, $7, $8::jsonb) r`,
    [biz, requestKey, supplier, date, due, notes, paid, JSON.stringify(items)])
  return r.rows[0].r
}


export { S, A, B, product, prod, count, key, record, extract }
