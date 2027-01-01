-- carehub_20270464_sms_single_row_updates.sql
-- Status: NOT applied to production. Apply only with the owner's go-ahead, after carehub_20270463. Safe to run again.
-- Tests: apps/carefind/src/test/sms/smsSingleRow.db.test.js
--
-- WHY: Supabase loads "safeupdate" for everything that comes through its API: an UPDATE without WHERE is refused, also inside a function.
--   sms_worker_state and sms_platform_settings have one row, so their updates had none. In production this refused every heartbeat of the
--   worker (a false "gives no sign of life" alert), Check now, and every save of the Super Admin SMS settings, the Sending switch included.
--   Jobs run by pg_cron were not affected.
-- WHAT: the same five functions as before (20270441, 20270446, 20270463) with "where id" on those updates. Nothing else changed, and
--   create or replace keeps who may call them.
-- ROLLBACK: run those functions again from the files named.

create or replace function public.sms_worker_heartbeat(p_phase text, p_result jsonb default '{}'::jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_errors integer := coalesce((p_result ->> 'errors')::integer, 0); v_polled integer := coalesce((p_result ->> 'polled')::integer, 0); v_lost integer := coalesce((p_result ->> 'poll_failed')::integer, 0);
begin
  if p_phase = 'started' then update public.sms_worker_state set run_started_at = now() where id;
  elsif p_phase = 'finished' then
    update public.sms_worker_state set run_finished_at = now(), failed_runs = case when v_errors > 0 then failed_runs + 1 else 0 end,
      run_failed_at = case when v_errors > 0 then now() else run_failed_at end, run_error = case when v_errors > 0 then left(p_result ->> 'error', 200) else run_error end,
      last_activity_at = case when coalesce((p_result ->> 'batches')::integer, 0) + v_polled > 0 then now() else last_activity_at end,
      poll_failed_runs = case when v_polled > 0 then 0 when v_lost > 0 then poll_failed_runs + 1 else poll_failed_runs end where id;
  elsif p_phase = 'failed' then update public.sms_worker_state set run_failed_at = now(), run_error = left(p_result ->> 'error', 200), failed_runs = failed_runs + 1 where id;
  else raise exception 'Unknown phase' using errcode = '22023'; end if;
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
    promo_start = n.promo_start, promo_end = n.promo_end, max_start_delay_hours = n.max_start_delay_hours, review_daily_messages = n.review_daily_messages,
    wallet_pay_enabled = n.wallet_pay_enabled, wallet_pay_daily_cap_kobo = n.wallet_pay_daily_cap_kobo, updated_at = now() where id;
  perform public._sms_admin_log('settings', null, p_reason, jsonb_build_object('before', to_jsonb(o), 'change', p));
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
  exception when others then update public.sms_worker_state set notify_error = left(sqlerrm, 200), notify_failed_at = now() where id; end;

  delete from public.sms_worker_requests where requested_at < now() - interval '7 days';
  delete from public.sms_monitor_counters where hour < now() - interval '7 days' and (kind <> 'wallet_failure' or cleared >= count);
  update public.sms_worker_state set monitor_ran_at = now() where id;
  return jsonb_build_object('ok', cardinality(v_failed) = 0, 'failed_checks', to_jsonb(v_failed), 'emails', v_sent, 'open', (select count(*) from public.sms_alerts where status <> 'resolved'));
end $$;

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
  update public.sms_worker_state set notify_error = v_error, notify_failed_at = case when v_error is not null then now() end where id;
  return v_sent;
end $$;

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
    update public.sms_worker_state set last_tick_at = now(), last_tick_result = v_result, tick_error = v_error where id;
    if v_request is not null then insert into public.sms_worker_requests (request_id) values (v_request) on conflict (request_id) do update set requested_at = now(), answered_at = null, status_code = null, error = null; end if;
  exception when others then raise warning 'sms_tick: could not record the tick (%)', sqlstate; -- never a reason not to send
  end;
  return v_result;
end $$;
