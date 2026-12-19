// @vitest-environment node
// carefind_20270319_stock_freshness on PGlite, over the live shapes of products, businesses, stock_movements,
// stock_validation_items and the live carefind_products view (read 2026-12-19). CODE_AUDIT A147.
//
// What it proves: the backfill dates each product from its latest stock evidence (movements and validation checks),
// ignoring system bookkeeping; new stock writes move the date forward and never back; the table is closed to the
// public and readable only through the view's new column; a broken freshness write never blocks a stock write; the
// migration can be run twice.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { repoFile } from './catalogueDb.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATION = repoFile('supabase/migrations/carefind_20270319_stock_freshness.sql')

const BIZ = 'b0000000-0000-4000-8000-000000000001'
const P_SOLD = 'c0000000-0000-4000-8000-000000000001'      // sold 3 days ago
const P_CHECKED = 'c0000000-0000-4000-8000-000000000002'   // received 40 days ago, validated (no change) 2 days ago
const P_MERGED = 'c0000000-0000-4000-8000-000000000003'    // only a merge correction: no shelf evidence
const P_NONE = 'c0000000-0000-4000-8000-000000000004'      // no stock history

let db
const one = async (sql, params) => (await db.query(sql, params)).rows[0]
const checkedAt = async (id) => (await one('select stock_checked_at from carefind_products where id = $1', [id]))?.stock_checked_at ?? null
const daysAgo = (n) => `now() - interval '${n} days'`

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    create table businesses (id uuid primary key, name text, show_prices boolean);
    create table products (id uuid primary key, business_id uuid, owner_id uuid, name text, generic_name text, category text,
      emoji text, image_url text, description text, whatsapp text, sale_type text, price_unit text, min_purchase integer,
      seller_location text, latitude double precision, longitude double precision, stock integer, list_on_carefind boolean default true,
      created_at timestamp default now(), rx_status text, price numeric, updated_at timestamptz default now(), reorder_level integer);
    create table stock_movements (id uuid primary key default gen_random_uuid(), business_id uuid, product_id uuid, movement_type text,
      quantity integer, source_type text, created_at timestamptz default now());
    create table stock_validation_items (id uuid primary key default gen_random_uuid(), session_id uuid, product_id uuid,
      previous_stock integer, new_stock integer, created_at timestamptz default now());
    alter table stock_movements enable row level security;
    create policy any_insert on stock_movements for insert to authenticated with check (true);
    grant insert on stock_movements to authenticated;
    create function is_rx_restricted(text) returns boolean language sql immutable as $$ select coalesce($1, '') = 'prescription_only' $$;
    create function is_carefind_unpriced(text, numeric) returns boolean language sql immutable as $$ select false $$;
    create view carefind_products as select p.id, p.business_id, p.owner_id, p.name, p.generic_name, p.category, p.emoji,
      p.image_url, p.description, p.whatsapp, p.sale_type, p.price_unit, p.min_purchase, p.seller_location, p.latitude,
      p.longitude, p.stock, p.list_on_carefind, p.created_at, p.rx_status, is_rx_restricted(p.rx_status) as rx_restricted,
      case when (is_rx_restricted(p.rx_status) or (b.show_prices = false)) then null::numeric else p.price end as price,
      ((not is_rx_restricted(p.rx_status)) and (b.show_prices is distinct from false)) as show_price, p.updated_at, p.reorder_level
      from products p left join businesses b on b.id = p.business_id
      where ((p.list_on_carefind = true) and (not is_carefind_unpriced(p.rx_status, p.price)));
    grant select on carefind_products to anon, authenticated;
    insert into businesses values ('${BIZ}', 'Kano Pharmacy', true);
    insert into products (id, business_id, name, stock, price) values
      ('${P_SOLD}', '${BIZ}', 'Amoxicillin', 10, 500), ('${P_CHECKED}', '${BIZ}', 'Paracetamol', 30, 200),
      ('${P_MERGED}', '${BIZ}', 'Vitamin C', 5, 300), ('${P_NONE}', '${BIZ}', 'ORS', 8, 100);
    insert into stock_movements (business_id, product_id, movement_type, source_type, created_at) values
      ('${BIZ}', '${P_SOLD}', 'opening', 'product_created', ${daysAgo(90)}),
      ('${BIZ}', '${P_SOLD}', 'sale', 'sale', ${daysAgo(3)}),
      ('${BIZ}', '${P_CHECKED}', 'purchase_receipt', 'purchase', ${daysAgo(40)}),
      ('${BIZ}', '${P_MERGED}', 'correction', 'product_merge', ${daysAgo(1)});
    insert into stock_validation_items (product_id, previous_stock, new_stock, created_at) values ('${P_CHECKED}', 30, 30, ${daysAgo(2)});
  `)
  await db.exec(MIGRATION)
})

describe('A147 stock freshness', () => {
  it('backfills each product from its latest stock evidence, ignoring system bookkeeping', async () => {
    const age = async (id) => (await one(`select round(extract(epoch from now() - stock_checked_at) / 86400) d from carefind_products where id = $1`, [id])).d
    expect(Number(await age(P_SOLD))).toBe(3)
    expect(Number(await age(P_CHECKED))).toBe(2) // the validation check, not the 40-day-old receipt
    expect(await checkedAt(P_MERGED)).toBeNull()
    expect(await checkedAt(P_NONE)).toBeNull()
  })

  it('a new stock write moves the date forward; an older one never moves it back; excluded kinds are ignored', async () => {
    await db.exec(`insert into stock_movements (business_id, product_id, movement_type, source_type) values ('${BIZ}', '${P_NONE}', 'adjustment', 'stock_count')`)
    const fresh = await checkedAt(P_NONE)
    expect(fresh).not.toBeNull()
    await db.exec(`insert into stock_movements (business_id, product_id, movement_type, source_type, created_at) values ('${BIZ}', '${P_NONE}', 'sale', 'sale', ${daysAgo(10)})`)
    expect((await checkedAt(P_NONE)).getTime()).toBe(fresh.getTime())
    await db.exec(`insert into stock_movements (business_id, product_id, movement_type, source_type) values ('${BIZ}', '${P_MERGED}', 'write_off', 'product_deleted')`)
    expect(await checkedAt(P_MERGED)).toBeNull()
    await db.exec(`insert into stock_validation_items (product_id, previous_stock, new_stock) values ('${P_MERGED}', 5, 5)`)
    expect(await checkedAt(P_MERGED)).not.toBeNull()
  })

  it('the table is closed to the public; the public reads the date only through the view', async () => {
    expect((await one(`select relrowsecurity r from pg_class where oid = 'public.product_stock_freshness'::regclass`)).r).toBe(true)
    for (const role of ['anon', 'authenticated']) {
      expect((await one(`select has_table_privilege('${role}', 'public.product_stock_freshness', 'select') p`)).p).toBe(false)
      expect((await one(`select has_function_privilege('${role}', 'public.touch_product_stock_freshness()', 'execute') p`)).p).toBe(false)
    }
    await db.exec('set role anon')
    try {
      const row = await one(`select stock_checked_at from carefind_products where id = $1`, [P_SOLD])
      expect(row.stock_checked_at).not.toBeNull()
      await expect(db.query('select * from product_stock_freshness')).rejects.toThrow(/permission denied/)
    } finally {
      await db.exec('reset role')
    }
  })

  it('a signed-in stock write (as CareHub makes it) updates the date through the definer trigger', async () => {
    await db.exec(`delete from product_stock_freshness where product_id = '${P_SOLD}'`)
    await db.exec('set role authenticated')
    try {
      await db.exec(`insert into stock_movements (business_id, product_id, movement_type, source_type) values ('${BIZ}', '${P_SOLD}', 'sale', 'sale')`)
    } finally {
      await db.exec('reset role')
    }
    expect(await checkedAt(P_SOLD)).not.toBeNull()
  })

  it('a failing freshness write never blocks the stock write', async () => {
    await db.exec('alter table product_stock_freshness rename to product_stock_freshness_moved')
    try {
      await db.exec(`insert into stock_movements (business_id, product_id, movement_type, source_type) values ('${BIZ}', '${P_SOLD}', 'sale', 'sale')`)
      expect(Number((await one(`select count(*) c from stock_movements where product_id = '${P_SOLD}'`)).c)).toBeGreaterThan(2)
    } finally {
      await db.exec('alter table product_stock_freshness_moved rename to product_stock_freshness')
    }
  })

  it('runs twice without error and without moving any date back; the view keeps its columns in order', async () => {
    const before = (await db.query('select product_id, stock_checked_at from product_stock_freshness order by 1')).rows
    await db.exec(MIGRATION)
    const after = (await db.query('select product_id, stock_checked_at from product_stock_freshness order by 1')).rows
    for (const b of before) expect(after.find((a) => a.product_id === b.product_id).stock_checked_at.getTime()).toBeGreaterThanOrEqual(b.stock_checked_at.getTime())
    const cols = (await db.query(`select column_name from information_schema.columns where table_name = 'carefind_products' order by ordinal_position`)).rows.map((r) => r.column_name)
    expect(cols.slice(-3)).toEqual(['updated_at', 'reorder_level', 'stock_checked_at'])
    expect((await one(`select has_table_privilege('anon', 'public.carefind_products', 'select') p`)).p).toBe(true)
  })
})
