// @vitest-environment node
// carehub_20270227_sale_lines_without_cost on PGlite (CODE_AUDIT A69): sale lines and new sale audit records are
// stored without cost_price; the cost when sold stays in sale_costs (carehub_20270226). Same live shapes as
// saleCosts.db.test.js, plus audit_log with its live append-only trigger.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const repoFile = (rel) => readFileSync(fileURLToPath(new URL('../../../../../' + rel, import.meta.url)), 'utf8')
const COST_ACCESS = repoFile('supabase/migrations/carehub_20270202_cost_price_access.sql')
const SALE_COSTS = repoFile('supabase/migrations/carehub_20270226_sale_costs.sql')
const MIGRATION = repoFile('supabase/migrations/carehub_20270227_sale_lines_without_cost.sql')

const BIZ = 'a0000000-0000-4000-8000-000000000001'
const RIVAL = 'b0000000-0000-4000-8000-000000000001'
const P1 = 'c0000000-0000-4000-8000-000000000001'   // cost 800
const P2 = 'c0000000-0000-4000-8000-000000000002'   // cost 50
const P3 = 'c0000000-0000-4000-8000-000000000003'   // no cost
const S_OLD = 'e0000000-0000-4000-8000-000000000001'
const S_ARR = 'e0000000-0000-4000-8000-000000000002'
const S_STR2 = 'e0000000-0000-4000-8000-000000000003'
let costsBefore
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
  await db.exec(SALE_COSTS)
  await db.exec(`
    create table audit_log (id uuid primary key default gen_random_uuid(), actor_id uuid, actor_type text, branch_id uuid, action text,
      target_type text, target_id uuid, metadata jsonb default '{}', created_at timestamptz default now());
    create function audit_log_append_only() returns trigger language plpgsql as $f$ begin raise exception 'audit_log is append-only' using errcode = '42501'; end $f$;
    create trigger audit_log_append_only before update or delete on audit_log for each row execute function audit_log_append_only();
    insert into audit_log (action, target_type, target_id, metadata) values
      ('sale.edited', 'sale', '${S_OLD}', '{"before": {"items": [{"id": "x", "cost_price": 700}]}}');
  `)
  // Stored before the migration: an array row and a string-of-a-string row, both with costs.
  await db.query('insert into sales (id, business_id, items, total, created_at) values ($1, $2, $3::jsonb, 100, $4)', [S_ARR, BIZ,
    JSON.stringify([{ id: P2, qty: 2, price: 100, cost_price: 50, name: 'Zinc 20mg' }]), '2026-11-22 10:00'])
  await db.query('insert into sales (id, business_id, items, total, created_at) values ($1, $2, $3::jsonb, 100, $4)', [S_STR2, BIZ,
    JSON.stringify(JSON.stringify(JSON.stringify([{ id: P2, qty: 1, price: 100, cost_price: 50 }]))), '2026-11-23 10:00'])
  costsBefore = (await db.query('select sale_id, line_costs, estimated_ids, stamped_at from sale_costs order by sale_id')).rows
  await db.exec(MIGRATION)
})


const linesOf = async (id) => (await db.query('select items, jsonb_typeof(items) t from sales where id = $1', [id])).rows[0]
const parse = (v) => { let x = v; for (let i = 0; i < 3 && typeof x === 'string'; i++) x = JSON.parse(x); return x }

