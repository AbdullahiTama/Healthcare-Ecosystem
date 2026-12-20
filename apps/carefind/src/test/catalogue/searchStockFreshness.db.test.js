// @vitest-environment node
// carefind_20270325_search_stock_freshness on PGlite (CODE_AUDIT A147 follow-up).
//
// What it proves: medicine search ranks, within the name-match group, confirmed in-stock listings (stock > 0 and
// checked in the last 7 days, or a listing with no business) before business listings whose stock is unknown,
// unconfirmed or stale, and out of stock last; distance still orders each tier; a name match still beats a
// category-only match; the result set, filters and grants are unchanged.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { repoFile } from './catalogueDb.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const LISTING = repoFile('supabase/migrations/carefind_20270322_public_business_listing.sql')
const MIGRATION = repoFile('supabase/migrations/carefind_20270325_search_stock_freshness.sql')
const bid = (n) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const pid = (n) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
// Business n sits n km north of the user.
const USER = [6.5, 3.35]

let db
async function search(q, role = 'anon') {
  await db.exec(`set role ${role}`)
  try {
    return (await db.query('select id, match_rank from search_carefind_products($1, $2, $3, null, 50)', [q, ...USER])).rows.map((r) => r.id)
  } finally { await db.exec('reset role') }
}

beforeAll(async () => {
  db = new PGlite()
  const biz = [1, 2, 3, 4, 5, 6].map((n) => `('${bid(n)}', 'Pharmacy ${n}', ${USER[0] + n / 111}, ${USER[1]})`).join(',')
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.email() returns text language sql stable as $$ select null::text $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    create function valid_coordinates(p_lat double precision, p_lng double precision) returns boolean language sql immutable as $$
      select p_lat is not null and p_lng is not null and p_lat between -90 and 90 and p_lng between -180 and 180 and not (p_lat = 0 and p_lng = 0) $$;
    create table businesses (id uuid primary key, name text, business_type text default 'pharmacy', address text, city text, state text,
      location_label text, phone text, whatsapp text, website text, hours jsonb, maps_link text, cover_url text, logo_url text,
      description text, latitude float8, longitude float8, lat float8, lng float8, booking_enabled boolean default false,
      booking_type text, booking_slots jsonb, consultation_medium text, online_consultation_fee numeric,
      physical_consultation_fee numeric, show_prices boolean, show_price_on_carefind boolean,
      shop_allow_pay_on_delivery boolean, status text default 'active', visible_on_carefind boolean default true,
      created_at timestamptz default now(), updated_at timestamptz, deleted_at timestamptz,
      owner text, email text, plan text, plan_expires_at timestamptz, referring_agent_id uuid, referral_code_used text,
      consultation_medium_link text);
    alter table businesses enable row level security;
    create policy "public can view active visible businesses" on businesses for select using (status = 'active' and visible_on_carefind = true);
    grant select on businesses to authenticated;
    grant select (id, name, business_type, city, state, latitude, longitude, lat, lng, booking_enabled, status, visible_on_carefind) on businesses to anon;
    create table products (id uuid primary key, business_id uuid references businesses(id), name text, generic_name text,
      category text, sale_type text, stock int, stock_checked_at timestamptz, latitude float8, longitude float8,
      created_at timestamptz default now());
    create view carefind_products as select * from products;
    grant select on carefind_products to anon, authenticated;
    insert into businesses (id, name, latitude, longitude) values ${biz};
    insert into products (id, business_id, name, category, stock, stock_checked_at, latitude, longitude) values
      ('${pid(1)}', '${bid(1)}', 'Amoxil 500mg', null, 0,    now() - interval '1 day',   null, null),  -- nearest, out of stock
      ('${pid(2)}', '${bid(2)}', 'Amoxil 500mg', null, 20,   null,                       null, null),  -- never confirmed
      ('${pid(3)}', '${bid(3)}', 'Amoxil 500mg', null, 20,   now() - interval '30 days', null, null),  -- stale
      ('${pid(4)}', '${bid(4)}', 'Amoxil 500mg', null, null, now() - interval '1 day',   null, null),  -- stock unknown
      ('${pid(5)}', '${bid(5)}', 'Amoxil 500mg', null, 20,   now() - interval '2 days',  null, null),  -- confirmed
      ('${pid(6)}', '${bid(6)}', 'Amoxil 500mg', null, 20,   now() - interval '6 days',  null, null),  -- confirmed, farthest
      ('${pid(7)}', null,        'Amoxil syrup', null, 4,    null, ${USER[0] + 5.5 / 111}, ${USER[1]}), -- personal listing
      ('${pid(8)}', '${bid(1)}', 'Augmentin',    'Amoxicillin combos', 50, now(), null, null);         -- category-only match
  `)
  await db.exec(LISTING)
})

describe('carefind_20270325 search stock freshness', () => {
  let before
  it('before: in stock or unknown by distance, out of stock after (the carefind_20270322 rule)', async () => {
    before = await search('amox')
    expect(before).toEqual([pid(2), pid(3), pid(4), pid(5), pid(7), pid(6), pid(1), pid(8)])
  })

  it('after: confirmed in stock (and the personal listing) first, then unconfirmed/stale/unknown, then out of stock', async () => {
    await db.exec(MIGRATION)
    const after = await search('amox')
    expect(after).toEqual([pid(5), pid(7), pid(6), pid(2), pid(3), pid(4), pid(1), pid(8)])
    expect([...after].sort()).toEqual([...before].sort())
  })

  it('a name match that is not confirmed still comes before a confirmed category-only match', async () => {
    const after = await search('amox', 'authenticated')
    expect(after.indexOf(pid(2))).toBeLessThan(after.indexOf(pid(8)))
  })

  it('seven days is the boundary: a figure checked 8 days ago drops to the unconfirmed tier', async () => {
    await db.exec(`update products set stock_checked_at = now() - interval '8 days' where id = '${pid(5)}'`)
    const after = await search('amox')
    expect(after.slice(0, 3)).toEqual([pid(7), pid(6), pid(2)])
    await db.exec(`update products set stock_checked_at = now() - interval '2 days' where id = '${pid(5)}'`)
  })

  it('keeps the grants: anon, authenticated and service_role may execute, PUBLIC may not', async () => {
    const { rows } = await db.query(`select r.rolname, has_function_privilege(r.rolname,
      'search_carefind_products(text, double precision, double precision, text, integer)', 'execute') as ok
      from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role') order by 1`)
    expect(rows.every((r) => r.ok)).toBe(true)
    const pub = await db.query(`select exists (select 1 from pg_proc p, aclexplode(p.proacl) a
      where p.proname = 'search_carefind_products' and a.grantee = 0) as public_exec`)
    expect(pub.rows[0].public_exec).toBe(false)
  })
})
