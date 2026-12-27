-- carehub_20270446_sms_wallet_pay.sql
-- Status: applied to production 2026-12-27 with the owner's approval; switched on the same day for the pilot business only. Needs
--         carehub_20270441, and code with the sms_credit_bought email template live. Safe to run again.
-- Docs:  docs/bulk-sms/BULK_SMS_ARCHITECTURE.md (Paying from the business wallet)
-- Tests: apps/carefind/src/test/sms/smsWalletPay.db.test.js, smsConcurrency.pg.test.js
--
-- WHAT
--   The account owner can buy SMS credit with money already in the business wallet. Off until wallet_pay_enabled is switched on, and
--   limited to pilot businesses like everything else.
--   * sms_pay_from_business_wallet() is the only door. In ONE transaction it takes the money from business_wallets, writes that wallet's
--     ledger row (type sms_credit), records the recharge and posts the SMS credit. It locks the business wallet first, as withdrawals do,
--     so a withdrawal and a purchase can never both spend the same money. The caller's request id makes a repeat return the first result.
--   * Only the login that owns the account may pay (not staff, whatever their role). The API also asks for the withdrawal PIN first.
--   * Only AVAILABLE money, and only what the wallet's own ledger explains: two wallets hold N5,000 that no record explains
--     (docs/superpowers/plans/2026-10-19-wallet-integrity-corrections.md), and that must not turn into credit.
--   * One way: nothing turns SMS credit back into wallet money.
--   * The monitor (carehub_20270441) checks that every purchase exists on both sides.
--   No payment_intents row: no provider is involved, so there is nothing for the payment engine to verify, sweep or refund.
--
-- CHANGES TO EXISTING OBJECTS
--   sms_wallet_recharges.source; two settings; one more unique index on business_wallet_transactions; sms_start_recharge (its price rule moves to
--   _sms_recharge_terms, unchanged), sms_wallet_view, sms_admin_save_settings, sms_admin_finance and _sms_findings_wallet, each otherwise as it was.
--
-- ROLLBACK: set wallet_pay_enabled to false. Do not drop the source column once anyone has paid this way.

do $pre$ begin
  if to_regclass('public.sms_worker_state') is null then raise exception 'Apply carehub_20270441_sms_monitoring first'; end if;
  if to_regclass('public.business_wallet_transactions') is null then raise exception 'business wallets are not installed'; end if;
end $pre$;

alter table public.sms_platform_settings add column if not exists wallet_pay_enabled boolean not null default false;
alter table public.sms_platform_settings add column if not exists wallet_pay_daily_cap_kobo bigint not null default 10000000 check (wallet_pay_daily_cap_kobo between 10000 and 100000000);
alter table public.sms_wallet_recharges add column if not exists source text not null default 'paystack' check (source in ('paystack', 'business_wallet'));
create unique index if not exists business_wallet_tx_sms_ref_uniq on public.business_wallet_transactions (reference) where type = 'sms_credit';

-- 1. Who, whether and how much ---------------------------------------------------------------------------------------------------
-- The login that owns the account: the e-mail of the top-level business, as the withdrawal endpoint has it. A staff member is never this.
create or replace function public._sms_is_account_owner(p_business uuid, p_email text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(p_email, '') <> '' and exists (select 1 from public.businesses b join public.businesses top on top.id = coalesce(b.parent_business_id, b.id)
    where b.id = p_business and top.parent_business_id is null and lower(top.email) = lower(p_email))
$$;

create or replace function public._sms_wallet_pay_open(p_business uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select s.wallet_pay_enabled and (not s.pilot_only or p_business = any (s.pilot_business_ids)) and exists (select 1 from public.businesses b where b.id = p_business and b.status = 'active') from public.sms_platform_settings s
$$;

-- Available money that the ledger explains, counted as reconcile_business_wallets() counts it. Never held money.
create or replace function public._sms_business_wallet_spendable(p_business uuid) returns bigint
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select greatest(0, least(w.available_balance::bigint, coalesce((select sum(t.amount) from public.business_wallet_transactions t
      where t.business_id = w.business_id and t.status is distinct from 'pending' and t.type not in ('shop_release', 'release')), 0)::bigint - w.held_balance))
    from public.business_wallets w where w.business_id = p_business), 0)
