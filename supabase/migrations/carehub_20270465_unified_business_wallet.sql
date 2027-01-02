-- carehub_20270465_unified_business_wallet.sql
-- Status: applied 2027-01-02; the switch-over has not been run. Applying it changes no balance and no behaviour: everything new waits for business_wallet_cutover(false).
--         Needs carehub_20270464. Safe to run again, before and after the switch-over.
-- Docs:  docs/architecture/Unified-Business-Wallet.md (audit, design, switch-over, undo)
-- Tests: apps/carefind/src/test/wallet/unifiedWallet.db.test.js, unifiedWalletCutover.db.test.js, unifiedWallet.pg.test.js
--
-- WHAT
--   One prepaid balance per business for every CareHub service, in the wallet and the ledger that already exist.
--   * business_wallets gains spendable_balance (prepaid money for CareHub services) and reserved_balance (held for work on its way).
--     available_balance and held_balance keep their meaning: customers' payments, withdrawable or not yet earned. The two kinds of money
--     share a row, a lock and a ledger, and are never mixed by themselves: the owner moves earnings across, with the withdrawal PIN.
--     Prepaid money cannot be withdrawn, so credit CareHub gave away can never leave as cash.
--   * business_wallet_transactions gains what each entry did to the two new balances, its category, description, actor and source.
--     amount stays "what this entry did to the whole wallet": holding money is 0, spending it is negative.
--   * _bw_post() is the only writer of the new balances (a trigger refuses any other). Entries that touch them can never be changed.
--   * charge_business_wallet / refund_business_wallet_charge: what any paid service calls. Prices stay with the service.
--   * After the switch-over _sms_wallet_post() writes here, so the campaign engine is the same code on the one balance.
--   * business_wallet_cutover(dry_run) moves every SMS balance, once, all or nothing, with a report. business_wallet_cutover_undo() puts it back
--     while nothing has happened since.
--
-- CHANGES TO EXISTING OBJECTS
--   _sms_wallet_post, sms_wallet_mismatches, _settle_business_wallet_topup, reconcile_business_wallets, _sms_business_wallet_spendable are replaced.
--   SMS functions that read the SMS balance or its ledger are edited in place, from their live definition, to read two views that answer from
--   the old tables before the switch-over and from the business wallet after it. _sms_wallet_pay_open, sms_start_recharge, _sms_send_problem,
--   sms_compose_options, sms_admin_adjust_wallet, renew_business_plan, _settle_plan_renewal_wallet and _settle_appointment_fee_wallet gain one condition each.
--
-- ROLLBACK: before the switch-over, nothing to do. After it: business_wallet_cutover_undo('reason') while there is no new entry; later,
--   suspend spending and correct forward. Never drop sms_wallets or sms_wallet_transactions: they are the history.

do $pre$ begin
  if to_regprocedure('public._sms_can_buy(uuid)') is null then raise exception 'Apply carehub_20270463_sms_automatic_access first'; end if;
  if to_regprocedure('public.reconcile_business_wallets()') is null then raise exception 'Apply carefind_20261115_business_wallet_reconciliation first'; end if;
  if (select prosrc from pg_proc where oid = 'public._settle_business_wallet_topup(public.payment_intents)'::regprocedure) not like '%base_amount_kobo%' then
    raise exception 'Apply carefind_20261030_topup_processing_fee first'; end if;
end $pre$;

-- 1. Balances, ledger, settings -----------------------------------------------------------------------------------------------------
alter table public.business_wallets
  add column if not exists spendable_balance bigint not null default 0,
  add column if not exists reserved_balance bigint not null default 0,
  add column if not exists spending_suspended_at timestamptz,
  add column if not exists spending_suspended_reason text;
alter table public.business_wallets drop constraint if exists business_wallets_spendable_nonnegative, drop constraint if exists business_wallets_reserved_nonnegative;
alter table public.business_wallets add constraint business_wallets_spendable_nonnegative check (spendable_balance >= 0), add constraint business_wallets_reserved_nonnegative check (reserved_balance >= 0);

alter table public.business_wallet_transactions
  add column if not exists entry_no bigint generated always as identity,
  add column if not exists spendable_delta bigint not null default 0,
  add column if not exists reserved_delta bigint not null default 0,
  add column if not exists spendable_after bigint,
  add column if not exists reserved_after bigint,
  add column if not exists category text,
  add column if not exists description text,
  add column if not exists service_ref uuid,
  add column if not exists recharge_id uuid,
  add column if not exists related_reference text,
  add column if not exists currency text not null default 'NGN',
  add column if not exists actor_id uuid,
  add column if not exists actor text;
alter table public.business_wallet_transactions drop constraint if exists business_wallet_tx_category_check, drop constraint if exists business_wallet_tx_entry_check;
alter table public.business_wallet_transactions
  add constraint business_wallet_tx_category_check check (category is null or category in ('funding', 'transfer', 'migration', 'adjustment', 'sms', 'subscription', 'advertising', 'premium', 'other_service')),
  -- An entry on the prepaid balances always says what it was for; one that spends always names the service.
  add constraint business_wallet_tx_entry_check check ((spendable_delta = 0 and reserved_delta = 0) or (category is not null and reference is not null and description is not null and actor is not null and spendable_after is not null and reserved_after is not null
    and (type not in ('service_charge', 'service_refund', 'funds_reserved', 'funds_released') or category in ('sms', 'subscription', 'advertising', 'premium', 'other_service'))));
create unique index if not exists business_wallet_tx_prepaid_ref_uniq on public.business_wallet_transactions (reference) where spendable_delta <> 0 or reserved_delta <> 0;
create index if not exists business_wallet_tx_history on public.business_wallet_transactions (business_id, created_at desc);
create index if not exists business_wallet_tx_related on public.business_wallet_transactions (related_reference) where related_reference is not null;

create table if not exists public.business_wallet_settings (
  id                  boolean primary key default true check (id),
  unified_at          timestamptz,  -- null: the SMS wallet is still in use
  unified_run         uuid,
  min_topup_kobo      bigint not null default 10000 check (min_topup_kobo >= 10000),
  max_topup_kobo      bigint not null default 10000000 check (max_topup_kobo <= 1000000000),
  move_daily_cap_kobo bigint not null default 10000000 check (move_daily_cap_kobo >= 0),
  updated_at          timestamptz not null default now(),
  check (max_topup_kobo >= min_topup_kobo)
);
insert into public.business_wallet_settings (id) values (true) on conflict do nothing;

create table if not exists public.business_wallet_migrations (
  run_id                    uuid not null,
  business_id               uuid not null,  -- no foreign key: the record outlives a deleted business
  scenario                  text not null,
  sms_available_before      bigint not null, sms_reserved_before bigint not null,
  wallet_available_before   bigint not null, wallet_held_before  bigint not null,
  unexplained_kobo          bigint not null,
  topups_moved_kobo         bigint not null,
  spendable_after           bigint not null, reserved_after bigint not null, wallet_available_after bigint not null, wallet_held_after bigint not null,
  pending_sms_payments      integer not null,
  done_at                   timestamptz not null default now(),
  undone_at                 timestamptz,
  primary key (run_id, business_id)
);
create table if not exists public.business_wallet_admin_audit (
  id bigint generated always as identity primary key, actor_id uuid, actor_email text, action text not null, business_id uuid, reason text not null check (length(btrim(reason)) >= 10),
  details jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
);

create or replace function public._bw_unified() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$ select coalesce((select unified_at is not null from public.business_wallet_settings), false) $$;

-- Every posting holds this shared; the switch-over takes it alone, so no posting can see "not yet" and then write to a wallet that has closed.
create or replace function public._bw_gate(p_alone boolean default false) returns void
language plpgsql set search_path = public, pg_temp as $$
begin
  if p_alone then perform pg_advisory_xact_lock(hashtext('business_wallet_cutover')); else perform pg_advisory_xact_lock_shared(hashtext('business_wallet_cutover')); end if;
end $$;

-- 2. Nothing but _bw_post moves prepaid money ---------------------------------------------------------------------------------------
create or replace function public._bw_balance_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    if old.spendable_balance <> 0 or old.reserved_balance <> 0 then raise exception 'A wallet that holds prepaid money cannot be deleted' using errcode = '55000'; end if;
    return old;
  end if;
  if coalesce(current_setting('app.business_wallet_write', true), '') = 'on' then return new; end if;
  if (tg_op = 'INSERT' and (new.spendable_balance <> 0 or new.reserved_balance <> 0))
     or (tg_op = 'UPDATE' and (new.spendable_balance <> old.spendable_balance or new.reserved_balance <> old.reserved_balance)) then
    raise exception 'Prepaid balances change only through the wallet ledger' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists business_wallets_prepaid_guard on public.business_wallets;
