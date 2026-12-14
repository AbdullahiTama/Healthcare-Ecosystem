// Platform stories and promotions in /api/admin-auth: create_story, update_story, list_promotions, create_promotion,
// update_promotion. Real requireAdmin() and authorisation; only Supabase is faked (./__tests__/adminAuthHarness.js).
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../_lib/emailService.js', () => ({ processBatch: vi.fn(async () => {}) }))
vi.mock('@supabase/supabase-js', async () => {
  const { harness } = await import('./__tests__/adminAuthHarness.js')
  return { createClient: () => harness.client }
})

import { harness, callAdmin, writesTo, tablesTouched, opArgs, hasOp, ADMIN_ID } from './__tests__/adminAuthHarness.js'
import handler from './admin-auth.js'

const call = (action, body) => callAdmin(handler, action, body)
const ID = 'e0000000-0000-4000-8000-00000000000e'
const BUCKET = (b, n = 'a.jpg') => `https://test.supabase.co/storage/v1/object/public/${b}/${n}`
// One reference time for the whole file: a fixture built twice (the stored row and the "expected" snapshot sent with
// an edit) must have identical times, or the handler rightly answers 409 (changed since read). Reading the clock on
// every call made that depend on the millisecond not ticking between the two builds.
const NOW = Date.now()
const inHours = (h) => new Date(NOW + h * 3600000).toISOString()
const auditRows = () => writesTo('admin_audit_log').flatMap((c) => opArgs(c, 'insert').map(([row]) => row))

const storyRow = (over = {}) => ({ id: ID, title: 'Vaccination week', body: 'Free shots at clinics', image_url: BUCKET('story-images'), bg_color: '#0f766e', created_at: inHours(-4), expires_at: inHours(20), user_id: null, view_count: 12, is_platform: true, ...over })
const expectedOf = (r) => ({ title: r.title, body: r.body, image_url: r.image_url, bg_color: r.bg_color, expires_at: r.expires_at })

// stories: read (maybeSingle) -> current; conditional update -> the updated row unless `matched` is false.
function scriptStories({ current = storyRow(), matched = true, readError = null, writeError = null } = {}) {
  harness.tables.stories = (ops, terminal) => {
    if (ops.some(([m]) => m === 'update')) {
      if (writeError) return { data: null, error: writeError }
      const [patch] = opArgs({ ops }, 'update')[0]
      return { data: matched ? [{ ...current, ...patch }] : [], error: null }
    }
    if (ops.some(([m]) => m === 'insert')) return { data: { id: ID }, error: null }
    if (terminal === 'maybeSingle') return { data: readError ? null : current, error: readError }
    return { data: [current], error: null }
  }
}

const promoRow = (over = {}) => ({ id: ID, title: 'Flu jabs 20% off', image_url: BUCKET('promo-images'), link_url: 'https://carefind.app/offers', created_at: inHours(-48), expires_at: inHours(72), starts_at: null, ...over })
const promoExpected = (r, scheduling = true) => ({ title: r.title, link_url: r.link_url, image_url: r.image_url, expires_at: r.expires_at, ...(scheduling ? { starts_at: r.starts_at } : {}) })

function scriptPromotions({ current = promoRow(), scheduling = true, matched = true } = {}) {
  harness.tables.promotions = (ops, terminal) => {
    const selects = opArgs({ ops }, 'select').map(([c]) => c || '')
    if (!scheduling && selects.some((c) => c.includes('starts_at'))) return { data: null, error: { code: '42703', message: 'column promotions.starts_at does not exist' } }
    if (ops.some(([m]) => m === 'update')) {
      const [patch] = opArgs({ ops }, 'update')[0]
      return { data: matched ? [{ ...current, ...patch }] : [], error: null }
    }
    if (ops.some(([m]) => m === 'insert')) return { data: { id: ID }, error: null }
    if (terminal === 'maybeSingle') return { data: current, error: null }
    return { data: [current], error: null }
  }
}

beforeEach(() => harness.reset())

