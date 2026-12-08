import { describe, it, expect } from 'vitest'
import {
  WEIGHTS, POOLS, DIVERSITY, WEIGHT_KEYS, POOL_KEYS,
  effectiveConfig, validateRankingConfig, changedSettings, validateExperimentUpdate, experimentStatus, experimentOverrides,
} from './feedRankingRules.js'
import { DEFAULT_POOLS, DEFAULT_RANKING_CONFIG, rankForYou } from '../../social-feed/feedEngine.js'
import { applyExperimentConfig } from '../../social-feed/distributionExperiments.js'

const clone = (v) => JSON.parse(JSON.stringify(v))
const engineConfig = () => clone({ weights: DEFAULT_RANKING_CONFIG.weights, diversity: DEFAULT_RANKING_CONFIG.diversity, pools: DEFAULT_POOLS })
const LIVE_WEIGHTS = { medical: 10, recency: 20, affinity: 20, location: 10, authority: 15, interests: 10, engagement: 40 }

describe('the console offers exactly what the engine reads', () => {
  it('one control per engine weight, diversity limit and pool, in the engine\'s own names', () => {
    expect(WEIGHTS.map((w) => w.key).sort()).toEqual(Object.keys(DEFAULT_RANKING_CONFIG.weights).sort())
    expect(DIVERSITY.map((d) => d.key).sort()).toEqual(Object.keys(DEFAULT_RANKING_CONFIG.diversity).sort())
    expect(POOLS.map((p) => p.key).sort()).toEqual(Object.keys(DEFAULT_POOLS).sort())
    for (const item of [...WEIGHTS, ...DIVERSITY, ...POOLS]) {
      expect(item.label, item.key).toBeTruthy()
      expect(item.help, item.key).toBeTruthy()
    }
  })
})

describe('effectiveConfig', () => {
  it('is the engine defaults with the stored engine keys over them (what Feed.jsx runs)', () => {
    const e = effectiveConfig({
      configRows: [{ key: 'weights', value: { ...LIVE_WEIGHTS, freshness: 30 } }, { key: 'diversity', value: { maxPerAuthor: 4 } }],
      poolRows: [{ pool: 'trending', enabled: true, priority: 10, limit_count: 25 }, { pool: 'new', enabled: false, priority: 10, limit_count: 20 }],
    })
    expect(e.weights).toEqual({ ...DEFAULT_RANKING_CONFIG.weights, freshness: 30 })
    expect(e.diversity).toEqual({ maxPerAuthor: 4, maxPerType: 5 })
    expect(e.pools.trending).toEqual({ enabled: true, priority: 10, limitCount: 25 })
    expect(e.pools.new.enabled).toBe(false)
    expect(e.pools.local).toEqual(DEFAULT_POOLS.local)
  })

  it('lists the stored keys the engine ignores instead of hiding them', () => {
    const e = effectiveConfig({
      configRows: [{ key: 'weights', value: LIVE_WEIGHTS }],
      poolRows: [{ pool: 'following', label: 'Following', enabled: true, priority: 20, limit_count: 25 }],
    })
    expect(e.weights).toEqual(DEFAULT_RANKING_CONFIG.weights)
    expect(e.ignored.weights.sort()).toEqual(Object.keys(LIVE_WEIGHTS).sort())
    expect(e.ignored.pools).toEqual([{ pool: 'following', label: 'Following', description: '' }])
    expect(e.pools.following).toBeUndefined()
  })

  it('ignores stored values that are not numbers', () => {
    const e = effectiveConfig({ configRows: [{ key: 'weights', value: { freshness: '90' } }, { key: 'diversity', value: null }] })
    expect(e.weights.freshness).toBe(DEFAULT_RANKING_CONFIG.weights.freshness)
    expect(e.diversity).toEqual(DEFAULT_RANKING_CONFIG.diversity)
  })

  it('copes with no rows at all', () => {
    const e = effectiveConfig()
    expect(e.weights).toEqual(DEFAULT_RANKING_CONFIG.weights)
    expect(Object.keys(e.pools)).toEqual(POOL_KEYS)
  })
})

