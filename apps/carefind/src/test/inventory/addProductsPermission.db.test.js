// @vitest-environment node
// carehub_20270304_add_products_permission on PGlite, over the live products policies (read 2026-12-06): who may add
// products, the switch's default for roles saved before it existed, and edit_purchase's own check.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const repoFile = (rel) => readFileSync(fileURLToPath(new URL('../../../../../' + rel, import.meta.url)), 'utf8')
const MIGRATION = repoFile('supabase/migrations/carehub_20270304_add_products_permission.sql')

const BIZ = 'a0000000-0000-4000-8000-000000000001'
const OTHER = 'b0000000-0000-4000-8000-000000000001'
const PEOPLE = {
  owner: 'owner@pharm.ng', admin: 'admin@carehub.ng', seller: 'seller@carefind.ng', claimant: 'claimant@carefind.ng',
  outsider: 'someone@else.ng',
  // Custom roles (a `roles` row).
  buyer: 'buyer@pharm.ng',           // canAddProducts true, no Edit stock
  storekeeper: 'store@pharm.ng',     // canEditStock true but canAddProducts false: the switch wins
  purchaser: 'purchaser@pharm.ng',   // no switch; opens Purchases
  stocker: 'stocker@pharm.ng',       // no switch; Edit stock
  till: 'till@pharm.ng',             // no switch; POS only
  // Preset roles (no `roles` row).
  manager: 'manager@pharm.ng', pharmacist: 'pharmacist@pharm.ng', cashier: 'cashier@pharm.ng',
  staffOwner: 'partner@pharm.ng',    // staff member whose role is Owner
  former: 'former@pharm.ng',         // a Manager no longer active
}
const UID = Object.fromEntries(Object.values(PEOPLE).map((email, i) => [email, `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`]))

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
const addAs = (email, name) => as(email, `insert into products (business_id, name, category, stock) values ('${BIZ}', '${name}', 'Medicines', 0)`)
const count = async (name) => (await one(`select count(*)::int n from products where name = '${name}'`)).n

// edit_purchase's step that adds a product, as in the live function (carehub_20270223), inside a stand-in that runs as
// its owner like the real one. p_purchase_id stands for the business here; the first item's name is the line.
const EDIT_PURCHASE_STANDIN = `
  create function public.edit_purchase(p_purchase_id uuid, p_supplier_name text, p_supply_date date, p_due_date date, p_notes text,
    p_items jsonb, p_amount_paid numeric, p_reason text, p_staff_name text, p_expected_edit_count integer,
    p_expected_amount_paid numeric, p_apply_prices boolean)
  returns jsonb language plpgsql security definer set search_path = public, pg_temp as $fn$
  DECLARE
    v_biz uuid := p_purchase_id;
    v_name text := p_items -> 0 ->> 'name';
    v_cat text := 'Medicines';
    v_sell numeric; v_whole numeric; v_cost numeric := 100;
    v_pid uuid;
    v_created integer := 0;
    i integer := 1;
  BEGIN
    SELECT CASE WHEN count(*) = 1 THEN min(id::text)::uuid END INTO v_pid FROM public.products WHERE business_id = v_biz AND name = v_name;
    IF v_pid IS NULL THEN
      -- Retail and wholesale as entered (with neither, retail = cost + 50%, as recording a purchase does); reorder
      -- level 1, the default since carehub_20270222.
      INSERT INTO public.products (business_id, name, category, price, stock)
      VALUES (v_biz, v_name, v_cat, coalesce(v_sell, CASE WHEN v_whole IS NULL THEN ceil(v_cost * 1.5) ELSE 0 END), 0)
      RETURNING id INTO v_pid;
      v_created := v_created + 1;
    END IF;
    RETURN jsonb_build_object('product_id', v_pid, 'created_products', v_created);
  END $fn$;
  grant execute on function public.edit_purchase(uuid, text, date, date, text, jsonb, numeric, text, text, integer, numeric, boolean) to authenticated;
`
const editPurchaseAs = (email, name) =>
  as(email, `select edit_purchase('${BIZ}', 'Emzor', current_date, null, '', '[{"name": "${name}"}]', null, 'fix', null, 0, 0, false) r`)

