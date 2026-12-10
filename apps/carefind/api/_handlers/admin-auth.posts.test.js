// Admin post management in /api/admin-auth: get_post_detail, update_post and the author names in list_posts. Runs
// through the real requireAdmin() and authorisation layer; only Supabase is faked (./__tests__/adminAuthHarness.js).
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../_lib/emailService.js', () => ({ processBatch: vi.fn(async () => {}) }))
vi.mock('@supabase/supabase-js', async () => {
  const { harness } = await import('./__tests__/adminAuthHarness.js')
  return { createClient: () => harness.client }
})

import { harness, callAdmin, writesTo, tablesTouched, opArgs, hasOp, ADMIN_ID } from './__tests__/adminAuthHarness.js'
import handler from './admin-auth.js'

const POST = 'f0000000-0000-4000-8000-000000000001'
const AUTHOR = 'b0000000-0000-4000-8000-000000000001'
const IMG = (n) => `https://test.supabase.co/storage/v1/object/public/post-images/${AUTHOR}/${n}.jpg`
const STAMP = '2026-12-01T10:00:00.123456+00:00'

const call = (action, body) => callAdmin(handler, action, body)

function postRow(over = {}) {
  return { id: POST, user_id: AUTHOR, content: 'Original text', post_type: 'text', image_url: IMG(1), image_urls: [IMG(1), IMG(2), IMG(3)], video_url: null, audio_url: null, subscriber_only: false, created_at: '2026-11-30T09:00:00Z', updated_at: null, ...over }
}

// posts: the read (maybeSingle) returns `current`; the conditional update returns `updated` (rows that matched).
function scriptPosts({ current = postRow(), updated, readError = null, writeError = null } = {}) {
  harness.tables.posts = (ops, terminal) => {
    if (ops.some(([m]) => m === 'update')) return { data: writeError ? null : (updated ?? [{ ...current, ...Object.fromEntries(opArgs({ ops }, 'update').flatMap(([p]) => Object.entries(p))), updated_at: '2026-12-08T12:00:00+00:00' }]), error: writeError }
    if (terminal === 'maybeSingle') return { data: readError ? null : current, error: readError }
    return { data: [], error: null }
  }
}

beforeEach(() => harness.reset())

describe('update_post: who may edit', () => {
  it('a super admin may edit', async () => {
    scriptPosts()
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'Edited text' } })
    expect(r.statusCode).toBe(200)
    expect(r.body.data.content).toBe('Edited text')
  })

  it('a role with Posts may edit', async () => {
    harness.asRole({ posts: true })
    scriptPosts()
    expect((await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'Edited' } })).statusCode).toBe(200)
  })

  it.each([
    ['reports only', { reports: true }],
    ['moderation only', { moderation: true }],
    ['no sections', {}],
  ])('a role with %s is refused before the post is read', async (_label, perms) => {
    harness.asRole(perms)
    scriptPosts()
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'Edited' } })
    expect(r.statusCode).toBe(403)
    expect(tablesTouched()).toEqual(['admin_users'])
  })

  it('a forged permission in the request body grants nothing', async () => {
    harness.asRole({ reports: true })
    scriptPosts()
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'x' }, permissions: { posts: true }, role: 'super_admin' })
    expect(r.statusCode).toBe(403)
    expect(writesTo('posts')).toHaveLength(0)
  })

  it('a failed permission lookup allows nothing', async () => {
    harness.asRole({ posts: true })
    harness.permsThrows = true
    scriptPosts()
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'x' } })
    expect(r.statusCode).toBe(500)
    expect(writesTo('posts')).toHaveLength(0)
  })
})

describe('update_post: input', () => {
  it.each([['not-a-uuid'], [''], [null], ["' or 1=1 --"]])('refuses the id %j', async (id) => {
    const r = await call('update_post', { id, expectedUpdatedAt: null, changes: { content: 'x' } })
    expect(r.statusCode).toBe(400)
    expect(tablesTouched()).not.toContain('posts')
  })

  it('requires the version the editor loaded', async () => {
    scriptPosts()
    const r = await call('update_post', { id: POST, changes: { content: 'x' } })
    expect(r.statusCode).toBe(400)
    expect(writesTo('posts')).toHaveLength(0)
  })

  it.each([
    [{ user_id: 'c0000000-0000-4000-8000-000000000001' }, 'user_id'],
    [{ post_type: 'article' }, 'post_type'],
    [{ subscriber_only: true }, 'subscriber_only'],
    [{ video_url: null }, 'video_url'],
    [{ is_quarantined: true }, 'is_quarantined'],
    [{ content: 'ok', posted_as_name: 'Someone else' }, 'posted_as_name'],
  ])('refuses protected field changes %j', async (changes, field) => {
    scriptPosts()
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes })
    expect(r.statusCode).toBe(400)
    expect(r.body.error).toContain(field)
    expect(writesTo('posts')).toHaveLength(0)
  })

  it('refuses empty text', async () => {
    scriptPosts()
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: '   ' } })
    expect(r.statusCode).toBe(400)
    expect(writesTo('posts')).toHaveLength(0)
  })

  it('refuses a save that changes nothing', async () => {
    scriptPosts()
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'Original text' } })
    expect(r.statusCode).toBe(400)
    expect(r.body.error).toMatch(/Nothing has changed/)
  })

  it.each([
    [[IMG(1), 'https://evil.example/x.jpg'], 'an image that was not on the post'],
    [[IMG(2), IMG(1)], 'a reorder'],
    [[IMG(1), IMG(1)], 'a duplicate'],
  ])('refuses %s', async (image_urls) => {
    scriptPosts()
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { image_urls } })
    expect(r.statusCode).toBe(400)
    expect(writesTo('posts')).toHaveLength(0)
  })

  it('answers 404 for a post that no longer exists', async () => {
    scriptPosts({ current: null })
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'x' } })
    expect(r.statusCode).toBe(404)
  })
})

