// @vitest-environment node
// carehub_20270226_sale_costs on PGlite (owner review 2026-12-01, item 5; CODE_AUDIT A69).
// The cost of each product when it was sold, recorded by the database for Total Profit. Builds on the live shapes of
// costPriceAccess.db.test.js (products, can_view_cost_price from carehub_20270202) and the live sales columns.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const repoFile = (rel) => readFileSync(fileURLToPath(new URL('../../../../../' + rel, import.meta.url)), 'utf8')
const COST_ACCESS = repoFile('supabase/migrations/carehub_20270202_cost_price_access.sql')
const MIGRATION = repoFile('supabase/migrations/carehub_20270226_sale_costs.sql')

const BIZ = 'a0000000-0000-4000-8000-000000000001'
const RIVAL = 'b0000000-0000-4000-8000-000000000001'
const P1 = 'c0000000-0000-4000-8000-000000000001'   // cost 800
const P2 = 'c0000000-0000-4000-8000-000000000002'   // cost 50
const P3 = 'c0000000-0000-4000-8000-000000000003'   // no cost
const S_OLD = 'e0000000-0000-4000-8000-000000000001'
const USERS = { owner: 'owner@pharm.ng', manager: 'manager@pharm.ng', cashier: 'cashier@pharm.ng', rival: 'owner@rival.ng' }
const uid = (k) => `10000000-0000-4000-8000-${String(Object.keys(USERS).indexOf(k) + 1).padStart(12, '0')}`

let db
async function as(who, sql, params) {
  await db.exec('begin')
  try {
    if (who) {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: uid(who), email: USERS[who], role: 'authenticated' })])
      await db.exec('set local role authenticated')
    } else await db.exec('set local role anon')
    return { rows: (await db.query(sql, params)).rows }
  } catch (e) { return { error: e.message, code: e.code } } finally { await db.exec('rollback') }
}
const costsOf = async (sale) => (await db.query('select line_costs, estimated_ids from sale_costs where sale_id = $1', [sale])).rows[0]
// Live: items is jsonb holding a JSON string of the cart.
const itemsJson = (lines) => JSON.stringify(JSON.stringify(lines))

