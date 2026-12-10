// Feed ranking in /api/admin-auth: get_feed_ranking, save_feed_ranking, restore_feed_ranking,
// update_distribution_experiment, get_distribution_experiment_stats. Runs through the real requireAdmin() and
// authorisation layer; only Supabase is faked (./__tests__/adminAuthHarness.js). The database functions these call are
// tested on PGlite (src/test/feed/feedRankingAdmin.db.test.js).
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../_lib/emailService.js', () => ({ processBatch: vi.fn(async () => {}) }))
vi.mock('@supabase/supabase-js', async () => {
  const { harness } = await import('./__tests__/adminAuthHarness.js')
  return { createClient: () => harness.client }
})

import { harness, callAdmin, writesTo, tablesTouched, ADMIN_ID } from './__tests__/adminAuthHarness.js'
import handler from './admin-auth.js'
import { DEFAULT_POOLS, DEFAULT_RANKING_CONFIG } from '../../src/modules/social-feed/feedEngine.js'

const call = (action, body) => callAdmin(handler, action, body)
const clone = (v) => JSON.parse(JSON.stringify(v))
const engineConfig = () => clone({ weights: DEFAULT_RANKING_CONFIG.weights, diversity: DEFAULT_RANKING_CONFIG.diversity, pools: DEFAULT_POOLS })
const REASON = 'Tuning recency for launch week'
const STAMP = '2026-08-13T18:48:27.400729+00:00'

// The live rows (2026-12-08): legacy weight names, five legacy pools and one the engine knows.
function scriptLiveRows({ versions = { data: [{ id: 7, saved_by: ADMIN_ID, reason: 'Earlier change', restored_from: null, created_at: '2026-12-01T00:00:00Z' }], error: null } } = {}) {
  harness.tables.feed_ranking_config = { data: [
    { key: 'weights', value: { engagement: 40, recency: 20, affinity: 20, authority: 15, location: 10, medical: 10, interests: 10 }, updated_at: '2026-08-10T00:00:00Z' },
    { key: 'diversity', value: { maxPerType: 5, maxPerAuthor: 3 }, updated_at: '2026-08-11T00:00:00Z' },
  ], error: null }
  harness.tables.candidate_generation_pools = { data: [
    { pool: 'trending', label: 'Trending', enabled: true, priority: 10, limit_count: 25, updated_at: '2026-08-12T00:00:00Z' },
    { pool: 'following', label: 'Following', enabled: true, priority: 20, limit_count: 25, description: 'People you follow', updated_at: '2026-08-12T00:00:00Z' },
  ], error: null }
  harness.tables.content_distribution_experiments = { data: [
    { key: 'foryou_engine_v1', label: 'v1', enabled: true, rollout_pct: 10, variant: 'treatment', config: { weights: { recency: 25 } }, updated_at: STAMP },
  ], error: null }
  harness.tables.feed_ranking_config_versions = versions
  harness.tables.admin_users = { data: [{ id: ADMIN_ID, full_name: 'Boss', email: 'boss@example.com' }], error: null }
}

const rpcArgs = (name) => harness.rpcCalls.filter(([n]) => n === name).map(([, a]) => a)
const noWrites = () => {
  for (const t of ['feed_ranking_config', 'candidate_generation_pools', 'content_distribution_experiments', 'feed_ranking_config_versions', 'admin_audit_log']) {
    expect(writesTo(t), t).toEqual([])
  }
}
const pgError = (code, message = 'x') => ({ data: null, error: { code, message } })

beforeEach(() => harness.reset())

