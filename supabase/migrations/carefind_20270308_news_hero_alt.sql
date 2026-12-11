-- ─────────────────────────────────────────────────────────────────────────────
-- CareFind News: a description for a story's main image (CODE_AUDIT A89).
-- Plan: docs/carefind/CAREFIND_IMPLEMENTATION_PLAN.md §6 Phase 6 (step 6e).
-- Status: APPLIED 2026-12-11 as version 20261211194852 with the owner's approval ("yes apply all the migrations"),
--   without the outer begin/commit (apply_migration runs it in one transaction).
--   Readiness (read-only, just before): news_guard_write, news_record_revision, submit_news, get_my_news_draft and
--   news_admin_review byte-identical to their carefind_20270304/20270306 bodies, update_my_news identical with comments
--   and whitespace aside, so replacing them drops nothing; one signature each; no hero_image_alt; 6 stories.
--   After: the column and its CHECK on news, the column on news_revisions; all seven function bodies byte-identical to
--   this file; submit_news, update_my_news and get_my_news_draft EXECUTE authenticated, news_admin_review service_role
--   only, the rest not callable by API roles; 6 stories, none changed. The deployed newsRepository sends
--   p_hero_image_alt only with a description and retries without it on PGRST202, so it works on either side.
-- Tested on PGlite: apps/carefind/src/test/news/newsHeroAlt.db.test.js
-- Requires: carefind_20270304_news_contributors and carefind_20270306_news_seo (both applied); the functions below are
--   their latest versions (live bodies compared with those files before writing this one) plus the description.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM
--   Inline images must be described for readers who cannot see them, but the story's main image cannot be: there is
--   nowhere to put a description. The article page, the crawler page and the share card use the headline instead, so
--   a screen reader hears the headline twice and the picture itself is never described.
--
-- FIX
--   A. news.hero_image_alt (1-250 characters, cleaned: runs of spaces become one, ends trimmed) and the same column on
--      news_revisions. Readable by anon and authenticated like the image itself.
--   B. news_guard_write cleans it, drops it when the story has no main image, and counts it as content (the version
--      goes up, a revision is written, the "Updated" date moves): a new description is a change readers can notice.
--      news_record_revision records it.
--   C. submit_news, update_my_news and news_admin_review accept it (the writer functions as a new last argument with a
--      default, so earlier calls still resolve) and require it whenever a main image is added or changed, or the
--      description itself is changed (news_hero_alt_problem gives the message). get_my_news_draft returns it.
--      The database can check only that a main image has a description, not that an old one still fits a replaced
--      image; the composer and the editor's form clear the description when the image is replaced.
--
-- NOT CHANGED, ON PURPOSE
--   * No table rule requires it. Stories from before this migration have main images without a description; they keep
--     working until someone changes the image. The production build (A48, still live) inserts stories directly and
--     knows nothing of the description; a table rule would refuse every story it sends with a main image.
--   * news_content_problem (the image address rules) is unchanged.
--
-- SECURITY IMPLICATIONS
--   * The text is shown on public pages, in alt attributes and share-card tags. Every renderer escapes it (React,
--     render.js esc(), articleHtml attr()); cleaning removes line breaks and tabs.
--   * Writers set it only through their own functions (security definer, own story, the existing checks); there is no
--     column privilege for clients to insert or update it. Editors set it through news_admin_review (`news`
--     permission, expected-version check, audit row).
--
-- EFFECT ON EXISTING DATA
--   One nullable column on news and on news_revisions; null on every existing row. No row changes.
--
-- ROLLBACK
--   begin;
--   -- re-create news_guard_write, news_record_revision, submit_news(text, text, text, text, text, text, uuid[]),
--   -- update_my_news(uuid, integer, text, text, text, text, text, text, uuid[]) and get_my_news_draft exactly as in
--   -- carefind_20270304_news_contributors.sql, and news_admin_review as in carefind_20270306_news_seo.sql, with their
--   -- revoke/grant lines; drop the new signatures first:
--   drop function if exists public.submit_news(text, text, text, text, text, text, uuid[], text);
--   drop function if exists public.update_my_news(uuid, integer, text, text, text, text, text, text, uuid[], text);
--   drop function if exists public.news_hero_alt_problem(text, text);
--   alter table public.news_revisions drop column if exists hero_image_alt;
--   alter table public.news drop column if exists hero_image_alt;
--   commit;
-- ─────────────────────────────────────────────────────────────────────────────

