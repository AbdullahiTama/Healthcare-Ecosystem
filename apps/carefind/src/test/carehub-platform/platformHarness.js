// Shared PGlite harness for the CareHub platform programme: employees, attendance and HRM (carehub_20270328 →
// carehub_20270331) and product publication, business websites and website commerce (the live publication model
// carehub_20270332/_33, then carehub_20270334 → carehub_20270336). It builds the live shapes those migrations were
// written against (read from the repository's migrations and the existing harnesses, 2026-12-15; show_prices,
// invited_by_email and the live roles guard added 2026-12-16 after carehub_20270316–20270324; the publication model's
// live helpers 2026-12-17), the people of the scenarios, and the helpers that run SQL as one of them.
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const migration = (file) => readFileSync(fileURLToPath(new URL('../../../../../supabase/migrations/' + file, import.meta.url)), 'utf8')

export const BIZ = 'a0000000-0000-4000-8000-000000000001' // the pharmacy (head office)
export const BRANCH = 'a0000000-0000-4000-8000-000000000002' // its branch
export const OTHER = 'b0000000-0000-4000-8000-000000000001' // another business
export const PLATFORM = 'a0000000-0000-4000-8000-0000000000ad'

export const OWNER = 'owner@pharm.ng'
export const MANAGER = 'musa@pharm.ng' // preset Manager
export const PUBLISHER = 'pat@pharm.ng' // custom role "Store Lead": canAddProducts (publishes), canManageWebsite, canManageCommerceOrders
export const HR = 'hauwa@pharm.ng' // custom role "HR Officer": HR administration, employees, leave, attendance, recruitment, performance
export const PAYROLL = 'pay@pharm.ng' // custom role "Payroll Officer": compensation and payroll only
export const CASHIER = 'bisi@pharm.ng' // preset Cashier, has an employee record (self-service)
export const NURSE = 'ngozi@pharm.ng' // preset Nurse, another employee
export const BRANCH_STAFF = 'tunde@branch.ng' // staff of the branch
export const STRANGER = 'owner@other.ng' // owner of another business
export const ADMIN = 'admin@carehub.ng' // platform admin
export const CUSTOMER = 'ada@customer.ng' // a CareFind / website customer
export const CUSTOMER2 = 'bayo@customer.ng'

export const UID = {
  [OWNER]: '10000000-0000-4000-8000-000000000001',
  [MANAGER]: '10000000-0000-4000-8000-000000000002',
  [PUBLISHER]: '10000000-0000-4000-8000-000000000003',
  [HR]: '10000000-0000-4000-8000-000000000004',
  [PAYROLL]: '10000000-0000-4000-8000-000000000005',
  [CASHIER]: '10000000-0000-4000-8000-000000000006',
  [NURSE]: '10000000-0000-4000-8000-000000000007',
  [BRANCH_STAFF]: '10000000-0000-4000-8000-000000000008',
  [STRANGER]: '10000000-0000-4000-8000-000000000009',
  [ADMIN]: '10000000-0000-4000-8000-00000000000a',
  [CUSTOMER]: '10000000-0000-4000-8000-00000000000b',
  [CUSTOMER2]: '10000000-0000-4000-8000-00000000000c',
}
export const STAFF_ID = {
  [MANAGER]: '20000000-0000-4000-8000-000000000002',
  [PUBLISHER]: '20000000-0000-4000-8000-000000000003',
  [HR]: '20000000-0000-4000-8000-000000000004',
  [PAYROLL]: '20000000-0000-4000-8000-000000000005',
  [CASHIER]: '20000000-0000-4000-8000-000000000006',
  [NURSE]: '20000000-0000-4000-8000-000000000007',
  [BRANCH_STAFF]: '20000000-0000-4000-8000-000000000008',
}

