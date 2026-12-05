-- ─────────────────────────────────────────────────────────────────────────────
-- CareFind News editorial workflow: checked submissions, author edits, admin review with reasons, revision history.
-- CODE_AUDIT A75 (write integrity), A79 (contact details readable by anyone), A73/B5 (queue position).
-- Plan: docs/carefind/CAREFIND_IMPLEMENTATION_PLAN.md §5.2 Phase 2 (owner approved 2026-12-04).
-- Decisions: docs/carefind/CAREFIND_TECHNICAL_DECISIONS.md D2, D4, D9, D10.
-- Status: APPLIED to the live project 2026-12-05 (owner approval: "apply all the migrations you haven't before"),
--   recorded as 20261205213204. Readiness re-checked just before (6 rows, statuses pending/approved, longest headline
--   86, subtitle 300, body 9,178 bytes). Live probes (rolled back): a direct client insert asking for 'approved' was
--   stored as pending; inserting view_count refused (42501); contact_phone unreadable to clients (42501); a duplicate
--   pending headline refused; an image outside the author's folder refused; author edit raised the version; a stale
--   version refused; news_queue_info answered with counts; news_revisions unreadable to clients (42501).
-- Readiness, checked read-only on the live project 2026-12-05: all 6 rows satisfy the new checks (status set and
-- valid, headlines 1-200, summaries <= 300, bodies < 500 kB); every query in the deployed build (7fc4ffb) names its
-- columns and none reads contact_phone/contact_email, so the column grants do not break it. Apply after the
-- baseline, with the owner's approval; then probe (rolled back) and record the evidence here.
-- Tested on PGlite: apps/carefind/src/test/news/newsEditorialWorkflow.db.test.js
-- Requires: carefind_20270302_news_baseline (the live state this file changes).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM (live catalogue, read 2026-12-04)
--   1. anon and authenticated hold every privilege on `news`. The select policy shows approved rows to everyone, so
--      `contact_phone` and `contact_email`, which the composer promises are "not shown publicly", can be read by
--      anyone with the public key for every approved article (1 of the 2 approved articles has both). (A79)
--   2. The insert policy checks only author and status: an author can set view_count, repost_count, published_at,
--      posting_as_business_id (credited on crawler pages once approved) and any hero_image_url. (A75)
--   3. `approve_news` in admin-auth spreads the browser's `edits` into the update: any column, any active admin role,
--      no check of the content, the audit row written from the browser. (A75)
--   4. No status constraint, no review fields (who, when, why rejected), no history: an admin edit overwrites the
--      author's text with no record. Authors cannot correct a pending story or resubmit a rejected one.
--   5. The queue position reads all pending rows, but RLS returns only the writer's own (B5).
--
-- FIX
--   A. Columns: submitted_at, reviewed_by, reviewed_at, rejection_reason, content_version; status NOT NULL with a
--      CHECK (pending, approved, rejected); length checks on headline, subtitle, body, reason.
--   B. One content check, news_content_problem(), used by a BEFORE INSERT OR UPDATE trigger on `news`, so it applies
--      to every path: the app on main, the app still deployed from 7fc4ffb (A48, which inserts directly), admin-auth
--      (service role) and the functions below. Body: a JSON array of text, drawing and image blocks (or legacy plain
--      text); image blocks carry only a storage path in the author's own news-images folder (or an active admin's,
--      for images an editor adds), alt text required, 20 images at most. Hero image: a news-images URL in the
--      author's folder (or the deployed app's flat news-<own id>-<ms> name, transitional, A72).
--   C. The same trigger, on a submission from a client role: forces status pending, counters 0, no publish date, no
--      business attribution, no review fields; requires contact phone and email; refuses a 6th submission within 24
--      hours and a second pending story with the same headline (duplicate submissions). On every update: the author
--      cannot be changed (except to NULL by the profile foreign key); content_version goes up when the content
--      changes; approving stamps published_at if missing.
--   D. news_revisions: append-only, one full snapshot per submission, author edit, resubmission, admin edit, approval
--      and rejection, written by an AFTER trigger (so the deployed app's paths are recorded too). Read by admin-auth
--      only.
--   E. Functions: update_my_news (author edits a pending or rejected story; a rejected one goes back to the queue;
--      optimistic version check; 30 edits an hour), get_my_news_draft (the author's own story including contact
--      details, for editing), news_queue_info (queue positions as counts, fixes B5), news_admin_review (service role
--      only: save / approve / reject with reason, allow-listed fields, news permission checked, audit row and the
--      author's notification written in the same transaction).
--   F. Grants: anon and authenticated lose every privilege on `news`; both get SELECT on the public columns only
--      (contact details excluded); authenticated gets INSERT on the submission columns only. No UPDATE, DELETE or
--      TRUNCATE for clients: changes go through the functions.
--
-- SECURITY IMPLICATIONS
--   * Contact details become readable only by the service role (admin-auth) and by the author through
--     get_my_news_draft. The public article, list, crawler and Open Graph reads use named public columns and are
--     unaffected (checked: newsRepository, hooks/queries, postRepository, api/_handlers/seo.js, sitemap.js, og.js).
--   * The deployed app (7fc4ffb) keeps working: its insert uses only granted columns, its reads only public columns,
--     its admin approval goes through admin-auth with the service role (still checked by the trigger; it cannot
--     change the author or store unusable content).
--   * news_admin_review trusts p_admin_id: it is executable by service_role only, and admin-auth passes the id that
--     requireAdmin resolved from the caller's session. It re-checks that the admin is active and holds `news`.
--   * news_content_problem can tell a caller whether a given uuid is an active admin's auth id (an image path in
--     that folder is accepted); learning anything needs the uuid already. Accepted.
--   * Client roles cannot read news_revisions or execute the admin function. Revisions cascade with the article;
--     admin-auth writes an admin_audit_log row before a delete.
--
-- EFFECT ON EXISTING DATA
--   6 rows (2 approved, 4 pending): submitted_at := created_at; content_version 1; no revision rows are invented for
--   the past. All satisfy the new checks (longest headline 86, subtitle 300, body 9,126 characters; statuses only
--   pending and approved). The content check runs on writes only, so an old body is checked when it is next edited.
--
-- ROLLBACK (restores the previous behaviour; keeps the new columns and the revision rows, which are harmless)
--   begin;
--   drop trigger if exists news_guard_write on public.news;
--   drop trigger if exists news_record_revision on public.news;
--   drop function if exists public.update_my_news(uuid, integer, text, text, text, text, text, text);
--   drop function if exists public.get_my_news_draft(uuid);
--   drop function if exists public.news_queue_info();
--   drop function if exists public.news_admin_review(uuid, uuid, text, jsonb, text, integer);
--   alter table public.news drop constraint if exists news_status_check;
--   alter table public.news alter column status drop not null;
--   grant all on public.news to anon, authenticated;
--   commit;
-- ─────────────────────────────────────────────────────────────────────────────

begin;

-- ── A. Columns and constraints ─────────────────────────────────────────────

alter table public.news
  add column if not exists submitted_at timestamptz,
  add column if not exists reviewed_by uuid references public.admin_users(id) on delete set null,
  add column if not exists reviewed_at timestamptz,
  add column if not exists rejection_reason text,
  add column if not exists content_version integer not null default 1;

update public.news set submitted_at = coalesce(created_at, now()) where submitted_at is null;
alter table public.news alter column submitted_at set default now();
alter table public.news alter column submitted_at set not null;

update public.news set status = 'pending' where status is null;
alter table public.news alter column status set not null;

alter table public.news drop constraint if exists news_status_check;
alter table public.news add constraint news_status_check check (status in ('pending', 'approved', 'rejected'));
alter table public.news drop constraint if exists news_headline_length;
alter table public.news add constraint news_headline_length check (char_length(btrim(headline)) between 1 and 200);
alter table public.news drop constraint if exists news_subtitle_length;
alter table public.news add constraint news_subtitle_length check (subtitle is null or char_length(subtitle) <= 300);
alter table public.news drop constraint if exists news_body_size;
alter table public.news add constraint news_body_size check (body is null or octet_length(body) <= 500000);
alter table public.news drop constraint if exists news_rejection_reason_length;
alter table public.news add constraint news_rejection_reason_length
  check (rejection_reason is null or char_length(rejection_reason) <= 1000);
alter table public.news drop constraint if exists news_content_version_positive;
alter table public.news add constraint news_content_version_positive check (content_version >= 1);

create index if not exists idx_news_status_submitted on public.news (status, submitted_at, id);
create index if not exists idx_news_status_published on public.news (status, published_at desc);
create index if not exists idx_news_reviewed_by_fk on public.news (reviewed_by);

-- ── D. Revision history ────────────────────────────────────────────────────

create table if not exists public.news_revisions (
  id bigint generated always as identity primary key,
  news_id uuid not null references public.news(id) on delete cascade,
  version integer not null,
  kind text not null check (kind in ('submitted', 'author_edit', 'resubmitted', 'admin_edit', 'approved', 'rejected')),
  actor_user_id uuid,
  actor_admin_id uuid references public.admin_users(id) on delete set null,
  status text not null,
  headline text not null,
  subtitle text,
  body text,
  hero_image_url text,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists idx_news_revisions_news on public.news_revisions (news_id, id);
create index if not exists idx_news_revisions_actor_user on public.news_revisions (actor_user_id, created_at);
create index if not exists idx_news_revisions_actor_admin_fk on public.news_revisions (actor_admin_id);
alter table public.news_revisions enable row level security;
revoke all on public.news_revisions from public, anon, authenticated;
grant select, insert on public.news_revisions to service_role;

-- ── B. The content check ───────────────────────────────────────────────────

-- True when an image in `p_folder` may appear in an article by `p_author`: the author's own folder, or the folder of
-- an active admin (an editor adding or replacing an image). Definer: clients cannot read admin_users.
create or replace function public.news_media_folder_ok(p_folder text, p_author uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_folder is not null and (
    p_folder = p_author::text
    or exists (select 1 from public.admin_users a where a.auth_user_id::text = p_folder and a.is_active)
  )
$$;

-- NULL when the content may be stored; otherwise the reason, worded for the writer. Mirrored in
-- apps/carefind/src/modules/news-publishing/articleBlocks.js (validateArticle), which shows the same messages before
-- anything is sent.
create or replace function public.news_content_problem(
  p_author uuid, p_headline text, p_subtitle text, p_body text, p_hero text
)
returns text
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  c_path constant text :=
    '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9]{10,16}-[a-z0-9]{1,16}\.(jpg|jpeg|png|webp)$';
  v_body jsonb;
  v_block jsonb;
  v_type text;
  v_path text;
  v_images integer := 0;
  v_dim text;
begin
  if p_headline is null or char_length(btrim(p_headline)) = 0 then return 'Add a headline.'; end if;
  if char_length(btrim(p_headline)) > 200 then return 'The headline is too long (200 characters at most).'; end if;
  if p_subtitle is not null and char_length(p_subtitle) > 300 then
    return 'The summary is too long (300 characters at most).';
  end if;
  if p_body is null or btrim(p_body) = '' then return 'Write the article before submitting.'; end if;
  if octet_length(p_body) > 500000 then return 'The article is too long. Split it into two stories.'; end if;

  if nullif(p_hero, '') is not null then
    if p_hero !~ '^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/news-images/' then
      return 'The main image must be uploaded through CareFind.';
    end if;
    v_path := substring(p_hero from '/storage/v1/object/public/news-images/(.*)$');
    if v_path ~ c_path then
      if not public.news_media_folder_ok(substring(v_path from c_path), p_author) then
        return 'The main image must be one uploaded for this story.';
      end if;
    elsif p_author is null or v_path !~ ('^news-' || p_author::text || '-[0-9]+\.[A-Za-z0-9]+$') then
      return 'The main image must be one uploaded for this story.';
    end if;
  end if;

  if left(btrim(p_body), 1) <> '[' then return null; end if;  -- legacy plain-text body

  begin
    v_body := p_body::jsonb;
  exception when others then
    return 'The article could not be read. Copy your text somewhere safe and try again.';
  end;
  if jsonb_typeof(v_body) <> 'array' then
    return 'The article could not be read. Copy your text somewhere safe and try again.';
  end if;
  if jsonb_array_length(v_body) = 0 then return 'Write the article before submitting.'; end if;
  if jsonb_array_length(v_body) > 400 then return 'The article has too many sections (400 at most).'; end if;

  for v_block in select value from jsonb_array_elements(v_body) loop
    if jsonb_typeof(v_block) <> 'object' then return 'A section of the article could not be read.'; end if;
    v_type := coalesce(v_block ->> 'type', 'text');
    if v_type = 'text' then
      if v_block ? 'content' and jsonb_typeof(v_block -> 'content') not in ('string', 'null') then
        return 'A section of the article could not be read.';
      end if;
    elsif v_type = 'drawing' then
      if char_length(coalesce(v_block ->> 'caption', '')) > 300 then
        return 'A drawing caption is too long (300 characters at most).';
      end if;
    elsif v_type = 'image' then
      v_images := v_images + 1;
      if v_images > 20 then return 'An article can have 20 images at most.'; end if;
      v_path := v_block ->> 'path';
      if v_path is null or v_path !~ c_path then
        return 'An image in the article was not uploaded through CareFind. Remove it and add it again.';
      end if;
      if not public.news_media_folder_ok(substring(v_path from c_path), p_author) then
        return 'An image in the article was not uploaded for this story. Remove it and add it again.';
      end if;
      if char_length(btrim(coalesce(v_block ->> 'alt', ''))) = 0 then
        return 'Describe every image for readers who cannot see it (alt text).';
      end if;
      if char_length(v_block ->> 'alt') > 250 then return 'An image description is too long (250 characters at most).'; end if;
      if char_length(coalesce(v_block ->> 'caption', '')) > 300 then
        return 'An image caption is too long (300 characters at most).';
      end if;
      foreach v_dim in array array['width', 'height'] loop
        if v_block ? v_dim and (jsonb_typeof(v_block -> v_dim) <> 'number'
            or (v_block ->> v_dim)::numeric < 1 or (v_block ->> v_dim)::numeric > 20000) then
          return 'An image in the article has an unusable size. Remove it and add it again.';
        end if;
      end loop;
    else
      return 'The article contains a kind of section CareFind does not support.';
    end if;
  end loop;
  return null;
end;
$$;

-- ── B/C. Write guard (runs as the caller, so it can tell a client submission from the service role) ──

create or replace function public.news_guard_write()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_problem text;
  v_recent integer;
begin
  if tg_op = 'INSERT' then
    if current_user in ('anon', 'authenticated') then
      new.status := 'pending';
      new.published_at := null;
      new.view_count := 0;
      new.repost_count := 0;
      new.posting_as_business_id := null;
      new.reviewed_by := null;
      new.reviewed_at := null;
      new.rejection_reason := null;
      new.content_version := 1;
      new.created_at := now();
      new.submitted_at := now();
      new.updated_at := now();
      new.headline := btrim(new.headline);
      new.subtitle := nullif(btrim(new.subtitle), '');
      new.hero_image_url := nullif(btrim(new.hero_image_url), '');
      new.contact_phone := nullif(btrim(new.contact_phone), '');
      new.contact_email := nullif(btrim(new.contact_email), '');
      if new.contact_phone is null or char_length(new.contact_phone) > 40 then
        raise exception 'Add a contact phone number our team can reach you on.' using errcode = 'P0001';
      end if;
      if new.contact_email is null or char_length(new.contact_email) > 254 or new.contact_email !~ '^[^@\s]+@[^@\s]+$' then
        raise exception 'Add a contact email address our team can reach you on.' using errcode = 'P0001';
      end if;

      -- Own rows only (RLS), which is what both checks need.
      select count(*) into v_recent from public.news
       where author_id = new.author_id and created_at > now() - interval '24 hours';
      if v_recent >= 5 then
        raise exception 'You have submitted 5 stories in the last 24 hours. Please wait before sending another.'
          using errcode = 'P0001';
      end if;
      if exists (select 1 from public.news
                  where author_id = new.author_id and status = 'pending'
                    and lower(btrim(headline)) = lower(new.headline)) then
        raise exception 'You already sent a story with this headline. It is waiting for review; edit it instead.'
          using errcode = 'P0001';
      end if;
    end if;
  else
    if new.author_id is distinct from old.author_id and new.author_id is not null then
      raise exception 'The author of a story cannot be changed.' using errcode = 'P0001';
    end if;
    if row(new.headline, new.subtitle, new.body, new.hero_image_url)
       is distinct from row(old.headline, old.subtitle, old.body, old.hero_image_url) then
      new.content_version := old.content_version + 1;
    end if;
    if new.status = 'approved' and old.status is distinct from 'approved' and new.published_at is null then
      new.published_at := now();
    end if;
  end if;

  if tg_op = 'INSERT'
     or row(new.headline, new.subtitle, new.body, new.hero_image_url)
        is distinct from row(old.headline, old.subtitle, old.body, old.hero_image_url) then
    v_problem := public.news_content_problem(new.author_id, new.headline, new.subtitle, new.body, new.hero_image_url);
    if v_problem is not null then
      raise exception '%', v_problem using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists news_guard_write on public.news;
create trigger news_guard_write before insert or update on public.news
  for each row execute function public.news_guard_write();

-- ── D. Revision writer ─────────────────────────────────────────────────────

create or replace function public.news_record_revision()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin uuid := nullif(current_setting('carefind.actor_admin_id', true), '')::uuid;
  v_actor uuid := auth.uid();
  v_kind text;
begin
  if tg_op = 'INSERT' then
    v_kind := 'submitted';
  else
    if row(new.headline, new.subtitle, new.body, new.hero_image_url, new.status, new.rejection_reason)
       is not distinct from row(old.headline, old.subtitle, old.body, old.hero_image_url, old.status, old.rejection_reason) then
      return null;
    end if;
    if new.status is distinct from old.status then
      v_kind := case new.status when 'approved' then 'approved' when 'rejected' then 'rejected' else 'resubmitted' end;
    elsif v_admin is not null or v_actor is null or v_actor is distinct from new.author_id then
      v_kind := 'admin_edit';
    else
      v_kind := 'author_edit';
    end if;
  end if;

  insert into public.news_revisions
    (news_id, version, kind, actor_user_id, actor_admin_id, status, headline, subtitle, body, hero_image_url, note)
  values
    (new.id, new.content_version, v_kind, v_actor, v_admin, new.status, new.headline, new.subtitle, new.body,
     new.hero_image_url, case when v_kind = 'rejected' then new.rejection_reason end);
  return null;
end;
$$;

drop trigger if exists news_record_revision on public.news;
create trigger news_record_revision after insert or update on public.news
  for each row execute function public.news_record_revision();

-- ── E. Author functions ────────────────────────────────────────────────────

create or replace function public.update_my_news(
  p_id uuid, p_expected_version integer, p_headline text, p_subtitle text, p_body text, p_hero_image_url text,
  p_contact_phone text, p_contact_email text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.news%rowtype;
  v_edits integer;
begin
  if v_uid is null then raise exception 'Please sign in to edit your story.' using errcode = 'P0001'; end if;

  select * into v_row from public.news where id = p_id for update;
  if not found or v_row.author_id is distinct from v_uid then
    raise exception 'This story could not be found.' using errcode = 'P0002';
  end if;
  if v_row.status = 'approved' then
    raise exception 'This story is published. Ask the CareFind team if it needs a change.' using errcode = 'P0001';
  end if;
  if p_expected_version is distinct from v_row.content_version then
    raise exception 'This story was changed since you opened it, possibly by an editor. Reopen it to see the latest version.'
      using errcode = 'P0001';
  end if;

  select count(*) into v_edits from public.news_revisions
   where actor_user_id = v_uid and kind in ('author_edit', 'resubmitted') and created_at > now() - interval '1 hour';
  if v_edits >= 30 then
    raise exception 'You have saved many changes in the last hour. Please wait a little and try again.' using errcode = 'P0001';
  end if;

  if nullif(btrim(p_contact_phone), '') is null or char_length(btrim(p_contact_phone)) > 40 then
    raise exception 'Add a contact phone number our team can reach you on.' using errcode = 'P0001';
  end if;
  if nullif(btrim(p_contact_email), '') is null or char_length(btrim(p_contact_email)) > 254
     or btrim(p_contact_email) !~ '^[^@\s]+@[^@\s]+$' then
    raise exception 'Add a contact email address our team can reach you on.' using errcode = 'P0001';
  end if;

  update public.news set
    headline = btrim(p_headline),
    subtitle = nullif(btrim(p_subtitle), ''),
    body = p_body,
    hero_image_url = nullif(btrim(p_hero_image_url), ''),
    contact_phone = btrim(p_contact_phone),
    contact_email = btrim(p_contact_email),
    status = 'pending',
    submitted_at = case when v_row.status = 'rejected' then now() else submitted_at end,
    rejection_reason = null,
    reviewed_by = case when v_row.status = 'rejected' then null else reviewed_by end,
    reviewed_at = case when v_row.status = 'rejected' then null else reviewed_at end
  where id = p_id
  returning * into v_row;

  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'content_version', v_row.content_version,
                            'submitted_at', v_row.submitted_at);
end;
$$;

create or replace function public.get_my_news_draft(p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.news%rowtype;
begin
  select * into v_row from public.news where id = p_id;
  if not found or auth.uid() is null or v_row.author_id is distinct from auth.uid() then
    raise exception 'This story could not be found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'id', v_row.id, 'headline', v_row.headline, 'subtitle', v_row.subtitle, 'body', v_row.body,
    'hero_image_url', v_row.hero_image_url, 'status', v_row.status, 'content_version', v_row.content_version,
    'contact_phone', v_row.contact_phone, 'contact_email', v_row.contact_email,
    'rejection_reason', v_row.rejection_reason, 'submitted_at', v_row.submitted_at, 'reviewed_at', v_row.reviewed_at);
end;
$$;

-- Queue positions without exposing anyone else's submissions: a total, and the caller's own pending stories with
-- their place in submission order.
create or replace function public.news_queue_info()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with queue as (
    select id, author_id, row_number() over (order by submitted_at, id) as position
      from public.news where status = 'pending'
  )
  select jsonb_build_object(
    'total_pending', (select count(*) from queue),
    'mine', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'position', position) order by position)
                        from queue where author_id = auth.uid() and auth.uid() is not null), '[]'::jsonb))
