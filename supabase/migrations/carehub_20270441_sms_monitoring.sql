-- carehub_20270441_sms_monitoring.sql
-- Status: applied to production 2026-12-27 with the owner's go-ahead. Apply after carehub_20270440 and after the code that contains the
--         sms_ops_alert email template is live. Safe to run again.
-- Docs:  docs/bulk-sms/BULK_SMS_OPERATIONS.md
-- Tests: apps/carefind/src/test/sms/smsMonitoring.db.test.js, smsWorkerRoute.db.test.js
--
-- WHAT
--   Problems with Bulk SMS are found by the database every five minutes, kept as alerts, and e-mailed to the platform administrators.
--   * sms_monitor_run() checks the worker, deliveries, wallets and payments, and the provider. A problem opens ONE alert however often it is
--     found; the alert counts how often, and closes itself when the check no longer finds the problem.
--   * Critical alerts are e-mailed at once and again each day until someone acknowledges them; warnings once; information never.
--     The same problem coming back is not e-mailed again within an hour (critical) or six hours (warning).
--   * E-mail goes through the existing outbox and catalog (event sms_ops_alert), never through Bulk SMS.
--   * sms_tick() works exactly as before and now also remembers what it did and which request it made, so the answer can be read.
--   A check that cannot run is itself an alert, and never closes the alerts it would have looked at.
--
-- SECURITY
-- * The tables are closed to the browser and read-only for the API server. Administrators use sms_admin_* functions; acknowledging and
--   closing need a reason and are written to sms_admin_audit. A problem that is still there cannot be closed by hand.
-- * Alerts and e-mails hold counts, codes and ids: no phone number, message text, campaign title, key or address.
-- * Nothing here moves money, sends an SMS or changes a switch.
--
-- ROLLBACK: select cron.unschedule('sms-monitor'); restore sms_tick from carehub_20270425; disable the catalog event sms_ops_alert. The
--   application treats every function added here as optional. The tables can then be dropped.

do $pre$ begin
  if to_regclass('public.sms_consent_wordings') is null then raise exception 'Apply carehub_20270440_sms_consent_wordings first'; end if;
end $pre$;

-- 1. What is remembered ----------------------------------------------------------------------------------------------------
create table if not exists public.sms_worker_state (
  id                boolean primary key default true check (id),
  watching_since    timestamptz not null default now(),
  last_tick_at      timestamptz,
  last_tick_result  text,
  tick_error        text,
  run_started_at    timestamptz,
  run_finished_at   timestamptz,
  run_failed_at     timestamptz,
  run_error         text,
  failed_runs       integer not null default 0,  -- in a row
  last_activity_at  timestamptz,                 -- last run that handed over a batch or looked up a report
  poll_failed_runs  integer not null default 0,  -- in a row
  monitor_ran_at    timestamptz,
  notify_error      text,
  notify_failed_at  timestamptz
);
insert into public.sms_worker_state (id) values (true) on conflict do nothing;

-- Each request the database made to the worker address, and how it was answered. Kept a week.
create table if not exists public.sms_worker_requests (
  request_id   bigint primary key,
  requested_at timestamptz not null default now(),
  answered_at  timestamptz,
  status_code  integer,
  error        text
);
create index if not exists sms_worker_requests_when on public.sms_worker_requests (requested_at desc);

-- Events worth counting, by the hour, so that a flood of forged requests adds to a number and not to a table.
create table if not exists public.sms_monitor_counters (
  hour         timestamptz not null,
  kind         text not null check (kind in ('webhook_refused', 'webhook_not_recorded', 'wallet_failure')),
  provider_key text not null default '',
  count        integer not null default 1,
  cleared      integer not null default 0, -- how many an administrator has dealt with
  last_at      timestamptz not null default now(),
  last_detail  text,
  primary key (hour, kind, provider_key)
);

create table if not exists public.sms_alerts (
  id                uuid primary key default gen_random_uuid(),
  key               text not null, -- the same problem has the same key
  category          text not null check (category in ('worker', 'delivery', 'wallet', 'provider', 'monitor')),
  kind              text not null,
  severity          text not null check (severity in ('info', 'warning', 'critical')),
  status            text not null default 'active' check (status in ('active', 'acknowledged', 'resolved')),
  title             text not null,
  description       text not null,
  action            text not null, -- what the reader should do
  is_event          boolean not null default false, -- something that happened, which a person can close; otherwise a state, which must end
  business_id       uuid,
  campaign_id       uuid,
  provider_key      text,
  details           jsonb not null default '{}'::jsonb,
  first_detected_at timestamptz not null default now(),
  last_detected_at  timestamptz not null default now(),
  occurrences       integer not null default 1,
  acknowledged_at   timestamptz,
  acknowledged_by   text,
  resolved_at       timestamptz,
  resolved_by       text,
  resolution        text check (resolution in ('recovered', 'by_hand')),
  resolution_reason text,
  notified_at       timestamptz,
  notified_severity text,
  check ((status = 'resolved') = (resolved_at is not null and resolution_reason is not null and resolution is not null)),
  check (status <> 'acknowledged' or acknowledged_at is not null)
);
create unique index if not exists sms_alerts_one_open on public.sms_alerts (key) where status <> 'resolved';
create index if not exists sms_alerts_key on public.sms_alerts (key, last_detected_at desc);
create index if not exists sms_alerts_history on public.sms_alerts (resolved_at desc) where status = 'resolved';

