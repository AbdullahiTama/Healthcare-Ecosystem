// @vitest-environment node
// carefind_20270320_facility_search on PGlite, over the live businesses shape and its public row policy. CODE_AUDIT A148.
//
// What it proves: only active, listed facilities are returned, whoever asks; text, place, type and "accepts booking"
// filter on the server; name matches rank first, then the nearest, and a facility without a saved location is never
// given a distance; bad coordinates are ignored; paging is stable and covers every row once; LIKE wildcards in the
// text are literal; the public may execute it.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { repoFile } from './catalogueDb.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATION = repoFile('supabase/migrations/carefind_20270320_facility_search.sql')

// Lagos points: the patient in Yaba.
const YABA = { lat: 6.5095, lng: 3.3711 }
const id = (n) => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const FAC = [
  // n, name, type, city, state, lat, lng, booking, status, visible
  [1, 'Yaba Pharmacy', 'pharmacy', 'Yaba', 'Lagos', 6.5100, 3.3720, false, 'active', true],      // ~0.1 km
  [2, 'Ikeja Pharmacy', 'pharmacy', 'Ikeja', 'Lagos', 6.6018, 3.3515, true, 'active', true],     // ~10 km
  [3, 'Lekki Hospital', 'hospital', 'Lekki', 'Lagos', 6.4474, 3.4723, true, 'active', true],     // ~13 km
  [4, 'Kano Clinic', 'clinic', 'Kano', 'Kano', 12.0022, 8.5920, true, 'active', true],
  [5, 'Unlocated Pharmacy', 'pharmacy', 'Surulere', 'Lagos', null, null, false, 'active', true], // no location
  [6, 'Hidden Pharmacy', 'pharmacy', 'Yaba', 'Lagos', 6.5096, 3.3712, true, 'active', false],    // not listed
  [7, 'Suspended Pharmacy', 'pharmacy', 'Yaba', 'Lagos', 6.5096, 3.3712, true, 'suspended', true],
  [8, '100% Care Pharmacy', 'pharmacy', 'Ibadan', 'Oyo', 0, 0, false, 'active', true],           // 0,0 is not a place
]

