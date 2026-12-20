// News review actions in /api/admin-auth: permission gate, list filters and paging, the review RPC call and its error
// mapping, and the audited delete. The database side (news_admin_review itself) is covered by
// src/test/news/newsEditorialWorkflow.db.test.js.
import { describe, it, expect, vi, beforeEach } from 'vitest'

// requireAdmin is the session check: an invalid token is a 401. The admin is a custom-role admin, so the permission map
// comes from get_admin_permissions (h.perms) rather than the super-admin full-access shortcut.
vi.mock('../_lib/requireAdmin.js', () => ({
  requireAdmin: vi.fn(async () => (h.tokenOk
    ? { admin: { id: 'a-1', role: 'news_editor', role_id: 'r-1' }, status: 0, error: null }
    : { admin: null, status: 401, error: 'Invalid session' })),
}))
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
    expect(r.body.error).toMatch(/does not (include News|allow this action)/)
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

describe('co-authors (Phase 3)', () => {
  const DANIEL = '20000000-0000-4000-8000-000000000002'
  const MARY = '30000000-0000-4000-8000-000000000033'

  it('list_news adds each story’s co-authors in order, with their current names', async () => {
    h.results.news = (built) => (built.some(([t, o, a]) => t === 'news' && o === 'select' && a === 'id')
      ? { count: 1, error: null }
      : { data: [{ id: ID, author_id: AUTHOR, headline: 'H', status: 'pending' }], count: 1, error: null })
    h.results.news_contributors = { data: [{ news_id: ID, user_id: DANIEL, position: 1, display_name: 'Dan (old)' }, { news_id: ID, user_id: MARY, position: 2, display_name: 'Mary Eze' }], error: null }
    h.results.profiles = { data: [{ id: AUTHOR, full_name: 'Amina Yusuf' }, { id: DANIEL, full_name: 'Daniel Okafor' }], error: null }
    const r = await call('list_news')
    expect(r.body.data[0].contributors).toEqual([{ user_id: DANIEL, name: 'Daniel Okafor' }, { user_id: MARY, name: 'Mary Eze' }])
    expect(ops('news_contributors', 'in')).toContainEqual(['news_id', [ID]])
    expect(ops('news_contributors', 'order')).toContainEqual(['position', { ascending: true }])
  })

  it('list_news still opens when the co-author read fails (logged)', async () => {
    h.results.news = (built) => (built.some(([t, o, a]) => t === 'news' && o === 'select' && a === 'id')
      ? { count: 1, error: null }
      : { data: [{ id: ID, author_id: AUTHOR, headline: 'H', status: 'pending' }], count: 1, error: null })
    h.results.news_contributors = { data: null, error: { message: 'relation "news_contributors" does not exist' } }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const r = await call('list_news')
    expect(r.statusCode).toBe(200)
    expect(r.body.data[0].contributors).toEqual([])
    expect(log).toHaveBeenCalledWith('[admin-auth] news co-author lookup failed:', expect.any(String))
    log.mockRestore()
  })

  it('get_news returns the co-authors with the name recorded at credit and who added them, and history with lists', async () => {
    h.results.news = { data: { id: ID, author_id: AUTHOR, headline: 'H', reviewed_by: null }, error: null }
    h.results.news_contributors = { data: [
      { news_id: ID, user_id: DANIEL, position: 1, display_name: 'Dan (old)', added_by_user: AUTHOR, added_by_admin: null, created_at: 't1' },
      { news_id: ID, user_id: MARY, position: 2, display_name: 'Mary Eze', added_by_user: null, added_by_admin: 'a-1', created_at: 't2' },
    ], error: null }
    h.results.profiles = { data: [{ id: AUTHOR, full_name: 'Amina Yusuf' }, { id: DANIEL, full_name: 'Daniel Okafor', is_verified: true, specialty: 'Paediatrics' }], error: null }
    h.results.admin_users = { data: [{ id: 'a-1', full_name: 'Editor One' }], error: null }
    h.results.news_revisions = { data: [{ id: 3, version: 3, kind: 'contributor_left', actor_user_id: DANIEL, contributors: [] }, { id: 1, version: 1, kind: 'submitted', actor_user_id: AUTHOR, contributors: [{ user_id: DANIEL, name: 'Dan (old)' }] }], error: null }
    const r = await call('get_news', { id: ID })
    expect(r.body.contributors).toEqual([
      expect.objectContaining({ user_id: DANIEL, name: 'Daniel Okafor', recorded_name: 'Dan (old)', is_verified: true, specialty: 'Paediatrics', added_by: 'the lead writer' }),
      expect.objectContaining({ user_id: MARY, name: 'Mary Eze', recorded_name: 'Mary Eze', added_by: 'Editor One (editor)' }),
    ])
    expect(r.body.revisions.map((v) => v.actor_user_name)).toEqual(['Daniel Okafor', 'Amina Yusuf'])
    expect(ops('news_revisions', 'select')[0][0]).toMatch(/contributors/)
  })

  it('passes a co-author list to news_admin_review; a list alone is something to save', async () => {
    h.rpcResult.news_admin_review = { data: { id: ID, content_version: 4 }, error: null }
    const r = await call('update_news', { id: ID, fields: { contributors: [MARY, DANIEL] }, expectedVersion: 3 })
    expect(r.statusCode).toBe(200)
    expect(reviewCalls()[0]).toMatchObject({ p_action: 'save', p_fields: { contributors: [MARY, DANIEL] }, p_expected_version: 3 })
    await call('approve_news', { id: ID, fields: { contributors: [] } })
    expect(reviewCalls()[1]).toMatchObject({ p_action: 'approve', p_fields: { contributors: [] } })
  })

  it.each([
    ['not a list', 'everyone', /list of members/],
    ['more than 10', Array.from({ length: 11 }, (_, i) => `2000000${i % 10}-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`), /10 co-authors/],
    ['not member ids', ['not-a-uuid'], /could not be found/],
    ['the same member twice', [DANIEL, DANIEL.toUpperCase()], /added once/],
  ])('refuses a co-author list that is %s, before calling the database', async (_label, contributors, message) => {
    const r = await call('update_news', { id: ID, fields: { contributors } })
    expect(r.statusCode).toBe(400)
    expect(r.body.error).toMatch(message)
    expect(reviewCalls()).toHaveLength(0)
  })

  it('shows the database’s refusal of a co-author (e.g. the lead writer) as a 400', async () => {
    h.rpcResult.news_admin_review = { data: null, error: { code: 'P0001', message: 'The lead writer is already credited. Add other people as co-authors.' } }
    const r = await call('update_news', { id: ID, fields: { contributors: [AUTHOR] } })
    expect(r.statusCode).toBe(400)
    expect(r.body.error).toMatch(/lead writer is already credited/)
  })

  it('delete_news records the co-authors in the audit row', async () => {
    h.results.news = { data: { id: ID, headline: 'Gone', status: 'approved', author_id: AUTHOR, content_version: 2 }, error: null }
    h.results.news_contributors = { data: [{ news_id: ID, user_id: DANIEL, position: 1, display_name: 'Daniel Okafor' }], error: null }
    await call('delete_news', { id: ID })
    expect(ops('admin_audit_log', 'insert')[0][0].before.contributors).toEqual([{ user_id: DANIEL, name: 'Daniel Okafor' }])
  })
})

