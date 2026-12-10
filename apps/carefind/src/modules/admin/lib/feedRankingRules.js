// What the Feed ranking screen may change, described from the feed engine itself (social-feed/feedEngine.js), so the
// console can only offer settings the engine actually reads. Pure: the screen, the server (api/_handlers/admin-auth.js)
// and the tests import it; the database functions (supabase/migrations/carefind_20270310_feed_ranking_admin.sql) enforce the same ranges.
//
// Background (found 2026-12-08): the stored weights used the names engagement, recency, affinity, authority, location,
// medical and interests, which the engine never reads, and five of the six stored candidate pools have names the engine
// does not have. The old screen therefore edited values that changed nothing. The effective configuration is the
// engine's defaults with the stored values for the keys it knows laid over them — exactly what Feed.jsx computes — and
// that is what this module shows and saves.
import { DEFAULT_POOLS, DEFAULT_RANKING_CONFIG } from '../../social-feed/feedEngine.js'

export const WEIGHT_RANGE = Object.freeze({ min: 0, max: 100 })
export const DIVERSITY_RANGE = Object.freeze({ maxPerAuthor: { min: 1, max: 20 }, maxPerType: { min: 1, max: 50 } })
export const POOL_RANGE = Object.freeze({ priority: { min: 1, max: 1000 }, limitCount: { min: 0, max: 100 } })
export const REASON_RANGE = Object.freeze({ min: 5, max: 500 })

// Every weight multiplies a signal between 0 and 1, and the post's score is their sum. Labels and explanations describe
// what scorePosts() does with each one today.
export const WEIGHTS = Object.freeze([
  { key: 'personalRelevance', label: 'Personal relevance', help: 'How strongly the reader has engaged with similar posts. It currently uses the same engagement signal as Engagement quality, so the two add together.' },
  { key: 'engagementQuality', label: 'Engagement quality', help: 'Weighted reactions: likes count 1, comments and profile visits 3, saves 4, shares 5, follows 6, measured against the other posts in the batch.' },
  { key: 'contentQuality', label: 'Content quality (provider authority and medical relevance)', help: 'Verified professionals, medical businesses and richer formats score higher. Provider authority and medical relevance are one signal in the engine.' },
  { key: 'freshness', label: 'Recency', help: 'Full strength for a new post, falling to nothing after a week.' },
  { key: 'creatorAffinity', label: 'Affinity with the author', help: 'Whether the reader follows the author and has engaged with them before.' },
  { key: 'localRelevance', label: 'Location', help: 'The author or business shares a state or city with the reader (the country alone does not count).' },
  { key: 'discovery', label: 'Reader interests', help: 'Themes, post types and specialties the reader has engaged with before.' },
  { key: 'newContentBoost', label: 'New post boost', help: 'An extra lift for posts less than 24 hours old.' },
  { key: 'conversationValue', label: 'Conversation', help: 'Comment depth and replies: posts that start a discussion.' },
])

export const DIVERSITY = Object.freeze([
  { key: 'maxPerAuthor', label: 'Maximum posts per author', help: 'In one For You page, no author (or business they post as) appears more often than this.' },
  { key: 'maxPerType', label: 'Maximum posts per content type', help: 'In one For You page, no post type (article, video, question…) appears more often than this.' },
])

// What each candidate pool contributes, from classifyIntoPoolsAIFull() in feedEngine.js. The For You page is built pool by
// pool in priority order (lowest number first), each pool adding at most `limitCount` posts it has not already added;
// within a pool, posts are ordered by the weighted score.
export const POOLS = Object.freeze([
  { key: 'new', label: 'New posts', help: 'Published in the last 24 hours.' },
  { key: 'highlyRelevant', label: 'Highly relevant', help: 'Strongly matching the themes, post types and specialties the reader engages with.' },
  { key: 'trending', label: 'Trending', help: 'Engagement at least 60% of the most engaged post being ranked.' },
  { key: 'local', label: 'Local', help: 'The author or business shares a state or city with the reader.' },
  { key: 'emergingCreators', label: 'Emerging creators', help: 'Verified professionals, not yet top tier, in the reader\'s region.' },
  { key: 'resurfaced', label: 'Resurfaced', help: 'Engaged posts the feed has marked to bring back.' },
  { key: 'evergreen', label: 'Evergreen', help: 'Older than a week and still engaged. Also catches every post that fits no other pool: turning it off or setting its limit to 0 drops those posts from For You.' },
  { key: 'discovery', label: 'Discovery', help: 'Some match with the reader\'s interests but little engagement yet.' },
  { key: 'medMarket', label: 'MED Market and local business', help: 'Posted as a pharmacy or hospital.' },
])