create trigger business_wallets_prepaid_guard before insert or update or delete on public.business_wallets for each row execute function public._bw_balance_guard();

create or replace function public._bw_ledger_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    if (new.spendable_delta <> 0 or new.reserved_delta <> 0) and coalesce(current_setting('app.business_wallet_write', true), '') <> 'on' then
      raise exception 'Prepaid entries are written only by the wallet ledger' using errcode = '42501'; end if;
    return new;
  end if;
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then return old; end if; -- the whole business is being deleted
  if old.spendable_delta <> 0 or old.reserved_delta <> 0 or (tg_op = 'UPDATE' and (new.spendable_delta <> 0 or new.reserved_delta <> 0)) then
    raise exception 'business_wallet_transactions is append-only' using errcode = '55000'; end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists business_wallet_tx_prepaid_guard on public.business_wallet_transactions;
create trigger business_wallet_tx_prepaid_guard before insert or update or delete on public.business_wallet_transactions for each row execute function public._bw_ledger_guard();
drop trigger if exists business_wallet_admin_audit_append_only on public.business_wallet_admin_audit;
create trigger business_wallet_admin_audit_append_only before update or delete on public.business_wallet_admin_audit for each row execute function public._sms_append_only();

create or replace function public._bw_sms_wallet_closed() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if (new.available_kobo <> 0 or new.reserved_kobo <> 0) and public._bw_unified() then raise exception 'The SMS wallet is closed: use the business wallet' using errcode = '55000'; end if;
  return new;
end $$;
drop trigger if exists sms_wallets_closed on public.sms_wallets;
create trigger sms_wallets_closed before insert or update on public.sms_wallets for each row execute function public._bw_sms_wallet_closed();

-- The only writer of the prepaid balances. Same reference again: returns the first entry and moves nothing.
-- p_amount is the change to the whole wallet, so p_amount - p_spendable - p_reserved is what moves in or out of the withdrawable balance.
create or replace function public._bw_post(p_business uuid, p_type text, p_category text, p_amount bigint, p_spendable bigint, p_reserved bigint, p_reference text, p_description text,
  p_service_ref uuid default null, p_actor_id uuid default null, p_actor text default 'System', p_related text default null, p_recharge uuid default null)
returns public.business_wallet_transactions
language plpgsql security definer set search_path = public, pg_temp as $$
declare w public.business_wallets%rowtype; t public.business_wallet_transactions%rowtype; v_earnings bigint := p_amount - p_spendable - p_reserved;
begin
  if p_spendable = 0 and p_reserved = 0 then raise exception 'An entry must move prepaid money' using errcode = '22023'; end if;
  insert into public.business_wallets (business_id) values (p_business) on conflict do nothing;
  select * into w from public.business_wallets where business_id = p_business for update;
  select * into t from public.business_wallet_transactions where reference = p_reference and (spendable_delta <> 0 or reserved_delta <> 0);
  if found then
    if t.business_id <> p_business or t.type <> p_type or t.category <> p_category or t.amount <> p_amount or t.spendable_delta <> p_spendable or t.reserved_delta <> p_reserved then raise exception 'reference % is already used', p_reference using errcode = '23505'; end if;
    return t;
  end if;
  if w.spending_suspended_at is not null and p_spendable < 0 and p_type in ('service_charge', 'funds_reserved') then raise exception 'wallet_suspended' using errcode = 'BW003'; end if;
  if w.spendable_balance + p_spendable < 0 then raise exception 'insufficient_wallet_balance' using errcode = 'BW001'; end if;
  if w.reserved_balance + p_reserved < 0 then raise exception 'reserved balance would go below zero' using errcode = 'BW002'; end if;
  if w.available_balance + v_earnings < 0 then raise exception 'withdrawable balance would go below zero' using errcode = 'BW002'; end if;
  perform set_config('app.business_wallet_write', 'on', true);
  update public.business_wallets set spendable_balance = spendable_balance + p_spendable, reserved_balance = reserved_balance + p_reserved, available_balance = available_balance + v_earnings, updated_at = now()
   where business_id = p_business returning * into w;
  insert into public.business_wallet_transactions (business_id, type, amount, reference, status, category, description, spendable_delta, reserved_delta, spendable_after, reserved_after, service_ref, recharge_id, related_reference, actor_id, actor)
  values (p_business, p_type, p_amount, p_reference, 'confirmed', p_category, left(p_description, 300), p_spendable, p_reserved, w.spendable_balance, w.reserved_balance, p_service_ref, p_recharge, p_related, p_actor_id, coalesce(p_actor, 'System')) returning * into t;
  perform set_config('app.business_wallet_write', '', true);
  return t;
end $$;

-- 3. What a paid service calls (service role only) ------------------------------------------------------------------------------------
create or replace function public.charge_business_wallet(p_business uuid, p_service text, p_amount bigint, p_reference text, p_description text,
  p_service_ref uuid default null, p_actor_id uuid default null, p_actor text default 'System') returns jsonb
language plpgsql security definer set search_path = public, pg_temp set lock_timeout = '10s' set statement_timeout = '30s' as $$
declare t public.business_wallet_transactions%rowtype; v_repeated boolean;
begin
  if p_service is null or p_service not in ('sms', 'subscription', 'advertising', 'premium', 'other_service') then raise exception 'Unknown service' using errcode = '22023'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 2000000000 or coalesce(btrim(p_reference), '') = '' or coalesce(btrim(p_description), '') = '' then raise exception 'Invalid charge' using errcode = '22023'; end if;
  perform public._bw_gate();
  if not public._bw_unified() then return jsonb_build_object('ok', false, 'reason', 'not_open'); end if;
  if not exists (select 1 from public.businesses where id = p_business and status = 'active') then return jsonb_build_object('ok', false, 'reason', 'business_not_active'); end if;
  perform 1 from public.business_wallets where business_id = p_business for update;
  v_repeated := exists (select 1 from public.business_wallet_transactions where reference = p_reference and spendable_delta <> 0);
  begin
    t := public._bw_post(p_business, 'service_charge', p_service, -p_amount, -p_amount, 0, p_reference, p_description, p_service_ref, p_actor_id, p_actor);
  exception when sqlstate 'BW001' then
      return jsonb_build_object('ok', false, 'reason', 'insufficient', 'spendable_kobo', coalesce((select spendable_balance from public.business_wallets where business_id = p_business), 0));
    when sqlstate 'BW003' then return jsonb_build_object('ok', false, 'reason', 'suspended');
  end;
  return jsonb_build_object('ok', true, 'repeated', v_repeated, 'reference', t.reference, 'charged_kobo', p_amount, 'spendable_kobo', t.spendable_after);
end $$;

-- Gives back all or part of one charge. A service can only refund its own, and never more than it charged.
create or replace function public.refund_business_wallet_charge(p_service text, p_charge_reference text, p_amount bigint, p_reference text, p_reason text, p_actor_id uuid default null, p_actor text default 'System') returns jsonb
language plpgsql security definer set search_path = public, pg_temp set lock_timeout = '10s' set statement_timeout = '30s' as $$
declare c public.business_wallet_transactions%rowtype; t public.business_wallet_transactions%rowtype; v_done bigint;
begin
  if p_amount is null or p_amount <= 0 or coalesce(btrim(p_reference), '') = '' or coalesce(btrim(p_reason), '') = '' then raise exception 'Invalid refund' using errcode = '22023'; end if;
  perform public._bw_gate();
  select * into c from public.business_wallet_transactions where reference = p_charge_reference and type = 'service_charge' and category = p_service and spendable_delta < 0;
  if not found then return jsonb_build_object('ok', false, 'reason', 'charge_not_found'); end if;
  perform 1 from public.business_wallets where business_id = c.business_id for update;
  select * into t from public.business_wallet_transactions where reference = p_reference and spendable_delta <> 0;
  if found then
    if t.related_reference is distinct from p_charge_reference or t.amount <> p_amount then raise exception 'reference % is already used', p_reference using errcode = '23505'; end if;
    return jsonb_build_object('ok', true, 'repeated', true, 'spendable_kobo', t.spendable_after);
  end if;
  select coalesce(sum(amount), 0) into v_done from public.business_wallet_transactions where related_reference = p_charge_reference and type = 'service_refund';
  if v_done + p_amount > -c.amount then return jsonb_build_object('ok', false, 'reason', 'more_than_charged', 'left_kobo', -c.amount - v_done); end if;
  t := public._bw_post(c.business_id, 'service_refund', c.category, p_amount, p_amount, 0, p_reference, p_reason, c.service_ref, p_actor_id, p_actor, p_charge_reference);
  return jsonb_build_object('ok', true, 'repeated', false, 'spendable_kobo', t.spendable_after);