// Phase 4: comment moderation. The database side (news_admin_comment: permission, thread, notice, audit) is covered
// by src/test/news/newsEngagement.db.test.js.
describe('News comment moderation (Phase 4)', () => {
  const C = '40000000-0000-4000-8000-000000000004'
  const modCalls = () => h.rpcCalls.filter(([n]) => n === 'news_admin_comment').map(([, a]) => a)

  it.each(['list_news_comments', 'moderate_news_comment'])('%s needs a valid session and the News permission', async (action) => {
    h.tokenOk = false
    expect((await call(action, { id: C, decision: 'hide', reason: 'Spam link' })).statusCode).toBe(401)
    h.tokenOk = true
    h.perms = { posts: true }
    expect((await call(action, { id: C, decision: 'hide', reason: 'Spam link' })).statusCode).toBe(403)
    expect(modCalls()).toHaveLength(0)
  })

  it('lists visible comments newest first, 50 a page, with author, story and who hid it', async () => {
    h.results.news_comments = { data: [{ id: C, news_id: ID, user_id: AUTHOR, content: 'Hi', hidden_by: null }], count: 1, error: null }
    h.results.profiles = { data: [{ id: AUTHOR, full_name: 'Amina Yusuf' }], error: null }
    h.results.news = { data: [{ id: ID, headline: 'Measles', status: 'approved' }], error: null }
    const r = await call('list_news_comments', { newsId: ID })
    expect(r.statusCode).toBe(200)
    expect(ops('news_comments', 'order')[0]).toEqual(['created_at', { ascending: false }])
    expect(ops('news_comments', 'range')).toContainEqual([0, 49])
    expect(ops('news_comments', 'eq')).toContainEqual(['news_id', ID])
    expect(ops('news_comments', 'is')).toContainEqual(['hidden_at', null])
    expect(r.body.comments[0]).toMatchObject({ author_name: 'Amina Yusuf', story: { id: ID, headline: 'Measles' }, hidden_by_name: null })
    // the author is looked up separately: an embedded profiles(...) is ambiguous on news_comments
    expect(ops('news_comments', 'select')[0][0]).not.toMatch(/profiles/)
  })

  it('lists hidden comments with the hidden filter; refuses an unknown filter or story id', async () => {
    h.results.news_comments = { data: [], count: 0, error: null }
    expect((await call('list_news_comments', { filter: 'hidden' })).statusCode).toBe(200)
    expect(ops('news_comments', 'not')).toContainEqual(['hidden_at', 'is', null])
    expect((await call('list_news_comments', { filter: 'deleted' })).statusCode).toBe(400)
    expect((await call('list_news_comments', { newsId: 'x' })).statusCode).toBe(400)
  })

  it('a failed list is a 500 with plain words', async () => {
    h.results.news_comments = { data: null, error: { message: 'boom' } }
    const r = await call('list_news_comments')
    expect(r.statusCode).toBe(500)
    expect(r.body.error).toBe('Could not load comments. Try again.')
  })

  it('hides through news_admin_comment with the acting admin and the trimmed reason', async () => {
    h.rpcResult.news_admin_comment = { data: { id: C, hidden: true, replies: 2 }, error: null }
    const r = await call('moderate_news_comment', { id: C, decision: 'hide', reason: '  Spam link  ' })
    expect(r.statusCode).toBe(200)
    expect(modCalls()).toEqual([{ p_admin_id: 'a-1', p_comment: C, p_action: 'hide', p_reason: 'Spam link' }])
    expect(ops('news_comments', 'update')).toHaveLength(0)
  })

  it('restores without a reason', async () => {
    await call('moderate_news_comment', { id: C, decision: 'restore' })
    expect(modCalls()).toEqual([{ p_admin_id: 'a-1', p_comment: C, p_action: 'restore', p_reason: null }])
  })

  it('refuses a missing reason, an unknown decision or a bad id before calling the database', async () => {
    expect((await call('moderate_news_comment', { id: C, decision: 'hide', reason: ' x ' })).statusCode).toBe(400)
    expect((await call('moderate_news_comment', { id: C, decision: 'delete' })).statusCode).toBe(400)
    expect((await call('moderate_news_comment', { id: 'nope', decision: 'restore' })).statusCode).toBe(400)
    expect(modCalls()).toHaveLength(0)
  })

  it('maps database refusals: missing comment 404, already hidden 400, anything else a plain 500', async () => {
    h.rpcResult.news_admin_comment = { data: null, error: { code: 'P0002', message: 'This comment could not be found.' } }
    expect((await call('moderate_news_comment', { id: C, decision: 'restore' })).statusCode).toBe(404)
    h.rpcResult.news_admin_comment = { data: null, error: { code: 'P0001', message: 'This comment is already hidden.' } }
    const r = await call('moderate_news_comment', { id: C, decision: 'hide', reason: 'Spam link' })
    expect(r.statusCode).toBe(400)
    expect(r.body.error).toBe('This comment is already hidden.')
    h.rpcResult.news_admin_comment = { data: null, error: { code: 'XX000', message: 'internal detail' } }
    const r2 = await call('moderate_news_comment', { id: C, decision: 'hide', reason: 'Spam link' })
    expect(r2.statusCode).toBe(500)
    expect(r2.body.error).not.toMatch(/internal/)
  })
})

