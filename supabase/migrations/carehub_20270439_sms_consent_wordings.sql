-- carehub_20270439_sms_consent_wordings.sql
-- Status: NOT applied to production. Apply only with the owner's go-ahead, after carehub_20270427. Safe to run again.
-- Docs:  docs/bulk-sms/BULK_SMS_COMPLIANCE.md
-- Tests: apps/carefind/src/test/sms/smsConsent.db.test.js
--
-- WHAT
--   Until now a permission kept only the NUMBER of the wording it was given under, and saving new wording overwrote the old words.
--   * sms_consent_wordings keeps every version of a business's permission wording: exact words, when, by whom, and which one it replaced.
--   * Every new permission points at the version in use when it was recorded (sms_consents.wording_id).
--   * Permissions recorded before this file keep the number they had and are marked 'unavailable': the words that went with that number
--     were never stored, so none are made up. Numbering continues after every number already used, so an old number never gains words.
--   * The words in use today, if any, become a version marked 'captured': CareHub does not know who wrote them or when.
--
-- SECURITY
-- * A version cannot be changed, deleted, truncated or invented, by the API server either: rows are written only by the trigger on
--   sms_business_settings. A permission's version is chosen by the database; whatever a caller supplies is replaced.
-- * (business_id, wording_id) is a foreign key, so a permission can never point at another business's words.
-- * Tightens _sms_append_only: a deleted customer may only clear client_id on a permission, nothing else.
-- * The table is closed to the browser like every sms_* table. Reading versions needs canViewSms; reading people's permission records
--   needs canManageSmsContacts, and health permissions also canSendHealthSms.
--
-- ROLLBACK: drop the three triggers and four functions added here, drop sms_consents.wording_id and wording_status and the table
--   sms_consent_wordings, then restore _sms_append_only, _sms_lock_down, sms_get_settings and sms_save_settings from carehub_20270423.
--   This loses the stored wording: export sms_consent_wordings first.

do $pre$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sms_providers' and column_name = 'uncharged_reasons') then
    raise exception 'Apply carehub_20270427_sms_provider_facts first'; end if;
end $pre$;

-- 1. The versions --------------------------------------------------------------------------------------------------------
create table if not exists public.sms_consent_wordings (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses(id) on delete cascade,
  version       integer not null check (version >= 1),
  wording       text not null check (length(btrim(wording)) between 1 and 1000),
  -- saved: written in CareHub. captured: already in use when this history began, so its author and date are not known.
  origin        text not null check (origin in ('saved', 'captured')),
  created_by_id uuid,
  created_by    text,
  created_at    timestamptz not null default clock_timestamp(),
  previous_id   uuid,
  unique (business_id, version),
  unique (business_id, id),
  foreign key (business_id, previous_id) references public.sms_consent_wordings (business_id, id),
  check (origin = 'captured' or created_by is not null)
);

alter table public.sms_consents add column if not exists wording_id uuid;
-- linked: wording_id says which words. none_set: the business had no wording saved. not_applicable: a withdrawal, which nobody is asked
-- to agree to. unavailable: recorded before wording was kept.
alter table public.sms_consents add column if not exists wording_status text not null default 'unavailable';
alter table public.sms_consents alter column wording_status drop default;
do $constraints$ begin
  if not exists (select 1 from pg_constraint where conname = 'sms_consents_wording_fk') then
    alter table public.sms_consents add constraint sms_consents_wording_fk foreign key (business_id, wording_id) references public.sms_consent_wordings (business_id, id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'sms_consents_wording_status') then
    alter table public.sms_consents add constraint sms_consents_wording_status
      check (wording_status in ('linked', 'none_set', 'not_applicable', 'unavailable') and (wording_status = 'linked') = (wording_id is not null));
  end if;
end $constraints$;
create index if not exists sms_consents_wording on public.sms_consents (wording_id) where wording_id is not null;
create index if not exists sms_consents_recent on public.sms_consents (business_id, id desc);

