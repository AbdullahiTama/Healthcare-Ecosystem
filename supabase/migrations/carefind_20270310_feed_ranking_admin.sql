-- ─────────────────────────────────────────────────────────────────────────────
-- CareFind Feed ranking: admin permission through admin_users + roles, one validated atomic save, version history with
-- restore, audited experiment switches. Replaces the profiles.is_admin gate on the feed-ranking RPCs.
-- CODE_AUDIT A99 (feed ranking gated on profiles.is_admin; console edited keys the engine never read).
-- Docs: apps/carefind/docs/ADMIN_PRODUCT_AUDIT.md (Feed ranking), apps/carefind/docs/ADMIN_FUNCTIONALITY_MATRIX.md.
-- Status: APPLIED to the live project 2026-12-09 with the owner's approval (migration version 20261209062712).
--   A Supabase branch was not available on the current plan; the live catalogue was checked read-only first (function
--   signatures, upsert keys, columns, 0 profiles with is_admin = true, so revoking the old RPCs broke nothing that
--   worked), and the result was probed after applying (see CODE_AUDIT A99). Prepared 2026-12-08 on branch
--   fix/carefind-admin-security-ux. The console's save, restore and experiment controls reach administrators only once
--   the branch is deployed (A48); a role other than super_admin also needs `feed_ranking` granted in Teams & Roles.
-- Tested on PGlite: apps/carefind/src/test/feed/feedRankingAdmin.db.test.js
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM (live catalogue, read 2026-12-08)
--   1. set_feed_ranking_config, set_distribution_experiment and distribution_experiment_stats are SECURITY DEFINER,
--      executable by `authenticated`, and allow a caller whose profiles.is_admin is true. CareFind admin access is
--      admin_users + admin_role_permissions (enforced by api/admin-auth); profiles.is_admin is a separate flag that no
--      admin screen manages and that 0 profiles hold, so no administrator can save, and anyone who ever got the flag
--      could change the feed without a role, an audit row or a CareFind admin account.
--   2. set_feed_ranking_config accepts any key and any JSON value; set_distribution_experiment creates an experiment for
--      an unknown key and accepts any config. No validation, no history, no audit, no concurrency check. Weights,
--      diversity and pools were three separate calls, so a failure half way left a mixed configuration.
--   3. The stored weights use names (engagement, recency, affinity, authority, location, medical, interests) that the
--      feed engine (src/modules/social-feed/feedEngine.js) never reads, and 5 of the 6 stored pools have names the engine
--      does not have. Only diversity and the `trending` pool affect ranking today.
--   4. anon and authenticated hold INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER on the three config tables
--      and on distribution_experiment_events. RLS (SELECT-only policies) stops PostgREST writes, but TRUNCATE is not
--      subject to RLS and the grants serve no purpose.
--
-- FIX
--   A. admin_has_permission(admin, key): active admin; super_admin holds every key (as fullAccess() in
--      src/modules/admin/lib/adminAccess.js); any other role holds a key only when its admin_role_permissions value is
--      exactly true. get_admin_permissions is not changed.
--   B. feed_ranking_config_problem(weights, diversity, pools): the engine's exact keys and the ranges in
--      src/modules/admin/lib/feedRankingRules.js (weights 0-100, one decimal, total >= 1; maxPerAuthor 1-20, maxPerType
--      1-50; the nine engine pools, priority 1-1000, limit 0-100, at least one on with a limit above zero).
--   C. feed_ranking_config_versions: every save and restore is a row (config, who, why, what it replaced). The first
--      save also records the configuration that was in effect before it (sent by admin-auth, computed by
--      effectiveConfig() from the engine defaults, and validated here), so it can be restored.
--   D. admin_save_feed_ranking / admin_restore_feed_ranking: permission `feed_ranking`, validation, a transaction-level
--      advisory lock, a stale-version check (P0001), weights + diversity + the nine pools written in one transaction,
--      a version row and an admin_audit_log row. Unused legacy weight keys are replaced by the save (their values stay in
--      the version row's `previous` and in the audit row); legacy pool rows are left untouched (the engine ignores them).
--   E. admin_set_distribution_experiment: an existing experiment only; changes the kill switch and the rollout only;
--      stale check on updated_at; audited. admin_distribution_experiment_stats: the same aggregate as before.
--   F. The new functions are executable by service_role only (api/admin-auth calls them after its own permission check,
--      and they check again). The three old RPCs lose EXECUTE for public, anon and authenticated; they are kept so the
--      rollback is a grant. The stray table write grants are revoked; reads (the feed) and event inserts
--      (log_distribution_event, SECURITY INVOKER) are unchanged.
--
-- SECURITY
--   - No profiles.is_admin is set and no admin is granted anything: a non-super role must be given `feed_ranking` in
--     Teams & Roles. RLS is not weakened; the new table has RLS on and no policies.
--   - Every function is SECURITY DEFINER with search_path pinned to public, and takes the admin id from admin-auth
--     (resolved server-side from the session), never from the browser.
--
-- ROLLBACK (no data loss; the config tables keep the last saved values)
--   grant execute on function public.set_feed_ranking_config(text, jsonb) to authenticated;
--   grant execute on function public.set_distribution_experiment(text, jsonb) to authenticated;
--   grant execute on function public.distribution_experiment_stats(text) to authenticated;
--   drop function public.admin_distribution_experiment_stats(uuid, text);
--   drop function public.admin_set_distribution_experiment(uuid, text, boolean, integer, timestamptz);
--   drop function public.admin_restore_feed_ranking(uuid, bigint, bigint, text);
--   drop function public.admin_save_feed_ranking(uuid, jsonb, jsonb, jsonb, bigint, text, jsonb);
--   drop function public.feed_ranking_write(uuid, jsonb, jsonb, jsonb, text, bigint, text);
--   drop function public.feed_ranking_config_problem(jsonb, jsonb, jsonb);
--   drop function public.admin_has_permission(uuid, text);
--   drop table public.feed_ranking_config_versions;
--   (the revoked table grants are not restored: nothing used them)
-- ─────────────────────────────────────────────────────────────────────────────

begin;

-- ── A. Permission check ────────────────────────────────────────────────────

create or replace function public.admin_has_permission(p_admin_id uuid, p_key text)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_admin public.admin_users%rowtype;
  v_perms jsonb;
begin
  if p_admin_id is null or p_key is null then return false; end if;
  select * into v_admin from public.admin_users where id = p_admin_id and is_active;
  if not found then return false; end if;
  if v_admin.role = 'super_admin' then return true; end if;
  if v_admin.role_id is null then return false; end if;
  select permissions into v_perms from public.admin_role_permissions where role_id = v_admin.role_id;
  return coalesce(jsonb_typeof(v_perms) = 'object' and (v_perms -> p_key) = 'true'::jsonb, false);
end;
$$;

-- ── B. Validation (mirrors validateRankingConfig in feedRankingRules.js) ──

create or replace function public.feed_ranking_config_problem(p_weights jsonb, p_diversity jsonb, p_pools jsonb)
returns text
language plpgsql
immutable
set search_path to 'public'
as $$
declare
  c_weights constant text[] := array['personalRelevance', 'engagementQuality', 'contentQuality', 'freshness',
    'creatorAffinity', 'localRelevance', 'discovery', 'newContentBoost', 'conversationValue'];
  c_pools constant text[] := array['new', 'highlyRelevant', 'trending', 'local', 'emergingCreators', 'resurfaced',
    'evergreen', 'discovery', 'medMarket'];
  v_key text;
  v_val jsonb;
  v_num numeric;
  v_total numeric := 0;
  v_on integer := 0;
begin
  if p_weights is null or jsonb_typeof(p_weights) <> 'object' then return 'Weights are missing.'; end if;
  for v_key in select jsonb_object_keys(p_weights) loop
    if not v_key = any (c_weights) then return format('"%s" is not a ranking signal the feed uses.', v_key); end if;
  end loop;
  foreach v_key in array c_weights loop
    v_val := p_weights -> v_key;
    if v_val is null or jsonb_typeof(v_val) <> 'number' then return format('Weight %s is missing.', v_key); end if;
    v_num := v_val::text::numeric;
    if v_num < 0 or v_num > 100 then return format('Weight %s must be from 0 to 100.', v_key); end if;
    if v_num * 10 <> trunc(v_num * 10) then return format('Weight %s may have at most one decimal place.', v_key); end if;
    v_total := v_total + v_num;
  end loop;
  if v_total < 1 then return 'At least one weight must be above zero.'; end if;

  if p_diversity is null or jsonb_typeof(p_diversity) <> 'object' then return 'Diversity limits are missing.'; end if;
  for v_key in select jsonb_object_keys(p_diversity) loop
    if v_key not in ('maxPerAuthor', 'maxPerType') then return format('"%s" is not a diversity limit the feed uses.', v_key); end if;
  end loop;
  foreach v_key in array array['maxPerAuthor', 'maxPerType'] loop
    v_val := p_diversity -> v_key;
    if v_val is null or jsonb_typeof(v_val) <> 'number' then return format('%s is missing.', v_key); end if;
    v_num := v_val::text::numeric;
    if v_num <> trunc(v_num) or v_num < 1 or v_num > (case v_key when 'maxPerAuthor' then 20 else 50 end) then
      return format('%s is out of range.', v_key);
    end if;
  end loop;

  if p_pools is null or jsonb_typeof(p_pools) <> 'object' then return 'Candidate pools are missing.'; end if;
  for v_key in select jsonb_object_keys(p_pools) loop
    if not v_key = any (c_pools) then return format('"%s" is not a candidate pool the feed uses.', v_key); end if;
  end loop;
  foreach v_key in array c_pools loop
    v_val := p_pools -> v_key;
    if v_val is null or jsonb_typeof(v_val) <> 'object' then return format('Pool %s is missing.', v_key); end if;
    if exists (select 1 from jsonb_object_keys(v_val) k where k not in ('enabled', 'priority', 'limitCount')) then
      return format('Pool %s has settings the feed does not use.', v_key);
    end if;
    if jsonb_typeof(v_val -> 'enabled') is distinct from 'boolean' then return format('Pool %s: choose on or off.', v_key); end if;
    if jsonb_typeof(v_val -> 'priority') is distinct from 'number'
       or (v_val ->> 'priority')::numeric <> trunc((v_val ->> 'priority')::numeric)
       or (v_val ->> 'priority')::numeric not between 1 and 1000 then
      return format('Pool %s: priority must be a whole number from 1 to 1000.', v_key);
    end if;
    if jsonb_typeof(v_val -> 'limitCount') is distinct from 'number'
       or (v_val ->> 'limitCount')::numeric <> trunc((v_val ->> 'limitCount')::numeric)
       or (v_val ->> 'limitCount')::numeric not between 0 and 100 then
      return format('Pool %s: the limit must be a whole number from 0 to 100.', v_key);
    end if;
    if (v_val ->> 'enabled')::boolean and (v_val ->> 'limitCount')::numeric > 0 then v_on := v_on + 1; end if;
  end loop;
  if v_on = 0 then return 'Keep at least one pool on with a limit above zero.'; end if;

  return null;
end;
$$;

-- ── C. Version history ─────────────────────────────────────────────────────

create table if not exists public.feed_ranking_config_versions (
  id bigserial primary key,
  weights jsonb not null,
  diversity jsonb not null,
  pools jsonb not null,
  previous jsonb,
  saved_by uuid references public.admin_users (id) on delete set null,
  reason text not null check (char_length(reason) between 1 and 500),
  restored_from bigint references public.feed_ranking_config_versions (id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.feed_ranking_config_versions enable row level security;

-- ── D. Save and restore ────────────────────────────────────────────────────

-- Internal: write a validated configuration, record the version and the audit row. Called only by the two functions
-- below, after the permission, lock and staleness checks. Not executable by any API role.
create or replace function public.feed_ranking_write(p_admin_id uuid, p_weights jsonb, p_diversity jsonb, p_pools jsonb,
                                                     p_reason text, p_restored_from bigint, p_action text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_previous jsonb;
  v_version public.feed_ranking_config_versions%rowtype;
begin
  select jsonb_build_object(
           'weights', (select value from public.feed_ranking_config where key = 'weights'),
           'diversity', (select value from public.feed_ranking_config where key = 'diversity'),
           'pools', (select coalesce(jsonb_object_agg(pool, jsonb_build_object('enabled', enabled, 'priority', priority,
                                                                               'limitCount', limit_count)), '{}'::jsonb)
                       from public.candidate_generation_pools))
    into v_previous;

  insert into public.feed_ranking_config (key, label, description, value, updated_at)
  values ('weights', 'Ranking weights', 'Weights of the For You ranking signals (feedEngine.js).', p_weights, now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  insert into public.feed_ranking_config (key, label, description, value, updated_at)
  values ('diversity', 'Diversity limits', 'Per-author and per-type caps on one For You page.', p_diversity, now())
  on conflict (key) do update set value = excluded.value, updated_at = now();

  insert into public.candidate_generation_pools (pool, label, enabled, priority, limit_count, updated_at)
  select e.key, e.key, (e.value ->> 'enabled')::boolean, (e.value ->> 'priority')::integer,
         (e.value ->> 'limitCount')::integer, now()
    from jsonb_each(p_pools) e
  on conflict (pool) do update set enabled = excluded.enabled, priority = excluded.priority,
                                   limit_count = excluded.limit_count, updated_at = now();

  insert into public.feed_ranking_config_versions (weights, diversity, pools, previous, saved_by, reason, restored_from)
  values (p_weights, p_diversity, p_pools, v_previous, p_admin_id, p_reason, p_restored_from)
  returning * into v_version;

  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (p_admin_id, p_action, 'feed_ranking_config', v_version.id::text, v_previous,
          jsonb_build_object('weights', p_weights, 'diversity', p_diversity, 'pools', p_pools, 'reason', p_reason,
                             'restored_from', p_restored_from));

  return jsonb_build_object('version_id', v_version.id, 'created_at', v_version.created_at);
end;
$$;

create or replace function public.feed_ranking_guard(p_admin_id uuid, p_expected_version bigint)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_latest bigint;
begin
  if not public.admin_has_permission(p_admin_id, 'feed_ranking') then
    raise exception 'Your admin role does not allow changing the feed ranking.' using errcode = '42501';
  end if;
  -- One save at a time; the lock ends with the transaction.
  perform pg_advisory_xact_lock(hashtext('carefind.feed_ranking'));
  select max(id) into v_latest from public.feed_ranking_config_versions;
  if v_latest is distinct from p_expected_version then
    raise exception 'The feed ranking was changed since you opened it. Reload it before saving.' using errcode = 'P0001';
  end if;
end;
$$;

create or replace function public.admin_save_feed_ranking(p_admin_id uuid, p_weights jsonb, p_diversity jsonb,
                                                          p_pools jsonb, p_expected_version bigint, p_reason text,
                                                          p_baseline jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_problem text;
  v_baseline_id bigint;
begin
  perform public.feed_ranking_guard(p_admin_id, p_expected_version);
  if char_length(v_reason) < 5 or char_length(v_reason) > 500 then
    raise exception 'Say why you are changing the ranking (5 to 500 characters).' using errcode = '22023';
  end if;
  v_problem := public.feed_ranking_config_problem(p_weights, p_diversity, p_pools);
  if v_problem is not null then raise exception '%', v_problem using errcode = '22023'; end if;

  -- First save from the console: record what was in effect before it, so it can be restored.
  if p_expected_version is null then
    if p_baseline is null then
      raise exception 'The configuration in effect before the first save is required.' using errcode = '22023';
    end if;
    v_problem := public.feed_ranking_config_problem(p_baseline -> 'weights', p_baseline -> 'diversity', p_baseline -> 'pools');
    if v_problem is not null then raise exception 'Previous configuration: %', v_problem using errcode = '22023'; end if;
    insert into public.feed_ranking_config_versions (weights, diversity, pools, previous, saved_by, reason)
    values (p_baseline -> 'weights', p_baseline -> 'diversity', p_baseline -> 'pools', null, null,
            'Configuration in effect before the first save from the admin console')
    returning id into v_baseline_id;
  end if;

  return public.feed_ranking_write(p_admin_id, p_weights, p_diversity, p_pools, v_reason, null, 'feed_ranking.save')
         || jsonb_build_object('baseline_version_id', v_baseline_id);
end;
$$;

create or replace function public.admin_restore_feed_ranking(p_admin_id uuid, p_version_id bigint,
                                                             p_expected_version bigint, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_version public.feed_ranking_config_versions%rowtype;
  v_problem text;
begin
  perform public.feed_ranking_guard(p_admin_id, p_expected_version);
  if char_length(v_reason) < 5 or char_length(v_reason) > 500 then
    raise exception 'Say why you are restoring this version (5 to 500 characters).' using errcode = '22023';
  end if;
  select * into v_version from public.feed_ranking_config_versions where id = p_version_id;
  if not found then raise exception 'That version could not be found.' using errcode = 'P0002'; end if;
  if v_version.id = p_expected_version then
    raise exception 'That version is already the current configuration.' using errcode = 'P0001';
  end if;
  v_problem := public.feed_ranking_config_problem(v_version.weights, v_version.diversity, v_version.pools);
  if v_problem is not null then raise exception 'That version can no longer be applied: %', v_problem using errcode = '22023'; end if;
  return public.feed_ranking_write(p_admin_id, v_version.weights, v_version.diversity, v_version.pools, v_reason,
                                   v_version.id, 'feed_ranking.restore');
end;
$$;

-- ── E. Experiments ─────────────────────────────────────────────────────────

create or replace function public.admin_set_distribution_experiment(p_admin_id uuid, p_key text, p_enabled boolean,
                                                                    p_rollout_pct integer,
                                                                    p_expected_updated_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_before public.content_distribution_experiments%rowtype;
  v_after public.content_distribution_experiments%rowtype;
begin
  if not public.admin_has_permission(p_admin_id, 'feed_ranking') then
    raise exception 'Your admin role does not allow changing feed experiments.' using errcode = '42501';
  end if;
  if p_enabled is null or p_rollout_pct is null or p_rollout_pct < 0 or p_rollout_pct > 100 then
    raise exception 'The rollout must be a whole number from 0 to 100.' using errcode = '22023';
  end if;
  select * into v_before from public.content_distribution_experiments where key = p_key for update;
  if not found then raise exception 'That experiment could not be found.' using errcode = 'P0002'; end if;
  if v_before.updated_at is distinct from p_expected_updated_at then
    raise exception 'This experiment was changed since you opened it. Reload it before saving.' using errcode = 'P0001';
  end if;

  update public.content_distribution_experiments
     set enabled = p_enabled, rollout_pct = p_rollout_pct, updated_at = now()
   where key = p_key
  returning * into v_after;

  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (p_admin_id, 'distribution_experiment.update', 'content_distribution_experiments', p_key,
          jsonb_build_object('enabled', v_before.enabled, 'rollout_pct', v_before.rollout_pct, 'updated_at', v_before.updated_at),
          jsonb_build_object('enabled', v_after.enabled, 'rollout_pct', v_after.rollout_pct, 'updated_at', v_after.updated_at));

  return to_jsonb(v_after);
end;
$$;

create or replace function public.admin_distribution_experiment_stats(p_admin_id uuid, p_key text)
returns table (variant text, event_type text, event_count bigint, distinct_users bigint)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if not public.admin_has_permission(p_admin_id, 'feed_ranking') then
    raise exception 'Your admin role does not allow viewing feed experiments.' using errcode = '42501';
  end if;
  return query
    select e.variant, e.event_type, count(*)::bigint, count(distinct e.user_id)::bigint
      from public.distribution_experiment_events e
     where e.experiment_key = p_key
     group by e.variant, e.event_type
     order by e.variant, e.event_type;
end;
$$;

-- ── F. Grants ──────────────────────────────────────────────────────────────

revoke all on table public.feed_ranking_config_versions from public, anon, authenticated;
grant all on table public.feed_ranking_config_versions to service_role;
revoke all on sequence public.feed_ranking_config_versions_id_seq from public, anon, authenticated;
grant usage, select on sequence public.feed_ranking_config_versions_id_seq to service_role;

revoke all on function public.admin_has_permission(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_has_permission(uuid, text) to service_role;
revoke all on function public.feed_ranking_config_problem(jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.feed_ranking_config_problem(jsonb, jsonb, jsonb) to service_role;
revoke all on function public.feed_ranking_write(uuid, jsonb, jsonb, jsonb, text, bigint, text) from public, anon, authenticated, service_role;
revoke all on function public.feed_ranking_guard(uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function public.admin_save_feed_ranking(uuid, jsonb, jsonb, jsonb, bigint, text, jsonb) from public, anon, authenticated;
grant execute on function public.admin_save_feed_ranking(uuid, jsonb, jsonb, jsonb, bigint, text, jsonb) to service_role;
revoke all on function public.admin_restore_feed_ranking(uuid, bigint, bigint, text) from public, anon, authenticated;
grant execute on function public.admin_restore_feed_ranking(uuid, bigint, bigint, text) to service_role;
revoke all on function public.admin_set_distribution_experiment(uuid, text, boolean, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.admin_set_distribution_experiment(uuid, text, boolean, integer, timestamptz) to service_role;
revoke all on function public.admin_distribution_experiment_stats(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_distribution_experiment_stats(uuid, text) to service_role;

-- The profiles.is_admin RPCs: kept for rollback, callable by nobody but the owner and service_role.
revoke all on function public.set_feed_ranking_config(text, jsonb) from public, anon, authenticated;
revoke all on function public.set_distribution_experiment(text, jsonb) from public, anon, authenticated;
revoke all on function public.distribution_experiment_stats(text) from public, anon, authenticated;

-- Reads stay public (the feed reads the config); event inserts stay (log_distribution_event is SECURITY INVOKER).
revoke insert, update, delete, truncate, references, trigger on public.feed_ranking_config from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.candidate_generation_pools from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.content_distribution_experiments from anon, authenticated;
revoke update, delete, truncate, references, trigger on public.distribution_experiment_events from anon, authenticated;

commit;
