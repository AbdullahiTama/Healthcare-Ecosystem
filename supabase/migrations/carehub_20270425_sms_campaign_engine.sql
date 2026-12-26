-- carehub_20270425_sms_campaign_engine.sql
-- Status: APPLIED to production 2026-12-24 with the owner's go-ahead (sending, recharges and the provider off). Apply after carehub_20270424.
-- Docs:  docs/bulk-sms/BULK_SMS_ARCHITECTURE.md §5-§7
--
-- WHAT
--   Campaigns, their recipients, the persistent queue (sms_batches), provider results, delivery reports and business reports.
--
-- HOW A CAMPAIGN MOVES
--   draft -> (confirm: prices, reserves, queues, all in one transaction) -> queued or scheduled -> sending -> completed,
--   needs_reconciliation, failed or cancelled; paused in between by a person or by a failed check.
--
-- RULES THAT MUST NOT CHANGE
-- * Lock order is always campaign, batch, recipient, wallet, provider health. A transaction that works on several campaigns
--   (claiming, matching late reports) first takes the 'sms_worker' advisory lock and only ever takes campaigns with SKIP LOCKED.
-- * A recipient whose request may have reached the provider is never sent again unless the provider documents idempotency for that
--   route, the same key is used, and less than 23 hours have passed. Otherwise it becomes 'unknown', keeps its money reserved,
--   and waits for a platform admin.
-- * 'accepted' never becomes 'delivered' without a delivery report.
-- * Consent, opt-out, sender approval, provider state and the appointment itself are checked again just before each batch is sent.
--
-- SECURITY
--   As 20270423: tables are closed; the browser uses permission-checked functions; confirm, claim, begin, finish and delivery
--   are service role only (the API server and the worker). Phone numbers are masked for people who may only view.
--
-- SCHEDULING
--   sms_tick() asks the worker endpoint to run, once a minute, through pg_net. Its address and secret are read from Supabase
--   Vault (sms_worker_url, sms_worker_secret); until both exist it does nothing.
--
-- ROLLBACK: select cron.unschedule('sms-worker-tick'); then set sending_enabled = false. All objects are new.

do $pre$ begin
  if to_regclass('public.sms_wallets') is null then raise exception 'Apply carehub_20270424_sms_wallet first'; end if;
  if to_regprocedure('public.plan_state(timestamptz)') is null then raise exception 'Apply carehub_20261214_plan_enforcement first'; end if;
end $pre$;

create table if not exists public.sms_campaigns (
  id                uuid primary key default gen_random_uuid(),
  business_id       uuid not null references public.businesses(id) on delete restrict,
  title             text not null check (length(btrim(title)) between 2 and 100),
  purpose           text not null check (purpose in ('marketing', 'appointment', 'service', 'billing', 'health')),
  route             text generated always as (case when purpose = 'marketing' then 'promotional' else 'transactional' end) stored,
  body              text not null default '' check (length(body) <= 1500),
  fallback_name     text check (fallback_name is null or length(fallback_name) <= 40),
  sender_id_id      uuid references public.sms_sender_ids(id),
  sender            text,
  segment           jsonb not null default '{}'::jsonb,
  provider_key      text references public.sms_providers(key),
  status            text not null default 'draft' check (status in ('draft', 'scheduled', 'queued', 'sending', 'paused', 'needs_reconciliation', 'completed', 'failed', 'cancelled')),
  status_reason     text,
  version           integer not null default 1,
  scheduled_at      timestamptz,
  recipient_count   integer not null default 0,
  excluded_count    integer not null default 0,
  estimated_segments integer not null default 0,
  estimated_kobo    bigint not null default 0,
  reserved_kobo     bigint not null default 0 check (reserved_kobo >= 0), -- still held in the wallet for this campaign
  charged_kobo      bigint not null default 0,
  refunded_kobo     bigint not null default 0,
  money_seq         integer not null default 0,
  created_by_id     uuid,
  created_by        text not null,
  confirmed_by      text,
  confirmed_at      timestamptz,
  started_at        timestamptz,
  finished_at       timestamptz,
  last_claimed_at   timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint sms_campaigns_no_browse check (not (segment ? 'browse'))
);
create index if not exists sms_campaigns_business on public.sms_campaigns (business_id, created_at desc);
create index if not exists sms_campaigns_open on public.sms_campaigns (last_claimed_at) where status in ('scheduled', 'queued', 'sending');

create table if not exists public.sms_batches (
  id              uuid primary key default gen_random_uuid(),
  campaign_id     uuid not null references public.sms_campaigns(id) on delete restrict,
  provider_key    text not null references public.sms_providers(key),
  seq             integer not null,
  status          text not null default 'queued' check (status in ('queued', 'leased', 'submitting', 'done', 'unknown', 'cancelled')),
  attempts        integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_token     uuid,
  lease_until     timestamptz,
  worker          text,
  last_error      text,
  updated_at      timestamptz not null default now(),
  unique (campaign_id, seq)
);
create index if not exists sms_batches_ready on public.sms_batches (provider_key, next_attempt_at) where status = 'queued';
create index if not exists sms_batches_leases on public.sms_batches (lease_until) where status in ('leased', 'submitting');

create table if not exists public.sms_recipients (
  id                  uuid primary key default gen_random_uuid(),
  campaign_id         uuid not null references public.sms_campaigns(id) on delete restrict,
  business_id         uuid not null,
  batch_id            uuid not null references public.sms_batches(id),
  client_id           uuid references public.clients(id) on delete set null,
  contact_id          uuid references public.sms_contacts(id) on delete set null,
  appointment_id      uuid,
  appointment_date    text,
  appointment_time    text,
  full_name           text,
  phone               text not null,
  body                text not null check (body <> '' and body !~ '\{\{'),
  encoding            text not null check (encoding in ('gsm7', 'ucs2')),
  segments            integer not null check (segments between 1 and 10),
  price_id            uuid not null references public.sms_prices(id),
  unit_price_kobo     integer not null,
  cost_kobo           bigint not null check (cost_kobo > 0),
  status              text not null default 'queued' check (status in ('queued', 'submitted', 'accepted', 'delivered', 'failed', 'rejected', 'skipped', 'unknown', 'cancelled')),
  reason              text,
  maybe_sent_at       timestamptz, -- first time a request's outcome was uncertain
  provider_message_id text,
  provider_status     text,
  billed_segments     integer,
  charged_kobo        bigint not null default 0,
  provider_cost_kobo  bigint not null default 0, -- includes the provider's VAT
  refunded_kobo       bigint not null default 0,
  accepted_at         timestamptz,
  delivered_at        timestamptz,
  polls               integer not null default 0,
  last_polled_at      timestamptz,
  updated_at          timestamptz not null default now(),
  unique (campaign_id, phone)
);
create index if not exists sms_recipients_batch on public.sms_recipients (batch_id);
create index if not exists sms_recipients_message on public.sms_recipients (provider_message_id) where provider_message_id is not null;
create index if not exists sms_recipients_poll on public.sms_recipients (last_polled_at) where status = 'accepted';

create table if not exists public.sms_delivery_events (
  id                  bigint generated always as identity primary key,
  provider_key        text not null references public.sms_providers(key),
  event_id            text not null,
  provider_message_id text not null,
  recipient_id        uuid references public.sms_recipients(id),
  raw_status          text not null,
  status              text check (status in ('delivered', 'failed', 'rejected')), -- null: a status with no final meaning
  reason              text,
  source              text not null check (source in ('webhook', 'poll')),
  occurred_at         timestamptz,
  received_at         timestamptz not null default now(),
  unique (provider_key, event_id)
);
create index if not exists sms_delivery_events_message on public.sms_delivery_events (provider_key, provider_message_id);

