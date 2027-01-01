-- carehub_20270463_sms_automatic_access.sql
-- Status: applied to production 2027-01-01 with the owner's go-ahead, with Sending switched off first. Needs carehub_20270446. Safe to run again.
--         Turning Sending on opens it to every approved business with a current plan: see BULK_SMS_SIMPLIFICATION.md first.
-- Docs:  docs/bulk-sms/BULK_SMS_SIMPLIFICATION.md
-- Tests: apps/carefind/src/test/sms/smsAccess.db.test.js
--
-- WHAT
--   1. An approved business has Bulk SMS at once. _sms_access() reads businesses.status each time, so there is nothing to switch on, no list
--      to be added to and nothing that can go stale: pending and revoked have none, suspended stops it, active gives it.
--      sms_platform_settings.pilot_only is no longer read. pilot_business_ids now only means "may use a provider in test mode".
--   2. CareHub can stop one business's SMS without touching the rest of its account (sms_business_restrictions).
--   3. No campaign needs an administrator. One is held only when it asks people for a secret, when most of the business's recent messages
--      failed, or when it takes the business over review_daily_messages in 24 hours. Its money stays held until someone decides.
--   4. Saved messages (sms_templates), one record of permission for a whole audience (sms_record_consent_for), usage for administrators.
--
-- SECURITY
-- * Nothing is widened for people: every function checks the same switches as before, and every new admin function checks
--   is_platform_admin(), needs a reason and writes the audit log.
-- * Consent, opt-out, sender approval, provider state and price are still required, and are still checked again before each batch.
-- * sms_record_consent_for never touches someone who ever withdrew, opted out or asked not to be contacted: only people with no answer on
--   record. It is the same declaration as sms_record_consent, and each row says who made it, how and where the evidence is.
-- * An administrator can read a business's message only while it is held for review.
-- * A business can cancel or edit a held campaign but cannot resume it. Editing sends it through the same checks again.
-- * Buying credit needs an approved, unrestricted business and a provider that can use the credit.
--
-- CHANGES TO EXISTING OBJECTS
--   _sms_send_problem, sms_compose_options, sms_confirm_campaign, sms_campaign_action, _sms_campaign_json, sms_campaign_detail (20270425), sms_admin_wallets (20270426),
--   _sms_findings_delivery (20270441), sms_start_recharge, _sms_wallet_pay_open, sms_wallet_view, sms_admin_save_settings (20270446).
--   Each is its latest version with only what is described above changed.
--
-- ROLLBACK: release or refuse what is held, run those functions again from the files named, then drop the functions, tables and columns added
--   here. To stop all sending at once, turn Sending off in Admin, Bulk SMS.

do $pre$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sms_platform_settings' and column_name = 'wallet_pay_enabled') then
    raise exception 'Apply carehub_20270446_sms_wallet_pay first'; end if;
end $pre$;

alter table public.sms_platform_settings add column if not exists review_daily_messages integer not null default 10000 check (review_daily_messages between 100 and 1000000);
alter table public.sms_campaigns add column if not exists review_reason text check (review_reason in ('asks_for_secret', 'many_failures', 'unusual_volume'));
alter table public.sms_campaigns add column if not exists reviewed_at timestamptz;
alter table public.sms_campaigns add column if not exists reviewed_by text;
comment on column public.sms_platform_settings.pilot_only is 'Not read since carehub_20270463: approval of the business decides.';
comment on column public.sms_platform_settings.pilot_business_ids is 'Businesses that may use a provider in test mode.';

-- One row for each time a business's SMS was stopped. The reason is for administrators; the business is told to contact CareHub.
create table if not exists public.sms_business_restrictions (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses(id) on delete cascade,
  reason        text not null check (length(btrim(reason)) >= 10),
  created_by    text not null,
  created_at    timestamptz not null default now(),
  lifted_at     timestamptz,
  lifted_by     text,
  lift_reason   text
);
create unique index if not exists sms_business_restrictions_active on public.sms_business_restrictions (business_id) where lifted_at is null;

create table if not exists public.sms_templates (
  id          uuid primary key,
  business_id uuid not null references public.businesses(id) on delete cascade,
  name        text not null check (length(btrim(name)) between 2 and 60),
  body        text not null check (length(btrim(body)) between 1 and 1000),
  created_by  text not null,
  updated_at  timestamptz not null default now()
);
create unique index if not exists sms_templates_name on public.sms_templates (business_id, lower(btrim(name)));

-- 1. Access ------------------------------------------------------------------------------------------------------------------------
-- active, pending, rejected, suspended, restricted (SMS only, by CareHub) or plan_ended.
create or replace function public._sms_access(p_business uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select case b.status when 'active' then
      case when exists (select 1 from public.sms_business_restrictions r where r.business_id = b.id and r.lifted_at is null) then 'restricted'
           when public.plan_state(b.plan_expires_at) = 'restricted' then 'plan_ended' else 'active' end
      when 'pending' then 'pending' when 'suspended' then 'suspended' else 'rejected' end
    from public.businesses b where b.id = p_business), 'rejected')
$$;