$$;

-- ── E. Admin review (service role only; admin-auth passes the id requireAdmin resolved) ──

create or replace function public.news_admin_review(
  p_admin_id uuid, p_id uuid, p_action text, p_fields jsonb default '{}'::jsonb, p_reason text default null,
  p_expected_version integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin public.admin_users%rowtype;
  v_before public.news%rowtype;
  v_after public.news%rowtype;
  v_fields jsonb := coalesce(p_fields, '{}'::jsonb);
  v_key text;
  v_reason text := nullif(btrim(p_reason), '');
begin
  select * into v_admin from public.admin_users where id = p_admin_id and is_active;
  if not found then raise exception 'Active admin access required.' using errcode = '42501'; end if;
  if coalesce((public.get_admin_permissions(p_admin_id) ->> 'news')::boolean, false) is not true then
    raise exception 'Your admin role does not include News.' using errcode = '42501';
  end if;

  if p_action not in ('save', 'approve', 'reject') then
    raise exception 'Unknown review action.' using errcode = '22023';
  end if;
  if jsonb_typeof(v_fields) <> 'object' then raise exception 'Unsupported changes.' using errcode = '22023'; end if;
  for v_key in select jsonb_object_keys(v_fields) loop
    if v_key not in ('headline', 'subtitle', 'body', 'hero_image_url') then
      raise exception 'This field cannot be changed here: %', v_key using errcode = '22023';
    end if;
  end loop;

  select * into v_before from public.news where id = p_id for update;
  if not found then raise exception 'This story could not be found.' using errcode = 'P0002'; end if;
  if p_expected_version is not null and p_expected_version <> v_before.content_version then
    raise exception 'This story was changed since you opened it (the author may have edited it). Reload it before saving.'
      using errcode = 'P0001';
  end if;
  if p_action = 'approve' and v_before.status = 'approved' then
    raise exception 'This story is already published.' using errcode = 'P0001';
  end if;
  if p_action = 'reject' then
    if v_before.status = 'rejected' then raise exception 'This story is already rejected.' using errcode = 'P0001'; end if;
    if v_reason is null or char_length(v_reason) < 3 or char_length(v_reason) > 1000 then
      raise exception 'Give the author a reason (3 to 1,000 characters).' using errcode = 'P0001';
    end if;
  end if;

  perform set_config('carefind.actor_admin_id', p_admin_id::text, true);

  update public.news set
    headline = case when v_fields ? 'headline' then btrim(v_fields ->> 'headline') else headline end,
    subtitle = case when v_fields ? 'subtitle' then nullif(btrim(v_fields ->> 'subtitle'), '') else subtitle end,
    body = case when v_fields ? 'body' then v_fields ->> 'body' else body end,
    hero_image_url = case when v_fields ? 'hero_image_url' then nullif(btrim(v_fields ->> 'hero_image_url'), '')
                          else hero_image_url end,
    status = case p_action when 'approve' then 'approved' when 'reject' then 'rejected' else status end,
    published_at = case when p_action = 'approve' then coalesce(published_at, now()) else published_at end,
    reviewed_by = case when p_action in ('approve', 'reject') then p_admin_id else reviewed_by end,
    reviewed_at = case when p_action in ('approve', 'reject') then now() else reviewed_at end,
    rejection_reason = case p_action when 'approve' then null when 'reject' then v_reason else rejection_reason end
  where id = p_id
  returning * into v_after;

  perform set_config('carefind.actor_admin_id', '', true);

  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (p_admin_id, 'news.' || p_action, 'news', p_id::text,
          jsonb_build_object('status', v_before.status, 'content_version', v_before.content_version,
                             'headline', v_before.headline),
          jsonb_build_object('status', v_after.status, 'content_version', v_after.content_version,
                             'headline', v_after.headline, 'fields', (select coalesce(jsonb_agg(k), '[]'::jsonb)
                                                                       from jsonb_object_keys(v_fields) k),
                             'reason', case when p_action = 'reject' then v_reason end));

  if p_action in ('approve', 'reject') and v_after.author_id is not null then
    insert into public.notifications (recipient_id, actor_id, type, message, link)
    values (v_after.author_id, null,
            case p_action when 'approve' then 'news_approved' else 'news_rejected' end,
            case p_action
              when 'approve' then 'Your story "' || left(v_after.headline, 80) || '" was approved and is now published.'
              else 'Your story "' || left(v_after.headline, 80) || '" was not approved: ' || left(v_reason, 200)
            end,
            case p_action when 'approve' then '/news/' || v_after.id::text else '/news' end);
  end if;

  return jsonb_build_object('id', v_after.id, 'status', v_after.status, 'content_version', v_after.content_version,
                            'published_at', v_after.published_at, 'reviewed_at', v_after.reviewed_at,
                            'rejection_reason', v_after.rejection_reason, 'headline', v_after.headline,
                            'subtitle', v_after.subtitle, 'body', v_after.body, 'hero_image_url', v_after.hero_image_url);
end;
$$;

-- ── F. Grants ──────────────────────────────────────────────────────────────

revoke all on public.news from anon, authenticated;
grant select (id, headline, subtitle, body, hero_image_url, author_id, status, created_at, published_at,
              posting_as_business_id, view_count, repost_count, updated_at, submitted_at, reviewed_at,
              rejection_reason, content_version)
  on public.news to anon, authenticated;
grant insert (headline, subtitle, body, hero_image_url, author_id, contact_phone, contact_email, status)
  on public.news to authenticated;
grant all on public.news to service_role;

revoke all on function public.news_media_folder_ok(text, uuid) from public, anon;
grant execute on function public.news_media_folder_ok(text, uuid) to authenticated, service_role;
revoke all on function public.news_content_problem(uuid, text, text, text, text) from public, anon;
grant execute on function public.news_content_problem(uuid, text, text, text, text) to authenticated, service_role;
revoke all on function public.news_guard_write() from public, anon, authenticated;
revoke all on function public.news_record_revision() from public, anon, authenticated;
revoke all on function public.update_my_news(uuid, integer, text, text, text, text, text, text) from public, anon;
grant execute on function public.update_my_news(uuid, integer, text, text, text, text, text, text) to authenticated;
revoke all on function public.get_my_news_draft(uuid) from public, anon;
grant execute on function public.get_my_news_draft(uuid) to authenticated;
revoke all on function public.news_queue_info() from public, anon;
grant execute on function public.news_queue_info() to authenticated;
revoke all on function public.news_admin_review(uuid, uuid, text, jsonb, text, integer) from public, anon, authenticated;
grant execute on function public.news_admin_review(uuid, uuid, text, jsonb, text, integer) to service_role;

commit;
