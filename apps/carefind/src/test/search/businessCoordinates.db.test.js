// @vitest-environment node
// carefind_20270209_business_coordinates on PGlite (Part C, item 12; docs/architecture/CareFind-Location-and-Distance.md).
// Checks: one valid business location kept in BOTH coordinate pairs (or none), the (0, 0) placeholder treated as no
// location, the backfill of the live shapes (placeholder-only, split pair), and search measuring a business product
// from its business's saved location rather than the product's own coordinates.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const read = (name) => readFileSync(fileURLToPath(new URL(`../../../../../supabase/migrations/${name}`, import.meta.url)), 'utf8')
const SEARCH_MIGRATION = read('carefind_20270207_nearby_product_search.sql')
const MIGRATION = read('carefind_20270209_business_coordinates.sql')

const USER = { lat: 6.5095, lng: 3.3711 } // Yaba, Lagos
const id = (n) => 'b0000000-0000-4000-8000-' + String(n).padStart(12, '0')
const pid = (n) => 'c0000000-0000-4000-8000-' + String(n).padStart(12, '0')

// Rows as they were BEFORE the migration: [n, lat, lng, latitude, longitude]
const BEFORE = [
  [1, 6.514, 3.372, null, null], // registration pair only (valid)
  [2, 0, 0, 6.6018, 3.3515], // the live split pharmacy: placeholder in lat/lng, real location in latitude/longitude
  [3, 0, 0, null, null], // placeholder only
  [4, null, null, null, null], // never set
  [5, 6.4474, 3.544, 6.4474, 3.544], // already consistent
  [6, 6.5, 3.4, 0, 0], // placeholder in latitude/longitude, real location in lat/lng
  [7, 95, 3.4, null, null], // out of range
]

let db
async function row(n) {
  return (await db.query('select lat::float8 as lat, lng::float8 as lng, latitude, longitude from businesses where id = $1', [id(n)])).rows[0]
}
async function asAnon(sql, params = []) {
  await db.exec('begin')
  try {
    await db.exec('set local role anon')
    return (await db.query(sql, params)).rows
  } finally {
    await db.exec('rollback')
  }
}
const search = (q, lat = USER.lat, lng = USER.lng) =>
  asAnon('select id, distance_m from search_carefind_products($1, $2, $3, null, 100)', [q, lat, lng])

