// @vitest-environment node
// carefind_20270413_healthcare_access_foundation on PGlite (docs/carefind/HEALTHCARE_DISCOVERY_DATA_MODEL.md).
// Real Postgres compiled to WebAssembly, with stand-ins for Supabase's auth schema and the tenant tables. Not a
// substitute for a probe on the live project; it proves the migration's rules.
import { describe, it, expect, beforeAll } from 'vitest'
import { vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 180000 })
const read = (name) => readFileSync(fileURLToPath(new URL(`../../../../../supabase/migrations/${name}`, import.meta.url)), 'utf8')
const MIGRATION = read('carefind_20270413_healthcare_access_foundation.sql')
// The public listing view exactly as production has it (carefind_20270322), so the search and the services view are
// tested against the real access rule, not a copy of it.
const LISTING = read('carefind_20270322_public_business_listing.sql')
const LISTING_GRANT = 'grant select on public.carefind_businesses to anon, authenticated, service_role;'
const LISTING_VIEW = LISTING.slice(LISTING.indexOf('create or replace view public.carefind_businesses'),
  LISTING.indexOf(LISTING_GRANT) + LISTING_GRANT.length)

const B = (n) => 'b0000000-0000-4000-8000-' + String(n).padStart(12, '0')
const OWNER = 'a0000000-0000-4000-8000-000000000001'
const ADMIN = 'd0000000-0000-4000-8000-000000000001'
const YABA = { lat: 6.5095, lng: 3.3711 }

let db

// Runs as a role, optionally as a signed-in user, and rolls back.
async function as(role, uid, fn) {
  await db.exec('begin')
  try {
    await db.query(`select set_config('test.uid', $1, true)`, [uid || ''])
    if (role) await db.exec(`set local role ${role}`)
    return await fn()
  } finally {
    await db.exec('rollback')
  }
}
const q = async (sql, params = []) => (await db.query(sql, params)).rows

