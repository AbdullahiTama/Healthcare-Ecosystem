// @vitest-environment node
// carefind_20270322_public_business_listing on PGlite. CODE_AUDIT A154, ADR-Business-Private-Fields option B.
//
// What it proves (the step 4 part runs supabase/pending/carefind_a154_step4_limit_public_business_rows_to_anon.sql): the public listing view shows exactly the rows the public policy shows (active, listed, not deleted)
// and no private column; anon and signed-in callers can read it; both search functions now read businesses through it;
// and once the public row policy is limited to anon (option B, step 4), a signed-in stranger can no longer read any
// business's private fields while listings, both searches and the owner's own rows keep working.
// PostgREST embeds through the view were checked separately against a real PostgREST (see the ADR).
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { repoFile } from './catalogueDb.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATION = repoFile('supabase/migrations/carefind_20270322_public_business_listing.sql')
const PRIVATE = ['owner', 'email', 'plan', 'plan_expires_at', 'referring_agent_id', 'referral_code_used', 'consultation_medium_link']
const id = (n) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`

let db
// Runs `sql` as `role`, with the JWT email a Supabase request would carry.
async function as(role, sql, { email = null, params = [] } = {}) {
  await db.exec(`set role ${role}`)
  await db.query("select set_config('request.jwt.claims', $1, false)", [email ? JSON.stringify({ email }) : ''])
  try { return (await db.query(sql, params)).rows } finally { await db.exec('reset role') }
}
const names = (rows) => rows.map((r) => r.name).sort()

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.email() returns text language sql stable as $$
      select nullif(current_setting('request.jwt.claims', true), '')::json->>'email' $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    create function valid_coordinates(p_lat double precision, p_lng double precision) returns boolean language sql immutable as $$
      select p_lat is not null and p_lng is not null and p_lat between -90 and 90 and p_lng between -180 and 180 and not (p_lat = 0 and p_lng = 0) $$;
    create table businesses (id uuid primary key, name text, business_type text, address text, city text, state text,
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
    create policy "own business row" on businesses for all to authenticated using (lower(email) = lower(auth.email()));
    grant select on businesses to authenticated;
    grant select (id, name, business_type, city, state, latitude, longitude, lat, lng, booking_enabled, status, visible_on_carefind) on businesses to anon;
    create table products (id uuid primary key, business_id uuid references businesses(id), name text, generic_name text,
      category text, sale_type text, stock int, latitude float8, longitude float8, created_at timestamptz default now());
    create view carefind_products as select * from products;
    grant select on carefind_products to anon, authenticated;
    insert into businesses (id, name, business_type, city, state, status, visible_on_carefind, deleted_at, latitude, longitude, email, owner, plan) values
      ('${id(1)}', 'Yaba Pharmacy', 'pharmacy', 'Yaba', 'Lagos', 'active', true, null, 6.5100, 3.3720, 'owner@x.test', 'Ada Obi', 'pro'),
      ('${id(2)}', 'Hidden Clinic', 'clinic', 'Yaba', 'Lagos', 'active', false, null, 6.5200, 3.3800, 'owner@x.test', 'Ada Obi', 'free'),
      ('${id(3)}', 'Ikeja Hospital', 'hospital', 'Ikeja', 'Lagos', 'active', true, null, 6.6018, 3.3515, 'other@x.test', 'Bola Ade', 'pro'),
      ('${id(4)}', 'Suspended Pharmacy', 'pharmacy', 'Yaba', 'Lagos', 'suspended', true, null, 6.51, 3.37, 's@x.test', 'C', 'free'),
      ('${id(5)}', 'Deleted Pharmacy', 'pharmacy', 'Yaba', 'Lagos', 'active', true, now(), 6.51, 3.37, 'd@x.test', 'D', 'free');
    insert into products (id, business_id, name, stock) values
      ('${id(11)}', '${id(1)}', 'Amoxicillin', 5), ('${id(12)}', '${id(2)}', 'Hidden Stock', 5), ('${id(13)}', '${id(3)}', 'Amoxil', 5);
  `)
  // The functions as they stand before this migration (only their reads of businesses matter here).
  await db.exec(repoFile('supabase/migrations/carefind_20270320_facility_search.sql'))
  await db.exec(MIGRATION)
})

