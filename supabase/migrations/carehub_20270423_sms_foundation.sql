-- carehub_20270423_sms_foundation.sql
-- Status: APPLIED to production 2026-12-24 with the owner's go-ahead (sending, recharges and the provider off). Apply only with the owner's go-ahead, in order: 20270423, 20270424, 20270425, 20270426.
-- Docs:  docs/bulk-sms/BULK_SMS_ARCHITECTURE.md
-- Tests: apps/carefind/src/test/sms/*.db.test.js (PGlite) and smsConcurrency.pg.test.js (real Postgres)
--
-- WHAT
--   Bulk SMS part 1: who may do what (sms_can), phone normalisation, providers, prices, packages, customer groups,
--   refill due dates, imported contacts, consent, suppressions, sender IDs, and the one definition of "who may receive
--   this message" (_sms_audience).
--
-- SECURITY
-- * Every sms_* table has row level security ON with NO policy and no grant to anon or authenticated. The browser reads and
--   writes only through SECURITY DEFINER functions, each of which checks sms_can(business, switch) for the signed-in
--   person. Provider names, provider cost and margin are therefore never readable by a business.
-- * Provider API keys are NOT stored here. sms_providers.secret_name is the NAME of a server environment variable and must
--   start with SMS_, so it can never be pointed at another secret.
-- * Consent is append-only. Having a phone number is not consent; an import is not consent.
-- * Nothing can be sent: sending_enabled and recharge_enabled start false, every provider starts disabled, no price exists.
--
-- ROLLBACK: drop the objects created here (they are new); nothing existing is altered by this file.

do $pre$
begin
  if to_regprocedure('public.is_business_owner(uuid)') is null or to_regprocedure('public.hr_role_flag(uuid, text)') is null then
    raise exception 'Apply carehub_20270328_hr_employees first (is_business_owner, hr_role_flag)';
  end if;
  if to_regclass('public.hospital_contact_consents') is null then
    raise exception 'Apply carehub_20270219 first (hospital_contact_consents)';
  end if;
end $pre$;

-- 1. Permissions --------------------------------------------------------------------------------------------------------
create or replace function public.sms_can(p_business uuid, p_perm text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and p_business is not null
     and p_perm in ('canViewSms', 'canSendSms', 'canManageSmsContacts', 'canManageSmsWallet', 'canExportSms', 'canSendHealthSms')
     and (public.is_business_owner(p_business)
          or public.hr_role_flag(p_business, p_perm)
          or (p_perm = 'canViewSms' and (public.hr_role_flag(p_business, 'canSendSms') or public.hr_role_flag(p_business, 'canManageSmsContacts')
                                         or public.hr_role_flag(p_business, 'canManageSmsWallet') or public.hr_role_flag(p_business, 'canExportSms'))))
$$;

create or replace function public._sms_require(p_business uuid, p_perm text) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not coalesce(public.sms_can(p_business, p_perm), false) then
    raise exception 'Your role does not allow this in Bulk SMS.' using errcode = '42501';
  end if;
end $$;

create or replace function public._sms_require_admin() returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not coalesce(public.is_platform_admin(), false) then
    raise exception 'Platform admin access required' using errcode = '42501';
  end if;
end $$;

create or replace function public._sms_actor(p_business uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select s.full_name from public.staff s where s.business_id = p_business and s.status = 'active'
                    and lower(s.email) = lower(auth.email()) limit 1), auth.email(), 'System')
$$;

-- 2. Phone numbers ------------------------------------------------------------------------------------------------------
-- Nigerian mobile numbers to E.164, or null. Mirrored by apps/carehub/src/modules/bulk-sms/services/phone.js (parity test).
create or replace function public.sms_normalize_phone(p_phone text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when d ~ '^(\+|00)?2340?(70|80|81|90|91)[0-9]{8}$' or d ~ '^0?(70|80|81|90|91)[0-9]{8}$'
              then '+234' || right(d, 10) end
    from (select regexp_replace(coalesce(p_phone, ''), '[[:space:]().-]', '', 'g') as d) x
$$;

-- The network a number was first issued on. INDICATIVE: ported numbers keep their prefix, so it only picks a price row.
create or replace function public.sms_network(p_e164 text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case
    when substr(p_e164, 5, 3) in ('703','704','706','707','803','806','810','813','814','816','903','906','913','916') then 'mtn'
    when substr(p_e164, 5, 3) in ('701','708','802','808','812','901','902','904','907','911','912') then 'airtel'
    when substr(p_e164, 5, 3) in ('705','805','807','811','815','905','915') then 'glo'
    when substr(p_e164, 5, 3) in ('809','817','818','908','909') then '9mobile'
    else 'unknown' end
$$;

create or replace function public._sms_mask_phone(p text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when p is null then null else left(p, 7) || '•••' || right(p, 3) end
$$;

-- 3. Platform configuration ---------------------------------------------------------------------------------------------
create table if not exists public.sms_providers (
  key                  text primary key check (key ~ '^[a-z][a-z0-9_]{1,30}$' and key not in ('fake', 'mock', 'test')),
  name                 text not null,
  status               text not null default 'disabled' check (status in ('disabled', 'sandbox', 'live')),
  base_url             text check (base_url is null or base_url ~ '^https://[a-z0-9.-]+(/[A-Za-z0-9/_.-]*)?$'),
  secret_name          text not null check (secret_name ~ '^SMS_[A-Z0-9_]{2,60}$'),
  webhook_secret_name  text check (webhook_secret_name is null or webhook_secret_name ~ '^SMS_[A-Z0-9_]{2,60}$'),
  routes               text[] not null default array['promotional', 'transactional'] check (routes <@ array['promotional', 'transactional']),
  networks             text[] not null default array['mtn', 'airtel', 'glo', '9mobile'],
  supports_delivery_reports boolean not null default false,
  -- Routes on which the provider DOCUMENTS that repeating a request with the same key cannot send twice. Only there may an
  -- uncertain request be repeated; everywhere else it waits for a person.
  idempotent_routes    text[] not null default '{}' check (idempotent_routes <@ array['promotional', 'transactional']),
  supports_scheduling  boolean not null default false,
  supports_dnd         boolean not null default false,
  supports_unicode     boolean not null default true,
  supports_bulk        boolean not null default false,
  -- Whether the provider charges for a message its network then failed to deliver. Unknown is treated as "yes".
  charges_undelivered  boolean not null default true,
  batch_size           integer not null default 20 check (batch_size between 1 and 500),
  requests_per_minute  integer not null default 120 check (requests_per_minute between 1 and 6000),
  approval_reference   text,
  approved_at          timestamptz,
  approved_by          text,
  rate_window_start    timestamptz,
  rate_used            integer not null default 0,
  updated_at           timestamptz not null default now(),
  check (batch_size <= requests_per_minute),
  -- Live needs the owner's recorded approval of the provider comparison.
  constraint sms_providers_live_needs_approval check (status <> 'live' or (approval_reference is not null and approved_at is not null))
);

-- Kept apart from sms_providers: the worker locks a provider row while it claims, and results and delivery reports must never wait
-- for that. This row is always the LAST one a transaction locks.
create table if not exists public.sms_provider_health (
  provider_key    text primary key references public.sms_providers(key) on delete cascade,
  last_success_at timestamptz,
  last_error_at   timestamptz,
  last_error      text,
  last_webhook_at timestamptz
);

create table if not exists public.sms_platform_settings (
  id                    boolean primary key default true check (id),
  sending_enabled       boolean not null default false,
  recharge_enabled      boolean not null default false,
  pilot_only            boolean not null default true,
  pilot_business_ids    uuid[] not null default '{}',
  default_provider      text references public.sms_providers(key),
  allow_custom_amount   boolean not null default true,
  min_recharge_kobo     bigint not null default 10000 check (min_recharge_kobo >= 10000),
  max_recharge_kobo     bigint not null default 10000000,
  max_recipients        integer not null default 5000 check (max_recipients between 1 and 20000),
  max_attempts          integer not null default 5 check (max_attempts between 1 and 10),
  lease_seconds         integer not null default 180 check (lease_seconds between 60 and 900),
  max_start_delay_hours integer not null default 24 check (max_start_delay_hours between 1 and 72),
  promo_start           time not null default '08:00',
  promo_end             time not null default '20:00',
  updated_at            timestamptz not null default now(),
  check (max_recharge_kobo >= min_recharge_kobo), check (promo_start < promo_end)
);
insert into public.sms_platform_settings (id) values (true) on conflict do nothing;

-- The one adapter that ships. DISABLED: shipping an adapter is not choosing a provider (docs/bulk-sms/SMS_PROVIDER_COMPARISON.md).
insert into public.sms_providers (key, name, secret_name, webhook_secret_name, supports_delivery_reports, idempotent_routes, supports_dnd, supports_unicode, supports_bulk, requests_per_minute)
values ('sendozi', 'Sendozi', 'SMS_SENDOZI_API_KEY', 'SMS_SENDOZI_WEBHOOK_SECRET', true, array['transactional'], true, true, false, 240)
on conflict (key) do nothing;

-- Price history. A row is never edited: a change closes the open row and adds a new one, and every recipient keeps the id of the
-- row it was priced with. All amounts are whole kobo per billable segment. provider_cost_kobo EXCLUDES VAT (provider_vat_bps says
-- how much is added); selling_price_kobo is what the wallet is charged and INCLUDES VAT at selling_vat_bps.
create table if not exists public.sms_prices (
  id                 uuid primary key default gen_random_uuid(),
  provider_key       text not null references public.sms_providers(key),
  route              text not null check (route in ('promotional', 'transactional')),
  network            text not null default 'any' check (network in ('any', 'mtn', 'airtel', 'glo', '9mobile')),
  purpose            text not null default 'any' check (purpose in ('any', 'marketing', 'appointment', 'service', 'billing', 'health')),
  provider_cost_kobo integer not null check (provider_cost_kobo >= 0),
  provider_vat_bps   integer not null default 0 check (provider_vat_bps between 0 and 5000),
  selling_price_kobo integer not null check (selling_price_kobo > 0),
  selling_vat_bps    integer not null default 0 check (selling_vat_bps between 0 and 5000),
  currency           text not null default 'NGN' check (currency = 'NGN'),
  effective_from     timestamptz not null default now(),
  effective_to       timestamptz,
  note               text,
  created_by         text not null,
  created_at         timestamptz not null default now(),
  check (effective_to is null or effective_to >= effective_from)
);
create unique index if not exists sms_prices_one_open on public.sms_prices (provider_key, route, network, purpose) where effective_to is null;

create table if not exists public.sms_packages (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(btrim(name)) between 2 and 60),
  price_kobo  bigint not null check (price_kobo >= 10000),
  credit_kobo bigint not null check (credit_kobo > 0),
  active      boolean not null default false,
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.sms_admin_audit (
  id          bigint generated always as identity primary key,
  actor_id    uuid,
  actor_email text,
  action      text not null,
  target      text,
  reason      text,
  details     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

-- 4. Customer data the segments need (nothing equivalent exists) -----------------------------------------------------------
create table if not exists public.client_groups (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name        text not null check (length(btrim(name)) between 2 and 60),
  created_at  timestamptz not null default now()
);
create unique index if not exists client_groups_name on public.client_groups (business_id, lower(btrim(name)));
create table if not exists public.client_group_members (
  group_id  uuid not null references public.client_groups(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  added_at  timestamptz not null default now(),
  primary key (group_id, client_id)
);
-- Only the date. The medicine is deliberately NOT stored: a reminder must not be able to name it.
create table if not exists public.client_refill_dates (
  business_id uuid not null references public.businesses(id) on delete cascade,
  client_id   uuid not null references public.clients(id) on delete cascade,
  due_on      date not null,
  recorded_by text not null,
  updated_at  timestamptz not null default now(),
  primary key (business_id, client_id)
);

-- 5. Imported contacts (never written into clients) ----------------------------------------------------------------------
create table if not exists public.sms_contact_imports (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid not null references public.businesses(id) on delete cascade,
  file_name          text not null,
  source_declaration text not null check (length(btrim(source_declaration)) >= 10),
  consent_method     text,
  rows_received      integer not null,
  rows_added         integer not null default 0,
  rows_updated       integer not null default 0,
  rows_existing_customer integer not null default 0,
  rows_duplicate     integer not null default 0,
  rows_invalid       integer not null default 0,
  consents_recorded  integer not null default 0,
  imported_by_id     uuid,
  imported_by        text not null,
  created_at         timestamptz not null default now()
);
create table if not exists public.sms_contacts (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  import_id   uuid references public.sms_contact_imports(id),
  full_name   text not null,
  phone_raw   text not null,
  phone       text not null check (phone = public.sms_normalize_phone(phone)),
  created_at  timestamptz not null default now(),
  removed_at  timestamptz,
  unique (business_id, phone)
);

-- 6. Consent and suppression ---------------------------------------------------------------------------------------------
-- One row per event, never changed. The latest event for (business, phone, purpose) is the state.
create table if not exists public.sms_consents (
  id              bigint generated always as identity primary key,
  business_id     uuid not null references public.businesses(id) on delete cascade,
  phone           text not null check (phone = public.sms_normalize_phone(phone)),
  client_id       uuid references public.clients(id) on delete set null,
  channel         text not null default 'sms' check (channel = 'sms'),
  purpose         text not null check (purpose in ('marketing', 'service', 'billing', 'health')),
  status          text not null check (status in ('granted', 'withdrawn')),
  method          text not null check (method in ('written_form', 'in_person', 'phone_call', 'online_form', 'import_evidence', 'opt_out_link', 'staff_request')),
  source          text not null check (length(btrim(source)) between 3 and 300),
  wording_version text,
  obtained_on     date not null default current_date,
  import_id       uuid references public.sms_contact_imports(id),
  recorded_by_id  uuid,
  recorded_by     text not null,
  recorded_at     timestamptz not null default clock_timestamp()
);
create index if not exists sms_consents_latest on public.sms_consents (business_id, phone, purpose, id desc);

create table if not exists public.sms_suppressions (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  phone       text not null check (phone = public.sms_normalize_phone(phone)),
  scope       text not null check (scope in ('all', 'marketing')),
  source      text not null check (source in ('staff', 'opt_out_link')),
  reason      text,
  created_by  text not null,
  created_at  timestamptz not null default now(),
  lifted_at   timestamptz,
  lifted_by   text,
  lift_reason text
);
create unique index if not exists sms_suppressions_active on public.sms_suppressions (business_id, phone, scope) where lifted_at is null;

-- The customer's own way out, since no provider is known to support reply-to-stop.
create table if not exists public.sms_opt_out_links (
  token       text primary key check (token ~ '^[A-Za-z0-9]{10,32}$'),
  business_id uuid not null references public.businesses(id) on delete cascade,
  phone       text not null,
  created_at  timestamptz not null default now(),
  used_at     timestamptz,
  unique (business_id, phone)
);

create table if not exists public.sms_business_settings (
  business_id     uuid primary key references public.businesses(id) on delete cascade,
  opt_out_method  text not null default 'link' check (opt_out_method in ('link', 'contact')),
  opt_out_contact text,
  consent_wording text,
  consent_version integer not null default 1,
  updated_at      timestamptz not null default now(),
  check (opt_out_method <> 'contact' or length(btrim(coalesce(opt_out_contact, ''))) >= 7)
);

-- 7. Sender IDs ----------------------------------------------------------------------------------------------------------
create table if not exists public.sms_sender_ids (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid references public.businesses(id) on delete cascade, -- null: registered by CareHub for every business
  sender        text not null check (sender ~ '^[A-Za-z0-9][A-Za-z0-9 -]{1,9}[A-Za-z0-9]$' and sender ~ '[A-Za-z]'),
  route         text not null check (route in ('promotional', 'transactional')),
  status        text not null default 'draft' check (status in ('draft', 'submitted', 'pending_approval', 'approved', 'rejected', 'suspended', 'expired')),
  provider_key  text references public.sms_providers(key),
  networks      text[] not null default '{}',
  use_case      text,
  admin_note    text,
  registration_cost_kobo bigint check (registration_cost_kobo is null or registration_cost_kobo >= 0),
  approved_at   timestamptz,
  expires_at    timestamptz,
  requested_by  text not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint sms_sender_ids_approved check (status <> 'approved' or (provider_key is not null and approved_at is not null))
);
create unique index if not exists sms_sender_ids_open on public.sms_sender_ids
  (coalesce(business_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(sender), route) where status not in ('rejected', 'expired');

-- 8. Append-only guards --------------------------------------------------------------------------------------------------
create or replace function public._sms_append_only() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  -- A business being deleted takes its rows with it; nothing else may change or remove a recorded event.
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then return old; end if;
  -- ON DELETE SET NULL of a deleted customer.
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 and tg_table_name = 'sms_consents' then return new; end if;
  raise exception '% is append-only', tg_table_name using errcode = '55000';
end $$;
drop trigger if exists sms_consents_append_only on public.sms_consents;
create trigger sms_consents_append_only before update or delete on public.sms_consents for each row execute function public._sms_append_only();
drop trigger if exists sms_admin_audit_append_only on public.sms_admin_audit;
create trigger sms_admin_audit_append_only before update or delete on public.sms_admin_audit for each row execute function public._sms_append_only();

create or replace function public._sms_price_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' and old.effective_to is null and new.effective_to is not null
     and (to_jsonb(new) - 'effective_to') = (to_jsonb(old) - 'effective_to') then return new; end if;
  raise exception 'A price is never changed: add a new one' using errcode = '55000';
end $$;
drop trigger if exists sms_prices_guard on public.sms_prices;
create trigger sms_prices_guard before update or delete on public.sms_prices for each row execute function public._sms_price_guard();

-- 9. Who may receive a message --------------------------------------------------------------------------------------------
create or replace function public._sms_consent_purpose(p_purpose text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case p_purpose when 'marketing' then 'marketing' when 'appointment' then 'service' when 'service' then 'service'
                        when 'billing' then 'billing' when 'health' then 'health' end
$$;

-- The purpose follows from WHO is being written to, so a promotion cannot be relabelled to reach the transactional route.
create or replace function public._sms_purpose_allows(p_purpose text, p_segment text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(case p_purpose
    when 'marketing'   then p_segment in ('all', 'group', 'inactive', 'selected', 'imported')
    when 'appointment' then p_segment in ('upcoming_appointments', 'missed_appointments')
    when 'service'     then p_segment = 'selected'
    when 'billing'     then p_segment = 'outstanding_balance'
    when 'health'      then p_segment = 'refill_due' end, false)
$$;

-- 'eligible', or why not. The single eligibility rule: the audience preview, the confirmation and the last check before
-- each send all call it.
create or replace function public._sms_eligibility(p_business uuid, p_phone text, p_client uuid, p_purpose text) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when p_phone is null then 'invalid_phone'
    when exists (select 1 from public.sms_suppressions s where s.business_id = p_business and s.phone = p_phone and s.lifted_at is null
                    and (s.scope = 'all' or p_purpose = 'marketing')) then 'suppressed'
    when p_client is not null and exists (select 1 from public.hospital_contact_preferences h
                    where h.business_id = p_business and h.client_id = p_client and h.do_not_contact) then 'suppressed'
    when hosp.granted is false then 'suppressed'
    when coalesce((select c.status = 'granted' from public.sms_consents c where c.business_id = p_business and c.phone = p_phone
                      and c.purpose = public._sms_consent_purpose(p_purpose) order by c.id desc limit 1),
                  -- A hospital's recorded "yes" to SMS covers care messages only, never marketing, billing or refills.
                  case when public._sms_consent_purpose(p_purpose) = 'service' then hosp.granted end, false) then 'eligible'
    else 'no_consent' end
  from (select (select k.granted from public.hospital_contact_consents k where k.business_id = p_business and k.client_id = p_client and k.channel = 'sms'
                 order by k.recorded_at desc, k.id desc limit 1) as granted) hosp
$$;

create or replace function public._sms_audience(p_business uuid, p_segment jsonb, p_purpose text)
returns table (client_id uuid, contact_id uuid, appointment_id uuid, full_name text, phone_raw text, phone text,
               appointment_date text, appointment_time text, status text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_type  text := p_segment ->> 'type';
  v_today date := (now() at time zone coalesce((select nullif(b.timezone, '') from public.businesses b where b.id = p_business), 'Africa/Lagos'))::date;
  v_days  integer := least(greatest(coalesce(nullif(p_segment ->> 'days', '')::integer, 7), 0), 1095);
begin
  if v_type is null or not (v_type in ('all', 'group', 'inactive', 'selected', 'imported', 'upcoming_appointments', 'missed_appointments', 'outstanding_balance', 'refill_due')) then
    raise exception 'Choose who should receive the message.' using errcode = '22023';
  end if;
  -- 'browse' (the customer picker) only lists people; a saved campaign can never carry it (sms_campaigns_no_browse).
  if not public._sms_purpose_allows(p_purpose, v_type) and p_segment -> 'browse' is distinct from 'true'::jsonb then
    raise exception 'This type of message cannot be sent to this group of customers.' using errcode = '22023';
  end if;
  return query
  with base as (
    select c.id as cid, null::uuid as kid, null::uuid as aid, c.full_name as nm, c.phone as raw, null::text as adate, null::text as atime
      from public.clients c
     where c.business_id = p_business and c.merged_into_client_id is null
       and case v_type
         when 'all' then true
         when 'group' then exists (select 1 from public.client_group_members m join public.client_groups g on g.id = m.group_id
                                    where g.id = (p_segment ->> 'group_id')::uuid and g.business_id = p_business and m.client_id = c.id)
         when 'selected' then coalesce(p_segment -> 'client_ids', '[]'::jsonb) ? c.id::text
         when 'refill_due' then exists (select 1 from public.client_refill_dates r where r.business_id = p_business and r.client_id = c.id
                                          and r.due_on between v_today and v_today + v_days)
         when 'outstanding_balance' then exists (select 1 from public.debts d where d.business_id = p_business and d.client_id = c.id
                                          and d.direction = 'owes_us' and coalesce(d.status, '') <> 'paid' and coalesce(d.balance, 0) > 0)
         when 'inactive' then coalesce(greatest(
                (select max(s.created_at) from public.sales s where s.business_id = p_business and s.client_id = c.id and s.deleted_at is null and coalesce(s.is_on_hold, false) = false),
                (select max(a.completed_at)::timestamp from public.appointments a where a.business_id = p_business and a.client_id = c.id)), c.created_at) < v_today - v_days
         else false end
    union all
    select null, k.id, null, k.full_name, k.phone_raw, null, null
      from public.sms_contacts k
     where k.business_id = p_business and k.removed_at is null
       and (v_type = 'imported' and (nullif(p_segment ->> 'import_id', '') is null or k.import_id = (p_segment ->> 'import_id')::uuid)
            or v_type = 'selected' and coalesce(p_segment -> 'contact_ids', '[]'::jsonb) ? k.id::text)
    union all
    select a.client_id, null, a.id, coalesce(c.full_name, a.client_name), coalesce(nullif(btrim(a.phone), ''), c.phone), a.date, a.time
      from public.appointments a left join public.clients c on c.id = a.client_id and c.business_id = p_business
     where a.business_id = p_business and a.date ~ '^\d{4}-\d{2}-\d{2}$' and a.cancelled_at is null
       and case v_type
         when 'upcoming_appointments' then a.status in ('pending', 'confirmed') and a.date between v_today::text and (v_today + v_days)::text
         -- Marked missed, or confirmed and in the past without ever being completed or cancelled.
         when 'missed_appointments' then a.date < v_today::text and a.date >= (v_today - v_days)::text
                                     and (a.missed_at is not null or a.status in ('missed', 'no_show') or a.status = 'confirmed')
         else false end
  ), norm as (
    select b.*, public.sms_normalize_phone(b.raw) as e164 from base b
     where not (coalesce(p_segment -> 'exclude_ids', '[]'::jsonb) ? coalesce(b.cid, b.kid, b.aid)::text)
  ), ranked as (
    select n.*, case when n.e164 is not null then row_number() over (partition by n.e164 order by n.adate, n.atime, (n.cid is null), n.nm, n.cid, n.kid, n.aid) end as rn from norm n
  )
  select r.cid, r.kid, r.aid, r.nm, r.raw, r.e164, r.adate, r.atime,
         case when nullif(btrim(coalesce(r.raw, '')), '') is null then 'missing_phone'
              when r.e164 is null then 'invalid_phone'
              when r.rn > 1 then 'duplicate'
              else public._sms_eligibility(p_business, r.e164, r.cid, p_purpose) end
    from ranked r;
end $$;

create or replace function public._sms_require_segment(p_business uuid, p_segment jsonb, p_purpose text) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_purpose = 'health' or p_segment ->> 'type' = 'refill_due' then perform public._sms_require(p_business, 'canSendHealthSms'); end if;
  if p_segment ->> 'type' = 'outstanding_balance' and not (public.is_business_owner(p_business) or public.hr_role_flag(p_business, 'canViewFinance')) then
    raise exception 'Your role does not allow customer balances.' using errcode = '42501';
  end if;
end $$;

create or replace function public.sms_audience_preview(p_business uuid, p_segment jsonb, p_purpose text, p_search text default null, p_limit integer default 50, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb; q text := lower(btrim(coalesce(p_search, '')));
begin
  if not (public.sms_can(p_business, 'canSendSms') or public.sms_can(p_business, 'canManageSmsContacts')) then perform public._sms_require(p_business, 'canSendSms'); end if;
  perform public._sms_require_segment(p_business, p_segment, p_purpose);
  with a as materialized (select * from public._sms_audience(p_business, p_segment, p_purpose)),
  f as (select * from a where q = '' or lower(a.full_name) like '%' || replace(replace(q, '\', ''), '%', '') || '%'
                           or (regexp_replace(q, '[^0-9]', '', 'g') <> '' and regexp_replace(coalesce(a.phone_raw, '') || ' ' || coalesce(a.phone, ''), '[^0-9 ]', '', 'g') like '%' || regexp_replace(q, '[^0-9]', '', 'g') || '%'))
  select jsonb_build_object(
    'counts', (select jsonb_build_object('matched', count(*), 'eligible', count(*) filter (where status = 'eligible'),
       'duplicate', count(*) filter (where status = 'duplicate'), 'missing_phone', count(*) filter (where status = 'missing_phone'),
       'invalid_phone', count(*) filter (where status = 'invalid_phone'), 'suppressed', count(*) filter (where status = 'suppressed'),
       'no_consent', count(*) filter (where status = 'no_consent')) from a),
    'found', (select count(*) from f),
    'rows', coalesce((select jsonb_agg(to_jsonb(p)) from (select client_id, contact_id, appointment_id, full_name, phone_raw, phone, appointment_date, appointment_time, status
                        from f order by full_name, phone_raw, client_id, contact_id, appointment_id limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) p), '[]'::jsonb)) into v;
  return v;
end $$;

-- 10. Consent, suppression, groups, refill dates ------------------------------------------------------------------------------
create or replace function public.sms_record_consent(p_business uuid, p_client_ids uuid[], p_contact_ids uuid[], p_purpose text, p_status text, p_method text, p_source text, p_obtained_on date default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n integer; v_ver text;
begin
  perform public._sms_require(p_business, 'canManageSmsContacts');
  if p_purpose = 'health' then perform public._sms_require(p_business, 'canSendHealthSms'); end if;
  if p_method not in ('written_form', 'in_person', 'phone_call', 'online_form', 'staff_request') then raise exception 'Say how the customer told you.' using errcode = '22023'; end if;
  if coalesce(p_obtained_on, current_date) > current_date + 1 then raise exception 'The consent date cannot be in the future.' using errcode = '22023'; end if;
  select consent_version::text into v_ver from public.sms_business_settings where business_id = p_business;
  insert into public.sms_consents (business_id, phone, client_id, purpose, status, method, source, wording_version, obtained_on, recorded_by_id, recorded_by)
  select p_business, t.phone, min(t.cid::text)::uuid, p_purpose, p_status, p_method, btrim(p_source), coalesce(v_ver, '1'), coalesce(p_obtained_on, current_date), auth.uid(), public._sms_actor(p_business)
    from (select public.sms_normalize_phone(c.phone) as phone, c.id as cid from public.clients c where c.business_id = p_business and c.id = any (coalesce(p_client_ids, '{}'))
          union all select k.phone, null from public.sms_contacts k where k.business_id = p_business and k.id = any (coalesce(p_contact_ids, '{}'))) t
   where t.phone is not null group by t.phone;
  get diagnostics v_n = row_count;
  return jsonb_build_object('recorded', v_n);
end $$;

create or replace function public.sms_suppress(p_business uuid, p_phone text, p_scope text, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_phone text := public.sms_normalize_phone(p_phone);
begin
  perform public._sms_require(p_business, 'canManageSmsContacts');
  if v_phone is null then raise exception 'Enter a valid Nigerian mobile number.' using errcode = '22023'; end if;
  insert into public.sms_suppressions (business_id, phone, scope, source, reason, created_by)
  values (p_business, v_phone, p_scope, 'staff', nullif(btrim(p_reason), ''), public._sms_actor(p_business)) on conflict do nothing;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.sms_lift_suppression(p_business uuid, p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require(p_business, 'canManageSmsContacts');
  if length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Say how the customer asked to receive messages again (at least 10 characters).' using errcode = '22023'; end if;
  update public.sms_suppressions set lifted_at = now(), lifted_by = public._sms_actor(p_business), lift_reason = btrim(p_reason)
   where id = p_id and business_id = p_business and lifted_at is null;
  if not found then raise exception 'That entry was not found.' using errcode = 'P0002'; end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.sms_contacts_overview(p_business uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require(p_business, 'canViewSms');
  return jsonb_build_object(
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'members', (select count(*) from public.client_group_members m where m.group_id = g.id)) order by lower(g.name))
                 from public.client_groups g where g.business_id = p_business), '[]'::jsonb),
    'imports', coalesce((select jsonb_agg(to_jsonb(i) order by i.created_at desc) from (select id, file_name, source_declaration, rows_received, rows_added, rows_updated, rows_existing_customer, rows_duplicate, rows_invalid, consents_recorded, imported_by, created_at
                 from public.sms_contact_imports where business_id = p_business order by created_at desc limit 50) i), '[]'::jsonb),
    'suppressions', case when public.sms_can(p_business, 'canManageSmsContacts') then coalesce((select jsonb_agg(to_jsonb(s)) from (select id, phone, scope, source, reason, created_by, created_at
                 from public.sms_suppressions where business_id = p_business and lifted_at is null order by created_at desc limit 200) s), '[]'::jsonb) else '[]'::jsonb end);
end $$;

create or replace function public.sms_save_group(p_business uuid, p_id uuid, p_name text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v uuid;
begin
  perform public._sms_require(p_business, 'canManageSmsContacts');
  if p_id is null then insert into public.client_groups (business_id, name) values (p_business, btrim(p_name)) returning id into v;
  else update public.client_groups set name = btrim(p_name) where id = p_id and business_id = p_business returning id into v; end if;
  if v is null then raise exception 'That group was not found.' using errcode = 'P0002'; end if;
  return v;
exception when unique_violation then raise exception 'A group with that name already exists.' using errcode = '23505';
end $$;

create or replace function public.sms_delete_group(p_business uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require(p_business, 'canManageSmsContacts');
  delete from public.client_groups where id = p_id and business_id = p_business;
end $$;

create or replace function public.sms_set_group_members(p_business uuid, p_group uuid, p_client_ids uuid[], p_add boolean) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  perform public._sms_require(p_business, 'canManageSmsContacts');
  if not exists (select 1 from public.client_groups where id = p_group and business_id = p_business) then raise exception 'That group was not found.' using errcode = 'P0002'; end if;
  if p_add then
    insert into public.client_group_members (group_id, client_id) select p_group, c.id from public.clients c where c.business_id = p_business and c.id = any (p_client_ids) on conflict do nothing;
  else delete from public.client_group_members where group_id = p_group and client_id = any (p_client_ids); end if;
  get diagnostics n = row_count; return n;
end $$;

create or replace function public.sms_set_refill_date(p_business uuid, p_client_ids uuid[], p_due date) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  perform public._sms_require(p_business, 'canSendHealthSms');
  if p_due is null then delete from public.client_refill_dates where business_id = p_business and client_id = any (p_client_ids);
  else
    insert into public.client_refill_dates (business_id, client_id, due_on, recorded_by)
    select p_business, c.id, p_due, public._sms_actor(p_business) from public.clients c where c.business_id = p_business and c.id = any (p_client_ids)
    on conflict (business_id, client_id) do update set due_on = excluded.due_on, recorded_by = excluded.recorded_by, updated_at = now();
  end if;
  get diagnostics n = row_count; return n;
end $$;

-- rows: [{ name, phone, marketing_consent }]. The database decides what is valid, a duplicate or already a customer.
create or replace function public.sms_import_contacts(p_business uuid, p_import_id uuid, p_file_name text, p_source text, p_consent_method text, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor text; r record; v_i integer; v_u integer := 0; v_c integer := 0; v_ex integer := 0; v_dup integer := 0; v_bad integer := 0; v_add integer := 0; v_new boolean;
begin
  perform public._sms_require(p_business, 'canManageSmsContacts');
  if exists (select 1 from public.sms_contact_imports where id = p_import_id) then
    return (select to_jsonb(i) from public.sms_contact_imports i where i.id = p_import_id and i.business_id = p_business);
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 5000 then raise exception 'Import between 1 and 5,000 rows at a time.' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_source, ''))) < 10 then raise exception 'Say where these contacts came from (at least 10 characters).' using errcode = '22023'; end if;
  if p_consent_method is not null and p_consent_method not in ('written_form', 'in_person', 'phone_call', 'online_form') then raise exception 'Say how consent was collected.' using errcode = '22023'; end if;
  v_i := jsonb_array_length(p_rows); v_actor := public._sms_actor(p_business);
  insert into public.sms_contact_imports (id, business_id, file_name, source_declaration, consent_method, rows_received, imported_by_id, imported_by)
  values (p_import_id, p_business, left(coalesce(p_file_name, 'file'), 200), btrim(p_source), p_consent_method, v_i, auth.uid(), v_actor);
  for r in select x.*, public.sms_normalize_phone(x.phone) as e164, row_number() over (partition by public.sms_normalize_phone(x.phone) order by x.ord) as rn
             from (select e.ord, left(btrim(coalesce(e.v ->> 'name', '')), 120) as name, e.v ->> 'phone' as phone, coalesce((e.v ->> 'marketing_consent')::boolean, false) as consent
                     from jsonb_array_elements(p_rows) with ordinality as e(v, ord)) x order by x.ord loop
    if r.e164 is null or r.name = '' then v_bad := v_bad + 1; continue; end if;
    if r.rn > 1 then v_dup := v_dup + 1; continue; end if;
    if exists (select 1 from public.clients c where c.business_id = p_business and c.merged_into_client_id is null and public.sms_normalize_phone(c.phone) = r.e164) then
      v_ex := v_ex + 1; -- already a customer: their record is not touched and no second contact is made
    else
      insert into public.sms_contacts (business_id, import_id, full_name, phone_raw, phone) values (p_business, p_import_id, r.name, r.phone, r.e164)
      on conflict (business_id, phone) do update set removed_at = null where sms_contacts.removed_at is not null
      returning (xmax = 0) into v_new;
      if v_new is null then v_dup := v_dup + 1; elsif v_new then v_add := v_add + 1; else v_u := v_u + 1; end if;
      v_new := null;
    end if;
    -- Consent only where the row says yes AND the importer declared how it was collected. Never over a later withdrawal.
    if r.consent and p_consent_method is not null
       and not exists (select 1 from public.sms_consents c where c.business_id = p_business and c.phone = r.e164 and c.purpose = 'marketing') then
      insert into public.sms_consents (business_id, phone, purpose, status, method, source, import_id, recorded_by_id, recorded_by, wording_version)
      values (p_business, r.e164, 'marketing', 'granted', 'import_evidence', left(p_consent_method || ': ' || btrim(p_source), 300), p_import_id, auth.uid(), v_actor, 'import');
      v_c := v_c + 1;
    end if;
  end loop;
  update public.sms_contact_imports set rows_added = v_add, rows_updated = v_u, rows_existing_customer = v_ex, rows_duplicate = v_dup, rows_invalid = v_bad, consents_recorded = v_c where id = p_import_id;
  return (select to_jsonb(i) from public.sms_contact_imports i where i.id = p_import_id);
end $$;

create or replace function public.sms_remove_contacts(p_business uuid, p_ids uuid[]) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  perform public._sms_require(p_business, 'canManageSmsContacts');
  update public.sms_contacts set removed_at = now() where business_id = p_business and id = any (p_ids) and removed_at is null;
  get diagnostics n = row_count; return n;
end $$;

-- Opt-out page: a token shows the business name and a masked number, nothing else.
create or replace function public.sms_opt_out(p_token text, p_scope text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare l public.sms_opt_out_links%rowtype;
begin
  select * into l from public.sms_opt_out_links where token = p_token;
  if not found then return jsonb_build_object('found', false); end if;
  if p_scope is not null then
    if p_scope not in ('all', 'marketing') then raise exception 'Unknown choice' using errcode = '22023'; end if;
    insert into public.sms_suppressions (business_id, phone, scope, source, reason, created_by) values (l.business_id, l.phone, p_scope, 'opt_out_link', 'Customer opted out', 'Customer') on conflict do nothing;
    insert into public.sms_consents (business_id, phone, purpose, status, method, source, recorded_by)
    select l.business_id, l.phone, p, 'withdrawn', 'opt_out_link', 'Opt-out page', 'Customer'
      from unnest(case when p_scope = 'all' then array['marketing', 'service', 'billing', 'health'] else array['marketing'] end) p
     where coalesce((select c.status from public.sms_consents c where c.business_id = l.business_id and c.phone = l.phone and c.purpose = p order by c.id desc limit 1), 'none') <> 'withdrawn';
    update public.sms_opt_out_links set used_at = now() where token = p_token;
  end if;
  return jsonb_build_object('found', true, 'business', (select name from public.businesses where id = l.business_id), 'phone', public._sms_mask_phone(l.phone),
    'opted_out', coalesce((select jsonb_agg(s.scope) from public.sms_suppressions s where s.business_id = l.business_id and s.phone = l.phone and s.lifted_at is null), '[]'::jsonb));
end $$;

create or replace function public.sms_get_settings(p_business uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require(p_business, 'canViewSms');
  return coalesce((select to_jsonb(s) - 'business_id' from public.sms_business_settings s where s.business_id = p_business),
    jsonb_build_object('opt_out_method', 'link', 'opt_out_contact', null, 'consent_wording', null, 'consent_version', 1));
end $$;

create or replace function public.sms_save_settings(p_business uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require(p_business, 'canSendSms');
  insert into public.sms_business_settings as s (business_id, opt_out_method, opt_out_contact, consent_wording)
  values (p_business, coalesce(p ->> 'opt_out_method', 'link'), nullif(btrim(p ->> 'opt_out_contact'), ''), nullif(btrim(p ->> 'consent_wording'), ''))
  on conflict (business_id) do update set opt_out_method = excluded.opt_out_method, opt_out_contact = excluded.opt_out_contact, consent_wording = excluded.consent_wording,
    consent_version = s.consent_version + case when s.consent_wording is distinct from excluded.consent_wording then 1 else 0 end, updated_at = now();
  return public.sms_get_settings(p_business);
exception when check_violation then raise exception 'Enter the phone number customers can call or message to opt out.' using errcode = '22023';
end $$;

-- 11. Sender IDs (business side) -------------------------------------------------------------------------------------------
create or replace function public.sms_sender_list(p_business uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require(p_business, 'canViewSms');
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'sender', s.sender, 'route', s.route, 'status', case when s.status = 'approved' and s.expires_at <= now() then 'expired' else s.status end,
      'networks', s.networks, 'use_case', s.use_case, 'admin_note', s.admin_note, 'approved_at', s.approved_at, 'expires_at', s.expires_at, 'registration_cost_kobo', s.registration_cost_kobo,
      'shared', s.business_id is null, 'usable', s.status = 'approved' and (s.expires_at is null or s.expires_at > now()) and s.provider_key = (select default_provider from public.sms_platform_settings),
      'created_at', s.created_at) order by s.created_at desc)
    from public.sms_sender_ids s where s.business_id = p_business or (s.business_id is null and s.status = 'approved')), '[]'::jsonb);
end $$;

create or replace function public.sms_request_sender(p_business uuid, p_sender text, p_route text, p_use_case text, p_submit boolean) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v uuid;
begin
  perform public._sms_require(p_business, 'canSendSms');
  if length(btrim(coalesce(p_use_case, ''))) < 10 then raise exception 'Describe what you will send with this name (at least 10 characters).' using errcode = '22023'; end if;
  insert into public.sms_sender_ids (business_id, sender, route, status, use_case, requested_by)
  values (p_business, btrim(p_sender), p_route, case when p_submit then 'submitted' else 'draft' end, btrim(p_use_case), public._sms_actor(p_business)) returning id into v;
  return v;
exception
  when unique_violation then raise exception 'You already have a request for this name.' using errcode = '23505';
  when check_violation then raise exception 'Use 3 to 11 letters and numbers, with at least one letter.' using errcode = '22023';
end $$;

create or replace function public.sms_submit_sender(p_business uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require(p_business, 'canSendSms');
  update public.sms_sender_ids set status = 'submitted', updated_at = now() where id = p_id and business_id = p_business and status = 'draft';
  if not found then raise exception 'Only a draft can be submitted.' using errcode = '55000'; end if;
end $$;

-- 12. Lock down --------------------------------------------------------------------------------------------------------------
create or replace function public._sms_lock_down() returns void
language plpgsql set search_path = public, pg_temp as $$
declare r record;
begin
  for r in select c.oid::regclass as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
             and (c.relname like 'sms\_%' or c.relname in ('client_groups', 'client_group_members', 'client_refill_dates')) loop
    execute format('alter table %s enable row level security', r.t);
    execute format('revoke all on table %s from public, anon, authenticated', r.t);
    execute format('grant select, insert, update, delete on table %s to service_role', r.t);
  end loop;
  -- Internal functions (_sms_*): nobody but the owner. sms_* are granted one by one by each migration.
  for r in select p.oid::regprocedure as f from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like '\_sms\_%' or p.proname = '_settle_sms_recharge') loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.f);
  end loop;
end $$;
select public._sms_lock_down();

do $grants$
declare f text;
begin
  foreach f in array array['sms_can(uuid, text)', 'sms_audience_preview(uuid, jsonb, text, text, integer, integer)', 'sms_record_consent(uuid, uuid[], uuid[], text, text, text, text, date)',
    'sms_suppress(uuid, text, text, text)', 'sms_lift_suppression(uuid, uuid, text)', 'sms_contacts_overview(uuid)', 'sms_save_group(uuid, uuid, text)', 'sms_delete_group(uuid, uuid)',
    'sms_set_group_members(uuid, uuid, uuid[], boolean)', 'sms_set_refill_date(uuid, uuid[], date)', 'sms_import_contacts(uuid, uuid, text, text, text, jsonb)',
    'sms_remove_contacts(uuid, uuid[])', 'sms_get_settings(uuid)', 'sms_save_settings(uuid, jsonb)', 'sms_sender_list(uuid)', 'sms_request_sender(uuid, text, text, text, boolean)', 'sms_submit_sender(uuid, uuid)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated, service_role';
  end loop;
  revoke all on function public.sms_opt_out(text, text) from public, anon, authenticated;
  grant execute on function public.sms_opt_out(text, text) to service_role;
  revoke all on function public.sms_normalize_phone(text), public.sms_network(text) from public, anon;
  grant execute on function public.sms_normalize_phone(text), public.sms_network(text) to authenticated, service_role;
end $grants$;
