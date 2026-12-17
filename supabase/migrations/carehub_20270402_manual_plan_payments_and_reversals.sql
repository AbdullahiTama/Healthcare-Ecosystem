-- carehub_20270402_manual_plan_payments_and_reversals
--
-- Status: NOT APPLIED. Needs carehub_20270401_affiliate_programme.
--
-- 1. Manual bank-transfer plan payments.
--    * A business Owner may tell CareHub about a transfer (submit_manual_payment_notice). That is a claim only: it
--      activates nothing and earns nothing.
--    * A platform administrator confirms the amount actually received through POST /api/manual-plan-payments, which
--      looks up the plan's list price on the server and calls confirm_manual_plan_payment (service role). The
--      function writes the payment through renew_business_plan with reference MANUAL-<id>, the same function every
--      online payment uses, so the plan expiry, the receipt (payment_method 'manual'), the legacy agent commission and
--      the affiliate commission all follow from one call, in one transaction.
--    * Duplicates are impossible: a bank reference can be confirmed once (unique index), an idempotency key makes a
--      retried confirmation return the first result, and renew_business_plan's unique reference stops a second renewal.
--    * An amount different from the list price needs a written reason, recorded with the confirming administrator.
-- 2. Reversals: admin_reverse_plan_payment marks a plan payment reversed and unwinds its commissions (affiliate:
--    reverse, or claw back when already paid; legacy: void when unpaid, review flag when paid).
--
-- Security implications
--   * confirm_manual_plan_payment is service-role only; the API verifies the caller's session and platform-admin
--     status first, and the function checks the named actor is a platform admin again.
--   * Owners see only their own business's notices (RLS on is_business_owner); nobody writes the table directly.
--   * Reversal is platform-admin only, requires a reason, is audited, and never deletes the payment or a commission.

do $$
begin
  if to_regprocedure('public._record_affiliate_commission(uuid)') is null then
    raise exception 'apply carehub_20270401_affiliate_programme first';
  end if;
end $$;

-- ── 1. Manual payments ─────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.manual_plan_payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  status text not null default 'submitted' check (status in ('submitted', 'confirmed', 'rejected')),
  -- what the customer said (optional when an administrator records a transfer directly)
  claimed_amount integer check (claimed_amount is null or claimed_amount > 0),
  claimed_months integer check (claimed_months is null or claimed_months in (1, 12)),
  bank_reference text not null check (length(btrim(bank_reference)) between 3 and 80),
  payer_name text check (payer_name is null or length(payer_name) <= 120),
  paid_on date,
  customer_note text check (customer_note is null or length(customer_note) <= 1000),
  submitted_by_user_id uuid,
  submitted_by_email text,
  submitted_at timestamptz,
  -- what the administrator confirmed
  confirmed_amount integer check (confirmed_amount is null or confirmed_amount > 0),
  confirmed_months integer check (confirmed_months is null or confirmed_months in (1, 12)),
  expected_amount integer,
  amount_override_reason text,
  payment_method text not null default 'bank_transfer' check (payment_method in ('bank_transfer')),
  admin_note text check (admin_note is null or length(admin_note) <= 1000),
  confirmed_by_user_id uuid,
  confirmed_by_email text,
  confirmed_at timestamptz,
  idempotency_key uuid unique,
  plan_reference text unique,
  plan_payment_id uuid unique references public.plan_payments(id),
  rejected_by_user_id uuid,
  rejected_at timestamptz,
  rejection_reason text,
  created_at timestamptz not null default now(),
  check (status <> 'confirmed' or (confirmed_amount is not null and confirmed_months is not null and confirmed_at is not null
                                   and confirmed_by_user_id is not null and plan_payment_id is not null))
);
create unique index if not exists manual_plan_payments_confirmed_reference on public.manual_plan_payments (upper(btrim(bank_reference))) where status = 'confirmed';
create index if not exists manual_plan_payments_business_idx on public.manual_plan_payments (business_id, created_at desc);
create index if not exists manual_plan_payments_status_idx on public.manual_plan_payments (status, created_at desc);

create or replace function public.manual_plan_payments_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then raise exception 'manual payment records are never deleted' using errcode = '42501'; end if;
  if old.status <> 'submitted' then raise exception 'a % manual payment cannot change', old.status using errcode = '23514'; end if;
  if new.business_id is distinct from old.business_id or new.bank_reference is distinct from old.bank_reference
     or new.created_at is distinct from old.created_at then
    raise exception 'the business and bank reference of a manual payment are immutable' using errcode = '23514';
  end if;
  return new;