-- 2. What the server reports ------------------------------------------------------------------------------------------------------
-- p_phase: started, finished (p_result: batches, accepted, polled, poll_failed, errors) or failed (p_result: error).
create or replace function public.sms_worker_heartbeat(p_phase text, p_result jsonb default '{}'::jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_errors integer := coalesce((p_result ->> 'errors')::integer, 0); v_polled integer := coalesce((p_result ->> 'polled')::integer, 0); v_lost integer := coalesce((p_result ->> 'poll_failed')::integer, 0);
begin
  if p_phase = 'started' then update public.sms_worker_state set run_started_at = now();
  elsif p_phase = 'finished' then
    update public.sms_worker_state set run_finished_at = now(), failed_runs = case when v_errors > 0 then failed_runs + 1 else 0 end,
      run_failed_at = case when v_errors > 0 then now() else run_failed_at end, run_error = case when v_errors > 0 then left(p_result ->> 'error', 200) else run_error end,
      last_activity_at = case when coalesce((p_result ->> 'batches')::integer, 0) + v_polled > 0 then now() else last_activity_at end,
      poll_failed_runs = case when v_polled > 0 then 0 when v_lost > 0 then poll_failed_runs + 1 else poll_failed_runs end;
  elsif p_phase = 'failed' then update public.sms_worker_state set run_failed_at = now(), run_error = left(p_result ->> 'error', 200), failed_runs = failed_runs + 1;
  else raise exception 'Unknown phase' using errcode = '22023'; end if;
end $$;

create or replace function public.sms_count_problem(p_kind text, p_provider text default null, p_detail text default null) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.sms_monitor_counters as c (hour, kind, provider_key, last_detail) values (date_trunc('hour', now()), p_kind, coalesce(left(p_provider, 40), ''), left(p_detail, 200))
  on conflict (hour, kind, provider_key) do update set count = c.count + 1, last_at = now(), last_detail = coalesce(excluded.last_detail, c.last_detail)
$$;

-- 3. The clock: as in carehub_20270425, and it writes down what it did -----------------------------------------------------------------
create or replace function public.sms_tick() returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_url text; v_secret text; v_request bigint; v_result text; v_error text;
begin
  if not (select sending_enabled from public.sms_platform_settings) and not exists (select 1 from public.sms_batches where status in ('leased', 'submitting')) then v_result := 'off';
  elsif not exists (select 1 from public.sms_batches b join public.sms_campaigns c on c.id = b.campaign_id where (b.status = 'queued' and b.next_attempt_at <= now() and c.status in ('scheduled', 'queued', 'sending')) or b.status in ('leased', 'submitting'))
     and not exists (select 1 from public.sms_recipients where status = 'accepted' and polls < 6 and accepted_at > now() - interval '5 days') then v_result := 'idle';
  elsif to_regclass('vault.decrypted_secrets') is null or to_regnamespace('net') is null then v_result := 'not_configured';
  else
    begin
      execute 'select max(decrypted_secret) filter (where name = ''sms_worker_url''), max(decrypted_secret) filter (where name = ''sms_worker_secret'') from vault.decrypted_secrets' into v_url, v_secret;
      if v_url is null or v_secret is null or v_url !~ '^https://' then v_result := 'not_configured';
      else
        execute 'select net.http_post(url := $1, headers := jsonb_build_object(''Authorization'', ''Bearer '' || $2, ''Content-Type'', ''application/json''), body := ''{}''::jsonb, timeout_milliseconds := 55000)' into v_request using v_url, v_secret;
        v_result := 'requested';
      end if;
    exception when others then v_result := 'request_failed'; v_error := sqlstate; -- the code only: the text could repeat the address or the secret
    end;
  end if;
  begin
    update public.sms_worker_state set last_tick_at = now(), last_tick_result = v_result, tick_error = v_error;
    if v_request is not null then insert into public.sms_worker_requests (request_id) values (v_request) on conflict (request_id) do update set requested_at = now(), answered_at = null, status_code = null, error = null; end if;
  exception when others then raise warning 'sms_tick: could not record the tick (%)', sqlstate; -- never a reason not to send
  end;
  return v_result;
end $$;

-- 4. The checks -----------------------------------------------------------------------------------------------------------------------------
-- One function for each category. Each returns the problems that are there now.
create or replace function public._sms_findings_worker() returns table (key text, kind text, severity text, title text, description text, action text, is_event boolean, business_id uuid, campaign_id uuid, provider_key text, details jsonb)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare w public.sms_worker_state%rowtype; s public.sms_platform_settings%rowtype; v_open boolean; v_bad integer; v_none integer; v_refused integer; v_codes jsonb; v_n integer; v_due timestamptz; v_minutes integer; v_now time := (now() at time zone 'Africa/Lagos')::time; v_opens timestamptz;
begin
  select * into w from public.sms_worker_state; select * into s from public.sms_platform_settings;
  v_opens := ((now() at time zone 'Africa/Lagos')::date + s.promo_start) at time zone 'Africa/Lagos';
  v_open := exists (select 1 from public.sms_batches b join public.sms_campaigns c on c.id = b.campaign_id where b.status in ('leased', 'submitting') or (b.status = 'queued' and c.status in ('scheduled', 'queued', 'sending')));

  if coalesce(w.last_tick_at, w.watching_since) < now() - interval '15 minutes' and (s.sending_enabled or v_open) then
    return query select 'worker:clock', 'clock_stopped', case when v_open then 'critical' else 'warning' end, 'The SMS clock has stopped', format('The database has not run its every-minute SMS job for %s minutes, so no campaign can start or continue.', floor(extract(epoch from now() - coalesce(w.last_tick_at, w.watching_since)) / 60)),
      'In Supabase, open Integrations, Cron and check that the job sms-worker-tick is active and that its last runs succeeded.', false, null::uuid, null::uuid, null::text, jsonb_build_object('last_tick_at', w.last_tick_at);
  elsif w.last_tick_result in ('not_configured', 'request_failed') and v_open then
    return query select 'worker:setup', w.last_tick_result, 'critical', 'The database cannot call the SMS worker', case when w.last_tick_result = 'not_configured' then 'Campaigns are waiting, but the worker address or its secret is missing from the Supabase Vault.' else 'Campaigns are waiting, but the request to the worker could not be made.' end,
      'Check the Vault secrets sms_worker_url (starting with https) and sms_worker_secret (the same value as CRON_SECRET on the server), and that the pg_net extension is on.', false, null::uuid, null::uuid, null::text, jsonb_build_object('code', w.tick_error);
  end if;

  select count(*) filter (where x.status_code is distinct from 200), count(*) filter (where x.status_code is null), count(*) filter (where x.status_code = 401), jsonb_agg(coalesce(x.status_code::text, 'no answer'))
    into v_bad, v_none, v_refused, v_codes from (select r.status_code from public.sms_worker_requests r where r.answered_at is not null and r.requested_at > now() - interval '2 hours' order by r.request_id desc limit 3) x;
  if v_bad = 3 then
    return query select 'worker:endpoint', case when v_none = 3 then 'worker_unreachable' when v_refused > 0 then 'worker_refused' else 'worker_errors' end, 'critical',
      case when v_none = 3 then 'The SMS worker does not answer' when v_refused > 0 then 'The SMS worker refuses the database' else 'The SMS worker returns errors' end,
      'The last three requests to the worker failed. Campaigns wait and are not lost.',
      case when v_none = 3 then 'Check that CareHub is deployed and reachable, and that sms_worker_url in the Vault is its address followed by /api/cron/sms-worker.'
           when v_refused > 0 then 'The Vault secret sms_worker_secret and CRON_SECRET on the server are different. Make them the same.'
           else 'Open the server logs for [cron/sms-worker]. A missing CRON_SECRET or a missing database update are the usual causes.' end, false, null::uuid, null::uuid, null::text, jsonb_build_object('answers', v_codes);
  else
    select count(*) into v_n from public.sms_worker_requests r where r.status_code = 200 and r.requested_at > now() - interval '15 minutes';
    if v_n >= 5 and greatest(w.run_started_at, w.run_finished_at, w.watching_since) < now() - interval '15 minutes' then
      return query select 'worker:heartbeat', 'heartbeat_missing', 'critical', 'The SMS worker gives no sign of life', 'The worker address answers, but no run has reported to the database for 15 minutes. The address may be answering with another page, or an old version may be deployed.',
        'Check that sms_worker_url in the Vault ends with /api/cron/sms-worker and that the latest version of CareHub is deployed.', false, null::uuid, null::uuid, null::text, jsonb_build_object('last_run', greatest(w.run_started_at, w.run_finished_at), 'requests', v_n);
    end if;
    if w.failed_runs >= 3 and w.run_failed_at > now() - interval '2 hours' then
      return query select 'worker:runs', 'runs_failing', 'warning', 'SMS worker runs keep failing', format('The last %s runs each had an error. Anything unfinished is picked up again without being sent twice.', w.failed_runs),
        'Open the server logs for [sms-worker] and [cron/sms-worker] to see the error.', false, null::uuid, null::uuid, null::text, jsonb_build_object('last_error', w.run_error);
    end if;
  end if;

  -- Overdue: due, inside marketing hours, and its campaign has not been served for a while. A big campaign in progress is not overdue.
  select count(*), min(x.due) into v_n, v_due from (
    select greatest(b.next_attempt_at, c.last_claimed_at, case when c.route = 'promotional' then v_opens end) as due from public.sms_batches b join public.sms_campaigns c on c.id = b.campaign_id
     where b.status = 'queued' and c.status in ('scheduled', 'queued', 'sending') and coalesce(c.scheduled_at, now()) <= now() and (c.route = 'transactional' or v_now between s.promo_start and s.promo_end)) x where x.due < now() - interval '15 minutes';
  if v_n > 0 then
    v_minutes := floor(extract(epoch from now() - v_due) / 60);
    if not s.sending_enabled then
      return query select 'worker:waiting', 'waiting_while_off', 'info', 'Campaigns are waiting while sending is off', format('%s batches are due. A campaign that cannot start within %s hours is not sent, and its money goes back to the business.', v_n, s.max_start_delay_hours),
        'Turn sending on when it is safe, or ask the businesses to cancel.', false, null::uuid, null::uuid, null::text, jsonb_build_object('batches', v_n, 'oldest_due', v_due);
    else
      return query select 'worker:overdue', 'batches_overdue', case when v_minutes >= 60 then 'critical' else 'warning' end, 'Campaigns are not being sent', format('%s batches are due and have not been picked up. The oldest has waited %s minutes.', v_n, v_minutes),
        'If there is another worker alert, start with that one. Otherwise check that the provider is not off and, for a live provider, that SMS_LIVE_SENDING is on for the server.', false, null::uuid, null::uuid, null::text, jsonb_build_object('batches', v_n, 'oldest_due', v_due);
    end if;
  end if;

  return query select 'worker:stuck:' || c.id, 'campaign_stuck', 'critical', 'A campaign is stuck in sending', 'A batch was taken by the worker and never finished, or the campaign is still marked as sending with nothing left to send. Its money is still held.',
      'Open the campaign. If the worker is running, it should free the batch by itself within minutes; if it does not, check the server logs for its batches.', false, c.business_id, c.id, c.provider_key, jsonb_build_object('started_at', c.started_at, 'updated_at', c.updated_at)
    from public.sms_campaigns c where exists (select 1 from public.sms_batches b where b.campaign_id = c.id and b.status in ('leased', 'submitting') and b.lease_until < now() - interval '15 minutes')
      or (c.status = 'sending' and c.updated_at < now() - interval '15 minutes' and not exists (select 1 from public.sms_batches b where b.campaign_id = c.id and b.status in ('queued', 'leased', 'submitting')))
   order by c.updated_at limit 20;
end $$;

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
end $$;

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
    from public.sms_wallet_recharges r where (r.credited_at is not null or exists (select 1 from public.sms_wallet_transactions t where t.recharge_id = r.id and t.type = 'recharge'))
      and not exists (select 1 from public.payment_intents i where i.reference = r.reference and i.status in ('settled', 'refunded')) order by r.created_at limit 20;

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

create or replace function public._sms_error_class(p_error text) returns text language sql immutable set search_path = public, pg_temp as $$
  select case when p_error is null then null
    when p_error in ('provider_refused_account', 'key_missing', 'wrong_address', 'live_key_in_test_mode', 'test_key_in_live_mode', 'no_adapter') then 'auth'
    when p_error = 'provider_balance' then 'balance' when p_error = 'rate_limited' then 'rate'
    when p_error in ('no_connection', 'connection_lost', 'timeout', 'provider_busy', 'The worker stopped before an answer was recorded') or p_error ~ '^http_5' then 'unavailable'
    -- About one person or one message, not about the provider.
    when p_error in ('dnd', 'dnd_skipped', 'recipient_suppressed', 'message_policy_violation', 'invalid_recipient') then 'message' else 'other' end
$$;

create or replace function public._sms_findings_provider() returns table (key text, kind text, severity text, title text, description text, action text, is_event boolean, business_id uuid, campaign_id uuid, provider_key text, details jsonb)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return query
  with seen as (
    select p.key as pk, p.status, public._sms_error_class(h.last_error) as class, h.last_error, h.last_error_at, h.last_success_at,
      (select coalesce(sum(b.attempts), 0) from public.sms_batches b where b.provider_key = p.key and b.updated_at > now() - interval '1 hour' and public._sms_error_class(b.last_error) = public._sms_error_class(h.last_error)) as tries
      from public.sms_providers p join public.sms_provider_health h on h.provider_key = p.key
     where p.status <> 'disabled' and h.last_error_at > now() - interval '24 hours' and h.last_error_at >= coalesce(h.last_success_at, '-infinity')
       and h.last_error_at > coalesce((select max(a.resolved_at) from public.sms_alerts a where a.key = 'provider:' || p.key and a.resolution = 'by_hand'), '-infinity'))
  select 'provider:' || s.pk, 'provider_' || s.class, case when s.class in ('auth', 'balance') and s.status = 'live' then 'critical' else 'warning' end,
      case s.class when 'auth' then 'The SMS provider refuses CareHub''s account' when 'balance' then 'CareHub''s balance with the SMS provider is too low' when 'rate' then 'The SMS provider is limiting CareHub''s speed' when 'unavailable' then 'The SMS provider is not available' else 'The SMS provider keeps returning errors' end,
      case s.class when 'auth' then 'The key, its type or the provider address was not accepted. Messages wait and are tried again a few times.' when 'balance' then 'The provider takes no more messages until its account is topped up. Messages wait and are tried again a few times.'
        when 'rate' then 'Messages are being sent faster than the provider allows. They wait and are tried again.' when 'unavailable' then 'Requests get no answer or a server error. Where repeating is safe they are tried again; otherwise they wait for a decision.' else 'Several attempts in the last hour ended with the same error.' end || case when s.status = 'sandbox' then ' The provider is in test mode.' else '' end,
      case s.class when 'auth' then 'Open Providers: it says what is wrong with the key or address. Set the right key on the server, not here.' when 'balance' then 'Top up CareHub''s account with the provider, then resume any campaign that stopped.'
        when 'rate' then 'Lower Messages a minute in Providers to what the provider allows.' when 'unavailable' then 'Check the provider''s status page. If it lasts, turn sending off so that campaigns wait.' else 'Look the error up in the provider''s documentation, and check Recent problems.' end,
      true, null::uuid, null::uuid, s.pk, jsonb_build_object('error', s.last_error, 'last_error_at', s.last_error_at, 'last_success_at', s.last_success_at, 'tries', s.tries)
    from seen s where s.class in ('auth', 'balance') or (s.class in ('rate', 'unavailable') and s.tries >= 3) or (s.class = 'other' and s.tries >= 5);
end $$;

-- 5. The run ----------------------------------------------------------------------------------------------------------------------------------
create or replace function public._sms_alert_raise(p_category text, f jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.sms_alerts as a (key, category, kind, severity, title, description, action, is_event, business_id, campaign_id, provider_key, details)
  values (f ->> 'key', p_category, f ->> 'kind', f ->> 'severity', f ->> 'title', f ->> 'description', f ->> 'action', (f ->> 'is_event')::boolean, (f ->> 'business_id')::uuid, (f ->> 'campaign_id')::uuid, f ->> 'provider_key',
    coalesce(nullif(f -> 'details', 'null'::jsonb), '{}'::jsonb))
  on conflict (key) where status <> 'resolved' do update set last_detected_at = now(), occurrences = a.occurrences + 1, kind = excluded.kind, severity = excluded.severity, title = excluded.title, description = excluded.description, action = excluded.action,
    is_event = excluded.is_event, provider_key = excluded.provider_key, details = excluded.details,
    -- Worse than when it was acknowledged: it needs attention again.
    status = case when excluded.severity = 'critical' and a.severity <> 'critical' then 'active' else a.status end;
end $$;

-- The e-mail system refuses line breaks in a payload, so problems are separated by ' || ' and the template makes the rows.
-- One e-mail for everything that is due, to each platform administrator. Losing an e-mail never loses an alert: it stays due.
create or replace function public._sms_alert_notify() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ids uuid[]; v_critical integer; v_warning integer; v_lines text; v_to text; v_sent integer := 0; v_error text; v_id uuid;
begin
  select array_agg(a.id), count(*) filter (where a.severity = 'critical'), count(*) filter (where a.severity = 'warning') into v_ids, v_critical, v_warning from public.sms_alerts a
   where a.status = 'active' and a.severity <> 'info' and case
     when a.notified_at is null then not exists (select 1 from public.sms_alerts o where o.key = a.key and o.id <> a.id and (o.notified_severity = 'critical' or a.severity = 'warning') and o.notified_at > now() - case when a.severity = 'critical' then interval '1 hour' else interval '6 hours' end)
     when a.severity = 'critical' and a.notified_severity <> 'critical' then true
     else a.severity = 'critical' and a.notified_at < now() - interval '24 hours' end;
  if v_ids is null then return 0; end if;
  select string_agg(left(format('%s: %s: %s', initcap(x.severity), x.title, x.action), 380), ' || ' order by x.severity, x.first_detected_at) into v_lines
    from (select * from public.sms_alerts a where a.id = any (v_ids) order by a.severity, a.first_detected_at limit 10) x;
  for v_to in select distinct lower(btrim(b.email)) from public.businesses b where b.is_platform_admin and b.email like '%@%' loop
    begin
      v_id := public.enqueue_business_email_event('carehub', 'sms_ops_alert', v_to, jsonb_build_object('summary', case when v_critical > 0 then v_critical || ' critical' else v_warning || case when v_warning = 1 then ' warning' else ' warnings' end end,
        'critical_count', v_critical::text, 'warning_count', v_warning::text, 'lines', v_lines, 'more_count', greatest(cardinality(v_ids) - 10, 0)::text), gen_random_uuid());
      if v_id is null then v_error := coalesce(v_error, 'The e-mail event is switched off'); else v_sent := v_sent + 1; end if;
    exception when others then v_error := left(sqlerrm, 200); end;
  end loop;
  if v_sent = 0 then v_error := coalesce(v_error, 'No platform administrator has an e-mail address'); end if;
  if v_sent > 0 then update public.sms_alerts set notified_at = now(), notified_severity = severity where id = any (v_ids); end if;
  update public.sms_worker_state set notify_error = v_error, notify_failed_at = case when v_error is not null then now() end;
  return v_sent;
end $$;

create or replace function public.sms_monitor_run() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_cat text; f record; v_keys text[]; v_failed text[] := '{}'; v_codes text[] := '{}'; v_state text; v_i integer; v_sent integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('sms_monitor')) then return jsonb_build_object('ok', false, 'reason', 'already_running'); end if;

  begin
    if to_regclass('net._http_response') is not null then
      execute $q$update public.sms_worker_requests q set answered_at = coalesce(r.created, now()), status_code = r.status_code, error = left(case when r.timed_out then 'timeout' else r.error_msg end, 200)
        from net._http_response r where r.id = q.request_id and q.answered_at is null and r.created >= q.requested_at - interval '1 minute'$q$;
    end if;
  exception when others then v_failed := v_failed || 'answers'::text; v_codes := v_codes || sqlstate; end;
  update public.sms_worker_requests set answered_at = now(), error = 'no_answer' where answered_at is null and requested_at < now() - interval '5 minutes';

  foreach v_cat in array array['worker', 'delivery', 'wallet', 'provider'] loop
    begin
      v_keys := '{}';
      for f in execute format('select * from public._sms_findings_%s()', v_cat) loop
        perform public._sms_alert_raise(v_cat, to_jsonb(f)); v_keys := v_keys || f.key;
      end loop;
      update public.sms_alerts set status = 'resolved', resolved_at = now(), resolved_by = 'CareHub', resolution = 'recovered', resolution_reason = 'The check no longer finds this problem.'
       where category = v_cat and status <> 'resolved' and key <> all (v_keys);
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      v_failed := v_failed || v_cat; v_codes := v_codes || v_state; raise warning 'sms_monitor_run: the % checks failed (%)', v_cat, v_state;
    end;
  end loop;

  v_keys := '{}';
  for v_i in 1 .. cardinality(v_failed) loop
    v_keys := v_keys || ('monitor:' || v_failed[v_i]);
    perform public._sms_alert_raise('monitor', jsonb_build_object('key', 'monitor:' || v_failed[v_i], 'kind', 'check_failed', 'severity', 'critical', 'title', 'Some SMS checks cannot run', 'is_event', false,
      'description', format('The "%s" checks failed, so a problem there would not be noticed. Alerts already open are kept.', v_failed[v_i]),
      'action', 'Open the Supabase database logs for sms_monitor_run. A database update applied only in part is the usual cause.', 'details', jsonb_build_object('check', v_failed[v_i], 'code', v_codes[v_i])));
  end loop;
  update public.sms_alerts set status = 'resolved', resolved_at = now(), resolved_by = 'CareHub', resolution = 'recovered', resolution_reason = 'The checks run again.' where category = 'monitor' and status <> 'resolved' and key <> all (v_keys);

  begin v_sent := public._sms_alert_notify();
  exception when others then update public.sms_worker_state set notify_error = left(sqlerrm, 200), notify_failed_at = now(); end;

  delete from public.sms_worker_requests where requested_at < now() - interval '7 days';
  delete from public.sms_monitor_counters where hour < now() - interval '7 days' and (kind <> 'wallet_failure' or cleared >= count);
  update public.sms_worker_state set monitor_ran_at = now();
  return jsonb_build_object('ok', cardinality(v_failed) = 0, 'failed_checks', to_jsonb(v_failed), 'emails', v_sent, 'open', (select count(*) from public.sms_alerts where status <> 'resolved'));
end $$;

-- 6. For administrators ----------------------------------------------------------------------------------------------------------------------------
create or replace function public._sms_alert_json(a public.sms_alerts) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(a) - 'key' - 'notified_severity' || jsonb_build_object('business', (select b.name from public.businesses b where b.id = a.business_id), 'campaign', (select c.title from public.sms_campaigns c where c.id = a.campaign_id))
$$;

create or replace function public.sms_admin_alerts(p_limit integer default 25, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare w public.sms_worker_state%rowtype; v_on boolean; v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
begin
  perform public._sms_require_admin();
  select * into w from public.sms_worker_state; select sending_enabled into v_on from public.sms_platform_settings;
  return jsonb_build_object(
    'critical', (select count(*) from public.sms_alerts where status <> 'resolved' and severity = 'critical'), 'warning', (select count(*) from public.sms_alerts where status <> 'resolved' and severity = 'warning'),
    'monitor', jsonb_build_object('ran_at', w.monitor_ran_at, 'stale', coalesce(w.monitor_ran_at, '-infinity') < now() - interval '20 minutes', 'email_error', w.notify_error, 'email_failed_at', w.notify_failed_at),
    'worker', jsonb_build_object('status', case when exists (select 1 from public.sms_alerts where status <> 'resolved' and category = 'worker' and severity = 'critical') then 'failing' when coalesce(w.last_tick_at, '-infinity') < now() - interval '15 minutes' then 'stopped'
        when w.last_tick_result = 'off' or not v_on then 'off' when w.last_tick_result in ('not_configured', 'request_failed') then 'not_configured' when w.last_tick_result = 'idle' then 'idle' else 'working' end,
      'last_tick_at', w.last_tick_at, 'last_run_at', w.run_finished_at, 'last_activity_at', w.last_activity_at, 'last_failure_at', w.run_failed_at),
    'oldest_campaign', (select jsonb_build_object('id', c.id, 'title', c.title, 'business', b.name, 'due_at', greatest(c.confirmed_at, c.scheduled_at)) from public.sms_campaigns c join public.businesses b on b.id = c.business_id
        where c.status in ('scheduled', 'queued', 'sending') and coalesce(c.scheduled_at, now()) <= now() and exists (select 1 from public.sms_batches q where q.campaign_id = c.id and q.status = 'queued') order by greatest(c.confirmed_at, c.scheduled_at) limit 1),
    'unresolved_deliveries', (select count(*) from public.sms_recipients where status in ('accepted', 'unknown')), 'unmatched_reports', (select count(*) from public.sms_delivery_events where recipient_id is null), 'wallet_mismatches', (select count(*) from public.sms_wallet_mismatches()),
    'providers', coalesce((select jsonb_agg(jsonb_build_object('key', p.key, 'name', p.name, 'status', p.status, 'last_success_at', h.last_success_at, 'last_error_at', h.last_error_at, 'last_error', h.last_error, 'last_webhook_at', h.last_webhook_at,
        'health', case when p.status = 'disabled' then 'off' when exists (select 1 from public.sms_alerts a where a.status <> 'resolved' and a.category = 'provider' and a.provider_key = p.key) then 'problem' when h.last_success_at is null then 'unused' else 'ok' end) order by p.name)
        from public.sms_providers p left join public.sms_provider_health h on h.provider_key = p.key), '[]'::jsonb),
    'open', coalesce((select jsonb_agg(public._sms_alert_json(a) order by case a.severity when 'critical' then 0 when 'warning' then 1 else 2 end, a.first_detected_at) from public.sms_alerts a where a.status <> 'resolved'), '[]'::jsonb),
    'history', jsonb_build_object('total', (select count(*) from public.sms_alerts where status = 'resolved'), 'rows', coalesce((select jsonb_agg(public._sms_alert_json(x) order by x.resolved_at desc, x.id) from (
        select * from public.sms_alerts where status = 'resolved' order by resolved_at desc, id limit v_limit offset greatest(coalesce(p_offset, 0), 0)) x), '[]'::jsonb)));
end $$;

create or replace function public.sms_admin_check_now() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin perform public._sms_require_admin(); return public.sms_monitor_run(); end $$;

create or replace function public.sms_admin_alert_action(p_id uuid, p_action text, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.sms_alerts%rowtype; v_still boolean := false;
begin
  perform public._sms_require_admin();
  perform pg_advisory_xact_lock(hashtext('sms_monitor')); -- not while the checks are running
  select * into a from public.sms_alerts where id = p_id for update;
  if not found then raise exception 'That alert was not found.' using errcode = 'P0002'; end if;
  if a.status = 'resolved' then raise exception 'This alert is already closed.' using errcode = '55000'; end if;
  if p_action = 'acknowledge' then
    if a.status = 'acknowledged' then raise exception 'This alert is already acknowledged.' using errcode = '55000'; end if;
    update public.sms_alerts set status = 'acknowledged', acknowledged_at = now(), acknowledged_by = auth.email() where id = a.id;
  elsif p_action = 'resolve' then
    if a.is_event then
      update public.sms_monitor_counters c set cleared = c.count where c.provider_key = coalesce(a.provider_key, '') and c.kind = case a.kind when 'webhooks_refused' then 'webhook_refused' when 'webhooks_not_recorded' then 'webhook_not_recorded' when 'wallet_failure' then 'wallet_failure' end;
    else
      if a.category = 'monitor' then raise exception 'This closes by itself when the checks run again. Acknowledge it to stop the reminders.' using errcode = '55000'; end if;
      execute format('select exists (select 1 from public._sms_findings_%s() f where f.key = $1)', a.category) into v_still using a.key;
      if v_still then raise exception 'The problem is still there, so the alert stays open. Acknowledge it to stop the reminders.' using errcode = '55000'; end if;
    end if;
    update public.sms_alerts set status = 'resolved', resolved_at = clock_timestamp(), resolved_by = auth.email(), resolution = 'by_hand', resolution_reason = btrim(p_reason) where id = a.id;
  else raise exception 'Unknown action' using errcode = '22023'; end if;
  perform public._sms_admin_log('alert_' || p_action, a.kind, p_reason, jsonb_build_object('alert', a.id, 'severity', a.severity, 'campaign', a.campaign_id, 'business', a.business_id));
end $$;

-- What an administrator needs to see of a business's campaign: its progress and batches. Not its words or anyone's number.
create or replace function public.sms_admin_campaign(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb;
begin
  perform public._sms_require_admin();
  select jsonb_build_object('id', c.id, 'title', c.title, 'business', b.name, 'business_id', c.business_id, 'purpose', c.purpose, 'route', c.route, 'provider_key', c.provider_key, 'status', c.status, 'status_reason', c.status_reason,
      'confirmed_at', c.confirmed_at, 'scheduled_at', c.scheduled_at, 'started_at', c.started_at, 'last_claimed_at', c.last_claimed_at, 'finished_at', c.finished_at, 'reserved_kobo', c.reserved_kobo, 'charged_kobo', c.charged_kobo, 'refunded_kobo', c.refunded_kobo,
      'recipients', coalesce((select jsonb_object_agg(x.status, x.n) from (select r.status, count(*) as n from public.sms_recipients r where r.campaign_id = c.id group by r.status) x), '{}'::jsonb),
      'batches', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'seq', q.seq, 'status', q.status, 'attempts', q.attempts, 'next_attempt_at', q.next_attempt_at, 'lease_until', q.lease_until, 'last_error', q.last_error, 'updated_at', q.updated_at) order by q.seq)
        from (select * from public.sms_batches z where z.campaign_id = c.id order by (z.status in ('done', 'cancelled')), z.seq limit 200) q), '[]'::jsonb))
    into v from public.sms_campaigns c join public.businesses b on b.id = c.business_id where c.id = p_id;
  if v is null then raise exception 'That campaign was not found.' using errcode = 'P0002'; end if;
  return v;
