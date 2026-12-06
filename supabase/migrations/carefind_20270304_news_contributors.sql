-- ─────────────────────────────────────────────────────────────────────────────
-- CareFind News: several authors on one story (co-authors), with checked writes and attribution history.
-- Plan: docs/carefind/CAREFIND_IMPLEMENTATION_PLAN.md §5.2 and §6 Phase 3. Decisions:
-- docs/carefind/CAREFIND_TECHNICAL_DECISIONS.md D11, D12, D13 (and D4, D9, which this extends).
-- Status: APPLIED to the live project 2026-12-05 (same approval), recorded as 20261205213324. Live probes (rolled
--   back): submit_news stored a pending story with one co-author; update_my_news with an empty list removed the
--   co-author and raised the version; search_news_contributors returned nothing for a one-character query.
-- Requires: carefind_20270302_news_baseline and carefind_20270303_news_editorial_workflow (applied first; this file
-- replaces functions and triggers that 20270303 creates).
-- Tested on PGlite: apps/carefind/src/test/news/newsContributors.db.test.js (runs 20270302, 20270303, then this file).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM
--   A story has exactly one author (news.author_id). The brief asks that a lead writer can credit other CareFind
--   members as co-authors, that the list reaches the editors, survives review and editing, appears on the published
--   story, and cannot be changed by anyone not entitled to, with history when it changes.
--
-- FIX
--   A. news_contributors: the co-authors of a story (the lead writer stays news.author_id, D11). One row per
--      (story, member); position 1-10 (at most 10 co-authors); the member's name when they were credited
--      (display_name, kept for the record); who added them (member or editor); created_at. Foreign keys: the story
--      (cascade; deferrable, so submit_news can write the credits and the story in either order inside one
--      transaction) and the member's profile (cascade: a closed account is no longer credited; history keeps the
--      name).
--   B. Clients can only read, and only the credits of a story they can see (published, or their own). Every change
--      goes through a function, each of which locks the story row first:
--        * submit_news: a new story and its co-authors in one transaction (the composer's submission). The insert
--          is treated as a client insert by news_guard_write, so every Phase 2 rule applies (forced fields, contact
--          details, throttles, duplicate headline, content check).
--        * update_my_news (new optional p_contributors): the lead writer changes the list while the story is
--          pending or not approved, never once published. NULL leaves the list unchanged.
--        * news_admin_review: editors may send `contributors` (an array of member ids) in p_fields, on save,
--          approve or reject; audited with the list before and after.
--        * leave_news_byline: a credited member removes their own name, at any status (owner question Q6,
--          recommendation applied: no acceptance step; credited members are told when the story is published and
--          can step down). The lead writer is told.
--      One internal function (_news_apply_contributors, not executable by clients) validates and writes every list:
--      at most 10, no duplicates, existing members only, not the lead writer; unchanged lists write nothing.
--   C. History (D4 extended): every news_revisions row now carries the co-author list at that version
--      (`contributors`), and changing only the list is a new version (content_version + 1) recorded as an author or
--      editor edit, or as `contributor_left`. So the author/editor conflict check (expected version) covers the list.
--   D. search_news_contributors(q): signed-in members find others by name: id, names, avatar, verification and
--      specialty only, 10 results at most, 2-80 characters, wildcards in the query taken literally.
--   E. Published notification for each co-author (news_coauthor_published) and a notice to the lead writer when a
--      co-author steps down (news_coauthor_left).
--
-- SECURITY IMPLICATIONS
--   * No client role can insert, change or delete credits directly (no grants; RLS read policy only). An outsider
--     cannot add, remove or reorder co-authors on someone else's story: submit_news credits only on the caller's
--     own new story, update_my_news checks the caller is the lead writer, leave_news_byline removes only the caller.
--   * After publication only editors (news permission, through admin-auth and the service role) change the list;
--     the lead writer cannot. The public therefore only ever sees the list an editor approved (or a shorter one, if a
--     co-author stepped down).
--   * Credits of pending and rejected stories are readable only by the lead writer (and the service role). A
--     credited member cannot see an unpublished story they are named on (unchanged rule: authors only).
--   * search_news_contributors reveals nothing that `profiles` does not already show to everyone (public SELECT
--     policy, live), but limits it to the fields a byline needs and to signed-in callers. CareFind has no blocking
--     between members yet, so a member can be credited by anyone; mitigated by the editor's review, the published
--     notification and leave_news_byline.
--   * submit_news is SECURITY DEFINER and sets carefind.client_submission for the length of its insert, so the guard
--     applies the client rules. That setting only ever adds restrictions; a client setting it gains nothing.
--   * The direct client insert into `news` stays granted for the app still deployed from 7fc4ffb (A48). It cannot
--     credit co-authors. Revoke it once production runs this code (follow-up recorded in the plan).
--
-- EFFECT ON EXISTING DATA
--   None changed. Existing stories have no co-authors; existing revision rows have contributors NULL (not recorded
--   then). The revision kind check gains one value.
--
-- ROLLBACK (back to single authors; keeps the credits table and the revision snapshots, which are then unused)
--   begin;
--   drop function if exists public.submit_news(text, text, text, text, text, text, uuid[]);
--   drop function if exists public.leave_news_byline(uuid);
--   drop function if exists public.search_news_contributors(text);
--   drop function if exists public.update_my_news(uuid, integer, text, text, text, text, text, text, uuid[]);
--   -- then run, from carefind_20270303_news_editorial_workflow.sql, the create-or-replace of news_guard_write,
--   -- news_record_revision, update_my_news (and its revoke/grant lines), get_my_news_draft and news_admin_review.
--   drop function if exists public._news_apply_contributors(uuid, uuid, uuid[], uuid, uuid);
--   commit;
--   Dropping public.news_contributors as well removes every credit for good; do it only if the feature is abandoned.
-- ─────────────────────────────────────────────────────────────────────────────

begin;

-- A. The credits table.
create table if not exists public.news_contributors (
  news_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  position smallint not null check (position between 1 and 10),
  display_name text not null check (char_length(display_name) between 1 and 120),
  added_by_user uuid,
  added_by_admin uuid references public.admin_users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (news_id, user_id),
  constraint news_contributors_news_id_fkey foreign key (news_id) references public.news(id)
    on delete cascade deferrable initially immediate
);
create index if not exists idx_news_contributors_user on public.news_contributors (user_id);
create index if not exists idx_news_contributors_added_by_admin_fk on public.news_contributors (added_by_admin);

alter table public.news_contributors enable row level security;
drop policy if exists "Read credits of visible stories" on public.news_contributors;
create policy "Read credits of visible stories" on public.news_contributors
  for select to anon, authenticated
  using (exists (select 1 from public.news n
                  where n.id = news_contributors.news_id
                    and (n.status = 'approved' or n.author_id = (select auth.uid()))));
revoke all on public.news_contributors from public, anon, authenticated;
grant select (news_id, user_id, position, display_name) on public.news_contributors to anon, authenticated;
grant all on public.news_contributors to service_role;

-- C. History: the co-author list at every version, and one more kind.
alter table public.news_revisions add column if not exists contributors jsonb;
alter table public.news_revisions drop constraint if exists news_revisions_kind_check;
alter table public.news_revisions add constraint news_revisions_kind_check
  check (kind in ('submitted', 'author_edit', 'resubmitted', 'admin_edit', 'approved', 'rejected', 'contributor_left'));

-- The list as recorded in revisions and audit rows: [{user_id, name}] in byline order.
create or replace function public.news_contributor_list(p_news uuid)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object('user_id', c.user_id, 'name', c.display_name) order by c.position),
                  '[]'::jsonb)
    from public.news_contributors c
   where c.news_id = p_news
