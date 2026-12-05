// @vitest-environment node
// carefind_20270304_news_contributors on PGlite (plan §6 Phase 3; decisions D11-D13). Runs the baseline, the
// editorial workflow and this migration unchanged, over neighbouring tables with the live shapes read 2026-12-04/05
// (profiles carries the columns the byline reads). Each check runs as anon, a signed-in member or the service role
// inside a rolled-back transaction, unless it sets up data for the checks after it.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const read = (name) => readFileSync(fileURLToPath(new URL(`../../../../../supabase/migrations/${name}`, import.meta.url)), 'utf8')
const BASELINE = read('carefind_20270302_news_baseline.sql')
const WORKFLOW = read('carefind_20270303_news_editorial_workflow.sql')
const CONTRIBUTORS = read('carefind_20270304_news_contributors.sql')

const LEAD = '10000000-0000-4000-8000-000000000001'      // Joseph, the lead writer
const DANIEL = '20000000-0000-4000-8000-000000000002'
const MARY = '30000000-0000-4000-8000-000000000003'
const OUTSIDER = '40000000-0000-4000-8000-000000000004'
const NAMELESS = '50000000-0000-4000-8000-000000000005'  // a profile with no name
const PERCENT = '60000000-0000-4000-8000-000000000006'   // a name containing % and _
const EDITOR_AUTH = '70000000-0000-4000-8000-000000000007'
const EDITOR = '80000000-0000-4000-8000-000000000008'    // admin_users.id, super_admin
const SHOP_ADMIN = '90000000-0000-4000-8000-000000000009' // admin_users.id, role without News
const MISSING = 'f0000000-0000-4000-8000-00000000000f'   // no such profile
const EXTRA = Array.from({ length: 11 }, (_, i) => `e${String(i).padStart(7, '0')}-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`)

const body = () => JSON.stringify([{ id: 't1', type: 'text', content: 'Hello world' }])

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
const submitNews = (who, contributors = [], fields = {}, opts) => {
  const f = { headline: `Clinic opens in Kano ${++headlineNo}`, subtitle: 'Summary', body: body(), hero: null, phone: '08012345678', email: 'a@example.com', ...fields }
  return as(who, 'select submit_news($1, $2, $3, $4, $5, $6, $7::uuid[]) as r', [f.headline, f.subtitle, f.body, f.hero, f.phone, f.email, contributors], opts)
}
const editMine = (who, id, version, contributors, fields = {}, opts) => {
  const f = { headline: 'Clinic opens in Kano', subtitle: 'Summary', body: body(), hero: null, phone: '08012345678', email: 'a@example.com', ...fields }
  return as(who, 'select update_my_news($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid[]) as r', [id, version, f.headline, f.subtitle, f.body, f.hero, f.phone, f.email, contributors], opts)
}
const review = (adminId, id, action, fields = {}, reason = null, version = null, opts) =>
  as('service', 'select news_admin_review($1, $2, $3, $4::jsonb, $5, $6) as r', [adminId, id, action, JSON.stringify(fields), reason, version], opts)
const credits = async (id) => (await db.query('select user_id, position, display_name, added_by_user, added_by_admin from news_contributors where news_id = $1 order by position', [id])).rows
const story = async (id) => (await db.query('select * from news where id = $1', [id])).rows[0]
const revisions = async (id) => (await db.query('select kind, version, actor_user_id, actor_admin_id, contributors from news_revisions where news_id = $1 order by id', [id])).rows
const names = (list) => (list || []).map((c) => c.name)
// A kept story is moved a day back so the 5-a-day submission limit does not interfere with later checks.
const age = (id) => db.query("update news set created_at = created_at - interval '2 days' where id = $1", [id])

// Creates a story as LEAD (or `who`) and keeps it.
async function keptStory(contributors = [], who = LEAD) {
  const { rows, error } = await submitNews(who, contributors, {}, { keep: true })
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
    insert into profiles (id, full_name) select x, 'Member ' || x from unnest(array['${EXTRA.join("','")}']::uuid[]) as x;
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
})

