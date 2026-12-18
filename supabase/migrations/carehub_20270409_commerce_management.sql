-- carehub_20270409_commerce_management
--
-- Status: APPLIED 2026-12-18 (version 20261218124144), owner's go-ahead. Applied text md5
--   68d137e61962ae688aaa1c35b3083efb (this file before this status line changed). Tested first on PostgreSQL via PGlite
--   (20/20: apps/carefind/src/test/carehub-platform/commerceManagement.db.test.js). (Written as carehub_20270406;
--   renumbered to 20270409 before applying, because 20270406-08 were already applied by other work.)
--   Before applying, production had every prerequisite and every column the functions read, and none of the 8 functions
--   or refunds_business_idx existed.
--   After applying: all 8 functions SECURITY DEFINER, STABLE, search_path=public, pg_temp; refunds_business_idx exists;
--   EXECUTE for anon only on website_public_link; _commerce_payment_rows only for its owner and service_role.
--   Probes (each in its own transaction, read-only, run as the roles named):
--     authenticated, as the owner of a business with 30 orders: commerce_can_view_payments true; summary, ledger (33
--       rows), reconciliation (3 findings), activity (a full page and a next cursor) and order detail all returned.
--     authenticated, not a member of that business: commerce_payment_summary -> 42501 Not authorized.
--     anon: commerce_payment_summary -> permission denied for function; website_public_link -> null for a draft
--       website and for an unknown business (no website on production was published yet).
--   CODE_AUDIT A132.
--
-- Needs: carehub_20270336_website_commerce (commerce_can_manage_orders), the payment engine (carefind_20261003 ..
-- carefind_20261012: payment_intents, refunds, shop_vendor_credits), carefind_20261014_reconciliation
-- (reconciliation_findings) and carefind_20270103_payment_provider_fee (payment_intents.provider_fee_kobo).
--
-- WHAT
--   Read-only reporting for the merchant's Commerce centre, over records that already exist. Nothing here writes,
--   settles, refunds or changes a status; there is no second ledger. Every money figure comes from the tables the
--   payment, refund and payout engines already write.
--     commerce_can_view_payments(business)          who may read a business's commerce money records
--     commerce_payment_summary(business, from, to)  sales, collected, pending, failed, refunded, commission, net, payouts
--     commerce_payment_ledger(business, ...)        one row per payment (intent, or legacy attempt), filtered and paged
--     commerce_order_payment_detail(order)          one order's attempts, intents, refunds, vendor credit and returns
--     commerce_reconciliation(business)             the platform's open findings for this business, plus live checks
--     commerce_activity(business, limit, cursor)    one timeline of orders, payments, refunds, returns, publication,
--                                                   website and payout events
--     website_public_link(business)                 the published website address of a publicly listed business
--
-- WHY
--   payment_intents, refunds and shop_vendor_credits are server-only (no table grants), so the merchant could not see
--   how a payment, a refund or their share of an order stands. These functions give a business's commerce managers that
--   view without granting any table, and without the shop_payments.gateway_response (provider payload) or any account
--   number ever leaving the database.
--
-- SECURITY
--   * SECURITY DEFINER with search_path = public, pg_temp; EXECUTE revoked from PUBLIC and anon, granted to
--     authenticated (and service_role). website_public_link alone is granted to anon: it returns only what a published
--     website already shows publicly (its address), and only for a business that is publicly listed on CareFind.
--   * Every business-scoped function starts with commerce_can_view_payments(business): the business's owner or a team
--     member whose role has "Manage online orders" (commerce_can_manage_orders, the same check as the shop_orders
--     permission trigger), or a platform admin. Anyone else gets SQLSTATE 42501. A member of another business, a
--     customer and a signed-out visitor are refused.
--   * Deliberate widening, documented: return requests (shop_order_returns) were readable only by the business owner;
--     commerce_order_payment_detail shows them to the business's commerce managers too, because they handle the order.
--     Approving or rejecting a return stays owner-only (process_shop_return is unchanged) and the result says whether
--     the caller may decide (can_decide_returns).
--   * No merchant action marks a payment paid. Payment state is changed only by the settlement engine (Paystack
--     redirect verification and webhook, settle_payment_intent / _settle_shop_order), refunds only by the refund engine.
--   * Supplier cost is never read. Payout rows never include bank account details.
--
-- ROLLBACK
--   drop function public.website_public_link(uuid), public.commerce_activity(uuid, integer, timestamptz, text),
--     public.commerce_reconciliation(uuid), public.commerce_order_payment_detail(uuid),
--     public.commerce_payment_ledger(uuid, timestamptz, timestamptz, text, text, text, integer, integer),
--     public._commerce_payment_rows(uuid), public.commerce_payment_summary(uuid, timestamptz, timestamptz),
--     public.commerce_can_view_payments(uuid);
--   drop index if exists public.refunds_business_idx;
--   Nothing else changes, so nothing else needs restoring.

