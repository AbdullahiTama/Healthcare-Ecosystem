// @vitest-environment node
// carefind_20270321_close_anon_business_columns on PGlite, over the live grant shape. CODE_AUDIT A154.
//
// What it proves: after the migration anon can no longer select or filter on the seven private columns, while every
// column CareFind's public screens read (FacilityCard, facility search, the product embed) still works for anon and
// RLS still hides unlisted rows; signed-in reads are unchanged; and the migration refuses to run, changing nothing,
// when a column is missing or a broader grant would keep the columns readable.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { repoFile } from './catalogueDb.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATION = repoFile('supabase/migrations/carefind_20270321_close_anon_business_columns.sql')

const PRIVATE = ['owner', 'email', 'plan', 'plan_expires_at', 'referring_agent_id', 'referral_code_used', 'consultation_medium_link']
// What CareFind reads without a sign-in (healthcareRepository FACILITY_COLUMNS and the carefind_products embed).
const PUBLIC_READ = 'id, name, business_type, city, state, cover_url, booking_enabled, latitude, longitude, lat, lng, whatsapp, phone, show_prices'

let db
async function freshDb({ extraSql = '' } = {}) {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    grant usage on schema public to anon, authenticated;
    create table businesses (id int primary key, name text, owner text, email text, phone text, whatsapp text,
      business_type text, city text, state text, cover_url text, booking_enabled boolean, latitude float8, longitude float8,
      lat float8, lng float8, show_prices boolean, status text, visible_on_carefind boolean, plan text,
      plan_expires_at timestamptz, referring_agent_id uuid, referral_code_used text, consultation_medium_link text,
      password text, is_platform_admin boolean);
    alter table businesses enable row level security;
    create policy "public can view active visible businesses" on businesses for select using (status = 'active' and visible_on_carefind = true);
    insert into businesses (id, name, owner, email, phone, business_type, city, state, status, visible_on_carefind, plan, consultation_medium_link)
      values (1, 'Yaba Pharmacy', 'Ada Obi', 'owner@example.test', '0800', 'pharmacy', 'Yaba', 'Lagos', 'active', true, 'pro', 'https://meet.example.test/x'),
             (2, 'Hidden Clinic', 'B', 'b@example.test', '0801', 'clinic', 'Yaba', 'Lagos', 'active', false, 'free', null);
    -- As carehub_20260808: anon gets every column but password and is_platform_admin; authenticated gets the table.
    grant select (id, name, owner, email, phone, whatsapp, business_type, city, state, cover_url, booking_enabled, latitude,
      longitude, lat, lng, show_prices, status, visible_on_carefind, plan, plan_expires_at, referring_agent_id,
      referral_code_used, consultation_medium_link) on businesses to anon;
    grant select on businesses to authenticated;
    ${extraSql}
  `)
}
const as = async (role, sql) => {
  await db.exec(`set role ${role}`)
  try { return (await db.query(sql)).rows } finally { await db.exec('reset role') }
}
const canRead = (role, col) => db.query(`select has_column_privilege('${role}', 'businesses', '${col}', 'SELECT') as ok`).then((r) => r.rows[0].ok)

describe('A154: private business columns closed to anon', () => {
  beforeEach(() => freshDb())

  it('anon reads every column CareFind shows, and still only listed facilities', async () => {
    await db.exec(MIGRATION)
    const rows = await as('anon', `select ${PUBLIC_READ} from businesses order by id`)
    expect(rows.map((r) => r.name)).toEqual(['Yaba Pharmacy'])
  })

  it('anon can no longer select any private column', async () => {
    await db.exec(MIGRATION)
    for (const col of PRIVATE) {
      expect(await canRead('anon', col)).toBe(false)
      await expect(as('anon', `select ${col} from businesses`)).rejects.toThrow(/permission denied/)
    }
  })

  it('anon can no longer filter on the email (no guessing it one row at a time)', async () => {
    await db.exec(MIGRATION)
    await expect(as('anon', "select id from businesses where email = 'owner@example.test'")).rejects.toThrow(/permission denied/)
  })

  it('signed-in reads are unchanged (CareHub looks up its business by email)', async () => {
    await db.exec(MIGRATION)
    const rows = await as('authenticated', "select owner, email, plan from businesses where email = 'owner@example.test'")
    expect(rows).toEqual([{ owner: 'Ada Obi', email: 'owner@example.test', plan: 'pro' }])
  })

  it('can run twice', async () => {
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    expect(await canRead('anon', 'email')).toBe(false)
    expect(await canRead('anon', 'name')).toBe(true)
  })
})

describe('A154: the migration refuses to look done when it is not', () => {
  it('fails, changing nothing, when a column was renamed', async () => {
    await freshDb({ extraSql: 'alter table businesses rename column referral_code_used to referral_code;' })
    await expect(db.exec(MIGRATION)).rejects.toThrow(/expected column\(s\) not found.*referral_code_used/)
    expect(await canRead('anon', 'email')).toBe(true)
  })

  it('fails, changing nothing, when anon holds the whole table', async () => {
    await freshDb({ extraSql: 'grant select on businesses to anon;' })
    await expect(db.exec(MIGRATION)).rejects.toThrow(/table-level SELECT/)
    expect(await canRead('anon', 'email')).toBe(true)
  })

  it('fails, changing nothing, when PUBLIC still grants a column', async () => {
    await freshDb({ extraSql: 'grant select (email) on businesses to public;' })
    await expect(db.exec(MIGRATION)).rejects.toThrow(/still read public\.businesses column\(s\): email/)
    expect(await canRead('anon', 'owner')).toBe(true)
  })
})
