import { describe, it, expect } from 'vitest'
import { getModerationItems } from './priorityScoring.js'

const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString()
const report = (id, postId, over = {}) => ({ id, post_id: postId, reason: 'Spam', status: 'pending', created_at: hoursAgo(1), posts: postId ? { content: `post ${postId}`, post_type: 'text', user_id: 'u1' } : null, ...over })

describe('getModerationItems', () => {
  it('groups every pending report about a post into one item that carries all their report ids', () => {
    const items = getModerationItems({ reports: [report('r1', 'p1'), report('r2', 'p1', { reason: 'Abuse' }), report('r3', 'p2')] })
    const p1 = items.find((i) => i.key === 'post:p1')
    expect(p1.reportIds).toEqual(['r1', 'r2'])
    expect(p1.postId).toBe('p1')
    expect(p1.reasons).toEqual(['Spam', 'Abuse'])
    expect(items.filter((i) => i.kind === 'post')).toHaveLength(2)
  })

  it('never uses a post id where a report id belongs', () => {
    const [item] = getModerationItems({ reports: [report('r9', 'p9')] })
    expect(item.reportIds).toEqual(['r9'])
    expect(item.reportIds).not.toContain('p9')
  })

  it('keeps a report whose post is gone as its own item', () => {
    const [item] = getModerationItems({ reports: [report('r5', null)] })
    expect(item).toMatchObject({ key: 'report:r5', kind: 'orphan_report', reportIds: ['r5'], postId: null })
  })

  it('leaves out reports that are already closed', () => {
    expect(getModerationItems({ reports: [report('r1', 'p1', { status: 'dismissed' })] })).toHaveLength(0)
  })

  it('namespaces keys so a report and a verification with the same id cannot collide', () => {
    const items = getModerationItems({
      reports: [report('same', null)],
      verifications: [{ id: 'same', status: 'pending', full_name: 'Dr A', profession: 'Pharmacist', created_at: hoursAgo(2) }],
    })
    expect(new Set(items.map((i) => i.key)).size).toBe(2)
  })

  it('ranks a post with more reports above one with fewer', () => {
    const items = getModerationItems({ reports: [report('a', 'few'), report('b', 'many'), report('c', 'many'), report('d', 'many')] })
    expect(items[0].postId).toBe('many')
  })

  it('includes only pending verifications', () => {
    const items = getModerationItems({ verifications: [
      { id: 'v1', status: 'pending', full_name: 'A', created_at: hoursAgo(1) },
      { id: 'v2', status: 'approved', full_name: 'B', created_at: hoursAgo(1) },
    ] })
    expect(items.map((i) => i.key)).toEqual(['verification:v1'])
  })
})

describe('getModerationItems: health content reports (carefind_20270414)', () => {
  const newsReport = (id, newsId, over = {}) => ({ id, post_id: null, news_id: newsId, reason: 'Spam', category: 'spam', status: 'pending', created_at: hoursAgo(1), news: { headline: `Article ${newsId}`, status: 'approved' }, ...over })

  it('groups reports about one article into a single news item that links by article id', () => {
    const items = getModerationItems({ reports: [newsReport('n1', 'a1'), newsReport('n2', 'a1', { reason: 'Misleading health claim' })] })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ key: 'news:a1', kind: 'news', newsId: 'a1', reportIds: ['n1', 'n2'], description: 'Article a1', articleStatus: 'approved' })
    expect(items[0].reasons).toEqual(['Spam', 'Misleading health claim'])
  })

  it('never treats a news report as a report whose post is gone', () => {
    const items = getModerationItems({ reports: [newsReport('n1', 'a1')] })
    expect(items.some((i) => i.kind === 'orphan_report')).toBe(false)
  })

  it('ranks dangerous health advice above spam when everything else is equal', () => {
    const at = hoursAgo(3)
    const items = getModerationItems({ reports: [
      report('s', 'spam-post', { category: 'spam', created_at: at }),
      report('d', 'danger-post', { category: 'dangerous_health_advice', reason: 'Dangerous health advice', created_at: at }),
    ] })
    expect(items[0].postId).toBe('danger-post')
    expect(items[0].score).toBeGreaterThan(items[1].score)
  })

  it('counts the most serious category once, however many reports carry it', () => {
    const at = hoursAgo(3)
    const one = getModerationItems({ reports: [report('a', 'p', { category: 'dangerous_health_advice', created_at: at })] })[0]
    const two = getModerationItems({ reports: [report('a', 'p', { category: 'dangerous_health_advice', created_at: at }), report('b', 'p', { category: 'dangerous_health_advice', created_at: at })] })[0]
    const plainTwo = getModerationItems({ reports: [report('a', 'q', { created_at: at }), report('b', 'q', { created_at: at })] })[0]
    const plainOne = getModerationItems({ reports: [report('a', 'q', { created_at: at })] })[0]
    // The second report adds only what any second report adds.
    expect(two.score - one.score).toBe(plainTwo.score - plainOne.score)
  })

  it('still scores reports filed before categories existed', () => {
    const [item] = getModerationItems({ reports: [report('r', 'p', { category: undefined })] })
    expect(Number.isFinite(item.score)).toBe(true)
  })
})