$$;

-- What a package or an amount buys. One rule for both ways of paying.
create or replace function public._sms_recharge_terms(p_package uuid, p_amount bigint, out package_id uuid, out package_name text, out price_kobo bigint, out credit_kobo bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s public.sms_platform_settings%rowtype; k public.sms_packages%rowtype;
begin
  if p_package is not null then
    select * into k from public.sms_packages where id = p_package and active;
    if not found then raise exception 'package_unavailable' using errcode = 'SM011'; end if;
    package_id := k.id; package_name := k.name; price_kobo := k.price_kobo; credit_kobo := k.credit_kobo;
  else
    select * into s from public.sms_platform_settings;
    if not s.allow_custom_amount or p_amount is null or p_amount < s.min_recharge_kobo or p_amount > s.max_recharge_kobo then raise exception 'invalid_amount' using errcode = 'SM012'; end if;
    package_name := 'Custom amount'; price_kobo := p_amount; credit_kobo := p_amount;
  end if;
end $$;

create or replace function public.sms_start_recharge(p_business uuid, p_reference text, p_package uuid, p_amount bigint, p_fee_rate numeric, p_actor text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.sms_platform_settings%rowtype; r public.sms_wallet_recharges%rowtype; t record;
begin
  select * into s from public.sms_platform_settings;
  if not s.recharge_enabled then raise exception 'recharge_disabled' using errcode = 'SM010'; end if;
  if s.pilot_only and not (p_business = any (s.pilot_business_ids)) then raise exception 'recharge_disabled' using errcode = 'SM010'; end if;
  if p_fee_rate is null or p_fee_rate < 0 or p_fee_rate > 0.5 then raise exception 'invalid fee rate' using errcode = '22023'; end if;
  select * into t from public._sms_recharge_terms(p_package, p_amount);
  insert into public.sms_wallet_recharges (business_id, reference, package_id, package_name, amount_kobo, fee_kobo, credit_kobo, started_by)
  values (p_business, p_reference, t.package_id, t.package_name, t.price_kobo, round(t.price_kobo * p_fee_rate)::bigint, t.credit_kobo, p_actor) returning * into r;
  return to_jsonb(r);
end $$;

-- 2. The purchase -----------------------------------------------------------------------------------------------------------------
-- Service role only: the API has verified the session and the withdrawal PIN. Everything else is checked here, under the lock.
create or replace function public.sms_pay_from_business_wallet(p_request uuid, p_business uuid, p_package uuid, p_amount bigint, p_actor_id uuid, p_actor_email text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp set lock_timeout = '10s' set statement_timeout = '30s' as $$
declare s public.sms_platform_settings%rowtype; r public.sms_wallet_recharges%rowtype; tx public.sms_wallet_transactions%rowtype; t record; v_ref text; v_left bigint; v_balance bigint; v_spend bigint; v_name text;
begin
  if p_request is null or p_business is null or p_actor_id is null then raise exception 'Missing request' using errcode = '22023'; end if;
  if not public._sms_is_account_owner(p_business, p_actor_email) then raise exception 'Only the account owner can pay from the business wallet.' using errcode = '42501'; end if;
  v_ref := 'ch_smsbw_' || replace(p_request::text, '-', '');

  perform 1 from public.business_wallets where business_id = p_business for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'insufficient', 'spendable_kobo', 0); end if;

  select * into r from public.sms_wallet_recharges where reference = v_ref;
  if found then
    if r.business_id <> p_business or r.package_id is distinct from p_package or (p_package is null and r.amount_kobo is distinct from p_amount) then raise exception 'This request was already used for something else.' using errcode = '55000'; end if;
    return jsonb_build_object('ok', true, 'repeated', true, 'reference', v_ref, 'paid_kobo', r.amount_kobo, 'credited_kobo', r.credit_kobo);
  end if;

  if not public._sms_wallet_pay_open(p_business) then return jsonb_build_object('ok', false, 'reason', 'not_open'); end if;
  select * into t from public._sms_recharge_terms(p_package, p_amount);
  v_spend := public._sms_business_wallet_spendable(p_business);
  if v_spend < t.price_kobo then return jsonb_build_object('ok', false, 'reason', 'insufficient', 'spendable_kobo', v_spend); end if;
  select * into s from public.sms_platform_settings;
  select s.wallet_pay_daily_cap_kobo - coalesce(sum(x.amount_kobo), 0) into v_left from public.sms_wallet_recharges x where x.business_id = p_business and x.source = 'business_wallet' and x.created_at > now() - interval '24 hours';
  if t.price_kobo > v_left then return jsonb_build_object('ok', false, 'reason', 'daily_limit', 'left_kobo', greatest(v_left, 0)); end if;

  update public.business_wallets set available_balance = available_balance - t.price_kobo, updated_at = now() where business_id = p_business returning available_balance into v_balance;
  insert into public.business_wallet_transactions (business_id, type, amount, reference, status) values (p_business, 'sms_credit', -t.price_kobo, v_ref, 'confirmed');
  insert into public.sms_wallet_recharges (business_id, reference, package_id, package_name, amount_kobo, fee_kobo, credit_kobo, started_by, credited_at, source)
  values (p_business, v_ref, t.package_id, t.package_name, t.price_kobo, 0, t.credit_kobo, p_actor_email, now(), 'business_wallet') returning * into r;
  tx := public._sms_wallet_post(p_business, 'recharge', t.credit_kobo, 0, 'sms:recharge:' || v_ref, null, r.id, p_actor_id, p_actor_email, 'From the business wallet');

  begin -- telling the owner must never undo or block the purchase
    select left(regexp_replace(b.name, '\s+', ' ', 'g'), 120) into v_name from public.businesses b where b.id = p_business;
    perform public.enqueue_business_email_event('carehub', 'sms_credit_bought', lower(btrim(p_actor_email)), jsonb_build_object('business_name', coalesce(v_name, 'your business'), 'paid', public._sms_naira(t.price_kobo),
      'credit', public._sms_naira(t.credit_kobo), 'reference', v_ref, 'wallet_balance', public._sms_naira(v_balance), 'sms_balance', public._sms_naira(tx.available_after_kobo)), r.id);
  exception when others then raise warning 'sms_pay_from_business_wallet: the owner was not e-mailed (%)', sqlstate;
  end;
  return jsonb_build_object('ok', true, 'repeated', false, 'reference', v_ref, 'paid_kobo', t.price_kobo, 'credited_kobo', t.credit_kobo, 'available_kobo', tx.available_after_kobo, 'wallet_kobo', v_balance);
end $$;

create or replace function public._sms_naira(p_kobo bigint) returns text language sql immutable set search_path = public, pg_temp as $$ select 'NGN ' || to_char(p_kobo / 100.0, 'FM999,999,999,990.00') $$;

-- 3. What people see --------------------------------------------------------------------------------------------------------------
create or replace function public.sms_wallet_view(p_business uuid, p_before bigint default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s public.sms_platform_settings%rowtype; v_owner boolean := public._sms_is_account_owner(p_business, auth.email());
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
    'recharges', coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc) from (select g.id, g.reference, g.package_name, g.amount_kobo, g.fee_kobo, g.credit_kobo, g.started_by, g.created_at, g.credited_at, g.source, case when g.source = 'business_wallet' then 'settled' else coalesce(p.status, 'failed') end as status
                 from public.sms_wallet_recharges g left join public.payment_intents p on p.reference = g.reference where g.business_id = p_business order by g.created_at desc limit 50) r), '[]'::jsonb),
    'recharge', jsonb_build_object('enabled', s.recharge_enabled and (not s.pilot_only or p_business = any (s.pilot_business_ids)), 'allowed', public.sms_can(p_business, 'canManageSmsWallet'),
      'custom', s.allow_custom_amount, 'min_kobo', s.min_recharge_kobo, 'max_kobo', s.max_recharge_kobo,
      'wallet', jsonb_build_object('enabled', public._sms_wallet_pay_open(p_business), 'allowed', v_owner, 'daily_cap_kobo', s.wallet_pay_daily_cap_kobo,
        'spendable_kobo', case when v_owner then public._sms_business_wallet_spendable(p_business) end, 'balance_kobo', case when v_owner then coalesce((select b.available_balance from public.business_wallets b where b.business_id = p_business), 0) end),
      'packages', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'price_kobo', k.price_kobo, 'credit_kobo', k.credit_kobo) order by k.sort_order, k.price_kobo) from public.sms_packages k where k.active), '[]'::jsonb)));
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
    promo_start = n.promo_start, promo_end = n.promo_end, max_start_delay_hours = n.max_start_delay_hours,
    wallet_pay_enabled = n.wallet_pay_enabled, wallet_pay_daily_cap_kobo = n.wallet_pay_daily_cap_kobo, updated_at = now();
  perform public._sms_admin_log('settings', null, p_reason, jsonb_build_object('before', to_jsonb(o), 'change', p));
