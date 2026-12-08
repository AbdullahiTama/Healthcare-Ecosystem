// @vitest-environment node
// carefind_20270310_feed_ranking_admin on PGlite (CODE_AUDIT A99). The feed tables, their constraints, RLS policies and
// grants, the three profiles.is_admin RPCs and the stored rows are the live state read 2026-12-08 (RPC bodies verbatim).
// admin_users / admin_role_permissions / admin_audit_log carry the live shapes. The migration file runs unchanged.
// Each check runs as anon, a signed-in member or the service role inside a rolled-back transaction unless `keep` is set.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DEFAULT_POOLS, DEFAULT_RANKING_CONFIG } from '../../modules/social-feed/feedEngine.js'
import { effectiveConfig, validateRankingConfig } from '../../modules/admin/lib/feedRankingRules.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATION = readFileSync(fileURLToPath(new URL('../../../../../supabase/migrations/carefind_20270310_feed_ranking_admin.sql', import.meta.url)), 'utf8')

const MEMBER = '10000000-0000-4000-8000-000000000001'      // profiles.is_admin = true, not a CareFind admin
const SUPER = '40000000-0000-4000-8000-000000000004'       // admin_users, super_admin
const STAFF_NONE = '50000000-0000-4000-8000-000000000005'  // role without feed_ranking
const STAFF_FEED = '51000000-0000-4000-8000-000000000005'  // role with feed_ranking: true
const STAFF_TEXT = '52000000-0000-4000-8000-000000000005'  // role with feed_ranking: "true" (not a grant)
const RETIRED = '60000000-0000-4000-8000-000000000006'     // super_admin, inactive
const EXP_UPDATED = '2026-08-13T18:48:27.400729+00:00'

const LIVE_WEIGHTS = { medical: 10, recency: 20, affinity: 20, location: 10, authority: 15, interests: 10, engagement: 40 }
const LIVE_POOLS = [['trending', 10, 25], ['following', 20, 25], ['interests', 30, 25], ['similar_providers', 40, 20], ['nearby', 50, 20], ['fresh', 60, 15]]

// The configuration the console sends: every engine key, nothing else.
const clone = (v) => JSON.parse(JSON.stringify(v))
const engineConfig = (patch = {}) => ({
  weights: { ...DEFAULT_RANKING_CONFIG.weights, ...(patch.weights || {}) },
  diversity: { ...DEFAULT_RANKING_CONFIG.diversity, ...(patch.diversity || {}) },
  pools: { ...clone(DEFAULT_POOLS), ...(patch.pools || {}) },
})
const baseline = () => {
  const e = effectiveConfig({
    configRows: [{ key: 'weights', value: LIVE_WEIGHTS }, { key: 'diversity', value: { maxPerType: 5, maxPerAuthor: 3 } }],
    poolRows: LIVE_POOLS.map(([pool, priority, limit_count]) => ({ pool, enabled: true, priority, limit_count })),
  })
  return { weights: e.weights, diversity: e.diversity, pools: e.pools }
}

let db
async function as(who, sql, params = [], { keep = false } = {}) {
  await db.exec('begin')
  try {
    if (who === 'anon') {
      await db.exec('set local role anon')
    } else if (who === 'service') {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ role: 'service_role' })])
      await db.exec('set local role service_role')
    } else if (who !== 'owner') {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: who, role: 'authenticated' })])
      await db.exec('set local role authenticated')
    }
    let rows
    for (const stmt of [].concat(sql)) rows = (await db.query(stmt, params)).rows
    await db.exec(keep ? 'commit' : 'rollback')
    return { rows }
  } catch (e) {
    await db.exec('rollback')
    return { error: e.message, code: e.code }
  }
}
const save = (admin, config, expected, reason = 'Tuning recency for launch week', base = null, opts) =>
  as('service', 'select admin_save_feed_ranking($1, $2::jsonb, $3::jsonb, $4::jsonb, $5, $6, $7::jsonb) as r',
    [admin, JSON.stringify(config.weights), JSON.stringify(config.diversity), JSON.stringify(config.pools), expected, reason,
      base ? JSON.stringify(base) : null], opts)