describe('search and social fields (Phase 5)', () => {
  it('passes seo_title, seo_description and seo_keywords to news_admin_review as given (the database normalises)', async () => {
    h.rpcResult.news_admin_review = { data: { id: ID, seo_title: 'A title here' }, error: null }
    const fields = { seo_title: '  A title here ', seo_description: null, seo_keywords: ['Malaria', 'kano'] }
    const r = await call('update_news', { id: ID, fields, expectedVersion: 4 })
    expect(r.statusCode).toBe(200)
    expect(reviewCalls()).toEqual([{ p_admin_id: 'a-1', p_id: ID, p_action: 'save', p_fields: fields, p_reason: null, p_expected_version: 4 }])
  })

  it('an SEO field alone is something to save; they can go with approval too', async () => {
    await call('update_news', { id: ID, fields: { seo_keywords: null } })
    await call('approve_news', { id: ID, fields: { seo_title: 'Search title here' } })
    expect(reviewCalls().map((a) => [a.p_action, a.p_fields])).toEqual([['save', { seo_keywords: null }], ['approve', { seo_title: 'Search title here' }]])
  })

  it.each([
    [{ seo_title: 42 }, /seo_title must be text/],
    [{ seo_description: { a: 1 } }, /seo_description must be text/],
    [{ seo_title: 'x'.repeat(1001) }, /seo_title must be text/],
    [{ seo_keywords: 'malaria, kano' }, /list of words/],
    [{ seo_keywords: ['ok', 7] }, /list of words/],
    [{ seo_keywords: Array.from({ length: 51 }, () => 'k') }, /list of words/],
    [{ og_image_url: 'https://evil.example/x.jpg' }, /og_image_url/],
  ])('refuses %o before calling the database', async (fields, message) => {
    const r = await call('update_news', { id: ID, fields })
    expect(r.statusCode).toBe(400)
    expect(r.body.error).toMatch(message)
    expect(reviewCalls()).toHaveLength(0)
  })

  it('shows the database\'s rule as a 400, and says plainly when the database has not been updated yet', async () => {
    h.rpcResult.news_admin_review = { data: null, error: { code: 'P0001', message: 'The search title is too long (70 characters at most).' } }
    let r = await call('update_news', { id: ID, fields: { seo_title: 'x'.repeat(80) } })
    expect([r.statusCode, r.body.error]).toEqual([400, 'The search title is too long (70 characters at most).'])
    h.rpcResult.news_admin_review = { data: null, error: { code: '22023', message: 'This field cannot be changed here: seo_title' } }
    r = await call('update_news', { id: ID, fields: { seo_title: 'A good search title' } })
    expect(r.statusCode).toBe(400)
    expect(r.body.error).toMatch(/not available yet/)
  })
})

