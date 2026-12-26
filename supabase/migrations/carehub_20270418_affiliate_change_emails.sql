-- carehub_20270418_affiliate_change_emails
--
-- Status: APPLIED to production 2026-12-23 (version 20261223164408), verified live. For any other environment: deploy the CareHub app first (it holds the two e-mail templates), then apply this.
--
-- E-mails active affiliates when their commission rate or the affiliate terms change
-- (docs/architecture/Affiliate-Marketing-and-Commission-System.md section 12):
--   1. affiliate_rate_changed: after a row in affiliate_rate_history. A new default goes to active affiliates without an
--      individual rate; an individual change goes to that affiliate. Nothing is sent when the rate they earn is the same.
--   2. affiliate_terms_updated: after a new affiliate_terms_versions row, to every active affiliate.
-- Triggers on the two append-only tables, so no function is redeclared and no recorded change can skip the e-mail.
--
-- Security and integrity
--   * An e-mail problem never blocks or undoes a change: each one is queued in its own sub-transaction, and a failure is
--     recorded in affiliate_events (notification_failed).
--   * source_id is derived from the change and the affiliate, so one change can queue at most one e-mail per affiliate.
--   * The administrator's reason for a rate change is internal and is never put in the e-mail. The terms summary is written
--     for affiliates and is.
--   * The functions are private: no API role may execute them.
--
-- Rollback: drop the two triggers and the three functions; set enabled = false on the two catalog rows.
-- To pause the e-mails without a migration: set enabled = false on the catalog rows.

do $$
begin
  if to_regprocedure('public._affiliate_must_sign(uuid)') is null then
    raise exception 'apply carehub_20270417_affiliate_terms_and_agreements first';
  end if;
end $$;

create or replace function public._affiliate_queue_email(a public.affiliates, p_event_key text, p_change_id uuid, p_payload jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.enqueue_business_email_event('carehub', p_event_key, a.email,
    p_payload || jsonb_build_object('name', coalesce(nullif(btrim(left(regexp_replace(a.full_name, '[[:cntrl:]]+', ' ', 'g'), 120)), ''), 'there')),
    md5(p_change_id::text || ':' || a.id::text)::uuid);
exception when others then
  perform public._affiliate_log(a.id, 'system', 'notification_failed', 'email', p_event_key,
                                jsonb_build_object('change_id', p_change_id, 'error', left(sqlerrm, 300)));
end $$;

create or replace function public._affiliate_rate_change_emails()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a public.affiliates;
  v_default numeric := (public._affiliate_settings()).default_rate_percent;
  v_old numeric := coalesce(new.previous_rate, v_default);   -- null: the affiliate was, or is again, on the default
  v_new numeric := coalesce(new.new_rate, v_default);
begin
  if v_old = v_new then return null; end if;
  for a in select x.* from public.affiliates x
            where x.status = 'active'
              and (x.id = new.affiliate_id or (new.affiliate_id is null and x.commission_rate_override is null)) loop
    perform public._affiliate_queue_email(a, 'affiliate_rate_changed', new.id, jsonb_build_object(
      'previous_rate', trim_scale(v_old)::text || '%', 'new_rate', trim_scale(v_new)::text || '%',
      'effective_date', to_char(new.effective_at at time zone 'Africa/Lagos', 'FMDD FMMonth YYYY')));
  end loop;
  return null;
end $$;

create or replace function public._affiliate_terms_change_emails()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.affiliates;
begin
  for a in select x.* from public.affiliates x where x.status = 'active' loop
    perform public._affiliate_queue_email(a, 'affiliate_terms_updated', new.id, jsonb_build_object(
      'version', new.version::text,
      'summary', coalesce(nullif(btrim(regexp_replace(new.change_summary, '[[:cntrl:][:space:]]+', ' ', 'g')), ''), 'The terms were updated.'),
      'action', case when public._affiliate_must_sign(a.id) then 'sign' else 'read' end));
  end loop;
  return null;
end $$;

revoke all on function public._affiliate_queue_email(public.affiliates, text, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public._affiliate_rate_change_emails() from public, anon, authenticated, service_role;
revoke all on function public._affiliate_terms_change_emails() from public, anon, authenticated, service_role;

drop trigger if exists affiliate_rate_history_email on public.affiliate_rate_history;
create trigger affiliate_rate_history_email after insert on public.affiliate_rate_history
  for each row execute function public._affiliate_rate_change_emails();
drop trigger if exists affiliate_terms_versions_email on public.affiliate_terms_versions;
create trigger affiliate_terms_versions_email after insert on public.affiliate_terms_versions
  for each row execute function public._affiliate_terms_change_emails();

-- Catalog (where it exists; some local test databases have none).
do $$
begin
  if to_regclass('public.email_event_catalog') is null then
    raise notice 'email_event_catalog not installed: affiliate change e-mails are not registered';
    return;
  end if;
  insert into public.email_event_catalog (app, event_key, template_key, subject_template, from_email, reply_to, payload_schema, enabled,
                                          required_for_business, category, rollout_mode)
  values
    ('carehub', 'affiliate_rate_changed', 'affiliate_rate_changed', 'CareHub: your affiliate commission rate is now {{new_rate}}',
     'CareHub <support@mail.carefindhub.com>', 'support@mail.carefindhub.com',
     '{"type":"object","required":["name","previous_rate","new_rate","effective_date"],"properties":{"name":{"type":"string","maxLength":120},"previous_rate":{"type":"string","maxLength":8,"pattern":"^[0-9]{1,3}([.][0-9]{1,2})?%$"},"new_rate":{"type":"string","maxLength":8,"pattern":"^[0-9]{1,3}([.][0-9]{1,2})?%$"},"effective_date":{"type":"string","maxLength":40}},"additionalProperties":false}'::jsonb,
     true, false, 'transactional', 'live'),
    ('carehub', 'affiliate_terms_updated', 'affiliate_terms_updated', 'CareHub: the affiliate terms and conditions have been updated',
     'CareHub <support@mail.carefindhub.com>', 'support@mail.carefindhub.com',
     '{"type":"object","required":["name","version","summary","action"],"properties":{"name":{"type":"string","maxLength":120},"version":{"type":"string","maxLength":10,"pattern":"^[0-9]+$"},"summary":{"type":"string","maxLength":500},"action":{"type":"string","maxLength":4,"enum":["sign","read"]}},"additionalProperties":false}'::jsonb,
     true, false, 'transactional', 'live')
  on conflict (app, event_key) do nothing;
end $$;

do $$
declare bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into bad from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('_affiliate_queue_email', '_affiliate_rate_change_emails', '_affiliate_terms_change_emails')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
          or has_function_privilege('service_role', p.oid, 'execute'));
  if bad is not null then raise exception 'API roles can execute: %', bad; end if;
end $$;