describe('update_post: saving', () => {
  it('writes only the whitelisted columns, conditional on the version it read', async () => {
    scriptPosts({ current: postRow({ updated_at: STAMP }) })
    const r = await call('update_post', { id: POST, expectedUpdatedAt: STAMP, changes: { content: '  Edited text  ' } })
    expect(r.statusCode).toBe(200)
    const [write] = writesTo('posts')
    expect(opArgs(write, 'update')).toEqual([[{ content: 'Edited text' }]])
    expect(hasOp(write.ops, 'eq', 'id', POST)).toBe(true)
    expect(hasOp(write.ops, 'eq', 'updated_at', STAMP)).toBe(true)
  })

  it('matches a never-edited post (updated_at null) with IS NULL', async () => {
    scriptPosts()
    await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'Edited' } })
    const [write] = writesTo('posts')
    expect(hasOp(write.ops, 'is', 'updated_at', null)).toBe(true)
  })

  it('keeps the remaining images and mirrors the first into image_url', async () => {
    scriptPosts()
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { image_urls: [IMG(2), IMG(3)] } })
    expect(r.statusCode).toBe(200)
    expect(opArgs(writesTo('posts')[0], 'update')).toEqual([[{ image_urls: [IMG(2), IMG(3)], image_url: IMG(2) }]])
  })

  it('removing every image clears image_url', async () => {
    scriptPosts()
    await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { image_urls: [] } })
    expect(opArgs(writesTo('posts')[0], 'update')).toEqual([[{ image_urls: [], image_url: null }]])
  })

  it('a text-only edit leaves the images untouched', async () => {
    scriptPosts()
    await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'Edited' } })
    const patch = opArgs(writesTo('posts')[0], 'update')[0][0]
    expect(patch).not.toHaveProperty('image_urls')
    expect(patch).not.toHaveProperty('image_url')
  })

  it('records the before and after in the audit log, with the actor from the session', async () => {
    scriptPosts({ current: postRow({ updated_at: STAMP }) })
    await call('update_post', { id: POST, expectedUpdatedAt: STAMP, changes: { content: 'Edited', image_urls: [IMG(1)] } })
    const [entry] = opArgs(writesTo('admin_audit_log')[0], 'insert')[0]
    expect(entry).toMatchObject({
      actor_admin_id: ADMIN_ID,
      action: 'post.update',
      target_table: 'posts',
      target_id: POST,
      before: { content: 'Original text', image_urls: [IMG(1), IMG(2), IMG(3)], updated_at: STAMP },
      after: { content: 'Edited', image_urls: [IMG(1)] },
    })
  })

  it('tells the author, linking to the post', async () => {
    scriptPosts()
    await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'Edited' } })
    const [note] = opArgs(writesTo('notifications')[0], 'insert')[0]
    expect(note).toMatchObject({ recipient_id: AUTHOR, type: 'post_edited_by_admin', link: `/post/${POST}` })
  })

  it('reports a missing audit entry instead of hiding it', async () => {
    scriptPosts()
    harness.tables.admin_audit_log = { data: null, error: { message: 'insert failed' } }
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'Edited' } })
    expect(r.statusCode).toBe(200)
    expect(r.body.audited).toBe(false)
  })

  it('a database failure on save is a 500 with no database detail, and nothing is audited', async () => {
    scriptPosts({ writeError: { code: '42P01', message: 'relation "posts" column secret_col does not exist' } })
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'Edited' } })
    expect(r.statusCode).toBe(500)
    expect(JSON.stringify(r.body)).not.toMatch(/secret_col|relation/)
    expect(writesTo('admin_audit_log')).toHaveLength(0)
    expect(writesTo('notifications')).toHaveLength(0)
  })
})