describe('the main image description (Phase 6, A89)', () => {
  it('passes hero_image_alt to news_admin_review as given, with or without a new image (the database cleans and checks it)', async () => {
    h.rpcResult.news_admin_review = { data: { id: ID, hero_image_alt: 'A nurse at a clinic' }, error: null }
    await call('update_news', { id: ID, fields: { hero_image_alt: '  A nurse at a clinic ' }, expectedVersion: 2 })
    await call('approve_news', { id: ID, fields: { hero_image_url: 'https://x.supabase.co/storage/v1/object/public/news-images/a.jpg', hero_image_alt: 'The clinic' } })
    await call('update_news', { id: ID, fields: { hero_image_alt: null } })
    expect(reviewCalls().map((a) => [a.p_action, a.p_fields])).toEqual([
      ['save', { hero_image_alt: '  A nurse at a clinic ' }],
      ['approve', { hero_image_url: 'https://x.supabase.co/storage/v1/object/public/news-images/a.jpg', hero_image_alt: 'The clinic' }],
      ['save', { hero_image_alt: null }],
    ])
  })

  it.each([
    [{ hero_image_alt: 7 }],
    [{ hero_image_alt: ['a'] }],
    [{ hero_image_alt: 'x'.repeat(1001) }],
  ])('refuses %o before calling the database', async (fields) => {
    const r = await call('update_news', { id: ID, fields })
    expect([r.statusCode, r.body.error]).toEqual([400, 'hero_image_alt must be text'])
    expect(reviewCalls()).toHaveLength(0)
  })

  it('shows the database\'s rule as a 400, and says plainly when the database has not been updated yet', async () => {
    h.rpcResult.news_admin_review = { data: null, error: { code: 'P0001', message: 'Describe the main image for readers who cannot see it.' } }
    let r = await call('update_news', { id: ID, fields: { hero_image_url: 'https://x.supabase.co/storage/v1/object/public/news-images/b.jpg' } })
    expect([r.statusCode, r.body.error]).toEqual([400, 'Describe the main image for readers who cannot see it.'])
    h.rpcResult.news_admin_review = { data: null, error: { code: '22023', message: 'This field cannot be changed here: hero_image_alt' } }
    r = await call('update_news', { id: ID, fields: { hero_image_alt: 'A nurse' } })
    expect([r.statusCode, r.body.error]).toEqual([400, 'Image descriptions are not available yet: the database update for them has not been applied.'])
  })
})

