// @vitest-environment node
// carehub_20270222_business_product_categories on PGlite, with the live current_business_ids() / is_platform_admin()
// and the live products.reorder_level column (integer, default 5, nullable; read 2026-12-01).
// A business keeps the categories it creates; members of it (and only they) read and add them; the reorder level
// defaults to 1.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const repoFile = (rel) => readFileSync(fileURLToPath(new URL('../../../../../' + rel, import.meta.url)), 'utf8')
const MIGRATION = repoFile('supabase/migrations/carehub_20270222_business_product_categories.sql')

const BIZ = 'a0000000-0000-4000-8000-000000000001'
const BRANCH = 'a0000000-0000-4000-8000-000000000002'
const OTHER = 'b0000000-0000-4000-8000-000000000001'
const OWNER = 'owner@pharm.ng', CASHIER = 'cashier@pharm.ng', STRANGER = 'owner@other.ng', NOBODY = 'shopper@mail.ng'
const UID = { [OWNER]: '10000000-0000-4000-8000-000000000001', [CASHIER]: '10000000-0000-4000-8000-000000000002',
  [STRANGER]: '10000000-0000-4000-8000-000000000003', [NOBODY]: '10000000-0000-4000-8000-000000000004' }

let db
async function as(email, sql) {
  await db.exec('begin')
  try {
    if (email) await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: UID[email], email, role: 'authenticated' })])
    await db.exec(email ? 'set local role authenticated' : 'set local role anon')
    return { rows: (await db.query(sql)).rows }
  } catch (e) {
    return { error: e.message }
  } finally {
    await db.exec('rollback')
  }
}
// Several statements as one person, kept (no rollback), for setting up rows.
async function keep(email, sql) {
  await db.exec('begin')
  await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: UID[email], email, role: 'authenticated' })])
  await db.exec('set local role authenticated')
  await db.exec(sql)
  await db.exec('commit')
}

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
    grant execute on function current_business_ids(), is_platform_admin() to authenticated;
    create table products (id uuid primary key default gen_random_uuid(), business_id uuid references businesses(id), name text not null, category text,
      stock integer default 0, reorder_level integer default 5);
    grant select, insert, update, delete on products to authenticated;
    insert into businesses (id, name, email, parent_business_id) values
      ('${BIZ}', 'Pharm', '${OWNER}', null), ('${BRANCH}', 'Pharm Yaba', 'yaba@pharm.ng', '${BIZ}'), ('${OTHER}', 'Other', '${STRANGER}', null);
    insert into staff (business_id, full_name, email, role) values ('${BIZ}', 'Bisi Cashier', '${CASHIER}', 'Cashier');
  `)
  await db.exec(MIGRATION)
  await keep(OWNER, `insert into business_product_categories (business_id, name) values ('${BIZ}', 'Blood tonics')`)
  await keep(STRANGER, `insert into business_product_categories (business_id, name) values ('${OTHER}', 'Their secret line')`)
})

const list = `select business_id, name from business_product_categories order by name`

describe('business product categories (carehub_20270222)', () => {
  it('the owner and staff read their business\'s categories, and only theirs', async () => {
    expect((await as(OWNER, list)).rows).toEqual([{ business_id: BIZ, name: 'Blood tonics' }])
    expect((await as(CASHIER, list)).rows).toEqual([{ business_id: BIZ, name: 'Blood tonics' }])
    expect((await as(STRANGER, list)).rows).toEqual([{ business_id: OTHER, name: 'Their secret line' }])
    expect((await as(NOBODY, list)).rows).toEqual([])
  })

  it('staff can add a category; it records who added it', async () => {
    const r = await as(CASHIER, `insert into business_product_categories (business_id, name) values ('${BIZ}', 'Anti-malaria') returning name, created_by`)
    expect(r.error).toBeUndefined()
    expect(r.rows).toEqual([{ name: 'Anti-malaria', created_by: UID[CASHIER] }])
  })

  it('the owner can add one for a branch', async () => {
    const r = await as(OWNER, `insert into business_product_categories (business_id, name) values ('${BRANCH}', 'Cough syrups') returning name`)
    expect(r.error).toBeUndefined()
  })

  it('one per name per business, ignoring case; another business may use the same name', async () => {
    const dup = await as(OWNER, `insert into business_product_categories (business_id, name) values ('${BIZ}', 'BLOOD TONICS')`)
    expect(dup.error).toMatch(/duplicate key/)
    const theirs = await as(STRANGER, `insert into business_product_categories (business_id, name) values ('${OTHER}', 'Blood tonics') returning name`)
    expect(theirs.error).toBeUndefined()
  })

  it('cannot add to another business, or claim to be someone else', async () => {
    const r = await as(STRANGER, `insert into business_product_categories (business_id, name) values ('${BIZ}', 'Spam')`)
    expect(r.error).toMatch(/row-level security/)
    const n = await as(NOBODY, `insert into business_product_categories (business_id, name) values ('${BIZ}', 'Spam')`)
    expect(n.error).toMatch(/row-level security/)
    const forged = await as(CASHIER, `insert into business_product_categories (business_id, name, created_by) values ('${BIZ}', 'Forged', '${UID[OWNER]}')`)
    expect(forged.error).toMatch(/row-level security/)
  })

  it('refuses blank, untrimmed, over-long or control-character names', async () => {
    for (const bad of ['', '  ', ' Tonic', 'Tonic ', 'x'.repeat(61), 'Tab\tbed']) {
      const r = await as(OWNER, `insert into business_product_categories (business_id, name) values ('${BIZ}', '${bad}')`)
      expect(r.error, JSON.stringify(bad)).toMatch(/check constraint/)
    }
  })

  it('members cannot rename or remove a category; anon cannot read', async () => {
    expect((await as(OWNER, `update business_product_categories set name = 'X'`)).error).toMatch(/permission denied/)
    expect((await as(OWNER, `delete from business_product_categories`)).error).toMatch(/permission denied/)
    expect((await as(null, list)).error).toMatch(/permission denied/)
  })

  it('a product created without a reorder level gets 1; a 0 stays 0', async () => {
    const r = await as(OWNER, `insert into products (business_id, name) values ('${BIZ}', 'New') returning reorder_level`)
    expect(r.rows).toEqual([{ reorder_level: 1 }])
    const z = await as(OWNER, `insert into products (business_id, name, reorder_level) values ('${BIZ}', 'Zero', 0) returning reorder_level`)
    expect(z.rows).toEqual([{ reorder_level: 0 }])
  })

  it('re-running the migration changes nothing', async () => {
    await db.exec(MIGRATION)
    expect((await as(OWNER, list)).rows).toEqual([{ business_id: BIZ, name: 'Blood tonics' }])
  })
})
