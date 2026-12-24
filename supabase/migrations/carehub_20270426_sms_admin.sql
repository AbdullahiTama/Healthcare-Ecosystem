-- carehub_20270426_sms_admin.sql
-- Status: APPLIED to production 2026-12-24 with the owner's go-ahead (sending, recharges and the provider off). Apply after carehub_20270425.
-- Docs:  docs/bulk-sms/BULK_SMS_OPERATIONS.md
--
-- WHAT: the platform admin side of Bulk SMS: providers, switches, prices, packages, sender ID decisions, wallets, unanswered
--   messages and financial reporting.
-- SECURITY: every function checks is_platform_admin() itself. Every change needs a reason and writes sms_admin_audit (append-only).
--   Provider secrets are never here: only the NAME of the server variable that holds one. Turning a provider live needs the reference
--   of the owner's approval, and the server must separately have SMS_LIVE_SENDING=on.
-- ROLLBACK: drop the sms_admin_* functions.

do $pre$ begin
  if to_regclass('public.sms_campaigns') is null then raise exception 'Apply carehub_20270425_sms_campaign_engine first'; end if;
end $pre$;

create or replace function public._sms_admin_log(p_action text, p_target text, p_reason text, p_details jsonb default '{}'::jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Give a reason of at least 10 characters.' using errcode = '22023'; end if;
  insert into public.sms_admin_audit (actor_id, actor_email, action, target, reason, details) values (auth.uid(), auth.email(), p_action, p_target, btrim(p_reason), p_details);
end $$;

create or replace function public.sms_admin_overview() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require_admin();
  return jsonb_build_object(
    'settings', (select to_jsonb(s) - 'id' || jsonb_build_object('pilot', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name)) from public.businesses b where b.id = any (s.pilot_business_ids)), '[]'::jsonb)) from public.sms_platform_settings s),
    'providers', coalesce((select jsonb_agg(to_jsonb(p) - 'rate_window_start' - 'rate_used' || coalesce(to_jsonb(h) - 'provider_key', '{}'::jsonb) order by p.name) from public.sms_providers p left join public.sms_provider_health h on h.provider_key = p.key), '[]'::jsonb),
    'prices', coalesce((select jsonb_agg(to_jsonb(p) order by p.effective_from desc) from (select * from public.sms_prices order by effective_from desc limit 200) p), '[]'::jsonb),
    'packages', coalesce((select jsonb_agg(to_jsonb(k) order by k.sort_order, k.price_kobo) from public.sms_packages k), '[]'::jsonb),
    'senders', coalesce((select jsonb_agg(to_jsonb(i) || jsonb_build_object('business', b.name) order by (i.status in ('submitted', 'pending_approval')) desc, i.created_at desc)
        from (select * from public.sms_sender_ids where status <> 'draft' order by created_at desc limit 200) i left join public.businesses b on b.id = i.business_id), '[]'::jsonb),
    'health', jsonb_build_object('queued', (select count(*) from public.sms_batches b join public.sms_campaigns c on c.id = b.campaign_id where b.status = 'queued' and c.status in ('queued', 'sending')),
      'in_progress', (select count(*) from public.sms_batches where status in ('leased', 'submitting')),
      'oldest_waiting', (select min(b.next_attempt_at) from public.sms_batches b join public.sms_campaigns c on c.id = b.campaign_id where b.status = 'queued' and b.next_attempt_at < now() and c.status in ('scheduled', 'queued', 'sending')),
      'unknown', (select count(*) from public.sms_recipients where status = 'unknown'), 'unmatched_reports', (select count(*) from public.sms_delivery_events where recipient_id is null),
      'wallet_mismatches', (select count(*) from public.sms_wallet_mismatches()), 'recharges_to_refund', (select count(*) from public.payment_intents where purpose = 'sms_wallet_recharge' and status = 'needs_refund')),
    'failures', coalesce((select jsonb_agg(to_jsonb(f)) from (select b.id, c.title, z.name as business, b.status, b.attempts, b.last_error, b.updated_at from public.sms_batches b join public.sms_campaigns c on c.id = b.campaign_id
        join public.businesses z on z.id = c.business_id where b.last_error is not null order by b.updated_at desc limit 30) f), '[]'::jsonb),
    'unresolved', coalesce((select jsonb_agg(to_jsonb(u)) from (select c.id, c.title, z.name as business, c.confirmed_at, count(*) as recipients, sum(r.cost_kobo) as held_kobo from public.sms_recipients r join public.sms_campaigns c on c.id = r.campaign_id
        join public.businesses z on z.id = c.business_id where r.status = 'unknown' group by c.id, z.name order by c.confirmed_at) u), '[]'::jsonb),
    'audit', coalesce((select jsonb_agg(to_jsonb(a)) from (select id, actor_email, action, target, reason, created_at from public.sms_admin_audit order by id desc limit 50) a), '[]'::jsonb));
