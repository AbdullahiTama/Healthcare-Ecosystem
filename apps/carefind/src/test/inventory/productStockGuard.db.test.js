// @vitest-environment node
// carehub_20270303_product_stock_guard on PGlite, over the live stock ledger (docs/architecture/stock-ledger-live-snapshot.sql)
// and the live products policies (read 2026-12-06): who may set products.stock, and CareFind's own-listing policies.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const repoFile = (rel) => readFileSync(fileURLToPath(new URL('../../../../../' + rel, import.meta.url)), 'utf8')
const LEDGER_LIVE = repoFile('docs/architecture/stock-ledger-live-snapshot.sql')
const MIGRATION = repoFile('supabase/migrations/carehub_20270303_product_stock_guard.sql')

const BIZ = 'a0000000-0000-4000-8000-000000000001'
const OTHER = 'b0000000-0000-4000-8000-000000000001'
const OWNER = 'owner@pharm.ng', MANAGER = 'manager@pharm.ng', CASHIER = 'cashier@pharm.ng', STOREKEEPER = 'store@pharm.ng'
const SELLER = 'seller@carefind.ng', CLAIMANT = 'claimant@carefind.ng', ADMIN = 'admin@carehub.ng'
const UID = {
  [OWNER]: '10000000-0000-4000-8000-000000000001', [MANAGER]: '10000000-0000-4000-8000-000000000002',
  [CASHIER]: '10000000-0000-4000-8000-000000000003', [STOREKEEPER]: '10000000-0000-4000-8000-000000000004',
  [SELLER]: '10000000-0000-4000-8000-000000000005', [CLAIMANT]: '10000000-0000-4000-8000-000000000006',
  [ADMIN]: '10000000-0000-4000-8000-000000000007',
}
const DRUG = 'c0000000-0000-4000-8000-000000000001'
const SERVICE = 'c0000000-0000-4000-8000-000000000002'
const LISTING = 'c0000000-0000-4000-8000-000000000003'
const CLAIMED = 'c0000000-0000-4000-8000-000000000004'

let db
const one = async (sql) => (await db.query(sql)).rows[0]

// Runs `sql` as `email` (anon when null) and commits; returns rows or { error }.
async function as(email, sql) {
  await db.exec('begin')
  try {
    if (email) await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: UID[email], email, role: 'authenticated' })])
    await db.exec(`set local role ${email ? 'authenticated' : 'anon'}`)
    const rows = (await db.query(sql)).rows
    await db.exec('reset role')
    await db.exec('commit')
    return { rows }
  } catch (e) {
    await db.exec('rollback')
    return { error: e.message }
  }
}
const stockOf = async (id) => (await one(`select stock from products where id = '${id}'`))?.stock