// ---- Health content labels and article reports (carefind_20270414) ----
const REVIEWER = '20000000-0000-4000-8000-000000000002'
const labelCalls = () => h.rpcCalls.filter(([n]) => n === 'news_set_content_label').map(([, a]) => a)
const auditRows = () => ops('admin_audit_log', 'insert').map(([row]) => row)

describe('content label actions are News-only', () => {
  it.each(['set_news_label', 'list_news_reviewers'])('%s refuses an admin whose role does not include News', async (action) => {
    h.perms = { posts: true }
    const r = await call(action, { id: ID, label: 'news' })
    expect(r.statusCode).toBe(403)
    expect(labelCalls()).toHaveLength(0)
  })
})

describe('list_news_reviewers', () => {
  it('lists only verified professionals', async () => {
    h.results.profiles = { data: [{ id: REVIEWER, full_name: 'Dr A' }], error: null }
    const r = await call('list_news_reviewers')
    expect(r.statusCode).toBe(200)
    expect(r.body.data).toEqual([{ id: REVIEWER, full_name: 'Dr A' }])
    expect(ops('profiles', 'eq')).toContainEqual(['is_verified', true])
  })

  it('says so when the list cannot be read', async () => {
    h.results.profiles = { data: null, error: { message: 'boom' } }
    expect((await call('list_news_reviewers')).statusCode).toBe(500)
  })
})

