// @vitest-environment node
// carehub_20270221_stock_count_prices on PGlite, applied over carehub_20270129_stock_count_expiry (whose body matched
// the live function on 2026-12-01), with the live stock ledger (docs/architecture/stock-ledger-live-snapshot.sql), the
// live current_business_ids() / is_platform_admin() / is_business_owner() and can_view_cost_price
// (carehub_20270202_cost_price_access).
// A stock count can now correct a product's selling and cost prices, in the same transaction as its quantity and
// expiry, for people allowed to edit prices (cost also needs "See cost prices"). The history keeps the selling price
// before and after, and only a flag for the cost.
// Also (CODE_AUDIT A147 follow-up): a line counted and found right is saved with no stock movement, and confirms the
// product's stock date for CareFind through the real freshness trigger (carefind_20270319, up to its view).
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const repoFile = (rel) => readFileSync(fileURLToPath(new URL('../../../../../' + rel, import.meta.url)), 'utf8')
const LEDGER_LIVE = repoFile('docs/architecture/stock-ledger-live-snapshot.sql')
const LOCK = repoFile('supabase/migrations/carehub_20261227_lock_stock_count_history.sql')
const EXPIRY = repoFile('supabase/migrations/carehub_20270129_stock_count_expiry.sql')
const COSTS = repoFile('supabase/migrations/carehub_20270202_cost_price_access.sql')
const MIGRATION = repoFile('supabase/migrations/carehub_20270221_stock_count_prices.sql')
// The freshness table, its rule and both triggers; the carefind_products view after them needs CareFind-only columns.
const FRESHNESS_SQL = repoFile('supabase/migrations/carefind_20270319_stock_freshness.sql')
const FRESHNESS = FRESHNESS_SQL.slice(0, FRESHNESS_SQL.indexOf('-- The live definition')) + 'commit;'

const BIZ = 'a0000000-0000-4000-8000-000000000001'
const OTHER = 'b0000000-0000-4000-8000-000000000001'
const OWNER = 'owner@pharm.ng', CASHIER = 'cashier@pharm.ng', PRICER = 'pricer@pharm.ng', PRICER_NO_COST = 'pricer2@pharm.ng'
const MANAGER = 'manager@pharm.ng', STRANGER = 'owner@other.ng'
const UID = {
  [OWNER]: '10000000-0000-4000-8000-000000000001', [CASHIER]: '10000000-0000-4000-8000-000000000002',
  [PRICER]: '10000000-0000-4000-8000-000000000003', [PRICER_NO_COST]: '10000000-0000-4000-8000-000000000004',
  [MANAGER]: '10000000-0000-4000-8000-000000000005', [STRANGER]: '10000000-0000-4000-8000-000000000006',
}
const P = { amox: 'c0000000-0000-4000-8000-000000000001', para: 'c0000000-0000-4000-8000-000000000002', svc: 'c0000000-0000-4000-8000-000000000003',
  theirs: 'c0000000-0000-4000-8000-000000000009' }

let db
async function scenario(email, sql, checks = []) {
  await db.exec('begin')
  try {
    await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: UID[email], email, role: 'authenticated' })])
    await db.exec('set local role authenticated')
    const out = (await db.query(sql)).rows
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
const save = (items, { prices = true, key = null, biz = BIZ } = {}) =>
  `select save_stock_validation_session('${biz}', null, 'screen', ${items.length}, ${items.length}, '${JSON.stringify(items)}'::jsonb, ${key ? `'${key}'` : 'null'}${prices ? ', p_apply_prices => true' : ''}) id`
// Positional, seven arguments: how the app deployed before this migration calls it.
const saveOld = (items) =>
  `select save_stock_validation_session(p_business_id => '${BIZ}', p_user_id => null, p_user_name => 'screen', p_products_checked => 1, p_products_adjusted => 1, p_items => '${JSON.stringify(items)}'::jsonb, p_request_key => null) id`