end $$;
drop trigger if exists manual_plan_payments_guard on public.manual_plan_payments;
create trigger manual_plan_payments_guard before update or delete on public.manual_plan_payments
  for each row execute function public.manual_plan_payments_guard();

-- The main business that owns billing (plan payments are always recorded on the top-level business).
create or replace function public._billing_root(p_business_id uuid)
returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  with recursive up(id, parent_business_id, depth) as (
    select b.id, b.parent_business_id, 0 from public.businesses b where b.id = p_business_id
    union all
    select p.id, p.parent_business_id, up.depth + 1 from public.businesses p join up on p.id = up.parent_business_id where up.depth < 10)
  select coalesce((select id from up where parent_business_id is null limit 1), p_business_id)
$$;

create or replace function public.submit_manual_payment_notice(p_business_id uuid, p_months integer, p_amount integer,
                                                               p_bank_reference text, p_paid_on date, p_payer_name text, p_note text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_root uuid; v_id uuid;
begin
  if p_business_id is null or not public.is_business_owner(p_business_id) then
    raise exception 'Only the business Owner can report a bank transfer.' using errcode = '42501';
  end if;
  v_root := public._billing_root(p_business_id);
  if p_months not in (1, 12) then raise exception 'Choose 1 or 12 months.'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 100000000 then raise exception 'Enter the amount you transferred.'; end if;
  if length(btrim(coalesce(p_bank_reference, ''))) not between 3 and 80 then raise exception 'Enter the transfer reference (3 to 80 characters).'; end if;
  if p_paid_on is null or p_paid_on > current_date or p_paid_on < current_date - 180 then raise exception 'Enter the date of the transfer.'; end if;
  if (select count(*) from public.manual_plan_payments where business_id = v_root and status = 'submitted') >= 5 then
    raise exception 'You already have 5 transfers waiting for review. CareHub will confirm them soon.';
  end if;
  if exists (select 1 from public.manual_plan_payments where upper(btrim(bank_reference)) = upper(btrim(p_bank_reference)) and status in ('submitted', 'confirmed')) then
    raise exception 'This transfer reference has already been reported.';
  end if;
  insert into public.manual_plan_payments (business_id, claimed_amount, claimed_months, bank_reference, payer_name, paid_on, customer_note,
                                           submitted_by_user_id, submitted_by_email, submitted_at)
  values (v_root, p_amount, p_months, btrim(p_bank_reference), nullif(left(btrim(coalesce(p_payer_name, '')), 120), ''), p_paid_on,
          nullif(left(btrim(coalesce(p_note, '')), 1000), ''), auth.uid(), auth.email(), now())
  returning id into v_id;
  return v_id;
end $$;

-- Service role only (POST /api/manual-plan-payments). p_expected_amount is the list price the API computed from the
-- business's plan, or null when the plan has no list price (custom).
create or replace function public.confirm_manual_plan_payment(
  p_actor_user_id uuid, p_actor_email text, p_business_id uuid, p_submission_id uuid, p_months integer, p_amount integer,
  p_expected_amount integer, p_bank_reference text, p_paid_on date, p_override_reason text, p_note text, p_idempotency_key uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_root uuid;
  m public.manual_plan_payments;
  v_existing public.manual_plan_payments;
  r record;
  v_ref text;
begin
  if p_actor_user_id is null or not exists (select 1 from public.businesses b where lower(b.email) = lower(btrim(coalesce(p_actor_email, ''))) and b.is_platform_admin) then
    raise exception 'Only a platform administrator can confirm a payment.' using errcode = '42501';
  end if;
  if p_idempotency_key is null then raise exception 'Missing idempotency key.'; end if;

  select * into v_existing from public.manual_plan_payments where idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('already_processed', true, 'manual_payment_id', v_existing.id, 'plan_payment_id', v_existing.plan_payment_id, 'status', v_existing.status);
  end if;

  v_root := public._billing_root(p_business_id);
  -- the business row lock serialises this with any online payment of the same business
  perform 1 from public.businesses where id = v_root for update;
  if not found then raise exception 'Business not found.' using errcode = 'P0002'; end if;

  if p_months not in (1, 12) then raise exception 'Choose 1 or 12 months.'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 100000000 then raise exception 'Enter the amount actually received (whole naira).'; end if;
  if p_paid_on is null or p_paid_on > current_date or p_paid_on < current_date - 366 then raise exception 'Enter the date the money was received.'; end if;
  if length(btrim(coalesce(p_bank_reference, ''))) not between 3 and 80 then raise exception 'Enter the bank reference (3 to 80 characters).'; end if;
  if (p_expected_amount is null or p_amount <> p_expected_amount) and length(btrim(coalesce(p_override_reason, ''))) < 5 then
    raise exception 'The amount differs from the list price (%); explain why (5 characters or more).', coalesce(p_expected_amount::text, 'none');
  end if;
  if exists (select 1 from public.manual_plan_payments where upper(btrim(bank_reference)) = upper(btrim(p_bank_reference)) and status = 'confirmed') then
    raise exception 'This bank reference has already been confirmed.';
  end if;

  if p_submission_id is not null then
    select * into m from public.manual_plan_payments where id = p_submission_id for update;
    if not found or m.business_id <> v_root then raise exception 'That notice does not belong to this business.'; end if;
    if m.status <> 'submitted' then raise exception 'That notice is already %.', m.status; end if;
    if upper(btrim(m.bank_reference)) <> upper(btrim(p_bank_reference)) then
      raise exception 'The bank reference must match the customer''s notice (%).', m.bank_reference;
    end if;
  else
    -- the customer may have reported this transfer already: confirm that notice rather than create a second record
    select * into m from public.manual_plan_payments
     where business_id = v_root and status = 'submitted' and upper(btrim(bank_reference)) = upper(btrim(p_bank_reference))
     order by created_at limit 1 for update;
    if m.id is null then
      insert into public.manual_plan_payments (business_id, bank_reference, paid_on, status)
      values (v_root, btrim(p_bank_reference), p_paid_on, 'submitted') returning * into m;
    end if;
  end if;

  v_ref := 'MANUAL-' || m.id::text;
  select * into r from public.renew_business_plan(v_root, p_months, p_amount, v_ref);
  if r.already_processed then raise exception 'This payment was already recorded.'; end if;

  update public.manual_plan_payments
     set status = 'confirmed', confirmed_amount = p_amount, confirmed_months = p_months, expected_amount = p_expected_amount,
         amount_override_reason = nullif(btrim(coalesce(p_override_reason, '')), ''), paid_on = p_paid_on,
         admin_note = nullif(left(btrim(coalesce(p_note, '')), 1000), ''), confirmed_by_user_id = p_actor_user_id,
         confirmed_by_email = lower(btrim(p_actor_email)), confirmed_at = now(), idempotency_key = p_idempotency_key,
         plan_reference = v_ref, plan_payment_id = r.payment_id
   where id = m.id;

  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (p_actor_user_id, 'payment.manual_confirmed', 'manual_plan_payments', m.id::text, null,
          jsonb_build_object('business_id', v_root, 'amount', p_amount, 'months', p_months, 'expected_amount', p_expected_amount,
                             'bank_reference', btrim(p_bank_reference), 'paid_on', p_paid_on, 'plan_payment_id', r.payment_id,
                             'override_reason', p_override_reason, 'confirmed_by', lower(btrim(p_actor_email))));

  return jsonb_build_object('already_processed', false, 'manual_payment_id', m.id, 'plan_payment_id', r.payment_id,
                            'new_expiry', r.new_expiry, 'reference', v_ref,
                            'affiliate_commission', (select jsonb_build_object('id', c.id, 'amount', c.amount, 'rate_percent', c.rate_percent, 'status', c.status)
                                                       from public.affiliate_commissions c where c.source_payment_id = r.payment_id and c.entry_type = 'commission'),
                            'agent_commission', (select jsonb_build_object('id', c.id, 'amount', c.amount, 'type', c.type)
                                                   from public.commissions c where c.payment_id = r.payment_id));
end $$;

create or replace function public.reject_manual_payment_notice(p_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.manual_plan_payments;
begin
  if auth.uid() is null or not public.is_platform_admin() then
    raise exception 'Only a platform administrator can do this.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason (3 characters or more).'; end if;
  select * into m from public.manual_plan_payments where id = p_id for update;
  if not found then raise exception 'Notice not found.' using errcode = 'P0002'; end if;
  if m.status <> 'submitted' then raise exception 'That notice is already %.', m.status; end if;
  update public.manual_plan_payments set status = 'rejected', rejected_by_user_id = auth.uid(), rejected_at = now(), rejection_reason = btrim(p_reason)
   where id = p_id;
  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (auth.uid(), 'payment.manual_rejected', 'manual_plan_payments', p_id::text, null, jsonb_build_object('reason', p_reason));
end $$;

-- Manual payments with their business, confirmer and commissions, for the admin console.
create or replace function public.admin_manual_payments(p_status text default null, p_search text default null)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.is_platform_admin() then
    raise exception 'Only a platform administrator can do this.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(x order by x.created_at desc) from (
    select m.*, b.name as business_name, b.email as business_email, b.plan, b.plan_expires_at,
           pp.receipt_number, pp.status as plan_payment_status,
           (select jsonb_build_object('affiliate', a.full_name, 'code', (select c.code from public.affiliate_referral_codes c where c.id = r.code_id), 'review_status', r.review_status)
              from public.affiliate_referrals r join public.affiliates a on a.id = r.affiliate_id where r.business_id = m.business_id) as affiliate_attribution,
           (select ag.name from public.agents ag where ag.id = b.referring_agent_id) as referring_agent,
           (select jsonb_build_object('amount', c.amount, 'rate_percent', c.rate_percent, 'status', c.status)
              from public.affiliate_commissions c where c.source_payment_id = m.plan_payment_id and c.entry_type = 'commission') as affiliate_commission,
           (select jsonb_build_object('amount', c.amount, 'type', c.type, 'status', c.status) from public.commissions c where c.payment_id = m.plan_payment_id) as agent_commission
      from public.manual_plan_payments m
      join public.businesses b on b.id = m.business_id
      left join public.plan_payments pp on pp.id = m.plan_payment_id
     where (p_status is null or p_status = '' or m.status = p_status)
       and (p_search is null or btrim(p_search) = '' or m.bank_reference ilike '%' || btrim(p_search) || '%' or b.name ilike '%' || btrim(p_search) || '%')
     order by m.created_at desc limit 500) x), '[]'::jsonb);