describe('set_news_label', () => {
  it.each([
    [{ id: 'nope', label: 'news' }, 'A valid story id is required'],
    [{ id: ID, label: 'recommended' }, 'Choose a content label.'],
    [{ id: ID, label: 'clinician_reviewed' }, 'Choose the reviewer.'],
    [{ id: ID, label: 'clinician_reviewed', reviewerId: 'x' }, 'Choose the reviewer.'],
  ])('refuses %o before calling the database', async (body, error) => {
    const r = await call('set_news_label', body)
    expect([r.statusCode, r.body.error]).toEqual([400, error])
    expect(labelCalls()).toHaveLength(0)
  })

  it('sends only the evidence that belongs to the chosen label', async () => {
    h.rpcResult.news_set_content_label = { data: { content_label: 'sponsored', sponsor_name: 'Acme' }, error: null }
    const r = await call('set_news_label', { id: ID, label: 'sponsored', sponsorName: '  Acme  ', sourceName: 'NCDC', sourceUrl: 'https://ncdc.gov.ng', reviewerId: REVIEWER })
    expect(r.statusCode).toBe(200)
    expect(labelCalls()).toEqual([{
      p_admin_id: 'a-1', p_id: ID, p_label: 'sponsored', p_source_name: null, p_source_url: null, p_sponsor_name: 'Acme', p_reviewer_id: null,
    }])
  })

  it('passes the reviewer for a clinician review and audits before and after', async () => {
    h.results.news = { data: { content_label: 'news', label_source_name: null, sponsor_name: null, clinical_reviewer_id: null }, error: null }
    h.rpcResult.news_set_content_label = { data: { content_label: 'clinician_reviewed', clinical_reviewer_id: REVIEWER }, error: null }
    const r = await call('set_news_label', { id: ID, label: 'clinician_reviewed', reviewerId: REVIEWER })
    expect(r.statusCode).toBe(200)
    expect(labelCalls()[0]).toMatchObject({ p_label: 'clinician_reviewed', p_reviewer_id: REVIEWER })
    expect(auditRows()).toContainEqual(expect.objectContaining({
      action: 'news.label', target_table: 'news', target_id: ID,
      before: expect.objectContaining({ content_label: 'news' }),
      after: { content_label: 'clinician_reviewed', clinical_reviewer_id: REVIEWER },
    }))
  })

  it('answers 503 when the database update has not been applied, and writes no audit row', async () => {
    h.rpcResult.news_set_content_label = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }
    const r = await call('set_news_label', { id: ID, label: 'news' })
    expect(r.statusCode).toBe(503)
    expect(r.body.error).toMatch(/not available yet/)
    expect(auditRows().filter((a) => a.action === 'news.label')).toHaveLength(0)
  })

  it('shows the database\'s own rule as a 400', async () => {
    h.rpcResult.news_set_content_label = { data: null, error: { code: 'P0001', message: 'The reviewer must be a verified professional.' } }
    const r = await call('set_news_label', { id: ID, label: 'clinician_reviewed', reviewerId: REVIEWER })
    expect([r.statusCode, r.body.error]).toEqual([400, 'The reviewer must be a verified professional.'])
  })
})

describe('list_reports with article reports', () => {
  it('reads article and category columns when they exist', async () => {
    h.perms = { reports: true }
    h.results.reports = { data: [{ id: 'r1', news_id: ID, category: 'spam' }], count: 1, error: null }
    const r = await call('list_reports')
    expect(r.statusCode).toBe(200)
    expect(ops('reports', 'select')[0][0]).toMatch(/news_id, category, news\(headline, status\)/)
  })

  it('falls back to the older columns before the database update', async () => {
    h.perms = { reports: true }
    let n = 0
    h.results.reports = () => (n++ === 0
      ? { data: null, count: null, error: { code: '42703', message: 'column reports.news_id does not exist' } }
      : { data: [{ id: 'r1', post_id: 'p1' }], count: 1, error: null })
    const r = await call('list_reports')
    expect(r.statusCode).toBe(200)
    expect(r.body.data).toEqual([{ id: 'r1', post_id: 'p1' }])
    expect(ops('reports', 'select')[1][0]).not.toMatch(/news_id/)
  })

  it('does not hide other errors behind the fallback', async () => {
    h.perms = { reports: true }
    h.results.reports = { data: null, count: null, error: { code: '42501', message: 'permission denied' } }
    const r = await call('list_reports')
    expect(r.statusCode).toBe(500)
    expect(ops('reports', 'select')).toHaveLength(1)
  })
})
