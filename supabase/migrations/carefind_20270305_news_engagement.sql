-- ─────────────────────────────────────────────────────────────────────────────
-- CareFind News engagement: likes, comments and replies, shares, reposts to the community feed, views, gifts to the
-- authors, bookmarks. Counts kept on the story by the database; every write checked and rate-limited there.
-- Plan: docs/carefind/CAREFIND_IMPLEMENTATION_PLAN.md §6 Phase 4. Decisions: D14-D18. Audit: B2, B3, B4, B6, B9, S2,
-- S5, S7 (plan §4).
-- Status: APPLIED to the live project 2026-12-05 (same approval), recorded as 20261205213547. Checked just before:
--   live send_gift body identical to this file's minus the news branch; unique keys used by ON CONFLICT present; no
--   posts CHECK on post_type. Counts filled: 10 likes, 24 comments, 1 repost (match the rows). Live probes (rolled
--   back), as a signed-in member: like on/again/off 8->9->9->8; repost on/off 1->2->1 with the feed card created and
--   removed; comment trimmed and counted; deleting a comment with a reply blanked it; a 2,001-character comment
--   refused; view and share counted once per day; gifts refused for a non-author (not_an_author), two targets
--   (invalid_target), self, 0 coins, unknown story; the old 6-argument named call still resolves; liking a pending
--   story refused (P0002); updating news counters refused (42501). As anon: view counted with a browser key;
--   saved_news and hidden_reason unreadable (42501); only approved stories visible; news_engage refused.
-- Tested on PGlite: apps/carefind/src/test/news/newsEngagement.db.test.js (and newsGifts.db.test.js for the coin ledger).
-- Requires: carefind_20270302_news_baseline, carefind_20270303_news_editorial_workflow,
--           carefind_20270304_news_contributors, carefind_20260816_news_reposts (all on the live project first).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM (live catalogue, read 2026-12-05)
--   1. No counts on the story: the list reads like_count and comment_count, which do not exist (B6); the article
--      page counts rows in the browser. Shares are not recorded at all; there is no gift total.
--   2. Views stopped counting: increment_news_view runs as the caller and updates `news`, which clients may not
--      update; it never deduplicated either (B4).
--   3. Gifts on an article always fail: the app passes the story id as gifts.post_id, a foreign key to `posts` (B3).
--   4. Everyone's bookmarks are readable by everyone (S2). Clients hold every privilege, TRUNCATE included, on the
--      engagement tables (S5). Nothing limits how fast anyone likes, comments or reposts (S7).
--   5. Comments: replies are stored but never shown (B9); deleting a comment deletes everyone's replies to it (the
--      foreign key cascades); there is no moderation and no length limit.
--   6. A news repost never reaches the community feed (Q5).
--
-- FIX
--   A. Counts on `news`: like_count, comment_count, share_count, gift_count, gift_coins (view_count and repost_count
--      exist), kept by SECURITY DEFINER triggers on the rows they count, in the same transaction; existing rows
--      counted once here. Clients read them; nothing but the triggers writes them.
--   B. A guard on every direct insert (the app still deployed from 7fc4ffb writes these tables directly, A48): only
--      published stories can be liked, bookmarked, reposted or commented on; comments 1-2,000 characters, replies one
--      level deep (a reply to a reply joins the same thread), never to a removed comment; rate limits through
--      news_action_log (30 likes/bookmarks/reposts a minute; 5 comments a minute and 100 a day).
--   C. news_engage(story, like|bookmark|repost, on): idempotent, returns the story's counts and the caller's state.
--      A repost also puts a link card in the reposter's community feed (a `posts` row with repost_of_news); removing
--      either removes both. news_engagement(story) and my_news_engagement(ids) read counts and state.
--   D. Comments: add_news_comment (notifies the lead writer, and the person replied to), delete_news_comment. A
--      comment with replies is blanked instead of deleted, for every delete path, so replies survive; a blanked
--      comment goes when its last reply goes. Editors hide and restore comments (news_admin_comment, service role,
--      `news` permission, audited; hiding a comment hides its thread). Hidden comments are not readable by clients.
--   E. Views: news_views keeps one row per story, viewer and day: the member's id, or a random key the browser keeps.
--      record_news_view counts a view only when that row is new, never the story's own authors' views, and drops
--      rows older than yesterday for that story.
--   F. Shares: news_shares keeps one row per story, sharer, channel and day; record_news_share is called only once a
--      share is known to have happened (share sheet completed, link copied, a channel link opened), never for
--      opening the menu.
--   G. Gifts: gifts.news_id (foreign key to news). send_gift gains p_news_id: the recipient must be the lead writer
--      or a credited co-author of a published story. Same function, same ledger (_post_coin_transfer), same records.
--   H. saved_news readable by its owner only (S2); client privileges cut to what each role uses (S5).
--
-- SECURITY IMPLICATIONS
--   * Counts cannot be set by clients: no UPDATE on `news` (since 20270303) and the new columns are not in the
--     insert grant. They move only with the rows they count, inside the same transaction, so they cannot drift from
--     concurrent requests (row lock on the story).
--   * View and share counts accept anonymous callers (readers need no account). A determined script can still add
--     one view and up to eight shares a day per made-up browser key; the deduplication stops refreshes, double
--     requests and ordinary repeat visits, not fabrication. No IP address is stored. Recorded as a limitation.
--   * send_gift is money: its existing checks, ledger calls and records are unchanged; the new branch only refuses
--     more (wrong story, unpublished story, recipient not an author, two targets at once). The coin ledger tests run
--     against the new definition (newsGifts.db.test.js: books balance, chain intact).
--   * news_admin_comment trusts p_admin_id like news_admin_review: service role only, re-checks the admin is active
--     and holds `news`.
--   * Hidden comments and their moderation fields are not granted to clients; deleted (blanked) comments keep no text.
--   * The direct client writes kept for the deployed app (insert/delete on reactions, bookmarks, reposts; insert and
--     delete on comments) go through the same guard and triggers as the functions.
--
-- EFFECT ON EXISTING DATA
--   Counts filled from the live rows (7 likes, 24 comments, 1 repost, 0 news gifts). All 24 comments satisfy the new
--   length rule (longest 10 characters); none are replies. No row is changed otherwise.
--
-- ROLLBACK (keeps the new columns, tables and rows, which are then unused)
--   begin;
--   drop function if exists public.send_gift(uuid, integer, text, text, uuid, uuid, uuid);
--   -- then re-create send_gift(uuid, integer, text, text, uuid, uuid) from carefind_20261005_coin_writers_use_ledger.sql
--   -- with: revoke all ... from public, anon; grant execute ... to authenticated, service_role;
--   drop trigger if exists news_reactions_guard on public.news_reactions;
--   drop trigger if exists saved_news_guard on public.saved_news;
--   drop trigger if exists news_reposts_guard on public.news_reposts;
--   drop trigger if exists news_comments_guard on public.news_comments;
--   drop trigger if exists news_comments_keep_replies on public.news_comments;
--   drop trigger if exists news_comments_tidy on public.news_comments;
--   drop trigger if exists news_reactions_count on public.news_reactions;
--   drop trigger if exists news_comments_count on public.news_comments;
--   drop trigger if exists news_shares_count on public.news_shares;
--   drop trigger if exists gifts_news_count on public.gifts;
--   drop trigger if exists news_reposts_unfeed on public.news_reposts;
--   drop trigger if exists posts_news_repost_unref on public.posts;
--   create policy "read saved news" on public.saved_news for select to public using (true);  -- reopens S2
--   commit;
-- ─────────────────────────────────────────────────────────────────────────────

