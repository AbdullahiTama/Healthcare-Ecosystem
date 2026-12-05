-- ─────────────────────────────────────────────────────────────────────────────
-- CareFind News baseline: the live news tables, policies and functions, written down as they are.
-- CODE_AUDIT A76. Plan: docs/carefind/CAREFIND_IMPLEMENTATION_PLAN.md §1 "Schema drift", §5.2 (Phase 2, owner approved
-- 2026-12-04).
-- Status: APPLIED 2026-12-05 with owner approval (version 20261205113328); idempotent, no live change expected.
-- Written from the live catalogue read 2026-12-04 (columns, constraints, indexes, policies,
-- triggers, function bodies). Every statement is idempotent; on the live database it changes nothing.
-- Drift check 2026-12-05 (read-only): the live policies, triggers and News functions still match this file.
-- Tested on PGlite: apps/carefind/src/test/news/newsEditorialWorkflow.db.test.js (baseline runs twice, unchanged).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM
--   `news`, `news_reactions`, `news_comments`, `saved_news`, their policies, `increment_news_view` and
--   `seo_touch_news` exist live but in no migration file (created through the dashboard). Only `news_reposts`
--   (carefind_20260816_news_reposts) and `news.updated_at` (carefind_20270201_seo_updated_at) are in the repository.
--   A change to these tables could not be reviewed against a known starting point.
--
-- FIX
--   Record the live definitions exactly, including what is wrong with them, so the next migration
--   (carefind_20270303_news_editorial_workflow) changes a written-down state. Defects kept here on purpose and fixed
--   elsewhere: open grants (A75, fixed in 20270303), `saved_news` readable by all (A74, Phase 4),
--   `increment_news_view` as SECURITY INVOKER without an UPDATE policy (B4, Phase 4).
--
-- KNOWN ODDITIES (recorded, not changed)
--   * Two foreign keys from news.author_id to profiles: news_author_id_fkey (ON DELETE SET NULL) and fk_news_author
--     (ON DELETE CASCADE, NOT VALID). Both fire when a profile is deleted; the cascade wins, so deleting a profile
--     deletes that person's articles. news_comments has the same pair for user_id (both cascade). Which behaviour is
--     wanted for articles is an owner decision (CODE_AUDIT A76).
--   * In a database built from this folder alone, carefind_20260816_news_reposts sorts before this file and expects
--     `news` to exist. The live database already has every table; a fresh build must run this file first.
--
-- SECURITY IMPLICATIONS
--   None: no definition changes. The live grants (every privilege for anon and authenticated) are recorded in a
--   comment, not granted again; 20270303 narrows them for `news`.
--
-- ROLLBACK
--   Nothing to roll back (no change on the live database). Do not drop these tables.
-- ─────────────────────────────────────────────────────────────────────────────

begin;

create table if not exists public.news (
  id uuid primary key default gen_random_uuid(),
  headline text not null,
  subtitle text,
  body text,
  hero_image_url text,
  author_id uuid,
  status text default 'pending'::text,
  created_at timestamptz default now(),
  published_at timestamptz,
  contact_phone text,
  contact_email text,
  posting_as_business_id uuid,
  view_count integer default 0,
  repost_count integer not null default 0,
  updated_at timestamptz default now()
);

create table if not exists public.news_reactions (
  id uuid primary key default gen_random_uuid(),
  news_id uuid,
  user_id uuid,
  created_at timestamptz default now()
);

create table if not exists public.news_comments (
  id uuid primary key default gen_random_uuid(),
  news_id uuid,
  user_id uuid,
  content text not null,
  created_at timestamptz default now(),
  parent_id uuid
);

create table if not exists public.saved_news (
  id uuid primary key default gen_random_uuid(),
  news_id uuid,
  user_id uuid,
  created_at timestamptz default now()
);

-- Constraints, added only when missing (names as live).
do $$
declare
  c record;