describe('validateRankingConfig', () => {
  it('accepts the engine defaults and returns only known keys', () => {
    const r = validateRankingConfig(engineConfig())
    expect(r.ok).toBe(true)
    expect(Object.keys(r.value.weights)).toEqual(WEIGHT_KEYS)
  })

  it('accepts the boundaries', () => {
    const c = engineConfig()
    c.weights.freshness = 100
    c.weights.discovery = 0
    c.weights.newContentBoost = 0.5
    c.diversity = { maxPerAuthor: 20, maxPerType: 1 }
    c.pools.new = { enabled: true, priority: 1, limitCount: 100 }
    expect(validateRankingConfig(c).ok).toBe(true)
  })

  it.each([
    [null, 'form'],
    [{ weights: null, diversity: {}, pools: {} }, 'weights'],
  ])('refuses a malformed body %#', (input, field) => {
    expect(validateRankingConfig(input).errors).toHaveProperty([field])
  })

  it('names each bad field', () => {
    const c = engineConfig()
    c.weights.freshness = NaN
    c.weights.engagement = 10
    c.diversity.maxPerType = 51
    c.pools.local.priority = 1.5
    const r = validateRankingConfig(c)
    expect(Object.keys(r.errors).sort()).toEqual(['diversity.maxPerType', 'pools.local.priority', 'weights.engagement', 'weights.freshness'])
  })

  it('refuses a configuration that would rank every post the same or empty the feed', () => {
    const zero = engineConfig()
    for (const k of WEIGHT_KEYS) zero.weights[k] = 0
    expect(validateRankingConfig(zero).errors).toHaveProperty(['weights'])
    const empty = engineConfig()
    for (const k of POOL_KEYS) empty.pools[k].limitCount = 0
    expect(validateRankingConfig(empty).errors).toHaveProperty(['pools'])
  })
})

describe('changedSettings', () => {
  it('lists what differs, in words', () => {
    const a = engineConfig()
    const b = engineConfig()
    b.weights.freshness = 40
    b.pools.discovery.enabled = false
    b.diversity.maxPerAuthor = 2
    expect(changedSettings(a, b)).toEqual([
      { path: 'weights.freshness', label: 'Recency', from: 10, to: 40 },
      { path: 'diversity.maxPerAuthor', label: 'Maximum posts per author', from: 3, to: 2 },
      { path: 'pools.discovery.enabled', label: 'Discovery pool', from: 'on', to: 'off' },
    ])
    expect(changedSettings(a, clone(a))).toEqual([])
  })
})

describe('experiments', () => {
  it('validateExperimentUpdate accepts only the switch and a whole-number rollout', () => {
    expect(validateExperimentUpdate({ enabled: true, rolloutPct: 25 })).toEqual({ ok: true, value: { enabled: true, rolloutPct: 25 } })
    expect(validateExperimentUpdate({ enabled: true, rolloutPct: 25, config: {} }).ok).toBe(false)
    expect(validateExperimentUpdate({ enabled: 1, rolloutPct: 25 }).ok).toBe(false)
    expect(validateExperimentUpdate({ enabled: true, rolloutPct: 100.5 }).ok).toBe(false)
    expect(validateExperimentUpdate(null).ok).toBe(false)
  })

  it('experimentStatus follows the feed\'s own "active" rule', () => {
    const now = Date.parse('2026-12-08T12:00:00Z')
    expect(experimentStatus({ enabled: false, rollout_pct: 50 }, now).key).toBe('off')
    expect(experimentStatus({ enabled: true, rollout_pct: 0 }, now).key).toBe('off')
    expect(experimentStatus({ enabled: true, rollout_pct: 10 }, now)).toEqual({ key: 'live', label: 'Live for 10% of readers' })
    expect(experimentStatus({ enabled: true, rollout_pct: 10, start_at: '2026-12-09T00:00:00Z' }, now).key).toBe('scheduled')
    expect(experimentStatus({ enabled: true, rollout_pct: 10, end_at: '2026-12-01T00:00:00Z' }, now).key).toBe('ended')
  })

  it('experimentOverrides separates overrides the engine reads from those it ignores (the live experiment)', () => {
    const o = experimentOverrides({ weights: { recency: 25, engagement: 35 }, diversity: { maxPerAuthor: 4 } })
    expect(o.used).toEqual([{ path: 'diversity.maxPerAuthor', value: 4 }])
    expect(o.ignored.map((x) => x.path)).toEqual(['weights.recency', 'weights.engagement'])
  })
})