$$;

-- B. The one place a list is validated and written. Callers lock the story first and pass the lead writer.
-- Returns true when the list changed. NULL p_ids means "leave it as it is".
create or replace function public._news_apply_contributors(
  p_news uuid, p_author uuid, p_ids uuid[], p_actor_user uuid, p_actor_admin uuid
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current uuid[];
  v_id uuid;
  v_i integer := 0;
  v_name text;
begin
  if p_ids is null then return false; end if;
  if cardinality(p_ids) > 10 then
    raise exception 'A story can have 10 co-authors at most.' using errcode = 'P0001';
  end if;
  if array_position(p_ids, null) is not null then
    raise exception 'A co-author could not be found.' using errcode = 'P0001';
  end if;
  if (select count(distinct x) from unnest(p_ids) as x) <> cardinality(p_ids) then
    raise exception 'Each co-author can be added once.' using errcode = 'P0001';
  end if;
  if p_author = any(p_ids) then
    raise exception 'The lead writer is already credited. Add other people as co-authors.' using errcode = 'P0001';
  end if;

  select coalesce(array_agg(user_id order by position), '{}') into v_current
    from public.news_contributors where news_id = p_news;
  if v_current = p_ids then return false; end if;

  delete from public.news_contributors where news_id = p_news and not (user_id = any(p_ids));
  foreach v_id in array p_ids loop
    v_i := v_i + 1;
    select coalesce(nullif(btrim(full_name), ''), nullif(btrim(display_name), '')) into v_name
      from public.profiles where id = v_id;
    if not found then
      raise exception 'A co-author could not be found. They may have closed their account.' using errcode = 'P0001';
    end if;
    insert into public.news_contributors (news_id, user_id, position, display_name, added_by_user, added_by_admin)
    values (p_news, v_id, v_i, left(coalesce(v_name, 'CareFind member'), 120), p_actor_user, p_actor_admin)
    on conflict (news_id, user_id) do update set position = excluded.position;
  end loop;
  return true;
end;
$$;

-- Guard (20270303), one change: an insert made by submit_news on behalf of a signed-in member is a client insert
-- (carefind.client_submission), so the client rules apply although the function runs as its owner.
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
    if current_user in ('anon', 'authenticated') or current_setting('carefind.client_submission', true) = 'on' then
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

-- Revisions (20270303), three changes: a version change alone (the co-author list) is recorded; every row carries
-- the co-author list; a function may name the kind (carefind.revision_kind, used by leave_news_byline).
create or replace function public.news_record_revision()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin uuid := nullif(current_setting('carefind.actor_admin_id', true), '')::uuid;
  v_forced text := nullif(current_setting('carefind.revision_kind', true), '');
  v_actor uuid := auth.uid();
  v_kind text;
begin
  if tg_op = 'INSERT' then
    v_kind := 'submitted';
  else
    if row(new.headline, new.subtitle, new.body, new.hero_image_url, new.status, new.rejection_reason, new.content_version)
       is not distinct from
       row(old.headline, old.subtitle, old.body, old.hero_image_url, old.status, old.rejection_reason, old.content_version) then
      return null;
    end if;
    if v_forced is not null then
      v_kind := v_forced;
    elsif new.status is distinct from old.status then
      v_kind := case new.status when 'approved' then 'approved' when 'rejected' then 'rejected' else 'resubmitted' end;
    elsif v_admin is not null or v_actor is null or v_actor is distinct from new.author_id then
      v_kind := 'admin_edit';
    else
      v_kind := 'author_edit';
    end if;
  end if;

  insert into public.news_revisions
    (news_id, version, kind, actor_user_id, actor_admin_id, status, headline, subtitle, body, hero_image_url, note,
     contributors)
  values
    (new.id, new.content_version, v_kind, v_actor, v_admin, new.status, new.headline, new.subtitle, new.body,
     new.hero_image_url, case when v_kind = 'rejected' then new.rejection_reason end,
     public.news_contributor_list(new.id));
  return null;
end;
$$;

-- B. A new story with its co-authors, in one transaction. The credits are written first (the story's foreign key is
-- deferred until the story exists), so the 'submitted' revision already records them.
create or replace function public.submit_news(
  p_headline text, p_subtitle text, p_body text, p_hero_image_url text, p_contact_phone text, p_contact_email text,
  p_contributors uuid[] default '{}'
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid := gen_random_uuid();
  v_row public.news%rowtype;
begin
  if v_uid is null then raise exception 'Please sign in to submit news.' using errcode = 'P0001'; end if;

  set constraints public.news_contributors_news_id_fkey deferred;
  perform public._news_apply_contributors(v_id, v_uid, coalesce(p_contributors, '{}'), v_uid, null);

  perform set_config('carefind.client_submission', 'on', true);
  insert into public.news (id, headline, subtitle, body, hero_image_url, author_id, contact_phone, contact_email, status)
  values (v_id, p_headline, p_subtitle, p_body, p_hero_image_url, v_uid, p_contact_phone, p_contact_email, 'pending')
  returning * into v_row;
  perform set_config('carefind.client_submission', '', true);
  set constraints public.news_contributors_news_id_fkey immediate;

  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'content_version', v_row.content_version,
                            'submitted_at', v_row.submitted_at, 'contributors', public.news_contributor_list(v_row.id));
end;
$$;

-- update_my_news (20270303) with the co-author list. The old signature is replaced (only the new app calls it).
drop function if exists public.update_my_news(uuid, integer, text, text, text, text, text, text);
create or replace function public.update_my_news(
  p_id uuid, p_expected_version integer, p_headline text, p_subtitle text, p_body text, p_hero_image_url text,
  p_contact_phone text, p_contact_email text, p_contributors uuid[] default null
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
  v_credits_changed boolean;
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

  -- Credits first, so the revision written by the update below records the new list.
  v_credits_changed := public._news_apply_contributors(p_id, v_uid, p_contributors, v_uid, null);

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
    reviewed_at = case when v_row.status = 'rejected' then null else reviewed_at end,
    -- A content change raises the version in news_guard_write; a change to the list alone raises it here.
    content_version = case when v_credits_changed then content_version + 1 else content_version end
  where id = p_id
  returning * into v_row;

  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'content_version', v_row.content_version,
                            'submitted_at', v_row.submitted_at, 'contributors', public.news_contributor_list(v_row.id));
end;
$$;

-- get_my_news_draft (20270303) with the co-authors, as the composer shows them (current name and photo).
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
    'rejection_reason', v_row.rejection_reason, 'submitted_at', v_row.submitted_at, 'reviewed_at', v_row.reviewed_at,
    'contributors', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', c.user_id,
               'name', coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(p.display_name), ''), c.display_name),
               'avatar_url', p.avatar_url,
               'is_verified', p.is_verified) order by c.position)
        from public.news_contributors c
        left join public.profiles p on p.id = c.user_id
       where c.news_id = v_row.id), '[]'::jsonb));