const line = (product, extra = {}) => ({ product_id: product, product_name: 'Line', previous_stock: 10, adjustment_qty: 0, adjustment_direction: '+', unit_price: 100, ...extra })
const product = (id) => `select stock, price::text, cost_price::text from products where id = '${id}'`
const lines = `select product_id, previous_price::text prev_price, new_price::text new_price, cost_price_changed from stock_validation_items order by product_id`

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
    create table products (id uuid primary key default gen_random_uuid(), business_id uuid references businesses(id), name text not null, category text,
      price numeric default 0, cost_price numeric default 0, stock integer default 0, tracking_mode text not null default 'none', expiry_date date);
    create table stock_batches (id uuid primary key default gen_random_uuid(), business_id uuid, product_id uuid, product_name text not null default '',
      batch_number text, quantity integer not null default 0, expiry_date date, status text not null default 'available', created_at timestamptz default now());
    create table stock_movements (id uuid primary key default gen_random_uuid(), business_id uuid, batch_id uuid, from_location_id uuid, to_location_id uuid, movement_type text,
      quantity integer, reason text, moved_by text, created_at timestamptz default now(), product_id uuid, source_type text, source_id text, source_line_id text,
      idempotency_key text, actor_id uuid, qty_before integer, qty_after integer,
      constraint stock_movements_type_check check (movement_type in ('opening','purchase_receipt','sale','sale_reversal','return_restock','return_writeoff','adjustment','write_off','transfer','tracking_change','correction')));
    create table stock_validation_sessions (id uuid primary key default gen_random_uuid(), business_id uuid not null, user_id uuid, user_name text not null,
      products_checked integer not null default 0, products_adjusted integer not null default 0, status text not null default 'completed',
      created_at timestamptz not null default now(), request_key text);
    create unique index stock_validation_sessions_request_key_uniq on stock_validation_sessions (business_id, request_key) where request_key is not null;
    create table stock_validation_items (id uuid primary key default gen_random_uuid(), session_id uuid not null references stock_validation_sessions(id),
      product_id uuid not null references products(id) on delete cascade, product_name text not null, shelf_label text, previous_stock integer not null default 0,
      adjustment_qty integer not null default 0, adjustment_direction text not null, new_stock integer not null default 0, reason text,
      unit_price numeric not null default 0, created_at timestamptz not null default now());
    do $$ declare t text; begin foreach t in array array['businesses','staff','roles','products','stock_batches','stock_movements','stock_validation_sessions','stock_validation_items'] loop
      execute format('alter table %I enable row level security', t);
      execute format('grant select, insert, update, delete on %I to authenticated', t);
      execute format('grant all on %I to service_role', t);
    end loop; end $$;
    create policy "products of own business" on products for all to authenticated using ((business_id in (select current_business_ids())) or is_platform_admin());

    insert into businesses (id, name, email) values ('${BIZ}', 'Pharm', '${OWNER}'), ('${OTHER}', 'Other', '${STRANGER}');
    insert into staff (business_id, full_name, email, role) values
      ('${BIZ}', 'Bisi Cashier', '${CASHIER}', 'Cashier'),
      ('${BIZ}', 'Pat Pricer', '${PRICER}', 'Senior Pharmacist'),
      ('${BIZ}', 'Ade Pricer', '${PRICER_NO_COST}', 'Price Clerk'),
      ('${BIZ}', 'Mo Manager', '${MANAGER}', 'Manager');
    insert into roles (business_id, name, permissions) values
      ('${BIZ}', 'Senior Pharmacist', '{"canEditPrice": true, "canViewCostPrice": true}'),
      ('${BIZ}', 'Price Clerk', '{"canEditPrice": true, "canViewCostPrice": false}');
    insert into products (id, business_id, name, category, price, cost_price, stock, expiry_date) values
      ('${P.amox}', '${BIZ}', 'Amoxil 500', 'Medicines', 1200, 800, 10, '2027-01-31'),
      ('${P.para}', '${BIZ}', 'Paracetamol', 'Medicines', 300, 150, 10, '2026-12-31'),
      ('${P.svc}', '${BIZ}', 'BP check', 'Services', 500, 0, 0, null),
      ('${P.theirs}', '${OTHER}', 'Theirs', 'Medicines', 100, 50, 10, '2027-01-01');
  `)
  await db.exec(LEDGER_LIVE)
  await db.exec(LOCK)
  await db.exec(EXPIRY)
  await db.exec(COSTS)
  await db.exec(MIGRATION)
  await db.exec(FRESHNESS)
})

describe('a line counted and found right confirms the stock date (CareFind stock check prompt)', () => {
  it('saves the line with no stock movement and dates the product now; the stock is untouched', async () => {
    const r = await scenario(CASHIER, save([line(P.para)], { prices: false }), [
      product(P.para),
      `select adjustment_qty, previous_stock, new_stock from stock_validation_items`,
      `select count(*)::int n from stock_movements where product_id = '${P.para}'`,
      `select (stock_checked_at > now() - interval '1 minute') recent from product_stock_freshness where product_id = '${P.para}'`,
    ])
    expect(r.error).toBeUndefined()
    expect(r.seen[0]).toEqual([{ stock: 10, price: '300', cost_price: '150' }])
    expect(r.seen[1]).toEqual([{ adjustment_qty: 0, previous_stock: 10, new_stock: 10 }])
    expect(r.seen[2]).toEqual([{ n: 0 }])
    expect(r.seen[3]).toEqual([{ recent: true }])
  })

  it('cannot confirm another business\'s product', async () => {
    const r = await scenario(CASHIER, save([line(P.theirs)], { prices: false }))
    expect(r.error).toMatch(/PRODUCT_NOT_FOUND/)
  })
})

describe('stock count corrects selling and cost prices (carehub_20270221)', () => {
  it('the Owner corrects both prices, with the quantity, in one count; history keeps the selling price and a cost flag', async () => {
    const r = await scenario(OWNER, save([line(P.amox, { adjustment_qty: 2, new_price: 1350, new_cost_price: '850.50' })]), [product(P.amox), lines,
      `select column_name from information_schema.columns where table_name = 'stock_validation_items' and column_name like '%cost%'`])
    expect(r.error).toBeUndefined()
    expect(r.seen[0]).toEqual([{ stock: 12, price: '1350', cost_price: '850.50' }])
    expect(r.seen[1]).toEqual([{ product_id: P.amox, prev_price: '1200', new_price: '1350', cost_price_changed: true }])
    // No cost value is ever copied into the history (readable by every member).
    expect(r.seen[2]).toEqual([{ column_name: 'cost_price_changed' }])
  })

  it('a line whose only change is a price is a valid line', async () => {
    const r = await scenario(OWNER, save([line(P.para, { new_price: 350 })]), [product(P.para), lines])
    expect(r.error).toBeUndefined()
    expect(r.seen[0]).toEqual([{ stock: 10, price: '350', cost_price: '150' }])
    expect(r.seen[1][0]).toMatchObject({ prev_price: '300', new_price: '350', cost_price_changed: false })
  })

  it('a custom role with Edit prices and See cost prices can change both', async () => {
    const r = await scenario(PRICER, save([line(P.amox, { new_price: 1250, new_cost_price: 900 })]), [product(P.amox)])
    expect(r.error).toBeUndefined()
    expect(r.seen[0]).toEqual([{ stock: 10, price: '1250', cost_price: '900' }])
  })

  it('Edit prices without See cost prices: selling price yes, cost refused', async () => {
    const ok = await scenario(PRICER_NO_COST, save([line(P.amox, { new_price: 1250 })]), [product(P.amox)])
    expect(ok.error).toBeUndefined()
    expect(ok.seen[0][0].price).toBe('1250')
    const r = await scenario(PRICER_NO_COST, save([line(P.amox, { new_price: 1250, new_cost_price: 1 })]))
    expect(r.error).toBe('PRICE_FORBIDDEN: You are not allowed to see cost prices, so the cost price of Amoxil 500 cannot be changed in this count.')
  })

  it('a Cashier and the preset Manager (no Edit prices) are refused, and nothing of the count is saved', async () => {
    for (const who of [CASHIER, MANAGER]) {
      const r = await scenario(who, save([line(P.para, { adjustment_qty: 1 }), line(P.amox, { new_price: 1 })]))
      expect(r.error, who).toBe('PRICE_FORBIDDEN: You are not allowed to change prices, so the price of Amoxil 500 cannot be changed in this count. Ask the Owner for the "Edit prices" permission, or remove the price change.')
    }
    expect((await db.query(product(P.para))).rows).toEqual([{ stock: 10, price: '300', cost_price: '150' }])
    expect((await db.query('select count(*)::int n from stock_validation_sessions')).rows[0].n).toBe(0)
  })

  it('sending the current prices unchanged is not a change, so a Cashier is not refused', async () => {
    const r = await scenario(CASHIER, save([line(P.amox, { adjustment_qty: 1, new_price: 1200, new_cost_price: '800.00' })]), [product(P.amox), lines])
    expect(r.error).toBeUndefined()
    expect(r.seen[0]).toEqual([{ stock: 11, price: '1200', cost_price: '800' }])
    expect(r.seen[1][0]).toMatchObject({ prev_price: '1200', new_price: '1200', cost_price_changed: false })
  })

  it('without p_apply_prices price keys are ignored (the previous behaviour)', async () => {
    const r = await scenario(CASHIER, save([line(P.amox, { new_price: 1, new_cost_price: 1 })], { prices: false }), [product(P.amox)])
    expect(r.error).toBeUndefined()
    expect(r.seen[0]).toEqual([{ stock: 10, price: '1200', cost_price: '800' }])
  })

  it('the call the deployed app makes (seven named arguments) still works', async () => {
    const r = await scenario(OWNER, saveOld([line(P.para, { adjustment_qty: 3, new_expiry_date: '2027-06-30' })]), [
      `select stock, expiry_date::text from products where id = '${P.para}'`])
    expect(r.error).toBeUndefined()
    expect(r.seen[0]).toEqual([{ stock: 13, expiry_date: '2027-06-30' }])
    const n = (await db.query(`select count(*)::int n from pg_proc where proname = 'save_stock_validation_session'`)).rows[0].n
    expect(n).toBe(1)
  })

  it('a service can have its price corrected (no stock change)', async () => {
    const r = await scenario(OWNER, save([line(P.svc, { adjustment_qty: 5, new_price: 700 })]), [product(P.svc)])
    expect(r.error).toBeUndefined()
    expect(r.seen[0]).toEqual([{ stock: 0, price: '700', cost_price: '0' }])
  })

  it('refuses an amount that is not a valid price, and saves nothing', async () => {
    for (const bad of [-1, '12.345', 'abc', '1e5', 1000000001]) {
      const r = await scenario(OWNER, save([line(P.para, { adjustment_qty: 1 }), line(P.amox, { product_name: 'Amoxil 500', new_price: bad })]))
      expect(r.error, String(bad)).toBe('COUNT_INVALID: The selling price for Amoxil 500 is not a valid amount.')
    }
    const c = await scenario(OWNER, save([line(P.amox, { product_name: 'Amoxil 500', new_cost_price: -5 })]))
    expect(c.error).toBe('COUNT_INVALID: The cost price for Amoxil 500 is not a valid amount.')
    expect((await db.query(product(P.para))).rows).toEqual([{ stock: 10, price: '300', cost_price: '150' }])
  })

  it('a price of 0 is allowed (free item), and an empty value leaves the price as it is', async () => {
    const r = await scenario(OWNER, save([line(P.para, { new_price: 0, new_cost_price: '' })]), [product(P.para)])
    expect(r.error).toBeUndefined()
    expect(r.seen[0]).toEqual([{ stock: 10, price: '0', cost_price: '150' }])
  })

  it('cannot reach another business', async () => {
    const r = await scenario(OWNER, save([line(P.theirs, { product_name: 'Theirs', new_price: 1 })]))
    expect(r.error).toBe('PRODUCT_NOT_FOUND: Theirs is no longer in this inventory. Remove it from the count and save again.')
    const s = await scenario(STRANGER, save([line(P.amox, { new_price: 1 })]))
    expect(s.error).toBe('COUNT_FORBIDDEN: You can only save stock counts for your own business.')
    expect((await db.query(product(P.theirs))).rows).toEqual([{ stock: 10, price: '100', cost_price: '50' }])
  })

  it('a retried count (same request key) does not apply twice', async () => {
    await db.exec('begin')
    try {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: UID[OWNER], email: OWNER, role: 'authenticated' })])
      await db.exec('set local role authenticated')
      const items = [line(P.amox, { adjustment_qty: 1, new_price: 1400 })]
      const a = (await db.query(save(items, { key: 'k1' }))).rows[0].id
      const b = (await db.query(save(items, { key: 'k1' }))).rows[0].id
      await db.exec('reset role')
      expect(b).toBe(a)
      expect((await db.query(product(P.amox))).rows).toEqual([{ stock: 11, price: '1400', cost_price: '800' }])
    } finally { await db.exec('rollback') }
  })

  it('can_edit_prices follows the app rule; grants: authenticated only', async () => {
    const who = async (email) => (await scenario(email, `select can_edit_prices('${BIZ}') ok`)).out[0].ok
    expect(await who(OWNER)).toBe(true)
    expect(await who(PRICER)).toBe(true)
    expect(await who(PRICER_NO_COST)).toBe(true)
    expect(await who(CASHIER)).toBe(false)
    expect(await who(MANAGER)).toBe(false)
    expect(await who(STRANGER)).toBe(false)
    const priv = (await db.query(`select has_function_privilege('anon', 'can_edit_prices(uuid)', 'execute') a,
      has_function_privilege('anon', 'save_stock_validation_session(uuid, uuid, text, integer, integer, jsonb, text, boolean)', 'execute') b,
      has_function_privilege('authenticated', 'save_stock_validation_session(uuid, uuid, text, integer, integer, jsonb, text, boolean)', 'execute') c`)).rows[0]
    expect(priv).toEqual({ a: false, b: false, c: true })
  })

  it('history stays read-only for members', async () => {
    const w = await scenario(OWNER, `update stock_validation_items set new_price = 1 returning id`)
    expect(w.error).toMatch(/permission denied/)
  })
})