beforeEach(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
    create function auth.email() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'email' $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;

    create table businesses (id uuid primary key, name text, email text, parent_business_id uuid, branch_depth_limit integer default 3, is_platform_admin boolean default false);
    create table staff (id uuid primary key default gen_random_uuid(), business_id uuid, full_name text, email text, role text, status text default 'active');
    create table roles (id uuid primary key default gen_random_uuid(), business_id uuid, name text, permissions jsonb default '{}');
    create table business_claims (id uuid primary key default gen_random_uuid(), business_id uuid, user_id uuid, status text);
    insert into businesses (id, name, email, is_platform_admin) values ('${BIZ}', 'Pharm', '${OWNER}', false), ('${OTHER}', 'Platform', '${ADMIN}', true);
    insert into staff (business_id, full_name, email, role) values
      ('${BIZ}', 'Musa', '${MANAGER}', 'Manager'), ('${BIZ}', 'Bisi', '${CASHIER}', 'Cashier'), ('${BIZ}', 'Ada', '${STOREKEEPER}', 'Storekeeper');
    insert into roles (business_id, name, permissions) values
      ('${BIZ}', 'Manager', '{"canEditStock": false, "canEditPrice": false}'), ('${BIZ}', 'Cashier', '{"canEditStock": false}'),
      ('${BIZ}', 'Storekeeper', '{"canEditStock": true}');
    insert into business_claims (business_id, user_id, status) values ('${BIZ}', '${UID[CLAIMANT]}', 'approved');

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
    CREATE OR REPLACE FUNCTION public.is_platform_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
      SELECT COALESCE((SELECT is_platform_admin FROM businesses WHERE lower(email) = lower(auth.email())), false)
    $function$;
    grant execute on function public.current_business_ids(), public.is_platform_admin() to anon, authenticated;

    -- Live products columns used here, live policies (2026-12-06) and grants after carehub_20270302.
    create table products (id uuid primary key default gen_random_uuid(), business_id uuid, owner_id uuid, name text not null,
      category text, price numeric default 0, stock integer default 0,
      tracking_mode text not null default 'none' check (tracking_mode = any (array['none','batch_only','batch_expiry'])));
    alter table products enable row level security;
    create policy "products of own business" on products for all to authenticated
      using ((business_id in (select current_business_ids())) or is_platform_admin())
      with check ((business_id in (select current_business_ids())) or is_platform_admin());
    create policy "products insertable by owner or approved claimant" on products for insert
      with check ((owner_id = (select auth.uid())) or (business_id in (select business_claims.business_id from business_claims
        where business_claims.user_id = (select auth.uid()) and business_claims.status = 'approved')));
    create policy "products updatable by owner or approved claimant" on products for update
      using ((owner_id = (select auth.uid())) or (business_id in (select business_claims.business_id from business_claims
        where business_claims.user_id = (select auth.uid()) and business_claims.status = 'approved')))
      with check ((owner_id = (select auth.uid())) or (business_id in (select business_claims.business_id from business_claims
        where business_claims.user_id = (select auth.uid()) and business_claims.status = 'approved')));
    create policy "listed products readable" on products for select using (true);
    grant select, insert, update on products to anon, authenticated;
    grant select on business_claims to anon, authenticated;

    create table stock_batches (id uuid primary key default gen_random_uuid(), business_id uuid, product_id uuid references products(id), quantity integer default 0);
    create table stock_movements (id uuid primary key default gen_random_uuid(), business_id uuid, batch_id uuid, from_location_id uuid, to_location_id uuid,
      movement_type text not null, quantity integer not null, reason text, moved_by text, created_at timestamptz default now(), product_id uuid,
      source_type text, source_id text, source_line_id text, idempotency_key text, actor_id uuid, qty_before integer, qty_after integer);
    grant select, insert on stock_movements to authenticated;
    grant select, update on stock_batches to authenticated;
  `)
  await db.exec(LEDGER_LIVE)
  await db.exec(`
    create trigger enforce_product_stock_floor before insert or update of stock on products for each row execute function enforce_product_stock_floor();
    grant execute on function apply_stock_change(uuid, uuid, integer, text, uuid, text, text, text, text, text, text) to authenticated;
    -- Stands for a SECURITY DEFINER path (a sale, a refund, Stock Validation): it checks its caller itself.
    create function sell_one(p uuid) returns integer language plpgsql security definer set search_path = public as $$
      begin update products set stock = stock - 1 where id = p; return (select stock from products where id = p); end $$;
    grant execute on function sell_one(uuid) to authenticated;
    insert into products (id, business_id, owner_id, name, category, price, stock) values
      ('${DRUG}', '${BIZ}', null, 'Panadol 500mg', 'Medicines', 400, 10),
      ('${SERVICE}', '${BIZ}', null, 'Blood pressure check', 'Services', 500, 999),
      ('${LISTING}', null, '${UID[SELLER]}', 'Home-made soap', 'Skincare', 800, 4),
      ('${CLAIMED}', '${BIZ}', null, 'Vitamin C', 'Medicines', 300, 2);
  `)
  await db.exec(MIGRATION)
})

describe('direct stock writes need "Edit stock"', () => {
  it('a cashier and a manager without it cannot set a product\'s stock; nothing changes', async () => {
    for (const who of [CASHIER, MANAGER]) {
      const r = await as(who, `update products set stock = 500 where id = '${DRUG}'`)
      expect(r.error).toMatch(/^STOCK_FORBIDDEN: You are not allowed to set the stock of Panadol 500mg/)
    }
    expect(await stockOf(DRUG)).toBe(10)
  })

  it('their other edits still save, and stock sent unchanged is not a change', async () => {
    expect((await as(CASHIER, `update products set name = 'Panadol 500mg tabs' where id = '${DRUG}'`)).error).toBeUndefined()
    expect((await as(MANAGER, `update products set name = 'Panadol 500 mg', stock = 10 where id = '${DRUG}'`)).error).toBeUndefined()
    expect(await one(`select name, stock from products where id = '${DRUG}'`)).toEqual({ name: 'Panadol 500 mg', stock: 10 })
  })

  it('the owner and a role with canEditStock can', async () => {
    expect((await as(STOREKEEPER, `update products set stock = 12 where id = '${DRUG}'`)).error).toBeUndefined()
    expect((await as(OWNER, `update products set stock = 15 where id = '${DRUG}'`)).error).toBeUndefined()
    expect(await stockOf(DRUG)).toBe(15)
  })

  it('a product created with opening stock needs it; at 0 it does not (Record Purchase creates new products at 0)', async () => {
    const withStock = await as(MANAGER, `insert into products (business_id, name, category, stock) values ('${BIZ}', 'Uploaded', 'Medicines', 30)`)
    expect(withStock.error).toMatch(/^STOCK_FORBIDDEN/)
    expect((await as(MANAGER, `insert into products (business_id, name, category, stock) values ('${BIZ}', 'From a purchase', 'Medicines', 0)`)).error).toBeUndefined()
    expect((await as(STOREKEEPER, `insert into products (business_id, name, category, stock) values ('${BIZ}', 'Counted', 'Medicines', 30)`)).error).toBeUndefined()
    expect((await one(`select count(*)::int n from products where name in ('Uploaded', 'From a purchase', 'Counted')`)).n).toBe(2)
  })

  it('anon cannot set stock', async () => {
    expect((await as(null, `insert into products (business_id, name, stock) values ('${BIZ}', 'x', 5)`)).error).toMatch(/STOCK_FORBIDDEN|row-level security/)
  })

  it('a platform admin can', async () => {
    expect((await as(ADMIN, `update products set stock = 11 where id = '${DRUG}'`)).error).toBeUndefined()
  })
})

describe('the paths that are allowed to change stock still do', () => {
  it('the stock ledger (+ Stock, Purchases receiving) works for anyone it lets through', async () => {
    const r = await as(CASHIER, `select apply_stock_change('${BIZ}', '${DRUG}', 3, 'purchase_receipt', null, 'purchase', 'p1', null, 'received', 'k1', null)`)
    expect(r.error).toBeUndefined()
    expect(await stockOf(DRUG)).toBe(13)
    expect((await one(`select quantity, movement_type from stock_movements`))).toEqual({ quantity: 3, movement_type: 'purchase_receipt' })
  })

  it('a function that runs as its owner (a sale, a refund, Stock Validation) is not checked here', async () => {
    const r = await as(CASHIER, `select sell_one('${DRUG}') s`)
    expect(r.rows[0].s).toBe(9)
  })
})

describe('Services', () => {
  it('editing a Service (the app always sends stock 999) and creating one need no permission', async () => {
    expect((await as(MANAGER, `update products set name = 'BP check', stock = 999 where id = '${SERVICE}'`)).error).toBeUndefined()
    expect((await as(MANAGER, `insert into products (business_id, name, category, stock) values ('${BIZ}', 'Injection', 'Services', 999)`)).error).toBeUndefined()
    expect((await as(MANAGER, `update products set category = 'Services', stock = 999 where id = '${DRUG}'`)).error).toBeUndefined()
  })

  it('turning a Service into a stocked product while it carries 999 needs it', async () => {
    expect((await as(MANAGER, `update products set category = 'Medicines' where id = '${SERVICE}'`)).error).toMatch(/^STOCK_FORBIDDEN/)
    expect((await one(`select category from products where id = '${SERVICE}'`)).category).toBe('Services')
    expect((await as(MANAGER, `update products set category = 'Medicines', stock = 0 where id = '${SERVICE}'`)).error).toMatch(/^STOCK_FORBIDDEN/)
    expect((await as(OWNER, `update products set category = 'Medicines', stock = 0 where id = '${SERVICE}'`)).error).toBeUndefined()
  })
})

describe('CareFind', () => {
  it('a seller manages their own listing (no business), stock included', async () => {
    expect((await as(SELLER, `update products set stock = 9 where id = '${LISTING}'`)).error).toBeUndefined()
    expect((await as(SELLER, `insert into products (owner_id, name, stock) values ('${UID[SELLER]}', 'Shea butter', 6)`)).error).toBeUndefined()
  })

  it('a seller can no longer add a product to a pharmacy\'s catalogue, or move their listing into one', async () => {
    const add = await as(SELLER, `insert into products (owner_id, business_id, name, stock) values ('${UID[SELLER]}', '${BIZ}', 'Planted', 0)`)
    expect(add.error).toMatch(/row-level security/)
    const move = await as(SELLER, `update products set business_id = '${BIZ}' where id = '${LISTING}'`)
    expect(move.error).toMatch(/row-level security/)
    expect((await one(`select business_id from products where id = '${LISTING}'`)).business_id).toBeNull()
  })

  it('an approved claimant manages the claimed business\'s stock, as before', async () => {
    expect((await as(CLAIMANT, `update products set stock = 7 where id = '${CLAIMED}'`)).error).toBeUndefined()
    expect(await stockOf(CLAIMED)).toBe(7)
  })
})

describe('grants', () => {
  it('the trigger function is not executable by API roles; can_edit_stock is for signed-in users', async () => {
    const r = await one(`select has_function_privilege('authenticated', 'public.guard_product_stock()', 'execute') auth_guard,
      has_function_privilege('anon', 'public.guard_product_stock()', 'execute') anon_guard,
      has_function_privilege('authenticated', 'public.can_edit_stock(uuid)', 'execute') auth_can,
      has_function_privilege('anon', 'public.can_edit_stock(uuid)', 'execute') anon_can`)
    expect(r).toEqual({ auth_guard: false, anon_guard: false, auth_can: true, anon_can: false })
  })

  it('can_edit_stock answers per person', async () => {
    const q = `select can_edit_stock('${BIZ}') ok`
    expect((await as(OWNER, q)).rows[0].ok).toBe(true)
    expect((await as(STOREKEEPER, q)).rows[0].ok).toBe(true)
    expect((await as(MANAGER, q)).rows[0].ok).toBe(false)
    expect((await as(SELLER, q)).rows[0].ok).toBe(false)
  })
})