describe('carefind_businesses: the public listing', () => {
  it('holds exactly the active, listed, not deleted businesses', async () => {
    expect(names(await as('anon', 'select name from carefind_businesses'))).toEqual(['Ikeja Hospital', 'Yaba Pharmacy'])
    expect(names(await as('authenticated', 'select name from carefind_businesses', { email: 'patient@x.test' }))).toEqual(['Ikeja Hospital', 'Yaba Pharmacy'])
  })

  it('has no private column', async () => {
    const { rows } = await db.query("select column_name from information_schema.columns where table_name = 'carefind_businesses'")
    const cols = rows.map((r) => r.column_name)
    for (const c of PRIVATE) expect(cols).not.toContain(c)
    expect(cols).toEqual(expect.arrayContaining(['id', 'name', 'business_type', 'city', 'state', 'phone', 'latitude', 'longitude', 'booking_enabled', 'show_prices']))
  })

  it('a caller filter cannot reach rows the view leaves out', async () => {
    const rows = await as('anon', "select name from carefind_businesses where name in ('Hidden Clinic', 'Suspended Pharmacy', 'Deleted Pharmacy')")
    expect(rows).toEqual([])
  })
})

describe('searches read businesses through the view', () => {
  it('facility search', async () => {
    const rows = await as('anon', 'select id from search_carefind_businesses(null, null, null, false, 6.51, 3.372, 20, 0)')
    expect(rows.map((r) => r.id)).toEqual([id(1), id(3)])
  })

  it('product search still uses the business location', async () => {
    const rows = await as('anon', "select id, distance_m from search_carefind_products('amox', 6.51, 3.372, null, 20)")
    expect(rows[0].id).toBe(id(11))
    expect(rows[0].distance_m).toBeLessThan(50)
  })

  it('neither function reads public.businesses directly any more', async () => {
    const { rows } = await db.query("select proname, prosrc from pg_proc where proname in ('search_carefind_businesses', 'search_carefind_products')")
    expect(rows).toHaveLength(2)
    for (const r of rows) {
      expect(r.prosrc).toMatch(/public\.carefind_businesses/)
      expect(r.prosrc).not.toMatch(/public\.businesses\b/)
    }
  })
})

describe('after the public row policy is limited to anon (option B, step 4)', () => {
  beforeAll(async () => {
    // The real pending file, not an imitation of it.
    await db.exec(repoFile('supabase/pending/carefind_a154_step4_limit_public_business_rows_to_anon.sql'))
  })

  it('leaves the public policy on anon alone', async () => {
    const { rows } = await db.query(`select polroles::regrole[]::text as roles from pg_policy where polname = 'public can view active visible businesses'`)
    expect(rows).toEqual([{ roles: '{anon}' }])
  })

  it('a signed-in stranger reads no business row, so no private field', async () => {
    expect(await as('authenticated', 'select name, email, plan from businesses', { email: 'patient@x.test' })).toEqual([])
  })

  it('the owner still reads their own rows in full, hidden ones included', async () => {
    const rows = await as('authenticated', 'select name, email, plan from businesses order by name', { email: 'owner@x.test' })
    expect(rows).toEqual([
      { name: 'Hidden Clinic', email: 'owner@x.test', plan: 'free' },
      { name: 'Yaba Pharmacy', email: 'owner@x.test', plan: 'pro' },
    ])
  })

  it('listings and both searches keep working for signed-in callers', async () => {
    const opts = { email: 'patient@x.test' }
    expect(names(await as('authenticated', 'select name from carefind_businesses', opts))).toEqual(['Ikeja Hospital', 'Yaba Pharmacy'])
    expect(await as('authenticated', 'select id from search_carefind_businesses(null, null, null, false, null, null, 20, 0)', opts)).toHaveLength(2)
    const products = await as('authenticated', "select id, distance_m from search_carefind_products('amox', 6.51, 3.372, null, 20)", opts)
    expect(products[0]).toMatchObject({ id: id(11) })
    expect(products[0].distance_m).toBeLessThan(50)
  })

  it('anonymous visitors are unchanged (the table policy does not check deleted_at; the view does)', async () => {
    expect(names(await as('anon', 'select name from businesses'))).toEqual(['Deleted Pharmacy', 'Ikeja Hospital', 'Yaba Pharmacy'])
  })
})

describe('the step 4 file refuses to run out of order', () => {
  it('fails, changing nothing, while the listing view is missing', async () => {
    const bare = new PGlite()
    await bare.exec(`
      create role anon nologin; create role authenticated nologin;
      create table businesses (id int primary key, status text, visible_on_carefind boolean);
      alter table businesses enable row level security;
      create policy "public can view active visible businesses" on businesses for select using (status = 'active' and visible_on_carefind = true);
    `)
    await expect(bare.exec(repoFile('supabase/pending/carefind_a154_step4_limit_public_business_rows_to_anon.sql'))).rejects.toThrow(/apply carefind_20270322 first/)
    const { rows } = await bare.query(`select polroles::regrole[]::text as roles from pg_policy where polname = 'public can view active visible businesses'`)
    expect(rows).toEqual([{ roles: '{-}' }]) // PUBLIC (oid 0) prints as -
  })
})
