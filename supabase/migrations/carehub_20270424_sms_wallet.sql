-- carehub_20270424_sms_wallet.sql
-- Status: APPLIED to production 2026-12-24 with the owner's go-ahead (sending, recharges and the provider off). Apply after carehub_20270423.
-- Docs:  docs/bulk-sms/BULK_SMS_ARCHITECTURE.md §4
--
-- WHAT
--   A prepaid SMS wallet per business, separate from business_wallets, plan payments and every other balance.
--   * sms_wallets            two balances in whole kobo: available and reserved. Neither can go below zero.
--   * sms_wallet_transactions  append-only ledger. Every movement is one row carrying both deltas and both resulting balances,
--     and a unique reference, so a repeated callback, webhook or worker run moves nothing twice.
--   * _sms_wallet_post       the ONLY writer of both tables; locks the wallet row first, so concurrent spending queues up.
--   * sms_wallet_recharges   what a Paystack payment buys. The card settlement stays in the one engine
--     (settle_payment_intent): this file adds the purpose 'sms_wallet_recharge' and its handler. The purpose must not end in
--     "_wallet": the engine's callers read that suffix as "paid from a balance, never ask Paystack".
--
-- CHANGES TO EXISTING OBJECTS
--   payment_intents_purpose_check (one more allowed value) and settle_payment_intent (one more branch; the rest is the live
--   definition of 2026-12-24, including its lock and statement timeouts). Refuses to run if the live function already knows a purpose
--   this file does not, so a newer definition can never be overwritten.
--
-- DEPLOY ORDER: this migration before the code that starts recharges.
-- ROLLBACK: turn recharge_enabled off. Restore the previous settle_payment_intent and constraint only if no
--   'sms_wallet_recharge' intent exists.

do $pre$
declare v_src text; v_p text;
begin
  if to_regclass('public.sms_platform_settings') is null then raise exception 'Apply carehub_20270423_sms_foundation first'; end if;
  select prosrc into v_src from pg_proc where oid = 'public.settle_payment_intent(text,text,text,bigint,text)'::regprocedure;
  for v_p in select (regexp_matches(v_src, 'when ''([a-z_]+)''\s+then public\._settle', 'g'))[1] loop
    if v_p not in ('wallet_topup','creator_subscription','consultation','booking','appointment','plan_renewal','shop_order','business_wallet_topup',
                   'booking_wallet','subscription_wallet','consultation_wallet','shop_order_wallet','plan_renewal_wallet','appointment_fee_wallet','sms_wallet_recharge') then
      raise exception 'settle_payment_intent already settles "%": merge it into this migration first', v_p;
    end if;
  end loop;
end $pre$;

create table if not exists public.sms_wallets (
  business_id    uuid primary key references public.businesses(id) on delete restrict,
  available_kobo bigint not null default 0 check (available_kobo >= 0),
  reserved_kobo  bigint not null default 0 check (reserved_kobo >= 0),
  updated_at     timestamptz not null default now()
);

create table if not exists public.sms_wallet_transactions (
  id                   bigint generated always as identity primary key,
  business_id          uuid not null references public.sms_wallets(business_id) on delete restrict,
  type                 text not null check (type in ('recharge', 'reserve', 'charge', 'release', 'refund', 'adjustment')),
  reference            text not null unique,
  available_delta_kobo bigint not null,
  reserved_delta_kobo  bigint not null,
  available_after_kobo bigint not null,
  reserved_after_kobo  bigint not null,
  currency             text not null default 'NGN' check (currency = 'NGN'),
  status               text not null default 'posted' check (status = 'posted'),
  campaign_id          uuid,
  recharge_id          uuid,
  actor_id             uuid,
  actor                text not null,
  reason               text,
  created_at           timestamptz not null default now(),
  check (type <> 'adjustment' or length(btrim(coalesce(reason, ''))) >= 10),
  check (available_delta_kobo <> 0 or reserved_delta_kobo <> 0)
);
create index if not exists sms_wallet_tx_business on public.sms_wallet_transactions (business_id, id desc);
create index if not exists sms_wallet_tx_campaign on public.sms_wallet_transactions (campaign_id) where campaign_id is not null;
drop trigger if exists sms_wallet_tx_append_only on public.sms_wallet_transactions;
create trigger sms_wallet_tx_append_only before update or delete on public.sms_wallet_transactions for each row execute function public._sms_append_only();