describe('who may use Feed ranking', () => {
  const actions = [
    ['get_feed_ranking', {}],
    ['save_feed_ranking', { config: engineConfig(), expectedVersion: 7, reason: REASON }],
    ['restore_feed_ranking', { versionId: 3, expectedVersion: 7, reason: REASON }],
    ['update_distribution_experiment', { key: 'foryou_engine_v1', enabled: false, rolloutPct: 0, expectedUpdatedAt: STAMP }],
    ['get_distribution_experiment_stats', { key: 'foryou_engine_v1' }],
  ]

  it.each(actions)('%s: a role with feed_ranking is allowed', async (action, body) => {
    harness.asRole({ feed_ranking: true })
    scriptLiveRows()
    harness.rpc = { admin_save_feed_ranking: { data: { version_id: 8 }, error: null }, admin_restore_feed_ranking: { data: { version_id: 8 }, error: null } }
    expect((await call(action, body)).statusCode).toBe(200)
  })

  it.each(actions.flatMap(([a, b]) => [
    [a, b, 'no sections', {}],
    [a, b, 'every other section', { posts: true, moderation: true, teams: true, overview: true, audit_log: true }],
    [a, b, 'feed_ranking as the string "true"', { feed_ranking: 'true' }],
  ]))('%s: a role with %#: %s is refused before anything is read', async (action, body, _l, perms) => {
    harness.asRole(perms)
    scriptLiveRows()
    const r = await call(action, body)
    expect(r.statusCode).toBe(403)
    expect(tablesTouched()).toEqual(['admin_users'])
    expect(harness.rpcCalls.map(([n]) => n)).toEqual(['get_admin_permissions'])
  })

  it('a failed permission lookup refuses (fails closed)', async () => {
    harness.asRole({ feed_ranking: true })
    harness.permsThrows = true
    const r = await call('save_feed_ranking', { config: engineConfig(), expectedVersion: 7, reason: REASON })
    expect(r.statusCode).toBe(500)
    expect(rpcArgs('admin_save_feed_ranking')).toEqual([])
  })

  it('a permission flag sent by the browser is ignored', async () => {
    harness.asRole({})
    const r = await call('save_feed_ranking', { config: engineConfig(), expectedVersion: 7, reason: REASON, permissions: { feed_ranking: true }, role: 'super_admin' })
    expect(r.statusCode).toBe(403)
  })
})

describe('get_feed_ranking', () => {
  it('returns what the engine runs with, the unused stored keys, the history and the experiments', async () => {
    scriptLiveRows()
    const r = await call('get_feed_ranking')
    expect(r.statusCode).toBe(200)
    const d = r.body.data
    expect(d.weights).toEqual(DEFAULT_RANKING_CONFIG.weights) // none of the stored names is read by the engine
    expect(d.pools.trending).toEqual({ enabled: true, priority: 10, limitCount: 25 })
    expect(d.pools.new).toEqual(DEFAULT_POOLS.new)
    expect(d.ignored.weights).toEqual(expect.arrayContaining(['engagement', 'recency', 'medical']))
    expect(d.ignored.pools).toEqual([{ pool: 'following', label: 'Following', description: 'People you follow' }])
    expect(d.currentVersion).toBe(7)
    expect(d.history[0].saved_by_name).toBe('Boss')
    expect(d.migrationPending).toBe(false)
    expect(d.experiments).toHaveLength(1)
    expect(d.lastChangedAt).toBe('2026-08-12T00:00:00Z')
    noWrites()
  })

  it('reports the migration as pending when the version table does not exist yet', async () => {
    scriptLiveRows({ versions: pgError('PGRST205', 'Could not find the table') })
    const d = (await call('get_feed_ranking')).body.data
    expect(d).toMatchObject({ migrationPending: true, historyUnavailable: false, currentVersion: null, history: [] })
  })

  it('marks the history unavailable (and so blocks saving) on any other history error', async () => {
    scriptLiveRows({ versions: pgError('57014', 'timeout') })
    const d = (await call('get_feed_ranking')).body.data
    expect(d).toMatchObject({ migrationPending: false, historyUnavailable: true })
  })

  it('surfaces an experiments read failure instead of showing none', async () => {
    scriptLiveRows()
    harness.tables.content_distribution_experiments = pgError('57014', 'timeout')
    const d = (await call('get_feed_ranking')).body.data
    expect(d).toMatchObject({ experiments: null, experimentsUnavailable: true })
  })

  it('fails with a generic message when the configuration cannot be read', async () => {
    scriptLiveRows()
    harness.tables.feed_ranking_config = pgError('42501', 'permission denied for table feed_ranking_config')
    const r = await call('get_feed_ranking')
    expect(r.statusCode).toBe(500)
    expect(JSON.stringify(r.body)).not.toMatch(/feed_ranking_config/)
  })
})

