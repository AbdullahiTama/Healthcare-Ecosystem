-- ─────────────────────────────────────────────────────────────────────────────
-- CareFind News: search and social fields an editor can set (title, description, keywords) for a story's search
-- result and share card. Empty means "generated from the story".
-- Plan: docs/carefind/CAREFIND_IMPLEMENTATION_PLAN.md §6 Phase 5 (step 5a). Decision: D19.
-- Status: APPLIED to the live project 2026-12-06 (owner: "Approved, apply the migration"), as migration
--   20261206100351, without the outer begin/commit (apply_migration runs it in one transaction).
--   Readiness (read-only, before applying): no seo_* columns, constraints or functions existed; one
--   news_admin_review(uuid,uuid,text,jsonb,text,integer), granted to service_role only, whose live body (comments and
--   whitespace aside) had the same md5 as carefind_20270304's (59195cc8...), so replacing it drops nothing; 6 stories.
--   Live probe (one DO block ending in RAISE, so everything rolled back; afterwards 0 rows with SEO values, 0 audit rows
--   with an "seo" key, 0 audit rows in the last 15 minutes):
--     structure: three columns, all null; news_seo_title/description/keywords_check present; anon and authenticated
--       hold column SELECT only; news_admin_review and news_seo_problem executable by service_role (and owner) only;
--       one news_admin_review.
--     editor save of "  Kano   clinic opens with a new ward " and ["Kano", " kano ", "Maternity", ""] on the newest
--       published story: stored and returned "Kano clinic opens with a new ward" and ["kano", "maternity"];
--       content_version, updated_at, status and news_revisions unchanged; audit row "after" carried seo {title,
--       description: null, keywords}. A later save of seo_title "" cleared it and kept the keywords.
--     refused: 9-character title (P0001, the editor message); keywords as a string (22023); stale expected version
--       (P0001); a line break written directly by the service role (23514, news_seo_title_check).
--     clients: anon read the published story's keywords (1 row) and saw no unpublished story; anon and authenticated
--       UPDATE of seo_title refused (42501); anon call of news_admin_review and member call of news_seo_problem
--       refused (42501).
-- Tested on PGlite: apps/carefind/src/test/news/newsSeo.db.test.js
-- Requires: carefind_20270302_news_baseline, carefind_20270303_news_editorial_workflow,
--           carefind_20270304_news_contributors (all applied to the live project).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM
--   A story's search result and share card can only say what its headline and summary say. A headline written for
--   readers ("Good news from Kano!") is often a poor search title, and a story without a summary gets the opening
--   words of the body, cut wherever 160 characters end. Editors have no way to correct either.
--
-- FIX
--   A. news.seo_title (10-70 characters), news.seo_description (50-160), news.seo_keywords (1-10 keywords of 2-40
--      characters, lower case, no commas, no repeats). All nullable: null means the page uses the generated value
--      (src/lib/seo/newsSeo.js). CHECKs keep the table honest whatever writes to it; news_seo_problem gives the same
--      rules as messages an editor can act on.
--   B. news_admin_review accepts seo_title, seo_description and seo_keywords (it already holds the `news` permission
--      check, the expected-version check and the audit row). Values are normalised there: runs of spaces become one
--      space, keywords are lower-cased and repeats dropped, an empty value or an empty list means "generated". The
--      audit row records the values before and after when any of them was sent.
--   C. Readable by anon and authenticated, like the rest of a story's public columns (RLS still shows published stories
--      only, and the writer their own). Not insertable or updatable by clients: only the service role, through B.
--
-- NOT CHANGED, ON PURPOSE
--   * updated_at and content_version: a new search title is not a change to the story, so the article's "Updated"
--     date and dateModified stay tied to what readers read, and an author editing at the same time is not refused.
--   * news_revisions: SEO edits are recorded in admin_audit_log (who, when, before, after), not as story versions.
--   * No og_image_url: the share image is the main image, else the first image in the story, both already validated
--     (news_content_problem). A separate URL would need its own validation for no benefit.
--
-- SECURITY IMPLICATIONS
--   * The values are shown on public pages and in page <head> tags. Every renderer escapes them (src/lib/seo/render.js
--     esc(), JSON-LD with "<" escaped, React text). The CHECKs also refuse line breaks and tabs, so a value cannot
--     break a header or a meta line.
--   * Writers cannot set them: no column privilege for clients (checked by the PGlite test). news_admin_review stays
--     service-role only and re-checks that the admin is active and holds `news`.
--   * Nothing secret is exposed: the columns hold text editors write for the public.
--
-- EFFECT ON EXISTING DATA
--   Three new columns, null on every row (6 stories at the time of writing). No existing value changes.
--
-- ROLLBACK
--   begin;
--   -- re-create news_admin_review exactly as in carefind_20270304_news_contributors.sql (and its revoke/grant lines)
--   alter table public.news drop column if exists seo_title, drop column if exists seo_description,
--     drop column if exists seo_keywords;
--   drop function if exists public.news_seo_problem(text, text, text[]);
--   drop function if exists public.news_seo_keywords_ok(text[]);
--   drop function if exists public.news_seo_clean(text);
--   commit;
-- ─────────────────────────────────────────────────────────────────────────────

