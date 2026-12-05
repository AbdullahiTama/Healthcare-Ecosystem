// News review actions in /api/admin-auth: permission gate, list filters and paging, the review RPC call and its error
// mapping, and the audited delete. The database side (news_admin_review itself) is covered by
// src/test/news/newsEditorialWorkflow.db.test.js.
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../_lib/requireAdmin.js', () => ({ requireAdmin: vi.fn(async () => ({ admin: { id: 'a-1', role: 'super_admin' }, status: 0, error: null })) }))
vi.mock('../_lib/emailService.js', () => ({ processBatch: vi.fn(async () => {}) }))

const h = vi.hoisted(() => {
  const s = { built: [], results: {}, rpcCalls: [], rpcResult: {}, tokenOk: true, perms: { news: true } }
  const builder = (table) => {
    const q = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === 'then') {
          const r = typeof s.results[table] === 'function' ? s.results[table](s.built) : s.results[table]
          return (resolve) => resolve(r || { data: [], count: 0, error: null })
        }
        return (...args) => { s.built.push([table, prop, ...args]); return q }
      },
    })
    return q
  }
  s.client = {
    from: (table) => { s.built.push([table, 'from']); return builder(table) },
    rpc: async (name, args) => {
      s.rpcCalls.push([name, args])
      if (name === 'get_admin_permissions') return { data: s.perms, error: null }
      return s.rpcResult[name] || { data: null, error: null }
    },
    auth: { getUser: async () => (s.tokenOk ? { data: { user: { id: 'u-admin' } }, error: null } : { data: {}, error: { message: 'bad' } }) },
  }
  return s
})
vi.mock('@supabase/supabase-js', () => ({ createClient: () => h.client }))

process.env.SUPABASE_URL = 'https://test.supabase.co'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role'
import handler from './admin-auth.js'

const ID = '30000000-0000-4000-8000-000000000003'
const AUTHOR = '10000000-0000-4000-8000-000000000001'
const req = (action, body = {}) => ({ method: 'POST', url: '/api/admin-auth', headers: { authorization: 'Bearer tok' }, body: { action, ...body } })
const res = () => { const r = { statusCode: 0, body: null }; r.status = (c) => { r.statusCode = c; return r }; r.json = (b) => { r.body = b; return r }; r.setHeader = () => {}; return r }
const call = async (action, body) => { const r = res(); await handler(req(action, body), r); return r }
const ops = (table, op) => h.built.filter(([t, o]) => t === table && o === op).map(([, , ...a]) => a)
const reviewCalls = () => h.rpcCalls.filter(([n]) => n === 'news_admin_review').map(([, a]) => a)

beforeEach(() => {
  h.built.length = 0
  h.rpcCalls.length = 0
  h.results = {}
  h.rpcResult = {}
  h.tokenOk = true
  h.perms = { news: true }
})

describe('News permission gate', () => {
  it.each(['list_news', 'get_news', 'update_news', 'approve_news', 'reject_news', 'delete_news'])('%s refuses an invalid session', async (action) => {
    h.tokenOk = false
    expect((await call(action, { id: ID })).statusCode).toBe(401)
  })

  it.each(['list_news', 'get_news', 'update_news', 'approve_news', 'reject_news', 'delete_news'])('%s refuses an admin whose role does not include News', async (action) => {
    h.perms = { posts: true }
    const r = await call(action, { id: ID, fields: { headline: 'x' }, reason: 'Not suitable' })
    expect(r.statusCode).toBe(403)
    expect(r.body.error).toMatch(/does not include News/)
    expect(reviewCalls()).toHaveLength(0)
    expect(ops('news', 'delete')).toHaveLength(0)
  })
})