describe('carehub_20270227 sale lines without cost', () => {
  it('cleans stored sales and keeps each in the form it was stored, with every other field', async () => {
    const old = await linesOf(S_OLD)
    expect(old.t).toBe('string')
    expect(parse(old.items)).toEqual([{ id: P1, name: 'Amoxil 500mg', qty: 1, price: 1500 }, { id: P2, name: 'Zinc 20mg', qty: 10, price: 100 }, { id: P3, name: 'Consultation', qty: 1, price: 1000 }])
    const arr = await linesOf(S_ARR)
    expect(arr.t).toBe('array')
    expect(arr.items).toEqual([{ id: P2, qty: 2, price: 100, name: 'Zinc 20mg' }])
    const str2 = await linesOf(S_STR2)
    expect(str2.t).toBe('string')
    expect(typeof parse(str2.items)).toBe('object')
    // Still a string holding a string, as it was stored.
    expect(typeof JSON.parse(str2.items)).toBe('string')
    expect(JSON.stringify(str2.items)).not.toContain('cost_price')
  })

  it('changes no cost record: sale_costs still holds the cost when sold', async () => {
    const after = (await db.query('select sale_id, line_costs, estimated_ids, stamped_at from sale_costs order by sale_id')).rows
    expect(after).toEqual(costsBefore)
    expect(after.find((r) => r.sale_id === S_OLD).line_costs).toEqual({ [P1]: 700, [P2]: 50 })
  })

  it('a new sale sent with cost_price is stored without it, and still costed', async () => {
    await db.exec('begin')
    await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: uid('owner'), email: USERS.owner, role: 'authenticated' })])
    await db.exec('set local role authenticated')
    const r = await db.query('insert into sales (business_id, items, total) values ($1, $2::jsonb, 1500) returning id, items', [BIZ, itemsJson([{ id: P1, qty: 1, price: 1500, cost_price: 800 }])])
    await db.exec('reset role')
    const c = await costsOf(r.rows[0].id)
    await db.exec('rollback')
    expect(JSON.stringify(r.rows[0].items)).not.toContain('cost_price')
    expect(parse(r.rows[0].items)).toEqual([{ id: P1, qty: 1, price: 1500 }])
    expect(c.line_costs).toEqual({ [P1]: 800 })
  })

  it('an edit that adds a product still costs it; one that adds none writes nothing to sale_costs', async () => {
    await db.exec('begin')
    const before = (await db.query('select stamped_at from sale_costs where sale_id = $1', [S_OLD])).rows[0].stamped_at
    await db.query('update sales set items = $2::jsonb where id = $1', [S_OLD, itemsJson([{ id: P1, qty: 3, price: 1500, cost_price: 1 }])])
    const same = (await db.query('select stamped_at, line_costs from sale_costs where sale_id = $1', [S_OLD])).rows[0]
    const r = await db.query('insert into sales (business_id, items, total) values ($1, $2::jsonb, 1500) returning id', [BIZ, JSON.stringify([{ id: P1, qty: 1, price: 1500 }])])
    await db.query('update sales set items = $2::jsonb where id = $1', [r.rows[0].id, JSON.stringify([{ id: P1, qty: 1, price: 1500 }, { id: P2, qty: 1, price: 100 }])])
    const added = await costsOf(r.rows[0].id)
    const edited = await linesOf(S_OLD)
    await db.exec('rollback')
    expect(same.stamped_at).toEqual(before)
    expect(same.line_costs).toEqual({ [P1]: 700, [P2]: 50 })
    expect(JSON.stringify(edited.items)).not.toContain('cost_price')
    expect(added.line_costs).toEqual({ [P1]: 800, [P2]: 50 })
  })

  it('a sale audit record is written without cost_price; other audit records and existing rows are left alone', async () => {
    await db.exec('begin')
    await db.query(`insert into audit_log (action, target_type, target_id, metadata) values ('sale.edited', 'sale', $1, $2::jsonb)`, [S_ARR,
      JSON.stringify({ before: { items: [{ id: P2, cost_price: 50, qty: 1 }] }, after: { items: [{ id: P2, cost_price: 50, qty: 2 }] }, total: 200 })])
    await db.query(`insert into audit_log (action, target_type, metadata) values ('product.updated', 'product', '{"cost_price": 9}')`)
    const rows = (await db.query(`select action, metadata from audit_log order by created_at, action`)).rows
    await db.exec('rollback')
    const sale = rows.find((r) => r.action === 'sale.edited' && r.metadata.after)
    expect(sale.metadata).toEqual({ before: { items: [{ id: P2, qty: 1 }] }, after: { items: [{ id: P2, qty: 2 }] }, total: 200 })
    expect(rows.find((r) => r.action === 'product.updated').metadata).toEqual({ cost_price: 9 })
    // Append-only: the earlier row is not rewritten.
    expect(rows.find((r) => r.action === 'sale.edited' && r.metadata.before?.items?.[0]?.id === 'x').metadata.before.items[0].cost_price).toBe(700)
  })

  it('jsonb_without_key removes the key at any depth and nothing else', async () => {
    const r = await db.query(`select jsonb_without_key('{"a": 1, "cost_price": 2, "b": [{"cost_price": 3, "c": [{"cost_price": 4, "d": 5}]}, 6]}'::jsonb, 'cost_price') v`)
    expect(r.rows[0].v).toEqual({ a: 1, b: [{ c: [{ d: 5 }] }, 6] })
  })

  it('unreadable items are kept as they were', async () => {
    const r = await db.query(`select sale_lines_without_cost('"not json"'::jsonb) v, sale_lines_without_cost(null) n`)
    expect(r.rows[0]).toEqual({ v: 'not json', n: null })
  })

  it('can be applied again', async () => {
    await db.exec(MIGRATION)
    expect(JSON.stringify((await linesOf(S_OLD)).items)).not.toContain('cost_price')
  })

  it('refuses to finish if a sale still carries a cost (the end-state check)', async () => {
    await db.exec('begin')
    await db.exec('alter table sales disable trigger sales_strip_line_costs')
    await db.query('insert into sales (business_id, items, total) values ($1, $2::jsonb, 1) ', [BIZ, JSON.stringify([{ id: P1, cost_price: 1 }])])
    const sql = MIGRATION.replace(/\nBEGIN;\n/, '\n').replace(/\nCOMMIT;\s*$/, '\n').replace(/UPDATE public\.sales SET items[\s\S]*?;\n/, '')
      .replace(/DROP TRIGGER IF EXISTS sales_strip_line_costs[\s\S]*?EXECUTE FUNCTION public\.sales_strip_line_costs\(\);\n/, '')
    let err
    try { await db.exec(sql) } catch (e) { err = e.message }
    await db.exec('rollback').catch(() => {})
    expect(err).toMatch(/still carry cost_price/)
  })
})