const restore = (admin, version, expected, reason = 'Rolling back the launch tuning', opts) =>
  as('service', 'select admin_restore_feed_ranking($1, $2, $3, $4) as r', [admin, version, expected, reason], opts)
const setExperiment = (admin, key, enabled, pct, updatedAt, opts) =>
  as('service', 'select admin_set_distribution_experiment($1, $2, $3, $4, $5::timestamptz) as r', [admin, key, enabled, pct, updatedAt], opts)
const owner = async (sql, params) => (await db.query(sql, params)).rows
const stored = async () => {
  const cfg = Object.fromEntries((await owner('select key, value from feed_ranking_config')).map((r) => [r.key, r.value]))
  const pools = Object.fromEntries((await owner('select pool, enabled, priority, limit_count from candidate_generation_pools order by pool'))
    .map((r) => [r.pool, { enabled: r.enabled, priority: r.priority, limitCount: r.limit_count }]))
  return { weights: cfg.weights, diversity: cfg.diversity, pools }
}
const latestVersion = async () => (await owner('select max(id)::int v from feed_ranking_config_versions'))[0].v
// Version ids come from a sequence, which refused saves above also advance: tests read them, never assume them.
const ids = {}

const OLD_RPCS = `
  CREATE OR REPLACE FUNCTION public.set_feed_ranking_config(p_key text, p_value jsonb)
   RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
  AS $function$
  declare
    v_is_admin boolean;
  begin
    select is_admin into v_is_admin from public.profiles where id = auth.uid();
    if v_is_admin is distinct from true then
      raise exception 'not_authorized';
    end if;
    update public.feed_ranking_config
       set value = p_value, updated_at = now()
     where key = p_key;
    if not found then
      insert into public.feed_ranking_config (key, value, updated_at)
      values (p_key, p_value, now());
    end if;
  end;
  $function$;

  CREATE OR REPLACE FUNCTION public.set_distribution_experiment(p_key text, p_updates jsonb)
   RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
  AS $function$
  declare
    v_is_admin boolean;
  begin
    select is_admin into v_is_admin from public.profiles where id = auth.uid();
    if v_is_admin is distinct from true then
      raise exception 'not_authorized';
    end if;
    update public.content_distribution_experiments
       set enabled      = coalesce((p_updates->>'enabled')::boolean, enabled),
           rollout_pct  = coalesce((p_updates->>'rollout_pct')::numeric, rollout_pct),
           variant      = coalesce(p_updates->>'variant', variant),
           config       = coalesce(p_updates->'config', config),
           label        = coalesce(p_updates->>'label', label),
           description  = coalesce(p_updates->>'description', description),
           start_at     = coalesce((p_updates->>'start_at')::timestamptz, start_at),
           end_at       = coalesce((p_updates->>'end_at')::timestamptz, end_at),
           updated_at   = now()
     where key = p_key;
    if not found then
      insert into public.content_distribution_experiments (key, label, enabled, rollout_pct, variant, config)
      values (p_key, coalesce(p_updates->>'label', p_key), false, 0, 'treatment', coalesce(p_updates->'config', '{}'::jsonb));
    end if;
  end;
  $function$;

  CREATE OR REPLACE FUNCTION public.distribution_experiment_stats(p_experiment_key text)
   RETURNS TABLE(variant text, event_type text, event_count bigint, distinct_users bigint)
   LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
  AS $function$
  declare
    v_is_admin boolean;
  begin
    select is_admin into v_is_admin from public.profiles where id = auth.uid();
    if v_is_admin is distinct from true then
      raise exception 'not_authorized';
    end if;
    return query
      select e.variant, e.event_type, count(*)::bigint, count(distinct e.user_id)::bigint
        from public.distribution_experiment_events e
       where e.experiment_key = p_experiment_key
       group by e.variant, e.event_type
       order by e.variant, e.event_type;
  end;
  $function$;
`

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;

    create table profiles (id uuid primary key, full_name text, is_admin boolean default false);
    create table posts (id uuid primary key);
    create table admin_users (id uuid primary key, auth_user_id uuid, email text, full_name text, role text, is_active boolean default true, role_id uuid);
    create table admin_role_permissions (role_id uuid primary key, permissions jsonb);
    create table admin_audit_log (id bigserial primary key, actor_admin_id uuid, action text not null, target_table text not null,
      target_id text, before jsonb, after jsonb, ip text, ua text, created_at timestamptz not null default now());
    grant all on admin_audit_log, admin_users, admin_role_permissions to service_role;
    grant usage on sequence admin_audit_log_id_seq to service_role;

    create table feed_ranking_config (id uuid primary key default gen_random_uuid(), key text not null unique, label text, description text,
      value jsonb not null, updated_at timestamptz not null default now());
    create table candidate_generation_pools (id uuid primary key default gen_random_uuid(), pool text not null unique, label text,
      enabled boolean not null default true, priority integer not null default 100, limit_count integer not null default 25, description text,
      updated_at timestamptz not null default now());
    create table content_distribution_experiments (key text primary key, label text, description text, enabled boolean not null default false,
      rollout_pct numeric not null default 0 check (rollout_pct >= 0 and rollout_pct <= 100), variant text not null default 'treatment',
      config jsonb not null default '{}'::jsonb, start_at timestamptz, end_at timestamptz, updated_at timestamptz not null default now());
    create table distribution_experiment_events (id uuid primary key default gen_random_uuid(),
      experiment_key text not null references content_distribution_experiments (key) on delete cascade, variant text not null,
      user_id uuid references profiles (id) on delete set null,
      event_type text not null check (event_type = any (array['feed_view', 'engage', 'report'])),
      post_id uuid references posts (id) on delete cascade, created_at timestamptz not null default now());

    alter table feed_ranking_config enable row level security;
    alter table candidate_generation_pools enable row level security;
    alter table content_distribution_experiments enable row level security;
    alter table distribution_experiment_events enable row level security;
    create policy "feed_ranking_config readable by everyone" on feed_ranking_config for select using (true);
    create policy "candidate_generation_pools readable by everyone" on candidate_generation_pools for select using (true);
    create policy "content_distribution_experiments readable by everyone" on content_distribution_experiments for select using (true);
    create policy "distribution_experiment_events insertable by self or anon" on distribution_experiment_events for insert
      with check (user_id is null or user_id = (select auth.uid()));
    grant all on feed_ranking_config, candidate_generation_pools, content_distribution_experiments, distribution_experiment_events
      to anon, authenticated, service_role;
    ${OLD_RPCS}

    insert into profiles (id, full_name, is_admin) values ('${MEMBER}', 'Member with the old flag', true);
    insert into admin_role_permissions values
      ('90000000-0000-4000-8000-000000000009', '{"posts": true, "news": true}'),
      ('91000000-0000-4000-8000-000000000009', '{"feed_ranking": true}'),
      ('92000000-0000-4000-8000-000000000009', '{"feed_ranking": "true"}');
    insert into admin_users (id, role, is_active, role_id) values
      ('${SUPER}', 'super_admin', true, null),
      ('${STAFF_NONE}', 'staff', true, '90000000-0000-4000-8000-000000000009'),
      ('${STAFF_FEED}', 'staff', true, '91000000-0000-4000-8000-000000000009'),
      ('${STAFF_TEXT}', 'staff', true, '92000000-0000-4000-8000-000000000009'),
      ('${RETIRED}', 'super_admin', false, null);
    insert into feed_ranking_config (key, value) values ('weights', '${JSON.stringify(LIVE_WEIGHTS)}'), ('diversity', '{"maxPerType":5,"maxPerAuthor":3}');
    insert into candidate_generation_pools (pool, enabled, priority, limit_count) values
      ${LIVE_POOLS.map(([p, pr, l]) => `('${p}', true, ${pr}, ${l})`).join(', ')};
    insert into content_distribution_experiments (key, label, enabled, rollout_pct, variant, config, updated_at) values
      ('foryou_engine_v1', 'For You engine v1', true, 10, 'treatment',
       '{"weights":{"recency":25,"engagement":35},"diversity":{"maxPerAuthor":4}}', '${EXP_UPDATED}');
    insert into distribution_experiment_events (experiment_key, variant, user_id, event_type) values
      ('foryou_engine_v1', 'control', '${MEMBER}', 'feed_view'), ('foryou_engine_v1', 'control', null, 'feed_view'),
      ('foryou_engine_v1', 'treatment', '${MEMBER}', 'engage');
  `)
})

describe('before the migration (the live state)', () => {
  it('a member with profiles.is_admin, who is not a CareFind admin, can write any key and value', async () => {
    const r = await as(MEMBER, "select set_feed_ranking_config('anything', '{\"x\": 1}'::jsonb)")
    expect(r.error).toBeUndefined()
  })

  it('the old experiment RPC creates an experiment for an unknown key', async () => {
    const r = await as(MEMBER, ["select set_distribution_experiment('made_up', '{\"config\": {\"weights\": {\"x\": 99}}}'::jsonb)",
      "select count(*)::int n from content_distribution_experiments where key = 'made_up'"])
    expect(r.rows[0].n).toBe(1)
  })

  it('a signed-in member holds TRUNCATE on the config, which RLS does not stop', async () => {
    const r = await as(MEMBER, 'truncate feed_ranking_config')
    expect(r.error).toBeUndefined()
  })
})

describe('after the migration', () => {
  beforeAll(async () => {
    await db.exec(MIGRATION)
    // Fires only for the atomicity check below: an audit failure must undo the whole save.
    await db.exec(`
      create function fail_marked_audit() returns trigger language plpgsql as $$
      begin if new.after ->> 'reason' = 'FAIL AUDIT ROW' then raise exception 'audit write failed'; end if; return new; end $$;
      create trigger fail_marked_audit before insert on admin_audit_log for each row execute function fail_marked_audit();
    `)
  })

  describe('old RPCs and stray grants', () => {
    it('the profiles.is_admin RPCs can no longer be called by members', async () => {
      for (const sql of [
        "select set_feed_ranking_config('weights', '{}'::jsonb)",
        "select set_distribution_experiment('foryou_engine_v1', '{\"rollout_pct\": 100}'::jsonb)",
        "select * from distribution_experiment_stats('foryou_engine_v1')",
      ]) {
        const r = await as(MEMBER, sql)
        expect(r.error, sql).toMatch(/permission denied/)
      }
    })

    it('members and visitors can still read the configuration the feed uses', async () => {
      for (const who of ['anon', MEMBER]) {
        const r = await as(who, 'select (select count(*) from feed_ranking_config)::int a, (select count(*) from candidate_generation_pools)::int b, (select count(*) from content_distribution_experiments)::int c')
        expect(r.rows[0]).toEqual({ a: 2, b: 6, c: 1 })
      }
    })

    it('members cannot insert, update, delete or truncate the configuration', async () => {
      for (const sql of [
        "insert into feed_ranking_config (key, value) values ('x', '{}')",
        "update candidate_generation_pools set enabled = false",
        "delete from content_distribution_experiments",
        'truncate feed_ranking_config',
        'truncate distribution_experiment_events',
      ]) {
        const r = await as(MEMBER, sql)
        expect(r.error, sql).toMatch(/permission denied/)
      }
    })

    it('a member can still log their own experiment event (log_distribution_event is SECURITY INVOKER)', async () => {
      const r = await as(MEMBER, `insert into distribution_experiment_events (experiment_key, variant, user_id, event_type) values ('foryou_engine_v1', 'control', '${MEMBER}', 'feed_view')`)
      expect(r.error).toBeUndefined()
    })

    it('members cannot call the new functions or read the version history', async () => {
      const cfg = engineConfig()
      for (const sql of [
        `select admin_save_feed_ranking('${SUPER}', '${JSON.stringify(cfg.weights)}', '${JSON.stringify(cfg.diversity)}', '${JSON.stringify(cfg.pools)}', null, 'a reason', null)`,
        `select admin_restore_feed_ranking('${SUPER}', 1, null, 'a reason')`,
        `select admin_set_distribution_experiment('${SUPER}', 'foryou_engine_v1', false, 0, now())`,
        `select * from admin_distribution_experiment_stats('${SUPER}', 'foryou_engine_v1')`,
        `select admin_has_permission('${SUPER}', 'feed_ranking')`,
        'select * from feed_ranking_config_versions',
      ]) {
        for (const who of ['anon', MEMBER]) {
          const r = await as(who, sql)
          expect(r.error, `${who}: ${sql}`).toMatch(/permission denied/)
        }
      }
    })

    it('the service role cannot call the internal write or guard directly', async () => {
      const r1 = await as('service', `select feed_ranking_write('${SUPER}', '{}', '{}', '{}', 'x', null, 'x')`)
      const r2 = await as('service', `select feed_ranking_guard('${SUPER}', null)`)
      expect(r1.error).toMatch(/permission denied/)
      expect(r2.error).toMatch(/permission denied/)
    })
  })

  describe('admin_has_permission', () => {
    it.each([
      [SUPER, true], [STAFF_FEED, true], [STAFF_NONE, false], [STAFF_TEXT, false], [RETIRED, false],
      ['00000000-0000-4000-8000-000000000000', false], [null, false],
    ])('%s -> %s', async (admin, expected) => {
      const r = await as('service', 'select admin_has_permission($1, $2) ok', [admin, 'feed_ranking'])
      expect(r.rows[0].ok).toBe(expected)
    })
  })

  describe('validation (database and console agree)', () => {
    const problem = async (cfg) => (await as('service', 'select feed_ranking_config_problem($1::jsonb, $2::jsonb, $3::jsonb) p',
      [JSON.stringify(cfg.weights), JSON.stringify(cfg.diversity), JSON.stringify(cfg.pools)])).rows[0].p

    it('accepts the engine defaults and the effective live configuration', async () => {
      for (const cfg of [engineConfig(), baseline()]) {
        expect(await problem(cfg)).toBeNull()
        expect(validateRankingConfig(cfg).ok).toBe(true)
      }
    })

    const bad = {
      'an unknown weight key': (c) => { c.weights.engagement = 40 },
      'a missing weight': (c) => { delete c.weights.freshness },
      'a weight above 100': (c) => { c.weights.freshness = 101 },
      'a negative weight': (c) => { c.weights.freshness = -1 },
      'two decimal places': (c) => { c.weights.freshness = 10.25 },
      'a weight given as text': (c) => { c.weights.freshness = '10' },
      'all weights zero': (c) => { for (const k of Object.keys(c.weights)) c.weights[k] = 0 },
      'maxPerAuthor 0': (c) => { c.diversity.maxPerAuthor = 0 },
      'maxPerType 2.5': (c) => { c.diversity.maxPerType = 2.5 },
      'an unknown diversity key': (c) => { c.diversity.maxPerTopic = 2 },
      'an unknown pool': (c) => { c.pools.following = { enabled: true, priority: 1, limitCount: 5 } },
      'a missing pool': (c) => { delete c.pools.medMarket },
      'a pool with an extra setting': (c) => { c.pools.new.label = 'x' },
      'a pool limit above 100': (c) => { c.pools.new.limitCount = 101 },
      'a pool priority of 0': (c) => { c.pools.new.priority = 0 },
      'enabled as text': (c) => { c.pools.new.enabled = 'true' },
      'every pool off': (c) => { for (const k of Object.keys(c.pools)) c.pools[k].enabled = false },
      'every pool limit zero': (c) => { for (const k of Object.keys(c.pools)) c.pools[k].limitCount = 0 },
    }
    it.each(Object.keys(bad))('refuses %s', async (name) => {
      const cfg = clone(engineConfig())
      bad[name](cfg)
      expect(await problem(cfg)).toEqual(expect.any(String))
      expect(validateRankingConfig(cfg).ok).toBe(false)
    })
  })

  describe('saving', () => {
    it('refuses an admin without feed_ranking, a string "true", an inactive admin and an unknown id', async () => {
      for (const admin of [STAFF_NONE, STAFF_TEXT, RETIRED, '00000000-0000-4000-8000-000000000000']) {
        const r = await save(admin, engineConfig(), null, 'Tuning for the launch', baseline())
        expect(r.code, admin).toBe('42501')
      }
      expect(await latestVersion()).toBeNull()
    })

    it('the first save needs the configuration in effect before it', async () => {
      const r = await save(SUPER, engineConfig(), null)
      expect(r.code).toBe('22023')
    })

    it('refuses a short reason and an invalid configuration without writing anything', async () => {
      const before = await stored()
      expect((await save(SUPER, engineConfig(), null, 'x', baseline(), { keep: true })).code).toBe('22023')
      const bad = engineConfig({ weights: { freshness: 500 } })
      expect((await save(SUPER, bad, null, 'A real reason', baseline(), { keep: true })).code).toBe('22023')
      expect(await stored()).toEqual(before)
      expect(await latestVersion()).toBeNull()
    })

    it('is all or nothing: a failed audit row undoes the config writes', async () => {
      const before = await stored()
      const r = await save(SUPER, engineConfig({ weights: { freshness: 40 } }), null, 'FAIL AUDIT ROW', baseline(), { keep: true })
      expect(r.error).toMatch(/audit write failed/)
      expect(await stored()).toEqual(before)
      expect(await latestVersion()).toBeNull()
    })

    it('saves weights, diversity and the nine pools together, records the baseline and audits', async () => {
      const next = engineConfig({ weights: { freshness: 30 }, diversity: { maxPerAuthor: 2 }, pools: { discovery: { enabled: false, priority: 80, limitCount: 8 } } })
      const r = await save(STAFF_FEED, next, null, 'Tuning recency for launch week', baseline(), { keep: true })
      expect(r.error).toBeUndefined()
      ids.baseline = r.rows[0].r.baseline_version_id
      ids.first = r.rows[0].r.version_id
      expect(ids.first).toBeGreaterThan(ids.baseline)
      expect(await latestVersion()).toBe(ids.first)

      const now = await stored()
      expect(now.weights).toEqual(next.weights) // legacy keys replaced
      expect(now.diversity).toEqual(next.diversity)
      for (const k of Object.keys(DEFAULT_POOLS)) expect(now.pools[k]).toEqual(next.pools[k])
      expect(now.pools.following).toEqual({ enabled: true, priority: 20, limitCount: 25 }) // legacy rows untouched

      const versions = await owner('select id::int, saved_by, reason, weights, previous from feed_ranking_config_versions order by id')
      expect(versions.map((v) => [v.id, v.saved_by, v.reason])).toEqual([
        [ids.baseline, null, 'Configuration in effect before the first save from the admin console'],
        [ids.first, STAFF_FEED, 'Tuning recency for launch week'],
      ])
      expect(versions[0].weights).toEqual(baseline().weights)
      expect(versions[1].previous.weights).toEqual(LIVE_WEIGHTS)

      const audit = await owner("select actor_admin_id, action, target_id, before, after from admin_audit_log where action like 'feed_ranking.%'")
      expect(audit).toHaveLength(1)
      expect(audit[0]).toMatchObject({ actor_admin_id: STAFF_FEED, action: 'feed_ranking.save', target_id: String(ids.first) })
      expect(audit[0].before.weights).toEqual(LIVE_WEIGHTS)
      expect(audit[0].after).toMatchObject({ weights: next.weights, reason: 'Tuning recency for launch week' })
    })

    it('refuses a save based on an older version (someone saved first)', async () => {
      const before = await stored()
      expect((await save(SUPER, engineConfig(), null, 'Another tuning', baseline())).code).toBe('P0001')
      expect((await save(SUPER, engineConfig(), ids.baseline, 'Another tuning')).code).toBe('P0001')
      expect(await stored()).toEqual(before)
    })

    it('a later save needs no baseline', async () => {
      const r = await save(SUPER, engineConfig({ weights: { discovery: 12.5 } }), ids.first, 'Boosting discovery a little', null, { keep: true })
      expect(r.rows[0].r).toMatchObject({ baseline_version_id: null })
      ids.second = r.rows[0].r.version_id
      expect(ids.second).toBeGreaterThan(ids.first)
      expect((await stored()).weights.discovery).toBe(12.5)
    })
  })

  describe('restoring', () => {
    it('restores the configuration that was in effect before the console, as a new version', async () => {
      const r = await restore(SUPER, ids.baseline, ids.second, 'Rolling back to the original ranking', { keep: true })
      expect(r.error).toBeUndefined()
      ids.restored = r.rows[0].r.version_id
      expect(await latestVersion()).toBe(ids.restored)
      const now = await stored()
      expect(now.weights).toEqual(baseline().weights)
      expect(now.pools.trending).toEqual({ enabled: true, priority: 10, limitCount: 25 })
      const v = (await owner('select restored_from::int, saved_by from feed_ranking_config_versions where id = $1', [ids.restored]))[0]
      expect(v).toEqual({ restored_from: ids.baseline, saved_by: SUPER })
      const audit = await owner("select action, after from admin_audit_log where action = 'feed_ranking.restore'")
      expect(audit).toHaveLength(1)
      expect(audit[0].after.restored_from).toBe(ids.baseline)
    })

    it('refuses the current version, an unknown version, a stale view and a missing permission', async () => {
      const { restored, first, second } = ids
      expect((await restore(SUPER, restored, restored)).code).toBe('P0001')
      expect((await restore(SUPER, 999999, restored)).code).toBe('P0002')
      expect((await restore(SUPER, first, second)).code).toBe('P0001')
      expect((await restore(STAFF_NONE, first, restored)).code).toBe('42501')
      expect((await restore(SUPER, first, restored, 'no')).code).toBe('22023')
    })
  })

  describe('experiments', () => {
    it('changes the switch and rollout of an existing experiment and audits it', async () => {
      const r = await setExperiment(STAFF_FEED, 'foryou_engine_v1', true, 25, EXP_UPDATED, { keep: true })
      expect(r.error).toBeUndefined()
      expect(r.rows[0].r).toMatchObject({ enabled: true, rollout_pct: 25, variant: 'treatment' })
      const row = (await owner("select config from content_distribution_experiments where key = 'foryou_engine_v1'"))[0]
      expect(row.config).toEqual({ weights: { recency: 25, engagement: 35 }, diversity: { maxPerAuthor: 4 } }) // untouched
      const audit = await owner("select actor_admin_id, before, after from admin_audit_log where action = 'distribution_experiment.update'")
      expect(audit).toHaveLength(1)
      expect(audit[0]).toMatchObject({ actor_admin_id: STAFF_FEED, before: { enabled: true, rollout_pct: 10 }, after: { enabled: true, rollout_pct: 25 } })
    })

    it('refuses a stale view, an unknown key (nothing is created), a bad rollout and a missing permission', async () => {
      expect((await setExperiment(SUPER, 'foryou_engine_v1', false, 0, EXP_UPDATED)).code).toBe('P0001')
      const current = (await owner("select updated_at from content_distribution_experiments where key = 'foryou_engine_v1'"))[0].updated_at
      expect((await setExperiment(SUPER, 'made_up', true, 50, current)).code).toBe('P0002')
      expect((await owner("select count(*)::int n from content_distribution_experiments where key = 'made_up'"))[0].n).toBe(0)
      expect((await setExperiment(SUPER, 'foryou_engine_v1', true, 101, current)).code).toBe('22023')
      expect((await setExperiment(SUPER, 'foryou_engine_v1', true, -1, current)).code).toBe('22023')
      expect((await setExperiment(STAFF_NONE, 'foryou_engine_v1', false, 0, current)).code).toBe('42501')
    })

    it('reports stats for an admin with feed_ranking and refuses one without', async () => {
      const ok = await as('service', 'select variant, event_type, event_count::int, distinct_users::int from admin_distribution_experiment_stats($1, $2)', [SUPER, 'foryou_engine_v1'])
      expect(ok.rows).toEqual([
        { variant: 'control', event_type: 'feed_view', event_count: 2, distinct_users: 1 },
        { variant: 'treatment', event_type: 'engage', event_count: 1, distinct_users: 1 },
      ])
      const no = await as('service', 'select * from admin_distribution_experiment_stats($1, $2)', [STAFF_NONE, 'foryou_engine_v1'])
      expect(no.code).toBe('42501')
    })
  })
})