begin
  for c in
    select * from (values
      ('public.news'::regclass, 'news_author_id_fkey', 'foreign key (author_id) references public.profiles(id) on delete set null'),
      ('public.news'::regclass, 'fk_news_author', 'foreign key (author_id) references public.profiles(id) on delete cascade not valid'),
      ('public.news'::regclass, 'news_posting_as_business_id_fkey', 'foreign key (posting_as_business_id) references public.businesses(id) on delete set null'),
      ('public.news_reactions'::regclass, 'news_reactions_news_id_fkey', 'foreign key (news_id) references public.news(id) on delete cascade'),
      ('public.news_reactions'::regclass, 'news_reactions_user_id_fkey', 'foreign key (user_id) references public.profiles(id) on delete cascade'),
      ('public.news_reactions'::regclass, 'news_reactions_news_id_user_id_key', 'unique (news_id, user_id)'),
      ('public.news_comments'::regclass, 'news_comments_news_id_fkey', 'foreign key (news_id) references public.news(id) on delete cascade'),
      ('public.news_comments'::regclass, 'news_comments_user_id_fkey', 'foreign key (user_id) references public.profiles(id) on delete cascade'),
      ('public.news_comments'::regclass, 'fk_news_comments_user', 'foreign key (user_id) references public.profiles(id) on delete cascade not valid'),
      ('public.news_comments'::regclass, 'news_comments_parent_id_fkey', 'foreign key (parent_id) references public.news_comments(id) on delete cascade'),
      ('public.saved_news'::regclass, 'saved_news_news_id_fkey', 'foreign key (news_id) references public.news(id) on delete cascade'),
      ('public.saved_news'::regclass, 'saved_news_user_id_fkey', 'foreign key (user_id) references public.profiles(id) on delete cascade'),
      ('public.saved_news'::regclass, 'saved_news_news_id_user_id_key', 'unique (news_id, user_id)')
    ) as t(tbl, name, def)
  loop
    if not exists (select 1 from pg_constraint where conrelid = c.tbl and conname = c.name) then
      execute format('alter table %s add constraint %I %s', c.tbl, c.name, c.def);
    end if;
  end loop;
end $$;

create index if not exists idx_news_author_id_fk on public.news (author_id);
create index if not exists idx_news_posting_as_business_id_fk on public.news (posting_as_business_id);
create index if not exists idx_news_reactions_news_id_fk on public.news_reactions (news_id);
create index if not exists idx_news_reactions_user_id_fk on public.news_reactions (user_id);
create index if not exists idx_news_comments_news_id_fk on public.news_comments (news_id);
create index if not exists idx_news_comments_user_id_fk on public.news_comments (user_id);
create index if not exists idx_news_comments_parent on public.news_comments (parent_id);
create index if not exists idx_saved_news_news_id_fk on public.saved_news (news_id);
create index if not exists idx_saved_news_user_id_fk on public.saved_news (user_id);

alter table public.news enable row level security;
alter table public.news_reactions enable row level security;
alter table public.news_comments enable row level security;
alter table public.saved_news enable row level security;

-- Policies, created only when missing so the live ones are never dropped and re-created.
do $$
declare
  p record;
begin
  for p in
    select * from (values
      ('news', 'Public reads approved news',
       'for select to public using ((status = ''approved''::text) or (author_id = (select auth.uid())))'),
      ('news', 'Users submit news',
       'for insert to public with check ((author_id = (select auth.uid())) and (status = ''pending''::text))'),
      ('news_reactions', 'manage own news reactions',
       'for all to public using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))'),
      ('news_reactions', 'read news reactions', 'for select to public using (true)'),
      ('news_comments', 'read news comments', 'for select to public using (true)'),
      ('news_comments', 'insert own news comment', 'for insert to public with check (user_id = (select auth.uid()))'),
      ('news_comments', 'delete own news comment', 'for delete to public using (user_id = (select auth.uid()))'),
      ('saved_news', 'manage own saved news',
       'for all to public using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))'),
      ('saved_news', 'read saved news', 'for select to public using (true)')
    ) as t(tbl, name, def)
  loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = p.tbl and policyname = p.name) then
      execute format('create policy %I on public.%I %s', p.name, p.tbl, p.def);
    end if;
  end loop;
end $$;

-- Live grants, recorded and deliberately not re-applied (re-running this file after 20270303 must not reopen them):
--   anon, authenticated, service_role: every privilege (SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER)
--   on news, news_reactions, news_comments, saved_news.

-- Live function bodies, verbatim.
create or replace function public.increment_news_view(news_id uuid)
 returns void
 language sql
 set search_path to 'public'
as $function$
  update news set view_count = coalesce(view_count, 0) + 1 where id = news_id;
$function$;

create or replace function public.seo_touch_news()
 returns trigger
 language plpgsql
 set search_path to 'public', 'pg_temp'
as $function$
BEGIN
  NEW.updated_at := CASE WHEN ROW(NEW.headline, NEW.subtitle, NEW.body, NEW.hero_image_url, NEW.status)
                          IS DISTINCT FROM ROW(OLD.headline, OLD.subtitle, OLD.body, OLD.hero_image_url, OLD.status)
                         THEN now() ELSE OLD.updated_at END;
  RETURN NEW;
END $function$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid = 'public.news'::regclass and tgname = 'seo_touch_updated_at') then
    create trigger seo_touch_updated_at before update on public.news for each row execute function public.seo_touch_news();
  end if;
end $$;

commit;