-- Credit is sold only to a business that could use it: real messages, or a test business while the provider is in test mode.
create or replace function public._sms_can_buy(p_business uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public._sms_access(p_business) = 'active' and exists (select 1 from public.sms_platform_settings s join public.sms_providers v on v.key = s.default_provider
    where v.status = 'live' or p_business = any (s.pilot_business_ids))
$$;

-- Null, or the first reason nothing may be sent. One rule for the composer, the confirmation and the worker.
create or replace function public._sms_send_problem(p_business uuid, p_sender uuid, p_route text, p_provider text) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_access text := public._sms_access(p_business); s public.sms_platform_settings%rowtype; v public.sms_providers%rowtype;
begin
  if v_access <> 'active' then return case v_access when 'restricted' then 'sms_restricted' when 'plan_ended' then 'plan_ended' else 'business_' || v_access end; end if;
  select * into s from public.sms_platform_settings;
  if not s.sending_enabled then return 'sending_disabled'; end if;
  select * into v from public.sms_providers where key = coalesce(p_provider, s.default_provider);
  if not found or v.status = 'disabled' then return 'provider_unavailable'; end if;
  if not (p_route = any (v.routes)) then return 'route_unavailable'; end if;
  -- A test provider sends nothing but still uses SMS credit, so only CareHub's named test businesses may use it.
  if v.status = 'sandbox' and not (p_business = any (s.pilot_business_ids)) then return 'provider_testing'; end if;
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
  return jsonb_build_object('access', public._sms_access(p_business), 'business_name', b.name, 'timezone', coalesce(nullif(b.timezone, ''), 'Africa/Lagos'), 'health_body', public._sms_health_body(),
    'senders', public.sms_sender_list(p_business), 'settings', public.sms_get_settings(p_business), 'max_recipients', s.max_recipients,
    'promo_start', to_char(s.promo_start, 'HH24:MI'), 'promo_end', to_char(s.promo_end, 'HH24:MI'),
    'available_kobo', coalesce((select available_kobo from public.sms_wallets where business_id = p_business), 0),
    'templates', case when public.sms_can(p_business, 'canSendSms') then coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'body', t.body) order by lower(t.name)) from public.sms_templates t where t.business_id = p_business), '[]'::jsonb) else '[]'::jsonb end,
    'test_mode', coalesce((select status = 'sandbox' from public.sms_providers where key = s.default_provider), false),
    'problem', nullif(nullif(public._sms_send_problem(p_business, null, 'transactional', null), 'sender_missing'), 'route_unavailable'),
    'prices', jsonb_build_object('promotional', (public._sms_price(s.default_provider, 'promotional', 'any', 'any')).selling_price_kobo,
                                 'transactional', (public._sms_price(s.default_provider, 'transactional', 'any', 'any')).selling_price_kobo));
end $$;

-- 2. Sending without an approval, and the few cases that wait for one --------------------------------------------------------------------
-- Null for an ordinary campaign. Each rule is about something a customer would be harmed by, or that an account taken over would do.
create or replace function public._sms_review_reason(p_business uuid, p_body text, p_recipients integer) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when p_body ~* '\m(send|reply|share|provide|enter|give|confirm|verify|forward|submit|tell|update)\M' and p_body ~* '\m(pin|otp|bvn|cvv|passwords?|passcodes?|card (number|details?))\M' then 'asks_for_secret'
    -- Messages that ended in failure for a reason about the numbers or the wording. Too few to judge is not a reason.
    when (select count(*) >= 200 and count(*) filter (where x.status <> 'delivered') * 10 >= count(*) * 6
            from public.sms_recipients x join public.sms_campaigns c on c.id = x.campaign_id where c.business_id = p_business and c.confirmed_at > now() - interval '7 days'
             and x.status in ('delivered', 'failed', 'rejected') and coalesce(x.reason, '') not in ('retry_limit', 'too_late', 'not_sent')) then 'many_failures'
    when p_recipients + (select coalesce(sum(c.recipient_count), 0) from public.sms_campaigns c where c.business_id = p_business and c.confirmed_at > now() - interval '24 hours' and c.status not in ('draft', 'cancelled'))
         > (select s.review_daily_messages from public.sms_platform_settings s) then 'unusual_volume' end
$$;

create or replace function public.sms_confirm_campaign(p_campaign uuid, p_version integer, p_actor_id uuid, p_actor text, p_rows jsonb, p_expected_kobo bigint, p_scheduled_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype; s public.sms_platform_settings%rowtype; v public.sms_providers%rowtype; v_problem text; v_n integer; v_eligible integer; v_matched integer; v_segments integer; v_cost bigint; v_review text; v_status text;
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
  -- Paid for and queued like any other, and held only when something is out of the ordinary (_sms_review_reason).
  v_review := public._sms_review_reason(c.business_id, c.body, v_n);
  v_status := case when v_review is not null then 'paused' when p_scheduled_at is null then 'queued' else 'scheduled' end;
  update public.sms_campaigns set status = v_status, status_reason = case when v_review is not null then 'under_review' end, review_reason = v_review, reviewed_at = null, reviewed_by = null, scheduled_at = p_scheduled_at, provider_key = v.key,
         sender = (select i.sender from public.sms_sender_ids i where i.id = c.sender_id_id), recipient_count = v_n, excluded_count = v_matched - v_n, estimated_segments = v_segments, estimated_kobo = v_cost,
         reserved_kobo = v_cost, money_seq = money_seq + 1, confirmed_by = p_actor, confirmed_at = now(), updated_at = now() where id = c.id;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (p_actor_id, 'staff', c.business_id, case when p_scheduled_at is null then 'sms.campaign_sent' else 'sms.campaign_scheduled' end, 'sms_campaign', c.id,
          jsonb_build_object('recipients', v_n, 'segments', v_segments, 'cost_kobo', v_cost, 'purpose', c.purpose, 'by', p_actor) || case when v_review is not null then jsonb_build_object('held_for_review', v_review) else '{}'::jsonb end);
  return jsonb_build_object('ok', true, 'status', v_status, 'review', v_review is not null, 'recipients', v_n, 'segments', v_segments, 'cost_kobo', v_cost);
end $$;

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
    if c.status_reason = 'under_review' then return jsonb_build_object('ok', false, 'reason', 'under_review'); end if; -- only sms_admin_review_campaign releases it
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
    update public.sms_campaigns set status = 'draft', status_reason = null, review_reason = null, reviewed_at = null, reviewed_by = null, scheduled_at = null, reserved_kobo = 0, money_seq = money_seq + 1, version = version + 1, recipient_count = 0, excluded_count = 0, estimated_segments = 0, estimated_kobo = 0, updated_at = now() where id = c.id;
  else raise exception 'This campaign can no longer be changed that way.' using errcode = '55000'; end if;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata) values (auth.uid(), 'staff', p_business, 'sms.campaign_' || p_action, 'sms_campaign', c.id, jsonb_build_object('by', public._sms_actor(p_business)));
  return jsonb_build_object('ok', true, 'status', (select status from public.sms_campaigns where id = c.id));
