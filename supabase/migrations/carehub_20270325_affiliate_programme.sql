-- carehub_20270325_affiliate_programme
--
-- Status: NOT APPLIED. Written against the live schema read on 2026-12-16 (renew_business_plan as in
-- carehub_20261218_subscription_billing, verified identical live; agents 2 rows, commissions 0 rows, plan_payments 1 row).
--
-- The influencer / affiliate marketing programme, separate from the territory referral-agent programme
-- (docs/architecture/Affiliate-Marketing-and-Commission-System.md §1 explains why the legacy `commissions` table is not
-- reused). What this adds:
--   1. affiliate_programme_settings (one row): default rate 30%, attribution window and model, commission duration,
--      eligible payment methods, payout rules, click-fraud threshold.
--   2. affiliates, affiliate_referral_codes, affiliate_clicks, affiliate_referrals (attribution, one per business),
--      affiliate_commissions (ledger, rate snapshot, idempotent per plan payment), affiliate_payouts,
--      affiliate_rate_history and affiliate_events (append-only audit).
--   3. affiliate_track_click / affiliate_attribute_registration (service role, called by the CareHub API).
--   4. _record_affiliate_commission, called by renew_business_plan in the same transaction as the plan payment, so every
--      payment door (Paystack redirect, webhook, wallet, manual bank transfer) uses one formula and one guard.
--   5. The applicant / affiliate functions and the platform-admin functions.
--
-- Security implications
--   * No role (anon, authenticated, service_role) may write any affiliate table directly; definer functions are the only
--     writers. Every admin function refuses (42501) a caller who is not a platform admin, before reading anything, and
--     refuses to act on the caller's own affiliate record.
--   * Affiliates read only their own rows (RLS on user_id = auth.uid()); clicks, attribution review data, settings and
--     events are platform-admin only. Referred businesses are shown to an affiliate through affiliate_my_dashboard as
--     name, type, state and dates only.
--   * Money is numeric, rounded to kobo; rates are snapshotted per commission; identity and amount columns are
--     immutable by trigger; payouts can be paid once and need a unique payment reference.
--
-- Rollback (before any affiliate money exists): restore renew_business_plan from carehub_20261218_subscription_billing,
-- then drop the functions and tables created here. After money exists, export the ledger first.

do $$
begin
  if to_regprocedure('public.renew_business_plan(uuid,integer,integer,text)') is null then
    raise exception 'public.renew_business_plan is missing';
  end if;
  if to_regprocedure('public._record_referral_commission(uuid)') is null then
    raise exception 'apply carefind_20261007_commission_engine first';
  end if;
  if to_regprocedure('public.financial_no_truncate()') is null then
    raise exception 'apply carefind_20261003_payment_intents_foundation first';
  end if;
end $$;