create table if not exists public.sms_wallet_recharges (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses(id) on delete restrict,
  reference    text not null unique,
  package_id   uuid references public.sms_packages(id),
  package_name text,
  amount_kobo  bigint not null check (amount_kobo > 0),
  fee_kobo     bigint not null default 0 check (fee_kobo >= 0),
  credit_kobo  bigint not null check (credit_kobo > 0),
  started_by   text not null,
  created_at   timestamptz not null default now(),
  credited_at  timestamptz
);
create index if not exists sms_wallet_recharges_business on public.sms_wallet_recharges (business_id, created_at desc);

-- The only door to a balance. Same reference again: returns the first posting and moves nothing.
create or replace function public._sms_wallet_post(p_business uuid, p_type text, p_available bigint, p_reserved bigint, p_reference text,
  p_campaign uuid default null, p_recharge uuid default null, p_actor_id uuid default null, p_actor text default 'System', p_reason text default null)
returns public.sms_wallet_transactions
language plpgsql security definer set search_path = public, pg_temp as $$
declare w public.sms_wallets%rowtype; t public.sms_wallet_transactions%rowtype;
begin
  insert into public.sms_wallets (business_id) values (p_business) on conflict do nothing;
  select * into w from public.sms_wallets where business_id = p_business for update;
  select * into t from public.sms_wallet_transactions where reference = p_reference;
  if found then
    if t.business_id <> p_business or t.type <> p_type then raise exception 'reference % is already used', p_reference using errcode = '23505'; end if;
    return t;
  end if;
  if w.available_kobo + p_available < 0 then raise exception 'insufficient_sms_balance' using errcode = 'SM001'; end if;
  if w.reserved_kobo + p_reserved < 0 then raise exception 'reserved balance would go below zero' using errcode = 'SM002'; end if;
  update public.sms_wallets set available_kobo = available_kobo + p_available, reserved_kobo = reserved_kobo + p_reserved, updated_at = now()
   where business_id = p_business returning * into w;
  insert into public.sms_wallet_transactions (business_id, type, reference, available_delta_kobo, reserved_delta_kobo, available_after_kobo, reserved_after_kobo, campaign_id, recharge_id, actor_id, actor, reason)
  values (p_business, p_type, p_reference, p_available, p_reserved, w.available_kobo, w.reserved_kobo, p_campaign, p_recharge, p_actor_id, p_actor, p_reason) returning * into t;
  return t;
end $$;

-- Settlement handler: credits what the recharge row (written by the server before checkout) says, never the event.
create or replace function public._settle_sms_recharge(i public.payment_intents) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.sms_wallet_recharges%rowtype; t public.sms_wallet_transactions%rowtype;
begin
  select * into r from public.sms_wallet_recharges where id = i.entity_id and reference = i.reference for update;
  if not found or i.entity_type is distinct from 'sms_recharge' then return jsonb_build_object('ok', false, 'reason', 'invalid_recharge_intent'); end if;
  if r.business_id is distinct from i.business_id then return jsonb_build_object('ok', false, 'reason', 'business_mismatch'); end if;
  if r.amount_kobo + r.fee_kobo <> i.expected_amount then return jsonb_build_object('ok', false, 'reason', 'topup_amount_mismatch'); end if;
  if r.credited_at is not null then return jsonb_build_object('ok', false, 'reason', 'reference_already_used'); end if;
  t := public._sms_wallet_post(r.business_id, 'recharge', r.credit_kobo, 0, 'sms:recharge:' || r.reference, null, r.id, null, r.started_by, r.package_name);
  update public.sms_wallet_recharges set credited_at = now() where id = r.id;
  return jsonb_build_object('ok', true, 'business_id', r.business_id, 'new_available', t.available_after_kobo, 'credited_kobo', r.credit_kobo, 'fee_kobo', r.fee_kobo);
end $$;

alter table public.payment_intents drop constraint if exists payment_intents_purpose_check;
alter table public.payment_intents add constraint payment_intents_purpose_check
  check (purpose in ('wallet_topup', 'creator_subscription', 'consultation', 'booking', 'appointment', 'plan_renewal', 'shop_order',
    'business_wallet_topup', 'booking_wallet', 'subscription_wallet', 'consultation_wallet', 'shop_order_wallet', 'plan_renewal_wallet',
    'appointment_fee_wallet', 'sms_wallet_recharge'));