end $$;

-- The CareHub plan. The API looked the price up and verified the owner. The charge and the renewal happen together or not at all.
create or replace function public.pay_plan_from_business_wallet(p_request uuid, p_business uuid, p_months integer, p_naira integer, p_actor_id uuid, p_actor text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp set lock_timeout = '10s' set statement_timeout = '30s' as $$
declare v_ref text := 'ch_planbw_' || replace(p_request::text, '-', ''); v jsonb; r record;
begin
  if p_request is null or p_months is null or p_months not in (1, 12) or coalesce(p_naira, 0) <= 0 then raise exception 'Invalid plan payment' using errcode = '22023'; end if;
  v := public.charge_business_wallet(p_business, 'subscription', p_naira::bigint * 100, v_ref, format('CareHub plan, %s', case p_months when 1 then '1 month' else '12 months' end), null, p_actor_id, p_actor);
  if (v ->> 'ok')::boolean is not true then return v; end if;
  if (v ->> 'repeated')::boolean then return v || jsonb_build_object('new_expiry', (select plan_expires_at from public.businesses where id = p_business)); end if;
  select * into r from public.renew_business_plan(p_business, p_months, p_naira, v_ref);
  if r.already_processed then raise exception 'This plan payment was already used' using errcode = '55000'; end if;
  return v || jsonb_build_object('new_expiry', r.new_expiry, 'payment_id', r.payment_id);
end $$;

-- 4. Money in -------------------------------------------------------------------------------------------------------------------------
create or replace function public._settle_business_wallet_topup(i public.payment_intents) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_credit bigint; v_base bigint; v_fee bigint; v_new bigint; t public.business_wallet_transactions%rowtype;
begin
  if i.business_id is null then return jsonb_build_object('ok', false, 'reason', 'invalid_topup_intent'); end if;
  v_credit := i.expected_amount;
  if i.metadata ? 'base_amount_kobo' then
    begin
      v_base := (i.metadata ->> 'base_amount_kobo')::bigint; v_fee := coalesce((i.metadata ->> 'fee_kobo')::bigint, 0);
    exception when others then return jsonb_build_object('ok', false, 'reason', 'topup_amount_mismatch');
    end;
    if v_base is null or v_base <= 0 or v_fee < 0 or v_base + v_fee <> i.expected_amount then return jsonb_build_object('ok', false, 'reason', 'topup_amount_mismatch'); end if;
    v_credit := v_base;
  end if;
  perform public._bw_gate();
  if public._bw_unified() then
    insert into public.business_wallets (business_id) values (i.business_id) on conflict do nothing;
    perform 1 from public.business_wallets where business_id = i.business_id for update;
    if exists (select 1 from public.business_wallet_transactions where reference = i.reference and type = 'topup') then return jsonb_build_object('ok', false, 'reason', 'reference_already_used'); end if;
    t := public._bw_post(i.business_id, 'topup', 'funding', v_credit, v_credit, 0, i.reference, 'Money added', null, null, 'Paystack');
    v_new := t.spendable_after;
  else
    insert into public.business_wallet_transactions (business_id, type, amount, reference, status) values (i.business_id, 'topup', v_credit, i.reference, 'confirmed') on conflict (reference) where type = 'topup' do nothing;
    if not found then return jsonb_build_object('ok', false, 'reason', 'reference_already_used'); end if;
    insert into public.business_wallets (business_id, available_balance) values (i.business_id, v_credit)
      on conflict (business_id) do update set available_balance = public.business_wallets.available_balance + excluded.available_balance, updated_at = now() returning available_balance into v_new;
  end if;
  return jsonb_build_object('ok', true, 'business_id', i.business_id, 'new_available', v_new, 'credited_kobo', v_credit, 'fee_kobo', coalesce(v_fee, 0));
end $$;

-- Withdrawable money that the ledger explains. 'release' and 'shop_release' only move money from held to available.
create or replace function public._sms_business_wallet_spendable(p_business uuid) returns bigint
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select greatest(0, least(w.available_balance::bigint, coalesce((select sum(t.amount - t.spendable_delta - t.reserved_delta) from public.business_wallet_transactions t
      where t.business_id = w.business_id and t.status is distinct from 'pending' and t.type not in ('shop_release', 'release')), 0)::bigint - w.held_balance))
    from public.business_wallets w where w.business_id = p_business), 0)
$$;