-- 1. Composing ----------------------------------------------------------------------------------------------------------------
-- The only text a refill reminder may carry: nothing about medicine, condition or treatment.
create or replace function public._sms_health_body() returns text language sql immutable set search_path = public, pg_temp as $$
  select 'Hello {{customer_name}}, this is a reminder from {{business_name}}. Please contact us or visit when convenient.'::text
$$;

create or replace function public._sms_price(p_provider text, p_route text, p_network text, p_purpose text) returns public.sms_prices
language sql stable security definer set search_path = public, pg_temp as $$
  select p.* from public.sms_prices p
   where p.provider_key = p_provider and p.route = p_route and p.network in ('any', p_network) and p.purpose in ('any', p_purpose)
     and p.effective_from <= now() and (p.effective_to is null or p.effective_to > now())
   order by (p.network <> 'any') desc, (p.purpose <> 'any') desc, p.effective_from desc limit 1
$$;

-- Null, or the first reason nothing may be sent. One rule for the composer, the confirmation and the worker.
create or replace function public._sms_send_problem(p_business uuid, p_sender uuid, p_route text, p_provider text) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s public.sms_platform_settings%rowtype; v public.sms_providers%rowtype;
begin
  select * into s from public.sms_platform_settings;
  if not s.sending_enabled then return 'sending_disabled'; end if;
  if s.pilot_only and not (p_business = any (s.pilot_business_ids)) then return 'not_in_pilot'; end if;
  if not exists (select 1 from public.businesses b where b.id = p_business and b.status = 'active' and public.plan_state(b.plan_expires_at) <> 'restricted') then return 'business_inactive'; end if;
  select * into v from public.sms_providers where key = coalesce(p_provider, s.default_provider);
  if not found or v.status = 'disabled' then return 'provider_unavailable'; end if;
  if not (p_route = any (v.routes)) then return 'route_unavailable'; end if;
  -- A test provider sends nothing, so only named pilot businesses may use it.
  if v.status = 'sandbox' and not (p_business = any (s.pilot_business_ids)) then return 'not_in_pilot'; end if;
  if p_sender is null then return 'sender_missing'; end if;
  if not exists (select 1 from public.sms_sender_ids i where i.id = p_sender and (i.business_id = p_business or i.business_id is null) and i.status = 'approved'
                   and (i.expires_at is null or i.expires_at > now()) and i.route = p_route and i.provider_key = v.key) then return 'sender_not_approved'; end if;
  return null;
end $$;