create or replace function public.settle_payment_intent(p_reference text, p_provider text, p_provider_txn_id text, p_amount_kobo bigint, p_currency text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
set lock_timeout = '10s'
set statement_timeout = '30s'
as $function$
declare
  i public.payment_intents%rowtype;
  v_fail text;
  v_res jsonb;
begin
  select * into i from public.payment_intents where reference = p_reference for update;
  if not found then
    return jsonb_build_object('outcome', 'unknown_reference');
  end if;

  if i.status in ('settled', 'refunded') then
    return jsonb_build_object('outcome', 'already_settled', 'intent_id', i.id, 'purpose', i.purpose, 'status', i.status);
  end if;
  if i.status = 'needs_refund' then
    return jsonb_build_object('outcome', 'needs_refund', 'intent_id', i.id, 'purpose', i.purpose, 'reason', i.metadata ->> 'refund_reason');
  end if;

  if p_provider_txn_id is null or btrim(p_provider_txn_id) = '' then
    return jsonb_build_object('outcome', 'rejected', 'reason', 'missing_transaction_id', 'intent_id', i.id);
  end if;
  if i.provider_transaction_id is not null and i.provider_transaction_id <> p_provider_txn_id then
    return jsonb_build_object('outcome', 'rejected', 'reason', 'transaction_id_conflict', 'intent_id', i.id);
  end if;

  v_fail := case
    when p_provider is distinct from i.provider then 'provider_mismatch'
    when p_currency is distinct from i.currency then 'currency_mismatch'
    when p_amount_kobo is distinct from i.expected_amount then 'amount_mismatch'
    else null
  end;

  update public.payment_intents
     set status = 'verified', provider_transaction_id = p_provider_txn_id
   where id = i.id;

  if v_fail is null then
    v_res := case i.purpose
      when 'wallet_topup'           then public._settle_wallet_topup(i)
      when 'creator_subscription'   then public._settle_creator_subscription(i)
      when 'consultation'           then public._settle_consultation(i)
      when 'booking'                then public._settle_booking(i)
      when 'appointment'            then public._settle_booking(i)
      when 'plan_renewal'           then public._settle_plan_renewal(i)
      when 'shop_order'             then public._settle_shop_order(i)
      when 'business_wallet_topup'  then public._settle_business_wallet_topup(i)
      when 'booking_wallet'         then public._settle_booking_wallet(i)
      when 'subscription_wallet'    then public._settle_subscription_wallet(i)
      when 'consultation_wallet'    then public._settle_consultation_wallet(i)
      when 'shop_order_wallet'      then public._settle_shop_order_wallet(i)
      when 'plan_renewal_wallet'    then public._settle_plan_renewal_wallet(i)
      when 'appointment_fee_wallet' then public._settle_appointment_fee_wallet(i)
      when 'sms_wallet_recharge'    then public._settle_sms_recharge(i)
      else null
    end;
    if v_res is null then
      raise exception 'purpose % is not settled by the engine yet', i.purpose using errcode = '0A000';
    end if;
    if coalesce((v_res ->> 'ok')::boolean, false) is not true then
      v_fail := coalesce(v_res ->> 'reason', 'handler_declined');
    end if;
  end if;

  if v_fail is not null then
    update public.payment_intents
       set status = 'needs_refund',
           metadata = metadata || jsonb_build_object('refund_reason', v_fail, 'paid_amount_kobo', p_amount_kobo, 'paid_currency', p_currency)
     where id = i.id;
    return jsonb_build_object('outcome', 'needs_refund', 'intent_id', i.id, 'purpose', i.purpose, 'reason', v_fail);
  end if;

  update public.payment_intents set status = 'settled' where id = i.id;
  return jsonb_build_object('outcome', 'settled', 'intent_id', i.id, 'purpose', i.purpose) || (v_res - 'ok');
end;
$function$;
revoke all on function public.settle_payment_intent(text, text, text, bigint, text) from public, anon, authenticated;
grant execute on function public.settle_payment_intent(text, text, text, bigint, text) to service_role;

-- What a recharge would cost, decided on the server. Service role only (the API has already checked sms_can).
create or replace function public.sms_start_recharge(p_business uuid, p_reference text, p_package uuid, p_amount bigint, p_fee_rate numeric, p_actor text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.sms_platform_settings%rowtype; k public.sms_packages%rowtype; r public.sms_wallet_recharges%rowtype; v_base bigint; v_credit bigint;
begin
  select * into s from public.sms_platform_settings;
  if not s.recharge_enabled then raise exception 'recharge_disabled' using errcode = 'SM010'; end if;
  if s.pilot_only and not (p_business = any (s.pilot_business_ids)) then raise exception 'recharge_disabled' using errcode = 'SM010'; end if;
  if p_fee_rate is null or p_fee_rate < 0 or p_fee_rate > 0.5 then raise exception 'invalid fee rate' using errcode = '22023'; end if;
  if p_package is not null then
    select * into k from public.sms_packages where id = p_package and active;
    if not found then raise exception 'package_unavailable' using errcode = 'SM011'; end if;
    v_base := k.price_kobo; v_credit := k.credit_kobo;
  else
    if not s.allow_custom_amount or p_amount is null or p_amount < s.min_recharge_kobo or p_amount > s.max_recharge_kobo then raise exception 'invalid_amount' using errcode = 'SM012'; end if;
    v_base := p_amount; v_credit := p_amount;
  end if;
  insert into public.sms_wallet_recharges (business_id, reference, package_id, package_name, amount_kobo, fee_kobo, credit_kobo, started_by)
  values (p_business, p_reference, k.id, coalesce(k.name, 'Custom amount'), v_base, round(v_base * p_fee_rate)::bigint, v_credit, p_actor) returning * into r;
  return to_jsonb(r);
end $$;

create or replace function public.sms_wallet_view(p_business uuid, p_before bigint default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s public.sms_platform_settings%rowtype;
begin
  if not coalesce(public.is_platform_admin(), false) then perform public._sms_require(p_business, 'canViewSms'); end if;
  select * into s from public.sms_platform_settings;
  return jsonb_build_object(
    'available_kobo', coalesce((select available_kobo from public.sms_wallets where business_id = p_business), 0),
    'reserved_kobo', coalesce((select reserved_kobo from public.sms_wallets where business_id = p_business), 0),
    'totals', (select jsonb_build_object('recharged', coalesce(sum(available_delta_kobo) filter (where type = 'recharge'), 0), 'charged', coalesce(-sum(reserved_delta_kobo) filter (where type = 'charge'), 0),
                 'refunded', coalesce(sum(available_delta_kobo) filter (where type = 'refund'), 0), 'adjusted', coalesce(sum(available_delta_kobo) filter (where type = 'adjustment'), 0))
                 from public.sms_wallet_transactions where business_id = p_business),
    'transactions', coalesce((select jsonb_agg(to_jsonb(t) order by t.id desc) from (select id, type, reference, available_delta_kobo, reserved_delta_kobo, available_after_kobo, reserved_after_kobo, campaign_id, actor, reason, created_at
                 from public.sms_wallet_transactions where business_id = p_business and (p_before is null or id < p_before) order by id desc limit least(greatest(p_limit, 1), 200)) t), '[]'::jsonb),
    'recharges', coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc) from (select g.id, g.reference, g.package_name, g.amount_kobo, g.fee_kobo, g.credit_kobo, g.started_by, g.created_at, g.credited_at, coalesce(p.status, 'failed') as status
                 from public.sms_wallet_recharges g left join public.payment_intents p on p.reference = g.reference where g.business_id = p_business order by g.created_at desc limit 50) r), '[]'::jsonb),
    'recharge', jsonb_build_object('enabled', s.recharge_enabled and (not s.pilot_only or p_business = any (s.pilot_business_ids)), 'allowed', public.sms_can(p_business, 'canManageSmsWallet'),
      'custom', s.allow_custom_amount, 'min_kobo', s.min_recharge_kobo, 'max_kobo', s.max_recharge_kobo,
      'packages', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'price_kobo', k.price_kobo, 'credit_kobo', k.credit_kobo) order by k.sort_order, k.price_kobo) from public.sms_packages k where k.active), '[]'::jsonb)));
end $$;

-- Every wallet must equal the sum of its ledger, and reserved money must equal the open reservations. Empty = healthy.
create or replace function public.sms_wallet_mismatches() returns table (business_id uuid, problem text)
language sql stable security definer set search_path = public, pg_temp as $$
  select w.business_id, 'balance differs from ledger' from public.sms_wallets w
    left join (select t.business_id, sum(t.available_delta_kobo) a, sum(t.reserved_delta_kobo) r from public.sms_wallet_transactions t group by 1) l on l.business_id = w.business_id
   where w.available_kobo <> coalesce(l.a, 0) or w.reserved_kobo <> coalesce(l.r, 0)
$$;

select public._sms_lock_down();
do $grants$ begin
  revoke all on function public.sms_wallet_view(uuid, bigint, integer), public.sms_start_recharge(uuid, text, uuid, bigint, numeric, text), public.sms_wallet_mismatches() from public, anon, authenticated;
  grant execute on function public.sms_wallet_view(uuid, bigint, integer) to authenticated, service_role;
  grant execute on function public.sms_start_recharge(uuid, text, uuid, bigint, numeric, text), public.sms_wallet_mismatches() to service_role;
end $grants$;