-- 2. Nothing recorded can change -------------------------------------------------------------------------------------------
create or replace function public._sms_append_only() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  -- A business being deleted takes its rows with it; nothing else may change or remove a recorded event.
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then return old; end if;
  -- ON DELETE SET NULL of a deleted customer: that column and no other.
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 and tg_table_name = 'sms_consents' then
    if (to_jsonb(new) - 'client_id') = (to_jsonb(old) - 'client_id') and to_jsonb(new) -> 'client_id' = 'null'::jsonb then return new; end if;
  end if;
  raise exception '% is append-only', tg_table_name using errcode = '55000';
end $$;

drop trigger if exists sms_consent_wordings_append_only on public.sms_consent_wordings;
create trigger sms_consent_wordings_append_only before update or delete on public.sms_consent_wordings for each row execute function public._sms_append_only();
-- Emptying a table skips row triggers, so it is refused separately.
do $truncate$ declare t text; begin
  foreach t in array array['sms_consent_wordings', 'sms_consents', 'sms_admin_audit', 'sms_wallet_transactions'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_no_truncate', t);
    execute format('create trigger %I before truncate on public.%I for each statement execute function public._sms_append_only()', t || '_no_truncate', t);
  end loop;
end $truncate$;

-- 3. Who writes a version ------------------------------------------------------------------------------------------------------
-- After every number this business has used, including the bare numbers on older permissions. The first is 1.
create or replace function public._sms_next_wording_version(p_business uuid) returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select 1 + greatest(coalesce((select max(version) from public.sms_consent_wordings where business_id = p_business), 0),
    coalesce((select max(wording_version::integer) from public.sms_consents where business_id = p_business and wording_version ~ '^[0-9]{1,8}$'), 0),
    coalesce((select consent_version from public.sms_business_settings where business_id = p_business and (consent_version > 1 or consent_wording is not null)), 0))
$$;

-- What is in use today, captured once. The settings row keeps its number, so permissions already recorded are not touched.
drop trigger if exists sms_consent_wordings_guard on public.sms_consent_wordings;
insert into public.sms_consent_wordings (business_id, version, wording, origin)
select s.business_id, s.consent_version, btrim(s.consent_wording), 'captured' from public.sms_business_settings s
 where nullif(btrim(s.consent_wording), '') is not null and not exists (select 1 from public.sms_consent_wordings w where w.business_id = s.business_id);

create or replace function public._sms_wording_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if pg_trigger_depth() < 2 then raise exception 'Permission wording is saved through the business''s SMS settings' using errcode = '55000'; end if;
  return new;
end $$;
create trigger sms_consent_wordings_guard before insert on public.sms_consent_wordings for each row execute function public._sms_wording_guard();

create or replace function public._sms_settings_wording() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  new.consent_wording := nullif(btrim(new.consent_wording), '');
  if tg_op = 'INSERT' then
    -- sms_save_settings adds the row first and the words second, so that every version is made in one place.
    if new.consent_wording is not null then raise exception 'Save the settings before the permission wording' using errcode = '55000'; end if;
    return new;
  end if;
  if new.business_id is distinct from old.business_id then raise exception 'SMS settings cannot move to another business' using errcode = '55000'; end if;
  new.consent_version := old.consent_version;
  if new.consent_wording is null or new.consent_wording is not distinct from old.consent_wording then return new; end if;
  if length(new.consent_wording) > 1000 then raise exception 'Keep the permission wording to 1,000 characters.' using errcode = '22023'; end if;
  new.consent_version := public._sms_next_wording_version(new.business_id);
  insert into public.sms_consent_wordings (business_id, version, wording, origin, created_by_id, created_by, previous_id)
  values (new.business_id, new.consent_version, new.consent_wording, 'saved', auth.uid(), public._sms_actor(new.business_id),
    (select w.id from public.sms_consent_wordings w where w.business_id = new.business_id order by w.version desc limit 1));
  return new;
end $$;
drop trigger if exists sms_business_settings_wording on public.sms_business_settings;
create trigger sms_business_settings_wording before insert or update on public.sms_business_settings for each row execute function public._sms_settings_wording();

-- 4. Every new permission says which words -------------------------------------------------------------------------------------
create or replace function public._sms_consent_wording() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare w public.sms_consent_wordings%rowtype;
begin
  new.wording_id := null; new.wording_version := null;
  if new.status = 'withdrawn' then new.wording_status := 'not_applicable'; return new; end if;
  select x.* into w from public.sms_business_settings s join public.sms_consent_wordings x on x.business_id = s.business_id and x.version = s.consent_version
   where s.business_id = new.business_id and s.consent_wording is not null;
  if found then new.wording_id := w.id; new.wording_version := w.version::text; new.wording_status := 'linked';
  else new.wording_status := 'none_set'; end if;
  return new;
end $$;
drop trigger if exists sms_consents_wording on public.sms_consents;
create trigger sms_consents_wording before insert on public.sms_consents for each row execute function public._sms_consent_wording();

-- 5. Settings ------------------------------------------------------------------------------------------------------------------
create or replace function public.sms_get_settings(p_business uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require(p_business, 'canViewSms');
  return jsonb_build_object('opt_out_method', 'link', 'opt_out_contact', null, 'consent_wording', null, 'consent_version', 1, 'wording_history', true)
    || coalesce((select to_jsonb(s) - 'business_id' || jsonb_build_object('wording_saved_at', w.created_at, 'wording_saved_by', w.created_by, 'wording_origin', w.origin)
         from public.sms_business_settings s left join public.sms_consent_wordings w on w.business_id = s.business_id and w.version = s.consent_version and s.consent_wording is not null
        where s.business_id = p_business), '{}'::jsonb);
end $$;

-- A field that is not sent stays as it is; the wording is cleared only by sending it empty.
create or replace function public.sms_save_settings(p_business uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare o public.sms_business_settings%rowtype; n public.sms_business_settings%rowtype;
begin
  perform public._sms_require(p_business, 'canSendSms');
  insert into public.sms_business_settings (business_id) values (p_business) on conflict do nothing;
  select * into o from public.sms_business_settings where business_id = p_business for update;
  update public.sms_business_settings set
    opt_out_method = case when p ? 'opt_out_method' then coalesce(p ->> 'opt_out_method', 'link') else o.opt_out_method end,
    opt_out_contact = case when p ? 'opt_out_contact' then nullif(btrim(p ->> 'opt_out_contact'), '') else o.opt_out_contact end,
    consent_wording = case when p ? 'consent_wording' then nullif(btrim(p ->> 'consent_wording'), '') else o.consent_wording end, updated_at = now()
   where business_id = p_business returning * into n;
  if n.consent_wording is distinct from o.consent_wording then
    insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata) values (auth.uid(), 'staff', p_business, 'sms.consent_wording_changed', 'business', p_business,
      jsonb_build_object('by', public._sms_actor(p_business), 'from_version', case when o.consent_wording is not null then o.consent_version end, 'to_version', case when n.consent_wording is not null then n.consent_version end));
  end if;
  return public.sms_get_settings(p_business);
exception when check_violation then raise exception 'Enter the phone number customers can call or message to opt out.' using errcode = '22023';
end $$;

-- 6. Reading it back -----------------------------------------------------------------------------------------------------------
create or replace function public.sms_consent_wording_versions(p_business uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require(p_business, 'canViewSms');
  return coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'version', w.version, 'wording', w.wording, 'origin', w.origin, 'created_at', w.created_at, 'created_by', w.created_by,
      'replaced', (select x.version from public.sms_consent_wordings x where x.id = w.previous_id),
      'in_use', coalesce(s.consent_wording is not null and s.consent_version = w.version, false),
      'permissions', (select count(*) from public.sms_consents c where c.wording_id = w.id)) order by w.version desc)
    from public.sms_consent_wordings w left join public.sms_business_settings s on s.business_id = w.business_id where w.business_id = p_business), '[]'::jsonb);