create or replace function public.sms_compose_options(p_business uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s public.sms_platform_settings%rowtype; b public.businesses%rowtype;
begin
  perform public._sms_require(p_business, 'canViewSms');
  select * into s from public.sms_platform_settings; select * into b from public.businesses where id = p_business;
  return jsonb_build_object('business_name', b.name, 'timezone', coalesce(nullif(b.timezone, ''), 'Africa/Lagos'), 'health_body', public._sms_health_body(),
    'senders', public.sms_sender_list(p_business), 'settings', public.sms_get_settings(p_business), 'max_recipients', s.max_recipients,
    'promo_start', to_char(s.promo_start, 'HH24:MI'), 'promo_end', to_char(s.promo_end, 'HH24:MI'),
    'available_kobo', coalesce((select available_kobo from public.sms_wallets where business_id = p_business), 0),
    'test_mode', coalesce((select status = 'sandbox' from public.sms_providers where key = s.default_provider), false),
    'problem', nullif(nullif(public._sms_send_problem(p_business, null, 'transactional', null), 'sender_missing'), 'route_unavailable'),
    'prices', jsonb_build_object('promotional', (public._sms_price(s.default_provider, 'promotional', 'any', 'any')).selling_price_kobo,
                                 'transactional', (public._sms_price(s.default_provider, 'transactional', 'any', 'any')).selling_price_kobo));
end $$;

create or replace function public.sms_save_draft(p_business uuid, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype; v_purpose text := p ->> 'purpose'; v_segment jsonb := coalesce(p -> 'segment', '{}'::jsonb) - 'browse'; v_sender uuid := nullif(p ->> 'sender_id', '')::uuid; v_body text;
begin
  perform public._sms_require(p_business, 'canSendSms');
  perform public._sms_require_segment(p_business, v_segment, v_purpose);
  if v_segment ? 'type' and not public._sms_purpose_allows(v_purpose, v_segment ->> 'type') then raise exception 'This type of message cannot be sent to this group of customers.' using errcode = '22023'; end if;
  if v_sender is not null and not exists (select 1 from public.sms_sender_ids where id = v_sender and (business_id = p_business or business_id is null)) then raise exception 'That sender ID was not found.' using errcode = 'P0002'; end if;
  v_body := case when v_purpose = 'health' then public._sms_health_body() else coalesce(p ->> 'body', '') end;
  -- p_id is chosen by the browser, so saving twice (a double tap, a retry) is one draft.
  insert into public.sms_campaigns as t (id, business_id, title, purpose, body, fallback_name, sender_id_id, segment, created_by_id, created_by)
  values (p_id, p_business, btrim(p ->> 'title'), v_purpose, v_body, nullif(btrim(p ->> 'fallback_name'), ''), v_sender, v_segment, auth.uid(), public._sms_actor(p_business))
  on conflict (id) do update set title = excluded.title, purpose = excluded.purpose, body = excluded.body, fallback_name = excluded.fallback_name, sender_id_id = excluded.sender_id_id,
    segment = excluded.segment, version = t.version + 1, updated_at = now()
   where t.business_id = p_business and t.status = 'draft'
  returning * into c;
  if c.id is null then raise exception 'Only a draft can be changed.' using errcode = '55000'; end if;
  return jsonb_build_object('id', c.id, 'version', c.version);
end $$;

create or replace function public.sms_delete_draft(p_business uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require(p_business, 'canSendSms');
  delete from public.sms_campaigns where id = p_id and business_id = p_business and status = 'draft' and confirmed_at is null;
  if not found then raise exception 'Only a draft that was never scheduled can be deleted.' using errcode = '55000'; end if;
end $$;

-- Everything the API needs to render and price a draft. Called as the signed-in person, so this is also the permission check.
create or replace function public.sms_quote_rows(p_campaign uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype; b public.businesses%rowtype; s public.sms_platform_settings%rowtype; o jsonb; v_link boolean; v jsonb;
begin
  select * into c from public.sms_campaigns where id = p_campaign;
  if not found then raise exception 'That campaign was not found.' using errcode = 'P0002'; end if;
  perform public._sms_require(c.business_id, 'canSendSms');
  perform public._sms_require_segment(c.business_id, c.segment, c.purpose);
  if c.status <> 'draft' then raise exception 'This campaign has already been confirmed.' using errcode = '55000'; end if;
  select * into b from public.businesses where id = c.business_id; select * into s from public.sms_platform_settings;
  o := public.sms_get_settings(c.business_id);
  v_link := c.purpose = 'marketing' and o ->> 'opt_out_method' = 'link';
  if v_link then
    insert into public.sms_opt_out_links (token, business_id, phone)
    select substr(replace(gen_random_uuid()::text, '-', ''), 1, 12), c.business_id, a.phone from public._sms_audience(c.business_id, c.segment, c.purpose) a where a.status = 'eligible'
    on conflict (business_id, phone) do nothing;
  end if;
  select jsonb_build_object('counts', jsonb_build_object('matched', count(*), 'eligible', count(*) filter (where a.status = 'eligible'), 'duplicate', count(*) filter (where a.status = 'duplicate'),
      'missing_phone', count(*) filter (where a.status = 'missing_phone'), 'invalid_phone', count(*) filter (where a.status = 'invalid_phone'),
      'suppressed', count(*) filter (where a.status = 'suppressed'), 'no_consent', count(*) filter (where a.status = 'no_consent')),
    'rows', coalesce(jsonb_agg(jsonb_build_object('client_id', a.client_id, 'contact_id', a.contact_id, 'appointment_id', a.appointment_id, 'full_name', a.full_name, 'phone', a.phone,
      'appointment_date', a.appointment_date, 'appointment_time', a.appointment_time, 'token', l.token, 'price_kobo', (public._sms_price(s.default_provider, c.route, public.sms_network(a.phone), c.purpose)).selling_price_kobo)
      order by a.full_name, a.phone) filter (where a.status = 'eligible'), '[]'::jsonb)) into v
    from public._sms_audience(c.business_id, c.segment, c.purpose) a left join public.sms_opt_out_links l on v_link and l.business_id = c.business_id and l.phone = a.phone;
  return v || jsonb_build_object('campaign', jsonb_build_object('id', c.id, 'version', c.version, 'purpose', c.purpose, 'route', c.route, 'body', c.body, 'fallback_name', c.fallback_name, 'segment_type', c.segment ->> 'type'),
    'business_id', c.business_id, 'business_name', b.name, 'settings', o, 'provider', s.default_provider, 'actor', public._sms_actor(c.business_id), 'max_recipients', s.max_recipients,
    'problem', public._sms_send_problem(c.business_id, c.sender_id_id, c.route, null),
    'available_kobo', coalesce((select available_kobo from public.sms_wallets where business_id = c.business_id), 0));
end $$;

-- 2. Confirming: price, reserve and queue in one transaction (service role) ------------------------------------------------------
create or replace function public.sms_confirm_campaign(p_campaign uuid, p_version integer, p_actor_id uuid, p_actor text, p_rows jsonb, p_expected_kobo bigint, p_scheduled_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype; s public.sms_platform_settings%rowtype; v public.sms_providers%rowtype; v_problem text; v_n integer; v_eligible integer; v_matched integer; v_segments integer; v_cost bigint;
begin
  select * into c from public.sms_campaigns where id = p_campaign for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  -- A second confirmation of the same campaign (double tap, retry after a lost answer) changes nothing.
  if c.status <> 'draft' then return jsonb_build_object('ok', c.confirmed_at is not null, 'reason', 'already_confirmed', 'status', c.status, 'repeated', true); end if;
  if c.version <> p_version then return jsonb_build_object('ok', false, 'reason', 'quote_changed'); end if;
  select * into s from public.sms_platform_settings;
  v_problem := public._sms_send_problem(c.business_id, c.sender_id_id, c.route, s.default_provider);
  if v_problem is not null then return jsonb_build_object('ok', false, 'reason', v_problem); end if;
  select * into v from public.sms_providers where key = s.default_provider;
  if p_scheduled_at is not null and (p_scheduled_at < now() + interval '1 minute' or p_scheduled_at > now() + interval '180 days') then return jsonb_build_object('ok', false, 'reason', 'invalid_schedule'); end if;
  v_n := coalesce(jsonb_array_length(p_rows), 0);
  if v_n = 0 then return jsonb_build_object('ok', false, 'reason', 'no_recipients'); end if;
  if v_n > s.max_recipients then return jsonb_build_object('ok', false, 'reason', 'too_many_recipients'); end if;

  create temp table _sms_confirm on commit drop as
  select a.client_id, a.contact_id, a.appointment_id, a.appointment_date, a.appointment_time, a.full_name, a.phone, x.body, x.encoding, x.segments,
         (p.price).id as price_id, (p.price).selling_price_kobo as unit, row_number() over (order by a.full_name, a.phone) as rn
    from public._sms_audience(c.business_id, c.segment, c.purpose) a
    join jsonb_to_recordset(p_rows) as x(phone text, body text, encoding text, segments integer) on x.phone = a.phone
    cross join lateral (select public._sms_price(v.key, c.route, public.sms_network(a.phone), c.purpose) as price) p
   where a.status = 'eligible';
  select count(*), count(*) filter (where status = 'eligible') into v_matched, v_eligible from public._sms_audience(c.business_id, c.segment, c.purpose);
  if (select count(*) from _sms_confirm) <> v_n or v_eligible <> v_n then drop table _sms_confirm; return jsonb_build_object('ok', false, 'reason', 'audience_changed'); end if;
  if exists (select 1 from _sms_confirm where price_id is null) then drop table _sms_confirm; return jsonb_build_object('ok', false, 'reason', 'price_missing'); end if;
  select sum(segments), sum(segments::bigint * unit) into v_segments, v_cost from _sms_confirm;
  if v_cost is distinct from p_expected_kobo then drop table _sms_confirm; return jsonb_build_object('ok', false, 'reason', 'quote_changed', 'cost_kobo', v_cost); end if;

  begin
    perform public._sms_wallet_post(c.business_id, 'reserve', -v_cost, v_cost, format('sms:reserve:%s:%s', c.id, c.money_seq + 1), c.id, null, p_actor_id, p_actor, c.title);
  exception when sqlstate 'SM001' then
    drop table _sms_confirm;
    return jsonb_build_object('ok', false, 'reason', 'insufficient_balance', 'cost_kobo', v_cost);
  end;
  insert into public.sms_batches (campaign_id, provider_key, seq, next_attempt_at)
  select c.id, v.key, g, coalesce(p_scheduled_at, now()) from generate_series(1, ceil(v_n::numeric / v.batch_size)::integer) g;
  insert into public.sms_recipients (campaign_id, business_id, batch_id, client_id, contact_id, appointment_id, appointment_date, appointment_time, full_name, phone, body, encoding, segments, price_id, unit_price_kobo, cost_kobo)
  select c.id, c.business_id, b.id, t.client_id, t.contact_id, t.appointment_id, t.appointment_date, t.appointment_time, t.full_name, t.phone, t.body, t.encoding, t.segments, t.price_id, t.unit, t.segments::bigint * t.unit
    from _sms_confirm t join public.sms_batches b on b.campaign_id = c.id and b.seq = ((t.rn - 1) / v.batch_size) + 1;
  drop table _sms_confirm;
  update public.sms_campaigns set status = case when p_scheduled_at is null then 'queued' else 'scheduled' end, status_reason = null, scheduled_at = p_scheduled_at, provider_key = v.key,
         sender = (select i.sender from public.sms_sender_ids i where i.id = c.sender_id_id), recipient_count = v_n, excluded_count = v_matched - v_n, estimated_segments = v_segments, estimated_kobo = v_cost,
         reserved_kobo = v_cost, money_seq = money_seq + 1, confirmed_by = p_actor, confirmed_at = now(), updated_at = now() where id = c.id;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (p_actor_id, 'staff', c.business_id, case when p_scheduled_at is null then 'sms.campaign_sent' else 'sms.campaign_scheduled' end, 'sms_campaign', c.id,
          jsonb_build_object('recipients', v_n, 'segments', v_segments, 'cost_kobo', v_cost, 'purpose', c.purpose, 'by', p_actor));
  return jsonb_build_object('ok', true, 'status', case when p_scheduled_at is null then 'queued' else 'scheduled' end, 'recipients', v_n, 'segments', v_segments, 'cost_kobo', v_cost);
end $$;

-- 3. Money at the end of a campaign -----------------------------------------------------------------------------------------------
-- Caller holds the campaign lock. Releases whatever no open or uncertain recipient still needs.
create or replace function public._sms_finalize(p_campaign uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype; n record; v_release bigint;
begin
  select * into c from public.sms_campaigns where id = p_campaign for update;
  select count(*) filter (where status in ('queued', 'submitted')) as open, count(*) filter (where status = 'unknown') as unknown, count(*) filter (where accepted_at is not null) as accepted,
         coalesce(sum(cost_kobo) filter (where status = 'unknown'), 0) as held into n from public.sms_recipients where campaign_id = c.id;
  if n.open > 0 then return; end if;
  v_release := c.reserved_kobo - n.held;
  if v_release > 0 then
    perform public._sms_wallet_post(c.business_id, 'release', v_release, -v_release, format('sms:release:%s:%s', c.id, c.money_seq + 1), c.id, null, null, 'System', c.title);
  end if;
  update public.sms_campaigns set reserved_kobo = reserved_kobo - greatest(v_release, 0), money_seq = money_seq + 1, finished_at = coalesce(finished_at, now()), updated_at = now(),
         status = case when n.unknown > 0 then 'needs_reconciliation' when c.status_reason = 'cancelled' then 'cancelled' when n.accepted = 0 then 'failed' else 'completed' end
   where id = c.id;
end $$;

-- Charge what the provider accepted, never more than was reserved for it. Caller holds the campaign lock.
create or replace function public._sms_charge(p_campaign uuid, p_amount bigint, p_actor_id uuid default null, p_actor text default 'System', p_reason text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype;
begin
  if p_amount <= 0 then return; end if;
  update public.sms_campaigns set reserved_kobo = reserved_kobo - p_amount, charged_kobo = charged_kobo + p_amount, money_seq = money_seq + 1, updated_at = now() where id = p_campaign returning * into c;
  perform public._sms_wallet_post(c.business_id, 'charge', 0, -p_amount, format('sms:charge:%s:%s', c.id, c.money_seq), c.id, null, p_actor_id, p_actor, coalesce(p_reason, c.title));
end $$;

create or replace function public._sms_provider_cost(p_price uuid, p_segments integer) returns bigint
language sql stable security definer set search_path = public, pg_temp as $$
  select round(p.provider_cost_kobo::numeric * p_segments * (10000 + p.provider_vat_bps) / 10000)::bigint from public.sms_prices p where p.id = p_price
$$;

-- 4. Delivery reports ----------------------------------------------------------------------------------------------------------------
create or replace function public._sms_apply_delivery(p_recipient uuid, p_status text, p_raw text, p_reason text, p_at timestamptz) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.sms_recipients%rowtype; c public.sms_campaigns%rowtype; v_refund boolean;
begin
  select * into r from public.sms_recipients where id = p_recipient;
  select * into c from public.sms_campaigns where id = r.campaign_id for update;
  select * into r from public.sms_recipients where id = p_recipient for update;
  if r.accepted_at is null then return; end if;
  if p_status is null or r.status = 'delivered' then
    if r.status <> 'delivered' then update public.sms_recipients set provider_status = p_raw, updated_at = now() where id = r.id; end if;
    return; -- "delivered" is final: a late failure report does not undo it
  end if;
  update public.sms_recipients set status = p_status, provider_status = p_raw, reason = case when p_status = 'delivered' then null else coalesce(p_reason, 'not_delivered') end,
         delivered_at = case when p_status = 'delivered' then coalesce(p_at, now()) end, updated_at = now() where id = r.id;
  if p_status = 'delivered' or r.refunded_kobo > 0 or r.charged_kobo = 0 then return; end if;
  -- An undelivered message is refunded only where the provider does not charge for it.
  select not charges_undelivered into v_refund from public.sms_providers where key = c.provider_key;
  if v_refund then
    perform public._sms_wallet_post(c.business_id, 'refund', r.charged_kobo, 0, 'sms:refund:' || r.id, c.id, null, null, 'System', 'Message not delivered');
    update public.sms_recipients set refunded_kobo = r.charged_kobo, provider_cost_kobo = 0 where id = r.id;
    update public.sms_campaigns set refunded_kobo = refunded_kobo + r.charged_kobo where id = c.id;
  end if;
end $$;

create or replace function public.sms_record_delivery(p_provider text, p_event_id text, p_message_id text, p_raw text, p_status text, p_reason text, p_at timestamptz, p_source text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id bigint; v_r uuid;
begin
  select r.id into v_r from public.sms_recipients r join public.sms_campaigns c on c.id = r.campaign_id where r.provider_message_id = p_message_id and c.provider_key = p_provider
     for update of c; -- before the event row, whose foreign key would otherwise hold the recipient first
  insert into public.sms_delivery_events (provider_key, event_id, provider_message_id, recipient_id, raw_status, status, reason, occurred_at, source)
  values (p_provider, p_event_id, p_message_id, v_r, left(p_raw, 80), p_status, left(p_reason, 200), p_at, p_source) on conflict do nothing returning id into v_id;
  -- Reported before our own request was recorded (v_r null): sms_finish_batch or sms_match_reports applies it later.
  if v_id is not null and v_r is not null then perform public._sms_apply_delivery(v_r, p_status, left(p_raw, 80), left(p_reason, 200), p_at); end if;
  if p_source = 'webhook' then
    insert into public.sms_provider_health as h (provider_key, last_webhook_at) values (p_provider, now()) on conflict (provider_key) do update set last_webhook_at = now();
  end if;
  return jsonb_build_object('ok', true, 'matched', v_r is not null) || case when v_id is null then '{"duplicate": true}'::jsonb else '{}'::jsonb end;
end $$;

-- A report and our own record of the same message can be written at the same instant, each unable to see the other. This closes that gap.
create or replace function public.sms_match_reports() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare e record; n integer := 0;
begin
  perform pg_advisory_xact_lock(hashtext('sms_worker'));
  for e in select d.id, d.status, d.raw_status, d.reason, d.occurred_at, r.id as rid, r.campaign_id from public.sms_delivery_events d join public.sms_recipients r on r.provider_message_id = d.provider_message_id
             join public.sms_campaigns c on c.id = r.campaign_id and c.provider_key = d.provider_key where d.recipient_id is null order by d.id limit 200 loop
    perform 1 from public.sms_campaigns where id = e.campaign_id for update skip locked;
    if not found then continue; end if;
    update public.sms_delivery_events set recipient_id = e.rid where id = e.id and recipient_id is null;
    if found then perform public._sms_apply_delivery(e.rid, e.status, e.raw_status, e.reason, e.occurred_at); n := n + 1; end if;
  end loop;
  return n;
end $$;

create or replace function public.sms_poll_due(p_limit integer default 50) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v jsonb;
begin
  with due as (
    select r.id, r.provider_message_id, c.provider_key from public.sms_recipients r join public.sms_campaigns c on c.id = r.campaign_id join public.sms_providers p on p.key = c.provider_key
     where r.status = 'accepted' and r.provider_message_id is not null and p.supports_delivery_reports and p.status <> 'disabled' and r.polls < 6
       and coalesce(r.last_polled_at, r.accepted_at) < now() - (interval '30 minutes' * power(2, r.polls)) order by r.accepted_at limit least(greatest(p_limit, 1), 200) for update of r skip locked
  ), u as (update public.sms_recipients r set polls = r.polls + 1, last_polled_at = now() from due where r.id = due.id returning due.*)
  select coalesce(jsonb_agg(to_jsonb(u)), '[]'::jsonb) into v from u;
  return v;
end $$;

-- 5. The queue -------------------------------------------------------------------------------------------------------------------------
-- Settle what happened to the recipients of a batch whose request ended (or was lost). Caller holds campaign and batch.
create or replace function public._sms_close_attempt(p_batch uuid, p_error text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare b public.sms_batches%rowtype; c public.sms_campaigns%rowtype; s public.sms_platform_settings%rowtype; v_open integer; v_unknown integer; v_safe boolean;
begin
  select * into b from public.sms_batches where id = p_batch; select * into c from public.sms_campaigns where id = b.campaign_id; select * into s from public.sms_platform_settings;
  select c.route = any (idempotent_routes) into v_safe from public.sms_providers where key = b.provider_key;
  -- Still 'submitted' here = nobody can say whether the provider took it.
  update public.sms_recipients set maybe_sent_at = coalesce(maybe_sent_at, now()), updated_at = now(), reason = 'no_answer', status = case when v_safe then 'queued' else 'unknown' end where batch_id = b.id and status = 'submitted';
  update public.sms_recipients set status = 'unknown', reason = 'no_answer', updated_at = now()
   where batch_id = b.id and status = 'queued' and maybe_sent_at is not null and (b.attempts >= s.max_attempts or maybe_sent_at < now() - interval '23 hours' or c.status_reason = 'cancelled');
  update public.sms_recipients set status = case when c.status_reason = 'cancelled' then 'cancelled' else 'failed' end, reason = case when c.status_reason = 'cancelled' then 'cancelled' else 'retry_limit' end, updated_at = now()
   where batch_id = b.id and status = 'queued' and maybe_sent_at is null and (b.attempts >= s.max_attempts or c.status_reason = 'cancelled');
  select count(*) filter (where status = 'queued'), count(*) filter (where status = 'unknown') into v_open, v_unknown from public.sms_recipients where batch_id = b.id;
  update public.sms_batches set last_error = left(p_error, 300), updated_at = now(), lease_until = null,
         status = case when v_open > 0 then 'queued' when v_unknown > 0 then 'unknown' else 'done' end,
         lease_token = case when v_open > 0 then null else lease_token end, -- kept on 'unknown', so a late answer can still be recorded
         next_attempt_at = case when v_open > 0 then now() + least(interval '30 seconds' * power(2, attempts), interval '30 minutes') else next_attempt_at end where id = b.id;
  perform public._sms_finalize(c.id);
end $$;

-- Worker died: a lease that never started sending goes back; one that had started is treated as unanswered.
create or replace function public._sms_recover() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare x record; b public.sms_batches%rowtype; n integer := 0;
begin
  for x in select id, campaign_id from public.sms_batches where status in ('leased', 'submitting') and lease_until < now() order by lease_until limit 100 loop
    perform 1 from public.sms_campaigns where id = x.campaign_id for update skip locked;
    if not found then continue; end if;
    select * into b from public.sms_batches where id = x.id and status in ('leased', 'submitting') and lease_until < now() for update;
    if not found then continue; end if;
    n := n + 1;
    if b.status = 'leased' then update public.sms_batches set status = 'queued', attempts = attempts - 1, lease_token = null, lease_until = null, next_attempt_at = now(), updated_at = now() where id = b.id;
    else perform public._sms_close_attempt(b.id, 'The worker stopped before an answer was recorded'); end if;
  end loop;
  -- Never started within the allowed delay: a message this late may no longer be true, so it is not sent.
  for x in select c.id from public.sms_campaigns c, public.sms_platform_settings s where c.status in ('scheduled', 'queued') and c.started_at is null
             and coalesce(c.scheduled_at, c.confirmed_at) + make_interval(hours => s.max_start_delay_hours) < now() for update of c skip locked loop
    update public.sms_recipients set status = 'failed', reason = 'too_late', updated_at = now() where campaign_id = x.id and status = 'queued';
    update public.sms_batches set status = 'cancelled', updated_at = now() where campaign_id = x.id and status in ('queued', 'leased');
    update public.sms_campaigns set status_reason = 'too_late' where id = x.id;
    perform public._sms_finalize(x.id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Null, or why this person must no longer get this message.
create or replace function public._sms_recheck(r public.sms_recipients, p_purpose text, p_segment text) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v text; v_today text; v_now text;
begin
  v := public._sms_eligibility(r.business_id, r.phone, r.client_id, p_purpose);
  if v <> 'eligible' then return v; end if;
  if r.client_id is not null and not exists (select 1 from public.clients c where c.id = r.client_id and public.sms_normalize_phone(c.phone) = r.phone) and r.appointment_id is null then return 'phone_changed'; end if;
  if p_segment in ('upcoming_appointments', 'missed_appointments') then
    select to_char(now() at time zone tz, 'YYYY-MM-DD'), to_char(now() at time zone tz, 'HH24:MI') into v_today, v_now
      from (select coalesce(nullif(timezone, ''), 'Africa/Lagos') as tz from public.businesses where id = r.business_id) b;
    if not exists (select 1 from public.appointments a where a.id = r.appointment_id and a.business_id = r.business_id and a.date is not distinct from r.appointment_date and a.time is not distinct from r.appointment_time
         and a.cancelled_at is null and a.completed_at is null
         and (p_segment = 'missed_appointments' or (a.status in ('pending', 'confirmed') and (a.date > v_today or (a.date = v_today and (a.time !~ '^\d{2}:\d{2}$' or a.time > v_now)))))) then return 'appointment_changed'; end if;
  elsif p_segment = 'outstanding_balance' then
    if not exists (select 1 from public.debts d where d.business_id = r.business_id and d.client_id = r.client_id and d.direction = 'owes_us' and coalesce(d.status, '') <> 'paid' and coalesce(d.balance, 0) > 0) then return 'balance_paid'; end if;
  elsif p_segment = 'refill_due' then
    if not exists (select 1 from public.client_refill_dates d where d.business_id = r.business_id and d.client_id = r.client_id) then return 'no_longer_due'; end if;
  end if;
  return null;
end $$;

-- p_allow_live: the server's own switch (SMS_LIVE_SENDING). Without it a live provider's batches stay where they are.
create or replace function public.sms_claim_batches(p_worker text, p_limit integer default 4, p_allow_live boolean default false) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.sms_platform_settings%rowtype; v public.sms_providers%rowtype; c public.sms_campaigns%rowtype; b public.sms_batches%rowtype; r public.sms_recipients%rowtype;
  v_out jsonb := '[]'::jsonb; v_why text; v_n integer; v_window boolean; v_guard integer := 0; v_token uuid;
begin
  perform pg_advisory_xact_lock(hashtext('sms_worker'));
  perform public._sms_recover();
  select * into s from public.sms_platform_settings;
  if not s.sending_enabled then return v_out; end if;
  v_window := (now() at time zone 'Africa/Lagos')::time between s.promo_start and s.promo_end;
  for v in select * from public.sms_providers where status = 'sandbox' or (status = 'live' and p_allow_live) order by key for no key update skip locked loop
    if v.rate_window_start is null or v.rate_window_start < now() - interval '1 minute' then v.rate_window_start := now(); v.rate_used := 0; end if;
    while jsonb_array_length(v_out) < least(greatest(p_limit, 1), 20) and v_guard < 200 loop
      v_guard := v_guard + 1;
      -- The campaign served longest ago goes first, so a large campaign cannot hold up a small one.
      select k.* into c from public.sms_campaigns k where k.status in ('scheduled', 'queued', 'sending') and k.provider_key = v.key and (k.scheduled_at is null or k.scheduled_at <= now())
         and (k.route = 'transactional' or v_window) and exists (select 1 from public.sms_batches q where q.campaign_id = k.id and q.status = 'queued' and q.next_attempt_at <= now())
       order by k.last_claimed_at nulls first, k.confirmed_at limit 1 for update skip locked;
      exit when not found;
      v_why := public._sms_send_problem(c.business_id, c.sender_id_id, c.route, c.provider_key);
      if v_why is not null then update public.sms_campaigns set status = 'paused', status_reason = v_why, updated_at = now() where id = c.id; continue; end if;
      select * into b from public.sms_batches where campaign_id = c.id and status = 'queued' and next_attempt_at <= now() order by next_attempt_at, seq limit 1 for update;
      if not found then continue; end if;
      for r in select * from public.sms_recipients where batch_id = b.id and status = 'queued' loop
        -- A possibly sent message may be repeated only inside the provider's own window for the key.
        v_why := case when r.maybe_sent_at < now() - interval '23 hours' then 'no_answer' else public._sms_recheck(r, c.purpose, c.segment ->> 'type') end;
        if v_why is not null then
          update public.sms_recipients set status = case when maybe_sent_at is null then 'skipped' else 'unknown' end, reason = v_why, updated_at = now() where id = r.id;
        end if;
      end loop;
      select count(*) into v_n from public.sms_recipients where batch_id = b.id and status = 'queued';
      if v_n = 0 then
        update public.sms_batches set status = case when exists (select 1 from public.sms_recipients where batch_id = b.id and status = 'unknown') then 'unknown' else 'done' end, updated_at = now() where id = b.id;
        update public.sms_campaigns set started_at = coalesce(started_at, now()), last_claimed_at = clock_timestamp() where id = c.id;
        perform public._sms_finalize(c.id);
        continue;
      end if;
      exit when v.rate_used > 0 and v.rate_used + v_n > v.requests_per_minute;
      v.rate_used := v.rate_used + v_n; v_token := gen_random_uuid();
      update public.sms_batches set status = 'leased', attempts = attempts + 1, lease_token = v_token, lease_until = now() + make_interval(secs => s.lease_seconds), worker = left(p_worker, 80), updated_at = now() where id = b.id;
      update public.sms_campaigns set status = 'sending', started_at = coalesce(started_at, now()), last_claimed_at = clock_timestamp(), updated_at = now() where id = c.id;
      v_out := v_out || jsonb_build_object('batch_id', b.id, 'token', v_token, 'route', c.route, 'sender', c.sender,
        'provider', jsonb_build_object('key', v.key, 'status', v.status, 'base_url', v.base_url, 'secret_name', v.secret_name),
        'recipients', (select jsonb_agg(jsonb_build_object('id', q.id, 'phone', q.phone, 'body', q.body, 'segments', q.segments)) from public.sms_recipients q where q.batch_id = b.id and q.status = 'queued'));
    end loop;
    update public.sms_providers set rate_window_start = v.rate_window_start, rate_used = v.rate_used where key = v.key;
  end loop;
  return v_out;
end $$;

-- The last moment to stop: false when the campaign was paused or cancelled, or the lease was lost.
create or replace function public.sms_begin_batch(p_batch uuid, p_token uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype; b public.sms_batches%rowtype; v_on boolean;
begin
  select k.* into c from public.sms_campaigns k join public.sms_batches q on q.campaign_id = k.id where q.id = p_batch for update of k;
  select * into b from public.sms_batches where id = p_batch for update;
  if b.status is distinct from 'leased' or b.lease_token is distinct from p_token or b.lease_until < now() then return false; end if;
  select sending_enabled into v_on from public.sms_platform_settings;
  if c.status <> 'sending' or not v_on then
    update public.sms_batches set status = 'queued', attempts = attempts - 1, lease_token = null, lease_until = null, updated_at = now() where id = b.id;
    return false;
  end if;
  update public.sms_batches set status = 'submitting', lease_until = now() + make_interval(secs => (select lease_seconds from public.sms_platform_settings)), updated_at = now() where id = b.id;
  update public.sms_recipients set status = 'submitted', updated_at = now() where batch_id = b.id and status = 'queued';
  return true;
end $$;

-- p_results: [{ recipient_id, outcome: accepted|rejected|retry|unknown, provider_message_id, billed_units, error }]. Anyone missing counts as unknown.
create or replace function public.sms_finish_batch(p_batch uuid, p_token uuid, p_results jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype; b public.sms_batches%rowtype; r public.sms_recipients%rowtype; x record; e record; v_units integer; v_total bigint := 0; v_ok integer := 0; v_error text;
begin
  select k.* into c from public.sms_campaigns k join public.sms_batches q on q.campaign_id = k.id where q.id = p_batch for update of k;
  select * into b from public.sms_batches where id = p_batch for update;
  if not found or b.lease_token is distinct from p_token or b.status not in ('submitting', 'unknown') then return jsonb_build_object('ok', false, 'reason', 'stale'); end if;
  for x in select * from jsonb_to_recordset(p_results) as t(recipient_id uuid, outcome text, provider_message_id text, billed_units integer, error text) loop
    select * into r from public.sms_recipients where id = x.recipient_id and batch_id = b.id and status in ('submitted', 'unknown') for update;
    if not found then continue; end if;
    if x.outcome = 'accepted' and nullif(x.provider_message_id, '') is not null then
      v_units := greatest(coalesce(x.billed_units, r.segments), 0);
      update public.sms_recipients set status = 'accepted', reason = null, accepted_at = now(), provider_message_id = x.provider_message_id, billed_segments = v_units,
             charged_kobo = least(v_units, r.segments)::bigint * r.unit_price_kobo, provider_cost_kobo = public._sms_provider_cost(r.price_id, v_units), updated_at = now() where id = r.id;
      v_total := v_total + least(v_units, r.segments)::bigint * r.unit_price_kobo; v_ok := v_ok + 1;
    elsif x.outcome = 'rejected' then
      update public.sms_recipients set status = case when x.error = 'dnd' then 'skipped' else 'rejected' end, reason = left(coalesce(x.error, 'rejected'), 200), updated_at = now() where id = r.id;
      v_error := coalesce(v_error, x.error);
    elsif x.outcome = 'retry' and r.status = 'submitted' then
      update public.sms_recipients set status = 'queued', reason = left(x.error, 200), updated_at = now() where id = r.id;
      v_error := coalesce(v_error, x.error);
    else v_error := coalesce(v_error, x.error); end if;
  end loop;
  perform public._sms_charge(c.id, v_total);
  for e in select d.id, d.status, d.raw_status, d.reason, d.occurred_at, q.id as rid from public.sms_delivery_events d join public.sms_recipients q on q.batch_id = b.id and q.provider_message_id = d.provider_message_id
            where d.provider_key = b.provider_key and d.recipient_id is null order by d.id loop
    update public.sms_delivery_events set recipient_id = e.rid where id = e.id;
    perform public._sms_apply_delivery(e.rid, e.status, e.raw_status, e.reason, e.occurred_at);
  end loop;
  perform public._sms_close_attempt(b.id, v_error);
  insert into public.sms_provider_health as h (provider_key, last_success_at, last_error_at, last_error)
  values (b.provider_key, case when v_ok > 0 then now() end, case when v_error is not null then now() end, left(v_error, 200))
  on conflict (provider_key) do update set last_success_at = coalesce(excluded.last_success_at, h.last_success_at), last_error_at = coalesce(excluded.last_error_at, h.last_error_at), last_error = coalesce(excluded.last_error, h.last_error);
  return jsonb_build_object('ok', true, 'accepted', v_ok);
end $$;

-- 6. What a person can do to a confirmed campaign ---------------------------------------------------------------------------------------
create or replace function public.sms_campaign_action(p_business uuid, p_id uuid, p_action text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype; v_problem text;
begin
  perform public._sms_require(p_business, 'canSendSms');
  select * into c from public.sms_campaigns where id = p_id and business_id = p_business for update;
  if not found then raise exception 'That campaign was not found.' using errcode = 'P0002'; end if;
  if c.purpose = 'health' then perform public._sms_require(p_business, 'canSendHealthSms'); end if;
  if p_action = 'pause' and c.status in ('scheduled', 'queued', 'sending') then
    update public.sms_campaigns set status = 'paused', status_reason = 'paused_by_user', updated_at = now() where id = c.id;
  elsif p_action = 'resume' and c.status = 'paused' then
    v_problem := public._sms_send_problem(c.business_id, c.sender_id_id, c.route, c.provider_key);
    if v_problem is not null then return jsonb_build_object('ok', false, 'reason', v_problem); end if;
    update public.sms_campaigns set status = case when started_at is not null then 'sending' when scheduled_at > now() then 'scheduled' else 'queued' end, status_reason = null, updated_at = now() where id = c.id;
  elsif p_action = 'cancel' and c.status in ('scheduled', 'queued', 'sending', 'paused') then
    -- What the provider may already have stays as it is; everything else stops and its money is released.
    update public.sms_campaigns set status = 'cancelled', status_reason = 'cancelled', updated_at = now() where id = c.id;
    update public.sms_recipients set status = case when maybe_sent_at is null then 'cancelled' else 'unknown' end, reason = 'cancelled', updated_at = now() where campaign_id = c.id and status = 'queued';
    update public.sms_batches set status = 'cancelled', updated_at = now() where campaign_id = c.id and status in ('queued', 'leased');
    perform public._sms_finalize(c.id);
  elsif p_action = 'edit' and c.status in ('scheduled', 'paused') and c.started_at is null then
    -- Back to a draft: nothing was sent, so its recipients and queue are removed and its money released.
    delete from public.sms_recipients where campaign_id = c.id; delete from public.sms_batches where campaign_id = c.id;
    perform public._sms_wallet_post(c.business_id, 'release', c.reserved_kobo, -c.reserved_kobo, format('sms:release:%s:%s', c.id, c.money_seq + 1), c.id, null, auth.uid(), public._sms_actor(p_business), 'Returned to draft');
    update public.sms_campaigns set status = 'draft', status_reason = null, scheduled_at = null, reserved_kobo = 0, money_seq = money_seq + 1, version = version + 1, recipient_count = 0, excluded_count = 0, estimated_segments = 0, estimated_kobo = 0, updated_at = now() where id = c.id;
  else raise exception 'This campaign can no longer be changed that way.' using errcode = '55000'; end if;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata) values (auth.uid(), 'staff', p_business, 'sms.campaign_' || p_action, 'sms_campaign', c.id, jsonb_build_object('by', public._sms_actor(p_business)));
  return jsonb_build_object('ok', true, 'status', (select status from public.sms_campaigns where id = c.id));
end $$;

-- 7. Reports ------------------------------------------------------------------------------------------------------------------------------
create or replace function public._sms_campaign_json(c public.sms_campaigns, p_content boolean) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', c.id, 'title', c.title, 'purpose', c.purpose, 'route', c.route, 'sender', coalesce(c.sender, (select i.sender from public.sms_sender_ids i where i.id = c.sender_id_id)), 'sender_id', c.sender_id_id,
    'status', c.status, 'status_reason', c.status_reason, 'scheduled_at', c.scheduled_at, 'created_at', c.created_at, 'created_by', c.created_by, 'confirmed_at', c.confirmed_at, 'confirmed_by', c.confirmed_by,
    'started_at', c.started_at, 'finished_at', c.finished_at, 'segment_type', c.segment ->> 'type', 'recipients', c.recipient_count, 'excluded', c.excluded_count, 'estimated_segments', c.estimated_segments, 'estimated_kobo', c.estimated_kobo,
    'reserved_kobo', c.reserved_kobo, 'charged_kobo', c.charged_kobo, 'refunded_kobo', c.refunded_kobo, 'content_hidden', not p_content)
    || case when p_content then jsonb_build_object('body', c.body, 'fallback_name', c.fallback_name, 'segment', c.segment) else '{}'::jsonb end
    || (select jsonb_build_object('waiting', count(*) filter (where r.status in ('queued', 'submitted')), 'accepted', count(*) filter (where r.accepted_at is not null), 'awaiting_report', count(*) filter (where r.status = 'accepted'),
          'delivered', count(*) filter (where r.status = 'delivered'), 'failed', count(*) filter (where r.status in ('failed', 'rejected')), 'skipped', count(*) filter (where r.status = 'skipped'),
          'unknown', count(*) filter (where r.status = 'unknown'), 'cancelled', count(*) filter (where r.status = 'cancelled'), 'billed_segments', coalesce(sum(least(r.billed_segments, r.segments)) filter (where r.charged_kobo > 0), 0))
          from public.sms_recipients r where r.campaign_id = c.id)
$$;

create or replace function public.sms_campaign_list(p_business uuid, p_filters jsonb default '{}'::jsonb, p_limit integer default 20, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb; v_content boolean := public.sms_can(p_business, 'canSendSms'); f jsonb := coalesce(p_filters, '{}'::jsonb); v_health boolean := public.sms_can(p_business, 'canSendHealthSms');
begin
  perform public._sms_require(p_business, 'canViewSms');
  with m as (select c.* from public.sms_campaigns c where c.business_id = p_business
     and (coalesce(f ->> 'search', '') = '' or position(lower(f ->> 'search') in lower(c.title)) > 0)
     and (coalesce(f ->> 'status', '') = '' or c.status = f ->> 'status' or (f ->> 'status' = 'pending' and c.status in ('queued', 'sending', 'paused')))
     and (coalesce(f ->> 'route', '') = '' or c.route = f ->> 'route')
     and (coalesce(f ->> 'sender_id', '') = '' or c.sender_id_id::text = f ->> 'sender_id')
     and (coalesce(f ->> 'from', '') = '' or c.created_at >= (f ->> 'from')::timestamptz) and (coalesce(f ->> 'to', '') = '' or c.created_at < (f ->> 'to')::timestamptz))
  select jsonb_build_object('total', (select count(*) from m), 'rows', coalesce((select jsonb_agg(public._sms_campaign_json(p, v_content and (p.purpose <> 'health' or v_health)) order by p.created_at desc)
    from (select * from m order by created_at desc limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0)) p), '[]'::jsonb)) into v;
  return v;
end $$;

create or replace function public.sms_campaign_detail(p_business uuid, p_id uuid, p_status text default null, p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype; v_full boolean;
begin
  perform public._sms_require(p_business, 'canViewSms');
  select * into c from public.sms_campaigns where id = p_id and business_id = p_business;
  if not found then raise exception 'That campaign was not found.' using errcode = 'P0002'; end if;
  v_full := public.sms_can(p_business, 'canSendSms') and (c.purpose <> 'health' or public.sms_can(p_business, 'canSendHealthSms'));
  return jsonb_build_object('campaign', public._sms_campaign_json(c, v_full),
    'found', (select count(*) from public.sms_recipients r where r.campaign_id = c.id and (p_status is null or r.status = p_status)),
    'recipients', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', case when v_full then r.full_name end, 'phone', case when v_full then r.phone else public._sms_mask_phone(r.phone) end, 'message', case when v_full then r.body end,
        'status', r.status, 'reason', r.reason, 'provider_status', r.provider_status, 'segments', r.segments, 'charged_kobo', r.charged_kobo, 'refunded_kobo', r.refunded_kobo, 'accepted_at', r.accepted_at, 'delivered_at', r.delivered_at) order by r.full_name, r.phone)
      from (select * from public.sms_recipients q where q.campaign_id = c.id and (p_status is null or q.status = p_status) order by q.full_name, q.phone limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) r), '[]'::jsonb));
end $$;

create or replace function public.sms_campaign_export(p_business uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype;
begin
  perform public._sms_require(p_business, 'canExportSms');
  select * into c from public.sms_campaigns where id = p_id and business_id = p_business;
  if not found then raise exception 'That campaign was not found.' using errcode = 'P0002'; end if;
  if c.purpose = 'health' then perform public._sms_require(p_business, 'canSendHealthSms'); end if;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), 'staff', p_business, 'sms.campaign_exported', 'sms_campaign', c.id, jsonb_build_object('recipients', c.recipient_count, 'by', public._sms_actor(p_business)));
  -- The message text is left out: with a name beside it, it can say more about a person than a report needs.
  return jsonb_build_object('title', c.title, 'rows', coalesce((select jsonb_agg(jsonb_build_object('name', r.full_name, 'phone', r.phone, 'status', r.status, 'reason', r.reason, 'segments', r.segments,
     'charged_kobo', r.charged_kobo, 'refunded_kobo', r.refunded_kobo, 'accepted_at', r.accepted_at, 'delivered_at', r.delivered_at) order by r.full_name, r.phone) from public.sms_recipients r where r.campaign_id = c.id), '[]'::jsonb));
end $$;

create or replace function public.sms_dashboard(p_business uuid, p_from timestamptz default null, p_to timestamptz default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require(p_business, 'canViewSms');
  return (select jsonb_build_object('attempted', count(*) filter (where r.accepted_at is not null or r.status in ('failed', 'rejected', 'unknown', 'submitted')), 'accepted', count(*) filter (where r.accepted_at is not null),
      'delivered', count(*) filter (where r.status = 'delivered'), 'undelivered', count(*) filter (where r.accepted_at is not null and r.status in ('failed', 'rejected')), 'failed', count(*) filter (where r.status in ('failed', 'rejected')),
      'awaiting_report', count(*) filter (where r.status = 'accepted'), 'segments', coalesce(sum(least(r.billed_segments, r.segments)) filter (where r.charged_kobo > 0), 0), 'spent_kobo', coalesce(sum(r.charged_kobo - r.refunded_kobo), 0))
      from public.sms_recipients r join public.sms_campaigns c on c.id = r.campaign_id where c.business_id = p_business and (p_from is null or c.confirmed_at >= p_from) and (p_to is null or c.confirmed_at < p_to))
    || (select jsonb_build_object('campaigns_completed', count(*) filter (where status = 'completed'), 'campaigns_pending', count(*) filter (where status in ('queued', 'sending', 'paused', 'needs_reconciliation')),
      'campaigns_failed', count(*) filter (where status = 'failed'), 'campaigns_total', count(*)) from public.sms_campaigns c where c.business_id = p_business and c.status <> 'draft' and (p_from is null or c.confirmed_at >= p_from) and (p_to is null or c.confirmed_at < p_to))
    || jsonb_build_object('campaigns_scheduled', (select count(*) from public.sms_campaigns where business_id = p_business and status = 'scheduled'), 'drafts', (select count(*) from public.sms_campaigns where business_id = p_business and status = 'draft'),
      'available_kobo', coalesce((select available_kobo from public.sms_wallets where business_id = p_business), 0), 'reserved_kobo', coalesce((select reserved_kobo from public.sms_wallets where business_id = p_business), 0),
      'recent', public.sms_campaign_list(p_business, '{}'::jsonb, 5, 0) -> 'rows');
end $$;

-- Reserved money must also equal what the campaigns say they hold.
create or replace function public.sms_wallet_mismatches() returns table (business_id uuid, problem text)
language sql stable security definer set search_path = public, pg_temp as $$
  select w.business_id, 'balance differs from ledger' from public.sms_wallets w
    left join (select t.business_id, sum(t.available_delta_kobo) a, sum(t.reserved_delta_kobo) r from public.sms_wallet_transactions t group by 1) l on l.business_id = w.business_id
   where w.available_kobo <> coalesce(l.a, 0) or w.reserved_kobo <> coalesce(l.r, 0)
  union all
  select w.business_id, 'reserved money differs from campaigns' from public.sms_wallets w
    left join (select c.business_id, sum(c.reserved_kobo) r from public.sms_campaigns c group by 1) k on k.business_id = w.business_id where w.reserved_kobo <> coalesce(k.r, 0)
$$;

-- 8. The clock ------------------------------------------------------------------------------------------------------------------------------
create or replace function public.sms_tick() returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_url text; v_secret text;
begin
  if not (select sending_enabled from public.sms_platform_settings) and not exists (select 1 from public.sms_batches where status in ('leased', 'submitting')) then return 'off'; end if;
  if not exists (select 1 from public.sms_batches b join public.sms_campaigns c on c.id = b.campaign_id where (b.status = 'queued' and b.next_attempt_at <= now() and c.status in ('scheduled', 'queued', 'sending')) or b.status in ('leased', 'submitting'))
     and not exists (select 1 from public.sms_recipients where status = 'accepted' and polls < 6 and accepted_at > now() - interval '5 days') then return 'idle'; end if;
  if to_regclass('vault.decrypted_secrets') is null or to_regnamespace('net') is null then return 'not_configured'; end if;
  execute 'select max(decrypted_secret) filter (where name = ''sms_worker_url''), max(decrypted_secret) filter (where name = ''sms_worker_secret'') from vault.decrypted_secrets' into v_url, v_secret;
  if v_url is null or v_secret is null or v_url !~ '^https://' then return 'not_configured'; end if;
  execute 'select net.http_post(url := $1, headers := jsonb_build_object(''Authorization'', ''Bearer '' || $2, ''Content-Type'', ''application/json''), body := ''{}''::jsonb, timeout_milliseconds := 55000)' using v_url, v_secret;
  return 'requested';
end $$;

do $schedule$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'sms-worker-tick') then perform cron.unschedule('sms-worker-tick'); end if;
    perform cron.schedule('sms-worker-tick', '* * * * *', 'select public.sms_tick()');
  end if;
end $schedule$;

select public._sms_lock_down();
do $grants$
declare f text;
begin
  foreach f in array array['sms_compose_options(uuid)', 'sms_save_draft(uuid, uuid, jsonb)', 'sms_delete_draft(uuid, uuid)', 'sms_quote_rows(uuid)', 'sms_campaign_action(uuid, uuid, text)', 'sms_campaign_list(uuid, jsonb, integer, integer)',
    'sms_campaign_detail(uuid, uuid, text, integer, integer)', 'sms_campaign_export(uuid, uuid)', 'sms_dashboard(uuid, timestamptz, timestamptz)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon'; execute 'grant execute on function public.' || f || ' to authenticated, service_role';
  end loop;
  foreach f in array array['sms_confirm_campaign(uuid, integer, uuid, text, jsonb, bigint, timestamptz)', 'sms_record_delivery(text, text, text, text, text, text, timestamptz, text)', 'sms_poll_due(integer)', 'sms_match_reports()', 'sms_claim_batches(text, integer, boolean)',
    'sms_begin_batch(uuid, uuid)', 'sms_finish_batch(uuid, uuid, jsonb)', 'sms_wallet_mismatches()', 'sms_tick()'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated'; execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $grants$;