describe('update_story', () => {
  it('a role with Stories edits the text, records before and after, and returns the saved story', async () => {
    harness.asRole({ stories: true })
    const current = storyRow()
    scriptStories({ current })
    const r = await call('update_story', { id: ID, expected: expectedOf(current), changes: { title: 'Vaccination week: last days', body: '' } })
    expect(r.statusCode).toBe(200)
    expect(r.body.data.title).toBe('Vaccination week: last days')
    const [update] = writesTo('stories')
    expect(opArgs(update, 'update')[0][0]).toEqual({ title: 'Vaccination week: last days', body: null })
    expect(hasOp(update.ops, 'eq', 'is_platform', true)).toBe(true)
    expect(hasOp(update.ops, 'eq', 'title', current.title)).toBe(true) // conditional on what was read
    const [a] = auditRows()
    expect(a).toMatchObject({ actor_admin_id: ADMIN_ID, action: 'story.update', target_id: ID, before: { title: 'Vaccination week', body: 'Free shots at clinics' }, after: { title: 'Vaccination week: last days', body: null } })
    expect(r.body.audited).toBe(true)
  })

  it.each([['no sections', {}], ['Promotions only', { promotions: true }], ['Posts only', { posts: true }]])('a role with %s is refused before the story is read', async (_l, perms) => {
    harness.asRole(perms)
    scriptStories()
    const r = await call('update_story', { id: ID, expected: expectedOf(storyRow()), changes: { title: 'x' } })
    expect(r.statusCode).toBe(403)
    expect(tablesTouched()).toEqual(['admin_users'])
  })

  it('replaces the image with one uploaded through the panel, or removes it', async () => {
    scriptStories()
    const next = BUCKET('story-images', 'new.jpg')
    expect((await call('update_story', { id: ID, expected: expectedOf(storyRow()), changes: { imageUrl: next } })).statusCode).toBe(200)
    expect(opArgs(writesTo('stories')[0], 'update')[0][0]).toEqual({ image_url: next })
    harness.reset()
    scriptStories()
    expect((await call('update_story', { id: ID, expected: expectedOf(storyRow()), changes: { imageUrl: null } })).statusCode).toBe(200)
    expect(opArgs(writesTo('stories')[0], 'update')[0][0]).toEqual({ image_url: null })
  })

  it.each([
    ['an image from another bucket', { imageUrl: BUCKET('promo-images') }],
    ['an image from another site', { imageUrl: 'https://evil.example/storage/v1/object/public/story-images/a.jpg' }],
    ['a field that cannot be edited', { is_platform: false }],
    ['the owner', { user_id: ADMIN_ID }],
    ['view counts', { view_count: 0 }],
    ['an end more than 7 days away', { expiresAt: inHours(24 * 8) }],
    ['an end in the past', { expiresAt: inHours(-2) }],
    ['a colour outside the palette format', { bgColor: 'red' }],
    ['a title over 140 characters', { title: 'x'.repeat(141) }],
    ['emptying the story', { title: null, body: null, imageUrl: null }],
    ['no changes', {}],
  ])('refuses %s without writing', async (_l, changes) => {
    scriptStories()
    const r = await call('update_story', { id: ID, expected: expectedOf(storyRow()), changes })
    expect(r.statusCode).toBe(400)
    expect(writesTo('stories')).toEqual([])
    expect(auditRows()).toEqual([])
  })

  it('extends or ends a story', async () => {
    scriptStories()
    const end = inHours(48)
    expect((await call('update_story', { id: ID, expected: expectedOf(storyRow()), changes: { expiresAt: end } })).statusCode).toBe(200)
    expect(Date.parse(opArgs(writesTo('stories')[0], 'update')[0][0].expires_at)).toBe(Date.parse(end))
  })

  it('edits the text of an expired story without forcing a new end time', async () => {
    const current = storyRow({ expires_at: inHours(-5) })
    scriptStories({ current })
    const r = await call('update_story', { id: ID, expected: expectedOf(current), changes: { title: 'Corrected' } })
    expect(r.statusCode).toBe(200)
    expect(opArgs(writesTo('stories')[0], 'update')[0][0]).toEqual({ title: 'Corrected' })
  })

  it('refuses when someone changed the story since it was opened, and returns the current values', async () => {
    const current = storyRow({ title: 'Changed by someone else' })
    scriptStories({ current })
    const r = await call('update_story', { id: ID, expected: expectedOf(storyRow()), changes: { body: 'mine' } })
    expect(r.statusCode).toBe(409)
    expect(r.body).toMatchObject({ code: 'stale', current: { title: 'Changed by someone else' } })
    expect(writesTo('stories')).toEqual([])
  })

  it('refuses when expected values are missing', async () => {
    scriptStories()
    const r = await call('update_story', { id: ID, changes: { body: 'mine' } })
    expect(r.statusCode).toBe(409)
  })

  it('reports a conflict when the conditional update matched nothing (a save landed in between)', async () => {
    scriptStories({ matched: false })
    const r = await call('update_story', { id: ID, expected: expectedOf(storyRow()), changes: { body: 'mine' } })
    expect(r.statusCode).toBe(409)
    expect(auditRows()).toEqual([])
  })

  it('a missing or member story is not found; a bad id is refused', async () => {
    harness.tables.stories = () => ({ data: null, error: null })
    expect((await call('update_story', { id: ID, expected: {}, changes: { title: 'x' } })).statusCode).toBe(404)
    expect((await call('update_story', { id: 'abc', expected: {}, changes: { title: 'x' } })).statusCode).toBe(400)
  })

  it('a write failure is a generic 500, not success', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    scriptStories({ writeError: { code: 'XX000', message: 'relation "stories" is broken' } })
    const r = await call('update_story', { id: ID, expected: expectedOf(storyRow()), changes: { body: 'mine' } })
    expect(r.statusCode).toBe(500)
    expect(JSON.stringify(r.body)).not.toMatch(/relation|stories/)
  })

  it('saving the same values writes nothing', async () => {
    scriptStories()
    const r = await call('update_story', { id: ID, expected: expectedOf(storyRow()), changes: { title: 'Vaccination week' } })
    expect(r.body).toMatchObject({ success: true, unchanged: true })
    expect(writesTo('stories')).toEqual([])
  })
})