describe('clients cannot write credits directly', () => {
  it('no insert, update or delete for anon or members, on any story', async () => {
    const id = await keptStory([DANIEL])
    for (const who of ['anon', LEAD, OUTSIDER]) {
      expect((await as(who, 'insert into news_contributors (news_id, user_id, position, display_name) values ($1, $2, 2, $3)', [id, MARY, 'Mary'])).error).toMatch(/permission denied/)
      expect((await as(who, 'update news_contributors set position = 5 where news_id = $1', [id])).error).toMatch(/permission denied/)
      expect((await as(who, 'delete from news_contributors where news_id = $1', [id])).error).toMatch(/permission denied/)
    }
    expect(await credits(id)).toHaveLength(1)
  })

  it('the internal writer, the list helper and the editor function are not executable by clients', async () => {
    const id = await keptStory()
    for (const who of ['anon', LEAD]) {
      expect((await as(who, 'select _news_apply_contributors($1, $2, $3::uuid[], $2, null)', [id, LEAD, [MARY]])).error).toMatch(/permission denied/)
      expect((await as(who, 'select news_contributor_list($1)', [id])).error).toMatch(/permission denied/)
      expect((await as(who, `select news_admin_review('${EDITOR}', $1, 'save', '{"contributors": []}'::jsonb)`, [id])).error).toMatch(/permission denied/)
    }
  })
})

describe('reading credits', () => {
  let pendingId
  let publishedId
  beforeAll(async () => {
    pendingId = await keptStory([DANIEL, MARY])
    publishedId = await keptStory([DANIEL])
    await review(EDITOR, publishedId, 'approve', {}, null, null, { keep: true })
  })

  it('anyone can read the credits of a published story (public columns only)', async () => {
    const { rows } = await as('anon', 'select news_id, user_id, position, display_name from news_contributors where news_id = $1', [publishedId])
    expect(rows).toEqual([{ news_id: publishedId, user_id: DANIEL, position: 1, display_name: 'Daniel Okafor' }])
    expect((await as('anon', 'select added_by_user from news_contributors')).error).toMatch(/permission denied/)
  })

  // The policy names the rule itself; the `news` policy inside its subquery enforces the same rule a second time.
  it('the credits of an unpublished story are visible to its lead writer only, not to the people credited', async () => {
    expect((await as('anon', 'select user_id from news_contributors where news_id = $1', [pendingId])).rows).toEqual([])
    expect((await as(DANIEL, 'select user_id from news_contributors where news_id = $1', [pendingId])).rows).toEqual([])
    expect((await as(OUTSIDER, 'select user_id from news_contributors where news_id = $1', [pendingId])).rows).toEqual([])
    expect((await as(LEAD, 'select user_id from news_contributors where news_id = $1 order by position', [pendingId])).rows.map((r) => r.user_id)).toEqual([DANIEL, MARY])
  })

  it('the list embeds in the public news read the app uses', async () => {
    const { rows } = await as('anon', 'select n.id, (select count(*)::int from news_contributors c where c.news_id = n.id) as n from news n where n.id = $1', [publishedId])
    expect(rows).toEqual([{ id: publishedId, n: 1 }])
  })
})