end $$;

create or replace function public._sms_campaign_json(c public.sms_campaigns, p_content boolean) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', c.id, 'title', c.title, 'purpose', c.purpose, 'route', c.route, 'sender', coalesce(c.sender, (select i.sender from public.sms_sender_ids i where i.id = c.sender_id_id)), 'sender_id', c.sender_id_id,
    'status', c.status, 'status_reason', c.status_reason, 'review_reason', c.review_reason, 'scheduled_at', c.scheduled_at, 'created_at', c.created_at, 'created_by', c.created_by, 'confirmed_at', c.confirmed_at, 'confirmed_by', c.confirmed_by,
    'started_at', c.started_at, 'finished_at', c.finished_at, 'segment_type', c.segment ->> 'type', 'recipients', c.recipient_count, 'excluded', c.excluded_count, 'estimated_segments', c.estimated_segments, 'estimated_kobo', c.estimated_kobo,
    'reserved_kobo', c.reserved_kobo, 'charged_kobo', c.charged_kobo, 'refunded_kobo', c.refunded_kobo, 'content_hidden', not p_content)
    || case when p_content then jsonb_build_object('body', c.body, 'fallback_name', c.fallback_name, 'segment', c.segment) else '{}'::jsonb end
    || (select jsonb_build_object('waiting', count(*) filter (where r.status in ('queued', 'submitted')), 'accepted', count(*) filter (where r.accepted_at is not null), 'awaiting_report', count(*) filter (where r.status = 'accepted'),
          'delivered', count(*) filter (where r.status = 'delivered'), 'failed', count(*) filter (where r.status in ('failed', 'rejected')), 'skipped', count(*) filter (where r.status = 'skipped'),
          'unknown', count(*) filter (where r.status = 'unknown'), 'cancelled', count(*) filter (where r.status = 'cancelled'), 'billed_segments', coalesce(sum(least(r.billed_segments, r.segments)) filter (where r.charged_kobo > 0), 0))
          from public.sms_recipients r where r.campaign_id = c.id)
$$;

-- p_status 'undelivered': everyone it did not reach, refused by the provider or failed on the network.
create or replace function public.sms_campaign_detail(p_business uuid, p_id uuid, p_status text default null, p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype; v_full boolean;
begin
  perform public._sms_require(p_business, 'canViewSms');
  select * into c from public.sms_campaigns where id = p_id and business_id = p_business;
  if not found then raise exception 'That campaign was not found.' using errcode = 'P0002'; end if;
  v_full := public.sms_can(p_business, 'canSendSms') and (c.purpose <> 'health' or public.sms_can(p_business, 'canSendHealthSms'));
  return jsonb_build_object('campaign', public._sms_campaign_json(c, v_full),
    'found', (select count(*) from public.sms_recipients r where r.campaign_id = c.id and (p_status is null or r.status = p_status or (p_status = 'undelivered' and r.status in ('failed', 'rejected')))),
    'recipients', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', case when v_full then r.full_name end, 'phone', case when v_full then r.phone else public._sms_mask_phone(r.phone) end, 'message', case when v_full then r.body end,
        'status', r.status, 'reason', r.reason, 'provider_status', r.provider_status, 'segments', r.segments, 'charged_kobo', r.charged_kobo, 'refunded_kobo', r.refunded_kobo, 'accepted_at', r.accepted_at, 'delivered_at', r.delivered_at) order by r.full_name, r.phone)
      from (select * from public.sms_recipients q where q.campaign_id = c.id and (p_status is null or q.status = p_status or (p_status = 'undelivered' and q.status in ('failed', 'rejected'))) order by q.full_name, q.phone limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) r), '[]'::jsonb));
end $$;

