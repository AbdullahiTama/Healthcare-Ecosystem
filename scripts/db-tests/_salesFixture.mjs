// Shared fixture for the POS sales database tests (salesCorrections, refundReturns):
// live-shaped sales / debts / stock tables, the live stock ledger snapshot, the
// accounting and owner-corrections migrations and the sale stock ledger, in
// production order; then one business (A) with staff and products.
// Importing it builds the database once. See _harness.mjs for scope and limits.
import fs from 'node:fs'
import { as, sup, db, applyMigrations, seedStaff, REPO } from './_harness.mjs'

// ---- live-shaped stand-ins (columns as seen live on 2026-10-25) ---------------------------------
await db.exec(`
  ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS owner_name text, ADD COLUMN IF NOT EXISTS owner text;
  ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS auth_user_id uuid;
  ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS branch_depth_limit integer NOT NULL DEFAULT 1;
  -- Live current_business_ids() (read 2026-10-25): includes branches below what
  -- the caller owns or works at. The harness stand-in does not, and branch
  -- membership matters here.
  CREATE OR REPLACE FUNCTION public.current_business_ids() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
    WITH RECURSIVE visible AS (
      SELECT b.id, b.parent_business_id, b.branch_depth_limit, 0 AS depth FROM businesses b
       WHERE lower(b.email) = lower(auth.email())
      UNION
      SELECT b.id, b.parent_business_id, b.branch_depth_limit, 0 AS depth FROM businesses b
       INNER JOIN staff s ON s.business_id = b.id WHERE lower(s.email) = lower(auth.email()) AND s.status = 'active'
      UNION ALL
      SELECT child.id, child.parent_business_id, child.branch_depth_limit, visible.depth + 1 FROM businesses child
       INNER JOIN visible ON child.parent_business_id = visible.id WHERE visible.depth < visible.branch_depth_limit)
    SELECT DISTINCT id FROM visible $$;
  CREATE TABLE public.roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, name text, permissions jsonb);
  CREATE TABLE public.sales (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid REFERENCES public.businesses(id) ON DELETE CASCADE,
    txn_no text, client_name text DEFAULT 'Walk-in', client_id uuid, items jsonb DEFAULT '[]'::jsonb,
    subtotal numeric DEFAULT 0, discount numeric DEFAULT 0, total numeric DEFAULT 0,
    payment_method text DEFAULT 'Cash', payment_split jsonb, amount_paid numeric DEFAULT 0, balance numeric DEFAULT 0,
    is_credit boolean DEFAULT false, is_on_hold boolean DEFAULT false, staff_name text,
    created_at timestamp without time zone DEFAULT now(), notes text, status text, dispense_ref text);
  ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "sales of own business" ON public.sales FOR ALL
    USING ((business_id IN (SELECT current_business_ids())) OR is_platform_admin())
    WITH CHECK ((business_id IN (SELECT current_business_ids())) OR is_platform_admin());
  GRANT ALL ON public.sales TO anon, authenticated;
  CREATE TABLE public.debts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, direction text, party_name text,
    amount numeric, amount_paid numeric, balance numeric, due_date text, status text, description text,
    created_at timestamp DEFAULT now(), source text, source_ref text, client_id uuid);
  ALTER TABLE public.debts ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "debts of own business" ON public.debts FOR ALL
    USING (business_id IN (SELECT current_business_ids())) WITH CHECK (business_id IN (SELECT current_business_ids()));
  GRANT ALL ON public.debts TO anon, authenticated;
  -- Live definition of is_business_manager (carehub_20260823 + the 20261132 grant).
  CREATE OR REPLACE FUNCTION public.is_business_manager(bid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
    WITH RECURSIVE ancestry AS (
      SELECT b.id, b.parent_business_id, b.email, 0 AS depth FROM businesses b WHERE b.id = bid
      UNION ALL
      SELECT p.id, p.parent_business_id, p.email, a.depth + 1 FROM businesses p
        INNER JOIN ancestry a ON p.id = a.parent_business_id WHERE a.depth < 10)
    SELECT (bid IN (SELECT current_business_ids()) AND (
        EXISTS (SELECT 1 FROM ancestry a WHERE lower(a.email) = lower(auth.email()))
        OR EXISTS (SELECT 1 FROM staff s WHERE s.business_id = bid AND lower(s.email) = lower(auth.email())
                   AND s.status = 'active' AND s.role ~* 'manager')))
      OR public.is_platform_admin() $$;
`)
await applyMigrations(['carehub_20260810_audit_log.sql'], { rerun: false })
await db.exec(`GRANT ALL ON public.audit_log TO anon, authenticated;`)
await applyMigrations(['carehub_20261209_record_export_audit.sql'], { rerun: false })


