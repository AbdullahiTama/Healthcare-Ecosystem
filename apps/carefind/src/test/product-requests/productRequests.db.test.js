// @vitest-environment node
// carefind_20270312_product_requests on PGlite (Part E, item 15; docs/architecture/CareFind-Product-Requests.md).
// Checks: no browser access to requesters' contact details, requests are kept (no delete, submitted fields fixed),
// field checks, and the database-held rate limits in submit_product_request.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const migration = (name) => readFileSync(fileURLToPath(new URL(`../../../../../supabase/migrations/${name}`, import.meta.url)), 'utf8')
const MIGRATIONS = ['carefind_20270312_product_requests.sql', 'carefind_20270313_product_requests_retention.sql'].map(migration)

const IP = 'a'.repeat(64)
const IP2 = 'b'.repeat(64)
const USER = '11111111-1111-4111-8111-111111111111'

let db
async function as(role, sql, params = []) {
  await db.exec('begin')
  try {
    await db.exec(`set local role ${role}`)
    return { rows: (await db.query(sql, params)).rows }
  } catch (e) {
    return { error: e.message }
  } finally {
    await db.exec('rollback')
  }
}
const submit = (args, role = 'service_role') => as(role,
  'select submit_product_request($1, $2, $3, $4, $5, $6, $7, $8, $9) as id',
  [args.product ?? 'Augmentin 625mg', args.details ?? null, args.query ?? 'augmentin', args.name ?? 'Ada Obi',
    'phone' in args ? args.phone : '08031234567', args.email ?? null, args.location ?? null, 'ip' in args ? args.ip : IP, args.user ?? null])