// Products of the pharmacy and of the other business.
export const P_PARA = 'c0000000-0000-4000-8000-000000000001' // in stock, complete listing
export const P_VITC = 'c0000000-0000-4000-8000-000000000002' // in stock, complete listing
export const P_EMPTY = 'c0000000-0000-4000-8000-000000000003' // out of stock
export const P_RX = 'c0000000-0000-4000-8000-000000000004' // prescription only
export const P_BARE = 'c0000000-0000-4000-8000-000000000005' // listing without an image
export const P_FOREIGN = 'c0000000-0000-4000-8000-000000000009' // the other business's product
export const L = (n) => 'e0000000-0000-4000-8000-00000000000' + n // listings: L(1) para, L(2) vitc, L(3) empty, L(4) rx, L(5) bare, L(9) foreign

export const json = (v) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`
export const q = (s) => (s == null ? 'null' : `'${String(s).replace(/'/g, "''")}'`)

// A fresh database with the live shapes, then the given migrations in order. Returns { db, scenario, as, fails, one }.
export async function startDatabase(migrations = []) {
  const db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
    create function auth.email() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'email' $$;
    create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'role' $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;

    create table businesses (id uuid primary key, name text, email text, owner_name text, business_type text default 'pharmacy',
      phone text, whatsapp text, address text, city text, state text, logo_url text, hours text, lat double precision, lng double precision,
      parent_business_id uuid, branch_depth_limit integer default 3, is_platform_admin boolean default false, visible_on_carefind boolean default true,
      show_prices boolean default true, created_at timestamptz default now());
    create table staff (id uuid primary key default gen_random_uuid(), business_id uuid, full_name text, email text, phone text, role text,
      status text default 'active', auth_user_id uuid, owns_login boolean default false, invited_by_email text, created_at timestamp default now());
    create table roles (id uuid primary key default gen_random_uuid(), business_id uuid, name text, permissions jsonb default '{}', created_at timestamptz default now());

    insert into businesses (id, name, email, owner_name, phone, address, city, state) values
      ('${BIZ}', 'Kemi Pharmacy', '${OWNER}', 'Pharm. Kemi Ade', '08030000001', '12 Allen Avenue', 'Ikeja', 'Lagos'),
      ('${OTHER}', 'Other Pharmacy', '${STRANGER}', 'Other Owner', '08030000009', '1 Other Road', 'Abuja', 'FCT');
    insert into businesses (id, name, email, parent_business_id) values ('${BRANCH}', 'Kemi Pharmacy Lekki', 'lekki@pharm.ng', '${BIZ}');
    insert into businesses (id, name, email, is_platform_admin) values ('${PLATFORM}', 'CareHub', '${ADMIN}', true);
    insert into auth.users (id, email) select id::uuid, email from (values
      ('${UID[OWNER]}', '${OWNER}'), ('${UID[MANAGER]}', '${MANAGER}'), ('${UID[PUBLISHER]}', '${PUBLISHER}'), ('${UID[HR]}', '${HR}'),
      ('${UID[PAYROLL]}', '${PAYROLL}'), ('${UID[CASHIER]}', '${CASHIER}'), ('${UID[NURSE]}', '${NURSE}'), ('${UID[BRANCH_STAFF]}', '${BRANCH_STAFF}'),
      ('${UID[STRANGER]}', '${STRANGER}'), ('${UID[ADMIN]}', '${ADMIN}'), ('${UID[CUSTOMER]}', '${CUSTOMER}'), ('${UID[CUSTOMER2]}', '${CUSTOMER2}')) v(id, email);
    insert into staff (id, business_id, full_name, email, role, auth_user_id) values
      ('${STAFF_ID[MANAGER]}', '${BIZ}', 'Musa Bello', '${MANAGER}', 'Manager', '${UID[MANAGER]}'),
      ('${STAFF_ID[PUBLISHER]}', '${BIZ}', 'Pat Obi', '${PUBLISHER}', 'Store Lead', '${UID[PUBLISHER]}'),
      ('${STAFF_ID[HR]}', '${BIZ}', 'Hauwa Sani', '${HR}', 'HR Officer', '${UID[HR]}'),
      ('${STAFF_ID[PAYROLL]}', '${BIZ}', 'Paul Eze', '${PAYROLL}', 'Payroll Officer', '${UID[PAYROLL]}'),
      ('${STAFF_ID[CASHIER]}', '${BIZ}', 'Bisi Ade', '${CASHIER}', 'Cashier', '${UID[CASHIER]}'),
      ('${STAFF_ID[NURSE]}', '${BIZ}', 'Ngozi Okafor', '${NURSE}', 'Nurse', '${UID[NURSE]}'),
      ('${STAFF_ID[BRANCH_STAFF]}', '${BRANCH}', 'Tunde Lawal', '${BRANCH_STAFF}', 'Cashier', '${UID[BRANCH_STAFF]}');
    insert into roles (business_id, name, permissions) values
      ('${BIZ}', 'Store Lead', '{"nav":["ecommerce","website"],"canAddProducts":true,"canManageWebsite":true,"canManageCommerceOrders":true}'),
      ('${BIZ}', 'HR Officer', '{"nav":["hr"],"canManageEmployees":true,"canAdministerHR":true,"canApproveLeave":true,"canManageAttendance":true,"canApproveAttendance":true,"canManageRecruitment":true,"canManagePerformance":true}'),
      ('${BIZ}', 'Payroll Officer', '{"nav":["hr"],"canManagePayroll":true}');

    CREATE OR REPLACE FUNCTION public.current_business_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
      WITH RECURSIVE visible AS (
        SELECT b.id, b.parent_business_id, b.branch_depth_limit, 0 AS depth FROM businesses b WHERE lower(b.email) = lower(auth.email())
        UNION ALL
        SELECT child.id, child.parent_business_id, child.branch_depth_limit, visible.depth + 1
        FROM businesses child INNER JOIN visible ON child.parent_business_id = visible.id WHERE visible.depth < visible.branch_depth_limit
      )
      SELECT id FROM visible
      UNION
      SELECT b.id FROM businesses b INNER JOIN staff s ON s.business_id = b.id WHERE lower(s.email) = lower(auth.email()) AND s.status = 'active'
    $function$;
    CREATE OR REPLACE FUNCTION public.is_business_owner(bid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
      WITH RECURSIVE ancestry AS (
        SELECT b.id, b.parent_business_id, b.email, 0 AS depth FROM public.businesses b WHERE b.id = bid
        UNION ALL
        SELECT p.id, p.parent_business_id, p.email, a.depth + 1 FROM public.businesses p JOIN ancestry a ON p.id = a.parent_business_id WHERE a.depth < 10
      )
      SELECT auth.uid() IS NOT NULL
         AND bid IN (SELECT public.current_business_ids())
         AND (
           EXISTS (SELECT 1 FROM ancestry a WHERE lower(a.email) = lower(auth.email()))
           OR EXISTS (SELECT 1 FROM public.staff s WHERE s.business_id = bid AND s.status = 'active' AND s.role = 'Owner' AND lower(s.email) = lower(auth.email()))
         )
    $function$;
    REVOKE ALL ON FUNCTION public.is_business_owner(uuid) FROM PUBLIC, anon, authenticated;
    CREATE OR REPLACE FUNCTION public.is_platform_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
      SELECT COALESCE((SELECT is_platform_admin FROM businesses WHERE lower(email) = lower(auth.email())), false)
    $function$;
    REVOKE ALL ON FUNCTION public.is_platform_admin() FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.is_platform_admin() TO authenticated, service_role;
    CREATE OR REPLACE FUNCTION public.is_rx_restricted(p_rx_status text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $function$
      select coalesce(p_rx_status, '') in ('prescription_only', 'controlled')
    $function$;

    -- Live products (the columns these migrations read; cost and supplier exist and must never reach the public).
    create table products (id uuid primary key, business_id uuid, name text, generic_name text, category text, price numeric, cost_price numeric,
      supplier text, stock integer, reorder_level integer, rx_status text, list_on_carefind boolean default true, image_url text, description text,
      sale_type text, price_unit text, emoji text, created_at timestamp default now(), updated_at timestamptz default now());
    alter table products enable row level security;
    create policy "products of own business" on products for all using (business_id in (select current_business_ids()) or is_platform_admin())
      with check (business_id in (select current_business_ids()) or is_platform_admin());

    -- Live online store (carehub_20260830, _20260831, _20260902; carefind_20270206).
    create table ecommerce_applications (business_id uuid primary key, status text, segment text, created_at timestamptz default now());
    CREATE OR REPLACE FUNCTION public.is_ecommerce_vendor_approved(p_business_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
      SELECT EXISTS (SELECT 1 FROM ecommerce_applications WHERE business_id = p_business_id AND status = 'Approved');
    $function$;
    create table ecommerce_products (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade,
      product_id uuid not null references products(id) on delete cascade,
      status text not null default 'Not Activated' check (status in ('Not Activated','Incomplete','Active','Paused','Out of Stock','Restricted')),
      description text, category text, ecommerce_price_kobo integer, attributes jsonb, active_at timestamptz,
      prescription_required boolean default false, warnings text, restrictions text, is_restricted boolean default false,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (business_id, product_id));
    create table ecommerce_product_images (id uuid primary key default gen_random_uuid(), ecommerce_product_id uuid not null references ecommerce_products(id) on delete cascade,
      url text not null, position integer not null, created_at timestamptz not null default now(), unique (ecommerce_product_id, position));
    alter table ecommerce_products enable row level security;
    alter table ecommerce_product_images enable row level security;
    -- production's two policies (read 2026-12-17): this one, for signed-in members (FOR ALL, so it also lets them read),
    -- and "ecommerce_products public read" (carehub_20270332, live)
    create policy "ecommerce_products tenant write" on ecommerce_products for all to authenticated
      using ((business_id in (select current_business_ids()) or is_platform_admin()) and (is_ecommerce_vendor_approved(business_id) or is_platform_admin()))
      with check ((business_id in (select current_business_ids()) or is_platform_admin()) and (is_ecommerce_vendor_approved(business_id) or is_platform_admin()));
    create policy "ecommerce_product_images tenant visibility" on ecommerce_product_images
      using (ecommerce_product_id in (select id from ecommerce_products where business_id in (select current_business_ids()) or is_platform_admin()));

    insert into products (id, business_id, name, generic_name, category, price, cost_price, supplier, stock, rx_status, description) values
      ('${P_PARA}', '${BIZ}', 'Panadol 500mg', 'Paracetamol', 'Analgesics', 500, 300, 'Emzor Wholesale', 40, null, 'Pain relief'),
      ('${P_VITC}', '${BIZ}', 'Vitamin C 1000mg', 'Ascorbic acid', 'Supplements', 1200, 700, 'HealthPlus', 3, null, 'Immune support'),
      ('${P_EMPTY}', '${BIZ}', 'Zinc 50mg', 'Zinc', 'Supplements', 900, 500, 'HealthPlus', 0, null, null),
      ('${P_RX}', '${BIZ}', 'Amoxicillin 500mg', 'Amoxicillin', 'Antibiotics', 1500, 900, 'Emzor Wholesale', 20, 'prescription_only', null),
      ('${P_BARE}', '${BIZ}', 'Plaster', null, 'First aid', 200, 100, null, 10, null, null),
      ('${P_FOREIGN}', '${OTHER}', 'Other Product', null, 'Other', 1000, 500, null, 5, null, null);
    insert into ecommerce_applications (business_id, status, segment) values ('${BIZ}', 'Approved', 'retail'), ('${OTHER}', 'Approved', 'retail');
    insert into ecommerce_products (id, business_id, product_id, status, description, category, ecommerce_price_kobo, prescription_required) values
      ('${L(1)}', '${BIZ}', '${P_PARA}', 'Active', 'Fast pain and fever relief', 'medicine', 55000, false),
      ('${L(2)}', '${BIZ}', '${P_VITC}', 'Not Activated', 'Daily vitamin C supplement', 'wellness', null, false),
      ('${L(3)}', '${BIZ}', '${P_EMPTY}', 'Not Activated', 'Zinc supplement tablets', 'wellness', null, false),
      ('${L(4)}', '${BIZ}', '${P_RX}', 'Not Activated', 'Antibiotic capsules (prescription)', 'medicine', null, true),
      ('${L(5)}', '${BIZ}', '${P_BARE}', 'Not Activated', 'Adhesive plaster strips', 'other', null, false),
      ('${L(9)}', '${OTHER}', '${P_FOREIGN}', 'Active', 'The other business product', 'other', null, false);
    insert into ecommerce_product_images (ecommerce_product_id, url, position) values
      ('${L(1)}', 'https://cdn.example/para-1.jpg', 0), ('${L(1)}', 'https://cdn.example/para-2.jpg', 1),
      ('${L(2)}', 'https://cdn.example/vitc.jpg', 0), ('${L(3)}', 'https://cdn.example/zinc.jpg', 0),
      ('${L(4)}', 'https://cdn.example/amox.jpg', 0), ('${L(9)}', 'https://cdn.example/other.jpg', 0);

    -- Notifications (live shapes): a CareFind user's and a CareHub staff/business one.
    create table notifications (id uuid primary key default gen_random_uuid(), recipient_id uuid, type text, message text, link text, created_at timestamptz not null default now());
    create table staff_notifications (id uuid primary key default gen_random_uuid(), business_id uuid, staff_id uuid, is_owner boolean default false,
      kind text, title text, body text, link text, read_at timestamptz, created_at timestamptz default now());
    -- CareFind reviews of a business (live shape: business_id, user_id, rating, comment).
    create table reviews (id uuid primary key default gen_random_uuid(), business_id uuid, user_id uuid, rating integer, comment text, created_at timestamptz default now());
    insert into reviews (business_id, user_id, rating, comment) values
      ('${BIZ}', '${UID[CUSTOMER]}', 5, 'Friendly pharmacist and quick service'), ('${BIZ}', '${UID[CUSTOMER2]}', 4, 'Good prices');
    create table audit_log (id uuid primary key default gen_random_uuid(), actor_id uuid, actor_type text default 'staff', branch_id uuid, action text,
      target_type text, target_id uuid, metadata jsonb default '{}', created_at timestamptz default now());
    alter table audit_log enable row level security;

    grant all on all tables in schema public to anon, authenticated, service_role;
    -- Supabase's default privileges: every new table and function is granted to the API roles; RLS and each
    -- migration's own REVOKEs decide.
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  `)
  // The live guard on roles and its owner-level helpers (captured unchanged in carehub_20270322): every database these
  // migrations meet has them.
  await db.exec(migration('carehub_20270322_roles_guard_capture.sql'))
  for (const m of migrations) await db.exec(m)

  const claims = (email) => JSON.stringify({ sub: UID[email], email, role: 'authenticated' })
  // Runs the statements as the user (or anon) inside a transaction that is rolled back, then the checks as the table
  // owner. Returns { out, seen } or { error }.
  async function scenario(email, sql, checks = []) {
    await db.exec('begin')
    try {
      if (email) await db.query('select set_config($1,$2,true)', ['request.jwt.claims', claims(email)])
      await db.exec(`set local role ${email ? 'authenticated' : 'anon'}`)
      const out = []
      for (const s of [].concat(sql)) out.push((await db.query(s)).rows)
      await db.exec('reset role')
      const seen = []
      for (const c of checks) seen.push((await db.query(c)).rows)
      return { out, seen }
    } catch (e) {
      return { error: e.message }
    } finally {
      await db.exec('rollback')
    }
  }
  // The same, committed: for multi-step flows.
  async function as(email, sql) {
    await db.query('select set_config($1,$2,false)', ['request.jwt.claims', email ? claims(email) : ''])
    await db.exec(`set role ${email ? 'authenticated' : 'anon'}`)
    try {
      return (await db.query(sql)).rows
    } finally {
      await db.exec('reset role')
      await db.query('select set_config($1,$2,false)', ['request.jwt.claims', ''])
    }
  }
  async function fails(email, sql) {
    try {
      await as(email, sql)
    } catch (e) {
      return e.message
    }
    throw new Error('expected a refusal: ' + sql)
  }
  const one = async (sql) => (await db.query(sql)).rows[0]
  const all = async (sql) => (await db.query(sql)).rows
  return { db, scenario, as, fails, one, all }
}

// The CareFind shop order tables and the live functions create_shop_order calls, reduced to what the order core needs
// (the real fee formulas, stock ledger and status RPC are proven in the payments and stock suites). Pass it first:
// startDatabase([SHOP_SCHEMA, migration(...), ...]).
export const SHOP_SCHEMA = `
  create table shop_pickup_stations (id uuid primary key, is_active boolean default true);
  create table shop_orders (id uuid primary key default gen_random_uuid(), order_ref text unique, customer_id uuid, vendor_business_id uuid,
    status text, payment_status text, subtotal_kobo integer, commission_kobo integer, fulfilment_kobo integer, delivery_kobo integer,
    total_kobo integer, delivery_address text, delivery_city text, delivery_state text, delivery_phone text, delivery_email text,
    delivery_instructions text, delivery_preference text, distance_km numeric, is_approved_city boolean, customer_name text,
    payment_reference text unique, pickup_station_id uuid, segment text, created_at timestamptz default now(), updated_at timestamptz default now());
  alter table shop_orders enable row level security;
  create policy "shop_orders: customer reads own" on shop_orders for select using (customer_id = auth.uid());
  create policy "shop_orders: vendor reads" on shop_orders for select using (vendor_business_id in (select current_business_ids()) or is_platform_admin());
  create table shop_order_items (id uuid primary key default gen_random_uuid(), order_id uuid references shop_orders(id), ecommerce_product_id uuid,
    product_id uuid, product_name text, quantity integer, unit_price_kobo integer, line_total_kobo integer);
  create table shop_order_status_history (id uuid primary key default gen_random_uuid(), order_id uuid, from_status text, to_status text,
    changed_by uuid, note text, created_at timestamptz default now());
  create table shop_payments (id uuid primary key default gen_random_uuid(), order_id uuid, payment_reference text, amount_kobo integer,
    status text, gateway text, created_at timestamptz default now());
  create function generate_shop_order_ref() returns text language sql volatile as $f$ select 'CF-' || lpad((floor(random()*900000)::int + 100000)::text, 6, '0') $f$;
  create function calculate_shop_commission(p_segment text, p_subtotal integer) returns integer language sql immutable as $f$ select round(p_subtotal * 0.05)::integer $f$;
  create function calculate_shop_fulfilment_fee(p_segment text, p_subtotal integer, p_qty integer) returns integer language sql immutable as $f$ select 50000 $f$;
  create function calculate_shop_delivery_fee(p_km numeric, p_pref text) returns integer language sql immutable as $f$ select case when p_pref = 'home' then 150000 else 0 end $f$;
  create function shop_take_stock(p_business uuid, p_product uuid, p_qty integer, p_order uuid, p_item uuid, p_ref text, p_name text) returns void
    language sql security definer set search_path = public as $f$ update products set stock = stock - p_qty where id = p_product $f$;
  -- the live vendor status RPC (carefind_20261021) reduced to its authorisation: any member of the vendor business
  create function update_shop_order_status(p_order_id uuid, p_to_status text, p_changed_by uuid, p_note text default null) returns void
    language plpgsql security definer set search_path = public as $f$
    declare v_vendor uuid; begin
      select vendor_business_id into v_vendor from shop_orders where id = p_order_id for update;
      if v_vendor not in (select current_business_ids()) and not is_platform_admin() then raise exception 'Not authorized to change order status' using errcode = '42501'; end if;
      update shop_orders set status = p_to_status, updated_at = now() where id = p_order_id;
    end $f$;
  create function cancel_shop_order(p_order_id uuid, p_reason text default null) returns text language plpgsql security definer set search_path = public as $f$
    begin update shop_orders set status = 'cancelled' where id = p_order_id and customer_id = auth.uid(); return 'ok'; end $f$;
`

// The live publication model (CODE_AUDIT A129): the helpers production's carehub_20261214_product_publications calls,
// with production's bodies and grants (read 2026-12-17), and the two storage pieces its image policies use. Only these
// suites load it: carehub_20270330 creates storage policies whenever storage.objects exists.
export const PUBLICATION_LIVE_SHAPES = `
  create schema if not exists storage;
  create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
  alter table storage.objects enable row level security;
  create or replace function storage.foldername(name text) returns text[] language sql immutable as $f$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $f$;
  grant usage on schema storage to anon, authenticated, service_role;
  CREATE OR REPLACE FUNCTION public.is_ecommerce_product_complete(p_ecommerce_product_id uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $function$
  declare
    v_row RECORD;
    v_image_count int;
  begin
    SELECT description, category, is_restricted, prescription_required
      INTO v_row FROM ecommerce_products WHERE id = p_ecommerce_product_id;
    IF v_row IS NULL THEN RETURN false; END IF;
    IF v_row.description IS NULL OR char_length(trim(v_row.description)) < 10 THEN RETURN false; END IF;
    IF v_row.category IS NULL OR char_length(trim(v_row.category)) = 0 THEN RETURN false; END IF;
    IF v_row.is_restricted THEN RETURN false; END IF;
    SELECT count(*) INTO v_image_count FROM ecommerce_product_images WHERE ecommerce_product_id = p_ecommerce_product_id;
    IF v_image_count = 0 THEN RETURN false; END IF;
    RETURN true;
  end;
  $function$;
  CREATE OR REPLACE FUNCTION public.ecommerce_product_sellable(p_product_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
    SELECT EXISTS (SELECT 1 FROM public.products p WHERE p.id = p_product_id AND (p.stock IS NULL OR p.stock > 0) AND NOT public.is_rx_restricted(p.rx_status))
  $function$;
  CREATE OR REPLACE FUNCTION public.can_add_products(p_business_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
    select auth.uid() is not null
       and (
         public.is_platform_admin()
         or (
           p_business_id in (select public.current_business_ids())
           and (
             public.is_business_owner(p_business_id)
             or exists (
               select 1
                 from public.staff s
                 left join public.roles r on r.business_id = s.business_id and r.name = s.role
                where s.business_id = p_business_id
                  and s.status = 'active'
                  and lower(s.email) = lower(btrim(auth.email()))
                  and case
                        when r.id is null then s.role in ('Owner', 'Manager')
                        when r.permissions ? 'canAddProducts' then (r.permissions ->> 'canAddProducts') = 'true'
                        else (r.permissions ->> 'canEditStock') = 'true'
                             or (jsonb_typeof(r.permissions -> 'nav') = 'array' and (r.permissions -> 'nav') ? 'purchases')
                      end)
           )
         )
       )
  $function$;
  REVOKE ALL ON FUNCTION public.can_add_products(uuid) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.can_add_products(uuid) TO authenticated;
  -- the live read rule of audit_log (carehub_20260810), where set_product_publication records each change
  create policy "audit_log tenant visibility" on audit_log for select using (branch_id in (select current_business_ids()) or is_platform_admin());
`

// The live publication model, then the website channel. Needs SHOP_SCHEMA first (the capture indexes shop_orders):
// startDatabase([SHOP_SCHEMA, ...publicationModel(), ...]).
export const publicationModel = () => [
  PUBLICATION_LIVE_SHAPES,
  migration('carehub_20270332_product_publications_capture.sql'),
  migration('carehub_20270333_publication_function_grants_capture.sql'),
  migration('carehub_20270334_publication_website_channel.sql'),
]

// Where a listing should be published, as the CareHub screen does it: Activate it (status, its lifecycle) if a channel
// is switched on and it is not Active, then one set_product_publication call per channel. Returns the statements, for
// scenario() or as(). channels: 'carefind' | 'website' | 'both' | 'none'.
export function publicationSql(listing, channels) {
  const on = { carefind: channels === 'carefind' || channels === 'both', website: channels === 'website' || channels === 'both' }
  const out = []
  if (on.carefind || on.website) {
    out.push(`update ecommerce_products set status = 'Active', active_at = coalesce(active_at, now()) where id = '${listing}' and status <> 'Active'`)
  }
  for (const ch of ['carefind', 'website']) out.push(`select set_product_publication('${listing}', '${ch}', ${on[ch]}) r`)
  return out
}
export async function publishAs(h, email, listing, channels) {
  for (const s of publicationSql(listing, channels)) await h.as(email, s)
}