do $$
begin
  if to_regprocedure('public.commerce_can_manage_orders(uuid)') is null then
    raise exception 'apply carehub_20270336_website_commerce first';
  end if;
  if to_regprocedure('public.is_platform_admin()') is null then
    raise exception 'apply carehub_20270323_staff_business_access_capture first';
  end if;
  if to_regclass('public.payment_intents') is null or to_regclass('public.refunds') is null or to_regclass('public.shop_vendor_credits') is null then
    raise exception 'apply the payment engine migrations (carefind_20261003 .. carefind_20261012) first';
  end if;
  -- read by the plpgsql functions below, whose bodies are only checked when they run
  if to_regclass('public.shop_order_returns') is null or to_regclass('public.business_withdrawal_requests') is null
     or to_regclass('public.business_website_events') is null or to_regclass('public.audit_log') is null then
    raise exception 'shop_order_returns, business_withdrawal_requests, business_website_events and audit_log must exist';
  end if;
  if to_regclass('public.reconciliation_findings') is null then
    raise exception 'apply carefind_20261014_reconciliation first';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'payment_intents' and column_name = 'provider_fee_kobo') then
    raise exception 'apply carefind_20270103_payment_provider_fee first';
  end if;
end $$;

-- Refunds are looked up by business for the summary and the activity timeline.
create index if not exists refunds_business_idx on public.refunds (business_id, created_at desc);