describe('list_news', () => {
  it('defaults to the pending queue, oldest first, one page of 25, and returns counts per status', async () => {
    h.results.news = (built) => (built.some(([t, o, a]) => t === 'news' && o === 'select' && a === 'id')
      ? { count: 4, error: null }
      : { data: [{ id: ID, author_id: AUTHOR, headline: 'H', status: 'pending' }], count: 1, error: null })
    h.results.profiles = { data: [{ id: AUTHOR, full_name: 'Amina Yusuf' }], error: null }
    const r = await call('list_news')
    expect(r.statusCode).toBe(200)
    expect(ops('news', 'eq')).toContainEqual(['status', 'pending'])
    expect(ops('news', 'order')[0]).toEqual(['submitted_at', { ascending: true }])
    expect(ops('news', 'range')).toContainEqual([0, 24])
    expect(r.body.counts).toEqual({ pending: 4, approved: 4, rejected: 4 })
    expect(r.body.data[0].profiles.full_name).toBe('Amina Yusuf')
    // The author is looked up separately: an embedded profiles(...) is ambiguous on news (two FKs to profiles).
    expect(ops('news', 'select')[0][0]).not.toMatch(/profiles/)
    // The list never carries the contact details or the body.
    expect(ops('news', 'select')[0][0]).not.toMatch(/contact_|body/)
  })

  it('filters by status, pages and orders the other lists newest first', async () => {
    await call('list_news', { status: 'approved', page: 3, pageSize: 10 })
    expect(ops('news', 'eq')).toContainEqual(['status', 'approved'])
    expect(ops('news', 'range')).toContainEqual([20, 29])
    expect(ops('news', 'order')[0]).toEqual(['submitted_at', { ascending: false }])
  })

  it('caps the page size and falls back to pending for an unknown status', async () => {
    await call('list_news', { status: 'everything; drop', pageSize: 5000 })
    expect(ops('news', 'eq')).toContainEqual(['status', 'pending'])
    expect(ops('news', 'range')).toContainEqual([0, 49])
  })

  it('searches headline and summary with PostgREST syntax stripped from the term', async () => {
    await call('list_news', { search: 'malaria),status.eq.approved' })
    const or = ops('news', 'or').map(([v]) => v)
    expect(or).toHaveLength(1)
    expect(or[0]).not.toContain('),')
    expect(or[0].match(/\.ilike\./g)).toHaveLength(2)
  })

  it('reports a load failure instead of an empty list', async () => {
    h.results.news = { data: null, count: null, error: { message: 'boom' } }
    const r = await call('list_news')
    expect(r.statusCode).toBe(500)
    expect(r.body.error).toBe('Could not load news. Try again.')
  })
})

describe('get_news', () => {
  it('returns the full story, author, verified phone and revisions with reviewer names', async () => {
    h.results.news = { data: { id: ID, author_id: AUTHOR, headline: 'H', contact_phone: '0803', reviewed_by: 'a-1' }, error: null }
    h.results.profiles = { data: [{ id: AUTHOR, full_name: 'Amina Yusuf' }], error: null }
    h.results.verification_requests = { data: [{ phone: '0809' }], error: null }
    h.results.news_revisions = { data: [{ id: 2, version: 2, kind: 'admin_edit', actor_admin_id: 'a-1' }, { id: 1, version: 1, kind: 'submitted' }], error: null }
    h.results.admin_users = { data: [{ id: 'a-1', full_name: 'Editor One' }], error: null }
    const r = await call('get_news', { id: ID })
    expect(r.statusCode).toBe(200)
    expect(r.body.story.contact_phone).toBe('0803')
    expect(r.body.story.reviewed_by_name).toBe('Editor One')
    expect(r.body.author.full_name).toBe('Amina Yusuf')
    expect(r.body.verifiedPhone).toBe('0809')
    expect(r.body.revisions[0].actor_admin_name).toBe('Editor One')
    expect(ops('news_revisions', 'eq')).toContainEqual(['news_id', ID])
  })

  it('refuses a malformed id and reports a missing story', async () => {
    expect((await call('get_news', { id: 'abc' })).statusCode).toBe(400)
    h.results.news = { data: null, error: null }
    expect((await call('get_news', { id: ID })).statusCode).toBe(404)
  })
})