begin;

-- ── A. Counts on the story ─────────────────────────────────────────────────

alter table public.news
  add column if not exists like_count integer not null default 0,
  add column if not exists comment_count integer not null default 0,
  add column if not exists share_count integer not null default 0,
  add column if not exists gift_count integer not null default 0,
  add column if not exists gift_coins bigint not null default 0;

alter table public.news drop constraint if exists news_engagement_counts_nonnegative;
alter table public.news add constraint news_engagement_counts_nonnegative
  check (like_count >= 0 and comment_count >= 0 and share_count >= 0 and gift_count >= 0 and gift_coins >= 0
         and repost_count >= 0);

-- ── D (columns). Comments: blanking, moderation, length ────────────────────

alter table public.news_comments
  add column if not exists deleted_at timestamptz,
  add column if not exists hidden_at timestamptz,
  add column if not exists hidden_by uuid references public.admin_users(id) on delete set null,
  add column if not exists hidden_reason text;

alter table public.news_comments drop constraint if exists news_comments_content_check;
alter table public.news_comments add constraint news_comments_content_check
  check ((deleted_at is not null and content = '') or char_length(btrim(content)) between 1 and 2000);
alter table public.news_comments drop constraint if exists news_comments_hidden_reason_length;
alter table public.news_comments add constraint news_comments_hidden_reason_length
  check (hidden_reason is null or char_length(hidden_reason) <= 500);
create index if not exists idx_news_comments_news_created on public.news_comments (news_id, created_at);
create index if not exists idx_news_comments_hidden_by_fk on public.news_comments (hidden_by);

-- ── G (column). Gifts on an article ────────────────────────────────────────

alter table public.gifts add column if not exists news_id uuid references public.news(id) on delete set null;
create index if not exists idx_gifts_news_id on public.gifts (news_id) where news_id is not null;

-- ── C (column). A news repost in the community feed ────────────────────────

alter table public.posts add column if not exists repost_of_news uuid references public.news(id) on delete cascade;
create unique index if not exists posts_user_news_repost_uniq on public.posts (user_id, repost_of_news)
  where repost_of_news is not null;