-- The owner turns earnings into prepaid money. Takes the place of sms_pay_from_business_wallet and keeps its rules: owner only, the withdrawal
-- PIN (checked by the API), only explained money, a daily limit, one result per request id, and no way back.
create or replace function public.business_wallet_move_earnings(p_request uuid, p_business uuid, p_amount bigint, p_actor_id uuid, p_actor_email text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp set lock_timeout = '10s' set statement_timeout = '30s' as $$
declare v_ref text := 'ch_bwmove_' || replace(p_request::text, '-', ''); t public.business_wallet_transactions%rowtype; v_movable bigint; v_left bigint;
begin
  if p_request is null or p_actor_id is null or p_amount is null or p_amount < 10000 or p_amount > 2000000000 then raise exception 'Enter an amount of at least N100.' using errcode = '22023'; end if;
  if not public._sms_is_account_owner(p_business, p_actor_email) then raise exception 'Only the account owner can use earnings.' using errcode = '42501'; end if;
  perform public._bw_gate();
  if not public._bw_unified() or not exists (select 1 from public.businesses where id = p_business and status = 'active') then return jsonb_build_object('ok', false, 'reason', 'not_open'); end if;
  perform 1 from public.business_wallets where business_id = p_business for update;
  select * into t from public.business_wallet_transactions where reference = v_ref;
  if found then
    if t.business_id <> p_business or t.spendable_delta <> p_amount then raise exception 'This request was already used for something else.' using errcode = '55000'; end if;
    return jsonb_build_object('ok', true, 'repeated', true, 'spendable_kobo', t.spendable_after);
  end if;
  v_movable := public._sms_business_wallet_spendable(p_business);
  if v_movable < p_amount then return jsonb_build_object('ok', false, 'reason', 'insufficient', 'movable_kobo', v_movable); end if;
  select s.move_daily_cap_kobo - coalesce((select sum(x.spendable_delta) from public.business_wallet_transactions x where x.business_id = p_business and x.type = 'earnings_moved' and x.created_at > now() - interval '24 hours'), 0) into v_left from public.business_wallet_settings s;
  if p_amount > v_left then return jsonb_build_object('ok', false, 'reason', 'daily_limit', 'left_kobo', greatest(v_left, 0)); end if;
  t := public._bw_post(p_business, 'earnings_moved', 'transfer', 0, p_amount, 0, v_ref, 'Moved from earnings', null, p_actor_id, p_actor_email);
  return jsonb_build_object('ok', true, 'repeated', false, 'spendable_kobo', t.spendable_after);
end $$;

-- 5. Bulk SMS on the one balance --------------------------------------------------------------------------------------------------------
create or replace function public._sms_wallet_post(p_business uuid, p_type text, p_available bigint, p_reserved bigint, p_reference text,
  p_campaign uuid default null, p_recharge uuid default null, p_actor_id uuid default null, p_actor text default 'System', p_reason text default null)
returns public.sms_wallet_transactions
language plpgsql security definer set search_path = public, pg_temp as $$
declare w public.sms_wallets%rowtype; t public.sms_wallet_transactions%rowtype; b public.business_wallet_transactions%rowtype; v_text text;
begin
  perform public._bw_gate();
  if public._bw_unified() then
    -- A reference used before the switch-over still counts: its money was moved then.
    select * into t from public.sms_wallet_transactions where reference = p_reference;
    if found then
      if t.business_id <> p_business or t.type <> p_type then raise exception 'reference % is already used', p_reference using errcode = '23505'; end if;
      return t;
    end if;
    v_text := case p_type when 'recharge' then 'Money added for SMS' when 'reserve' then 'Held for SMS' when 'charge' then 'SMS sent' when 'release' then 'SMS money not used' when 'refund' then 'SMS refund' else 'Adjustment by CareHub' end || coalesce(': ' || nullif(btrim(p_reason), ''), '');
    begin
      b := public._bw_post(p_business, case p_type when 'recharge' then 'topup' when 'reserve' then 'funds_reserved' when 'charge' then 'service_charge' when 'release' then 'funds_released' when 'refund' then 'service_refund' else 'adjustment' end,
        case p_type when 'recharge' then 'funding' when 'adjustment' then 'adjustment' else 'sms' end, p_available + p_reserved, p_available, p_reserved, p_reference, v_text, p_campaign, p_actor_id, p_actor, null, p_recharge);
    exception when sqlstate 'BW001' then raise exception 'insufficient_sms_balance' using errcode = 'SM001';
      when sqlstate 'BW002' then raise exception 'reserved balance would go below zero' using errcode = 'SM002';
    end;
    t.id := 1000000000000 + b.entry_no; t.business_id := b.business_id; t.type := p_type; t.reference := b.reference; t.available_delta_kobo := b.spendable_delta; t.reserved_delta_kobo := b.reserved_delta;
    t.available_after_kobo := b.spendable_after; t.reserved_after_kobo := b.reserved_after; t.currency := 'NGN'; t.status := 'posted'; t.campaign_id := b.service_ref; t.recharge_id := b.recharge_id;
    t.actor_id := b.actor_id; t.actor := b.actor; t.reason := p_reason; t.created_at := b.created_at;
    return t;
  end if;
  insert into public.sms_wallets (business_id) values (p_business) on conflict do nothing;
  select * into w from public.sms_wallets where business_id = p_business for update;
  select * into t from public.sms_wallet_transactions where reference = p_reference;
  if found then
    if t.business_id <> p_business or t.type <> p_type then raise exception 'reference % is already used', p_reference using errcode = '23505'; end if;
    return t;
  end if;
  if w.available_kobo + p_available < 0 then raise exception 'insufficient_sms_balance' using errcode = 'SM001'; end if;
  if w.reserved_kobo + p_reserved < 0 then raise exception 'reserved balance would go below zero' using errcode = 'SM002'; end if;
  update public.sms_wallets set available_kobo = available_kobo + p_available, reserved_kobo = reserved_kobo + p_reserved, updated_at = now() where business_id = p_business returning * into w;
  insert into public.sms_wallet_transactions (business_id, type, reference, available_delta_kobo, reserved_delta_kobo, available_after_kobo, reserved_after_kobo, campaign_id, recharge_id, actor_id, actor, reason)
  values (p_business, p_type, p_reference, p_available, p_reserved, w.available_kobo, w.reserved_kobo, p_campaign, p_recharge, p_actor_id, p_actor, p_reason) returning * into t;
  return t;
end $$;

create or replace view public._bw_sms_balances with (security_invoker = true) as
  select business_id, available_kobo, reserved_kobo, updated_at from public.sms_wallets where not public._bw_unified()
  union all select business_id, spendable_balance, reserved_balance, updated_at from public.business_wallets where public._bw_unified();

-- SMS money in both ledgers as one list. The closing entries of the old one are left out: they only carry the balance over.
create or replace view public._bw_sms_ledger with (security_invoker = true) as
  select id, business_id, type, reference, available_delta_kobo, reserved_delta_kobo, available_after_kobo, reserved_after_kobo, campaign_id, recharge_id, actor_id, actor, reason, created_at
    from public.sms_wallet_transactions where reference not like 'sms:migrate:%'
  union all select 1000000000000 + entry_no, business_id, case type when 'topup' then 'recharge' when 'funds_reserved' then 'reserve' when 'service_charge' then 'charge' when 'funds_released' then 'release' when 'service_refund' then 'refund' else 'adjustment' end,
      reference, spendable_delta, reserved_delta, spendable_after, reserved_after, service_ref, recharge_id, actor_id, actor, description, created_at
    from public.business_wallet_transactions where (spendable_delta <> 0 or reserved_delta <> 0) and (category in ('sms', 'adjustment') or recharge_id is not null);
revoke all on public._bw_sms_balances, public._bw_sms_ledger from public, anon, authenticated, service_role;

create or replace function public.sms_wallet_mismatches() returns table (business_id uuid, problem text)
language sql stable security definer set search_path = public, pg_temp as $$
  select w.business_id, 'balance differs from ledger' from public.sms_wallets w
    left join (select t.business_id, sum(t.available_delta_kobo) a, sum(t.reserved_delta_kobo) r from public.sms_wallet_transactions t group by 1) l on l.business_id = w.business_id
   where w.available_kobo <> coalesce(l.a, 0) or w.reserved_kobo <> coalesce(l.r, 0)
  union all
  select w.business_id, 'prepaid balance differs from ledger' from public.business_wallets w
    left join (select t.business_id, sum(t.spendable_delta) a, sum(t.reserved_delta) r from public.business_wallet_transactions t group by 1) l on l.business_id = w.business_id
   where w.spendable_balance <> coalesce(l.a, 0) or w.reserved_balance <> coalesce(l.r, 0)
  union all
  select w.business_id, 'reserved money differs from campaigns' from public._bw_sms_balances w
    left join (select c.business_id, sum(c.reserved_kobo) r from public.sms_campaigns c group by 1) k on k.business_id = w.business_id where w.reserved_kobo <> coalesce(k.r, 0)
$$;

-- The nightly check: the four balances together equal the ledger, and each prepaid balance equals its own column.
create or replace function public.reconcile_business_wallets() returns table (business_id uuid, kind text, detail text, balance_total bigint, ledger_total bigint, delta bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return query
  with l as (
    select b.business_id, (b.held_balance + b.available_balance + b.spendable_balance + b.reserved_balance)::bigint as balance, b.spendable_balance as s, b.reserved_balance as r, count(t.id)::int as n,
           coalesce(sum(t.amount) filter (where t.status is distinct from 'pending' and t.type not in ('shop_release', 'release')), 0)::bigint as total,
           coalesce(sum(t.amount) filter (where t.status is distinct from 'pending' and t.type in ('shop_release', 'release')), 0)::bigint as released,
           coalesce(sum(t.spendable_delta), 0)::bigint as ls, coalesce(sum(t.reserved_delta), 0)::bigint as lr
      from public.business_wallets b left join public.business_wallet_transactions t on t.business_id = b.business_id group by b.business_id)
  select l.business_id, case when l.n = 0 then 'no_ledger_rows' when l.balance <> l.total then 'balance_not_derivable' else 'prepaid_not_derivable' end,
         case when l.n = 0 then format('Wallet holds %s kobo and has no ledger row at all', l.balance)
              when l.balance <> l.total then format('Wallet holds %s kobo, ledger explains %s (delta %s, %s rows, %s released)', l.balance, l.total, l.balance - l.total, l.n, l.released)
              else format('Prepaid balance is %s and held %s kobo, ledger explains %s and %s', l.s, l.r, l.ls, l.lr) end, l.balance, l.total, l.balance - l.total
    from l where l.n = 0 or l.balance <> l.total or l.s <> l.ls or l.r <> l.lr order by l.business_id;
end $$;

-- Edits to live definitions. Each must find exactly what it changes, or find it already changed.
create or replace function pg_temp.patch(p_function regprocedure, p_from text, p_to text) returns void language plpgsql as $$
declare d text := pg_get_functiondef(p_function); n integer;
begin
  if position(p_to in d) > 0 then return; end if;
  n := (length(d) - length(replace(d, p_from, ''))) / length(p_from);
  if n <> 1 then raise exception '% has % places to change, expected 1: its definition is not the one this migration knows', p_function, n; end if;
  execute replace(d, p_from, p_to);
end $$;
do $edit$ declare f record; d text; begin
  for f in select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' and (p.proname like 'sms\_%' or p.proname like '\_sms\_%') and p.proname not in ('_sms_wallet_post', 'sms_wallet_mismatches')
             and (p.prosrc ~ 'public\.sms_wallets\M' or p.prosrc ~ 'public\.sms_wallet_transactions(?!%)') loop
    d := regexp_replace(regexp_replace(pg_get_functiondef(f.oid), 'public\.sms_wallets\M(?!%)', 'public._bw_sms_balances', 'g'), 'public\.sms_wallet_transactions(?!%)', 'public._bw_sms_ledger', 'g');
    execute d;
  end loop;
end $edit$;
select pg_temp.patch('public._sms_wallet_pay_open(uuid)', 'select s.wallet_pay_enabled and ', 'select not public._bw_unified() and s.wallet_pay_enabled and ');
select pg_temp.patch('public.sms_start_recharge(uuid, text, uuid, bigint, numeric, text)', 'if not s.recharge_enabled then', 'if not s.recharge_enabled or public._bw_unified() then');
select pg_temp.patch('public._sms_send_problem(uuid, uuid, text, text)', 'if p_sender is null then return ''sender_missing''; end if;',
  'if exists (select 1 from public.business_wallets w where w.business_id = p_business and w.spending_suspended_at is not null) then return ''wallet_suspended''; end if;
  if p_sender is null then return ''sender_missing''; end if;');
select pg_temp.patch('public.sms_compose_options(uuid)', 'jsonb_build_object(''access'', public._sms_access(p_business),', 'jsonb_build_object(''unified_wallet'', public._bw_unified(), ''access'', public._sms_access(p_business),');
-- A plan paid here is recorded as 'wallet' while it is being written, because the affiliate commission reads it then.
select pg_temp.patch('public.renew_business_plan(uuid, integer, integer, text)', 'case when v_purpose = ''plan_renewal_wallet'' then',
  'case when v_purpose = ''plan_renewal_wallet'' or exists (select 1 from public.business_wallet_transactions t where t.reference = p_reference and t.type = ''service_charge'' and t.category = ''subscription'') then');
-- One way to adjust a balance: business_wallet_admin_adjust.
select pg_temp.patch('public.sms_admin_adjust_wallet(uuid, uuid, bigint, text)', 'perform public._sms_require_admin();', 'perform public._sms_require_admin();
  if public._bw_unified() then raise exception ''Adjust this in Business wallets.'' using errcode = ''55000''; end if;');
-- These two spend withdrawable money and nothing starts them. Plans are paid with pay_plan_from_business_wallet.
select pg_temp.patch('public._settle_plan_renewal_wallet(public.payment_intents)', 'if i.business_id is null then', 'if public._bw_unified() then return jsonb_build_object(''ok'', false, ''reason'', ''retired''); end if;
  if i.business_id is null then');
select pg_temp.patch('public._settle_appointment_fee_wallet(public.payment_intents)', 'if i.business_id is null or i.entity_id is null then', 'if public._bw_unified() then return jsonb_build_object(''ok'', false, ''reason'', ''retired''); end if;
  if i.business_id is null or i.entity_id is null then');

-- 6. The switch-over ----------------------------------------------------------------------------------------------------------------------
-- What would happen to each wallet. Top-ups nobody has spent or withdrawn were bought to be used in CareHub, so they become prepaid money;
-- withdrawals are taken to have used earnings first. Money no ledger row explains is never touched.
create or replace function public._bw_cutover_plan() returns table (business_id uuid, scenario text, sms_available bigint, sms_reserved bigint, wallet_available bigint, wallet_held bigint, unexplained bigint, topups bigint, pending integer)
language sql stable security definer set search_path = public, pg_temp as $$
  with ids as (select business_id from public.sms_wallets union select business_id from public.business_wallets
      union select p.business_id from public.payment_intents p where p.business_id is not null and p.purpose = 'sms_wallet_recharge' and p.status in ('created', 'pending', 'verified')),
  x as (select i.business_id, coalesce(s.available_kobo, 0) sa, coalesce(s.reserved_kobo, 0) sr, coalesce(w.available_balance, 0)::bigint wa, coalesce(w.held_balance, 0)::bigint wh, s.business_id is not null has_sms, w.business_id is not null has_wallet,
      coalesce((select sum(t.amount - t.spendable_delta - t.reserved_delta) from public.business_wallet_transactions t where t.business_id = i.business_id and t.status is distinct from 'pending' and t.type not in ('shop_release', 'release')), 0)::bigint explained,
      coalesce((select sum(t.amount - t.spendable_delta - t.reserved_delta) from public.business_wallet_transactions t where t.business_id = i.business_id and t.status is distinct from 'pending' and t.type in ('topup', 'sms_credit', 'plan_payment', 'appointment_fee', 'topup_reclassified')), 0)::bigint unspent
    from ids i left join public.sms_wallets s on s.business_id = i.business_id left join public.business_wallets w on w.business_id = i.business_id)
  select x.business_id, case when has_sms and has_wallet then 'both' when has_sms then 'sms_only' when has_wallet then 'business_only' else 'payment_only' end, sa, sr, wa, wh, wa + wh - explained,
         greatest(0, least(unspent, public._sms_business_wallet_spendable(x.business_id))),
         (select count(*)::int from public.payment_intents p where p.business_id = x.business_id and p.purpose = 'sms_wallet_recharge' and p.status in ('created', 'pending', 'verified'))
    from x
$$;

-- Empty = the switch-over may go ahead.
create or replace function public._bw_cutover_blockers() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(b), '[]'::jsonb) from (
    select jsonb_build_object('business_id', m.business_id, 'problem', m.problem) b from public.sms_wallet_mismatches() m
    -- Two balances are separate money only if every purchase from the business wallet left it.
    union all select jsonb_build_object('business_id', r.business_id, 'problem', 'SMS credit from the business wallet without the matching debit', 'reference', r.reference) from public.sms_wallet_recharges r
      where r.source = 'business_wallet' and not exists (select 1 from public.business_wallet_transactions d where d.type = 'sms_credit' and d.reference = r.reference and d.business_id = r.business_id and d.amount = -r.amount_kobo)
    union all select jsonb_build_object('business_id', r.business_id, 'problem', 'SMS credit without a settled payment', 'reference', r.reference) from public.sms_wallet_recharges r
      where r.source = 'paystack' and r.credited_at is not null and not exists (select 1 from public.payment_intents i where i.reference = r.reference and i.status = 'settled')) q
$$;

create or replace function public.business_wallet_cutover(p_dry_run boolean default true) returns jsonb
language plpgsql security definer set search_path = public, pg_temp set lock_timeout = '20s' as $$
declare v_run uuid := gen_random_uuid(); v_block jsonb; v_rows jsonb; v_before bigint; v_after bigint; p record; v_gap jsonb; v_gap_after jsonb;
begin
  perform public._bw_gate(true);
  if public._bw_unified() then
    select unified_run into v_run from public.business_wallet_settings;
    return jsonb_build_object('status', 'already_done', 'run_id', v_run, 'wallets', coalesce((select jsonb_agg(to_jsonb(m) order by m.business_id) from public.business_wallet_migrations m where m.run_id = v_run), '[]'::jsonb));
  end if;
  v_block := public._bw_cutover_blockers();
  select coalesce(jsonb_agg(jsonb_build_object('business_id', q.business_id, 'scenario', q.scenario, 'sms_available_before', q.sms_available, 'sms_reserved_before', q.sms_reserved, 'wallet_available_before', q.wallet_available, 'wallet_held_before', q.wallet_held,
      'unexplained_kobo', q.unexplained, 'topups_moved_kobo', q.topups, 'spendable_after', q.sms_available + q.topups, 'reserved_after', q.sms_reserved, 'wallet_available_after', q.wallet_available - q.topups, 'wallet_held_after', q.wallet_held, 'pending_sms_payments', q.pending) order by q.business_id), '[]'::jsonb)
    into v_rows from public._bw_cutover_plan() q;
  if p_dry_run then return jsonb_build_object('status', case when v_block = '[]'::jsonb then 'ready' else 'blocked' end, 'dry_run', true, 'blockers', v_block, 'wallets', v_rows); end if;
  -- Nothing else may change a balance from here on. What follows sees what the locks found.
  perform 1 from public.business_wallets order by business_id for update;
  perform 1 from public.sms_wallets order by business_id for update;
  v_block := public._bw_cutover_blockers();
  if v_block <> '[]'::jsonb then raise exception 'The switch-over is blocked: %', v_block using errcode = '55000'; end if;

  select (select coalesce(sum(available_kobo + reserved_kobo), 0) from public.sms_wallets) + (select coalesce(sum(available_balance + held_balance + spendable_balance + reserved_balance), 0) from public.business_wallets) into v_before;
  select coalesce(jsonb_object_agg(r.business_id, r.delta), '{}'::jsonb) into v_gap from public.reconcile_business_wallets() r where r.delta <> 0;
  insert into public.business_wallet_migrations (run_id, business_id, scenario, sms_available_before, sms_reserved_before, wallet_available_before, wallet_held_before, unexplained_kobo, topups_moved_kobo, spendable_after, reserved_after, wallet_available_after, wallet_held_after, pending_sms_payments)
  select v_run, q.business_id, q.scenario, q.sms_available, q.sms_reserved, q.wallet_available, q.wallet_held, q.unexplained, q.topups, q.sms_available + q.topups, q.sms_reserved, q.wallet_available - q.topups, q.wallet_held, q.pending from public._bw_cutover_plan() q;

  for p in select m.* from public.business_wallet_migrations m where m.run_id = v_run order by m.business_id loop
    if p.sms_available_before + p.sms_reserved_before > 0 then
      insert into public.sms_wallet_transactions (business_id, type, reference, available_delta_kobo, reserved_delta_kobo, available_after_kobo, reserved_after_kobo, actor, reason)
      values (p.business_id, 'adjustment', format('sms:migrate:%s:%s', v_run, p.business_id), -p.sms_available_before, -p.sms_reserved_before, 0, 0, 'System', 'Balance carried to the business wallet');
      update public.sms_wallets set available_kobo = 0, reserved_kobo = 0, updated_at = now() where business_id = p.business_id;
      perform public._bw_post(p.business_id, 'sms_migration', 'migration', p.sms_available_before + p.sms_reserved_before, p.sms_available_before, p.sms_reserved_before, format('bw:migrate:sms:%s:%s', v_run, p.business_id), 'SMS balance carried over');
    end if;
    if p.topups_moved_kobo > 0 then
      perform public._bw_post(p.business_id, 'topup_reclassified', 'migration', 0, p.topups_moved_kobo, 0, format('bw:migrate:topup:%s:%s', v_run, p.business_id), 'Money you added earlier, ready to spend');
    end if;
  end loop;
  update public.business_wallet_settings set unified_at = now(), unified_run = v_run, updated_at = now() where id;
  -- What the app asks. That table was there before, so the question is safe on a database without this migration.
  insert into public.financial_config (key, value, unit, description) values ('business_wallet_cutover_epoch', extract(epoch from now()), 'epoch', 'When the one business wallet took over from the SMS wallet; 0 or missing: it has not.')
    on conflict (key) do update set value = excluded.value, updated_at = now();

  -- Proof, inside the same transaction: any difference undoes all of it.
  select (select coalesce(sum(available_kobo + reserved_kobo), 0) from public.sms_wallets) + (select coalesce(sum(available_balance + held_balance + spendable_balance + reserved_balance), 0) from public.business_wallets) into v_after;
  if v_after <> v_before then raise exception 'Totals differ: % before, % after', v_before, v_after; end if;
  if exists (select 1 from public.business_wallet_migrations m left join public.business_wallets w on w.business_id = m.business_id where m.run_id = v_run
               and (coalesce(w.spendable_balance, 0), coalesce(w.reserved_balance, 0), coalesce(w.available_balance, 0)::bigint, coalesce(w.held_balance, 0)::bigint) is distinct from (m.spendable_after, m.reserved_after, m.wallet_available_after, m.wallet_held_after)) then
    raise exception 'A wallet does not hold what the plan says'; end if;
  if exists (select 1 from public.sms_wallet_mismatches()) then raise exception 'Balances and ledgers differ after the move'; end if;
  select coalesce(jsonb_object_agg(r.business_id, r.delta), '{}'::jsonb) into v_gap_after from public.reconcile_business_wallets() r where r.delta <> 0;
  if v_gap_after <> v_gap then raise exception 'Unexplained money changed: % before, % after', v_gap, v_gap_after; end if;
  return jsonb_build_object('status', 'done', 'run_id', v_run, 'total_kobo', v_after, 'wallets', (select coalesce(jsonb_agg(to_jsonb(m) order by m.business_id), '[]'::jsonb) from public.business_wallet_migrations m where m.run_id = v_run));
end $$;

-- Puts the old balances back, only while nothing has used the new one.
create or replace function public.business_wallet_cutover_undo(p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp set lock_timeout = '20s' as $$
declare v_run uuid; p record;
begin
  if length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Give a reason of at least 10 characters.' using errcode = '22023'; end if;
  perform public._bw_gate(true);
  if not public._bw_unified() then return jsonb_build_object('status', 'not_done'); end if;
  select unified_run into v_run from public.business_wallet_settings;
  if exists (select 1 from public.business_wallet_transactions t where (t.spendable_delta <> 0 or t.reserved_delta <> 0) and t.entry_no > (select coalesce(max(m.entry_no), 0) from public.business_wallet_transactions m where m.reference like 'bw:migrate:%:' || v_run || ':%')) then
    raise exception 'The business wallet has been used since the switch-over, so it can no longer be undone. Suspend spending and correct forward.' using errcode = '55000'; end if;
  update public.business_wallet_settings set unified_at = null, unified_run = null, updated_at = now() where id;
  update public.financial_config set value = 0, updated_at = now() where key = 'business_wallet_cutover_epoch';
  for p in select m.* from public.business_wallet_migrations m where m.run_id = v_run order by m.business_id loop
    if p.topups_moved_kobo > 0 then perform public._bw_post(p.business_id, 'topup_reclassified', 'migration', 0, -p.topups_moved_kobo, 0, format('bw:undo:topup:%s:%s', v_run, p.business_id), 'Switch-over undone'); end if;
    if p.sms_available_before + p.sms_reserved_before > 0 then
      perform public._bw_post(p.business_id, 'sms_migration', 'migration', -(p.sms_available_before + p.sms_reserved_before), -p.sms_available_before, -p.sms_reserved_before, format('bw:undo:sms:%s:%s', v_run, p.business_id), 'Switch-over undone');
      update public.sms_wallets set available_kobo = p.sms_available_before, reserved_kobo = p.sms_reserved_before, updated_at = now() where business_id = p.business_id;
      insert into public.sms_wallet_transactions (business_id, type, reference, available_delta_kobo, reserved_delta_kobo, available_after_kobo, reserved_after_kobo, actor, reason)
      values (p.business_id, 'adjustment', format('sms:migrate:undo:%s:%s', v_run, p.business_id), p.sms_available_before, p.sms_reserved_before, p.sms_available_before, p.sms_reserved_before, 'System', 'Switch-over undone: ' || btrim(p_reason));
    end if;
  end loop;
  update public.business_wallet_migrations set undone_at = now() where run_id = v_run;
  if exists (select 1 from public.sms_wallet_mismatches()) then raise exception 'Balances and ledgers differ after the undo'; end if;
  return jsonb_build_object('status', 'undone', 'run_id', v_run);
end $$;

-- 7. What the business sees -----------------------------------------------------------------------------------------------------------------
create or replace function public.business_wallet_can_view(p_business uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and p_business is not null and (coalesce(public.is_platform_admin(), false) or public.is_business_owner(p_business)
    or exists (select 1 from public.staff s join public.roles r on r.business_id = s.business_id and r.name = s.role where s.business_id = p_business and s.status = 'active' and lower(s.email) = lower(auth.email())
                 and case when jsonb_typeof(r.permissions -> 'nav') = 'array' then (r.permissions -> 'nav') ? 'wallet' else false end))
$$;
create or replace function public._bw_require_view(p_business uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin if not public.business_wallet_can_view(p_business) then raise exception 'Your role does not include the wallet.' using errcode = '42501'; end if; end $$;

-- Every movement, from every source, once: the wallet's ledger, SMS money from before the switch-over, and payments that never became credit.
create or replace function public._bw_entries(p_business uuid) returns table (id text, at timestamptz, type text, category text, reference text, description text, credit_kobo bigint, debit_kobo bigint, moved_kobo bigint, status text, balance_after_kobo bigint, service_ref uuid, actor text, before_switch boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select 'w' || t.entry_no, t.created_at, t.type,
         coalesce(t.category, case when t.type in ('booking_credit', 'shop_credit', 'shop_release', 'release') then 'earnings' when t.type like 'withdrawal%' then 'withdrawal' when t.type like 'refund%' then 'customer_refund' when t.type = 'topup' then 'funding' when t.type = 'sms_credit' then 'sms' when t.type = 'plan_payment' then 'subscription' else 'other_service' end),
         t.reference, coalesce(t.description, case t.type when 'booking_credit' then 'Booking paid by a customer' when 'shop_credit' then 'Shop sale' when 'shop_release' then 'Shop sale released to you' when 'release' then 'Booking released to you' when 'withdrawal' then 'Withdrawal to your bank'
           when 'withdrawal_refund' then 'Withdrawal returned' when 'refund_debit' then 'Refund to a customer' when 'refund_restore' then 'Customer refund reversed' when 'refund' then 'Refund' when 'topup' then 'Money added' when 'sms_credit' then 'SMS credit' when 'plan_payment' then 'CareHub plan' else initcap(replace(t.type, '_', ' ')) end),
         case when t.type in ('release', 'shop_release', 'sms_migration') then 0 else greatest(t.amount, 0) end::bigint, case when t.type = 'sms_migration' then 0 else greatest(-t.amount, 0) end::bigint,
         case when t.type in ('release', 'shop_release', 'sms_migration') then abs(t.amount) when t.amount = 0 then greatest(abs(t.spendable_delta), abs(t.reserved_delta)) else 0 end::bigint,
         case t.status when 'confirmed' then 'successful' when 'refunded' then 'reversed' else coalesce(t.status, 'pending') end, t.spendable_after, t.service_ref, t.actor, false
    from public.business_wallet_transactions t where t.business_id = p_business
  union all
  select 's' || s.id, s.created_at, 'sms_' || s.type, case s.type when 'recharge' then 'funding' when 'adjustment' then 'adjustment' else 'sms' end, s.reference,
         case s.type when 'recharge' then 'SMS credit bought' when 'reserve' then 'Held for SMS' when 'charge' then 'SMS sent' when 'release' then 'SMS money not used' when 'refund' then 'SMS refund' else 'Adjustment by CareHub' end || coalesce(': ' || nullif(s.reason, ''), ''),
         greatest(s.available_delta_kobo + s.reserved_delta_kobo, 0), greatest(-(s.available_delta_kobo + s.reserved_delta_kobo), 0), case when s.available_delta_kobo + s.reserved_delta_kobo = 0 then abs(s.reserved_delta_kobo) else 0 end, 'successful', s.available_after_kobo, s.campaign_id, s.actor, true
    from public.sms_wallet_transactions s where s.business_id = p_business and s.reference not like 'sms:migrate:%'
  union all
  select 'p' || i.id, i.created_at, 'payment', 'funding', i.reference, 'Payment started on Paystack', 0, 0, coalesce((i.metadata ->> 'base_amount_kobo')::bigint, i.expected_amount),
         case when i.status in ('created', 'pending', 'verified') then 'pending' when i.status = 'refunded' then 'reversed' when i.status = 'needs_refund' then 'checking' else 'failed' end, null, null, 'Paystack', false
    from public.payment_intents i where i.business_id = p_business and i.purpose in ('business_wallet_topup', 'sms_wallet_recharge') and i.status <> 'settled'
$$;

create or replace function public.business_wallet_overview(p_business uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare w public.business_wallets%rowtype; s public.business_wallet_settings%rowtype;
begin
  perform public._bw_require_view(p_business);
  select * into s from public.business_wallet_settings;
  if s.unified_at is null then return jsonb_build_object('unified', false); end if;
  select * into w from public.business_wallets where business_id = p_business;
  return (with spent as (select category, sum(debit_kobo) as debit, sum(credit_kobo) as credit from public._bw_entries(p_business) where type in ('service_charge', 'service_refund', 'sms_charge', 'sms_refund') group by 1),
    funded as (select coalesce(sum(t.spendable_delta) filter (where t.type in ('topup', 'topup_reclassified', 'earnings_moved', 'adjustment')), 0) + coalesce((select sum(l.available_delta_kobo) from public.sms_wallet_transactions l where l.business_id = p_business and l.type in ('recharge', 'adjustment') and l.reference not like 'sms:migrate:%'), 0) as kobo
                 from public.business_wallet_transactions t where t.business_id = p_business)
    select jsonb_build_object('unified', true, 'available_kobo', coalesce(w.spendable_balance, 0), 'reserved_kobo', coalesce(w.reserved_balance, 0), 'funded_kobo', (select kobo from funded), 'spent_kobo', (select coalesce(sum(debit - credit), 0) from spent),
      'earnings_kobo', coalesce(w.available_balance, 0), 'earnings_held_kobo', coalesce(w.held_balance, 0), 'movable_kobo', public._sms_business_wallet_spendable(p_business), 'suspended', w.spending_suspended_at is not null,
      'limits', jsonb_build_object('min_kobo', s.min_topup_kobo, 'max_kobo', s.max_topup_kobo, 'move_daily_kobo', s.move_daily_cap_kobo),
      'spending', coalesce((select jsonb_agg(jsonb_build_object('category', category, 'spent_kobo', debit - credit, 'refunded_kobo', credit) order by debit - credit desc) from spent), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(to_jsonb(q) order by q.created_at desc) from (select i.reference, i.created_at, i.expected_amount as paid_kobo, coalesce((i.metadata ->> 'base_amount_kobo')::bigint, i.expected_amount) as amount_kobo, coalesce((i.metadata ->> 'fee_kobo')::bigint, 0) as fee_kobo, i.status, i.purpose
          from public.payment_intents i where i.business_id = p_business and i.purpose in ('business_wallet_topup', 'sms_wallet_recharge') order by i.created_at desc limit 50) q), '[]'::jsonb)));
end $$;

create or replace function public.business_wallet_history(p_business uuid, p_category text default null, p_direction text default null, p_status text default null, p_from timestamptz default null, p_to timestamptz default null, p_search text default null, p_limit integer default 25, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare q text := lower(btrim(coalesce(p_search, '')));
begin
  perform public._bw_require_view(p_business);
  return (with m as materialized (select e.* from public._bw_entries(p_business) e where (p_category is null or e.category = p_category) and (p_status is null or e.status = p_status) and (p_from is null or e.at >= p_from) and (p_to is null or e.at < p_to)
      and (p_direction is null or case p_direction when 'credit' then e.credit_kobo > 0 when 'debit' then e.debit_kobo > 0 when 'moved' then e.moved_kobo > 0 else false end) and (q = '' or position(q in lower(coalesce(e.reference, '') || ' ' || e.description)) > 0))
    select jsonb_build_object('total', (select count(*) from m), 'rows', coalesce((select jsonb_agg(to_jsonb(y) order by y.at desc, y.id desc) from (select * from m order by at desc, id desc limit least(greatest(p_limit, 1), 500) offset greatest(p_offset, 0)) y), '[]'::jsonb)));
end $$;

-- 8. Administrators ---------------------------------------------------------------------------------------------------------------------------
create or replace function public._bw_admin_log(p_action text, p_business uuid, p_reason text, p_details jsonb default '{}'::jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Give a reason of at least 10 characters.' using errcode = '22023'; end if;
  insert into public.business_wallet_admin_audit (actor_id, actor_email, action, business_id, reason, details) values (auth.uid(), auth.email(), p_action, p_business, btrim(p_reason), p_details);
end $$;

create or replace function public.business_wallet_admin_overview(p_from timestamptz, p_to timestamptz, p_search text default null, p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s public.business_wallet_settings%rowtype; q text := lower(btrim(coalesce(p_search, '')));
begin
  perform public._sms_require_admin();
  select * into s from public.business_wallet_settings;
  return (with t as materialized (select x.*, b.name as business from public.business_wallet_transactions x join public.businesses b on b.id = x.business_id where (x.spendable_delta <> 0 or x.reserved_delta <> 0) and x.created_at >= p_from and x.created_at < p_to),
    i as materialized (select p.*, b.name as business from public.payment_intents p left join public.businesses b on b.id = p.business_id where p.purpose in ('business_wallet_topup', 'sms_wallet_recharge') and p.created_at >= p_from and p.created_at < p_to),
    m as materialized (select w.business_id as id, b.name, w.spendable_balance as available_kobo, w.reserved_balance as reserved_kobo, w.available_balance as earnings_kobo, w.held_balance as earnings_held_kobo, w.spending_suspended_at is not null as suspended, w.spending_suspended_reason as suspended_reason, w.updated_at
        from public.business_wallets w join public.businesses b on b.id = w.business_id where q = '' or position(q in lower(b.name)) > 0)
    select jsonb_build_object('unified', s.unified_at is not null, 'unified_at', s.unified_at, 'settings', jsonb_build_object('min_topup_kobo', s.min_topup_kobo, 'max_topup_kobo', s.max_topup_kobo, 'move_daily_cap_kobo', s.move_daily_cap_kobo),
      'available_kobo', (select coalesce(sum(spendable_balance), 0) from public.business_wallets), 'reserved_kobo', (select coalesce(sum(reserved_balance), 0) from public.business_wallets),
      'earnings_kobo', (select coalesce(sum(available_balance::bigint + held_balance), 0) from public.business_wallets),
      'funded_kobo', (select coalesce(sum(amount), 0) from t where type = 'topup'), 'moved_kobo', (select coalesce(sum(spendable_delta), 0) from t where type = 'earnings_moved'), 'adjusted_kobo', (select coalesce(sum(amount), 0) from t where type = 'adjustment'),
      'spending', coalesce((select jsonb_agg(to_jsonb(g) order by g.spent_kobo desc) from (select category, -sum(amount) as spent_kobo, count(*) filter (where type = 'service_charge') as charges from t where type in ('service_charge', 'service_refund') group by 1) g), '[]'::jsonb),
      'payments', coalesce((select jsonb_object_agg(g.state, jsonb_build_object('count', g.n, 'kobo', g.kobo)) from (select case when status in ('created', 'pending', 'verified') then 'pending' when status = 'refunded' then 'reversed' when status = 'needs_refund' then 'needs_refund' when status = 'settled' then 'settled' else 'failed' end as state, count(*) n, sum(expected_amount) kobo from i group by 1) g), '{}'::jsonb),
      'attention', coalesce((select jsonb_agg(jsonb_build_object('reference', i.reference, 'business', i.business, 'status', i.status, 'reason', i.metadata ->> 'refund_reason', 'paid_kobo', coalesce((i.metadata ->> 'paid_amount_kobo')::bigint, i.expected_amount), 'expected_kobo', i.expected_amount, 'created_at', i.created_at) order by i.created_at desc) from i where i.status in ('needs_refund', 'verified')), '[]'::jsonb),
      'issues', coalesce((select jsonb_agg(jsonb_build_object('business', b.name, 'business_id', r.business_id, 'problem', r.detail) order by b.name) from (select business_id, detail from public.reconcile_business_wallets() union all select business_id, problem from public.sms_wallet_mismatches()) r join public.businesses b on b.id = r.business_id), '[]'::jsonb),
      'largest', coalesce((select jsonb_agg(to_jsonb(z)) from (select business, type, category, description, reference, amount as amount_kobo, actor, created_at from t where amount <> 0 and type not in ('sms_migration') order by abs(amount) desc, created_at desc limit 20) z), '[]'::jsonb),
      'audit', coalesce((select jsonb_agg(to_jsonb(a) order by a.id desc) from (select u.id, u.actor_email, u.action, b.name as business, u.reason, u.created_at from public.business_wallet_admin_audit u left join public.businesses b on b.id = u.business_id order by u.id desc limit 50) a), '[]'::jsonb),
      'total', (select count(*) from m), 'businesses', coalesce((select jsonb_agg(to_jsonb(y) order by y.updated_at desc, y.name) from (select * from m order by updated_at desc, name limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) y), '[]'::jsonb)));
end $$;

create or replace function public.business_wallet_admin_adjust(p_request uuid, p_business uuid, p_amount_kobo bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.business_wallet_transactions%rowtype; v_ref text := 'bw:adjust:' || p_request;
begin
  perform public._sms_require_admin();
  if p_request is null or p_amount_kobo is null or p_amount_kobo = 0 or abs(p_amount_kobo) > 100000000 then raise exception 'Enter an amount up to N1,000,000.' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Give a reason of at least 10 characters.' using errcode = '22023'; end if;
  perform public._bw_gate();
  if not public._bw_unified() then raise exception 'The business wallet is not open yet.' using errcode = '55000'; end if;
  if exists (select 1 from public.business_wallet_transactions where reference = v_ref) then return jsonb_build_object('ok', true, 'repeated', true); end if;
  begin
    t := public._bw_post(p_business, 'adjustment', 'adjustment', p_amount_kobo, p_amount_kobo, 0, v_ref, 'Adjustment by CareHub: ' || btrim(p_reason), null, auth.uid(), auth.email());
  exception when sqlstate 'BW001' then raise exception 'The available balance is smaller than that.' using errcode = '22023'; end;
  perform public._bw_admin_log('adjustment', p_business, p_reason, jsonb_build_object('amount_kobo', p_amount_kobo, 'reference', v_ref));
  return jsonb_build_object('ok', true, 'available_kobo', t.spendable_after);
end $$;

-- Stops new spending from one wallet. Messages waiting to go are paused with their money still held, what the provider already has settles,
-- and money can still come in and be given back.
create or replace function public.business_wallet_admin_suspend(p_business uuid, p_suspend boolean, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._sms_require_admin();
  perform public._bw_admin_log(case when p_suspend then 'suspend' else 'resume' end, p_business, p_reason);
  insert into public.business_wallets (business_id) values (p_business) on conflict do nothing;
  update public.business_wallets set spending_suspended_at = case when p_suspend then now() end, spending_suspended_reason = case when p_suspend then btrim(p_reason) end where business_id = p_business;
end $$;

create or replace function public.business_wallet_admin_save_settings(p_min bigint, p_max bigint, p_move_cap bigint, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare o public.business_wallet_settings%rowtype;
begin
  perform public._sms_require_admin();
  select * into o from public.business_wallet_settings where id for update;
  if p_min is null or p_max is null or p_move_cap is null or p_min < 10000 or p_max < p_min or p_max > 1000000000 or p_move_cap < 0 then raise exception 'Check the limits: the smallest is N100 and the largest N10,000,000.' using errcode = '22023'; end if;
  update public.business_wallet_settings set min_topup_kobo = p_min, max_topup_kobo = p_max, move_daily_cap_kobo = p_move_cap, updated_at = now() where id;
  perform public._bw_admin_log('settings', null, p_reason, jsonb_build_object('before', to_jsonb(o), 'min', p_min, 'max', p_max, 'move_cap', p_move_cap));
end $$;

-- 9. Who may call what ------------------------------------------------------------------------------------------------------------------------
select public._sms_lock_down();
do $grants$ declare f text; r record; begin
  foreach f in array array['business_wallet_settings', 'business_wallet_migrations', 'business_wallet_admin_audit'] loop
    execute format('alter table public.%I enable row level security', f); execute format('revoke all on table public.%I from public, anon, authenticated, service_role', f); execute format('grant select on table public.%I to service_role', f);
  end loop;
  for r in select p.oid::regprocedure as fn from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like '\_bw\_%' or p.proname = '_settle_business_wallet_topup') loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.fn);
  end loop;
  foreach f in array array['business_wallet_can_view(uuid)', 'business_wallet_overview(uuid)', 'business_wallet_history(uuid, text, text, text, timestamptz, timestamptz, text, integer, integer)', 'business_wallet_admin_overview(timestamptz, timestamptz, text, integer, integer)',
    'business_wallet_admin_adjust(uuid, uuid, bigint, text)', 'business_wallet_admin_suspend(uuid, boolean, text)', 'business_wallet_admin_save_settings(bigint, bigint, bigint, text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon'; execute 'grant execute on function public.' || f || ' to authenticated, service_role';
  end loop;
  foreach f in array array['charge_business_wallet(uuid, text, bigint, text, text, uuid, uuid, text)', 'refund_business_wallet_charge(text, text, bigint, text, text, uuid, text)', 'pay_plan_from_business_wallet(uuid, uuid, integer, integer, uuid, text)',
    'business_wallet_move_earnings(uuid, uuid, bigint, uuid, text)', 'sms_wallet_mismatches()', 'reconcile_business_wallets()'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated'; execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
  -- Row security already refuses a browser's writes; now it has no right to try.
  revoke insert, update, delete, truncate on table public.business_wallets, public.business_wallet_transactions from public, anon, authenticated;
  revoke truncate on table public.business_wallets, public.business_wallet_transactions from service_role;
  -- The switch-over is for the database owner only: not the API, not an administrator's screen.
  foreach f in array array['business_wallet_cutover(boolean)', 'business_wallet_cutover_undo(text)'] loop execute 'revoke all on function public.' || f || ' from public, anon, authenticated, service_role'; end loop;
end $grants$;