end $$;

-- ── 2. Reversals ───────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.plan_payment_reversals (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null unique references public.plan_payments(id),
  reason text not null check (length(btrim(reason)) between 3 and 500),
  refund_reference text check (refund_reference is null or length(refund_reference) <= 100),
  reversed_by uuid not null,
  reversed_by_email text,
  created_at timestamptz not null default now()
);
drop trigger if exists plan_payment_reversals_append_only on public.plan_payment_reversals;
create trigger plan_payment_reversals_append_only before update or delete on public.plan_payment_reversals
  for each row execute function public.affiliate_append_only();

-- Unwind the affiliate commission of a reversed payment (private; called by admin_reverse_plan_payment).
create or replace function public._reverse_affiliate_commission(p_payment_id uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.affiliate_commissions;
  v_payout uuid;
  v_total numeric;
  v_claw uuid;
begin
  select * into c from public.affiliate_commissions where source_payment_id = p_payment_id and entry_type = 'commission' for update;
  if not found then return jsonb_build_object('affiliate', 'none'); end if;
  if c.status in ('pending', 'approved') then
    v_payout := c.payout_id;
    update public.affiliate_commissions set status = 'reversed', payout_id = null, reversed_at = now(), status_reason = left('payment reversed: ' || p_reason, 500)
     where id = c.id;
    if v_payout is not null then
      select coalesce(sum(amount), 0) into v_total from public.affiliate_commissions where payout_id = v_payout and status = 'approved';
      if v_total > 0 then
        update public.affiliate_payouts set amount = v_total where id = v_payout;
      else
        update public.affiliate_commissions set payout_id = null where payout_id = v_payout and status = 'approved';
        update public.affiliate_payouts set status = 'cancelled', cancelled_at = now(), cancel_reason = 'every entry was reversed' where id = v_payout;
      end if;
    end if;
    perform public._affiliate_log(c.affiliate_id, 'admin', 'commission.reversed', 'affiliate_commissions', c.id::text, jsonb_build_object('reason', p_reason, 'payout_adjusted', v_payout));
    return jsonb_build_object('affiliate', 'reversed', 'commission_id', c.id);
  elsif c.status = 'paid' then
    insert into public.affiliate_commissions (affiliate_id, referral_id, business_id, entry_type, source_payment_id, payment_reference, payment_method,
                                              base_amount, rate_percent, amount, status, status_reason, reverses_commission_id)
    values (c.affiliate_id, c.referral_id, c.business_id, 'clawback', c.source_payment_id, c.payment_reference, c.payment_method,
            c.base_amount, c.rate_percent, -c.amount, 'approved', left('payment reversed after payout: ' || p_reason, 500), c.id)
    on conflict (reverses_commission_id) do nothing
    returning id into v_claw;
    perform public._affiliate_log(c.affiliate_id, 'admin', 'commission.clawback', 'affiliate_commissions', coalesce(v_claw, c.id)::text,
                                  jsonb_build_object('reason', p_reason, 'amount', -c.amount, 'original', c.id));
    return jsonb_build_object('affiliate', 'clawback', 'clawback_id', v_claw);
  end if;
  return jsonb_build_object('affiliate', 'unchanged', 'status', c.status);
end $$;

create or replace function public.admin_reverse_plan_payment(p_payment_id uuid, p_reason text, p_refund_reference text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p public.plan_payments;
  lc public.commissions;
  v_aff jsonb;
  v_legacy text := 'none';
begin
  if auth.uid() is null or not public.is_platform_admin() then
    raise exception 'Only a platform administrator can do this.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason (3 characters or more).'; end if;
  select * into p from public.plan_payments where id = p_payment_id;
  if not found then raise exception 'Payment not found.' using errcode = 'P0002'; end if;
  perform 1 from public.businesses where id = p.business_id for update;
  select * into p from public.plan_payments where id = p_payment_id for update;
  if p.status <> 'success' then raise exception 'This payment is already %.', p.status; end if;

  update public.plan_payments set status = 'reversed' where id = p.id;
  insert into public.plan_payment_reversals (payment_id, reason, refund_reference, reversed_by, reversed_by_email)
  values (p.id, btrim(p_reason), nullif(btrim(coalesce(p_refund_reference, '')), ''), auth.uid(), auth.email());

  v_aff := public._reverse_affiliate_commission(p.id, btrim(p_reason));

  select * into lc from public.commissions where payment_id = p.id;
  if found then
    if lc.status in ('accrued', 'payable') then
      update public.commissions set status = 'void' where id = lc.id;
      v_legacy := 'void';
    elsif lc.status = 'paid' then
      insert into public.commission_review_flags (payment_id, reason) values (p.id, 'payment_reversed_after_payout')
        on conflict (payment_id, reason) do nothing;
      v_legacy := 'flagged';
    end if;
  end if;

  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (auth.uid(), 'payment.reversed', 'plan_payments', p.id::text, jsonb_build_object('status', 'success', 'amount', p.naira_amount, 'reference', p.reference),
          jsonb_build_object('status', 'reversed', 'reason', p_reason, 'refund_reference', p_refund_reference, 'affiliate', v_aff, 'agent', v_legacy));
  return jsonb_build_object('payment_id', p.id, 'affiliate', v_aff, 'agent', v_legacy);
end $$;

-- ── 3. RLS and grants ──────────────────────────────────────────────────────────────────────────────────────────────
alter table public.manual_plan_payments enable row level security;
alter table public.plan_payment_reversals enable row level security;
revoke all on public.manual_plan_payments, public.plan_payment_reversals from public, anon, authenticated, service_role;
grant select on public.manual_plan_payments, public.plan_payment_reversals to authenticated, service_role;

drop policy if exists "manual payments: owner or platform admin" on public.manual_plan_payments;
create policy "manual payments: owner or platform admin" on public.manual_plan_payments for select to authenticated
  using (public.is_platform_admin() or public.is_business_owner(business_id));
drop policy if exists "payment reversals: platform admin" on public.plan_payment_reversals;
create policy "payment reversals: platform admin" on public.plan_payment_reversals for select to authenticated
  using (public.is_platform_admin());

do $$
declare f text;
begin
  foreach f in array array['public.manual_plan_payments_guard()', 'public._billing_root(uuid)', 'public._reverse_affiliate_commission(uuid,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
  foreach f in array array['public.submit_manual_payment_notice(uuid,integer,integer,text,date,text,text)', 'public.reject_manual_payment_notice(uuid,text)',
                           'public.admin_manual_payments(text,text)', 'public.admin_reverse_plan_payment(uuid,text,text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
  execute 'revoke all on function public.confirm_manual_plan_payment(uuid,text,uuid,uuid,integer,integer,integer,text,date,text,text,uuid) from public, anon, authenticated';
  execute 'grant execute on function public.confirm_manual_plan_payment(uuid,text,uuid,uuid,integer,integer,integer,text,date,text,text,uuid) to service_role';
end $$;

do $$
begin
  if has_function_privilege('authenticated', 'public.confirm_manual_plan_payment(uuid,text,uuid,uuid,integer,integer,integer,text,date,text,text,uuid)', 'execute') then
    raise exception 'confirm_manual_plan_payment must be service-role only';
  end if;
  if has_table_privilege('authenticated', 'public.manual_plan_payments', 'insert') then
    raise exception 'manual_plan_payments must not be writable by clients';
  end if;
end $$;