export const WEIGHT_KEYS = Object.freeze(WEIGHTS.map((w) => w.key))
export const POOL_KEYS = Object.freeze(POOLS.map((p) => p.key))
export const DIVERSITY_KEYS = Object.freeze(DIVERSITY.map((d) => d.key))

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isNum = (v) => typeof v === 'number' && Number.isFinite(v)
const isInt = (v) => Number.isInteger(v)
const inRange = (v, { min, max }) => v >= min && v <= max

// The configuration the feed runs with, from the stored rows: { weights, diversity, pools, ignored }. `ignored` lists
// stored keys the engine does not read, so the screen can say so instead of hiding them.
export function effectiveConfig({ configRows = [], poolRows = [] } = {}) {
  const byKey = Object.fromEntries((configRows || []).map((r) => [r.key, r.value]))
  const storedWeights = isObject(byKey.weights) ? byKey.weights : {}
  const storedDiversity = isObject(byKey.diversity) ? byKey.diversity : {}
  const weights = { ...DEFAULT_RANKING_CONFIG.weights }
  for (const k of WEIGHT_KEYS) if (isNum(storedWeights[k])) weights[k] = storedWeights[k]
  const diversity = { ...DEFAULT_RANKING_CONFIG.diversity }
  for (const k of DIVERSITY_KEYS) if (isNum(storedDiversity[k])) diversity[k] = storedDiversity[k]
  const pools = Object.fromEntries(POOL_KEYS.map((k) => [k, { ...DEFAULT_POOLS[k] }]))
  for (const row of poolRows || []) {
    if (POOL_KEYS.includes(row.pool)) pools[row.pool] = { enabled: row.enabled !== false, priority: row.priority, limitCount: row.limit_count }
  }
  return {
    weights,
    diversity,
    pools,
    ignored: {
      weights: Object.keys(storedWeights).filter((k) => !WEIGHT_KEYS.includes(k)),
      diversity: Object.keys(storedDiversity).filter((k) => !DIVERSITY_KEYS.includes(k)),
      pools: (poolRows || []).filter((r) => !POOL_KEYS.includes(r.pool)).map((r) => ({ pool: r.pool, label: r.label || r.pool, description: r.description || '' })),
    },
  }
}

// validateRankingConfig({ weights, diversity, pools }) -> { ok: true, value } | { ok: false, errors: { field: message } }
// Every key must be present and known; nothing else is accepted.
export function validateRankingConfig(input) {
  const errors = {}
  if (!isObject(input)) return { ok: false, errors: { form: 'Send the full ranking configuration.' } }
  const { weights, diversity, pools } = input
  const value = { weights: {}, diversity: {}, pools: {} }

  if (!isObject(weights)) errors.weights = 'Weights are missing.'
  else {
    for (const k of Object.keys(weights)) if (!WEIGHT_KEYS.includes(k)) errors[`weights.${k}`] = `"${k}" is not a ranking signal the feed uses.`
    let total = 0
    for (const k of WEIGHT_KEYS) {
      const v = weights[k]
      if (!isNum(v) || !inRange(v, WEIGHT_RANGE)) errors[`weights.${k}`] = `Enter a number from ${WEIGHT_RANGE.min} to ${WEIGHT_RANGE.max}.`
      else if (Math.round(v * 10) !== v * 10) errors[`weights.${k}`] = 'Use at most one decimal place.'
      else { value.weights[k] = v; total += v }
    }
    if (!Object.keys(errors).some((e) => e.startsWith('weights')) && total < 1) errors.weights = 'At least one weight must be above zero, or every post would score the same.'
  }

  if (!isObject(diversity)) errors.diversity = 'Diversity limits are missing.'
  else {
    for (const k of Object.keys(diversity)) if (!DIVERSITY_KEYS.includes(k)) errors[`diversity.${k}`] = `"${k}" is not a diversity limit the feed uses.`
    for (const k of DIVERSITY_KEYS) {
      const v = diversity[k]
      const range = DIVERSITY_RANGE[k]
      if (!isInt(v) || !inRange(v, range)) errors[`diversity.${k}`] = `Enter a whole number from ${range.min} to ${range.max}.`
      else value.diversity[k] = v
    }
  }

  if (!isObject(pools)) errors.pools = 'Candidate pools are missing.'
  else {
    for (const k of Object.keys(pools)) if (!POOL_KEYS.includes(k)) errors[`pools.${k}`] = `"${k}" is not a candidate pool the feed uses.`
    let enabled = 0
    for (const k of POOL_KEYS) {
      const p = pools[k]
      if (!isObject(p) || typeof p.enabled !== 'boolean') { errors[`pools.${k}`] = 'Choose whether this pool is on.'; continue }
      if (Object.keys(p).some((f) => !['enabled', 'priority', 'limitCount'].includes(f))) { errors[`pools.${k}`] = 'This pool has settings the feed does not use.'; continue }
      if (!isInt(p.priority) || !inRange(p.priority, POOL_RANGE.priority)) { errors[`pools.${k}.priority`] = `Priority must be a whole number from ${POOL_RANGE.priority.min} to ${POOL_RANGE.priority.max}.`; continue }
      if (!isInt(p.limitCount) || !inRange(p.limitCount, POOL_RANGE.limitCount)) { errors[`pools.${k}.limitCount`] = `The limit must be a whole number from ${POOL_RANGE.limitCount.min} to ${POOL_RANGE.limitCount.max}.`; continue }
      value.pools[k] = { enabled: p.enabled, priority: p.priority, limitCount: p.limitCount }
      if (p.enabled && p.limitCount > 0) enabled += 1
    }
    if (!Object.keys(errors).some((e) => e.startsWith('pools')) && enabled === 0) errors.pools = 'Keep at least one pool on with a limit above zero, or the For You feed would be empty.'
  }

  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value }
}

