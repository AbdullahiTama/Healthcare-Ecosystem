// @vitest-environment node
// carefind_20270311_stories_promotions_hardening on PGlite (CODE_AUDIT A100, A101). stories and promotions carry the
// live columns, policies and grants read 2026-12-08; increment_story_view and is_platform_admin are the live
// definitions (is_platform_admin reads businesses by auth.email()). The migration file runs unchanged.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATION = readFileSync(fileURLToPath(new URL('../../../../../supabase/migrations/carefind_20270311_stories_promotions_hardening.sql', import.meta.url)), 'utf8')

const MEMBER = '10000000-0000-4000-8000-000000000001'
const OTHER = '20000000-0000-4000-8000-000000000002'
const PLATFORM_STORY = 'a0000000-0000-4000-8000-00000000000a'
const EXPIRED_STORY = 'b0000000-0000-4000-8000-00000000000b'
const MEMBER_STORY = 'c0000000-0000-4000-8000-00000000000c'

let db
async function as(who, sql, params = [], { email } = {}) {
  await db.exec('begin')
  try {
    if (who === 'anon') await db.exec('set local role anon')
    else if (who === 'service') await db.exec('set local role service_role')
    else {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: who, role: 'authenticated', email })])
      await db.exec('set local role authenticated')
    }
    const rows = (await db.query(sql, params)).rows
    await db.exec('rollback')
    return { rows }
  } catch (e) {
    await db.exec('rollback')
    return { error: e.message, code: e.code }
  }
}
const story = async (id) => (await db.query('select title, view_count, expires_at, is_platform from stories where id = $1', [id])).rows[0]

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
    create function auth.email() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'email' $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;

    create table profiles (id uuid primary key);
    create table businesses (id uuid primary key default gen_random_uuid(), email text, is_platform_admin boolean default false);
    create table stories (id uuid primary key default gen_random_uuid(), title text, body text, image_url text, bg_color text default '#0f766e',
      created_at timestamptz default now(), expires_at timestamptz default (now() + interval '24 hours'),
      user_id uuid references profiles (id) on delete cascade, view_count integer default 0, is_platform boolean default false, position integer);
    create table promotions (id uuid primary key default gen_random_uuid(), title text not null, image_url text, link_url text,
      created_at timestamptz default now(), expires_at timestamptz);

    alter table stories enable row level security;
    alter table promotions enable row level security;
    create policy "Anyone can update story views" on stories for update to public using (expires_at > now()) with check (expires_at > now());
    create policy "Public can read active stories" on stories for select to public using (expires_at > now());
    create policy "stories deletable by their own user" on stories for delete to public using (user_id = (select auth.uid()));
    create policy "stories insertable by their own user" on stories for insert to public with check ((user_id = (select auth.uid())) and (is_platform = false));
    create policy "Public reads active promotions" on promotions for select to public using ((expires_at is null) or (expires_at > now()));

    CREATE OR REPLACE FUNCTION public.is_platform_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
    AS $function$ SELECT COALESCE((SELECT is_platform_admin FROM businesses WHERE lower(email) = lower(auth.email())), false) $function$;
    create policy promotions_platform_admin_delete on promotions for delete to authenticated using (is_platform_admin());
    create policy promotions_platform_admin_insert on promotions for insert to authenticated with check (is_platform_admin());

    CREATE OR REPLACE FUNCTION public.increment_story_view(story_id uuid) RETURNS void LANGUAGE sql SET search_path TO 'public'
    AS $function$ update stories set view_count = view_count + 1 where id = story_id; $function$;
    revoke all on function increment_story_view(uuid) from public;
    grant execute on function increment_story_view(uuid) to anon, authenticated, service_role;

    grant all on stories, promotions, businesses, profiles to anon, authenticated, service_role;

    insert into profiles values ('${MEMBER}'), ('${OTHER}');
    insert into businesses (email, is_platform_admin) values ('ops@pharmacy.example', true);
    insert into stories (id, title, is_platform, expires_at) values
      ('${PLATFORM_STORY}', 'Vaccination week', true, now() + interval '20 hours'),
      ('${EXPIRED_STORY}', 'Old news', true, now() - interval '1 hour');
    insert into stories (id, title, user_id, expires_at) values ('${MEMBER_STORY}', 'My day', '${MEMBER}', now() + interval '5 hours');
    insert into promotions (title, expires_at) values ('Running', now() + interval '3 days'), ('Ended', now() - interval '1 day'), ('No end', null);
  `)
})

describe('before the migration (the live state)', () => {
  it('a signed-out visitor can rewrite a platform story and push its expiry years ahead', async () => {
    const r = await as('anon', `update stories set title = 'Defaced', expires_at = now() + interval '10 years' where id = '${PLATFORM_STORY}' returning title`)
    expect(r.rows).toEqual([{ title: 'Defaced' }])
  })

  it('a business flagged is_platform_admin can insert a promotion outside the admin console', async () => {
    const r = await as(MEMBER, "insert into promotions (title) values ('Mine') returning title", [], { email: 'ops@pharmacy.example' })
    expect(r.rows).toEqual([{ title: 'Mine' }])
  })
})

describe('after the migration', () => {
  beforeAll(async () => { await db.exec(MIGRATION) })

  it('nobody but the service role can update a story', async () => {
    for (const who of ['anon', MEMBER]) {
      const r = await as(who, `update stories set title = 'Defaced' where id = '${PLATFORM_STORY}'`)
      expect(r.error, who).toMatch(/permission denied/)
    }
    const own = await as(MEMBER, `update stories set title = 'Edited' where id = '${MEMBER_STORY}'`)
    expect(own.error).toMatch(/permission denied/)
    const service = await as('service', `update stories set title = 'Edited by admin' where id = '${PLATFORM_STORY}' returning title`)
    expect(service.rows).toEqual([{ title: 'Edited by admin' }])
  })

  it('anyone can still count a view of an active story, and nothing else changes', async () => {
    const before = await story(PLATFORM_STORY)
    await db.exec('begin')
    await db.exec('set local role anon')
    await db.query('select increment_story_view($1)', [PLATFORM_STORY])
    await db.exec('reset role')
    const after = await story(PLATFORM_STORY)
    await db.exec('rollback')
    expect(after.view_count).toBe(before.view_count + 1)
    expect(after.title).toBe(before.title)
    expect(after.expires_at).toEqual(before.expires_at)
  })

  it('an expired story is not counted', async () => {
    await db.exec('begin')
    await db.exec('set local role authenticated')
    await db.query('select increment_story_view($1)', [EXPIRED_STORY])
    await db.exec('reset role')
    const after = await story(EXPIRED_STORY)
    await db.exec('rollback')
    expect(after.view_count).toBe(0)
  })

  it('members still insert and delete their own stories, and read active ones', async () => {
    const ins = await as(MEMBER, `insert into stories (title, user_id) values ('New', '${MEMBER}') returning title`)
    expect(ins.rows).toEqual([{ title: 'New' }])
    const del = await as(MEMBER, `delete from stories where id = '${MEMBER_STORY}' returning id`)
    expect(del.rows).toHaveLength(1)
    const notMine = await as(OTHER, `delete from stories where id = '${MEMBER_STORY}' returning id`)
    expect(notMine.rows).toHaveLength(0)
    const read = await as('anon', 'select title from stories order by title')
    expect(read.rows.map((r) => r.title)).toEqual(['My day', 'Vaccination week'])
  })

  it('a scheduled promotion is hidden from readers until it starts; ended ones stay hidden', async () => {
    await db.exec(`insert into promotions (title, starts_at, expires_at) values ('Next week', now() + interval '7 days', now() + interval '14 days'),
      ('Started', now() - interval '1 hour', now() + interval '1 day')`)
    const r = await as('anon', 'select title from promotions order by title')
    expect(r.rows.map((x) => x.title)).toEqual(['No end', 'Running', 'Started'])
    const admin = await as('service', 'select count(*)::int n from promotions')
    expect(admin.rows[0].n).toBe(5)
  })

  it('the legacy is_platform_admin path can no longer write promotions', async () => {
    const ins = await as(MEMBER, "insert into promotions (title) values ('Mine')", [], { email: 'ops@pharmacy.example' })
    expect(ins.error).toMatch(/permission denied/)
    const del = await as(MEMBER, 'delete from promotions', [], { email: 'ops@pharmacy.example' })
    expect(del.error).toMatch(/permission denied/)
    for (const sql of ["update promotions set title = 'x'", 'truncate promotions', 'truncate stories']) {
      expect((await as('anon', sql)).error, sql).toMatch(/permission denied/)
    }
  })
})