describe('create_story', () => {
  it('refuses a title over the limit instead of cutting it', async () => {
    scriptStories()
    expect((await call('create_story', { title: 'x'.repeat(141) })).statusCode).toBe(400)
    expect(writesTo('stories')).toEqual([])
  })

  it('creates a platform story ending in 24 hours by default and audits it', async () => {
    scriptStories()
    const r = await call('create_story', { title: 'Hello', bgColor: '#1e3a8a' })
    expect(r.statusCode).toBe(200)
    const [row] = opArgs(writesTo('stories')[0], 'insert')[0]
    expect(row).toMatchObject({ title: 'Hello', is_platform: true, bg_color: '#1e3a8a', image_url: null })
    expect(Date.parse(row.expires_at) - Date.now()).toBeGreaterThan(23.9 * 3600000)
    expect(auditRows()[0].action).toBe('story.create')
  })
})

describe('promotions', () => {
  it('list_promotions reports whether scheduling is available', async () => {
    scriptPromotions({ scheduling: false })
    const r = await call('list_promotions')
    expect(r.statusCode).toBe(200)
    expect(r.body.scheduling).toBe(false)
    harness.reset()
    scriptPromotions({ scheduling: true })
    expect((await call('list_promotions')).body.scheduling).toBe(true)
  })

  it('update_promotion changes the link and the end, conditionally, with an audit row', async () => {
    harness.asRole({ promotions: true })
    const current = promoRow()
    scriptPromotions({ current })
    const end = inHours(24 * 10)
    const r = await call('update_promotion', { id: ID, expected: promoExpected(current), changes: { linkUrl: 'https://carefind.app/flu', expiresAt: end } })
    expect(r.statusCode).toBe(200)
    const update = writesTo('promotions')[0]
    expect(opArgs(update, 'update')[0][0]).toEqual({ link_url: 'https://carefind.app/flu', expires_at: new Date(end).toISOString() })
    expect(hasOp(update.ops, 'is', 'starts_at', null)).toBe(true)
    expect(auditRows()[0]).toMatchObject({ action: 'promotion.update', before: { link_url: 'https://carefind.app/offers' } })
  })

  it.each([
    ['a javascript: link', { linkUrl: 'javascript:alert(1)' }],
    ['a link with credentials', { linkUrl: 'https://user:pw@carefind.app' }],
    ['a link without a domain', { linkUrl: 'https://localhost/x' }],
    ['an image from the stories bucket', { imageUrl: BUCKET('story-images') }],
    ['a run longer than 90 days', { expiresAt: inHours(24 * 120) }],
    ['an end before the start', { startsAt: inHours(48), expiresAt: inHours(24) }],
    ['an empty title', { title: '  ' }],
    ['a column that cannot be edited', { created_at: inHours(-1000) }],
  ])('update_promotion refuses %s', async (_l, changes) => {
    scriptPromotions()
    const r = await call('update_promotion', { id: ID, expected: promoExpected(promoRow()), changes })
    expect(r.statusCode).toBe(400)
    expect(writesTo('promotions')).toEqual([])
  })

  it('schedules a start when the column exists', async () => {
    scriptPromotions()
    const start = inHours(24)
    const end = inHours(24 * 8)
    const r = await call('update_promotion', { id: ID, expected: promoExpected(promoRow()), changes: { startsAt: start, expiresAt: end } })
    expect(r.statusCode).toBe(200)
    expect(opArgs(writesTo('promotions')[0], 'update')[0][0]).toMatchObject({ starts_at: new Date(start).toISOString() })
  })

  it('refuses a start (rather than dropping it) before the scheduling update is applied', async () => {
    const current = promoRow()
    delete current.starts_at
    scriptPromotions({ current, scheduling: false })
    const r = await call('update_promotion', { id: ID, expected: promoExpected(current, false), changes: { startsAt: inHours(24) } })
    expect(r.statusCode).toBe(503)
    expect(r.body.code).toBe('migration_pending')
    expect(writesTo('promotions')).toEqual([])
  })

  it('edits without scheduling when the column does not exist yet', async () => {
    const current = promoRow()
    delete current.starts_at
    scriptPromotions({ current, scheduling: false })
    const r = await call('update_promotion', { id: ID, expected: promoExpected(current, false), changes: { title: 'Flu jabs 25% off' } })
    expect(r.statusCode).toBe(200)
  })

  it('refuses a stale edit with the current values', async () => {
    scriptPromotions({ current: promoRow({ title: 'Changed elsewhere' }) })
    const r = await call('update_promotion', { id: ID, expected: promoExpected(promoRow()), changes: { linkUrl: 'https://carefind.app/x' } })
    expect(r.statusCode).toBe(409)
    expect(r.body.current.title).toBe('Changed elsewhere')
  })

  it('a role without Promotions is refused', async () => {
    harness.asRole({ stories: true })
    scriptPromotions()
    expect((await call('update_promotion', { id: ID, expected: promoExpected(promoRow()), changes: { title: 'x' } })).statusCode).toBe(403)
    expect(tablesTouched()).toEqual(['admin_users'])
  })

  it('create_promotion refuses a javascript: link and a start before scheduling exists', async () => {
    scriptPromotions({ scheduling: false })
    expect((await call('create_promotion', { title: 'Sale', linkUrl: 'javascript:alert(1)' })).statusCode).toBe(400)
    expect((await call('create_promotion', { title: 'Sale', startsAt: inHours(24) })).statusCode).toBe(400)
    expect(writesTo('promotions')).toEqual([])
  })

  it('create_promotion with a start runs for the chosen days from that start', async () => {
    scriptPromotions()
    const start = inHours(48)
    const r = await call('create_promotion', { title: 'Sale', startsAt: start, days: 7 })
    expect(r.statusCode).toBe(200)
    const [row] = opArgs(writesTo('promotions')[0], 'insert')[0]
    expect(Date.parse(row.expires_at) - Date.parse(row.starts_at)).toBe(7 * 86400000)
  })
})