// Which settings differ between two configurations, as readable labels, for the save confirmation and unsaved markers.
export function changedSettings(saved, draft) {
  const out = []
  if (!saved || !draft) return out
  for (const w of WEIGHTS) if (saved.weights?.[w.key] !== draft.weights?.[w.key]) out.push({ path: `weights.${w.key}`, label: w.label, from: saved.weights?.[w.key], to: draft.weights?.[w.key] })
  for (const d of DIVERSITY) if (saved.diversity?.[d.key] !== draft.diversity?.[d.key]) out.push({ path: `diversity.${d.key}`, label: d.label, from: saved.diversity?.[d.key], to: draft.diversity?.[d.key] })
  for (const p of POOLS) {
    const a = saved.pools?.[p.key] || {}
    const b = draft.pools?.[p.key] || {}
    if (a.enabled !== b.enabled) out.push({ path: `pools.${p.key}.enabled`, label: `${p.label} pool`, from: a.enabled ? 'on' : 'off', to: b.enabled ? 'on' : 'off' })
    if (a.priority !== b.priority) out.push({ path: `pools.${p.key}.priority`, label: `${p.label} priority`, from: a.priority, to: b.priority })
    if (a.limitCount !== b.limitCount) out.push({ path: `pools.${p.key}.limitCount`, label: `${p.label} limit`, from: a.limitCount, to: b.limitCount })
  }
  return out
}

// Experiments: the kill switch and rollout only. Unknown experiments cannot be created from the console.
export function validateExperimentUpdate(input) {
  if (!isObject(input)) return { ok: false, error: 'Send the experiment settings.' }
  const extra = Object.keys(input).filter((k) => !['enabled', 'rolloutPct'].includes(k))
  if (extra.length) return { ok: false, error: `These settings cannot be changed here: ${extra.slice(0, 5).join(', ')}.` }
  if (typeof input.enabled !== 'boolean') return { ok: false, error: 'Choose whether the experiment is on.' }
  if (!isInt(input.rolloutPct) || input.rolloutPct < 0 || input.rolloutPct > 100) return { ok: false, error: 'The rollout must be a whole number from 0 to 100.' }
  return { ok: true, value: { enabled: input.enabled, rolloutPct: input.rolloutPct } }
}

// live / scheduled / ended / off, from the switch, the rollout and the optional window. Mirrors resolveExperiment()'s
// "active" rule (social-feed/distributionExperiments.js).
export function experimentStatus(e, now = Date.now()) {
  if (!e?.enabled) return { key: 'off', label: 'Off' }
  if (!(Number(e.rollout_pct) > 0)) return { key: 'off', label: 'On at 0% (no readers)' }
  if (e.start_at && new Date(e.start_at).getTime() > now) return { key: 'scheduled', label: `Scheduled from ${new Date(e.start_at).toLocaleString()}` }
  if (e.end_at && new Date(e.end_at).getTime() < now) return { key: 'ended', label: `Ended ${new Date(e.end_at).toLocaleString()}` }
  return { key: 'live', label: `Live for ${Number(e.rollout_pct)}% of readers` }
}

// The overrides an experiment's treatment applies, split into those the engine reads and those it ignores.
export function experimentOverrides(config) {
  const c = isObject(config) ? config : {}
  const used = []
  const ignored = []
  for (const [k, v] of Object.entries(isObject(c.weights) ? c.weights : {})) (WEIGHT_KEYS.includes(k) ? used : ignored).push({ path: `weights.${k}`, value: v })
  for (const [k, v] of Object.entries(isObject(c.diversity) ? c.diversity : {})) (DIVERSITY_KEYS.includes(k) ? used : ignored).push({ path: `diversity.${k}`, value: v })
  for (const [k, v] of Object.entries(isObject(c.pools) ? c.pools : {})) (POOL_KEYS.includes(k) ? used : ignored).push({ path: `pools.${k}`, value: v })
  return { used, ignored }
}