// Same formula and radius as the app (src/modules/utils/marketplace.js haversineMeters).
function haversine(a, b) {
  const R = 6371000
  const rad = (d) => (d * Math.PI) / 180
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    CREATE OR REPLACE FUNCTION public.is_rx_restricted(p_rx_status text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$
      select coalesce(p_rx_status, '') in ('prescription_only', 'controlled') $f$;
    CREATE OR REPLACE FUNCTION public.is_carefind_unpriced(p_rx_status text, p_price numeric) RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$
      select not public.is_rx_restricted(p_rx_status) and coalesce(p_price, 0) <= 0 $f$;
    create table businesses (id uuid primary key, name text, lat numeric, lng numeric, latitude double precision,
      longitude double precision, visible_on_carefind boolean default true);
    alter table businesses enable row level security;
    create policy "public sees visible businesses" on businesses for select to public using (visible_on_carefind);
    grant select on businesses to anon, authenticated;
    create table products (id uuid primary key, business_id uuid, owner_id uuid, name text, generic_name text, category text,
      sale_type text, latitude double precision, longitude double precision, price numeric, stock integer, rx_status text,
      list_on_carefind boolean default true, created_at timestamp default now());
    CREATE VIEW public.carefind_products AS SELECT id, business_id, owner_id, name, generic_name, category, sale_type,
      latitude, longitude, stock, created_at, rx_status, price
      FROM products p WHERE list_on_carefind = true AND NOT is_carefind_unpriced(rx_status, price);
    grant select on carefind_products to anon, authenticated;
  `)
  for (const [n, lat, lng, latitude, longitude] of BEFORE) {
    await db.query('insert into businesses (id, name, lat, lng, latitude, longitude) values ($1, $2, $3, $4, $5, $6)',
      [id(n), 'biz ' + n, lat, lng, latitude, longitude])
  }
  await db.exec(SEARCH_MIGRATION)
  await db.exec(MIGRATION)
})

describe('valid_coordinates', () => {
  it.each([
    [6.5, 3.4, true],
    [-33.9, 151.2, true],
    [0, 3.4, true], // on the equator: a real place
    [0, 0, false], // the placeholder
    [null, 3.4, false],
    [6.5, null, false],
    [91, 3.4, false],
    [6.5, 181, false],
    ['NaN', 3.4, false],
    ['Infinity', 3.4, false],
  ])('(%s, %s) is %s', async (lat, lng, ok) => {
    const r = (await db.query('select valid_coordinates($1::float8, $2::float8) as ok', [lat, lng])).rows[0]
    expect(r.ok).toBe(ok)
  })
})

describe('backfill', () => {
  it('keeps one valid location in both pairs, or none', async () => {
    expect(await row(1)).toEqual({ lat: 6.514, lng: 3.372, latitude: 6.514, longitude: 3.372 })
    expect(await row(2)).toEqual({ lat: 6.6018, lng: 3.3515, latitude: 6.6018, longitude: 3.3515 })
    expect(await row(3)).toEqual({ lat: null, lng: null, latitude: null, longitude: null })
    expect(await row(4)).toEqual({ lat: null, lng: null, latitude: null, longitude: null })
    expect(await row(5)).toEqual({ lat: 6.4474, lng: 3.544, latitude: 6.4474, longitude: 3.544 })
    expect(await row(6)).toEqual({ lat: 6.5, lng: 3.4, latitude: 6.5, longitude: 3.4 })
    expect(await row(7)).toEqual({ lat: null, lng: null, latitude: null, longitude: null })
  })

  it('leaves no (0, 0) and no disagreeing pair', async () => {
    const { rows } = await db.query(`select count(*)::int as n from businesses
      where (lat = 0 and lng = 0) or (latitude = 0 and longitude = 0)
         or lat::float8 is distinct from latitude or lng::float8 is distinct from longitude`)
    expect(rows[0].n).toBe(0)
  })
})

describe('businesses_sync_coordinates trigger', () => {
  // Each case runs in a rolled-back transaction so the fixture stays as the backfill left it.
  async function inTx(fn) {
    await db.exec('begin')
    try {
      return await fn()
    } finally {
      await db.exec('rollback')
    }
  }

  it('registration (lat/lng only) fills latitude/longitude too', () => inTx(async () => {
    await db.query('insert into businesses (id, lat, lng) values ($1, 6.6, 3.3)', [id(20)])
    expect(await row(20)).toEqual({ lat: 6.6, lng: 3.3, latitude: 6.6, longitude: 3.3 })
  }))

  it('registration with the (0, 0) placeholder stores no location', () => inTx(async () => {
    await db.query('insert into businesses (id, lat, lng) values ($1, 0, 0)', [id(21)])
    expect(await row(21)).toEqual({ lat: null, lng: null, latitude: null, longitude: null })
  }))

  it('on insert with both pairs, a valid latitude/longitude wins', () => inTx(async () => {
    await db.query('insert into businesses (id, lat, lng, latitude, longitude) values ($1, 0, 0, 6.45, 3.39)', [id(22)])
    expect(await row(22)).toEqual({ lat: 6.45, lng: 3.39, latitude: 6.45, longitude: 3.39 })
  }))

  it('Settings (latitude/longitude) updates lat/lng too', () => inTx(async () => {
    await db.query('update businesses set latitude = 6.7, longitude = 3.2 where id = $1', [id(1)])
    expect(await row(1)).toEqual({ lat: 6.7, lng: 3.2, latitude: 6.7, longitude: 3.2 })
  }))

  it('an update to lat/lng alone updates latitude/longitude too', () => inTx(async () => {
    await db.query('update businesses set lat = 6.71, lng = 3.21 where id = $1', [id(5)])
    expect(await row(5)).toEqual({ lat: 6.71, lng: 3.21, latitude: 6.71, longitude: 3.21 })
  }))

  it('when a write changes both pairs differently, latitude/longitude wins', () => inTx(async () => {
    await db.query('update businesses set lat = 1, lng = 1, latitude = 6.72, longitude = 3.22 where id = $1', [id(5)])
    expect(await row(5)).toEqual({ lat: 6.72, lng: 3.22, latitude: 6.72, longitude: 3.22 })
  }))

  it('the owner clearing the location clears both pairs', () => inTx(async () => {
    await db.query('update businesses set latitude = null, longitude = null where id = $1', [id(5)])
    expect(await row(5)).toEqual({ lat: null, lng: null, latitude: null, longitude: null })
  }))

  it('a half-set or out-of-range location is not stored', () => inTx(async () => {
    await db.query('update businesses set latitude = 6.7, longitude = null where id = $1', [id(1)])
    expect(await row(1)).toEqual({ lat: null, lng: null, latitude: null, longitude: null })
    await db.query('update businesses set latitude = 6.7, longitude = 200 where id = $1', [id(5)])
    expect(await row(5)).toEqual({ lat: null, lng: null, latitude: null, longitude: null })
  }))

  it('an update that does not touch the location leaves it as it is', () => inTx(async () => {
    await db.query('update businesses set name = $2 where id = $1', [id(2), 'Renamed'])
    expect(await row(2)).toEqual({ lat: 6.6018, lng: 3.3515, latitude: 6.6018, longitude: 3.3515 })
  }))
})

describe('search_carefind_products location rule', () => {
  beforeAll(async () => {
    await db.exec(`
      insert into businesses (id, name, lat, lng, visible_on_carefind) values ('${id(30)}', 'hidden', 6.51, 3.37, false);
      insert into products (id, business_id, owner_id, name, price, stock, latitude, longitude, created_at) values
        ('${pid(1)}', '${id(2)}', null, 'Coord test A', 500, 5, 6.5096, 3.3712, '2026-01-01'),  -- own coords at the user: ignored
        ('${pid(2)}', '${id(3)}', null, 'Coord test B', 500, 5, 6.5096, 3.3712, '2026-01-02'),  -- business has no location
        ('${pid(3)}', null, '${id(99)}', 'Coord test C', 500, 5, 6.4474, 3.544, '2026-01-03'),  -- personal listing: own coords
        ('${pid(4)}', null, '${id(98)}', 'Coord test D', 500, 5, 0, 0, '2026-01-04'),          -- personal listing at (0, 0)
        ('${pid(5)}', '${id(30)}', null, 'Coord test E', 500, 5, 6.5096, 3.3712, '2026-01-05'), -- business hidden from guests
        ('${pid(6)}', '${id(1)}', null, 'Coord test F', 500, 5, null, null, '2026-01-06');
    `)
  })

  it('measures a business product from its business, a personal listing from itself, and never from (0, 0)', async () => {
    const rows = await search('coord test')
    const d = Object.fromEntries(rows.map((r) => [r.id, r.distance_m]))
    expect(d[pid(1)]).toBeCloseTo(haversine(USER, { lat: 6.6018, lng: 3.3515 }), 3) // the business's saved location
    expect(d[pid(2)]).toBeNull() // not the product's own coordinates
    expect(d[pid(3)]).toBeCloseTo(haversine(USER, { lat: 6.4474, lng: 3.544 }), 3)
    expect(d[pid(4)]).toBeNull()
    expect(d[pid(5)]).toBeNull() // a hidden business's location is not used
    expect(d[pid(6)]).toBeCloseTo(haversine(USER, { lat: 6.514, lng: 3.372 }), 3)
  })

  it('orders by the corrected distance; unknown locations last', async () => {
    const rows = await search('coord test')
    expect(rows.map((r) => r.id)).toEqual([pid(6), pid(1), pid(3), pid(5), pid(4), pid(2)])
  })

  it.each([[0, 0], [95, 3.4], [null, null]])('a user position of (%s, %s) gives no distances', async (lat, lng) => {
    const rows = await search('coord test', lat, lng)
    expect(rows.every((r) => r.distance_m == null)).toBe(true)
    expect(rows).toHaveLength(6)
  })
})