async function setup({ standin = EDIT_PURCHASE_STANDIN } = {}) {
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
    insert into businesses (id, name, email, is_platform_admin) values ('${BIZ}', 'Pharm', '${PEOPLE.owner}', false), ('${OTHER}', 'Platform', '${PEOPLE.admin}', true);
    insert into staff (business_id, full_name, email, role, status) values
      ('${BIZ}', 'Ngozi', '${PEOPLE.buyer}', 'Buyer', 'active'), ('${BIZ}', 'Ada', '${PEOPLE.storekeeper}', 'Storekeeper', 'active'),
      ('${BIZ}', 'Tunde', '${PEOPLE.purchaser}', 'Purchaser', 'active'), ('${BIZ}', 'Ife', '${PEOPLE.stocker}', 'Stocker', 'active'),
      ('${BIZ}', 'Kemi', '${PEOPLE.till}', 'Till', 'active'),
      ('${BIZ}', 'Musa', '${PEOPLE.manager}', 'Manager', 'active'), ('${BIZ}', 'Uche', '${PEOPLE.pharmacist}', 'Pharmacist', 'active'),
      ('${BIZ}', 'Bisi', '${PEOPLE.cashier}', 'Cashier', 'active'), ('${BIZ}', 'Femi', '${PEOPLE.staffOwner}', 'Owner', 'active'),
      ('${BIZ}', 'Old', '${PEOPLE.former}', 'Manager', 'inactive');
    insert into roles (business_id, name, permissions) values
      ('${BIZ}', 'Buyer', '{"canAddProducts": true, "canEditStock": false, "nav": ["inventory"]}'),
      ('${BIZ}', 'Storekeeper', '{"canAddProducts": false, "canEditStock": true, "nav": ["inventory", "purchases"]}'),
      ('${BIZ}', 'Purchaser', '{"canEditStock": false, "nav": ["purchases", "inventory"]}'),
      ('${BIZ}', 'Stocker', '{"canEditStock": true, "nav": ["inventory"]}'),
      ('${BIZ}', 'Till', '{"canEditStock": false, "nav": ["pos"]}'),
      ('${OTHER}', 'Odd', '{"nav": "purchases"}');
    insert into business_claims (business_id, user_id, status) values ('${BIZ}', '${UID[PEOPLE.claimant]}', 'approved');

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

    -- Live products policies after carehub_20270303.
    create table products (id uuid primary key default gen_random_uuid(), business_id uuid, owner_id uuid, name text not null,
      category text, price numeric default 0, stock integer default 0);
    alter table products enable row level security;
    create policy "products of own business" on products for all to authenticated
      using ((business_id in (select current_business_ids())) or is_platform_admin())
      with check ((business_id in (select current_business_ids())) or is_platform_admin());
    create policy "products insertable by owner or approved claimant" on products for insert
      with check (((owner_id = (select auth.uid())) and business_id is null) or (business_id in (select business_claims.business_id from business_claims
        where business_claims.user_id = (select auth.uid()) and business_claims.status = 'approved')));
    create policy "listed products readable" on products for select using (true);
    grant select, insert, update on products to anon, authenticated;
    grant select on business_claims to anon, authenticated;

    -- Stands for a function that runs as its owner and adds a product (receiving a transfer, a restore).
    create function receive_one(p_name text) returns uuid language plpgsql security definer set search_path = public as $$
      declare v uuid; begin insert into products (business_id, name, stock) values ('${BIZ}', p_name, 0) returning id into v; return v; end $$;
    grant execute on function receive_one(text) to authenticated;
    ${standin}
  `)
  await db.exec(MIGRATION)
}

describe('adding a product needs "Add products"', () => {
  beforeEach(() => setup())

  it('the owner, a staff member whose role is Owner, and a platform admin can', async () => {
    for (const [who, name] of [[PEOPLE.owner, 'A'], [PEOPLE.staffOwner, 'B'], [PEOPLE.admin, 'C']]) {
      expect((await addAs(who, name)).error).toBeUndefined()
    }
    expect((await one(`select count(*)::int n from products`)).n).toBe(3)
  })

  it('a custom role follows its switch, even against Edit stock', async () => {
    expect((await addAs(PEOPLE.buyer, 'Bought')).error).toBeUndefined()
    const r = await addAs(PEOPLE.storekeeper, 'Stored')
    expect(r.error).toBe('PRODUCT_CREATE_FORBIDDEN: You are not allowed to add products, so Stored was not added. Ask the Owner to add it, or for the "Add products" permission.')
    expect(await count('Stored')).toBe(0)
  })

  it('preset roles: a Manager can; a Pharmacist and a Cashier cannot; an inactive Manager cannot', async () => {
    expect((await addAs(PEOPLE.manager, 'From Musa')).error).toBeUndefined()
    for (const who of [PEOPLE.pharmacist, PEOPLE.cashier]) {
      expect((await addAs(who, 'Nope')).error).toMatch(/^PRODUCT_CREATE_FORBIDDEN: You are not allowed to add products, so Nope/)
    }
    expect((await addAs(PEOPLE.former, 'Nope')).error).toMatch(/row-level security|PRODUCT_CREATE_FORBIDDEN/)
    expect(await count('Nope')).toBe(0)
  })

  it('an old, inactive staff row with a role that may add products does not count', async () => {
    await db.exec(`insert into staff (business_id, full_name, email, role, status) values ('${BIZ}', 'Bisi', '${PEOPLE.cashier}', 'Manager', 'inactive')`)
    expect((await addAs(PEOPLE.cashier, 'Promoted?')).error).toMatch(/^PRODUCT_CREATE_FORBIDDEN/)
  })

  it('names "this product" when the name is blank', async () => {
    expect((await addAs(PEOPLE.cashier, '  ')).error).toMatch(/so this product was not added/)
  })

  it('an outsider and anon cannot', async () => {
    expect((await addAs(PEOPLE.outsider, 'Planted')).error).toMatch(/PRODUCT_CREATE_FORBIDDEN|row-level security/)
    expect((await addAs(null, 'Planted')).error).toMatch(/PRODUCT_CREATE_FORBIDDEN|row-level security|permission denied/)
    expect(await count('Planted')).toBe(0)
  })

  it('editing products is not affected', async () => {
    await addAs(PEOPLE.owner, 'Panadol')
    expect((await as(PEOPLE.cashier, `update products set name = 'Panadol 500mg' where name = 'Panadol'`)).error).toBeUndefined()
    expect(await count('Panadol 500mg')).toBe(1)
  })
})

describe('roles saved before the switch existed', () => {
  beforeEach(() => setup())

  it('the migration writes the switch with what each role could do: Edit stock or Purchases', async () => {
    const rows = (await db.query(`select name, permissions -> 'canAddProducts' v from roles order by name`)).rows
    expect(Object.fromEntries(rows.map(r => [r.name, r.v]))).toEqual({
      Buyer: true, Storekeeper: false, Purchaser: true, Stocker: true, Till: false, Odd: false,
    })
    expect((await addAs(PEOPLE.purchaser, 'P')).error).toBeUndefined()
    expect((await addAs(PEOPLE.stocker, 'S')).error).toBeUndefined()
    expect((await addAs(PEOPLE.till, 'T')).error).toMatch(/^PRODUCT_CREATE_FORBIDDEN/)
  })

  it('a role saved later without the switch (an older app) gets the same default', async () => {
    await db.exec(`update roles set permissions = permissions - 'canAddProducts' where name in ('Purchaser', 'Till')`)
    expect((await addAs(PEOPLE.purchaser, 'P2')).error).toBeUndefined()
    expect((await addAs(PEOPLE.till, 'T2')).error).toMatch(/^PRODUCT_CREATE_FORBIDDEN/)
  })

  it('the owner turning the switch off takes effect', async () => {
    await db.exec(`update roles set permissions = permissions || '{"canAddProducts": false}' where name = 'Purchaser'`)
    expect((await addAs(PEOPLE.purchaser, 'P3')).error).toMatch(/^PRODUCT_CREATE_FORBIDDEN/)
  })
})

describe('CareFind and functions that run as their owner', () => {
  beforeEach(() => setup())

  it('a seller adds their own listing; an approved claimant adds to the claimed business', async () => {
    expect((await as(PEOPLE.seller, `insert into products (owner_id, name) values ('${UID[PEOPLE.seller]}', 'Shea butter')`)).error).toBeUndefined()
    expect((await addAs(PEOPLE.claimant, 'Claimed item')).error).toBeUndefined()
  })

  it('a function that runs as its owner (receiving a transfer, a restore) is not checked here', async () => {
    const r = await as(PEOPLE.cashier, `select receive_one('Sent from Ikeja') id`)
    expect(r.error).toBeUndefined()
    expect(await count('Sent from Ikeja')).toBe(1)
  })
})

describe('edit_purchase', () => {
  beforeEach(() => setup())

  it('a line that would add a product needs "Add products"; nothing is added', async () => {
    const r = await editPurchaseAs(PEOPLE.pharmacist, 'Amoxil 500')
    expect(r.error).toBe('Line 1 (Amoxil 500) is not in Inventory, and you are not allowed to add products. Pick a product you already stock, or ask the Owner for the "Add products" permission.')
    expect(await count('Amoxil 500')).toBe(0)
    const ok = await editPurchaseAs(PEOPLE.manager, 'Amoxil 500')
    expect(ok.rows[0].r.created_products).toBe(1)
  })

  it('a line for a product already in Inventory needs nothing more', async () => {
    await addAs(PEOPLE.owner, 'Flagyl')
    const r = await editPurchaseAs(PEOPLE.pharmacist, 'Flagyl')
    expect(r.rows[0].r.created_products).toBe(0)
  })

  it('the patch runs once: applying the migration again changes nothing', async () => {
    const before = (await one(`select prosrc from pg_proc where proname = 'edit_purchase'`)).prosrc
    expect(before.match(/can_add_products\(v_biz\)/g)).toHaveLength(1)
    await db.exec(MIGRATION)
    expect((await one(`select prosrc from pg_proc where proname = 'edit_purchase'`)).prosrc).toBe(before)
  })

  it('keeps who may run it', async () => {
    const r = await one(`select has_function_privilege('authenticated', 'public.edit_purchase(uuid, text, date, date, text, jsonb, numeric, text, text, integer, numeric, boolean)', 'execute') a,
      (select prosecdef from pg_proc where proname = 'edit_purchase') d`)
    expect(r).toEqual({ a: true, d: true })
  })
})

describe('edit_purchase that is not the expected version', () => {
  it('the migration refuses and changes nothing', async () => {
    const other = EDIT_PURCHASE_STANDIN.replace('-- Retail and wholesale as entered', '-- Prices as entered')
    await expect(setup({ standin: other })).rejects.toThrow(/edit_purchase is not the version this migration patches/)
  })
})

describe('grants', () => {
  beforeEach(() => setup())

  it('the trigger function is not executable by API roles; can_add_products is for signed-in users', async () => {
    const r = await one(`select has_function_privilege('authenticated', 'public.guard_product_create()', 'execute') auth_guard,
      has_function_privilege('anon', 'public.guard_product_create()', 'execute') anon_guard,
      has_function_privilege('authenticated', 'public.can_add_products(uuid)', 'execute') auth_can,
      has_function_privilege('anon', 'public.can_add_products(uuid)', 'execute') anon_can`)
    expect(r).toEqual({ auth_guard: false, anon_guard: false, auth_can: true, anon_can: false })
  })

  it('can_add_products answers per person and per business', async () => {
    const q = (b) => `select can_add_products('${b}') ok`
    expect((await as(PEOPLE.owner, q(BIZ))).rows[0].ok).toBe(true)
    expect((await as(PEOPLE.manager, q(BIZ))).rows[0].ok).toBe(true)
    expect((await as(PEOPLE.cashier, q(BIZ))).rows[0].ok).toBe(false)
    expect((await as(PEOPLE.owner, q(OTHER))).rows[0].ok).toBe(false)
    expect((await as(PEOPLE.seller, q(BIZ))).rows[0].ok).toBe(false)
  })
})
