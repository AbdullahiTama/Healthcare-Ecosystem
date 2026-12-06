// @vitest-environment node
// carefind_20270306_news_seo on PGlite (plan §6 Phase 5, step 5a; decision D19). Runs the baseline, the editorial
// workflow, the contributors migration and this one unchanged, over the neighbouring tables the contributors test
// uses (live shapes read 2026-12-04/05). Each check runs as anon, a signed-in member or the service role inside a
// rolled-back transaction, unless it sets up data for the checks after it.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const read = (name) => readFileSync(fileURLToPath(new URL(`../../../../../supabase/migrations/${name}`, import.meta.url)), 'utf8')
const BASELINE = read('carefind_20270302_news_baseline.sql')
const WORKFLOW = read('carefind_20270303_news_editorial_workflow.sql')
const CONTRIBUTORS = read('carefind_20270304_news_contributors.sql')
const SEO = read('carefind_20270306_news_seo.sql')

const LEAD = '10000000-0000-4000-8000-000000000001'
const DANIEL = '20000000-0000-4000-8000-000000000002'
const MARY = '30000000-0000-4000-8000-000000000003'
const OUTSIDER = '40000000-0000-4000-8000-000000000004'
const NAMELESS = '50000000-0000-4000-8000-000000000005'
const PERCENT = '60000000-0000-4000-8000-000000000006'
const EDITOR_AUTH = '70000000-0000-4000-8000-000000000007'
const EDITOR = '80000000-0000-4000-8000-000000000008'    // admin_users.id, super_admin
const SHOP_ADMIN = '90000000-0000-4000-8000-000000000009' // admin_users.id, role without News

const body = () => JSON.stringify([{ id: 't1', type: 'text', content: 'Hello world' }])
const GOOD = {
  seo_title: 'Free malaria testing in Kano this week',
  seo_description: 'Three Kano clinics test for malaria free of charge until Friday. Where they are, opening hours and what to bring.',
  seo_keywords: ['malaria', 'kano'],
}

let db
async function as(who, sql, params = [], { keep = false } = {}) {
  await db.exec('begin')
  try {
    if (who === 'anon') {
      await db.exec('set local role anon')
    } else if (who === 'service') {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ role: 'service_role' })])
      await db.exec('set local role service_role')
    } else {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: who, role: 'authenticated' })])
      await db.exec('set local role authenticated')
    }
    const rows = (await db.query(sql, params)).rows
    await db.exec(keep ? 'commit' : 'rollback')
    return { rows }
  } catch (e) {
    await db.exec('rollback')
    return { error: e.message }
  }
}

let headlineNo = 0
const submitNews = (who, opts) =>
  as(who, 'select submit_news($1, $2, $3, $4, $5, $6, $7::uuid[]) as r', [`Clinic opens in Kano ${++headlineNo}`, 'Summary', body(), null, '08012345678', 'a@example.com', []], opts)
const review = (adminId, id, action, fields = {}, reason = null, version = null, opts) =>
  as('service', 'select news_admin_review($1, $2, $3, $4::jsonb, $5, $6) as r', [adminId, id, action, JSON.stringify(fields), reason, version], opts)
const story = async (id) => (await db.query('select * from news where id = $1', [id])).rows[0]
const revisionCount = async (id) => (await db.query('select count(*)::int as n from news_revisions where news_id = $1', [id])).rows[0].n
const age = (id) => db.query("update news set created_at = created_at - interval '2 days' where id = $1", [id])