describe('update_post: stale edits', () => {
  it('refuses with 409 when the post changed after the editor loaded it', async () => {
    scriptPosts({ current: postRow({ updated_at: '2026-12-08T09:00:00+00:00', content: 'Changed by the author' }) })
    const r = await call('update_post', { id: POST, expectedUpdatedAt: STAMP, changes: { content: 'Admin edit' } })
    expect(r.statusCode).toBe(409)
    expect(r.body.current.content).toBe('Changed by the author')
    expect(writesTo('posts')).toHaveLength(0)
    expect(writesTo('admin_audit_log')).toHaveLength(0)
  })

  it('refuses with 409 when a never-edited post was edited since it was opened', async () => {
    scriptPosts({ current: postRow({ updated_at: STAMP }) })
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'Admin edit' } })
    expect(r.statusCode).toBe(409)
  })

  it('accepts the same instant written in another format', async () => {
    scriptPosts({ current: postRow({ updated_at: '2026-12-01T10:00:00.123+00:00' }) })
    const r = await call('update_post', { id: POST, expectedUpdatedAt: '2026-12-01T10:00:00.123Z', changes: { content: 'Edited' } })
    expect(r.statusCode).toBe(200)
  })

  it('refuses with 409 when the post changes between the read and the write (no row matched)', async () => {
    scriptPosts({ updated: [] })
    const r = await call('update_post', { id: POST, expectedUpdatedAt: null, changes: { content: 'Edited' } })
    expect(r.statusCode).toBe(409)
    expect(writesTo('admin_audit_log')).toHaveLength(0)
  })
})

describe('get_post_detail', () => {
  function scriptDetail() {
    harness.tables.posts = { data: postRow({ view_count: 12, repost_count: 2 }), error: null }
    harness.tables.profiles = { data: { id: AUTHOR, full_name: 'Dr Ada', is_verified: true }, error: null }
    harness.tables.post_reactions = { data: null, count: 5, error: null }
    harness.tables.post_comments = { data: null, count: 3, error: null }
    harness.tables.reports = { data: [{ id: 'r1', status: 'pending', reason: 'spam' }], error: null }
    harness.tables.admin_audit_log = { data: [{ id: 'h1', actor_admin_id: ADMIN_ID, action: 'post.update', after: { content: 'x' } }], error: null }
    harness.tables.admin_users = (ops) => (hasOp(ops, 'in', 'id', [ADMIN_ID]) ? { data: [{ id: ADMIN_ID, full_name: 'Boss' }], error: null } : undefined)
  }

  it('returns the post, author, engagement, reports and history', async () => {
    scriptDetail()
    const r = await call('get_post_detail', { id: POST })
    expect(r.statusCode).toBe(200)
    expect(r.body.data.author.full_name).toBe('Dr Ada')
    expect(r.body.data.engagement).toEqual({ views: 12, reposts: 2, reactions: 5, comments: 3 })
    expect(r.body.data.reports).toHaveLength(1)
    expect(r.body.data.history[0]).toMatchObject({ action: 'post.update', actor_name: 'Boss' })
    expect(r.body.data.unavailable).toEqual([])
    expect(hasOp(harness.calls.find((c) => c.table === 'admin_audit_log').ops, 'eq', 'target_id', POST)).toBe(true)
  })

  it('names the parts that failed instead of showing them as empty', async () => {
    scriptDetail()
    harness.tables.reports = { data: null, error: { message: 'boom' } }
    harness.tables.post_reactions = { data: null, error: { message: 'boom' } }
    const r = await call('get_post_detail', { id: POST })
    expect(r.statusCode).toBe(200)
    expect(r.body.data.reports).toBeNull()
    expect(r.body.data.engagement.reactions).toBeNull()
    expect(r.body.data.unavailable).toEqual(expect.arrayContaining(['reports', 'reactions']))
  })

  it('is open to Moderation as well as Posts, and refused otherwise', async () => {
    scriptDetail()
    harness.asRole({ moderation: true })
    expect((await call('get_post_detail', { id: POST })).statusCode).toBe(200)
    harness.asRole({ users: true })
    expect((await call('get_post_detail', { id: POST })).statusCode).toBe(403)
  })

  it('validates the id and answers 404 for a missing post', async () => {
    expect((await call('get_post_detail', { id: 'nope' })).statusCode).toBe(400)
    harness.tables.posts = { data: null, error: null }
    expect((await call('get_post_detail', { id: POST })).statusCode).toBe(404)
  })
})

describe('list_posts author names', () => {
  it('adds each post\'s author', async () => {
    harness.tables.posts = { data: [postRow()], count: 1, error: null }
    harness.tables.profiles = { data: [{ id: AUTHOR, full_name: 'Dr Ada', is_verified: true }], error: null }
    const r = await call('list_posts', {})
    expect(r.body.data[0].author).toEqual({ id: AUTHOR, name: 'Dr Ada', is_verified: true })
    expect(r.body.authorsUnavailable).toBe(false)
  })

  it('still lists the posts and says so when the names cannot be read', async () => {
    harness.tables.posts = { data: [postRow()], count: 1, error: null }
    harness.tables.profiles = { data: null, error: { message: 'boom' } }
    const r = await call('list_posts', {})
    expect(r.statusCode).toBe(200)
    expect(r.body.data).toHaveLength(1)
    expect(r.body.authorsUnavailable).toBe(true)
  })
})