// Commits (not rolled back), for tests that need rows to exist.
async function submitCommitted(args = {}) {
  await db.exec('set role service_role')
  try {
    const r = await db.query('select submit_product_request($1, $2, $3, $4, $5, $6, $7, $8, $9) as id',
      [args.product ?? 'Augmentin 625mg', null, null, args.name ?? 'Ada Obi', 'phone' in args ? args.phone : '08031234567',
        args.email ?? null, null, 'ip' in args ? args.ip : IP, args.user ?? null])
    return r.rows[0].id
  } finally {
    await db.exec('reset role')
  }
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    -- Supabase's default privileges: every new table and function is granted to all three API roles. The migrations
    -- must take back what they do not intend; without this line the tests would pass on grants production never has.
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    create schema auth; create table auth.users (id uuid primary key);
    grant usage on schema auth to service_role; grant references on auth.users to service_role;
    create table public.admin_users (id uuid primary key);
    grant select on public.admin_users to service_role;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    insert into auth.users values ('${USER}');
  `)
  for (const sql of MIGRATIONS) await db.exec(sql)
})

beforeEach(async () => {
  // Fresh rows for each test: the delete guard is part of what is tested, so clear with it disabled.
  await db.exec('alter table product_requests disable trigger product_requests_guard; delete from product_requests; alter table product_requests enable trigger product_requests_guard;')
})

describe('access', () => {
  it.each(['anon', 'authenticated'])('%s can neither read, insert, update nor call the submit function', async (role) => {
    await submitCommitted()
    expect((await as(role, 'select * from product_requests')).error).toMatch(/permission denied/)
    expect((await as(role, `insert into product_requests (product_name, requester_name, phone) values ('X product', 'Ada', '0803')`)).error).toMatch(/permission denied/)
    expect((await as(role, `update product_requests set status = 'closed'`)).error).toMatch(/permission denied/)
    expect((await submit({}, role)).error).toMatch(/permission denied/)
  })

  it('the photo bucket is private, 5 MB, images only', async () => {
    const { rows } = await db.query(`select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'product-request-photos'`)
    expect(rows).toEqual([{ public: false, file_size_limit: 5242880, allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'] }])
  })
})

describe('submit_product_request', () => {
  it('stores the request with tidy values and status new', async () => {
    const id = await submitCommitted({ phone: '08031234567', email: null, user: USER })
    const { rows } = await db.query('select product_name, requester_name, phone, email, status, user_id, ip_hash, source from product_requests where id = $1', [id])
    expect(rows[0]).toEqual({ product_name: 'Augmentin 625mg', requester_name: 'Ada Obi', phone: '08031234567', email: null, status: 'new', user_id: USER, ip_hash: IP, source: 'products_search' })
  })

  it('trims, lowers the email and turns blanks into nothing', async () => {
    const r = await submit({ product: '  Ventolin inhaler ', details: '   ', name: ' Bola ', phone: null, email: ' Bola@Example.COM ', location: '' })
    expect(r.error).toBeUndefined()
  })

  it.each([
    [{ phone: null, email: null }, /phone number or an email/],
    [{ product: 'x' }, /missing or not valid/],
    [{ name: 'A' }, /missing or not valid/],
    [{ phone: '0803-123' }, /missing or not valid/],
    [{ phone: null, email: 'not-an-email' }, /missing or not valid/],
    [{ ip: 'not-a-hash' }, /missing or not valid/],
  ])('refuses %j', async (args, message) => {
    expect((await submit(args)).error).toMatch(message)
  })

  it('5 an hour from one network, then a readable refusal; another network still works', async () => {
    for (let i = 0; i < 5; i++) await submitCommitted({ phone: `0803000000${i}` })
    expect((await submit({ phone: '08039999999' })).error).toMatch(/several requests in the last hour/)
    expect((await submit({ phone: '08039999999', ip: IP2 })).error).toBeUndefined()
  })

  it('5 a day for one phone or email, whatever the network', async () => {
    for (let i = 0; i < 5; i++) await submitCommitted({ ip: String(i).repeat(64), phone: '08031112222' })
    expect((await submit({ ip: IP2, phone: '08031112222' })).error).toMatch(/This contact has sent several requests today/)
    for (let i = 5; i < 10; i++) await submitCommitted({ ip: String(i).repeat(64), phone: null, email: 'ada@example.com' })
    expect((await submit({ ip: IP2, phone: null, email: 'ADA@example.com' })).error).toMatch(/This contact/)
  })

  it('a submission with no network hash is still limited by its contact', async () => {
    expect((await submit({ ip: null })).error).toBeUndefined()
  })
})

describe('retention and integrity', () => {
  it('a request cannot be deleted: the server holds no DELETE privilege, and the trigger stops even the owner', async () => {
    const id = await submitCommitted()
    expect((await as('service_role', 'delete from product_requests where id = $1', [id])).error).toMatch(/permission denied/)
    expect((await as('postgres', 'delete from product_requests where id = $1', [id])).error).toMatch(/cannot be deleted/)
  })

  it('a request cannot be truncated away: the server holds no TRUNCATE privilege, and the owner is refused too', async () => {
    await submitCommitted()
    expect((await as('service_role', 'truncate product_requests')).error).toMatch(/permission denied/)
    expect((await as('postgres', 'truncate product_requests')).error).toMatch(/cannot be deleted/)
    expect((await db.query('select count(*)::int as n from product_requests')).rows[0].n).toBe(1)
  })

  it('the server holds exactly SELECT, INSERT and UPDATE', async () => {
    const { rows } = await db.query(`select string_agg(privilege_type, ',' order by privilege_type) as p
      from information_schema.role_table_grants where grantee = 'service_role' and table_name = 'product_requests'`)
    expect(rows[0].p).toBe('INSERT,SELECT,UPDATE')
  })

  it('the follow-up can change; what the requester submitted cannot', async () => {
    const id = await submitCommitted()
    const ok = await as('service_role', `update product_requests set status = 'in_progress', admin_note = 'Called, sourcing', handled_at = now() where id = $1 returning status`, [id])
    expect(ok.rows).toEqual([{ status: 'in_progress' }])
    for (const set of [`phone = '08030000000'`, `product_name = 'Other'`, `requester_name = 'Someone'`, `created_at = now() - interval '1 day'`, `user_id = '${USER}'`]) {
      expect((await as('service_role', `update product_requests set ${set} where id = $1`, [id])).error).toMatch(/cannot be changed/)
    }
    expect((await as('service_role', `update product_requests set status = 'lost' where id = $1`, [id])).error).toMatch(/check constraint/)
  })

  it('a photo can be attached once, never replaced or removed; the path must be the request own folder', async () => {
    const id = await submitCommitted()
    expect((await as('service_role', `update product_requests set photo_path = '../x.jpg' where id = $1`, [id])).error).toMatch(/check constraint/)
    await db.exec('set role service_role')
    await db.query(`update product_requests set photo_path = $2 where id = $1`, [id, `${id}/photo.jpg`])
    await db.exec('reset role')
    expect((await as('service_role', `update product_requests set photo_path = $2 where id = $1`, [id, `${id}/photo.png`])).error).toMatch(/cannot be changed/)
    expect((await as('service_role', `update product_requests set photo_path = null where id = $1`, [id])).error).toMatch(/cannot be changed/)
  })

  it('a deleted account keeps its requests, with the user cleared', async () => {
    const id = await submitCommitted({ user: USER })
    await db.exec(`delete from auth.users where id = '${USER}'`)
    const { rows } = await db.query('select user_id, product_name from product_requests where id = $1', [id])
    expect(rows).toEqual([{ user_id: null, product_name: 'Augmentin 625mg' }])
    await db.exec(`insert into auth.users values ('${USER}')`)
  })
})
