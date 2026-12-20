// @vitest-environment node
// carefind_20270324_post_identity_guard on PGlite. CODE_AUDIT A156.
//
// What it proves: a signed-in user can post as a business only if it is theirs (owner, team, approved claim) and as a
// staff position only with an approved claim on it; the name and title shown always come from the database, never the
// client; anything else is refused with a plain message; a personal post carries no identity; the older composer's
// posting_as_business_id goes through the same check; editing an old post's text is not re-checked, changing its
// identity is; server writes are not checked.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { repoFile } from './catalogueDb.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const id = (n) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ADA = { uid: 'a0000000-0000-4000-8000-000000000001', email: 'ada@x.test' }
const EVE = { uid: 'a0000000-0000-4000-8000-000000000002', email: 'eve@x.test' }
const STAFF_OK = id(51)       // Ada's approved staff claim
const STAFF_PENDING = id(52)  // Ada's pending staff claim

let db
async function as(who, sql, params = []) {
  await db.exec('set role authenticated')
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: who.uid, email: who.email })])
  try { return (await db.query(sql, params)).rows } finally { await db.exec('reset role') }
}
const post = (who, fields) => {
  const cols = ['user_id', 'content', ...Object.keys(fields)]
  const vals = [who.uid, 'Hello', ...Object.values(fields)]
  return as(who, `insert into posts (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})
    returning posted_as_type, posted_as_id, posted_as_name, posted_as_title, posting_as_business_id`, vals).then((r) => r[0])
}
const REFUSED = /You can only post as a business or position you manage/

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.email() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::json->>'email' $$;
    create function auth.uid() returns uuid language sql stable as $$ select (nullif(current_setting('request.jwt.claims', true), '')::json->>'sub')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    create table businesses (id uuid primary key, name text, business_type text, cover_url text, email text,
      parent_business_id uuid, branch_depth_limit int default 1, status text default 'active',
      visible_on_carefind boolean default true, deleted_at timestamptz);
    alter table businesses enable row level security;
    create table staff (id uuid primary key, business_id uuid, email text, full_name text, public_title text, status text default 'active');
    alter table staff enable row level security;
    create table staff_claims (id serial primary key, user_id uuid, staff_id uuid, status text);
    create table business_claims (id serial primary key, user_id uuid, business_id uuid, status text);
    create function current_business_ids() returns setof uuid language sql stable security definer as $$
      select id from businesses where lower(email) = lower(auth.email())
      union select s.business_id from staff s where lower(s.email) = lower(auth.email()) and s.status = 'active' $$;
    create table posts (id serial primary key, user_id uuid not null, content text,
      posted_as_type text, posted_as_id uuid, posted_as_name text, posted_as_title text,
      posting_as_business_id uuid references businesses(id) on delete set null);
    alter table posts enable row level security;
    create policy "own post insert" on posts for insert to authenticated with check (auth.uid() = user_id);
    create policy "own post update" on posts for update to authenticated using (auth.uid() = user_id);
    create policy "read posts" on posts for select using (true);
    grant select, insert, update on posts to authenticated;
    grant usage on sequence posts_id_seq to authenticated;
    insert into businesses (id, name, email, deleted_at) values
      ('${id(1)}', 'Ada Pharmacy', 'ada@x.test', null),
      ('${id(2)}', 'Claimed Lab', 'lab@x.test', null),
      ('${id(3)}', 'General Hospital', 'gh@x.test', null),
      ('${id(4)}', 'Someone Else Clinic', 'else@x.test', null),
      ('${id(5)}', 'Ada Closed Shop', 'ada@x.test', now());
    insert into business_claims (user_id, business_id, status) values ('${ADA.uid}', '${id(2)}', 'approved');
    insert into staff (id, business_id, full_name, public_title) values
      ('${STAFF_OK}', '${id(3)}', 'Ada Obi', 'Senior Pharmacist'), ('${STAFF_PENDING}', '${id(4)}', 'Ada Obi', 'Nurse');
    insert into staff_claims (user_id, staff_id, status) values
      ('${ADA.uid}', '${STAFF_OK}', 'approved'), ('${ADA.uid}', '${STAFF_PENDING}', 'pending');
  `)
  await db.exec(repoFile('supabase/migrations/carefind_20270323_my_carefind_businesses.sql'))
  await db.exec(repoFile('supabase/migrations/carefind_20270324_post_identity_guard.sql'))
})

describe('posting as a business (A156)', () => {
  it("as the user's own business: allowed, with the business's real name whatever the client sent", async () => {
    const row = await post(ADA, { posted_as_type: 'business', posted_as_id: id(1), posted_as_name: 'Ministry of Health', posted_as_title: 'Official' })
    expect(row).toEqual({ posted_as_type: 'business', posted_as_id: id(1), posted_as_name: 'Ada Pharmacy', posted_as_title: null, posting_as_business_id: id(1) })
  })

  it('as a business the user has an approved claim on: allowed', async () => {
    expect(await post(ADA, { posted_as_type: 'business', posted_as_id: id(2) })).toMatchObject({ posted_as_name: 'Claimed Lab' })
  })

  it("as someone else's business: refused", async () => {
    await expect(post(EVE, { posted_as_type: 'business', posted_as_id: id(1), posted_as_name: 'Ada Pharmacy' })).rejects.toThrow(REFUSED)
    await expect(post(ADA, { posted_as_type: 'business', posted_as_id: id(4) })).rejects.toThrow(REFUSED)
  })

  it('as a deleted business: refused', async () => {
    await expect(post(ADA, { posted_as_type: 'business', posted_as_id: id(5) })).rejects.toThrow(REFUSED)
  })

  it("the older composer's posting_as_business_id goes through the same check", async () => {
    expect(await post(ADA, { posting_as_business_id: id(1) })).toMatchObject({ posted_as_type: 'business', posted_as_id: id(1), posted_as_name: 'Ada Pharmacy' })
    await expect(post(EVE, { posting_as_business_id: id(1) })).rejects.toThrow(REFUSED)
  })
})

describe('posting as a staff position (A156)', () => {
  it('with an approved claim: allowed, name and title from the database', async () => {
    const row = await post(ADA, { posted_as_type: 'staff', posted_as_id: STAFF_OK, posted_as_name: 'Chief Medical Director', posted_as_title: 'CMD' })
    expect(row).toEqual({ posted_as_type: 'staff', posted_as_id: STAFF_OK, posted_as_name: 'General Hospital', posted_as_title: 'Senior Pharmacist', posting_as_business_id: null })
  })

  it('with a pending claim, or none: refused', async () => {
    await expect(post(ADA, { posted_as_type: 'staff', posted_as_id: STAFF_PENDING })).rejects.toThrow(REFUSED)
    await expect(post(EVE, { posted_as_type: 'staff', posted_as_id: STAFF_OK })).rejects.toThrow(REFUSED)
  })
})

describe('everything else', () => {
  it('a personal post carries no identity, even if the client sends a name', async () => {
    expect(await post(EVE, { posted_as_name: 'Ada Pharmacy', posted_as_title: 'Owner' })).toEqual({
      posted_as_type: null, posted_as_id: null, posted_as_name: null, posted_as_title: null, posting_as_business_id: null,
    })
  })

  it('an unknown identity type, or a type without an id, is refused', async () => {
    await expect(post(ADA, { posted_as_type: 'ministry', posted_as_id: id(1) })).rejects.toThrow(REFUSED)
    await expect(post(ADA, { posted_as_type: 'business' })).rejects.toThrow(REFUSED)
  })

  it('editing text is not re-checked; changing the identity is', async () => {
    // A legacy post whose identity can no longer be verified, written by the server.
    const [{ id: legacy }] = (await db.query(
      `insert into posts (user_id, content, posted_as_type, posted_as_id, posted_as_name) values ($1, 'old', 'staff', $2, 'Old Clinic') returning id`,
      [EVE.uid, id(99)])).rows
    await as(EVE, 'update posts set content = $1 where id = $2', ['edited', legacy])
    expect((await db.query('select content, posted_as_name from posts where id = $1', [legacy])).rows[0]).toEqual({ content: 'edited', posted_as_name: 'Old Clinic' })
    await expect(as(EVE, 'update posts set posted_as_name = $1 where id = $2', ['Ada Pharmacy', legacy])).rejects.toThrow(REFUSED)
    await expect(as(EVE, "update posts set posted_as_type = 'business', posted_as_id = $1 where id = $2", [id(1), legacy])).rejects.toThrow(REFUSED)
  })

  it('a user can switch their own post to a business of theirs, and the name is filled in', async () => {
    const [{ id: pid }] = await as(ADA, `insert into posts (user_id, content) values ($1, 'x') returning id`, [ADA.uid])
    await as(ADA, "update posts set posted_as_type = 'business', posted_as_id = $1, posted_as_name = 'Fake' where id = $2", [id(1), pid])
    expect((await db.query('select posted_as_name from posts where id = $1', [pid])).rows[0].posted_as_name).toBe('Ada Pharmacy')
  })

  it('server writes are not checked', async () => {
    const { rows } = await db.query(
      `insert into posts (user_id, content, posted_as_type, posted_as_id, posted_as_name) values ($1, 'imported', 'business', $2, 'Imported Name') returning posted_as_name`,
      [EVE.uid, id(4)])
    expect(rows[0].posted_as_name).toBe('Imported Name')
  })

  it('carefind_post_identity only answers about the caller', async () => {
    expect(await as(ADA, "select * from carefind_post_identity('business', $1)", [id(1)])).toEqual([{ name: 'Ada Pharmacy', title: null }])
    await expect(as(EVE, "select * from carefind_post_identity('business', $1)", [id(1)])).rejects.toThrow(REFUSED)
  })
})