await db.exec(`
  -- Stock tables shaped like live (read 2026-10-30), including the ledger's
  -- movement-type CHECK: without it the old 'sale_correction' rows passed
  -- here while production would have refused them.
  CREATE TABLE public.products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, name text, stock integer, category text,
    tracking_mode text NOT NULL DEFAULT 'none');
  CREATE TABLE public.stock_batches (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, product_id uuid, product_name text,
    batch_number text, quantity integer NOT NULL DEFAULT 0, expiry_date date, status text NOT NULL DEFAULT 'available', created_at timestamptz DEFAULT now());
  CREATE TABLE public.stock_movements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, batch_id uuid, from_location_id uuid,
    to_location_id uuid, movement_type text NOT NULL, quantity integer NOT NULL, reason text, moved_by text, created_at timestamptz DEFAULT now(),
    product_id uuid, source_type text, source_id text, source_line_id text, idempotency_key text, actor_id uuid, qty_before integer, qty_after integer,
    CONSTRAINT stock_movements_type_check CHECK (movement_type = ANY (ARRAY['opening','purchase_receipt','sale','sale_reversal','return_restock',
      'return_writeoff','adjustment','write_off','transfer','tracking_change','correction'])));
  CREATE UNIQUE INDEX stock_movements_idem_uniq ON public.stock_movements (business_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
  GRANT ALL ON public.products, public.stock_batches, public.stock_movements TO authenticated;
`)
// The live stock ledger (apply_stock_change and its guards), from the snapshot
// of production; it has no migration in this repository.
await db.exec(fs.readFileSync(REPO + '/docs/architecture/stock-ledger-live-snapshot.sql', 'utf8'))
await applyMigrations(['carehub_20261210_pos_accounting.sql'], { rerun: false })
// The live sale triggers: stock moves on INSERT only.
await db.exec(`
  CREATE FUNCTION public.apply_sale_stock_movement() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
  BEGIN
    IF coalesce(NEW.is_on_hold, false) THEN RETURN NEW; END IF;
    UPDATE products p SET stock = greatest(0, coalesce(p.stock,0) - l.q) FROM
      (SELECT product_id, sum(qty)::int q FROM public.sale_stock_lines(NEW.items) GROUP BY 1) l
     WHERE p.id = l.product_id AND p.business_id = NEW.business_id AND coalesce(p.category,'') <> 'Services';
    RETURN NEW;
  END $$;
`)
await applyMigrations(['carehub_20261216_sales_owner_corrections.sql'])
await db.exec(`CREATE TRIGGER sale_stock_movement AFTER INSERT ON public.sales FOR EACH ROW EXECUTE FUNCTION public.apply_sale_stock_movement();`)
// Sales onto the stock ledger: replaces the sale trigger and the correction function above.
await applyMigrations(['carehub_20261224_sale_stock_ledger.sql', 'carehub_20261224b_pin_cutover_search_path.sql'])

const S = await seedStaff()
await sup(`update businesses set owner_name = 'Ada Owner' where id = $1`, [S.A])
await sup(`update staff set role = 'Owner' where id = $1`, [S.repA2]) // an Owner-role staff member

const prodA = (await sup(`insert into products (business_id,name,stock,category) values ($1,'Paracetamol',100,'Drugs') returning id`, [S.A])).rows[0].id
const prodB = (await sup(`insert into products (business_id,name,stock,category) values ($1,'Amoxil',50,'Drugs') returning id`, [S.A])).rows[0].id
const prodSvc = (await sup(`insert into products (business_id,name,stock,category) values ($1,'Consult',999,'Services') returning id`, [S.A])).rows[0].id
const batch = (await sup(`insert into stock_batches (business_id,product_id,product_name,quantity) values ($1,$2,'Amoxil',40) returning id`, [S.A, prodB])).rows[0].id
const stock = async (id) => (await sup('select stock from products where id=$1', [id])).rows[0].stock
const batchQty = async () => (await sup('select quantity from stock_batches where id=$1', [batch])).rows[0].quantity
const line = (id, name, price, qty, extra = {}) => ({ id, name, price, qty, ...extra })
const enc = (items) => JSON.stringify(JSON.stringify(items))

const mk = (who, cols) => as(who,
  `insert into sales (business_id, txn_no, client_name, client_id, items, subtotal, discount, total, payment_method, amount_paid, balance, is_credit, is_on_hold, notes, resumed_from, payment_split)
   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id`,
  [S.A, cols.txn, cols.client ?? 'Walk-in', cols.clientId ?? null, cols.items ?? enc([]), cols.sub ?? cols.total, cols.disc ?? 0, cols.total, cols.method ?? 'Cash',
    cols.paid ?? cols.total, cols.balance ?? 0, cols.credit ?? false, cols.hold ?? false, cols.notes ?? null, cols.resumedFrom ?? null, cols.split ?? null]).then((r) => r.rows[0].id)
const sale = (id) => sup('select * from sales where id=$1', [id]).then((r) => r.rows[0])
const net = (id) => sup(`select coalesce(sum(case when kind='refund' then -amount else amount end),0)::float8 n from sale_payments where sale_id=$1`, [id]).then((r) => r.rows[0].n)
const audits = (id) => sup(`select action, actor_type, metadata from audit_log where target_id=$1 order by created_at, id`, [id]).then((r) => r.rows)

export { S, prodA, prodB, prodSvc, batch, stock, batchQty, line, enc, mk, sale, net, audits }