// The ranking itself is unchanged by this work; these tests pin down that each setting the console saves is one the
// For You pipeline actually reads, and that the stored legacy names are not.
describe('what a saved setting does to the For You feed', () => {
  const now = Date.now()
  const H = 3600000
  const post = (over) => ({ id: 'p', user_id: 'u', content: 'x', created_at: new Date(now - H).toISOString(), post_type: 'text', theme: 't', view_count: 0, repost_count: 0, ...over })
  const ctx = (over = {}) => ({
    lCounts: {}, cCounts: {}, sCounts: {}, saveCounts: {}, giftStats: {}, follows: new Set(), viewerReactionIds: new Set(),
    viewerCommentIds: new Set(), viewerSaveIds: new Set(), profiles: {}, businesses: {}, interest: null, viewerRegion: [], now, ...over,
  })
  const only = (key, value = 100) => Object.fromEntries(WEIGHT_KEYS.map((k) => [k, k === key ? value : 0]))
  const ids = (list) => list.map((p) => p.id)

  // Two trending posts (both in the same pool, so only the score orders them): one older and more engaged, one newer.
  const pair = () => ({
    posts: [post({ id: 'older', user_id: 'a', created_at: new Date(now - 6 * 24 * H).toISOString() }), post({ id: 'newer', user_id: 'b', created_at: new Date(now - 30 * H).toISOString() })],
    context: ctx({ lCounts: { older: 20, newer: 15 } }),
  })

  it('Recency (freshness) puts the newer post first; Engagement quality puts the more engaged one first', () => {
    expect(ids(rankForYou({ ...pair(), weights: only('freshness') }))).toEqual(['newer', 'older'])
    expect(ids(rankForYou({ ...pair(), weights: only('engagementQuality') }))).toEqual(['older', 'newer'])
  })

  it('the stored legacy names (engagement, recency, …) change nothing', () => {
    const base = rankForYou({ ...pair(), weights: only('engagementQuality') })
    const legacy = rankForYou({ ...pair(), weights: { ...only('engagementQuality'), ...LIVE_WEIGHTS, recency: 1000 } })
    expect(ids(legacy)).toEqual(ids(base))
  })

  it('turning a pool off removes the posts only it supplied', () => {
    const posts = [post({ id: 'n1', user_id: 'a' }), post({ id: 'n2', user_id: 'b' })] // new, no engagement: pool "new" only
    expect(ids(rankForYou({ posts, context: ctx() }))).toHaveLength(2)
    const pools = { ...clone(DEFAULT_POOLS), new: { enabled: false, priority: 10, limitCount: 20 } }
    expect(rankForYou({ posts, context: ctx(), pools })).toEqual([])
  })

  it('a pool limit caps what that pool adds', () => {
    const posts = [post({ id: 'n1', user_id: 'a' }), post({ id: 'n2', user_id: 'b' }), post({ id: 'n3', user_id: 'c' })]
    const pools = { ...clone(DEFAULT_POOLS), new: { enabled: true, priority: 10, limitCount: 1 } }
    expect(rankForYou({ posts, context: ctx(), pools })).toHaveLength(1)
  })

  it('evergreen also carries posts that fit no other pool (as its help text says)', () => {
    const posts = [post({ id: 'quiet', created_at: new Date(now - 3 * 24 * H).toISOString() })] // 3 days, no engagement
    expect(ids(rankForYou({ posts, context: ctx() }))).toEqual(['quiet'])
    const pools = { ...clone(DEFAULT_POOLS), evergreen: { enabled: false, priority: 70, limitCount: 10 } }
    expect(rankForYou({ posts, context: ctx(), pools })).toEqual([])
  })

  it('maximum posts per author caps one author', () => {
    const posts = Array.from({ length: 6 }, (_, i) => post({ id: `s${i}`, user_id: 'same' }))
    expect(rankForYou({ posts, context: ctx(), diversity: { maxPerAuthor: 2, maxPerType: 50 } })).toHaveLength(2)
  })

  it('an experiment applies only the overrides the engine reads (the live experiment changes maxPerAuthor only)', () => {
    const base = engineConfig()
    const merged = applyExperimentConfig({ base, experiment: { treatment: true, config: { weights: { recency: 25, engagement: 35 }, diversity: { maxPerAuthor: 4 } } } })
    const posts = Array.from({ length: 6 }, (_, i) => post({ id: `s${i}`, user_id: 'same' }))
    expect(ids(rankForYou({ posts, context: ctx(), ...merged }))).toHaveLength(4)
    expect(ids(rankForYou({ ...pair(), ...merged }))).toEqual(ids(rankForYou({ ...pair(), ...base })))
  })
})