-- ── 1. Settings ────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.affiliate_programme_settings (
  id boolean primary key default true check (id),
  default_rate_percent numeric(5,2) not null default 30.00 check (default_rate_percent >= 0 and default_rate_percent <= 100),
  attribution_window_days integer not null default 30 check (attribution_window_days between 1 and 365),
  attribution_model text not null default 'first_click' check (attribution_model in ('first_click', 'last_click')),
  -- months after registration during which plan payments earn commission; 0 = no limit
  commission_duration_months integer not null default 12 check (commission_duration_months between 0 and 120),
  eligible_payment_methods text[] not null default array['paystack', 'wallet', 'manual']
    check (eligible_payment_methods <@ array['paystack', 'wallet', 'manual']::text[]),
  min_payout_amount numeric(14,2) not null default 5000 check (min_payout_amount >= 0),
  payout_schedule text not null default 'monthly' check (payout_schedule in ('weekly', 'biweekly', 'monthly', 'manual')),
  require_dual_payout_approval boolean not null default false,
  suspicious_clicks_per_hour integer not null default 30 check (suspicious_clicks_per_hour between 1 and 10000),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.affiliate_programme_settings (id) values (true) on conflict (id) do nothing;

-- ── 2. Affiliates ──────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.affiliates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique,
  full_name text not null check (length(btrim(full_name)) between 2 and 120),
  email text not null check (email = lower(btrim(email)) and length(email) between 3 and 254),
  phone text check (phone is null or length(phone) <= 40),
  country text check (country is null or length(country) <= 80),
  promotional_channels text[] not null default '{}'
    check (promotional_channels <@ array['youtube', 'instagram', 'tiktok', 'facebook', 'x', 'linkedin', 'whatsapp',
                                         'telegram', 'blog', 'podcast', 'community', 'events', 'other']::text[]),
  profile_urls text[] not null default '{}' check (cardinality(profile_urls) <= 10),
  audience_description text check (audience_description is null or length(audience_description) <= 1000),
  payout_method text check (payout_method is null or payout_method in ('bank_transfer', 'mobile_money', 'other')),
  payout_details jsonb not null default '{}'::jsonb check (jsonb_typeof(payout_details) = 'object' and length(payout_details::text) <= 2000),
  payout_details_verified_at timestamptz,
  payout_details_verified_by uuid,
  status text not null default 'pending' check (status in ('pending', 'active', 'suspended', 'deactivated', 'rejected')),
  status_reason text,
  commission_rate_override numeric(5,2) check (commission_rate_override is null or (commission_rate_override >= 0 and commission_rate_override <= 100)),
  applied_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists affiliates_email_key on public.affiliates (lower(email));
create index if not exists affiliates_status_idx on public.affiliates (status);

create table if not exists public.affiliate_referral_codes (
  id uuid primary key default gen_random_uuid(),
  affiliate_id uuid not null references public.affiliates(id),
  code text not null check (code ~ '^[A-Z0-9]{6,20}$'),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  retired_at timestamptz,
  retired_by uuid,
  retire_reason text
);
create unique index if not exists affiliate_referral_codes_code_key on public.affiliate_referral_codes (upper(code));
create unique index if not exists affiliate_referral_codes_one_active on public.affiliate_referral_codes (affiliate_id) where is_active;

create table if not exists public.affiliate_clicks (
  id uuid primary key default gen_random_uuid(),
  affiliate_id uuid not null references public.affiliates(id),
  code_id uuid not null references public.affiliate_referral_codes(id),
  outcome text not null check (outcome in ('issued', 'kept_existing')),
  token_hash text unique,
  expires_at timestamptz,
  ip_hash text check (ip_hash is null or length(ip_hash) <= 128),
  ua_hash text check (ua_hash is null or length(ua_hash) <= 128),
  landing_path text check (landing_path is null or length(landing_path) <= 300),
  referrer_host text check (referrer_host is null or length(referrer_host) <= 255),
  suspicious boolean not null default false,
  converted_business_id uuid,
  created_at timestamptz not null default now(),
  check ((outcome = 'issued') = (token_hash is not null))
);
create index if not exists affiliate_clicks_affiliate_created_idx on public.affiliate_clicks (affiliate_id, created_at desc);
create index if not exists affiliate_clicks_ip_idx on public.affiliate_clicks (affiliate_id, ip_hash, created_at desc);

create table if not exists public.affiliate_referrals (
  id uuid primary key default gen_random_uuid(),
  affiliate_id uuid not null references public.affiliates(id),
  business_id uuid not null unique references public.businesses(id),
  code_id uuid references public.affiliate_referral_codes(id),
  click_id uuid references public.affiliate_clicks(id),
  source text not null check (source in ('link', 'code_entry')),
  attributed_at timestamptz not null default now(),
  eligible_until timestamptz,
  fraud_flags text[] not null default '{}',
  review_status text not null default 'clear' check (review_status in ('clear', 'flagged', 'rejected')),
  review_note text,
  reviewed_by uuid,
  reviewed_at timestamptz
);
create index if not exists affiliate_referrals_affiliate_idx on public.affiliate_referrals (affiliate_id, attributed_at desc);

create table if not exists public.affiliate_payouts (
  id uuid primary key default gen_random_uuid(),
  affiliate_id uuid not null references public.affiliates(id),
  amount numeric(14,2) not null check (amount > 0),
  status text not null default 'pending_approval' check (status in ('pending_approval', 'approved', 'paid', 'cancelled')),
  note text,
  created_by uuid,
  created_at timestamptz not null default now(),
  approved_by uuid,
  approved_at timestamptz,
  paid_by uuid,
  paid_at timestamptz,
  paid_on date,
  payment_method text check (payment_method is null or payment_method in ('bank_transfer', 'mobile_money', 'other')),
  payment_reference text check (payment_reference is null or length(btrim(payment_reference)) between 3 and 100),
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancel_reason text,
  check (status <> 'paid' or (payment_reference is not null and paid_at is not null and payment_method is not null))
);
create unique index if not exists affiliate_payouts_reference_key on public.affiliate_payouts (upper(btrim(payment_reference))) where payment_reference is not null;
create index if not exists affiliate_payouts_affiliate_idx on public.affiliate_payouts (affiliate_id, created_at desc);

create table if not exists public.affiliate_commissions (
  id uuid primary key default gen_random_uuid(),
  affiliate_id uuid not null references public.affiliates(id),
  referral_id uuid not null references public.affiliate_referrals(id),
  business_id uuid not null references public.businesses(id),
  entry_type text not null check (entry_type in ('commission', 'clawback')),
  source_payment_id uuid not null references public.plan_payments(id),
  payment_reference text not null,
  payment_method text not null,
  base_amount numeric(14,2) not null check (base_amount > 0),
  rate_percent numeric(5,2) not null check (rate_percent > 0 and rate_percent <= 100),
  amount numeric(14,2) not null,
  status text not null check (status in ('pending', 'approved', 'paid', 'rejected', 'reversed')),
  status_reason text,
  reverses_commission_id uuid unique references public.affiliate_commissions(id),
  payout_id uuid references public.affiliate_payouts(id),
  created_at timestamptz not null default clock_timestamp(),
  approved_at timestamptz,
  approved_by uuid,
  rejected_at timestamptz,
  rejected_by uuid,
  reversed_at timestamptz,
  paid_at timestamptz,
  check (
    (entry_type = 'commission' and reverses_commission_id is null and amount = round(base_amount * rate_percent / 100, 2) and amount > 0
       and status in ('pending', 'approved', 'paid', 'rejected', 'reversed'))
    or
    (entry_type = 'clawback' and reverses_commission_id is not null and amount < 0 and status in ('approved', 'paid', 'rejected'))
  ),
  check (status <> 'paid' or payout_id is not null)
);
create unique index if not exists affiliate_commissions_one_per_payment on public.affiliate_commissions (source_payment_id) where entry_type = 'commission';
create index if not exists affiliate_commissions_affiliate_idx on public.affiliate_commissions (affiliate_id, status, created_at desc);
create index if not exists affiliate_commissions_payout_idx on public.affiliate_commissions (payout_id);
create index if not exists affiliate_commissions_reference_idx on public.affiliate_commissions (payment_reference);

create table if not exists public.affiliate_rate_history (
  id uuid primary key default gen_random_uuid(),
  affiliate_id uuid references public.affiliates(id),   -- null = the global default
  previous_rate numeric(5,2),
  new_rate numeric(5,2),
  effective_at timestamptz not null default now(),
  changed_by uuid,
  changed_by_email text,
  reason text not null check (length(btrim(reason)) between 3 and 500),
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists affiliate_rate_history_affiliate_idx on public.affiliate_rate_history (affiliate_id, created_at desc);

create table if not exists public.affiliate_events (
  id bigserial primary key,
  affiliate_id uuid,
  actor_user_id uuid,
  actor_role text not null check (actor_role in ('affiliate', 'admin', 'system', 'public')),
  action text not null,
  target_type text,
  target_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists affiliate_events_affiliate_idx on public.affiliate_events (affiliate_id, created_at desc);

-- ── 3. Guards: append-only history, immutable money, one programme per business ────────────────────────────────────
create or replace function public.affiliate_append_only()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = '42501';
end $$;

drop trigger if exists affiliate_events_append_only on public.affiliate_events;
create trigger affiliate_events_append_only before update or delete on public.affiliate_events
  for each row execute function public.affiliate_append_only();
drop trigger if exists affiliate_rate_history_append_only on public.affiliate_rate_history;
create trigger affiliate_rate_history_append_only before update or delete on public.affiliate_rate_history
  for each row execute function public.affiliate_append_only();

create or replace function public.affiliate_commissions_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare
  allowed text[];
begin
  if tg_op = 'DELETE' then
    raise exception 'affiliate commissions are never deleted' using errcode = '42501';
  end if;
  if new.id is distinct from old.id or new.affiliate_id is distinct from old.affiliate_id
     or new.referral_id is distinct from old.referral_id or new.business_id is distinct from old.business_id
     or new.entry_type is distinct from old.entry_type or new.source_payment_id is distinct from old.source_payment_id
     or new.payment_reference is distinct from old.payment_reference or new.payment_method is distinct from old.payment_method
     or new.base_amount is distinct from old.base_amount or new.rate_percent is distinct from old.rate_percent
     or new.amount is distinct from old.amount or new.reverses_commission_id is distinct from old.reverses_commission_id
     or new.created_at is distinct from old.created_at then
    raise exception 'an affiliate commission''s identity and amounts are immutable' using errcode = '23514';
  end if;
  allowed := case old.entry_type
    when 'commission' then array['pending>approved', 'pending>rejected', 'pending>reversed', 'approved>reversed', 'approved>paid']
    else array['approved>paid', 'approved>rejected'] end;
  if new.status is distinct from old.status and (old.status || '>' || new.status) <> all (allowed) then
    raise exception 'illegal affiliate commission status change % -> %', old.status, new.status using errcode = '23514';
  end if;
  if new.payout_id is distinct from old.payout_id then
    -- joining a payout: only an approved entry that is in none; leaving: only before it is paid
    if not ((old.payout_id is null and old.status = 'approved' and new.status = 'approved')
            or (new.payout_id is null and old.status = 'approved' and new.status in ('approved', 'reversed', 'rejected'))) then
      raise exception 'an affiliate commission can join one unpaid payout, and leave it only before payment' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists affiliate_commissions_guard on public.affiliate_commissions;
create trigger affiliate_commissions_guard before update or delete on public.affiliate_commissions
  for each row execute function public.affiliate_commissions_guard();
drop trigger if exists affiliate_commissions_no_truncate on public.affiliate_commissions;
create trigger affiliate_commissions_no_truncate before truncate on public.affiliate_commissions
  for each statement execute function public.financial_no_truncate();
drop trigger if exists affiliate_payouts_no_truncate on public.affiliate_payouts;
create trigger affiliate_payouts_no_truncate before truncate on public.affiliate_payouts
  for each statement execute function public.financial_no_truncate();

create or replace function public.affiliate_payouts_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'affiliate payouts are never deleted (cancel them)' using errcode = '42501';
  end if;
  if new.id is distinct from old.id or new.affiliate_id is distinct from old.affiliate_id or new.created_at is distinct from old.created_at then
    raise exception 'a payout''s identity is immutable' using errcode = '23514';
  end if;
  if old.status in ('paid', 'cancelled') then
    raise exception 'a % payout cannot change', old.status using errcode = '23514';
  end if;
  if new.status is distinct from old.status
     and (old.status || '>' || new.status) <> all (array['pending_approval>approved', 'pending_approval>cancelled', 'approved>paid', 'approved>cancelled']) then
    raise exception 'illegal payout status change % -> %', old.status, new.status using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists affiliate_payouts_guard on public.affiliate_payouts;
create trigger affiliate_payouts_guard before update or delete on public.affiliate_payouts
  for each row execute function public.affiliate_payouts_guard();

-- A business attributed to a legacy referral agent is never also an affiliate referral (one programme per business).
create or replace function public.affiliate_referrals_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'affiliate attributions are never deleted (reject them instead)' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if exists (select 1 from public.businesses b where b.id = new.business_id and b.referring_agent_id is not null) then
      raise exception 'this business is attributed to a referral agent' using errcode = '23514';
    end if;
  elsif new.affiliate_id is distinct from old.affiliate_id or new.business_id is distinct from old.business_id
        or new.attributed_at is distinct from old.attributed_at or new.source is distinct from old.source
        or new.click_id is distinct from old.click_id or new.code_id is distinct from old.code_id then
    raise exception 'an attribution''s affiliate, business and source are immutable' using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists affiliate_referrals_guard on public.affiliate_referrals;
create trigger affiliate_referrals_guard before insert or update or delete on public.affiliate_referrals
  for each row execute function public.affiliate_referrals_guard();

-- ── 4. Helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public._affiliate_settings()
returns public.affiliate_programme_settings
language sql stable security definer set search_path = public, pg_temp as $$
  select * from public.affiliate_programme_settings where id
$$;

create or replace function public._affiliate_log(p_affiliate_id uuid, p_actor_role text, p_action text,
                                                 p_target_type text, p_target_id text, p_metadata jsonb)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.affiliate_events (affiliate_id, actor_user_id, actor_role, action, target_type, target_id, metadata)
  values (p_affiliate_id, auth.uid(), p_actor_role, p_action, p_target_type, p_target_id, coalesce(p_metadata, '{}'::jsonb))
$$;

create or replace function public._affiliate_require_admin()
returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.is_platform_admin() then
    raise exception 'Only a platform administrator can do this.' using errcode = '42501';
  end if;
end $$;

-- An administrator never acts on their own affiliate record.
create or replace function public._affiliate_for_admin(p_affiliate_id uuid)
returns public.affiliates
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.affiliates;
begin
  perform public._affiliate_require_admin();
  select * into a from public.affiliates where id = p_affiliate_id for update;
  if not found then raise exception 'Affiliate not found.' using errcode = 'P0002'; end if;
  if a.user_id = auth.uid() or lower(a.email) = lower(auth.email()) then
    raise exception 'You cannot manage your own affiliate account.' using errcode = '42501';
  end if;
  return a;
end $$;

create or replace function public._affiliate_effective_rate(p_affiliate_id uuid)
returns numeric language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(a.commission_rate_override, s.default_rate_percent)
    from public.affiliates a cross join public.affiliate_programme_settings s
   where a.id = p_affiliate_id and s.id
$$;

-- 'AF' + 8 characters, no look-alikes (I, O, 0, 1), never equal to a legacy agent code.
create or replace function public._affiliate_new_code()
returns text language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  b bytea;
  v text;
  i int;
  attempt int := 0;
begin
  loop
    attempt := attempt + 1;
    b := uuid_send(gen_random_uuid());
    v := 'AF';
    -- bytes 0-5 and 9-10 of a v4 uuid are fully random; 32 divides 256, so the choice is uniform
    foreach i in array array[0, 1, 2, 3, 4, 5, 9, 10] loop
      v := v || substr(alphabet, (get_byte(b, i) % 32) + 1, 1);
    end loop;
    exit when not exists (select 1 from public.affiliate_referral_codes where upper(code) = v)
          and not exists (select 1 from public.agents where upper(referral_code) = v);
    if attempt > 20 then raise exception 'could not generate a unique referral code'; end if;
  end loop;
  return v;
end $$;

create or replace function public._affiliate_digits(p text)
returns text language sql immutable as $$
  select nullif(right(regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g'), 10), '')
$$;

-- Validates and normalises the application / profile fields shared by apply and update.
create or replace function public._affiliate_clean_profile(p jsonb)
returns jsonb language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v_urls text[] := '{}';
  v_url text;
  v_channels text[] := '{}';
  v_name text := nullif(btrim(regexp_replace(coalesce(p->>'full_name', ''), '[[:cntrl:]]', ' ', 'g')), '');
begin
  if v_name is null or length(v_name) < 2 or length(v_name) > 120 then
    raise exception 'Enter your full name (2 to 120 characters).';
  end if;
  if jsonb_typeof(coalesce(p->'profile_urls', '[]'::jsonb)) <> 'array' or jsonb_typeof(coalesce(p->'promotional_channels', '[]'::jsonb)) <> 'array' then
    raise exception 'Invalid profile links or channels.';
  end if;
  for v_url in select btrim(x) from jsonb_array_elements_text(coalesce(p->'profile_urls', '[]'::jsonb)) x loop
    continue when v_url = '';
    if v_url !~* '^https?://[^[:space:]<>"]+$' or length(v_url) > 300 then
      raise exception 'Profile links must start with http:// or https:// (%).', left(v_url, 60);
    end if;
    v_urls := v_urls || v_url;
  end loop;
  if cardinality(v_urls) > 10 then raise exception 'Add at most 10 profile links.'; end if;
  select coalesce(array_agg(distinct lower(btrim(x))), '{}') into v_channels
    from jsonb_array_elements_text(coalesce(p->'promotional_channels', '[]'::jsonb)) x where btrim(x) <> '';
  if not v_channels <@ array['youtube', 'instagram', 'tiktok', 'facebook', 'x', 'linkedin', 'whatsapp', 'telegram', 'blog',
                             'podcast', 'community', 'events', 'other']::text[] then
    raise exception 'Unknown promotional channel.';
  end if;
  if cardinality(v_channels) = 0 then raise exception 'Choose at least one promotional channel.'; end if;
  if length(coalesce(p->>'phone', '')) > 40 or length(coalesce(p->>'country', '')) > 80 or length(coalesce(p->>'audience_description', '')) > 1000 then
    raise exception 'A field is too long.';
  end if;
  return jsonb_build_object(
    'full_name', v_name,
    'phone', nullif(btrim(coalesce(p->>'phone', '')), ''),
    'country', nullif(btrim(coalesce(p->>'country', '')), ''),
    'audience_description', nullif(btrim(coalesce(p->>'audience_description', '')), ''),
    'promotional_channels', to_jsonb(v_channels),
    'profile_urls', to_jsonb(v_urls));
end $$;

create or replace function public._jsonb_text_array(p jsonb)
returns text[] language sql immutable as $$
  select coalesce(array_agg(x), '{}') from jsonb_array_elements_text(coalesce(p, '[]'::jsonb)) x
$$;

-- ── 5. Applicant / affiliate functions ─────────────────────────────────────────────────────────────────────────────
create or replace function public.affiliate_apply(p_application jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(btrim(coalesce(auth.email(), '')));
  v jsonb;
  a public.affiliates;
begin
  if v_uid is null or v_email = '' then
    raise exception 'Sign in to apply.' using errcode = '42501';
  end if;
  if not exists (select 1 from auth.users u where u.id = v_uid and u.email_confirmed_at is not null) then
    raise exception 'Confirm your email address before applying.' using errcode = '42501';
  end if;
  if public.is_platform_admin() then
    raise exception 'Platform administrators cannot join the affiliate programme.' using errcode = '42501';
  end if;
  v := public._affiliate_clean_profile(p_application);

  select * into a from public.affiliates where user_id = v_uid for update;
  if found then
    if a.status <> 'rejected' then
      raise exception 'You have already applied (status: %).', a.status;
    end if;
    update public.affiliates
       set status = 'pending', status_reason = null, full_name = v->>'full_name', phone = v->>'phone', country = v->>'country',
           audience_description = v->>'audience_description',
           promotional_channels = public._jsonb_text_array(v->'promotional_channels'),
           profile_urls = public._jsonb_text_array(v->'profile_urls'),
           applied_at = now(), reviewed_at = null, reviewed_by = null, updated_at = now()
     where id = a.id returning * into a;
    perform public._affiliate_log(a.id, 'affiliate', 'application.resubmitted', 'affiliates', a.id::text, '{}'::jsonb);
  else
    insert into public.affiliates (user_id, full_name, email, phone, country, promotional_channels, profile_urls, audience_description)
    values (v_uid, v->>'full_name', v_email, v->>'phone', v->>'country',
            public._jsonb_text_array(v->'promotional_channels'), public._jsonb_text_array(v->'profile_urls'), v->>'audience_description')
    returning * into a;
    perform public._affiliate_log(a.id, 'affiliate', 'application.submitted', 'affiliates', a.id::text,
                                  jsonb_build_object('channels', v->'promotional_channels'));
  end if;
  return jsonb_build_object('id', a.id, 'status', a.status);
end $$;

create or replace function public.affiliate_update_profile(p_profile jsonb)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v jsonb; v_id uuid;
begin
  select id into v_id from public.affiliates where user_id = auth.uid() for update;
  if v_id is null then raise exception 'No affiliate account.' using errcode = '42501'; end if;
  v := public._affiliate_clean_profile(p_profile);
  update public.affiliates
     set full_name = v->>'full_name', phone = v->>'phone', country = v->>'country', audience_description = v->>'audience_description',
         promotional_channels = public._jsonb_text_array(v->'promotional_channels'),
         profile_urls = public._jsonb_text_array(v->'profile_urls'), updated_at = now()
   where id = v_id;
  perform public._affiliate_log(v_id, 'affiliate', 'profile.updated', 'affiliates', v_id::text, '{}'::jsonb);
end $$;

-- Payout details are the affiliate's own; any change clears the administrator's verification.
create or replace function public.affiliate_set_payout_details(p_method text, p_details jsonb)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_clean jsonb := '{}'::jsonb; k text;
begin
  select id into v_id from public.affiliates where user_id = auth.uid() for update;
  if v_id is null then raise exception 'No affiliate account.' using errcode = '42501'; end if;
  if p_method not in ('bank_transfer', 'mobile_money', 'other') then raise exception 'Choose a payout method.'; end if;
  if p_details is null or jsonb_typeof(p_details) <> 'object' then raise exception 'Enter your payout details.'; end if;
  foreach k in array array['bank_name', 'account_name', 'account_number', 'provider', 'phone', 'notes'] loop
    if p_details ? k and length(btrim(p_details->>k)) > 0 then
      if length(p_details->>k) > 200 then raise exception 'A payout field is too long.'; end if;
      v_clean := v_clean || jsonb_build_object(k, btrim(p_details->>k));
    end if;
  end loop;
  if p_method = 'bank_transfer' and not (v_clean ? 'bank_name' and v_clean ? 'account_name' and v_clean ? 'account_number') then
    raise exception 'Bank transfer needs the bank name, account name and account number.';
  end if;
  update public.affiliates
     set payout_method = p_method, payout_details = v_clean, payout_details_verified_at = null, payout_details_verified_by = null, updated_at = now()
   where id = v_id;
  perform public._affiliate_log(v_id, 'affiliate', 'payout_details.updated', 'affiliates', v_id::text, jsonb_build_object('method', p_method));
end $$;

-- Everything the affiliate dashboard shows, for the caller only.
create or replace function public.affiliate_my_dashboard()
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  a public.affiliates;
  s public.affiliate_programme_settings := public._affiliate_settings();
begin
  select * into a from public.affiliates where user_id = auth.uid();
  if not found then return null; end if;
  return jsonb_build_object(
    'affiliate', jsonb_build_object('id', a.id, 'full_name', a.full_name, 'email', a.email, 'phone', a.phone, 'country', a.country,
       'promotional_channels', to_jsonb(a.promotional_channels), 'profile_urls', to_jsonb(a.profile_urls),
       'audience_description', a.audience_description, 'status', a.status, 'status_reason', a.status_reason,
       'applied_at', a.applied_at, 'approved_at', a.approved_at, 'payout_method', a.payout_method, 'payout_details', a.payout_details,
       'payout_details_verified', a.payout_details_verified_at is not null),
    'code', (select c.code from public.affiliate_referral_codes c where c.affiliate_id = a.id and c.is_active),
    'rate_percent', coalesce(a.commission_rate_override, s.default_rate_percent),
    'rate_is_override', a.commission_rate_override is not null,
    'programme', jsonb_build_object('attribution_window_days', s.attribution_window_days, 'commission_duration_months', s.commission_duration_months,
       'min_payout_amount', s.min_payout_amount, 'payout_schedule', s.payout_schedule),
    'stats', jsonb_build_object(
       'clicks', (select count(*) from public.affiliate_clicks k where k.affiliate_id = a.id),
       'registrations', (select count(*) from public.affiliate_referrals r where r.affiliate_id = a.id),
       'businesses_referred', (select count(*) from public.affiliate_referrals r where r.affiliate_id = a.id and r.review_status <> 'rejected'),
       'conversions', (select count(distinct c.business_id) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status <> 'rejected'),
       'eligible_payments', (select count(*) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status not in ('rejected', 'reversed')),
       'eligible_payment_value', (select coalesce(sum(c.base_amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status not in ('rejected', 'reversed')),
       'earned', (select coalesce(sum(c.amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status in ('pending', 'approved', 'paid')),
       'pending', (select coalesce(sum(c.amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status = 'pending'),
       'approved', (select coalesce(sum(c.amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status = 'approved'),
       'paid', (select coalesce(sum(c.amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status = 'paid'),
       'clawback_outstanding', (select coalesce(-sum(c.amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'clawback' and c.status = 'approved')),
    'referrals', coalesce((select jsonb_agg(x order by x.attributed_at desc) from (
       select r.id, r.attributed_at, r.source, b.name as business_name, b.business_type, b.state,
              case when r.review_status = 'rejected' then 'rejected'
                   when r.eligible_until is not null and r.eligible_until < now() then 'expired'
                   else 'active' end as attribution_status,
              r.eligible_until,
              exists (select 1 from public.affiliate_commissions c where c.referral_id = r.id and c.entry_type = 'commission' and c.status <> 'rejected') as converted,
              (select count(*) from public.affiliate_commissions c where c.referral_id = r.id and c.entry_type = 'commission' and c.status not in ('rejected', 'reversed')) as eligible_payments
         from public.affiliate_referrals r join public.businesses b on b.id = r.business_id
        where r.affiliate_id = a.id order by r.attributed_at desc limit 500) x), '[]'::jsonb),
    'commissions', coalesce((select jsonb_agg(x order by x.created_at desc) from (
       select c.id, c.created_at, c.entry_type, b.name as business_name, c.payment_reference, c.payment_method, c.base_amount,
              c.rate_percent, c.amount, c.status, c.status_reason, c.paid_at
         from public.affiliate_commissions c join public.businesses b on b.id = c.business_id
        where c.affiliate_id = a.id order by c.created_at desc limit 500) x), '[]'::jsonb),
    'payouts', coalesce((select jsonb_agg(x order by x.created_at desc) from (
       select p.id, p.amount, p.status, p.created_at, p.paid_at, p.paid_on, p.payment_method, p.payment_reference
         from public.affiliate_payouts p where p.affiliate_id = a.id order by p.created_at desc limit 200) x), '[]'::jsonb));
end $$;

-- ── 6. Attribution (service role, called by the CareHub API) ───────────────────────────────────────────────────────
-- Records a referral-link visit. Returns a NEW plaintext token only when one is issued (the API sets it as an HttpOnly
-- cookie); only its SHA-256 is stored. Unknown, retired or inactive codes record nothing.
create or replace function public.affiliate_track_click(p_code text, p_existing_token text, p_landing_path text,
                                                        p_referrer_host text, p_ip_hash text, p_ua_hash text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.affiliate_programme_settings := public._affiliate_settings();
  v_code public.affiliate_referral_codes;
  v_existing public.affiliate_clicks;
  v_token text;
  v_suspicious boolean;
  v_expires timestamptz;
begin
  if p_code is null or btrim(p_code) !~* '^[A-Z0-9]{6,20}$' then
    return jsonb_build_object('valid', false);
  end if;
  select c.* into v_code from public.affiliate_referral_codes c join public.affiliates a on a.id = c.affiliate_id
   where upper(c.code) = upper(btrim(p_code)) and c.is_active and a.status = 'active';
  if not found then return jsonb_build_object('valid', false); end if;

  if p_existing_token ~ '^[0-9a-f]{64}$' then
    select * into v_existing from public.affiliate_clicks
     where token_hash = encode(sha256(convert_to(p_existing_token, 'UTF8')), 'hex') and expires_at > now() and converted_business_id is null;
  end if;

  v_suspicious := p_ip_hash is not null and (
    select count(*) from public.affiliate_clicks k
     where k.affiliate_id = v_code.affiliate_id and k.ip_hash = left(p_ip_hash, 128) and k.created_at > now() - interval '1 hour'
  ) >= s.suspicious_clicks_per_hour;

  if v_existing.id is not null and (s.attribution_model = 'first_click' or v_existing.affiliate_id = v_code.affiliate_id) then
    insert into public.affiliate_clicks (affiliate_id, code_id, outcome, ip_hash, ua_hash, landing_path, referrer_host, suspicious)
    values (v_code.affiliate_id, v_code.id, 'kept_existing', left(p_ip_hash, 128), left(p_ua_hash, 128), left(p_landing_path, 300), left(p_referrer_host, 255), v_suspicious);
    return jsonb_build_object('valid', true, 'token', null, 'kept_existing', true, 'expires_at', v_existing.expires_at);
  end if;

  v_token := encode(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()), 'hex');
  v_expires := now() + make_interval(days => s.attribution_window_days);
  insert into public.affiliate_clicks (affiliate_id, code_id, outcome, token_hash, expires_at, ip_hash, ua_hash, landing_path, referrer_host, suspicious)
  values (v_code.affiliate_id, v_code.id, 'issued', encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_expires,
          left(p_ip_hash, 128), left(p_ua_hash, 128), left(p_landing_path, 300), left(p_referrer_host, 255), v_suspicious);
  return jsonb_build_object('valid', true, 'token', v_token, 'kept_existing', false, 'expires_at', v_expires,
                            'max_age_seconds', s.attribution_window_days * 86400);
end $$;

-- Binds a just-registered business to an affiliate, once. Precedence: a legacy agent (already resolved by the
-- businesses trigger) > a valid tracked link visit (cookie token) > a typed affiliate code. Never overwrites.
create or replace function public.affiliate_attribute_registration(p_business_email text, p_token text, p_typed_code text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.affiliate_programme_settings := public._affiliate_settings();
  b record;
  v_click public.affiliate_clicks;
  v_code public.affiliate_referral_codes;
  a public.affiliates;
  v_source text;
  v_reason text;
  v_flags text[] := '{}';
  v_ref public.affiliate_referrals;
begin
  if coalesce(btrim(p_token), '') = '' and coalesce(btrim(p_typed_code), '') = '' then
    return jsonb_build_object('attributed', false, 'reason', 'no_referral');
  end if;
  select bz.id, bz.email, bz.phone, bz.referring_agent_id into b
    from public.businesses bz
   where lower(bz.email) = lower(btrim(p_business_email)) and bz.parent_business_id is null
   order by bz.created_at desc nulls last limit 1
   for update;
  if b.id is null then return jsonb_build_object('attributed', false, 'reason', 'business_not_found'); end if;
  if b.referring_agent_id is not null then return jsonb_build_object('attributed', false, 'reason', 'legacy_agent'); end if;
  if exists (select 1 from public.affiliate_referrals r where r.business_id = b.id) then
    return jsonb_build_object('attributed', false, 'reason', 'already_attributed');
  end if;

  if p_token ~ '^[0-9a-f]{64}$' then
    select * into v_click from public.affiliate_clicks where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
    if v_click.id is not null then
      if v_click.expires_at <= now() then
        v_reason := 'expired';
      elsif v_click.converted_business_id is not null then
        v_reason := 'token_used';
      else
        select * into a from public.affiliates where id = v_click.affiliate_id and status = 'active';
        if a.id is not null then
          v_source := 'link';
          select * into v_code from public.affiliate_referral_codes where id = v_click.code_id;
        else
          v_reason := 'affiliate_not_active';
        end if;
      end if;
    end if;
  end if;

  if v_source is null and coalesce(btrim(p_typed_code), '') ~* '^[A-Z0-9]{6,20}$' then
    select c.* into v_code from public.affiliate_referral_codes c join public.affiliates af on af.id = c.affiliate_id
     where upper(c.code) = upper(btrim(p_typed_code)) and c.is_active and af.status = 'active';
    if v_code.id is not null then
      select * into a from public.affiliates where id = v_code.affiliate_id;
      v_source := 'code_entry';
      v_click := null;
    end if;
  end if;

  if v_source is null then
    return jsonb_build_object('attributed', false, 'reason', coalesce(v_reason, 'invalid_code'));
  end if;

  if lower(a.email) = lower(b.email) or exists (select 1 from auth.users u where u.id = a.user_id and lower(u.email) = lower(b.email)) then
    perform public._affiliate_log(a.id, 'system', 'attribution.self_referral_blocked', 'businesses', b.id::text, jsonb_build_object('source', v_source));
    return jsonb_build_object('attributed', false, 'reason', 'self_referral');
  end if;

  if public._affiliate_digits(a.phone) is not null and public._affiliate_digits(a.phone) = public._affiliate_digits(b.phone) then
    v_flags := array_append(v_flags, 'phone_matches_affiliate');
  end if;
  if v_click.id is not null and v_click.suspicious then
    v_flags := array_append(v_flags, 'suspicious_click_volume');
  end if;
  if (select count(*) from public.affiliate_referrals r where r.affiliate_id = a.id and r.attributed_at > now() - interval '24 hours') >= 10 then
    v_flags := array_append(v_flags, 'registration_burst');
  end if;

  insert into public.affiliate_referrals (affiliate_id, business_id, code_id, click_id, source, eligible_until, fraud_flags, review_status)
  values (a.id, b.id, v_code.id, v_click.id, v_source,
          case when s.commission_duration_months = 0 then null else now() + make_interval(months => s.commission_duration_months) end,
          v_flags, case when cardinality(v_flags) > 0 then 'flagged' else 'clear' end)
  returning * into v_ref;
  if v_click.id is not null then
    update public.affiliate_clicks set converted_business_id = b.id where id = v_click.id;
  end if;
  perform public._affiliate_log(a.id, 'system', 'attribution.created', 'affiliate_referrals', v_ref.id::text,
                                jsonb_build_object('business_id', b.id, 'source', v_source, 'flags', to_jsonb(v_flags)));
  return jsonb_build_object('attributed', true, 'referral_id', v_ref.id, 'source', v_source, 'flagged', cardinality(v_flags) > 0);
end $$;

-- ── 7. The commission engine step (private) ────────────────────────────────────────────────────────────────────────
create or replace function public._record_affiliate_commission(p_payment_id uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.affiliate_programme_settings := public._affiliate_settings();
  p public.plan_payments;
  r public.affiliate_referrals;
  a public.affiliates;
  v_method text;
  v_rate numeric;
  v_amount numeric;
  v_reason text;
  v_id uuid;
  v_skip text;
begin
  select * into p from public.plan_payments where id = p_payment_id;
  if not found then return jsonb_build_object('commission', null, 'reason', 'payment_missing'); end if;
  if p.status is distinct from 'success' or coalesce(p.naira_amount, 0) <= 0 then
    return jsonb_build_object('commission', null, 'reason', 'payment_not_commissionable');
  end if;
  select * into r from public.affiliate_referrals where business_id = p.business_id;
  if not found then return jsonb_build_object('commission', null, 'reason', 'no_affiliate_attribution'); end if;
  select * into a from public.affiliates where id = r.affiliate_id;
  v_method := coalesce(p.payment_method, 'manual');
  v_rate := coalesce(a.commission_rate_override, s.default_rate_percent);

  v_skip := case
    when r.review_status = 'rejected' then 'attribution_rejected'
    when a.status in ('deactivated', 'rejected', 'pending') then 'affiliate_' || a.status
    when not (v_method = any (s.eligible_payment_methods)) then 'method_not_eligible'
    when r.eligible_until is not null and coalesce(p.paid_at, p.created_at, now()) > r.eligible_until then 'attribution_expired'
    when v_rate <= 0 then 'zero_rate'
  end;
  if v_skip is not null then
    perform public._affiliate_log(a.id, 'system', 'commission.skipped', 'plan_payments', p.id::text,
                                  jsonb_build_object('reason', v_skip, 'reference', p.reference));
    return jsonb_build_object('commission', null, 'reason', v_skip);
  end if;

  v_amount := round(p.naira_amount::numeric * v_rate / 100, 2);
  v_reason := case when a.status = 'suspended' then 'affiliate_suspended' when r.review_status = 'flagged' then 'attribution_flagged' end;

  insert into public.affiliate_commissions (affiliate_id, referral_id, business_id, entry_type, source_payment_id, payment_reference,
                                            payment_method, base_amount, rate_percent, amount, status, status_reason)
  values (a.id, r.id, p.business_id, 'commission', p.id, p.reference, v_method, p.naira_amount, v_rate, v_amount, 'pending', v_reason)
  on conflict (source_payment_id) where entry_type = 'commission' do nothing
  returning id into v_id;

  if v_id is not null then
    perform public._affiliate_log(a.id, 'system', 'commission.recorded', 'affiliate_commissions', v_id::text,
      jsonb_build_object('payment_id', p.id, 'reference', p.reference, 'method', v_method, 'base', p.naira_amount, 'rate', v_rate, 'amount', v_amount));
  end if;
  return jsonb_build_object('commission', v_id, 'rate_percent', v_rate, 'base_amount', p.naira_amount, 'amount', v_amount);
end $$;

-- renew_business_plan: unchanged from carehub_20261218_subscription_billing except the one added line marked below.
create or replace function public.renew_business_plan(p_business_id uuid, p_months integer, p_naira_amount integer, p_reference text)
returns table(already_processed boolean, payment_id uuid, new_expiry timestamptz, is_first_payment boolean)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_count bigint;
  v_base timestamptz;
  v_plan text;
  v_new_expiry timestamptz;
  v_payment_id uuid;
  v_purpose text;
  v_provider text;
  v_txn text;
begin
  select plan_expires_at, coalesce(plan, 'basic') into v_base, v_plan from public.businesses where id = p_business_id for update;
  if not found then
    raise exception 'unknown business %', p_business_id using errcode = 'P0002';
  end if;

  if v_base is null or v_base < now() then
    v_base := now();
  end if;
  v_new_expiry := v_base + make_interval(months => p_months);

  -- The settlement that called us has already stamped the intent with Paystack's transaction id. No intent means a
  -- renewal recorded by platform staff.
  select i.purpose, i.provider, i.provider_transaction_id into v_purpose, v_provider, v_txn
    from public.payment_intents i where i.reference = p_reference;

  select count(*) into v_count from public.plan_payments where business_id = p_business_id;

  insert into public.plan_payments (business_id, months, naira_amount, reference, status, is_first_payment,
                                    plan, period_start, period_end, payment_method, provider_transaction_id, paid_at)
  values (p_business_id, p_months, p_naira_amount, p_reference, 'success', v_count = 0,
          v_plan, v_base, v_new_expiry,
          case when v_purpose = 'plan_renewal_wallet' then 'wallet' when v_purpose is not null then v_provider else 'manual' end,
          v_txn, now())
  on conflict (reference) do nothing
  returning id into v_payment_id;

  if v_payment_id is null then
    return query select true, null::uuid, null::timestamptz, false;
    return;
  end if;

  update public.businesses set plan_expires_at = v_new_expiry where id = p_business_id;

  perform public._record_referral_commission(v_payment_id);
  -- added by carehub_20270325_affiliate_programme: the affiliate commission, same transaction (no-op for a business
  -- with no affiliate attribution; a business is never attributed to both programmes)
  perform public._record_affiliate_commission(v_payment_id);

  return query select false, v_payment_id, v_new_expiry, v_count = 0;
end;
$function$;

-- Eligible plan payments that have no affiliate commission (healthy: none).
create or replace function public.reconcile_affiliate_commissions()
returns table (kind text, payment_id uuid, business_id uuid, affiliate_id uuid, detail text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (coalesce(auth.role(), '') = 'service_role' or public.is_platform_admin()) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  return query
  select 'missing_commission'::text, pp.id, pp.business_id, r.affiliate_id, 'eligible payment ' || pp.reference || ' has no commission'
    from public.plan_payments pp
    join public.affiliate_referrals r on r.business_id = pp.business_id and r.review_status <> 'rejected'
    join public.affiliates a on a.id = r.affiliate_id and a.status in ('active', 'suspended')
    cross join public.affiliate_programme_settings s
   where s.id and pp.status = 'success' and pp.naira_amount > 0
     and coalesce(pp.payment_method, 'manual') = any (s.eligible_payment_methods)
     and (r.eligible_until is null or coalesce(pp.paid_at, pp.created_at) <= r.eligible_until)
     and pp.created_at >= r.attributed_at
     and not exists (select 1 from public.affiliate_commissions c where c.source_payment_id = pp.id and c.entry_type = 'commission')
     -- the engine skipped it deliberately under the settings of the time (e.g. a method made ineligible later)
     and not exists (select 1 from public.affiliate_events e where e.action = 'commission.skipped' and e.target_type = 'plan_payments'
                        and e.target_id = pp.id::text)
  union all
  select 'wrong_base', c.source_payment_id, c.business_id, c.affiliate_id, 'base ' || c.base_amount || ' vs payment ' || pp.naira_amount
    from public.affiliate_commissions c join public.plan_payments pp on pp.id = c.source_payment_id
   where c.entry_type = 'commission' and c.base_amount <> pp.naira_amount
  union all
  select 'both_programmes', c.source_payment_id, c.business_id, c.affiliate_id, 'the legacy agent programme also paid this payment'
    from public.affiliate_commissions c join public.commissions lc on lc.payment_id = c.source_payment_id
   where c.entry_type = 'commission';
end $$;

-- ── 8. Platform-admin functions ────────────────────────────────────────────────────────────────────────────────────
create or replace function public.admin_affiliate_list(p_status text default null, p_search text default null)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._affiliate_require_admin();
  return coalesce((select jsonb_agg(x order by x.applied_at desc) from (
    select a.id, a.full_name, a.email, a.phone, a.country, a.status, a.applied_at, a.approved_at, a.promotional_channels,
           a.commission_rate_override, public._affiliate_effective_rate(a.id) as rate_percent,
           (select c.code from public.affiliate_referral_codes c where c.affiliate_id = a.id and c.is_active) as code,
           (select count(*) from public.affiliate_clicks k where k.affiliate_id = a.id) as clicks,
           (select count(*) from public.affiliate_referrals r where r.affiliate_id = a.id) as referrals,
           (select count(*) from public.affiliate_referrals r where r.affiliate_id = a.id and r.review_status = 'flagged') as flagged_referrals,
           (select coalesce(sum(c.amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.status in ('pending', 'approved', 'paid')) as earned,
           (select coalesce(sum(c.amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.status = 'approved' and c.payout_id is null) as payable
      from public.affiliates a
     where (p_status is null or p_status = '' or a.status = p_status)
       and (p_search is null or btrim(p_search) = ''
            or a.full_name ilike '%' || btrim(p_search) || '%' or a.email ilike '%' || btrim(p_search) || '%'
            or exists (select 1 from public.affiliate_referral_codes c where c.affiliate_id = a.id and upper(c.code) = upper(btrim(p_search))))
     limit 1000) x), '[]'::jsonb);
end $$;

create or replace function public.admin_affiliate_detail(p_affiliate_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a public.affiliates;
begin
  perform public._affiliate_require_admin();
  select * into a from public.affiliates where id = p_affiliate_id;
  if not found then raise exception 'Affiliate not found.' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'affiliate', to_jsonb(a) || jsonb_build_object('rate_percent', public._affiliate_effective_rate(a.id)),
    'codes', coalesce((select jsonb_agg(to_jsonb(c) order by c.created_at desc) from public.affiliate_referral_codes c where c.affiliate_id = a.id), '[]'::jsonb),
    'rate_history', coalesce((select jsonb_agg(to_jsonb(h) order by h.created_at desc) from public.affiliate_rate_history h where h.affiliate_id = a.id), '[]'::jsonb),
    'click_summary', jsonb_build_object(
       'total', (select count(*) from public.affiliate_clicks k where k.affiliate_id = a.id),
       'last_30_days', (select count(*) from public.affiliate_clicks k where k.affiliate_id = a.id and k.created_at > now() - interval '30 days'),
       'suspicious', (select count(*) from public.affiliate_clicks k where k.affiliate_id = a.id and k.suspicious),
       'distinct_visitors', (select count(distinct k.ip_hash) from public.affiliate_clicks k where k.affiliate_id = a.id)),
    'referrals', coalesce((select jsonb_agg(x order by x.attributed_at desc) from (
       select r.*, b.name as business_name, b.email as business_email, b.status as business_status, b.plan, b.plan_expires_at
         from public.affiliate_referrals r join public.businesses b on b.id = r.business_id where r.affiliate_id = a.id) x), '[]'::jsonb),
    'commissions', coalesce((select jsonb_agg(x order by x.created_at desc) from (
       select c.*, b.name as business_name from public.affiliate_commissions c join public.businesses b on b.id = c.business_id
        where c.affiliate_id = a.id) x), '[]'::jsonb),
    'payouts', coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at desc) from public.affiliate_payouts p where p.affiliate_id = a.id), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(to_jsonb(e) order by e.created_at desc) from (
       select * from public.affiliate_events e where e.affiliate_id = a.id order by e.created_at desc limit 200) e), '[]'::jsonb));
end $$;

create or replace function public.admin_affiliate_review(p_affiliate_id uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.affiliates; v_code text;
begin
  a := public._affiliate_for_admin(p_affiliate_id);
  if p_decision not in ('approve', 'reject') then raise exception 'Decision must be approve or reject.'; end if;
  if a.status <> 'pending' then raise exception 'This application is not pending (status: %).', a.status; end if;
  if p_decision = 'reject' and length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Give a reason for the rejection.'; end if;

  if p_decision = 'approve' then
    update public.affiliates set status = 'active', status_reason = null, reviewed_at = now(), reviewed_by = auth.uid(),
           approved_at = coalesce(approved_at, now()), updated_at = now() where id = a.id;
    select code into v_code from public.affiliate_referral_codes where affiliate_id = a.id and is_active;
    if v_code is null then
      v_code := public._affiliate_new_code();
      insert into public.affiliate_referral_codes (affiliate_id, code, created_by) values (a.id, v_code, auth.uid());
      perform public._affiliate_log(a.id, 'admin', 'code.issued', 'affiliate_referral_codes', v_code, '{}'::jsonb);
    end if;
  else
    update public.affiliates set status = 'rejected', status_reason = btrim(p_note), reviewed_at = now(), reviewed_by = auth.uid(), updated_at = now()
     where id = a.id;
  end if;
  perform public._affiliate_log(a.id, 'admin', 'application.' || p_decision || 'd', 'affiliates', a.id::text, jsonb_build_object('note', p_note));
  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (auth.uid(), 'affiliate.' || p_decision, 'affiliates', a.id::text, jsonb_build_object('status', a.status),
          jsonb_build_object('status', case when p_decision = 'approve' then 'active' else 'rejected' end, 'note', p_note));
  return jsonb_build_object('status', case when p_decision = 'approve' then 'active' else 'rejected' end, 'code', v_code);
end $$;

create or replace function public.admin_affiliate_set_status(p_affiliate_id uuid, p_status text, p_reason text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.affiliates; v_code text;
begin
  a := public._affiliate_for_admin(p_affiliate_id);
  if p_status not in ('active', 'suspended', 'deactivated') then raise exception 'Status must be active, suspended or deactivated.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason (3 characters or more).'; end if;
  if a.status = p_status then raise exception 'The affiliate is already %.', p_status; end if;
  if a.status in ('pending', 'rejected') then raise exception 'Review the application first.'; end if;
  update public.affiliates set status = p_status, status_reason = btrim(p_reason), updated_at = now(),
         approved_at = case when p_status = 'active' then coalesce(approved_at, now()) else approved_at end
   where id = a.id;
  if p_status = 'active' and not exists (select 1 from public.affiliate_referral_codes where affiliate_id = a.id and is_active) then
    v_code := public._affiliate_new_code();
    insert into public.affiliate_referral_codes (affiliate_id, code, created_by) values (a.id, v_code, auth.uid());
  end if;
  perform public._affiliate_log(a.id, 'admin', 'status.' || p_status, 'affiliates', a.id::text, jsonb_build_object('from', a.status, 'reason', p_reason));
  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (auth.uid(), 'affiliate.status', 'affiliates', a.id::text, jsonb_build_object('status', a.status), jsonb_build_object('status', p_status, 'reason', p_reason));
end $$;

create or replace function public.admin_affiliate_regenerate_code(p_affiliate_id uuid, p_reason text)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.affiliates; v_old text; v_new text;
begin
  a := public._affiliate_for_admin(p_affiliate_id);
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason (3 characters or more).'; end if;
  if a.status not in ('active', 'suspended') then raise exception 'Only an approved affiliate has a code.'; end if;
  update public.affiliate_referral_codes set is_active = false, retired_at = now(), retired_by = auth.uid(), retire_reason = btrim(p_reason)
   where affiliate_id = a.id and is_active returning code into v_old;
  v_new := public._affiliate_new_code();
  insert into public.affiliate_referral_codes (affiliate_id, code, created_by) values (a.id, v_new, auth.uid());
  perform public._affiliate_log(a.id, 'admin', 'code.regenerated', 'affiliate_referral_codes', v_new, jsonb_build_object('old', v_old, 'reason', p_reason));
  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (auth.uid(), 'affiliate.code_regenerated', 'affiliates', a.id::text, jsonb_build_object('code', v_old), jsonb_build_object('code', v_new, 'reason', p_reason));
  return v_new;
end $$;

-- p_rate null clears the individual rate (the affiliate inherits the default again).
create or replace function public.admin_affiliate_set_rate(p_affiliate_id uuid, p_rate numeric, p_reason text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.affiliates;
begin
  a := public._affiliate_for_admin(p_affiliate_id);
  if p_rate is not null and (p_rate < 0 or p_rate > 100 or p_rate <> round(p_rate, 2)) then
    raise exception 'The rate must be a percentage between 0 and 100 with at most 2 decimals.';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason (3 characters or more).'; end if;
  if a.commission_rate_override is not distinct from p_rate then raise exception 'The rate is unchanged.'; end if;
  update public.affiliates set commission_rate_override = p_rate, updated_at = now() where id = a.id;
  insert into public.affiliate_rate_history (affiliate_id, previous_rate, new_rate, changed_by, changed_by_email, reason)
  values (a.id, a.commission_rate_override, p_rate, auth.uid(), auth.email(), btrim(p_reason));
  perform public._affiliate_log(a.id, 'admin', 'rate.changed', 'affiliates', a.id::text,
                                jsonb_build_object('from', a.commission_rate_override, 'to', p_rate, 'reason', p_reason));
  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (auth.uid(), 'affiliate.rate', 'affiliates', a.id::text, jsonb_build_object('rate', a.commission_rate_override), jsonb_build_object('rate', p_rate, 'reason', p_reason));
end $$;

create or replace function public.admin_affiliate_settings()
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._affiliate_require_admin();
  return jsonb_build_object(
    'settings', to_jsonb(public._affiliate_settings()),
    'rate_history', coalesce((select jsonb_agg(to_jsonb(h) order by h.created_at desc) from public.affiliate_rate_history h where h.affiliate_id is null), '[]'::jsonb));
end $$;

create or replace function public.admin_affiliate_update_settings(p_settings jsonb, p_reason text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  old public.affiliate_programme_settings;
  new_row public.affiliate_programme_settings;
  k text;
begin
  perform public._affiliate_require_admin();
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason (3 characters or more).'; end if;
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then raise exception 'No settings given.'; end if;
  for k in select jsonb_object_keys(p_settings) loop
    if k not in ('default_rate_percent', 'attribution_window_days', 'attribution_model', 'commission_duration_months', 'eligible_payment_methods',
                 'min_payout_amount', 'payout_schedule', 'require_dual_payout_approval', 'suspicious_clicks_per_hour') then
      raise exception 'Unknown setting %.', k;
    end if;
  end loop;
  if p_settings ? 'default_rate_percent' and ((p_settings->>'default_rate_percent')::numeric <> round((p_settings->>'default_rate_percent')::numeric, 2)) then
    raise exception 'The rate may have at most 2 decimals.';
  end if;
  select * into old from public.affiliate_programme_settings where id for update;
  update public.affiliate_programme_settings set
    default_rate_percent = coalesce((p_settings->>'default_rate_percent')::numeric, default_rate_percent),
    attribution_window_days = coalesce((p_settings->>'attribution_window_days')::int, attribution_window_days),
    attribution_model = coalesce(p_settings->>'attribution_model', attribution_model),
    commission_duration_months = coalesce((p_settings->>'commission_duration_months')::int, commission_duration_months),
    eligible_payment_methods = coalesce(case when p_settings ? 'eligible_payment_methods' then public._jsonb_text_array(p_settings->'eligible_payment_methods') end, eligible_payment_methods),
    min_payout_amount = coalesce((p_settings->>'min_payout_amount')::numeric, min_payout_amount),
    payout_schedule = coalesce(p_settings->>'payout_schedule', payout_schedule),
    require_dual_payout_approval = coalesce((p_settings->>'require_dual_payout_approval')::boolean, require_dual_payout_approval),
    suspicious_clicks_per_hour = coalesce((p_settings->>'suspicious_clicks_per_hour')::int, suspicious_clicks_per_hour),
    updated_at = now(), updated_by = auth.uid()
  where id returning * into new_row;
  if new_row.default_rate_percent is distinct from old.default_rate_percent then
    insert into public.affiliate_rate_history (affiliate_id, previous_rate, new_rate, changed_by, changed_by_email, reason)
    values (null, old.default_rate_percent, new_row.default_rate_percent, auth.uid(), auth.email(), btrim(p_reason));
  end if;
  perform public._affiliate_log(null, 'admin', 'settings.updated', 'affiliate_programme_settings', 'global',
                                jsonb_build_object('before', to_jsonb(old), 'after', to_jsonb(new_row), 'reason', p_reason));
  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (auth.uid(), 'affiliate.settings', 'affiliate_programme_settings', 'global', to_jsonb(old), to_jsonb(new_row) || jsonb_build_object('reason', p_reason));
  return to_jsonb(new_row);
end $$;

create or replace function public.admin_affiliate_verify_payout_details(p_affiliate_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.affiliates;
begin
  a := public._affiliate_for_admin(p_affiliate_id);
  if a.payout_method is null or a.payout_details = '{}'::jsonb then raise exception 'The affiliate has not given payout details.'; end if;
  update public.affiliates set payout_details_verified_at = now(), payout_details_verified_by = auth.uid(), updated_at = now() where id = a.id;
  perform public._affiliate_log(a.id, 'admin', 'payout_details.verified', 'affiliates', a.id::text, jsonb_build_object('method', a.payout_method));
end $$;

-- Clear or reject an attribution. Rejecting stops future commissions and rejects the referral's pending ones.
create or replace function public.admin_affiliate_review_referral(p_referral_id uuid, p_decision text, p_reason text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.affiliate_referrals; a public.affiliates;
begin
  perform public._affiliate_require_admin();
  select * into r from public.affiliate_referrals where id = p_referral_id for update;
  if not found then raise exception 'Attribution not found.' using errcode = 'P0002'; end if;
  a := public._affiliate_for_admin(r.affiliate_id);
  if p_decision not in ('clear', 'rejected') then raise exception 'Decision must be clear or rejected.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason (3 characters or more).'; end if;
  update public.affiliate_referrals set review_status = p_decision, review_note = btrim(p_reason), reviewed_by = auth.uid(), reviewed_at = now()
   where id = r.id;
  if p_decision = 'rejected' then
    update public.affiliate_commissions set status = 'rejected', status_reason = 'attribution_rejected', rejected_at = now(), rejected_by = auth.uid()
     where referral_id = r.id and entry_type = 'commission' and status = 'pending';
  end if;
  perform public._affiliate_log(r.affiliate_id, 'admin', 'attribution.' || p_decision, 'affiliate_referrals', r.id::text, jsonb_build_object('reason', p_reason));
end $$;

create or replace function public.admin_affiliate_set_commission_status(p_ids uuid[], p_status text, p_reason text default null)
returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare c record; n integer := 0;
begin
  perform public._affiliate_require_admin();
  if p_status not in ('approved', 'rejected') then raise exception 'Status must be approved or rejected.'; end if;
  if p_status = 'rejected' and length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason for the rejection.'; end if;
  if coalesce(cardinality(p_ids), 0) = 0 or cardinality(p_ids) > 500 then raise exception 'Choose between 1 and 500 entries.'; end if;
  for c in select ac.*, r.review_status from public.affiliate_commissions ac join public.affiliate_referrals r on r.id = ac.referral_id
            where ac.id = any (p_ids) order by ac.id for update of ac loop
    perform public._affiliate_for_admin(c.affiliate_id);
    if c.entry_type <> 'commission' then raise exception 'Clawbacks are settled through payouts.'; end if;
    if c.status <> 'pending' then raise exception 'Only pending commissions can be approved or rejected (% is %).', c.payment_reference, c.status; end if;
    if p_status = 'approved' and c.review_status = 'flagged' then
      raise exception 'Clear the flagged attribution behind % first.', c.payment_reference;
    end if;
    if p_status = 'approved' and c.review_status = 'rejected' then raise exception 'The attribution behind % was rejected.', c.payment_reference; end if;
    update public.affiliate_commissions
       set status = p_status, status_reason = case when p_status = 'rejected' then btrim(p_reason) else status_reason end,
           approved_at = case when p_status = 'approved' then now() end, approved_by = case when p_status = 'approved' then auth.uid() end,
           rejected_at = case when p_status = 'rejected' then now() end, rejected_by = case when p_status = 'rejected' then auth.uid() end
     where id = c.id;
    perform public._affiliate_log(c.affiliate_id, 'admin', 'commission.' || p_status, 'affiliate_commissions', c.id::text,
                                  jsonb_build_object('amount', c.amount, 'reason', p_reason));
    n := n + 1;
  end loop;
  if n <> cardinality(p_ids) then raise exception 'Some entries were not found.'; end if;
  return n;
end $$;

create or replace function public.admin_affiliate_create_payout(p_affiliate_id uuid, p_entry_ids uuid[] default null, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a public.affiliates;
  s public.affiliate_programme_settings := public._affiliate_settings();
  v_total numeric;
  v_count int;
  v_payout public.affiliate_payouts;
begin
  a := public._affiliate_for_admin(p_affiliate_id);
  perform 1 from public.affiliate_commissions c
   where c.affiliate_id = a.id and c.status = 'approved' and c.payout_id is null and (p_entry_ids is null or c.id = any (p_entry_ids))
   for update;
  if exists (select 1 from public.affiliate_commissions c join public.affiliate_referrals r on r.id = c.referral_id
              where c.affiliate_id = a.id and c.status = 'approved' and c.payout_id is null and (p_entry_ids is null or c.id = any (p_entry_ids))
                and r.review_status <> 'clear' and c.entry_type = 'commission') then
    raise exception 'An attribution behind these commissions is flagged or rejected; review it first.';
  end if;
  select coalesce(sum(c.amount), 0), count(*) into v_total, v_count from public.affiliate_commissions c
   where c.affiliate_id = a.id and c.status = 'approved' and c.payout_id is null and (p_entry_ids is null or c.id = any (p_entry_ids));
  if p_entry_ids is not null and v_count <> cardinality(p_entry_ids) then
    raise exception 'Every entry must be an approved entry of this affiliate that is in no payout.';
  end if;
  if v_count = 0 then raise exception 'There is nothing approved to pay.'; end if;
  if v_total <= 0 then raise exception 'The total is % after clawbacks; nothing is owed.', v_total; end if;
  if v_total < s.min_payout_amount then raise exception 'The total % is below the minimum payout of %.', v_total, s.min_payout_amount; end if;
  insert into public.affiliate_payouts (affiliate_id, amount, status, note, created_by, approved_by, approved_at)
  values (a.id, v_total, case when s.require_dual_payout_approval then 'pending_approval' else 'approved' end, nullif(btrim(coalesce(p_note, '')), ''),
          auth.uid(), case when s.require_dual_payout_approval then null else auth.uid() end,
          case when s.require_dual_payout_approval then null else now() end)
  returning * into v_payout;
  update public.affiliate_commissions c set payout_id = v_payout.id
   where c.affiliate_id = a.id and c.status = 'approved' and c.payout_id is null and (p_entry_ids is null or c.id = any (p_entry_ids));
  perform public._affiliate_log(a.id, 'admin', 'payout.created', 'affiliate_payouts', v_payout.id::text, jsonb_build_object('amount', v_total, 'entries', v_count));
  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (auth.uid(), 'affiliate.payout_created', 'affiliate_payouts', v_payout.id::text, null, jsonb_build_object('amount', v_total, 'entries', v_count, 'affiliate_id', a.id));
  return to_jsonb(v_payout);
end $$;

create or replace function public.admin_affiliate_approve_payout(p_payout_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p public.affiliate_payouts;
begin
  perform public._affiliate_require_admin();
  select * into p from public.affiliate_payouts where id = p_payout_id for update;
  if not found then raise exception 'Payout not found.' using errcode = 'P0002'; end if;
  perform public._affiliate_for_admin(p.affiliate_id);
  if p.status <> 'pending_approval' then raise exception 'This payout is %.', p.status; end if;
  if (public._affiliate_settings()).require_dual_payout_approval and p.created_by = auth.uid() then
    raise exception 'A different administrator must approve a payout you created.' using errcode = '42501';
  end if;
  update public.affiliate_payouts set status = 'approved', approved_by = auth.uid(), approved_at = now() where id = p.id;
  perform public._affiliate_log(p.affiliate_id, 'admin', 'payout.approved', 'affiliate_payouts', p.id::text, jsonb_build_object('amount', p.amount));
end $$;

create or replace function public.admin_affiliate_mark_payout_paid(p_payout_id uuid, p_method text, p_reference text, p_paid_on date, p_note text default null)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p public.affiliate_payouts; v_sum numeric;
begin
  perform public._affiliate_require_admin();
  select * into p from public.affiliate_payouts where id = p_payout_id for update;
  if not found then raise exception 'Payout not found.' using errcode = 'P0002'; end if;
  perform public._affiliate_for_admin(p.affiliate_id);
  if p.status = 'paid' then raise exception 'This payout is already paid.'; end if;
  if p.status <> 'approved' then raise exception 'Approve the payout before marking it paid (it is %).', p.status; end if;
  if p_method not in ('bank_transfer', 'mobile_money', 'other') then raise exception 'Choose the payment method.'; end if;
  if length(btrim(coalesce(p_reference, ''))) < 3 then raise exception 'Enter the payment reference.'; end if;
  if p_paid_on is null or p_paid_on > current_date or p_paid_on < current_date - 366 then raise exception 'Enter the date the money was sent.'; end if;
  if exists (select 1 from public.affiliate_payouts x where upper(btrim(x.payment_reference)) = upper(btrim(p_reference))) then
    raise exception 'This payment reference is already recorded on another payout.';
  end if;
  select coalesce(sum(amount), 0) into v_sum from public.affiliate_commissions where payout_id = p.id and status = 'approved';
  if v_sum <> p.amount then raise exception 'The payout total no longer matches its entries; cancel and recreate it.'; end if;
  update public.affiliate_payouts set status = 'paid', paid_by = auth.uid(), paid_at = now(), paid_on = p_paid_on, payment_method = p_method,
         payment_reference = btrim(p_reference), note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), note)
   where id = p.id;
  update public.affiliate_commissions set status = 'paid', paid_at = now() where payout_id = p.id and status = 'approved';
  perform public._affiliate_log(p.affiliate_id, 'admin', 'payout.paid', 'affiliate_payouts', p.id::text,
                                jsonb_build_object('amount', p.amount, 'method', p_method, 'reference', btrim(p_reference), 'paid_on', p_paid_on));
  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (auth.uid(), 'affiliate.payout_paid', 'affiliate_payouts', p.id::text, jsonb_build_object('status', p.status),
          jsonb_build_object('status', 'paid', 'amount', p.amount, 'reference', btrim(p_reference), 'method', p_method));
end $$;

create or replace function public.admin_affiliate_cancel_payout(p_payout_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p public.affiliate_payouts;
begin
  perform public._affiliate_require_admin();
  select * into p from public.affiliate_payouts where id = p_payout_id for update;
  if not found then raise exception 'Payout not found.' using errcode = 'P0002'; end if;
  perform public._affiliate_for_admin(p.affiliate_id);
  if p.status not in ('pending_approval', 'approved') then raise exception 'A % payout cannot be cancelled.', p.status; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason (3 characters or more).'; end if;
  update public.affiliate_commissions set payout_id = null where payout_id = p.id and status = 'approved';
  update public.affiliate_payouts set status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now(), cancel_reason = btrim(p_reason) where id = p.id;
  perform public._affiliate_log(p.affiliate_id, 'admin', 'payout.cancelled', 'affiliate_payouts', p.id::text, jsonb_build_object('reason', p_reason));
end $$;

-- Commission report for the admin console. All filters optional.
create or replace function public.admin_affiliate_commissions(p_status text default null, p_affiliate_id uuid default null,
                                                              p_from date default null, p_to date default null,
                                                              p_search text default null, p_limit integer default 500)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._affiliate_require_admin();
  return jsonb_build_object(
    'rows', coalesce((select jsonb_agg(x order by x.created_at desc) from (
      select c.*, a.full_name as affiliate_name, b.name as business_name, r.review_status as attribution_review, r.fraud_flags
        from public.affiliate_commissions c
        join public.affiliates a on a.id = c.affiliate_id
        join public.businesses b on b.id = c.business_id
        join public.affiliate_referrals r on r.id = c.referral_id
       where (p_status is null or p_status = '' or c.status = p_status or (p_status = 'clawback' and c.entry_type = 'clawback'))
         and (p_affiliate_id is null or c.affiliate_id = p_affiliate_id)
         and (p_from is null or c.created_at >= p_from)
         and (p_to is null or c.created_at < p_to + 1)
         and (p_search is null or btrim(p_search) = '' or c.payment_reference ilike '%' || btrim(p_search) || '%'
              or b.name ilike '%' || btrim(p_search) || '%' or a.full_name ilike '%' || btrim(p_search) || '%')
       order by c.created_at desc
       limit least(greatest(coalesce(p_limit, 500), 1), 2000)) x), '[]'::jsonb),
    'totals', (select jsonb_build_object(
       'pending', coalesce(sum(amount) filter (where status = 'pending'), 0),
       'approved_unpaid', coalesce(sum(amount) filter (where status = 'approved'), 0),
       'paid', coalesce(sum(amount) filter (where status = 'paid' and entry_type = 'commission'), 0),
       'rejected', coalesce(sum(amount) filter (where status = 'rejected'), 0),
       'reversed', coalesce(sum(amount) filter (where status = 'reversed'), 0))
       from public.affiliate_commissions),
    'payouts', coalesce((select jsonb_agg(x order by x.created_at desc) from (
      select p.*, a.full_name as affiliate_name from public.affiliate_payouts p join public.affiliates a on a.id = p.affiliate_id
       where (p_affiliate_id is null or p.affiliate_id = p_affiliate_id) order by p.created_at desc limit 500) x), '[]'::jsonb));
end $$;

-- ── 9. Row-level security and grants ───────────────────────────────────────────────────────────────────────────────
do $$
declare t text; pol record;
begin
  foreach t in array array['affiliate_programme_settings', 'affiliates', 'affiliate_referral_codes', 'affiliate_clicks', 'affiliate_referrals',
                           'affiliate_commissions', 'affiliate_payouts', 'affiliate_rate_history', 'affiliate_events'] loop
    execute format('alter table public.%I enable row level security', t);
    for pol in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
      execute format('drop policy %I on public.%I', pol.policyname, t);
    end loop;
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to authenticated, service_role', t);
  end loop;
end $$;
revoke all on sequence public.affiliate_events_id_seq from public, anon, authenticated;

create policy "affiliates: own or platform admin" on public.affiliates for select to authenticated
  using (user_id = auth.uid() or public.is_platform_admin());
create policy "affiliate codes: own or platform admin" on public.affiliate_referral_codes for select to authenticated
  using (public.is_platform_admin() or affiliate_id in (select id from public.affiliates where user_id = auth.uid()));
create policy "affiliate commissions: own or platform admin" on public.affiliate_commissions for select to authenticated
  using (public.is_platform_admin() or affiliate_id in (select id from public.affiliates where user_id = auth.uid()));
create policy "affiliate payouts: own or platform admin" on public.affiliate_payouts for select to authenticated
  using (public.is_platform_admin() or affiliate_id in (select id from public.affiliates where user_id = auth.uid()));
create policy "affiliate rate history: own or platform admin" on public.affiliate_rate_history for select to authenticated
  using (public.is_platform_admin() or affiliate_id in (select id from public.affiliates where user_id = auth.uid()));
create policy "affiliate clicks: platform admin" on public.affiliate_clicks for select to authenticated using (public.is_platform_admin());
create policy "affiliate referrals: platform admin" on public.affiliate_referrals for select to authenticated using (public.is_platform_admin());
create policy "affiliate events: platform admin" on public.affiliate_events for select to authenticated using (public.is_platform_admin());
create policy "affiliate settings: platform admin" on public.affiliate_programme_settings for select to authenticated using (public.is_platform_admin());

-- Private helpers and engine: nobody may call them directly.
do $$
declare f text;
begin
  foreach f in array array[
    'public.affiliate_append_only()', 'public.affiliate_commissions_guard()', 'public.affiliate_payouts_guard()', 'public.affiliate_referrals_guard()',
    'public._affiliate_settings()', 'public._affiliate_log(uuid,text,text,text,text,jsonb)', 'public._affiliate_require_admin()',
    'public._affiliate_for_admin(uuid)', 'public._affiliate_effective_rate(uuid)', 'public._affiliate_new_code()', 'public._affiliate_digits(text)',
    'public._affiliate_clean_profile(jsonb)', 'public._jsonb_text_array(jsonb)', 'public._record_affiliate_commission(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
  -- Signed-in callers (each function checks who they are).
  foreach f in array array[
    'public.affiliate_apply(jsonb)', 'public.affiliate_update_profile(jsonb)', 'public.affiliate_set_payout_details(text,jsonb)',
    'public.affiliate_my_dashboard()', 'public.admin_affiliate_list(text,text)', 'public.admin_affiliate_detail(uuid)',
    'public.admin_affiliate_review(uuid,text,text)', 'public.admin_affiliate_set_status(uuid,text,text)',
    'public.admin_affiliate_regenerate_code(uuid,text)', 'public.admin_affiliate_set_rate(uuid,numeric,text)',
    'public.admin_affiliate_settings()', 'public.admin_affiliate_update_settings(jsonb,text)',
    'public.admin_affiliate_verify_payout_details(uuid)', 'public.admin_affiliate_review_referral(uuid,text,text)',
    'public.admin_affiliate_set_commission_status(uuid[],text,text)', 'public.admin_affiliate_create_payout(uuid,uuid[],text)',
    'public.admin_affiliate_approve_payout(uuid)', 'public.admin_affiliate_mark_payout_paid(uuid,text,text,date,text)',
    'public.admin_affiliate_cancel_payout(uuid,text)', 'public.admin_affiliate_commissions(text,uuid,date,date,text,integer)',
    'public.reconcile_affiliate_commissions()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
  -- The CareHub API only.
  foreach f in array array['public.affiliate_track_click(text,text,text,text,text,text)', 'public.affiliate_attribute_registration(text,text,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
-- renew_business_plan keeps the grants it has had since carefind_20261010_central_settlement: none for any API role,
-- service_role included (live proacl read 2026-12-16: {postgres=X/postgres}). It is reached only through
-- SECURITY DEFINER callers (settle_payment_intent, confirm_manual_plan_payment).
revoke all on function public.renew_business_plan(uuid, integer, integer, text) from public, anon, authenticated, service_role;

-- ── 9b. The affiliate sign-up e-mail ───────────────────────────────────────────────────────────────────────────────
-- POST /api/affiliate-signup creates an UNCONFIRMED account and sends affiliate_setup: a recovery link that confirms the
-- address and lets the person choose a password (the owner_setup pattern, carehub_20261029). email_outbox has a foreign
-- key on (app, event_key), so the event needs a catalog row. Sender, rollout and flags are copied from staff_welcome;
-- auth-category rows are inserted by sendAuthEmail directly, so the schema documents the contract (snake_case keys).
do $$
begin
  if to_regclass('public.email_event_catalog') is null then
    raise notice 'email_event_catalog not installed: affiliate_setup is not registered';
    return;
  end if;
  insert into public.email_event_catalog
    (app, event_key, template_key, subject_template, from_email, reply_to, payload_schema,
     enabled, required_for_business, category, rollout_mode)
  select app, 'affiliate_setup', 'affiliate_setup', 'CareHub: verify your email to join the affiliate programme', from_email, reply_to,
         jsonb_build_object(
           'type', 'object',
           'required', jsonb_build_array('setup_link'),
           'properties', jsonb_build_object(
             'setup_link', jsonb_build_object('type', 'string', 'format', 'uri', 'pattern', '^https://carefindhub\.com/', 'maxLength', 2048)),
           'additionalProperties', false),
         enabled, required_for_business, 'auth', rollout_mode
    from public.email_event_catalog
   where app = 'carehub' and event_key = 'staff_welcome'
  on conflict (app, event_key) do nothing;
end $$;

-- ── 10. Assertions ─────────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into bad from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and (p.proname like '%affiliate%' or p.proname = 'renew_business_plan')
     and has_function_privilege('anon', p.oid, 'execute');
  if bad is not null then raise exception 'anon can execute: %', bad; end if;
  if has_function_privilege('authenticated', 'public.renew_business_plan(uuid,integer,integer,text)', 'execute')
     or has_function_privilege('service_role', 'public.renew_business_plan(uuid,integer,integer,text)', 'execute') then
    raise exception 'renew_business_plan must stay callable only through the settlement functions';
  end if;
  if has_table_privilege('authenticated', 'public.affiliate_commissions', 'insert')
     or has_table_privilege('service_role', 'public.affiliate_commissions', 'update')
     or has_table_privilege('authenticated', 'public.affiliates', 'update') then
    raise exception 'affiliate tables must not be writable by API roles';
  end if;
  if (select default_rate_percent from public.affiliate_programme_settings where id) is null then
    raise exception 'settings row missing';
  end if;
end $$;
