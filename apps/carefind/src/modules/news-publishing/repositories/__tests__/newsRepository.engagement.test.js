import { describe, it, expect, vi } from 'vitest'
import { createNewsRepository } from '../newsRepository.js'

// The engagement methods call the database functions of carefind_20270305_news_engagement.sql with the argument
// names those functions declare, and throw what the database refuses (callers never read `{ error }`: CODE_AUDIT B2).
function fakeClient({ rpc = { data: null, error: null }, rows = { data: [], error: null } } = {}) {
  const q = {}
  for (const m of ['select', 'eq', 'order']) q[m] = vi.fn(() => q)
  q.then = (resolve) => resolve(rows)
  return { client: { rpc: vi.fn(() => Promise.resolve(rpc)), from: vi.fn(() => q) }, q }
}

describe('newsRepository engagement', () => {
  it.each([
    ['engage', ['n1', 'like', true], 'news_engage', { p_news: 'n1', p_action: 'like', p_on: true }],
    ['getEngagement', ['n1'], 'news_engagement', { p_news: 'n1' }],
    ['recordView', ['n1', 'k1'], 'record_news_view', { p_news: 'n1', p_browser_key: 'k1' }],
    ['recordView', ['n1'], 'record_news_view', { p_news: 'n1', p_browser_key: null }],
    ['recordShare', ['n1', 'whatsapp'], 'record_news_share', { p_news: 'n1', p_channel: 'whatsapp', p_browser_key: null }],
    ['addComment', ['n1', 'Hi', 'c1'], 'add_news_comment', { p_news: 'n1', p_content: 'Hi', p_parent: 'c1' }],
    ['addComment', ['n1', 'Hi'], 'add_news_comment', { p_news: 'n1', p_content: 'Hi', p_parent: null }],
    ['deleteComment', ['c1'], 'delete_news_comment', { p_id: 'c1' }],
  ])('%s calls %s', async (method, args, fn, params) => {
    const { client } = fakeClient({ rpc: { data: { ok: 1 }, error: null } })
    const repo = createNewsRepository({ client })
    expect(await repo[method](...args)).toEqual({ ok: 1 })
    expect(client.rpc).toHaveBeenCalledWith(fn, params)
  })

  it('throws what the database refuses', async () => {
    const refusal = Object.assign(new Error('This story is not published.'), { code: 'P0001' })
    const { client } = fakeClient({ rpc: { data: null, error: refusal } })
    await expect(createNewsRepository({ client }).engage('n1', 'like', true)).rejects.toBe(refusal)
  })

  it('getMyEngagement asks once for up to 100 distinct stories and keys the answer by story', async () => {
    const { client } = fakeClient({ rpc: { data: [{ news_id: 'a', liked: true, bookmarked: false, reposted: null }], error: null } })
    const repo = createNewsRepository({ client })
    const ids = ['a', 'a', ...Array.from({ length: 150 }, (_, i) => `n${i}`)]
    expect(await repo.getMyEngagement(ids)).toEqual({ a: { liked: true, bookmarked: false, reposted: false } })
    expect(client.rpc.mock.calls[0][1].p_ids).toHaveLength(100)
    expect(await repo.getMyEngagement([])).toEqual({})
    expect(client.rpc).toHaveBeenCalledTimes(1)
  })

  it('getComments names the profiles foreign key (news_comments has two: an unnamed embed is ambiguous)', async () => {
    const { client, q } = fakeClient({ rows: { data: [{ id: 'c1' }], error: null } })
    expect(await createNewsRepository({ client }).getComments('n1')).toEqual([{ id: 'c1' }])
    const cols = q.select.mock.calls[0][0]
    expect(cols).toContain('profiles!news_comments_user_id_fkey(')
    expect(cols).toContain('parent_id')
    expect(cols).not.toMatch(/hidden_/)
    expect(q.eq).toHaveBeenCalledWith('news_id', 'n1')
  })

  it('the list and the article read the engagement counts', async () => {
    const { client, q } = fakeClient({ rows: { data: [], error: null } })
    q.limit = vi.fn(() => q)
    q.maybeSingle = vi.fn(() => q)
    const repo = createNewsRepository({ client })
    await repo.getApprovedNews()
    await repo.getArticleById('n1')
    for (const [cols] of q.select.mock.calls) {
      expect(cols).toContain('like_count, comment_count, share_count, repost_count, view_count, gift_count')
      expect(cols).not.toContain('gift_coins')
    }
  })
})
