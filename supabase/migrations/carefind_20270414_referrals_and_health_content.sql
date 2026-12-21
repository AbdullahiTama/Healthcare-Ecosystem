-- ─────────────────────────────────────────────────────────────────────────────
-- carefind_20270414_referrals_and_health_content
-- CareFind healthcare access, follow-up to carefind_20270413: patient-held referrals (Phase 8.3) and health content
-- governance for news and posts (Phase 11.3).
-- Docs:  docs/carefind/HEALTHCARE_ACCESS_IMPLEMENTATION_PROGRESS.md, docs/carefind/HEALTHCARE_DISCOVERY_DATA_MODEL.md
-- Tests: apps/carefind/src/test/healthcare-access/referralsAndHealthContent.db.test.js (PGlite)
-- Requires: carefind_20270413_healthcare_access_foundation (applied 2026-12-20), the news editorial workflow
--   (carefind_20270303 to _20270308, applied), posts and reports (live).
--
-- Status: APPLIED TO PRODUCTION 2026-12-20 (version 20261220232614) on the owner's go-ahead. PGlite-tested 2026-12-20.
--   Stored statements match this file; grants, policies and a rolled-back role check verified after apply.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- 1. REFERRALS (care_referrals)
--    A referral the PATIENT keeps: who referred them, for what, when, which provider they chose, how far they got and
--    what happened. Full clinical referral between providers does not exist yet (CareHub's referral fields are free
--    text inside clinical records, and no consent model covers sending them to another provider). So this record is
--    private to the patient, nothing in it is sent to any provider, and the providers named in it are the patient's
--    statement, not a confirmation. The navigation part ("find a provider for this service") uses the public search.
--
-- 2. HEALTH CONTENT GOVERNANCE
--    a. news gains a content label set by a News editor: news (default), official public health information (with
--       the official source and its https link), clinician reviewed (by a verified professional's CareFind profile,
--       with the review date), or sponsored (with the sponsor's name). A clinician review lapses when the article's
--       text or images change afterwards: the label returns to "news" (the reviewer reviewed other words).
--       Set only through news_set_content_label (service role; the admin API checks the News permission first).
--    b. posts gain is_promotion: the author may declare a post a promotion; once declared (by the author or by an
--       admin) the author cannot remove it. Only an admin (service role) can.
--    c. reports can be about a news article (news_id) as well as a post, and carry a category, including dangerous
--       health advice, a misleading health claim and an undisclosed promotion. A client cannot set a report's status
--       (it starts pending), cannot update or delete reports, and can report one article once while the report is open.
--
-- SECURITY
-- * care_referrals: RLS, a user reads and writes only their own rows; no anon access; the service role is not used by
--   any CareFind screen for it. No other table or function reads it.
-- * news labels: column grants let clients read the label columns; they cannot write them (no client UPDATE on news,
--   and the client INSERT grant is a column list that does not include them). The reviewer must be a verified
--   profile at the time of review.
-- * reports: the live table grants every privilege to anon and authenticated (RLS limited the damage: own rows only,
--   insert only as yourself). This narrows it: anon loses all; authenticated keeps SELECT (own rows) and gets INSERT on
--   the report columns only. Existing client code inserts (reporter_id, post_id, reason) and keeps working.
--
-- ROLLBACK (reverse order)
--   drop function news_set_content_label; drop trigger news_label_lapse, posts_promotion_guard, reports_guard_insert;
--   drop functions news_label_lapse, posts_promotion_guard, reports_guard_insert, care_referrals_stamp;
--   restore reports grants (grant all on reports to anon, authenticated); drop the new columns on reports, posts, news;
--   drop table care_referrals.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Patient-held referrals ───────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.care_referrals (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null,
  service_id             uuid references public.healthcare_service_catalogue(id) on delete set null,
  service_text           text check (service_text is null or char_length(btrim(service_text)) between 2 and 200),
  referred_by_business_id uuid references public.businesses(id) on delete set null,
  referred_by_name       text check (referred_by_name is null or char_length(btrim(referred_by_name)) between 2 and 200),
  referred_on            date not null default current_date,
  receiving_business_id  uuid references public.businesses(id) on delete set null,
  receiving_registry_id  uuid references public.registry_facilities(id) on delete set null,
  receiving_name         text check (receiving_name is null or char_length(btrim(receiving_name)) between 2 and 200),
  status                 text not null default 'finding_provider'
                         check (status in ('finding_provider', 'provider_chosen', 'appointment_booked', 'attended',
                                           'no_longer_needed')),
  outcome_note           text check (outcome_note is null or char_length(outcome_note) <= 1000),
  private_note           text check (private_note is null or char_length(private_note) <= 1000),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint care_referrals_service_named check (service_id is not null or service_text is not null),
  constraint care_referrals_one_receiver check (num_nonnulls(receiving_business_id, receiving_registry_id) <= 1),
  constraint care_referrals_date_sane check (referred_on >= date '2000-01-01')
);
create index if not exists idx_care_referrals_user on public.care_referrals (user_id, referred_on desc);

comment on table public.care_referrals is
  'A referral as the patient recorded it. Private to the patient; never sent to a provider; the providers named are the patient''s statement (carefind_20270414).';

-- The owner is the signed-in user; a referral cannot be dated in the future; at most 200 per person.
create or replace function public.care_referrals_stamp() returns trigger
language plpgsql set search_path = public, pg_temp as $f$
declare v_uid uuid := auth.uid();
begin
  if v_uid is not null then
    if tg_op = 'INSERT' then
      new.user_id := v_uid;
      if (select count(*) from public.care_referrals where user_id = v_uid) >= 200 then
        raise exception 'You can keep up to 200 referrals. Remove one you no longer need.' using errcode = '54000';
      end if;
    elsif new.user_id is distinct from old.user_id then
      raise exception 'A referral cannot be moved to another person' using errcode = '42501';
    end if;
  end if;
  if new.referred_on > current_date + 1 then
    raise exception 'The referral date cannot be in the future' using errcode = '22007';
  end if;
  if tg_op = 'INSERT' then new.created_at := now(); end if;
  new.updated_at := now();
  return new;
end
$f$;
drop trigger if exists care_referrals_stamp on public.care_referrals;
create trigger care_referrals_stamp before insert or update on public.care_referrals
  for each row execute function public.care_referrals_stamp();

alter table public.care_referrals enable row level security;
drop policy if exists "care referrals own" on public.care_referrals;
create policy "care referrals own" on public.care_referrals for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.care_referrals from public, anon, authenticated;
grant select, insert, update, delete on public.care_referrals to authenticated;
grant all on public.care_referrals to service_role;

-- ── 2a. News content labels ─────────────────────────────────────────────────────────────────────────────────────────
alter table public.news
  add column if not exists content_label         text not null default 'news',
  add column if not exists label_source_name     text,
  add column if not exists label_source_url      text,
  add column if not exists sponsor_name          text,
  add column if not exists clinical_reviewer_id  uuid,
  add column if not exists clinical_reviewed_at  timestamptz,
  add column if not exists label_set_at          timestamptz;

do $c$
begin
  if not exists (select 1 from pg_constraint where conname = 'news_content_label_check') then
    alter table public.news add constraint news_content_label_check
      check (content_label in ('news', 'official_public_health', 'clinician_reviewed', 'sponsored'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'news_content_label_shape') then
    alter table public.news add constraint news_content_label_shape check (
      ((content_label = 'official_public_health') = (label_source_name is not null and label_source_url is not null))
      and (label_source_name is null or char_length(btrim(label_source_name)) between 2 and 200)
      and (label_source_url is null or (label_source_url ~ '^https://[^\s]+$' and char_length(label_source_url) <= 500))
      and ((content_label = 'sponsored') = (sponsor_name is not null))
      and (sponsor_name is null or char_length(btrim(sponsor_name)) between 2 and 200)
      and ((content_label = 'clinician_reviewed') = (clinical_reviewer_id is not null and clinical_reviewed_at is not null)));
  end if;
end
$c$;

-- A clinician review covers the words and images that were reviewed. When they change, the review lapses.
create or replace function public.news_label_lapse() returns trigger
language plpgsql set search_path = public, pg_temp as $f$
begin
  if old.content_label = 'clinician_reviewed' and new.content_label = 'clinician_reviewed'
     and row(new.headline, new.subtitle, new.body, new.hero_image_url, new.hero_image_alt)
         is distinct from row(old.headline, old.subtitle, old.body, old.hero_image_url, old.hero_image_alt) then
    new.content_label := 'news';
    new.clinical_reviewer_id := null;
    new.clinical_reviewed_at := null;
    new.label_set_at := now();
  end if;
  return new;
end
$f$;
drop trigger if exists news_label_lapse on public.news;
create trigger news_label_lapse before update on public.news
  for each row execute function public.news_label_lapse();

-- Sets an article's label. Service role only; the admin API passes the admin it authenticated, and this re-checks that
-- the admin is active and holds News. Returns the label as stored.
create or replace function public.news_set_content_label(p_admin_id uuid, p_id uuid, p_label text,
  p_source_name text default null, p_source_url text default null, p_sponsor_name text default null,
  p_reviewer_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_row public.news%rowtype;
  v_source text := nullif(btrim(coalesce(p_source_name, '')), '');
  v_url text := nullif(btrim(coalesce(p_source_url, '')), '');
  v_sponsor text := nullif(btrim(coalesce(p_sponsor_name, '')), '');
begin
  if not exists (select 1 from public.admin_users where id = p_admin_id and is_active) then
    raise exception 'Active admin access required.' using errcode = '42501';
  end if;
  if coalesce((public.get_admin_permissions(p_admin_id) ->> 'news')::boolean, false) is not true then
    raise exception 'Your admin role does not include News.' using errcode = '42501';
  end if;
  if p_label not in ('news', 'official_public_health', 'clinician_reviewed', 'sponsored') then
    raise exception 'Unknown content label.' using errcode = '22023';
  end if;
  if p_label = 'official_public_health' and (v_source is null or v_url is null or v_url !~ '^https://[^\s]+$') then
    raise exception 'Official public health information needs the official source and a link to it (https).' using errcode = '22023';
  end if;
  if p_label = 'sponsored' and v_sponsor is null then
    raise exception 'Sponsored content needs the sponsor''s name.' using errcode = '22023';
  end if;
  if p_label = 'clinician_reviewed' and not exists (select 1 from public.profiles where id = p_reviewer_id and is_verified) then
    raise exception 'The reviewer must be a professional whose credentials CareFind has verified.' using errcode = '22023';
  end if;
  update public.news set
    content_label = p_label,
    label_source_name = case when p_label = 'official_public_health' then v_source end,
    label_source_url = case when p_label = 'official_public_health' then v_url end,
    sponsor_name = case when p_label = 'sponsored' then v_sponsor end,
    clinical_reviewer_id = case when p_label = 'clinician_reviewed' then p_reviewer_id end,
    clinical_reviewed_at = case when p_label = 'clinician_reviewed' then now() end,
    label_set_at = now()
  where id = p_id
  returning * into v_row;
  if not found then raise exception 'Story not found.' using errcode = 'P0002'; end if;
  return jsonb_build_object('id', v_row.id, 'content_label', v_row.content_label, 'label_source_name', v_row.label_source_name,
    'label_source_url', v_row.label_source_url, 'sponsor_name', v_row.sponsor_name,
    'clinical_reviewer_id', v_row.clinical_reviewer_id, 'clinical_reviewed_at', v_row.clinical_reviewed_at);
end
$f$;
revoke all on function public.news_set_content_label(uuid, uuid, text, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.news_set_content_label(uuid, uuid, text, text, text, text, uuid) to service_role;

-- The public may read the label (the article's other public columns are already granted, carefind_20270303).
grant select (content_label, label_source_name, label_source_url, sponsor_name, clinical_reviewer_id, clinical_reviewed_at,
  label_set_at) on public.news to anon, authenticated;

-- ── 2b. Promotions in posts ─────────────────────────────────────────────────────────────────────────────────────────
alter table public.posts add column if not exists is_promotion boolean not null default false;

-- A signed-in author may declare a promotion but not withdraw the declaration; the service role (admin) may.
create or replace function public.posts_promotion_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $f$
begin
  if auth.uid() is not null and old.is_promotion and not new.is_promotion then
    new.is_promotion := true;
  end if;
  return new;
end
$f$;
drop trigger if exists posts_promotion_guard on public.posts;
create trigger posts_promotion_guard before update on public.posts
  for each row execute function public.posts_promotion_guard();

-- ── 2c. Reports about news and health content ───────────────────────────────────────────────────────────────────────
alter table public.reports
  add column if not exists news_id  uuid references public.news(id) on delete cascade,
  add column if not exists category text;

do $c$
begin
  if not exists (select 1 from pg_constraint where conname = 'reports_category_check') then
    alter table public.reports add constraint reports_category_check check (category is null or category in (
      'dangerous_health_advice', 'misleading_health_claim', 'undisclosed_promotion', 'spam', 'harassment',
      'inappropriate', 'other'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reports_one_target') then
    alter table public.reports add constraint reports_one_target check (num_nonnulls(post_id, news_id) <= 1);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reports_reason_length') then
    alter table public.reports add constraint reports_reason_length check (char_length(reason) between 1 and 500) not valid;
  end if;
end
$c$;
create index if not exists idx_reports_news on public.reports (news_id) where news_id is not null;
-- One open report per person per article (a second press says "already reported").
create unique index if not exists reports_news_once_open on public.reports (reporter_id, news_id)
  where news_id is not null and status = 'pending';

-- A report from a signed-in user starts pending and must be about something.
create or replace function public.reports_guard_insert() returns trigger
language plpgsql set search_path = public, pg_temp as $f$
begin
  if auth.uid() is not null then
    new.status := 'pending';
    new.created_at := now();
    if num_nonnulls(new.post_id, new.news_id) <> 1 then
      raise exception 'A report must be about one post or one article' using errcode = '23514';
    end if;
  end if;
  return new;
end
$f$;
drop trigger if exists reports_guard_insert on public.reports;
create trigger reports_guard_insert before insert on public.reports
  for each row execute function public.reports_guard_insert();

revoke all on public.reports from anon;
revoke insert, update, delete, truncate, references, trigger on public.reports from authenticated;
grant select on public.reports to authenticated;
grant insert (reporter_id, post_id, news_id, reason, category) on public.reports to authenticated;
grant all on public.reports to service_role;

-- ── 3. Trigger functions are not callable directly; verification ─────────────────────────────────────────────────
revoke all on function public.care_referrals_stamp(), public.news_label_lapse(), public.posts_promotion_guard(),
  public.reports_guard_insert() from public, anon, authenticated;

do $v$
begin
  if to_regclass('public.care_referrals') is null
     or not (select relrowsecurity from pg_class where oid = 'public.care_referrals'::regclass) then
    raise exception 'verify: care_referrals missing or without RLS';
  end if;
  if has_table_privilege('anon', 'public.care_referrals', 'select') then
    raise exception 'verify: anon can read referrals';
  end if;
  if (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'news_set_content_label') <> 1
     or has_function_privilege('authenticated', 'public.news_set_content_label(uuid, uuid, text, text, text, text, uuid)', 'execute')
     or has_function_privilege('anon', 'public.news_set_content_label(uuid, uuid, text, text, text, text, uuid)', 'execute') then
    raise exception 'verify: news_set_content_label must have one overload and be service role only';
  end if;
  if has_table_privilege('anon', 'public.reports', 'insert') or has_table_privilege('authenticated', 'public.reports', 'update')
     or has_table_privilege('authenticated', 'public.reports', 'delete')
     or has_column_privilege('authenticated', 'public.reports', 'status', 'insert') then
    raise exception 'verify: clients can still change reports beyond filing one';
  end if;
  if not has_column_privilege('anon', 'public.news', 'content_label', 'select')
     or has_column_privilege('authenticated', 'public.news', 'content_label', 'update')
     or has_column_privilege('authenticated', 'public.news', 'content_label', 'insert') then
    raise exception 'verify: news labels must be publicly readable and not client-writable';
  end if;
end
$v$;