async function keptStory() {
  const { rows, error } = await submitNews(LEAD, { keep: true })
  if (error) throw new Error(error)
  await age(rows[0].r.id)
  return rows[0].r.id
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;

    create table profiles (id uuid primary key, full_name text, display_name text, avatar_url text, is_verified boolean,
      verification_label text, specialty text, phone text);
    create table businesses (id uuid primary key, name text);
    create table admin_users (id uuid primary key, auth_user_id uuid, email text, full_name text, role text, is_active boolean default true, role_id uuid);
    create table admin_role_permissions (role_id uuid primary key, permissions jsonb);
    create table notifications (id uuid primary key default gen_random_uuid(), recipient_id uuid references profiles(id) on delete cascade,
      actor_id uuid references profiles(id) on delete set null, type text, message text, link text, post_id uuid, read boolean default false,
      created_at timestamptz default now());
    create table admin_audit_log (id bigserial primary key, actor_admin_id uuid, action text not null, target_table text not null,
      target_id text, before jsonb, after jsonb, ip text, ua text, created_at timestamptz not null default now());

    -- Live definition, verbatim (2026-12-04).
    CREATE OR REPLACE FUNCTION public.get_admin_permissions(p_admin_id uuid)
     RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
    AS $function$
    DECLARE v_role text; v_role_id uuid; v_perms jsonb;
    BEGIN
      SELECT role, role_id INTO v_role, v_role_id FROM admin_users WHERE id = p_admin_id;
      IF v_role = 'super_admin' THEN
        RETURN '{"overview":true,"news":true,"shop":true}'::jsonb;
      END IF;
      IF v_role_id IS NOT NULL THEN
        SELECT permissions INTO v_perms FROM admin_role_permissions WHERE role_id = v_role_id;
        IF v_perms IS NOT NULL THEN RETURN v_perms; END IF;
      END IF;
      RETURN '{}'::jsonb;
    END;
    $function$;

    insert into profiles (id, full_name, display_name, avatar_url, is_verified, verification_label, specialty, phone) values
      ('${LEAD}', 'Joseph Bello', 'joseph', null, true, 'Pharmacist', 'Pharmacy', '0800000001'),
      ('${DANIEL}', 'Daniel Okafor', 'dan', 'https://example.org/d.jpg', true, 'Doctor', 'Paediatrics', '0800000002'),
      ('${MARY}', 'Mary Eze', null, null, false, null, null, '0800000003'),
      ('${OUTSIDER}', 'Olu Outsider', null, null, false, null, null, null),
      ('${NAMELESS}', null, '  ', null, false, null, null, null),
      ('${PERCENT}', 'Percent 100% Pure_Name', null, null, false, null, null, null),
      ('${EDITOR_AUTH}', 'Editor', null, null, false, null, null, null);
    insert into admin_role_permissions values ('a0000000-0000-4000-8000-00000000000a', '{"shop": true}');
    insert into admin_users (id, auth_user_id, role, is_active, role_id) values
      ('${EDITOR}', '${EDITOR_AUTH}', 'super_admin', true, null),
      ('${SHOP_ADMIN}', 'b0000000-0000-4000-8000-00000000000b', 'staff', true, 'a0000000-0000-4000-8000-00000000000a');
    -- Live table privileges on profiles (every privilege for client roles; RLS "Anyone can read profiles").
    alter table profiles enable row level security;
    create policy "Anyone can read profiles" on profiles for select using (true);
    grant all on profiles to anon, authenticated, service_role;
  `)
  await db.exec(BASELINE)
  await db.exec('grant all on news, news_reactions, news_comments, saved_news to anon, authenticated, service_role;')
  await db.exec(WORKFLOW)
  await db.exec(CONTRIBUTORS)
  await db.exec(SEO)
})

describe('the new columns', () => {
  it('start empty on every story, so pages use the generated values', async () => {
    const id = await keptStory()
    const s = await story(id)
    expect([s.seo_title, s.seo_description, s.seo_keywords]).toEqual([null, null, null])
  })

  it('are readable on a published story by anyone, and hidden with the story while it is unpublished', async () => {
    const pending = await keptStory()
    const published = await keptStory()
    await review(EDITOR, published, 'approve', GOOD, null, null, { keep: true })
    const anon = await as('anon', 'select id, seo_title, seo_description, seo_keywords from news where id = any($1::uuid[])', [[pending, published]])
    expect(anon.rows).toEqual([{ id: published, ...GOOD }])
    // The writer reads their own unpublished story, columns included (empty until an editor sets them).
    expect((await as(LEAD, 'select seo_title from news where id = $1', [pending])).rows).toEqual([{ seo_title: null }])
  })

  it('cannot be written by clients: not on insert, not on update', async () => {
    const id = await keptStory()
    const insert = await as(LEAD, `insert into news (headline, body, author_id, contact_phone, contact_email, status, seo_title)
      values ('A brand new story', $1, $2, '0801', 'a@example.com', 'pending', 'Search title here')`, [body(), LEAD])
    expect(insert.error).toMatch(/permission denied/)
    for (const who of ['anon', LEAD, OUTSIDER]) {
      expect((await as(who, 'update news set seo_title = $2 where id = $1', [id, 'Search title here'])).error).toMatch(/permission denied/)
      expect((await as(who, 'update news set seo_keywords = $2 where id = $1', [id, ['x1']])).error).toMatch(/permission denied/)
    }
    expect((await story(id)).seo_title).toBeNull()
  })

  it('the checking function is not executable by clients', async () => {
    for (const who of ['anon', LEAD]) {
      expect((await as(who, "select news_seo_problem('x', null, null)")).error).toMatch(/permission denied/)
    }
  })
})

describe('editors set them through news_admin_review', () => {
  it('saves, normalises and returns them; the story itself does not change version, date or history', async () => {
    const id = await keptStory()
    const before = await story(id)
    const revs = await revisionCount(id)
    const { rows, error } = await review(EDITOR, id, 'save', {
      seo_title: '  Free   malaria testing\tin Kano  ',
      seo_description: `  ${GOOD.seo_description}  `,
      seo_keywords: [' Malaria ', 'KANO', 'malaria', '', '  free   testing '],
    }, null, before.content_version, { keep: true })
    expect(error).toBeUndefined()
    expect(rows[0].r).toMatchObject({
      seo_title: 'Free malaria testing in Kano',
      seo_description: GOOD.seo_description,
      seo_keywords: ['malaria', 'kano', 'free testing'],
    })
    const after = await story(id)
    expect([after.seo_title, after.seo_keywords]).toEqual(['Free malaria testing in Kano', ['malaria', 'kano', 'free testing']])
    expect(after.content_version).toBe(before.content_version)
    expect(after.updated_at).toEqual(before.updated_at)
    expect(after.status).toBe('pending')
    expect(await revisionCount(id)).toBe(revs)
  })

  it('records who changed them, with the values before and after', async () => {
    const id = await keptStory()
    await review(EDITOR, id, 'save', GOOD, null, null, { keep: true })
    await review(EDITOR, id, 'save', { seo_title: 'Malaria tests are free in Kano' }, null, null, { keep: true })
    const { rows } = await db.query("select actor_admin_id, action, before -> 'seo' as b, after -> 'seo' as a, after -> 'fields' as f from admin_audit_log where target_id = $1 order by id", [id])
    expect(rows).toHaveLength(2)
    expect(rows[1]).toEqual({
      actor_admin_id: EDITOR, action: 'news.save', f: ['seo_title'],
      b: { title: GOOD.seo_title, description: GOOD.seo_description, keywords: GOOD.seo_keywords },
      a: { title: 'Malaria tests are free in Kano', description: GOOD.seo_description, keywords: GOOD.seo_keywords },
    })
  })

  it('an audit row without SEO changes carries no seo entry', async () => {
    const id = await keptStory()
    await review(EDITOR, id, 'save', { subtitle: 'A new summary' }, null, null, { keep: true })
    const { rows } = await db.query("select before ? 'seo' as b, after ? 'seo' as a from admin_audit_log where target_id = $1", [id])
    expect(rows).toEqual([{ b: false, a: false }])
  })

  it('an empty value or an empty list goes back to "generated" (null)', async () => {
    const id = await keptStory()
    await review(EDITOR, id, 'save', GOOD, null, null, { keep: true })
    const { error } = await review(EDITOR, id, 'save', { seo_title: '   ', seo_description: null, seo_keywords: [] }, null, null, { keep: true })
    expect(error).toBeUndefined()
    const s = await story(id)
    expect([s.seo_title, s.seo_description, s.seo_keywords]).toEqual([null, null, null])
  })

  it('a field that is not sent is left as it was', async () => {
    const id = await keptStory()
    await review(EDITOR, id, 'save', GOOD, null, null, { keep: true })
    await review(EDITOR, id, 'save', { seo_keywords: ['vaccines'] }, null, null, { keep: true })
    const s = await story(id)
    expect([s.seo_title, s.seo_description, s.seo_keywords]).toEqual([GOOD.seo_title, GOOD.seo_description, ['vaccines']])
  })

  it('can be set in the same step that publishes the story', async () => {
    const id = await keptStory()
    const { rows, error } = await review(EDITOR, id, 'approve', { seo_title: GOOD.seo_title }, null, null, { keep: true })
    expect(error).toBeUndefined()
    expect(rows[0].r).toMatchObject({ status: 'approved', seo_title: GOOD.seo_title })
  })

  it('refuses values that break the rules, with a message the editor can act on, and changes nothing', async () => {
    const id = await keptStory()
    const cases = [
      [{ seo_title: 'Too short' }, /search title is too short/],
      [{ seo_title: 'x'.repeat(71) }, /search title is too long/],
      [{ seo_description: 'Not long enough to describe anything.' }, /search description is too short/],
      [{ seo_description: 'y'.repeat(161) }, /search description is too long/],
      [{ seo_keywords: Array.from({ length: 11 }, (_, i) => `keyword ${i}`) }, /10 keywords at most/],
      [{ seo_keywords: ['a'] }, /2 to 40 characters/],
      [{ seo_keywords: ['z'.repeat(41)] }, /2 to 40 characters/],
      [{ seo_keywords: ['malaria, kano'] }, /cannot contain one/],
      [{ seo_title: 42 }, /seo_title must be text/],
      [{ seo_description: ['a'] }, /seo_description must be text/],
      [{ seo_keywords: 'malaria, kano' }, /Keywords must be a list/],
      [{ seo_keywords: ['malaria', 7] }, /Each keyword must be text/],
      [{ og_image_url: 'https://example.org/x.jpg' }, /cannot be changed here: og_image_url/],
    ]
    for (const [fields, message] of cases) {
      const { error } = await review(EDITOR, id, 'save', fields)
      expect(error, JSON.stringify(fields)).toMatch(message)
    }
    const s = await story(id)
    expect([s.seo_title, s.seo_description, s.seo_keywords]).toEqual([null, null, null])
  })

  it('a line break inside a value is collapsed to a space, never stored', async () => {
    const id = await keptStory()
    const { error } = await review(EDITOR, id, 'save', { seo_title: 'Free malaria\ntesting in\r\nKano' }, null, null, { keep: true })
    expect(error).toBeUndefined()
    expect((await story(id)).seo_title).toBe('Free malaria testing in Kano')
  })

  it('only an active admin holding News can set them', async () => {
    const id = await keptStory()
    expect((await review(SHOP_ADMIN, id, 'save', GOOD)).error).toMatch(/does not include News/)
    await db.query('update admin_users set is_active = false where id = $1', [EDITOR])
    try {
      expect((await review(EDITOR, id, 'save', GOOD)).error).toMatch(/Active admin access required/)
    } finally {
      await db.query('update admin_users set is_active = true where id = $1', [EDITOR])
    }
    expect((await story(id)).seo_title).toBeNull()
  })

  it('the expected-version check still applies', async () => {
    const id = await keptStory()
    const s = await story(id)
    expect((await review(EDITOR, id, 'save', GOOD, null, s.content_version + 1)).error).toMatch(/changed since you opened it/)
  })
})

describe('the table refuses bad values whatever writes them (CHECKs)', () => {
  it('even the service role cannot store a line break, a repeat, upper case or untrimmed text', async () => {
    const id = await keptStory()
    const bad = [
      ['seo_title', 'Free malaria\ntesting in Kano'],
      ['seo_title', '  Free malaria testing in Kano'],
      ['seo_title', 'short'],
      ['seo_description', 'z'.repeat(161)],
      ['seo_keywords', ['Malaria']],
      ['seo_keywords', ['malaria', 'malaria']],
      ['seo_keywords', ['a,b']],
      ['seo_keywords', []],
    ]
    for (const [column, value] of bad) {
      const { error } = await as('service', `update news set ${column} = $2 where id = $1`, [id, value])
      expect(error, `${column}=${JSON.stringify(value)}`).toMatch(/violates check constraint/)
    }
  })
})