describe('save_feed_ranking', () => {
  it('sends the validated configuration, the admin from the session, the version and the reason', async () => {
    harness.rpc.admin_save_feed_ranking = { data: { version_id: 8, created_at: 'now' }, error: null }
    const cfg = engineConfig()
    cfg.weights.freshness = 30
    const r = await call('save_feed_ranking', { config: cfg, expectedVersion: 7, reason: `  ${REASON}  `, adminId: 'someone-else' })
    expect(r.statusCode).toBe(200)
    expect(r.body).toMatchObject({ success: true, data: { version_id: 8 } })
    expect(rpcArgs('admin_save_feed_ranking')).toEqual([{
      p_admin_id: ADMIN_ID, p_weights: cfg.weights, p_diversity: cfg.diversity, p_pools: cfg.pools,
      p_expected_version: 7, p_reason: REASON, p_baseline: null,
    }])
    noWrites() // the function writes; the handler does not touch the tables
  })

  it('before the first save, sends the configuration in effect now as the baseline', async () => {
    scriptLiveRows()
    harness.rpc.admin_save_feed_ranking = { data: { version_id: 2, baseline_version_id: 1 }, error: null }
    const r = await call('save_feed_ranking', { config: engineConfig(), expectedVersion: null, reason: REASON })
    expect(r.statusCode).toBe(200)
    const [args] = rpcArgs('admin_save_feed_ranking')
    expect(args.p_expected_version).toBeNull()
    expect(args.p_baseline.weights).toEqual(DEFAULT_RANKING_CONFIG.weights)
    expect(args.p_baseline.pools.trending).toEqual({ enabled: true, priority: 10, limitCount: 25 })
    expect(Object.keys(args.p_baseline.pools)).toEqual(Object.keys(DEFAULT_POOLS))
  })

  it.each([
    ['no expectedVersion', { config: engineConfig(), reason: REASON }],
    ['a text expectedVersion', { config: engineConfig(), expectedVersion: '7', reason: REASON }],
    ['a zero expectedVersion', { config: engineConfig(), expectedVersion: 0, reason: REASON }],
    ['no config', { expectedVersion: 7, reason: REASON }],
    ['a short reason', { config: engineConfig(), expectedVersion: 7, reason: 'ok' }],
    ['no reason', { config: engineConfig(), expectedVersion: 7 }],
    ['a reason over 500 characters', { config: engineConfig(), expectedVersion: 7, reason: 'x'.repeat(501) }],
  ])('refuses %s without calling the database', async (_l, body) => {
    const r = await call('save_feed_ranking', body)
    expect(r.statusCode).toBe(400)
    expect(rpcArgs('admin_save_feed_ranking')).toEqual([])
  })

  it.each([
    ['a legacy weight name', (c) => { c.weights.engagement = 40 }, 'weights.engagement'],
    ['a weight above 100', (c) => { c.weights.freshness = 101 }, 'weights.freshness'],
    ['a pool the engine does not have', (c) => { c.pools.following = { enabled: true, priority: 1, limitCount: 5 } }, 'pools.following'],
    ['a fractional diversity limit', (c) => { c.diversity.maxPerAuthor = 2.5 }, 'diversity.maxPerAuthor'],
    ['every pool off', (c) => { for (const k of Object.keys(c.pools)) c.pools[k].enabled = false }, 'pools'],
  ])('refuses %s with the field named', async (_l, mutate, field) => {
    const cfg = engineConfig()
    mutate(cfg)
    const r = await call('save_feed_ranking', { config: cfg, expectedVersion: 7, reason: REASON })
    expect(r.statusCode).toBe(400)
    expect(r.body.fields).toHaveProperty([field])
    expect(rpcArgs('admin_save_feed_ranking')).toEqual([])
  })

  it.each([
    ['42883', 503, 'migration_pending'],
    ['PGRST202', 503, 'migration_pending'],
    ['42501', 403, undefined],
  ])('maps database error %s to %s', async (code, status, errCode) => {
    harness.rpc.admin_save_feed_ranking = pgError(code, 'function public.admin_save_feed_ranking does not exist')
    const r = await call('save_feed_ranking', { config: engineConfig(), expectedVersion: 7, reason: REASON })
    expect(r.statusCode).toBe(status)
    expect(r.body.code).toBe(errCode)
    expect(r.body.error).not.toMatch(/admin_save_feed_ranking/)
  })

  it('reports a conflict when someone saved first', async () => {
    harness.rpc.admin_save_feed_ranking = pgError('P0001', 'The feed ranking was changed since you opened it. Reload it before saving.')
    const r = await call('save_feed_ranking', { config: engineConfig(), expectedVersion: 7, reason: REASON })
    expect(r.statusCode).toBe(409)
    expect(r.body).toEqual({ error: 'The feed ranking was changed since you opened it. Reload it before saving.', code: 'stale' })
  })

  it('never reports success when the database fails, and hides the raw error', async () => {
    harness.rpc.admin_save_feed_ranking = pgError('XX000', 'relation "feed_ranking_config" is corrupted')
    const r = await call('save_feed_ranking', { config: engineConfig(), expectedVersion: 7, reason: REASON })
    expect(r.statusCode).toBe(500)
    expect(r.body.success).toBeUndefined()
    expect(JSON.stringify(r.body)).not.toMatch(/feed_ranking_config|corrupted/)
  })
})

