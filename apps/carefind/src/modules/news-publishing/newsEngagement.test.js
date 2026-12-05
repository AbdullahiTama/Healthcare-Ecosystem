import { describe, it, expect } from 'vitest'
import {
  countLabel, countsOf, engagementErrorMessage, engagementFromArticle, flagsOf, mergeEngagement,
  optimisticToggle, shareChannel, threadComments,
} from './newsEngagement.js'

const base = engagementFromArticle({ like_count: 2, comment_count: 1, share_count: 0, repost_count: 3, view_count: null, gift_count: 1 })

describe('engagement state', () => {
  it('starts from the story counts (missing or bad values are 0) and the reader’s flags', () => {
    expect(base).toEqual({ like_count: 2, comment_count: 1, share_count: 0, repost_count: 3, view_count: 0, gift_count: 1, liked: false, bookmarked: false, reposted: false })
    expect(engagementFromArticle({ like_count: -4, view_count: 'x' }, { liked: true })).toMatchObject({ like_count: 0, view_count: 0, liked: true })
  })

  it('a tap moves the flag and its count at once; bookmarks have no count; repeating changes nothing', () => {
    const liked = optimisticToggle(base, 'like', true)
    expect(liked).toMatchObject({ liked: true, like_count: 3 })
    expect(optimisticToggle(liked, 'like', true)).toBe(liked)
    expect(optimisticToggle(liked, 'like', false)).toMatchObject({ liked: false, like_count: 2 })
    expect(optimisticToggle(base, 'bookmark', true)).toEqual({ ...base, bookmarked: true })
    expect(optimisticToggle({ ...base, reposted: true, repost_count: 0 }, 'repost', false).repost_count).toBe(0)
    expect(optimisticToggle(base, 'delete', true)).toBe(base)
  })

  it('takes only known keys from a database answer', () => {
    const next = mergeEngagement(base, { like_count: 9, liked: true, view_count: null, id: 'n1', gift_coins: 500, evil: 1 })
    expect(next).toEqual({ ...base, like_count: 9, liked: true })
    expect(mergeEngagement(base, null)).toBe(base)
    expect(countsOf({ share_count: 4, liked: true })).toEqual({ share_count: 4 })
    expect(flagsOf({ share_count: 4, liked: true, bookmarked: 'yes' })).toEqual({ liked: true })
  })
})

describe('errors shown to readers', () => {
  it('shows the database’s own reader messages and hides everything else', () => {
    const e = (message, code) => Object.assign(new Error(message), { code })
    expect(engagementErrorMessage(e('Please sign in first.', 'P0001'), 'fallback')).toBe('Please sign in first.')
    expect(engagementErrorMessage(e('This story could not be found.', 'P0002'), 'fallback')).toBe('This story could not be found.')
    expect(engagementErrorMessage(e('permission denied for table news', '42501'), 'fallback')).toBe('fallback')
    expect(engagementErrorMessage(e('Could not find the function public.news_engage', 'PGRST202'), 'fallback')).toBe('fallback')
    expect(engagementErrorMessage(new TypeError('Failed to fetch'), 'fallback')).toBe('fallback')
    expect(engagementErrorMessage(e('x'.repeat(201), 'P0001'), 'fallback')).toBe('fallback')
  })
})

describe('share channels', () => {
  it('counts only real outcomes, by the channel record_news_share knows', () => {
    expect(shareChannel('shared', 'native')).toBe('native')
    expect(shareChannel('shared')).toBe('native')
    expect(shareChannel('copied', 'copy')).toBe('copy')
    expect(shareChannel('copied')).toBe('copy')
    expect(shareChannel('shared', 'whatsapp')).toBe('whatsapp')
    expect(shareChannel('shared', 'twitter')).toBe('x')
    expect(shareChannel('shared', 'myspace')).toBeNull()
    expect(shareChannel('dismissed', 'native')).toBeNull()
    expect(shareChannel('failed')).toBeNull()
  })

  it('labels counts consistently', () => {
    expect(countLabel(1, 'like', 'likes')).toBe('1 like')
    expect(countLabel(0, 'like', 'likes')).toBe('0 likes')
    expect(countLabel(1500, 'view', 'views')).toBe('1.5k views')
  })
})

describe('comment threads', () => {
  const c = (id, at, over = {}) => ({ id, created_at: `2026-08-02T${at}:00Z`, parent_id: null, deleted_at: null, ...over })
  it('nests replies one level under their comment, oldest first, and drops what has nothing left to show', () => {
    const threads = threadComments([
      c('r2', '10:20', { parent_id: 'a' }),
      c('b', '11:00', { deleted_at: 'x' }),
      c('a', '10:00'),
      c('r1', '10:10', { parent_id: 'a' }),
      c('rb', '11:10', { parent_id: 'b' }),
      c('d', '12:00', { deleted_at: 'x' }),
      c('rgone', '12:10', { parent_id: 'd', deleted_at: 'x' }),
      c('orphan', '13:00', { parent_id: 'hidden-thread' }),
    ])
    expect(threads.map((t) => [t.id, t.replies.map((r) => r.id)])).toEqual([['a', ['r1', 'r2']], ['b', ['rb']]])
    expect(threadComments(null)).toEqual([])
  })
})