describe('submitting with co-authors (submit_news)', () => {
  it('a single-author story: pending, version 1, no credits, one revision with an empty list', async () => {
    const { rows } = await submitNews(LEAD, [], {}, { keep: true })
    const { id, status, content_version: version, contributors } = rows[0].r
    await age(id)
    expect({ status, version, contributors }).toEqual({ status: 'pending', version: 1, contributors: [] })
    expect(await credits(id)).toEqual([])
    expect(await revisions(id)).toEqual([{ kind: 'submitted', version: 1, actor_user_id: LEAD, actor_admin_id: null, contributors: [] }])
  })

  it('several co-authors: kept in the order chosen, with the names they had, and in the first revision', async () => {
    const { rows } = await submitNews(LEAD, [MARY, DANIEL], {}, { keep: true })
    const id = rows[0].r.id
    await age(id)
    expect(await credits(id)).toEqual([
      { user_id: MARY, position: 1, display_name: 'Mary Eze', added_by_user: LEAD, added_by_admin: null },
      { user_id: DANIEL, position: 2, display_name: 'Daniel Okafor', added_by_user: LEAD, added_by_admin: null },
    ])
    expect(names(rows[0].r.contributors)).toEqual(['Mary Eze', 'Daniel Okafor'])
    const revs = await revisions(id)
    expect(revs).toHaveLength(1)
    expect(revs[0]).toMatchObject({ kind: 'submitted', version: 1 })
    expect(names(revs[0].contributors)).toEqual(['Mary Eze', 'Daniel Okafor'])
    expect((await story(id)).author_id).toBe(LEAD)
  })

  it('refuses a bad list, and then saves nothing at all', async () => {
    const before = (await db.query('select count(*)::int n from news')).rows[0].n
    const cases = [
      [[LEAD], /lead writer is already credited/],
      [[DANIEL, DANIEL], /added once/],
      [EXTRA, /10 co-authors at most/],
      [[MISSING], /could not be found/],
      [[DANIEL, null], /could not be found/],
    ]
    for (const [list, message] of cases) {
      expect((await submitNews(LEAD, list, {}, { keep: true })).error).toMatch(message)
    }
    expect((await db.query('select count(*)::int n from news')).rows[0].n).toBe(before)
    expect((await db.query('select count(*)::int n from news_contributors where user_id = $1', [MISSING])).rows[0].n).toBe(0)
  })

  it('accepts exactly 10 co-authors', async () => {
    const { rows } = await submitNews(LEAD, EXTRA.slice(0, 10))
    expect(rows[0].r.contributors).toHaveLength(10)
  })

  it('applies every submission rule of the editorial workflow (it is a client submission)', async () => {
    expect((await submitNews(LEAD, [DANIEL], { phone: '' })).error).toMatch(/contact phone/)
    expect((await submitNews(LEAD, [DANIEL], { email: 'not-an-email' })).error).toMatch(/contact email/)
    expect((await submitNews(LEAD, [DANIEL], { body: JSON.stringify([{ id: 'i', type: 'image', path: `${OUTSIDER}/1733330000000-ab12cd.jpg`, alt: 'x' }]) })).error).toMatch(/not uploaded for this story/)
    const first = await submitNews(OUTSIDER, [], { headline: 'Same headline' }, { keep: true })
    expect((await submitNews(OUTSIDER, [DANIEL], { headline: 'same headline ' })).error).toMatch(/already sent a story with this headline/)
    await db.query('delete from news where id = $1', [first.rows[0].r.id])
  })

  it('keeps the limit of 5 submissions a day', async () => {
    const ids = []
    for (let i = 0; i < 5; i++) ids.push((await submitNews(MARY, [], {}, { keep: true })).rows[0].r.id)
    expect((await submitNews(MARY, [DANIEL])).error).toMatch(/5 stories in the last 24 hours/)
    for (const id of ids) await db.query('delete from news where id = $1', [id])
  })

  it('refuses signed-out callers', async () => {
    expect((await as('anon', `select submit_news('x', null, 'y', null, '0801', 'a@b.c', '{}')`)).error).toMatch(/permission denied/)
  })

  it('the deployed app’s direct insert still works and credits nobody (A48)', async () => {
    const { rows } = await as(OUTSIDER, `insert into news (headline, subtitle, body, hero_image_url, author_id, contact_phone, contact_email, status)
      values ('Direct insert story', null, 'Plain body', null, $1, '0801', 'o@example.com', 'pending') returning id`, [OUTSIDER])
    expect(rows).toHaveLength(1)
  })
})