end;
$$;

-- news_admin_review (20270303) with `contributors` among the editable fields, the list in the audit row, and a
-- notification to each co-author on publication.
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
  v_credits uuid[];
  v_credits_before jsonb;
  v_credits_changed boolean := false;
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
    if v_key not in ('headline', 'subtitle', 'body', 'hero_image_url', 'contributors') then
      raise exception 'This field cannot be changed here: %', v_key using errcode = '22023';
    end if;
  end loop;
  if v_fields ? 'contributors' then
    if jsonb_typeof(v_fields -> 'contributors') <> 'array' then
      raise exception 'Co-authors must be a list of members.' using errcode = '22023';
    end if;
    begin
      select coalesce(array_agg(t.value::uuid order by t.ord), '{}') into v_credits
        from jsonb_array_elements_text(v_fields -> 'contributors') with ordinality as t(value, ord);
    exception when invalid_text_representation then
      raise exception 'A co-author could not be found.' using errcode = '22023';
    end;
  end if;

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

  -- Credits first, so the revision written by the update below records the new list.
  v_credits_before := public.news_contributor_list(p_id);
  if v_fields ? 'contributors' then
    v_credits_changed := public._news_apply_contributors(p_id, v_before.author_id, v_credits, null, p_admin_id);
  end if;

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
    rejection_reason = case p_action when 'approve' then null when 'reject' then v_reason else rejection_reason end,
    content_version = case when v_credits_changed then content_version + 1 else content_version end
  where id = p_id
  returning * into v_after;

  perform set_config('carefind.actor_admin_id', '', true);

  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (p_admin_id, 'news.' || p_action, 'news', p_id::text,
          jsonb_build_object('status', v_before.status, 'content_version', v_before.content_version,
                             'headline', v_before.headline, 'contributors', v_credits_before),
          jsonb_build_object('status', v_after.status, 'content_version', v_after.content_version,
                             'headline', v_after.headline, 'fields', (select coalesce(jsonb_agg(k), '[]'::jsonb)
                                                                       from jsonb_object_keys(v_fields) k),
                             'contributors', public.news_contributor_list(p_id),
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
  if p_action = 'approve' then
    insert into public.notifications (recipient_id, actor_id, type, message, link)
    select c.user_id, null, 'news_coauthor_published',
           'You are credited as a co-author on "' || left(v_after.headline, 80) || '", now published on CareFind News.',
           '/news/' || v_after.id::text
      from public.news_contributors c
     where c.news_id = p_id and c.user_id is distinct from v_after.author_id;
  end if;

  return jsonb_build_object('id', v_after.id, 'status', v_after.status, 'content_version', v_after.content_version,
                            'published_at', v_after.published_at, 'reviewed_at', v_after.reviewed_at,
                            'rejection_reason', v_after.rejection_reason, 'headline', v_after.headline,
                            'subtitle', v_after.subtitle, 'body', v_after.body, 'hero_image_url', v_after.hero_image_url,
                            'contributors', public.news_contributor_list(p_id));
end;
$$;

-- B. A credited member removes their own name. The story stays as it is otherwise; the lead writer is told.
create or replace function public.leave_news_byline(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.news%rowtype;
  v_name text;
begin
  if v_uid is null then raise exception 'Please sign in to change your credit.' using errcode = 'P0001'; end if;

  select * into v_row from public.news where id = p_id for update;
  if not found then raise exception 'This story could not be found.' using errcode = 'P0002'; end if;

  delete from public.news_contributors where news_id = p_id and user_id = v_uid returning display_name into v_name;
  if not found then raise exception 'You are not credited on this story.' using errcode = 'P0002'; end if;

  update public.news_contributors c set position = r.rn
    from (select user_id, row_number() over (order by position) as rn
            from public.news_contributors where news_id = p_id) r
   where c.news_id = p_id and c.user_id = r.user_id and c.position <> r.rn;

  perform set_config('carefind.revision_kind', 'contributor_left', true);
  update public.news set content_version = content_version + 1 where id = p_id returning * into v_row;
  perform set_config('carefind.revision_kind', '', true);

  if v_row.author_id is not null then
    insert into public.notifications (recipient_id, actor_id, type, message, link)
    values (v_row.author_id, v_uid, 'news_coauthor_left',
            left(v_name, 80) || ' removed their name from your story "' || left(v_row.headline, 80) || '".',
            case when v_row.status = 'approved' then '/news/' || v_row.id::text else '/news' end);
  end if;

  return jsonb_build_object('id', v_row.id, 'content_version', v_row.content_version,
                            'contributors', public.news_contributor_list(v_row.id));
end;
$$;

-- D. Finding members to credit. Runs with the caller's rights over `profiles` (public read, live); returns only what
-- a byline needs. "%" and "_" in the query are taken literally.
create or replace function public.search_news_contributors(p_query text)
returns table (id uuid, full_name text, display_name text, avatar_url text, is_verified boolean,
               verification_label text, specialty text)
language sql
stable
set search_path = public, pg_temp
as $$
  with q as (
    select btrim(coalesce(p_query, '')) as term,
           replace(replace(replace(btrim(coalesce(p_query, '')), '\', '\\'), '%', '\%'), '_', '\_') as pat
  )
  select p.id, p.full_name, p.display_name, p.avatar_url, p.is_verified, p.verification_label, p.specialty
    from public.profiles p, q
   where auth.uid() is not null
     and char_length(q.term) between 2 and 80
     and coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(p.display_name), '')) is not null
     and (p.full_name ilike '%' || q.pat || '%' escape '\' or p.display_name ilike '%' || q.pat || '%' escape '\')
   order by (coalesce(nullif(btrim(p.full_name), ''), p.display_name) ilike q.pat || '%' escape '\') desc,
            coalesce(p.is_verified, false) desc,
            lower(coalesce(nullif(btrim(p.full_name), ''), p.display_name)),
            p.id
   limit 10
$$;

-- Execute rights. Supabase grants execute on new functions to anon and authenticated by default; take it back
-- wherever it is not meant.
revoke all on function public.news_contributor_list(uuid) from public, anon, authenticated;
revoke all on function public._news_apply_contributors(uuid, uuid, uuid[], uuid, uuid) from public, anon, authenticated;
revoke all on function public.news_guard_write() from public, anon, authenticated;
revoke all on function public.news_record_revision() from public, anon, authenticated;
revoke all on function public.submit_news(text, text, text, text, text, text, uuid[]) from public, anon;
grant execute on function public.submit_news(text, text, text, text, text, text, uuid[]) to authenticated;
revoke all on function public.update_my_news(uuid, integer, text, text, text, text, text, text, uuid[]) from public, anon;
grant execute on function public.update_my_news(uuid, integer, text, text, text, text, text, text, uuid[]) to authenticated;
revoke all on function public.get_my_news_draft(uuid) from public, anon;
grant execute on function public.get_my_news_draft(uuid) to authenticated;
revoke all on function public.news_admin_review(uuid, uuid, text, jsonb, text, integer) from public, anon, authenticated;
grant execute on function public.news_admin_review(uuid, uuid, text, jsonb, text, integer) to service_role;
revoke all on function public.leave_news_byline(uuid) from public, anon;
grant execute on function public.leave_news_byline(uuid) to authenticated;
revoke all on function public.search_news_contributors(text) from public, anon;
grant execute on function public.search_news_contributors(text) to authenticated;

commit;
