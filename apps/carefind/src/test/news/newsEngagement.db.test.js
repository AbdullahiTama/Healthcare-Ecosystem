// @vitest-environment node
// carefind_20270305_news_engagement on PGlite (plan §6 Phase 4; decisions D14-D18). Runs the baseline, the editorial
// workflow, the co-authors migration, the news reposts migration and this one unchanged, over neighbouring tables with
// the live shapes read 2026-12-05 (posts, gifts with the live append-only guard). Each check runs as anon, a signed-in
// member or the service role inside a rolled-back transaction, unless it sets up data for the checks after it.
// The coin ledger itself is exercised in newsGifts.db.test.js; here the transfer is a stand-in that always succeeds.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const read = (name) => readFileSync(fileURLToPath(new URL(`../../../../../supabase/migrations/${name}`, import.meta.url)), 'utf8')
const BASELINE = read('carefind_20270302_news_baseline.sql')
const WORKFLOW = read('carefind_20270303_news_editorial_workflow.sql')
const CONTRIBUTORS = read('carefind_20270304_news_contributors.sql')
const REPOSTS = read('carefind_20260816_news_reposts.sql')
const ENGAGEMENT = read('carefind_20270305_news_engagement.sql')

const LEAD = '10000000-0000-4000-8000-000000000001'   // Joseph, lead writer
const DANIEL = '20000000-0000-4000-8000-000000000002' // co-author
const MARY = '30000000-0000-4000-8000-000000000003'   // reader
const AHMED = '40000000-0000-4000-8000-000000000004'  // reader
const EDITOR_AUTH = '70000000-0000-4000-8000-000000000007'
const EDITOR = '80000000-0000-4000-8000-000000000008'
const SHOP_ADMIN = '90000000-0000-4000-8000-000000000009'
const OLD_STORY = 'a1000000-0000-4000-8000-0000000000a1' // existed before the migration (backfill)
const KEY1 = 'b1000000-0000-4000-8000-0000000000b1'      // browser keys of readers who are not signed in
const KEY2 = 'b2000000-0000-4000-8000-0000000000b2'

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
const r = (res) => {
  if (res.error) throw new Error(res.error)
  return res.rows[0]?.r
}