begin;

-- A. The description, on the story and in its edit history.
alter table public.news add column if not exists hero_image_alt text;
alter table public.news drop constraint if exists news_hero_image_alt_check;
alter table public.news add constraint news_hero_image_alt_check
  check (hero_image_alt is null or (char_length(hero_image_alt) between 1 and 250
                                    and hero_image_alt = public.news_seo_clean(hero_image_alt)));
comment on column public.news.hero_image_alt is 'Description of the main image for readers who cannot see it (1-250 characters). Null for stories from before 20270308.';
alter table public.news_revisions add column if not exists hero_image_alt text;
grant select (hero_image_alt) on public.news to anon, authenticated;

-- The rule, in words a writer can act on. Null when the story has no main image or the description is fine.
create or replace function public.news_hero_alt_problem(p_hero text, p_alt text)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_alt text := public.news_seo_clean(p_alt);
begin
  if nullif(btrim(p_hero), '') is null then return null; end if;
  if v_alt is null then return 'Describe the main image for readers who cannot see it.'; end if;
  if char_length(v_alt) > 250 then return 'The main image description is too long (250 characters at most).'; end if;
  return null;
end;
$$;

-- B. Writes: the guard cleans the description and counts it as content; revisions record it.
create or replace function public.news_guard_write()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_problem text;
  v_recent integer;
begin
  -- Main image description (20270308, A89): cleaned like other short texts, and it goes with its image.
  new.hero_image_alt := public.news_seo_clean(new.hero_image_alt);
  if nullif(btrim(new.hero_image_url), '') is null then new.hero_image_alt := null; end if;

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
    if row(new.headline, new.subtitle, new.body, new.hero_image_url, new.hero_image_alt)
       is distinct from row(old.headline, old.subtitle, old.body, old.hero_image_url, old.hero_image_alt) then
      new.content_version := old.content_version + 1;
    end if;
    if new.status = 'approved' and old.status is distinct from 'approved' and new.published_at is null then
      new.published_at := now();
    end if;
  end if;

  if tg_op = 'INSERT'
     or row(new.headline, new.subtitle, new.body, new.hero_image_url, new.hero_image_alt)
        is distinct from row(old.headline, old.subtitle, old.body, old.hero_image_url, old.hero_image_alt) then
    v_problem := public.news_content_problem(new.author_id, new.headline, new.subtitle, new.body, new.hero_image_url);
    if v_problem is not null then
      raise exception '%', v_problem using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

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
    if row(new.headline, new.subtitle, new.body, new.hero_image_url, new.hero_image_alt, new.status, new.rejection_reason,
        new.content_version)
       is not distinct from
       row(old.headline, old.subtitle, old.body, old.hero_image_url, old.hero_image_alt, old.status, old.rejection_reason,
        old.content_version) then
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
    (news_id, version, kind, actor_user_id, actor_admin_id, status, headline, subtitle, body, hero_image_url,
     hero_image_alt, note, contributors)
  values
    (new.id, new.content_version, v_kind, v_actor, v_admin, new.status, new.headline, new.subtitle, new.body,
     new.hero_image_url, new.hero_image_alt, case when v_kind = 'rejected' then new.rejection_reason end,
     public.news_contributor_list(new.id));
  return null;
end;
$$;

-- C. The writer's functions take the description as their last argument (default null, so every earlier call still
-- resolves); the old signatures are replaced.
drop function if exists public.submit_news(text, text, text, text, text, text, uuid[]);
create or replace function public.submit_news(
  p_headline text, p_subtitle text, p_body text, p_hero_image_url text, p_contact_phone text, p_contact_email text,
  p_contributors uuid[] default '{}', p_hero_image_alt text default null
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
  v_problem text;
begin
  if v_uid is null then raise exception 'Please sign in to submit news.' using errcode = 'P0001'; end if;
  v_problem := public.news_hero_alt_problem(p_hero_image_url, p_hero_image_alt);
  if v_problem is not null then raise exception '%', v_problem using errcode = 'P0001'; end if;

  set constraints public.news_contributors_news_id_fkey deferred;
  perform public._news_apply_contributors(v_id, v_uid, coalesce(p_contributors, '{}'), v_uid, null);

  perform set_config('carefind.client_submission', 'on', true);
  insert into public.news (id, headline, subtitle, body, hero_image_url, hero_image_alt, author_id, contact_phone,
                           contact_email, status)
  values (v_id, p_headline, p_subtitle, p_body, p_hero_image_url, p_hero_image_alt, v_uid, p_contact_phone,
          p_contact_email, 'pending')
  returning * into v_row;
  perform set_config('carefind.client_submission', '', true);
  set constraints public.news_contributors_news_id_fkey immediate;

  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'content_version', v_row.content_version,
                            'submitted_at', v_row.submitted_at, 'contributors', public.news_contributor_list(v_row.id));