end $$;

create or replace function public.sms_admin_finance(p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb; m record;
begin
  perform public._sms_require_admin();
  select coalesce(sum(r.charged_kobo - r.refunded_kobo), 0)::bigint as charges, coalesce(sum(r.billed_segments) filter (where r.charged_kobo > r.refunded_kobo), 0) as segments, coalesce(sum(r.provider_cost_kobo), 0)::bigint as cost,
         coalesce(sum(round((r.charged_kobo - r.refunded_kobo)::numeric * p.selling_vat_bps / (10000 + p.selling_vat_bps))), 0)::bigint as vat, count(*) filter (where r.accepted_at is not null) as messages
    into m from public.sms_recipients r join public.sms_prices p on p.id = r.price_id where r.accepted_at >= p_from and r.accepted_at < p_to;
  v := jsonb_build_object('charges_kobo', m.charges, 'segments', m.segments, 'messages', m.messages, 'output_vat_kobo', m.vat, 'net_revenue_kobo', m.charges - m.vat, 'provider_cost_kobo', m.cost, 'gross_margin_kobo', m.charges - m.vat - m.cost);
  v := v || (select jsonb_build_object('recharges', count(*), 'recharged_kobo', coalesce(sum(amount_kobo), 0), 'from_business_wallets_kobo', coalesce(sum(amount_kobo) filter (where source = 'business_wallet'), 0), 'fees_kobo', coalesce(sum(fee_kobo), 0), 'credits_kobo', coalesce(sum(credit_kobo), 0), 'bonus_kobo', coalesce(sum(credit_kobo - amount_kobo), 0)) from public.sms_wallet_recharges where credited_at >= p_from and credited_at < p_to);
  v := v || (select jsonb_build_object('adjustments_kobo', coalesce(sum(available_delta_kobo) filter (where type = 'adjustment'), 0), 'refunds_kobo', coalesce(sum(available_delta_kobo) filter (where type = 'refund'), 0)) from public.sms_wallet_transactions where created_at >= p_from and created_at < p_to);
  return v || (select jsonb_build_object('owed_to_businesses_kobo', coalesce(sum(available_kobo + reserved_kobo), 0)) from public.sms_wallets);
end $$;

-- 4. Watching it ------------------------------------------------------------------------------------------------------------------
create or replace function public._sms_findings_wallet() returns table (key text, kind text, severity text, title text, description text, action text, is_event boolean, business_id uuid, campaign_id uuid, provider_key text, details jsonb)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_n integer; v_worst text;
begin
  return query select format('wallet:mismatch:%s:%s', m.business_id, md5(m.problem)), 'wallet_mismatch', 'critical', 'An SMS wallet does not match its ledger', format('The wallet''s %s.', m.problem),
      'Turn SMS sending and recharges off, then compare the wallet with its transactions before anything else. Correct it only with an adjustment that has a reason, never by editing a balance.', false, m.business_id, null::uuid, null::text, jsonb_build_object('problem', m.problem)
    from public.sms_wallet_mismatches() m;

  -- Money the payment engine says arrived and the wallet does not show, or the other way round.
  return query select 'wallet:recharge:' || x.intent_id, x.problem, 'critical', case x.problem when 'recharge_not_settled' then 'A paid recharge has not been credited' when 'recharge_not_credited' then 'A settled recharge has no SMS credit' else 'A recharge cannot be credited' end,
      case x.problem when 'recharge_not_settled' then 'Paystack confirmed this payment more than 30 minutes ago and it is still not settled.' when 'recharge_not_credited' then 'The payment is settled, but the wallet''s ledger has no matching credit.' else 'Money was received that does not match what was asked for, so nothing was credited.' end,
      case x.problem when 'recharge_needs_refund' then 'Refund the customer from the payments screen, or find out why the amount or currency was different.' else 'Open the payment reference in Paystack and in the money checks. Do not add credit by hand until you know it will not also arrive by itself.' end,
      false, x.business_id, null::uuid, null::text, jsonb_build_object('reference', x.reference, 'status', x.status)
    from (select i.id as intent_id, i.reference, i.status, i.business_id, case when i.status = 'needs_refund' then 'recharge_needs_refund' when i.status = 'verified' and coalesce(i.verified_at, i.updated_at) < now() - interval '30 minutes' then 'recharge_not_settled'
                   when i.status = 'settled' and not exists (select 1 from public.sms_wallet_recharges r join public.sms_wallet_transactions t on t.recharge_id = r.id and t.type = 'recharge' and t.available_delta_kobo = r.credit_kobo where r.reference = i.reference and r.credited_at is not null) then 'recharge_not_credited' end as problem
            from public.payment_intents i where i.purpose = 'sms_wallet_recharge' and i.status in ('needs_refund', 'verified', 'settled')) x where x.problem is not null order by x.reference limit 20;

  return query select 'wallet:credit:' || r.id, 'credit_without_payment', 'critical', 'SMS credit has no settled payment', 'A wallet was credited for a recharge whose payment is not settled.',
      'Turn recharges off and compare the payment reference with Paystack before the credit is used.', false, r.business_id, null::uuid, null::text, jsonb_build_object('reference', r.reference)
    from public.sms_wallet_recharges r where r.source = 'paystack' and (r.credited_at is not null or exists (select 1 from public.sms_wallet_transactions t where t.recharge_id = r.id and t.type = 'recharge'))
      and not exists (select 1 from public.payment_intents i where i.reference = r.reference and i.status in ('settled', 'refunded')) order by r.created_at limit 20;

  -- Bought from the business wallet: the debit there and the credit here are written together, so one without the other is tampering or a fault.
  return query select 'wallet:pay:' || x.reference, 'wallet_payment_mismatch', 'critical', 'A business wallet payment does not match its SMS credit', x.problem,
      'Turn payments from the business wallet off, then compare the reference in both wallets before correcting anything.', false, x.business_id, null::uuid, null::text, jsonb_build_object('reference', x.reference)
    from (select r.reference, r.business_id, case when not exists (select 1 from public.business_wallet_transactions d where d.type = 'sms_credit' and d.reference = r.reference and d.business_id = r.business_id and d.amount = -r.amount_kobo)
                   then 'SMS credit was added, but the same amount did not leave the business wallet.'
                 when not exists (select 1 from public.sms_wallet_transactions t where t.recharge_id = r.id and t.type = 'recharge' and t.available_delta_kobo = r.credit_kobo and t.business_id = r.business_id)
                   then 'The payment left the business wallet, but the SMS credit is missing.' end as problem from public.sms_wallet_recharges r where r.source = 'business_wallet'
          union all select d.reference, d.business_id, 'Money left the business wallet for SMS credit that does not exist.' from public.business_wallet_transactions d where d.type = 'sms_credit'
            and not exists (select 1 from public.sms_wallet_recharges r where r.reference = d.reference and r.source = 'business_wallet')) x where x.problem is not null order by x.reference limit 20;

  -- The payment sweep closes an unpaid recharge once it expires. One that stays open means nobody has asked Paystack about it.
  select count(*) into v_n from public.payment_intents i where i.purpose = 'sms_wallet_recharge' and i.status in ('created', 'pending') and i.expires_at between now() - interval '30 days' and now() - interval '6 hours';
  if v_n > 0 then
    return query select 'wallet:unresolved', 'recharges_unresolved', 'warning', 'Recharges have no final answer', format('%s recharges expired and are still open, so nobody has confirmed whether they were paid.', v_n),
      'Check that CareFind''s payment sweep is running, then look the references up in Paystack.', false, null::uuid, null::uuid, null::text, jsonb_build_object('recharges', v_n);
  end if;

  if to_regclass('public.reconciliation_findings') is not null then
    execute $q$select count(*), max(f.severity) from public.reconciliation_findings f where f.status = 'open' and f.severity in ('warning', 'critical')
      and exists (select 1 from public.payment_intents i where i.purpose = 'sms_wallet_recharge' and f.subject_id in (i.id::text, i.reference))$q$ into v_n, v_worst;
    if v_n > 0 then
      return query select 'wallet:findings', 'payment_findings', 'warning', 'The money checks question SMS recharges', format('%s open findings in the payment money checks are about SMS recharges.', v_n),
        'Open Money checks in the CareFind admin panel. Each finding says what differs.', false, null::uuid, null::uuid, null::text, jsonb_build_object('findings', v_n);
    end if;
  end if;

  select coalesce(sum(c.count - c.cleared), 0) into v_n from public.sms_monitor_counters c where c.kind = 'wallet_failure';
  if v_n > 0 then
    return query select 'wallet:failures', 'wallet_failure', 'critical', 'An SMS wallet operation failed', format('%s times, recording the result of a batch or holding money for a campaign failed in the database. Nothing was charged for the failed attempt.', v_n),
      'Open the server logs for [sms-worker] and [sms]. Check the campaign it names, and Wallets, before closing this.', true, null::uuid, null::uuid, null::text, (select jsonb_build_object('failures', v_n, 'last_at', c.last_at, 'last_error', c.last_detail) from public.sms_monitor_counters c where c.kind = 'wallet_failure' and c.count > c.cleared order by c.last_at desc limit 1);
  end if;
end $$;

do $catalog$ begin
  if to_regclass('public.email_event_catalog') is null then raise notice 'email_event_catalog not installed: the purchase e-mail is not registered'; return; end if;
  insert into public.email_event_catalog (app, event_key, template_key, subject_template, from_email, reply_to, payload_schema, enabled, required_for_business, category, rollout_mode)
  values ('carehub', 'sms_credit_bought', 'sms_credit_bought', 'CareHub: SMS credit bought from your business wallet', 'CareHub <support@mail.carefindhub.com>', 'support@mail.carefindhub.com',
    '{"type":"object","required":["business_name","paid","credit","reference","wallet_balance","sms_balance"],"properties":{"business_name":{"type":"string","maxLength":120},"paid":{"type":"string","maxLength":40},"credit":{"type":"string","maxLength":40},"reference":{"type":"string","maxLength":60},"wallet_balance":{"type":"string","maxLength":40},"sms_balance":{"type":"string","maxLength":40}},"additionalProperties":false}'::jsonb,
    true, false, 'transactional', 'live')
  on conflict (app, event_key) do nothing;
end $catalog$;

select public._sms_lock_down();
do $grants$ declare f text; begin
  foreach f in array array['sms_wallet_view(uuid, bigint, integer)', 'sms_admin_save_settings(jsonb, text)', 'sms_admin_finance(timestamptz, timestamptz)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon'; execute 'grant execute on function public.' || f || ' to authenticated, service_role';
  end loop;
  foreach f in array array['sms_start_recharge(uuid, text, uuid, bigint, numeric, text)', 'sms_pay_from_business_wallet(uuid, uuid, uuid, bigint, uuid, text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated'; execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $grants$;