end $$;

-- Each permission as it was recorded, newest first, with the words that went with it.
create or replace function public.sms_consent_records(p_business uuid, p_search text default null, p_limit integer default 25, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_health boolean; v_q text := lower(btrim(coalesce(p_search, ''))); v_digits text := regexp_replace(coalesce(p_search, ''), '[^0-9]', '', 'g'); v_tz text;
begin
  perform public._sms_require(p_business, 'canManageSmsContacts');
  v_health := public.sms_can(p_business, 'canSendHealthSms');
  if v_digits like '0%' then v_digits := substr(v_digits, 2); end if;
  select coalesce((select timezone from public.businesses where id = p_business and timezone in (select name from pg_timezone_names)), 'Africa/Lagos') into v_tz;
  return (
    with found as (
      select c.*, coalesce(k.full_name, i.full_name) as name from public.sms_consents c
        left join public.clients k on k.id = c.client_id and k.business_id = c.business_id
        left join public.sms_contacts i on i.business_id = c.business_id and i.phone = c.phone
       where c.business_id = p_business and (c.purpose <> 'health' or v_health)
         and (v_q = '' or strpos(lower(coalesce(k.full_name, i.full_name, '')), v_q) > 0 or (length(v_digits) >= 4 and strpos(c.phone, v_digits) > 0)))
    select jsonb_build_object('total', (select count(*) from found), 'rows', coalesce((select jsonb_agg(to_jsonb(r) order by r.id desc) from (
      select f.id, f.name, f.phone, f.purpose, f.status, f.method, f.source, f.obtained_on, f.recorded_at, f.recorded_by, f.wording_status, f.wording_version, w.wording, w.origin as wording_origin, w.created_at as wording_saved_at,
             -- Recorded late: the person agreed before these words were saved, so they may have been asked differently.
             coalesce(f.obtained_on < (w.created_at at time zone v_tz)::date, false) as before_wording
        from found f left join public.sms_consent_wordings w on w.id = f.wording_id
       order by f.id desc limit least(greatest(coalesce(p_limit, 25), 1), 100) offset greatest(coalesce(p_offset, 0), 0)) r), '[]'::jsonb)));
end $$;

-- As before, plus: tables only the database's own functions write are read-only for the API server too, whichever later file calls this.
create or replace function public._sms_lock_down() returns void
language plpgsql set search_path = public, pg_temp as $$
declare r record;
begin
  for r in select c.oid::regclass as t, c.relname as name from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
             and (c.relname like 'sms\_%' or c.relname in ('client_groups', 'client_group_members', 'client_refill_dates')) loop
    execute format('alter table %s enable row level security', r.t);
    execute format('revoke all on table %s from public, anon, authenticated', r.t);
    execute format('grant select, insert, update, delete on table %s to service_role', r.t);
    execute format('revoke truncate on table %s from service_role', r.t);
    if r.name in ('sms_consent_wordings', 'sms_alerts', 'sms_worker_state', 'sms_worker_requests', 'sms_monitor_counters') then execute format('revoke insert, update, delete on table %s from service_role', r.t); end if;
  end loop;
  -- Internal functions (_sms_*): nobody but the owner. sms_* are granted one by one by each migration.
  for r in select p.oid::regprocedure as f from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like '\_sms\_%' or p.proname = '_settle_sms_recharge') loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.f);
  end loop;
end $$;
select public._sms_lock_down();
do $grants$ declare f text; begin
  foreach f in array array['sms_get_settings(uuid)', 'sms_save_settings(uuid, jsonb)', 'sms_consent_wording_versions(uuid)', 'sms_consent_records(uuid, text, integer, integer)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon'; execute 'grant execute on function public.' || f || ' to authenticated, service_role';
  end loop;
end $grants$;