describe('the lead writer changes the list (update_my_news)', () => {
  it('changing only the list is a new version, recorded with the new list', async () => {
    const id = await keptStory([DANIEL])
    const { headline } = await story(id)
    const { rows } = await editMine(LEAD, id, 1, [DANIEL, MARY], { headline }, { keep: true })
    expect(rows[0].r).toMatchObject({ content_version: 2 })
    expect((await story(id)).headline).toBe(headline)
    expect(names(rows[0].r.contributors)).toEqual(['Daniel Okafor', 'Mary Eze'])
    const revs = await revisions(id)
    expect(revs.map((r) => [r.kind, r.version])).toEqual([['submitted', 1], ['author_edit', 2]])
    expect(names(revs[1].contributors)).toEqual(['Daniel Okafor', 'Mary Eze'])
  })

  it('a content change and a list change in one save raise the version once', async () => {
    const id = await keptStory([DANIEL])
    const { rows } = await editMine(LEAD, id, 1, [], { headline: 'A better headline' }, { keep: true })
    expect(rows[0].r.content_version).toBe(2)
    expect(await credits(id)).toEqual([])
    expect((await revisions(id)).map((r) => [r.kind, r.version, (r.contributors || []).length])).toEqual([['submitted', 1, 1], ['author_edit', 2, 0]])
  })

  it('removing a co-author keeps the others and their original credit', async () => {
    const id = await keptStory([DANIEL, MARY])
    await editMine(LEAD, id, 1, [MARY], {}, { keep: true })
    expect(await credits(id)).toEqual([{ user_id: MARY, position: 1, display_name: 'Mary Eze', added_by_user: LEAD, added_by_admin: null }])
  })

  it('no list (or the same list) changes nothing; the 8-argument call still works', async () => {
    const id = await keptStory([DANIEL])
    const { headline } = await story(id)
    const same = await editMine(LEAD, id, 1, [DANIEL], { headline })
    expect(same.rows[0].r.content_version).toBe(1)
    const legacy = await as(LEAD, 'select update_my_news($1, 1, $2, $3, $4, null, $5, $6) as r', [id, headline, 'Summary', body(), '0801', 'a@example.com'])
    expect(legacy.rows[0].r.content_version).toBe(1)
    expect(names(legacy.rows[0].r.contributors)).toEqual(['Daniel Okafor'])
  })

  it('refuses a stale version, another member, a bad list, and any change once published', async () => {
    const id = await keptStory([DANIEL])
    expect((await editMine(LEAD, id, 7, [MARY])).error).toMatch(/changed since you opened it/)
    expect((await editMine(OUTSIDER, id, 1, [OUTSIDER])).error).toMatch(/could not be found/)
    expect((await editMine(DANIEL, id, 1, [])).error).toMatch(/could not be found/)
    expect((await editMine(LEAD, id, 1, [LEAD])).error).toMatch(/lead writer/)
    await review(EDITOR, id, 'approve', {}, null, null, { keep: true })
    expect((await editMine(LEAD, id, 1, [])).error).toMatch(/published/)
    expect(await credits(id)).toHaveLength(1)
  })

  it('a not-approved story edited with a new list goes back to the queue with that list', async () => {
    const id = await keptStory([DANIEL])
    await review(EDITOR, id, 'reject', {}, 'Credit the nurse who took the photos', null, { keep: true })
    const { rows } = await editMine(LEAD, id, 1, [DANIEL, MARY], {}, { keep: true })
    expect(rows[0].r).toMatchObject({ status: 'pending', content_version: 2 })
    const last = (await revisions(id)).pop()
    expect(last.kind).toBe('resubmitted')
    expect(names(last.contributors)).toEqual(['Daniel Okafor', 'Mary Eze'])
  })
})

