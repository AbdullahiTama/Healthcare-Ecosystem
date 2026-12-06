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

  describe('getComments: one page of threads (A87)', () => {
    // Two queries: the page of top-level comments, then the replies to those comments.
    function pagingClient(topRows, replyRows = [], { topError = null, replyError = null } = {}) {
      const queries = []
      const make = () => {
        const q = { calls: [] }
        for (const m of ['select', 'eq', 'is', 'or', 'order', 'limit', 'in']) q[m] = vi.fn((...a) => { q.calls.push([m, ...a]); return q })
        q.then = (resolve) => resolve(queries.indexOf(q) === 0 ? { data: topRows, error: topError } : { data: replyRows, error: replyError })
        queries.push(q)
        return q
      }
      return { client: { from: vi.fn(make) }, queries }
    }
    const tops = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `c${from + i}`, created_at: `2026-12-0${1 + Math.floor((from + i) / 10)}T10:00:${String((from + i) % 60).padStart(2, '0')}.123456+00:00`, parent_id: null }))

    it('asks for one more than a page of top-level comments, oldest first with the id as tie-break, then their replies', async () => {
      const top = tops(21)
      const { client, queries } = pagingClient(top, [{ id: 'r1', parent_id: 'c0' }])
      const page = await createNewsRepository({ client }).getComments('n1')
      expect(page.hasMore).toBe(true)
      expect(page.rows.map((r) => r.id)).toEqual([...top.slice(0, 20).map((t) => t.id), 'r1'])
      expect(page.cursor).toEqual({ created_at: top[19].created_at, id: 'c19' })
      const [first, second] = queries
      expect(first.calls).toEqual(expect.arrayContaining([['eq', 'news_id', 'n1'], ['is', 'parent_id', null],
        ['order', 'created_at', { ascending: true }], ['order', 'id', { ascending: true }], ['limit', 21]]))
      expect(first.calls.some((c) => c[0] === 'or')).toBe(false)
      expect(second.in).toHaveBeenCalledWith('parent_id', top.slice(0, 20).map((t) => t.id))
      // The embed names its foreign key: news_comments has two to profiles (A84); moderation columns are not read.
      const cols = first.select.mock.calls[0][0]
      expect(cols).toContain('profiles!news_comments_user_id_fkey(')
      expect(cols).toContain('parent_id')
      expect(cols).not.toMatch(/hidden_/)
    })

    it('the next page starts after the cursor, quoted for PostgREST; the last page says so', async () => {
      const cursor = { created_at: '2026-12-02T10:00:19.123456+00:00', id: 'c19' }
      const { client, queries } = pagingClient(tops(3, 20))
      const page = await createNewsRepository({ client }).getComments('n1', { after: cursor })
      expect(queries[0].or).toHaveBeenCalledWith('created_at.gt."2026-12-02T10:00:19.123456+00:00",and(created_at.eq."2026-12-02T10:00:19.123456+00:00",id.gt.c19)')
      expect(page.hasMore).toBe(false)
      expect(page.cursor.id).toBe('c22')
    })

    it('exactly a page of comments and no more: the last page (no extra row came back)', async () => {
      const { client } = pagingClient(tops(20))
      const page = await createNewsRepository({ client }).getComments('n1')
      expect([page.hasMore, page.rows.length, page.cursor.id]).toEqual([false, 20, 'c19'])
    })

    it('no top-level comments: no replies query, the cursor stays', async () => {
      const after = { created_at: 'x', id: 'c1' }
      const { client, queries } = pagingClient([])
      expect(await createNewsRepository({ client }).getComments('n1', { after })).toEqual({ rows: [], hasMore: false, cursor: after })
      expect(queries).toHaveLength(1)
    })

    it('throws when either query fails', async () => {
      const down = new Error('down')
      await expect(createNewsRepository({ client: pagingClient(null, [], { topError: down }).client }).getComments('n1')).rejects.toBe(down)
      await expect(createNewsRepository({ client: pagingClient(tops(1), null, { replyError: down }).client }).getComments('n1')).rejects.toBe(down)
    })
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