-- 0. Who may read a business's commerce money records ───────────────────────────────────────────────────────────────
create or replace function public.commerce_can_view_payments(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_business_id is not null
     and (public.commerce_can_manage_orders(p_business_id) or public.is_platform_admin())
$$;
revoke all on function public.commerce_can_view_payments(uuid) from public, anon;
grant execute on function public.commerce_can_view_payments(uuid) to authenticated, service_role;

-- 1. Summary ─────────────────────────────────────────────────────────────────────────────────────────────────────────
-- Orders are counted by when they were placed; money collected by when it was settled; vendor credits by when they
-- were credited; refunds by when they were requested (completed ones by when they completed); payouts by when they
-- were requested. [p_from, p_to): a null end is open.
create or replace function public.commerce_payment_summary(p_business_id uuid, p_from timestamptz default null, p_to timestamptz default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_orders jsonb; v_collected jsonb; v_late jsonb; v_refunds jsonb; v_credits jsonb; v_payouts jsonb;
begin
  if not public.commerce_can_view_payments(p_business_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select jsonb_build_object(
           'placed', count(*),
           'confirmed_count', count(*) filter (where payment_status = 'paid' and status not in ('cancelled', 'refund_requested', 'refunded')),
           'confirmed_kobo', coalesce(sum(total_kobo) filter (where payment_status = 'paid' and status not in ('cancelled', 'refund_requested', 'refunded')), 0),
           'pending_count', count(*) filter (where payment_status = 'pending' and status in ('pending_payment', 'delivery_quote_pending')),
           'pending_kobo', coalesce(sum(total_kobo) filter (where payment_status = 'pending' and status in ('pending_payment', 'delivery_quote_pending')), 0),
           'failed_count', count(*) filter (where payment_status = 'failed'),
           'failed_kobo', coalesce(sum(total_kobo) filter (where payment_status = 'failed'), 0),
           'refunding_count', count(*) filter (where payment_status = 'paid' and status in ('cancelled', 'refund_requested')),
           'refunding_kobo', coalesce(sum(total_kobo) filter (where payment_status = 'paid' and status in ('cancelled', 'refund_requested')), 0),
           'refunded_count', count(*) filter (where payment_status = 'refunded'),
           'refunded_kobo', coalesce(sum(total_kobo) filter (where payment_status = 'refunded'), 0))
    into v_orders
    from public.shop_orders
   where vendor_business_id = p_business_id
     and (p_from is null or created_at >= p_from) and (p_to is null or created_at < p_to);

  select jsonb_build_object('count', count(*), 'kobo', coalesce(sum(i.expected_amount), 0),
                            'provider_fee_kobo', coalesce(sum(i.provider_fee_kobo), 0))
    into v_collected
    from public.payment_intents i
    join public.shop_orders o on o.id = i.entity_id
   where i.entity_type = 'shop_order' and o.vendor_business_id = p_business_id and i.settled_at is not null
     and (p_from is null or i.settled_at >= p_from) and (p_to is null or i.settled_at < p_to);

  -- paid, but too late or not applicable to the order (cancelled, expired, already paid, amount changed): refunded
  select jsonb_build_object('count', count(*), 'kobo', coalesce(sum(i.expected_amount), 0),
                            'awaiting_refund_count', count(*) filter (where i.status = 'needs_refund'))
    into v_late
    from public.payment_intents i
    join public.shop_orders o on o.id = i.entity_id
   where i.entity_type = 'shop_order' and o.vendor_business_id = p_business_id and i.settled_at is null
     and i.status in ('needs_refund', 'refunded')
     and (p_from is null or i.verified_at >= p_from) and (p_to is null or i.verified_at < p_to);

  select jsonb_build_object(
           'open_count', count(*) filter (where status in ('requested', 'processing')),
           'open_kobo', coalesce(sum(amount_kobo) filter (where status in ('requested', 'processing')), 0),
           'failed_count', count(*) filter (where status = 'failed'),
           'completed_count', count(*) filter (where status = 'completed' and (p_from is null or completed_at >= p_from) and (p_to is null or completed_at < p_to)),
           'completed_kobo', coalesce(sum(amount_kobo) filter (where status = 'completed' and (p_from is null or completed_at >= p_from) and (p_to is null or completed_at < p_to)), 0),
           'commission_reversed_kobo', coalesce(sum(commission_kobo) filter (where status = 'completed' and (p_from is null or completed_at >= p_from) and (p_to is null or completed_at < p_to)), 0),
           'shortfall_kobo', coalesce(sum(business_shortfall_kobo), 0))
    into v_refunds
    from public.refunds
   where business_id = p_business_id and cause in ('order_cancelled', 'shop_return', 'needs_refund_intent')
     and ((p_from is null or created_at >= p_from) and (p_to is null or created_at < p_to)
          or status = 'completed' and (p_from is null or completed_at >= p_from) and (p_to is null or completed_at < p_to));

  select jsonb_build_object(
           'count', count(*),
           'share_kobo', coalesce(sum(amount_kobo), 0),
           'commission_kobo', coalesce(sum(commission_kobo), 0),
           'reversed_kobo', coalesce(sum(reversed_kobo), 0),
           'net_kobo', coalesce(sum(amount_kobo - reversed_kobo), 0),
           'held_kobo', coalesce(sum(amount_kobo - reversed_kobo) filter (where status = 'held'), 0),
           'released_kobo', coalesce(sum(released_kobo), 0))
    into v_credits
    from public.shop_vendor_credits
   where business_id = p_business_id
     and (p_from is null or credited_at >= p_from) and (p_to is null or credited_at < p_to);

  -- payouts are from the business wallet, which also holds other earnings (bookings, appointments)
  select jsonb_build_object(
           'completed_count', count(*) filter (where status = 'completed'),
           'completed_kobo', coalesce(sum(amount) filter (where status = 'completed'), 0),
           'in_progress_count', count(*) filter (where status in ('reserved', 'pending', 'processing')),
           'in_progress_kobo', coalesce(sum(amount) filter (where status in ('reserved', 'pending', 'processing')), 0),
           'failed_count', count(*) filter (where status in ('failed', 'reversed', 'refunded')))
    into v_payouts
    from public.business_withdrawal_requests
   where business_id = p_business_id
     and (p_from is null or created_at >= p_from) and (p_to is null or created_at < p_to);

  return jsonb_build_object('orders', v_orders, 'collected', v_collected, 'late_payments', v_late, 'refunds', v_refunds,
                            'credits', v_credits, 'payouts', v_payouts, 'from', p_from, 'to', p_to, 'computed_at', now());
end;
$$;
revoke all on function public.commerce_payment_summary(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.commerce_payment_summary(uuid, timestamptz, timestamptz) to authenticated, service_role;

-- 2. Ledger ──────────────────────────────────────────────────────────────────────────────────────────────────────────
-- One row per payment: each payment intent of a shop order, and each legacy attempt (shop_payments) that has no
-- intent. Internal: called by commerce_payment_ledger after its permission check, never by a client.
create or replace function public._commerce_payment_rows(p_business_id uuid)
returns table (
  source text, id uuid, reference text, status text, amount_kobo bigint, provider_fee_kobo integer, created_at timestamptz,
  verified_at timestamptz, settled_at timestamptz, refund_reason text, order_id uuid, order_ref text, source_channel text,
  customer_name text, order_payment_status text, order_status text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select 'intent', i.id, i.reference, i.status, i.expected_amount, i.provider_fee_kobo, i.created_at, i.verified_at, i.settled_at,
         i.metadata ->> 'refund_reason', o.id, o.order_ref, coalesce(o.source_channel, 'carefind'), o.customer_name, o.payment_status, o.status
    from public.payment_intents i
    join public.shop_orders o on o.id = i.entity_id
   where i.entity_type = 'shop_order' and o.vendor_business_id = p_business_id
  union all
  select 'attempt', p.id, p.payment_reference, p.status, p.amount_kobo::bigint, null::integer, p.created_at, null::timestamptz, null::timestamptz,
         null::text, o.id, o.order_ref, coalesce(o.source_channel, 'carefind'), o.customer_name, o.payment_status, o.status
    from public.shop_payments p
    join public.shop_orders o on o.id = p.order_id
   where o.vendor_business_id = p_business_id
     and not exists (select 1 from public.payment_intents i where i.reference = p.payment_reference)
$$;
revoke all on function public._commerce_payment_rows(uuid) from public, anon, authenticated;

create or replace function public.commerce_payment_ledger(
  p_business_id uuid, p_from timestamptz default null, p_to timestamptz default null, p_channel text default null,
  p_payment_status text default null, p_search text default null, p_limit integer default 25, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_like text;
  v_total integer;
  v_rows jsonb;
begin
  if not public.commerce_can_view_payments(p_business_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_search, '')), '') is not null then
    v_like := '%' || replace(replace(replace(left(btrim(p_search), 60), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  select count(*) into v_total
    from public._commerce_payment_rows(p_business_id) t
   where (p_from is null or t.created_at >= p_from) and (p_to is null or t.created_at < p_to)
     and (p_channel is null or t.source_channel = p_channel)
     and (p_payment_status is null or t.order_payment_status = p_payment_status)
     and (v_like is null or t.order_ref ilike v_like or t.reference ilike v_like or coalesce(t.customer_name, '') ilike v_like);

  select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at desc, t.id), '[]'::jsonb) into v_rows
    from (
      select * from public._commerce_payment_rows(p_business_id) t
       where (p_from is null or t.created_at >= p_from) and (p_to is null or t.created_at < p_to)
         and (p_channel is null or t.source_channel = p_channel)
         and (p_payment_status is null or t.order_payment_status = p_payment_status)
         and (v_like is null or t.order_ref ilike v_like or t.reference ilike v_like or coalesce(t.customer_name, '') ilike v_like)
       order by t.created_at desc, t.id
       limit v_limit offset v_offset
    ) t;

  return jsonb_build_object('rows', v_rows, 'total', v_total);
end;
$$;
revoke all on function public.commerce_payment_ledger(uuid, timestamptz, timestamptz, text, text, text, integer, integer) from public, anon;
grant execute on function public.commerce_payment_ledger(uuid, timestamptz, timestamptz, text, text, text, integer, integer) to authenticated, service_role;

-- 3. One order's payment record ──────────────────────────────────────────────────────────────────────────────────────
-- null when the order does not exist; 42501 when it is not the caller's to read.
create or replace function public.commerce_order_payment_detail(p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  o public.shop_orders;
begin
  select * into o from public.shop_orders where id = p_order_id;
  if o.id is null then return null; end if;
  if not public.commerce_can_view_payments(o.vendor_business_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'order', jsonb_build_object('id', o.id, 'order_ref', o.order_ref, 'status', o.status, 'payment_status', o.payment_status,
                                'subtotal_kobo', o.subtotal_kobo, 'commission_kobo', o.commission_kobo, 'fulfilment_kobo', o.fulfilment_kobo,
                                'delivery_kobo', o.delivery_kobo, 'total_kobo', o.total_kobo, 'payment_reference', o.payment_reference,
                                'source_channel', coalesce(o.source_channel, 'carefind'), 'created_at', o.created_at),
    'attempts', (select coalesce(jsonb_agg(jsonb_build_object('reference', p.payment_reference, 'amount_kobo', p.amount_kobo, 'status', p.status,
                                                              'gateway', p.gateway, 'created_at', p.created_at, 'updated_at', p.updated_at)
                                           order by p.created_at), '[]'::jsonb)
                   from public.shop_payments p where p.order_id = o.id),
    'intents', (select coalesce(jsonb_agg(jsonb_build_object('reference', i.reference, 'status', i.status, 'amount_kobo', i.expected_amount,
                                                             'provider_fee_kobo', i.provider_fee_kobo, 'created_at', i.created_at,
                                                             'verified_at', i.verified_at, 'settled_at', i.settled_at, 'expires_at', i.expires_at,
                                                             'refund_reason', i.metadata ->> 'refund_reason')
                                          order by i.created_at), '[]'::jsonb)
                  from public.payment_intents i where i.entity_type = 'shop_order' and i.entity_id = o.id),
    'refunds', (select coalesce(jsonb_agg(jsonb_build_object('reference', r.reference, 'cause', r.cause, 'status', r.status, 'amount_kobo', r.amount_kobo,
                                                             'commission_kobo', r.commission_kobo,
                                                             'recovered_kobo', r.business_recovered_held_kobo + r.business_recovered_available_kobo,
                                                             'shortfall_kobo', r.business_shortfall_kobo, 'reason', r.reason,
                                                             'failure_reason', r.failure_reason, 'created_at', r.created_at,
                                                             'completed_at', r.completed_at, 'failed_at', r.failed_at)
                                          order by r.created_at), '[]'::jsonb)
                  from public.refunds r
                 where (r.entity_type = 'shop_order' and r.entity_id = o.id)
                    or r.payment_intent_id in (select i.id from public.payment_intents i where i.entity_type = 'shop_order' and i.entity_id = o.id)),
    'credit', (select jsonb_build_object('amount_kobo', c.amount_kobo, 'commission_kobo', c.commission_kobo, 'status', c.status,
                                         'reversed_kobo', c.reversed_kobo, 'released_kobo', c.released_kobo,
                                         'release_shortfall_kobo', c.release_shortfall_kobo, 'credited_at', c.credited_at,
                                         'released_at', c.released_at, 'reversed_at', c.reversed_at)
                 from public.shop_vendor_credits c where c.order_id = o.id),
    'returns', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'status', x.status, 'reason', x.reason, 'description', x.description,
                                                             'refund_amount_kobo', x.refund_amount_kobo, 'requested_at', x.requested_at,
                                                             'resolved_at', x.resolved_at, 'resolution_notes', x.resolution_notes)
                                          order by x.requested_at desc), '[]'::jsonb)
                  from public.shop_order_returns x where x.order_id = o.id),
    -- process_shop_return's own rule: only the business's owner login decides a return
    'can_decide_returns', exists (select 1 from public.businesses b where b.id = o.vendor_business_id and lower(b.email) = lower(auth.email()))
  );
end;
$$;
revoke all on function public.commerce_order_payment_detail(uuid) from public, anon;
grant execute on function public.commerce_order_payment_detail(uuid) to authenticated, service_role;

-- 4. Reconciliation for one business ─────────────────────────────────────────────────────────────────────────────────
-- The platform reconciliation's open findings about this business's orders, their payments and refunds, plus live
-- checks on its own records. Read-only: fixing a finding stays with the engines and CareHub support.
create or replace function public.commerce_reconciliation(p_business_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_findings jsonb;
begin
  if not public.commerce_can_view_payments(p_business_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  with orders as (
    select id, order_ref from public.shop_orders where vendor_business_id = p_business_id
  ), intents as (
    select i.*, o.order_ref from public.payment_intents i join orders o on o.id = i.entity_id where i.entity_type = 'shop_order'
  ), my_refunds as (
    select r.*, coalesce(o1.id, i.entity_id) as order_id, coalesce(o1.order_ref, i.order_ref) as order_ref
      from public.refunds r
      left join orders o1 on r.entity_type = 'shop_order' and o1.id = r.entity_id
      left join intents i on r.payment_intent_id = i.id
     where r.business_id = p_business_id or o1.id is not null or i.id is not null
  ), checks as (
    -- the platform's reconciliation (run_db_reconciliation), still open
    select 'platform' as source, f.kind, f.severity, f.detail, f.first_seen_at as since,
           coalesce(o.id, i.entity_id, r.order_id) as order_id, coalesce(o.order_ref, i.order_ref, r.order_ref) as order_ref
      from public.reconciliation_findings f
      left join orders o on f.subject_type = 'shop_order' and o.id::text = f.subject_id
      left join intents i on f.subject_type = 'payment_intent' and i.id::text = f.subject_id
      left join my_refunds r on f.subject_type = 'refund' and r.id::text = f.subject_id
     where f.status in ('open', 'acknowledged') and (o.id is not null or i.id is not null or r.id is not null)
    union all
    select 'live', 'multiple_successful_attempts', 'critical',
           count(*) || ' successful payment attempts recorded for one order', min(p.created_at), o.id, o.order_ref
      from public.shop_payments p join orders o on o.id = p.order_id
     where p.status = 'success'
     group by o.id, o.order_ref having count(*) > 1
    union all
    select 'live', 'payment_awaiting_confirmation', 'info',
           'Payment ' || i.reference || ' started ' || to_char(i.created_at, 'YYYY-MM-DD HH24:MI') || ' and is not confirmed yet', i.created_at, i.entity_id, i.order_ref
      from intents i
     where i.status in ('pending', 'verified') and i.created_at < now() - interval '30 minutes' and i.expires_at > now()
    union all
    select 'live', 'late_payment_refund_due', 'warning',
           'Payment ' || i.reference || ' arrived but could not be applied (' || coalesce(i.metadata ->> 'refund_reason', 'not applicable') || '); it is refunded to the customer'
           || case when exists (select 1 from public.refunds r where r.payment_intent_id = i.id and r.status <> 'failed') then '' else ' once the refund engine picks it up' end,
           i.verified_at, i.entity_id, i.order_ref
      from intents i where i.status = 'needs_refund'
    union all
    select 'live', 'refund_failed', 'critical', 'Refund ' || r.reference || ' failed: ' || coalesce(r.failure_reason, 'no reason recorded'), r.failed_at, r.order_id, r.order_ref
      from my_refunds r where r.status = 'failed'
    union all
    select 'live', 'refund_waiting', 'warning', 'Refund ' || r.reference || ' has been ' || r.status || ' since ' || to_char(r.created_at, 'YYYY-MM-DD'), r.created_at, r.order_id, r.order_ref
      from my_refunds r where r.status in ('requested', 'processing') and r.created_at < now() - interval '3 days'
    union all
    select 'live', 'refund_shortfall', 'warning', 'Refund ' || r.reference || ' could not be fully recovered from your balance: ' || r.business_shortfall_kobo || ' kobo outstanding', r.created_at, r.order_id, r.order_ref
      from my_refunds r where r.business_shortfall_kobo > 0
    union all
    select 'live', 'return_awaiting_decision', 'warning', 'A return was requested on ' || to_char(x.requested_at, 'YYYY-MM-DD') || ' and is waiting for the owner''s decision', x.requested_at, o.id, o.order_ref
      from public.shop_order_returns x join orders o on o.id = x.order_id
     where x.status = 'requested'
  )
  -- (not named "found": that is PL/pgSQL's own FOUND variable)
  select coalesce(jsonb_agg(to_jsonb(c) order by case c.severity when 'critical' then 0 when 'warning' then 1 else 2 end, c.since desc nulls last), '[]'::jsonb)
    into v_findings from checks c;

  return jsonb_build_object('findings', v_findings, 'checked_at', now());
end;
$$;
revoke all on function public.commerce_reconciliation(uuid) from public, anon;
grant execute on function public.commerce_reconciliation(uuid) to authenticated, service_role;

-- 5. Activity ────────────────────────────────────────────────────────────────────────────────────────────────────────
-- One timeline from the records the engines and screens already write: order status history, orders placed, payments
-- settled or arriving late, refunds, returns, product publication (audit_log), website events and payouts. Newest
-- first. Each event has a key (its kind's prefix and its row id); a page continues strictly after (p_before,
-- p_before_key), so events written in one transaction (same timestamp) are never skipped or repeated between pages.
-- No account numbers, no provider payloads, no actor e-mail addresses.
create or replace function public.commerce_activity(p_business_id uuid, p_limit integer default 50, p_before timestamptz default null,
                                                    p_before_key text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_at timestamptz := coalesce(p_before, 'infinity'::timestamptz);
  -- with a time and no key, everything at that time is "after" it (every key sorts above '')
  v_key text := case when p_before is null then '' else coalesce(p_before_key, '') end;
  v_rows jsonb;
  v_last jsonb;
begin
  if not public.commerce_can_view_payments(p_business_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  with ev as (
    (select h.created_at as at, 'os:' || h.id as key, 'order_status' as kind, h.to_status as status,
            jsonb_build_object('from', h.from_status, 'note', h.note) as detail, o.id as order_id, o.order_ref, null::text as subject
       from public.shop_order_status_history h join public.shop_orders o on o.id = h.order_id
      where o.vendor_business_id = p_business_id and h.created_at is not null
        and (p_before is null or (h.created_at, 'os:' || h.id) < (v_at, v_key))
      order by h.created_at desc, 'os:' || h.id desc limit v_limit)
    union all
    (select o.created_at, 'op:' || o.id, 'order_placed', o.status, jsonb_build_object('channel', coalesce(o.source_channel, 'carefind'), 'total_kobo', o.total_kobo),
            o.id, o.order_ref, null
       from public.shop_orders o
      where o.vendor_business_id = p_business_id and o.created_at is not null
        and (p_before is null or (o.created_at, 'op:' || o.id) < (v_at, v_key))
      order by o.created_at desc, 'op:' || o.id desc limit v_limit)
    union all
    (select i.settled_at, 'ps:' || i.id, 'payment_settled', i.status, jsonb_build_object('amount_kobo', i.expected_amount, 'reference', i.reference),
            o.id, o.order_ref, null
       from public.payment_intents i join public.shop_orders o on o.id = i.entity_id
      where i.entity_type = 'shop_order' and o.vendor_business_id = p_business_id and i.settled_at is not null
        and (p_before is null or (i.settled_at, 'ps:' || i.id) < (v_at, v_key))
      order by i.settled_at desc, 'ps:' || i.id desc limit v_limit)
    union all
    (select i.verified_at, 'pl:' || i.id, 'payment_late', i.status,
            jsonb_build_object('amount_kobo', i.expected_amount, 'reference', i.reference, 'reason', i.metadata ->> 'refund_reason'),
            o.id, o.order_ref, null
       from public.payment_intents i join public.shop_orders o on o.id = i.entity_id
      where i.entity_type = 'shop_order' and o.vendor_business_id = p_business_id and i.settled_at is null
        and i.status in ('needs_refund', 'refunded') and i.verified_at is not null
        and (p_before is null or (i.verified_at, 'pl:' || i.id) < (v_at, v_key))
      order by i.verified_at desc, 'pl:' || i.id desc limit v_limit)
    union all
    (select coalesce(r.completed_at, r.failed_at, r.created_at), 'rf:' || r.id, 'refund', r.status,
            jsonb_build_object('amount_kobo', r.amount_kobo, 'cause', r.cause, 'reference', r.reference),
            case when r.entity_type = 'shop_order' then r.entity_id end, o.order_ref, null
       from public.refunds r left join public.shop_orders o on r.entity_type = 'shop_order' and o.id = r.entity_id
      where r.business_id = p_business_id and r.cause in ('order_cancelled', 'shop_return', 'needs_refund_intent')
        and (p_before is null or (coalesce(r.completed_at, r.failed_at, r.created_at), 'rf:' || r.id) < (v_at, v_key))
      order by coalesce(r.completed_at, r.failed_at, r.created_at) desc, 'rf:' || r.id desc limit v_limit)
    union all
    (select coalesce(x.resolved_at, x.requested_at), 'rt:' || x.id, 'return', x.status,
            jsonb_build_object('reason', x.reason, 'refund_amount_kobo', x.refund_amount_kobo), o.id, o.order_ref, null
       from public.shop_order_returns x join public.shop_orders o on o.id = x.order_id
      where x.vendor_business_id = p_business_id
        and (p_before is null or (coalesce(x.resolved_at, x.requested_at), 'rt:' || x.id) < (v_at, v_key))
      order by coalesce(x.resolved_at, x.requested_at) desc, 'rt:' || x.id desc limit v_limit)
    union all
    (select a.created_at, 'pb:' || a.id, 'publication', a.action, jsonb_build_object('channel', a.metadata ->> 'channel', 'actor_type', a.actor_type),
            null::uuid, null::text, p.name
       from public.audit_log a
       left join public.ecommerce_products ep on ep.id::text = a.metadata ->> 'ecommerce_product_id'
       left join public.products p on p.id = ep.product_id
      where a.branch_id = p_business_id and a.action like 'product.publication.%' and a.created_at is not null
        and (p_before is null or (a.created_at, 'pb:' || a.id) < (v_at, v_key))
      order by a.created_at desc, 'pb:' || a.id desc limit v_limit)
    union all
    (select e.created_at, 'ws:' || e.id, 'website', e.action::text, coalesce(e.detail, '{}'::jsonb) - 'actor_email', null::uuid, null::text, null
       from public.business_website_events e
      where e.business_id = p_business_id and e.created_at is not null
        and (p_before is null or (e.created_at, 'ws:' || e.id) < (v_at, v_key))
      order by e.created_at desc, 'ws:' || e.id desc limit v_limit)
    union all
    (select w.updated_at, 'po:' || w.id, 'payout', w.status, jsonb_build_object('amount_kobo', w.amount, 'requested_at', w.created_at),
            null::uuid, null::text, null
       from public.business_withdrawal_requests w
      where w.business_id = p_business_id and w.updated_at is not null
        and (p_before is null or (w.updated_at, 'po:' || w.id) < (v_at, v_key))
      order by w.updated_at desc, 'po:' || w.id desc limit v_limit)
  ), page as (
    select * from ev order by at desc, key desc limit v_limit
  )
  select coalesce(jsonb_agg(to_jsonb(page) order by page.at desc, page.key desc), '[]'::jsonb) into v_rows from page;

  -- a full page may have more behind it: the cursor is its last event
  if jsonb_array_length(v_rows) = v_limit then
    v_last := v_rows -> (v_limit - 1);
    return jsonb_build_object('events', v_rows, 'next', jsonb_build_object('before', v_last -> 'at', 'before_key', v_last -> 'key'));
  end if;
  return jsonb_build_object('events', v_rows, 'next', null);
end;
$$;
revoke all on function public.commerce_activity(uuid, integer, timestamptz, text) from public, anon;
grant execute on function public.commerce_activity(uuid, integer, timestamptz, text) to authenticated, service_role;

-- 6. A listed business's published website ───────────────────────────────────────────────────────────────────────────
-- For CareFind's store page: the address of the business's published website, and its custom domain only once it is
-- verified. Only for a business that is publicly listed (active, not hidden from CareFind, not deleted); nothing for
-- anyone else. website_public_site already serves the site itself to anyone with its address.
create or replace function public.website_public_link(p_business_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
           'slug', w.slug,
           'path', '/site/' || w.slug,
           'custom_domain', case when w.custom_domain_status = 'verified' then w.custom_domain end,
           'published_at', w.published_at)
    from public.business_websites w
    join public.businesses b on b.id = w.business_id
   where w.business_id = p_business_id and w.status = 'published'
     -- the marketplace's own listing rule (carefind_20260805: active and not hidden from CareFind), and not deleted
     and b.status = 'active' and b.visible_on_carefind is not false and b.deleted_at is null
   limit 1
$$;
revoke all on function public.website_public_link(uuid) from public;
grant execute on function public.website_public_link(uuid) to anon, authenticated, service_role;