-- 3. Saved messages ------------------------------------------------------------------------------------------------------------------
create or replace function public.sms_save_template(p_business uuid, p_id uuid, p_name text, p_body text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.sms_templates%rowtype;
begin
  perform public._sms_require(p_business, 'canSendSms');
  perform pg_advisory_xact_lock(hashtext('sms_templates:' || p_business));
  if (select count(*) from public.sms_templates where business_id = p_business and id <> p_id) >= 50 then raise exception 'You can keep up to 50 saved messages. Delete one first.' using errcode = '22023'; end if;
  insert into public.sms_templates as x (id, business_id, name, body, created_by) values (p_id, p_business, btrim(p_name), btrim(p_body), public._sms_actor(p_business))
  on conflict (id) do update set name = excluded.name, body = excluded.body, updated_at = now() where x.business_id = p_business returning * into t;
  if t.id is null then raise exception 'That saved message was not found.' using errcode = 'P0002'; end if;
  return jsonb_build_object('id', t.id, 'name', t.name, 'body', t.body);
exception
  when unique_violation then raise exception 'A saved message with that name already exists.' using errcode = '23505';
  when check_violation then raise exception 'Give the saved message a name of 2 to 60 characters, and write the message.' using errcode = '22023';
end $$;

create or replace function public.sms_delete_template(p_business uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require(p_business, 'canSendSms');
  delete from public.sms_templates where id = p_id and business_id = p_business;
  if not found then raise exception 'That saved message was not found.' using errcode = 'P0002'; end if;
end $$;

-- 4. Permission for a whole audience ----------------------------------------------------------------------------------------------------
-- Only people whose one obstacle is that no answer is on record. Someone who ever withdrew must be asked again one by one.
create or replace function public.sms_record_consent_for(p_business uuid, p_segment jsonb, p_purpose text, p_method text, p_source text, p_obtained_on date default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n integer; v_kind text := public._sms_consent_purpose(p_purpose); v_left integer;
begin
  perform public._sms_require(p_business, 'canManageSmsContacts');
  perform public._sms_require_segment(p_business, p_segment, p_purpose);
  if coalesce(p_method, '') not in ('written_form', 'in_person', 'phone_call', 'online_form') then raise exception 'Say how these people told you.' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_source, ''))) < 10 then raise exception 'Say where the records are kept (at least 10 characters).' using errcode = '22023'; end if;
  if coalesce(p_obtained_on, current_date) > current_date + 1 then raise exception 'The consent date cannot be in the future.' using errcode = '22023'; end if;
  with waiting as materialized (select a.phone, a.client_id from public._sms_audience(p_business, p_segment - 'browse', p_purpose) a where a.status = 'no_consent'),
  done as (
    insert into public.sms_consents (business_id, phone, client_id, purpose, status, method, source, obtained_on, recorded_by_id, recorded_by)
    select p_business, w.phone, w.client_id, v_kind, 'granted', p_method, left(btrim(p_source), 300), coalesce(p_obtained_on, current_date), auth.uid(), public._sms_actor(p_business)
      from waiting w where not exists (select 1 from public.sms_consents c where c.business_id = p_business and c.phone = w.phone and c.purpose = v_kind and c.status = 'withdrawn')
    returning 1)
  select (select count(*) from done), (select count(*) from waiting) into v_n, v_left;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata) values (auth.uid(), 'staff', p_business, 'sms.consent_recorded_for_audience', 'business', p_business,
    jsonb_build_object('by', public._sms_actor(p_business), 'recorded', v_n, 'purpose', v_kind, 'segment', p_segment ->> 'type', 'method', p_method, 'source', btrim(p_source)));
  return jsonb_build_object('recorded', v_n, 'skipped', v_left - v_n);
end $$;