describe('update_news / approve_news / reject_news', () => {
  it('saves through news_admin_review with the acting admin, allowed fields and the expected version', async () => {
    h.rpcResult.news_admin_review = { data: { id: ID, status: 'pending', content_version: 3 }, error: null }
    const r = await call('update_news', { id: ID, fields: { headline: 'New', body: '[]' }, expectedVersion: 2 })
    expect(r.statusCode).toBe(200)
    expect(r.body.story.content_version).toBe(3)
    expect(reviewCalls()).toEqual([{ p_admin_id: 'a-1', p_id: ID, p_action: 'save', p_fields: { headline: 'New', body: '[]' }, p_reason: null, p_expected_version: 2 }])
  })

  it('never writes the news table directly', async () => {
    await call('approve_news', { id: ID })
    await call('reject_news', { id: ID, reason: 'Needs a source' })
    expect(ops('news', 'update')).toHaveLength(0)
    expect(reviewCalls().map((a) => [a.p_action, a.p_reason])).toEqual([['approve', null], ['reject', 'Needs a source']])
  })

  it('refuses fields outside the allow-list before calling the database', async () => {
    const r = await call('update_news', { id: ID, fields: { status: 'approved', headline: 'x' } })
    expect(r.statusCode).toBe(400)
    expect(r.body.error).toMatch(/status/)
    expect(reviewCalls()).toHaveLength(0)
  })

  it('refuses an empty save, a non-text field and a malformed id', async () => {
    expect((await call('update_news', { id: ID, fields: {} })).statusCode).toBe(400)
    expect((await call('update_news', { id: ID, fields: { body: { a: 1 } } })).statusCode).toBe(400)
    expect((await call('approve_news', { id: 'not-a-uuid' })).statusCode).toBe(400)
    expect(reviewCalls()).toHaveLength(0)
  })

  it.each([
    [{ code: 'P0001', message: 'This story was changed since you opened it (the author may have edited it). Reload it before saving.' }, 409, /changed since/],
    [{ code: 'P0001', message: 'Give the author a reason (3 to 1,000 characters).' }, 400, /Give the author a reason/],
    [{ code: 'P0001', message: 'Describe every image for readers who cannot see it (alt text).' }, 400, /alt text/],
    [{ code: 'P0002', message: 'This story could not be found.' }, 404, /could not be found/],
    [{ code: '42501', message: 'Your admin role does not include News.' }, 403, /News/],
    [{ code: '23514', message: 'new row violates check constraint "news_headline_length"' }, 400, /too long or empty/],
    [{ code: 'XX000', message: 'internal detail: relation x' }, 500, /^The story could not be saved/],
  ])('maps database error %o to %i', async (error, status, message) => {
    h.rpcResult.news_admin_review = { data: null, error }
    const r = await call('reject_news', { id: ID, reason: 'x' })
    expect(r.statusCode).toBe(status)
    expect(r.body.error).toMatch(message)
    expect(r.body.error).not.toMatch(/internal detail/)
  })
})

describe('delete_news', () => {
  it('writes the audit row with what is lost, then deletes', async () => {
    h.results.news = { data: { id: ID, headline: 'Gone', status: 'approved', author_id: AUTHOR, content_version: 2, published_at: 't' }, error: null }
    const r = await call('delete_news', { id: ID })
    expect(r.statusCode).toBe(200)
    const audit = ops('admin_audit_log', 'insert')[0][0]
    expect(audit).toMatchObject({ actor_admin_id: 'a-1', action: 'news.delete', target_table: 'news', target_id: ID, before: { headline: 'Gone', status: 'approved' } })
    const order = h.built.filter(([t, o]) => (t === 'admin_audit_log' && o === 'insert') || (t === 'news' && o === 'delete')).map(([t]) => t)
    expect(order).toEqual(['admin_audit_log', 'news'])
  })

  it('keeps the story when the audit row cannot be written', async () => {
    h.results.news = { data: { id: ID, headline: 'Kept' }, error: null }
    h.results.admin_audit_log = { error: { message: 'down' } }
    const r = await call('delete_news', { id: ID })
    expect(r.statusCode).toBe(500)
    expect(ops('news', 'delete')).toHaveLength(0)
  })

  it('reports a missing story', async () => {
    h.results.news = { data: null, error: null }
    expect((await call('delete_news', { id: ID })).statusCode).toBe(404)
  })
})
