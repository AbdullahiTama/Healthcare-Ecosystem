-- carehub_20270427_sms_provider_facts.sql
-- Status: APPLIED to production 2026-12-24 with the owner's go-ahead (sending, recharges and the provider off). Apply after carehub_20270426.
-- Docs:  docs/bulk-sms/SMS_PROVIDER_COMPARISON.md (sendozi.com/docs, read 2026-12-24)
--
-- WHAT: corrects what CareHub knows about Sendozi, now that its API documentation has been read.
--   * Repeating a request with the same key is safe on BOTH routes (docs/idempotency), so an unanswered marketing message can be repeated.
--   * A message Sendozi says it did not charge for is refunded to the business, reason by reason (docs/messages-and-batches). Others are not.
--   * Marketing goes out 08:30 to 19:30 WAT only (docs/sms-api). Outside it Sendozi would hold a message until morning, past CareHub's
--     last check for opt-outs, so CareHub keeps the same hours. Hours an admin has already changed are left alone.
-- Turns nothing on: sending, recharges and the provider stay as they are.
-- ROLLBACK: restore _sms_apply_delivery from carehub_20270425, set idempotent_routes back to {transactional}, then drop uncharged_reasons.

do $pre$ begin
  if not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'sms_admin_overview') then raise exception 'Apply carehub_20270426_sms_admin first'; end if;
end $pre$;

alter table public.sms_providers add column if not exists uncharged_reasons text[] not null default '{}';

update public.sms_providers
   set base_url = coalesce(base_url, 'https://api.sendozi.com'), idempotent_routes = array['promotional', 'transactional'],
       uncharged_reasons = array['delivery_unconfirmed', 'worker_timeout', 'recipient_suppressed', 'dnd_skipped', 'batch_cancelled'], updated_at = now()
 where key = 'sendozi';

alter table public.sms_platform_settings alter column promo_start set default '08:30', alter column promo_end set default '19:30';
update public.sms_platform_settings set promo_start = '08:30', promo_end = '19:30', updated_at = now() where promo_start = '08:00' and promo_end = '20:00';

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
  -- An undelivered message is refunded only where the provider does not charge for it: always, or for the reasons listed for it.
  select not charges_undelivered or coalesce(p_reason = any (uncharged_reasons), false) into v_refund from public.sms_providers where key = c.provider_key;
  if v_refund then
    perform public._sms_wallet_post(c.business_id, 'refund', r.charged_kobo, 0, 'sms:refund:' || r.id, c.id, null, null, 'System', 'Message not delivered');
    update public.sms_recipients set refunded_kobo = r.charged_kobo, provider_cost_kobo = 0 where id = r.id;
    update public.sms_campaigns set refunded_kobo = refunded_kobo + r.charged_kobo where id = c.id;
  end if;
end $$;

select public._sms_lock_down();