-- The people behind a file that was just uploaded, customers and contacts alike, so the whole list can be chosen. sms_import_contacts makes
-- no second record for someone already known, so the import alone would leave them out.
create or replace function public.sms_people_by_phone(p_business uuid, p_phones jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require(p_business, 'canSendSms');
  if jsonb_typeof(p_phones) is distinct from 'array' or jsonb_array_length(p_phones) > 5000 then raise exception 'Choose up to 5,000 people at a time.' using errcode = '22023'; end if;
  return (with w as materialized (select distinct public.sms_normalize_phone(x) as phone from jsonb_array_elements_text(p_phones) x)
    select jsonb_build_object(
      'client_ids', coalesce((select jsonb_agg(c.id) from public.clients c where c.business_id = p_business and c.merged_into_client_id is null and public.sms_normalize_phone(c.phone) in (select phone from w where phone is not null)), '[]'::jsonb),
      'contact_ids', coalesce((select jsonb_agg(k.id) from public.sms_contacts k where k.business_id = p_business and k.removed_at is null and k.phone in (select phone from w where phone is not null)), '[]'::jsonb)));
end $$;

-- 5. Buying credit ------------------------------------------------------------------------------------------------------------------------
create or replace function public._sms_wallet_pay_open(p_business uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select s.wallet_pay_enabled and public._sms_can_buy(p_business) from public.sms_platform_settings s
$$;

create or replace function public.sms_start_recharge(p_business uuid, p_reference text, p_package uuid, p_amount bigint, p_fee_rate numeric, p_actor text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.sms_platform_settings%rowtype; r public.sms_wallet_recharges%rowtype; t record;
begin
  select * into s from public.sms_platform_settings;
  if not s.recharge_enabled then raise exception 'recharge_disabled' using errcode = 'SM010'; end if;
  if not public._sms_can_buy(p_business) then raise exception 'recharge_disabled' using errcode = 'SM010'; end if;
  if p_fee_rate is null or p_fee_rate < 0 or p_fee_rate > 0.5 then raise exception 'invalid fee rate' using errcode = '22023'; end if;
  select * into t from public._sms_recharge_terms(p_package, p_amount);
  insert into public.sms_wallet_recharges (business_id, reference, package_id, package_name, amount_kobo, fee_kobo, credit_kobo, started_by)
  values (p_business, p_reference, t.package_id, t.package_name, t.price_kobo, round(t.price_kobo * p_fee_rate)::bigint, t.credit_kobo, p_actor) returning * into r;
  return to_jsonb(r);
end $$;

create or replace function public.sms_wallet_view(p_business uuid, p_before bigint default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s public.sms_platform_settings%rowtype; v_owner boolean := public._sms_is_account_owner(p_business, auth.email());
begin
  if not coalesce(public.is_platform_admin(), false) then perform public._sms_require(p_business, 'canViewSms'); end if;
  select * into s from public.sms_platform_settings;
  return jsonb_build_object('access', public._sms_access(p_business),
    'prices', jsonb_build_object('promotional', (public._sms_price(s.default_provider, 'promotional', 'any', 'any')).selling_price_kobo, 'transactional', (public._sms_price(s.default_provider, 'transactional', 'any', 'any')).selling_price_kobo),
    'available_kobo', coalesce((select available_kobo from public.sms_wallets where business_id = p_business), 0),
    'reserved_kobo', coalesce((select reserved_kobo from public.sms_wallets where business_id = p_business), 0),
    'totals', (select jsonb_build_object('recharged', coalesce(sum(available_delta_kobo) filter (where type = 'recharge'), 0), 'charged', coalesce(-sum(reserved_delta_kobo) filter (where type = 'charge'), 0),
                 'refunded', coalesce(sum(available_delta_kobo) filter (where type = 'refund'), 0), 'adjusted', coalesce(sum(available_delta_kobo) filter (where type = 'adjustment'), 0))
                 from public.sms_wallet_transactions where business_id = p_business),
    'transactions', coalesce((select jsonb_agg(to_jsonb(t) order by t.id desc) from (select id, type, reference, (select c.title from public.sms_campaigns c where c.id = campaign_id) as campaign, available_delta_kobo, reserved_delta_kobo, available_after_kobo, reserved_after_kobo, campaign_id, actor, reason, created_at
                 from public.sms_wallet_transactions where business_id = p_business and (p_before is null or id < p_before) order by id desc limit least(greatest(p_limit, 1), 200)) t), '[]'::jsonb),
    'recharges', coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc) from (select g.id, g.reference, g.package_name, g.amount_kobo, g.fee_kobo, g.credit_kobo, g.started_by, g.created_at, g.credited_at, g.source, case when g.source = 'business_wallet' then 'settled' else coalesce(p.status, 'failed') end as status
                 from public.sms_wallet_recharges g left join public.payment_intents p on p.reference = g.reference where g.business_id = p_business order by g.created_at desc limit 50) r), '[]'::jsonb),
    'recharge', jsonb_build_object('enabled', s.recharge_enabled and public._sms_can_buy(p_business), 'allowed', public.sms_can(p_business, 'canManageSmsWallet'),
      'custom', s.allow_custom_amount, 'min_kobo', s.min_recharge_kobo, 'max_kobo', s.max_recharge_kobo,
      'wallet', jsonb_build_object('enabled', public._sms_wallet_pay_open(p_business), 'allowed', v_owner, 'daily_cap_kobo', s.wallet_pay_daily_cap_kobo,
        'spendable_kobo', case when v_owner then public._sms_business_wallet_spendable(p_business) end, 'balance_kobo', case when v_owner then coalesce((select b.available_balance from public.business_wallets b where b.business_id = p_business), 0) end),
      'packages', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'price_kobo', k.price_kobo, 'credit_kobo', k.credit_kobo) order by k.sort_order, k.price_kobo) from public.sms_packages k where k.active), '[]'::jsonb)));
end $$;