create index if not exists idx_posts_repost_of_news on public.posts (repost_of_news) where repost_of_news is not null;

-- ── E/F. Views and shares ──────────────────────────────────────────────────

create table if not exists public.news_views (
  news_id uuid not null references public.news(id) on delete cascade,
  day date not null default current_date,
  viewer_key text not null check (char_length(viewer_key) between 3 and 60),
  primary key (news_id, day, viewer_key)
);
alter table public.news_views enable row level security;

create table if not exists public.news_shares (
  id bigint generated always as identity primary key,
  news_id uuid not null references public.news(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  sharer_key text not null check (char_length(sharer_key) between 3 and 60),
  channel text not null check (channel in ('native', 'copy', 'whatsapp', 'x', 'facebook', 'linkedin', 'telegram', 'email')),
  day date not null default current_date,
  created_at timestamptz not null default now(),
  constraint news_shares_once_a_day unique (news_id, sharer_key, channel, day)
);
create index if not exists idx_news_shares_user_id_fk on public.news_shares (user_id);
alter table public.news_shares enable row level security;

-- ── B. Rate limits ─────────────────────────────────────────────────────────

create table if not exists public.news_action_log (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  action text not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_news_action_log_user on public.news_action_log (user_id, action, created_at);
alter table public.news_action_log enable row level security;

-- Refuses the action when the user has done it p_limit times within p_window; otherwise records it. Keeps a day of
-- history per user and action. Serialised per user and action so two parallel requests cannot both slip through.
create or replace function public._news_throttle(p_user uuid, p_action text, p_limit integer, p_window interval,
                                                 p_message text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_n integer;
begin
  if p_user is null then return; end if;
  perform pg_advisory_xact_lock(hashtext('news_throttle:' || p_user::text || ':' || p_action));
  delete from public.news_action_log
   where user_id = p_user and action = p_action and created_at < now() - interval '1 day';
  select count(*) into v_n from public.news_action_log
   where user_id = p_user and action = p_action and created_at > now() - p_window;
  if v_n >= p_limit then
    raise exception '%', p_message using errcode = 'P0001';
  end if;
  insert into public.news_action_log (user_id, action) values (p_user, p_action);
end;
$$;

-- ── B. Guards on direct writes (every path: functions below and the deployed app) ──

-- Likes, bookmarks and reposts: published stories only, rate-limited.
create or replace function public.news_engagement_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (select 1 from public.news where id = new.news_id and status = 'approved') then
    raise exception 'This story is not published.' using errcode = 'P0001';
  end if;
  new.created_at := now();
  perform public._news_throttle(new.user_id, 'engage', 30, interval '1 minute',
                                'You are doing that very often. Wait a minute and try again.');
  return new;
end;
$$;

drop trigger if exists news_reactions_guard on public.news_reactions;
create trigger news_reactions_guard before insert on public.news_reactions
  for each row execute function public.news_engagement_guard();
drop trigger if exists saved_news_guard on public.saved_news;
create trigger saved_news_guard before insert on public.saved_news
  for each row execute function public.news_engagement_guard();
drop trigger if exists news_reposts_guard on public.news_reposts;
create trigger news_reposts_guard before insert on public.news_reposts
  for each row execute function public.news_engagement_guard();

-- Comments: published story, length, one level of replies, rate limits; moderation fields never set by the writer.
create or replace function public.news_comment_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_parent public.news_comments%rowtype;
begin
  new.content := btrim(coalesce(new.content, ''));
  if new.content = '' then raise exception 'Write a comment first.' using errcode = 'P0001'; end if;
  if char_length(new.content) > 2000 then
    raise exception 'A comment can be 2,000 characters at most.' using errcode = 'P0001';
  end if;
  if new.user_id is null then raise exception 'Please sign in to comment.' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.news where id = new.news_id and status = 'approved') then
    raise exception 'This story is not published.' using errcode = 'P0001';
  end if;
  if new.parent_id is not null then
    select * into v_parent from public.news_comments where id = new.parent_id;
    if not found or v_parent.news_id is distinct from new.news_id then
      raise exception 'The comment you are replying to could not be found.' using errcode = 'P0001';
    end if;
    if v_parent.parent_id is not null then
      new.parent_id := v_parent.parent_id;  -- a reply to a reply joins the same thread
      select * into v_parent from public.news_comments where id = new.parent_id;
    end if;
    if v_parent.hidden_at is not null or v_parent.deleted_at is not null then
      raise exception 'That comment was removed, so it cannot be replied to.' using errcode = 'P0001';
    end if;
  end if;
  new.created_at := now();
  new.deleted_at := null;
  new.hidden_at := null;
  new.hidden_by := null;
  new.hidden_reason := null;
  perform public._news_throttle(new.user_id, 'comment', 5, interval '1 minute',
                                'You are commenting very quickly. Wait a minute and try again.');
  perform public._news_throttle(new.user_id, 'comment_day', 100, interval '1 day',
                                'You have reached today''s limit of 100 comments.');
  return new;
end;
$$;

drop trigger if exists news_comments_guard on public.news_comments;
create trigger news_comments_guard before insert on public.news_comments
  for each row execute function public.news_comment_guard();

-- A comment with replies is blanked, not deleted, whoever deletes it directly; deletes caused by something else
-- (a story or an account removed, a blanked comment tidied away) go through.
create or replace function public.news_comment_keep_replies()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if pg_trigger_depth() = 1 and exists (select 1 from public.news_comments r where r.parent_id = old.id) then
    if old.deleted_at is null then
      update public.news_comments set deleted_at = now(), content = '' where id = old.id;
    end if;
    return null;  -- already blank: nothing more to remove; the replies stay
  end if;
  return old;
end;
$$;

drop trigger if exists news_comments_keep_replies on public.news_comments;
create trigger news_comments_keep_replies before delete on public.news_comments
  for each row execute function public.news_comment_keep_replies();

-- When the last reply under a blanked comment goes, the blank goes too.
create or replace function public.news_comment_tidy()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.parent_id is not null
     and exists (select 1 from public.news_comments p where p.id = old.parent_id and p.deleted_at is not null)
     and not exists (select 1 from public.news_comments r where r.parent_id = old.parent_id) then
    delete from public.news_comments where id = old.parent_id;
  end if;
  return null;
end;
$$;

drop trigger if exists news_comments_tidy on public.news_comments;
create trigger news_comments_tidy after delete on public.news_comments
  for each row execute function public.news_comment_tidy();

-- ── A. Count keepers ───────────────────────────────────────────────────────

create or replace function public.news_count_likes()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    update public.news set like_count = like_count + 1 where id = new.news_id;
  else
    update public.news set like_count = greatest(like_count - 1, 0) where id = old.news_id;
  end if;
  return null;
end;
$$;

drop trigger if exists news_reactions_count on public.news_reactions;
create trigger news_reactions_count after insert or delete on public.news_reactions
  for each row execute function public.news_count_likes();

-- comment_count counts what readers see: not hidden, not blanked.
create or replace function public.news_count_comments()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_delta integer := 0;
  v_news uuid;
begin
  if tg_op in ('INSERT', 'UPDATE') then
    v_news := new.news_id;
    if new.hidden_at is null and new.deleted_at is null then v_delta := v_delta + 1; end if;
  end if;
  if tg_op in ('DELETE', 'UPDATE') then
    v_news := old.news_id;
    if old.hidden_at is null and old.deleted_at is null then v_delta := v_delta - 1; end if;
  end if;
  if v_delta <> 0 then
    update public.news set comment_count = greatest(comment_count + v_delta, 0) where id = v_news;
  end if;
  return null;
end;
$$;

drop trigger if exists news_comments_count on public.news_comments;
create trigger news_comments_count after insert or delete or update of hidden_at, deleted_at on public.news_comments
  for each row execute function public.news_count_comments();

create or replace function public.news_count_shares()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.news set share_count = share_count + 1 where id = new.news_id;
  return null;
end;
$$;

drop trigger if exists news_shares_count on public.news_shares;
create trigger news_shares_count after insert on public.news_shares
  for each row execute function public.news_count_shares();

create or replace function public.news_count_gifts()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.news_id is not null then
    update public.news set gift_count = gift_count + 1, gift_coins = gift_coins + new.coins where id = new.news_id;
  end if;
  return null;
end;
$$;

drop trigger if exists gifts_news_count on public.gifts;
create trigger gifts_news_count after insert on public.gifts
  for each row execute function public.news_count_gifts();

-- ── C. Reposts and their community-feed card stay together ─────────────────

create or replace function public.news_repost_unfeed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.posts where user_id = old.user_id and repost_of_news = old.news_id;
  return null;
end;
$$;

drop trigger if exists news_reposts_unfeed on public.news_reposts;
create trigger news_reposts_unfeed after delete on public.news_reposts
  for each row execute function public.news_repost_unfeed();

create or replace function public.news_repost_unref()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.repost_of_news is not null then
    delete from public.news_reposts where news_id = old.repost_of_news and user_id = old.user_id;
  end if;
  return null;
end;
$$;

drop trigger if exists posts_news_repost_unref on public.posts;
create trigger posts_news_repost_unref after delete on public.posts
  for each row execute function public.news_repost_unref();

-- ── A. Existing rows counted once ──────────────────────────────────────────

update public.news n set
  like_count = (select count(*) from public.news_reactions r where r.news_id = n.id),
  comment_count = (select count(*) from public.news_comments c
                    where c.news_id = n.id and c.hidden_at is null and c.deleted_at is null),
  repost_count = (select count(*) from public.news_reposts p where p.news_id = n.id),
  gift_count = (select count(*) from public.gifts g where g.news_id = n.id),
  gift_coins = (select coalesce(sum(g.coins), 0) from public.gifts g where g.news_id = n.id)
where n.like_count is distinct from (select count(*) from public.news_reactions r where r.news_id = n.id)
   or n.comment_count is distinct from (select count(*) from public.news_comments c
                                         where c.news_id = n.id and c.hidden_at is null and c.deleted_at is null)
   or n.repost_count is distinct from (select count(*) from public.news_reposts p where p.news_id = n.id);

-- ── C. Reading and changing engagement ─────────────────────────────────────

-- Counts of a story the caller may see, and the caller's own state. NULL when the story is not visible.
create or replace function public.news_engagement(p_news uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', n.id,
    'like_count', n.like_count, 'comment_count', n.comment_count, 'share_count', n.share_count,
    'repost_count', n.repost_count, 'view_count', coalesce(n.view_count, 0),
    'gift_count', n.gift_count, 'gift_coins', n.gift_coins,
    'liked', auth.uid() is not null
             and exists (select 1 from public.news_reactions r where r.news_id = n.id and r.user_id = auth.uid()),
    'bookmarked', auth.uid() is not null
             and exists (select 1 from public.saved_news s where s.news_id = n.id and s.user_id = auth.uid()),
    'reposted', auth.uid() is not null
             and exists (select 1 from public.news_reposts p where p.news_id = n.id and p.user_id = auth.uid()))
  from public.news n
  where n.id = p_news and (n.status = 'approved' or (auth.uid() is not null and n.author_id = auth.uid()))
$$;

-- The caller's likes, bookmarks and reposts among up to 100 stories (one call for a whole list).
create or replace function public.my_news_engagement(p_ids uuid[])
returns table (news_id uuid, liked boolean, bookmarked boolean, reposted boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select i.id,
         exists (select 1 from public.news_reactions r where r.news_id = i.id and r.user_id = auth.uid()),
         exists (select 1 from public.saved_news s where s.news_id = i.id and s.user_id = auth.uid()),
         exists (select 1 from public.news_reposts p where p.news_id = i.id and p.user_id = auth.uid())
    from (select distinct unnest(p_ids[1:100]) as id) i
   where auth.uid() is not null
$$;

-- Like, bookmark or repost (p_on true) or undo it (false). Doing what is already done changes nothing.
create or replace function public.news_engage(p_news uuid, p_action text, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_story public.news%rowtype;
  v_rows integer := 0;
begin
  if v_uid is null then raise exception 'Please sign in first.' using errcode = 'P0001'; end if;
  if p_action is null or p_action not in ('like', 'bookmark', 'repost') or p_on is null then
    raise exception 'Unknown action.' using errcode = '22023';
  end if;
  select * into v_story from public.news where id = p_news;
  if not found or (v_story.status <> 'approved' and v_story.author_id is distinct from v_uid) then
    raise exception 'This story could not be found.' using errcode = 'P0002';
  end if;

  if p_action = 'like' then
    if p_on then
      insert into public.news_reactions (news_id, user_id) values (p_news, v_uid) on conflict (news_id, user_id) do nothing;
      get diagnostics v_rows = row_count;
    else
      delete from public.news_reactions where news_id = p_news and user_id = v_uid;
    end if;
  elsif p_action = 'bookmark' then
    if p_on then
      insert into public.saved_news (news_id, user_id) values (p_news, v_uid) on conflict (news_id, user_id) do nothing;
    else
      delete from public.saved_news where news_id = p_news and user_id = v_uid;
    end if;
  else
    if p_on then
      insert into public.news_reposts (news_id, user_id) values (p_news, v_uid) on conflict (news_id, user_id) do nothing;
      get diagnostics v_rows = row_count;
      insert into public.posts (user_id, content, post_type, repost_of_news)
      values (v_uid, '🔁', 'news_repost', p_news)
      on conflict (user_id, repost_of_news) where repost_of_news is not null do nothing;
    else
      delete from public.news_reposts where news_id = p_news and user_id = v_uid;
    end if;
  end if;

  -- One notice per person, story and kind a day, however often they toggle.
  if v_rows > 0 and v_story.author_id is not null and v_story.author_id <> v_uid
     and not exists (select 1 from public.notifications
                      where recipient_id = v_story.author_id and actor_id = v_uid
                        and type = case p_action when 'like' then 'news_like' else 'news_repost' end
                        and link = '/news/' || p_news::text and created_at > now() - interval '1 day') then
    insert into public.notifications (recipient_id, actor_id, type, message, link)
    values (v_story.author_id, v_uid, case p_action when 'like' then 'news_like' else 'news_repost' end,
            case p_action when 'like' then 'liked your story' else 'reposted your story' end,
            '/news/' || p_news::text);
  end if;

  return public.news_engagement(p_news);
end;
$$;

-- ── D. Comments ────────────────────────────────────────────────────────────

create or replace function public.add_news_comment(p_news uuid, p_content text, p_parent uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_comment public.news_comments%rowtype;
  v_author uuid;
  v_parent_author uuid;
  v_profile public.profiles%rowtype;
begin
  if v_uid is null then raise exception 'Please sign in to comment.' using errcode = 'P0001'; end if;
  insert into public.news_comments (news_id, user_id, content, parent_id)
  values (p_news, v_uid, p_content, p_parent)
  returning * into v_comment;

  select author_id into v_author from public.news where id = p_news;
  if v_author is not null and v_author <> v_uid then
    insert into public.notifications (recipient_id, actor_id, type, message, link)
    values (v_author, v_uid, 'news_comment', 'commented on your story', '/news/' || p_news::text);
  end if;
  if v_comment.parent_id is not null then
    select user_id into v_parent_author from public.news_comments where id = v_comment.parent_id;
    if v_parent_author is not null and v_parent_author <> v_uid and v_parent_author is distinct from v_author then
      insert into public.notifications (recipient_id, actor_id, type, message, link)
      values (v_parent_author, v_uid, 'news_reply', 'replied to your comment', '/news/' || p_news::text);
    end if;
  end if;

  select * into v_profile from public.profiles where id = v_uid;
  return jsonb_build_object(
    'id', v_comment.id, 'news_id', v_comment.news_id, 'user_id', v_comment.user_id, 'content', v_comment.content,
    'parent_id', v_comment.parent_id, 'created_at', v_comment.created_at, 'deleted_at', null,
    'profiles', jsonb_build_object('full_name', v_profile.full_name, 'display_name', v_profile.display_name,
                                   'avatar_url', v_profile.avatar_url, 'is_verified', v_profile.is_verified,
                                   'verification_label', v_profile.verification_label,
                                   'specialty', v_profile.specialty));
end;
$$;

-- Deletes the caller's own comment; one with replies is blanked instead (news_comment_keep_replies).
create or replace function public.delete_news_comment(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_comment public.news_comments%rowtype;
begin
  select * into v_comment from public.news_comments where id = p_id for update;
  if v_uid is null or not found or v_comment.user_id is distinct from v_uid or v_comment.deleted_at is not null then
    raise exception 'This comment could not be found.' using errcode = 'P0002';
  end if;
  delete from public.news_comments where id = p_id;
  return jsonb_build_object('id', p_id,
    'removed', case when exists (select 1 from public.news_comments where id = p_id) then 'blanked' else 'deleted' end,
    'comment_count', (select comment_count from public.news where id = v_comment.news_id));
end;
$$;

-- Editors hide or restore a comment (service role only; admin-auth passes the id requireAdmin resolved). Hiding a
-- comment hides the replies under it; restoring it brings back the replies hidden with it.
create or replace function public.news_admin_comment(p_admin_id uuid, p_comment uuid, p_action text,
                                                     p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_comment public.news_comments%rowtype;
  v_reason text := nullif(btrim(p_reason), '');
  v_now timestamptz := now();
  v_rows integer;
begin
  if not exists (select 1 from public.admin_users where id = p_admin_id and is_active) then
    raise exception 'Active admin access required.' using errcode = '42501';
  end if;
  if coalesce((public.get_admin_permissions(p_admin_id) ->> 'news')::boolean, false) is not true then
    raise exception 'Your admin role does not include News.' using errcode = '42501';
  end if;
  if p_action not in ('hide', 'restore') then raise exception 'Unknown action.' using errcode = '22023'; end if;

  select * into v_comment from public.news_comments where id = p_comment for update;
  if not found then raise exception 'This comment could not be found.' using errcode = 'P0002'; end if;

  if p_action = 'hide' then
    if v_comment.hidden_at is not null then raise exception 'This comment is already hidden.' using errcode = 'P0001'; end if;
    if v_reason is null or char_length(v_reason) < 3 or char_length(v_reason) > 500 then
      raise exception 'Give a reason (3 to 500 characters).' using errcode = 'P0001';
    end if;
    update public.news_comments set hidden_at = v_now, hidden_by = p_admin_id, hidden_reason = v_reason where id = p_comment;
    update public.news_comments set hidden_at = v_now, hidden_by = p_admin_id, hidden_reason = 'Part of a hidden thread'
     where parent_id = p_comment and hidden_at is null;
    get diagnostics v_rows = row_count;
    if v_comment.user_id is not null and v_comment.deleted_at is null then
      insert into public.notifications (recipient_id, actor_id, type, message, link)
      values (v_comment.user_id, null, 'news_comment_hidden',
              'Your comment was hidden by the CareFind team: ' || left(v_reason, 200),
              '/news/' || v_comment.news_id::text);
    end if;
  else
    if v_comment.hidden_at is null then raise exception 'This comment is not hidden.' using errcode = 'P0001'; end if;
    update public.news_comments set hidden_at = null, hidden_by = null, hidden_reason = null
     where parent_id = p_comment and hidden_at = v_comment.hidden_at;
    get diagnostics v_rows = row_count;
    update public.news_comments set hidden_at = null, hidden_by = null, hidden_reason = null where id = p_comment;
  end if;

  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (p_admin_id, 'news_comment.' || p_action, 'news_comments', p_comment::text,
          jsonb_build_object('hidden_at', v_comment.hidden_at, 'hidden_reason', v_comment.hidden_reason,
                             'news_id', v_comment.news_id, 'user_id', v_comment.user_id),
          jsonb_build_object('reason', v_reason, 'replies', v_rows));

  return jsonb_build_object('id', p_comment, 'hidden', p_action = 'hide', 'replies', v_rows,
                            'comment_count', (select comment_count from public.news where id = v_comment.news_id));
end;
$$;

-- ── E. Views ───────────────────────────────────────────────────────────────

-- Counts one view per story, viewer and day. p_browser_key: a random id the browser keeps, for readers who are not
-- signed in. The story's authors' own views are not counted.
create or replace function public.record_news_view(p_news uuid, p_browser_key uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_key text;
  v_story public.news%rowtype;
  v_rows integer;
  v_views integer;
begin
  v_key := case when v_uid is not null then 'u:' || v_uid::text
                when p_browser_key is not null then 'b:' || p_browser_key::text end;
  select * into v_story from public.news where id = p_news and status = 'approved';
  if not found or v_key is null then
    return jsonb_build_object('counted', false, 'view_count', coalesce(v_story.view_count, 0));
  end if;
  if v_uid is not null and (v_uid = v_story.author_id
     or exists (select 1 from public.news_contributors c where c.news_id = p_news and c.user_id = v_uid)) then
    return jsonb_build_object('counted', false, 'view_count', coalesce(v_story.view_count, 0));
  end if;

  delete from public.news_views where news_id = p_news and day < current_date - 1;
  insert into public.news_views (news_id, day, viewer_key) values (p_news, current_date, v_key)
  on conflict do nothing;
  get diagnostics v_rows = row_count;
  if v_rows > 0 then
    update public.news set view_count = coalesce(view_count, 0) + 1 where id = p_news returning view_count into v_views;
  else
    v_views := coalesce(v_story.view_count, 0);
  end if;
  return jsonb_build_object('counted', v_rows > 0, 'view_count', v_views);
end;
$$;

-- ── F. Shares ──────────────────────────────────────────────────────────────

-- Call only once a share happened: the system share sheet completed, the link was copied, or a channel's share link
-- was opened. One per story, sharer, channel and day.
create or replace function public.record_news_share(p_news uuid, p_channel text, p_browser_key uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_key text;
  v_rows integer;
begin
  if p_channel is null or p_channel not in ('native', 'copy', 'whatsapp', 'x', 'facebook', 'linkedin', 'telegram', 'email') then
    raise exception 'Unknown share channel.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.news where id = p_news and status = 'approved') then
    raise exception 'This story could not be found.' using errcode = 'P0002';
  end if;
  v_key := case when v_uid is not null then 'u:' || v_uid::text
                when p_browser_key is not null then 'b:' || p_browser_key::text end;
  if v_key is null then
    return jsonb_build_object('counted', false, 'share_count', (select share_count from public.news where id = p_news));
  end if;
  insert into public.news_shares (news_id, user_id, sharer_key, channel)
  values (p_news, v_uid, v_key, p_channel)
  on conflict on constraint news_shares_once_a_day do nothing;
  get diagnostics v_rows = row_count;
  return jsonb_build_object('counted', v_rows > 0, 'share_count', (select share_count from public.news where id = p_news));
end;
$$;

-- ── G. Gifts (the existing function and ledger; one more, optional target) ─

drop function if exists public.send_gift(uuid, integer, text, text, uuid, uuid);
create or replace function public.send_gift(p_recipient uuid, p_coins integer, p_gift_type text, p_gift_emoji text,
                                            p_post_id uuid default null, p_live_session_id uuid default null,
                                            p_news_id uuid default null)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_sender uuid := auth.uid();
  v_reference text;
begin
  if v_sender is null then
    return 'unauthorized';
  end if;
  if p_recipient is null or v_sender = p_recipient then
    return 'self';
  end if;
  if p_coins is null or p_coins <= 0 then
    return 'invalid_coins';
  end if;
  if not exists (select 1 from auth.users where id = p_recipient) then
    return 'recipient_not_found';
  end if;
  -- A gift on an article goes to one of its authors, on a published story, and to nothing else at the same time.
  if p_news_id is not null then
    if p_post_id is not null or p_live_session_id is not null then
      return 'invalid_target';
    end if;
    if not exists (select 1 from public.news where id = p_news_id and status = 'approved') then
      return 'news_not_found';
    end if;
    if not exists (select 1 from public.news where id = p_news_id and author_id = p_recipient)
       and not exists (select 1 from public.news_contributors where news_id = p_news_id and user_id = p_recipient) then
      return 'not_an_author';
    end if;
  end if;

  v_reference := 'gift_' || gen_random_uuid()::text;
  if not public._post_coin_transfer(v_sender, p_recipient, p_coins, 'gift_sent', 'gift_received', v_reference,
                                    jsonb_build_object('post_id', p_post_id, 'live_session_id', p_live_session_id,
                                                       'news_id', p_news_id)) then
    return 'insufficient';
  end if;

  insert into public.gifts (sender_id, recipient_id, post_id, live_session_id, news_id, gift_type, gift_emoji, coins)
  values (v_sender, p_recipient, p_post_id, p_live_session_id, p_news_id, p_gift_type, p_gift_emoji, p_coins);

  insert into public.transactions (user_id, type, amount, reference, status)
  values (v_sender,    'gift_sent',     -p_coins, v_reference, 'success'),
         (p_recipient, 'gift_received',  p_coins, v_reference, 'success');

  return 'ok';
end;
$function$;

-- ── H. Policies and privileges ─────────────────────────────────────────────

drop policy if exists "read saved news" on public.saved_news;  -- S2: "manage own saved news" still lets owners read

drop policy if exists "read news comments" on public.news_comments;
drop policy if exists "Read visible news comments" on public.news_comments;
create policy "Read visible news comments" on public.news_comments for select to public
  using (hidden_at is null and exists (select 1 from public.news n where n.id = news_id));  -- news RLS: published or own

revoke all on public.news_reactions from anon, authenticated;
grant select on public.news_reactions to anon, authenticated;
grant insert (news_id, user_id), delete on public.news_reactions to authenticated;

revoke all on public.saved_news from anon, authenticated;
grant select, insert (news_id, user_id), delete on public.saved_news to authenticated;

revoke all on public.news_reposts from anon, authenticated;
grant select on public.news_reposts to anon, authenticated;
grant insert (news_id, user_id), delete on public.news_reposts to authenticated;

revoke all on public.news_comments from anon, authenticated;
grant select (id, news_id, user_id, content, created_at, parent_id, deleted_at) on public.news_comments to anon, authenticated;
grant insert (news_id, user_id, content, parent_id), delete on public.news_comments to authenticated;

grant select (like_count, comment_count, share_count, gift_count, gift_coins) on public.news to anon, authenticated;

revoke all on public.news_views, public.news_shares, public.news_action_log from public, anon, authenticated;
grant all on public.news_reactions, public.saved_news, public.news_reposts, public.news_comments,
             public.news_views, public.news_shares, public.news_action_log to service_role;

revoke all on function public._news_throttle(uuid, text, integer, interval, text) from public, anon, authenticated;
revoke all on function public.news_engagement_guard() from public, anon, authenticated;
revoke all on function public.news_comment_guard() from public, anon, authenticated;
revoke all on function public.news_comment_keep_replies() from public, anon, authenticated;
revoke all on function public.news_comment_tidy() from public, anon, authenticated;
revoke all on function public.news_count_likes() from public, anon, authenticated;
revoke all on function public.news_count_comments() from public, anon, authenticated;
revoke all on function public.news_count_shares() from public, anon, authenticated;
revoke all on function public.news_count_gifts() from public, anon, authenticated;
revoke all on function public.news_repost_unfeed() from public, anon, authenticated;
revoke all on function public.news_repost_unref() from public, anon, authenticated;

revoke all on function public.news_engagement(uuid) from public;
grant execute on function public.news_engagement(uuid) to anon, authenticated, service_role;
revoke all on function public.my_news_engagement(uuid[]) from public, anon;
grant execute on function public.my_news_engagement(uuid[]) to authenticated;
revoke all on function public.news_engage(uuid, text, boolean) from public, anon;
grant execute on function public.news_engage(uuid, text, boolean) to authenticated;
revoke all on function public.add_news_comment(uuid, text, uuid) from public, anon;
grant execute on function public.add_news_comment(uuid, text, uuid) to authenticated;
revoke all on function public.delete_news_comment(uuid) from public, anon;
grant execute on function public.delete_news_comment(uuid) to authenticated;
revoke all on function public.news_admin_comment(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.news_admin_comment(uuid, uuid, text, text) to service_role;
revoke all on function public.record_news_view(uuid, uuid) from public;
grant execute on function public.record_news_view(uuid, uuid) to anon, authenticated;
revoke all on function public.record_news_share(uuid, text, uuid) from public;
grant execute on function public.record_news_share(uuid, text, uuid) to anon, authenticated;
revoke all on function public.send_gift(uuid, integer, text, text, uuid, uuid, uuid) from public, anon;
grant execute on function public.send_gift(uuid, integer, text, text, uuid, uuid, uuid) to authenticated, service_role;

commit;