begin;

-- A. Normalising and checking (pure functions; immutable so the CHECKs can use them).
create or replace function public.news_seo_clean(p text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select nullif(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')), '')
$$;

create or replace function public.news_seo_keywords_ok(p text[])
returns boolean
language sql
immutable
set search_path = pg_catalog
as $$
  select cardinality(p) between 1 and 10
     and not exists (select 1 from unnest(p) k
                      where k is null or char_length(k) not between 2 and 40 or k ~ '[,[:cntrl:]]'
                         or k <> lower(btrim(k)) or k ~ '\s{2,}')
     and (select count(distinct k) from unnest(p) k) = cardinality(p)
$$;

-- The message for the first rule a value breaks, or null. Null values are allowed (generated).
create or replace function public.news_seo_problem(p_title text, p_description text, p_keywords text[])
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_k text;
begin
  if p_title is not null then
    if char_length(p_title) < 10 then return 'The search title is too short (at least 10 characters).'; end if;
    if char_length(p_title) > 70 then return 'The search title is too long (70 characters at most).'; end if;
    if p_title ~ '[[:cntrl:]]' then return 'The search title cannot contain line breaks.'; end if;
  end if;
  if p_description is not null then
    if char_length(p_description) < 50 then return 'The search description is too short (at least 50 characters).'; end if;
    if char_length(p_description) > 160 then return 'The search description is too long (160 characters at most).'; end if;
    if p_description ~ '[[:cntrl:]]' then return 'The search description cannot contain line breaks.'; end if;
  end if;
  if p_keywords is not null then
    if cardinality(p_keywords) > 10 then return 'Use 10 keywords at most.'; end if;
    foreach v_k in array p_keywords loop
      if char_length(v_k) < 2 or char_length(v_k) > 40 then
        return 'Each keyword must be 2 to 40 characters: "' || left(v_k, 40) || '".';
      end if;
      if v_k ~ '[,[:cntrl:]]' then return 'Separate keywords with commas; a keyword cannot contain one.'; end if;
    end loop;
    if not public.news_seo_keywords_ok(p_keywords) then return 'The keywords could not be saved. Check for repeats.'; end if;
  end if;
  return null;
end;
$$;

alter table public.news
  add column if not exists seo_title text,
  add column if not exists seo_description text,
  add column if not exists seo_keywords text[];

alter table public.news drop constraint if exists news_seo_title_check;
alter table public.news add constraint news_seo_title_check
  check (seo_title is null or (char_length(seo_title) between 10 and 70 and seo_title !~ '[[:cntrl:]]'
                               and seo_title = public.news_seo_clean(seo_title)));
alter table public.news drop constraint if exists news_seo_description_check;
alter table public.news add constraint news_seo_description_check
  check (seo_description is null or (char_length(seo_description) between 50 and 160 and seo_description !~ '[[:cntrl:]]'
                                     and seo_description = public.news_seo_clean(seo_description)));
alter table public.news drop constraint if exists news_seo_keywords_check;
alter table public.news add constraint news_seo_keywords_check
  check (seo_keywords is null or public.news_seo_keywords_ok(seo_keywords));

comment on column public.news.seo_title is 'Search and share title set by an editor (null: the headline). 10-70 characters.';
comment on column public.news.seo_description is 'Search and share description set by an editor (null: generated from the story). 50-160 characters.';
comment on column public.news.seo_keywords is 'Keywords set by an editor (null: none). Up to 10, lower case.';

-- C. Public like the rest of a published story; never writable by clients.
grant select (seo_title, seo_description, seo_keywords) on public.news to anon, authenticated;

-- B. The editor function, as in 20270304 plus the three fields.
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
    if v_key not in ('headline', 'subtitle', 'body', 'hero_image_url', 'contributors',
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
  foreach v_key in array array['seo_title', 'seo_description'] loop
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
                            'contributors', public.news_contributor_list(p_id),
                            'seo_title', v_after.seo_title, 'seo_description', v_after.seo_description,
                            'seo_keywords', to_jsonb(v_after.seo_keywords));
end;
$$;

revoke all on function public.news_admin_review(uuid, uuid, text, jsonb, text, integer) from public, anon, authenticated;
grant execute on function public.news_admin_review(uuid, uuid, text, jsonb, text, integer) to service_role;
revoke all on function public.news_seo_problem(text, text, text[]) from public, anon, authenticated;
grant execute on function public.news_seo_problem(text, text, text[]) to service_role;

commit;