end;
$$;

drop function if exists public.update_my_news(uuid, integer, text, text, text, text, text, text, uuid[]);
create or replace function public.update_my_news(
  p_id uuid, p_expected_version integer, p_headline text, p_subtitle text, p_body text, p_hero_image_url text,
  p_contact_phone text, p_contact_email text, p_contributors uuid[] default null, p_hero_image_alt text default null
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
  v_problem text;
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

  -- The main image needs a description when it is added or changed, or when its description is changed (20270308).
  -- A story whose image is unchanged keeps working without one (stories from before the description existed).
  if nullif(btrim(p_hero_image_url), '') is distinct from v_row.hero_image_url
     or public.news_seo_clean(p_hero_image_alt) is distinct from v_row.hero_image_alt then
    v_problem := public.news_hero_alt_problem(p_hero_image_url, p_hero_image_alt);
    if v_problem is not null then raise exception '%', v_problem using errcode = 'P0001'; end if;
  end if;

  -- Credits first, so the revision written by the update below records the new list.
  v_credits_changed := public._news_apply_contributors(p_id, v_uid, p_contributors, v_uid, null);

  update public.news set
    headline = btrim(p_headline),
    subtitle = nullif(btrim(p_subtitle), ''),
    body = p_body,
    hero_image_url = nullif(btrim(p_hero_image_url), ''),
    hero_image_alt = public.news_seo_clean(p_hero_image_alt),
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
    'hero_image_url', v_row.hero_image_url, 'hero_image_alt', v_row.hero_image_alt, 'status', v_row.status, 'content_version', v_row.content_version,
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

-- D. The editor's function: the description is an editable field with the same rule.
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
  v_seo_title text;
  v_seo_description text;
  v_seo_keywords text[];
  v_seo_given boolean := false;
  v_problem text;
  v_hero text;
  v_hero_alt text;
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
    if v_key not in ('headline', 'subtitle', 'body', 'hero_image_url', 'hero_image_alt', 'contributors',
                     'seo_title', 'seo_description', 'seo_keywords') then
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

  -- Search and social fields (20270306): text or null; keywords a list of text or null. Normalised here, checked by
  -- news_seo_problem (the same rules as the table's CHECKs, with messages an editor can act on).
  foreach v_key in array array['seo_title', 'seo_description', 'hero_image_alt'] loop
    if v_fields ? v_key and jsonb_typeof(v_fields -> v_key) not in ('string', 'null') then
      raise exception '% must be text.', v_key using errcode = '22023';
    end if;
  end loop;
  if v_fields ? 'seo_keywords' then
    if jsonb_typeof(v_fields -> 'seo_keywords') not in ('array', 'null') then
      raise exception 'Keywords must be a list.' using errcode = '22023';
    end if;
    if jsonb_typeof(v_fields -> 'seo_keywords') = 'array' and exists (
         select 1 from jsonb_array_elements(v_fields -> 'seo_keywords') e where jsonb_typeof(e) <> 'string') then
      raise exception 'Each keyword must be text.' using errcode = '22023';
    end if;
  end if;
  v_seo_given := v_fields ?| array['seo_title', 'seo_description', 'seo_keywords'];
  if v_seo_given then
    v_seo_title := public.news_seo_clean(v_fields ->> 'seo_title');
    v_seo_description := public.news_seo_clean(v_fields ->> 'seo_description');
    if jsonb_typeof(v_fields -> 'seo_keywords') = 'array' then
      select array_agg(k order by first_ord) into v_seo_keywords
        from (select lower(public.news_seo_clean(t.value)) as k, min(t.ord) as first_ord
                from jsonb_array_elements_text(v_fields -> 'seo_keywords') with ordinality as t(value, ord)
               where public.news_seo_clean(t.value) is not null
               group by 1) d;
    end if;
    v_problem := public.news_seo_problem(v_seo_title, v_seo_description, v_seo_keywords);
    if v_problem is not null then raise exception '%', v_problem using errcode = 'P0001'; end if;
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

  -- The main image needs a description when it is added or changed, or when its description is changed (20270308).
  if v_fields ?| array['hero_image_url', 'hero_image_alt'] then
    v_hero := case when v_fields ? 'hero_image_url' then nullif(btrim(v_fields ->> 'hero_image_url'), '') else v_before.hero_image_url end;
    v_hero_alt := case when v_fields ? 'hero_image_alt' then public.news_seo_clean(v_fields ->> 'hero_image_alt') else v_before.hero_image_alt end;
    if v_hero is distinct from v_before.hero_image_url or v_hero_alt is distinct from v_before.hero_image_alt then
      v_problem := public.news_hero_alt_problem(v_hero, v_hero_alt);
      if v_problem is not null then raise exception '%', v_problem using errcode = 'P0001'; end if;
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
    hero_image_alt = case when v_fields ? 'hero_image_alt' then public.news_seo_clean(v_fields ->> 'hero_image_alt')
                          else hero_image_alt end,
    status = case p_action when 'approve' then 'approved' when 'reject' then 'rejected' else status end,
    published_at = case when p_action = 'approve' then coalesce(published_at, now()) else published_at end,
    reviewed_by = case when p_action in ('approve', 'reject') then p_admin_id else reviewed_by end,
    reviewed_at = case when p_action in ('approve', 'reject') then now() else reviewed_at end,
    rejection_reason = case p_action when 'approve' then null when 'reject' then v_reason else rejection_reason end,
    content_version = case when v_credits_changed then content_version + 1 else content_version end,
    seo_title = case when v_fields ? 'seo_title' then v_seo_title else seo_title end,
    seo_description = case when v_fields ? 'seo_description' then v_seo_description else seo_description end,
    seo_keywords = case when v_fields ? 'seo_keywords' then v_seo_keywords else seo_keywords end
  where id = p_id
  returning * into v_after;

  perform set_config('carefind.actor_admin_id', '', true);

  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (p_admin_id, 'news.' || p_action, 'news', p_id::text,
          jsonb_build_object('status', v_before.status, 'content_version', v_before.content_version,
                             'headline', v_before.headline, 'contributors', v_credits_before)
            || case when v_seo_given then jsonb_build_object('seo', jsonb_build_object('title', v_before.seo_title, 'description', v_before.seo_description, 'keywords', to_jsonb(v_before.seo_keywords))) else '{}'::jsonb end,
          jsonb_build_object('status', v_after.status, 'content_version', v_after.content_version,
                             'headline', v_after.headline, 'fields', (select coalesce(jsonb_agg(k), '[]'::jsonb)
                                                                       from jsonb_object_keys(v_fields) k),
                             'contributors', public.news_contributor_list(p_id),
                             'reason', case when p_action = 'reject' then v_reason end)
            || case when v_seo_given then jsonb_build_object('seo', jsonb_build_object('title', v_after.seo_title, 'description', v_after.seo_description, 'keywords', to_jsonb(v_after.seo_keywords))) else '{}'::jsonb end);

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
                            'hero_image_alt', v_after.hero_image_alt,
                            'contributors', public.news_contributor_list(p_id),
                            'seo_title', v_after.seo_title, 'seo_description', v_after.seo_description,
                            'seo_keywords', to_jsonb(v_after.seo_keywords));
end;
$$;

revoke all on function public.news_hero_alt_problem(text, text) from public, anon, authenticated;
grant execute on function public.news_hero_alt_problem(text, text) to service_role;
revoke all on function public.news_guard_write() from public, anon, authenticated;
revoke all on function public.news_record_revision() from public, anon, authenticated;
revoke all on function public.submit_news(text, text, text, text, text, text, uuid[], text) from public, anon;
grant execute on function public.submit_news(text, text, text, text, text, text, uuid[], text) to authenticated;
revoke all on function public.update_my_news(uuid, integer, text, text, text, text, text, text, uuid[], text) from public, anon;
grant execute on function public.update_my_news(uuid, integer, text, text, text, text, text, text, uuid[], text) to authenticated;
revoke all on function public.get_my_news_draft(uuid) from public, anon;
grant execute on function public.get_my_news_draft(uuid) to authenticated;
revoke all on function public.news_admin_review(uuid, uuid, text, jsonb, text, integer) from public, anon, authenticated;
grant execute on function public.news_admin_review(uuid, uuid, text, jsonb, text, integer) to service_role;

commit;