end $$;

-- 7. The e-mail, the schedule and who may call what ---------------------------------------------------------------------------------------------------
do $catalog$ begin
  if to_regclass('public.email_event_catalog') is null then raise notice 'email_event_catalog not installed: SMS alert e-mails are not registered'; return; end if;
  insert into public.email_event_catalog (app, event_key, template_key, subject_template, from_email, reply_to, payload_schema, enabled, required_for_business, category, rollout_mode)
  values ('carehub', 'sms_ops_alert', 'sms_ops_alert', 'CareHub: Bulk SMS needs attention, {{summary}}', 'CareHub <support@mail.carefindhub.com>', 'support@mail.carefindhub.com',
    '{"type":"object","required":["summary","critical_count","warning_count","lines","more_count"],"properties":{"summary":{"type":"string","maxLength":60},"critical_count":{"type":"string","maxLength":6},"warning_count":{"type":"string","maxLength":6},"lines":{"type":"string","maxLength":4000},"more_count":{"type":"string","maxLength":6}},"additionalProperties":false}'::jsonb,
    true, false, 'transactional', 'live')
  on conflict (app, event_key) do nothing;
end $catalog$;

do $schedule$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'sms-monitor') then perform cron.unschedule('sms-monitor'); end if;
    perform cron.schedule('sms-monitor', '*/5 * * * *', 'select public.sms_monitor_run()');
  end if;
end $schedule$;

select public._sms_lock_down();
do $grants$ declare f text; begin
  foreach f in array array['sms_admin_alerts(integer, integer)', 'sms_admin_check_now()', 'sms_admin_alert_action(uuid, text, text)', 'sms_admin_campaign(uuid)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon'; execute 'grant execute on function public.' || f || ' to authenticated, service_role';
  end loop;
  foreach f in array array['sms_tick()', 'sms_monitor_run()', 'sms_worker_heartbeat(text, jsonb)', 'sms_count_problem(text, text, text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated'; execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $grants$;