-- 6. Administrators -------------------------------------------------------------------------------------------------------------------------
create or replace function public.sms_admin_save_settings(p jsonb, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare o public.sms_platform_settings%rowtype; n public.sms_platform_settings%rowtype;
begin
  perform public._sms_require_admin();
  select * into o from public.sms_platform_settings for update;
  n := jsonb_populate_record(o, p - 'id' - 'updated_at');
  if n.sending_enabled and not exists (select 1 from public.sms_providers where key = n.default_provider and status <> 'disabled') then
    raise exception 'Choose a default provider that is in test mode or live before turning sending on.' using errcode = '22023'; end if;
  update public.sms_platform_settings set sending_enabled = n.sending_enabled, recharge_enabled = n.recharge_enabled, pilot_only = n.pilot_only, pilot_business_ids = n.pilot_business_ids, default_provider = n.default_provider,
    allow_custom_amount = n.allow_custom_amount, min_recharge_kobo = n.min_recharge_kobo, max_recharge_kobo = n.max_recharge_kobo, max_recipients = n.max_recipients, max_attempts = n.max_attempts,
    promo_start = n.promo_start, promo_end = n.promo_end, max_start_delay_hours = n.max_start_delay_hours, review_daily_messages = n.review_daily_messages,
    wallet_pay_enabled = n.wallet_pay_enabled, wallet_pay_daily_cap_kobo = n.wallet_pay_daily_cap_kobo, updated_at = now();
  perform public._sms_admin_log('settings', null, p_reason, jsonb_build_object('before', to_jsonb(o), 'change', p));
end $$;

create or replace function public.sms_admin_restrict_business(p_business uuid, p_restrict boolean, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require_admin();
  if not exists (select 1 from public.businesses where id = p_business) then raise exception 'That business was not found.' using errcode = 'P0002'; end if;
  if p_restrict then
    if length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Give a reason of at least 10 characters.' using errcode = '22023'; end if;
    insert into public.sms_business_restrictions (business_id, reason, created_by) values (p_business, btrim(p_reason), auth.email()) on conflict do nothing;
    if not found then raise exception 'SMS is already stopped for this business.' using errcode = '55000'; end if;
  else
    update public.sms_business_restrictions set lifted_at = now(), lifted_by = auth.email(), lift_reason = btrim(p_reason) where business_id = p_business and lifted_at is null;
    if not found then raise exception 'SMS is not stopped for this business.' using errcode = '55000'; end if;
  end if;
  perform public._sms_admin_log(case when p_restrict then 'business_sms_stopped' else 'business_sms_restored' end, p_business::text, p_reason);
end $$;

create or replace function public.sms_admin_review_campaign(p_id uuid, p_release boolean, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype; v_problem text;
begin
  perform public._sms_require_admin();
  select * into c from public.sms_campaigns where id = p_id for update;
  if not found then raise exception 'That campaign was not found.' using errcode = 'P0002'; end if;
  if c.status <> 'paused' or c.status_reason is distinct from 'under_review' then raise exception 'This campaign is no longer waiting for a decision.' using errcode = '55000'; end if;
  if p_release then
    v_problem := public._sms_send_problem(c.business_id, c.sender_id_id, c.route, c.provider_key);
    if v_problem is not null then raise exception 'It cannot be sent now: %.', replace(v_problem, '_', ' ') using errcode = '55000'; end if;
    -- Its time starts again now if it has passed, or _sms_recover would call it too late.
    update public.sms_campaigns set status = case when scheduled_at > now() then 'scheduled' else 'queued' end, status_reason = null, scheduled_at = greatest(scheduled_at, now()),
      reviewed_at = now(), reviewed_by = auth.email(), updated_at = now() where id = c.id;
  else
    update public.sms_campaigns set status = 'cancelled', status_reason = 'cancelled', reviewed_at = now(), reviewed_by = auth.email(), updated_at = now() where id = c.id;
    update public.sms_recipients set status = 'cancelled', reason = 'cancelled', updated_at = now() where campaign_id = c.id and status = 'queued';
    update public.sms_batches set status = 'cancelled', updated_at = now() where campaign_id = c.id and status = 'queued';
    perform public._sms_finalize(c.id); -- returns the money
    update public.sms_campaigns set status_reason = 'refused_by_carehub' where id = c.id;
  end if;
  perform public._sms_admin_log(case when p_release then 'campaign_released' else 'campaign_refused' end, c.id::text, p_reason, jsonb_build_object('business', c.business_id, 'held_for', c.review_reason, 'recipients', c.recipient_count));
  return jsonb_build_object('ok', true, 'status', (select status from public.sms_campaigns where id = c.id));
end $$;

-- How Bulk SMS is used in a period, and what needs a decision now. A message is counted in the period its campaign was confirmed.
create or replace function public.sms_admin_usage(p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require_admin();
  return (
    with c as materialized (select k.* from public.sms_campaigns k where k.confirmed_at >= p_from and k.confirmed_at < p_to and k.status <> 'draft'),
    r as materialized (select c.business_id, c.provider_key, c.id as campaign_id, x.status, x.accepted_at, x.charged_kobo - x.refunded_kobo as paid from public.sms_recipients x join c on c.id = x.campaign_id)
    select jsonb_build_object(
      'messages', (select count(*) from r where accepted_at is not null), 'delivered', (select count(*) from r where status = 'delivered'), 'failed', (select count(*) from r where status in ('failed', 'rejected')),
      'awaiting_report', (select count(*) from r where status = 'accepted'), 'revenue_kobo', (select coalesce(sum(paid), 0) from r),
      'active_businesses', (select count(distinct business_id) from r where accepted_at is not null), 'approved_businesses', (select count(*) from public.businesses b where public._sms_access(b.id) = 'active'),
      'campaigns', (select count(*) from c), 'campaigns_failed', (select count(*) from c where status = 'failed'),
      'purchases', (select count(*) from public.sms_wallet_recharges where credited_at >= p_from and credited_at < p_to), 'purchased_kobo', (select coalesce(sum(amount_kobo), 0) from public.sms_wallet_recharges where credited_at >= p_from and credited_at < p_to),
      'providers', coalesce((select jsonb_agg(jsonb_build_object('id', g.provider_key, 'name', p.name, 'accepted', g.accepted, 'delivered', g.delivered, 'undelivered', g.undelivered, 'awaiting', g.awaiting) order by g.accepted desc)
          from (select provider_key, count(*) filter (where accepted_at is not null) as accepted, count(*) filter (where status = 'delivered') as delivered, count(*) filter (where accepted_at is not null and status in ('failed', 'rejected')) as undelivered, count(*) filter (where status = 'accepted') as awaiting from r group by 1) g
          join public.sms_providers p on p.key = g.provider_key), '[]'::jsonb),
      'businesses', coalesce((select jsonb_agg(to_jsonb(t) order by t.messages desc, t.name) from (select b.id, b.name, count(*) filter (where r.accepted_at is not null) as messages, count(*) filter (where r.status = 'delivered') as delivered, count(*) filter (where r.status in ('failed', 'rejected')) as failed, sum(r.paid) as paid_kobo
          from r join public.businesses b on b.id = r.business_id group by b.id, b.name order by 3 desc, b.name limit 50) t), '[]'::jsonb),
      'failures', coalesce((select jsonb_agg(to_jsonb(f) order by f.confirmed_at desc) from (select c.id, c.title, b.name as business, c.recipient_count as recipients, c.status_reason, c.confirmed_at from c join public.businesses b on b.id = c.business_id where c.status = 'failed' order by c.confirmed_at desc limit 25) f), '[]'::jsonb),
      'stopped', coalesce((select jsonb_agg(to_jsonb(s) order by s.name) from (select b.id, b.name, public._sms_access(b.id) as access, x.reason, x.created_by, x.created_at from public.businesses b left join public.sms_business_restrictions x on x.business_id = b.id and x.lifted_at is null
          where x.id is not null or (b.status = 'suspended' and exists (select 1 from public.sms_wallets w where w.business_id = b.id)) limit 100) s), '[]'::jsonb),
      'held', coalesce((select jsonb_agg(to_jsonb(h) order by h.confirmed_at) from (select k.id, k.title, b.name as business, k.business_id, k.body, k.sender, k.purpose, k.recipient_count as recipients, k.estimated_kobo, k.review_reason, k.confirmed_at, k.confirmed_by, k.scheduled_at
          from public.sms_campaigns k join public.businesses b on b.id = k.business_id where k.status = 'paused' and k.status_reason = 'under_review' order by k.confirmed_at limit 50) h), '[]'::jsonb)));
end $$;

-- Without a search: every business that has used SMS or is stopped. With one: any business.
create or replace function public.sms_admin_wallets(p_search text default null, p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require_admin();
  return (with m as (select b.id, b.name, coalesce(w.available_kobo, 0) as available_kobo, coalesce(w.reserved_kobo, 0) as reserved_kobo, w.updated_at, x.id is not null as restricted, x.reason as restricted_reason
      from public.businesses b left join public.sms_wallets w on w.business_id = b.id left join public.sms_business_restrictions x on x.business_id = b.id and x.lifted_at is null
     where case when coalesce(btrim(p_search), '') = '' then w.business_id is not null or x.id is not null else position(lower(btrim(p_search)) in lower(b.name)) > 0 end)
    select jsonb_build_object('total', (select count(*) from m), 'rows', coalesce((select jsonb_agg(to_jsonb(y) || jsonb_build_object('access', public._sms_access(y.id),
        'sent_30_days', (select count(*) from public.sms_recipients r join public.sms_campaigns c on c.id = r.campaign_id where c.business_id = y.id and c.confirmed_at > now() - interval '30 days' and r.accepted_at is not null)) order by y.updated_at desc nulls last, y.name)
      from (select * from m order by updated_at desc nulls last, name limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) y), '[]'::jsonb)));
end $$;

-- 7. Watching it: as in carehub_20270441, and a held campaign is a warning until someone decides -------------------------------------------
create or replace function public._sms_findings_delivery() returns table (key text, kind text, severity text, title text, description text, action text, is_event boolean, business_id uuid, campaign_id uuid, provider_key text, details jsonb)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare w public.sms_worker_state%rowtype;
begin
  select * into w from public.sms_worker_state;
  -- Only messages a live provider took after it went live: test messages never get a report.
  return query select 'delivery:unresolved:' || p.key, 'reports_overdue', 'warning', 'Messages have no final report', format('%s messages were accepted more than 75 hours ago and still have no final result.', count(*)),
      'Compare a few of them with the provider''s own records. CareHub has stopped asking about them, and they stay charged as accepted.', false, null::uuid, null::uuid, p.key, jsonb_build_object('messages', count(*), 'oldest', min(r.accepted_at))
    from public.sms_recipients r join public.sms_campaigns c on c.id = r.campaign_id join public.sms_providers p on p.key = c.provider_key
   where r.status = 'accepted' and p.status = 'live' and p.supports_delivery_reports and r.accepted_at between greatest(p.approved_at, now() - interval '14 days') and now() - interval '75 hours' group by p.key;

  return query select 'delivery:silent:' || x.key, 'reports_stopped', 'warning', 'Delivery reports have stopped arriving', format('%s of the %s messages accepted between 6 and 48 hours ago have had no report from the provider, and none has arrived for 6 hours.', x.silent, x.total),
      'In the provider''s dashboard, check that the webhook address ends with /api/webhooks/sms/' || x.key || ' and is active, and that its signing key matches the one on the server.', false, null::uuid, null::uuid, x.key, jsonb_build_object('without_report', x.silent, 'messages', x.total, 'last_report', h.last_webhook_at)
    from (select p.key, count(*) as total, count(*) filter (where not exists (select 1 from public.sms_delivery_events e where e.provider_key = p.key and e.provider_message_id = r.provider_message_id and e.source = 'webhook')) as silent
            from public.sms_recipients r join public.sms_campaigns c on c.id = r.campaign_id join public.sms_providers p on p.key = c.provider_key
           where p.status = 'live' and p.supports_delivery_reports and r.accepted_at >= p.approved_at and r.accepted_at between now() - interval '48 hours' and now() - interval '6 hours' group by p.key) x
    left join public.sms_provider_health h on h.provider_key = x.key where x.silent >= 10 and x.silent * 2 >= x.total and coalesce(h.last_webhook_at, '-infinity') < now() - interval '6 hours';

  return query select 'delivery:refused:' || c.provider_key, 'webhooks_refused', 'warning', 'Delivery reports are being refused', format('%s reports were refused in the last two hours because their signature or time was wrong. Someone may be sending false reports, or the signing key has changed.', sum(c.count - c.cleared)),
      'Compare the webhook signing key in the provider''s dashboard with the one on the server, and check the server''s clock. If they match, the requests are not from the provider and were rightly refused.', true, null::uuid, null::uuid, c.provider_key, jsonb_build_object('refused', sum(c.count - c.cleared), 'last_at', max(c.last_at))
    from public.sms_monitor_counters c where c.kind = 'webhook_refused' and c.hour >= date_trunc('hour', now()) - interval '1 hour' group by c.provider_key having sum(c.count - c.cleared) >= 5;

  return query select 'delivery:notrecorded:' || c.provider_key, 'webhooks_not_recorded', 'warning', 'Delivery reports could not be recorded', format('%s reports in the last two hours met a database error. The provider was asked to send them again.', sum(c.count - c.cleared)),
      'Open the server logs for [webhooks/sms] to see the error. Reports the provider does not repeat are looked up by the worker.', true, null::uuid, null::uuid, c.provider_key, jsonb_build_object('reports', sum(c.count - c.cleared), 'last_at', max(c.last_at), 'last_error', max(c.last_detail))
    from public.sms_monitor_counters c where c.kind = 'webhook_not_recorded' and c.hour >= date_trunc('hour', now()) - interval '1 hour' group by c.provider_key having sum(c.count - c.cleared) >= 3;

  return query select 'delivery:unmatched:' || e.provider_key, 'reports_unmatched', 'warning', 'Delivery reports match no message', format('%s reports from the last 7 days are about messages CareHub has no record of.', count(*)),
      'Look the messages up in the provider''s dashboard. If CareHub did not send them, the same provider account or key is being used somewhere else: change the key.', false, null::uuid, null::uuid, e.provider_key, jsonb_build_object('reports', count(*), 'oldest', min(e.received_at))
    from public.sms_delivery_events e where e.recipient_id is null and e.received_at between now() - interval '7 days' and now() - interval '1 hour' group by e.provider_key having count(*) >= 5;

  if w.poll_failed_runs >= 3 then
    return query select 'delivery:lookups', 'lookups_failing', 'warning', 'Looking up delivery reports fails', format('The last %s attempts to ask the provider for missing reports got no usable answer.', w.poll_failed_runs),
      'Check the provider''s state and key in Providers, and the server logs for [sms-worker] status check.', false, null::uuid, null::uuid, null::text, jsonb_build_object('runs', w.poll_failed_runs);
  end if;

  return query select 'delivery:reconcile:' || c.id, 'needs_reconciliation', 'warning', 'A campaign needs a decision', format('The provider never answered for %s messages. They are not sent again, and their money is held until someone decides.', (select count(*) from public.sms_recipients r where r.campaign_id = c.id and r.status = 'unknown')),
      'Look the messages up in the provider''s records, then settle them under Overview, Messages without an answer.', false, c.business_id, c.id, c.provider_key, jsonb_build_object('held_kobo', c.reserved_kobo)
    from public.sms_campaigns c where c.status = 'needs_reconciliation' order by c.confirmed_at limit 20;

  return query select 'delivery:review:' || c.id, 'held_for_review', 'warning', 'A campaign is held for review', format('CareHub stopped it before anything was sent: %s', case c.review_reason when 'asks_for_secret' then 'the message appears to ask people for a PIN, password or card detail.' when 'many_failures' then 'most of this business''s recent messages failed.' else 'it is far more messages in a day than usual.' end),
      'Read it in the Overview, under Held for review, then release it or refuse it. Its money is held until then.', false, c.business_id, c.id, c.provider_key, jsonb_build_object('reason', c.review_reason, 'recipients', c.recipient_count)
    from public.sms_campaigns c where c.status = 'paused' and c.status_reason = 'under_review' order by c.confirmed_at limit 20;
end $$;

select public._sms_lock_down();
do $grants$ declare f text; begin
  foreach f in array array['sms_compose_options(uuid)', 'sms_campaign_action(uuid, uuid, text)', 'sms_save_template(uuid, uuid, text, text)', 'sms_delete_template(uuid, uuid)', 'sms_record_consent_for(uuid, jsonb, text, text, text, date)', 'sms_people_by_phone(uuid, jsonb)', 'sms_campaign_detail(uuid, uuid, text, integer, integer)',
    'sms_wallet_view(uuid, bigint, integer)', 'sms_admin_save_settings(jsonb, text)', 'sms_admin_restrict_business(uuid, boolean, text)', 'sms_admin_review_campaign(uuid, boolean, text)', 'sms_admin_usage(timestamptz, timestamptz)', 'sms_admin_wallets(text, integer, integer)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon'; execute 'grant execute on function public.' || f || ' to authenticated, service_role';
  end loop;
  foreach f in array array['sms_confirm_campaign(uuid, integer, uuid, text, jsonb, bigint, timestamptz)', 'sms_start_recharge(uuid, text, uuid, bigint, numeric, text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated'; execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $grants$;