end $$;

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
    promo_start = n.promo_start, promo_end = n.promo_end, max_start_delay_hours = n.max_start_delay_hours, updated_at = now();
  perform public._sms_admin_log('settings', null, p_reason, jsonb_build_object('before', to_jsonb(o), 'change', p));
end $$;

create or replace function public.sms_admin_save_provider(p_key text, p jsonb, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare o public.sms_providers%rowtype; n public.sms_providers%rowtype; v_ref text := nullif(btrim(p ->> 'approval_reference'), '');
begin
  perform public._sms_require_admin();
  select * into o from public.sms_providers where key = p_key for update;
  if not found then raise exception 'That provider was not found.' using errcode = 'P0002'; end if;
  n := jsonb_populate_record(o, p - array['key', 'approved_at', 'approved_by', 'rate_window_start', 'rate_used', 'updated_at']);
  if n.status = 'live' and o.status <> 'live' and length(coalesce(v_ref, '')) < 5 then raise exception 'Record the reference of the owner''s approval before making a provider live.' using errcode = '22023'; end if;
  if n.status <> 'disabled' and n.base_url is null then raise exception 'Enter the provider''s API address first.' using errcode = '22023'; end if;
  update public.sms_providers set name = n.name, status = n.status, base_url = n.base_url, secret_name = n.secret_name, webhook_secret_name = n.webhook_secret_name, routes = n.routes, networks = n.networks,
    supports_delivery_reports = n.supports_delivery_reports, idempotent_routes = n.idempotent_routes, supports_scheduling = n.supports_scheduling, supports_dnd = n.supports_dnd, supports_unicode = n.supports_unicode, supports_bulk = n.supports_bulk,
    charges_undelivered = n.charges_undelivered, batch_size = n.batch_size, requests_per_minute = n.requests_per_minute, approval_reference = coalesce(v_ref, o.approval_reference),
    approved_at = case when n.status = 'live' and o.status <> 'live' then now() else o.approved_at end, approved_by = case when n.status = 'live' and o.status <> 'live' then auth.email() else o.approved_by end, updated_at = now() where key = p_key;
  perform public._sms_admin_log('provider', p_key, p_reason, jsonb_build_object('before', to_jsonb(o), 'change', p));
end $$;

create or replace function public.sms_admin_add_price(p jsonb, p_reason text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v uuid; v_net text := coalesce(nullif(p ->> 'network', ''), 'any'); v_purpose text := coalesce(nullif(p ->> 'purpose', ''), 'any'); v_provider text := p ->> 'provider_key'; v_route text := p ->> 'route'; v_expires timestamptz := nullif(p ->> 'effective_to', '')::timestamptz;
begin
  perform public._sms_require_admin();
  perform pg_advisory_xact_lock(hashtext('sms_prices'));
  update public.sms_prices set effective_to = now() where provider_key = v_provider and route = v_route and network = v_net and purpose = v_purpose and effective_to is null;
  insert into public.sms_prices (provider_key, route, network, purpose, provider_cost_kobo, provider_vat_bps, selling_price_kobo, selling_vat_bps, effective_from, effective_to, note, created_by)
  values (v_provider, v_route, v_net, v_purpose, (p ->> 'provider_cost_kobo')::integer, coalesce((p ->> 'provider_vat_bps')::integer, 0), (p ->> 'selling_price_kobo')::integer, coalesce((p ->> 'selling_vat_bps')::integer, 0), now(), v_expires, nullif(btrim(p ->> 'note'), ''), auth.email()) returning id into v;
  perform public._sms_admin_log('price', v::text, p_reason, p);
  return v;
end $$;

create or replace function public.sms_admin_end_price(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require_admin();
  update public.sms_prices set effective_to = now() where id = p_id and effective_to is null;
  if not found then raise exception 'That price has already ended.' using errcode = '55000'; end if;
  perform public._sms_admin_log('price_ended', p_id::text, p_reason);
end $$;

create or replace function public.sms_admin_save_package(p_id uuid, p jsonb, p_reason text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v uuid;
begin
  perform public._sms_require_admin();
  insert into public.sms_packages as k (id, name, price_kobo, credit_kobo, active, sort_order)
  values (coalesce(p_id, gen_random_uuid()), btrim(p ->> 'name'), (p ->> 'price_kobo')::bigint, (p ->> 'credit_kobo')::bigint, coalesce((p ->> 'active')::boolean, false), coalesce((p ->> 'sort_order')::integer, 0))
  on conflict (id) do update set name = excluded.name, price_kobo = excluded.price_kobo, credit_kobo = excluded.credit_kobo, active = excluded.active, sort_order = excluded.sort_order, updated_at = now() returning id into v;
  perform public._sms_admin_log('package', v::text, p_reason, p);
  return v;
end $$;

-- p_id null: a name registered by CareHub for every business to use.
create or replace function public.sms_admin_decide_sender(p_id uuid, p jsonb, p_reason text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v uuid := p_id; v_status text := p ->> 'status';
begin
  perform public._sms_require_admin();
  if v_status = 'draft' then raise exception 'Choose a decision.' using errcode = '22023'; end if;
  if v_status = 'approved' and nullif(p ->> 'provider_key', '') is null then raise exception 'Say which provider approved this name.' using errcode = '22023'; end if;
  if p_id is null then
    insert into public.sms_sender_ids (sender, route, status, requested_by, use_case) values (btrim(p ->> 'sender'), p ->> 'route', 'submitted', auth.email(), 'Shared CareHub sender') returning id into v;
  end if;
  update public.sms_sender_ids set status = v_status, provider_key = coalesce(nullif(p ->> 'provider_key', ''), provider_key), admin_note = nullif(btrim(p ->> 'admin_note'), ''),
    networks = coalesce((select array_agg(x) from jsonb_array_elements_text(case when jsonb_typeof(p -> 'networks') = 'array' then p -> 'networks' end) x), networks),
    expires_at = nullif(p ->> 'expires_at', '')::timestamptz, registration_cost_kobo = nullif(p ->> 'registration_cost_kobo', '')::bigint, approved_at = case when v_status = 'approved' then coalesce(approved_at, now()) else approved_at end, updated_at = now()
   where id = v and (status <> 'draft' or p_id is null);
  if not found then raise exception 'That request was not found.' using errcode = 'P0002'; end if;
  perform public._sms_admin_log('sender', v::text, p_reason, p);
  return v;
end $$;

create or replace function public.sms_admin_wallets(p_search text default null, p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require_admin();
  return (with m as (select b.id, b.name, coalesce(w.available_kobo, 0) as available_kobo, coalesce(w.reserved_kobo, 0) as reserved_kobo, w.updated_at from public.businesses b left join public.sms_wallets w on w.business_id = b.id
     where case when coalesce(btrim(p_search), '') = '' then w.business_id is not null else position(lower(btrim(p_search)) in lower(b.name)) > 0 end)
    select jsonb_build_object('total', (select count(*) from m), 'rows', coalesce((select jsonb_agg(to_jsonb(x)) from (select * from m order by updated_at desc nulls last, name limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) x), '[]'::jsonb)));
end $$;

create or replace function public.sms_admin_adjust_wallet(p_request uuid, p_business uuid, p_amount_kobo bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.sms_wallet_transactions%rowtype; v_ref text := 'sms:adjust:' || p_request;
begin
  perform public._sms_require_admin();
  if p_amount_kobo is null or p_amount_kobo = 0 or abs(p_amount_kobo) > 100000000 then raise exception 'Enter an amount up to N1,000,000.' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Give a reason of at least 10 characters.' using errcode = '22023'; end if;
  if exists (select 1 from public.sms_wallet_transactions where reference = v_ref) then return jsonb_build_object('ok', true, 'repeated', true); end if;
  begin
    t := public._sms_wallet_post(p_business, 'adjustment', p_amount_kobo, 0, v_ref, null, null, auth.uid(), auth.email(), btrim(p_reason));
  exception when sqlstate 'SM001' then raise exception 'The available balance is smaller than that.' using errcode = '22023'; end;
  perform public._sms_admin_log('wallet_adjustment', p_business::text, p_reason, jsonb_build_object('amount_kobo', p_amount_kobo, 'transaction', t.id));
  return jsonb_build_object('ok', true, 'available_kobo', t.available_after_kobo);
end $$;

-- After checking the provider's own records: were these messages taken or not?
create or replace function public.sms_admin_resolve_unknown(p_campaign uuid, p_sent boolean, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.sms_campaigns%rowtype; v_n integer; v_cost bigint;
begin
  perform public._sms_require_admin();
  select * into c from public.sms_campaigns where id = p_campaign for update;
  if not found then raise exception 'That campaign was not found.' using errcode = 'P0002'; end if;
  select count(*), coalesce(sum(cost_kobo), 0) into v_n, v_cost from public.sms_recipients where campaign_id = c.id and status = 'unknown';
  if v_n = 0 then raise exception 'Nothing is waiting for an answer in this campaign.' using errcode = '55000'; end if;
  if p_sent then
    -- Taken by the provider is all that is known: 'accepted', never 'delivered'.
    update public.sms_recipients set status = 'accepted', reason = 'confirmed_by_carehub', accepted_at = now(), billed_segments = segments, charged_kobo = cost_kobo, provider_cost_kobo = public._sms_provider_cost(price_id, segments), updated_at = now() where campaign_id = c.id and status = 'unknown';
    perform public._sms_charge(c.id, v_cost, auth.uid(), auth.email(), btrim(p_reason));
  else
    update public.sms_recipients set status = 'failed', reason = 'not_sent', updated_at = now() where campaign_id = c.id and status = 'unknown';
  end if;
  update public.sms_batches set status = 'done', lease_token = null, updated_at = now() where campaign_id = c.id and status = 'unknown';
  perform public._sms_finalize(c.id);
  perform public._sms_admin_log('unknown_resolved', c.id::text, p_reason, jsonb_build_object('sent', p_sent, 'recipients', v_n, 'cost_kobo', v_cost));
  return jsonb_build_object('ok', true, 'recipients', v_n);
end $$;

-- Definitions are in docs/bulk-sms/BULK_SMS_OPERATIONS.md. Fees are pass-through and output VAT is owed to the tax authority, so
-- neither is margin; the provider's VAT is counted as a cost.
create or replace function public.sms_admin_finance(p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb; m record;
begin
  perform public._sms_require_admin();
  select coalesce(sum(r.charged_kobo - r.refunded_kobo), 0)::bigint as charges, coalesce(sum(r.billed_segments) filter (where r.charged_kobo > r.refunded_kobo), 0) as segments, coalesce(sum(r.provider_cost_kobo), 0)::bigint as cost,
         coalesce(sum(round((r.charged_kobo - r.refunded_kobo)::numeric * p.selling_vat_bps / (10000 + p.selling_vat_bps))), 0)::bigint as vat, count(*) filter (where r.accepted_at is not null) as messages
    into m from public.sms_recipients r join public.sms_prices p on p.id = r.price_id where r.accepted_at >= p_from and r.accepted_at < p_to;
  v := jsonb_build_object('charges_kobo', m.charges, 'segments', m.segments, 'messages', m.messages, 'output_vat_kobo', m.vat, 'net_revenue_kobo', m.charges - m.vat, 'provider_cost_kobo', m.cost, 'gross_margin_kobo', m.charges - m.vat - m.cost);
  v := v || (select jsonb_build_object('recharges', count(*), 'recharged_kobo', coalesce(sum(amount_kobo), 0), 'fees_kobo', coalesce(sum(fee_kobo), 0), 'credits_kobo', coalesce(sum(credit_kobo), 0), 'bonus_kobo', coalesce(sum(credit_kobo - amount_kobo), 0)) from public.sms_wallet_recharges where credited_at >= p_from and credited_at < p_to);
  v := v || (select jsonb_build_object('adjustments_kobo', coalesce(sum(available_delta_kobo) filter (where type = 'adjustment'), 0), 'refunds_kobo', coalesce(sum(available_delta_kobo) filter (where type = 'refund'), 0)) from public.sms_wallet_transactions where created_at >= p_from and created_at < p_to);
  return v || (select jsonb_build_object('owed_to_businesses_kobo', coalesce(sum(available_kobo + reserved_kobo), 0)) from public.sms_wallets);
end $$;

select public._sms_lock_down();
do $grants$
declare f text;
begin
  foreach f in array array['sms_admin_overview()', 'sms_admin_save_settings(jsonb, text)', 'sms_admin_save_provider(text, jsonb, text)', 'sms_admin_add_price(jsonb, text)', 'sms_admin_end_price(uuid, text)', 'sms_admin_save_package(uuid, jsonb, text)',
    'sms_admin_decide_sender(uuid, jsonb, text)', 'sms_admin_wallets(text, integer, integer)', 'sms_admin_adjust_wallet(uuid, uuid, bigint, text)', 'sms_admin_resolve_unknown(uuid, boolean, text)', 'sms_admin_finance(timestamptz, timestamptz)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon'; execute 'grant execute on function public.' || f || ' to authenticated, service_role';
  end loop;
end $grants$;
