// Engagement rules for News stories that the screens share: the state a bar starts from, the optimistic step shown
// while the database answers, the share channels, comment threading and which errors may be shown to readers.
// The database is the authority (carefind_20270305_news_engagement.sql); nothing here decides what is allowed.

import { formatCount } from '../social-feed/postSelectors'

export { formatCount }

// The toggles a reader can set on a story, with the flag and the count each one moves.
export const TOGGLES = {
  like: { flag: 'liked', count: 'like_count' },
  bookmark: { flag: 'bookmarked', count: null },
  repost: { flag: 'reposted', count: 'repost_count' },
}

const COUNTS = ['like_count', 'comment_count', 'share_count', 'repost_count', 'view_count', 'gift_count']

const toCount = (n) => {
  const v = Number(n)
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0
}

// The bar's starting state: the counts the story was loaded with and, when known, the reader's own flags.
export function engagementFromArticle(article, mine) {
  const state = {}
  for (const k of COUNTS) state[k] = toCount(article?.[k])
  state.liked = !!mine?.liked
  state.bookmarked = !!mine?.bookmarked
  state.reposted = !!mine?.reposted
  return state
}

// Merges an answer from the database (news_engage, news_engagement, record_news_*): only known keys, counts never
// negative. Anything the answer does not carry keeps its current value.
export function mergeEngagement(state, answer) {
  if (!answer || typeof answer !== 'object') return state
  const next = { ...state }
  for (const k of COUNTS) if (answer[k] !== undefined && answer[k] !== null) next[k] = toCount(answer[k])
  for (const f of ['liked', 'bookmarked', 'reposted']) if (typeof answer[f] === 'boolean') next[f] = answer[f]
  return next
}

// The counts and the flags an answer carries, each on its own, for updating a parent's copy of the story.
export function countsOf(answer) {
  const out = {}
  for (const k of COUNTS) if (answer && answer[k] !== undefined && answer[k] !== null) out[k] = toCount(answer[k])
  return out
}
export function flagsOf(answer) {
  const out = {}
  for (const f of ['liked', 'bookmarked', 'reposted']) if (answer && typeof answer[f] === 'boolean') out[f] = answer[f]
  return out
}

// What the reader sees the moment they tap, before the database answers.
export function optimisticToggle(state, action, on) {
  const t = TOGGLES[action]
  if (!t || state[t.flag] === on) return state
  const next = { ...state, [t.flag]: on }
  if (t.count) next[t.count] = Math.max(0, state[t.count] + (on ? 1 : -1))
  return next
}

// Messages the database writes for readers (sign in, throttles, story not published, comment rules) are shown as
// they are. Anything else (a network failure, a permission error, a function missing before a migration) gets the
// caller's plain fallback, never a raw database message.
const READER_CODES = new Set(['P0001', 'P0002', '22023'])
export function engagementErrorMessage(err, fallback) {
  if (err && READER_CODES.has(err.code) && typeof err.message === 'string' && err.message.length <= 200) return err.message
  return fallback
}

// Share channels, as record_news_share names them. ShareSheet reports its own target keys.
export const SHARE_CHANNELS = ['native', 'copy', 'whatsapp', 'x', 'facebook', 'linkedin', 'telegram', 'email']
const TARGET_CHANNEL = { twitter: 'x' }

// The channel a finished share used, or null when nothing was shared (dismissed, failed). Only real outcomes count:
// the system share sheet completing, the link being copied, or a channel's share page being opened.
export function shareChannel(result, target) {
  if (result === 'copied') return 'copy'
  if (result !== 'shared') return null
  if (!target) return 'native'
  const channel = TARGET_CHANNEL[target] || target
  return SHARE_CHANNELS.includes(channel) ? channel : null
}

// "1 like", "12 likes", "1.5k likes".
export function countLabel(n, singular, plural) {
  return `${formatCount(n)} ${n === 1 ? singular : plural}`
}

// Comments as threads: top-level comments oldest first, each with its replies oldest first. Replies are one level
// deep (the database flattens a reply to a reply). A removed comment that still has replies stays as a placeholder;
// one with none left is dropped. A reply whose comment is not visible (a hidden thread) is not shown.
export function threadComments(rows) {
  const list = Array.isArray(rows) ? rows : []
  const byTime = (a, b) => new Date(a.created_at) - new Date(b.created_at)
  const tops = list.filter((c) => !c.parent_id).sort(byTime)
  const replies = new Map()
  for (const c of list) {
    if (!c.parent_id) continue
    if (!replies.has(c.parent_id)) replies.set(c.parent_id, [])
    replies.get(c.parent_id).push(c)
  }
  return tops
    .map((c) => ({ ...c, replies: (replies.get(c.id) || []).filter((r) => !r.deleted_at).sort(byTime) }))
    .filter((c) => !c.deleted_at || c.replies.length > 0)
}