let headlineNo = 0
async function publishedStory(contributors = [DANIEL]) {
  const res = await as(LEAD, 'select submit_news($1, $2, $3, null, $4, $5, $6::uuid[]) as r',
    [`Clinic opens in Kano ${++headlineNo}`, 'Summary', body(), '08012345678', 'a@example.com', contributors], { keep: true })
  const id = r(res).id
  await db.query("update news set created_at = created_at - interval '2 days' where id = $1", [id]) // past the 5-a-day limit
  r(await as('service', `select news_admin_review('${EDITOR}', $1, 'approve') as r`, [id], { keep: true }))
  return id
}
async function pendingStory() {
  const res = await as(LEAD, 'select submit_news($1, $2, $3, null, $4, $5, $6::uuid[]) as r',
    [`Pending story ${++headlineNo}`, 'Summary', body(), '08012345678', 'a@example.com', []], { keep: true })
  const id = r(res).id
  await db.query("update news set created_at = created_at - interval '2 days' where id = $1", [id])
  return id
}
const engage = (who, id, action, on, opts) => as(who, 'select news_engage($1, $2, $3) as r', [id, action, on], opts)
const story = async (id) => (await db.query('select * from news where id = $1', [id])).rows[0]
const counts = async (id) => {
  const s = await story(id)
  return { likes: s.like_count, comments: s.comment_count, shares: s.share_count, reposts: s.repost_count, views: s.view_count, gifts: s.gift_count, coins: Number(s.gift_coins) }
}
const notes = async (recipient, type) => (await db.query('select actor_id, type, message, link from notifications where recipient_id = $1 and type = $2 order by created_at', [recipient, type])).rows
const clearThrottle = (user) => db.query('delete from news_action_log where user_id = $1', [user])
const comment = (who, id, text, parent = null, opts) => as(who, 'select add_news_comment($1, $2, $3) as r', [id, text, parent], opts)

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
    create table auth.users (id uuid primary key);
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

    -- posts, as live (the columns this migration and the feed repost touch), with the live policies and grants.
    create table posts (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users(id) on delete cascade,
      content text not null, created_at timestamptz default now(), post_type text default 'text',
      repost_of uuid references posts(id) on delete cascade, repost_count integer not null default 0);
    alter table posts enable row level security;
    create policy "Posts are publicly readable" on posts for select using (true);
    create policy "own post insert" on posts for insert with check ((select auth.uid()) = user_id);
    create policy "Users can delete their own posts" on posts for delete using ((select auth.uid()) = user_id);
    grant all on posts to anon, authenticated, service_role;

    -- gifts and transactions, as live, with the live append-only guard (2026-12-05).
    create table live_sessions (id uuid primary key);
    create table gifts (id uuid primary key default gen_random_uuid(), sender_id uuid references auth.users(id) on delete cascade,
      recipient_id uuid references auth.users(id) on delete cascade, post_id uuid references posts(id) on delete set null,
      gift_type text not null, gift_emoji text not null, coins integer not null, created_at timestamptz default now(),
      live_session_id uuid references live_sessions(id) on delete set null);
    create table transactions (id uuid primary key default gen_random_uuid(), user_id uuid, type text, amount integer, reference text, status text);
    CREATE OR REPLACE FUNCTION public.append_only_guard() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
    AS $function$
    begin
      if pg_trigger_depth() > 1 then
        return case when tg_op = 'DELETE' then old else new end;
      end if;
      raise exception '% is append-only: % is not allowed', tg_table_name, tg_op using errcode = '42501';
    end;
    $function$;
    create trigger gifts_append_only before delete or update on gifts for each row execute function append_only_guard();
    alter table gifts enable row level security;
    create policy "Anyone can read gifts" on gifts for select using (true);
    -- Stand-in for the ledger transfer (the real one is tested in newsGifts.db.test.js).
    create function _post_coin_transfer(p_from uuid, p_to uuid, p_coins integer, p_kind_from text, p_kind_to text,
      p_reference text, p_meta jsonb default '{}'::jsonb) returns boolean language sql security definer as $$ select true $$;

    CREATE OR REPLACE FUNCTION public.get_admin_permissions(p_admin_id uuid)
     RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
    AS $function$
    DECLARE v_role text; v_role_id uuid; v_perms jsonb;
    BEGIN
      SELECT role, role_id INTO v_role, v_role_id FROM admin_users WHERE id = p_admin_id;
      IF v_role = 'super_admin' THEN RETURN '{"overview":true,"news":true,"shop":true}'::jsonb; END IF;
      IF v_role_id IS NOT NULL THEN
        SELECT permissions INTO v_perms FROM admin_role_permissions WHERE role_id = v_role_id;
        IF v_perms IS NOT NULL THEN RETURN v_perms; END IF;
      END IF;
      RETURN '{}'::jsonb;
    END;
    $function$;

    insert into profiles (id, full_name, display_name, avatar_url, is_verified) values
      ('${LEAD}', 'Joseph Bello', 'joseph', null, true), ('${DANIEL}', 'Daniel Okafor', 'dan', null, true),
      ('${MARY}', 'Mary Eze', null, null, false), ('${AHMED}', 'Ahmed Musa', null, null, false), ('${EDITOR_AUTH}', 'Editor', null, null, false);
    insert into auth.users (id) select id from profiles;
    insert into admin_role_permissions values ('a0000000-0000-4000-8000-00000000000a', '{"shop": true}');
    insert into admin_users (id, auth_user_id, role, is_active, role_id) values
      ('${EDITOR}', '${EDITOR_AUTH}', 'super_admin', true, null),
      ('${SHOP_ADMIN}', 'b0000000-0000-4000-8000-00000000000b', 'staff', true, 'a0000000-0000-4000-8000-00000000000a');
    alter table profiles enable row level security;
    create policy "Anyone can read profiles" on profiles for select using (true);
    grant all on profiles to anon, authenticated, service_role;
  `)
  await db.exec(BASELINE)
  await db.exec('grant all on news, news_reactions, news_comments, saved_news to anon, authenticated, service_role;')
  await db.exec(WORKFLOW)
  await db.exec(CONTRIBUTORS)
  await db.exec(REPOSTS)
  await db.exec('grant all on news_reposts to anon, authenticated, service_role;') // live grants
  // A published story with engagement from before this migration (the counts are filled from these rows).
  await db.exec(`
    insert into news (id, headline, body, author_id, status, contact_phone, contact_email, published_at)
      values ('${OLD_STORY}', 'Old story', '${body()}', '${LEAD}', 'approved', '0801', 'a@example.com', now());
    insert into news_reactions (news_id, user_id) values ('${OLD_STORY}', '${MARY}'), ('${OLD_STORY}', '${AHMED}');
    insert into news_comments (news_id, user_id, content) values ('${OLD_STORY}', '${MARY}', 'Great'), ('${OLD_STORY}', '${AHMED}', 'Thanks'), ('${OLD_STORY}', '${MARY}', 'More');
    insert into news_reposts (news_id, user_id) values ('${OLD_STORY}', '${MARY}');
  `)
  await db.exec(ENGAGEMENT)
})

describe('existing rows and re-runs', () => {
  it('counts what was already there, once', async () => {
    expect(await counts(OLD_STORY)).toMatchObject({ likes: 2, comments: 3, reposts: 1, shares: 0, gifts: 0, coins: 0 })
  })

  it('running the migration again changes nothing', async () => {
    await db.exec(ENGAGEMENT)
    expect(await counts(OLD_STORY)).toMatchObject({ likes: 2, comments: 3, reposts: 1 })
    expect((await db.query("select count(*)::int n from pg_proc where proname = 'send_gift'")).rows[0].n).toBe(1)
  })
})

describe('likes', () => {
  let id
  beforeAll(async () => { id = await publishedStory() })

  it('like, like again, unlike: one like at most, the count follows, the state comes back with it', async () => {
    let s = r(await engage(MARY, id, 'like', true, { keep: true }))
    expect(s).toMatchObject({ liked: true, like_count: 1 })
    s = r(await engage(MARY, id, 'like', true, { keep: true }))
    expect(s).toMatchObject({ liked: true, like_count: 1 })
    expect((await db.query('select count(*)::int n from news_reactions where news_id = $1', [id])).rows[0].n).toBe(1)
    s = r(await engage(AHMED, id, 'like', true, { keep: true }))
    expect(s).toMatchObject({ liked: true, like_count: 2 })
    s = r(await engage(MARY, id, 'like', false, { keep: true }))
    expect(s).toMatchObject({ liked: false, like_count: 1 })
    expect((await story(id)).like_count).toBe(1)
  })

  it('tells the lead writer once a day, however often someone toggles; never for their own like', async () => {
    const before = (await notes(LEAD, 'news_like')).length
    await engage(MARY, id, 'like', true, { keep: true })
    await engage(MARY, id, 'like', false, { keep: true })
    await engage(MARY, id, 'like', true, { keep: true })
    await engage(LEAD, id, 'like', true, { keep: true })
    const after = await notes(LEAD, 'news_like')
    expect(after.length - before).toBeLessThanOrEqual(1)
    expect(after.filter((n) => n.actor_id === LEAD)).toHaveLength(0)
    expect(after.filter((n) => n.actor_id === MARY)).toHaveLength(1)
  })

  it('the deployed app\'s direct insert and delete still work and keep the count right', async () => {
    const n = (await story(id)).like_count
    r(await as(DANIEL, 'insert into news_reactions (news_id, user_id) values ($1, $2) returning 1 as r', [id, DANIEL], { keep: true }))
    expect((await story(id)).like_count).toBe(n + 1)
    await as(DANIEL, 'delete from news_reactions where news_id = $1 and user_id = $2', [id, DANIEL], { keep: true })
    expect((await story(id)).like_count).toBe(n)
  })

  it('refuses: signed out, unknown action, a story that is not published, a duplicate direct insert', async () => {
    expect((await engage('anon', id, 'like', true)).error).toMatch(/permission denied/)
    expect((await engage(MARY, id, 'gift', true)).error).toMatch(/Unknown action/)
    const pending = await pendingStory()
    expect((await engage(MARY, pending, 'like', true)).error).toMatch(/could not be found/)
    expect((await engage(LEAD, pending, 'like', true)).error).toMatch(/not published/) // even the author
    expect((await as(MARY, 'insert into news_reactions (news_id, user_id) values ($1, $2)', [pending, MARY])).error).toMatch(/not published/)
    expect((await as(AHMED, 'insert into news_reactions (news_id, user_id) values ($1, $2)', [id, AHMED])).error).toMatch(/duplicate|unique/)
  })

  it('nobody but the database sets a count', async () => {
    for (const who of ['anon', MARY, LEAD]) {
      expect((await as(who, 'update news set like_count = 999 where id = $1', [id])).error).toMatch(/permission denied/)
    }
    expect((await as(LEAD, 'insert into news (headline, body, author_id, contact_phone, contact_email, like_count) values ($1, $2, $3, $4, $5, 50)',
      ['Sneaky', body(), LEAD, '0801', 'a@example.com'])).error).toMatch(/permission denied/)
  })

  it('30 likes, bookmarks or reposts a minute at most', async () => {
    await clearThrottle(MARY)
    const id2 = await publishedStory([])
    const loop = `do $$ begin for i in 1..15 loop perform news_engage('${id2}', 'like', true); perform news_engage('${id2}', 'like', false);
      perform news_engage('${id2}', 'bookmark', true); perform news_engage('${id2}', 'bookmark', false); end loop; end $$`
    expect((await as(MARY, loop, [], { keep: true })).error).toBeUndefined()
    expect((await engage(MARY, id2, 'like', true)).error).toMatch(/very often/)
    expect((await engage(MARY, id2, 'like', false)).error).toBeUndefined() // undoing is never limited
    await clearThrottle(MARY)
  })
})

describe('bookmarks', () => {
  let id
  beforeAll(async () => { id = await publishedStory([]) })

  it('save and unsave, once; only the owner can see their bookmarks (S2)', async () => {
    expect(r(await engage(MARY, id, 'bookmark', true, { keep: true }))).toMatchObject({ bookmarked: true })
    expect(r(await engage(MARY, id, 'bookmark', true, { keep: true }))).toMatchObject({ bookmarked: true })
    expect((await as(MARY, 'select news_id from saved_news where news_id = $1', [id])).rows).toHaveLength(1)
    expect((await as(AHMED, 'select news_id from saved_news where news_id = $1', [id])).rows).toHaveLength(0)
    expect((await as('anon', 'select news_id from saved_news')).error).toMatch(/permission denied/)
    expect(r(await engage(MARY, id, 'bookmark', false, { keep: true }))).toMatchObject({ bookmarked: false })
  })
})

describe('reposts and the community feed', () => {
  let id
  beforeAll(async () => { id = await publishedStory([]) })
  const feedPosts = async (user) => (await db.query('select content, post_type, repost_of_news from posts where user_id = $1 and repost_of_news = $2', [user, id])).rows

  it('a repost counts once and puts one link card in the reposter\'s feed; undoing removes both', async () => {
    expect(r(await engage(MARY, id, 'repost', true, { keep: true }))).toMatchObject({ reposted: true, repost_count: 1 })
    r(await engage(MARY, id, 'repost', true, { keep: true }))
    expect(await feedPosts(MARY)).toEqual([{ content: '🔁', post_type: 'news_repost', repost_of_news: id }])
    expect((await notes(LEAD, 'news_repost')).filter((n) => n.actor_id === MARY)).toHaveLength(1)
    expect(r(await engage(MARY, id, 'repost', false, { keep: true }))).toMatchObject({ reposted: false, repost_count: 0 })
    expect(await feedPosts(MARY)).toEqual([])
  })

  it('deleting the card from the feed removes the repost; the deployed app\'s direct delete removes the card', async () => {
    r(await engage(AHMED, id, 'repost', true, { keep: true }))
    await as(AHMED, 'delete from posts where user_id = $1 and repost_of_news = $2', [AHMED, id], { keep: true })
    expect(await counts(id)).toMatchObject({ reposts: 0 })
    r(await engage(AHMED, id, 'repost', true, { keep: true }))
    await as(AHMED, 'delete from news_reposts where news_id = $1 and user_id = $2', [id, AHMED], { keep: true })
    expect(await feedPosts(AHMED)).toEqual([])
    expect(await counts(id)).toMatchObject({ reposts: 0 })
  })
})

describe('reading engagement', () => {
  let id
  let pending
  beforeAll(async () => {
    id = await publishedStory([])
    pending = await pendingStory()
    r(await engage(MARY, id, 'like', true, { keep: true }))
    r(await engage(MARY, id, 'bookmark', true, { keep: true }))
  })

  it('anyone reads the counts of a published story; the state is the caller\'s own', async () => {
    expect(r(await as('anon', 'select news_engagement($1) as r', [id]))).toMatchObject({ like_count: 1, liked: false, bookmarked: false })
    expect(r(await as(MARY, 'select news_engagement($1) as r', [id]))).toMatchObject({ like_count: 1, liked: true, bookmarked: true, reposted: false })
    expect(r(await as(AHMED, 'select news_engagement($1) as r', [pending]))).toBeNull()
    expect(r(await as(LEAD, 'select news_engagement($1) as r', [pending]))).toMatchObject({ like_count: 0 })
  })

  it('a whole list\'s state in one call, for the signed-in member only', async () => {
    const { rows } = await as(MARY, 'select * from my_news_engagement($1::uuid[]) order by news_id', [[id, OLD_STORY]])
    expect(rows.find((x) => x.news_id === id)).toMatchObject({ liked: true, bookmarked: true, reposted: false })
    expect(rows.find((x) => x.news_id === OLD_STORY)).toMatchObject({ liked: true, reposted: true })
    expect((await as('anon', 'select * from my_news_engagement($1::uuid[])', [[id]])).error).toMatch(/permission denied/)
  })

  it('anyone can read who liked (as before) and the counts; nobody reads the logs', async () => {
    expect((await as('anon', 'select user_id from news_reactions where news_id = $1', [id])).rows).toHaveLength(1)
    expect((await as('anon', 'select like_count, comment_count, share_count, gift_count, gift_coins from news where id = $1', [id])).rows).toHaveLength(1)
    for (const t of ['news_views', 'news_shares', 'news_action_log']) {
      expect((await as(MARY, `select * from ${t}`)).error, t).toMatch(/permission denied/)
    }
    expect((await as(MARY, 'truncate news_reactions')).error).toMatch(/permission denied/)
  })
})

describe('comments and replies', () => {
  let id
  let top
  beforeAll(async () => {
    id = await publishedStory([DANIEL])
    top = r(await comment(MARY, id, '  First!  ', null, { keep: true }))
  })

  it('a comment is trimmed, counted, returned with its author, and the lead writer is told', async () => {
    expect(top).toMatchObject({ content: 'First!', user_id: MARY, parent_id: null, profiles: { full_name: 'Mary Eze' } })
    expect((await story(id)).comment_count).toBe(1)
    expect((await notes(LEAD, 'news_comment')).filter((n) => n.link === `/news/${id}`)).toHaveLength(1)
  })

  it('replies: one level deep (a reply to a reply joins the thread); the person replied to is told', async () => {
    const reply = r(await comment(AHMED, id, 'Agreed', top.id, { keep: true }))
    expect(reply.parent_id).toBe(top.id)
    const deeper = r(await comment(DANIEL, id, 'Me too', reply.id, { keep: true }))
    expect(deeper.parent_id).toBe(top.id)
    expect((await notes(MARY, 'news_reply')).map((n) => n.actor_id).sort()).toEqual([AHMED, DANIEL].sort())
    expect((await story(id)).comment_count).toBe(3)
  })

  it('refuses: empty, over 2,000 characters, unpublished story, a comment from another story, signed out', async () => {
    expect((await comment(MARY, id, '   ')).error).toMatch(/Write a comment first/)
    expect((await comment(MARY, id, 'x'.repeat(2001))).error).toMatch(/2,000 characters/)
    expect((await comment(MARY, await pendingStory(), 'Hi')).error).toMatch(/not published/)
    expect((await comment(MARY, OLD_STORY, 'Hi', top.id)).error).toMatch(/could not be found/)
    expect((await comment('anon', id, 'Hi')).error).toMatch(/permission denied/)
    expect((await as(MARY, "insert into news_comments (news_id, user_id, content, hidden_at) values ($1, $2, 'x', now())", [id, MARY])).error).toMatch(/permission denied/)
  })

  it('5 comments a minute at most', async () => {
    await clearThrottle(AHMED)
    for (let i = 0; i < 5; i++) r(await comment(AHMED, OLD_STORY, `Note ${i}`, null, { keep: true }))
    expect((await comment(AHMED, OLD_STORY, 'One more')).error).toMatch(/very quickly/)
    await clearThrottle(AHMED)
  })

  it('nobody can change a comment, or delete someone else\'s', async () => {
    expect((await as(AHMED, "update news_comments set content = 'edited' where id = $1", [top.id])).error).toMatch(/permission denied/)
    expect((await as(AHMED, 'select delete_news_comment($1) as r', [top.id])).error).toMatch(/could not be found/)
    await as(AHMED, 'delete from news_comments where id = $1', [top.id], { keep: true }) // RLS: matches nothing
    expect((await db.query('select content from news_comments where id = $1', [top.id])).rows[0].content).toBe('First!')
  })

  it('deleting a comment with replies blanks it (replies stay); the blank goes with its last reply', async () => {
    const res = r(await as(MARY, 'select delete_news_comment($1) as r', [top.id], { keep: true }))
    expect(res).toMatchObject({ removed: 'blanked', comment_count: 2 })
    expect((await db.query('select content, deleted_at is not null as gone from news_comments where id = $1', [top.id])).rows[0]).toEqual({ content: '', gone: true })
    expect((await as(MARY, 'select delete_news_comment($1) as r', [top.id])).error).toMatch(/could not be found/)
    // The deployed app deletes directly: a second delete of the blank must not take the replies with it.
    await as(MARY, 'delete from news_comments where id = $1', [top.id], { keep: true })
    expect((await db.query('select count(*)::int n from news_comments where parent_id = $1', [top.id])).rows[0].n).toBe(2)
    expect((await comment(LEAD, id, 'Reply to a removed comment', top.id)).error).toMatch(/was removed/)
    const replies = (await db.query('select id, user_id from news_comments where parent_id = $1', [top.id])).rows
    for (const x of replies) r(await as(x.user_id, 'select delete_news_comment($1) as r', [x.id], { keep: true }))
    expect((await db.query('select count(*)::int n from news_comments where id = $1', [top.id])).rows[0].n).toBe(0)
    expect((await story(id)).comment_count).toBe(0)
  })

  it('a comment without replies is deleted outright', async () => {
    const c = r(await comment(MARY, id, 'Short-lived', null, { keep: true }))
    expect(r(await as(MARY, 'select delete_news_comment($1) as r', [c.id], { keep: true }))).toMatchObject({ removed: 'deleted' })
  })
})

describe('moderation', () => {
  let id
  let top
  let reply
  beforeAll(async () => {
    id = await publishedStory([])
    await clearThrottle(MARY); await clearThrottle(AHMED)
    top = r(await comment(MARY, id, 'Buy cheap pills here', null, { keep: true }))
    reply = r(await comment(AHMED, id, 'Is this real?', top.id, { keep: true }))
    r(await comment(AHMED, id, 'A fine comment', null, { keep: true }))
  })
  const hide = (admin, cid, action, reason, opts) => as('service', 'select news_admin_comment($1, $2, $3, $4) as r', [admin, cid, action, reason], opts)

  it('an editor hides a comment and its thread: readers cannot see them, the count drops, the writer is told', async () => {
    expect((await story(id)).comment_count).toBe(3)
    expect(r(await hide(EDITOR, top.id, 'hide', 'Advertising', { keep: true }))).toMatchObject({ hidden: true, replies: 1, comment_count: 1 })
    expect((await as('anon', 'select id from news_comments where news_id = $1', [id])).rows).toHaveLength(1)
    expect((await as('anon', 'select hidden_reason from news_comments')).error).toMatch(/permission denied/)
    expect((await notes(MARY, 'news_comment_hidden')).at(-1).message).toMatch(/Advertising/)
    expect((await comment(LEAD, id, 'Reply', top.id)).error).toMatch(/was removed/)
    const audit = (await db.query("select action, target_id from admin_audit_log where target_table = 'news_comments' order by id desc limit 1")).rows[0]
    expect(audit).toEqual({ action: 'news_comment.hide', target_id: top.id })
  })

  it('restoring brings back the comment and the replies hidden with it', async () => {
    expect(r(await hide(EDITOR, top.id, 'restore', null, { keep: true }))).toMatchObject({ hidden: false, replies: 1, comment_count: 3 })
    expect((await as('anon', 'select id from news_comments where id = any($1::uuid[])', [[top.id, reply.id]])).rows).toHaveLength(2)
  })

  it('refuses: a reason is required, an admin without News, clients, already hidden', async () => {
    expect((await hide(EDITOR, top.id, 'hide', '')).error).toMatch(/reason/)
    expect((await hide(SHOP_ADMIN, top.id, 'hide', 'Spam')).error).toMatch(/does not include News/)
    expect((await as(MARY, `select news_admin_comment('${EDITOR}', $1, 'hide', 'Spam')`, [top.id])).error).toMatch(/permission denied/)
    expect((await hide(EDITOR, top.id, 'restore', null)).error).toMatch(/not hidden/)
  })
})

describe('views', () => {
  let id
  beforeAll(async () => { id = await publishedStory([DANIEL]) })
  const view = (who, key = null, opts = { keep: true }) => as(who, 'select record_news_view($1, $2) as r', [id, key], opts)

  it('one view per reader and day: refreshes and repeat requests do not count again', async () => {
    expect(r(await view('anon', KEY1))).toEqual({ counted: true, view_count: 1 })
    expect(r(await view('anon', KEY1))).toEqual({ counted: false, view_count: 1 })
    expect(r(await view('anon', KEY2))).toEqual({ counted: true, view_count: 2 })
    expect(r(await view(MARY))).toEqual({ counted: true, view_count: 3 })
    expect(r(await view(MARY, KEY1))).toEqual({ counted: false, view_count: 3 }) // signed in: the member counts, not the browser
  })

  it('not counted: the story\'s own authors, no reader key, a story that is not published', async () => {
    expect(r(await view(LEAD))).toMatchObject({ counted: false })
    expect(r(await view(DANIEL))).toMatchObject({ counted: false })
    expect(r(await view('anon', null))).toMatchObject({ counted: false })
    const pending = await pendingStory()
    expect(r(await as('anon', 'select record_news_view($1, $2) as r', [pending, KEY1]))).toMatchObject({ counted: false })
  })

  it('a new day counts again; rows older than yesterday are dropped', async () => {
    await db.query("update news_views set day = day - 3 where news_id = $1 and viewer_key = 'b:' || $2", [id, KEY1])
    expect(r(await view('anon', KEY1))).toMatchObject({ counted: true, view_count: 4 })
    expect((await db.query('select count(*)::int n from news_views where news_id = $1 and day < current_date - 1', [id])).rows[0].n).toBe(0)
  })
})

describe('shares', () => {
  let id
  beforeAll(async () => { id = await publishedStory([]) })
  const share = (who, channel, key = null, opts = { keep: true }) => as(who, 'select record_news_share($1, $2, $3) as r', [id, channel, key], opts)

  it('counted once per sharer, channel and day', async () => {
    expect(r(await share(MARY, 'whatsapp'))).toEqual({ counted: true, share_count: 1 })
    expect(r(await share(MARY, 'whatsapp'))).toEqual({ counted: false, share_count: 1 })
    expect(r(await share(MARY, 'copy'))).toEqual({ counted: true, share_count: 2 })
    expect(r(await share('anon', 'native', KEY1))).toEqual({ counted: true, share_count: 3 })
    expect(r(await share('anon', 'native', null))).toEqual({ counted: false, share_count: 3 })
    expect((await story(id)).share_count).toBe(3)
  })

  it('refuses an unknown channel and a story that is not published', async () => {
    expect((await share(MARY, 'myspace')).error).toMatch(/Unknown share channel/)
    const pending = await pendingStory()
    expect((await as(MARY, "select record_news_share($1, 'copy', null)", [pending])).error).toMatch(/could not be found/)
  })
})

describe('gifts on an article (target checks; the ledger is tested in newsGifts.db.test.js)', () => {
  let id
  beforeAll(async () => { id = await publishedStory([DANIEL]) })
  const gift = (who, to, coins, newsId, postId = null, opts = { keep: true }) =>
    as(who, "select send_gift($1, $2, 'Star', '⭐', $3, null, $4) as r", [to, coins, postId, newsId], opts)

  it('to the lead writer or a co-author: recorded on the article and counted', async () => {
    expect(r(await gift(MARY, LEAD, 5, id))).toBe('ok')
    expect(r(await gift(MARY, DANIEL, 10, id))).toBe('ok')
    expect(await counts(id)).toMatchObject({ gifts: 2, coins: 15 })
    expect((await db.query('select recipient_id, news_id, post_id, coins from gifts where news_id = $1 order by coins', [id])).rows)
      .toEqual([{ recipient_id: LEAD, news_id: id, post_id: null, coins: 5 }, { recipient_id: DANIEL, news_id: id, post_id: null, coins: 10 }])
  })

  it('refuses: someone who is not an author, an unpublished story, two targets at once, yourself', async () => {
    expect(r(await gift(MARY, AHMED, 5, id, null, {}))).toBe('not_an_author')
    expect(r(await gift(MARY, LEAD, 5, await pendingStory(), null, {}))).toBe('news_not_found')
    const post = (await db.query("insert into posts (user_id, content) values ($1, 'hi') returning id", [LEAD])).rows[0].id
    expect(r(await gift(MARY, LEAD, 5, id, post, {}))).toBe('invalid_target')
    expect(r(await gift(LEAD, LEAD, 5, id, null, {}))).toBe('self')
    expect((await gift('anon', LEAD, 5, id, null, {})).error).toMatch(/permission denied/)
  })

  it('existing callers are unchanged: six positional arguments, a gift on a feed post', async () => {
    const post = (await db.query("insert into posts (user_id, content) values ($1, 'hello') returning id", [LEAD])).rows[0].id
    expect(r(await as(MARY, "select send_gift($1, 1, 'Pill', '💊', $2, null) as r", [LEAD, post]))).toBe('ok')
  })

  it('deleting the story keeps the gift records (their article link is cleared)', async () => {
    const other = await publishedStory([])
    r(await gift(MARY, LEAD, 3, other))
    await db.query('delete from news where id = $1', [other])
    expect((await db.query("select news_id from gifts where coins = 3 and recipient_id = $1", [LEAD])).rows).toEqual([{ news_id: null }])
  })
})

describe('removing a story or an account', () => {
  it('a story with likes, comments, replies, shares, views and reposts deletes cleanly', async () => {
    await clearThrottle(MARY)
    const id = await publishedStory([])
    r(await engage(MARY, id, 'like', true, { keep: true }))
    r(await engage(MARY, id, 'repost', true, { keep: true }))
    const c = r(await comment(MARY, id, 'Hi', null, { keep: true }))
    r(await comment(AHMED, id, 'Hello', c.id, { keep: true }))
    r(await as(MARY, "select record_news_share($1, 'copy', null) as r", [id], { keep: true }))
    r(await as(AHMED, 'select record_news_view($1, null) as r', [id], { keep: true }))
    await db.query('delete from news where id = $1', [id])
    for (const t of ['news_reactions', 'news_comments', 'news_shares', 'news_views', 'news_reposts']) {
      expect((await db.query(`select count(*)::int n from ${t} where news_id = $1`, [id])).rows[0].n, t).toBe(0)
    }
    expect((await db.query('select count(*)::int n from posts where repost_of_news = $1', [id])).rows[0].n).toBe(0)
  })
})