beforeAll(async () => {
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
    create table roles (id uuid primary key default gen_random_uuid(), business_id uuid, name text, permissions jsonb, created_at timestamptz default now());
    create table business_claims (id uuid primary key default gen_random_uuid(), business_id uuid, user_id uuid, status text);
    grant select on businesses, staff, roles, business_claims to authenticated;

    -- Live definitions (2026-11-22).
    create function current_business_ids() returns setof uuid language sql stable security definer set search_path = public as $$
      with recursive visible as (
        select b.id, b.parent_business_id, b.branch_depth_limit, 0 as depth from businesses b where lower(b.email) = lower(auth.email())
        union
        select b.id, b.parent_business_id, b.branch_depth_limit, 0 from businesses b join staff s on s.business_id = b.id where lower(s.email) = lower(auth.email()) and s.status = 'active'
        union all
        select c.id, c.parent_business_id, c.branch_depth_limit, visible.depth + 1 from businesses c join visible on c.parent_business_id = visible.id where visible.depth < visible.branch_depth_limit)
      select distinct id from visible $$;
    create function is_platform_admin() returns boolean language sql stable security definer set search_path = public as $$
      select coalesce((select is_platform_admin from businesses where lower(email) = lower(auth.email()) limit 1), false) $$;
    revoke execute on function is_platform_admin() from public, anon;
    grant execute on function is_platform_admin() to authenticated;
    create function is_business_owner(bid uuid) returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
      WITH RECURSIVE ancestry AS (
        SELECT b.id, b.parent_business_id, b.email, 0 AS depth FROM public.businesses b WHERE b.id = bid
        UNION ALL
        SELECT p.id, p.parent_business_id, p.email, a.depth + 1
          FROM public.businesses p JOIN ancestry a ON p.id = a.parent_business_id WHERE a.depth < 10
      )
      SELECT auth.uid() IS NOT NULL
         AND bid IN (SELECT public.current_business_ids())
         AND (
           EXISTS (SELECT 1 FROM ancestry a WHERE lower(a.email) = lower(auth.email()))
           OR EXISTS (SELECT 1 FROM public.staff s
                       WHERE s.business_id = bid AND s.status = 'active' AND s.role = 'Owner'
                         AND lower(s.email) = lower(auth.email()))
         ) $$;
    create function is_rx_restricted(p_rx_status text) returns boolean language sql immutable as $$ select coalesce(p_rx_status, '') in ('prescription_only', 'controlled') $$;
    create function is_carefind_unpriced(p_rx_status text, p_price numeric) returns boolean language sql immutable as $$ select not public.is_rx_restricted(p_rx_status) and coalesce(p_price, 0) <= 0 $$;

    -- products: live columns (order as live), table-level grants, live policies.
    create table products (id uuid primary key default gen_random_uuid(), business_id uuid, name text not null, generic_name text, category text,
      price numeric, stock integer default 0, emoji text, list_on_carefind boolean default false, created_at timestamptz default now(),
      cost_price numeric, barcode text, reorder_level integer, owner_id uuid, description text, image_url text, whatsapp text, sale_type text,
      min_purchase integer, price_unit text, seller_location text, sales_unit text, shelf text, expiry text, batch text, show_price boolean default true,
      latitude numeric, longitude numeric, expiry_date date, shelf_label text, is_quarantined boolean default false, tracking_mode text default 'none',
      master_product_id uuid, rx_status text, price_source text, updated_at timestamptz);
    grant select, insert, update, delete on products to anon, authenticated;
    alter table products enable row level security;
    create policy "products insertable by owner or approved claimant" on products for insert to public
      with check ((owner_id = (select auth.uid())) or (business_id in (select business_id from business_claims where user_id = (select auth.uid()) and status = 'approved')));
    create policy "products of own business" on products for all to authenticated
      using ((business_id in (select current_business_ids())) or is_platform_admin())
      with check ((business_id in (select current_business_ids())) or is_platform_admin());
    create policy "products updatable by owner or approved claimant" on products for update to public
      using ((owner_id = (select auth.uid())) or (business_id in (select business_id from business_claims where user_id = (select auth.uid()) and status = 'approved')))
      with check ((owner_id = (select auth.uid())) or (business_id in (select business_id from business_claims where user_id = (select auth.uid()) and status = 'approved')));
    create policy "public can view listed products" on products for select to public
      using ((list_on_carefind = true) and (((not is_rx_restricted(rx_status)) and (not is_carefind_unpriced(rx_status, price)))
        or (owner_id = (select auth.uid())) or (business_id in (select bc.business_id from business_claims bc where bc.user_id = (select auth.uid()) and bc.status = 'approved'))));


    insert into businesses (id, name, email) values ('${BIZ}', 'Ada Pharmacy', '${USERS.owner}'), ('${RIVAL}', 'Rival', '${USERS.rival}');
    insert into staff (business_id, full_name, email, role) values ('${BIZ}', 'Mo Manager', '${USERS.manager}', 'Manager'), ('${BIZ}', 'Chi Cashier', '${USERS.cashier}', 'Cashier');
    insert into products (id, business_id, name, price, cost_price) values
      ('${P1}', '${BIZ}', 'Amoxil 500mg', 1500, 800), ('${P2}', '${BIZ}', 'Zinc 20mg', 100, 50), ('${P3}', '${BIZ}', 'Consultation', 2000, null);

    -- sales: the live columns this needs; members of the business may write their sales.
    create table sales (id uuid primary key default gen_random_uuid(), business_id uuid, txn_no text, client_name text, items jsonb,
      subtotal numeric, discount numeric, total numeric, payment_method text, amount_paid numeric, balance numeric, is_credit boolean,
      is_on_hold boolean default false, created_at timestamp without time zone default now(), status text, refunded_amount numeric default 0, deleted_at timestamptz);
    grant select, insert, update on sales to authenticated;
    alter table sales enable row level security;
    create policy "sales of own business" on sales for all to authenticated
      using (business_id in (select current_business_ids())) with check (business_id in (select current_business_ids()));
  `)
  await db.exec(COST_ACCESS)
  // A sale made before the migration: the owner's line carries cost_price 700 (Amoxil cost 700 then); the cashier's
  // Zinc line has none; the consultation has no cost anywhere.
  await db.query('insert into sales (id, business_id, items, total, created_at) values ($1, $2, $3::jsonb, 3500, $4)', [S_OLD, BIZ,
    itemsJson([{ id: P1, name: 'Amoxil 500mg', qty: 1, price: 1500, cost_price: 700 }, { id: P2, name: 'Zinc 20mg', qty: 10, price: 100 }, { id: P3, name: 'Consultation', qty: 1, price: 1000 }]), '2026-11-20 10:00'])
  // Lines whose cost is not a number must not stop the backfill (live lines carry whatever the browser sent).
  await db.query('insert into sales (business_id, items, total, created_at) values ($1, $2::jsonb, 100, $3)', [BIZ,
    itemsJson([{ id: P2, qty: 1, price: 100, cost_price: '' }, { id: P1, qty: 1, price: 100, cost_price: 'n/a' }, { id: P1, qty: 1, price: 100, cost_price: null }]), '2026-11-21 10:00'])
  await db.exec(MIGRATION)
})

describe('carehub_20270226 sale costs', () => {
  it('a line cost that is not a number is ignored, and today\'s cost used as an estimate', async () => {
    const id = (await db.query(`select id from sales where created_at = '2026-11-21 10:00'`)).rows[0].id
    expect(await costsOf(id)).toEqual({ line_costs: { [P1]: 800, [P2]: 50 }, estimated_ids: expect.arrayContaining([P1, P2]) })
  })

  it('backfills a sale from its own line cost, else the current cost (marked estimated); no cost is left out', async () => {
    expect(await costsOf(S_OLD)).toEqual({ line_costs: { [P1]: 700, [P2]: 50 }, estimated_ids: [P2] })
  })

  it('records the cost when a cashier sells, although the cashier cannot see costs', async () => {
    await db.exec('begin')
    await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: uid('cashier'), email: USERS.cashier, role: 'authenticated' })])
    await db.exec('set local role authenticated')
    const r = await db.query('insert into sales (business_id, items, total) values ($1, $2::jsonb, 1700) returning id', [BIZ, itemsJson([{ id: P1, qty: 1, price: 1500 }, { id: P2, qty: 2, price: 100 }])])
    await db.exec('reset role')
    const c = await costsOf(r.rows[0].id)
    await db.exec('rollback')
    expect(c).toEqual({ line_costs: { [P1]: 800, [P2]: 50 }, estimated_ids: [] })
  })

  it('an edit keeps the costs recorded at the sale and records products it adds at their cost now', async () => {
    await db.exec('begin')
    const r = await db.query('insert into sales (business_id, items, total) values ($1, $2::jsonb, 1500) returning id', [BIZ, JSON.stringify([{ id: P1, qty: 1, price: 1500 }])])
    const id = r.rows[0].id
    await db.query(`update products set cost_price = 900 where id = $1`, [P1])
    await db.query(`update products set cost_price = 60 where id = $1`, [P2])
    await db.query('update sales set items = $2::jsonb where id = $1', [id, JSON.stringify([{ id: P1, qty: 2, price: 1500 }, { id: P2, qty: 1, price: 100 }])])
    const c = await costsOf(id)
    await db.exec('rollback')
    expect(c.line_costs).toEqual({ [P1]: 800, [P2]: 60 })
  })

  it('an update that does not touch items leaves the record alone', async () => {
    await db.exec('begin')
    const before = (await db.query('select stamped_at from sale_costs where sale_id = $1', [S_OLD])).rows[0].stamped_at
    await db.query(`update sales set status = 'x' where id = $1`, [S_OLD])
    const after = (await db.query('select stamped_at from sale_costs where sale_id = $1', [S_OLD])).rows[0].stamped_at
    await db.exec('rollback')
    expect(after).toEqual(before)
  })

  it('never blocks a sale: when the cost cannot be recorded the sale is still written', async () => {
    await db.exec('begin')
    await db.exec('alter table sale_costs add constraint refuse_everything check (false) not valid')
    const r = await db.query('insert into sales (business_id, items, total) values ($1, $2::jsonb, 1500) returning id', [BIZ, JSON.stringify([{ id: P1, qty: 1, price: 1500 }])])
    const sale = (await db.query('select count(*)::int n from sales where id = $1', [r.rows[0].id])).rows[0].n
    const cost = (await db.query('select count(*)::int n from sale_costs where sale_id = $1', [r.rows[0].id])).rows[0].n
    await db.exec('rollback')
    expect(sale).toBe(1)
    expect(cost).toBe(0)
  })

  it('malformed items record nothing and still save', async () => {
    await db.exec('begin')
    const r = await db.query(`insert into sales (business_id, items, total) values ($1, '"not json"'::jsonb, 0) returning id`, [BIZ])
    const c = await costsOf(r.rows[0].id)
    await db.exec('rollback')
    expect(c.line_costs).toEqual({})
  })

  it('read by those who may see cost prices only', async () => {
    expect((await as('owner', 'select sale_id from sale_costs')).rows).toHaveLength(2)
    expect((await as('manager', 'select sale_id from sale_costs')).rows).toHaveLength(2)
    expect((await as('cashier', 'select sale_id from sale_costs')).rows).toEqual([])
    expect((await as('rival', 'select sale_id from sale_costs')).rows).toEqual([])
    expect((await as(null, 'select sale_id from sale_costs')).code).toBe('42501')
  })

  it('written by the trigger only', async () => {
    expect((await as('owner', `update sale_costs set line_costs = '{}' where sale_id = $1`, [S_OLD])).code).toBe('42501')
    expect((await as('owner', `delete from sale_costs where sale_id = $1`, [S_OLD])).code).toBe('42501')
    expect((await as('owner', `insert into sale_costs (sale_id, business_id) values ($1, $2)`, [S_OLD, BIZ])).code).toBe('42501')
  })

  it('can be applied again (the backfill keeps what is recorded)', async () => {
    await db.exec(MIGRATION)
    expect(await costsOf(S_OLD)).toEqual({ line_costs: { [P1]: 700, [P2]: 50 }, estimated_ids: [P2] })
  })
})