describe('restore_feed_ranking', () => {
  it('restores a version for the admin from the session', async () => {
    harness.rpc.admin_restore_feed_ranking = { data: { version_id: 9 }, error: null }
    const r = await call('restore_feed_ranking', { versionId: 3, expectedVersion: 8, reason: 'Rolling back the launch tuning' })
    expect(r.statusCode).toBe(200)
    expect(rpcArgs('admin_restore_feed_ranking')).toEqual([{ p_admin_id: ADMIN_ID, p_version_id: 3, p_expected_version: 8, p_reason: 'Rolling back the launch tuning' }])
  })

  it.each([
    ['no version', { expectedVersion: 8, reason: REASON }],
    ['a text version', { versionId: '3', expectedVersion: 8, reason: REASON }],
    ['no expected version', { versionId: 3, reason: REASON }],
    ['a short reason', { versionId: 3, expectedVersion: 8, reason: 'no' }],
  ])('refuses %s', async (_l, body) => {
    expect((await call('restore_feed_ranking', body)).statusCode).toBe(400)
    expect(rpcArgs('admin_restore_feed_ranking')).toEqual([])
  })

  it('maps an unknown version to 404 and a stale view to 409', async () => {
    harness.rpc.admin_restore_feed_ranking = pgError('P0002', 'That version could not be found.')
    expect((await call('restore_feed_ranking', { versionId: 3, expectedVersion: 8, reason: REASON })).statusCode).toBe(404)
    harness.rpc.admin_restore_feed_ranking = pgError('P0001', 'The feed ranking was changed since you opened it. Reload it before saving.')
    expect((await call('restore_feed_ranking', { versionId: 3, expectedVersion: 8, reason: REASON })).statusCode).toBe(409)
  })
})