describe('editors and the list (news_admin_review)', () => {
  it('an editor replaces the list: new version, history with the editor, audit with before and after', async () => {
    const id = await keptStory([DANIEL])
    const { rows } = await review(EDITOR, id, 'save', { contributors: [MARY, DANIEL] }, null, 1, { keep: true })
    expect(rows[0].r.content_version).toBe(2)
    expect(names(rows[0].r.contributors)).toEqual(['Mary Eze', 'Daniel Okafor'])
    expect((await credits(id)).map((c) => [c.user_id, c.added_by_admin, c.added_by_user])).toEqual([[MARY, EDITOR, null], [DANIEL, null, LEAD]])
    const last = (await revisions(id)).pop()
    expect(last).toMatchObject({ kind: 'admin_edit', version: 2, actor_admin_id: EDITOR })
    const audit = (await db.query("select before, after from admin_audit_log where target_id = $1 and action = 'news.save'", [id])).rows[0]
    expect(names(audit.before.contributors)).toEqual(['Daniel Okafor'])
    expect(names(audit.after.contributors)).toEqual(['Mary Eze', 'Daniel Okafor'])
    expect(audit.after.fields).toEqual(['contributors'])
  })

  it('editing other fields keeps the list exactly as it was', async () => {
    const id = await keptStory([DANIEL, MARY])
    await review(EDITOR, id, 'save', { headline: 'Edited by the desk' }, null, 1, { keep: true })
    expect((await credits(id)).map((c) => c.user_id)).toEqual([DANIEL, MARY])
    expect(names((await revisions(id)).pop().contributors)).toEqual(['Daniel Okafor', 'Mary Eze'])
  })

  it('refuses a list that is not a list of members, a stale version, and a role without News', async () => {
    const id = await keptStory([DANIEL])
    expect((await review(EDITOR, id, 'save', { contributors: 'everyone' })).error).toMatch(/list of members/)
    expect((await review(EDITOR, id, 'save', { contributors: ['not-a-uuid'] })).error).toMatch(/could not be found/)
    expect((await review(EDITOR, id, 'save', { contributors: [MISSING] })).error).toMatch(/could not be found/)
    expect((await review(EDITOR, id, 'save', { contributors: [LEAD] })).error).toMatch(/lead writer/)
    expect((await review(EDITOR, id, 'save', { contributors: [] }, null, 5)).error).toMatch(/changed since you opened it/)
    expect((await review(SHOP_ADMIN, id, 'save', { contributors: [] })).error).toMatch(/does not include News/)
    expect(await credits(id)).toHaveLength(1)
  })

  it('an author’s change while the editor has the story open makes the editor’s save a conflict', async () => {
    const id = await keptStory([DANIEL])
    const { headline } = await story(id)
    await editMine(LEAD, id, 1, [DANIEL, MARY], { headline }, { keep: true })
    expect((await review(EDITOR, id, 'approve', {}, null, 1)).error).toMatch(/changed since you opened it/)
  })

  it('approving publishes the approved list and tells the lead writer and each co-author once', async () => {
    const id = await keptStory([DANIEL, MARY])
    await review(EDITOR, id, 'approve', { contributors: [DANIEL] }, null, 1, { keep: true })
    expect((await as('anon', 'select user_id from news_contributors where news_id = $1', [id])).rows).toEqual([{ user_id: DANIEL }])
    const sent = (await db.query("select recipient_id, type, link from notifications where link = $1 order by type", [`/news/${id}`])).rows
    expect(sent).toEqual([
      { recipient_id: LEAD, type: 'news_approved', link: `/news/${id}` },
      { recipient_id: DANIEL, type: 'news_coauthor_published', link: `/news/${id}` },
    ])
  })

  it('an editor can correct the list of a published story; readers see it at once', async () => {
    const id = await keptStory([DANIEL])
    await review(EDITOR, id, 'approve', {}, null, null, { keep: true })
    await review(EDITOR, id, 'save', { contributors: [DANIEL, MARY] }, null, null, { keep: true })
    expect((await as('anon', 'select user_id from news_contributors where news_id = $1 order by position', [id])).rows.map((r) => r.user_id)).toEqual([DANIEL, MARY])
    expect((await story(id)).status).toBe('approved')
  })
})