async function serviceId(name) {
  return (await q('select id from business_services where name = $1', [name]))[0].id
}
async function catalogueId(slug) {
  return (await q('select id from healthcare_service_catalogue where slug = $1', [slug]))[0].id
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    set check_function_bodies = off;
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    create schema auth; grant usage on schema auth to anon, authenticated, service_role;
    create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
    create function public.current_business_ids() returns setof uuid language sql stable security definer as $f$
      select id from public.businesses where owner_uid = auth.uid() $f$;
    create function public.valid_coordinates(p_lat double precision, p_lng double precision) returns boolean
      language sql immutable as $f$ select p_lat is not null and p_lng is not null and p_lat between -90 and 90
        and p_lng between -180 and 180 and not (p_lat = 0 and p_lng = 0) $f$;

    create table businesses (id uuid primary key, name text not null, owner_uid uuid, business_type text, status text default 'active',
      visible_on_carefind boolean default true, address text, city text, state text, lga text, phone text, whatsapp text,
      cover_url text, booking_enabled boolean default false, show_prices boolean default true,
      lat numeric, lng numeric, latitude double precision, longitude double precision,
      location_label text, website text, hours jsonb, maps_link text, logo_url text, description text, booking_type text,
      booking_slots jsonb, consultation_medium text, online_consultation_fee numeric, physical_consultation_fee numeric,
      show_price_on_carefind boolean, shop_allow_pay_on_delivery boolean, created_at timestamptz default now(),
      updated_at timestamptz default now(), deleted_at timestamptz);
    alter table businesses enable row level security;
    create policy "public read" on businesses for select using (true);
    create policy "owner write" on businesses for update to authenticated using (owner_uid = auth.uid());
    grant select (id, name, status) on businesses to anon, authenticated; grant select (latitude, longitude, owner_uid) on businesses to authenticated;
    grant update on businesses to authenticated;

    create table business_services (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id),
      name text not null, description text, price_kobo integer, duration_minutes integer, is_active boolean not null default true,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    alter table business_services enable row level security;
    create policy "public read" on business_services for select using (is_active);
    create policy "tenant write" on business_services for all to authenticated
      using (business_id in (select current_business_ids())) with check (business_id in (select current_business_ids()));
    grant select, insert, update on business_services to authenticated; grant select on business_services to anon;

    -- Only the columns healthcare_access_metrics reads (the real tables are CareHub's).
    create table appointments (id uuid primary key default gen_random_uuid(), business_id uuid, status text not null,
      source text default 'carehub', created_at timestamptz not null default now());
    create table contact_leads (id uuid primary key default gen_random_uuid(), business_id uuid not null, channel text not null,
      created_at timestamptz not null default now());
    -- As in Supabase: the service role has every table privilege.
    grant all on businesses, business_services, appointments, contact_leads to service_role;

    ${LISTING_VIEW}
  `)

  // Before the migration: two businesses with a priced and an unpriced service, one product.
  await db.query(`insert into businesses (id, name, business_type, city, state, lga, latitude, longitude, lat, lng, booking_enabled)
    values ($1, 'Yaba Diagnostic Centre', 'laboratory', 'Yaba', 'Lagos', 'Lagos Mainland', 6.512, 3.372, 6.512, 3.372, true),
           ($2, 'Ikeja General Clinic', 'clinic', 'Ikeja', 'Lagos', 'Ikeja', 6.601, 3.351, 6.601, 3.351, false),
           ($3, 'Hidden Pharmacy', 'pharmacy', 'Yaba', 'Lagos', 'Lagos Mainland', 6.51, 3.37, 6.51, 3.37, false),
           ($4, 'No Location Hospital', 'hospital', 'Kano', 'Kano', 'Nassarawa', null, null, null, null, false)`,
  [B(1), B(2), B(3), B(4)])
  await db.query(`update businesses set owner_uid = $1 where id = $2`, [OWNER, B(1)])
  await db.query(`update businesses set visible_on_carefind = false where id = $1`, [B(3)])
  await db.query(`insert into business_services (business_id, name, price_kobo) values ($1, 'Ultrasound', 1500000), ($1, 'Malaria test', null), ($2, 'Consultation', 500000)`, [B(1), B(2)])

  await db.exec(MIGRATION)
  // Applying twice changes nothing and does not fail (deployments re-run migrations).
  await db.exec(MIGRATION)
})

describe('service catalogue', () => {
  it('is seeded once, readable by guests, and not writable by them', async () => {
    const [{ n }] = await q('select count(*)::int as n from healthcare_service_catalogue')
    expect(n).toBeGreaterThan(30)
    const rows = await as('anon', null, () => q(`select slug from healthcare_service_catalogue where slug = 'ultrasound'`))
    expect(rows).toHaveLength(1)
    await expect(as('anon', null, () => q(`insert into healthcare_service_catalogue (slug, name, category) values ('x-y', 'Xy', 'general')`)))
      .rejects.toThrow(/permission denied/)
  })
})

describe('business_services backfill', () => {
  it('turns an existing amount into a fixed price and no amount into "contact provider"', async () => {
    const rows = await q(`select name, price_type, price_source, availability_status from business_services order by name`)
    expect(rows).toEqual([
      { name: 'Consultation', price_type: 'fixed', price_source: 'provider', availability_status: 'awaiting_confirmation' },
      { name: 'Malaria test', price_type: 'contact_provider', price_source: null, availability_status: 'awaiting_confirmation' },
      { name: 'Ultrasound', price_type: 'fixed', price_source: 'provider', availability_status: 'awaiting_confirmation' },
    ])
  })

  it('never treats an existing service as confirmed', async () => {
    const rows = await q(`select availability_status from carefind_facility_services`)
    expect(rows.every((r) => r.availability_status === 'awaiting_confirmation')).toBe(true)
  })
})

describe('availability provenance', () => {
  it('stamps a provider confirmation from the session, not from the client', async () => {
    const id = await serviceId('Ultrasound')
    const row = await as('authenticated', OWNER, async () => {
      await db.query(`update business_services set availability_status = 'provider_confirmed',
        availability_confirmed_at = '2020-01-01', availability_confirmed_by = $2, availability_source = 'platform_verified'
        where id = $1`, [id, ADMIN])
      return (await q(`select availability_confirmed_by, availability_source,
        availability_confirmed_at > now() - interval '1 minute' as fresh,
        availability_review_due_at between now() + interval '89 days' and now() + interval '91 days' as due_in_90
        from business_services where id = $1`, [id]))[0]
    })
    expect(row).toEqual({ availability_confirmed_by: OWNER, availability_source: 'provider', fresh: true, due_in_90: true })
  })

  it('does not let a business mark its own service as patient reported', async () => {
    const id = await serviceId('Ultrasound')
    await expect(as('authenticated', OWNER, () =>
      q(`update business_services set availability_status = 'patient_reported' where id = $1`, [id]))).rejects.toThrow(/patient reported/)
  })

  it('does not let a business edit a confirmation date without confirming', async () => {
    const id = await serviceId('Ultrasound')
    await db.query(`update business_services set availability_status = 'provider_confirmed' where id = $1`, [id])
    const before = (await q('select availability_confirmed_at from business_services where id = $1', [id]))[0].availability_confirmed_at
    const after = await as('authenticated', OWNER, async () => {
      await db.query(`update business_services set description = 'x', availability_review_due_at = '2099-01-01' where id = $1`, [id])
      return (await q('select availability_confirmed_at, availability_review_due_at < now() + interval \'91 days\' as due_kept from business_services where id = $1', [id]))[0]
    })
    expect(after.availability_confirmed_at).toEqual(before)
    expect(after.due_kept).toBe(true)
  })

  it('shows an expired confirmation as expired, not as confirmed', async () => {
    const id = await serviceId('Ultrasound')
    await db.query(`update business_services set availability_status = 'provider_confirmed' where id = $1`, [id])
    // Age the confirmation as the owner of the table could (bypasses the trigger for the test only).
    await db.exec('alter table business_services disable trigger business_services_stamp_provenance')
    await db.query(`update business_services set availability_review_due_at = now() - interval '1 day' where id = $1`, [id])
    await db.exec('alter table business_services enable trigger business_services_stamp_provenance')
    const [r] = await as('anon', null, () => q('select availability_status from carefind_facility_services where id = $1', [id]))
    expect(r.availability_status).toBe('confirmation_expired')
    await db.query(`update business_services set availability_confirmed_at = now() where id = $1`, [id]) // re-confirm
    const [r2] = await as('anon', null, () => q('select availability_status from carefind_facility_services where id = $1', [id]))
    expect(r2.availability_status).toBe('provider_confirmed')
  })

  it.each([
    ['provider_confirmed', null, null, 'confirmation_expired'],
    [null, null, null, 'awaiting_confirmation'],
    ['not_offered', null, null, 'not_offered'],
    ['patient_reported', null, null, 'patient_reported'],
  ])('effective(%s) is %s', async (status, at, due, expected) => {
    const [r] = await q('select service_availability_effective($1, $2, $3) as s', [status, at, due])
    expect(r.s).toBe(expected)
  })
})

describe('price shape', () => {
  it('rejects a range without both ends and a reversed range', async () => {
    const id = await serviceId('Malaria test')
    await expect(q(`update business_services set price_type = 'range', price_min_kobo = 100 where id = $1`, [id])).rejects.toThrow(/price_shape/)
    await expect(q(`update business_services set price_type = 'range', price_min_kobo = 500, price_max_kobo = 100 where id = $1`, [id])).rejects.toThrow(/price_shape/)
    await expect(q(`update business_services set price_type = 'fixed', price_kobo = null where id = $1`, [id])).rejects.toThrow(/price_shape/)
  })

  it('stamps a price change and hides prices when the business hides them', async () => {
    const id = await serviceId('Malaria test')
    await db.query(`update business_services set price_type = 'starting_from', price_min_kobo = 200000 where id = $1`, [id])
    const [r] = await q('select price_updated_at > now() - interval \'1 minute\' as fresh, price_source from business_services where id = $1', [id])
    expect(r).toEqual({ fresh: true, price_source: 'platform_verified' })
    await db.query('update businesses set show_prices = false where id = $1', [B(1)])
    const [v] = await as('anon', null, () => q('select price_type, price_min_kobo from carefind_facility_services where id = $1', [id]))
    expect(v).toEqual({ price_type: 'contact_provider', price_min_kobo: null })
    await db.query('update businesses set show_prices = true where id = $1', [B(1)])
  })

  it('keeps writers that only send price_kobo working (CareHub service settings)', async () => {
    const [{ id }] = await q(`insert into business_services (business_id, name) values ($1, 'Widal test') returning id`, [B(1)])
    expect((await q('select price_type from business_services where id = $1', [id]))[0].price_type).toBe('contact_provider')
    await db.query('update business_services set price_kobo = 300000 where id = $1', [id])
    expect((await q('select price_type from business_services where id = $1', [id]))[0].price_type).toBe('fixed')
    // Clearing the amount of a fixed price does not fail the shape check: it becomes "contact the provider".
    await db.query('update business_services set price_kobo = null where id = $1', [id])
    expect((await q('select price_type, price_updated_at from business_services where id = $1', [id]))[0])
      .toEqual({ price_type: 'contact_provider', price_updated_at: null })
    // A starting-from price is the provider's choice and is not rewritten by an amount change.
    await db.query(`update business_services set price_type = 'starting_from', price_min_kobo = 100000 where id = $1`, [id])
    await db.query('update business_services set price_kobo = 900000 where id = $1', [id])
    expect((await q('select price_type from business_services where id = $1', [id]))[0].price_type).toBe('starting_from')
    await q('delete from business_services where id = $1', [id])
  })

  it('stores a new service with an amount as a fixed price', async () => {
    const [r] = await q(`insert into business_services (business_id, name, price_kobo) values ($1, 'Lipid profile', 750000)
      returning price_type, price_source`, [B(1)])
    expect(r).toEqual({ price_type: 'fixed', price_source: 'platform_verified' })
    await q(`delete from business_services where name = 'Lipid profile'`)
  })

  it('does not expose who confirmed a service', async () => {
    const cols = (await q(`select column_name from information_schema.columns where table_name = 'carefind_facility_services'`)).map((r) => r.column_name)
    expect(cols).not.toContain('availability_confirmed_by')
  })
})

describe('location provenance on businesses', () => {
  it('records existing valid locations as provider supplied, without an invented date', async () => {
    const rows = await q(`select id, coordinates_source, coordinates_verified_at from businesses order by id`)
    expect(rows.find((r) => r.id === B(1))).toMatchObject({ coordinates_source: 'provider_confirmed', coordinates_verified_at: null })
    expect(rows.find((r) => r.id === B(4))).toMatchObject({ coordinates_source: null })
  })

  it('never lets an automated, less reliable source replace a better location', async () => {
    await db.query(`update businesses set latitude = 9.0, longitude = 7.4, coordinates_source = 'google_geocode' where id = $1`, [B(1)])
    const [r] = await q('select latitude, longitude, coordinates_source from businesses where id = $1', [B(1)])
    expect(r).toEqual({ latitude: 6.512, longitude: 3.372, coordinates_source: 'provider_confirmed' })
  })

  it('lets the business move its own location (provider confirmed, dated)', async () => {
    const r = await as('authenticated', OWNER, async () => {
      await db.query(`update businesses set latitude = 6.52, longitude = 3.38 where id = $1`, [B(1)])
      await db.exec('reset role')
      return (await q('select latitude, coordinates_source, coordinates_verified_at is not null as dated from businesses where id = $1', [B(1)]))[0]
    })
    expect(r).toEqual({ latitude: 6.52, coordinates_source: 'provider_confirmed', dated: true })
  })
})

describe('registry sync', () => {
  const row = (n, extra = {}) => ({
    external_id: 'HFR-' + n, name: 'Registry Facility ' + n, facility_type: 'Primary Health Centre', ownership: 'Public',
    ownership_category: 'public', state: 'Lagos', lga: 'Lagos Mainland', city: 'Yaba', latitude: 6.5 + n / 1000, longitude: 3.37,
    payload_hash: 'h' + n, payload: { id: n }, ...extra,
  })

  it('refuses a second sync while one runs, and imports without duplicates', async () => {
    const run = (await q(`select registry_begin_sync('hfr', 'admin', $1) as id`, [ADMIN]))[0].id
    await expect(q(`select registry_begin_sync('hfr', 'admin', $1)`, [ADMIN])).rejects.toThrow(/sync_already_running/)

    const first = (await q('select registry_apply_page($1, $2, $3::jsonb, $4) as r', [run, 'hfr', JSON.stringify([row(1), row(2)]), '1']))[0].r
    expect(first).toEqual({ inserted: 2, updated: 0, unchanged: 0 })
    // The same page again (a retry): nothing new.
    const again = (await q('select registry_apply_page($1, $2, $3::jsonb, $4) as r', [run, 'hfr', JSON.stringify([row(1), row(2)]), '1']))[0].r
    expect(again).toEqual({ inserted: 0, updated: 0, unchanged: 2 })
    // A changed record updates in place.
    const changed = (await q('select registry_apply_page($1, $2, $3::jsonb, $4) as r', [run, 'hfr',
      JSON.stringify([row(2, { name: 'Renamed Facility 2', payload_hash: 'h2b' })]), '2']))[0].r
    expect(changed).toEqual({ inserted: 0, updated: 1, unchanged: 0 })
    const [{ n }] = await q(`select count(*)::int as n from registry_facilities`)
    expect(n).toBe(2)

    const fin = (await q(`select status, complete, pages_fetched, inserted, updated, unchanged from registry_finish_sync($1, 'succeeded', true)`, [run]))[0]
    expect(fin).toEqual({ status: 'succeeded', complete: true, pages_fetched: 3, inserted: 2, updated: 1, unchanged: 2 })
  })

  it('records the category and drops invalid coordinates instead of inventing them', async () => {
    const run = (await q(`select registry_begin_sync('hfr', 'cron', null) as id`))[0].id
    await q('select registry_apply_page($1, $2, $3::jsonb)', [run, 'hfr', JSON.stringify([row(3, { latitude: 0, longitude: 0, facility_type: 'Medical Laboratory' })])])
    await q(`select registry_finish_sync($1, 'partial', false, 'stopped early')`, [run])
    const [r] = await q(`select facility_category, latitude, coordinates_source from registry_facilities where external_id = 'HFR-3'`)
    expect(r).toEqual({ facility_category: 'laboratory', latitude: null, coordinates_source: null })
    // A partial run never marks records missing.
    const [{ n }] = await q(`select count(*)::int as n from registry_facilities where listing_status <> 'active'`)
    expect(n).toBe(0)
  })

  it('keeps a verified manual location correction through the next sync', async () => {
    const [{ id }] = await q(`select id from registry_facilities where external_id = 'HFR-1'`)
    await q(`select registry_correct_coordinates($1, 6.6, 3.4, $2, 'Field check')`, [id, ADMIN])
    const run = (await q(`select registry_begin_sync('hfr', 'cron', null) as id`))[0].id
    await q('select registry_apply_page($1, $2, $3::jsonb)', [run, 'hfr', JSON.stringify([row(1, { payload_hash: 'h1b', latitude: 7.0 })])])
    await q(`select registry_finish_sync($1, 'failed', false, 'x')`, [run])
    const [r] = await q(`select latitude, coordinates_source from registry_facilities where id = $1`, [id])
    expect(r).toEqual({ latitude: 6.6, coordinates_source: 'verified_manual' })
  })

  it('expires a dead lock so syncing is not blocked for ever', async () => {
    const run = (await q(`select registry_begin_sync('hfr', 'cron', null) as id`))[0].id
    await q(`update registry_sync_runs set heartbeat_at = now() - interval '20 minutes' where id = $1`, [run])
    const next = (await q(`select registry_begin_sync('hfr', 'cron', null) as id`))[0].id
    expect(next).not.toBe(run)
    const [old] = await q(`select status from registry_sync_runs where id = $1`, [run])
    expect(old.status).toBe('failed')
    await q(`select registry_finish_sync($1, 'failed', false, 'test')`, [next])
  })

  it('marks records missing only after a complete successful run', async () => {
    const run = (await q(`select registry_begin_sync('hfr', 'cron', null) as id`))[0].id
    await q('select registry_apply_page($1, $2, $3::jsonb)', [run, 'hfr', JSON.stringify([row(1, { payload_hash: 'h1b' }), row(2, { payload_hash: 'h2b' })])])
    await q(`select registry_finish_sync($1, 'succeeded', true)`, [run])
    const rows = await q(`select external_id, listing_status from registry_facilities order by external_id`)
    expect(rows).toEqual([
      { external_id: 'HFR-1', listing_status: 'active' },
      { external_id: 'HFR-2', listing_status: 'active' },
      { external_id: 'HFR-3', listing_status: 'missing_from_source' },
    ])
  })

  it('continues a stopped pass across runs, and marks missing only what the whole pass did not see', async () => {
    const pre = (await q(`select registry_begin_sync('hfr', 'cron', null) as id`))[0].id
    await q('select registry_apply_page($1, $2, $3::jsonb)', [pre, 'hfr', JSON.stringify([row(4)])])
    await q(`select registry_finish_sync($1, 'failed', false, 'x')`, [pre])
    // Nothing stopped cleanly yet: there is nothing to continue.
    await expect(q(`select registry_begin_sync('hfr', 'admin', $1, true)`, [ADMIN])).rejects.toThrow(/nothing_to_resume/)

    const a = (await q(`select registry_begin_sync('hfr', 'cron', null) as id`))[0].id
    await q('select registry_apply_page($1, $2, $3::jsonb, $4)', [a, 'hfr', JSON.stringify([row(1, { payload_hash: 'h1c' })]), '1'])
    await q(`select registry_finish_sync($1, 'partial', false, 'time limit', true)`, [a])
    const b = (await q(`select registry_begin_sync('hfr', 'admin', $1, true) as id`, [ADMIN]))[0].id
    const [runB] = await q(`select resumed_from, pass_started_at = (select pass_started_at from registry_sync_runs where id = $2) as same_pass
                              from registry_sync_runs where id = $1`, [b, a])
    expect(runB).toEqual({ resumed_from: '1', same_pass: true })
    await q('select registry_apply_page($1, $2, $3::jsonb, $4)', [b, 'hfr', JSON.stringify([row(2, { payload_hash: 'h2c' })]), '2'])
    await q(`select registry_finish_sync($1, 'succeeded', true)`, [b])
    const rows = await q(`select external_id, listing_status from registry_facilities where external_id in ('HFR-1','HFR-2','HFR-4') order by external_id`)
    expect(rows).toEqual([
      { external_id: 'HFR-1', listing_status: 'active' }, // seen by the first run of the pass
      { external_id: 'HFR-2', listing_status: 'active' },
      { external_id: 'HFR-4', listing_status: 'missing_from_source' },
    ])
  })

  it('does not let a run with an unstored page be continued', async () => {
    const run = (await q(`select registry_begin_sync('hfr', 'cron', null) as id`))[0].id
    await q('select registry_apply_page($1, $2, $3::jsonb, $4)', [run, 'hfr', JSON.stringify([row(1, { payload_hash: 'h1d' })]), '1'])
    await q(`select registry_finish_sync($1, 'partial', false, '1 page(s) could not be stored.', false)`, [run])
    const [r] = await q(`select resume_from from registry_sync_runs where id = $1`, [run])
    expect(r.resume_from).toBeNull()
    await expect(q(`select registry_begin_sync('hfr', 'admin', $1, true)`, [ADMIN])).rejects.toThrow(/nothing_to_resume/)
  })

  it('records an unconfigured attempt without pretending a sync happened', async () => {
    const [{ id }] = await q(`select registry_record_unconfigured('hfr', 'admin', $1, 'HFR_API_KEY is not set') as id`, [ADMIN])
    const [r] = await q(`select status, records_seen, finished_at is not null as closed from registry_sync_runs where id = $1`, [id])
    expect(r).toEqual({ status: 'not_configured', records_seen: 0, closed: true })
  })

  it('keeps every registry write and the raw payload away from guests and members', async () => {
    for (const role of ['anon', 'authenticated']) {
      await expect(as(role, null, () => q('select * from registry_facility_payloads'))).rejects.toThrow(/permission denied/)
      await expect(as(role, null, () => q('select * from registry_facilities'))).rejects.toThrow(/permission denied/)
      await expect(as(role, null, () => q(`select registry_begin_sync('hfr', 'admin', null)`))).rejects.toThrow(/permission denied/)
    }
    const rows = await as('anon', null, () => q('select name from carefind_registry_facilities order by name'))
    // HFR-3 and HFR-4 are missing from the source, so they are hidden.
    expect(rows.map((r) => r.name)).toEqual(['Registry Facility 1', 'Registry Facility 2'])
  })
})

describe('registry mapping', () => {
  it('links one record to one business, audits it and records the matched verification', async () => {
    const [{ id }] = await q(`select id from registry_facilities where external_id = 'HFR-1'`)
    await q(`insert into registry_match_candidates (registry_facility_id, business_id, score, reasons) values ($1, $2, 0.9, '{name}'), ($1, $3, 0.4, '{state}')`, [id, B(1), B(2)])
    await q(`select registry_link_business($1, $2, $3, 'Same name and address')`, [id, B(1), ADMIN])
    const cands = await q(`select business_id, status from registry_match_candidates where registry_facility_id = $1 order by score desc`, [id])
    expect(cands.map((c) => c.status)).toEqual(['linked', 'rejected'])
    const [ver] = await as('anon', null, () => q(`select kind, status, source from carefind_facility_verifications where business_id = $1`, [B(1)]))
    expect(ver).toEqual({ kind: 'registry_record_matched', status: 'verified', source: 'hfr' })
    const [{ n }] = await q(`select count(*)::int as n from registry_mapping_audit where action = 'link'`)
    expect(n).toBe(1)

    const [{ id: other }] = await q(`select id from registry_facilities where external_id = 'HFR-2'`)
    await expect(q(`select registry_link_business($1, $2, $3)`, [other, B(1), ADMIN])).rejects.toThrow(/already linked/)
  })

  it('does not let a sync touch the link', async () => {
    const run = (await q(`select registry_begin_sync('hfr', 'cron', null) as id`))[0].id
    await q('select registry_apply_page($1, $2, $3::jsonb)', [run, 'hfr', JSON.stringify([{ external_id: 'HFR-1', name: 'Changed', payload_hash: 'h1c' }])])
    await q(`select registry_finish_sync($1, 'failed', false, 'x')`, [run])
    const [r] = await q(`select business_id from registry_facilities where external_id = 'HFR-1'`)
    expect(r.business_id).toBe(B(1))
  })

  it('keeps the audit append-only', async () => {
    await expect(q(`update registry_mapping_audit set note = 'x'`)).rejects.toThrow(/append-only/)
    await expect(q(`delete from registry_mapping_audit`)).rejects.toThrow(/append-only/)
  })

  it('unlinks only with a reason, and revokes the matched verification', async () => {
    const [{ id }] = await q(`select id from registry_facilities where external_id = 'HFR-1'`)
    await expect(q(`select registry_unlink_business($1, $2, '')`, [id, ADMIN])).rejects.toThrow(/reason/)
    await q(`select registry_unlink_business($1, $2, 'Wrong match')`, [id, ADMIN])
    const rows = await as('anon', null, () => q(`select kind from carefind_facility_verifications where business_id = $1`, [B(1)]))
    expect(rows).toEqual([])
    await q(`select registry_link_business($1, $2, $3, 'Re-linked')`, [id, B(1), ADMIN]) // for the search tests
  })
})

describe('search_care_facilities', () => {
  const search = (args) => as('anon', null, () => q(`select * from search_care_facilities(
      p_query => $1, p_service_slugs => $2, p_state => $3, p_lat => $4, p_lng => $5, p_radius_km => $6, p_categories => $7,
      p_ownership => $8, p_scheme_slug => $9, p_confirmed_only => $10, p_limit => $11, p_offset => $12)`,
    [args.query ?? null, args.slugs ?? null, args.state ?? null, args.lat ?? null, args.lng ?? null, args.radius ?? null,
      args.categories ?? null, args.ownership ?? null, args.scheme ?? null, args.confirmedOnly ?? false, args.limit ?? 20, args.offset ?? 0]))

  beforeAll(async () => {
    await db.query(`update business_services set catalogue_service_id = $1 where name = 'Ultrasound'`, [await catalogueId('ultrasound')])
    await db.query(`update business_services set catalogue_service_id = $1 where name = 'Malaria test'`, [await catalogueId('malaria-test')])
    await db.query(`update business_services set catalogue_service_id = $1 where name = 'Consultation'`, [await catalogueId('general-outpatient')])
  })

  it('never lists a hidden business, nor a linked registry record twice', async () => {
    const rows = await search({})
    const names = rows.map((r) => r.name)
    expect(names).not.toContain('Hidden Pharmacy')
    expect(names).not.toContain('Changed') // HFR-1 is linked to Yaba Diagnostic Centre
    expect(rows.find((r) => r.name === 'Yaba Diagnostic Centre').registry_matched).toBe(true)
    expect(Number(rows[0].total_count)).toBe(rows.length)
  })

  it('follows the public listing rule: a deleted business and its services disappear', async () => {
    const [rows, services] = await (async () => {
      await db.exec('begin')
      try {
        await db.query(`update businesses set deleted_at = now() where id = $1`, [B(2)])
        await db.exec('set local role anon')
        return [(await db.query('select name from search_care_facilities()')).rows,
          (await db.query('select business_id from carefind_facility_services where business_id = $1', [B(2)])).rows]
      } finally { await db.exec('rollback') }
    })()
    expect(rows.map((r) => r.name)).not.toContain('Ikeja General Clinic')
    expect(services).toEqual([])
  })

  it('exposes the area and the pin source on the public view, and nothing private', async () => {
    const [r] = await as('anon', null, () => q('select lga, coordinates_source from carefind_businesses where id = $1', [B(1)]))
    expect(r).toEqual({ lga: 'Lagos Mainland', coordinates_source: 'provider_confirmed' })
    await expect(as('anon', null, () => q('select coordinates_source from businesses limit 1'))).rejects.toThrow(/permission denied/)
  })

  it('ranks a provider that offers the service, confirmed, above closer or unconfirmed ones', async () => {
    await db.query(`update business_services set availability_status = 'provider_confirmed' where name = 'Ultrasound'`)
    const rows = await search({ slugs: ['ultrasound'], ...YABA })
    expect(rows[0]).toMatchObject({ name: 'Yaba Diagnostic Centre', service_match: 'listed', confirmed_service: true })
    expect(rows[0].matched_services[0]).toMatchObject({ slug: 'ultrasound', availability: 'provider_confirmed', price_kobo: 1500000 })
    // The card dates the confirmation ("confirmed by the provider on …"), so the search returns when it was made.
    expect(Number.isNaN(Date.parse(rows[0].matched_services[0].availability_confirmed_at))).toBe(false)
    // A facility type that usually offers ultrasound, but has not listed it, is shown below and labelled.
    const fallback = rows.find((r) => r.name === 'No Location Hospital')
    expect(fallback).toMatchObject({ service_match: 'facility_type_only', confirmed_service: false, distance_m: null })
  })

  it('"confirmed only" excludes everything not currently confirmed', async () => {
    const rows = await search({ slugs: ['ultrasound'], confirmedOnly: true })
    expect(rows.map((r) => r.name)).toEqual(['Yaba Diagnostic Centre'])
  })

  it('never shows a service the provider says it does not offer', async () => {
    await db.query(`update business_services set availability_status = 'not_offered' where name = 'Malaria test'`)
    const rows = await search({ slugs: ['malaria-test'] })
    const yaba = rows.find((r) => r.name === 'Yaba Diagnostic Centre')
    expect(yaba.service_match).toBe('facility_type_only')
  })

  it('measures distance from valid coordinates only and filters by radius', async () => {
    const rows = await search({ ...YABA, radius: 5 })
    expect(rows.every((r) => r.distance_m != null && r.distance_m <= 5000)).toBe(true)
    expect(rows.map((r) => r.name)).not.toContain('No Location Hospital')
  })

  it('filters registry records by ownership and pages without overlap', async () => {
    const pub = await search({ ownership: 'public' })
    expect(pub.map((r) => r.kind)).toEqual(['registry'])
    const all = await search({ limit: 50 })
    const p1 = await search({ limit: 2, offset: 0 })
    const p2 = await search({ limit: 2, offset: 2 })
    expect([...p1, ...p2].map((r) => r.id)).toEqual(all.slice(0, 4).map((r) => r.id))
  })

  it('treats search text as text, not as a pattern', async () => {
    expect(await search({ query: '%' })).toEqual([])
    expect(await search({ query: '_aba' })).toEqual([])
    expect((await search({ query: 'yaba' })).length).toBeGreaterThan(0)
  })

  it('filters by insurance listing only where one is recorded', async () => {
    expect(await search({ scheme: 'nhia' })).toEqual([])
    const [{ id: scheme }] = await q(`select id from insurance_schemes where slug = 'nhia'`)
    await q(`insert into facility_insurance_listings (business_id, scheme_id, source, verified_at) values ($1, $2, 'official_list', now())`, [B(2), scheme])
    const rows = await search({ scheme: 'nhia' })
    expect(rows.map((r) => r.name)).toEqual(['Ikeja General Clinic'])
    expect(rows[0].insurance_listed).toBe(true)
  })
})

describe('accessibility and saved facilities', () => {
  it('lets a business record its own accessibility, stamped from the session', async () => {
    const r = await as('authenticated', OWNER, async () => {
      await db.query(`insert into facility_accessibility_features (business_id, feature, status, confirmed_at) values ($1, 'ramp', 'available', '2001-01-01')`, [B(1)])
      await db.exec('reset role')
      return (await q(`select confirmed_by, confirmed_at > now() - interval '1 minute' as fresh from facility_accessibility_features`))[0]
    })
    expect(r).toEqual({ confirmed_by: OWNER, fresh: true })
    await expect(as('authenticated', OWNER, () =>
      q(`insert into facility_accessibility_features (business_id, feature, status) values ($1, 'ramp', 'available')`, [B(2)])))
      .rejects.toThrow(/row-level security/)
  })

  it('keeps saved facilities private to their owner', async () => {
    const U2 = 'a0000000-0000-4000-8000-000000000002'
    const seen = await as('authenticated', OWNER, async () => {
      await db.query(`insert into saved_facilities (user_id, business_id) values ($1, $2)`, [OWNER, B(1)])
      await db.exec(`select set_config('test.uid', '${U2}', true)`)
      return q('select * from saved_facilities')
    })
    expect(seen).toEqual([])
    await expect(as('authenticated', U2, () => q(`insert into saved_facilities (user_id, business_id) values ($1, $2)`, [OWNER, B(1)])))
      .rejects.toThrow(/row-level security/)
  })
})

describe('healthcare access metrics', () => {
  it('counts a connection only when the provider recorded the visit, and keeps attempts apart', async () => {
    await db.query(`insert into appointments (business_id, status, source, created_at) values
      ($1, 'completed', 'carefind', now()), ($1, 'arrived', 'carefind', now()), ($1, 'pending', 'carefind', now()),
      ($1, 'cancelled', 'carefind', now()), ($1, 'completed', 'carehub', now()),
      ($1, 'completed', 'carefind', now() - interval '40 days')`, [B(1)])
    await db.query(`insert into contact_leads (business_id, channel) values ($1, 'call'), ($1, 'call'), ($1, 'whatsapp')`, [B(1)])
    const [{ m }] = await as('service_role', null, () => q('select healthcare_access_metrics(30) as m'))
    expect(m.period_days).toBe(30)
    expect(m.connections).toEqual({ successful_connections: 2, bookings_requested: 4, bookings_cancelled: 1, call_taps: 2, whatsapp_taps: 1 })
    // Only public listings and active services count; the hidden pharmacy is not a listing.
    expect(m.data_quality.listings).toBe(3)
    expect(m.data_quality.services_listed).toBeGreaterThan(0)
    for (const v of Object.values(m.data_quality)) expect(Number.isInteger(v)).toBe(true)
    await db.query('delete from appointments'); await db.query('delete from contact_leads')
  })

  it('clamps the period', async () => {
    const [{ a, b }] = await as('service_role', null, () => q(`select healthcare_access_metrics(0)->'period_days' as a, healthcare_access_metrics(9999)->'period_days' as b`))
    expect([a, b]).toEqual([1, 365])
  })

  it('is for the service role only', async () => {
    await expect(as('authenticated', OWNER, () => q('select healthcare_access_metrics(30)'))).rejects.toThrow(/permission denied/)
    await expect(as('anon', null, () => q('select healthcare_access_metrics(30)'))).rejects.toThrow(/permission denied/)
  })
})

