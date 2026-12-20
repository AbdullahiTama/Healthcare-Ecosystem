// @vitest-environment node
// carefind_20270323_my_carefind_businesses on PGlite. CODE_AUDIT A155.
//
// What it proves: the caller gets exactly their own businesses (owner by account email, its branches, active staff
// membership, approved CareFind claims), each once and labelled; never someone else's, a pending or rejected claim, or
// a deleted business; hidden ones are included; no private column is returned; anon cannot call it; and it keeps
// working when the caller can read no business row at all (A154 step 4).
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { repoFile } from './catalogueDb.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATION = repoFile('supabase/migrations/carefind_20270323_my_carefind_businesses.sql')

const id = (n) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const user = (n) => `u0000000-0000-4000-8000-${String(n).padStart(12, '0')}`.replace(/^u/, 'a')
const ADA = { uid: user(1), email: 'ada@x.test' }      // owns 1 (and its branch 2) and hidden 3; staff at 4; claimed 5
const STRANGER = { uid: user(9), email: 'nobody@x.test' }

let db
async function call(role, who) {
  await db.exec(`set role ${role}`)
  await db.query("select set_config('request.jwt.claims', $1, false)", [who ? JSON.stringify({ sub: who.uid, email: who.email }) : ''])
  try { return (await db.query('select * from my_carefind_businesses()')).rows } finally { await db.exec('reset role') }
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.email() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::json->>'email' $$;
    create function auth.uid() returns uuid language sql stable as $$ select (nullif(current_setting('request.jwt.claims', true), '')::json->>'sub')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    create table businesses (id uuid primary key, name text, business_type text, cover_url text, email text, owner text, plan text,
      parent_business_id uuid, branch_depth_limit int default 1, status text default 'active', visible_on_carefind boolean default true,
      deleted_at timestamptz);
    alter table businesses enable row level security;  -- no policy at all: the caller can read no row (A154 step 4 and more)
    create table staff (id serial primary key, business_id uuid, email text, status text);
    create table business_claims (id serial primary key, user_id uuid, business_id uuid, status text);
    -- Stand-in for current_business_ids (carehub_20261219): owners by email with branches, active staff by email.
    create function current_business_ids() returns setof uuid language sql stable security definer as $$
      with recursive visible as (
        select b.id, b.branch_depth_limit, 0 as depth from businesses b where lower(b.email) = lower(auth.email())
        union all
        select c.id, c.branch_depth_limit, v.depth + 1 from businesses c join visible v on c.parent_business_id = v.id where v.depth < v.branch_depth_limit
      )
      select id from visible
      union
      select s.business_id from staff s where lower(s.email) = lower(auth.email()) and s.status = 'active' $$;
    insert into businesses (id, name, business_type, email, owner, plan, parent_business_id, visible_on_carefind, deleted_at) values
      ('${id(1)}', 'Ada Pharmacy', 'pharmacy', 'ADA@x.test', 'Ada', 'pro', null, true, null),
      ('${id(2)}', 'Ada Pharmacy Ikeja', 'pharmacy', 'branch@x.test', 'Ada', 'pro', '${id(1)}', true, null),
      ('${id(3)}', 'Ada Hidden Clinic', 'clinic', 'ada@x.test', 'Ada', 'free', null, false, null),
      ('${id(4)}', 'Where Ada Works', 'hospital', 'boss@x.test', 'Boss', 'pro', null, true, null),
      ('${id(5)}', 'Ada Claimed Lab', 'laboratory', 'lab@x.test', 'Lab', 'free', null, true, null),
      ('${id(6)}', 'Pending Claim', 'pharmacy', 'p@x.test', 'P', 'free', null, true, null),
      ('${id(7)}', 'Someone Else', 'pharmacy', 'else@x.test', 'E', 'pro', null, true, null),
      ('${id(8)}', 'Ada Deleted', 'pharmacy', 'ada@x.test', 'Ada', 'free', null, true, now()),
      ('${id(9)}', 'Left Job', 'clinic', 'old@x.test', 'O', 'free', null, true, null);
    insert into staff (business_id, email, status) values ('${id(4)}', 'ada@x.test', 'active'), ('${id(9)}', 'ada@x.test', 'inactive');
    insert into business_claims (user_id, business_id, status) values
      ('${ADA.uid}', '${id(5)}', 'approved'), ('${ADA.uid}', '${id(6)}', 'pending'),
      ('${ADA.uid}', '${id(1)}', 'approved'),  -- also the owner: listed once, as owner
      ('${STRANGER.uid}', '${id(7)}', 'rejected');
  `)
  await db.exec(MIGRATION)
})

describe('my_carefind_businesses (A155)', () => {
  it("returns exactly the caller's businesses, once each, owners first", async () => {
    const rows = await call('authenticated', ADA)
    expect(rows.map((r) => [r.name, r.relation])).toEqual([
      ['Ada Hidden Clinic', 'owner'],
      ['Ada Pharmacy', 'owner'],
      ['Ada Pharmacy Ikeja', 'team'],  // a branch of her business: reached through current_business_ids
      ['Where Ada Works', 'team'],
      ['Ada Claimed Lab', 'claim'],
    ])
  })

  it('includes a hidden business (her own view) and leaves out deleted ones', async () => {
    const rows = await call('authenticated', ADA)
    expect(rows.find((r) => r.name === 'Ada Hidden Clinic')).toMatchObject({ visible_on_carefind: false })
    expect(rows.map((r) => r.name)).not.toContain('Ada Deleted')
  })

  it('returns no private field', async () => {
    const [row] = await call('authenticated', ADA)
    expect(Object.keys(row).sort()).toEqual(['business_type', 'cover_url', 'id', 'name', 'relation', 'status', 'visible_on_carefind'])
  })

  it('gives a stranger nothing, even with a rejected claim', async () => {
    expect(await call('authenticated', STRANGER)).toEqual([])
  })

  it('gives a signed-out caller nothing, and anon may not call it', async () => {
    expect(await call('authenticated', null)).toEqual([])
    await expect(call('anon', null)).rejects.toThrow(/permission denied/)
  })
})