describe('a co-author removes their own name (leave_news_byline)', () => {
  it('removes only them, renumbers the rest, records the change and tells the lead writer', async () => {
    const id = await keptStory([DANIEL, MARY, OUTSIDER])
    await review(EDITOR, id, 'approve', {}, null, null, { keep: true })
    const { rows } = await as(DANIEL, 'select leave_news_byline($1) as r', [id], { keep: true })
    expect(names(rows[0].r.contributors)).toEqual(['Mary Eze', 'Olu Outsider'])
    expect((await credits(id)).map((c) => [c.user_id, c.position])).toEqual([[MARY, 1], [OUTSIDER, 2]])
    const last = (await revisions(id)).pop()
    expect(last).toMatchObject({ kind: 'contributor_left', actor_user_id: DANIEL, version: 2 })
    expect(names(last.contributors)).toEqual(['Mary Eze', 'Olu Outsider'])
    const notice = (await db.query("select recipient_id, actor_id, message from notifications where type = 'news_coauthor_left' and link = $1", [`/news/${id}`])).rows
    expect(notice).toEqual([{ recipient_id: LEAD, actor_id: DANIEL, message: expect.stringContaining('Daniel Okafor removed their name') }])
    expect((await story(id)).status).toBe('approved')
  })

  it('refuses anyone who is not credited, including the lead writer, and signed-out callers', async () => {
    const id = await keptStory([DANIEL])
    expect((await as(OUTSIDER, 'select leave_news_byline($1)', [id])).error).toMatch(/not credited/)
    expect((await as(LEAD, 'select leave_news_byline($1)', [id])).error).toMatch(/not credited/)
    expect((await as('anon', 'select leave_news_byline($1)', [id])).error).toMatch(/permission denied/)
    expect(await credits(id)).toHaveLength(1)
  })
})

describe('closing an account', () => {
  it('removes the credit; the history keeps the name it was published with', async () => {
    const id = await keptStory([PERCENT])
    await db.query('delete from profiles where id = $1', [PERCENT])
    expect(await credits(id)).toEqual([])
    expect(names((await revisions(id))[0].contributors)).toEqual(['Percent 100% Pure_Name'])
    await db.query("insert into profiles (id, full_name) values ($1, 'Percent 100% Pure_Name')", [PERCENT])
  })
})

describe('finding members to credit (search_news_contributors)', () => {
  const search = (who, q) => as(who, 'select * from search_news_contributors($1)', [q])

  it('finds members by part of their full or display name, with the byline fields only', async () => {
    const { rows } = await search(LEAD, 'okaf')
    expect(rows).toEqual([{ id: DANIEL, full_name: 'Daniel Okafor', display_name: 'dan', avatar_url: 'https://example.org/d.jpg', is_verified: true, verification_label: 'Doctor', specialty: 'Paediatrics' }])
    expect((await search(LEAD, 'DAN')).rows.map((r) => r.id)).toContain(DANIEL)
    expect(Object.keys(rows[0])).not.toContain('phone')
  })

  it('takes % and _ literally, needs 2 to 80 characters, skips nameless profiles, returns 10 at most', async () => {
    expect((await search(LEAD, '%')).rows).toEqual([])
    expect((await search(LEAD, '0%')).rows.map((r) => r.id)).toEqual([PERCENT])
    expect((await search(LEAD, 'o_a')).rows).toEqual([]) // as a wildcard, _ would match "Oka"for
    expect((await search(LEAD, 'a')).rows).toEqual([])
    expect((await search(LEAD, 'x'.repeat(81))).rows).toEqual([])
    expect((await search(LEAD, '  ')).rows).toEqual([])
    expect((await search(LEAD, 'member')).rows).toHaveLength(10)
    expect((await search(LEAD, 'Member e0000000')).rows.map((r) => r.id)).toEqual([EXTRA[0]])
  })

  it('is for signed-in members only', async () => {
    expect((await search('anon', 'dan')).error).toMatch(/permission denied/)
  })
})

describe('migration hygiene', () => {
  it('runs a second time without error and without changing the credits', async () => {
    const before = (await db.query('select count(*)::int n from news_contributors')).rows[0].n
    await db.exec(CONTRIBUTORS)
    expect((await db.query('select count(*)::int n from news_contributors')).rows[0].n).toBe(before)
  })

  it('leaves exactly one update_my_news', async () => {
    const { rows } = await db.query("select pg_get_function_identity_arguments(p.oid) a from pg_proc p where p.proname = 'update_my_news'")
    expect(rows).toHaveLength(1)
    expect(rows[0].a).toMatch(/p_contributors uuid\[\]$/)
  })
})