let db
const search = async (args = {}) => {
  const a = { query: null, place: null, types: null, bookable: false, lat: null, lng: null, limit: 20, offset: 0, ...args }
  const { rows } = await db.query(
    'select * from search_carefind_businesses($1, $2, $3, $4, $5, $6, $7, $8)',
    [a.query, a.place, a.types, a.bookable, a.lat, a.lng, a.limit, a.offset],
  )
  return rows
}
const names = (rows) => rows.map((r) => FAC.find((f) => id(f[0]) === r.id)[1])

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    create table businesses (id uuid primary key, name text, business_type text, city text, state text, address text,
      latitude double precision, longitude double precision, lat double precision, lng double precision,
      booking_enabled boolean default false, status text default 'active', visible_on_carefind boolean default true);
    alter table businesses enable row level security;
    create policy "public can view active visible businesses" on businesses for select using (status = 'active' and visible_on_carefind = true);
    grant select on businesses to anon, authenticated;
    create function valid_coordinates(p_lat double precision, p_lng double precision) returns boolean language sql immutable as $$
      select p_lat is not null and p_lng is not null and p_lat between -90 and 90 and p_lng between -180 and 180 and not (p_lat = 0 and p_lng = 0) $$;
  `)
  for (const [n, name, type, city, state, la, lo, booking, status, visible] of FAC) {
    await db.query('insert into businesses (id, name, business_type, city, state, latitude, longitude, booking_enabled, status, visible_on_carefind) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [id(n), name, type, city, state, la, lo, booking, status, visible])
  }
  await db.exec(MIGRATION)
})

describe('A148 search_carefind_businesses', () => {
  it('returns only active, listed facilities, even to a caller who could read more', async () => {
    const all = names(await search({ limit: 100 }))
    expect(all).not.toContain('Hidden Pharmacy')
    expect(all).not.toContain('Suspended Pharmacy')
    expect(all).toHaveLength(6)
  })

  it('with the patient\'s position: nearest first, unlocated last, with no made-up distance; 0,0 is not a location', async () => {
    const rows = await search({ types: ['pharmacy'], lat: YABA.lat, lng: YABA.lng })
    expect(names(rows)).toEqual(['Yaba Pharmacy', 'Ikeja Pharmacy', '100% Care Pharmacy', 'Unlocated Pharmacy'])
    expect(rows[0].distance_m).toBeLessThan(300)
    expect(rows[1].distance_m).toBeGreaterThan(9000)
    expect(rows[1].distance_m).toBeLessThan(12000)
    expect(rows[2].distance_m).toBeNull()
    expect(rows[3].distance_m).toBeNull()
  })

  it('without a position (or with an invalid one) there are no distances, and the order is by name', async () => {
    for (const pos of [{}, { lat: 0, lng: 0 }, { lat: 200, lng: 3 }, { lat: 6.5, lng: null }]) {
      const rows = await search({ types: ['pharmacy'], ...pos })
      expect(rows.every((r) => r.distance_m === null)).toBe(true)
      expect(names(rows)).toEqual(['100% Care Pharmacy', 'Ikeja Pharmacy', 'Unlocated Pharmacy', 'Yaba Pharmacy'])
    }
  })

  it('filters by type group, place and booking on the server', async () => {
    expect(names(await search({ types: ['hospital', 'clinic'] }))).toEqual(['Kano Clinic', 'Lekki Hospital'])
    expect(names(await search({ place: 'kano' }))).toEqual(['Kano Clinic'])
    expect(names(await search({ place: 'LAGOS', bookable: true }))).toEqual(['Ikeja Pharmacy', 'Lekki Hospital'])
    expect(await search({ types: ['laboratory'] })).toEqual([])
    expect(names(await search({ types: [] })).length).toBe(6)
  })

  it('ranks name matches before matches on type or place, then by distance', async () => {
    const rows = await search({ query: 'yaba', lat: YABA.lat, lng: YABA.lng })
    expect(names(rows)).toEqual(['Yaba Pharmacy'])
    const pharm = await search({ query: 'pharmacy', lat: YABA.lat, lng: YABA.lng, limit: 100 })
    expect(pharm.every((r) => r.match_rank <= 1)).toBe(true) // every one has "pharmacy" in its name
    const lagos = await search({ query: 'lagos', lat: YABA.lat, lng: YABA.lng })
    expect(names(lagos)[0]).toBe('Yaba Pharmacy') // matched on state, so nearest first
    expect(lagos.every((r) => r.match_rank === 2)).toBe(true)
  })

  it('treats % and _ in the text as literal characters', async () => {
    expect(names(await search({ query: '100%' }))).toEqual(['100% Care Pharmacy'])
    expect(await search({ query: '%' })).toHaveLength(1)
    expect(await search({ query: '_' })).toEqual([])
  })

  it('pages stably: every facility once across pages; limit and offset are clamped', async () => {
    const args = { lat: YABA.lat, lng: YABA.lng }
    const pages = [...await search({ ...args, limit: 2, offset: 0 }), ...await search({ ...args, limit: 2, offset: 2 }), ...await search({ ...args, limit: 2, offset: 4 })]
    expect(pages.map((r) => r.id)).toEqual((await search({ ...args, limit: 100 })).map((r) => r.id))
    expect(await search({ limit: 100000 })).toHaveLength(6)
    expect(await search({ limit: 0 })).toHaveLength(1)
    expect(await search({ offset: -5, limit: 100 })).toHaveLength(6)
  })

  it('the public may run it, and it still sees only public rows', async () => {
    await db.exec('set role anon')
    try {
      expect(names(await search({ limit: 100 }))).toHaveLength(6)
    } finally {
      await db.exec('reset role')
    }
    expect((await db.query(`select has_function_privilege('anon', 'public.search_carefind_businesses(text, text, text[], boolean, double precision, double precision, integer, integer)', 'execute') p`)).rows[0].p).toBe(true)
  })
})