describe('update_distribution_experiment', () => {
  it('changes the switch and the rollout only', async () => {
    harness.rpc.admin_set_distribution_experiment = { data: { key: 'foryou_engine_v1', enabled: true, rollout_pct: 25 }, error: null }
    const r = await call('update_distribution_experiment', { key: 'foryou_engine_v1', enabled: true, rolloutPct: 25, expectedUpdatedAt: STAMP })
    expect(r.statusCode).toBe(200)
    expect(rpcArgs('admin_set_distribution_experiment')).toEqual([{ p_admin_id: ADMIN_ID, p_key: 'foryou_engine_v1', p_enabled: true, p_rollout_pct: 25, p_expected_updated_at: STAMP }])
  })

  it('does not pass on anything but the switch and the rollout (a config in the body is ignored)', async () => {
    harness.rpc.admin_set_distribution_experiment = { data: {}, error: null }
    await call('update_distribution_experiment', { key: 'foryou_engine_v1', enabled: true, rolloutPct: 25, expectedUpdatedAt: STAMP, config: { weights: { freshness: 99 } }, variant: 'x' })
    expect(Object.keys(rpcArgs('admin_set_distribution_experiment')[0]).sort()).toEqual(['p_admin_id', 'p_enabled', 'p_expected_updated_at', 'p_key', 'p_rollout_pct'])
  })

  it.each([
    ['a fractional rollout', { rolloutPct: 12.5 }],
    ['a rollout above 100', { rolloutPct: 101 }],
    ['a negative rollout', { rolloutPct: -1 }],
    ['enabled as text', { enabled: 'true' }],
    ['a key with a filter character', { key: 'a,b' }],
    ['no expectedUpdatedAt', { expectedUpdatedAt: undefined }],
    ['an expectedUpdatedAt that is not a date', { expectedUpdatedAt: 'yesterday' }],
  ])('refuses %s', async (_l, over) => {
    const r = await call('update_distribution_experiment', { key: 'foryou_engine_v1', enabled: true, rolloutPct: 25, expectedUpdatedAt: STAMP, ...over })
    expect(r.statusCode).toBe(400)
    expect(rpcArgs('admin_set_distribution_experiment')).toEqual([])
  })

  it('maps an unknown experiment to 404 (nothing is created) and a stale view to 409', async () => {
    harness.rpc.admin_set_distribution_experiment = pgError('P0002', 'That experiment could not be found.')
    expect((await call('update_distribution_experiment', { key: 'made_up', enabled: true, rolloutPct: 5, expectedUpdatedAt: STAMP })).statusCode).toBe(404)
    harness.rpc.admin_set_distribution_experiment = pgError('P0001', 'This experiment was changed since you opened it. Reload it before saving.')
    expect((await call('update_distribution_experiment', { key: 'foryou_engine_v1', enabled: true, rolloutPct: 5, expectedUpdatedAt: STAMP })).statusCode).toBe(409)
  })
})

describe('get_distribution_experiment_stats', () => {
  it('returns the aggregate for the admin from the session', async () => {
    harness.rpc.admin_distribution_experiment_stats = { data: [{ variant: 'control', event_type: 'feed_view', event_count: 2, distinct_users: 1 }], error: null }
    const r = await call('get_distribution_experiment_stats', { key: 'foryou_engine_v1' })
    expect(r.statusCode).toBe(200)
    expect(r.body.data).toHaveLength(1)
    expect(rpcArgs('admin_distribution_experiment_stats')).toEqual([{ p_admin_id: ADMIN_ID, p_key: 'foryou_engine_v1' }])
  })

  it('surfaces a failure instead of returning empty stats', async () => {
    harness.rpc.admin_distribution_experiment_stats = pgError('57014', 'canceling statement due to statement timeout')
    const r = await call('get_distribution_experiment_stats', { key: 'foryou_engine_v1' })
    expect(r.statusCode).toBe(500)
    expect(r.body.data).toBeUndefined()
  })

  it('reports the pending migration', async () => {
    harness.rpc.admin_distribution_experiment_stats = pgError('PGRST202', 'Could not find the function')
    const r = await call('get_distribution_experiment_stats', { key: 'foryou_engine_v1' })
    expect(r.statusCode).toBe(503)
    expect(r.body.code).toBe('migration_pending')
  })
})
